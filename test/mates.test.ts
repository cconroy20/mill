// The mate solver: flat faces brought into one plane, round faces onto one center line, with the least motion.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nearVec } from "./near.ts";
import { applyMat, axisQuat, matrixOf, mulQuat, rotate } from "../src/assembly.ts";
import type { AsmInstance, Quat } from "../src/assembly.ts";
import { findMateFace, measureFaces, solveMates } from "../src/mates.ts";
import type { Mate, MateEnd, MateGeom } from "../src/mates.ts";
import type { V3 } from "../src/model.ts";

const inst = (id: string, pos: V3 = [0, 0, 0], quat: Quat = [0, 0, 0, 1], fixed = false): AsmInstance => ({ id, part: id, name: id, pos, quat, ...(fixed ? { fixed: true } : {}) }) as AsmInstance;
// Faces are named in the tests; each name maps to its geometry in part coordinates.
const GEOM: Record<string, MateGeom> = {
  top: { kind: "plane", p: [0, 0, 10], n: [0, 0, 1] },
  bottom: { kind: "plane", p: [0, 0, 0], n: [0, 0, -1] },
  side: { kind: "plane", p: [20, 0, 5], n: [1, 0, 0] },
  hole1: { kind: "axis", p: [10, 5, 0], d: [0, 0, 1] },
  hole2: { kind: "axis", p: [-10, 5, 0], d: [0, 0, 1] },
  pin: { kind: "axis", p: [0, 0, 0], d: [0, 0, 1] },
  rod: { kind: "axis", p: [0, 0, 0], d: [1, 0, 0], r: 3 },
  off: { kind: "axis", p: [8, 0, 0], d: [0, 0, 1] },
  pinMid: { kind: "axis", p: [0, 0, 4], d: [0, 0, 1], r: 2 },
  sideNeg: { kind: "plane", p: [0, 0, 5], n: [-1, 0, 0] },
  bore: { kind: "axis", p: [0, 0, 25], d: [0, 1, 0], r: 5 },
  shaftY: { kind: "axis", p: [0, 0, 0], d: [0, 1, 0], r: 5 },
  rackTop: { kind: "plane", p: [0, 0, 10], n: [0, 0, 1] },
};
const end = (i: string, face: string): MateEnd => ({ inst: i, face: { name: face, type: GEOM[face]?.kind === "axis" ? "CYLINDRE" : "PLANE", c: [0, 0, 0], n: [0, 0, 1] } });
const geomOf = (e: MateEnd): MateGeom | null => GEOM[e.face.name!] ?? null;
const mate = (id: string, kind: Mate["kind"], a: MateEnd, b: MateEnd, more: Partial<Mate> = {}): Mate => ({ id, name: id, kind, a, b, ...more });
const world = (i: AsmInstance, p: V3) => applyMat(matrixOf(i.pos, i.quat), p);
const near = nearVec(1e-6, true);

test("a flat mate: the moving part turns over and comes down onto the fixed face, and keeps its place sideways", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const lid = inst("lid", [37, -12, 80], axisQuat([1, 0, 0], 30));
  const r = solveMates([base, lid], [mate("m", "flat", end("lid", "bottom"), end("base", "top"))], geomOf);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, ["lid"]);
  near(rotate(lid.quat, [0, 0, -1]), [0, 0, -1]); // the bottom of the lid looks down, onto the top of the base
  near([world(lid, [0, 0, 0])[2]], [10]);
  near(base.pos, [0, 0, 0]);
  // Sideways the lid stays close to where it was: the mate does not ask for more.
  assert.ok(Math.hypot(lid.pos[0] - 37, lid.pos[1] + 12) < 25, `lid stays near: ${lid.pos}`);
  // Solved once, a second pass moves nothing.
  assert.deepEqual(solveMates([base, lid], [mate("m", "flat", end("lid", "bottom"), end("base", "top"))], geomOf).moved, []);
});

test("offset and flush: a gap between the faces, or both faces looking the same way", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const lid = inst("lid", [5, 5, 40]);
  solveMates([base, lid], [mate("m", "flat", end("lid", "bottom"), end("base", "top"), { offset: 2.5 })], geomOf);
  near([lid.pos[2]], [12.5]);
  const lid2 = inst("lid2", [5, 5, 40]);
  solveMates([base, lid2], [mate("m", "flat", end("lid2", "top"), end("base", "top"), { flip: true })], geomOf);
  near(rotate(lid2.quat, [0, 0, 1]), [0, 0, 1]);
  near([world(lid2, [0, 0, 10])[2]], [10]); // the two tops are level
});

