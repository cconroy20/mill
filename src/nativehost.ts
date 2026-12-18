// The native geometry kernel in a process of its own (an Electron utility process). The desktop app hands this
// process one end of a message channel; the window holds the other end and sends the same requests a web worker
// would get (kernelhost.ts).
import { createRequire } from "node:module";
import { useNativeKernel } from "./kernel/index.ts";
import { setMeshInParallel } from "./kernel/native.ts";
import { answer, useDiskCache, useMesher } from "./kernelhost.ts";
import { meshWithGmsh } from "./gmsh.ts";
import { setRefLoader } from "./engine.ts";
import { hasRefs, loadRef, meshGet, meshPut, splitSTEPFile } from "./geomcache.ts";

const ready = (async () => {
  const addon = process.env.MILL_KERNEL_ADDON;
  if (!addon) throw new Error("The native kernel was not found");
  useNativeKernel(createRequire(__filename)(addon));
  if (process.env.MILL_KERNEL_HELPER) setMeshInParallel(false);
  // The finite-element analysis meshes the part with gmsh, a program of its own (gmsh.ts).
  useMesher(meshWithGmsh);
  // The geometry cache on disk: parts of large STEP files, and the builds of parts for display.
  if (process.env.MILL_CACHE_DIR) {
    setRefLoader(loadRef);
    useDiskCache({ splitSTEPFile, meshGet, meshPut, hasRefs });
  }
})();
// A kernel that cannot load is reported with the first request; the window then falls back to the WebAssembly kernel.
ready.catch(() => {});

const parent: any = (process as any).parentPort;
parent.on("message", (ev: any) => {
  const [port] = ev.ports;
  if (!port) return;
  port.on("message", async (m: any) => {
    const { reply } = await answer(ready, m.data, (progress) => port.postMessage({ id: m.data?.id, progress }));
    port.postMessage(reply);
  });
  // A kernel of one job ends when the window closes its end of the channel (or the window goes away).
  if (process.env.MILL_KERNEL_ONCE) port.on("close", () => process.exit(0));
  port.start();
});
