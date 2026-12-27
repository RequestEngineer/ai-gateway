import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL(".", import.meta.url));
const target = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3000";
export default defineConfig({
  root,
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(
      ["/api", "/v1", "/media", "/health"].map((prefix) => [
        prefix,
        { target, changeOrigin: false },
      ]),
    ),
  },
});
