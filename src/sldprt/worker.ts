// SolidWorks parts are converted here, away from the page: a part with many blends takes a few seconds.
// In: { id, name, bytes }. Out: { id, ok: true, step, warnings, surfaces } or { id, ok: false, code, message }.
import { sldprtToStep } from "./index.ts";

self.onmessage = (ev: MessageEvent) => {
  const { id, name, bytes } = ev.data as { id: number; name: string; bytes: Uint8Array };
  try {
    const r = sldprtToStep(bytes, name);
    self.postMessage({ id, ok: true, step: r.step, warnings: r.warnings, surfaces: r.surfaces });
  } catch (err: any) {
    self.postMessage({ id, ok: false, code: err?.code ?? "convert_failed", message: String(err?.message ?? err) });
  }
};
