// The pieces of a scaled model and their 3MF file are made here, away from the window: a large assembly takes a
// minute. In: { job: ModelJob, bed, title, helpers, from }, where `helpers` is the number of helpers on other cores
// (modelpool.ts; 0 for none) and `from` the number of triangles from which a piece's tests are shared. Out: { kind: "progress", piece, of, step } as each piece and each step of
// a piece begins (a ModelStep, or "file" as the file is written), then
// { kind: "done", pieces, plates, data, dropped, cut, joined, bars } (the pieces without their meshes, the number of
// parts in the small loose pieces left out, the pieces cut into sections, the hardware and small parts kept where they
// join others, and the bars across gaps) or { kind: "error", message }. Along the way the worker may post
// { kind: "need", parts } for the meshes of joiners that may join two solids; the window answers { kind: "meshes", meshes }.
import { makePieces, modelFile } from "./modelpieces.ts";
import type { ModelJob } from "./modelpieces.ts";
import { modelPool } from "./modelpool.ts";
import type { ModelHelp } from "./modelpool.ts";
import type { Mesh } from "./printcheck.ts";

/** The answer awaited to the last request for meshes. */
let answer: ((meshes: [string, Mesh][]) => void) | null = null;

const need = (parts: string[]) =>
  new Promise<[string, Mesh][]>((resolve) => {
    answer = resolve;
    self.postMessage({ kind: "need", parts });
  });

self.onmessage = async (ev: MessageEvent) => {
  if (ev.data?.kind === "meshes") {
    const done = answer;
    answer = null;
    done?.(ev.data.meshes);
    return;
  }
  const { job, bed, title, helpers, from } = ev.data as { job: ModelJob; bed: [number, number]; title: string; helpers?: number; from?: number };
  // A browser that starts no worker from a worker leaves the work to this one.
  let help: ModelHelp | undefined;
  try {
    if (helpers && typeof Worker !== "undefined") help = modelPool(helpers, from ?? 0);
  } catch {
    help = undefined;
  }
  try {
    const { made, dropped, cut, joined, bars } = await makePieces(job, (piece, of, step) => self.postMessage({ kind: "progress", piece, of, step }), need, help);
    // The helpers stop before the file is written, which they take no part in.
    help?.close();
    self.postMessage({ kind: "progress", piece: job.pieces.length, of: job.pieces.length, step: "file" });
    const { data, plates } = await modelFile(made, bed, title);
    const pieces = made.map((m) => ({ name: m.name, size: m.size, fits: m.fits, loose: m.loose }));
    self.postMessage({ kind: "done", pieces, plates, data, dropped, cut, joined, bars }, { transfer: [data] });
  } catch (err: any) {
    self.postMessage({ kind: "error", message: String(err?.message ?? err) });
  } finally {
    help?.close();
  }
};
