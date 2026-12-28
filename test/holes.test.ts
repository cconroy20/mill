// Hole tool checks: volumes against closed-form values, standards tables, callouts. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { FaceSig, Feature, HoleFeature, HoleKind, V2 } from "../src/model.ts";
import { defaultHole, drillPointLength, HOLE_STANDARDS, holeCallout, holeNotes, holeVolume, INSERT_SOURCE, INSERTS, insertOf, sizeOf, THREAD_NAMES, threadSpec } from "../src/holes.ts";
import { layoutSheet } from "../src/drawing.ts";
import { COUNTERBORE, COUNTERSINK, DEPTH } from "../src/symbols.ts";
import { projectViews } from "../src/drawing.ts";

before(async () => {
  await initKernel();
});

const close = (a: number, e: number, rel = 1e-6, label = "") =>
  assert.ok(Math.abs(a - e) / Math.max(1, Math.abs(e)) < rel, `${label} expected ${e}, got ${a}`);

/** 60 x 40 x 20 block, bottom at z = 0, center at the origin: volume 48000. */
const BLOCK_V = 60 * 40 * 20;
const block = (): Feature[] => [
  { id: "s1", type: "sketch", name: "s1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", type: "extrude", name: "e1", sketch: "s1", distance: 20, op: "add" },
];
const TOP: FaceSig = { c: [0, 0, 20], n: [0, 0, 1] };
const BOTTOM: FaceSig = { c: [0, 0, 0], n: [0, 0, -1] };
const RIGHT: FaceSig = { c: [30, 0, 10], n: [1, 0, 0] };

function hole(face: FaceSig, positions: V2[], over: Partial<HoleFeature> = {}, kind: HoleKind = "simple", std = "iso", size = "M4", fit: any = "normal"): HoleFeature {
  return { id: "h1", type: "hole", name: "Hole 1", face, positions, ...defaultHole(kind, std, size, fit), ...over } as HoleFeature;
}

function healthy(r: BuildResult, label: string): void {
  assert.deepEqual(r.errors, {}, `${label} errors`);
  assert.ok(r.valid, `${label} invalid solid`);
  const m = checkMesh(r.mesh!);
  assert.equal(m.openEdges, 0, `${label} mesh not watertight`);
  assert.equal(m.inconsistentEdges, 0, `${label} winding`);
  close(m.volume, r.volume, 5e-3, `${label} mesh volume`);
}

function run(h: HoleFeature, label: string): number {
  const eng = new Engine();
  const r = eng.rebuild([...block(), h]);
  healthy(r, label);
  eng.dispose();
  return r.volume;
}

const P3: V2[] = [[-20, 10], [0, -8], [22, 5]];

test("simple through holes at several positions", () => {
  const h = hole(TOP, P3, { diameter: 5, throughAll: true });
  close(run(h, "simple through"), BLOCK_V - 3 * Math.PI * 2.5 * 2.5 * 20, 1e-9);
});

test("simple blind holes carry a 118 degree drill point", () => {
  const h = hole(TOP, P3, { diameter: 6, throughAll: false, depth: 9 });
  const each = Math.PI * 9 * 9 + (Math.PI * 9 * drillPointLength(3)) / 3;
  close(drillPointLength(3), 3 / Math.tan((59 * Math.PI) / 180), 1e-12);
  close(run(h, "simple blind"), BLOCK_V - 3 * each, 1e-7);
  close(holeVolume(h, 99), each, 1e-12, "holeVolume");
});

test("counterbore, through and blind", () => {
  const through = hole(TOP, [[-15, 0], [15, 0]], { diameter: 4.5, cboreDia: 8, cboreDepth: 4, throughAll: true }, "counterbore");
  close(run(through, "cbore through"), BLOCK_V - 2 * (Math.PI * 2.25 * 2.25 * 20 + Math.PI * (16 - 2.25 * 2.25) * 4), 1e-9);
  const blind = hole(TOP, [[0, 0]], { diameter: 4.5, cboreDia: 8, cboreDepth: 4, throughAll: false, depth: 10 }, "counterbore");
  const v = Math.PI * 2.25 * 2.25 * 10 + (Math.PI * 2.25 * 2.25 * drillPointLength(2.25)) / 3 + Math.PI * (16 - 2.25 * 2.25) * 4;
  close(run(blind, "cbore blind"), BLOCK_V - v, 1e-7);
});