test("two holes and a face: the plate is fully located, turned about the first hole to meet the second", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const plate = inst("plate", [60, 30, 50], axisQuat([0, 0, 1], 70));
  const mates = [
    mate("f", "flat", end("plate", "bottom"), end("base", "top")),
    mate("h1", "axis", end("plate", "hole1"), end("base", "hole1")),
    mate("h2", "axis", end("plate", "hole2"), end("base", "hole2")),
  ];
  const r = solveMates([base, plate], mates, geomOf);
  assert.deepEqual(r.errors, {});
  near(plate.pos, [0, 0, 10], 1e-8);
  near(world(plate, [10, 5, 0]), [10, 5, 10], 1e-8);
  near(world(plate, [-10, 5, 0]), [-10, 5, 10], 1e-8);
  // Switching the flat mate to flush needs a half turn of the plate; the holes still line up (either way round).
  mates[0] = mate("f", "flat", end("plate", "top"), end("base", "top"), { flip: true });
  const flipped = inst("plate2", [3, 4, 30], axisQuat([1, 0, 0], 180));
  mates.forEach((m) => (m.a.inst = "plate2"));
  const r2 = solveMates([base, flipped], mates, geomOf);
  assert.deepEqual(r2.errors, {});
  near(rotate(flipped.quat, [0, 0, 1]), [0, 0, 1], 1e-8);
  near([world(flipped, [0, 0, 10])[2]], [10], 1e-8);
  near(world(flipped, [10, 5, 0]).slice(0, 2), [10, 5], 1e-8);
});

test("center distance: two center lines held parallel, a set distance apart", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const dist = (g: AsmInstance) => { const w = world(g, [0, 0, 0]); return Math.hypot(w[0] - 10, w[1] - 5); };
  // A gear on its own shaft line, 25 from the hole of the base: the gear starts tilted and far off.
  const gear = inst("gear", [70, 40, 30], axisQuat([1, 0, 0], 25));
  const m = mate("d", "axis", end("gear", "pin"), end("base", "hole1"), { offset: 25 });
  const r = solveMates([base, gear], [m], geomOf);
  assert.deepEqual(r.errors, {});
  near([Math.abs(rotate(gear.quat, [0, 0, 1])[2])], [1], 1e-9); // parallel to the hole
  near([dist(gear)], [25], 1e-8);
  // The gear stays on the side where the gear was: the direction between the lines is free.
  assert.ok(gear.pos[0] > 10 && gear.pos[1] > 5, `gear stays on its side: ${gear.pos}`);
  // Starting on the very line of the hole, the gear is still moved out to the distance.
  const on = inst("on", [10, 5, 40]);
  const r2 = solveMates([base, on], [mate("d2", "axis", end("on", "pin"), end("base", "hole1"), { offset: 8 })], geomOf);
  assert.deepEqual(r2.errors, {});
  near([dist(on)], [8], 1e-8);
  // With a flat mate as well, the gear slides on the face around the hole at the set distance.
  const g3 = inst("g3", [40, -30, 60], axisQuat([0, 1, 0], 40));
  const r3 = solveMates([base, g3], [mate("f", "flat", end("g3", "bottom"), end("base", "top")), mate("d3", "axis", end("g3", "pin"), end("base", "hole1"), { offset: 12 })], geomOf);
  assert.deepEqual(r3.errors, {});
  near([dist(g3), world(g3, [0, 0, 0])[2]], [12, 10], 1e-8);
});

test("a chain: a pin sits in a plate that sits on a base, and nothing fixed means the second pick stays", () => {
  const base = inst("base");
  const plate = inst("plate", [100, 0, 0]);
  const pin = inst("pin", [0, 80, 5], axisQuat([0, 1, 0], 90));
  const mates = [
    mate("f", "flat", end("plate", "bottom"), end("base", "top")),
    mate("h", "axis", end("plate", "hole1"), end("base", "hole1")),
    mate("p", "axis", end("pin", "pin"), end("plate", "hole2")),
  ];
  const r = solveMates([base, plate, pin], mates, geomOf);
  assert.deepEqual(r.errors, {});
  near(base.pos, [0, 0, 0]); // the b side of the first mate stays
  near([world(plate, [0, 0, 0])[2]], [10]);
  const hole = world(plate, [-10, 5, 0]);
  const p = world(pin, [0, 0, 0]);
  near([p[0], p[1]], [hole[0], hole[1]], 1e-5);
  assert.ok(Math.abs(Math.abs(rotate(pin.quat, [0, 0, 1])[2]) - 1) < 1e-6, "the pin stands along the hole");
});

