// Reference planes and axes: a plane offset from a face or turned about an edge, a profile drawn on the plane, a
// mirror across the plane, an axis on a round edge with a pattern around the axis, and an axis where two planes cross.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine, edgeLine } from "../src/engine.ts";
import type { EdgeMeta } from "../src/engine.ts";
import type { EdgeSig, Feature, V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const nearV = (a: V3, b: V3, tol = 1e-6) => a.forEach((v, k) => near(v, b[k], tol));
const sig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });

// A block 40 x 20 x 10 with its corner at the origin.
const block: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 10, w: 40, h: 20 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
];

test("a plane 5 above the top face takes a profile, and a boss drawn there reaches down to the part", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(block);
  const top = r0.faces.find((f) => f.planar && f.n[2] > 0.99)!;
  const r = eng.rebuild([
    ...block,
    { id: "p", type: "plane", name: "Plane 1", from: { kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, angle: 0, offset: 5 },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "datum", id: "p" }, profiles: [{ type: "circle", x: 20, y: 10, r: 4 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 5, op: "add", flip: true },
  ]);
  assert.deepEqual(r.errors, {});
  near(r.frames.p.o[2], 15);
  nearV(r.frames.p.n, [0, 0, 1]);
  // The boss runs from the plane down to the top face, so the part stays one solid.
  near(r.volume, 8000 + Math.PI * 16 * 5, 1e-6);
  near(r.bbox!.max[2], 15);
});

test("a plane turned 45 degrees about the top front edge passes through the edge", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(block);
  const top = r0.faces.find((f) => f.planar && f.n[2] > 0.99)!;
  const edge = r0.edges.find((e) => e.type === "LINE" && Math.abs(e.m[1]) < 1e-9 && Math.abs(e.m[2] - 10) < 1e-9)!;
  const r = eng.rebuild([
    ...block,
    { id: "p", type: "plane", name: "Plane 1", from: { kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, about: { kind: "edge", sig: sig(edge) }, angle: 45, offset: 0 },
  ]);
  assert.deepEqual(r.errors, {});
  const f = r.frames.p;
  near(Math.abs(f.n[1]), Math.SQRT1_2);
  near(f.n[2], Math.SQRT1_2);
  near(Math.abs(f.x[0]), 1);
  // Both ends of the edge lie on the plane.
  for (const q of [edge.a, edge.b]) near(f.n[0] * (q[0] - f.o[0]) + f.n[1] * (q[1] - f.o[1]) + f.n[2] * (q[2] - f.o[2]), 0);
  // The plane leans away from the part, over the front of the block.
  near(f.n[1], -Math.SQRT1_2);
});

test("a mirror across a plane at the right end doubles the block", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    ...block,
    { id: "p", type: "plane", name: "Plane 1", from: { kind: "base", name: "YZ" }, angle: 0, offset: 40 },
    { id: "m", type: "mirror", name: "Mirror 1", plane: "YZ", datum: "p" },
  ]);
  assert.deepEqual(r.errors, {});
  near(r.volume, 16000, 1e-6);
  near(r.bbox!.max[0], 80);
  near(r.bbox!.min[0], 0);
});

test("an axis on the rim of a hole carries a circular pattern around the hole", () => {
  const eng = new Engine();
  const holed: Feature[] = [
    ...block,
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "circle", x: 10, y: 10, r: 3 }] },
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 10, op: "cut" },
  ];
  const r0 = eng.rebuild(holed);
  assert.deepEqual(r0.errors, {});
  const rim = r0.edges.find((e) => e.type === "CIRCLE" && Math.abs(e.m[2] - 10) < 1e-9 && Math.abs(e.len - 6 * Math.PI) < 1e-6)!;
  assert.ok(rim, "the top rim of the hole");
  const line = edgeLine(rim)!;
  near(line.p[0], 10);
  near(line.p[1], 10);
  near(Math.abs(line.d[2]), 1);
  const r = eng.rebuild([
    ...holed,
    { id: "ax", type: "axis", name: "Axis 1", on: { kind: "edge", sig: sig(rim) } },
    { id: "s3", type: "sketch", name: "s3", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "circle", x: 16, y: 10, r: 1 }] },
    { id: "c2", type: "extrude", name: "c2", sketch: "s3", distance: 10, op: "cut" },
    { id: "pt", type: "pattern", name: "Pattern 1", source: "c2", kind: "circular", axis: "z", datum: "ax", count: 4, spacing: 360 },
  ]);
  assert.deepEqual(r.errors, {});
  near(r.axes.ax.p[0], 10);
  near(r.axes.ax.p[1], 10);
  near(r.volume, 8000 - Math.PI * 9 * 10 - 4 * Math.PI * 10, 1e-6);
  // The four small holes sit around the big one: one of them at (10, 4).
  assert.ok(r.faces.some((f) => f.axis && Math.abs(f.axis.r - 1) < 1e-6 && Math.abs(f.axis.p[0] - 10) < 1e-6 && Math.abs(f.axis.p[1] - 4) < 1e-6));
  // An edge of an axis saved without a name: the build reports the name, for the application to write into the file.
  const bare = { ...sig(rim) };
  delete bare.name;
  const again = new Engine().rebuild([...holed, { id: "ax", type: "axis", name: "Axis 1", on: { kind: "edge", sig: bare } }]);
  assert.equal(Object.values(again.names ?? {}).length, 1);
  assert.equal(Object.values(again.names ?? {})[0], rim.name);
});

test("an axis where two planes cross, and a linear pattern along the axis", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    ...block,
    { id: "p", type: "plane", name: "Plane 1", from: { kind: "base", name: "XY" }, angle: 0, offset: 10 },
    { id: "ax", type: "axis", name: "Axis 1", on: { kind: "planes", a: { kind: "datum", id: "p" }, b: { kind: "base", name: "YZ" } } },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "circle", x: 5, y: 5, r: 1 }] },
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 10, op: "cut" },
    { id: "pt", type: "pattern", name: "Pattern 1", source: "c", kind: "linear", axis: "x", datum: "ax", count: 3, spacing: 5 },
  ]);
  assert.deepEqual(r.errors, {});
  const a = r.axes.ax;
  near(Math.abs(a.d[1]), 1);
  near(a.p[0], 0);
  near(a.p[2], 10);
  near(r.volume, 8000 - 3 * Math.PI * 10, 1e-6);
});

test("a profile on a suppressed plane, a plane turned about a line square to the plane, and parallel planes report errors", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    ...block,
    { id: "p", type: "plane", name: "Plane 1", from: { kind: "base", name: "XY" }, angle: 0, offset: 20, suppressed: true },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "datum", id: "p" }, profiles: [{ type: "circle", x: 0, y: 0, r: 1 }] },
    { id: "q", type: "plane", name: "Plane 2", from: { kind: "base", name: "XY" }, about: { kind: "base", name: "z" }, angle: 30, offset: 0 },
    { id: "ax", type: "axis", name: "Axis 1", on: { kind: "planes", a: { kind: "base", name: "XY" }, b: { kind: "base", name: "XY", offset: 5 } } },
  ]);
  assert.match(r.errors.s2, /suppressed/);
  assert.match(r.errors.q, /square to the plane/);
  assert.match(r.errors.ax, /parallel/);
  near(r.volume, 8000, 1e-6);
});
