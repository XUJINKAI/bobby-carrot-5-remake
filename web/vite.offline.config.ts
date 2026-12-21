import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    outDir: "../dist",
    emptyOutDir: false,
    lib: {
      entry: "src/offline/worker.ts",
      formats: ["iife"],
      name: "OfflineWorker",
      fileName: () => "sw.js",
    },
  },
});