test("countersink, through and blind", () => {
  const r = 2.25;
  const R = 5;
  const h90 = (R - r) / Math.tan(Math.PI / 4);
  const cone = (Math.PI * h90 * (R * R + R * r + r * r)) / 3;
  const through = hole(TOP, P3, { diameter: 4.5, cskDia: 10, cskAngle: 90, throughAll: true }, "countersink");
  close(run(through, "csk through"), BLOCK_V - 3 * (Math.PI * r * r * (20 - h90) + cone), 1e-9);
  const blind = hole(TOP, [[0, 0]], { diameter: 4.5, cskDia: 10, cskAngle: 82, throughAll: false, depth: 12 }, "countersink");
  const h82 = (R - r) / Math.tan((41 * Math.PI) / 180);
  const cone82 = (Math.PI * h82 * (R * R + R * r + r * r)) / 3;
  const v = Math.PI * r * r * (12 - h82) + cone82 + (Math.PI * r * r * drillPointLength(r)) / 3;
  close(run(blind, "csk blind"), BLOCK_V - v, 1e-7);
});

test("slots: straight slots with round ends, plain, countersunk and blind, at an angle", () => {
  const r = 2.5;
  const L = 20;
  // Through a block 20 thick: the stadium of two half circles and a rectangle.
  const plain = hole(TOP, [[3, -2]], { diameter: 5, throughAll: true, slotLength: L, slotAngle: 30 });
  close(run(plain, "slot through"), BLOCK_V - 20 * (Math.PI * r * r + 2 * r * L), 1e-9);
  close(holeVolume(plain, 20), 20 * (Math.PI * r * r + 2 * r * L), 1e-12);
  // A flat bottom: a blind slot is no drill point and a stadium prism.
  const blind = hole(TOP, [[3, -2]], { diameter: 5, throughAll: false, depth: 8, slotLength: L });
  close(run(blind, "slot blind"), BLOCK_V - 8 * (Math.PI * r * r + 2 * r * L), 1e-9);
  // A 90 degree countersink, 10 wide: the cone at each end meets the chamfer planes along the sides.
  const R = 5;
  const w = R - r;
  const cone = (Math.PI * w * (R * R + R * r + r * r)) / 3 - Math.PI * r * r * w;
  const csk = hole(TOP, [[3, -2]], { diameter: 5, throughAll: true, cskDia: 10, cskAngle: 90, slotLength: L, slotAngle: 90 }, "countersink");
  const removed = 20 * (Math.PI * r * r + 2 * r * L) + cone + L * w * w;
  close(run(csk, "slot csk"), BLOCK_V - removed, 1e-9);
  close(holeVolume(csk, 20), removed, 1e-12);
  assert.deepEqual(holeCallout(plain), ["5 X 25 SLOT THRU"]);
});

test("tapped holes are cut at the tap-drill diameter and carry the thread", () => {
  const h = hole(TOP, [[-10, 0], [10, 0]], {}, "tapped", "iso", "M6");
  assert.equal(h.diameter, 5);
  assert.equal(h.thread, "M6x1");
  const each = Math.PI * 2.5 * 2.5 * h.depth + (Math.PI * 2.5 * 2.5 * drillPointLength(2.5)) / 3;
  close(run(h, "tapped"), BLOCK_V - 2 * each, 1e-7);
  assert.deepEqual(holeCallout(h), [`M6X1 ${DEPTH} 12`, `Ø5 ${DEPTH} 15`]);
  assert.deepEqual(holeCallout({ ...h, throughAll: true }), ["M6X1 THRU"]);
});

test("inch tap drills: 7/8 in for 1-8 UNC and 59/64 in for 1-12 UNF (Machinery's Handbook)", () => {
  close(sizeOf("inch", "1-8").tapDrill, 0.875 * 25.4, 1e-4);
  close(sizeOf("inch", "1-12").tapDrill, (59 / 64) * 25.4, 1e-4);
  close(sizeOf("inch", "1/4-20").tapDrill, 0.201 * 25.4, 1e-4);
});

