// Construction shapes (guides that are not built) and symmetry about a line.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { Feature, PlaneRef, Profile, SketchDim } from "../src/model.ts";
import { solveSketch } from "../src/sketchdims.ts";
import { sketchToDXF } from "../src/dxf.ts";
import { parseDXF } from "./dxfread.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);

test("construction shapes are left out of the solid and the DXF", () => {
  const profiles: Profile[] = [
    { type: "rect", x: 0, y: 0, w: 40, h: 20 },
    { type: "circle", x: 0, y: 0, r: 5, construction: true }, // would be a hole if built
    { type: "poly", pts: [[0, -30], [0, 30]], construction: true }, // centerline
  ];
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ];
  const r = new Engine().rebuild(feats);
  assert.deepEqual(r.errors, {});
  near(r.volume!, 40 * 20 * 10, 1e-3);
  assert.equal(r.faces!.length, 6);
  assert.equal(parseDXF(sketchToDXF(profiles)).length, 1);
});

test("a sketch with construction shapes only reports that nothing can be built", () => {
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "poly", pts: [[0, 0], [10, 0]], construction: true }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ];
  const r = new Engine().rebuild(feats);
  assert.match(r.errors.e, /construction shapes only/);
});

test("two circles mirror each other about a slanted centerline", () => {
  const profiles: Profile[] = [
    { type: "poly", pts: [[0, 0], [10, 10]], construction: true },
    { type: "circle", x: 8, y: 1, r: 2 },
    { type: "circle", x: 3, y: 9, r: 2 },
  ];
  const dims: SketchDim[] = [
    { id: "f", kind: "fix", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "origin" }, axis: "x", value: 0 },
    { id: "s", kind: "symmetric", a: { kind: "profile", index: 1, at: "center" }, b: { kind: "profile", index: 2, at: "center" }, axis: "x", value: 0, la: { index: 0, edge: 0 } },
  ];
  const r = solveSketch(profiles, dims);
  assert.deepEqual(r.problems, []);
  const [l, a, b] = r.profiles as any[];
  assert.deepEqual(l.pts, [[0, 0], [10, 10]]);
  // Mirror about y = x swaps the coordinates.
  near(a.x, b.y);
  near(a.y, b.x);
  // Moving the first circle moves the second.
  a.x = 12; a.y = 2;
  const r2 = solveSketch(r.profiles, dims, { hold: [1] });
  const [, a2, b2] = r2.profiles as any[];
  near(a2.x, 12); near(a2.y, 2); near(b2.x, 2); near(b2.y, 12);
});
