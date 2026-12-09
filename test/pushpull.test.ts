// Push/Pull: a flat face moves along its normal; bevels and rounds around the face move with the face.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { EdgeSig, FaceSig, Feature, PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const sig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
const fsig = (f: FaceMeta): FaceSig => ({ c: f.c, n: f.n, name: f.name });
const near = (a: number, b: number, tol = 1e-7) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const height = (r: BuildResult) => r.bbox!.max[2] - r.bbox!.min[2];
const box = (): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
];
const topOf = (r: BuildResult): FaceMeta => r.faces.filter((f) => f.planar && f.n[2] > 0.99).sort((a, b) => b.c[2] - a.c[2] || b.area - a.area)[0];
const pp = (face: FaceMeta, distance: number, more: object = {}): Feature => ({ id: "pp", type: "pushpull", name: "pp", face: fsig(face), distance, ...more }) as Feature;
function healthy(r: BuildResult): void {
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid, "valid solid");
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
}

test("a plain block: the top moves out and in, and the face keeps its name", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(box());
  const top = topOf(r0);
  const up = eng.rebuild([...box(), pp(top, 2)]);
  healthy(up);
  near(up.volume, 20 * 10 * 7);
  assert.equal(up.faces.length, 6);
  assert.equal(topOf(up).name, top.name);
  near(topOf(up).c[2], 7);
  const down = eng.rebuild([...box(), pp(top, -2)]);
  healthy(down);
  near(down.volume, 20 * 10 * 3);
  assert.equal(down.faces.length, 6);
  assert.equal(topOf(down).name, top.name);
  // Zero distance leaves the part alone; a push through the whole block is an error and the part survives.
  near(eng.rebuild([...box(), pp(top, 0)]).volume, 1000);
  const gone = eng.rebuild([...box(), pp(top, -5)]);
  assert.ok(gone.errors.pp);
  near(gone.volume, 1000);
});

test("chamfered top edges move with the top; alone, only the flat face moves", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  feats.push({ id: "c", type: "chamfer", name: "c", distance: 1, edges: r.edges.filter((e) => Math.abs(e.m[2] - 5) < 1e-6).map(sig) });
  r = eng.rebuild(feats);
  const v0 = r.volume;
  const top = topOf(r);
  near(top.area, 18 * 8);
  const up = eng.rebuild([...feats, pp(top, 3)]);
  healthy(up);
  near(up.volume, v0 + 200 * 3);
  near(height(up), 8);
  near(topOf(up).area, 18 * 8);
  assert.equal(up.faces.length, r.faces.length);
  const down = eng.rebuild([...feats, pp(top, -2)]);
  healthy(down);
  near(down.volume, v0 - 200 * 2);
  assert.equal(down.faces.length, r.faces.length);
  const alone = eng.rebuild([...feats, pp(top, 3, { alone: true })]);
  healthy(alone);
  near(alone.volume, v0 + 18 * 8 * 3);
  // With `extend`, the chamfers carry on in their planes: the pushed block narrows by 1 for each unit of travel, so it
  // adds the integral of 4 (9 - t) (4 - t) from 0 to 3 = 234, not the block of 432.
  const carried = eng.rebuild([...feats, pp(top, 3, { alone: true, extend: true })]);
  healthy(carried);
  near(carried.volume, v0 + 234, 1e-6);
  // Pushed in, nothing carries on.
  near(eng.rebuild([...feats, pp(top, -2, { alone: true, extend: true })]).volume, eng.rebuild([...feats, pp(top, -2, { alone: true })]).volume);
});

test("rounded edges and corners move with the top", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  feats.push({ id: "f1", type: "fillet", name: "f1", radius: 2, edges: r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9).map(sig) });
  r = eng.rebuild(feats);
  feats.push({ id: "f2", type: "fillet", name: "f2", radius: 1, edges: r.edges.filter((e) => !e.seam && Math.abs(e.m[2] - 5) < 1e-6).map(sig) });
  r = eng.rebuild(feats);
  healthy(r);
  const section = 200 - (4 - Math.PI) * 4;
  const top = topOf(r);
  for (const d of [2.5, -1.5]) {
    const out = eng.rebuild([...feats, pp(top, d)]);
    healthy(out);
    near(out.volume, r.volume + section * d, 1e-6);
    near(height(out), 5 + d);
    assert.equal(out.faces.length, r.faces.length);
  }
});

