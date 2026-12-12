import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const templatePath = path.join(rootDir, "project.template.json");

const printHelp = () => {
  console.log(`Usage: node scripts/sync-engine.mjs [options]

Options:
  --target <dir>   Root directory containing Wallpaper Engine project subfolders
                   (falls back to WE_PROJECTS_DIR in env or .env.local)
  --only <csv>     Comma-separated subfolder names to sync
  --merge-props    Add missing general.properties keys from project.template.json
                   without altering existing values or metadata
  --dry-run        Print planned changes without writing files
  --help, -h       Show this help message`);
};

const readEnvLocal = () => {
  const envPath = path.join(rootDir, ".env.local");
  if (!fs.existsSync(envPath)) return "";
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    if (k === "WE_PROJECTS_DIR") {
      return trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return "";
};

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  printHelp();
  process.exit(0);
}

let targetArg = "";
let onlyArg = "";
let dryRun = false;
let mergeProps = false;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--dry-run") {
    dryRun = true;
  } else if (arg === "--merge-props") {
    mergeProps = true;
  } else if (arg === "--target" && args[i + 1]) {
    targetArg = args[++i];
  } else if (arg.startsWith("--target=")) {
    targetArg = arg.slice("--target=".length);
  } else if (arg === "--only" && args[i + 1]) {
    onlyArg = args[++i];
  } else if (arg.startsWith("--only=")) {
    onlyArg = arg.slice("--only=".length);
  }
}

const targetRoot = path.resolve(targetArg || process.env.WE_PROJECTS_DIR || readEnvLocal() || "");
if (!targetArg && !process.env.WE_PROJECTS_DIR && !readEnvLocal()) {
  console.error("[sync-engine] Missing --target <dir> or WE_PROJECTS_DIR env/.env.local");
  process.exit(1);
}
if (!fs.existsSync(targetRoot) || !fs.statSync(targetRoot).isDirectory()) {
  console.error(`[sync-engine] Target directory not found: ${targetRoot}`);
  process.exit(1);
}

const distIndex = path.join(distDir, "index.html");
const distAssets = path.join(distDir, "assets");
if (!fs.existsSync(distIndex) || !fs.existsSync(distAssets)) {
  console.error("[sync-engine] Missing dist/index.html or dist/assets/. Run npm run build first.");
  process.exit(1);
}

const onlySet = onlyArg
  ? new Set(onlyArg.split(",").map((s) => s.trim()).filter(Boolean))
  : null;

const isWeTarget = (dir) =>
  ["project.json", "info.json", "playRule.json"].every((f) => fs.existsSync(path.join(dir, f)));

const targets = fs
  .readdirSync(targetRoot, { withFileTypes: true })
  .filter((d) => d.isDirectory() && (!onlySet || onlySet.has(d.name)))
  .map((d) => ({ name: d.name, dir: path.join(targetRoot, d.name) }))
  .filter((t) => isWeTarget(t.dir));

if (targets.length === 0) {
  console.warn(`[sync-engine] No matching Wallpaper Engine project folders in ${targetRoot}`);
  process.exit(0);
}

const templateProps =
  mergeProps && fs.existsSync(templatePath)
    ? JSON.parse(fs.readFileSync(templatePath, "utf8"))?.general?.properties || {}
    : null;

const optionalEngineFiles = ["css/base.css", "js/spine-webgl-4.2.js"].filter((rel) =>
  fs.existsSync(path.join(distDir, rel)),
);

for (const { name, dir } of targets) {
  const targetAssets = path.join(dir, "assets");
  const targetIndex = path.join(dir, "index.html");
  let addedProps = [];

  if (mergeProps && templateProps) {
    const projFile = path.join(dir, "project.json");
    const projJson = JSON.parse(fs.readFileSync(projFile, "utf8"));
    if (projJson?.general?.properties && typeof projJson.general.properties === "object") {
      for (const [key, def] of Object.entries(templateProps)) {
        if (!(key in projJson.general.properties)) {
          addedProps.push(key);
          if (!dryRun) projJson.general.properties[key] = structuredClone(def);
        }
      }
      if (!dryRun && addedProps.length > 0) {
        fs.writeFileSync(projFile, `${JSON.stringify(projJson, null, 2)}\n`, "utf8");
      }
    }
  }

  if (!dryRun) {
    fs.rmSync(targetAssets, { recursive: true, force: true });
    fs.cpSync(distAssets, targetAssets, { recursive: true });
    fs.copyFileSync(distIndex, targetIndex);
    for (const rel of optionalEngineFiles) {
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(distDir, rel), dst);
    }
  }

  const propNote = mergeProps ? `, +${addedProps.length} props${addedProps.length ? ` (${addedProps.join(",")})` : ""}` : "";
  console.log(
    `[sync-engine] ${dryRun ? "[dry-run] " : ""}${name}: index.html + assets/ + ${optionalEngineFiles.length} runtime file(s)${propNote}`,
  );
}
