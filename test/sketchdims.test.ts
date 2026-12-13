// Driving dimensions between sketch shapes. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { nearAbs } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { anchorPoint, dropProfile, measureDim, profileLine, solveSketch, solvedProfiles } from "../src/sketchdims.ts";
import type { Feature, Profile, SketchDim } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const plate = (w = 40): Profile => ({ type: "rect", x: 0, y: 0, w, h: 20 });
const hole = (x = 0, y = 0): Profile => ({ type: "circle", x, y, r: 2 });
const near = nearAbs(1e-9, true);
/** The hole sits 5 mm inside the right edge of the plate. */
const edgeDim: SketchDim = { id: "d1", a: { kind: "profile", index: 0, at: "right" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: -5 };

test("hole is placed from the plate edge and follows when the plate widens", () => {
  let r = solveSketch([plate(40), hole(0, 3)], [edgeDim]);
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[1] as any).x, 15);
  assert.equal((r.profiles[1] as any).y, 3, "the other axis is untouched");
  assert.equal((r.profiles[0] as any).x, 0, "anchor a's shape never moves");
  r = solveSketch([plate(60), r.profiles[1]], [edgeDim]);
  assert.equal((r.profiles[1] as any).x, 25);
});

test("the input profiles are not modified", () => {
  const profiles = [plate(), hole()];
  solveSketch(profiles, [edgeDim]);
  assert.equal((profiles[1] as any).x, 0);
});

test("a chain of two dimensions resolves in order", () => {
  const profiles: Profile[] = [plate(), hole(), { type: "circle", x: 0, y: 0, r: 1 }];
  const dims: SketchDim[] = [
    edgeDim,
    { id: "d2", a: { kind: "profile", index: 1, at: "center" }, b: { kind: "profile", index: 2, at: "center" }, axis: "x", value: -6 },
  ];
  const r = solveSketch(profiles, dims);
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[2] as any).x, 9);
  const wide = solveSketch([plate(100), r.profiles[1], r.profiles[2]], dims);
  assert.equal((wide.profiles[1] as any).x, 45);
  assert.equal((wide.profiles[2] as any).x, 39);
});

test("order does not matter when later dimensions would disturb earlier ones", () => {
  const profiles: Profile[] = [plate(), hole(), { type: "circle", x: 0, y: 0, r: 1 }];
  const dims: SketchDim[] = [
    { id: "d2", a: { kind: "profile", index: 1, at: "center" }, b: { kind: "profile", index: 2, at: "center" }, axis: "x", value: -6 },
    edgeDim,
  ];
  const r = solveSketch(profiles, dims);
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[1] as any).x, 15);
  assert.equal((r.profiles[2] as any).x, 9);
});

test("conflicting dimensions are reported", () => {
  const dims: SketchDim[] = [edgeDim, { ...edgeDim, id: "d2", value: -8 }];
  const r = solveSketch([plate(), hole()], dims);
  // The newer dimension is the conflict; the hole meets the older one, not a compromise between the two.
  assert.deepEqual(r.problems.map((p) => p.id), ["d2"]);
  assert.ok(r.problems.every((p) => /conflicts with another dimension/i.test(p.message)));
  assert.equal((r.profiles[1] as any).x, 15);
  near(r.values.d2, -5);
  const again = solveSketch([plate(), hole()], [edgeDim, { ...edgeDim, id: "d2" }]);
  assert.deepEqual(again.problems, [], "the same value twice is not a conflict");
});

test("dimensions on different axes do not interfere", () => {
  const dims: SketchDim[] = [edgeDim, { id: "d2", a: { kind: "profile", index: 0, at: "top" }, b: { kind: "profile", index: 1, at: "center" }, axis: "y", value: -4 }];
  const r = solveSketch([plate(), hole(1, 1)], dims);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [15, 6]);
});

test("the origin anchors a shape, as either point", () => {
  const fromOrigin: SketchDim = { id: "o", a: { kind: "origin" }, b: { kind: "profile", index: 0, at: "left" }, axis: "x", value: 10 };
  let r = solveSketch([plate(40)], [fromOrigin]);
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[0] as any).x, 30, "the left edge sits 10 from the origin");
  // With the origin as the second point the shape still moves, because the origin cannot.
  r = solveSketch([plate(40)], [{ ...fromOrigin, a: { kind: "profile", index: 0, at: "center" }, b: { kind: "origin" } }]);
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[0] as any).x, -10);
});