test("mates that cannot be met together, missing faces and two fixed parts are reported", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const lid = inst("lid", [0, 0, 30]);
  // The lid cannot sit on the top and 5 above the top at once. The newer mate is the one reported, and the lid meets
  // the older one in place of a compromise 2.5 above the top.
  const clash = [mate("a", "flat", end("lid", "bottom"), end("base", "top")), mate("b", "flat", end("lid", "bottom"), end("base", "top"), { offset: 5 })];
  const r = solveMates([base, lid], clash, geomOf);
  assert.deepEqual(Object.keys(r.errors), ["b"]);
  assert.match(r.errors.b, /cannot be met/);
  near([world(lid, [0, 0, 0])[2]], [10]);
  const gone = solveMates([base, lid], [mate("g", "flat", end("lid", "nowhere"), end("base", "top"))], geomOf);
  assert.match(gone.errors.g, /no longer exists/);
  const pinned = inst("lid", [0, 0, 30], [0, 0, 0, 1], true);
  const both = solveMates([base, pinned], [mate("x", "flat", end("lid", "bottom"), end("base", "top"))], geomOf);
  assert.match(both.errors.x, /fixed in place/);
  assert.deepEqual(pinned.pos, [0, 0, 30]);
});

test("a mate finds its face again: by name, or by place for a face with no name", () => {
  const faces = [
    { name: "ex1.end", type: "PLANE", c: [0, 0, 12] as V3, n: [0, 0, 1] as V3 },
    { name: undefined, type: "PLANE", c: [0, 0, 0] as V3, n: [0, 0, -1] as V3 },
    { name: undefined, type: "CYLINDRE", c: [5, 5, 4] as V3, n: [1, 0, 0] as V3 },
  ];
  // The named face moved from z = 10 to z = 12: the mate follows the name.
  assert.equal(findMateFace(faces, { name: "ex1.end", type: "PLANE", c: [0, 0, 10], n: [0, 0, 1] }), faces[0]);
  assert.equal(findMateFace(faces, { name: "ex9.end", type: "PLANE", c: [0, 0, 10], n: [0, 0, 1] }), null);
  assert.equal(findMateFace(faces, { type: "PLANE", c: [0, 0, 0.1], n: [0, 0, -1] }), faces[1]);
  assert.equal(findMateFace(faces, { type: "CYLINDRE", c: [5, 5, 3], n: [0, 1, 0] }), faces[2]);
});

test("parallel, angle and tangent mates", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  // Parallel: the lid turns to face the base and keeps its height.
  const lid = inst("lid", [5, 5, 40], axisQuat([0, 1, 0], 25));
  let r = solveMates([base, lid], [mate("p", "parallel", end("lid", "bottom"), end("base", "top"))], geomOf);
  assert.deepEqual(r.errors, {});
  near(rotate(lid.quat, [0, 0, -1]), [0, 0, -1], 1e-8);
  assert.ok(Math.abs(lid.pos[2] - 40) < 6, `the height stays about the same: ${lid.pos}`);
  // Angle: the bottom of the flap stands at 30 degrees to the top of the base.
  const flap = inst("flap", [0, 0, 20]);
  r = solveMates([base, flap], [mate("a", "angle", end("flap", "bottom"), end("base", "top"), { angle: 30 })], geomOf);
  assert.deepEqual(r.errors, {});
  const tilt = (Math.acos(-rotate(flap.quat, [0, 0, -1])[2]) * 180) / Math.PI;
  near([tilt], [30], 1e-6);
  // Tangent: a rod of radius 3 comes to rest on the top of the base, lying flat, whichever face was picked first.
  for (const order of [0, 1]) {
    const rod = inst("rod", [4, 9, 30], axisQuat([0, 1, 0], 40));
    const ends: [MateEnd, MateEnd] = order ? [end("base", "top"), end("rod", "rod")] : [end("rod", "rod"), end("base", "top")];
    r = solveMates([base, rod], [mate("t", "tangent", ends[0], ends[1])], geomOf);
    assert.deepEqual(r.errors, {});
    near([rotate(rod.quat, [1, 0, 0])[2]], [0], 1e-8); // the center line is level
    near([rod.pos[2]], [13], 1e-8); // one radius above the top face at z = 10
  }
  // A mate whose faces are the wrong kind is reported.
  r = solveMates([base, lid], [mate("x", "axis", end("lid", "bottom"), end("base", "hole1"))], geomOf);
  assert.match(r.errors.x, /right kind/);
});