test("a hole for a heat-set insert takes its size from the insert chart and has a flat bottom", () => {
  const h = hole(TOP, [[-10, 0], [10, 0]], {}, "insert", "iso", "M3");
  // M3: a 4.0 mm hole; inserts are 4 to 6 mm long, and the hole starts as deep as the longest.
  assert.equal(h.diameter, 4);
  assert.equal(h.depth, 6);
  assert.equal(h.throughAll, false);
  assert.deepEqual(insertOf("iso", "M3"), { id: "M3", label: "M3", nominal: 3, hole: 4, od: 4.6, length: [4, 6], boss: 6.5 });
  // Printed, not drilled: no drill point.
  close(run(h, "insert"), BLOCK_V - 2 * Math.PI * 4 * 6, 1e-7);
  close(holeVolume(h, 20), Math.PI * 4 * 6);
  assert.deepEqual(holeCallout(h), [`Ø4 ${DEPTH} 6`, "FOR M3 HEAT-SET INSERT"]);
  // The whole metric column of the chart, and one inch row turned into millimeters.
  assert.deepEqual(INSERTS.iso.map((z) => [z.label, z.hole]), [["M2", 3.2], ["M2.5", 3.7], ["M3", 4], ["M4", 5.3], ["M5", 6.4], ["M6", 7.6], ["M8", 10.2]]);
  close(insertOf("inch", "4-40").hole, 0.129 * 25.4, 1e-4);
  assert.match(INSERT_SOURCE, /Albany County Fasteners/);
});

test("holes on the bottom face and on a side face run into the part", () => {
  const bottom = hole(BOTTOM, [[0, 0]], { diameter: 8, throughAll: false, depth: 6 });
  close(run(bottom, "bottom"), BLOCK_V - (Math.PI * 16 * 6 + (Math.PI * 16 * drillPointLength(4)) / 3), 1e-7);
  const side = hole(RIGHT, [[-10, 5], [10, 5]], { diameter: 6, throughAll: true });
  // The side face is 40 deep: 60 wide through the x direction.
  close(run(side, "side"), BLOCK_V - 2 * Math.PI * 9 * 60, 1e-9);
});

test("a position moves with the face frame", () => {
  const eng = new Engine();
  const h = hole(TOP, [[10, -7]], { diameter: 4, throughAll: true });
  const r = eng.rebuild([...block(), h]);
  const cyl = r.faces.find((f) => f.type === "CYLINDRE")!;
  assert.ok(Math.abs(cyl.c[0] - 10) < 1e-6 && Math.abs(cyl.c[1] + 7) < 1e-6, `bore center ${cyl.c}`);
  eng.dispose();
});

test("standard sizes fill in the numbers, with their sources", () => {
  const iso = sizeOf("iso", "M6");
  assert.deepEqual(iso.clearance, { close: 6.4, normal: 6.6, loose: 7 });
  assert.equal(iso.cboreDia, 11);
  assert.equal(iso.tapDrill, 5);
  const inch = sizeOf("inch", "1/4-20");
  assert.equal(inch.clearance.close, 6.7462); // 0.2656 in
  assert.equal(inch.cboreDia, 11.1125); // 7/16 in
  assert.equal(inch.tapDrill, 5.1054); // #7, 0.201 in
  assert.equal(inch.clearance.loose, undefined);
  // The fine thread of the same size: the same clearance and counterbore, its own tap drill (#21, 0.159 in).
  const fine = sizeOf("inch", "10-32");
  assert.equal(fine.label, "#10-32");
  assert.equal(fine.thread, "#10-32 UNF");
  assert.equal(fine.tapDrill, 4.0386);
  assert.deepEqual(fine.clearance, sizeOf("inch", "10-24").clearance);
  assert.equal(sizeOf("inch", "0-80").thread, "#0-80 UNF");
  assert.equal(sizeOf("inch", "1-12").cboreDia, 41.275); // 1 5/8 in
  assert.ok(THREAD_NAMES.includes("#10-32 UNF") && THREAD_NAMES.includes("1/4-20 UNC"));
  const spec = threadSpec("#10-32 UNF")!;
  assert.equal(spec.major, 4.826);
  assert.equal(spec.pitch, 25.4 / 32);
  assert.equal(threadSpec("1-8 UNC")!.major, 25.4);
  for (const std of HOLE_STANDARDS) {
    for (const k of ["clearance", "counterbore", "countersink", "tap"] as const) assert.ok(std.source[k].length > 40, `${std.id} ${k} source`);
    for (const z of std.sizes) {
      assert.ok(z.tapDrill < z.nominal && z.tapDrill > 0.6 * z.nominal, `${z.id} tap drill`);
      for (const fit of std.fits) assert.ok(z.clearance[fit]! > z.nominal, `${z.id} ${fit} clears the screw`);
      assert.ok(z.cboreDia > z.clearance.normal!, `${z.id} counterbore wider than hole`);
      assert.ok(z.cskDia > z.clearance.normal!, `${z.id} countersink wider than hole`);
    }
  }
  const m3 = hole(TOP, [[0, 0]], {}, "counterbore", "iso", "M3", "close");
  assert.equal(m3.diameter, 3.2);
  assert.equal(m3.cboreDepth, 3);
});

