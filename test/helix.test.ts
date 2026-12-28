// Helix: the path of a sweep for a spring or a thread. Run with MILL_KERNEL=native or MILL_KERNEL=wasm.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { pointInMesh } from "../src/recognize.ts";
import { helixCurves, helixGeom, helixRise } from "../src/helix.ts";
import { baseFrame } from "../src/model.ts";
import { helixCheck } from "../src/sldprt/features.ts";
import { K } from "../src/kernel/index.ts";
import type { Feature, HelixFeature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const R = 10;
const healthy = (r: BuildResult) => { assert.deepEqual(r.errors, {}); assert.ok(r.valid, "valid solid"); assert.equal(checkMesh(r.mesh!).openEdges, 0); };
// The circle that holds the axis, on the XY plane; the helix rises along +z.
const axis: Feature = { id: "a", type: "sketch", name: "Axis", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: R }] };
const helix = (over: Partial<HelixFeature> = {}): Feature => ({ id: "h", type: "helix", name: "Helix 1", sketch: "a", pitch: 5, turns: 5, ...over });
// The cross-section on the XZ plane (sketch x = world x, sketch y = world z), where the helix starts.
const section = (profiles: Profile[]): Feature => ({ id: "s", type: "sketch", name: "Section", plane: { kind: "base", name: "XZ" }, profiles });
const wire = (r: number): Feature => section([{ type: "circle", x: R, y: 0, r }]);
const sweep = (op: "add" | "cut" = "add"): Feature => ({ id: "sw", type: "sweep", name: "Sweep 1", sketch: "s", path: "h", op });
const inside = (r: BuildResult, p: [number, number, number]) => pointInMesh(r.mesh!.positions, r.mesh!.indices, p);

test("the helix curves follow the helix, section by section", () => {
  const f = helix({ turns: 3, taper: 4, more: [{ pitch: 1, turns: 2 }] }) as HelixFeature;
  const g = helixGeom(f, baseFrame("XY"), (axis as any).profiles);
  assert.ok(typeof g !== "string");
  if (typeof g === "string") return;
  assert.ok(Math.abs(helixRise(g) - (15 + 2)) < 1e-12);
  const c = helixCurves(g);
  // A curve for each turn.
  assert.equal(c.length, 5);
  // The ends of the first three: the start on the circle and, three turns on, the same angle higher up on the cone.
  const a = c[0].poles[0];
  const b = c[2].poles[c[2].poles.length - 1];
  assert.ok(Math.hypot(a[0] - R, a[1], a[2]) < 1e-9);
  assert.ok(Math.hypot(b[0] - (R + Math.tan((4 * Math.PI) / 180) * 15), b[1], b[2] - 15) < 1e-9);
  // The next curve, of the second section, starts where that one ends.
  const c2 = c[3].poles[0];
  assert.ok(Math.hypot(c2[0] - b[0], c2[1] - b[1], c2[2] - b[2]) < 1e-9);
});

test("a small circle swept along a helix has the volume of its length", () => {
  const r = 0.5;
  const res = new Engine().rebuild([axis, helix(), wire(r)].concat(sweep()));
  healthy(res);
  const L = 5 * Math.hypot(2 * Math.PI * R, 5);
  const want = Math.PI * r * r * L;
  assert.ok(Math.abs(res.volume - want) < 0.01 * want, `volume ${res.volume}, wanted ${want}`);
  // It rises by the five pitches and stays out at the radius of the helix.
  assert.ok(Math.abs(res.bbox!.max[2] - res.bbox!.min[2] - (25 + 2 * r)) < 0.3);
  assert.ok(Math.abs(res.bbox!.max[0] - (R + r)) < 0.02);
  assert.ok(res.faces.every((f) => f.name?.startsWith("sw.skin")));
});

test("a triangular thread cut into a cylinder takes the volume of the groove", () => {
  const cyl: Feature[] = [
    { id: "c0", type: "sketch", name: "Blank", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: R }] },
    { id: "c1", type: "extrude", name: "Extrude 1", sketch: "c0", distance: 30, op: "add" },
  ];
  // A groove with its tip at radius 9.2 and its mouth outside the cylinder, so that the part of it inside is the cut.
  const tri = section([{ type: "poly", pts: [[9.2, 0], [10.5, -0.45], [10.5, 0.45]] }]);
  const turns = 20;
  const t0 = Date.now();
  const res = new Engine().rebuild([...cyl, axis, helix({ pitch: 1, turns }), tri, sweep("cut")]);
  const ms = Date.now() - t0;
  console.log(`thread cut, ${turns} turns: ${ms} ms`);
  healthy(res);
  const half = (0.45 * 0.8) / 1.3;
  const area = 0.8 * half;
  const lost = area * 2 * Math.PI * (9.2 + (2 / 3) * 0.8) * turns;
  const blank = Math.PI * R * R * 30;
  assert.ok(Math.abs(blank - res.volume - lost) < 0.02 * lost, `lost ${blank - res.volume}, wanted ${lost}`);
  assert.ok(ms < 120000, `rebuild took ${ms} ms`);
});

