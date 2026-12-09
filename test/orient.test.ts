// Orient: a chosen flat face becomes the bottom of the part on the XY plane; the part is turned and centered.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { Feature, Frame, V3 } from "../src/model.ts";
import { cross, dot, norm, sub, toLocal, toWorld, unplaceDir, unplacePoint } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
// A bar standing on end: 9 x 3 in plan, 35 tall, off to one side of the origin, with a hole through its broad face.
const bar: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 7, w: 9, h: 3 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 35, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XZ", offset: 0 }, profiles: [{ type: "circle", x: 20, y: 28, r: 2 }] },
  { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 50, op: "cut", symmetric: true },
];

test("the broad face goes down, the part lies along X after a quarter turn, centered, with the same volume", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(bar);
  assert.deepEqual(r0.errors, {});
  const broad = r0.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  assert.ok(Math.abs(broad.n[1]) > 0.99, "the broad face looks along y");
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 0 };
  const r1 = eng.rebuild([...bar, orient]);
  assert.deepEqual(r1.errors, {});
  near(r1.volume!, r0.volume!, 1e-9);
  const size = (r: typeof r1) => r.bbox!.max.map((v, i) => v - r.bbox!.min[i]);
  assert.deepEqual(size(r1).map((v) => +v.toFixed(6)), [9, 35, 3]);
  near(r1.bbox!.min[2], 0); near(r1.bbox!.min[0], -4.5); near(r1.bbox!.min[1], -17.5);
  // The chosen face is the bottom now.
  const bottom = r1.faces!.find((f) => f.planar && f.n[2] < -0.99)!;
  near(bottom.area, broad.area, 1e-9);
  assert.equal(bottom.name, broad.name, "faces keep their names through the move");
  assert.equal(checkMesh(r1.mesh!).openEdges, 0);
  // A quarter turn puts the long side along X; flipping puts the face on top.
  const r2 = eng.rebuild([...bar, { ...orient, spin: 90 }]);
  assert.deepEqual(size(r2).map((v) => +v.toFixed(6)), [35, 9, 3]);
  const r3 = eng.rebuild([...bar, { ...orient, up: true }]);
  const top = r3.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  near(top.area, broad.area, 1e-9); near(top.c[2], 0);
});

test("features after the orientation build on the moved part, and an earlier edit carries through", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(bar);
  const broad = r0.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 90 };
  const r1 = eng.rebuild([...bar, orient]);
  const top = r1.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const pocket: Feature[] = [
    { id: "s3", type: "sketch", name: "s3", plane: { kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, profiles: [{ type: "rect", x: -10, y: 0, w: 6, h: 4 }] },
    { id: "p", type: "extrude", name: "p", sketch: "s3", distance: 1, op: "cut" },
  ];
  const r2 = eng.rebuild([...bar, orient, ...pocket]);
  assert.deepEqual(r2.errors, {});
  near(r2.volume!, r0.volume! - 24, 1e-6);
  // Make the bar taller before the orientation: everything after follows.
  const taller = bar.map((f) => (f.id === "e" ? { ...f, distance: 45 } : f)) as Feature[];
  const r3 = eng.rebuild([...taller, orient, ...pocket]);
  assert.deepEqual(r3.errors, {});
  near(r3.bbox!.max[0] - r3.bbox!.min[0], 45);
  near(r3.bbox!.min[2], 0);
});

test("the profiles, holes, planes and axes of features before an Orient are reported where the part ends up", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(bar);
  // A hole down the middle of the top, a plane through the middle (x = 20) and an axis along one upright edge.
  const edge = r0.edges!.find((e) => e.type === "LINE" && Math.abs(e.d[2]) > 0.99 && Math.abs(e.m[0] - 15.5) < 1e-9 && Math.abs(e.m[1] - 5.5) < 1e-9)!;
  assert.ok(edge, "an upright edge of the bar");
  const more: Feature[] = [
    { id: "h", type: "hole", name: "h", face: { c: [20, 7, 35], n: [0, 0, 1] }, positions: [[20, 7]], kind: "simple", standard: "iso", size: "M2", fit: "normal", diameter: 1.5, throughAll: false, depth: 10 },
    { id: "p", type: "plane", name: "p", from: { kind: "base", name: "YZ" }, angle: 0, offset: 20 },
    { id: "ax", type: "axis", name: "ax", on: { kind: "edge", sig: { m: edge.m, d: edge.d, type: edge.type, len: edge.len, adj: edge.adj, name: edge.name } } },
  ];
  const r1 = eng.rebuild([...bar, ...more]);
  assert.deepEqual(r1.errors, {});
  const broad = r1.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 90 };
  const r2 = eng.rebuild([...bar, ...more, orient]);
  assert.deepEqual(r2.errors, {});
  const b = r2.bbox!;
  // The corners of the bar's profile are corners of the turned bar.
  for (const q of [[15.5, 5.5], [24.5, 5.5], [15.5, 8.5], [24.5, 8.5]] as [number, number][]) {
    const w = toWorld(r2.frames.s, q);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(w[k] - b.min[k]) < 1e-6 || Math.abs(w[k] - b.max[k]) < 1e-6, `corner ${q} at ${w}`);
  }
  // The hole position is on the center line of the hole.
  const at = toWorld(r2.frames.h, [20, 7]);
  const bore = r2.faces!.find((f) => f.axis && Math.abs(f.axis.r - 0.75) < 1e-6)!.axis!;
  assert.ok(norm(cross(sub(at, bore.p), bore.d)) < 1e-6, "the hole position on the hole axis");
  // The plane still passes through the middle of the bar, and the axis still runs along the edge.
  const onPlane = (f: Frame, p: V3) => Math.abs(dot(sub(p, f.o), f.n));
  assert.ok(onPlane(r2.frames.p, at) < 1e-6 && onPlane(r2.frames.p, r2.centerOfMass!) < 1e-6);
  const line = r2.axes.ax;
  const off = (p: V3) => norm(cross(sub(p, line.p), line.d));
  assert.ok(r2.edges!.some((e) => e.type === "LINE" && off(e.a) < 1e-6 && off(e.b) < 1e-6), "an edge of the turned bar on the axis");
  // Rolled back above the Orient, the part and the frames stay where the Orient put them.
  const r3 = eng.rebuild([...bar, ...more, orient], { upTo: bar.length + more.length });
  assert.equal(r3.view?.length, 1);
  for (const k of ["o", "x", "y", "n"] as const) r3.frames.s[k].forEach((v, j) => near(v, r2.frames.s[k][j]));
  r3.bbox!.min.forEach((v, j) => near(v, b.min[j]));
  r3.bbox!.max.forEach((v, j) => near(v, b.max[j]));
});

