// The pieces of a scaled model and their 3MF file are made here, away from the window: a large assembly takes a
// minute. In: { job: ModelJob, bed, title, helpers, from, ports }, where `helpers` is the number of helpers on other
// cores to start as workers (modelpool.ts; 0 for none), `ports` the ports to helpers in processes of their own
// (modelhost.ts; the desktop app), used in place of workers, and `from` the number of triangles from which a piece's
// tests are shared. Out: { kind: "progress", piece, of, step } as each piece and each step of a piece begins (a
// ModelStep, or "file" as the file is written), then { kind: "done", pieces, plates, data, dropped, cut, slabbed,
// joined, bars, tied, hidden } (the pieces without their meshes, the number of parts in the small loose pieces left out,
// the pieces cut into sections, the pieces cut across into flat slabs, the hardware and small parts kept where they join
// others, the bars across gaps, the loose parts tied to the rest with the rods that tie them, and the placements and
// outlines left out as hidden inside their pieces) or
// { kind: "error", message }. Along the way the worker may post { kind: "need", parts } for the meshes of joiners that
// may join two solids; the window answers { kind: "meshes", meshes }. The window reports a helper process that stopped
// with { kind: "stopped", index, code }, `index` the helper's place among the ports; the work of the helpers that stop
// is done here.
import { makePieces, modelFile } from "./modelpieces.ts";
import type { ModelJob } from "./modelpieces.ts";
import { modelPool } from "./modelpool.ts";
import type { HelperWorker, ModelHelp } from "./modelpool.ts";
import type { Mesh } from "./printcheck.ts";

/** The answer awaited to the last request for meshes. */
let answer: ((meshes: [string, Mesh][]) => void) | null = null;

const need = (parts: string[]) =>
  new Promise<[string, Mesh][]>((resolve) => {
    answer = resolve;
    self.postMessage({ kind: "need", parts });
  });

/** The word that a helper process stopped, by the helper's place among the ports. */
const lost = new Map<number, (code: number) => void>();

/**
 * A helper in a process of its own, behind a port. A port of the desktop app takes no buffers handed over, so each
 * message is copied, and the buffers stay with this worker.
 */
function portHelper(port: MessagePort, k: number): HelperWorker {
  const h: HelperWorker = {
    onmessage: null,
    onerror: null,
    postMessage: (msg: unknown) => port.postMessage(msg),
    terminate: () => port.close(),
  };
  port.onmessage = (ev) => h.onmessage?.(ev);
  lost.set(k, (code) => h.onerror?.(new ErrorEvent("error", { message: `A helper of the model stopped (exit code ${code})` })));
  return h;
}

self.onmessage = async (ev: MessageEvent) => {
  if (ev.data?.kind === "meshes") {
    const done = answer;
    answer = null;
    done?.(ev.data.meshes);
    return;
  }
  if (ev.data?.kind === "stopped") return void lost.get(ev.data.index)?.(ev.data.code);
  const { job, bed, title, helpers, from, ports } = ev.data as { job: ModelJob; bed: [number, number]; title: string; helpers?: number; from?: number; ports?: MessagePort[] };
  // A browser that starts no worker from a worker leaves the work to this one.
  let help: ModelHelp | undefined;
  try {
    if (ports?.length) help = modelPool(ports.length, from ?? 0, (k) => portHelper(ports[k], k));
    else if (helpers && typeof Worker !== "undefined") help = modelPool(helpers, from ?? 0);
  } catch {
    help = undefined;
  }
  try {
    const { made, dropped, cut, slabbed, joined, bars, tied, hidden } = await makePieces(job, (piece, of, step) => self.postMessage({ kind: "progress", piece, of, step }), need, help);
    // The helpers stop before the file is written, which they take no part in.
    help?.close();
    if (job.bar) made.push({ ...job.bar, fits: true, loose: false });
    self.postMessage({ kind: "progress", piece: job.pieces.length, of: job.pieces.length, step: "file" });
    const { data, plates } = await modelFile(made, bed, title);
    const pieces = made.map((m) => ({ name: m.name, size: m.size, fits: m.fits, loose: m.loose }));
    self.postMessage({ kind: "done", pieces, plates, data, dropped, cut, slabbed, joined, bars, tied, hidden }, { transfer: [data] });
  } catch (err: any) {
    self.postMessage({ kind: "error", message: String(err?.message ?? err) });
  } finally {
    help?.close();
  }
};
