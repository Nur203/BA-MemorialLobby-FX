import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// https://vite.dev/config/
export default defineConfig({
  base: "./",
  build: {
    chunkSizeWarningLimit: 1000,
  },
  plugins: [
    vue(),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@assets": fileURLToPath(new URL("./src/assets", import.meta.url)),
      "@json": fileURLToPath(new URL("./src/assets/json", import.meta.url)),
      "@skel": fileURLToPath(new URL("./src/assets/skel", import.meta.url)),
      "@atlas": fileURLToPath(new URL("./src/assets/atlas", import.meta.url)),
      "@png": fileURLToPath(new URL("./src/assets/png", import.meta.url)),
      "@js": fileURLToPath(new URL("./src/js", import.meta.url)),
    },
  },
});
