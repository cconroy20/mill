// Mate ranges and the slot mate: a flat mate with a range leaves a slide where it is inside the range and pulls it
// to the nearer end outside; an angle mate with a range stops a hinge; a pin in a slot stays on the center line of
// the slot and between its ends; the other end of a slot is found from one end, and a full hole has none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nearAbs } from "./near.ts";
import { applyMat, axisQuat, matrixOf, rotate } from "../src/assembly.ts";
import type { AsmInstance, Quat } from "../src/assembly.ts";
import { mateValue, rangeOf, slotEnd, solveMates } from "../src/mates.ts";
import type { Mate, MateEnd, MateGeom } from "../src/mates.ts";
import type { V3 } from "../src/model.ts";

const inst = (id: string, pos: V3 = [0, 0, 0], quat: Quat = [0, 0, 0, 1], fixed = false): AsmInstance => ({ id, part: id, name: id, pos, quat, ...(fixed ? { fixed: true } : {}) }) as AsmInstance;
const GEOM: Record<string, MateGeom> = {
  top: { kind: "plane", p: [0, 0, 10], n: [0, 0, 1] },
  bottom: { kind: "plane", p: [0, 0, 0], n: [0, 0, -1] },
  front: { kind: "plane", p: [0, 0, 0], n: [0, -1, 0] },
  back: { kind: "plane", p: [0, 20, 0], n: [0, 1, 0] },
  hinge: { kind: "axis", p: [0, 0, 0], d: [1, 0, 0] },
  // A slot 30 mm long along x, 8 mm wide, through a plate: the ends at x = 10 and x = 40.
  end1: { kind: "axis", p: [10, 5, 0], d: [0, 0, 1], r: 4 },
  end2: { kind: "axis", p: [40, 5, 0], d: [0, 0, 1], r: 4 },
  pin: { kind: "axis", p: [0, 0, 0], d: [0, 0, 1], r: 3 },
};
const end = (i: string, face: string): MateEnd => ({ inst: i, face: { name: face, type: GEOM[face]?.kind === "axis" ? "CYLINDRE" : "PLANE", c: [0, 0, 0], n: [0, 0, 1] } });
const geomOf = (e: MateEnd): MateGeom | null => GEOM[e.face.name!] ?? null;
const mate = (id: string, kind: Mate["kind"], a: MateEnd, b: MateEnd, more: Partial<Mate> = {}): Mate => ({ id, name: id, kind, a, b, ...more });
const near = nearAbs(1e-6, true);
const world = (i: AsmInstance, p: V3) => applyMat(matrixOf(i.pos, i.quat), p);

test("a flat mate with a range: inside the range nothing moves, outside the part goes to the nearer end", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const m = mate("m", "flat", end("car", "bottom"), end("base", "top"), { min: 2, max: 12 });
  assert.deepEqual(rangeOf(m), [2, 12]);
  const inside = inst("car", [3, 4, 16]); // a gap of 6
  const r = solveMates([base, inside], [m], geomOf);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, []);
  const high = inst("car", [3, 4, 40]);
  solveMates([base, high], [m], geomOf);
  near(high.pos[2], 22);
  near(high.pos[0], 3);
  const low = inst("car", [3, 4, 10.5]);
  solveMates([base, low], [m], geomOf);
  near(low.pos[2], 12);
  // The ends may be given either way round.
  const swapped = inst("car", [3, 4, 40]);
  solveMates([base, swapped], [mate("m", "flat", end("car", "bottom"), end("base", "top"), { min: 12, max: 2 })], geomOf);
  near(swapped.pos[2], 22);
});

test("an angle mate with a range stops a hinge at its ends", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  // A lid hinged on the x axis; its front face against the base front at an angle from 0 to 90 degrees.
  const mates = (lid: string) => [
    mate("h", "axis", end(lid, "hinge"), end("base", "hinge")),
    mate("a", "angle", end(lid, "bottom"), end("base", "top"), { min: 0, max: 90 }),
  ];
  const open = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], 120));
  const r = solveMates([base, open], mates("lid"), geomOf);
  assert.deepEqual(r.errors, {});
  const n = rotate(open.quat, [0, 0, -1]);
  // Faces at 90 degrees: the bottom of the lid stands square to the top of the base.
  near(n[2], 0, 1e-5);
  near(Math.hypot(...open.pos), 0, 1e-5);
  const part = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], 40));
  assert.deepEqual(solveMates([base, part], mates("lid"), geomOf).moved, []);
});