test("a dimension between two points of one shape resizes the shape; a missing shape is reported", () => {
  const same: SketchDim = { id: "s", a: { kind: "profile", index: 0, at: "left" }, b: { kind: "profile", index: 0, at: "right" }, axis: "x", value: 50 };
  const gone: SketchDim = { ...edgeDim, id: "g", b: { kind: "profile", index: 7, at: "center" } };
  const r = solveSketch([plate(), hole()], [same, gone, edgeDim]);
  assert.deepEqual(r.problems.map((p) => p.id), ["g"]);
  near((r.profiles[0] as any).w, 50, 1e-8);
  near((r.profiles[0] as any).h, 20, 1e-8);
  near((r.profiles[1] as any).x - ((r.profiles[0] as any).x + 25), -5, 1e-8);
});

test("anchors: slot ends, polygon centroid, rotated rectangle extents", () => {
  const slot: Profile = { type: "slot", x1: 0, y1: 0, x2: 10, y2: 0, r: 2 };
  const tri: Profile = { type: "poly", pts: [[0, 0], [6, 0], [0, 6]] };
  const rot: Profile = { type: "rect", x: 0, y: 0, w: 10, h: 10, rot: 45 };
  const one = (a: any, b: any, axis: "x" | "y" = "x") => measureDim([slot, tri, rot], { a, b, axis })!;
  near(one({ kind: "profile", index: 0, at: "p1" }, { kind: "profile", index: 0, at: "p2" }), 10);
  near(one({ kind: "profile", index: 0, at: "left" }, { kind: "profile", index: 0, at: "right" }), 14);
  near(one({ kind: "origin" }, { kind: "profile", index: 1, at: "center" }), 2);
  near(one({ kind: "profile", index: 2, at: "left" }, { kind: "profile", index: 2, at: "right" }), 10 * Math.SQRT2, 1e-9);
  near(one({ kind: "profile", index: 2, at: "bottom" }, { kind: "profile", index: 2, at: "top" }, "y"), 10 * Math.SQRT2, 1e-9);
});

test("deleting a profile drops its dimensions and renumbers the rest", () => {
  const profiles: Profile[] = [plate(), hole(), { type: "circle", x: 0, y: 0, r: 1 }];
  const d2: SketchDim = { id: "d2", a: { kind: "profile", index: 0, at: "left" }, b: { kind: "profile", index: 2, at: "center" }, axis: "x", value: 4 };
  const r = dropProfile(profiles, [edgeDim, d2], 1);
  assert.equal(r.profiles.length, 2);
  assert.deepEqual(r.dims.map((d) => d.id), ["d2"]);
  assert.deepEqual(r.dims[0].b, { kind: "profile", index: 1, at: "center" });
  assert.deepEqual(r.dims[0].a, { kind: "profile", index: 0, at: "left" });
  const solved = solveSketch(r.profiles, r.dims);
  assert.deepEqual(solved.problems, []);
  assert.equal((solved.profiles[1] as any).x, -16);
});

test("old sketches without dimensions pass through unchanged", () => {
  const profiles = [plate(), hole()];
  assert.equal(solvedProfiles({ profiles }), profiles);
  assert.equal(solvedProfiles({ profiles, dims: [] }), profiles);
});

test("the engine builds from the solved positions", () => {
  // A 40 x 20 plate with a 4 x 4 hole stored at the center but dimensioned 5 mm inside the right edge.
  const profiles: Profile[] = [plate(), { type: "rect", x: 0, y: 0, w: 4, h: 4 }];
  const dim: SketchDim = { ...edgeDim, value: -5 };
  const feats = (p: Profile[]): Feature[] => [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: p, dims: [dim] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ];
  const eng = new Engine();
  const r = eng.rebuild(feats(profiles));
  assert.deepEqual(r.errors, {});
  near(r.volume, (800 - 16) * 10, 1e-6);
  near(r.centerOfMass![0], (-16 * 15) / 784, 1e-6);
  // Widen the plate: the hole follows its edge.
  const wide = eng.rebuild(feats([plate(60), profiles[1]]));
  near(wide.centerOfMass![0], (-16 * 25) / (1200 - 16), 1e-6);
});

// ---------- the general solver ----------

