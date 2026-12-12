// Spline segments in profiles: closed chains with a spline build solids in both kernels (run with MILL_KERNEL=native
// for the native one), the side face of a spline is named like a line's, and the exact curves are exact.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { profileArea, projectEdge } from "../src/model.ts";
import { extend, split, trim } from "../src/pathops.ts";
import { sketchToDXF } from "../src/dxf.ts";
import { parseDXFFile } from "./dxfread.ts";
import { ellipseCurves, ellipseSweep, fitEllipse } from "../src/ellipse.ts";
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

test("DXF ELLIPSE: a full ellipse and an elliptic arc read as exact rational spline pieces", () => {
  const dxf = (extra: string) => `0\nSECTION\n2\nENTITIES\n0\nELLIPSE\n8\n0\n10\n2.0\n20\n1.0\n30\n0.0\n11\n3.0\n21\n4.0\n31\n0.0\n210\n0.0\n220\n0.0\n230\n1.0\n40\n0.5\n${extra}0\nENDSEC\n0\nEOF\n`;
  // The ellipse has center (2, 1), semi-major vector (3, 4) (length 5) and semi-minor length 2.5 along (-4, 3) / 5.
  const onEllipse = (q: V2) => {
    const d = [q[0] - 2, q[1] - 1];
    const x = (d[0] * 3 + d[1] * 4) / 25, y = (d[0] * -4 + d[1] * 3) / 12.5;
    return Math.hypot(x, y);
  };
  const full = parseDXFFile(dxf("41\n0.0\n42\n6.283185307179586\n")).filter((q) => q.t === "spline") as { bs: ReturnType<typeof interpolate> }[];
  assert.equal(full.length, 4);
  for (const s of full) for (const q of sampleSpline(s.bs, 12)) assert.ok(Math.abs(onEllipse(q) - 1) < 1e-12);
  // The pieces follow one another and close.
  for (let k = 0; k < 4; k++) {
    const e = full[k].bs.poles[full[k].bs.poles.length - 1], s = full[(k + 1) % 4].bs.poles[0];
    assert.ok(Math.hypot(e[0] - s[0], e[1] - s[1]) < 1e-12);
  }
  // The arc from 30 to 100 degrees: one piece, from the point at 30 to the point at 100 degrees.
  const t0 = Math.PI / 6, t1 = (100 * Math.PI) / 180;
  const arc = parseDXFFile(dxf(`41\n${t0}\n42\n${t1}\n`)).filter((q) => q.t === "spline") as { bs: ReturnType<typeof interpolate> }[];
  assert.equal(arc.length, 1);
  for (const q of sampleSpline(arc[0].bs, 12)) assert.ok(Math.abs(onEllipse(q) - 1) < 1e-12);
  const at = (t: number): V2 => [2 + 3 * Math.cos(t) - 2 * Math.sin(t), 1 + 4 * Math.cos(t) + 1.5 * Math.sin(t)];
  const p = arc[0].bs.poles;
  assert.ok(Math.hypot(p[0][0] - at(t0)[0], p[0][1] - at(t0)[1]) < 1e-12);
  assert.ok(Math.hypot(p[p.length - 1][0] - at(t1)[0], p[p.length - 1][1] - at(t1)[1]) < 1e-12);
});

