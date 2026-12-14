// Changes for a 3D print: teardrop holes, chamfers on the bed, holes for heat-set inserts, and looser round fits in an
// assembly. Volumes are checked against closed-form values.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { defaultHole, INSERTS, teardropExtraArea } from "../src/holes.ts";
import { bedEdges, changeAt, cutsByPart, findFits, planFeatures, roundFaces, sigOf } from "../src/printmods.ts";
import type { PrintChoices } from "../src/printmods.ts";
import { buildForPrint, changesBy } from "../src/printbuild.ts";
import type { Feature, HoleFeature, V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const XY = { kind: "base", name: "XY" };
const DOWN: V3 = [0, 0, -1];
const close = (a: number, e: number, tol: number, label = "") => assert.ok(Math.abs(a - e) <= tol, `${label} expected ${e}, got ${a}`);
const build = async (features: Feature[], eng = new Engine()): Promise<BuildResult> => {
  await eng.prepare(features);
  const r = eng.rebuild(features);
  assert.deepEqual(r.errors, {});
  return r;
};
/** Nothing changed unless a test turns it on. */
const NONE: PrintChoices = { teardrop: false, bedEdges: false, inserts: false, chamfer: 0.4, angle: 30, clearance: 0 };
/** A 60 x 40 x 20 block with its bottom on z = 0. */
const block = (): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
] as Feature[];
const hole = (id: string, face: { c: V3; n: V3 }, kind: HoleFeature["kind"], size: string, over: Partial<HoleFeature> = {}): HoleFeature =>
  ({ id, type: "hole", name: `Hole ${id}`, face, positions: [[0, 0]], ...defaultHole(kind, "iso", size, "normal"), ...over }) as HoleFeature;

test("a hole on its side takes a teardrop as large as the closed form, and an upright hole stays round", async () => {
  // Positions on a face are measured from the point of the plane nearest the origin: (y, z) on the right end.
  const side = hole("h1", { c: [30, 0, 10], n: [1, 0, 0] }, "simple", "M6", { positions: [[0, 10]] });
  const top = hole("h2", { c: [0, 0, 20], n: [0, 0, 1] }, "simple", "M6", { positions: [[-15, 12]] }); // clear of the first hole
  const parts = [...block(), side, top];
  const plain = await build(parts);
  const plan = planFeatures(parts, DOWN, 0, { ...NONE, teardrop: true });
  assert.deepEqual((plan.features.find((f) => f.id === "h1") as HoleFeature).teardrop, [0, 0, 1]);
  assert.equal((plan.features.find((f) => f.id === "h2") as HoleFeature).teardrop, undefined);
  assert.deepEqual(plan.changes.map((c) => c.text), ["Hole h1: 1 hole, ⌀6.6 mm"]);
  const r = await build(plan.features);
  // The M6 hole is 6.6 mm across and runs 60 mm through the block.
  close(plain.volume - r.volume, teardropExtraArea(3.3) * 60, 1e-3, "teardrop");
  // Laid on its end, the block stands the first hole upright and lays the second on its side.
  const turned = planFeatures(parts, [1, 0, 0], 30, { ...NONE, teardrop: true });
  assert.equal((turned.features.find((f) => f.id === "h1") as HoleFeature).teardrop, undefined);
  assert.deepEqual((turned.features.find((f) => f.id === "h2") as HoleFeature).teardrop, [-1, 0, 0]);
});

test("a teardrop that a later feature would turn away from the top stays round, with the reason", () => {
  // Positions on a face are measured from the point of the plane nearest the origin: (y, z) on the right end.
  const side = hole("h1", { c: [30, 0, 10], n: [1, 0, 0] }, "simple", "M6", { positions: [[0, 10]] });
  const ring = { id: "p", type: "pattern", name: "Pattern 1", source: "h1", kind: "circular", axis: "x", count: 4, spacing: 360 } as Feature;
  const plan = planFeatures([...block(), side, ring], DOWN, 0, { ...NONE, teardrop: true });
  assert.equal((plan.features.find((f) => f.id === "h1") as HoleFeature).teardrop, undefined);
  assert.deepEqual(changesBy(plan, "teardrop").left, ["Hole h1: stays round, since Pattern 1 turns copies about an axis that is not upright on the bed"]);
  // A ring about the upright axis keeps each copy upright.
  const upright = planFeatures([...block(), side, { ...ring, axis: "z" } as Feature], DOWN, 0, { ...NONE, teardrop: true });
  assert.deepEqual((upright.features.find((f) => f.id === "h1") as HoleFeature).teardrop, [0, 0, 1]);
});

