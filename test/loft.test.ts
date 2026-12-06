// Loft: a solid stretched through closed shapes on different planes.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const healthy = (r: BuildResult) => { assert.deepEqual(r.errors, {}); assert.ok(r.valid, "valid solid"); assert.equal(checkMesh(r.mesh!).openEdges, 0); };
const at = (id: string, z: number, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane: { kind: "base", name: "XY", offset: z }, profiles });
const loft = (ids: string[], more: object = {}): Feature => ({ id: "lf", type: "loft", name: "Loft 1", sketches: ids, op: "add", ...more }) as Feature;

test("two equal rectangles make a block; a large and a small one make a frustum", () => {
  const eng = new Engine();
  let r = eng.rebuild([at("a", 0, [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }]), at("b", 30, [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }]), loft(["a", "b"])]);
  healthy(r);
  near(r.volume, 20 * 10 * 30);
  // A square frustum: h / 3 * (A1 + A2 + sqrt(A1 A2)).
  r = eng.rebuild([at("a", 0, [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }]), at("b", 30, [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }]), loft(["a", "b"])]);
  healthy(r);
  near(r.volume, (30 / 3) * (400 + 100 + 200), 1e-6);
  assert.deepEqual(r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(6)), [20, 20, 30]);
});

test("a round cone, three profiles, and the ruled option", () => {
  const eng = new Engine();
  let r = eng.rebuild([at("a", 0, [{ type: "circle", x: 0, y: 0, r: 10 }]), at("b", 20, [{ type: "circle", x: 0, y: 0, r: 5 }]), loft(["a", "b"])]);
  healthy(r);
  near(r.volume, (Math.PI * 20 / 3) * (100 + 25 + 50), 1e-5);
  const three: Feature[] = [at("a", 0, [{ type: "circle", x: 0, y: 0, r: 10 }]), at("b", 20, [{ type: "circle", x: 0, y: 0, r: 4 }]), at("c", 40, [{ type: "circle", x: 0, y: 0, r: 10 }])];
  const smooth = eng.rebuild([...three, loft(["a", "b", "c"])]);
  healthy(smooth);
  const ruled = eng.rebuild([...three, loft(["a", "b", "c"], { ruled: true })]);
  healthy(ruled);
  // Ruled: two cone frustums back to back.
  near(ruled.volume, 2 * (Math.PI * 20 / 3) * (100 + 16 + 40), 1e-5);
  assert.ok(Math.abs(smooth.volume - ruled.volume) > 1, "the smooth skin differs from the straight one");
});

test("a lofted cut, and plain errors", () => {
  const eng = new Engine();
  const block: Feature[] = [at("base", 0, [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }]), { id: "e", type: "extrude", name: "e", sketch: "base", distance: 20, op: "add" }];
  const r = eng.rebuild([...block, at("a", 0, [{ type: "circle", x: 0, y: 0, r: 5 }]), at("b", 20, [{ type: "circle", x: 0, y: 0, r: 10 }]), loft(["a", "b"], { op: "cut" })]);
  healthy(r);
  near(40 * 40 * 20 - r.volume, (Math.PI * 20 / 3) * (25 + 100 + 50), 1e-5);
  let bad = eng.rebuild([at("a", 0, [{ type: "circle", x: 0, y: 0, r: 5 }]), loft(["a"])]);
  assert.match(bad.errors.lf, /at least two profiles/);
  bad = eng.rebuild([at("a", 0, [{ type: "circle", x: 0, y: 0, r: 5 }, { type: "circle", x: 20, y: 0, r: 5 }]), at("b", 20, [{ type: "circle", x: 0, y: 0, r: 5 }]), loft(["a", "b"])]);
  assert.match(bad.errors.lf, /exactly one closed shape/);
  bad = eng.rebuild([at("a", 0, [{ type: "circle", x: 0, y: 0, r: 5 }]), at("b", 0, [{ type: "circle", x: 0, y: 0, r: 8 }]), loft(["a", "b"])]);
  assert.ok(bad.errors.lf, "two profiles on one plane cannot be lofted");
});
