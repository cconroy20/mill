// Line-and-arc outlines: arcs on edges (bulge), corner fillets, and the point-on-line constraint.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { bulgeArc, bulgeMid, bulgeThrough, polySegments, profileArea, profileContains, profileOutline } from "../src/model.ts";
import type { Feature, PlaneRef, Profile, SketchDim, V2 } from "../src/model.ts";
import { arcRadius, profileLine, profilePoint, solveSketch } from "../src/sketchdims.ts";
import { sketchToDXF } from "../src/dxf.ts";
import { parseDXF } from "./dxfread.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const near = (a: number, b: number, tol = 1e-9, label = "") => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${label} expected ${b}, got ${a}`);
const solid = (profiles: Profile[], depth: number) => {
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: depth, op: "add" },
  ];
  const r = new Engine().rebuild(feats);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid, "solid is valid");
  const m = checkMesh(r.mesh!);
  assert.equal(m.openEdges, 0, "mesh is closed");
  return r;
};

test("bulge geometry: semicircle, middle point, and the bulge through a point", () => {
  const a: V2 = [0, 0], b: V2 = [10, 0];
  const arc = bulgeArc(a, b, 1);
  near(arc.r, 5);
  near(arc.c[0], 5); near(arc.c[1], 0, 1e-12);
  near(arc.sweep, Math.PI);
  assert.deepEqual(bulgeMid(a, b, 1), [5, -5]); // a counterclockwise arc from left to right passes below the chord
  near(bulgeThrough(a, b, [5, -5]), 1);
  near(bulgeThrough(a, b, [5, 5]), -1);
  near(bulgeThrough(a, b, [5, 0]), 0);
  for (const bg of [0.2, -0.6, 2.5]) near(bulgeThrough(a, b, bulgeMid(a, b, bg)), bg, 1e-9);
});

test("D shape: a square with one semicircular edge", () => {
  // Counterclockwise square 20 x 20; the right edge bulges outward as a half circle of radius 10.
  const p: Profile = { type: "poly", pts: [[0, 0], [20, 0], [20, 20], [0, 20]], bulge: [0, 1, 0, 0] };
  const area = 400 + (Math.PI * 100) / 2;
  near(profileArea(p), area);
  assert.equal(profileLine(p, 1), null, "an arc edge is not a line");
  near(arcRadius(p, 1)!, 10);
  assert.deepEqual(profilePoint(p, "m1"), [30, 10]);
  assert.ok(profileContains(p, [28, 10]) && !profileContains(p, [28, 1]));
  const r = solid([p], 5);
  near(r.volume, area * 5, 1e-9);
});

test("an inward arc removes area, and a clockwise outline gives the same solid", () => {
  const ccw: Profile = { type: "poly", pts: [[0, 0], [20, 0], [20, 20], [0, 20]], bulge: [0, -0.5, 0, 0] };
  const arc = bulgeArc([20, 0], [20, 20], -0.5);
  const seg = (arc.r * arc.r * (Math.abs(arc.sweep) - Math.sin(Math.abs(arc.sweep)))) / 2;
  near(profileArea(ccw), 400 - seg);
  near(solid([ccw], 3).volume, (400 - seg) * 3, 1e-9);
  const cw: Profile = { type: "poly", pts: [[0, 20], [20, 20], [20, 0], [0, 0]], bulge: [0, 0.5, 0, 0] };
  near(profileArea(cw), 400 - seg);
  near(solid([cw], 3).volume, (400 - seg) * 3, 1e-9);
});

test("corner fillets on an L bracket, convex and concave", () => {
  const pts: V2[] = [[0, 0], [30, 0], [30, 10], [10, 10], [10, 25], [0, 25]];
  // Five convex corners lose (1 - pi/4) r^2 each; the concave corner at (10, 10) gains the same.
  const r = 2;
  const p: Profile = { type: "poly", pts, fillet: pts.map(() => r) };
  const area = 450 - 5 * (1 - Math.PI / 4) * r * r + (1 - Math.PI / 4) * r * r;
  near(profileArea(p), area);
  assert.equal(polySegments(p).filter((s) => s.edge === -1).length, 6);
  near(solid([p], 4).volume, area * 4, 1e-9);
  // The outline stays inside the sharp polygon's bounding box and every fillet arc has the asked radius.
  for (const s of polySegments(p)) if (s.edge === -1) near(bulgeArc(s.a, s.b, s.bulge).r, r, 1e-9);
  assert.ok(profileOutline(p).every((q) => q[0] >= -1e-9 && q[0] <= 30 + 1e-9 && q[1] >= -1e-9 && q[1] <= 25 + 1e-9));
});

test("a fillet too large for its edges is limited to half of the shorter edge", () => {
  const p: Profile = { type: "poly", pts: [[0, 0], [10, 0], [10, 4], [0, 4]], fillet: [50, 50, 50, 50] };
  // Every corner trims 2 mm (half of the 4 mm edges): a rounded rectangle with radius 2.
  near(profileArea(p), 40 - (4 - Math.PI) * 4);
  near(solid([p], 2).volume, (40 - (4 - Math.PI) * 4) * 2, 1e-9);
});