const P = (index: number, at: any) => ({ kind: "profile", index, at }) as const;
const O = { kind: "origin" } as const;
const base = { a: O, b: O, axis: "x", value: 0 } as const;
const dist = (pr: Profile[], a: any, b: any) => {
  const pa = anchorPoint(pr, a)!;
  const pb = anchorPoint(pr, b)!;
  return Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
};

test("aligned distance: the follower moves along the line joining the points and the reference stays", () => {
  const pr: Profile[] = [hole(0, 0), hole(3, 4)];
  const r = solveSketch(pr, [{ id: "d", kind: "dist", a: P(0, "center"), b: P(1, "center"), axis: "x", value: 10 }]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[0] as any).x, (r.profiles[0] as any).y], [0, 0]);
  near((r.profiles[1] as any).x, 6, 1e-7);
  near((r.profiles[1] as any).y, 8, 1e-7);
  near(r.values.d, 10, 1e-8);
});

test("distances that start from points in a line, or from two points in one place, still solve", () => {
  const D = (id: string, a: number, b: number, value: number): SketchDim => ({ id, kind: "dist", a: P(a, "center"), b: P(b, "center"), axis: "x", value });
  // A 3-4-5 triangle from three centers drawn in a row: the solver must leave the line.
  const row: Profile[] = [hole(0, 0), hole(10, 0), hole(20, 0)];
  const tri = solveSketch(row, [D("a", 0, 1, 3), D("b", 1, 2, 4), D("c", 0, 2, 5)]);
  assert.deepEqual(tri.problems, []);
  near(dist(tri.profiles, P(0, "center"), P(1, "center")), 3, 1e-7);
  near(dist(tri.profiles, P(1, "center"), P(2, "center")), 4, 1e-7);
  near(dist(tri.profiles, P(0, "center"), P(2, "center")), 5, 1e-7);
  // 10 + 10 cannot make 30: still a conflict, reported on the newest of the three.
  const flat = solveSketch(row, [D("a", 0, 1, 10), D("b", 1, 2, 10), D("c", 0, 2, 30)]);
  assert.deepEqual(flat.problems.map((p) => p.id), ["c"]);
  // Two circles at one center set 10 apart; a third circle that nothing holds stays where it was drawn.
  const pr: Profile[] = [hole(0, 0), hole(0, 0), hole(30, 7)];
  const apart = solveSketch(pr, [D("d", 0, 1, 10)]);
  assert.deepEqual(apart.problems, []);
  near(apart.values.d, 10, 1e-8);
  assert.deepEqual([(apart.profiles[0] as any).x, (apart.profiles[0] as any).y], [0, 0]);
  assert.deepEqual([(apart.profiles[2] as any).x, (apart.profiles[2] as any).y], [30, 7]);
  assert.ok((apart.profiles[1] as any).x > 9, "the circle heads to the right");
});

test("rectangle corners and edge midpoints as anchors, on a rotated rectangle", () => {
  const rot: Profile = { type: "rect", x: 10, y: 5, w: 20, h: 10, rot: 90 };
  near(anchorPoint([rot], P(0, "c0"))![0], 15);
  near(anchorPoint([rot], P(0, "c0"))![1], -5);
  near(anchorPoint([rot], P(0, "e1"))![0], 10);
  near(anchorPoint([rot], P(0, "e1"))![1], 15);
  // A hole 4 mm from corner c2 in x and y.
  const r = solveSketch([rot, hole()], [
    { id: "x", kind: "dx", a: P(0, "c2"), b: P(1, "center"), axis: "x", value: 4 },
    { id: "y", kind: "dy", a: P(0, "c2"), b: P(1, "center"), axis: "y", value: -4 },
  ]);
  assert.deepEqual(r.problems, []);
  const c2 = anchorPoint(r.profiles, P(0, "c2"))!;
  near((r.profiles[1] as any).x, c2[0] + 4, 1e-8);
  near((r.profiles[1] as any).y, c2[1] - 4, 1e-8);
});

test("coincident, horizontal and vertical", () => {
  let r = solveSketch([plate(), hole(7, 9)], [{ ...base, id: "c", kind: "coincident", a: P(0, "c1"), b: P(1, "center") }]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [20, -10]);
  r = solveSketch([hole(1, 2), hole(7, 9)], [{ ...base, id: "h", kind: "horizontal", a: P(0, "center"), b: P(1, "center") }]);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [7, 2]);
  r = solveSketch([hole(1, 2), hole(7, 9)], [{ ...base, id: "v", kind: "vertical", a: P(0, "center"), b: P(1, "center") }]);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [1, 9]);
});

