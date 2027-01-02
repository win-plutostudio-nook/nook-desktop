import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  // Vite must handle the PDF worker URL directly when serving the shared core.
  optimizeDeps: { exclude: ["nook-ai-core"] },
  plugins: [react()],
  clearScreen: false,
  build: {
    target: ["es2022", "safari15.5"],
    cssTarget: "safari15.5",
    rollupOptions: {
      output: { manualChunks: { markdown: ["react-markdown", "remark-gfm"] } },
    },
  },
});
