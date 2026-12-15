// Builds the programs that the desktop app runs as utility processes into CommonJS files in electron/host: the native
// kernel host (src/nativehost.ts) as kernel-host.cjs, and a helper of the scaled model (src/modelhost.ts) as
// model-host.cjs. Code the two share goes into a file of its own beside them.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: "electron/host",
    emptyOutDir: true,
    target: "node20",
    minify: false,
    rollupOptions: {
      input: { "kernel-host": "src/nativehost.ts", "model-host": "src/modelhost.ts" },
      output: { format: "cjs", entryFileNames: "[name].cjs", chunkFileNames: "[name]-[hash].cjs" },
    },
  },
  ssr: { noExternal: true },
});