test("symmetric holes about the sketch y axis follow when the first is moved", () => {
  const sym: SketchDim = { ...base, id: "s", kind: "symmetric", a: P(0, "center"), b: P(1, "center"), axis: "x" };
  let r = solveSketch([hole(12, 3), hole(-1, 0)], [sym]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [-12, 3]);
  r = solveSketch([hole(20, -4), r.profiles[1]], [sym]);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [-20, -4]);
});

test("equal radius and equal width follow the reference", () => {
  const pr: Profile[] = [{ type: "circle", x: 0, y: 0, r: 5 }, { type: "circle", x: 20, y: 0, r: 2 }, plate(40), { type: "rect", x: 0, y: 40, w: 10, h: 6 }];
  const r = solveSketch(pr, [
    { ...base, id: "r", kind: "equal", sa: { index: 0, prop: "r" }, sb: { index: 1, prop: "r" } },
    { ...base, id: "w", kind: "equal", sa: { index: 2, prop: "w" }, sb: { index: 3, prop: "w" } },
  ]);
  assert.deepEqual(r.problems, []);
  near((r.profiles[1] as any).r, 5, 1e-8);
  assert.equal((r.profiles[0] as any).r, 5);
  near((r.profiles[3] as any).w, 40, 1e-8);
  near((r.profiles[3] as any).h, 6, 1e-8);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[3] as any).y], [20, 40], "equal sizes move nothing");
});

test("point-to-line distance and tangency against a slanted polygon edge", () => {
  // Right triangle with a hypotenuse from (30, 0) to (0, 40): length 50.
  const tri: Profile = { type: "poly", pts: [[0, 0], [30, 0], [0, 40]] };
  const line = { index: 0, edge: 1 };
  let r = solveSketch([tri, hole(8, 8)], [{ ...base, id: "p", kind: "pline", la: line, b: P(1, "center"), value: 6 }]);
  assert.deepEqual(r.problems, []);
  const d = (pr: Profile[]) => {
    const [p, q] = profileLine(pr[0], 1)!;
    const c = pr[1] as any;
    return Math.abs((q[0] - p[0]) * (c.y - p[1]) - (q[1] - p[1]) * (c.x - p[0])) / 50;
  };
  near(d(r.profiles), 6, 1e-7);
  assert.ok((r.profiles[1] as any).x < 30 && (r.profiles[1] as any).y < 40, "the hole stays on its side of the edge");
  assert.deepEqual(r.profiles[0], tri, "the triangle is the reference and does not change");
  r = solveSketch([tri, hole(8, 8)], [{ ...base, id: "t", kind: "tangent", la: line, b: P(1, "center") }]);
  assert.deepEqual(r.problems, []);
  near(d(r.profiles), 2, 1e-7);
});

test("angle of a slot axis, and parallel and perpendicular lines", () => {
  const slot: Profile = { type: "slot", x1: 0, y1: 0, x2: 10, y2: 0, r: 2 };
  let r = solveSketch([slot], [{ ...base, id: "a", kind: "angle", la: { index: 0, edge: 0 }, value: 30 }]);
  assert.deepEqual(r.problems, []);
  const s = r.profiles[0] as any;
  near((Math.atan2(s.y2 - s.y1, s.x2 - s.x1) * 180) / Math.PI, 30, 1e-6);
  near(r.values.a, 30, 1e-6);
  assert.deepEqual([s.x1, s.y1], [0, 0], "the first center stays");
  // A rectangle made parallel to the hypotenuse of a triangle, then perpendicular.
  const tri: Profile = { type: "poly", pts: [[0, 0], [30, 0], [0, 40]] };
  const box: Profile = { type: "rect", x: 60, y: 0, w: 20, h: 8 };
  const ang = (pr: Profile[]) => measureDim(pr, { ...base, kind: "angle", la: { index: 0, edge: 1 }, lb: { index: 1, edge: 0 } })!;
  r = solveSketch([tri, box], [{ ...base, id: "p", kind: "parallel", la: { index: 0, edge: 1 }, lb: { index: 1, edge: 0 } }]);
  assert.deepEqual(r.problems, []);
  assert.ok(Math.abs(Math.sin((ang(r.profiles) * Math.PI) / 180)) < 1e-7, `parallel, got ${ang(r.profiles)}`);
  near((r.profiles[1] as any).w, 20, 1e-8);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [60, 0], "the rectangle turns about its center");
  r = solveSketch([tri, box], [{ ...base, id: "q", kind: "perpendicular", la: { index: 0, edge: 1 }, lb: { index: 1, edge: 0 } }]);
  assert.ok(Math.abs(Math.cos((ang(r.profiles) * Math.PI) / 180)) < 1e-7, `perpendicular, got ${ang(r.profiles)}`);
});

