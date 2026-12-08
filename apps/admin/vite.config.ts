import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5173,
    // Lokale Entwicklung: API läuft über `pnpm dev:api` (wrangler dev, Port 8787)
    proxy: { "/api": "http://localhost:8787" },
  },
});