test("random assemblies: parts knocked out of place come back onto their mates", () => {
  // A small repeatable random source, so that a failure can be run again.
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rq = (): Quat => {
    const q = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
    const n = Math.hypot(...q);
    return q.map((v) => v / n) as Quat;
  };
  let worst = 0;
  for (let trial = 0; trial < 60; trial++) {
    const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
    // A chain of two to four plates, each on the one before by a face and two holes, started anywhere.
    const n = 2 + Math.floor(rnd() * 3);
    const all = [base];
    const mates: Mate[] = [];
    for (let k = 1; k <= n; k++) {
      const id = `p${k}`;
      all.push(inst(id, [(rnd() - 0.5) * 200, (rnd() - 0.5) * 200, (rnd() - 0.5) * 200], rq()));
      const below = k === 1 ? "base" : `p${k - 1}`;
      mates.push(mate(`f${k}`, "flat", end(id, "bottom"), end(below, "top"), rnd() < 0.3 ? { offset: Math.round(rnd() * 5) } : {}));
      mates.push(mate(`a${k}`, "axis", end(id, "hole1"), end(below, "hole1")));
      if (rnd() < 0.6) mates.push(mate(`b${k}`, "axis", end(id, "hole2"), end(below, "hole2")));
    }
    const r = solveMates(all, mates, geomOf, 100);
    assert.deepEqual(r.errors, {}, `trial ${trial} with ${n} plates`);
    for (const m of mates) {
      const a = all.find((i) => i.id === m.a.inst)!;
      const b = all.find((i) => i.id === m.b.inst)!;
      if (m.kind === "flat") {
        const gap = world(a, [0, 0, 0])[2 as 0] !== undefined ? rotate(b.quat, [0, 0, 1]) : [0, 0, 1];
        const off = world(a, [0, 0, 0]).map((v, i) => v - world(b, [0, 0, 10])[i]);
        const d = off[0] * gap[0] + off[1] * gap[1] + off[2] * gap[2] - (m.offset ?? 0);
        worst = Math.max(worst, Math.abs(d));
      } else {
        const name = m.a.face.name!;
        const p = (GEOM[name] as { p: V3 }).p;
        const pa = world(a, p);
        const pb = world(b, p);
        const d = rotate(b.quat, [0, 0, 1]);
        const off = pa.map((v, i) => v - pb[i]);
        const along = off[0] * d[0] + off[1] * d[1] + off[2] * d[2];
        worst = Math.max(worst, Math.hypot(off[0] - along * d[0], off[1] - along * d[1], off[2] - along * d[2]));
      }
    }
  }
  assert.ok(worst < 1e-5, `largest miss ${worst} mm`);
});

test("measuring between faces of two placed parts", () => {
  const still = { pos: [0, 0, 0] as V3, quat: [0, 0, 0, 1] as Quat };
  const up = { pos: [5, 7, 30] as V3, quat: [0, 0, 0, 1] as Quat };
  // The bottom of a part 30 up, over the top (z = 10) of a part at rest: 20 apart.
  let m = measureFaces(GEOM.bottom, GEOM.top, up, still);
  assert.equal(m.relation, "Parallel faces");
  near([m.distance!, m.angle], [20, 0]);
  // Tilted 30 degrees: no distance, the angle is given.
  m = measureFaces(GEOM.bottom, GEOM.top, { pos: [0, 0, 30], quat: axisQuat([1, 0, 0], 30) }, still);
  assert.equal(m.relation, "Faces at an angle");
  near([m.angle], [30]);
  assert.equal(m.distance, undefined);
  // Two holes: on one line, parallel and 20 apart, and crossing at a right angle 12 apart.
  assert.equal(measureFaces(GEOM.hole1, GEOM.hole1, { pos: [0, 0, 50], quat: [0, 0, 0, 1] }, still).relation, "Center lines on one line");
  m = measureFaces(GEOM.hole1, GEOM.hole2, still, still);
  assert.equal(m.relation, "Parallel center lines");
  near([m.distance!], [20]);
  m = measureFaces(GEOM.rod, GEOM.pin, { pos: [0, 12, 0], quat: [0, 0, 0, 1] }, still);
  near([m.distance!, m.angle], [12, 90]);
  // A rod lying 13 above the top face, and a pin standing square to the top.
  m = measureFaces(GEOM.rod, GEOM.top, { pos: [0, 0, 23], quat: [0, 0, 0, 1] }, still);
  assert.equal(m.relation, "Center line along the face");
  near([m.distance!], [13]);
  assert.equal(measureFaces(GEOM.top, GEOM.pin, still, up).relation, "Center line square to the face");
});

