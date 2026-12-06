// Writes test/fixtures/blocks.step: an assembly of three solids, two blocks of 30 x 20 x 10 mm and a round pin of
// 6 mm by 25 mm, each a named product. Used for STEP files read from disk into the geometry cache.
// Run: MILL_KERNEL=native node test/fixtures/make-blocks.ts
import fs from "node:fs";
import { R } from "../../src/kernel/index.ts";
import { initKernel } from "../setup.ts";
import { Engine } from "../../src/engine.ts";

await initKernel();
const block = (x: number) => R.makeBox([x, 0, 0], [x + 30, 20, 10]);
const eng = new Engine();
eng.rebuild([
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 3, y: 43, r: 3 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 25, op: "add" },
]);
const pin = eng.body;
const blob: Blob = R.exportSTEP([
  { shape: block(0), name: "Block" },
  { shape: block(50), name: "Block" },
  { shape: pin, name: "Pin" },
]);
const text = await blob.text();
fs.writeFileSync(new URL("./blocks.step", import.meta.url), text);
console.log(`blocks.step: ${text.length} characters`);
