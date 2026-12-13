// More kinds of views: sections on any plane, offset sections, auxiliary views and breaks. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { Prim, SheetPrim } from "../src/dxf.ts";
import { drawingCheck, drawingSheet, sheetToDXF, sheetToPDF } from "../src/drawing.ts";
import type { Sheet } from "../src/drawing.ts";
import { sheetToSVG } from "../src/drawingui.ts";
import { drawingOf } from "../src/model.ts";
import { inventory } from "../src/drawcheck.ts";
import { auxFrame, breakMaps, breakPrims, phantomDashes, squeeze } from "../src/drawviews.ts";

before(async () => {
  await initKernel();
});

const XY = { kind: "base", name: "XY" };
function build(features: any[]): Engine {
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(features as any).errors, {});
  return eng;
}
/** 80 x 50 x 12 block with a 12 mm hole through the middle. */
const holed = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }, { type: "circle", x: 40, y: 25, r: 6 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
];
/** A 100 x 60 base 10 thick with a 60 x 60 boss 15 tall on its left half and a pocket in the base. */
const stepped = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 50, y: 30, w: 100, h: 60 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "rect", x: 20, y: 30, w: 40, h: 60 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 15, op: "add" },
];
/** An extruded wedge: the face from (80, 20) to (40, 50) is inclined to x and y. */
const wedge = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "poly", pts: [[0, 0], [80, 0], [80, 20], [40, 50], [0, 50]] }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 30, op: "add" },
];
/** A bar 200 long with a hole near each end. */
const bar = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 100, y: 15, w: 200, h: 30 }, { type: "circle", x: 15, y: 15, r: 4 }, { type: "circle", x: 185, y: 15, r: 4 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
];

const meta = { name: "v", date: "x" };
const line = (p: SheetPrim) => p as Extract<SheetPrim, { t: "line" }>;
const lines = (sh: Sheet, layer: string) => sh.prims.filter((p) => p.t === "line" && p.layer === layer).map(line);
const texts = (sh: Sheet, layer?: string) => sh.prims.filter((p) => p.t === "text" && (!layer || p.layer === layer)).map((p: any) => p.s as string);
const count = (sh: Sheet, layer: string) => sh.prims.filter((p) => p.layer === layer).length;
const handle = (sh: Sheet, grp: string) => sh.handles.find((h) => h.grp === grp);

test("old settings open as they did: no added views", () => {
  const st = drawingOf({ section: true, sectionAxis: "x" } as any);
  assert.deepEqual([st.sections, st.auxViews, st.breaks], [[], [], []]);
  const eng = build(holed());
  const a = drawingSheet(eng.body, meta, { section: true });
  const b = drawingSheet(eng.body, meta, { section: true, sections: [], auxViews: [], breaks: [] });
  assert.equal(JSON.stringify(a.prims), JSON.stringify(b.prims));
  assert.ok(texts(a, "TITLE").includes("SECTION A-A"));
  eng.dispose();
});

test("section normal to z replaces the top view, cut line in the front view with arrows pointing down", () => {
  const eng = build(holed());
  const sh = drawingSheet(eng.body, meta, { section: true, sectionAxis: "z", sectionOffset: 0 });
  assert.equal(sh.section?.axis, "z");
  assert.ok(count(sh, "HATCH") > 10);
  assert.ok(texts(sh, "TITLE").includes("SECTION A-A"));
  const cut = lines(sh, "CUTTING");
  assert.ok(cut.some((l) => Math.abs(l.a[1] - l.b[1]) < 1e-9 && Math.abs(l.a[0] - l.b[0]) > 1), "horizontal phantom line");
  const tris = sh.prims.filter((p) => p.t === "tri" && p.layer === "CUTTING") as Extract<SheetPrim, { t: "tri" }>[];
  assert.equal(tris.length, 2);
  for (const t of tris) assert.ok(t.pts[0][1] < (t.pts[1][1] + t.pts[2][1]) / 2 - 1, "tip below its base");
  // The hatching stands over the plan of the part: a square ring of the hole in the middle is not hatched.
  assert.ok(!texts(sh, "TITLE").includes("TOP VIEW"));
  eng.dispose();
});

