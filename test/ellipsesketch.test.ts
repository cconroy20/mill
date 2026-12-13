// The ellipse shape of the sketcher: a closed path of four exact spline pieces that stays editable as an ellipse.
// Run on the native kernel too: MILL_KERNEL=native node --test test/ellipsesketch.test.ts
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { ellipseOf, ellipsePath } from "../src/ellipse.ts";
import { solveSketch } from "../src/sketchdims.ts";
import { profileArea } from "../src/model.ts";
import { offsetProfile as offsetProfileSync } from "../src/sketchops.ts";
import type { Feature, Profile, SketchDim } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = nearRel(1e-6, true);
const O = { kind: "origin" } as const;
const feats = (profiles: Profile[], dims: SketchDim[] = []): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles, dims },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
];

test("the numbers of an ellipse come back from its path", () => {
  const e = { x: 3, y: -2, a: 10, b: 4, rot: 30 };
  const back = ellipseOf(ellipsePath(e))!;
  for (const k of Object.keys(e) as (keyof typeof e)[]) near(back[k], e[k], 1e-9);
  // Four pieces, closed, one segment between each pair of neighboring points.
  const p = ellipsePath(e);
  assert.equal(p.pts.length, 4);
  assert.deepEqual(p.segs.map((s) => [s.a, s.b]), [[1, 2], [2, 3], [3, 4], [4, 1]]);
  // A path that is not an ellipse is none.
  const bent = ellipsePath(e);
  bent.pts[1] = { ...bent.pts[1], x: bent.pts[1].x + 1 };
  assert.equal(ellipseOf(bent), null);
  // Edits keep the point and segment ids.
  const wide = ellipsePath({ ...e, a: 12 }, p);
  assert.deepEqual(wide.pts.map((q) => q.id), p.pts.map((q) => q.id));
  near(ellipseOf(wide)!.a, 12, 1e-9);
});

test("the area of the path is pi a b", () => {
  near(profileArea(ellipsePath({ x: 1, y: 1, a: 10, b: 4, rot: 70 })), Math.PI * 40, 1e-5);
});

test("a constraint moves the ellipse as a whole and it stays an ellipse", () => {
  const prof: Profile[] = [ellipsePath({ x: 20, y: 10, a: 8, b: 3, rot: 15 })];
  const dim: SketchDim = { id: "c", kind: "coincident", a: O, b: { kind: "profile", index: 0, at: "center" }, axis: "x", value: 0 };
  const r = solveSketch(prof, [dim]);
  assert.deepEqual(r.problems, []);
  const e = ellipseOf(r.profiles[0] as any)!;
  assert.ok(e, "still an ellipse");
  near(e.x, 0, 1e-6);
  near(e.y, 0, 1e-6);
  near(e.a, 8, 1e-6);
  near(e.b, 3, 1e-6);
});

test("a profile with an ellipse extrudes to the volume of the elliptic cylinder", () => {
  const r = new Engine().rebuild(feats([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 25 })]));
  assert.deepEqual(r.errors, {});
  near(r.volume, Math.PI * 10 * 4 * 5, 1e-4);
});

test("an ellipse with a round hole through it, and a plate with an elliptic hole", () => {
  let r = new Engine().rebuild(feats([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 }), { type: "circle", x: 0, y: 0, r: 2 }]));
  assert.deepEqual(r.errors, {});
  near(r.volume, (Math.PI * 40 - Math.PI * 4) * 5, 5e-3); // the native kernel measures spline faces to 3e-3 here
  r = new Engine().rebuild(feats([{ type: "rect", x: 0, y: 0, w: 40, h: 20 }, ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 40 })]));
  assert.deepEqual(r.errors, {});
  near(r.volume, (800 - Math.PI * 40) * 5, 5e-3);
});

test("the DXF writer gives the four exact pieces as splines", async () => {
  const { sketchToDXF } = await import("../src/dxf.ts");
  const text = sketchToDXF([ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 })]);
  assert.equal(text.split("\n").filter((l) => l.trim() === "SPLINE").length, 4);
});

test("trim cuts an ellipse at a crossing line and the rest stays exact", async () => {
  const { trim } = await import("../src/pathops.ts");
  const ell = ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 });
  const line: Profile = { type: "poly", pts: [[-12, 0], [12, 0]] };
  const r = trim({ profiles: [ell, line], dims: [] } as any, 0, 101, [9.9, 0.8]);
  assert.ok(r, "a piece was trimmed");
  const kept = r!.sketch.profiles.filter((p: Profile) => p.type === "path");
  assert.ok(kept.length >= 1);
  assert.ok(kept.some((p: any) => p.segs.some((sg: any) => sg.spline)), "the kept pieces are still exact splines");
});