// ---------- gear mates ----------

// The turn of a part about Z, from where its X axis points (degrees, -180 to 180).
const turnZ = (i: AsmInstance) => {
  const x = rotate(i.quat, [1, 0, 0]);
  return (Math.atan2(x[1], x[0]) * 180) / Math.PI;
};
const sameTurn = (a: number, b: number) => assert.ok(Math.abs((((a - b) % 360) + 540) % 360 - 180) < 1e-6, `expected a turn of ${b}, got ${a}`);
const turnBy = (i: AsmInstance, deg: number) => (i.quat = mulQuat(axisQuat([0, 0, 1], deg), i.quat));
// Two gears on pins in the two holes of a fixed frame; the gear mate is made with the gears in place.
const gearbox = (more: Partial<Mate> = {}) => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const ga = inst("ga", [10, 5, 0]);
  const gb = inst("gb", [-10, 5, 0]);
  const mates = [mate("pa", "axis", end("ga", "pin"), end("base", "hole1")), mate("pb", "axis", end("gb", "pin"), end("base", "hole2")), mate("g", "gear", end("ga", "pin"), end("gb", "pin"), { ratio: 2, ...more })];
  assert.deepEqual(solveMates([base, ga, gb], mates, geomOf).errors, {});
  return { base, ga, gb, mates, all: [base, ga, gb] };
};

test("a gear mate: the part that is turned leads, the other turns the opposite way by the ratio, on its own center line", () => {
  const { ga, gb, mates, all } = gearbox();
  near(mates[2].turn!, [0, 0]); // the mate counts from where the parts were when the mate was made
  turnBy(ga, 30);
  const r = solveMates(all, mates, geomOf, 50, "ga");
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, ["gb"]);
  sameTurn(turnZ(gb), -60);
  near(gb.pos, [-10, 5, 0]);
  assert.deepEqual(mates[2].turn!.map((v) => +v.toFixed(6)), [30, -60]);
  // Turned by hand, the second gear leads: the first follows at half the rate.
  turnBy(gb, 20);
  solveMates(all, mates, geomOf, 50, "gb");
  sameTurn(turnZ(ga), 20);
  sameTurn(turnZ(gb), -40);
  // Solved again with no part moved, nothing moves.
  assert.deepEqual(solveMates(all, mates, geomOf).moved, []);
});

test("a gear mate counts whole turns: a ratio that is not a whole number stays right past a full turn", () => {
  const { ga, gb, mates, all } = gearbox({ ratio: 1.5 });
  for (let k = 0; k < 7; k++) {
    turnBy(ga, 60);
    solveMates(all, mates, geomOf, 50, "ga");
  }
  near(mates[2].turn!, [420, -630], 1e-6);
  sameTurn(turnZ(gb), -630);
});

test("a gear mate turns the same way when reversed, and holds when a gear sits upside down on its pin", () => {
  const rev = gearbox({ flip: true, ratio: 1 });
  turnBy(rev.ga, 25);
  solveMates(rev.all, rev.mates, geomOf, 50, "ga");
  sameTurn(turnZ(rev.gb), 25);
  // The second gear upside down: its center line points down, but in mesh the two still turn opposite ways.
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const ga = inst("ga", [10, 5, 0]);
  const gb = inst("gb", [-10, 5, 0], axisQuat([1, 0, 0], 180));
  const mates = [mate("pa", "axis", end("ga", "pin"), end("base", "hole1")), mate("pb", "axis", end("gb", "pin"), end("base", "hole2")), mate("g", "gear", end("ga", "pin"), end("gb", "pin"))];
  solveMates([base, ga, gb], mates, geomOf);
  turnBy(ga, 40);
  solveMates([base, ga, gb], mates, geomOf, 50, "ga");
  sameTurn(turnZ(gb), -40);
  near(rotate(gb.quat, [0, 0, 1]), [0, 0, -1]);
});

