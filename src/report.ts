export const COMMENT_MARKER = "<!-- gltf-budget-action -->";

export interface BudgetViolation {
  rule: string;
  actual: number | string;
  limit: number | string | boolean;
  subject?: string;
  message: string;
}

export interface GltfAssetEntry {
  file: string;
  pass: boolean;
  violations: BudgetViolation[];
  warnings?: string[];
  stats: {
    triangles: number;
    drawCalls: number;
    materials: number;
    textures: number;
    maxTextureSize?: number | null;
    textureGpuBytes: number;
    fileBytes: number;
  };
}

export interface GltfBudgetCliSummary {
  passed?: boolean;
  results?: GltfAssetEntry[];
}

export function normalizeCliJsonOutput(rawJson: string): GltfAssetEntry[] {
  const parsed: unknown = JSON.parse(rawJson);
  if (Array.isArray(parsed)) {
    return parsed as GltfAssetEntry[];
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj["results"])) {
      return obj["results"] as GltfAssetEntry[];
    }
    if (typeof obj["file"] === "string" && obj["stats"]) {
      return [parsed as GltfAssetEntry];
    }
  }
  throw new Error("Unexpected gltf-budget JSON output structure");
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\r", " ").replaceAll("\n", " ");
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatMarkdownSummary(entries: readonly GltfAssetEntry[], preset: string): string {
  const passedCount = entries.filter((e) => e.pass).length;
  const failedCount = entries.length - passedCount;
  const statusIcon = failedCount === 0 ? "PASS" : "FAIL";

  const lines: string[] = [
    COMMENT_MARKER,
    `## gltf-budget Report (${statusIcon})`,
    "",
    `Preset: \`${escapeCell(preset)}\` | Checked: **${entries.length}** | Passed: **${passedCount}** | Failed: **${failedCount}**`,
    "",
  ];

  if (entries.length === 0) {
    lines.push("_No `.glb` or `.gltf` files were found in the configured paths._");
    return lines.join("\n");
  }

  lines.push(
    "| Status | File | Triangles | Draw Calls | Materials | Texture GPU | File Size |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const entry of entries) {
    const badge = entry.pass ? "PASS" : "FAIL";
    const s = entry.stats;
    lines.push(
      `| ${badge} | \`${escapeCell(entry.file)}\` | ${s.triangles.toLocaleString("en-US")} | ${s.drawCalls.toLocaleString("en-US")} | ${s.materials.toLocaleString("en-US")} | ${formatMiB(s.textureGpuBytes)} | ${formatMiB(s.fileBytes)} |`
    );
  }

  const failing = entries.filter((e) => !e.pass && e.violations.length > 0);
  if (failing.length > 0) {
    lines.push("", "### Budget Violations", "");
    for (const entry of failing) {
      lines.push(`- **\`${escapeCell(entry.file)}\`**`);
      for (const v of entry.violations) {
        lines.push(`  - ${escapeCell(v.message)}`);
      }
    }
  }

  return lines.join("\n");
}
