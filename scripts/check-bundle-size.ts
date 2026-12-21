// Bundle-size budget check, run after `vite build` via Node's built-in type stripping.
// Gzips every dist/assets/*.js chunk, classifies it as globe, map or shell, prints a
// per-chunk table and exits 1 when any chunk exceeds its budget.
// Budgets (KB gzip) can be overridden for a one-off check with BUNDLE_BUDGET_<KIND>_KB.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

type ChunkKind = "shell" | "globe" | "map" | "submap";

const DEFAULT_BUDGETS_KB: Record<ChunkKind, number> = { shell: 110, globe: 280, map: 40, submap: 15 };
const ASSETS_DIR = join(process.cwd(), "dist", "assets");

function budgetFor(kind: ChunkKind): number {
  const override = process.env[`BUNDLE_BUDGET_${kind.toUpperCase()}_KB`];
  if (override === undefined || override === "") return DEFAULT_BUDGETS_KB[kind];
  const value = Number(override);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`Invalid BUNDLE_BUDGET_${kind.toUpperCase()}_KB value: "${override}"`);
    process.exit(2);
  }
  return value;
}

function classify(fileName: string): ChunkKind {
  if (fileName.startsWith("GlobeView")) return "globe";
  if (fileName.startsWith("MapView")) return "map";
  if (fileName.startsWith("SubmapOverlay")) return "submap";
  return "shell";
}

if (!existsSync(ASSETS_DIR)) {
  console.error(`No build output at ${ASSETS_DIR}. Run \`vite build\` first.`);
  process.exit(2);
}

const files = readdirSync(ASSETS_DIR)
  .filter((name) => name.endsWith(".js"))
  .sort();

if (files.length === 0) {
  console.error(`No .js chunks found in ${ASSETS_DIR}.`);
  process.exit(2);
}

const rows = files.map((name) => {
  const kind = classify(name);
  const gzipKb = gzipSync(readFileSync(join(ASSETS_DIR, name))).length / 1000; // kB = 1000 bytes, matching Vite's report
  const budgetKb = budgetFor(kind);
  return { name, kind, gzipKb, budgetKb, ok: gzipKb <= budgetKb };
});

const nameWidth = Math.max(5, ...rows.map((row) => row.name.length));
const header = `${"Chunk".padEnd(nameWidth)}  ${"Kind".padEnd(5)}  ${"Gzip KB".padStart(9)}  ${"Budget KB".padStart(9)}  Status`;
console.log(header);
console.log("-".repeat(header.length));
for (const row of rows) {
  console.log(
    `${row.name.padEnd(nameWidth)}  ${row.kind.padEnd(5)}  ${row.gzipKb.toFixed(1).padStart(9)}  ${row.budgetKb.toFixed(1).padStart(9)}  ${row.ok ? "OK" : "OVER"}`,
  );
}

const over = rows.filter((row) => !row.ok);
if (over.length > 0) {
  console.error(`\nBundle budget exceeded by ${over.length} chunk(s): ${over.map((row) => row.name).join(", ")}`);
  process.exit(1);
}
console.log("\nAll chunks within budget.");