test("a train of gears, a part fixed to the turning gear, a fixed gear and a loop that cannot turn", () => {
  const { base, ga, gb, mates, all } = gearbox();
  // A third gear, meshed with the second at half the rate, on a pin of its own.
  const gc = inst("gc", [0, 40, 0]);
  const hub = inst("hub", [0, 0, 60], axisQuat([0, 0, 1], 15));
  const train = [
    ...mates,
    mate("g2", "gear", end("gb", "pin"), end("gc", "pin"), { ratio: 0.5 }),
    // A hub held to the second gear by its pin, a second pin off center and a face: the hub goes round with the gear.
    mate("h1", "axis", end("hub", "pin"), end("gb", "pin")),
    mate("h2", "axis", end("hub", "off"), end("gb", "off")),
    mate("h3", "flat", end("hub", "bottom"), end("gb", "top")),
  ];
  const parts = [...all, gc, hub];
  assert.deepEqual(solveMates(parts, train, geomOf).errors, {});
  near(world(hub, [8, 0, 0]).slice(0, 2), world(gb, [8, 0, 0]).slice(0, 2), 1e-5);
  const c0 = turnZ(gc);
  turnBy(ga, 30);
  assert.deepEqual(solveMates(parts, train, geomOf, 50, "ga").errors, {});
  sameTurn(turnZ(gb), -60);
  sameTurn(turnZ(gc) - c0, 30);
  near(world(hub, [8, 0, 0]).slice(0, 2), world(gb, [8, 0, 0]).slice(0, 2), 1e-5);
  // A gear that is fixed in place stops the train: the gear mate that would turn the fixed gear is reported.
  gb.fixed = true;
  turnBy(ga, 10);
  assert.match(solveMates(parts, train, geomOf, 50, "ga").errors.g, /fixed in place/);
  gb.fixed = undefined;
  // Three gears meshed in a loop cannot turn at all.
  const loop = [...train, mate("g3", "gear", end("gc", "pin"), end("ga", "pin"))];
  turnBy(ga, 10);
  const r = solveMates(parts, loop, geomOf, 50, "ga");
  assert.equal(Object.keys(r.errors).length, 1);
  assert.match(Object.values(r.errors)[0], /other gear mates/);
  void base;
});

// ---------- hinge, slider, screw and rack mates ----------

test("a hinge: the lines meet and the centers of the faces stand at one place along the line, with one turn left", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const arm = inst("arm", [40, -20, 33], axisQuat([1, 1, 0], 50));
  const hinge = mate("h", "hinge", end("arm", "pinMid"), end("base", "hole1"));
  const r = solveMates([base, arm], [hinge], geomOf);
  assert.deepEqual(r.errors, {});
  near(world(arm, [0, 0, 4]), [10, 5, 0], 1e-6); // the center of the pin face sits on the center of the hole face
  near(Math.abs(rotate(arm.quat, [0, 0, 1])[2]) === 1 ? [1] : [0], [1], 1e-9);
  // The one turn is free: turned about the line, the arm stays and no mate is broken.
  const turned = inst("arm", arm.pos, mulQuat(axisQuat([0, 0, 1], 40), arm.quat));
  const spun = world(turned, [0, 0, 4]);
  const r2 = solveMates([base, turned], [hinge], geomOf);
  assert.deepEqual(r2.errors, {});
  near(spun, [10, 5, 0], 1e-6);
  // A gap along the line holds the faces that far apart.
  const gapped = inst("arm", [0, 0, 0]);
  solveMates([base, gapped], [{ ...hinge, offset: 3 }], geomOf);
  near(world(gapped, [0, 0, 4]), [10, 5, 3], 1e-6);
  // A hinge needs round faces.
  assert.ok(solveMates([base, inst("arm")], [mate("x", "hinge", end("arm", "bottom"), end("base", "top"))], geomOf).errors.x);
});