test("a two-point outline closed by an arc (a circular segment) builds", () => {
  const p: Profile = { type: "poly", pts: [[0, 0], [10, 0]], bulge: [1, 0] };
  near(profileArea(p), (Math.PI * 25) / 2);
  near(solid([p], 2).volume, Math.PI * 25, 1e-9);
});

test("DXF export writes true arcs for arc edges and fillets", () => {
  const p: Profile = { type: "poly", pts: [[0, 0], [20, 0], [20, 20], [0, 20]], bulge: [0, 1, 0, 0], fillet: [3, 0, 0, 3] };
  const ents = parseDXF(sketchToDXF([p]));
  const arcs = ents.filter((e: any) => e.t === "arc");
  assert.equal(arcs.length, 3);
  assert.ok(arcs.some((e: any) => Math.abs(e.r - 10) < 1e-6) && arcs.filter((e: any) => Math.abs(e.r - 3) < 1e-6).length === 2);
});

test("point on line: a circle center is pulled onto a polygon edge and stays free along the edge", () => {
  const profiles: Profile[] = [
    { type: "poly", pts: [[0, 0], [40, 0], [40, 30]] },
    { type: "circle", x: 10, y: 20, r: 2 },
  ];
  const dims: SketchDim[] = [{ id: "o", kind: "online", a: { kind: "origin" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 0, la: { index: 0, edge: 2 } }];
  const res = solveSketch(profiles, dims);
  assert.deepEqual(res.problems, []);
  const c = res.profiles[1] as Extract<Profile, { type: "circle" }>;
  near(c.y * 40 - c.x * 30, 0, 1e-6); // on the line from (40, 30) to (0, 0)
  assert.deepEqual(res.profiles[0], profiles[0], "the reference polygon does not move");
  // Moved the least: the foot of the perpendicular from (10, 20).
  near(c.x, 16, 1e-6); near(c.y, 12, 1e-6);
  assert.equal(res.dof, 2 + 1, "polygon free in x and y, circle free along the line");
});

test("point on line with a vertex of the same polygon: the vertex moves onto the edge's line", () => {
  // Vertex 3 of a quadrilateral is placed on the line through edge 0 (the bottom edge, y = 0).
  const profiles: Profile[] = [{ type: "poly", pts: [[0, 0], [20, 0], [20, 10], [5, 6]] }];
  const dims: SketchDim[] = [{ id: "o", kind: "online", a: { kind: "origin" }, b: { kind: "profile", index: 0, at: "v3" }, axis: "x", value: 0, la: { index: 0, edge: 0 } }];
  const res = solveSketch(profiles, dims);
  assert.deepEqual(res.problems, []);
  const q = res.profiles[0] as Extract<Profile, { type: "poly" }>;
  const [a, b, v] = [q.pts[0], q.pts[1], q.pts[3]];
  near((b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]), 0, 1e-6);
});

test("tangent between a line and the arc next to the line: the arc bends, the corners stay", () => {
  // A tab: the arc over the top starts tangent to the right side. Move the top right corner outward by hand.
  const start: Profile = { type: "poly", pts: [[-20, -20], [20, -20], [26, 10], [-20, 10]], bulge: [0, 0, 1, 0] };
  const dims: SketchDim[] = [{ id: "t", kind: "tangent", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, la: { index: 0, edge: 1 }, lb: { index: 0, edge: 2 } }];
  const res = solveSketch([start], dims);
  assert.deepEqual(res.problems, []);
  const p = res.profiles[0] as Extract<Profile, { type: "poly" }>;
  // Tangency: the arc's direction at (26, 10) equals the direction of the right side.
  const side = Math.atan2(p.pts[2][1] - p.pts[1][1], p.pts[2][0] - p.pts[1][0]);
  const chord = Math.atan2(p.pts[3][1] - p.pts[2][1], p.pts[3][0] - p.pts[2][0]);
  let diff = chord - 2 * Math.atan(p.bulge![2]) - side;
  diff -= 2 * Math.PI * Math.round(diff / (2 * Math.PI));
  near(diff, 0, 1e-6);
  // The corners moved far less than the bend changed.
  const moved = Math.max(...p.pts.map((q, k) => Math.hypot(q[0] - start.pts[k][0], q[1] - start.pts[k][1])));
  assert.ok(moved < 0.5, `corners moved ${moved}`);
  assert.ok(Math.abs(p.bulge![2] - 1) > 0.05, "the bend changed");
  // The freedom of the outline is unchanged by the pair (one more number, one more equation), less nothing.
  assert.equal(res.dof, solveSketch([start], []).dof + 8 + 1 - 1);
  // The result still builds.
  near(solid([p], 2).volume, profileArea(p) * 2, 1e-9);
});

test("a tangent constraint whose arc was straightened is reported, not crashed on", () => {
  const p: Profile = { type: "poly", pts: [[0, 0], [10, 0], [10, 10], [0, 10]] };
  const dims: SketchDim[] = [{ id: "t", kind: "tangent", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, la: { index: 0, edge: 1 }, lb: { index: 0, edge: 2 } }];
  const res = solveSketch([p], dims);
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0].message, /Tangency needs a line and the arc/);
});