test("tapped holes become holes for heat-set inserts where the table has the insert", async () => {
  const m3 = hole("h1", { c: [0, 0, 20], n: [0, 0, 1] }, "tapped", "M3", { positions: [[-20, 0], [20, 0]] });
  const m12 = hole("h2", { c: [0, 0, 20], n: [0, 0, 1] }, "tapped", "M12");
  const plan = planFeatures([...block(), m3, m12], DOWN, 0, { ...NONE, inserts: true });
  const ins = plan.features.find((f) => f.id === "h1") as HoleFeature;
  const z = INSERTS.iso.find((s) => s.id === "M3")!;
  assert.equal(ins.kind, "insert");
  assert.equal(ins.diameter, z.hole);
  assert.equal(ins.depth, m3.depth);
  assert.equal(ins.threadDepth, undefined);
  assert.equal((plan.features.find((f) => f.id === "h2") as HoleFeature).kind, "tapped");
  const { done, left } = changesBy(plan, "insert");
  assert.deepEqual(done, ["Hole h1: M3, ⌀4 mm, 7.5 mm deep (2 holes)"]);
  assert.deepEqual(left, ["Hole h2: stays tapped, since the table of inserts has no M12x1.75 insert"]);
  // The insert hole has a flat bottom: two cylinders of ⌀4 mm, 7.5 mm deep, in place of the drilled tap holes.
  const r = await build(plan.features);
  const solid = await build([...block(), m12]);
  close(solid.volume - r.volume, 2 * Math.PI * 4 * 7.5, 1e-3, "insert holes");
});

test("the steep edges on the bed take a chamfer, a hole that opens on the bed included", async () => {
  const thru = hole("h1", { c: [0, 0, 20], n: [0, 0, 1] }, "simple", "M6", { throughAll: true });
  const parts = [...block(), thru];
  const plain = await build(parts);
  const eng = new Engine();
  const out = await buildForPrint(eng, parts, { down: DOWN, level: 0, choices: { ...NONE, bedEdges: true, chamfer: 0.4 } });
  assert.deepEqual(out.result.errors, {});
  assert.deepEqual(changesBy(out.plan, "bed").done, ["5 steep edges: a chamfer of 0.4 mm"]);
  // The outside: a triangle of 0.08 mm² along the 200 mm of the outline, less the four corner pyramids counted twice
  // (each 0.4³/3). The hole: the same triangle swept about the axis at the radius of its center, 3.3 + 0.4/3.
  const want = 0.08 * 200 - (4 * 0.4 ** 3) / 3 + 0.08 * 2 * Math.PI * (3.3 + 0.4 / 3);
  close(plain.volume - out.result.volume, want, 1e-3, "bed chamfer");
  // On its side the block lies on a 60 x 20 face, with the hole along the bed: four edges, none round.
  const side = bedEdges(plain.faces, plain.edges, [0, -1, 0], 20);
  assert.equal(side.length, 4);
  assert.ok(side.every((e) => e.type === "LINE"));
});

