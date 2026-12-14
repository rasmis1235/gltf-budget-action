import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { readInputs, resolveSafeWorkspacePath, runAction, upsertPrComment } from "../src/action.js";
import { COMMENT_MARKER, formatMarkdownSummary } from "../src/report.js";

function createMinimalGlb(triangleCount = 1): Uint8Array {
  const vertexCount = triangleCount * 3;
  const positions = new Float32Array(vertexCount * 3);
  const binByteLength = positions.byteLength;
  const paddedBinLength = Math.ceil(binByteLength / 4) * 4;

  const gltf = JSON.stringify({
    asset: { version: "2.0" },
    buffers: [{ byteLength: binByteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binByteLength }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertexCount,
        type: "VEC3",
        min: [0, 0, 0],
        max: [0, 0, 0],
      },
    ],
    meshes: [
      {
        name: "TestMesh",
        primitives: [{ attributes: { POSITION: 0 }, mode: 4 }],
      },
    ],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  });

  const jsonBytes = Buffer.from(gltf, "utf8");
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunkLen = jsonBytes.length + jsonPad;
  const totalLength = 12 + 8 + jsonChunkLen + 8 + paddedBinLength;

  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLength, 8);

  let offset = 12;
  out.writeUInt32LE(jsonChunkLen, offset);
  out.writeUInt32LE(0x4e4f534a, offset + 4);
  jsonBytes.copy(out, offset + 8);
  out.fill(0x20, offset + 8 + jsonBytes.length, offset + 8 + jsonChunkLen);

  offset += 8 + jsonChunkLen;
  out.writeUInt32LE(paddedBinLength, offset);
  out.writeUInt32LE(0x004e4942, offset + 4);
  Buffer.from(positions.buffer).copy(out, offset + 8);
  return new Uint8Array(out);
}

test("rejects traversal, null bytes, and shell characters in inputs", () => {
  assert.throws(() => resolveSafeWorkspacePath("../escape", "/tmp/work"));
  assert.throws(() => resolveSafeWorkspacePath("bad\0path", "/tmp/work"));
  assert.throws(() =>
    readInputs({ GITHUB_WORKSPACE: "/tmp/work", INPUT_PRESET: "web-mobile;whoami" })
  );
  assert.throws(() =>
    readInputs({ GITHUB_WORKSPACE: "/tmp/work", INPUT_GLTF_BUDGET_VERSION: "0.1.1 && evil" })
  );
});

test("formats Markdown table and escapes pipe characters", () => {
  const md = formatMarkdownSummary(
    [
      {
        file: "models/a|b.glb",
        pass: false,
        violations: [{ rule: "maxTriangles", actual: 50000, limit: 25000, message: "triangles 50,000 exceeds budget 25,000" }],
        stats: {
          triangles: 50000,
          drawCalls: 2,
          materials: 1,
          textures: 0,
          textureGpuBytes: 0,
          fileBytes: 1024 * 1024,
        },
      },
    ],
    "web-mobile"
  );
  assert.ok(md.includes(COMMENT_MARKER));
  assert.ok(md.includes("models/a\\|b.glb"));
  assert.ok(md.includes("Budget Violations"));
});

