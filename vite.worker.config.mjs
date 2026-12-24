// Builds the worker thread of the finite-element analysis (src/feworker.ts) into electron/host/fe-worker.cjs, one file
// with no chunks: the kernel process reads it as text and runs it as a worker (fepool.ts). Run after
// vite.host.config.mjs, which empties the folder.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: "electron/host",
    emptyOutDir: false,
    target: "node20",
    minify: false,
    rollupOptions: {
      input: { "fe-worker": "src/feworker.ts" },
      output: { format: "cjs", entryFileNames: "[name].cjs", inlineDynamicImports: true },
    },
  },
  ssr: { noExternal: true },
});
