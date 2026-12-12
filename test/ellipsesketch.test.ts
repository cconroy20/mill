// The ellipse shape of the sketcher: a closed path of four exact spline pieces that stays editable as an ellipse.
// Run on the native kernel too: MILL_KERNEL=native node --test test/ellipsesketch.test.ts
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { ellipseOf, ellipsePath } from "../src/ellipse.ts";
import { solveSketch } from "../src/sketchdims.ts";
import { profileArea } from "../src/model.ts";
import type { Feature, Profile, SketchDim } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const O = { kind: "origin" } as const;
const feats = (profiles: Profile[], dims: SketchDim[] = []): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles, dims },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
];

test("the numbers of an ellipse come back from its path", () => {
  const e = { x: 3, y: -2, a: 10, b: 4, rot: 30 };
  const back = ellipseOf(ellipsePath(e))!;
  for (const k of Object.keys(e) as (keyof typeof e)[]) near(back[k], e[k], 1e-9);
  // Four pieces, closed, one segment between each pair of neighboring points.
  const p = ellipsePath(e);
  assert.equal(p.pts.length, 4);
  assert.deepEqual(p.segs.map((s) => [s.a, s.b]), [[1, 2], [2, 3], [3, 4], [4, 1]]);
  // A path that is not an ellipse is none.
  const bent = ellipsePath(e);
  bent.pts[1] = { ...bent.pts[1], x: bent.pts[1].x + 1 };
  assert.equal(ellipseOf(bent), null);
  // Edits keep the point and segment ids.
  const wide = ellipsePath({ ...e, a: 12 }, p);
  assert.deepEqual(wide.pts.map((q) => q.id), p.pts.map((q) => q.id));
  near(ellipseOf(wide)!.a, 12, 1e-9);
});

test("the area of the path is pi a b", () => {
  near(profileArea(ellipsePath({ x: 1, y: 1, a: 10, b: 4, rot: 70 })), Math.PI * 40, 1e-5);
});

test("a constraint moves the ellipse as a whole and it stays an ellipse", () => {
  const prof: Profile[] = [ellipsePath({ x: 20, y: 10, a: 8, b: 3, rot: 15 })];
  const dim: SketchDim = { id: "c", kind: "coincident", a: O, b: { kind: "profile", index: 0, at: "center" }, axis: "x", value: 0 };
  const r = solveSketch(prof, [dim]);
  assert.deepEqual(r.problems, []);
  const e = ellipseOf(r.profiles[0] as any)!;
  assert.ok(e, "still an ellipse");
  near(e.x, 0, 1e-6);
  near(e.y, 0, 1e-6);
  near(e.a, 8, 1e-6);
  near(e.b, 3, 1e-6);
});

test("a profile with an ellipse extrudes to the volume of the elliptic cylinder", () => {
  const r = new Engine().rebuild(feats([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 25 })]));
  assert.deepEqual(r.errors, {});
  near(r.volume, Math.PI * 10 * 4 * 5, 1e-4);
});

test("an ellipse with a round hole through it, and a plate with an elliptic hole", () => {
  let r = new Engine().rebuild(feats([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 }), { type: "circle", x: 0, y: 0, r: 2 }]));
  assert.deepEqual(r.errors, {});
  near(r.volume, (Math.PI * 40 - Math.PI * 4) * 5, 5e-3); // the native kernel measures spline faces to 3e-3 here
  r = new Engine().rebuild(feats([{ type: "rect", x: 0, y: 0, w: 40, h: 20 }, ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 40 })]));
  assert.deepEqual(r.errors, {});
  near(r.volume, (800 - Math.PI * 40) * 5, 5e-3);
});

test("the DXF writer gives the four exact pieces as splines", async () => {
  const { sketchToDXF } = await import("../src/dxf.ts");
  const text = sketchToDXF([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 })]);
  assert.equal(text.split("\n").filter((l) => l.trim() === "SPLINE").length, 4);
});

test("trim cuts an ellipse at a crossing line and the rest stays exact", async () => {
  const { trim } = await import("../src/pathops.ts");
  const ell = ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 });
  const line: Profile = { type: "poly", pts: [[-12, 0], [12, 0]] };
  const r = trim({ profiles: [ell, line], dims: [] } as any, 0, 101, [9.9, 0.8]);
  assert.ok(r, "a piece was trimmed");
  const kept = r!.sketch.profiles.filter((p: Profile) => p.type === "path");
  assert.ok(kept.length >= 1);
  assert.ok(kept.some((p: any) => p.segs.some((sg: any) => sg.spline)), "the kept pieces are still exact splines");
});