test("polygon edge length and an angle between two of its edges reshape the polygon", () => {
  const tri: Profile = { type: "poly", pts: [[0, 0], [30, 0], [0, 40]] };
  const r = solveSketch([tri], [
    { id: "l", kind: "dist", a: P(0, "v0"), b: P(0, "v1"), axis: "x", value: 36 },
    { ...base, id: "a", kind: "angle", la: { index: 0, edge: 0 }, lb: { index: 0, edge: 1 }, value: 120 },
  ]);
  assert.deepEqual(r.problems, []);
  near(dist(r.profiles, P(0, "v0"), P(0, "v1")), 36, 1e-7);
  near(r.values.a, 120, 1e-6);
});

test("a fixed shape does not move, and a conflict with the fix is reported", () => {
  const fix: SketchDim = { ...base, id: "f", kind: "fix", a: P(1, "center") };
  const r = solveSketch([plate(), hole(0, 0)], [fix, edgeDim]);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[0] as any).x], [0, 0]);
  assert.deepEqual(r.problems.map((p) => p.id), ["d1"]);
});

test("driven dimensions measure without constraining", () => {
  const r = solveSketch([hole(0, 0), hole(3, 4)], [{ id: "m", kind: "dist", a: P(0, "center"), b: P(1, "center"), axis: "x", value: 99, driven: true }]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [3, 4]);
  assert.equal(r.values.m, 5);
});

test("degrees of freedom count down to zero as the sketch is dimensioned", () => {
  const pr: Profile[] = [plate(), hole(3, 3)];
  assert.equal(solveSketch(pr, []).dof, 4);
  const pin: SketchDim = { ...base, id: "o", kind: "coincident", a: O, b: P(0, "center") };
  assert.equal(solveSketch(pr, [pin]).dof, 2);
  assert.equal(solveSketch(pr, [pin, edgeDim]).dof, 1);
  const dy: SketchDim = { id: "y", kind: "dy", a: P(0, "top"), b: P(1, "center"), axis: "y", value: -4 };
  const full = solveSketch(pr, [pin, edgeDim, dy]);
  assert.equal(full.dof, 0);
  assert.deepEqual(full.problems, []);
  // A redundant dimension that agrees is not a conflict and does not change the count.
  assert.equal(solveSketch(pr, [pin, edgeDim, dy, { ...edgeDim, id: "again" }]).dof, 0);
});

test("a held shape stays put while its neighbor follows; an impossible hold gives way", () => {
  // Two holes 10 apart with no other reference: holding the follower makes the reference move instead.
  const d: SketchDim = { id: "d", kind: "dx", a: P(0, "center"), b: P(1, "center"), axis: "x", value: 10 };
  const back: SketchDim = { id: "e", kind: "dx", a: P(1, "center"), b: P(0, "center"), axis: "x", value: -10 };
  let r = solveSketch([hole(0, 0), hole(25, 0)], [d, back], { hold: [1] });
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[1] as any).x, 25);
  near((r.profiles[0] as any).x, 15, 1e-8);
  // A hole dimensioned from a plate that never follows anything: holding the hole cannot be met, so the hole moves.
  r = solveSketch([plate(), hole(0, 0)], [edgeDim], { hold: [1] });
  assert.deepEqual(r.problems, []);
  assert.equal((r.profiles[1] as any).x, 15);
});

