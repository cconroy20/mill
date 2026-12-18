// Web worker hosting the geometry engine on the WebAssembly kernel, so rebuilds never block the interface.
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { setOC } from "replicad";
import { answer } from "./kernelhost.ts";

const ready = (async () => {
  const OC = await (opencascade as any)({ locateFile: () => wasmUrl });
  setOC(OC);
})();

self.onmessage = async (ev: MessageEvent) => {
  const { reply, transfer } = await answer(ready, ev.data, (progress) => (self as any).postMessage({ id: ev.data?.id, progress }));
  (self as any).postMessage(reply, transfer);
};