test("the offset of an ellipse is a closed path of splines on the exact offset curve", async () => {
  const { offsetProfile } = await import("../src/sketchops.ts");
  const { splineCurve, sampleSpline } = await import("../src/spline.ts");
  const e = { x: 3, y: -2, a: 10, b: 4, rot: 30 };
  const base = ellipsePath(e);
  for (const d of [2, -1]) {
    const out = offsetProfile(base, d);
    assert.equal(typeof out, "object");
    const p = out as any;
    assert.equal(p.type, "path");
    assert.equal(ellipseOf(p), null, "the offset is no ellipse");
    // Every sample lies the distance |d| from the ellipse: the nearest point of the exact ellipse is |d| away.
    const cs = Math.cos((e.rot * Math.PI) / 180), sn = Math.sin((e.rot * Math.PI) / 180);
    const distance = (q: [number, number]) => {
      let best = Infinity;
      for (let i = 0; i < 20000; i++) {
        const t = (i / 20000) * 2 * Math.PI;
        const px = e.x + e.a * Math.cos(t) * cs - e.b * Math.sin(t) * sn;
        const py = e.y + e.a * Math.cos(t) * sn + e.b * Math.sin(t) * cs;
        best = Math.min(best, Math.hypot(q[0] - px, q[1] - py));
      }
      return best;
    };
    for (const sg of p.segs) {
      const a = p.pts.find((q: any) => q.id === sg.a), b = p.pts.find((q: any) => q.id === sg.b);
      for (const q of sampleSpline(splineCurve([a.x, a.y], [b.x, b.y], sg.spline), 4)) near(distance(q), Math.abs(d), 3e-4);
    }
    // Outward grows the area, inward shrinks it, by about the length of the curve times d.
    const area = profileArea(p);
    assert.ok(d > 0 ? area > Math.PI * 40 : area < Math.PI * 40);
  }
  // The ends of the axes move out by exactly d.
  const out = offsetProfile(ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 }), 1) as any;
  near(out.pts[0].x, 11, 1e-9);
  near(out.pts[1].y, 5, 1e-9);
  // Inward past the smallest radius of curvature (b^2 / a = 1.6) is refused; a circle-like ellipse goes further.
  assert.equal(typeof offsetProfile(ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 }), -1.7), "string");
  assert.equal(typeof offsetProfile(ellipsePath({ x: 0, y: 0, a: 10, b: 4, rot: 0 }), -1.5), "object");
  // A path that is no ellipse still gives a message.
  const bent = ellipsePath(e);
  bent.pts[1] = { ...bent.pts[1], x: bent.pts[1].x + 1 };
  assert.equal(typeof offsetProfile(bent, 1), "string");
});

test("the offset of an ellipse extrudes to the volume of the area between the curves", () => {
  const e = { x: 0, y: 0, a: 10, b: 4, rot: 20 };
  const out = offsetProfileSync(ellipsePath(e), 1.5) as Profile;
  const r = new Engine().rebuild(feats([out]));
  assert.deepEqual(r.errors, {});
  near(r.volume, profileArea(out) * 5, 1e-3);
});

test("dimensions of the two radii drive the ellipse through the solver and it stays an ellipse", () => {
  const P = (index: number, at: string) => ({ kind: "profile", index, at }) as any;
  const dims: SketchDim[] = [
    { id: "ra", kind: "dist", a: P(0, "center"), b: P(0, "v1"), axis: "x", value: 7 },
    { id: "rb", kind: "dist", a: P(0, "center"), b: P(0, "v2"), axis: "x", value: 2.5 },
  ];
  const r = solveSketch([ellipsePath({ x: 20, y: 10, a: 8, b: 3, rot: 15 })], dims);
  assert.deepEqual(r.problems, []);
  const e = ellipseOf(r.profiles[0] as any)!;
  assert.ok(e, "still an ellipse");
  near(e.a, 7, 1e-6);
  near(e.b, 2.5, 1e-6);
  near(e.x, 20, 1e-6);
  near(e.y, 10, 1e-6);
  near(e.rot, 15, 1e-5);
  near(r.values.ra, 7, 1e-6);
  // The area follows the radii, and the exact pieces follow the points.
  near(profileArea(r.profiles[0]), Math.PI * 7 * 2.5, 1e-5);
  // A radius with the center placed at the origin and the long axis horizontal: all five numbers are set.
  const all: SketchDim[] = [
    ...dims,
    { id: "c", kind: "coincident", a: O, b: P(0, "center"), axis: "x", value: 0 },
    { id: "h", kind: "horizontal", a: P(0, "center"), b: P(0, "v1"), axis: "x", value: 0 },
  ];
  const s = solveSketch([ellipsePath({ x: 20, y: 10, a: 8, b: 3, rot: 15 })], all);
  assert.deepEqual(s.problems, []);
  assert.equal(s.dof, 0);
  const f = ellipseOf(s.profiles[0] as any)!;
  near(f.x, 0, 1e-6);
  near(f.rot, 0, 1e-5);
  near(f.a, 7, 1e-6);
  // The solved ellipse builds a solid of the volume of the elliptic cylinder.
  const b = new Engine().rebuild(feats([ellipsePath({ x: 20, y: 10, a: 8, b: 3, rot: 15 })], all));
  assert.deepEqual(b.errors, {});
  near(b.volume, Math.PI * 7 * 2.5 * 5, 1e-4);
});
