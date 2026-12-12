import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const DEV_SAVE_JSON_ALLOWLIST = new Set([
  "info.json",
  "subtitles.json",
  "playRule.json",
  "bokeh.json",
  "glitter.json",
]);
const DEV_SAVE_PNG_RE = /^masks\/[a-zA-Z0-9_-]+\.png$/;
const MAX_DEV_BODY_BYTES = 5 * 1024 * 1024;

function devSavePlugin() {
  const publicDir = fileURLToPath(new URL("./public", import.meta.url));
  const sendJson = (res, status, data) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
  };

  return {
    name: "dev-save-middleware",
    configureServer(server) {
      server.middlewares.use("/__dev/save", (req, res) => {
        if (req.method !== "POST") {
          return sendJson(res, 400, { ok: false, error: "POST required" });
        }

        let size = 0;
        let aborted = false;
        const chunks = [];
        req.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_DEV_BODY_BYTES) {
            aborted = true;
            sendJson(res, 400, { ok: false, error: "Payload too large" });
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on("error", (err) => {
          if (!aborted) sendJson(res, 400, { ok: false, error: err.message });
        });
        req.on("end", () => {
          if (aborted) return;
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            const relPath = typeof body?.path === "string" ? body.path.trim() : "";
            const isJson = DEV_SAVE_JSON_ALLOWLIST.has(relPath);
            const isPng = DEV_SAVE_PNG_RE.test(relPath);
            if (
              !relPath ||
              relPath.startsWith("/") ||
              relPath.includes("\\") ||
              relPath.includes("..") ||
              (!isJson && !isPng)
            ) {
              return sendJson(res, 400, { ok: false, error: `Disallowed path: ${relPath}` });
            }

            const targetPath = path.resolve(publicDir, relPath);
            const publicPrefix = publicDir.endsWith(path.sep) ? publicDir : `${publicDir}${path.sep}`;
            if (!targetPath.startsWith(publicPrefix)) {
              return sendJson(res, 400, { ok: false, error: "Path escapes public/" });
            }

            let outBuf;
            if (isJson) {
              if (body.content === undefined) {
                return sendJson(res, 400, { ok: false, error: "Missing JSON content" });
              }
              const parsed =
                typeof body.content === "string" ? JSON.parse(body.content) : body.content;
              if (!parsed || typeof parsed !== "object") {
                return sendJson(res, 400, { ok: false, error: "Invalid JSON object" });
              }
              outBuf = Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, "utf8");
            } else {
              const rawUrl = typeof body.dataUrl === "string" ? body.dataUrl : "";
              if (!rawUrl.startsWith("data:image/png;base64,")) {
                return sendJson(res, 400, { ok: false, error: "Invalid PNG dataUrl" });
              }
              outBuf = Buffer.from(rawUrl.slice("data:image/png;base64,".length), "base64");
              if (outBuf.length < 8 || outBuf[0] !== 0x89 || outBuf[1] !== 0x50) {
                return sendJson(res, 400, { ok: false, error: "Corrupt PNG data" });
              }
            }

            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmpPath, outBuf);
            fs.renameSync(tmpPath, targetPath);
            return sendJson(res, 200, { ok: true, path: relPath });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err?.message || "Invalid request" });
          }
        });
      });

      const watchFiles = [...DEV_SAVE_JSON_ALLOWLIST].map((f) => path.resolve(publicDir, f));
      const watchSet = new Set(watchFiles.map((f) => f.toLowerCase()));
      const debounceTimers = new Map();
      server.watcher.add(watchFiles);
      const notifyJsonChange = (changedPath) => {
        if (!changedPath || changedPath.endsWith(".tmp")) return;
        const resolved = path.resolve(changedPath);
        if (!watchSet.has(resolved.toLowerCase())) return;
        const file = path.basename(resolved);
        clearTimeout(debounceTimers.get(file));
        debounceTimers.set(
          file,
          setTimeout(() => {
            debounceTimers.delete(file);
            server.ws.send({
              type: "custom",
              event: "dev:json-updated",
              data: { file },
            });
          }, 120),
        );
      };
      server.watcher.on("change", notifyJsonChange);
      server.watcher.on("add", notifyJsonChange);
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  base: "./",
  build: {
    chunkSizeWarningLimit: 1000,
  },
  plugins: [
    vue(),
    devSavePlugin(),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@js": fileURLToPath(new URL("./src/js", import.meta.url)),
    },
  },
});
