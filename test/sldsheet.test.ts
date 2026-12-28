// The reading of SolidWorks sheet metal (src/sldprt/sheet.ts) on synthetic data: the settings records, the bend radius
// of the folded solid, the chain of a base flange profile and the ways its width can extend from the sketch plane.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bendRadii, chainOf, planeShifts, sheetSettings } from "../src/sldprt/sheet.ts";
import type { SwFeature, SwSketch } from "../src/sldprt/tree.ts";

const feature = (cls: string, name: string, params: Record<string, number>): SwFeature => ({ record: { at: 0, end: 0, name, id: 1, cls }, span: [0, 0], params, sketches: [], refs: [] });

test("settings: radius and K-factor of the first record, thickness of the first record that has one", () => {
  const tree = [
    feature("moRefPlane_c", "Front Plane", {}),
    // The first record has no D7: its thickness is a bare number that the reader does not name.
    feature("moTemplateSheetMetal_c", "Sheet-Metal", { D1: 0.005, D2: 0.5, D3: 0, D6: 0.5 }),
    feature("moSMBaseFlange_c", "Base-Flange1", { D1: 0.005, D2: 0.25 }),
    feature("moSheetMetal_c", "Sheet-Metal1", { D1: 0.004, D2: 0.4, D3: 0, D7: 0.00125, D6: 0.5 }),
  ];
  const s = sheetSettings(tree)!;
  assert.ok(Math.abs(s.thickness - 1.25) < 1e-9);
  assert.ok(Math.abs(s.radius - 5) < 1e-9);
  assert.equal(s.kFactor, 0.5);
});

test("settings: none without a thickness, none without a settings record", () => {
  assert.equal(sheetSettings([feature("moTemplateSheetMetal_c", "Sheet-Metal", { D1: 0.005, D2: 0.5 })]), null);
  assert.equal(sheetSettings([feature("moCut_c", "Cut-Extrude1", { D1: 0.01 })]), null);
});

test("bend radius: a cylinder pair one thickness apart about one axis is a bend, holes are not", () => {
  const cyl = (p: [number, number, number], r: number) => ({ type: "CYLINDER", p, a: [0, 0, 1] as [number, number, number], r });
  const faces = [cyl([0, 0, 0], 5), cyl([0, 0, 0], 6.25), cyl([20, 0, 0], 1.5), cyl([100, 0, 0], 5), cyl([100, 0, 0], 6.25), { type: "PLANE" }];
  assert.deepEqual(bendRadii(faces, 1.25), [5]);
  // The outer cylinder of another axis is no pair.
  assert.deepEqual(bendRadii([cyl([0, 0, 0], 5), cyl([3, 0, 0], 6.25)], 1.25), []);
  assert.deepEqual(bendRadii([], 1.25), []);
});

const sketch = (points: [number, number][], segs: [number, number][]): SwSketch => ({ name: "Sketch1", id: 1, points, segments: segs.map(([a, b], i) => ({ kind: "line", id: i + 1, a, b, construction: false })), on: null });

test("profile chain: lines in order from one end, whatever the order of the records", () => {
  const sk = sketch([[0, 0], [0, 60], [150, 60], [150, 0]], [[2, 3], [0, 1], [1, 2]]);
  assert.deepEqual(chainOf(sk), { points: [0, 1, 2, 3], closed: false });
});

test("profile chain: a closed outline, and a sketch that is no chain", () => {
  assert.equal(chainOf(sketch([[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 1], [1, 2], [2, 3], [3, 0]]))?.closed, true);
  // Two separate lines.
  assert.equal(chainOf(sketch([[0, 0], [1, 0], [5, 5], [6, 5]], [[0, 1], [2, 3]])), null);
  // An arc.
  const arc = sketch([[0, 0], [1, 0], [0.5, 0]], [[0, 1]]);
  arc.segments.push({ kind: "arc", id: 9, a: 1, b: 0, c: 2, ccw: true, construction: false });
  assert.equal(chainOf(arc), null);
});

test("plane shifts: the three ways a width extends from the sketch plane, along the sketch normal", () => {
  const along = planeShifts(250, 1).map((x) => x.shift);
  assert.deepEqual(along, [0, -250, -125]);
  // When the profile normal of Mill is against the sketch normal, the shifts turn over.
  assert.deepEqual(planeShifts(250, -1).map((x) => x.shift), [0, 250, 125]);
});
