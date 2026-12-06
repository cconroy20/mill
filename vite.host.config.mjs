// Builds the native kernel host (src/nativehost.ts) into one CommonJS file that the desktop app runs as a
// utility process: electron/host/kernel-host.cjs.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  build: {
    ssr: "src/nativehost.ts",
    outDir: "electron/host",
    emptyOutDir: true,
    target: "node20",
    minify: false,
    rollupOptions: { output: { format: "cjs", entryFileNames: "kernel-host.cjs" } },
  },
  ssr: { noExternal: true },
});
