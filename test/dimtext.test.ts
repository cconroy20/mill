import test from "node:test";
import assert from "node:assert/strict";
import { anchorText, dimText, kindLabel, lineText, shapeName, sizeText } from "../src/dimtext.ts";
import type { Profile, SketchDim } from "../src/model.ts";

const profs: Profile[] = [
  { type: "rect", x: 0, y: 0, w: 10, h: 5 },
  { type: "circle", x: 3, y: 3, r: 1 },
  { type: "circle", x: 6, y: 3, r: 1 },
  { type: "slot", x1: 0, y1: 0, x2: 4, y2: 0, r: 1 },
  { type: "poly", pts: [[0, 0], [1, 0], [1, 1]] },
  { type: "rect", x: 0, y: 0, w: 2, h: 2 },
];
const O = { kind: "origin" } as const;
const at = (index: number, a: string) => ({ kind: "profile", index, at: a }) as any;
const dim = (p: Partial<SketchDim>): SketchDim => ({ id: "d", a: O, b: O, axis: "x", value: 0, ...p });

test("shape names are numbered per type", () => {
  assert.equal(shapeName(profs, 0), "Rectangle 1");
  assert.equal(shapeName(profs, 2), "Circle 2");
  assert.equal(shapeName(profs, 3), "Slot 1");
  assert.equal(shapeName(profs, 4), "Polygon 1");
  assert.equal(shapeName(profs, 5), "Rectangle 2");
  assert.equal(shapeName(profs, 9), "Missing shape");
});

test("anchors in plain words", () => {
  assert.equal(anchorText(profs, O), "origin");
  assert.equal(anchorText(profs, at(0, "c0")), "Rectangle 1 lower left corner");
  assert.equal(anchorText(profs, at(0, "c2")), "Rectangle 1 upper right corner");
  assert.equal(anchorText(profs, at(0, "right")), "Rectangle 1 right edge");
  assert.equal(anchorText(profs, at(0, "e2")), "Rectangle 1 top edge middle");
  assert.equal(anchorText(profs, at(2, "center")), "Circle 2 center");
  assert.equal(anchorText(profs, at(3, "p1")), "Slot 1 first center");
  assert.equal(anchorText(profs, at(3, "p2")), "Slot 1 second center");
  assert.equal(anchorText(profs, at(4, "v2")), "Polygon 1 vertex 3");
  assert.equal(anchorText(profs, at(4, "m0")), "Polygon 1 edge 1 middle");
});

test("lines and sizes", () => {
  assert.equal(lineText(profs, { index: 0, edge: 1 }), "Rectangle 1 right edge");
  assert.equal(lineText(profs, { index: 4, edge: 1 }), "Polygon 1 edge 2");
  assert.equal(lineText(profs, { index: 3, edge: 0 }), "Slot 1 axis");
  assert.equal(sizeText(profs, { index: 1, prop: "r" }), "Circle 1 radius");
  assert.equal(sizeText(profs, { index: 0, prop: "w" }), "Rectangle 1 width");
  assert.equal(sizeText(profs, { index: 3, prop: "len" }), "Slot 1 length");
});

test("dimensions and constraints", () => {
  assert.equal(dimText(profs, dim({ a: at(2, "center"), b: at(0, "right") })), "Circle 2 center to Rectangle 1 right edge");
  assert.equal(dimText(profs, dim({ a: O, b: at(1, "center"), axis: "y" })), "origin to Circle 1 center");
  assert.equal(dimText(profs, dim({ kind: "pline", b: at(1, "center"), la: { index: 0, edge: 0 } })), "Circle 1 center to Rectangle 1 bottom edge");
  assert.equal(dimText(profs, dim({ kind: "angle", la: { index: 4, edge: 1 } })), "Polygon 1 edge 2 from the x axis");
  assert.equal(dimText(profs, dim({ kind: "angle", la: { index: 0, edge: 0 }, lb: { index: 0, edge: 1 } })), "Rectangle 1 bottom edge to Rectangle 1 right edge");
  assert.equal(dimText(profs, dim({ kind: "coincident", a: O, b: at(1, "center") })), "origin and Circle 1 center");
  assert.equal(dimText(profs, dim({ kind: "parallel", la: { index: 0, edge: 0 }, lb: { index: 5, edge: 0 } })), "Rectangle 1 bottom edge and Rectangle 2 bottom edge");
  assert.equal(dimText(profs, dim({ kind: "tangent", b: at(1, "center"), la: { index: 0, edge: 2 } })), "Circle 1 center on Rectangle 1 top edge");
  assert.equal(dimText(profs, dim({ kind: "equal", sa: { index: 1, prop: "r" }, sb: { index: 2, prop: "r" } })), "Circle 1 radius and Circle 2 radius");
  assert.equal(dimText(profs, dim({ kind: "symmetric", a: at(1, "center"), b: at(2, "center"), axis: "x" })), "Circle 1 center and Circle 2 center about the y axis");
  assert.equal(dimText(profs, dim({ kind: "concentric", a: at(1, "center"), b: at(2, "center") })), "Circle 1 center and Circle 2 center");
  assert.equal(dimText(profs, dim({ kind: "midpoint", b: at(1, "center"), la: { index: 0, edge: 0 } })), "Circle 1 center at the middle of Rectangle 1 bottom edge");
  assert.equal(dimText(profs, dim({ kind: "collinear", la: { index: 0, edge: 0 }, lb: { index: 5, edge: 0 } })), "Rectangle 1 bottom edge and Rectangle 2 bottom edge");
  assert.equal(dimText(profs, dim({ kind: "fix", a: at(3, "center") })), "Slot 1");
});

test("kind labels", () => {
  assert.equal(kindLabel("dx"), "Horizontal");
  assert.equal(kindLabel("pline"), "To line");
  assert.equal(kindLabel("fix"), "Fixed");
});
