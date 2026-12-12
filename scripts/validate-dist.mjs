import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const bridgePath = path.join(rootDir, "src", "composables", "useWallpaperBridge.js");

const strict = process.argv.includes("--strict");
const HIDDEN_BRIDGE_PROPS = new Set([
  "ba_click_fx_click",
  "ba_click_fx_trail",
  "subtitle_pos_x",
  "subtitle_pos_y",
]);
const errors = [];
const warnings = [];

const err = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const existsFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();

const indexPath = path.join(distDir, "index.html");
const projectPath = path.join(distDir, "project.json");
const assetsDir = path.join(distDir, "assets");

if (!existsFile(indexPath)) err("Missing dist/index.html");
if (!existsFile(projectPath)) err("Missing dist/project.json");
if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory() || fs.readdirSync(assetsDir).length === 0) {
  err("Missing or empty dist/assets/");
}

if (existsFile(indexPath)) {
  const html = fs.readFileSync(indexPath, "utf8");
  const refRegex = /<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of html.matchAll(refRegex)) {
    const rawRef = match[1].trim();
    if (!rawRef || rawRef.startsWith("data:") || rawRef.startsWith("#")) continue;
    if (/^(?:https?:)?\/\//i.test(rawRef)) {
      err(`External CDN ref in dist/index.html: ${rawRef}`);
      continue;
    }
    const cleanRef = rawRef.split(/[?#]/)[0];
    const resolved = path.resolve(distDir, cleanRef);
    if (!resolved.startsWith(distDir) || !existsFile(resolved)) {
      err(`Missing asset referenced in dist/index.html: ${rawRef}`);
    }
  }
}

if (existsFile(projectPath)) {
  let projectJson = null;
  try {
    projectJson = JSON.parse(fs.readFileSync(projectPath, "utf8"));
  } catch (e) {
    err(`Invalid JSON in dist/project.json: ${e.message}`);
  }
  if (projectJson) {
    if (projectJson.file !== "index.html") {
      err(`dist/project.json "file" must be "index.html" (got ${JSON.stringify(projectJson.file)})`);
    }
    const props = projectJson?.general?.properties;
    if (!props || typeof props !== "object" || Array.isArray(props)) {
      err("dist/project.json general.properties must be an object");
    } else if (existsFile(bridgePath)) {
      const bridgeSrc = fs.readFileSync(bridgePath, "utf8");
      const usedKeys = new Set();
      for (const m of bridgeSrc.matchAll(/properties\.([a-zA-Z0-9_]+)\?\.value/g)) {
        usedKeys.add(m[1]);
      }
      const ppMapMatch = bridgeSrc.match(/const ppPropMap\s*=\s*\{([\s\S]*?)\};/);
      if (ppMapMatch) {
        for (const m of ppMapMatch[1].matchAll(/([a-zA-Z0-9_]+)\s*:/g)) {
          usedKeys.add(m[1]);
        }
      }
      for (const key of usedKeys) {
        if (!HIDDEN_BRIDGE_PROPS.has(key) && !(key in props)) {
          warn(`dist/project.json missing bridge property: ${key}`);
        }
      }
    }
    if (typeof projectJson.title === "string" && projectJson.title.includes("[NAME]")) {
      warn('dist/project.json "title" contains "[NAME]" placeholder');
    }
    if (typeof projectJson.description === "string" && projectJson.description.includes("[NAME]")) {
      warn('dist/project.json "description" contains "[NAME]" placeholder');
    }
  }
}

const infoPath = path.join(distDir, "info.json");
if (existsFile(infoPath)) {
  try {
    const infoJson = JSON.parse(fs.readFileSync(infoPath, "utf8"));
    const entries = infoJson && typeof infoJson === "object" ? Object.values(infoJson) : [];
    if (entries.length > 0) {
      const resources = new Set();
      for (const entry of entries) {
        if (!entry || typeof entry !== "object") continue;
        const resId = entry.resourceId || entry.sid;
        if (resId) resources.add(`${resId}_home`);
        if (entry.extraScenes && typeof entry.extraScenes === "object") {
          for (const sceneKey of Object.keys(entry.extraScenes)) resources.add(sceneKey);
        }
        if (Array.isArray(entry.postProcessFiles)) {
          for (const ppUrl of entry.postProcessFiles) {
            const m = String(ppUrl || "").match(/^\.?\/?effects\/(?:([^/]+)\/)?([^/]+\.json)$/i);
            if (!m) continue;
            const fileName = m[2];
            const sidDir = m[1] || entry.resourceId || entry.sid;
            const candidates = [
              path.resolve(distDir, ppUrl),
              path.join(distDir, "effects", fileName),
              ...(sidDir ? [path.join(distDir, "effects", sidDir, fileName)] : []),
            ];
            if (!candidates.some((p) => existsFile(p))) {
              warn(`Missing postProcess file in dist/: ${ppUrl}`);
            }
          }
        }
      }
      for (const resName of resources) {
        const skelPath = path.join(distDir, `${resName}.skel`);
        const atlasPath = path.join(distDir, `${resName}.atlas`);
        if (!existsFile(skelPath)) err(`Missing Spine skeleton in dist/: ${resName}.skel`);
        if (!existsFile(atlasPath)) {
          err(`Missing Spine atlas in dist/: ${resName}.atlas`);
        } else {
          const atlasLines = fs.readFileSync(atlasPath, "utf8").split(/\r?\n/);
          for (const line of atlasLines) {
            const trimmed = line.trim();
            if (/^[^:]+\.png$/i.test(trimmed)) {
              const pagePath = path.join(distDir, trimmed);
              if (!existsFile(pagePath)) {
                err(`Missing atlas page in dist/: ${trimmed} (from ${resName}.atlas)`);
              }
            }
          }
        }
      }
    }
  } catch (e) {
    err(`Invalid JSON in dist/info.json: ${e.message}`);
  }
}

for (const w of warnings) console.warn(`[validate-dist] WARN: ${w}`);
for (const e of errors) console.error(`[validate-dist] ERROR: ${e}`);

const failed = errors.length > 0 || (strict && warnings.length > 0);
console.log(
  `[validate-dist] ${failed ? "FAILED" : "PASS"} (${errors.length} errors, ${warnings.length} warnings${strict ? ", strict" : ""})`,
);
process.exit(failed ? 1 : 0);
