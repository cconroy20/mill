// Orient: a chosen flat face becomes the bottom of the part on the XY plane; the part is turned and centered.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { Feature } from "../src/model.ts";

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
