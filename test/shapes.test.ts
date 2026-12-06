// The shape library: every shape builds into one solid with the volume its sizes give, and parameters change the part.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { applyParams } from "../src/params.ts";
import { SHAPES, shapeDefaults, shapeDoc, shapeKind, shapeProblem } from "../src/shapes.ts";
import type { PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});
const build = (doc: PartDocument) => {
  const { problems } = applyParams(doc);
  assert.deepEqual(problems, [], doc.name);
  const e = new Engine();
  const r = e.rebuild(doc.features);
  assert.deepEqual(r.errors, {}, doc.name);
  const [lo, hi] = e.body.boundingBox.bounds as [number[], number[]];
  return { volume: r.volume, lo, hi };
};
const near = (a: number, b: number, tol = 2e-3) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const PI = Math.PI;

test("every shape builds at its default sizes, sitting on the XY plane over the origin", () => {
  const want: Record<string, number> = {
    block: 40 * 30 * 20,
    cylinder: PI * 100 * 30,
    tube: PI * (12.5 ** 2 - 9.5 ** 2) * 40,
    sphere: (4 / 3) * PI * 12.5 ** 3,
    hemisphere: (2 / 3) * PI * 15 ** 3,
    cone: (PI * 225 * 30) / 3,
    torus: 2 * PI * PI * 20 * 16,
    wedge: 0.5 * 40 * 20 * 30,
    hexbar: (Math.sqrt(3) / 2) * 13 * 13 * 50,
    angle: (25 * 3 + 22 * 3) * 100,
    channel: (40 * 3 + 2 * 17 * 3) * 100,
    ibeam: (2 * 30 * 4 + 32 * 3) * 100,
    boxtube: (30 * 20 - 26 * 16) * 100,
  };
  assert.deepEqual(SHAPES.map((s) => s.id).sort(), Object.keys(want).sort());
  for (const s of SHAPES) {
    const b = build(shapeDoc(s.id));
    near(b.volume, want[s.id]);
    if (s.id !== "ibeam") near(b.lo[2], 0, 1e-6); // the I-beam section is centered on the origin; every shape starts at z = 0
    assert.ok(b.hi[2] > 0, s.id);
  }
});

test("every shape gives a mesh to draw (a whole ring kept the kernel from triangulating its merged face)", () => {
  for (const s of SHAPES) {
    const doc = shapeDoc(s.id);
    applyParams(doc);
    const r = new Engine().rebuild(doc.features);
    assert.ok(r.mesh && r.mesh.indices.length >= 24, `${s.id}: ${r.mesh?.indices.length} mesh indices`);
  }
  // The same holds for a ring that is cut from a block and for a ring added to a block.
  const plate = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 80 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
    { id: "c", type: "sketch", name: "c", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: 20, y: 10, r: 3 }] },
  ] as any[];
  for (const op of ["cut", "add"]) {
    const e = new Engine();
    const r = e.rebuild([...plate, { id: "r", type: "revolve", name: "r", sketch: "c", axis: "y", angle: 360, op }]);
    assert.deepEqual(r.errors, {});
    const half = Math.PI * Math.PI * 20 * 9; // half of the ring lies in the block
    near(r.volume, 64000 + (op === "add" ? half : -half));
    assert.ok(r.mesh!.indices.length > 300, `${op}: ${r.mesh!.indices.length}`);
  }
});

test("sizes given to a shape, and a cone with a flat top", () => {
  near(build(shapeDoc("block", { width: 10, depth: 10, height: 10 })).volume, 1000);
  const rounded = build(shapeDoc("block", { width: 20, depth: 20, height: 10, corner: 5 }));
  near(rounded.volume, (400 - (4 - PI) * 25) * 10);
  const frustum = build(shapeDoc("cone", { base: 20, top: 10, height: 12 }));
  near(frustum.volume, (PI * 12 * (100 + 50 + 25)) / 3);
  near(frustum.hi[2], 12);
  const sphere = build(shapeDoc("sphere", { diameter: 10 }));
  near(sphere.hi[2] - sphere.lo[2], 10); near(sphere.hi[0] - sphere.lo[0], 10);
  assert.equal(shapeDoc("angle").name, "Angle");
  assert.equal(shapeDoc("block", {}, "in").units, "in");
});

test("a parametric shape follows its parameters", () => {
  for (const s of SHAPES.filter((q) => q.parametric)) assert.ok((shapeDoc(s.id).params ?? []).length >= 2, s.id);
  const tube = shapeDoc("tube");
  tube.params!.find((p) => p.name === "inner_d")!.expr = "5";
  tube.params!.find((p) => p.name === "height")!.expr = "10";
  near(build(tube).volume, PI * (12.5 ** 2 - 2.5 ** 2) * 10);
  const box = shapeDoc("boxtube");
  box.params!.find((p) => p.name === "wall")!.expr = "5";
  near(build(box).volume, (30 * 20 - 20 * 10) * 100);
  const ring = shapeDoc("torus");
  ring.params!.find((p) => p.name === "ring_d")!.expr = "60";
  near(build(ring).volume, 2 * PI * PI * 30 * 16);
  // A bar section keeps its length as a parameter.
  const hex = shapeDoc("hexbar");
  hex.params!.find((p) => p.name === "length")!.expr = "10";
  near(build(hex).volume, (Math.sqrt(3) / 2) * 13 * 13 * 10);
});

test("sizes that cannot make the shape are refused in words", () => {
  const k = (id: string) => shapeKind(id)!;
  assert.equal(shapeProblem(k("block"), shapeDefaults(k("block"))), null);
  assert.match(shapeProblem(k("tube"), { outer: 10, inner: 10, height: 5 })!, /inside diameter must be less/);
  assert.match(shapeProblem(k("cylinder"), { diameter: 0, height: 5 })!, /Diameter must be more than zero/);
  assert.match(shapeProblem(k("cone"), { base: 10, top: 12, height: 5 })!, /top must be smaller/);
  assert.match(shapeProblem(k("channel"), { width: 6, height: 20, t: 3, length: 10 })!, /no opening/);
  assert.throws(() => shapeDoc("torus", { ring: 5, section: 8 }), /section must be smaller/);
  assert.throws(() => shapeDoc("blob"), /no shape/);
});
