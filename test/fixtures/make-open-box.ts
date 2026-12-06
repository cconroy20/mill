// Writes test/fixtures/open-box.step: five faces of a 40 x 20 x 10 block, a box without a lid. The file holds
// surfaces and no solid. Run: node test/fixtures/make-open-box.ts
import fs from "node:fs";
import { R } from "../../src/kernel/index.ts";
import { initKernel } from "../setup.ts";
import { Engine } from "../../src/engine.ts";
import type { Feature } from "../../src/model.ts";

await initKernel();
const feats: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
];
const eng = new Engine();
eng.rebuild(feats);
const text: string = await (R.makeCompound(eng.body.faces.slice(0, 5)).blobSTEP() as Blob).text();
fs.writeFileSync(new URL("./open-box.step", import.meta.url), text);
console.log(`open-box.step: ${text.length} characters`);
