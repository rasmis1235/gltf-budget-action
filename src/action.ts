import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  COMMENT_MARKER,
  formatMarkdownSummary,
  normalizeCliJsonOutput,
  type GltfAssetEntry,
} from "./report.js";

const SAFE_VERSION_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_PRESET_RE = /^[A-Za-z0-9_-]+$/;

export interface ActionInputs {
  paths: string[];
  preset: string;
  config: string;
  failOnError: boolean;
  commentPr: boolean;
  githubToken: string;
  gltfBudgetVersion: string;
  workspace: string;
}

export function resolveSafeWorkspacePath(raw: string, workspace: string): string {
  if (raw.includes("\0")) {
    throw new Error(`Invalid null byte in path: ${raw}`);
  }
  const base = resolve(workspace);
  const resolved = isAbsolute(raw) ? resolve(raw) : resolve(base, raw);
  const rel = relative(base, resolved);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Path escapes repository workspace: ${raw}`);
  }
  return resolved;
}

export function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  return value.trim().toLowerCase() === "true";
}

export function readInputs(env: NodeJS.ProcessEnv = process.env): ActionInputs {
  const workspace = env["GITHUB_WORKSPACE"] ? resolve(env["GITHUB_WORKSPACE"]) : process.cwd();
  const rawPaths = (env["INPUT_PATHS"] ?? ".")
    .split(/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const paths = (rawPaths.length > 0 ? rawPaths : ["."]).map((p) =>
    resolveSafeWorkspacePath(p, workspace)
  );

  const preset = (env["INPUT_PRESET"] ?? "web-mobile").trim() || "web-mobile";
  if (!SAFE_PRESET_RE.test(preset)) {
    throw new Error(`Invalid preset name: ${preset}`);
  }

  const rawConfig = (env["INPUT_CONFIG"] ?? "").trim();
  const config = rawConfig ? resolveSafeWorkspacePath(rawConfig, workspace) : "";

  const version = (env["INPUT_GLTF_BUDGET_VERSION"] ?? "0.1.1").trim() || "0.1.1";
  if (!SAFE_VERSION_RE.test(version)) {
    throw new Error(`Invalid gltf-budget-version: ${version}`);
  }

  return {
    paths,
    preset,
    config,
    failOnError: parseBool(env["INPUT_FAIL_ON_ERROR"], true),
    commentPr: parseBool(env["INPUT_COMMENT_PR"], true),
    githubToken: (env["INPUT_GITHUB_TOKEN"] ?? "").trim(),
    gltfBudgetVersion: version,
    workspace,
  };
}

export function findLocalGltfBudgetCli(workspace: string): string | null {
  const actionDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(workspace, "node_modules", "gltf-budget", "dist", "cli.js"),
    join(actionDir, "..", "node_modules", "gltf-budget", "dist", "cli.js"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

function findNpxCliJs(): string | null {
  const nodeDir = dirname(process.execPath);
  const candidates = [
    join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js"),
    join(dirname(nodeDir), "lib", "node_modules", "npm", "bin", "npx-cli.js"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

export function runGltfBudgetCli(inputs: ActionInputs, cliJsOverride?: string): {
  entries: GltfAssetEntry[];
  exitCode: number;
} {
  const cliArgs = [...inputs.paths, "--json", "--preset", inputs.preset];
  if (inputs.config) {
    cliArgs.push("--config", inputs.config);
  }

  const localCli = cliJsOverride ?? findLocalGltfBudgetCli(inputs.workspace);
  let cmd: string;
  let args: string[];

  if (localCli) {
    cmd = process.execPath;
    args = [localCli, ...cliArgs];
  } else {
    const npxCli = findNpxCliJs();
    if (!npxCli) {
      throw new Error("Could not locate local gltf-budget CLI or npx-cli.js alongside Node.js.");
    }
    cmd = process.execPath;
    args = [npxCli, "--yes", `gltf-budget@${inputs.gltfBudgetVersion}`, ...cliArgs];
  }

  const res = spawnSync(cmd, args, {
    cwd: inputs.workspace,
    encoding: "utf8",
    shell: false,
    maxBuffer: 10 * 1024 * 1024,
  });

  if (res.error) {
    throw res.error;
  }

  const stdout = (res.stdout ?? "").trim();
  const stderr = (res.stderr ?? "").trim();
  if (!stdout) {
    if (res.status === 0) {
      return { entries: [], exitCode: 0 };
    }
    throw new Error(`gltf-budget exited with status ${res.status}: ${stderr || "no output"}`);
  }

  const entries = normalizeCliJsonOutput(stdout).map((entry) => ({
    ...entry,
    file: relative(inputs.workspace, resolve(inputs.workspace, entry.file)).replaceAll("\\", "/") || entry.file,
  }));

  return { entries, exitCode: res.status ?? 0 };
}

export function writeGitHubOutputs(outputs: Record<string, string>, env: NodeJS.ProcessEnv = process.env): void {
  const outputPath = env["GITHUB_OUTPUT"];
  if (!outputPath) {
    return;
  }
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
  appendFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
}

export function writeJobSummary(markdown: string, env: NodeJS.ProcessEnv = process.env): void {
  const summaryPath = env["GITHUB_STEP_SUMMARY"];
  if (!summaryPath) {
    return;
  }
  appendFileSync(summaryPath, `${markdown}\n`, "utf8");
}

export async function upsertPrComment(
  markdown: string,
  inputs: ActionInputs,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (!inputs.commentPr || !inputs.githubToken) {
    return;
  }
  const repo = env["GITHUB_REPOSITORY"];
  const eventPath = env["GITHUB_EVENT_PATH"];
  if (!repo || !eventPath || !existsSync(eventPath)) {
    return;
  }

  const eventPayload = JSON.parse(readFileSync(eventPath, "utf8")) as {
    pull_request?: { number?: number };
  };
  const prNumber = eventPayload.pull_request?.number;
  if (!prNumber) {
    return;
  }

  const apiBase = (env["GITHUB_API_URL"] ?? "https://api.github.com").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${inputs.githubToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
    "User-Agent": "gltf-budget-action",
  };

  const listUrl = `${apiBase}/repos/${repo}/issues/${prNumber}/comments?per_page=100`;
  const listRes = await fetch(listUrl, { headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments: ${listRes.status}`);
  }
  const comments = (await listRes.json()) as Array<{ id: number; body?: string }>;
  const existing = comments.find((c) => typeof c.body === "string" && c.body.includes(COMMENT_MARKER));

  const targetUrl = existing
    ? `${apiBase}/repos/${repo}/issues/comments/${existing.id}`
    : `${apiBase}/repos/${repo}/issues/${prNumber}/comments`;
  const method = existing ? "PATCH" : "POST";

  const postRes = await fetch(targetUrl, {
    method,
    headers,
    body: JSON.stringify({ body: markdown }),
  });
  if (!postRes.ok) {
    throw new Error(`Failed to ${method} PR comment: ${postRes.status}`);
  }
}

export async function runAction(env: NodeJS.ProcessEnv = process.env, cliJsOverride?: string): Promise<number> {
  const inputs = readInputs(env);
  const { entries } = runGltfBudgetCli(inputs, cliJsOverride);
  const failedCount = entries.filter((e) => !e.pass).length;
  const passed = failedCount === 0;

  const markdown = formatMarkdownSummary(entries, inputs.preset);
  writeJobSummary(markdown, env);
  writeGitHubOutputs(
    {
      passed: String(passed),
      "checked-count": String(entries.length),
      "failed-count": String(failedCount),
    },
    env
  );

  await upsertPrComment(markdown, inputs, env);
  console.log(markdown);

  if (!passed && inputs.failOnError) {
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runAction().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`gltf-budget-action error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  );
}