test("an ellipse as four exact rational spline pieces extrudes to the volume of the ellipse", () => {
  const eng = new Engine();
  // Semi-axes 5 and 3, turned 30 degrees, centered at (2, 1).
  const th = Math.PI / 6;
  const u: V2 = [5 * Math.cos(th), 5 * Math.sin(th)], v: V2 = [-3 * Math.sin(th), 3 * Math.cos(th)];
  const pieces = ellipseCurves([2, 1], u, v, 0.4, 2 * Math.PI);
  assert.equal(pieces.length, 4);
  const path: PathProfile = {
    type: "path",
    pts: pieces.map((q, i) => ({ id: i, x: q.poles[0][0], y: q.poles[0][1] })),
    segs: pieces.map((q, i) => ({ id: 10 + i, a: i, b: (i + 1) % 4, spline: q })),
    next: 20,
  };
  const r = eng.rebuild([sketch("s", XY, [path]), extrude("e", "s", 4)]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  const expect = Math.PI * 5 * 3 * 4;
  assert.ok(Math.abs(r.volume - expect) / expect < 1e-9, `volume ${r.volume} vs ${expect}`);
  eng.dispose();
});

test("an elliptic edge of a solid is fitted and read back as the same ellipse", () => {
  // Points along a rotated elliptic arc, in a plane that is not an axis plane, recover its center, axes and range.
  const c: [number, number, number] = [1, 2, 3];
  const u: [number, number, number] = [0, 3, 4];
  const w: [number, number, number] = [1, 0, 0];
  const v: [number, number, number] = [2, 0, 0];
  const at = (t: number): [number, number, number] => [0, 1, 2].map((k) => c[k] + u[k] * Math.cos(t) + v[k] * Math.sin(t)) as [number, number, number];
  const pts = Array.from({ length: 17 }, (_, k) => at(0.5 + (k * 4) / 16));
  const el = fitEllipse(pts);
  assert.ok(el);
  assert.ok(Math.hypot(el!.c[0] - c[0], el!.c[1] - c[1], el!.c[2] - c[2]) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...el!.u) - 5) < 1e-9 && Math.abs(Math.hypot(...el!.v) - 2) < 1e-9);
  const { t0, sweep } = ellipseSweep(el!, pts);
  // The parameter of the fit can differ from the original by the axis choice; the swept range must be the same 4 radians.
  assert.ok(Math.abs(Math.abs(sweep) - 4) < 1e-9, `sweep ${sweep}`);
  assert.ok(Number.isFinite(t0) && w.length === 3);
});

test("a closed spline of two pieces has no corner at the joins, and keeps none when moved, mirrored or walked backward", async () => {
  const { interpolate, evalSpline, domain, splineCurve, reverseSpline, mapSpline } = await import("../src/spline.ts");
  // The points of a closed spline, as drawn: the two halves meet at pts[0] and at pts[3].
  const pts: V2[] = [[0, 0], [20, -5], [40, 5], [50, 25], [30, 40], [5, 30]];
  const n = pts.length, m = 3;
  const dir = (k: number): V2 => { const a = pts[(k + n - 1) % n], b = pts[(k + 1) % n]; const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const first = { through: pts.slice(1, m), ends: [dir(0), dir(m)] as [V2, V2] };
  const second = { through: pts.slice(m + 1), ends: [dir(m), dir(0)] as [V2, V2] };
  const unit = (v: V2): V2 => { const l = Math.hypot(v[0], v[1]); return [v[0] / l, v[1] / l]; };
  const ends = (bs: ReturnType<typeof interpolate>) => { const [lo, hi] = domain(bs); return [evalSpline(bs, lo), evalSpline(bs, hi)]; };
  const near2 = (a: V2, b: V2, tol = 1e-9) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < tol, `${a} vs ${b}`);
  const check = (s1: typeof first, s2: typeof first, a: V2, b: V2) => {
    const [a1, b1] = ends(splineCurve(a, b, s1));
    const [a2, b2] = ends(splineCurve(b, a, s2));
    near2(b1.p, b);
    near2(a2.p, b);
    // The same direction where the halves meet, at both joins.
    near2(unit(b1.d), unit(a2.d), 1e-9);
    near2(unit(b2.d), unit(a1.d), 1e-9);
  };
  check(first, second, pts[0], pts[m]);
  // Each half passes through its own points.
  const bs = splineCurve(pts[0], pts[m], first);
  for (const q of pts.slice(1, m)) {
    let best = Infinity;
    const [lo, hi] = domain(bs);
    for (let i = 0; i <= 4000; i++) { const p = evalSpline(bs, lo + ((hi - lo) * i) / 4000).p; best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1])); }
    assert.ok(best < 0.05, `passes ${q} at ${best}`);
  }
  // Mirrored across the Y axis: still smooth.
  const flip = (q: V2): V2 => [-q[0], q[1]];
  check(mapSpline(first, flip) as typeof first, mapSpline(second, flip) as typeof first, flip(pts[0]), flip(pts[m]));
  // Walked the other way: still smooth.
  check(reverseSpline(second) as typeof first, reverseSpline(first) as typeof first, pts[0], pts[m]);
  // A piece with no through point left is a curve with the given directions, not a straight line.
  const bare = splineCurve([0, 0], [10, 0], { through: [], ends: [[0, 1], [0, -1]] });
  near2(unit(ends(bare)[0].d), [0, 1]);
  near2(unit(ends(bare)[1].d), [0, -1]);
});
