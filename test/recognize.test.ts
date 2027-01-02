// Hole recognition from geometry: through, blind with a drill point, counterbore, countersink; a pin is not a hole.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { defaultHole } from "../src/holes.ts";
import { groupHoles } from "../src/recognize.ts";
import type { Feature, HoleFeature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = nearRel(1e-6);

test("holes of four kinds are found with their sizes; a pin is left out", () => {
  const eng = new Engine();
  const base: Feature[] = [
    // Plate 80 x 40 x 12 with two plain 6 mm through holes drawn in the profile.
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 40 }, { type: "circle", x: -30, y: 10, r: 3 }, { type: "circle", x: -30, y: -10, r: 3 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ];
  const r0 = eng.rebuild(base);
  const top = r0.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const face = { c: top.c, n: top.n, name: top.name };
  const hole = (id: string, kind: HoleFeature["kind"], x: number, extra: Partial<HoleFeature>): Feature => ({ id, type: "hole", name: id, face, positions: [[x, 0]], ...defaultHole(kind, "iso", "M5", "normal"), ...extra }) as Feature;
  const feats: Feature[] = [
    ...base,
    hole("blind", "simple", -10, { throughAll: false, depth: 7 }),
    hole("cb", "counterbore", 10, { throughAll: true }),
    hole("cs", "countersink", 30, { throughAll: true }),
    // A pin standing on the top face.
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "face", sig: face }, profiles: [{ type: "circle", x: 0, y: 14, r: 2 }] },
    { id: "pin", type: "extrude", name: "pin", sketch: "s2", distance: 5, op: "add" },
  ];
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  const f = (id: string) => feats.find((g) => g.id === id) as HoleFeature;
  const found = eng.recognizeHoles();
  assert.equal(found.length, 5, JSON.stringify(found.map((h) => [h.diameter, h.at])));
  const at = (x: number, y: number) => found.find((h) => Math.abs(h.at[0] - x) < 1e-6 && Math.abs(h.at[1] - y) < 1e-6)!;
  // Plain through holes.
  for (const y of [10, -10]) {
    const h = at(-30, y);
    near(h.diameter, 6); near(h.depth, 12); assert.equal(h.through, true); assert.ok(!h.cbore && !h.csink);
  }
  // Blind with a drill point, entered from the top.
  const b = at(-10, 0);
  near(b.diameter, f("blind").diameter); near(b.depth, 7); assert.equal(b.through, false); assert.equal(b.point, true);
  near(b.at[2], 12); near(b.dir[2], -1);
  // Counterbore: the entry is the top of the wide part.
  const cb = at(10, 0);
  near(cb.diameter, f("cb").diameter); assert.equal(cb.through, true);
  near(cb.cbore!.diameter, f("cb").cboreDia!); near(cb.cbore!.depth, f("cb").cboreDepth!);
  near(cb.at[2], 12); near(cb.depth, 12 - f("cb").cboreDepth!);
  // Countersink.
  const cs = at(30, 0);
  near(cs.diameter, f("cs").diameter); assert.equal(cs.through, true);
  near(cs.csink!.diameter, f("cs").cskDia!, 1e-5); near(cs.csink!.angle, f("cs").cskAngle!, 1e-5);
  near(cs.at[2], 12);
  // Grouping: the two plain holes are one group of two.
  const groups = groupHoles(found);
  assert.equal(groups.length, 4);
  assert.equal(groups.find((g) => g.holes.length === 2)!.holes[0].diameter, 6);
});

// An optional STEP assembly from another CAD program, for the tests on a real file: set MILL_TEST_STEP_ASSEMBLY to its path.
const real = process.env.MILL_TEST_STEP_ASSEMBLY ?? "";
test("a real STEP assembly: holes are found in reasonable time", { skip: !real || !fs.existsSync(real) }, async () => {
  const eng = new Engine();
  const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: fs.readFileSync(real, "utf8") }];
  await eng.prepare(feats);
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  const t = performance.now();
  const found = eng.recognizeHoles();
  const ms = performance.now() - t;
  console.log(`   ${found.length} holes in ${r.faces!.length} faces, ${ms.toFixed(0)} ms; groups:`, groupHoles(found).map((g) => `${g.holes.length}x d${+g.holes[0].diameter.toFixed(3)}${g.holes[0].through ? " thru" : " x" + +g.holes[0].depth.toFixed(2)}`).join(", "));
  assert.ok(found.length > 0);
  // Ten seconds on a quiet machine. The limit leaves room for a busy one (the test files run side by side) and
  // still catches a search that has gone back to minutes.
  assert.ok(ms < 60000);
});

test("the outside of a shaft with a bore along it is not a hole", () => {
  const eng = new Engine();
  const step = (id: string, r: number, z: number, h: number): Feature[] => [
    { id: `s${id}`, type: "sketch", name: id, plane: { kind: "base", name: "XY", offset: z }, profiles: [{ type: "circle", x: 0, y: 0, r }] },
    { id, type: "extrude", name: id, sketch: `s${id}`, distance: h, op: "add" },
  ];
  const r = eng.rebuild([
    ...step("a", 15, 0, 20),
    ...step("b", 10, 20, 30),
    ...step("c", 6, 50, 12),
    { id: "sbore", type: "sketch", name: "bore", plane: { kind: "base", name: "XY", offset: 62 }, profiles: [{ type: "circle", x: 0, y: 0, r: 4 }] },
    { id: "bore", type: "extrude", name: "bore", sketch: "sbore", distance: 62, op: "cut" },
  ]);
  assert.deepEqual(r.errors, {});
  const found = eng.recognizeHoles();
  assert.equal(found.length, 1, JSON.stringify(found.map((h) => h.diameter)));
  near(found[0].diameter, 8);
  assert.ok(found[0].through);
  eng.dispose();
});
