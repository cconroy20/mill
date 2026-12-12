// Path shapes: free lines and arcs that share points. Loops are built; open ends are an error; faces are named by segment id.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { builtShapes, pathChains, profileArea, profileContains } from "../src/model.ts";
import type { Feature, PathProfile, PlaneRef, Profile, SketchDim } from "../src/model.ts";
import { solveSketch } from "../src/sketchdims.ts";
import { sketchToDXF } from "../src/dxf.ts";
import { parseDXF } from "./dxfread.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const P = (id: number, x: number, y: number) => ({ id, x, y });
const S = (id: number, a: number, b: number, bulge?: number) => (bulge ? { id, a, b, bulge } : { id, a, b });
const build = (profiles: Profile[], depth = 10) => {
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: depth, op: "add" },
  ];
  return new Engine().rebuild(feats);
};
// A 40 x 20 rectangle; segment ids are deliberately out of order and one segment runs backward.
const rect = (): PathProfile => ({ type: "path", next: 20, pts: [P(1, -20, -10), P(2, 20, -10), P(3, 20, 10), P(4, -20, 10)], segs: [S(11, 1, 2), S(15, 3, 2), S(12, 3, 4), S(17, 4, 1)] });

test("a closed path builds like the same rectangle, and the faces are named by segment id", () => {
  const p = rect();
  const c = pathChains(p);
  assert.equal(c.loops.length, 1);
  assert.deepEqual(c.openEnds, []);
  near(profileArea(p), 800);
  assert.ok(profileContains(p, [0, 0]) && !profileContains(p, [30, 0]));
  const r = build([p]);
  assert.deepEqual(r.errors, {});
  near(r.volume!, 8000);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  const names = r.faces!.map((f) => f.name).sort();
  assert.deepEqual(names, ["e.end", "e.s0.g11", "e.s0.g12", "e.s0.g15", "e.s0.g17", "e.start"]);
  // The face from segment 15 (the right side, x = 20) keeps that name whatever the order of the segments.
  const right = r.faces!.find((f) => f.name === "e.s0.g15")!;
  near(right.c[0], 20);
});

test("a clockwise chain and an arc: a D shape", () => {
  // Clockwise: up the left side, then a half circle on the right back to the start.
  const p: PathProfile = { type: "path", next: 9, pts: [P(1, 0, -10), P(2, 0, 10)], segs: [S(1, 1, 2), S(2, 2, 1, -1)] };
  const c = pathChains(p);
  assert.equal(c.loops.length, 1);
  near(profileArea(p), (Math.PI * 100) / 2);
  const r = build([p]);
  assert.deepEqual(r.errors, {});
  near(r.volume!, Math.PI * 50 * 10, 1e-4);
  const arcFace = r.faces!.find((f) => f.name === "e.s0.g2")!;
  assert.ok(!arcFace.planar, "the arc segment makes the curved face");
});

test("two loops in one path: the inner loop is a hole; a closed shape beside the path still builds", () => {
  const p = rect();
  p.pts.push(P(5, -5, -5), P(6, 5, -5), P(7, 5, 5), P(8, -5, 5));
  p.segs.push(S(21, 5, 6), S(22, 6, 7), S(23, 7, 8), S(24, 8, 5));
  assert.equal(builtShapes([p]).shapes.length, 2);
  assert.ok(!profileContains(p, [0, 0]) && profileContains(p, [15, 0]));
  const r = build([p, { type: "circle", x: -14, y: 0, r: 2 }]);
  assert.deepEqual(r.errors, {});
  near(r.volume!, (800 - 100 - Math.PI * 4) * 10, 1e-4);
});

