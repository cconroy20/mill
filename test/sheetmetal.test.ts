// Sheet metal: a bent sheet from an open chain of lines, and its flat pattern read from the finished solid.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { sheetSection } from "../src/sheetmetal.ts";
import { writeDXF } from "../src/dxf.ts";
import type { Prim, SheetPrim } from "../src/dxf.ts";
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
const sketch = (profiles: Profile[], plane: "XY" | "YZ" = "XY", id = "s"): Feature => ({ id, type: "sketch", name: id, plane: { kind: "base", name: plane }, profiles });
const sheet = (o: Partial<Extract<Feature, { type: "sheet" }>> = {}): Feature => ({ id: "sm", type: "sheet", name: "Sheet 1", sketch: "s", thickness: 2, radius: 2, width: 20, kFactor: 0.5, ...o });
// An L: 50 along +X, then 30 along +Y. Drawn this way, the sheet lies to the left of the chain, inside the bend.
const L = chain([[0, 0], [50, 0], [50, 30]]);
const quarter = (Math.PI / 2) * (2 + 0.5 * 2);

function build(features: Feature[]) {
  const eng = new Engine();
  const r = eng.rebuild(features);
  return { eng, r };
}

test("the cross-section of an L: the chain is the outside, the bend takes θ (r + K t) of the flat length", () => {
  const sec = sheetSection([[0, 0], [50, 0], [50, 30]], 2, 2, 0.5, false);
  assert.ok(typeof sec !== "string");
  if (typeof sec === "string") return;
  assert.equal(sec.bends.length, 1);
  const b = sec.bends[0];
  assert.equal(b.up, false);
  near(b.rA, 4);
  near(b.len, quarter);
  // Outside legs 50 and 30 less the bend deduction 2 (r + t) tan(θ/2) - θ (r + K t).
  near(sec.length, 50 + 30 - (2 * 4 - quarter));
  assert.deepEqual(sec.walls.map((w) => +w.len.toFixed(9)), [46, 26]);
  // Flipped, the chain is the inside of the bend.
  const inside = sheetSection([[0, 0], [50, 0], [50, 30]], 2, 2, 0.5, true);
  assert.ok(typeof inside !== "string" && inside.bends[0].up && inside.bends[0].rA === 2);
  if (typeof inside !== "string") near(inside.length, 48 + 28 + quarter);
  // A corner that does not turn is no bend; a line too short for its bends, or a fold back, is refused.
  const straight = sheetSection([[0, 0], [10, 0], [20, 0], [20, 10]], 1, 1, 0.4, false);
  assert.ok(typeof straight !== "string" && straight.bends.length === 1);
  assert.match(sheetSection([[0, 0], [3, 0], [3, 10]], 2, 2, 0.5, false) as string, /Line 1 of the profile is 3 mm long/);
  assert.match(sheetSection([[0, 0], [10, 0], [0, 0.0000001]], 1, 1, 0.5, false) as string, /turns back on itself/);
});

