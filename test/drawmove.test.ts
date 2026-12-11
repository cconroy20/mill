// Moving parts of a drawing sheet by hand: views, dimension lines, callouts, detail views, the isometric view and
// notes; and the quantity and material of the title block.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { SheetPrim } from "../src/dxf.ts";
import { drawingSheet, moveAll, moveAlone, textBox } from "../src/drawing.ts";
import type { Sheet } from "../src/drawing.ts";
import { sheetToSVG } from "../src/drawingui.ts";
import type { DrawingSettings } from "../src/model.ts";

let eng: Engine;
const meta = { name: "Mounting block", material: { name: "6061-T6 aluminum", density: 2.7 }, date: "2026-12-08" };
before(async () => {
  await initKernel();
  eng = new Engine();
  const profiles: any[] = [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }];
  for (const [x, y] of [[10, 10], [70, 10], [10, 40], [70, 40]]) profiles.push({ type: "circle", x, y, r: 3 });
  const r = eng.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ] as any);
  assert.deepEqual(r.errors, {});
});

const sheetOf = (st: Partial<DrawingSettings> = {}): Sheet => drawingSheet(eng.body, meta, { sheet: "B", scale: 2, ...st });
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
const frame = (sh: Sheet, n: string) => sh.frames.find((f) => f.name === n)!;
const handle = (sh: Sheet, g: string) => sh.handles.find((q) => q.grp === g)!;
const ofKey = (sh: Sheet, key: string) => sh.prims.filter((p) => p.key === key);
const firstText = (ps: SheetPrim[]) => ps.find((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text")!;

test("the front view carries the top and right views, and each view adds its own move", () => {
  const base = sheetOf();
  assert.deepEqual(base.handles.filter((q) => q.grp.startsWith("view:")).map((q) => [q.grp, q.drag]), [["view:front", "xy"], ["view:top", "xy"], ["view:right", "xy"], ["view:iso", "xy"]]);
  const moved = sheetOf({ moves: { front: [10, -5], top: [7, 3], right: [4, 9] } });
  near(frame(moved, "front").x - frame(base, "front").x, 10);
  near(frame(moved, "front").y - frame(base, "front").y, -5);
  near(frame(moved, "top").x - frame(base, "top").x, 10 + 7);
  near(frame(moved, "top").y - frame(base, "top").y, -5 + 3);
  near(frame(moved, "right").x - frame(base, "right").x, 10 + 4);
  near(frame(moved, "right").y - frame(base, "right").y, -5 + 9);
  // The dimensions of a view go with the view.
  const key = base.dims.find((d) => d.grp === "view:front" && d.drag)!.key;
  const a = firstText(ofKey(base, key));
  const b = firstText(ofKey(moved, key));
  near(b.p[0] - a.p[0], 10, 1e-6);
  near(b.p[1] - a.p[1], -5, 1e-6);
  assert.ok(moved.fits);
});

test("without the front view, the top and right views move freely", () => {
  const base = sheetOf({ views: { front: false, top: true, right: true, left: false, back: false, bottom: false, iso: false } });
  assert.equal(handle(base, "view:top").drag, "xy");
  assert.equal(handle(base, "view:right").drag, "xy");
  const moved = sheetOf({ views: { front: false, top: true, right: true, left: false, back: false, bottom: false, iso: false }, moves: { top: [5, 6], right: [-3, 2] } });
  near(frame(moved, "top").x - frame(base, "top").x, 5);
  near(frame(moved, "top").y - frame(base, "top").y, 6);
  near(frame(moved, "right").x - frame(base, "right").x, -3);
  near(frame(moved, "right").y - frame(base, "right").y, 2);
});

test("in the layout editor one view moves and the others hold their places, or all the projected views move", () => {
  const all = { front: true, top: true, right: true, left: true, back: true, bottom: true, iso: true };
  const st = (moves: DrawingSettings["moves"]) => sheetOf({ sheet: "D", views: all, moves });
  const base = st({ iso: [700, 400] });
  const names = ["front", "top", "right", "left", "back", "bottom"] as const;
  const shift = (sh: Sheet, n: string) => [frame(sh, n).x - frame(base, n).x, frame(sh, n).y - frame(base, n).y].map((v) => Math.round(v * 1e6) / 1e6);
  let mv: DrawingSettings["moves"] = { iso: [700, 400] };
  const expect: Record<string, number[]> = { front: [0, 0], top: [0, 0], right: [0, 0], left: [0, 0], back: [0, 0], bottom: [0, 0] };
  const steps: [(typeof names)[number], [number, number]][] = [["front", [10, 5]], ["right", [3, -4]], ["top", [-6, 2]], ["back", [1.5, 2.5]], ["left", [-2, 0]], ["bottom", [4, -3]], ["front", [-4, 1]]];
  for (const [n, d] of steps) {
    mv = moveAlone(mv, n, d, true);
    expect[n] = [expect[n][0] + d[0], expect[n][1] + d[1]];
    const sh = st(mv);
    for (const q of names) assert.deepEqual(shift(sh, q), expect[q], `${q} after moving ${n} by ${d}`);
    near(handle(sh, "view:iso").box.x0, handle(base, "view:iso").box.x0);
  }
  mv = moveAll(mv, [7, -3], true);
  const sh = st(mv);
  for (const q of names) assert.deepEqual(shift(sh, q), [expect[q][0] + 7, expect[q][1] - 3], q);
  near(handle(sh, "view:iso").box.x0, handle(base, "view:iso").box.x0);
  // Moves that come back to the start leave nothing stored.
  assert.deepEqual(moveAlone(moveAlone({}, "top", [2, 3], true), "top", [-2, -3], true), {});
});

test("on two sheets the front view carries only the views on its sheet; all the views of a sheet move together", () => {
  const two = (moves: DrawingSettings["moves"]) => sheetOf({ sheetCount: 2, onSheet: { top: 2, iso: 2 }, moves });
  const base = two({});
  const top = (sh: Sheet) => frame(sh.more![0], "top");
  assert.equal(frame(base, "top"), undefined, "the top view stands on the second sheet");
  const apart = (a: string, b: string) => (a === "top") !== (b === "top");
  // A move of the front view carries the right view on its sheet, not the top view on the other.
  let sh = two({ front: [10, 5] });
  near(frame(sh, "right").x - frame(base, "right").x, 10);
  near(frame(sh, "right").y - frame(base, "right").y, 5);
  near(top(sh).x - top(base).x, 0);
  near(top(sh).y - top(base).y, 0);
  let mv = moveAlone({ front: [10, 5] }, "top", [3, 4], true, apart);
  sh = two(mv);
  near(top(sh).x - top(base).x, 3);
  near(top(sh).y - top(base).y, 4);
  near(frame(sh, "front").x - frame(base, "front").x, 10);
  // All the views of the second sheet together: the first sheet stays.
  mv = moveAll(mv, [2, -2], true, apart, ["top"]);
  sh = two(mv);
  near(top(sh).x - top(base).x, 5);
  near(top(sh).y - top(base).y, 2);
  near(frame(sh, "front").x - frame(base, "front").x, 10);
  near(frame(sh, "right").x - frame(base, "right").x, 10);
  assert.ok(sh.fits);
});

test("the projected views all take the scale of the sheet; the isometric view can take one of its own", () => {
  const base = sheetOf();
  const texts = (sh: Sheet) => sh.prims.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text");
  // A scale for one projected view, from an older file, is not used.
  const old = sheetOf({ scales: { top: 4 } });
  for (const n of ["front", "top", "right"]) assert.equal(frame(old, n).s, 2);
  assert.deepEqual(frame(old, "top").box, frame(base, "top").box);
  assert.equal(handle(old, "view:top").scale, 2);
  assert.ok(!texts(old).some((t) => t.s.startsWith("SCALE ") && t.grp), "no view names a scale of its own");
  // A sheet at a larger scale draws every projected view larger, with the same dimensions.
  const big = sheetOf({ sheet: "D", scale: 4 });
  const w = (sh: Sheet, n: string) => frame(sh, n).box.x1 - frame(sh, n).box.x0;
  for (const n of ["front", "top", "right"]) near(w(big, n), 2 * w(base, n));
  const vals = (sh: Sheet) => sh.dims.map((d) => d.text).sort();
  assert.deepEqual(vals(big), vals(base));
  // The isometric view at a scale of its own.
  const iso = sheetOf({ scales: { iso: 1 } });
  assert.equal(handle(iso, "view:iso").scale, 1);
  assert.ok(texts(iso).some((t) => t.s === "ISOMETRIC, NOT TO SCALE"));
});

test("a dimension line moves away from its view, and a callout goes where it is put with its leader on the hole", () => {
  const base = sheetOf();
  const dim = base.dims.find((d) => d.drag === "y" && d.out)!;
  const moved = sheetOf({ overrides: { [dim.key]: { offset: 5 } } });
  const a = firstText(ofKey(base, dim.key));
  const b = firstText(ofKey(moved, dim.key));
  near(b.p[1] - a.p[1], dim.out! * 5, 1e-6);
  near(b.p[0], a.p[0], 1e-6);

  const call = base.dims.find((d) => d.key.startsWith("dia:top:"))!;
  assert.equal(call.drag, "xy");
  const at: [number, number] = [call.anchor![0] + 6, call.anchor![1] + 4];
  const put = sheetOf({ overrides: { [call.key]: { at } } });
  const info = put.dims.find((d) => d.key === call.key)!;
  near(info.anchor![0], at[0], 1e-9);
  near(info.anchor![1], at[1], 1e-9);
  // The leader starts on one of the four holes (radius 3 at 2:1), on the line toward its center.
  const leader = ofKey(put, call.key).find((p): p is Extract<SheetPrim, { t: "line" }> => p.t === "line")!;
  const f = frame(put, "top");
  const centers = [[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => [(x - f.u0) * 2 + f.x, (y - f.v0) * 2 + f.y]);
  const d = Math.min(...centers.map((q) => Math.hypot(leader.a[0] - q[0], leader.a[1] - q[1])));
  near(d, 6, 1e-6);
});

test("detail views, the isometric view and notes stand where they are put", () => {
  const sh = sheetOf({
    details: [{ view: "top", c: [10, 10], r: 6, k: 2, at: [70, 70] }],
    moves: { iso: [330, 200] },
    notes: [{ text: "NOTES:\n1. BREAK SHARP EDGES" }, { text: "2. ANODIZE BLACK", at: [40, 120] }, { text: "  " }],
  });
  const det = handle(sh, "detail:0").box;
  near((det.x0 + det.x1) / 2, 70);
  near((det.y0 + det.y1) / 2, 70);
  const iso = handle(sh, "view:iso").box;
  near((iso.x0 + iso.x1) / 2, 330);
  near((iso.y0 + iso.y1) / 2, 200);
  // A blank note is left out; a note not moved stands in free space inside the border, clear of the title block.
  assert.equal(sh.handles.filter((q) => q.grp.startsWith("note:")).length, 2);
  const n0 = sh.prims.filter((p) => p.grp === "note:0" && p.t === "text") as Extract<SheetPrim, { t: "text" }>[];
  assert.deepEqual(n0.map((t) => t.s), ["NOTES:", "1. BREAK SHARP EDGES"]);
  assert.ok(n0.every((t) => t.layer === "NOTES"));
  const b0 = handle(sh, "note:0").box;
  assert.ok(b0.x0 >= 10 && b0.y0 >= 10 && b0.x1 <= sh.w - 10);
  assert.ok(b0.x1 < sh.w - 10 - 130 || b0.y0 > 60, "clear of the title block");
  const b1 = handle(sh, "note:1").box;
  near(b1.x0, 40);
  near(b1.y1, 120);
  assert.ok(sh.fits);
  // Moved off the sheet, the sheet says the drawing does not fit.
  assert.equal(sheetOf({ moves: { front: [400, 0] } }).fits, false);
});

test("the title block takes a quantity, and the material the drawing names", () => {
  const titles = (sh: Sheet) => sh.prims.filter((p) => p.t === "text" && p.layer === "TITLE").map((p) => (p as any).s as string);
  let t = titles(sheetOf({ quantity: "4" }));
  assert.ok(t.includes("QTY") && t.includes("4") && t.includes("6061-T6 ALUMINUM") && t.includes("MASS"));
  t = titles(sheetOf());
  assert.ok(!t.includes("QTY"));
  // A part with no material and a quantity still has the row, with the material left blank.
  t = titles(drawingSheet(eng.body, { name: "Plain", date: "2026-12-08" }, { quantity: "2" }));
  assert.ok(t.includes("MATERIAL") && t.includes("QTY") && t.includes("2"));
});

test("the preview marks what can be dragged", () => {
  const sh = sheetOf({ notes: [{ text: "NOTE" }] });
  const svg = sheetToSVG(sh);
  assert.match(svg, /<rect class="handle" data-grp="view:front" data-drag="xy"/);
  assert.match(svg, /<rect class="handle" data-grp="view:top" data-drag="xy"/);
  assert.match(svg, /<rect class="handle" data-grp="note:0" data-drag="xy"/);
  assert.match(svg, /<g class="dim" data-key="dia:top:[^"]+" data-grp="view:top" data-drag="xy">/);
  assert.match(svg, /<g data-grp="view:right">/);
  // Text boxes of every note lie inside its handle.
  const box = handle(sh, "note:0").box;
  for (const p of sh.prims.filter((q) => q.grp === "note:0" && q.t === "text")) {
    const b = textBox(p as any);
    assert.ok(b.x0 >= box.x0 - 0.5 && b.x1 <= box.x1 + 0.5 && b.y0 >= box.y0 - 1 && b.y1 <= box.y1 + 0.5, JSON.stringify([b, box]));
  }
});

test("the left and back views stand in the row of the front view, seen from their own sides, without dimensions", () => {
  // One hole near the front left corner: seen from the left and from the back, the hole is near the right side.
  const one = new Engine();
  const r = one.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }, { type: "circle", x: 15, y: 10, r: 3 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ] as any);
  assert.deepEqual(r.errors, {});
  const plain = drawingSheet(one.body, meta, { sheet: "B", scale: 2 });
  assert.deepEqual(plain.frames.map((f) => f.name), ["front", "top", "right"], "left, back and bottom start off");
  const all = { front: true, top: true, right: true, left: true, back: true, bottom: false, iso: true };
  const sh = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views: all });
  assert.deepEqual(sh.frames.map((f) => f.name), ["front", "top", "right", "left", "back"]);
  const box = (n: string) => frame(sh, n).box;
  near(box("left").y0, box("front").y0);
  near(box("left").y1, box("front").y1);
  near(box("back").y0, box("front").y0);
  near(box("left").x1 - box("left").x0, 100);
  near(box("back").x1 - box("back").x0, 160);
  assert.ok(box("left").x1 < box("front").x0 - 12, "left of the front view");
  assert.ok(box("back").x0 > box("right").x1 + 12, "right of the right view");
  // Five views in a row are too wide for a B sheet at 2:1; the automatic choice finds a sheet and scale that fit.
  assert.equal(sh.fits, false);
  const auto = drawingSheet(one.body, meta, { views: all });
  assert.ok(auto.fits, `${auto.size} ${auto.scaleLabel}`);
  // The hole shows as two hidden lines: at x 12 and 18 seen from the front, at 160 - 2 * 18 and 160 - 2 * 12 from the
  // back; at y 7 and 13 from the right, at 100 - 2 * 13 and 100 - 2 * 7 from the left (no seam line between them).
  const hiddenX = (n: string) =>
    [...new Set(sh.prims.filter((p) => p.grp === `view:${n}` && p.t === "line" && p.layer === "HIDDEN").map((p: any) => Math.round((p.a[0] - box(n).x0) * 100) / 100))].sort((a, b) => a - b);
  assert.deepEqual(hiddenX("front"), [24, 36]);
  assert.deepEqual(hiddenX("back"), [124, 136]);
  assert.deepEqual(hiddenX("right"), [14, 26]);
  assert.deepEqual(hiddenX("left"), [74, 86]);
  assert.ok(!sh.dims.some((d) => d.grp === "view:left" || d.grp === "view:back"), "no dimensions on the left and back views");
  assert.deepEqual(sh.handles.filter((q) => q.grp === "view:left" || q.grp === "view:back").map((q) => q.drag), ["xy", "xy"]);

  // Dragged: the front view carries both, the right view carries the back view, and each adds its own move.
  const moved = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views: all, moves: { front: [3, -2], right: [5, 0], left: [-4, 7], back: [6, 0] } });
  const shift = (n: string) => [frame(moved, n).x - frame(sh, n).x, frame(moved, n).y - frame(sh, n).y];
  assert.deepEqual(shift("left").map((v) => Math.round(v * 1e6) / 1e6), [-1, 5]);
  assert.deepEqual(shift("back").map((v) => Math.round(v * 1e6) / 1e6), [14, -2]);

  // A detail view on the left view.
  const det = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views: all, details: [{ view: "left", c: [-10, 6], r: 5, k: 2 }] });
  assert.ok(det.handles.some((q) => q.grp === "detail:0"));
  assert.ok(det.prims.some((p) => p.t === "text" && p.s === "DETAIL B") && det.prims.some((p) => p.t === "text" && p.s === "SCALE 4:1"));
});

