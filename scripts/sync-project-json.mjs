import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

const defaultsPath = path.join(rootDir, "wallpaper.defaults.json");
const templateProjectPath = path.join(rootDir, "project.template.json");
const rootProjectPath = path.join(rootDir, "project.json");
const publicProjectPath = path.join(rootDir, "public", "project.json");

const sourceProjectPath = fs.existsSync(templateProjectPath)
  ? templateProjectPath
  : fs.existsSync(rootProjectPath)
    ? rootProjectPath
    : publicProjectPath;

if (!fs.existsSync(sourceProjectPath)) {
  throw new Error(
    "project.template.json maupun project.json tidak ditemukan di root atau public/",
  );
}

const defaults = JSON.parse(fs.readFileSync(defaultsPath, "utf8"));
const projectJson = JSON.parse(fs.readFileSync(sourceProjectPath, "utf8"));

const properties = projectJson?.general?.properties;
if (!properties || typeof properties !== "object") {
  throw new Error("Struktur general.properties pada project.json tidak valid");
}

for (const [key, value] of Object.entries(defaults)) {
  if (properties[key] && typeof properties[key] === "object") {
    properties[key].value = value;
  }
}

const serialized = `${JSON.stringify(projectJson, null, 2)}\n`;
fs.writeFileSync(rootProjectPath, serialized, "utf8");
fs.mkdirSync(path.dirname(publicProjectPath), { recursive: true });
fs.writeFileSync(publicProjectPath, serialized, "utf8");

console.log(
  `[sync-project-json] Synced ${Object.keys(defaults).length} properties to project.json and public/project.json`,
);