test("an open end or a branch is an error that says what is wrong", () => {
  const open = rect();
  open.segs.pop();
  assert.deepEqual(pathChains(open).openEnds.sort(), [1, 4]);
  assert.match(build([open]).errors.e, /2 open ends/);
  const branch = rect();
  branch.pts.push(P(9, 40, 0));
  branch.segs.push(S(30, 2, 9));
  const c = pathChains(branch);
  assert.deepEqual(c.branches, [2]);
  assert.match(build([branch]).errors.e, /three or more segments meet/);
  // A construction path is a guide and never an error.
  const guide = { ...open, construction: true } as Profile;
  const r = build([guide, { type: "circle", x: 0, y: 0, r: 5 }]);
  assert.deepEqual(r.errors, {});
});

test("a path moves as one body under a dimension, and exports to DXF as lines and arcs", () => {
  const profiles: Profile[] = [{ type: "circle", x: 0, y: 0, r: 2 }, rect()];
  const dims: SketchDim[] = [
    { id: "f", kind: "fix", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "origin" }, axis: "x", value: 0 },
    { id: "d", kind: "dx", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 30 },
  ];
  const r = solveSketch(profiles, dims);
  assert.deepEqual(r.problems, []);
  const q = r.profiles[1] as PathProfile;
  near(q.pts.find((o) => o.id === 1)!.x, 10);
  near(q.pts.find((o) => o.id === 3)!.x, 50);
  const d: PathProfile = { type: "path", next: 9, pts: [P(1, 0, -10), P(2, 0, 10)], segs: [S(1, 1, 2), S(2, 2, 1, -1)] };
  const prims = parseDXF(sketchToDXF([d]));
  assert.equal(prims.length, 2);
});

// ---------- phase 2: the solver on path points and segments ----------

test("a dimension on one point of a path moves that point and leaves the others", () => {
  const profiles: Profile[] = [rect()];
  const dims: SketchDim[] = [
    { id: "a", kind: "coincident", a: { kind: "origin" }, b: { kind: "profile", index: 0, at: "v1" }, axis: "x", value: 0 },
    { id: "w", kind: "dx", a: { kind: "profile", index: 0, at: "v1" }, b: { kind: "profile", index: 0, at: "v2" }, axis: "x", value: 55 },
  ];
  const r = solveSketch(profiles, dims);
  assert.deepEqual(r.problems, []);
  const q = r.profiles[0] as PathProfile;
  const at = (id: number) => q.pts.find((o) => o.id === id)!;
  near(at(1).x, 0); near(at(1).y, 0);
  near(at(2).x, 55);
  // Point 3 was not constrained: the point stays where the point was (the shared corner moved, the far one did not).
  near(at(3).x, 20); near(at(3).y, 10);
});

test("horizontal, vertical and length constraints make a path a rectangle again", () => {
  const p: PathProfile = { type: "path", next: 20, pts: [P(1, 0, 0), P(2, 38, 3), P(3, 41, 22), P(4, -2, 19)], segs: [S(11, 1, 2), S(12, 2, 3), S(13, 3, 4), S(14, 4, 1)] };
  const A = (id: number) => ({ kind: "profile" as const, index: 0, at: `v${id}` as const });
  const dims: SketchDim[] = [
    { id: "o", kind: "coincident", a: { kind: "origin" }, b: A(1), axis: "x", value: 0 },
    { id: "h1", kind: "horizontal", a: A(1), b: A(2), axis: "x", value: 0 },
    { id: "h2", kind: "horizontal", a: A(4), b: A(3), axis: "x", value: 0 },
    { id: "v1", kind: "vertical", a: A(2), b: A(3), axis: "x", value: 0 },
    { id: "v2", kind: "vertical", a: A(1), b: A(4), axis: "x", value: 0 },
    { id: "w", kind: "dist", a: A(1), b: A(2), axis: "x", value: 40 },
    { id: "h", kind: "pline", a: { kind: "origin" }, b: A(3), axis: "x", value: 20, la: { index: 0, edge: 11 } },
  ];
  const r = solveSketch([p], dims);
  assert.deepEqual(r.problems, []);
  assert.equal(r.dof, 0);
  const q = r.profiles[0] as PathProfile;
  const at = (id: number) => q.pts.find((o) => o.id === id)!;
  near(at(2).x, 40, 1e-5); near(at(2).y, 0, 1e-5); near(at(3).x, 40, 1e-5); near(at(3).y, 20, 1e-5); near(at(4).x, 0, 1e-5); near(at(4).y, 20, 1e-5);
  near(build(r.profiles).volume!, 8000, 1e-5);
});