test("a fillet on the bed becomes a 45 degree chamfer; a fillet of edges on and off the bed is split", async () => {
  const plain = await build(block());
  const bottom = plain.edges.filter((e) => !e.seam && Math.abs(e.m[2]) < 1e-6);
  const upright = plain.edges.filter((e) => !e.seam && Math.abs(e.d[2]) > 0.99);
  assert.equal(bottom.length, 4);
  const onBed = [...block(), { id: "f", type: "fillet", name: "Fillet 1", radius: 2, edges: bottom.map(sigOf) } as Feature];
  const plan = planFeatures(onBed, DOWN, 0, { ...NONE, bedEdges: true });
  assert.equal(plan.features.find((f) => f.id === "f")!.type, "chamfer");
  assert.deepEqual(changesBy(plan, "bed").done, ["Fillet 1: 4 rounded edges of 2 mm become 45° chamfers"]);
  const r = await build(plan.features);
  // A chamfer of 2 mm on the four bottom edges, which meet at mitered corners: 2 mm² along the 200 mm of the outline,
  // less the four corner pyramids counted twice (each 8/3 mm³).
  close(plain.volume - r.volume, 2 * 200 - 4 * (8 / 3), 1e-3, "chamfered bottom");

  const mixed = [...block(), { id: "f", type: "fillet", name: "Fillet 1", radius: 2, edges: [...bottom, ...upright].map(sigOf) } as Feature];
  const out = await buildForPrint(new Engine(), mixed, { down: DOWN, level: 0, choices: { ...NONE, bedEdges: true, chamfer: 0 } });
  assert.deepEqual(out.result.errors, {});
  const ids = out.plan.features.map((f) => `${f.type}:${f.id}`);
  assert.deepEqual(ids.slice(-2), ["chamfer:f-bed", "fillet:f"]);
});

test("a change that stops the part from building is left out, with the reason", () => {
  const plan = { features: [...block(), hole("h1", { c: [30, 0, 10], n: [1, 0, 0] }, "simple", "M6"), { id: "c", type: "chamfer", name: "c", distance: 1, edges: [] } as Feature], changes: [{ key: "teardrop:h1", group: "teardrop" as const, text: "" }], skipped: [] };
  assert.equal(changeAt(plan, "h1"), "teardrop:h1");
  assert.equal(changeAt(plan, "c"), "teardrop:h1"); // a later feature that fails: the last change above it
  assert.equal(changeAt(plan, "e"), null); // the part fails above the first change: nothing to leave out
  assert.equal(changeAt(plan, "print-bed-edges"), "bed");
});

test("round fits in an assembly: a printed bore is cut larger, a printed shaft in a bought bore is turned down", async () => {
  // A plate 30 x 30 x 8 with a hole of 10 mm, and a pin of 10 mm, 20 long, standing in the hole.
  const plate = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 30 }, { type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ] as Feature[];
  const pin = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
  ] as Feature[];
  const engPlate = new Engine();
  const engPin = new Engine();
  const rp = await build(plate, engPlate);
  const rq = await build(pin, engPin);
  const Q: [number, number, number, number] = [0, 0, 0, 1];
  const placed = (printedPlate: boolean) => [
    { inst: "a", part: "plate", name: "Plate", pos: [0, 0, 0] as V3, quat: Q, printed: printedPlate, rounds: roundFaces(rp.faces, rp.mesh) },
    // The pin turned end for end, from z = -6 up to z = 14: the turn checks the spans along the line.
    { inst: "b", part: "pin", name: "Pin", pos: [0, 0, 14] as V3, quat: [1, 0, 0, 0] as [number, number, number, number], printed: true, rounds: roundFaces(rq.faces, rq.mesh) },
  ];
  assert.deepEqual(roundFaces(rp.faces, rp.mesh).map((f) => f.bore), [true]);
  assert.deepEqual(roundFaces(rq.faces, rq.mesh).map((f) => f.bore), [false]);
  const fits = findFits(placed(true), 0.25);
  assert.equal(fits.length, 1);
  assert.equal(fits[0].side, "bore");
  assert.equal(fits[0].part, "plate");
  close(fits[0].gap, 0, 1e-9);
  const cut = cutsByPart(fits).get("plate")!;
  close(rp.volume - engPlate.printVolume(cut), Math.PI * (5.25 ** 2 - 25) * 8, 1e-3, "bore cut out");
  // A looser fit than the gap asks is left alone.
  assert.equal(findFits(placed(true), 0).length, 0);
  // A bought plate: the printed pin is turned down where the pin sits in the hole, 8 mm of its 20.
  const shaft = findFits(placed(false), 0.25);
  assert.equal(shaft.length, 1);
  assert.equal(shaft[0].side, "shaft");
  close(rq.volume - engPin.printVolume(cutsByPart(shaft).get("pin")!), Math.PI * (25 - 4.75 ** 2) * 20, 1e-3, "shaft turned down");
});