test("a bolt circle: four holes at a set distance from the center, squared up", () => {
  const pr: Profile[] = [{ type: "circle", x: 0, y: 0, r: 20 }, hole(9, 1), hole(-1, 11), hole(-8, 0), hole(1, -9)];
  const dims: SketchDim[] = [
    { ...base, id: "pin", kind: "coincident", a: O, b: P(0, "center") },
    ...[1, 2, 3, 4].map((i) => ({ id: `r${i}`, kind: "dist", a: P(0, "center"), b: P(i, "center"), axis: "x", value: 12 }) as SketchDim),
    { ...base, id: "h1", kind: "horizontal", a: P(0, "center"), b: P(1, "center") },
    { ...base, id: "v2", kind: "vertical", a: P(0, "center"), b: P(2, "center") },
    { ...base, id: "h3", kind: "horizontal", a: P(0, "center"), b: P(3, "center") },
    { ...base, id: "v4", kind: "vertical", a: P(0, "center"), b: P(4, "center") },
  ];
  const r = solveSketch(pr, dims);
  assert.deepEqual(r.problems, []);
  assert.equal(r.dof, 0);
  const at = (i: number) => [(r.profiles[i] as any).x, (r.profiles[i] as any).y];
  for (const [i, want] of [[1, [12, 0]], [2, [0, 12]], [3, [-12, 0]], [4, [0, -12]]] as const) {
    near(at(i)[0], want[0], 1e-7);
    near(at(i)[1], want[1], 1e-7);
  }
});

test("midpoint: a hole goes to the middle of a slanted edge; a line slides to put its middle on a point", () => {
  const tri: Profile = { type: "poly", pts: [[0, 0], [30, 0], [0, 40]] };
  let r = solveSketch([tri, hole(5, 5)], [{ ...base, id: "m", kind: "midpoint", la: { index: 0, edge: 1 }, b: P(1, "center") }]);
  assert.deepEqual(r.problems, []);
  near((r.profiles[1] as any).x, 15, 1e-7);
  near((r.profiles[1] as any).y, 20, 1e-7);
  assert.deepEqual((r.profiles[0] as any).pts, tri.type === "poly" ? tri.pts : [], "the line stays");
  // With the origin as the point, the line is the follower.
  r = solveSketch([{ type: "slot", x1: 10, y1: 4, x2: 30, y2: 4, r: 2 }], [{ ...base, id: "o", kind: "midpoint", la: { index: 0, edge: 0 }, b: { kind: "origin" } }]);
  assert.deepEqual(r.problems, []);
  const s = r.profiles[0] as any;
  near((s.x1 + s.x2) / 2, 0, 1e-7);
  near((s.y1 + s.y2) / 2, 0, 1e-7);
  near(Math.hypot(s.x2 - s.x1, s.y2 - s.y1), 20, 1e-7);
});

