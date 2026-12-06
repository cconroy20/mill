// Trim: crossings, conversion of closed shapes into paths, and the keyhole made from a circle and a rectangle.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { pathChains, profileArea } from "../src/model.ts";
import type { Feature, PathProfile, Profile, SketchDim } from "../src/model.ts";
import { convertToPath, crossings, nearestSegment, toPath, trim, trimPiece } from "../src/pathops.ts";
import type { Sketch } from "../src/pathops.ts";
import { solveSketch } from "../src/sketchdims.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const volume = (profiles: Profile[], dims: SketchDim[] = []) => {
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles, ...(dims.length ? { dims } : {}) },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 1, op: "add" },
  ];
  const r = new Engine().rebuild(feats);
  assert.deepEqual(r.errors, {});
  return r.volume!;
};
/** Trim whatever segment lies nearest to q. */
const cut = (sk: Sketch, q: [number, number]): Sketch => {
  const hit = nearestSegment(sk.profiles, q, 0.5);
  assert.ok(hit, `a segment near ${q}`);
  const r = trim(sk, hit!.index, hit!.seg, q);
  assert.ok(r);
  return r!.sketch;
};

test("crossings: line and line, line and arc, arc and arc", () => {
  const L = (a: [number, number], b: [number, number]) => ({ a, b, bulge: 0 });
  assert.equal(crossings(L([0, 0], [10, 0]), L([5, -5], [5, 5])).length, 1);
  assert.equal(crossings(L([0, 0], [10, 0]), L([15, -5], [15, 5])).length, 0);
  assert.equal(crossings(L([0, 0], [10, 0]), L([0, 1], [10, 1])).length, 0);
  // Upper half circle of radius 5 about the origin, from (5, 0) to (-5, 0).
  const half = { a: [5, 0] as [number, number], b: [-5, 0] as [number, number], bulge: 1 };
  const c = crossings(L([-10, 3], [10, 3]), half);
  assert.equal(c.length, 2);
  near(Math.abs(c[0].pt[0]), 4);
  assert.equal(crossings(L([-10, -3], [10, -3]), half).length, 0, "the lower half is not part of the arc");
  const other = { a: [9, 0] as [number, number], b: [-1, 0] as [number, number], bulge: 1 }; // radius 5 about (4, 0)
  const cc = crossings(half, other);
  assert.equal(cc.length, 1);
  near(cc[0].pt[0], 2); near(cc[0].pt[1], Math.sqrt(21));
});

test("every closed shape converts to a path with the same area", () => {
  const shapes: Profile[] = [
    { type: "rect", x: 3, y: -2, w: 40, h: 20, rot: 25 },
    { type: "rect", x: 0, y: 0, w: 40, h: 20, cr: 4 },
    { type: "circle", x: 5, y: 5, r: 7 },
    { type: "slot", x1: -10, y1: 0, x2: 12, y2: 6, r: 3 },
    { type: "poly", pts: [[0, 0], [30, 0], [30, 20], [0, 20]], bulge: [0, 0.5, 0, 0], fillet: [3, 0, 0, 2] },
  ];
  for (const p of shapes) {
    const c = toPath(p);
    const chains = pathChains(c.path);
    assert.equal(chains.loops.length, 1, p.type);
    assert.deepEqual(chains.openEnds, []);
    near(profileArea(c.path), profileArea(p), 1e-9);
    near(volume([c.path]), profileArea(p), 1e-6);
  }
  // Corners of a plain rectangle stay points; a width dimension between two corners survives the conversion.
  const dims: SketchDim[] = [{ id: "w", kind: "dx", a: { kind: "profile", index: 0, at: "c0" }, b: { kind: "profile", index: 0, at: "c1" }, axis: "x", value: 40 }];
  const r = convertToPath({ profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }], dims }, 0);
  assert.equal(r.dropped, 0);
  assert.match(r.sketch.dims[0].a.kind === "profile" ? r.sketch.dims[0].a.at : "", /^v\d+$/);
  assert.deepEqual(solveSketch(r.sketch.profiles, r.sketch.dims).problems, []);
});

test("a keyhole from a circle and a rectangle in four trims", () => {
  // Circle of radius 10 about the origin; a slot body 8 wide running up from y = 5 to y = 30.
  let sk: Sketch = { profiles: [{ type: "circle", x: 0, y: 0, r: 10 }, { type: "rect", x: 0, y: 17.5, w: 8, h: 25 }], dims: [] };
  const yx = Math.sqrt(100 - 16); // where the sides of the rectangle cross the circle
  // The piece of the circle inside the rectangle: only the short arc over the top.
  const top = nearestSegment(sk.profiles, [0, 10], 0.5)!;
  const piece = trimPiece(sk.profiles, top.index, top.seg, [0, 10])!;
  near(piece.pts[0][1], yx); near(Math.abs(piece.pts[0][0]), 4);
  assert.equal(piece.whole, false);
  sk = cut(sk, [0, 10]);
  assert.equal(sk.profiles.length, 1, "the circle and the rectangle are one path now");
  let p = sk.profiles[0] as PathProfile;
  assert.equal(pathChains(p).branches.length, 2, "the rectangle still runs on inside the circle");
  sk = cut(sk, [4, 7]); // the stub of the right side inside the circle
  sk = cut(sk, [-4, 7]); // the left stub
  sk = cut(sk, [0, 5]); // the bottom of the rectangle, now loose at both ends
  p = sk.profiles[0] as PathProfile;
  const c = pathChains(p);
  assert.deepEqual([c.loops.length, c.openEnds.length, c.branches.length, c.loose.length], [1, 0, 0, 0]);
  const theta = 2 * Math.asin(0.4);
  const cap = 50 * (theta - Math.sin(theta));
  const want = Math.PI * 100 - cap + 8 * (30 - yx);
  near(profileArea(p), want, 1e-9);
  near(volume(sk.profiles, sk.dims), want, 1e-6);
});