test("a line and an arc of a path are made tangent, whichever way the segments are stored", () => {
  for (const flipLine of [false, true]) {
    for (const flipArc of [false, true]) {
      // A line along the bottom to (20, -10), then an arc up to (20, 10) that starts off at a slant.
      const p: PathProfile = { type: "path", next: 9, pts: [P(1, -20, -10), P(2, 20, -10), P(3, 20, 10)], segs: [flipLine ? S(1, 2, 1) : S(1, 1, 2), flipArc ? S(2, 3, 2, -0.6) : S(2, 2, 3, 0.6)] };
      const dims: SketchDim[] = [{ id: "t", kind: "tangent", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, la: { index: 0, edge: 1 }, lb: { index: 0, edge: 2 } }];
      const r = solveSketch([p], dims);
      assert.deepEqual(r.problems, [], `flipLine ${flipLine} flipArc ${flipArc}`);
      const q = r.profiles[0] as PathProfile;
      // Leaving (20, -10) along +x and arriving at (20, 10): a half circle, counterclockwise from point 2 to point 3.
      near(Math.abs(q.segs[1].bulge!), 1, 1e-4);
      near(q.pts[1].x, 20, 1e-3); near(q.pts[2].y, 10, 1e-3);
    }
  }
});

// ---------- references on a part built from a path ----------
import { split, trim, nearestSegment } from "../src/pathops.ts";

test("a filleted edge of a path-built part survives a split, a trim and a resize of the path", () => {
  const eng = new Engine();
  const feats = (profiles: Profile[], dims: SketchDim[], extra: Feature[]): Feature[] => [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles, ...(dims.length ? { dims } : {}) },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
    ...extra,
  ];
  let sk = { profiles: [rect()] as Profile[], dims: [] as SketchDim[] };
  const r0 = eng.rebuild(feats(sk.profiles, sk.dims, []));
  // The top edge of the right side face (segment 15, x = 20).
  const edge = r0.edges!.find((e) => !e.seam && e.name && e.name.includes("e.s0.g15") && e.name.includes("e.end"))!;
  assert.ok(edge, "the edge between the right side and the top has a name");
  const fillet: Feature = { id: "f", type: "fillet", name: "f", radius: 2, edges: [{ m: edge.m, d: edge.d, type: edge.type, len: edge.len, adj: edge.adj, name: edge.name }] };
  const check = (label: string, x: number) => {
    const r = eng.rebuild(feats(sk.profiles, sk.dims, [fillet]));
    assert.deepEqual(r.errors, {}, label);
    const round = r.faces!.filter((f) => !f.planar);
    assert.equal(round.length, 1, label);
    near(round[0].c[0], x - 2 + 2 * Math.SQRT1_2 * 0.9, 0.2); // the rounded face sits at the right side
    assert.ok(round[0].c[2] > 8, label);
  };
  check("as drawn", 20);
  // A new point on the bottom edge, then a notch cut into the top edge by a second shape.
  sk = split(sk, 0, 11, [0, -10])!.sketch;
  check("after a split", 20);
  sk.profiles.push({ type: "rect", x: -10, y: 10, w: 6, h: 8 });
  for (const q of [[-10, 10], [-13, 12], [-7, 12], [-10, 14]] as [number, number][]) {
    const h = nearestSegment(sk.profiles, q, 0.5)!;
    sk = trim(sk, h.index, h.seg, q)!.sketch;
  }
  assert.equal(sk.profiles.length, 1);
  check("after a notch", 20);
  // Move the right side out by 10 (both of its points).
  const p = sk.profiles[0] as PathProfile;
  for (const o of p.pts) if (Math.abs(o.x - 20) < 1e-9) o.x = 30;
  check("after a resize", 30);
});
