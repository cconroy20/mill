// Measure tool: the kernel's exact answers and the numbers derived from them, against closed-form values.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { measureRefs } from "../src/measurekernel.ts";
import { compute, rowText } from "../src/measure.ts";
import type { Ref } from "../src/measure.ts";
import type { EdgeSig, Feature, PlaneRef, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const sketch = (id: string, plane: PlaneRef, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane, profiles });
const extrude = (id: string, sk: string, distance: number, op: "add" | "cut" = "add", extra = {}): Feature => ({ id, type: "extrude", name: id, sketch: sk, distance, op, ...extra });
const sig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj });

async function build(features: Feature[]): Promise<{ eng: Engine; r: BuildResult }> {
  const eng = new Engine();
  await eng.prepare(features);
  const r = eng.rebuild(features, { mesh: false });
  assert.deepEqual(r.errors, {});
  return { eng, r };
}

const near = (a: number, b: number, tol = 1e-9, what = "") => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what} expected ${b}, got ${a}`);
const face = (r: BuildResult, f: (m: FaceMeta) => boolean): FaceMeta => {
  const m = r.faces.filter(f);
  assert.equal(m.length, 1, `expected one face, found ${m.length}`);
  return m[0];
};
const row = (c: ReturnType<typeof compute>, label: string) => {
  const x = c.rows.find((q) => q.label === label);
  assert.ok(x, `no row ${label} in ${c.rows.map((q) => q.label).join(", ")}`);
  return x!;
};
const fid = (m: FaceMeta): Ref => ({ kind: "face", id: m.id });
const eid = (m: EdgeMeta): Ref => ({ kind: "edge", id: m.id });

// A 60 x 40 x 20 block centered on the z axis (z from 0 to 20), a boss of radius 8 and height 10 at x = 15,
// and a through hole of radius 5 at x = -15.
const part = (): Feature[] => [
  sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }]),
  extrude("e1", "s1", 20),
  sketch("s2", { kind: "base", name: "XY", offset: 20 }, [{ type: "circle", x: 15, y: 0, r: 8 }]),
  extrude("e2", "s2", 10),
  sketch("s3", { kind: "base", name: "XY", offset: 20 }, [{ type: "circle", x: -15, y: 0, r: 5 }]),
  extrude("e3", "s3", 20, "cut"),
];

test("measure: block with boss and hole", async () => {
  const { eng, r } = await build(part());
  close(r.volume, 60 * 40 * 20 + Math.PI * 64 * 10 - Math.PI * 25 * 20);
  const bottom = face(r, (m) => m.planar && m.n[2] < -0.9);
  const bossTop = face(r, (m) => m.planar && m.n[2] > 0.9 && m.c[2] > 25);
  const top = face(r, (m) => m.planar && m.n[2] > 0.9 && m.c[2] < 25);
  const hole = face(r, (m) => m.type === "CYLINDRE" && m.c[0] < 0);
  const boss = face(r, (m) => m.type === "CYLINDRE" && m.c[0] > 0);

  // Single entities.
  let c = compute(measureRefs(eng.body, [fid(bottom)]));
  near(row(c, "area").value!, 2400 - Math.PI * 25, 1e-9, "bottom area");
  assert.equal(row(c, "normal").text, "(0, 0, -1)");
  c = compute(measureRefs(eng.body, [fid(top)]));
  near(row(c, "area").value!, 2400 - Math.PI * 25 - Math.PI * 64, 1e-9, "top area");
  c = compute(measureRefs(eng.body, [fid(hole)]));
  near(row(c, "radius").value!, 5);
  near(row(c, "diameter").value!, 10);
  near(row(c, "area").value!, 2 * Math.PI * 5 * 20, 1e-9, "hole area");
  assert.equal(row(c, "axis").text!.replace(/-/g, ""), "(0, 0, 1)");

  // Distance between parallel flat faces.
  c = compute(measureRefs(eng.body, [fid(bottom), fid(bossTop)]));
  near(row(c, "distance").value!, 30, 1e-9, "bottom to boss top");
  assert.equal(row(c, "relation").text, "parallel");
  near(row(c, "angle").value!, 0, 1e-9);
  c = compute(measureRefs(eng.body, [fid(bossTop), fid(bottom)]));
  near(row(c, "ΔZ").value!, -30, 1e-9, "signed separation");
  c = compute(measureRefs(eng.body, [fid(bottom), fid(top)]));
  near(row(c, "distance").value!, 20);
  assert.equal(rowText(row(c, "ΔZ")), "20 mm");
  assert.equal(rowText({ label: "x", value: -1.5, unit: "mm" }), "−1.5 mm");

  // Hole to boss: center distance 30 along x, closest approach 30 - 5 - 8 = 17.
  c = compute(measureRefs(eng.body, [fid(hole), fid(boss)]));
  near(row(c, "center distance").value!, 30, 1e-9, "center distance");
  near(Math.abs(row(c, "center ΔX").value!), 30, 1e-9);
  near(row(c, "minimum distance").value!, 17, 1e-7, "closest approach");

  // Circular edges: radius, diameter, length; center to center.
  const circles = r.edges.filter((e) => e.type === "CIRCLE" && !e.seam);
  const bossRim = circles.find((e) => Math.abs(e.len - 2 * Math.PI * 8) < 1e-6 && e.m[2] > 25)!;
  const holeRim = circles.find((e) => Math.abs(e.len - 2 * Math.PI * 5) < 1e-6 && e.m[2] > 15)!;
  c = compute(measureRefs(eng.body, [eid(bossRim)]));
  near(row(c, "radius").value!, 8);
  near(row(c, "diameter").value!, 16);
  near(row(c, "length").value!, 2 * Math.PI * 8, 1e-9);
  c = compute(measureRefs(eng.body, [eid(bossRim), eid(holeRim)]));
  near(row(c, "center distance").value!, Math.sqrt(1000), 1e-9, "rim to rim");
  // A circle's center to a cylinder's axis.
  c = compute(measureRefs(eng.body, [eid(holeRim), fid(boss)]));
  near(row(c, "center distance").value!, 30, 1e-9, "rim to cylinder");

  // Straight edges.
  const lines = r.edges.filter((e) => e.type === "LINE" && !e.seam);
  const long = lines.find((e) => Math.abs(e.len - 60) < 1e-9 && e.m[2] < 1)!;
  c = compute(measureRefs(eng.body, [eid(long)]));
  near(row(c, "length").value!, 60);
  const short = lines.find((e) => Math.abs(e.len - 40) < 1e-9 && e.m[2] < 1)!;
  c = compute(measureRefs(eng.body, [eid(long), eid(short)]));
  near(row(c, "angle").value!, 90, 1e-9);
  assert.equal(row(c, "relation").text, "perpendicular");

  // Face and edge: the bottom face and a vertical edge are perpendicular.
  const vertical = lines.find((e) => Math.abs(e.len - 20) < 1e-9 && Math.abs(e.d[2]) > 0.99)!;
  c = compute(measureRefs(eng.body, [fid(bottom), eid(vertical)]));
  near(row(c, "angle").value!, 90, 1e-9);
  assert.equal(row(c, "relation").text, "perpendicular");
  // Vertex to face.
  const corner = vertical.a[2] < 1 ? vertical.a : vertical.b;
  c = compute(measureRefs(eng.body, [{ kind: "vertex", p: corner }, fid(bossTop)]));
  near(row(c, "minimum distance").value!, Math.hypot(Math.hypot(corner[0] - 15, corner[1]) - 8, 30), 1e-9, "vertex to face");
  c = compute(measureRefs(eng.body, [{ kind: "vertex", p: corner }]));
  near(Math.abs(row(c, "X").value!), 30);
  near(Math.abs(row(c, "Y").value!), 20);
});

test("measure: angle between faces on a chamfered block", async () => {
  const feats = [sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }]), extrude("e1", "s1", 10)];
  const first = (await build(feats)).r;
  const edge = first.edges.find((e) => e.type === "LINE" && e.m[0] > 19 && e.m[2] > 9 && Math.abs(e.d[1]) > 0.99)!;
  feats.push({ id: "c", type: "chamfer", name: "c", distance: 5, edges: [sig(edge)] });
  const { eng, r } = await build(feats);
  const top = face(r, (m) => m.planar && m.n[2] > 0.99);
  const side = face(r, (m) => m.planar && m.n[0] > 0.99);
  const cham = face(r, (m) => m.planar && m.n[0] > 0.5 && m.n[2] > 0.5);
  let c = compute(measureRefs(eng.body, [fid(top), fid(cham)]));
  near(row(c, "angle").value!, 45, 1e-9, "top to chamfer");
  near(row(c, "supplement").value!, 135, 1e-9);
  c = compute(measureRefs(eng.body, [fid(side), fid(cham)]));
  near(row(c, "angle").value!, 45, 1e-9, "side to chamfer");
  c = compute(measureRefs(eng.body, [fid(top), fid(side)]));
  near(row(c, "angle").value!, 90, 1e-9);
  assert.equal(row(c, "relation").text, "perpendicular");
  // The chamfer face and the long edge of the chamfer: parallel (the edge lies in the face).
  const rim = r.edges.find((e) => e.type === "LINE" && Math.abs(e.d[1]) > 0.99 && Math.abs(e.m[0] - 15) < 0.1 && Math.abs(e.m[2] - 10) < 0.1)!;
  c = compute(measureRefs(eng.body, [fid(cham), eid(rim)]));
  near(row(c, "angle").value!, 0, 1e-9);
  assert.equal(row(c, "relation").text, "parallel");
  // Chamfer area: leg 5 x 5 gives a face 5 sqrt(2) wide and 20 long.
  c = compute(measureRefs(eng.body, [fid(cham)]));
  near(row(c, "area").value!, 5 * Math.SQRT2 * 20, 1e-9, "chamfer area");
});

function close(a: number, b: number): void {
  near(a, b, 1e-9, "value");
}