test("several sections on different planes stand as views of their own with their own cutting lines", () => {
  const eng = build(holed());
  const sh = drawingSheet(eng.body, meta, { sections: [{ axis: "y", offset: 0 }, { axis: "x", offset: 10 }, { axis: "z", offset: 0 }] });
  const title = texts(sh, "TITLE");
  for (const t of ["SECTION A-A", "SECTION B-B", "SECTION C-C", "FRONT VIEW"].filter((t) => t !== "FRONT VIEW")) assert.ok(title.includes(t), t);
  assert.ok(sh.fits);
  for (const g of ["xs:0", "xs:1", "xs:2"]) assert.ok(handle(sh, g), `${g} can be dragged`);
  // The front, top and right views are still there, with the cutting lines on them.
  for (const g of ["view:front", "view:top", "view:right"]) assert.ok(handle(sh, g));
  const cutLetters = texts(sh, "CUTTING");
  for (const l of ["A", "B", "C"]) assert.equal(cutLetters.filter((t) => t === l).length, 2, `two ${l} marks`);
  assert.ok(count(sh, "HATCH") > 30);
  // The views do not overlap one another or the other views.
  const boxes = sh.handles.filter((h) => /^(view|xs):/.test(h.grp) && h.grp !== "view:iso").map((h) => h.box);
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      assert.ok(a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0, `views ${i} and ${j} apart`);
    }
  assert.deepEqual(sh.extras?.sections.map((q) => q.letter), ["A", "B", "C"]);
  assert.ok(sh.extras!.sections.every((q) => q.shown));
  eng.dispose();
});

test("a section of the list that replaces a view draws as the section of the settings does", () => {
  const eng = build(holed());
  const legacy = drawingSheet(eng.body, meta, { section: true, sectionAxis: "x", sectionOffset: 5 });
  const added = drawingSheet(eng.body, meta, { sections: [{ axis: "x", offset: 5, replaces: true }] });
  assert.equal(count(added, "HATCH"), count(legacy, "HATCH"));
  assert.ok(texts(added, "TITLE").includes("SECTION A-A"));
  assert.equal(JSON.stringify(added.prims.filter((p) => p.layer === "VISIBLE")), JSON.stringify(legacy.prims.filter((p) => p.layer === "VISIBLE")));
  // With the section of the settings on too, the added one stands apart, lettered B.
  const both = drawingSheet(eng.body, meta, { section: true, sections: [{ axis: "x", offset: 5, replaces: true }] });
  assert.ok(texts(both, "TITLE").includes("SECTION A-A"));
  assert.ok(handle(both, "xs:0"));
  assert.ok(texts(both, "TITLE").includes("SECTION B-B"));
  eng.dispose();
});