test("collinear: a rectangle edge turns and slides onto the line of a polygon edge", () => {
  const tri: Profile = { type: "poly", pts: [[0, 0], [30, 0], [0, 40]] };
  const box: Profile = { type: "rect", x: 60, y: 10, w: 20, h: 8 };
  const r = solveSketch([tri, box], [{ ...base, id: "c", kind: "collinear", la: { index: 0, edge: 1 }, lb: { index: 1, edge: 0 } }]);
  assert.deepEqual(r.problems, []);
  const [p, q] = profileLine(r.profiles[1], 0)!;
  const [a, b] = profileLine(r.profiles[0], 1)!;
  const off = (v: [number, number]) => ((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
  near(off(p), 0, 1e-6);
  near(off(q), 0, 1e-6);
  near((r.profiles[1] as any).w, 20, 1e-6);
  assert.deepEqual((r.profiles[0] as any).pts, [[0, 0], [30, 0], [0, 40]], "the reference line stays");
});

test("concentric: a circle moves onto the center of another; a point and a slot end work too", () => {
  let r = solveSketch([hole(3, 4), hole(10, -2)], [{ ...base, id: "k", kind: "concentric", a: P(0, "center"), b: P(1, "center") }]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual([(r.profiles[1] as any).x, (r.profiles[1] as any).y], [3, 4]);
  assert.deepEqual([(r.profiles[0] as any).x, (r.profiles[0] as any).y], [3, 4]);
  r = solveSketch([hole(3, 4), { type: "slot", x1: 10, y1: 0, x2: 20, y2: 0, r: 2 }], [{ ...base, id: "s", kind: "concentric", a: P(0, "center"), b: P(1, "p2") }]);
  assert.deepEqual(r.problems, []);
  const s = r.profiles[1] as any;
  assert.deepEqual([s.x2, s.y2], [3, 4]);
  // Concentric with the origin: the hole is the follower.
  r = solveSketch([hole(3, 4)], [{ ...base, id: "z", kind: "concentric", a: { kind: "origin" }, b: P(0, "center") }]);
  assert.deepEqual([(r.profiles[0] as any).x, (r.profiles[0] as any).y], [0, 0]);
  // The freedom counts down.
  assert.equal(solveSketch([hole(1, 1)], []).dof, 2);
  assert.equal(solveSketch([hole(1, 1)], [{ ...base, id: "z", kind: "concentric", a: { kind: "origin" }, b: P(0, "center") }]).dof, 0);
});

/** A rounded tab: a line along the bottom, a half circle of radius 5 on the right, then the closing line. The arc is segment 102 of the path and edge 1 of the polygon. */
const tabPath = (dx = 0): Profile => ({
  type: "path",
  pts: [{ id: 1, x: dx, y: 0 }, { id: 2, x: dx + 20, y: 0 }, { id: 3, x: dx + 20, y: 10 }, { id: 4, x: dx, y: 10 }],
  segs: [{ id: 101, a: 1, b: 2 }, { id: 102, a: 2, b: 3, bulge: 1 }, { id: 103, a: 3, b: 4 }, { id: 104, a: 4, b: 1 }],
  next: 200,
});
const tabPoly = (dx = 0): Profile => ({ type: "poly", pts: [[dx, 0], [dx + 20, 0], [dx + 20, 10], [dx, 10]], bulge: [0, 1, 0, 0] });

test("concentric takes the arc of an outline, on a path and on a polygon", () => {
  for (const tab of [tabPath, tabPoly]) {
    const edge = tab === tabPath ? 102 : 1;
    const arc = { kind: "profile", index: 1, at: `a${edge}` } as const;
    // The arc center is at (20, 5).
    near(anchorPoint([hole(0, 0), tab()], arc)![0], 20, 1e-9);
    near(anchorPoint([hole(0, 0), tab()], arc)![1], 5, 1e-9);
    // A hole moves onto the center of the arc.
    let r = solveSketch([hole(3, 4), tab()], [{ ...base, id: "k", kind: "concentric", a: arc, b: P(0, "center") }]);
    assert.deepEqual(r.problems, []);
    assert.deepEqual([(r.profiles[0] as any).x, (r.profiles[0] as any).y], [20, 5]);
    // The arc moves onto the center of a hole, and keeps its radius.
    r = solveSketch([hole(30, 12), tab()], [{ ...base, id: "k", kind: "concentric", a: P(0, "center"), b: arc }]);
    assert.deepEqual(r.problems, []);
    const c = anchorPoint(r.profiles, arc)!;
    near(c[0], 30, 1e-6);
    near(c[1], 12, 1e-6);
    // Two arcs of two outlines.
    const other = { kind: "profile", index: 0, at: `a${edge}` } as const;
    r = solveSketch([tab(), tab(50)], [{ ...base, id: "k", kind: "concentric", a: other, b: arc }]);
    assert.deepEqual(r.problems, []);
    near(anchorPoint(r.profiles, arc)![0], anchorPoint(r.profiles, other)![0], 1e-6);
    near(anchorPoint(r.profiles, arc)![1], anchorPoint(r.profiles, other)![1], 1e-6);
  }
});

test("midpoint takes the arc of an outline: a point goes halfway along the arc", () => {
  for (const tab of [tabPath, tabPoly]) {
    const edge = tab === tabPath ? 102 : 1;
    const r = solveSketch([tab(), hole(3, 4)], [{ ...base, id: "m", kind: "midpoint", la: { index: 0, edge }, b: P(1, "center") }]);
    assert.deepEqual(r.problems, []);
    // The half circle bulges to the right, so its middle is at (25, 5).
    near((r.profiles[1] as any).x, 25, 1e-9);
    near((r.profiles[1] as any).y, 5, 1e-9);
  }
  // A line that is not there is a problem, as before.
  const bad = solveSketch([tabPath(), hole()], [{ ...base, id: "m", kind: "midpoint", la: { index: 0, edge: 101 }, b: P(1, "center") }]);
  assert.deepEqual(bad.problems, []);
  const gone = solveSketch([tabPath(), hole()], [{ ...base, id: "m", kind: "midpoint", la: { index: 0, edge: 999 }, b: P(1, "center") }]);
  assert.equal(gone.problems.length, 1);
});
