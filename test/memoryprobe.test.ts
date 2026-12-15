// Memory over many rebuilds on the WebAssembly kernel. Skipped unless MILL_MEMORY_PROBE=1.
//   MILL_MEMORY_PROBE=1 node --test test/memoryprobe.test.ts
// Options: MILL_MEMORY_N (rebuilds, 1500), MILL_MEMORY_TURN=1 (a turn of the event loop after each rebuild, as in the app),
// MILL_MEMORY_GC=1 (collect after each rebuild; run the file with node --expose-gc, not node --test),
// MILL_MEMORY_VARY=0 (the same part each time) and MILL_MEMORY_NOFILLET=1 (leave out the fillet rebuild).
import { test, before } from "node:test";
import { initKernel, NATIVE } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const mb = (n: number) => Math.round(n / 1048576);

test("memory of the WebAssembly kernel over many rebuilds", { skip: process.env.MILL_MEMORY_PROBE !== "1" || NATIVE }, async () => {
  const n = Number(process.env.MILL_MEMORY_N || 1500);
  const turn = process.env.MILL_MEMORY_TURN === "1";
  const gc = process.env.MILL_MEMORY_GC === "1" ? (globalThis as any).gc : null;
  const eng = new Engine();
  const oc: any = (R as any).getOC();
  const heap = () => oc.wasmMemory.buffer.byteLength as number;
  const start = heap();
  let peak = start;
  for (let i = 0; i < n; i++) {
    const w = 40 + (process.env.MILL_MEMORY_VARY === "0" ? 0 : i % 7);
    const feats: Feature[] = [
      { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 20 }, { type: "circle", x: 5, y: 0, r: 3 }, { type: "poly", pts: [[-30, -5], [-25, -5], [-25, 5], [-30, 5]] }] },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
    ];
    let r = eng.rebuild(feats);
    const vertical = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9).slice(0, 2);
    feats.push({ id: "f", type: "fillet", name: "f", radius: 1 + (process.env.MILL_MEMORY_VARY === "0" ? 0 : (i % 3) * 0.1), edges: vertical.map((e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj })) });
    if (process.env.MILL_MEMORY_NOFILLET !== "1") r = eng.rebuild(feats);
    if (gc) gc();
    if (turn) await new Promise((res) => setImmediate(res));
    peak = Math.max(peak, heap());
    if ((i + 1) % 100 === 0) console.log(`rebuild ${i + 1}: WebAssembly memory ${mb(heap())} MB, process ${mb(process.memoryUsage().rss)} MB`);
  }
  console.log(`start ${mb(start)} MB, end ${mb(heap())} MB, peak ${mb(peak)} MB (turn ${turn}, collect ${!!gc})`);
  eng.dispose();
});
