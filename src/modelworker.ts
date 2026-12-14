// The pieces of a scaled model and their 3MF file are made here, away from the window: a large assembly takes a
// minute. In: { job: ModelJob, bed, title }. Out: { kind: "progress", piece, of } as each piece starts, then
// { kind: "done", pieces, plates, data, dropped, cut, joined, bars } (the pieces without their meshes, the number of
// parts in the small loose pieces left out, the pieces cut into sections, the hardware and small parts kept where they
// join others, and the bars across gaps) or { kind: "error", message }. Along the way the worker may post
// { kind: "need", parts } for the meshes of joiners that may join two solids; the window answers { kind: "meshes", meshes }.
import { makePieces, modelFile } from "./modelpieces.ts";
import type { ModelJob } from "./modelpieces.ts";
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
  const { job, bed, title } = ev.data as { job: ModelJob; bed: [number, number]; title: string };
  try {
    const { made, dropped, cut, joined, bars } = await makePieces(job, (piece, of) => self.postMessage({ kind: "progress", piece, of }), need);
    const { data, plates } = await modelFile(made, bed, title);
    const pieces = made.map((m) => ({ name: m.name, size: m.size, fits: m.fits, loose: m.loose }));
    self.postMessage({ kind: "done", pieces, plates, data, dropped, cut, joined, bars }, { transfer: [data] });
  } catch (err: any) {
    self.postMessage({ kind: "error", message: String(err?.message ?? err) });
  }
};
