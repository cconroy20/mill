// Sweep: a closed cross-section carried along a path drawn in another profile.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { sweepSpine } from "../src/model.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const healthy = (r: BuildResult) => { assert.deepEqual(r.errors, {}); assert.ok(r.valid, "valid solid"); assert.equal(checkMesh(r.mesh!).openEdges, 0); };
const size = (r: BuildResult) => r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(6));
// The path lies on the XY plane and starts at the origin along +X; the cross-section is drawn on the YZ plane
// (sketch x = world y, sketch y = world z), which the path leaves squarely.
const pathSketch = (profiles: Profile[]): Feature => ({ id: "p", type: "sketch", name: "Path", plane: { kind: "base", name: "XY" }, profiles });
const section = (profiles: Profile[]): Feature => ({ id: "s", type: "sketch", name: "Section", plane: { kind: "base", name: "YZ" }, profiles });
const sweep = (op: "add" | "cut" = "add"): Feature => ({ id: "sw", type: "sweep", name: "Sweep 1", sketch: "s", path: "p", op });
const line: Profile = { type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 40, y: 0 }], segs: [{ id: 10, a: 1, b: 2 }], next: 20 };
// A straight run of 30, a quarter turn of radius 20 to the left, then a straight run of 10 along +Y.
const bend: Profile = { type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 30, y: 0 }, { id: 3, x: 50, y: 20 }, { id: 4, x: 50, y: 30 }], segs: [{ id: 10, a: 1, b: 2 }, { id: 11, a: 2, b: 3, bulge: Math.tan(Math.PI / 8) }, { id: 12, a: 4, b: 3 }], next: 20 };

test("the path of a sweep is read from an open chain, a loop or a circle", () => {
  const s = sweepSpine([bend]);
  assert.ok(typeof s !== "string");
  if (typeof s === "string") return;
  assert.equal(s.closed, false);
  // The chain is walked from one open end to the other, whichever way the segments were drawn.
  const ends = [s.pts[0], s.pts[s.pts.length - 1]].map((p) => p.join(","));
  assert.deepEqual(ends.sort(), ["0,0", "50,30"]);
  assert.equal(s.pts.length, 4);
  assert.equal(s.bulge.filter((b) => Math.abs(Math.abs(b) - Math.tan(Math.PI / 8)) < 1e-12).length, 1);
  const c = sweepSpine([{ type: "circle", x: 0, y: 0, r: 10 }]);
  assert.ok(typeof c !== "string" && c.closed && c.pts.length === 2);
  assert.match(sweepSpine([]) as string, /needs an open chain/);
  assert.match(sweepSpine([{ type: "rect", x: 0, y: 0, w: 5, h: 5 }]) as string, /needs an open chain/);
});

test("a straight sweep is a bar, and a tube when the cross-section has a hole", () => {
  const eng = new Engine();
  let r = eng.rebuild([pathSketch([line]), section([{ type: "rect", x: 0, y: 0, w: 6, h: 4 }]), sweep()]);
  healthy(r);
  near(r.volume, 6 * 4 * 40);
  assert.deepEqual(size(r), [40, 6, 4]);
  // Every face is named after the sweep, each name once, so a click on a face finds the feature.
  assert.ok(r.faces.every((f) => f.name?.startsWith("sw.skin")));
  assert.equal(new Set(r.faces.map((f) => f.name)).size, r.faces.length);
  r = eng.rebuild([pathSketch([line]), section([{ type: "circle", x: 0, y: 0, r: 5 }, { type: "circle", x: 0, y: 0, r: 3 }]), sweep()]);
  healthy(r);
  near(r.volume, Math.PI * (25 - 9) * 40, 1e-5);
});

test("a sweep follows a bend, and a full circle makes a ring", () => {
  const eng = new Engine();
  let r = eng.rebuild([pathSketch([bend]), section([{ type: "circle", x: 0, y: 0, r: 3 }]), sweep()]);
  healthy(r);
  // Area times the length of the center line: 30 + a quarter circle of radius 20 + 10.
  near(r.volume, Math.PI * 9 * (30 + (Math.PI / 2) * 20 + 10), 1e-4);
  assert.deepEqual(size(r).map((v) => +v.toFixed(3)), [53, 33, 6]);
  // A ring: the circle of radius 20 on XY, the cross-section on XZ at the point (20, 0) where the path starts.
  const ring: Feature[] = [
    pathSketch([{ type: "circle", x: 0, y: 0, r: 20 }]),
    { id: "s", type: "sketch", name: "Section", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: 20, y: 0, r: 2 }] },
    sweep(),
  ];
  r = eng.rebuild(ring);
  healthy(r);
  near(r.volume, Math.PI * 4 * 2 * Math.PI * 20, 1e-4); // a torus: area times the circumference of the center line
});

test("a swept cut makes a groove, and problems are reported in plain words", () => {
  const eng = new Engine();
  const plate: Feature[] = [
    { id: "b", type: "sketch", name: "Base", plane: { kind: "base", name: "XY", offset: -4 }, profiles: [{ type: "rect", x: 20, y: 0, w: 60, h: 30 }] },
    { id: "e", type: "extrude", name: "Extrude", sketch: "b", distance: 4, op: "add" },
  ];
  const r0 = eng.rebuild(plate);
  // A half-round groove of radius 2 along the top face (the top is at z = 0, where the path lies).
  const r = eng.rebuild([...plate, pathSketch([line]), section([{ type: "circle", x: 0, y: 0, r: 2 }]), sweep("cut")]);
  healthy(r);
  near(r0.volume - r.volume, (Math.PI * 4 / 2) * 40, 1e-4);
  let bad = eng.rebuild([pathSketch([line]), section([{ type: "circle", x: 0, y: 0, r: 2 }]), { ...sweep(), path: "s" } as Feature]);
  assert.match(bad.errors.sw, /two different profiles/);
  bad = eng.rebuild([pathSketch([{ type: "rect", x: 0, y: 0, w: 5, h: 5 }]), section([{ type: "circle", x: 0, y: 0, r: 2 }]), sweep()]);
  assert.match(bad.errors.sw, /needs an open chain/);
  bad = eng.rebuild([pathSketch([line]), section([line]), sweep()]);
  assert.ok(bad.errors.sw, "a cross-section with no closed shape is an error");
});