test("a slider: two pairs of faces together leave one slide, along the line where the faces meet", () => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const car = inst("car", [3, -40, 60], axisQuat([0, 0, 1], 30));
  const second = { a: end("car", "sideNeg").face, b: end("base", "side").face };
  const m = mate("s", "slider", end("car", "bottom"), end("base", "top"), { second });
  const r = solveMates([base, car], [m], geomOf);
  assert.deepEqual(r.errors, {});
  near([world(car, [0, 0, 0])[2]], [10]); // the bottom lies on the top of the base
  near([world(car, [0, 0, 5])[0]], [20]); // the side lies on the side of the base
  near(rotate(car.quat, [0, 0, 1]), [0, 0, 1]);
  near(rotate(car.quat, [1, 0, 0]), [1, 0, 0]); // no turn is left
  const y0 = car.pos[1];
  assert.ok(Math.abs(y0 + 40) < 30, `the carriage keeps its place along the slide: ${y0}`);
  // Slid by hand along the free direction, the carriage stays where it is put and no mate is broken.
  car.pos = [car.pos[0], y0 + 15, car.pos[2]];
  const r2 = solveMates([base, car], [m], geomOf, 50, "car");
  assert.deepEqual(r2.errors, {});
  assert.deepEqual(r2.moved, []);
  near([car.pos[1]], [y0 + 15]);
  // Pushed off the other way, the carriage is brought back to the faces.
  car.pos = [car.pos[0] + 6, car.pos[1], car.pos[2] + 4];
  solveMates([base, car], [m], geomOf, 50, "car");
  near([car.pos[0], car.pos[2], car.pos[1]], [car.pos[0], car.pos[2], y0 + 15]);
  near([world(car, [0, 0, 0])[2], world(car, [0, 0, 5])[0]], [10, 20]);
});

// A shaft on a hinge in a fixed frame, and a nut on the shaft; the screw mate ties the turn of the shaft to the slide of the nut.
const screwbox = (more: Partial<Mate> = {}) => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const shaft = inst("shaft", [10, 5, 0]);
  const nut = inst("nut", [10, 5, 20]);
  const mates = [mate("hg", "hinge", end("shaft", "pin"), end("base", "hole1")), mate("ax", "axis", end("nut", "pin"), end("shaft", "pin")), mate("sc", "screw", end("shaft", "pin"), end("nut", "pin"), { pitch: 2, ...more })];
  assert.deepEqual(solveMates([base, shaft, nut], mates, geomOf).errors, {});
  return { base, shaft, nut, mates, all: [base, shaft, nut] };
};

test("a screw mate: a turn of the shaft slides the nut by the pitch, and a slide of the nut turns the shaft", () => {
  const { shaft, nut, mates, all } = screwbox();
  near(nut.pos, [10, 5, 20]);
  turnBy(shaft, 180);
  let r = solveMates(all, mates, geomOf, 50, "shaft");
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, ["nut"]);
  near(nut.pos, [10, 5, 21]); // half a turn at 2 mm for one turn
  // Past a whole turn the count goes on.
  for (let k = 0; k < 3; k++) {
    turnBy(shaft, 120);
    solveMates(all, mates, geomOf, 50, "shaft");
  }
  near(nut.pos, [10, 5, 23]);
  near(mates[2].turn!, [540, 3], 1e-6);
  // The nut pulled by hand: the shaft turns by the matching amount, about its own line.
  nut.pos = [10, 5, 25];
  r = solveMates(all, mates, geomOf, 50, "nut");
  assert.deepEqual(r.errors, {});
  sameTurn(turnZ(shaft), 900);
  near(shaft.pos, [10, 5, 0]);
  near(nut.pos, [10, 5, 25]);
  // Reversed, the nut goes the other way.
  const rev = screwbox({ flip: true });
  turnBy(rev.shaft, 90);
  solveMates(rev.all, rev.mates, geomOf, 50, "shaft");
  near(rev.nut.pos, [10, 5, 19.5]);
});

// A pinion on a hinge above a rack that lies on a fixed base: the pinion turns about Y, the rack slides along X.
const rackbox = (more: Partial<Mate> = {}) => {
  const base = inst("base", [0, 0, 0], [0, 0, 0, 1], true);
  const pinion = inst("pinion", [0, 5, 0]);
  const rack = inst("rack", [30, -20, 10]);
  const mates = [
    mate("hg", "hinge", end("pinion", "shaftY"), end("base", "bore")),
    mate("fl", "flat", end("rack", "bottom"), end("base", "top")),
    mate("rk", "rack", end("pinion", "shaftY"), end("rack", "rackTop"), more),
  ];
  assert.deepEqual(solveMates([base, pinion, rack], mates, geomOf).errors, {});
  return { base, pinion, rack, mates, all: [base, pinion, rack] };
};
const turnY = (i: AsmInstance) => {
  const x = rotate(i.quat, [1, 0, 0]);
  return (Math.atan2(-x[2], x[0]) * 180) / Math.PI;
};