test("bad numbers are reported, not built", () => {
  const eng = new Engine();
  let r = eng.rebuild([...block(), hole(TOP, [[0, 0]], { cboreDia: 3, diameter: 4.5 }, "counterbore")]);
  assert.match(r.errors.h1, /counterbore must be wider/);
  r = eng.rebuild([...block(), hole(TOP, [[0, 0]], { cskAngle: 0 }, "countersink")]);
  assert.match(r.errors.h1, /angle/);
  r = eng.rebuild([...block(), hole({ c: [0, 0, 5], n: [0.6, 0, 0.8] }, [[0, 0]])]);
  assert.match(r.errors.h1, /face/);
  r = eng.rebuild([...block(), hole(TOP, [])]);
  assert.deepEqual(r.errors, {});
  close(r.volume, BLOCK_V);
  eng.dispose();
});

test("a pattern repeats a hole feature", () => {
  const eng = new Engine();
  const h = hole(TOP, [[-25, 0]], { diameter: 4, throughAll: true });
  const r = eng.rebuild([...block(), h, { id: "p1", type: "pattern", name: "p", source: "h1", kind: "linear", axis: "x", count: 4, spacing: 15 }]);
  healthy(r, "pattern");
  close(r.volume, BLOCK_V - 4 * Math.PI * 4 * 20, 1e-9);
  eng.dispose();
});

test("callouts are in standard form", () => {
  const simple = hole(TOP, [[0, 0]], { diameter: 3.4, throughAll: true });
  assert.deepEqual(holeCallout(simple), ["Ø3.4 THRU"]);
  assert.deepEqual(holeCallout({ ...simple, throughAll: false, depth: 8 }), [`Ø3.4 ${DEPTH} 8`]);
  const cb = hole(TOP, [[0, 0]], {}, "counterbore", "iso", "M4");
  assert.deepEqual(holeCallout(cb), ["Ø4.5 THRU", `${COUNTERBORE} Ø8 ${DEPTH} 4`]);
  const cs = hole(TOP, [[0, 0]], {}, "countersink", "iso", "M4");
  assert.deepEqual(holeCallout(cs), ["Ø4.5 THRU", `${COUNTERSINK} Ø8.96 X 90°`]);
  const notes = holeNotes([simple, { ...cb, id: "h2", suppressed: true }, { ...cs, id: "h3", positions: [] }]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].dia, 3.4);
});

test("the drawing sheet uses the hole callouts and keeps plain circle callouts otherwise", () => {
  const eng = new Engine();
  const cb = hole(TOP, [[-20, -10], [20, -10], [-20, 10], [20, 10]], {}, "counterbore", "iso", "M4");
  const r = eng.rebuild([...block(), cb]);
  assert.deepEqual(r.errors, {});
  const views = projectViews(eng.body);
  const texts = (meta: any) => layoutSheet(views, meta).prims.filter((p: any) => p.t === "text").map((p: any) => p.s as string);
  const plain = texts({ name: "p" });
  assert.ok(plain.includes("4X Ø4.5") && plain.includes("4X Ø8.0"), `plain callouts: ${plain.join(" | ")}`);
  const withHoles = texts({ name: "p", holes: holeNotes([cb]) });
  assert.ok(withHoles.includes("4X Ø4.5 THRU"), withHoles.join(" | "));
  // The counterbore and depth symbols are drawn as lines, so the second line reaches the sheet as runs of text.
  assert.ok(withHoles.includes("Ø8.0") && withHoles.includes("4.0"), withHoles.join(" | "));
  assert.ok(!withHoles.includes("4X Ø8.0"), "the counterbore circle has no callout of its own");
  eng.dispose();
});