test("a hinge mate and a slider mate with a range stop the turn and the slide at their ends", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  // A lid on a hinge along x, its turn counted from the lid lying flat; it may turn from 0 to 90 degrees.
  const hinge = mate("h", "hinge", end("lid", "hinge"), end("base", "hinge"), { min: 0, max: 90, ref: { a: [0, 0, 0, 1], b: [0, 0, 0, 1] } });
  assert.deepEqual(rangeOf(hinge), [0, 90]);
  const open = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], 120));
  assert.deepEqual(solveMates([base, open], [hinge], geomOf).errors, {});
  rotate(open.quat, [0, 1, 0]).forEach((v, k) => near(v, [0, 0, 1][k], 1e-5));
  near(mateValue(hinge, [base, open], geomOf)!, 90, 1e-4);
  const ajar = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], 40));
  assert.deepEqual(solveMates([base, ajar], [hinge], geomOf).moved, []);
  const under = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], -30));
  solveMates([base, under], [hinge], geomOf);
  near(mateValue(hinge, [base, under], geomOf)!, 0, 1e-4);
  // With no orientation to count from, a hinge holds no range.
  const free = inst("lid", [0, 0, 0], axisQuat([1, 0, 0], 120));
  assert.deepEqual(solveMates([base, free], [{ ...hinge, ref: undefined }], geomOf).moved, []);
  // A carriage on a slider: bottom on the top of the base, front against the back of the base. The slide runs along
  // x, counted the way of the cross product of the normals of the two faces of the base (here -x).
  const slider = mate("s", "slider", end("car", "bottom"), end("base", "top"), { second: { a: end("car", "front").face, b: end("base", "back").face }, min: -5, max: 15 });
  const car = inst("car", [30, 20, 10]);
  assert.deepEqual(solveMates([base, car], [slider], geomOf).errors, {});
  near(car.pos[0], 5, 1e-5);
  near(mateValue(slider, [base, car], geomOf)!, -5, 1e-5);
  const mid = inst("car", [-8, 20, 10]);
  assert.deepEqual(solveMates([base, mid], [slider], geomOf).moved, []);
  near(mateValue(slider, [base, mid], geomOf)!, 8);
});

test("a pin in a slot: on the center line of the slot, between the ends, and free to slide inside", () => {
  const plate = inst("plate", [0, 0, 0], [0, 0, 0, 1], true);
  const slot = (pin: string): Mate => mate("s", "slot", end(pin, "pin"), end("plate", "end1"), { slot: { side: "b", face: end("plate", "end2").face } });
  // Off to one side and past the far end: back onto the center line (y = 5), at the far end with 1 mm of play.
  const far = inst("pin", [70, -3, 2], axisQuat([1, 0, 0], 10));
  const r = solveMates([plate, far], [slot("pin")], geomOf);
  assert.deepEqual(r.errors, {});
  const d = rotate(far.quat, [0, 0, 1]);
  near(Math.abs(d[2]), 1, 1e-6);
  const c = world(far, [0, 0, 0]);
  near(c[1], 5);
  near(c[0], 41);
  // In the middle of the slot, nothing moves.
  const mid = inst("pin", [25, 5, 7]);
  assert.deepEqual(solveMates([plate, mid], [slot("pin")], geomOf).moved, []);
  // The slot may be on the moving part: the slot side is a.
  const plate2 = inst("plate2", [0, 0, 0]);
  const shaft = inst("shaft", [0, 0, 0], [0, 0, 0, 1], true);
  const m2 = mate("s2", "slot", { ...end("plate2", "end1") }, end("shaft", "pin"), { slot: { side: "a", face: end("plate2", "end2").face } });
  assert.deepEqual(solveMates([plate2, shaft], [m2], geomOf).errors, {});
  const at = world(plate2, [10, 5, 0]);
  near(Math.hypot(at[0], at[1]), 1); // the shaft stops at the near end, with the 1 mm of play
});

test("the other end of a slot: the half circle that opens toward the first; a whole hole has none", () => {
  const r = 4;
  const lean = (2 * r) / Math.PI;
  const face = (x: number, side: number, id: number) => ({ id, c: [x + side * lean, 5, 3] as V3, axis: { p: [x, 5, 0] as V3, d: [0, 0, 1] as V3, r } });
  const e1 = face(10, -1, 1);
  const e2 = face(40, 1, 2);
  const hole = { id: 3, c: [70, 5, 3] as V3, axis: { p: [70, 5, 0] as V3, d: [0, 0, 1] as V3, r } };
  const other = face(60, 1, 4); // another slot end that bulges the same way as e2: not a partner of e1 nearer than e2
  assert.equal(slotEnd([e1, e2, hole, other], e1), e2);
  assert.equal(slotEnd([e1, e2, hole, other], e2), e1);
  assert.equal(slotEnd([e1, e2, hole, other], hole), null);
});
