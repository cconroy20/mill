// Spline segments in profiles: closed chains with a spline build solids in both kernels (run with MILL_KERNEL=native
// for the native one), the side face of a spline is named like a line's, and the exact curves are exact.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { profileArea, projectEdge } from "../src/model.ts";
import { extend, split, trim } from "../src/pathops.ts";
import { parseDXFFile, sketchToDXF } from "../src/dxf.ts";
import { importOutlines } from "../src/outlines.ts";
import type { Feature, PathProfile, PlaneRef, Profile, V2 } from "../src/model.ts";
import { interpolate, sampleSpline, splitSpline, splineCurve, evalSpline, domain, reverseSpline } from "../src/spline.ts";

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

test("Project: a B-spline edge of the part comes in as an exact spline segment", () => {
  const eng = new Engine();
  const r = eng.rebuild([sketch("s", XY, [lens([[3, 4], [7, 2]])]), extrude("e", "s", 5)]);
  const top = r.edges.filter((e) => e.type === "BSPLINE_CURVE" && Math.abs(e.m[2] - 5) < 1e-9);
  assert.equal(top.length, 1);
  assert.ok(top[0].bspline, "the edge carries its curve");
  const frame = { o: [0, 0, 5] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number] };
  const g = projectEdge(top[0], frame);
  assert.ok(g && g.type === "path");
  const seg = (g as PathProfile).segs[0];
  assert.ok(seg.spline && !("through" in seg.spline));
  // The projected curve is the drawn one: same points at the same fractions of the curve.
  const drawn = interpolate([[0, 0], [3, 4], [7, 2], [10, 0]]);
  const pa = (g as PathProfile).pts.find((q) => q.id === seg.a)!;
  const got = splineCurve([pa.x, pa.y], [(g as PathProfile).pts.find((q) => q.id === seg.b)!.x, 0], seg.spline!);
  // The kernel may hold the edge the other way round: then the projected segment runs from (10, 0).
  const want = pa.x > 5 ? (reverseSpline(drawn) as typeof drawn) : drawn;
  const [l0, h0] = domain(want);
  const [l1, h1] = domain(got);
  for (const t of [0.1, 0.35, 0.5, 0.8]) {
    const a = evalSpline(want, l0 + (h0 - l0) * t).p;
    const b = evalSpline(got, l1 + (h1 - l1) * t).p;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6, `at ${t}: ${a} vs ${b}`);
  }
  // An extrusion of the projected curve closed by a line builds, to the same volume.
  const proj: PathProfile = { ...(g as PathProfile), construction: false, segs: [seg, { id: 4, a: 2, b: 1 }] };
  const r2 = eng.rebuild([sketch("s", XY, [lens([[3, 4], [7, 2]])]), extrude("e", "s", 5), sketch("t", { kind: "base", name: "XY", offset: 5 }, [proj]), extrude("f", "t", 5, "add")]);
  assert.deepEqual(r2.errors, {});
  assert.ok(Math.abs(r2.volume - r.volume * 2) / r.volume < 1e-6, `${r2.volume} vs ${2 * r.volume}`);
  eng.dispose();
});

test("DXF round trip: a spline is written as a SPLINE and read back exact; an import builds to the same volume", () => {
  const p = lens([[3, 4], [7, 2]]);
  const text = sketchToDXF([p]);
  assert.match(text, /\nSPLINE\n/);
  assert.match(text, /\nAC1015\n/);
  const back = parseDXFFile(text).filter((q) => q.t === "spline");
  assert.equal(back.length, 1);
  const want = interpolate([[0, 0], [3, 4], [7, 2], [10, 0]]);
  const got = (back[0] as { bs: typeof want }).bs;
  assert.equal(got.degree, want.degree);
  for (const t of [0, 0.2, 0.5, 0.9, 1]) {
    const a = evalSpline(want, t).p;
    const b = evalSpline(got, t).p;
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9);
  }
  // The file as an import: one closed outline (a path holding the spline), and it extrudes like the original.
  const imp = importOutlines("dxf", text);
  assert.equal(imp.closed, 1);
  assert.equal(imp.profiles.length, 1);
  assert.equal(imp.profiles[0].type, "path");
  const eng = new Engine();
  const a = eng.rebuild([sketch("s", XY, [p]), extrude("e", "s", 5)]);
  const b = eng.rebuild([sketch("s", XY, imp.profiles), extrude("e", "s", 5)]);
  assert.deepEqual(b.errors, {});
  assert.ok(Math.abs(a.volume - b.volume) / a.volume < 1e-6, `${a.volume} vs ${b.volume}`);
  eng.dispose();
});

