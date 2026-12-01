import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const repo = path.resolve(here, "../..");

// Serves e2e/harness with the app's sources; test audio lands in .audio (see global-setup).
export default defineConfig({
  root: here,
  publicDir: path.join(here, ".audio"),
  plugins: [react()],
  resolve: { alias: { "@": path.join(repo, "src") } },
  server: { port: 5199, strictPort: true, fs: { allow: [repo] } },
});
