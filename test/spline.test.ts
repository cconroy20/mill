// Spline segments in profiles: closed chains with a spline build solids in both kernels (run with MILL_KERNEL=native
// for the native one), the side face of a spline is named like a line's, and the exact curves are exact.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { Feature, PathProfile, PlaneRef, Profile, V2 } from "../src/model.ts";
import { interpolate, sampleSpline, splitSpline, evalSpline, domain, reverseSpline } from "../src/spline.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const sketch = (id: string, plane: PlaneRef, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane, profiles });
// A cut runs against the profile normal unless flipped.
const extrude = (id: string, sk: string, distance: number, op: "add" | "cut" = "add"): Feature => ({ id, type: "extrude", name: id, sketch: sk, distance, op, ...(op === "cut" ? { flip: true } : {}) });

/** a (0,0) to b (10,0) by a spline through two points, closed by a line b to a. */
const lens = (through: V2[]): PathProfile => ({
  type: "path",
  pts: [
    { id: 0, x: 0, y: 0 },
    { id: 1, x: 10, y: 0 },
  ],
  segs: [
    { id: 2, a: 0, b: 1, spline: { through } },
    { id: 3, a: 1, b: 0 },
  ],
  next: 4,
});

const shoelace = (pts: V2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += (pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]) / 2;
  }
  return Math.abs(a);
};

test("a closed profile with a through-point spline extrudes to the volume of its fine polyline", () => {
  const eng = new Engine();
  const p = lens([[3, 4], [7, 2]]);
  const r = eng.rebuild([sketch("s", XY, [p]), extrude("e", "s", 5)]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  const poly = sampleSpline(interpolate([[0, 0], [3, 4], [7, 2], [10, 0]]), 4000);
  const expect = shoelace(poly) * 5;
  assert.ok(Math.abs(r.volume - expect) / expect < 1e-6, `volume ${r.volume} vs ${expect}`);
  // The side face of the spline is named by the id of its segment, like a line.
  assert.ok(r.faces.some((f) => f.name === "e.s0.g2"), "spline side face named e.s0.g2");
  assert.ok(r.faces.some((f) => f.name === "e.s0.g3"), "line side face named e.s0.g3");
  eng.dispose();
});

test("an exact rational B-spline: the quarter circle is a quarter disc", () => {
  const eng = new Engine();
  const R = 7;
  const w = Math.SQRT1_2;
  const p: PathProfile = {
    type: "path",
    pts: [
      { id: 0, x: R, y: 0 },
      { id: 1, x: 0, y: R },
      { id: 2, x: 0, y: 0 },
    ],
    segs: [
      { id: 3, a: 0, b: 1, spline: { degree: 2, poles: [[R, 0], [R, R], [0, R]], weights: [1, w, 1], knots: [0, 1], mults: [3, 3] } },
      { id: 4, a: 1, b: 2 },
      { id: 5, a: 2, b: 0 },
    ],
    next: 6,
  };
  const r = eng.rebuild([sketch("s", XY, [p]), extrude("e", "s", 2)]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.ok(Math.abs(r.volume - (Math.PI * R * R * 2) / 4) < 1e-6, `volume ${r.volume}`);
  eng.dispose();
});

test("a spline cut and a spline revolve", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("b", XY, [{ type: "rect", x: 5, y: 0, w: 20, h: 20 }]),
    extrude("e1", "b", 4),
    sketch("c", XY, [lens([[3, 3], [7, 3]])]),
    extrude("e2", "c", 4, "cut"),
  ];
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  const area = shoelace(sampleSpline(interpolate([[0, 0], [3, 3], [7, 3], [10, 0]]), 4000));
  assert.ok(Math.abs(r.volume - (400 - area) * 4) < 1e-4, `cut volume ${r.volume}`);
  // Revolved about the profile x axis: Pappus, volume 2 pi * (centroid y) * area, from the fine polyline.
  const poly = sampleSpline(interpolate([[0, 1], [3, 4], [7, 3], [10, 1]]), 4000);
  const rev = new Engine();
  const p: PathProfile = {
    type: "path",
    pts: [
      { id: 0, x: 0, y: 1 },
      { id: 1, x: 10, y: 1 },
    ],
    segs: [
      { id: 2, a: 0, b: 1, spline: { through: [[3, 4], [7, 3]] } },
      { id: 3, a: 1, b: 0 },
    ],
    next: 4,
  };
  const rr = rev.rebuild([sketch("s", { kind: "base", name: "XZ" }, [p]), { id: "r", type: "revolve", name: "r", sketch: "s", axis: "x", angle: 360, op: "add" }]);
  assert.deepEqual(rr.errors, {});
  let area2 = 0;
  let cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const c = poly[i][0] * poly[j][1] - poly[j][0] * poly[i][1];
    area2 += c;
    cy += (poly[i][1] + poly[j][1]) * c;
  }
  const A = area2 / 2;
  const V = Math.abs(2 * Math.PI * (cy / (6 * A)) * A);
  assert.ok(Math.abs(rr.volume - V) / V < 1e-5, `revolve ${rr.volume} vs ${V}`);
  eng.dispose();
  rev.dispose();
});

test("splitting a B-spline keeps the curve; reversing walks it backward", () => {
  const bs = interpolate([[0, 0], [3, 2], [6, -1], [10, 0], [12, 5]]);
  const [l, r] = splitSpline(bs, 0.4);
  for (const u of [0.1, 0.3]) {
    const a = evalSpline(bs, u).p;
    const b = evalSpline(l, u).p;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9);
  }
  for (const u of [0.5, 0.9]) {
    const a = evalSpline(bs, u).p;
    const b = evalSpline(r, u).p;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9);
  }
  const rev = reverseSpline(bs) as typeof bs;
  const [lo, hi] = domain(rev);
  const p0 = evalSpline(rev, lo).p;
  assert.ok(Math.hypot(p0[0] - 12, p0[1] - 5) < 1e-9 && hi > lo);
});

test("a sweep along a spline path: a circle carried along an exact quarter circle makes a quarter torus", () => {
  const eng = new Engine();
  const w = Math.SQRT1_2;
  const path: PathProfile = {
    type: "path",
    pts: [
      { id: 1, x: 0, y: 0 },
      { id: 2, x: 20, y: 20 },
    ],
    segs: [{ id: 3, a: 1, b: 2, spline: { degree: 2, poles: [[0, 0], [20, 0], [20, 20]], weights: [1, w, 1], knots: [0, 1], mults: [3, 3] } }],
    next: 4,
  };
  const r = eng.rebuild([
    sketch("p", XY, [path]),
    sketch("s", { kind: "base", name: "YZ" }, [{ type: "circle", x: 0, y: 0, r: 3 }]),
    { id: "sw", type: "sweep", name: "Sweep 1", sketch: "s", path: "p", op: "add" },
  ]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  const expect = Math.PI * 9 * ((Math.PI * 20) / 2);
  assert.ok(Math.abs(r.volume - expect) / expect < 1e-5, `volume ${r.volume} vs ${expect}`);
  eng.dispose();
});