test("a notch: trimming a plate edge between the sides of a slot, with the plate dimensioned", () => {
  // Plate 60 x 40 with a width dimension; a slot shape pokes in through the top edge.
  const dims: SketchDim[] = [
    { id: "f", kind: "coincident", a: { kind: "origin" }, b: { kind: "profile", index: 0, at: "c0" }, axis: "x", value: 0 },
    { id: "w", kind: "dx", a: { kind: "profile", index: 0, at: "c0" }, b: { kind: "profile", index: 0, at: "c1" }, axis: "x", value: 60 },
    { id: "e", kind: "equal", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, sa: { index: 0, prop: "w" }, sb: { index: 0, prop: "h" } },
  ];
  let sk: Sketch = { profiles: [{ type: "rect", x: 30, y: 20, w: 60, h: 40 }, { type: "rect", x: 30, y: 40, w: 10, h: 20 }], dims };
  const first = trim(sk, 0, nearestSegment(sk.profiles, [30, 40], 0.5)!.seg, [30, 40])!;
  assert.equal(first.dropped, 1, "the equal-size constraint has no meaning on a path and is dropped");
  sk = first.sketch;
  sk = cut(sk, [25, 45]); sk = cut(sk, [35, 45]); // the sides of the small rectangle above the plate
  sk = cut(sk, [30, 50]); // its top, now loose
  const p = sk.profiles[0] as PathProfile;
  const c = pathChains(p);
  assert.deepEqual([c.loops.length, c.openEnds.length, c.branches.length], [1, 0, 0]);
  near(profileArea(p), 2400 - 100);
  // The width dimension still drives the plate, and the split top edge stays straight.
  const w = sk.dims.find((d) => d.id === "w")!;
  w.value = 80;
  const r = solveSketch(sk.profiles, sk.dims);
  assert.deepEqual(r.problems, []);
  const q = r.profiles[0] as PathProfile;
  near(Math.max(...q.pts.map((o) => o.x)), 80, 1e-5);
  const ys = q.pts.filter((o) => o.y > 39).map((o) => o.y);
  assert.ok(ys.length >= 4 && ys.every((y) => Math.abs(y - 40) < 1e-5), `top edge points: ${ys}`);
});

test("a segment with no crossing is removed whole, and the last segment removes the shape", () => {
  let sk: Sketch = { profiles: [{ type: "poly", pts: [[0, 0], [10, 0]], construction: true }, { type: "circle", x: 0, y: 20, r: 3 }], dims: [] };
  sk = cut(sk, [5, 0]);
  // A two-point construction line as a path is two segments on top of each other: one more trim clears the shape.
  if (sk.profiles.length === 2) sk = cut(sk, [5, 0]);
  assert.equal(sk.profiles.length, 1);
  assert.equal(sk.profiles[0].type, "circle");
});

// ---------- phase 4: extend, split, join ----------
import { extend, split, weld } from "../src/pathops.ts";
const P = (id: number, x: number, y: number) => ({ id, x, y });

test("extend: a line stops at the next crossing and shares the point with what is met", () => {
  // An open hook: bottom edge and a short stub up the right side; a wall to the left of the gap.
  const hook: PathProfile = { type: "path", next: 10, pts: [P(1, 0, 0), P(2, 20, 0), P(3, 20, 4)], segs: [{ id: 5, a: 1, b: 2 }, { id: 6, a: 2, b: 3 }] };
  const lid: PathProfile = { type: "path", next: 10, pts: [P(1, 0, 0.0001), P(2, 0, 10), P(3, 30, 10)], segs: [{ id: 5, a: 1, b: 2 }, { id: 6, a: 2, b: 3 }] };
  lid.pts[0].y = 0; // the lid starts on the same point as the hook
  let sk: Sketch = { profiles: [hook, lid], dims: [] };
  const r = extend(sk, 0, 6, [20, 3.5])!;
  assert.ok(r);
  sk = r.sketch;
  assert.equal(sk.profiles.length, 1, "the two paths are one");
  const p = sk.profiles[0] as PathProfile;
  assert.ok(p.pts.some((o) => Math.abs(o.x - 20) < 1e-9 && Math.abs(o.y - 10) < 1e-9), "the stub now ends on the lid");
  // The lid runs on past the new point to x = 30: trim the overhang, then join the two points at the origin.
  let c = pathChains(p);
  assert.equal(c.branches.length, 1);
  sk = cut(sk, [25, 10]);
  const q = sk.profiles[0] as PathProfile;
  const twins = q.pts.filter((o) => Math.abs(o.x) < 1e-9 && Math.abs(o.y) < 1e-9);
  assert.equal(twins.length, 2);
  const w = weld(sk, 0, twins[0].id)!;
  c = pathChains(w.sketch.profiles[0] as PathProfile);
  assert.deepEqual([c.loops.length, c.openEnds.length, c.branches.length], [1, 0, 0]);
  near(profileArea(w.sketch.profiles[0]), 200);
  assert.equal(extend(w.sketch, 0, 5, [10, 0]), null, "a closed loop has no free end to extend");
});