test("a bent L: the solid has the volume of its cross-section, and the flat pattern is the developed rectangle", () => {
  const { eng, r } = build([sketch([L]), sheet()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  const area = 46 * 2 + 26 * 2 + (Math.PI / 4) * (4 * 4 - 2 * 2);
  near(r.volume, area * 20, 1e-6);
  // The outside of the L is the chain: x from 0 to 50, y from 0 to 30 (the sheet lies above and to the left).
  near(r.bbox!.max[0], 50);
  near(r.bbox!.max[1], 30);
  const flat = eng.flatPattern();
  near(flat.w, 80 - (8 - quarter));
  near(flat.h, 20);
  assert.deepEqual(flat.bends, [{ angle: 90, up: false, r: 2 }]);
  const outline = flat.prims.filter((p) => p.layer === "OUTLINE");
  assert.equal(outline.length, 4, "a rectangle, the pieces along one line joined");
  const bend = flat.prims.filter((p) => p.layer === "BEND") as Extract<Prim, { t: "line" }>[];
  assert.equal(bend.length, 1);
  near(bend[0].a[0], 46 + quarter / 2);
  assert.ok((flat.prims.find((p) => p.t === "text") as Extract<SheetPrim, { t: "text" }>).s.startsWith("DOWN 90° R2"));
  const dxf = writeDXF(flat.prims);
  assert.match(dxf, /\nBEND\n/);
  eng.dispose();
});

test("a hole cut through a flange after the bend is in the flat pattern, where the flange lies flat", () => {
  // A circle of radius 3 on the YZ plane at y = 15, z = 10, cut through all both ways: through the upright leg.
  const hole: Profile = { type: "circle", x: 15, y: 10, r: 3 };
  const { eng, r } = build([sketch([L]), sheet(), sketch([hole], "YZ", "c"), { id: "cut", type: "extrude", name: "Cut", sketch: "c", distance: 1, op: "cut", throughAll: true, symmetric: true }]);
  assert.deepEqual(r.errors, {});
  const flat = eng.flatPattern();
  const circles = flat.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle");
  assert.equal(circles.length, 1);
  near(circles[0].r, 3);
  // The upright leg starts 46 + the bend into the flat sheet; side A of the leg starts 4 above the corner.
  near(circles[0].c[0], 46 + quarter + (15 - 4));
  near(circles[0].c[1], 10);
  eng.dispose();
});

test("a U channel, and a flat plate with a hole", () => {
  const U = chain([[0, 40], [0, 0], [60, 0], [60, 40]]);
  const { eng, r } = build([sketch([U]), sheet({ radius: 1, thickness: 1.5, kFactor: 0.44 })]);
  assert.deepEqual(r.errors, {});
  const flat = eng.flatPattern();
  assert.equal(flat.bends.length, 2);
  assert.ok(flat.bends.every((b) => b.angle === 90 && !b.up));
  const ossb = 2.5;
  const ba = (Math.PI / 2) * (1 + 0.44 * 1.5);
  near(flat.w, 40 + 60 + 40 - 4 * ossb + 2 * ba);
  eng.dispose();
  // A closed shape makes a flat plate; the pattern is the shape as drawn, with its holes.
  const plate = build([sketch([{ type: "rect", x: 0, y: 0, w: 80, h: 40 }, { type: "circle", x: 20, y: 0, r: 4 }]), sheet()]);
  assert.deepEqual(plate.r.errors, {});
  near(plate.r.volume, (80 * 40 - Math.PI * 16) * 2, 1e-6);
  const pf = plate.eng.flatPattern();
  near(pf.w, 80);
  near(pf.h, 40);
  assert.equal(pf.bends.length, 0);
  const c = pf.prims.find((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle")!;
  near(c.c[0], 60);
  near(c.c[1], 20);
  plate.eng.dispose();
});

test("errors: arcs in the chain, no sheet, and a part turned after the bends", () => {
  const arc: Profile = { type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 20, y: 0 }, { id: 3, x: 40, y: 20 }], segs: [{ id: 10, a: 1, b: 2 }, { id: 11, a: 2, b: 3, bulge: 0.3 }], next: 20 };
  const a = build([sketch([arc]), sheet()]);
  assert.match(a.r.errors.sm, /lines only/);
  assert.throws(() => a.eng.flatPattern(), /lines only/);
  a.eng.dispose();
  const none = build([sketch([{ type: "rect", x: 0, y: 0, w: 10, h: 10 }]), { id: "e", type: "extrude", name: "e", sketch: "s", distance: 2, op: "add" }]);
  assert.throws(() => none.eng.flatPattern(), /no sheet metal feature/);
  none.eng.dispose();
  const turned = build([sketch([L]), sheet(), { id: "o", type: "orient", name: "Orient 1", spin: 90 }]);
  assert.throws(() => turned.eng.flatPattern(), /cannot follow Orient 1/);
  turned.eng.dispose();
});
