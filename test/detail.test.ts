// Drawing upgrades: detail views (the lines of a view inside a circle drawn again larger in free space), fit classes
// on sizes and callouts, and threads drawn as a thin three-quarter circle with the thread named in the callout.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { Prim, SheetPrim } from "../src/dxf.ts";
import { clipToCircle } from "../src/detail.ts";
import { drawingSheet } from "../src/drawing.ts";
import { drawingOf } from "../src/model.ts";
import { holeNotes } from "../src/holes.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
const XY = { kind: "base", name: "XY" };
// A plate 80 x 50 x 12 with four holes of 6 at the corners and one of 12 in the middle.
const plate = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }, ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })), { type: "circle", x: 40, y: 25, r: 6 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
];
function build(features: any[]): Engine {
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(features as any).errors, {});
  return eng;
}
const texts = (prims: SheetPrim[], layer?: string) => prims.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && (!layer || p.layer === layer)).map((p) => p.s);

test("clipping to a circle: lines, outlines, circles and arcs keep only what lies inside", () => {
  const c: [number, number] = [0, 0];
  const out = clipToCircle(
    [
      { t: "line", a: [-10, 0], b: [10, 0], layer: "VISIBLE" },
      { t: "line", a: [-10, 8], b: [10, 8], layer: "VISIBLE" }, // misses
      { t: "poly", pts: [[-3, -3], [3, -3], [3, 3], [-3, 3]], closed: true, layer: "HIDDEN" }, // inside
      { t: "circle", c: [5, 0], r: 5, layer: "VISIBLE" },
      { t: "arc", c: [0, 0], r: 2, a0: 0, a1: 90, layer: "VISIBLE" },
    ],
    c,
    5,
  );
  assert.equal(out.length, 4);
  const l = out[0] as Extract<Prim, { t: "line" }>;
  near(l.a[0], -5);
  near(l.b[0], 5);
  assert.equal(out[1].t, "poly");
  assert.equal(out[1].layer, "HIDDEN");
  // The circle of radius 5 through the center meets the clip circle at 120 degrees either side of its left point.
  const a = out[2] as Extract<Prim, { t: "arc" }>;
  near(((a.a0 % 360) + 360) % 360, 120, 1e-9);
  near(a.a1 - a.a0, 120, 1e-9);
  assert.deepEqual(out[3], { t: "arc", c: [0, 0], r: 2, a0: 0, a1: 90, layer: "VISIBLE" });
  // A square larger than the circle leaves four pieces of its sides.
  const big = clipToCircle([{ t: "poly", pts: [[-4, -4], [4, -4], [4, 4], [-4, 4]], closed: true }], c, 5);
  assert.equal(big.length, 4);
});

test("a detail view of a corner hole: circle and letter on the view, the enlarged lines in free space", () => {
  const eng = build(plate());
  const sheet = drawingSheet(eng.body, { name: "d", date: "x" }, { details: [{ view: "top", c: [10, 10], r: 7, k: 2 }] });
  const s = sheet.scale;
  assert.ok(sheet.fits);
  const title = texts(sheet.prims, "TITLE");
  assert.ok(title.includes("DETAIL B"));
  assert.ok(title.includes(`SCALE ${s * 2 >= 1 ? `${s * 2}:1` : `1:${Math.round(1 / (s * 2))}`}`));
  assert.ok(texts(sheet.prims, "CUTTING").includes("B"));
  const top = sheet.frames.find((f) => f.name === "top")!;
  const at = (u: number, v: number): [number, number] => [(u - top.u0) * s + top.x, (v - top.v0) * s + top.y];
  const mark = sheet.prims.find((p) => p.t === "circle" && p.layer === "DIMENSIONS" && Math.abs(p.r - 7 * s) < 1e-6) as Extract<Prim, { t: "circle" }>;
  assert.ok(mark, "the detail circle on the top view");
  near(mark.c[0], at(10, 10)[0]);
  near(mark.c[1], at(10, 10)[1]);
  // The enlarged hole: a visible circle of radius 3 x 2s, outside every view.
  const outside = (q: [number, number]) => sheet.frames.every((f) => q[0] < f.box.x0 || q[0] > f.box.x1 || q[1] < f.box.y0 || q[1] > f.box.y1);
  const big = sheet.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle" && p.layer === "VISIBLE" && Math.abs(p.r - 3 * 2 * s) < 1e-6 && outside(p.c));
  assert.equal(big.length, 1);
  // Its frame: the boundary circle of the detail, 7 x 2s, about the same center.
  const frame = sheet.prims.find((p) => p.t === "circle" && p.layer === "DIMENSIONS" && Math.abs(p.r - 7 * 2 * s) < 1e-6) as Extract<Prim, { t: "circle" }>;
  near(frame.c[0], big[0].c[0]);
  near(frame.c[1], big[0].c[1]);
  eng.dispose();
});

