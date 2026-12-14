// STEP files that hold surfaces in place of solids: a closed skin becomes a solid (native kernel), and an open skin
// comes in as a surface body, for display, with no volume.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { R } from "../src/kernel/index.ts";
import { initKernel, NATIVE } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { splitSTEP } from "../src/asmkernel.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const block = (w: number, h: number, d: number): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add" },
];
const bodyOf = (f: Feature[]) => { const e = new Engine(); e.rebuild(f); return e.body; };
const stepOf = (shape: any): Promise<string> => (shape.blobSTEP() as Blob).text();
const build = async (text: string) => {
  const eng = new Engine();
  const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: text }];
  await eng.prepare(feats);
  return eng.rebuild(feats);
};

test("a file of faces that do not close opens as a surface body with no volume", async () => {
  // Five of the six faces of a block: a box without a lid.
  const faces: any[] = bodyOf(block(40, 20, 10)).faces;
  assert.equal(faces.length, 6);
  const text = await stepOf(R.makeCompound(faces.slice(0, 5)));
  assert.ok(!text.includes("MANIFOLD_SOLID_BREP"), "the file holds no solid");
  const r = await build(text);
  assert.deepEqual(r.errors, {});
  assert.equal(r.faces.length, 5);
  assert.equal(r.surface, true);
  assert.equal(r.volume, 0);
  assert.ok(r.mesh && r.mesh.indices.length >= 5 * 6, "the faces are drawn");
  assert.ok(r.bbox && Math.abs(r.bbox.max[0] - r.bbox.min[0] - 40) < 1e-6);
  // Laid on the ground by an Orient, the faces are still a surface body.
  const eng = new Engine();
  const laid: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: text }, { id: "o", type: "orient", name: "o", face: { c: r.faces[0].c, n: r.faces[0].n }, spin: 90 }];
  await eng.prepare(laid);
  const r2 = eng.rebuild(laid);
  assert.deepEqual(r2.errors, {});
  assert.equal(r2.surface, true);
  assert.equal(r2.volume, 0);
});

test("a file of loose faces that close is made a solid by the native kernel", async () => {
  const text = await stepOf(R.makeCompound(bodyOf(block(40, 20, 10)).faces));
  assert.ok(!text.includes("MANIFOLD_SOLID_BREP"));
  const r = await build(text);
  assert.deepEqual(r.errors, {});
  assert.equal(r.faces.length, 6);
  if (NATIVE) {
    assert.ok(!r.surface);
    assert.ok(Math.abs(r.volume - 8000) < 1e-6, `volume ${r.volume}`);
  } else {
    // The WebAssembly kernel does not sew: the faces stay a surface body.
    assert.equal(r.surface, true);
    assert.equal(r.volume, 0);
  }
});

test("a file of solids keeps its volume, as before", async () => {
  const r = await build(await stepOf(bodyOf(block(40, 20, 10))));
  assert.deepEqual(r.errors, {});
  assert.ok(!r.surface);
  assert.ok(Math.abs(r.volume - 8000) < 1e-6);
});

test("an assembly file with solids and a surface part: the surface part comes in as a part of its own", { skip: !NATIVE }, async () => {
  const a = bodyOf(block(40, 20, 10));
  const b = bodyOf(block(10, 10, 30)).translate([100, 0, 0]);
  const skin = R.makeCompound(bodyOf(block(20, 20, 5)).faces.slice(0, 5).map((f: any) => f.translate([0, 100, 0])));
  const split = await splitSTEP(await stepOf(R.makeCompound([a, b, skin])));
  assert.equal(split.surfaces, 1);
  assert.equal(split.places.length, 3);
  assert.equal(split.parts.length, 3);
  assert.equal(split.faces[2], 5);
  // The surface part builds as a surface body, in its place.
  const eng = new Engine();
  const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: split.format, data: split.parts[2] }];
  await eng.prepare(feats);
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  assert.equal(r.surface, true);
  assert.ok(r.bbox && r.bbox.min[1] > 80, `box ${JSON.stringify(r.bbox)}`);
});