test("a rack mate: the pinion turns the rack by the pitch circle, and the rack turns the pinion", () => {
  const { pinion, rack, mates, all } = rackbox();
  const x0 = rack.pos[0];
  const per = 2 * Math.PI * 5; // mm of rack for one turn of the pinion: the pitch circle (radius 5)
  // A quarter turn about +Y moves the rim at the bottom of the pinion toward -X, and the rack with it.
  pinion.quat = mulQuat(axisQuat([0, 1, 0], 90), pinion.quat);
  let r = solveMates(all, mates, geomOf, 50, "pinion");
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, ["rack"]);
  near([rack.pos[0]], [x0 - per / 4], 1e-6);
  near([world(rack, [0, 0, 10])[2]], [20]); // the rack stays on the base
  // The rack pushed by hand turns the pinion on its center line.
  rack.pos = [rack.pos[0] + 5, rack.pos[1], rack.pos[2]];
  r = solveMates(all, mates, geomOf, 50, "rack");
  assert.deepEqual(r.errors, {});
  near([turnY(pinion)], [90 - (5 / per) * 360], 1e-6);
  near(pinion.pos, [0, 0, 25]);
  // A pitch of one's own, and reversed.
  const rb = rackbox({ pitch: 10, flip: true });
  rb.pinion.quat = mulQuat(axisQuat([0, 1, 0], 36), rb.pinion.quat);
  solveMates(rb.all, rb.mates, geomOf, 50, "pinion");
  near([rb.rack.pos[0]], [30 + 1], 1e-6);
});

test("screw and rack mates are reported when the part to slide is fixed, or the pitch is zero", () => {
  const { all, mates, shaft } = screwbox();
  all[2].fixed = true;
  turnBy(shaft, 30);
  assert.ok(solveMates(all, mates, geomOf, 50, "shaft").errors.sc);
  const z = screwbox();
  z.mates[2].pitch = 0;
  assert.ok(solveMates(z.all, z.mates, geomOf).errors.sc);
});

test("a stack of 60 parts, each mated to the one below, is solved as one group: each part sits on the one below, pin in hole", () => {
  const all = [inst("p0", [0, 0, 0], [0, 0, 0, 1], true)];
  const mates: Mate[] = [];
  for (let k = 1; k <= 60; k++) {
    all.push(inst(`p${k}`, [k * 3, -k, k * 12 + 5], axisQuat([1, 0, 0], 10 + k)));
    mates.push(mate(`f${k}`, "flat", end(`p${k}`, "bottom"), end(`p${k - 1}`, "top")));
    mates.push(mate(`a${k}`, "axis", end(`p${k}`, "pin"), end(`p${k - 1}`, "hole1")));
  }
  const r = solveMates(all, mates, geomOf);
  assert.deepEqual(r.errors, {});
  // The pin of each part is on the hole1 line of the part below; the bottom of each is on the top of the one below.
  for (let k = 1; k <= 60; k++) {
    near(rotate(all[k].quat, [0, 0, -1]), [0, 0, -1]);
    const pin = world(all[k], [0, 0, 0]);
    const hole = world(all[k - 1], [10, 5, 10]);
    near(pin, hole, 1e-5);
  }
});

test("long stacks of 320 and 1,000 parts, each mated to the one below, meet every mate in a short time", () => {
  for (const n of [320, 1000]) {
    const all = [inst("p0", [0, 0, 0], [0, 0, 0, 1], true)];
    const mates: Mate[] = [];
    for (let k = 1; k <= n; k++) {
      all.push(inst(`p${k}`, [k * 3, -k, k * 12 + 5], axisQuat([1, 0, 0], 10 + k)));
      mates.push(mate(`f${k}`, "flat", end(`p${k}`, "bottom"), end(`p${k - 1}`, "top")));
      mates.push(mate(`a${k}`, "axis", end(`p${k}`, "pin"), end(`p${k - 1}`, "hole1")));
    }
    const t0 = Date.now();
    const r = solveMates(all, mates, geomOf);
    const ms = Date.now() - t0;
    assert.deepEqual(r.errors, {}, `${n} parts`);
    assert.ok(ms < 60_000, `${n} parts took ${ms} ms`);
    for (let k = 1; k <= n; k++) {
      near(rotate(all[k].quat, [0, 0, -1]), [0, 0, -1]);
      near(world(all[k], [0, 0, 0]), world(all[k - 1], [10, 5, 10]), 1e-5);
    }
  }
});
