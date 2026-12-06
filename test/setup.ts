// Loads the geometry kernel in Node for the headless geometry tests: OpenCASCADE as WebAssembly, or the native
// add-on when MILL_KERNEL=native (build it first: cmake -S native -B native/build && cmake --build native/build).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import opencascade from "replicad-opencascadejs";
import { setOC } from "replicad";
import { useNativeKernel } from "../src/kernel/index.ts";

export const NATIVE = process.env.MILL_KERNEL === "native";
let ready: Promise<void> | null = null;

export function initKernel(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const require = createRequire(import.meta.url);
      if (NATIVE) {
        // MILL_KERNEL_ADDON names another copy of the add-on, such as the copy inside a packaged app.
        useNativeKernel(require(process.env.MILL_KERNEL_ADDON || "../native/build/millkernel.node"));
        return;
      }
      const wasmPath = require.resolve("replicad-opencascadejs/wasm");
      const OC = await (opencascade as any)({ wasmBinary: readFileSync(wasmPath) });
      setOC(OC);
    })();
  }
  return ready;
}