test("DXF import: a closed spline comes in as two segments; fit points alone give a spline through them", () => {
  const w = Math.SQRT1_2;
  // A full circle as a rational quadratic NURBS (nine control points, knots 0 0 0 1 1 2 2 3 3 4 4 4).
  const ctrl: V2[] = [[5, 0], [5, 5], [0, 5], [-5, 5], [-5, 0], [-5, -5], [0, -5], [5, -5], [5, 0]];
  const wts = [1, w, 1, w, 1, w, 1, w, 1];
  const knots = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];
  const ent = `0\nSPLINE\n8\n0\n70\n9\n71\n2\n72\n${knots.length}\n73\n${ctrl.length}\n${knots.map((k) => `40\n${k}\n`).join("")}${wts.map((k) => `41\n${k}\n`).join("")}${ctrl.map((c) => `10\n${c[0]}\n20\n${c[1]}\n30\n0\n`).join("")}`;
  const text = `0\nSECTION\n2\nENTITIES\n${ent}0\nENDSEC\n0\nEOF\n`;
  const imp = importOutlines("dxf", text);
  assert.equal(imp.closed, 1);
  const path = imp.profiles[0] as PathProfile;
  assert.equal(path.type, "path");
  assert.equal(path.segs.length, 2);
  const eng = new Engine();
  const r = eng.rebuild([sketch("s", XY, imp.profiles), extrude("e", "s", 1)]);
  assert.deepEqual(r.errors, {});
  // The kernel integrates the volume of a rational surface to about 4e-4 here; the area of the face is exact.
  assert.ok(Math.abs(r.volume - Math.PI * 25) < 0.05, `volume ${r.volume}`);
  // Fit points only.
  const fit = `0\nSECTION\n2\nENTITIES\n0\nSPLINE\n8\n0\n70\n0\n71\n3\n11\n0\n21\n0\n11\n3\n21\n4\n11\n7\n21\n2\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n`;
  const f = importOutlines("dxf", fit);
  assert.equal(f.open, 1);
  const seg = (f.profiles[0] as PathProfile).segs[0];
  assert.ok(seg.spline && "through" in seg.spline && seg.spline.through.length === 2);
  eng.dispose();
});

test("Split and Trim work on a spline; Extend refuses it", () => {
  const sk = { profiles: [lens([[3, 4], [7, 2]]) as Profile], dims: [] };
  const sp = split(sk, 0, 2, [5, 3.3]);
  assert.ok(sp);
  const path = sp!.sketch.profiles[0] as PathProfile;
  const splines = path.segs.filter((s) => s.spline);
  assert.equal(splines.length, 2);
  // The two pieces together are the same curve: same area under the closed profile.
  const before = profileArea(sk.profiles[0]);
  assert.ok(Math.abs(profileArea(path) - before) < 1e-9, `${profileArea(path)} vs ${before}`);
  // A vertical line across the spline: Trim removes the part of the spline beyond the crossing.
  const cut: Profile = { type: "poly", pts: [[5, -5], [5, 10]], construction: false };
  const tr = trim({ profiles: [sk.profiles[0], cut], dims: [] }, 0, 2, [8.5, 1]);
  assert.ok(tr);
  assert.ok(tr!.index >= 0);
  assert.equal(extend({ profiles: [sk.profiles[0]], dims: [] }, 0, 2, [1, 1]), null);
});