test("left- and right-hand helices have equal volume and opposite handedness", () => {
  const r = 0.3;
  const right = new Engine().rebuild([axis, helix(), wire(r), sweep()]);
  const left = new Engine().rebuild([axis, helix({ clockwise: true }), wire(r), sweep()]);
  healthy(right);
  healthy(left);
  assert.ok(Math.abs(left.volume - right.volume) < 1e-3 * right.volume);
  // A quarter turn on, a right-hand helix has risen a quarter pitch at +y; a left-hand one at -y.
  assert.ok(inside(right, [0, R, 1.25]));
  assert.ok(!inside(right, [0, -R, 1.25]));
  assert.ok(inside(left, [0, -R, 1.25]));
  assert.ok(!inside(left, [0, R, 1.25]));
});

test("further sections continue the helix, and the rise is the sum", () => {
  const r = 0.2;
  const res = new Engine().rebuild([axis, helix({ pitch: 4, turns: 2, more: [{ pitch: 1, turns: 3 }, { pitch: 6, turns: 1 }] }), wire(r), sweep()]);
  healthy(res);
  const rise = 8 + 3 + 6;
  assert.ok(Math.abs(res.bbox!.max[2] - res.bbox!.min[2] - (rise + 2 * r)) < 0.3, `height ${res.bbox!.max[2] - res.bbox!.min[2]}`);
});

test("a taper changes the radius with the rise", () => {
  const r = 0.2;
  const res = new Engine().rebuild([axis, helix({ pitch: 4, turns: 5, taper: 5 }), wire(r), sweep()]);
  healthy(res);
  // Five whole turns end at the angle they start from, at the larger radius.
  const end = R + Math.tan((5 * Math.PI) / 180) * 20;
  assert.ok(Math.abs(res.bbox!.max[0] - (end + r)) < 0.05, `reach ${res.bbox!.max[0]}, wanted ${end + r}`);
});

test("reverse runs the helix down the normal of the profile", () => {
  const res = new Engine().rebuild([axis, helix({ reverse: true, turns: 2 }), wire(0.3), sweep()]);
  healthy(res);
  assert.ok(res.bbox!.min[2] < -9 && res.bbox!.max[2] < 0.5);
});

test("a round wire square to the path is a true tube; kept to the axis it is a little thinner", () => {
  const r = 1, p = 10, n = 3;
  const tube = Math.PI * r * r * n * Math.hypot(2 * Math.PI * R, p);
  const e = new Engine();
  const fs = [axis, helix({ pitch: p, turns: n }), wire(r), { ...sweep(), square: true } as Feature];
  const sq = e.rebuild(fs);
  assert.deepEqual(sq.errors, {});
  const v = (b: BuildResult) => (b.volume ?? 0);
  assert.ok(Math.abs(v(sq) - tube) < 3e-3 * tube, `${v(sq)} vs tube ${tube}`);
  const ax = e.rebuild([axis, helix({ pitch: p, turns: n }), wire(r), sweep()]);
  // Kept to the axis the wire has the volume of the profile times its path around the axis: smaller by the cosine of the pitch angle.
  const pappus = Math.PI * r * r * n * 2 * Math.PI * R;
  assert.ok(Math.abs(v(ax) - pappus) < 3e-3 * pappus, `${v(ax)} vs ${pappus}`);
  assert.ok(v(sq) > v(ax));
});

test("a round wire square to a helix whose pitch changes (closed ends, active coils) keeps its full thickness", () => {
  const r = 1;
  const sections = [{ pitch: 2.5, turns: 1 }, { pitch: 10, turns: 3 }, { pitch: 2.5, turns: 1 }];
  const tube = sections.reduce((t, q) => t + Math.PI * r * r * q.turns * Math.hypot(2 * Math.PI * R, q.pitch), 0);
  const e = new Engine();
  const res = e.rebuild([axis, helix({ pitch: sections[0].pitch, turns: sections[0].turns, more: sections.slice(1) }), wire(r), { ...sweep(), square: true } as Feature]);
  healthy(res);
  // One sweep along the whole chain kept the face square to the first pitch and came out half a percent thin.
  assert.ok(Math.abs((res.volume ?? 0) - tube) < 1e-3 * tube, `${res.volume} vs tube ${tube}`);
  // The face of the first section stays in the plane of the profile, as drawn: the wire ends at y = 0 there.
  const ys = res.mesh!.positions;
  let nearCap = 0;
  for (let i = 0; i < ys.length; i += 3) if (Math.abs(ys[i + 1]) < 1e-6 && ys[i] > R - r - 1e-6 && ys[i] < R + r + 1e-6) nearCap++;
  assert.ok(nearCap > 0, "the start cap lies in the plane of the profile");
});

test("the point check of a helix part passes a coil that matches and fails a missing turn or a pitch 2% off", () => {
  const coil = (over: Partial<HelixFeature>) => {
    const e = new Engine();
    const res = e.rebuild([axis, helix({ pitch: 10, turns: 4, ...over }), wire(1), { ...sweep(), square: true } as Feature]);
    assert.deepEqual(res.errors, {});
    return e.body;
  };
  const stored = coil({});
  const ok = helixCheck(coil({}), stored, 1e-5 * res0(stored));
  assert.ok(ok.ok, ok.reason);
  assert.ok(ok.maxDist < 0.005);
  const fewer = helixCheck(coil({ turns: 3 }), stored, 1e-5 * res0(stored));
  assert.ok(!fewer.ok, "one turn fewer fails");
  const steep = helixCheck(coil({ pitch: 10.2 }), stored, 1e-5 * res0(stored));
  assert.ok(!steep.ok && steep.maxDist > 0.005, `a pitch 2% off fails (${steep.maxDist})`);
});
function res0(b: any): number {
  return K.preciseVolume(b, 1e-6);
}