test("extend along an arc to a line", () => {
  // A quarter circle of radius 10 about the origin from (10, 0) to (0, 10); a wall at x = -6.
  const arc: PathProfile = { type: "path", next: 10, pts: [P(1, 10, 0), P(2, 0, 10)], segs: [{ id: 5, a: 1, b: 2, bulge: Math.tan(Math.PI / 8) }] };
  const wall: Profile = { type: "poly", pts: [[-6, -20], [-6, 20]], construction: false } as Profile;
  const wallPath: PathProfile = { type: "path", next: 10, pts: [P(1, -6, -20), P(2, -6, 20)], segs: [{ id: 5, a: 1, b: 2 }] };
  void wall;
  const r = extend({ profiles: [arc, wallPath], dims: [] }, 0, 5, [1, 9.9])!;
  assert.ok(r);
  const p = r.sketch.profiles[0] as PathProfile;
  const end = p.pts.find((o) => Math.abs(o.x + 6) < 1e-9 && o.y > 0 && o.y < 10)!;
  near(end.y, 8);
  const a = p.segs.find((o) => o.id === 5)!;
  // From (10, 0) to (-6, 8) on the same circle: the included angle is 180 - asin(0.8) in degrees.
  near(4 * Math.atan(a.bulge!), Math.PI - Math.asin(0.8), 1e-9);
});

test("split keeps a line straight and an arc on its circle when a point is dragged", () => {
  let sk: Sketch = { profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }, { type: "circle", x: 60, y: 0, r: 10 }], dims: [] };
  const edge = nearestSegment(sk.profiles, [5, -10], 0.5)!;
  sk = split(sk, edge.index, edge.seg, [5, -10])!.sketch;
  const arc = nearestSegment(sk.profiles, [60, 10], 0.5)!;
  sk = split(sk, arc.index, arc.seg, [60 + 10 * Math.cos(1), 10 * Math.sin(1)])!.sketch;
  assert.deepEqual(sk.dims.map((d) => d.kind).sort(), ["cocircular", "parallel"]);
  assert.deepEqual(solveSketch(sk.profiles, sk.dims).problems, []);
  // Pull the new point of the rectangle edge down and the new point of the circle outward; solve.
  const rect = sk.profiles[0] as PathProfile;
  const mid = rect.pts.find((o) => Math.abs(o.x - 5) < 1e-9 && Math.abs(o.y + 10) < 1e-9)!;
  mid.y = -14;
  const circ = sk.profiles[1] as PathProfile;
  const cp = circ.pts.find((o) => o.y > 5)!;
  cp.x += 3; cp.y += 3;
  const r = solveSketch(sk.profiles, sk.dims);
  assert.deepEqual(r.problems, []);
  const rr = r.profiles[0] as PathProfile;
  const m2 = rr.pts.find((o) => o.id === mid.id)!;
  const ends = rr.segs.filter((o) => o.a === mid.id || o.b === mid.id).map((o) => rr.pts.find((w) => w.id === (o.a === mid.id ? o.b : o.a))!);
  const cross = (ends[0].x - m2.x) * (ends[1].y - m2.y) - (ends[0].y - m2.y) * (ends[1].x - m2.x);
  near(cross, 0, 1e-4);
  // The three arcs of the circle still share one center.
  const cc = r.profiles[1] as PathProfile;
  const centers = cc.segs.map((sg) => { const a = cc.pts.find((o) => o.id === sg.a)!; const b = cc.pts.find((o) => o.id === sg.b)!; const l = Math.hypot(b.x - a.x, b.y - a.y); const d = (l * (1 - sg.bulge! ** 2)) / (4 * sg.bulge!); return [(a.x + b.x) / 2 - ((b.y - a.y) / l) * d, (a.y + b.y) / 2 + ((b.x - a.x) / l) * d]; });
  const two = sk.dims.find((d) => d.kind === "cocircular")!;
  const k1 = cc.segs.findIndex((o) => o.id === two.la!.edge), k2 = cc.segs.findIndex((o) => o.id === two.lb!.edge);
  near(centers[k1][0], centers[k2][0], 1e-4); near(centers[k1][1], centers[k2][1], 1e-4);
});
