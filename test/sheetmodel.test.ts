// The sheet metal model: panels joined by bends, the folded solid and the flat pattern both made from it.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { R } from "../src/kernel/index.ts";
import type { Prim } from "../src/dxf.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const chain = (pts: [number, number][]): Profile => ({
  type: "path",
  pts: pts.map(([x, y], i) => ({ id: i + 1, x, y })),
  segs: pts.slice(1).map((_, i) => ({ id: 100 + i, a: i + 1, b: i + 2 })),
  next: 200,
});
const sketch = (profiles: Profile[], plane: "XY" | "XZ" | "YZ" = "XY", id = "s"): Feature => ({ id, type: "sketch", name: id, plane: { kind: "base", name: plane }, profiles });
const sheet = (o: Partial<Extract<Feature, { type: "sheet" }>> = {}): Feature => ({ id: "sm", type: "sheet", name: "Sheet 1", sketch: "s", thickness: 2, radius: 2, width: 20, kFactor: 0.5, ...o });
const edge = (m: [number, number, number], d: [number, number, number], len: number) => ({ m, d, type: "LINE", len });
const plate = (): Feature[] => [sketch([{ type: "rect", x: 0, y: 0, w: 80, h: 40 }]), sheet()];
const flange = (o: Partial<Extract<Feature, { type: "edgeflange" }>> = {}): Feature => ({ id: "ef", type: "edgeflange", name: "Edge Flange 1", edge: edge([40, 0, 2], [0, 1, 0], 40), angle: 90, length: 20, position: "inside", ...o });
const quarter = (Math.PI / 2) * (2 + 0.5 * 2);

function build(features: Feature[]) {
  const eng = new Engine();
  const r = eng.rebuild(features);
  return { eng, r };
}

test("the model of a bent L builds the solid of the old Sheet feature, and the same flat pattern", () => {
  const L = chain([[0, 0], [50, 0], [50, 30]]);
  const { eng, r } = build([sketch([L]), sheet()]);
  assert.deepEqual(r.errors, {});
  const model = (eng as any).cache[1].model;
  const solid = (eng as any).buildSheetSolid(model, "x");
  near(R.measureVolume(solid.shape), r.volume, 1e-6);
  const [lo, hi] = solid.shape.boundingBox.bounds;
  near(hi[0], 50);
  near(hi[1], 30);
  near(lo[0], 0, 1e-6);
  const old = eng.flatPattern();
  const fresh = eng.flatPatternModel();
  near(fresh.w, old.w);
  near(fresh.h, old.h);
  assert.deepEqual(fresh.bends, old.bends);
  near(fresh.w, 80 - (8 - quarter));
  solid.shape.delete?.();
  eng.dispose();
});

test("an edge flange on a plate: the folded volume is the flat area times the thickness", () => {
  const { eng, r } = build([...plate(), flange()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  // Position inside: the bend starts (r + t) in from the end. Flat: 76 + strip + wall (20 - 4) over 40.
  near(r.volume, 40 * (76 + quarter + 16) * 2, 1e-6);
  near(r.bbox!.max[0], 40);
  near(r.bbox!.max[2], 20);
  const flat = eng.flatPattern();
  near(flat.w, 76 + quarter + 16);
  near(flat.h, 40);
  assert.deepEqual(flat.bends, [{ angle: 90, up: true, r: 2 }]);
  eng.dispose();
});

test("the position of an edge flange moves the bend: outside and bend outside", () => {
  const outside = build([...plate(), flange({ position: "outside" })]);
  assert.deepEqual(outside.r.errors, {});
  near(outside.r.volume, 40 * (78 + quarter + 16) * 2, 1e-6);
  outside.eng.dispose();
  const bend = build([...plate(), flange({ position: "bend" })]);
  assert.deepEqual(bend.r.errors, {});
  near(bend.r.volume, 40 * (80 + quarter + 16) * 2, 1e-6);
  bend.eng.dispose();
  const short = build([...plate(), flange({ length: 3 })]);
  assert.match(short.r.errors.ef, /too short/);
  short.eng.dispose();
});

test("a flange narrower than its edge gets a relief at each end that has material beside it", () => {
  const { eng, r } = build([...plate(), flange({ start: 10, end: 10 })]);
  assert.deepEqual(r.errors, {});
  // Panel 3200 less the strip taken by the bend (4 x 20) and two reliefs (2 wide, from 2 behind the bend to the end).
  const area = 3200 - 4 * 20 - 2 * (2 * 6) + quarter * 20 + 16 * 20;
  near(r.volume, area * 2, 1e-6);
  const flat = eng.flatPattern();
  near(flat.h, 40);
  eng.dispose();
  // A flange the whole width of the edge needs none.
  const full = build([...plate(), flange()]);
  near(full.r.volume, 40 * (76 + quarter + 16) * 2, 1e-6);
  full.eng.dispose();
});

test("a sketched bend folds the part of a plate beyond a line", () => {
  const line = chain([[0, -30], [0, 30]]);
  const { eng, r } = build([...plate(), sketch([line], "XY", "l"), { id: "sb", type: "sketchbend", name: "Sketched Bend 1", sketch: "l", angle: 90, side: -1 }]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  near(r.volume, 80 * 40 * 2, 1e-6);
  const flat = eng.flatPattern();
  near(flat.w, 80);
  near(flat.h, 40);
  assert.equal(flat.bends.length, 1);
  assert.ok(r.bbox!.max[2] > 30, "the moving part stands up");
  eng.dispose();
});

test("a cut across a bend is a cut in the flat panels and in the bend", () => {
  const L = chain([[0, 0], [50, 0], [50, 30]]);
  // A rectangle on the first wall, from x = 40 to 52 and the whole width: it runs onto the bend.
  const cut = sketch([{ type: "rect", x: 46, y: 10, w: 12, h: 4 }], "XZ", "c");
  const { eng, r } = build([sketch([L]), sheet(), cut, { id: "sc", type: "sheetcut", name: "Sheet Cut 1", sketch: "c" }]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  // The cut takes 12 x 4 of the flat sheet: 6 of its length is panel, 6 is bend strip (which is 6.28 long).
  const whole = build([sketch([L]), sheet()]);
  const lost = whole.r.volume - r.volume;
  near(lost, 12 * 4 * 2, 1e-2);
  whole.eng.dispose();
  const flat = eng.flatPattern();
  const outline = flat.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "OUTLINE");
  assert.ok(outline.length > 4, "the cut shows in the outline");
  assert.equal(flat.bends.length, 1);
  eng.dispose();
});

test("a round hole in a panel shows in the flat pattern", () => {
  const hole = sketch([{ type: "circle", x: 10, y: 5, r: 3 }], "XY", "h");
  const { eng, r } = build([...plate(), flange(), hole, { id: "sc", type: "sheetcut", name: "Sheet Cut 1", sketch: "h" }]);
  assert.deepEqual(r.errors, {});
  const flat = eng.flatPattern();
  const c = flat.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle");
  assert.equal(c.length, 1);
  near(c[0].r, 3);
  eng.dispose();
});

test("a sheet feature after a feature that changed the solid is refused with the reason", () => {
  const { eng, r } = build([...plate(), { id: "e", type: "extrude", name: "Boss", sketch: "s", distance: 1, op: "add" } as Feature, flange()]);
  assert.match(r.errors.ef, /changed the solid/);
  eng.dispose();
});
