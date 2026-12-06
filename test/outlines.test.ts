// Flat outlines from DXF and SVG files: units, joining of loose lines and arcs, curves fitted with arcs, and a solid built from an import.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { importOutlines, outlineKind } from "../src/outlines.ts";
import { profileOutline } from "../src/model.ts";
import type { Feature, Profile, V2 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
/** The area inside a closed shape, from a fine outline. */
const area = (p: Profile): number => {
  const o = profileOutline(p, 720);
  let a = 0;
  for (let k = 0; k < o.length; k++) a += o[k][0] * o[(k + 1) % o.length][1] - o[(k + 1) % o.length][0] * o[k][1];
  return Math.abs(a) / 2;
};
const dxf = (entities: string, header = ""): string => `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
const line = (a: V2, b: V2) => `0\nLINE\n8\n0\n10\n${a[0]}\n20\n${a[1]}\n11\n${b[0]}\n21\n${b[1]}\n`;
/** The volume of the shapes extruded by t. */
const extruded = async (profiles: Profile[], t: number): Promise<number> => {
  const features = [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: t, op: "add" },
  ] as Feature[];
  const eng = new Engine();
  await eng.prepare(features);
  const r = eng.rebuild(features);
  assert.deepEqual(r.errors, {});
  return r.volume;
};

test("DXF: four loose lines in any order and direction join into one closed outline; a circle inside is a hole", async () => {
  const text = dxf(line([40, 0], [40, 30]) + line([0, 0], [40, 0]) + line([0, 30], [0, 0]) + line([0, 30], [40, 30]) + "0\nCIRCLE\n8\n0\n10\n20\n20\n15\n40\n5\n" + "0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n3\n1\nPLATE\n");
  const r = importOutlines("dxf", text);
  assert.equal(r.closed, 2);
  assert.equal(r.open, 0);
  assert.deepEqual(r.profiles.map((p) => p.type).sort(), ["circle", "poly"]);
  assert.deepEqual(r.skipped, { TEXT: 1 });
  assert.match(r.units, /mm/);
  near(area(r.profiles.find((p) => p.type === "poly")!), 1200);
  near(await extruded(r.profiles, 4), (1200 - Math.PI * 25) * 4);
});

test("DXF: inches are turned into millimeters, and a polyline keeps its arcs", () => {
  // A 2 x 1 inch slot: two lines and two half circles, as one closed polyline with bulges.
  const slot = "0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n0\n20\n0\n10\n2\n20\n0\n42\n1\n10\n2\n20\n1\n10\n0\n20\n1\n42\n1\n";
  const r = importOutlines("dxf", dxf(slot, "9\n$INSUNITS\n70\n1\n"));
  assert.equal(r.units, "in");
  assert.equal(r.closed, 1);
  const p = r.profiles[0];
  assert.equal(p.type, "poly");
  near(area(p), (2 * 1 + Math.PI * 0.25) * 25.4 * 25.4, 1e-4);
  if (p.type === "poly") assert.deepEqual(p.bulge!.map((b) => +b.toFixed(9)), [0, 1, 0, 1]);
});

test("DXF: an arc joins lines into a closed D shape; a chain left open comes in as free lines", () => {
  const d = line([0, -10], [0, 10]) + "0\nARC\n8\n0\n10\n0\n20\n0\n40\n10\n50\n270\n51\n90\n";
  const open = line([50, 0], [60, 0]) + line([60, 0], [60, 10]);
  const r = importOutlines("dxf", dxf(d + open));
  assert.equal(r.closed, 1);
  assert.equal(r.open, 1);
  near(area(r.profiles.find((p) => p.type === "poly")!), (Math.PI * 100) / 2, 1e-4); // the area helper walks a many-sided outline
  const path = r.profiles.find((p) => p.type === "path")!;
  assert.equal(path.type === "path" && path.segs.length, 2);
  assert.equal(path.type === "path" && path.pts.length, 3);
});

test("DXF: an ellipse and a spline are fitted with arcs to a few microns; a block placed twice comes in twice", () => {
  // An ellipse of half axes 30 and 10.
  const r = importOutlines("dxf", dxf("0\nELLIPSE\n8\n0\n10\n0\n20\n0\n11\n30\n21\n0\n40\n0.3333333333333333\n41\n0\n42\n6.283185307179586\n"));
  assert.equal(r.closed, 1);
  near(area(r.profiles[0]), Math.PI * 30 * 10, 2e-4);
  const p = r.profiles[0];
  assert.ok(p.type === "poly" && p.pts.length >= 8 && p.pts.length <= 80, `arcs used: ${p.type === "poly" && p.pts.length}`);
  // Every vertex lies on the ellipse.
  if (p.type === "poly") for (const [x, y] of p.pts) near((x / 30) ** 2 + (y / 10) ** 2, 1, 1e-6);
  // A closed quadratic spline: a rounded square through eight control points (uniform, wrapped).
  const ctrl: V2[] = [[10, 0], [10, 10], [0, 10], [-10, 10], [-10, 0], [-10, -10], [0, -10], [10, -10], [10, 0], [10, 10]];
  const knots = Array.from({ length: ctrl.length + 3 }, (_q, k) => k);
  const spline = `0\nSPLINE\n8\n0\n70\n0\n71\n2\n72\n${knots.length}\n73\n${ctrl.length}\n${knots.map((k) => `40\n${k}\n`).join("")}${ctrl.map((c) => `10\n${c[0]}\n20\n${c[1]}\n`).join("")}`;
  const s = importOutlines("dxf", dxf(spline));
  assert.equal(s.closed, 1, JSON.stringify({ open: s.open, n: s.profiles.length }));
  assert.ok(area(s.profiles[0]) > 300 && area(s.profiles[0]) < 400);
  // A block with a square, placed at two places, one turned by 45 degrees and doubled in size.
  const block = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nSQ\n10\n0\n20\n0\n${line([0, 0], [5, 0])}${line([5, 0], [5, 5])}${line([5, 5], [0, 5])}${line([0, 5], [0, 0])}0\nENDBLK\n0\nENDSEC\n`;
  const b = importOutlines("dxf", block + `0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nSQ\n10\n100\n20\n0\n0\nINSERT\n2\nSQ\n10\n200\n20\n0\n41\n2\n42\n2\n50\n45\n0\nENDSEC\n0\nEOF\n`);
  assert.equal(b.closed, 2);
  assert.deepEqual(b.profiles.map((q) => Math.round(area(q))).sort((x, y) => x - y), [25, 100]);
});

