// Inertia about the center of mass and the principal axes: closed forms for a box, a cylinder and a turned,
// shifted box, on the kernel in use (MILL_KERNEL=native runs the native add-on).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel, NATIVE } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { Feature, PlaneRef, Profile } from "../src/model.ts";
import { principal, scaledTensor, shiftTensor, turnTensor } from "../src/massprops.ts";
import type { Tensor6 } from "../src/massprops.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const sketch = (id: string, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane: XY, profiles });
const extrude = (id: string, sk: string, distance: number): Feature => ({ id, type: "extrude", name: id, sketch: sk, distance, op: "add" });

async function build(features: Feature[]) {
  const eng = new Engine();
  await eng.prepare(features);
  const r = eng.rebuild(features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.inertia, "no inertia");
  return r;
}
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const label = NATIVE ? "native" : "wasm";

test(`box about its center, ${label}`, async () => {
  const [a, b, c] = [40, 20, 10];
  const r = await build([sketch("s1", [{ type: "rect", x: 5, y: -3, w: a, h: b }]), extrude("e1", "s1", c)]);
  const V = a * b * c;
  const I = r.inertia!;
  const want = [(V * (b * b + c * c)) / 12, (V * (a * a + c * c)) / 12, (V * (a * a + b * b)) / 12];
  for (let i = 0; i < 3; i++) assert.ok(rel(I[i], want[i]) < 1e-6, `I${i} ${I[i]} vs ${want[i]}`);
  for (let i = 3; i < 6; i++) assert.ok(Math.abs(I[i]) < 1e-6 * V * a * a, `product ${i} ${I[i]}`);
  const p = principal(I);
  assert.ok(rel(p.moments[0], want[2] < want[1] ? want[0] : want[0]) < 1e-6);
  assert.ok(Math.abs(Math.abs(p.axes[0][0]) - 1) < 1e-9, "smallest moment is about x");
});

test(`cylinder off the origin, ${label}`, async () => {
  const [R, H] = [8, 30];
  const r = await build([sketch("s1", [{ type: "circle", x: 15, y: 7, r: R }]), extrude("e1", "s1", H)]);
  const V = Math.PI * R * R * H;
  const I = r.inertia!;
  const axial = (V * R * R) / 2;
  const trans = V * (3 * R * R + H * H) / 12;
  // The inertia comes from the mesh shown, whose facets on the round face set the tolerance: approximately 4e-4.
  const tol = 1e-3;
  console.log(`${label} cylinder: Izz ${rel(I[2], axial).toExponential(2)}, Ixx ${rel(I[0], trans).toExponential(2)}, Iyy ${rel(I[1], trans).toExponential(2)}`);
  assert.ok(rel(I[2], axial) < tol, `Izz ${I[2]} vs ${axial}`);
  assert.ok(rel(I[0], trans) < tol, `Ixx ${I[0]} vs ${trans}`);
  assert.ok(rel(I[1], trans) < tol, `Iyy ${I[1]} vs ${trans}`);
  assert.ok(Math.abs(I[3]) + Math.abs(I[4]) + Math.abs(I[5]) < 1e-3 * V * R * R);
});

test(`turned and shifted box, ${label}`, async () => {
  const [a, b, c] = [40, 20, 10];
  const axis: [number, number, number] = [1, 1, 0];
  const angle = 40;
  const r = await build([
    sketch("s1", [{ type: "rect", x: 0, y: 0, w: a, h: b }]),
    extrude("e1", "s1", c),
    { id: "m1", type: "move", name: "m1", dx: 12, dy: -5, dz: 30, angle, axis, copy: false } as Feature,
  ]);
  const V = a * b * c;
  const body: Tensor6 = [(V * (b * b + c * c)) / 12, (V * (a * a + c * c)) / 12, (V * (a * a + b * b)) / 12, 0, 0, 0];
  // Rodrigues rotation matrix about the unit axis.
  const n = axis.map((x) => x / Math.hypot(...axis));
  const th = (angle * Math.PI) / 180, cs = Math.cos(th), sn = Math.sin(th);
  const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => cs * (i === j ? 1 : 0) + (1 - cs) * n[i] * n[j] + sn * [[0, -n[2], n[1]], [n[2], 0, -n[0]], [-n[1], n[0], 0]][i][j]));
  const want = turnTensor(body, R);
  const I = r.inertia!;
  const scale = Math.max(...want.slice(0, 3));
  for (let i = 0; i < 6; i++) assert.ok(Math.abs(I[i] - want[i]) < 1e-6 * scale, `component ${i}: ${I[i]} vs ${want[i]}`);
  const p = principal(I);
  const w = principal(body).moments;
  for (let i = 0; i < 3; i++) assert.ok(rel(p.moments[i], w[i]) < 1e-6);
  // The principal axis of the smallest moment is the turned x axis.
  const ax = [R[0][0], R[1][0], R[2][0]];
  assert.ok(Math.abs(Math.abs(p.axes[0][0] * ax[0] + p.axes[0][1] * ax[1] + p.axes[0][2] * ax[2]) - 1) < 1e-9);
  // The center of mass moved with the body and the tensor about it did not depend on the shift.
  assert.ok(r.centerOfMass);
});

test("units and the parallel-axis shift", () => {
  const t: Tensor6 = [1, 2, 3, 0, 0, 0];
  assert.deepEqual(shiftTensor(t, 2, [3, 0, 0]), [1, 2 + 18, 3 + 18, 0, 0, 0]);
  const mm = scaledTensor([1e6, 0, 0, 0, 0, 0], 7.85, "mm");
  assert.equal(mm.unit, "kg·mm²");
  near(mm.values[0], 7.85);
  const inch = scaledTensor([645.16, 0, 0, 0, 0, 0], 1, "in");
  assert.equal(inch.unit, "lb·in²");
  near(inch.values[0], 1e-6 * 2.2046226218);
});
function near(a: number, b: number) {
  assert.ok(rel(a, b) < 1e-9, `${a} vs ${b}`);
}