test("the bottom view stands under the front view, seen from below with the front edge up, and calls out the holes the top view misses", () => {
  // An 80 x 50 x 12 plate with a 6 mm hole 5 deep drilled into the bottom face at (15, 10) and a 4 mm hole through
  // at (60, 35).
  const one = new Engine();
  const r = one.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }, { type: "circle", x: 60, y: 35, r: 2 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 15, y: 10, r: 3 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 10, op: "cut", symmetric: true },
  ] as any);
  assert.deepEqual(r.errors, {});
  const views = { front: true, top: true, right: true, left: false, back: false, bottom: true, iso: false };
  const sh = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views });
  assert.deepEqual(sh.frames.map((f) => f.name), ["front", "top", "right", "bottom"]);
  const box = (n: string) => frame(sh, n).box;
  // Third-angle: in the column of the front view, under the front view and its dimensions.
  near(box("bottom").x0, box("front").x0);
  near(box("bottom").x1 - box("bottom").x0, 160);
  near(box("bottom").y1 - box("bottom").y0, 100);
  const frontDims = sh.prims.filter((p) => p.grp === "view:front" && p.layer === "DIMENSIONS" && p.t === "line").flatMap((p: any) => [p.a[1], p.b[1]]);
  assert.ok(box("bottom").y1 < Math.min(...frontDims) - 8, "clear of the dimensions under the front view");
  // Seen from below with the front edge (y = 0) up: the blind hole at x 15 and 40 mm below the top edge of the view.
  const circles = sh.prims.filter((p): p is Extract<SheetPrim, { t: "circle" }> => p.t === "circle" && p.grp === "view:bottom" && p.layer === "VISIBLE");
  const at = (x: number, y: number, rr: number) => circles.some((c) => Math.hypot(c.c[0] - (box("bottom").x0 + 2 * x), c.c[1] - (box("bottom").y1 - 2 * y)) < 1e-6 && Math.abs(c.r - 2 * rr) < 1e-6);
  assert.ok(at(15, 10, 3), "the blind hole");
  assert.ok(at(60, 35, 2), "the through hole, seen from the other side");
  // The blind hole is called out and located in the bottom view; the through hole only in the top view.
  const keys = sh.dims.map((d) => d.key);
  assert.ok(keys.includes("dia:bottom:6") && !keys.includes("dia:bottom:4") && keys.includes("dia:top:4"), keys.join(" "));
  assert.ok(sh.dims.some((d) => d.grp === "view:bottom" && d.key.startsWith("pos:bottom:x:")), "x position of the blind hole");
  // Dragged: the front view carries the bottom view, which adds its own move.
  const moved = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views, moves: { front: [3, -2], bottom: [-4, 7] } });
  near(frame(moved, "bottom").x - frame(sh, "bottom").x, -1);
  near(frame(moved, "bottom").y - frame(sh, "bottom").y, 5);
  // A detail view on the bottom view.
  const det = drawingSheet(one.body, meta, { sheet: "B", scale: 2, views, details: [{ view: "bottom", c: [15, -10], r: 6, k: 2 }] });
  assert.ok(det.handles.some((q) => q.grp === "detail:0"));
  one.dispose();
});