test("SVG: millimeters from the size of the page, y turned upward, and the basic shapes", async () => {
  const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100">
    <!-- a plate with a round hole and a rounded window -->
    <rect x="20" y="10" width="160" height="80"/>
    <circle cx="60" cy="30" r="10"/>
    <rect x="100" y="40" width="60" height="30" rx="6"/>
    <text x="0" y="0">label</text>
    <defs><rect x="0" y="0" width="5" height="5"/></defs>
  </svg>`;
  const r = importOutlines("svg", svg);
  assert.equal(r.units, "mm");
  assert.equal(r.closed, 3);
  assert.equal(r.open, 0);
  assert.deepEqual(r.skipped, { text: 1 });
  // One unit of the file is half a millimeter.
  const plate = r.profiles.find((p) => p.type === "poly" && p.pts.length === 4)!;
  near(area(plate), 80 * 40);
  const hole = r.profiles.find((p) => p.type === "circle")!;
  // The circle is 30 units from the top of a page 100 units high: 35 mm up from the bottom.
  assert.ok(hole.type === "circle" && Math.abs(hole.x - 30) < 1e-9 && Math.abs(hole.y - 35) < 1e-9 && Math.abs(hole.r - 5) < 1e-9);
  const window = r.profiles.find((p) => p.type === "poly" && p.pts.length === 8)!;
  near(area(window), 30 * 15 - (4 - Math.PI) * 9, 1e-6);
  near(await extruded(r.profiles, 2), (3200 - Math.PI * 25 - (450 - (4 - Math.PI) * 9)) * 2, 1e-5);
});

test("SVG: a path with curves, arcs and a transform; pixels when the page names no unit", () => {
  // A circle of radius 48 px drawn with two arcs, moved by a transform: 48 px is half an inch.
  const r = importOutlines("svg", `<svg xmlns="http://www.w3.org/2000/svg"><g transform="translate(100 100)"><path d="M48 0A48 48 0 1 1-48 0a48 48 0 1 1 96 0z"/></g></svg>`);
  assert.match(r.units, /px/);
  assert.equal(r.closed, 1);
  near(area(r.profiles[0]), Math.PI * 12.7 * 12.7, 1e-4);
  // A circle from four Bezier curves (the usual drawing-program circle), scaled unevenly into an ellipse.
  const k = 0.5522847498;
  const bez = `M10 0C10 ${10 * k} ${10 * k} 10 0 10S-10 ${10 * k} -10 0S${-10 * k} -10 0 -10S10 ${-10 * k} 10 0Z`;
  const e = importOutlines("svg", `<svg xmlns="http://www.w3.org/2000/svg" width="10in" height="10in" viewBox="0 0 10 10"><path transform="scale(2 1)" d="${bez}"/></svg>`);
  assert.equal(e.units, "in");
  assert.equal(e.closed, 1);
  near(area(e.profiles[0]), Math.PI * 20 * 10 * 25.4 * 25.4, 1e-3);
  // Polygon, polyline and line: a triangle, and two loose strokes that meet.
  const p = importOutlines("svg", `<svg xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 96,0 0,96"/><polyline points="200,0 300,0 300,50"/><line x1="300" y1="50" x2="350" y2="50"/></svg>`);
  assert.equal(p.closed, 1);
  assert.equal(p.open, 1);
  near(area(p.profiles.find((q) => q.type === "poly")!), (25.4 * 25.4) / 2);
  const path = p.profiles.find((q) => q.type === "path")!;
  assert.equal(path.type === "path" && path.segs.length, 3);
});

test("the kind of a drawing file is told by its name or by its first lines", () => {
  assert.equal(outlineKind("plate.DXF", ""), "dxf");
  assert.equal(outlineKind("logo.svg", ""), "svg");
  assert.equal(outlineKind("drawing", "  0\nSECTION\n  2\nHEADER\n"), "dxf");
  assert.equal(outlineKind("drawing", `<?xml version="1.0"?>\n<svg width="5">`), "svg");
  assert.equal(outlineKind("part.step", "ISO-10303-21;"), null);
});