test("a boss stays where it is while the plate top moves; a pocket floor moves with its rounds", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  feats.push({ id: "s2", type: "sketch", name: "s2", plane: { kind: "face", sig: fsig(topOf(r)) }, profiles: [{ type: "circle", x: -5, y: 0, r: 2 }] });
  feats.push({ id: "boss", type: "extrude", name: "boss", sketch: "s2", distance: 4, op: "add" });
  feats.push({ id: "s3", type: "sketch", name: "s3", plane: { kind: "face", sig: fsig(topOf(r)) }, profiles: [{ type: "rect", x: 5, y: 0, w: 6, h: 4 }] });
  feats.push({ id: "pocket", type: "extrude", name: "pocket", sketch: "s3", distance: 2, op: "cut" });
  r = eng.rebuild(feats);
  healthy(r);
  const plateTop = r.faces.filter((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - 5) < 1e-6)[0];
  const up = eng.rebuild([...feats, pp(plateTop, 1)]);
  healthy(up);
  near(up.volume, r.volume + (200 - Math.PI * 4 - 24) * 1);
  near(height(up), 9);
  const floor = r.faces.filter((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - 3) < 1e-6)[0];
  const deeper = eng.rebuild([...feats, pp(floor, -1)]);
  healthy(deeper);
  near(deeper.volume, r.volume - 24);
  const shallower = eng.rebuild([...feats, pp(floor, 1)]);
  healthy(shallower);
  near(shallower.volume, r.volume + 24);
});

test("an imported V-block: an end face pulls out with its bevels, and the top pushes in", async () => {
  const doc = JSON.parse(fs.readFileSync(new URL("./fixtures/vblock.mill", import.meta.url), "utf8")) as PartDocument;
  const eng = new Engine();
  await eng.prepare(doc.features);
  const r = eng.rebuild(doc.features);
  healthy(r);
  const size = (q: BuildResult) => q.bbox!.max.map((v, i) => v - q.bbox!.min[i]);
  const end = r.faces.filter((f) => f.planar && f.n[0] > 0.99).sort((a, b) => b.c[0] - a.c[0])[0];
  const longer = eng.rebuild([...doc.features, pp(end, 5)]);
  healthy(longer);
  near(size(longer)[0], size(r)[0] + 5, 1e-6);
  assert.ok(longer.volume > r.volume);
  assert.ok(longer.faces.length <= r.faces.length, "no stray faces");
  const bottom = r.faces.filter((f) => f.planar && f.n[2] < -0.99).sort((a, b) => a.c[2] - b.c[2])[0];
  const thinner = eng.rebuild([...doc.features, pp(bottom, -0.5)]);
  healthy(thinner);
  near(size(thinner)[2], size(r)[2] - 0.5, 1e-6);
  const thicker = eng.rebuild([...doc.features, pp(bottom, 1)]);
  healthy(thicker);
  near(size(thicker)[2], size(r)[2] + 1, 1e-6);
});

test("a wall swept from a spline stays one face when the top pulls out", async () => {
  const text = fs.readFileSync(new URL("./fixtures/spline-wall.step", import.meta.url), "utf8");
  const doc: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: text } as Feature];
  const e = new Engine();
  await e.prepare(doc);
  const r0 = e.rebuild(doc);
  const walls = (r: BuildResult) => r.faces.filter((f) => f.type === "EXTRUSION_SURFACE").length;
  assert.equal(walls(r0), 1);
  for (const d of [5, -3]) {
    const r1 = e.rebuild([...doc, pp(topOf(r0), d)]);
    assert.deepEqual(r1.errors, {});
    healthy(r1);
    assert.equal(r1.faces.length, r0.faces.length, `faces after ${d}`);
    assert.equal(walls(r1), 1, `the spline wall after ${d}`);
    near(r1.volume, r0.volume * (10 + d) / 10, 1e-6);
  }
  e.dispose();
});