test("runAction writes summary, outputs, and respects fail-on-error", async (t) => {
  const ws = mkdtempSync(join(tmpdir(), "gltf-action-test-"));
  t.after(() => rmSync(ws, { recursive: true, force: true }));

  mkdirSync(join(ws, "models"));
  writeFileSync(join(ws, "models", "hero.glb"), createMinimalGlb(2));
  const outFile = join(ws, "github_output.txt");
  const sumFile = join(ws, "github_summary.md");

  // Self-contained fake gltf-budget CLI if sibling repo is absent on CI runners
  const localRepoCli = resolve(
    "R:/TEST/Npm package creation/vite-plugin-gltf-budget/node_modules/gltf-budget/dist/cli.js"
  );
  const mockCliPath = join(ws, "mock-gltf-budget.mjs");
  writeFileSync(
    mockCliPath,
    `import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const target = args[0];
const stat = statSync(target);
const files = stat.isDirectory() ? readdirSync(target).map((f) => join(target, f)) : [target];
const results = files.map((file) => {
  const isHeavy = file.endsWith("heavy.glb");
  const triangles = isHeavy ? 105000 : 2;
  const pass = !isHeavy;
  return {
    file,
    pass,
    violations: pass ? [] : [{ rule: "maxTriangles", actual: 105000, limit: 100000, message: "triangles 105,000 exceeds budget 100,000" }],
    stats: { triangles, drawCalls: 1, materials: 1, textures: 0, textureGpuBytes: 0, fileBytes: statSync(file).size },
  };
});
console.log(JSON.stringify({ passed: results.every((r) => r.pass), results }));
`,
    "utf8"
  );
  const { existsSync } = await import("node:fs");
  const cliToUse = existsSync(localRepoCli) ? localRepoCli : mockCliPath;

  const codePass = await runAction(
    {
      GITHUB_WORKSPACE: ws,
      GITHUB_OUTPUT: outFile,
      GITHUB_STEP_SUMMARY: sumFile,
      INPUT_PATHS: "models",
      INPUT_PRESET: "web-mobile",
      INPUT_COMMENT_PR: "false",
    },
    cliToUse
  );

  assert.equal(codePass, 0);
  const outputs = readFileSync(outFile, "utf8");
  assert.match(outputs, /passed=true/);
  assert.match(outputs, /checked-count=1/);
  assert.match(outputs, /failed-count=0/);
  assert.match(readFileSync(sumFile, "utf8"), /hero\.glb/);

  writeFileSync(join(ws, "models", "heavy.glb"), createMinimalGlb(105000));
  const codeFail = await runAction(
    {
      GITHUB_WORKSPACE: ws,
      INPUT_PATHS: "models/heavy.glb",
      INPUT_PRESET: "web-mobile",
      INPUT_FAIL_ON_ERROR: "true",
      INPUT_COMMENT_PR: "false",
    },
    cliToUse
  );
  assert.equal(codeFail, 1);

  const codeWarnOnly = await runAction(
    {
      GITHUB_WORKSPACE: ws,
      INPUT_PATHS: "models/heavy.glb",
      INPUT_PRESET: "web-mobile",
      INPUT_FAIL_ON_ERROR: "false",
      INPUT_COMMENT_PR: "false",
    },
    cliToUse
  );
  assert.equal(codeWarnOnly, 0);
});

test("upsertPrComment creates and updates sticky PR comment", async (t) => {
  let savedMethod = "";
  let savedBody = "";
  let comments: Array<{ id: number; body: string }> = [];

  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET") {
        res.end(JSON.stringify(comments));
        return;
      }
      savedMethod = req.method ?? "";
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { body: string };
      savedBody = parsed.body;
      comments = [{ id: 42, body: savedBody }];
      res.end(JSON.stringify({ id: 42 }));
    });
  });

  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => server.close());

  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const ws = mkdtempSync(join(tmpdir(), "gltf-action-pr-"));
  t.after(() => rmSync(ws, { recursive: true, force: true }));

  const eventFile = join(ws, "event.json");
  writeFileSync(eventFile, JSON.stringify({ pull_request: { number: 7 } }));

  const env: NodeJS.ProcessEnv = {
    GITHUB_WORKSPACE: ws,
    GITHUB_REPOSITORY: "rasmis1235/demo",
    GITHUB_EVENT_PATH: eventFile,
    GITHUB_API_URL: `http://127.0.0.1:${addr.port}`,
    INPUT_GITHUB_TOKEN: "test-token",
    INPUT_COMMENT_PR: "true",
  };
  const inputs = readInputs(env);

  await upsertPrComment(`${COMMENT_MARKER}\nFirst`, inputs, env);
  assert.equal(savedMethod, "POST");
  assert.match(savedBody, /First/);

  await upsertPrComment(`${COMMENT_MARKER}\nUpdated`, inputs, env);
  assert.equal(savedMethod, "PATCH");
  assert.match(savedBody, /Updated/);
});
