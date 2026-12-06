// Writes test/fixtures/vblock.mill: a small V-block of our own design, saved as an imported STEP solid, for the
// tests that need a part with no feature history. Run: node test/fixtures/make-vblock.ts
import fs from "node:fs";
import { initKernel } from "../setup.ts";
import { Engine } from "../../src/engine.ts";
import type { Feature, PartDocument } from "../../src/model.ts";

await initKernel();
// The outline of the block seen from the end: 30 wide and 20 high, with a 90 degree V cut 8 deep in the top.
const features: Feature[] = [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "poly", pts: [[-15, 0], [15, 0], [15, 20], [8, 20], [0, 12], [-8, 20], [-15, 20]] }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 50, op: "add" },
] as Feature[];
const eng = new Engine();
await eng.prepare(features);
// Every edge of the block is beveled, as on a machined part.
const sig = (e: any) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
features.push({ id: "c", type: "chamfer", name: "Chamfer 1", distance: 0.8, edges: eng.rebuild(features).edges.filter((e: any) => !e.seam).map(sig) } as Feature);
const r = eng.rebuild(features);
if (Object.keys(r.errors).length) throw new Error(JSON.stringify(r.errors));
const data = await eng.exportSTEP().text();
const doc: PartDocument = { format: "mill-part", version: 1, name: "V-block", units: "mm", features: [{ id: "im_default", type: "import", name: "Import 1", format: "step", data }] as Feature[] };
fs.writeFileSync(new URL("./vblock.mill", import.meta.url), JSON.stringify(doc));
console.log(`faces ${r.faces.length}, volume ${r.volume.toFixed(1)} mm3, box ${r.bbox!.min.map((v) => +v.toFixed(2))} to ${r.bbox!.max.map((v) => +v.toFixed(2))}, ${(data.length / 1024).toFixed(0)} kB`);