test("a reference plane made before an Orient turns with the part for the profiles drawn on the plane after the Orient", () => {
  const eng = new Engine();
  const p: Feature = { id: "p", type: "plane", name: "p", from: { kind: "base", name: "YZ" }, angle: 0, offset: 20 };
  const r0 = eng.rebuild([...bar, p]);
  assert.deepEqual(r0.errors, {});
  // A round cut through the middle of the bar, drawn on the plane: the same cut before and after the Orient.
  const mid = toLocal(r0.frames.p, [20, 7, 17.5]);
  const cut = (id: string): Feature[] => [
    { id: `s${id}`, type: "sketch", name: `s${id}`, plane: { kind: "datum", id: "p" }, profiles: [{ type: "circle", x: mid[0], y: mid[1], r: 1 }] },
    { id: `c${id}`, type: "extrude", name: `c${id}`, sketch: `s${id}`, distance: 20, op: "cut", symmetric: true },
  ];
  const before = eng.rebuild([...bar, p, ...cut("a")]);
  const removed = r0.volume - before.volume;
  near(removed, Math.PI * 9, 1e-3);
  const broad = r0.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 90 };
  const turned = eng.rebuild([...bar, p, orient]);
  const after = eng.rebuild([...bar, p, orient, ...cut("b")]);
  assert.deepEqual(after.errors, {});
  near(turned.volume - after.volume, removed, 1e-6);
  // The profile lies in the plane as shown.
  for (const k of ["o", "x", "y", "n"] as const) after.frames.sb[k].forEach((v, j) => near(v, after.frames.p[k][j]));
});

test("a part rolled back above an Orient is shown where the Orient put the part, and a face picked there is stored where the features are built", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(bar);
  const broad = r0.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 90 };
  const all = [...bar, orient];
  const r1 = eng.rebuild(all);
  // Back to the bar with no hole: the same box, turned and set down as the Orient left the part.
  const r2 = eng.rebuild(all, { upTo: 2 });
  assert.deepEqual(r2.errors, {});
  assert.equal(r2.view?.length, 1);
  r2.bbox!.min.forEach((v, j) => near(v, r1.bbox!.min[j]));
  r2.bbox!.max.forEach((v, j) => near(v, r1.bbox!.max[j]));
  near(r2.volume!, 9 * 3 * 35, 1e-9);
  // The top of the bar as shown faces along the floor; moved back, the face is the top again (z = 35, facing up).
  const top = r2.faces!.find((f) => f.name && r0.faces!.find((g) => g.name === f.name && g.planar && g.n[2] > 0.99))!;
  assert.ok(top && Math.abs(top.n[2]) < 1e-9, "the top is turned");
  const c = unplacePoint(top.c, r2.view!);
  const n = unplaceDir(top.n, r2.view!);
  near(c[2], 35);
  near(n[2], 1);
  // With the Orient suppressed, nothing is moved.
  const r3 = eng.rebuild([...bar, { ...orient, suppressed: true }], { upTo: 2 });
  assert.equal(r3.view, undefined);
  near(r3.bbox!.max[2], 35);
});

test("rolled back above an Orient, holes found and files written are of the part as shown", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(bar);
  const broad = r0.faces!.filter((f) => f.planar).sort((a, b) => b.area - a.area)[0];
  const orient: Feature = { id: "o", type: "orient", name: "o", face: { c: broad.c, n: broad.n, name: broad.name }, spin: 90 };
  const end = eng.rebuild([...bar, orient]);
  const back = eng.rebuild([...bar, orient], { upTo: bar.length });
  assert.equal(back.view?.length, 1);
  // The hole across the bar, found on the part as shown: on the axis of the round face shown.
  const holes = eng.recognizeHoles();
  assert.equal(holes.length, 1);
  const bore = back.faces!.find((f) => f.axis && Math.abs(f.axis.r - 2) < 1e-6)!.axis!;
  assert.ok(norm(cross(sub(holes[0].at, bore.p), bore.d)) < 1e-6, "the hole on the shown axis");
  assert.ok(Math.abs(Math.abs(dot(holes[0].dir, bore.d)) - 1) < 1e-9);
  // The mesh for a 3D print fills the box of the part as shown, which is the box at the end of the list.
  const m = eng.printMesh();
  for (let k = 0; k < 3; k++) {
    let lo = Infinity, hi = -Infinity;
    for (let i = k; i < m.positions.length; i += 3) { lo = Math.min(lo, m.positions[i]); hi = Math.max(hi, m.positions[i]); }
    near(lo, end.bbox!.min[k], 1e-5);
    near(hi, end.bbox!.max[k], 1e-5);
  }
});
