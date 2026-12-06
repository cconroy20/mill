// Projected edges: a guide shape in a profile that copies an edge of the part and follows the part on a rebuild.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { edgeInPlane, faceFrame, projectEdge } from "../src/model.ts";
import type { Feature, Profile, SketchDim } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const plate = (w: number): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: w / 2, y: 0, w, h: 30 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
];

test("a hole dimensioned from a projected edge follows the edge when the plate grows", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(plate(60));
  const top = r0.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const frame = faceFrame({ c: top.c, n: top.n });
  // The right edge of the top face (x = 60).
  const edge = r0.edges!.find((e) => !e.seam && edgeInPlane(e, frame, 1e-6) && Math.abs(e.m[0] - 60) < 1e-6)!;
  assert.ok(edge && edge.name);
  const guide = { ...projectEdge(edge, frame)!, external: { m: edge.m, d: edge.d, type: edge.type, len: edge.len, adj: edge.adj, name: edge.name } } as Profile;
  assert.equal(guide.type, "poly");
  const profiles: Profile[] = [{ type: "circle", x: 20, y: 0, r: 3 }, guide];
  // The hole center sits 8 mm in from the projected edge.
  const dims: SketchDim[] = [{ id: "d", kind: "pline", a: { kind: "origin" }, b: { kind: "profile", index: 0, at: "center" }, axis: "x", value: 8, la: { index: 1, edge: 0 } }];
  const rest: Feature[] = [
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, profiles, dims },
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 10, op: "cut", throughAll: true },
  ];
  const holeX = (r: ReturnType<Engine["rebuild"]>) => r.faces!.find((f) => !f.planar)!.c[0];
  const r1 = eng.rebuild([...plate(60), ...rest]);
  assert.deepEqual(r1.errors, {});
  near(holeX(r1), 52);
  near(r1.volume!, (1800 - Math.PI * 9) * 10, 1e-5);
  assert.equal(r1.externals, undefined, "nothing moved, so nothing is reported");
  // Widen the plate: the stored guide is stale (x = 60), the engine redraws the guide at x = 90 and the hole follows.
  const r2 = eng.rebuild([...plate(90), ...rest]);
  assert.deepEqual(r2.errors, {});
  near(holeX(r2), 82);
  const moved = r2.externals!.s2[1] as Extract<Profile, { type: "poly" }>;
  near(moved.pts[0][0], 90); near(moved.pts[1][0], 90);
  assert.equal(moved.external!.name, edge.name);
  // The guide is not built: no extra faces, and the plate has one hole.
  assert.equal(r2.faces!.filter((f) => !f.planar).length, 1);
});

test("a projected edge that no longer exists is an error on the profile", () => {
  const eng = new Engine();
  const r0 = eng.rebuild(plate(60));
  const top = r0.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const frame = faceFrame({ c: top.c, n: top.n });
  const guide = { type: "poly", pts: [[200, -5], [200, 5]], construction: true, external: { m: [200, 0, 10], d: [0, 1, 0], type: "LINE", len: 10, name: "nothing|here" } } as Profile;
  void frame;
  const r = eng.rebuild([...plate(60), { id: "s2", type: "sketch", name: "s2", plane: { kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, profiles: [{ type: "circle", x: 20, y: 0, r: 3 }, guide] }]);
  assert.match(r.errors.s2, /projected edge no longer exists/);
});

test("a circular edge projects as a circle", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }, { type: "circle", x: 5, y: -3, r: 6 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ];
  const r = eng.rebuild(feats);
  const top = r.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const frame = faceFrame({ c: top.c, n: top.n });
  const rim = r.edges!.find((e) => !e.seam && e.type === "CIRCLE" && edgeInPlane(e, frame, 1e-6))!;
  const g = projectEdge(rim, frame) as Extract<Profile, { type: "circle" }>;
  assert.equal(g.type, "circle");
  near(g.x, 5); near(g.y, -3); near(g.r, 6);
});