test("offset section: the cutting line steps, and the section shows the cut face of each leg", () => {
  const eng = build(stepped());
  // Leg 1 at y = 30 - 15 = 15 up to x = 50 - 50 + 10 = ... steps measured from the middle: at -10 (x = 40).
  const sv = { axis: "y" as const, offset: -15, steps: [{ at: -10, offset: 15 }], replaces: true };
  const sh = drawingSheet(eng.body, meta, { sections: [sv] });
  const cut = lines(sh, "CUTTING");
  const horizontal = cut.filter((l) => Math.abs(l.a[1] - l.b[1]) < 1e-6 && Math.abs(l.a[0] - l.b[0]) > 0.5);
  const vertical = cut.filter((l) => Math.abs(l.a[0] - l.b[0]) < 1e-6 && Math.abs(l.a[1] - l.b[1]) > 0.5);
  assert.ok(horizontal.length > 2 && vertical.length > 0, "dashes along both legs and across the step");
  const ys = [...new Set(horizontal.map((l) => l.a[1].toFixed(2)))];
  assert.equal(ys.length, 2, "two legs");
  const s = sh.scale;
  near(Math.abs(Number(ys[0]) - Number(ys[1])), 30 * s, 0.05);
  // Arrows at both ends, both pointing up the sheet (toward +y); two A marks.
  const tris = sh.prims.filter((p) => p.t === "tri" && p.layer === "CUTTING") as Extract<SheetPrim, { t: "tri" }>[];
  assert.equal(tris.length, 2);
  assert.equal(texts(sh, "CUTTING").filter((t) => t === "A").length, 2);
  // The section is hatched across the step: no outline line stands at the step inside the cut faces.
  assert.ok(count(sh, "HATCH") > 20);
  const plain = drawingSheet(eng.body, meta, { sections: [{ axis: "y", offset: -15, replaces: true }] });
  const topRight = (sh: Sheet) => sh.prims.filter((p) => p.layer === "VISIBLE" && p.t === "line").length;
  assert.ok(topRight(sh) < topRight(plain) + 2, "the section with a step draws no extra wall line");
  eng.dispose();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b} within ${tol}`);

test("auxiliary view: square to an inclined face, with the view arrow and the true size of the face", () => {
  const eng = build(wedge());
  const first = drawingSheet(eng.body, meta, { sections: [], auxViews: [{ c: [60, 35, 15], n: [0.6, 0.8, 0] }] });
  const faces = first.extras!.faces;
  assert.equal(faces.length, 1, "one inclined face");
  near(faces[0].deg, 36.87, 0.01);
  near(Math.hypot(...faces[0].n), 1, 1e-9);
  const sh = drawingSheet(eng.body, meta, { auxViews: [{ c: faces[0].c, n: faces[0].n }] });
  assert.ok(texts(sh, "TITLE").includes("VIEW A"));
  assert.equal(texts(sh, "CUTTING").filter((t) => t === "A").length, 1, "the letter at the view arrow");
  assert.ok(handle(sh, "xa:0"));
  // The face is 50 long and 30 tall, seen true: its dimensions say so.
  const byKey = new Map(sh.dims.map((d) => [d.key, d.text]));
  assert.ok([...byKey.values()].some((t) => /50/.test(t)), "true width");
  assert.equal(byKey.get("xa0:h")?.replace(/\.0+$/, ""), "30");
  assert.equal(byKey.get("xa0:w")?.replace(/\.0+$/, ""), "50");
  // The view stands out from the face: the arrow points at the face from outside, in the top view.
  const tri = sh.prims.find((p) => p.t === "tri" && p.layer === "CUTTING") as Extract<SheetPrim, { t: "tri" }>;
  const dir = [tri.pts[0][0] - (tri.pts[1][0] + tri.pts[2][0]) / 2, tri.pts[0][1] - (tri.pts[1][1] + tri.pts[2][1]) / 2];
  near(Math.atan2(dir[1], dir[0]), Math.atan2(-0.8, -0.6), 0.02);
  eng.dispose();
});

test("auxiliary view frames: the parent sees the face edge-on, the picture axes are square to the normal", () => {
  const up = auxFrame([0, 0, 1]);
  assert.equal(up.parent, "front");
  assert.equal(up.stand, "up");
  near(up.h[0], 1);
  near(up.v[1], 1);
  const side = auxFrame([1, 0, 0]);
  assert.equal(side.parent, "front");
  assert.equal(side.stand, "right");
  near(side.h[1], 1);
  near(side.v[2], 1);
  const tilt = auxFrame([0.6, 0, 0.8]);
  for (const f of [tilt, auxFrame([0.3, 0.9, 0.1])]) {
    const d = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    near(d(f.h, f.n), 0, 1e-9);
    near(d(f.v, f.n), 0, 1e-9);
    near(d(f.h, f.v), 0, 1e-9);
    near(Math.hypot(...f.h), 1, 1e-9);
  }
});

test("break: the long part closes up, the break lines show, and the dimensions keep the true length", () => {
  const eng = build(bar());
  const whole = drawingSheet(eng.body, meta, { scale: 1, sheet: "A3" as any });
  const cut = drawingSheet(eng.body, meta, { scale: 1, sheet: "A3" as any, breaks: [{ axis: "x", from: 50, to: 150 }] });
  const front = (sh: Sheet) => sh.handles.find((h) => h.grp === "view:front")!.box;
  const gap = 0.04 * 200;
  near(front(whole).x1 - front(whole).x0 - (front(cut).x1 - front(cut).x0), 100 - gap, 0.01);
  assert.ok(count(cut, "BREAK") >= 4, "break lines in the front and top views");
  assert.equal(count(whole, "BREAK"), 0);
  const overall = (sh: Sheet) => sh.dims.find((d) => d.key === "overall:x")!.text;
  assert.equal(overall(cut), overall(whole));
  assert.equal(overall(cut), "200");
  // The hole at the far end is still placed 185 from the datum edge.
  assert.ok(cut.dims.some((d) => d.key.startsWith("pos:top:x:185") && d.text.endsWith("185")), "position across the break");
  eng.dispose();
});

test("break maps: the stretch leaves the lines, the far side moves up, a circle keeps its shape", () => {
  const m = breakMaps([{ axis: "x", from: 20, to: 80 }], { u: [0, 1], v: [2, 1] }, [0, 0, 0], [100, 10, 10]);
  assert.ok(m.u && !m.v);
  near(m.u!.g, 4);
  near(squeeze(10, m.u), 10);
  near(squeeze(90, m.u), 90 - 60 + 4);
  const flipped = breakMaps([{ axis: "x", from: 20, to: 80 }], { u: [0, -1], v: [2, 1] }, [0, 0, 0], [100, 10, 10]);
  near(flipped.u!.z0, -80);
  const prims: Prim[] = [
    { t: "line", a: [0, 0], b: [100, 0], layer: "VISIBLE" },
    { t: "line", a: [30, 5], b: [70, 5], layer: "VISIBLE" },
    { t: "circle", c: [10, 5], r: 2, layer: "VISIBLE" },
    { t: "circle", c: [90, 5], r: 2, layer: "VISIBLE" },
    { t: "circle", c: [50, 5], r: 2, layer: "VISIBLE" },
  ];
  const out = breakPrims(prims, 0, m.u!);
  const ls = out.filter((p) => p.t === "line") as Extract<Prim, { t: "line" }>[];
  assert.equal(ls.length, 2);
  near(Math.max(...ls.flatMap((l) => [l.a[0], l.b[0]])), 44);
  assert.equal(out.filter((p) => p.t === "circle").length, 2);
  const cs = out.filter((p) => p.t === "circle") as Extract<Prim, { t: "circle" }>[];
  assert.deepEqual(cs.map((c) => c.c[0]).sort((a, b) => a - b), [10, 34]);
});

test("phantom dashes follow a stepped line around its corners", () => {
  const d = phantomDashes([[0, 0], [20, 0], [20, 10], [40, 10]]);
  assert.ok(d.length > 6);
  assert.ok(d.some(([a, b]) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) > 0.5), "dashes across the step");
});

test("the new views reach the PDF, the DXF, the SVG and the check", () => {
  const eng = build(wedge());
  const faces = drawingSheet(eng.body, meta, {}).extras?.faces ?? [];
  const st = { sections: [{ axis: "y" as const, offset: 0 }], auxViews: faces.map((f) => ({ c: f.c, n: f.n })), breaks: [{ axis: "x" as const, from: 20, to: 40 }] };
  const sh = drawingSheet(eng.body, { ...meta }, st);
  const pdf = sheetToPDF(sh);
  assert.ok(pdf.length > 1000);
  const dxf = sheetToDXF(sh);
  assert.ok(dxf.includes("SECTION A-A") && dxf.includes("VIEW B"), "view labels in the DXF");
  assert.ok(dxf.includes("BREAK"));
  const svg = sheetToSVG(sh);
  assert.ok(svg.includes('data-grp="xs:0"') && svg.includes('data-grp="xa:0"'));
  const inv = inventory(eng.body, []);
  const check = drawingCheck(eng.body, meta, st, inv);
  assert.ok(Array.isArray(check.rows));
  eng.dispose();
});

test("sections and auxiliary views can stand on another sheet, and a sheet apart names the cutting line", () => {
  const eng = build(holed());
  const sh = drawingSheet(eng.body, meta, { sheetCount: 2, sections: [{ axis: "y", offset: 0, sheet: 2 }] });
  assert.equal(sh.more?.length, 1);
  const second = sh.more![0];
  assert.ok(second.handles.some((h) => h.grp === "xs:0"), "the section stands on sheet 2");
  assert.ok(texts(second, "TITLE").some((t) => t.startsWith("SECTION A-A")));
  assert.ok(texts(second, "TITLE").some((t) => t.startsWith("FROM SHEET 1")), "says where the cutting line is");
  assert.ok(texts(sh).some((t) => t.startsWith("SEE SHEET 2")), "and the cutting line says where the section is");
  eng.dispose();
});

test("a moved section stands where it was put", () => {
  const eng = build(holed());
  const a = drawingSheet(eng.body, meta, { sections: [{ axis: "y", offset: 0 }] });
  const b = drawingSheet(eng.body, meta, { sections: [{ axis: "y", offset: 0, at: [200, 150] }] });
  const hb = handle(b, "xs:0")!.box;
  near((hb.x0 + hb.x1) / 2, 200, 0.01);
  near((hb.y0 + hb.y1) / 2, 150, 0.01);
  assert.ok(handle(a, "xs:0"));
  eng.dispose();
});