test("fit classes: a size gets the class and its limits; a diameter callout the class and the limits in brackets", () => {
  const eng = build(plate());
  const sheet = drawingSheet(eng.body, { name: "f", date: "x" }, { overrides: { "dia:top:12": { fit: "H7" }, "overall:x": { fit: "h9" } } });
  assert.equal(sheet.dims.find((d) => d.key === "dia:top:12")?.text, "Ø12 H7 (+0.018/0)");
  const of = (k: string) => texts(sheet.prims.filter((p) => p.key === k));
  assert.deepEqual(of("overall:x"), ["80 h9", "0", "-0.074"]);
  // With a tolerance block a fitted size stays a plain basic size; a size with limits of its own takes their decimals.
  const block = drawingSheet(eng.body, { name: "f", date: "x" }, { ...drawingOf(), overrides: { "dia:top:12": { fit: "H7" }, "dia:top:6": { tol: { sym: 0.05 } }, "overall:x": { fit: "h9" } } });
  assert.equal(block.dims.find((d) => d.key === "dia:top:12")?.text, "Ø12 H7 (+0.018/0)");
  assert.equal(block.dims.find((d) => d.key === "dia:top:6")?.text, "4X Ø6.00 ±0.05");
  assert.deepEqual(texts(block.prims.filter((p) => p.key === "overall:x")), ["80 h9", "0", "-0.074"]);
  eng.dispose();
});

test("threads: a named thread replaces the diameter and adds the minor diameter; a tapped hole shows the major", () => {
  const eng = build(plate());
  const sheet = drawingSheet(eng.body, { name: "t", date: "x" }, { overrides: { "dia:top:6": { thread: "M6x1" } } });
  assert.equal(sheet.dims.find((d) => d.key === "dia:top:6")?.text, "4X M6X1");
  const s = sheet.scale;
  const minor = 6 - 2 * (5 / 8) * (Math.sqrt(3) / 2) * 1;
  const arcs = sheet.prims.filter((p): p is Extract<Prim, { t: "arc" }> => p.t === "arc" && p.layer === "DIMENSIONS" && Math.abs(p.r - (minor / 2) * s) < 1e-6);
  assert.equal(arcs.length, 4);
  for (const a of arcs) near(a.a1 - a.a0, 250);
  // A tapped hole drilled 6 for M8: the arc stands at the major diameter, outside the drilled circle.
  const notes = holeNotes([{ id: "h", type: "hole", kind: "tapped", positions: [[10, 10]], diameter: 6, thread: "M8x1.25", threadDepth: 10, depth: 12, throughAll: false } as any]);
  const tapped = drawingSheet(eng.body, { name: "t", date: "x", holes: notes });
  assert.equal(tapped.prims.filter((p) => p.t === "arc" && p.layer === "DIMENSIONS" && Math.abs(p.r - 4 * tapped.scale) < 1e-6).length, 4);
  eng.dispose();
});
