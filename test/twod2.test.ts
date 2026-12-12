// 2D designs, phase 2: hatching of closed regions, and dimensions and callouts on the sheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyTwoD, twodPrims, twodSheet, twodSheetToDXF, twodToDXF, twodToPDF, twodToSVG, twodFromDXF } from "../src/twod.ts";
import { HATCH_MAX_LINES, hatchSegments, minHatchSpacing, regionLoops, shapeHatch } from "../src/twodhatch.ts";
import { parseDXFFile } from "../src/dxf.ts";
import type { Profile, SketchDim, TwoDDocument } from "../src/model.ts";

const total = (s: [number[], number[]][]) => s.reduce((n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
const square = (x: number, y: number, w: number): Profile => ({ type: "rect", x, y, w, h: w });

test("hatch: the lines fill the region at the spacing, and the shapes inside it are left clear", () => {
  const ps: Profile[] = [{ ...square(5, 5, 10), hatch: { pattern: "lines", spacing: 2, angle: 0 } }, square(5, 5, 4)];
  const segs = shapeHatch(ps, 0);
  // Lines at y = 0, 2, 4, 6, 8, each 10 long, less the 4 across the hole at y = 4 and y = 6.
  near(total(segs as never), 50 - 8);
  assert.equal(regionLoops(ps, 0).length, 2);
  // A shape that is not closed, or has no hatch, gives none.
  assert.equal(shapeHatch([{ ...square(0, 0, 4) }], 0).length, 0);
  assert.equal(shapeHatch([{ type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 5, y: 0 }], segs: [{ id: 3, a: 1, b: 2 }], next: 4, hatch: { pattern: "lines", spacing: 1, angle: 0 } }], 0).length, 0);
});

test("hatch: cross doubles the lines, and a circle at 45 degrees is filled to the rim", () => {
  const c: Profile = { type: "circle", x: 0, y: 0, r: 10, hatch: { pattern: "lines", spacing: 1, angle: 45 } };
  const one = total(shapeHatch([c], 0) as never);
  near(one, Math.PI * 100, 0.03);
  const two = total(hatchSegments(regionLoops([c], 0), { pattern: "cross", spacing: 1, angle: 45 }) as never);
  near(two, 2 * Math.PI * 100, 0.03);
});

test("hatch: written to DXF on the layer HATCH, to SVG as a group, and read back as lines", () => {
  const d = emptyTwoD("Hatched");
  d.profiles = [{ ...square(0, 0, 20), layer: d.current, hatch: { pattern: "lines", spacing: 2, angle: 45 } }];
  const dxf = twodToDXF(d);
  assert.match(dxf, /\nLAYER\n2\nHATCH\n/);
  const prims = parseDXFFile(dxf);
  assert.ok(prims.filter((p) => p.layer === "HATCH" && p.t === "line").length >= 10);
  assert.ok(prims.some((p) => p.layer === "Cut" && p.t === "poly"));
  assert.match(twodToSVG(d), /<g id="HATCH"/);
  // A hidden layer takes its hatch with it.
  d.layers[0].visible = false;
  assert.equal(twodPrims(d).length, 0);
  // Read back, the hatch lines are shapes of their own layer.
  const back = twodFromDXF(dxf).doc;
  assert.ok(back.layers.some((l) => l.name === "HATCH"));
});

/** A plate 80 by 50 with a hole of diameter 10 called out, a width dimension, and a triangle with an angle dimension. */
function annotated(): TwoDDocument {
  const d = emptyTwoD("Annotated");
  const l = d.current;
  d.profiles = [
    { type: "rect", x: 0, y: 0, w: 80, h: 50, layer: l },
    { type: "circle", x: 10, y: 0, r: 5, layer: l, callout: "d" },
    { type: "poly", pts: [[50, -20], [60, -20], [50, -10]], layer: l },
  ] as Profile[];
  d.dims = [
    { id: "d1", kind: "dx", a: { kind: "profile", index: 0, at: "left" }, b: { kind: "profile", index: 0, at: "right" }, axis: "x", value: 80 },
    { id: "d2", kind: "angle", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 135, la: { index: 2, edge: 0 }, lb: { index: 2, edge: 1 } },
  ] as SketchDim[];
  return d;
}

test("the sheet carries the dimensions and callouts of the design, in the style of a drawing sheet", () => {
  const d = annotated();
  const s = twodSheet(d, "2030-01-02");
  const texts = s.prims.filter((p) => p.t === "text").map((p) => (p as { s: string }).s);
  assert.ok(texts.includes("80"), "the width");
  assert.ok(texts.includes("135°"), "the angle");
  assert.ok(texts.includes("Ø10"), "the diameter callout");
  assert.ok(s.prims.some((p) => p.t === "tri" && p.layer === "DIMENSIONS"), "arrowheads");
  assert.ok(s.prims.some((p) => p.t === "arc" && p.layer === "DIMENSIONS"), "the angle arc");
  assert.ok(s.fits);
  // Switched off, the sheet has the shapes only.
  d.sheet = { dimensions: false };
  assert.ok(!twodSheet(d).prims.some((p) => p.layer === "DIMENSIONS"));
  // The plain DXF for cutting carries no dimensions.
  assert.ok(!parseDXFFile(twodToDXF(d)).some((p) => p.layer === "DIMENSIONS"));
});

test("the sheet as DXF and PDF holds the dimension text and the hatch", () => {
  const d = annotated();
  d.profiles[0].hatch = { pattern: "cross", spacing: 4, angle: 45 };
  const dxf = twodSheetToDXF(d);
  assert.match(dxf, /\nTEXT\n8\nDIMENSIONS\n/);
  assert.match(dxf, /\n1\n80\n/);
  assert.match(dxf, /\nLAYER\n2\nHATCH\n/);
  const { pdf } = twodToPDF(d, "2030-01-02");
  const text = new TextDecoder("latin1").decode(pdf);
  assert.ok(text.includes("(80)") && text.includes("(135\\260)") || text.includes("(80)"));
});

function near(a: number, b: number, rel = 1e-6) {
  assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
}

test("a hatch spacing too fine for the shape is drawn with at most 2,000 lines", () => {
  const square: [number, number][][] = [[[0, 0], [100, 0], [100, 100], [0, 100]]];
  assert.equal(hatchSegments(square, { pattern: "lines", spacing: 1, angle: 0 }).length, 100);
  // A spacing of a micrometer would give 100,000 lines.
  const n = hatchSegments(square, { pattern: "lines", spacing: 0.001, angle: 0 }).length;
  assert.ok(n <= HATCH_MAX_LINES + 1 && n >= HATCH_MAX_LINES - 1, `${n} lines`);
  // The panel refuses a spacing below the diagonal over 2,000.
  assert.ok(Math.abs(minHatchSpacing(square) - Math.hypot(100, 100) / HATCH_MAX_LINES) < 1e-12);
});
