// Drawing sheet checks (DXF and PDF). Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { initKernel } from "./setup.ts";
import { nearAbs } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { parseDXFSheet } from "./dxfread.ts";
import type { Prim, SheetPrim } from "../src/dxf.ts";
import { holeNotes, chamferNotes, defaultHole } from "../src/holes.ts";
import { CHOOSE_LIMIT, drawingCheck, drawingSheet, fmtDim, layoutSheet, sheetToDXF, sheetToPDF, textBox } from "../src/drawing.ts";
import { sheetToSVG } from "../src/drawingui.ts";
import { partDrawingMeta } from "../src/partmeta.ts";
import { drawingOf, nextRevision, scaleLabel } from "../src/model.ts";
import type { V2 } from "../src/model.ts";
import type { Sheet } from "../src/drawing.ts";
import { textWidth } from "../src/pdf.ts";
import { gapsOf, inventory } from "../src/drawcheck.ts";
import { DEPTH } from "../src/symbols.ts";

before(async () => {
  await initKernel();
  // The views of a new drawing are chosen in full, however slow the machine.
  CHOOSE_LIMIT.ms = Infinity;
});

const rectProfile = (w: number, h: number) => ({ type: "rect" as const, x: w / 2, y: h / 2, w, h });

function block(w: number, d: number, h: number, holes = false): Engine {
  const eng = new Engine();
  const profiles: any[] = [rectProfile(w, d)];
  if (holes) {
    for (const [x, y] of [[10, 10], [70, 10], [10, 40], [70, 40]]) profiles.push({ type: "circle", x, y, r: 3 });
    profiles.push({ type: "circle", x: 40, y: 25, r: 6 });
  }
  const r = eng.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: h, op: "add" },
  ] as any);
  assert.deepEqual(r.errors, {});
  return eng;
}

interface B {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function box(prims: SheetPrim[]): B {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of prims) {
    if (p.t === "line") xs.push(p.a[0], p.b[0]), ys.push(p.a[1], p.b[1]);
    else if (p.t === "circle") xs.push(p.c[0] - p.r, p.c[0] + p.r), ys.push(p.c[1] - p.r, p.c[1] + p.r);
    else if (p.t === "arc") xs.push(p.c[0] - p.r, p.c[0] + p.r), ys.push(p.c[1] - p.r, p.c[1] + p.r);
    else if (p.t === "poly") p.pts.forEach((q) => (xs.push(q[0]), ys.push(q[1])));
    else if (p.t === "tri") p.pts.forEach((q) => (xs.push(q[0]), ys.push(q[1])));
    else xs.push(p.p[0]), ys.push(p.p[1]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Cluster the visible geometry into views by overlapping boxes. */
function views(prims: SheetPrim[]): B[] {
  const vis = prims.filter((p) => p.layer === "VISIBLE");
  const clusters: { b: B; n: number }[] = [];
  for (const p of vis) {
    const b = box([p]);
    const hit = clusters.filter((c) => c.b.x0 <= b.x1 + 0.01 && b.x0 <= c.b.x1 + 0.01 && c.b.y0 <= b.y1 + 0.01 && b.y0 <= c.b.y1 + 0.01);
    const merged = hit.reduce((a, c) => ({ x0: Math.min(a.x0, c.b.x0), y0: Math.min(a.y0, c.b.y0), x1: Math.max(a.x1, c.b.x1), y1: Math.max(a.y1, c.b.y1) }), b);
    for (const c of hit) clusters.splice(clusters.indexOf(c), 1);
    clusters.push({ b: merged, n: 1 });
  }
  return clusters.map((c) => c.b);
}

const near = nearAbs(0.02, true);
const w = (b: B) => b.x1 - b.x0;
const h = (b: B) => b.y1 - b.y0;
const texts = (prims: SheetPrim[], layer?: string) => prims.filter((p) => p.t === "text" && (!layer || p.layer === layer)).map((p: any) => p.s as string);

let example: { sheet: Sheet; dxf: string };

test("drawing DXF: block with holes", () => {
  const eng = block(80, 50, 12, true);
  const sheet = drawingSheet(eng.body, { name: "Mounting block", material: { name: "6061-T6 aluminum", density: 2.7 }, date: "2026-12-04" });
  const dxf = sheetToDXF(sheet);
  example = { sheet, dxf };
  const prims = parseDXFSheet(dxf);
  assert.equal(prims.length, sheet.prims.length);

  // Sheet and scale: an 80 mm part fits B at 2:1 (A needs 1:1).
  assert.equal(sheet.size, "B");
  assert.equal(sheet.scale, 2);
  assert.equal(sheet.scaleLabel, "2:1");

  // Three views, aligned in third-angle projection.
  const vs = views(prims).sort((a, b) => w(b) * h(b) - w(a) * h(a));
  const s = sheet.scale;
  const find = (bw: number, bh: number) => vs.find((v) => Math.abs(w(v) - bw * s) < 0.05 && Math.abs(h(v) - bh * s) < 0.05)!;
  const top = find(80, 50);
  const front = find(80, 12);
  const right = find(50, 12);
  assert.ok(top && front && right, "found the three views");
  near(front.x0, top.x0);
  near(front.x1, top.x1);
  near(front.y0, right.y0);
  near(front.y1, right.y1);
  assert.ok(top.y0 > front.y1, "top view above front");
  assert.ok(right.x0 > front.x1, "right view right of front");
  assert.equal(vs.length, 4, "three views and the isometric");

  // Dimensions and callouts.
  const dim = texts(prims, "DIMENSIONS");
  for (const v of ["80.0", "50.0", "12.0"]) assert.ok(dim.includes(v), `dimension ${v}`);
  assert.ok(dim.includes("4X \u00d86.0"), dim.join("|"));
  assert.ok(dim.includes("\u00d812.0"), dim.join("|"));
  assert.equal(dim.filter((t) => t.includes("\u00d8")).length, 2, "one callout per diameter in the top view");
  assert.ok(prims.some((p) => p.t === "tri" && p.layer === "DIMENSIONS"), "arrowheads");

  // Hidden lines are on their own dashed layer; visible lines are not.
  const hidden = prims.filter((p) => p.layer === "HIDDEN");
  assert.ok(hidden.length >= 8, "hole walls are hidden in the front and right views");
  assert.ok(hidden.every((p) => p.t === "line" || p.t === "arc" || p.t === "poly"));
  assert.match(dxf, /\nLTYPE\n[\s\S]*\nHIDDEN\n/);
  // Holes in the top view are true circles.
  assert.equal(prims.filter((p) => p.t === "circle" && p.layer === "VISIBLE").length, 5);

  // Everything lies inside the border but the zone ticks and labels, which stand in the margin; the title block
  // carries the metadata.
  const bd = box(prims.filter((p) => p.layer === "BORDER"));
  near(bd.x0, 10);
  near(bd.x1, sheet.w - 10);
  near(bd.y1, sheet.h - 10);
  let zones = 0;
  for (const p of prims.filter((q) => q.layer !== "BORDER")) {
    const b = box([p]);
    if (b.x0 >= bd.x0 - 1e-6 && b.x1 <= bd.x1 + 1e-6 && b.y0 >= bd.y0 - 1e-6 && b.y1 <= bd.y1 + 1e-6) continue;
    assert.equal(p.layer, "TITLE", `${p.t} inside border`);
    assert.ok(b.x0 >= 0 && b.y0 >= 0 && b.x1 <= sheet.w && b.y1 <= sheet.h, `${p.t} on the sheet`);
    zones++;
  }
  // A B sheet has 4 columns and 3 rows of zones: ticks and labels on all four sides.
  assert.equal(zones, 2 * 3 + 2 * 2 + 2 * 4 + 2 * 3);
  const title = texts(prims, "TITLE");
  for (const t of ["MOUNTING BLOCK", "6061-T6 ALUMINUM", "2:1", "MM", "2026-12-04", "B", "122.3 g"]) assert.ok(title.includes(t), `title block has ${t}`);

  // Text stays at a constant size on paper: a 4.2 mm em gives capitals 3 mm high, the ASME Y14.2 minimum.
  const sizes = new Set(prims.filter((p) => p.t === "text" && p.layer === "DIMENSIONS").map((p: any) => p.h));
  assert.deepEqual([...sizes], [4.2]);

  // Save one example for a look.
  mkdirSync("test/shots", { recursive: true });
  writeFileSync("test/shots/drawing-example.dxf", dxf);
  writeFileSync("test/shots/drawing-example.pdf", sheetToPDF(sheet, "Mounting block"));
  eng.dispose();
});

test("drawing: no material leaves out material and mass", () => {
  const eng = block(40, 30, 10);
  const sheet = drawingSheet(eng.body, { name: "Plain", date: "2026-01-02" });
  const t = texts(sheet.prims, "TITLE");
  assert.ok(!t.includes("MATERIAL") && !t.includes("MASS"));
  assert.ok(t.includes("PLAIN"));
  eng.dispose();
});

test("drawing: sheet and scale for a meter-long part", () => {
  const eng = block(1000, 600, 400);
  const sheet = drawingSheet(eng.body, { name: "Big", date: "2026-01-02" });
  // 1:5 does not fit on A or B (the right view runs into the title block); 1:6 fits B.
  assert.equal(sheet.scaleLabel, "1:6");
  assert.equal(sheet.size, "B");
  const dim = texts(sheet.prims, "DIMENSIONS");
  for (const v of ["1000.0", "400.0", "600.0"]) assert.ok(dim.includes(v), `dimension ${v}`);
  const vs = views(sheet.prims);
  const bd = box(sheet.prims.filter((p) => p.layer === "BORDER"));
  for (const v of vs) assert.ok(v.x0 > bd.x0 && v.x1 < bd.x1 && v.y0 > bd.y0 && v.y1 < bd.y1);
  eng.dispose();
});

test("drawing: sheet choice from synthetic views", () => {
  const rect = (wd: number, ht: number): Prim[] => [{ t: "poly", pts: [[0, 0], [wd, 0], [wd, ht], [0, ht]], closed: true, layer: "OUTLINE" }];
  const mk = (a: number, b: number, c: number) => ({ top: rect(a, b), front: rect(a, c), right: rect(b, c) });
  assert.equal(layoutSheet(mk(8, 5, 2), { name: "t", date: "x" }).scaleLabel, "20:1");
  assert.equal(layoutSheet(mk(20, 20, 20), { name: "t", date: "x" }).scaleLabel, "5:1");
  // Too big for A and B at the smallest scale falls to C, then D.
  const big = layoutSheet(mk(7000, 3000, 2000), { name: "t", date: "x" });
  assert.ok(["C", "D"].includes(big.size));
  assert.equal(big.scaleLabel, "1:15");
  assert.throws(() => layoutSheet(mk(60000, 30000, 20000), { name: "t", date: "x" }), /too large/);
});

test("number format", () => {
  assert.equal(fmtDim(80), "80");
  assert.equal(fmtDim(12.5), "12.5");
  assert.equal(fmtDim(6.349999), "6.35");
  assert.equal(fmtDim(25.4001), "25.4");
});

test("drawing PDF: structure, page size and text", () => {
  const { sheet } = example;
  const bytes = sheetToPDF(sheet, "Mounting block");
  const text = Buffer.from(bytes).toString("latin1");
  assert.ok(text.startsWith("%PDF-"));
  assert.ok(text.trimEnd().endsWith("%%EOF"));
  assert.match(text, /\/MediaBox \[0 0 1224 792\]/);
  assert.match(text, /\/BaseFont \/Helvetica/);
  // Cross-reference table: every offset points at "n 0 obj".
  const xref = parseInt(/startxref\n(\d+)/.exec(text)![1], 10);
  assert.ok(text.startsWith("xref\n", xref));
  const m = /xref\n0 (\d+)\n/.exec(text.slice(xref))!;
  const count = parseInt(m[1], 10);
  const entries = text.slice(xref + m[0].length).split("\n").slice(0, count);
  assert.equal(entries[0], "0000000000 65535 f ");
  for (let i = 1; i < count; i++) {
    const off = parseInt(entries[i].slice(0, 10), 10);
    assert.ok(text.startsWith(`${i} 0 obj`, off), `object ${i} at ${off}`);
  }
  assert.match(text, /\/Size 9/); // six objects, and the shaded isometric view with its mask
  // Stream length matches.
  const len = parseInt(/\/Length (\d+)/.exec(text)![1], 10);
  const s0 = text.indexOf("stream\n") + 7;
  assert.equal(text.indexOf("endstream") - s0, len);
  // Dimension strings, with the diameter symbol as WinAnsi 0xD8 (octal 330).
  for (const t of ["(80.0)", "(50.0)", "(12.0)", "(4X \\3306.0)", "(\\33012.0)", "(MOUNTING BLOCK)"]) assert.ok(text.includes(t), `PDF has ${t}`);
  assert.ok(text.includes("[") && text.includes("] 0 d"), "dash pattern for hidden lines");
  assert.ok(/ c\n/.test(text), "circles as Beziers");
  near(textWidth("80", 3.5), 3.5 * 1.112, 1e-9);
});

// ---------- dimensions, sections and settings ----------

const XY = { kind: "base", name: "XY" };
/** 80 x 50 x 12 block; four 6 mm holes at (10,10) (70,10) (10,40) (70,40) and a 12 mm hole at (40,25). */
const holeFeatures = (height = 12) => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50), ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })), { type: "circle", x: 40, y: 25, r: 6 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: height, op: "add" },
];
function build(features: any[]): Engine {
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(features as any).errors, {});
  return eng;
}
const textsOf = (prims: SheetPrim[], layer = "DIMENSIONS") => prims.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && p.layer === layer);
const keys = (sheet: Sheet) => sheet.dims.map((d) => d.key).sort();

test("hole positions are dimensioned from two datum edges, baseline and ordinate", () => {
  const eng = build(holeFeatures());
  for (const style of ["baseline", "ordinate"] as const) {
    const sheet = drawingSheet(eng.body, { name: "b", date: "x" }, { dimStyle: style });
    const byKey = new Map(sheet.dims.map((d) => [d.key, d.text]));
    // Distinct x and y of the five holes, measured from the left and bottom edges of the top view, with the count of
    // the holes on each.
    for (const [axis, vals] of [["x", [10, 40, 70]], ["y", [10, 25, 40]]] as const) {
      for (const v of vals) assert.equal(byKey.get(`pos:top:${axis}:${v}`), v === 25 || v === 40 && axis === "x" ? String(v) : `2X ${v}`, `${style} ${axis}=${v}`);
    }
    assert.equal([...byKey.keys()].filter((k) => k.startsWith("pos:")).length, 6, "one dimension per distinct coordinate");
    // The extension line of each x dimension sits at the paper x of a hole center.
    const circles = sheet.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle" && p.layer === "VISIBLE");
    const top = circles.map((c) => c.c);
    for (const v of [10, 40, 70]) {
      const lines = sheet.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.key === `pos:top:x:${v}` && Math.abs(p.a[0] - p.b[0]) < 1e-9);
      assert.ok(lines.length > 0, `${style}: vertical extension line for x=${v}`);
      assert.ok(top.some((c) => lines.some((l) => Math.abs(l.a[0] - c[0]) < 1e-6)), `${style}: extension line of x=${v} passes through a hole center`);
    }
    // Baseline dimensions carry two arrowheads each; ordinate dimensions carry none.
    const tris = (k: string) => sheet.prims.filter((p) => p.t === "tri" && p.key === k).length;
    for (const k of byKey.keys()) if (k.startsWith("pos:")) assert.equal(tris(k), style === "baseline" ? 2 : 0, `${style} arrowheads of ${k}`);
    if (style === "ordinate") assert.ok(textsOf(sheet.prims).some((t) => t.s === "0"), "datum zero");
  }
  eng.dispose();
});

test("no dimension is drawn twice, and no two dimension texts overlap", () => {
  const stepped = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 50, y: 30, w: 100, h: 60, cr: 6 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [rectProfile(60, 60)].map((r) => ({ ...r, x: 35, y: 30 })) },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 15, op: "add" },
    { id: "s3", type: "sketch", name: "s3", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "rect", x: 75, y: 30, w: 30, h: 30 }] },
    { id: "e3", type: "extrude", name: "e3", sketch: "s3", distance: 6, op: "cut" },
  ];
  for (const [name, feats] of [["holes", holeFeatures()], ["stepped", stepped]] as const) {
    const eng = build(feats as any[]);
    for (const opts of [{}, { dimStyle: "ordinate" as const }, { section: true }]) {
      const sheet = drawingSheet(eng.body, { name, date: "x" }, opts);
      assert.equal(new Set(sheet.dims.map((d) => d.key)).size, sheet.dims.length, `${name}: keys are unique`);
      const dimTexts = textsOf(sheet.prims);
      const boxes = dimTexts.map((t) => textBox(t));
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          assert.ok(!(a.x0 < b.x1 - 0.05 && b.x0 < a.x1 - 0.05 && a.y0 < b.y1 - 0.05 && b.y0 < a.y1 - 0.05), `${name} ${JSON.stringify(opts)}: "${dimTexts[i].s}" overlaps "${dimTexts[j].s}"`);
        }
      }
    }
    eng.dispose();
  }
  // A step shows in the front and right views but is dimensioned once; a radius once for all four corners.
  const eng = build(stepped as any[]);
  const sheet = drawingSheet(eng.body, { name: "s", date: "x" });
  assert.equal(sheet.dims.filter((d) => d.key === "step:z:10").length, 1);
  assert.deepEqual(sheet.dims.filter((d) => d.key.startsWith("rad:")).map((d) => d.text), ["4X R6.0"]);
  assert.ok(sheet.dims.some((d) => d.key.startsWith("pocket:z:") || d.key.startsWith("step:z:4")), "pocket depth");
  eng.dispose();
});

test("pocket depth is measured from the surface around the pocket", () => {
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 50, y: 30, w: 100, h: 60 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "rect", x: 50, y: 30, w: 30, h: 20 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 8, op: "cut" },
  ]);
  const sheet = drawingSheet(eng.body, { name: "p", date: "x" });
  assert.equal(sheet.dims.find((d) => d.key === "pocket:z:12")?.text, "8.0");
  eng.dispose();
});

test("hidden, toleranced and annotated dimensions follow the overrides", () => {
  const eng = build(holeFeatures());
  const base = drawingSheet(eng.body, { name: "o", date: "x" });
  assert.ok(base.dims.some((d) => d.key === "overall:x"));
  const sheet = drawingSheet(eng.body, { name: "o", date: "x" }, {
    overrides: {
      "overall:x": { hidden: true },
      "pos:top:x:40": { tol: { sym: 0.05 } },
      "pos:top:x:70": { tol: { upper: 0.2, lower: -0.1 }, prefix: "REF " },
      "pos:top:y:25": { suffix: " TYP" },
    },
  });
  assert.ok(!sheet.dims.some((d) => d.key === "overall:x"), "hidden dimension is not drawn");
  assert.deepEqual(sheet.hiddenDims.map((d) => d.key), ["overall:x"]);
  assert.ok(!sheet.prims.some((p) => p.key === "overall:x"), "no primitive of the hidden dimension");
  const t = (k: string) => textsOf(sheet.prims.filter((p) => p.key === k)).map((x) => x.s);
  assert.deepEqual(t("pos:top:x:40"), ["40 \u00b10.05"]);
  assert.deepEqual(t("pos:top:x:70"), ["2X REF 70", "+0.2", "-0.1"]);
  assert.deepEqual(t("pos:top:y:25"), ["25 TYP"]);
  // Limits are set at the height of the dimension, as ASME Y14.5 asks, and read the same way as the value.
  const main = textsOf(sheet.prims).filter((x) => x.s === "2X REF 70")[0];
  const upper = textsOf(sheet.prims).filter((x) => x.s === "+0.2")[0];
  assert.equal(upper.h, main.h, "limits at the dimension height");
  assert.equal(upper.rot, main.rot, "limits turned with the value");
  // The files carry the same texts.
  const dxf = parseDXFSheet(sheetToDXF(sheet));
  assert.ok(texts(dxf, "DIMENSIONS").includes("40 \u00b10.05"));
  const pdf = Buffer.from(sheetToPDF(sheet)).toString("latin1");
  assert.ok(pdf.includes("(40 \\2610.05)"));
  // Hiding a callout.
  const hid = drawingSheet(eng.body, { name: "o", date: "x" }, { overrides: { "dia:top:12": { hidden: true } } });
  assert.ok(!texts(hid.prims, "DIMENSIONS").includes("\u00d812"));
  assert.ok(hid.hiddenDims.some((d) => d.key === "dia:top:12"));
  eng.dispose();
});

test("section view: hatched cut through the middle of a block with a through hole", () => {
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50), { type: "circle", x: 40, y: 25, r: 6 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ]);
  const sheet = drawingSheet(eng.body, { name: "sec", date: "x" }, { section: true });
  const s = sheet.scale;
  const hatch = sheet.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "HATCH");
  assert.ok(hatch.length > 10, `hatch lines: ${hatch.length}`);
  // Two solid strips (34 mm either side of the 12 mm hole), each 12 mm tall.
  const vs = views(sheet.prims).filter((b) => Math.abs(h(b) - 12 * s) < 0.05 && Math.abs(w(b) - 34 * s) < 0.05).sort((a, b) => a.x0 - b.x0);
  assert.equal(vs.length, 2, "two strips of the section outline");
  near(vs[1].x0 - vs[0].x1, 12 * s);
  near(vs[0].y0, vs[1].y0);
  const inside = (p: Prim, b: B) => { const q = box([p]); return q.x0 >= b.x0 - 1e-6 && q.x1 <= b.x1 + 1e-6 && q.y0 >= b.y0 - 1e-6 && q.y1 <= b.y1 + 1e-6; };
  for (const l of hatch) assert.ok(vs.some((b) => inside(l, b)), "every hatch line lies inside a solid strip, none across the hole");
  assert.ok(vs.every((b) => hatch.filter((l) => inside(l, b)).length > 4), "both strips are hatched");
  // 45 degree lines.
  for (const l of hatch) near(Math.abs((l.b[1] - l.a[1]) / (l.b[0] - l.a[0])), 1, 1e-6);
  // Label, cutting line in the top view at mid depth, with its two A marks.
  const title = texts(sheet.prims, "TITLE");
  assert.ok(title.includes("SECTION A-A"));
  const cutting = sheet.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "CUTTING");
  assert.ok(cutting.length > 3);
  const topView = views(sheet.prims).find((b) => Math.abs(w(b) - 80 * s) < 0.05 && Math.abs(h(b) - 50 * s) < 0.05)!;
  const cutY = cutting.filter((l) => Math.abs(l.a[1] - l.b[1]) < 1e-9).map((l) => l.a[1]);
  near(cutY[0], topView.y0 + 25 * s);
  assert.equal(texts(sheet.prims, "CUTTING").filter((t) => t === "A").length, 2);
  // Without the section toggle the front view is the plain view with hidden lines and no hatching.
  const plain = drawingSheet(eng.body, { name: "sec", date: "x" });
  assert.equal(plain.prims.filter((p) => p.layer === "HATCH").length, 0);
  assert.ok(plain.prims.some((p) => p.layer === "HIDDEN"));
  const svg = sheetToSVG(sheet);
  assert.ok(svg.startsWith("<svg") && svg.includes("SECTION A-A"));
  eng.dispose();
});

test("inch units give inches alone, with no millimeters in brackets", () => {
  const eng = build(holeFeatures());
  const sheet = drawingSheet(eng.body, { name: "i", date: "x", holes: [{ dia: 6, aux: [], lines: ["\u00d86 THRU"] }] }, { units: "inch", decimals: 3 });
  const byKey = new Map(sheet.dims.map((d) => [d.key, d.text]));
  assert.equal(byKey.get("overall:x"), "3.15");
  assert.equal(byKey.get("overall:z"), ".472");
  assert.equal(byKey.get("pos:top:x:10"), "2X .394");
  assert.equal(byKey.get("dia:top:6"), "4X \u00d8.236 THRU");
  assert.equal(byKey.get("dia:top:12"), "\u00d8.472");
  assert.ok(texts(sheet.prims, "TITLE").includes("IN"));
  assert.ok(sheet.dims.every((d) => !d.text.includes("[")), "nothing in brackets");
  const d0 = drawingSheet(eng.body, { name: "i", date: "x" }, { decimals: 0 });
  assert.equal(d0.dims.find((d) => d.key === "overall:x")?.text, "80");
  eng.dispose();
});

test("keys are stable when an unrelated feature changes", () => {
  const a = build(holeFeatures());
  const keysA = keys(drawingSheet(a.body, { name: "k", date: "x" }));
  a.dispose();
  // A taller part and an added boss: the hole dimensions keep their keys.
  const feats = [...holeFeatures(20),
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "rect", x: 25, y: 25, w: 14, h: 14 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 5, op: "add" }];
  const b = build(feats);
  const keysB = keys(drawingSheet(b.body, { name: "k", date: "x" }));
  b.dispose();
  for (const k of keysA) assert.ok(keysB.includes(k), `${k} survives`);
  assert.ok(keysB.length > keysA.length, "the boss adds dimensions of its own");
  // An override made on the first part still applies to the second.
  const c = build(feats);
  const ov = drawingSheet(c.body, { name: "k", date: "x" }, { overrides: { "pos:top:x:40": { hidden: true } } });
  assert.ok(!ov.dims.some((d) => d.key === "pos:top:x:40") && ov.hiddenDims.some((d) => d.key === "pos:top:x:40"));
  c.dispose();
});

test("sheet sizes: ISO A3, fixed scale, and a fixed sheet that is too small", () => {
  const eng = build(holeFeatures());
  const a3 = drawingSheet(eng.body, { name: "z", date: "x" }, { sheet: "A3" });
  assert.equal(a3.size, "A3");
  near(a3.w, 420, 1e-9);
  assert.ok(a3.fits);
  const s1 = drawingSheet(eng.body, { name: "z", date: "x" }, { scale: 1 });
  assert.equal(s1.scaleLabel, "1:1");
  assert.equal(s1.size, "A");
  const tiny = drawingSheet(eng.body, { name: "z", date: "x" }, { sheet: "A4", scale: 10 });
  assert.equal(tiny.fits, false);
  assert.equal(drawingOf({ views: { front: false } as any }).views.top, true);
  eng.dispose();
});

// ---------- callout placement, chamfers, threads and the section plane ----------

/** Stepped part: filleted base, boss, pocket, four blind tapped holes and two blind holes. */
const steppedFull = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 50, y: 30, w: 100, h: 60, cr: 6 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "rect", x: 35, y: 30, w: 60, h: 60 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 15, op: "add" },
  { id: "s3", type: "sketch", name: "s3", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "rect", x: 75, y: 30, w: 30, h: 30 }] },
  { id: "e3", type: "extrude", name: "e3", sketch: "s3", distance: 6, op: "cut" },
  { id: "s4", type: "sketch", name: "s4", plane: { kind: "base", name: "XY", offset: 25 }, profiles: [[20, 15], [20, 45], [45, 15], [45, 45]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })) },
  { id: "e4", type: "extrude", name: "e4", sketch: "s4", distance: 12, op: "cut" },
  { id: "s5", type: "sketch", name: "s5", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "circle", x: 90, y: 10, r: 2.5 }, { type: "circle", x: 90, y: 50, r: 2.5 }] },
  { id: "e5", type: "extrude", name: "e5", sketch: "s5", distance: 6, op: "cut" },
];
const discFeatures = () => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "slot", x1: -15, y1: 0, x2: 15, y2: 0, r: 4 }, { type: "circle", x: 0, y: 28, r: 5 }, { type: "circle", x: 0, y: -28, r: 5 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 10, op: "cut" },
];
/** Chamfer the four top edges of the boss (z = 25) of the stepped part; returns the feature list. */
function withChamfer(eng: Engine, feats: any[], distance: number): any[] {
  const r = eng.rebuild(feats as any);
  const top = r.edges.filter((e: any) => !e.seam && e.type === "LINE" && Math.abs(e.m[2] - 25) < 1e-6);
  assert.equal(top.length, 4);
  const sig = (e: any) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
  return [...feats, { id: "c", type: "chamfer", name: "c", distance, edges: top.map(sig) }];
}

type Sg = [[number, number], [number, number]];
function segsOfPrims(prims: SheetPrim[]): Sg[] {
  const out: Sg[] = [];
  for (const p of prims) if (p.t === "line") out.push([p.a, p.b]);
  return out;
}
/** Samples along a segment lie inside the box (touching counts). */
function segInBox(sg: Sg, b: { x0: number; y0: number; x1: number; y1: number }): boolean {
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const x = sg[0][0] + (sg[1][0] - sg[0][0]) * t;
    const y = sg[0][1] + (sg[1][1] - sg[0][1]) * t;
    if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) return true;
  }
  return false;
}
const crossSeg = (a: Sg, b: Sg) => {
  const o = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(b[0], b[1], a[0]) * o(b[0], b[1], a[1]) < -1e-9 && o(a[0], a[1], b[0]) * o(a[0], a[1], b[1]) < -1e-9;
};

test("callouts stay clear of dimension lines, dimension texts, other callouts and voids", () => {
  const holesMeta = { holes: [{ dia: 6, aux: [], lines: ["M6x1 X 12 DEEP", "Ø5 DRILL X 14 DEEP"] }] };
  const cases: [string, any[], any, boolean][] = [
    ["block", holeFeatures(), {}, false],
    ["stepped", steppedFull(), holesMeta, true],
    ["disc", discFeatures(), {}, false],
  ];
  for (const [name, feats, extra, chamfer] of cases) {
    const eng = new Engine();
    const list = chamfer ? withChamfer(eng, feats, 1.5) : feats;
    assert.deepEqual(eng.rebuild(list as any).errors, {});
    for (const opts of [{}, { dimStyle: "ordinate" as const }, { section: true, sectionAxis: "x" as const, sectionOffset: 7 }]) {
      const sheet = drawingSheet(eng.body, { name, date: "x", ...extra, chamfers: chamfer ? [{ distance: 1.5, count: 4 }] : undefined }, opts);
      const isCall = (k?: string) => !!k && /^(dia|rad|chamfer):/.test(k);
      const callKeys = [...new Set(sheet.prims.map((p) => p.key).filter(isCall))] as string[];
      assert.ok(callKeys.length >= 2, `${name}: callouts present`);
      for (const k of callKeys) {
        const mine = sheet.prims.filter((p) => p.key === k);
        const myTexts = textsOf(mine).map(textBox);
        const others = sheet.prims.filter((p) => p.key !== k && p.layer === "DIMENSIONS");
        const label = `${name} ${JSON.stringify(opts)} ${k}`;
        for (const sg of segsOfPrims(others)) for (const b of myTexts) assert.ok(!segInBox(sg, b), `${label}: text on a dimension or extension line`);
        for (const t of textsOf(others)) for (const b of myTexts) {
          const o = textBox(t);
          assert.ok(!(b.x0 < o.x1 - 0.05 && o.x0 < b.x1 - 0.05 && b.y0 < o.y1 - 0.05 && o.y0 < b.y1 - 0.05), `${label}: text overlaps "${t.s}"`);
        }
        // A leader from a hole inside the part may cross an extension line on its way out; more than two is a defect.
        let crossings = 0;
        for (const sg of segsOfPrims(mine)) for (const o of segsOfPrims(others)) if (crossSeg(sg, o)) crossings++;
        assert.ok(crossings <= 2, `${label}: leader crosses ${crossings} dimension lines`);
        for (const t of textsOf(others)) for (const sg of segsOfPrims(mine)) assert.ok(!segInBox(sg, textBox(t)), `${label}: leader runs through "${t.s}"`);
        // Text stays out of holes and slots: its center is not inside any visible circle or slot end. The outline of the
        // disc (radius 40) is the edge of the part, not a hole: a callout may stand on the face of the part.
        const vis = sheet.prims.filter((p) => p.layer === "VISIBLE" && !(name === "disc" && p.t === "circle" && Math.abs(p.r - 40 * sheet.scale) < 1e-6));
        for (const b of myTexts) {
          const cx = (b.x0 + b.x1) / 2;
          const cy = (b.y0 + b.y1) / 2;
          for (const p of vis) {
            if (p.t === "circle" || p.t === "arc") assert.ok(Math.hypot(cx - p.c[0], cy - p.c[1]) > p.r, `${label}: text inside a circle`);
          }
        }
      }
    }
    // The slot callout stays outside the slot: no text center falls between the slot arcs.
    if (name === "disc") {
      const sheet = drawingSheet(eng.body, { name, date: "x" });
      const arcs = sheet.prims.filter((p): p is Extract<Prim, { t: "arc" }> => p.t === "arc" && p.layer === "VISIBLE" && Math.abs(p.r - 4 * sheet.scale) < 1e-6);
      assert.equal(arcs.length, 2);
      const xs = arcs.map((a) => a.c[0]);
      const slot = { x0: Math.min(...xs) - 4 * sheet.scale, x1: Math.max(...xs) + 4 * sheet.scale, y0: arcs[0].c[1] - 4 * sheet.scale, y1: arcs[0].c[1] + 4 * sheet.scale };
      for (const t of textsOf(sheet.prims.filter((p) => p.key === "rad:4"))) {
        const b = textBox(t);
        assert.ok(!(b.x0 < slot.x1 && slot.x0 < b.x1 && b.y0 < slot.y1 && slot.y0 < b.y1), "R4 text outside the slot");
      }
    }
    eng.dispose();
  }
});

test("chamfer callout: one per size with a count, stable key, overrides", () => {
  const eng = new Engine();
  const list = withChamfer(eng, steppedFull(), 1.5);
  assert.deepEqual(eng.rebuild(list as any).errors, {});
  const chamfers = chamferNotes(list as any);
  assert.deepEqual(chamfers, [{ distance: 1.5, count: 4 }]);
  const sheet = drawingSheet(eng.body, { name: "c", date: "x", chamfers });
  assert.deepEqual(sheet.dims.filter((d) => d.key.startsWith("chamfer:")).map((d) => [d.key, d.text]), [["chamfer:1.5", "4X 1.5 X 45°"]]);
  const pdf = Buffer.from(sheetToPDF(sheet)).toString("latin1");
  assert.ok(pdf.includes("(4X 1.5 X 45\\260)"), "degree sign in the PDF");
  const inch = drawingSheet(eng.body, { name: "c", date: "x", chamfers }, { units: "inch", decimals: 3 });
  assert.equal(inch.dims.find((d) => d.key === "chamfer:1.5")?.text, "4X .059 X 45°");
  const ov = drawingSheet(eng.body, { name: "c", date: "x", chamfers }, { overrides: { "chamfer:1.5": { tol: { sym: 0.1 }, suffix: " TYP" } } });
  assert.equal(ov.dims.find((d) => d.key === "chamfer:1.5")?.text, "4X 1.5 ±0.1 X 45° TYP");
  const hid = drawingSheet(eng.body, { name: "c", date: "x", chamfers }, { overrides: { "chamfer:1.5": { hidden: true } } });
  assert.ok(!hid.dims.some((d) => d.key === "chamfer:1.5") && hid.hiddenDims.some((d) => d.key === "chamfer:1.5"));
  // A chamfer size with no 45 degree line in any view gets no callout; nothing is drawn for a suppressed feature.
  assert.deepEqual(chamferNotes([{ type: "chamfer", suppressed: true, distance: 2, edges: [1] } as any]), []);
  eng.dispose();
});

test("tapped hole callout carries the thread designation and depth", () => {
  const eng = build(steppedFull());
  const notes = holeNotes([{ id: "h", type: "hole", kind: "tapped", positions: [[20, 15]], diameter: 6, thread: "M8x1.25", threadDepth: 10, depth: 12, throughAll: false } as any]);
  const sheet = drawingSheet(eng.body, { name: "t", date: "x", holes: notes });
  assert.equal(sheet.dims.find((d) => d.key === "dia:top:6")?.text, `4X M8X1.25 ${DEPTH} 10.0`);
  // The depth symbol is drawn as lines, so the second line reaches the sheet as two runs of text.
  const runs = textsOf(sheet.prims).map((t) => t.s);
  assert.ok(runs.includes("Ø6.0") && runs.includes("12.0"), runs.join(" | "));
  eng.dispose();
});

test("hole callouts: features of one drill size keep their own callouts; a plain hole the size of a counterbore keeps its own", () => {
  const eng = new Engine();
  const hole = (id: string, kind: string, pos: number[][], extra: object = {}) => ({ id, type: "hole", name: id, face: { c: [0, 0, 12], n: [0, 0, 1] }, positions: pos, ...defaultHole(kind as any, "iso", "M5", "normal"), throughAll: true, ...extra });
  const feats: any[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }, { type: "circle", x: 30, y: 0, r: 5 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
    hole("cb", "counterbore", [[-30, 15], [-30, -15]], { cboreDia: 10, cboreDepth: 5 }),
    hole("cs", "countersink", [[0, 15]]),
  ];
  assert.deepEqual(eng.rebuild(feats).errors, {});
  const notes = holeNotes(feats);
  const sheet = drawingSheet(eng.body, { name: "t", date: "x", holes: notes }, drawingOf(), inventory(eng.body, eng.recognizeHoles()));
  const text = (key: string) => sheet.dims.find((d) => d.key === key)?.text;
  // The two counterbores and the countersink share the Ø5.5 drill, and each keeps its own second line.
  const five = sheet.dims.filter((d) => d.key.startsWith("dia:top:5.5")).map((d) => d.text).sort();
  assert.deepEqual(five, ["2X Ø5.5 THRU", "Ø5.5 THRU"]);
  const runs = textsOf(sheet.prims).map((t) => t.s);
  // The counterbore line (its depth symbol is drawn as lines) and the countersink line.
  assert.equal(runs.filter((s) => s === "Ø10.0").length, 2, runs.join(" | "));
  assert.ok(runs.includes("Ø11.2 X 90°"), runs.join(" | "));
  // The sketched Ø10 hole is called out, though Ø10 is also the counterbore of the other holes.
  assert.equal(text("dia:top:10"), "Ø10.0");
  eng.dispose();
});

// The callouts in the top view of a plate 100 x 60 x 20 with the features given, built and drawn as the app does.
const plateCallouts = (more: any[], st: any = {}): string[] => {
  const eng = new Engine();
  const feats: any[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
    ...more,
  ];
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  const meta = partDrawingMeta("p", undefined, feats, r.threads);
  const sheet = drawingSheet(eng.body, meta, { tolStyle: "block", decimals: 2, ...st }, inventory(eng.body, eng.recognizeHoles()));
  eng.dispose();
  return sheet.dims.filter((d) => d.key.startsWith("dia:top:")).map((d) => d.text).sort();
};
const holeOn = (id: string, kind: string, standard: string, size: string, positions: number[][], extra: object = {}) =>
  ({ id, type: "hole", name: id, face: { c: [0, 0, 20], n: [0, 0, 1] }, positions, ...defaultHole(kind as any, standard as any, size, "normal"), ...extra });
// Circles cut into the top of the plate, 8 mm deep or through all.
const cutCircles = (id: string, at: number[][], r: number, through: boolean) => [
  { id: `s${id}`, type: "sketch", name: id, plane: { kind: "base", name: "XY", offset: 20 }, profiles: at.map(([x, y]) => ({ type: "circle", x, y, r })) },
  { id, type: "extrude", name: id, sketch: `s${id}`, op: "cut", distance: 8, ...(through ? { throughAll: true } : {}) },
];

test("hole callouts: the name of an inch thread is not a length, with a count before it or without", () => {
  const quarter = (at: number[][]) => [holeOn("h", "tapped", "inch", "1/4", at, { thread: "1/4-20 UNC", throughAll: true })];
  for (const units of ["inch", "mm"]) {
    assert.deepEqual(plateCallouts(quarter([[-20, 0], [20, 0]]), { units }), ["2X 1/4-20 UNC THRU"]);
    assert.deepEqual(plateCallouts(quarter([[0, 0]]), { units }), ["1/4-20 UNC THRU"]);
    for (const thread of ["10-32 UNF", "1 1/2-6 UNC", "1-8 UNC"]) assert.deepEqual(plateCallouts([holeOn("h", "tapped", "inch", "1/4", [[-20, 0], [20, 0]], { thread, throughAll: true })], { units }), [`2X ${thread} THRU`]);
  }
});

test("hole callouts: holes of one diameter with another depth or a thread keep apart", () => {
  const at = { throughAll: false, flatBottom: true };
  // Two Hole features of one drill size, through and blind.
  const clear = [holeOn("a", "simple", "iso", "M6", [[-30, 0]], { throughAll: true }), holeOn("b", "simple", "iso", "M6", [[30, 0], [30, 20]], { ...at, depth: 8 })];
  assert.deepEqual(plateCallouts(clear), [`2X Ø6.60 ${DEPTH} 8.00 FLAT BTM`, "Ø6.60 THRU"]);
  // A tapped hole and a plain hole of the size of its drill, made by the Hole tool or cut from a sketch.
  const tapped = holeOn("t", "tapped", "iso", "M8", [[-30, 0]], { throughAll: true });
  const plain = holeOn("p", "simple", "iso", "M8", [[30, 0]], { diameter: 6.8, throughAll: true });
  for (const feats of [[tapped, plain], [plain, tapped], [tapped, ...cutCircles("c", [[30, 0]], 3.4, true)]])
    assert.deepEqual(plateCallouts(feats), ["M8X1.25 THRU", "Ø6.80 THRU"]);
  // Circles cut from a sketch: the callout gives the end of the hole only where the diameter does not tell them apart.
  const through = cutCircles("c", [[-30, 0], [-30, 20]], 3, true);
  const blind = cutCircles("d", [[30, 0]], 3, false);
  assert.deepEqual(plateCallouts([...through, ...blind]), ["2X Ø6.00 THRU", `Ø6.00 ${DEPTH} 8.00`]);
  assert.deepEqual(plateCallouts(through), ["2X Ø6.00"]);
  assert.deepEqual(plateCallouts(blind), ["Ø6.00"]);
});

test("hole callouts: the copies of a pattern take the callout of the hole they copy", () => {
  const tapped = holeOn("t", "tapped", "iso", "M8", [[-30, 0]], { throughAll: true });
  const plain = holeOn("p", "simple", "iso", "M8", [[30, 20]], { diameter: 6.8, throughAll: true });
  const pattern = { id: "pt", type: "pattern", name: "pt", kind: "linear", source: "t", axis: "x", count: 3, spacing: 20 };
  assert.deepEqual(plateCallouts([tapped, pattern, plain]), ["3X M8X1.25 THRU", "Ø6.80 THRU"]);
});

test("section plane: axis and offset choose the replaced view, the cut and the cutting line", () => {
  assert.equal(drawingOf({}).sectionAxis, "y");
  assert.equal(drawingOf({}).sectionOffset, 0);
  const eng = build(steppedFull());
  const cuttingOf = (sheet: Sheet) => sheet.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "CUTTING");
  // Reference: the top view box, to place model coordinates on paper.
  for (const [axis, offset, model] of [["y", 0, 30], ["y", 15, 45], ["x", 0, 50], ["x", -10, 40]] as const) {
    const sheet = drawingSheet(eng.body, { name: "s", date: "x" }, { section: true, sectionAxis: axis, sectionOffset: offset });
    assert.equal(sheet.section?.axis, axis);
    near(sheet.section!.offset, offset);
    const s = sheet.scale;
    const topBox = views(sheet.prims).find((b) => Math.abs(w(b) - 100 * s) < 0.05 && Math.abs(h(b) - 60 * s) < 0.05)!;
    const cut = cuttingOf(sheet);
    const long = cut.filter((l) => (axis === "y" ? Math.abs(l.a[1] - l.b[1]) < 1e-9 && Math.abs(l.a[0] - l.b[0]) > 1 : Math.abs(l.a[0] - l.b[0]) < 1e-9 && Math.abs(l.a[1] - l.b[1]) > 1));
    assert.ok(long.length > 2, `${axis}${offset}: chain line`);
    // The chain line sits at the model coordinate of the plane in the top view.
    near(axis === "y" ? long[0].a[1] : long[0].a[0], axis === "y" ? topBox.y0 + model * s : topBox.x0 + model * s);
    // Arrows: toward +y (up) for a y cut, toward -x (left) for an x cut; two A marks.
    const tris = sheet.prims.filter((p): p is Extract<SheetPrim, { t: "tri" }> => p.t === "tri" && p.layer === "CUTTING");
    assert.equal(tris.length, 2);
    for (const t of tris) {
      const [tip, b1, b2] = t.pts;
      const bm: [number, number] = [(b1[0] + b2[0]) / 2, (b1[1] + b2[1]) / 2];
      if (axis === "y") assert.ok(tip[1] > bm[1] + 1);
      else assert.ok(tip[0] < bm[0] - 1);
    }
    assert.equal(texts(sheet.prims, "CUTTING").filter((t) => t === "A").length, 2);
    assert.ok(texts(sheet.prims, "TITLE").includes("SECTION A-A"));
    assert.ok(sheet.prims.filter((p) => p.layer === "HATCH").length > 10, "hatching");
    // The section label sits under the replaced view (ASME Y14.3): the front view for y, the right view for x. The
    // section has the scale of the sheet, so the label gives no scale.
    const lab = sheet.prims.find((p) => p.t === "text" && p.s === "SECTION A-A") as Extract<SheetPrim, { t: "text" }>;
    const hatch = box(sheet.prims.filter((p) => p.layer === "HATCH"));
    assert.ok(Math.abs(lab.p[0] - (hatch.x0 + hatch.x1) / 2) < 0.5, `${axis}: label centered under the section view`);
    assert.ok(textBox(lab).y1 < hatch.y0, "label under the section view");
    assert.ok(!texts(sheet.prims, "TITLE").some((t) => t.startsWith("SCALE ")), "no scale under the section");
  }
  // The section content differs: at y = 45 the blind holes show as cut; at x = 40 the boss is solid.
  const sy = drawingSheet(eng.body, { name: "s", date: "x" }, { section: true, sectionAxis: "y", sectionOffset: 15 });
  const sx = drawingSheet(eng.body, { name: "s", date: "x" }, { section: true, sectionAxis: "x", sectionOffset: -10 });
  assert.ok(sy.prims.filter((p) => p.layer === "HATCH").length !== sx.prims.filter((p) => p.layer === "HATCH").length);
  // Offsets beyond the part are clamped inside the bounding box.
  const far = drawingSheet(eng.body, { name: "s", date: "x" }, { section: true, sectionAxis: "x", sectionOffset: 500 });
  assert.ok(far.section!.offset < 50 && far.section!.offset > 49, `clamped ${far.section!.offset}`);
  near(far.section!.limit, far.section!.offset, 1e-9);
  assert.ok(far.prims.some((p) => p.layer === "HATCH"));
  // With the replaced view hidden there is no section drawing and no failure.
  const none = drawingSheet(eng.body, { name: "s", date: "x" }, { section: true, sectionAxis: "x", views: { right: false } as any });
  assert.equal(none.prims.filter((p) => p.layer === "HATCH").length, 0);
  eng.dispose();
});

const lineOf = (p: SheetPrim) => p as Extract<SheetPrim, { t: "line" }>;

test("ordinates: a count on a shared ordinate, the overall size as the last one, and jogs for close ones", () => {
  const eng = build(holeFeatures());
  const sheet = drawingSheet(eng.body, { name: "o", date: "x" });
  const byKey = new Map(sheet.dims.map((d) => [d.key, d.text]));
  assert.equal(byKey.get("pos:top:x:10"), "2X 10.0", "two holes on x = 10");
  assert.equal(byKey.get("pos:top:x:40"), "40.0");
  // The overall width is the last ordinate of the set above the top view: no arrowheads, and its line in that set.
  assert.equal(byKey.get("overall:x"), "80.0");
  assert.equal(sheet.prims.filter((p) => p.t === "tri" && p.key === "overall:x").length, 0);
  const tops = (k: string) => Math.max(...sheet.prims.filter((p) => p.t === "line" && p.key === k).map((p) => Math.max(lineOf(p).a[1], lineOf(p).b[1])));
  near(tops("overall:x"), tops("pos:top:x:10"), 1e-6);
  eng.dispose();
  // Two holes a millimeter apart: their ordinates spread and their extension lines jog, and no texts meet.
  const close = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50), { type: "circle", x: 10, y: 10, r: 0.4 }, { type: "circle", x: 11, y: 40, r: 0.4 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
  ]);
  const sh = drawingSheet(close.body, { name: "c", date: "x" });
  const slanted = (k: string) => sh.prims.some((p) => p.t === "line" && p.key === k && Math.abs(p.a[0] - p.b[0]) > 0.1 && Math.abs(p.a[1] - p.b[1]) > 0.1);
  assert.ok(slanted("pos:top:x:10") && slanted("pos:top:x:11"), "both extension lines jog");
  const boxes = textsOf(sh.prims).map((t) => textBox(t));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    assert.ok(!(a.x0 < b.x1 - 0.05 && b.x0 < a.x1 - 0.05 && a.y0 < b.y1 - 0.05 && b.y0 < a.y1 - 0.05), "dimension texts do not overlap");
  }
  close.dispose();
});

test("ordinates: an extension line starts at the outline where the feature stands short of the view edge", () => {
  // An L seen from its end: the top of the upright leg stands far from the side where the heights are given.
  const YZ = { kind: "base", name: "YZ" };
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: YZ, profiles: [{ type: "poly", pts: [[0, 0], [29.8, 0], [29.8, 3.4], [3.4, 3.4], [3.4, 23.76], [0, 23.76]] }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 25, op: "add" },
  ]);
  const sh = drawingSheet(eng.body, { name: "l", date: "x" });
  const d = sh.dims.find((q) => q.text === "23.8"); // 23.76 in the X.X class
  assert.ok(d, sh.dims.map((q) => q.text).join(" "));
  const frame = sh.frames.find((f) => f.name === d.grp?.slice(5));
  assert.ok(frame, d.grp);
  // The paper height of the top of the leg, and the visible line along it.
  const ends = (p: SheetPrim) => [lineOf(p).a, lineOf(p).b];
  const top = sh.prims.filter((p) => p.t === "line" && p.layer === "VISIBLE" && p.grp === d.grp && ends(p).every((q) => Math.abs(q[1] - frame.box.y1) < 1e-3));
  assert.equal(top.length, 1, "the top of the leg");
  const leg = ends(top[0]).map((q) => q[0]);
  // The extension line runs at that height, from just beside the leg.
  const ext = sh.prims.filter((p) => p.t === "line" && p.key === d.key);
  const xs = ext.flatMap((p) => ends(p).filter((q) => Math.abs(q[1] - frame.box.y1) < 1e-3).map((q) => q[0]));
  const side = Math.min(...xs) > Math.max(...leg) ? 1 : -1;
  const near = side > 0 ? Math.min(...xs) - Math.max(...leg) : Math.min(...leg) - Math.max(...xs);
  assert.ok(near > 0 && near < 2, `the extension line starts ${near} mm from the leg`);
  eng.dispose();
});

test("slots: one center, one length and one width for each size, with full radii", () => {
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50)] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [15, 35].map((y) => ({ type: "slot", x1: 25, y1: y, x2: 35, y2: y, r: 5 })) },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 3, op: "cut" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const sheet = drawingSheet(eng.body, { name: "p", date: "x" }, {}, inv);
  const byKey = new Map(sheet.dims.map((d) => [d.key, d.text]));
  assert.equal(byKey.get("pos:top:x:30"), "2X 30", "the centers of the two slots");
  assert.equal(byKey.get("pos:top:y:15"), "15");
  assert.equal(byKey.get("pos:top:y:35"), "35");
  assert.ok(!byKey.has("pos:top:x:25") && !byKey.has("pos:top:x:35"), "no positions of the end arcs");
  assert.equal(byKey.get("slot:top:20x10:x"), "2X 20");
  assert.equal(byKey.get("slot:top:20x10:y"), "2X 10");
  assert.equal(byKey.get("rad:5"), "4X R", "the ends are full radii, sized by the width");
  // The sizes are linear dimensions with arrowheads; the check finds every face placed.
  assert.equal(sheet.prims.filter((p) => p.t === "tri" && p.key === "slot:top:20x10:x").length, 2);
  assert.deepEqual(gapsOf(inv, sheet.cover).map((g) => g.text), []);
  eng.dispose();
});

test("bolt circle: a diameter and an angle place the holes; a round part takes its size from its diameter", () => {
  const holes = [0, 72, 144, 216, 288].map((a) => ({ type: "circle", x: 40 * Math.cos((a * Math.PI) / 180), y: 40 * Math.sin((a * Math.PI) / 180), r: 2.5 }));
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 50 }, { type: "circle", x: 0, y: 0, r: 15 }, ...holes] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "f", date: "x" };
  const sheet = drawingSheet(eng.body, meta, {}, inv);
  const byKey = new Map(sheet.dims.map((d) => [d.key, d.text]));
  assert.equal(byKey.get("bca:top:80"), "5X 72\u00b0");
  assert.equal(byKey.get("bc:top:80"), "\u00d880");
  assert.equal(byKey.get("dia:top:100"), "\u00d8100");
  assert.ok(![...byKey.keys()].some((k) => k.startsWith("pos:top:")), `no linear positions: ${[...byKey.keys()].join(" ")}`);
  assert.ok(!byKey.has("overall:x") && !byKey.has("overall:y"), "the outer diameter gives the size");
  assert.equal(sheet.cover.polar?.length, 1);
  near(sheet.cover.polar![0].R, 40, 1e-6);
  // The bolt circle is a center line; each hole has a radial center line in place of a cross.
  assert.ok(sheet.prims.some((p) => p.t === "arc" && p.layer === "CENTER"));
  assert.deepEqual(gapsOf(inv, sheet.cover).map((g) => g.text), []);
  // Without the angle the holes are not placed.
  const hid = drawingSheet(eng.body, meta, { overrides: { "bca:top:80": { hidden: true } } }, inv);
  assert.ok(gapsOf(inv, hid.cover).some((g) => g.text.includes("position not given")));
  eng.dispose();
});

test("bolt circles sharing a rim: each angle dimension stands on an arc of its own, clear of the other's label", () => {
  const ring = (R: number, n: number, r: number) => Array.from({ length: n }, (_, i) => ({ type: "circle", x: R * Math.cos((2 * Math.PI * i) / n), y: R * Math.sin((2 * Math.PI * i) / n), r }));
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 50 }, { type: "circle", x: 0, y: 0, r: 15 }, ...ring(40, 5, 2.5), ...ring(28, 6, 1.5)] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const sheet = drawingSheet(eng.body, { name: "f", date: "x" }, {}, inv);
  const radii = ["bca:top:80", "bca:top:56"].map((k) => sheet.prims.filter((p) => p.t === "arc" && p.key === k).map((p: any) => p.r)[0]);
  assert.ok(radii.every((r) => r !== undefined), "both angles drawn");
  assert.ok(Math.abs(radii[0] - radii[1]) >= 4, `arcs apart: ${radii.join(" ")}`);
  eng.dispose();
});

test("the angle of a bolt circle stays on the sheet, on an arc inside the part where there is no room beyond the rim", () => {
  const ring = (a0: number, n: number, R: number, r: number) => Array.from({ length: n }, (_, i) => ((a0 + (360 / n) * i) * Math.PI) / 180).map((a) => ({ type: "circle", x: R * Math.cos(a), y: R * Math.sin(a), r }));
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 50 }, { type: "circle", x: 0, y: 0, r: 10 }, ...ring(0, 6, 38, 3), ...ring(22.5, 3, 22, 2)] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const sheet = drawingSheet(eng.body, { name: "f", date: "x" }, {}, inventory(eng.body, eng.recognizeHoles()));
  const arcs = (key: string) => sheet.prims.filter((p): p is Extract<SheetPrim, { t: "arc" }> => p.t === "arc" && p.key === key);
  for (const key of ["bca:top:76", "bca:top:44"]) {
    assert.ok(arcs(key).length, `${key} drawn`);
    for (const p of arcs(key)) {
      for (let i = 0; i <= 20; i++) {
        const a = ((p.a0 + ((p.a1 - p.a0) * i) / 20) * Math.PI) / 180;
        const [x, y] = [p.c[0] + p.r * Math.cos(a), p.c[1] + p.r * Math.sin(a)];
        assert.ok(x > 10 && y > 10 && x < sheet.w - 10 && y < sheet.h - 10, `${key} at ${x.toFixed(1)}, ${y.toFixed(1)} on ${sheet.w} x ${sheet.h}`);
      }
    }
  }
  assert.ok(Math.abs(arcs("bca:top:76")[0].r - arcs("bca:top:44")[0].r) >= 4, "arcs apart");
  eng.dispose();
});

test("a new drawing draws the fewest views that call out the part; a drawing with its own views keeps them", () => {
  const meta = { name: "t", date: "x" };
  const on = (q: Sheet) => Object.entries(q.views!).filter(([, b]) => b).map(([k]) => k).join(",");
  const plate = (more: any[]) => [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50)] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
    ...more,
  ];
  const parts: [string, any[], string][] = [
    // The top view places the holes and the front view gives the height, for a plate and for a block.
    ["plate", holeFeatures(6), "front,top,iso"],
    ["block", holeFeatures(30), "front,top,iso"],
    // A hole along x: the right view shows the hole round and the width of the plate.
    ["side hole", plate([
      { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "circle", x: 30, y: 6, r: 2.5 }] },
      { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 200, op: "cut", symmetric: true },
    ]), "front,right,iso"],
    // A blind hole in the bottom face: the top view would draw the hole only dashed.
    ["bottom hole", plate([
      { id: "s2", type: "sketch", name: "s2", plane: XY, profiles: [{ type: "circle", x: 20, y: 15, r: 2 }] },
      { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 10, op: "cut", symmetric: true },
    ]), "front,bottom,iso"],
  ];
  for (const [name, features, views] of parts) {
    const eng = build(features);
    const inv = inventory(eng.body, eng.recognizeHoles());
    const auto = drawingSheet(eng.body, meta, undefined, inv);
    assert.equal(on(auto), views, name);
    assert.deepEqual(auto.sections, [], name);
    assert.deepEqual(gapsOf(inv, auto.cover).map((g) => g.text), [], `${name}: nothing is lost`);
    assert.equal(on(drawingSheet(eng.body, meta, {}, inv)), "front,top,right,iso", `${name}: saved settings keep their views`);
    // A search that would run out of time keeps the views of the settings.
    CHOOSE_LIMIT.ms = 0;
    assert.equal(on(drawingSheet(eng.body, meta, undefined, inv)), "front,top,right,iso", `${name}: out of time`);
    CHOOSE_LIMIT.ms = Infinity;
    eng.dispose();
  }
  assert.equal(drawingOf(undefined).autoViews, true);
  assert.equal(drawingOf({}).autoViews, false);
});

test("tolerance block: values are rounded to the decimals of their class; a saved drawing keeps its general note", () => {
  const rect = (wd: number, ht: number): Prim[] => [{ t: "poly", pts: [[0, 0], [wd, 0], [wd, ht], [0, ht]], closed: true, layer: "OUTLINE" }];
  const box = { top: rect(80, 6.35), front: rect(80, 12.5), right: rect(6.35, 12.5) };
  const meta = { name: "t", date: "x" };
  const dims = (sh: Sheet) => texts(sh.prims, "DIMENSIONS");
  // A new drawing: X.X by default, trailing zeros kept, a value with more decimals rounded to the class (6.35 to 6.4).
  const fresh = layoutSheet(box, meta);
  for (const v of ["80.0", "6.4", "12.5"]) assert.ok(dims(fresh).includes(v), `${v} in ${dims(fresh).join("|")}`);
  assert.ok(!dims(fresh).includes("6.35"));
  // The X.XX class for that dimension shows 6.35.
  const key635 = fresh.dims.find((d) => d.text === "6.4")!.key;
  assert.ok(layoutSheet(box, meta, { ...drawingOf(), overrides: { [key635]: { dp: 2 } } }).dims.some((d) => d.text === "6.35"));
  const title = texts(fresh.prims, "TITLE");
  for (const t of ["TOLERANCES, UNLESS OTHERWISE SPECIFIED", "X", "±1", "X.X", "±0.2", "X.XX", "±0.13", "X.XXX", "±0.050", "ANGLES", "±0.5°", "SHEET", "1 OF 1"]) assert.ok(title.includes(t), `title block has ${t}`);
  assert.ok(!title.includes("GENERAL TOLERANCE"));
  // The symbol of third-angle projection: the end view, two circles of one center, stands in the title block.
  assert.ok(title.includes("3RD ANGLE"));
  const rings = fresh.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle" && p.layer === "TITLE");
  assert.equal(rings.length, 2);
  assert.ok(Math.hypot(rings[0].c[0] - rings[1].c[0], rings[0].c[1] - rings[1].c[1]) < 1e-9);
  assert.deepEqual(rings.map((r) => r.r).sort(), [1.25, 2.5]);
  const notes = texts(fresh.prims, "NOTES");
  assert.deepEqual(notes, ["NOTES, UNLESS OTHERWISE SPECIFIED:", "1. INTERPRET DIMENSIONS AND TOLERANCES PER ASME Y14.5-2018.", "2. ALL DIMENSIONS ARE IN MILLIMETERS."]);
  // A tolerance of its own: the size takes the decimals of its limits.
  const tolSt = { ...drawingOf(), overrides: { "overall:x": { tol: { sym: 0.05 } }, "overall:z": { tol: { upper: 0.1, lower: 0 } } } };
  const tol = layoutSheet(box, meta, tolSt);
  assert.equal(tol.dims.find((d) => d.key === "overall:x")?.text, "80.00 ±0.05");
  assert.equal(tol.dims.find((d) => d.key === "overall:z")?.text, "12.5 +0.1/0");
  // One class for one dimension.
  const dpSt = { ...drawingOf(), overrides: { "overall:x": { dp: 3 } } };
  assert.equal(layoutSheet(box, meta, dpSt).dims.find((d) => d.key === "overall:x")?.text, "80.000");
  // Inches: the inch classes, no leading zero; a zero limit keeps its decimals.
  const inchSt = { ...drawingOf(), units: "inch" as const, decimals: 3, overrides: { "overall:z": { tol: { upper: 0.127, lower: 0 } } } };
  const inch = layoutSheet(box, meta, inchSt);
  for (const v of ["3.150", ".250"]) assert.ok(dims(inch).includes(v), `${v} in ${dims(inch).join("|")}`);
  assert.equal(inch.dims.find((d) => d.key === "overall:z")?.text, ".492 +.005/-.000");
  for (const t of [".X", "±.1", ".XXXX", "±.0005"]) assert.ok(texts(inch.prims, "TITLE").includes(t), `inch block has ${t}`);
  // Saved settings without the new fields: one general note, trailing zeros dropped, no general notes.
  const saved = layoutSheet(box, meta, {});
  for (const v of ["80", "6.35", "12.5"]) assert.ok(dims(saved).includes(v), `${v} in ${dims(saved).join("|")}`);
  assert.ok(texts(saved.prims, "TITLE").includes("GENERAL TOLERANCE") && texts(saved.prims, "TITLE").includes("±0.1 UNLESS NOTED"));
  assert.deepEqual(texts(saved.prims, "NOTES"), []);
  // The general note of an inch drawing is in inches, also where an older drawing saved the millimeter note.
  for (const st of [{ units: "inch" as const }, { units: "inch" as const, tolerance: "±0.1 unless noted" }]) {
    const title = texts(layoutSheet(box, meta, st).prims, "TITLE");
    assert.ok(title.includes("±.005 UNLESS NOTED") && !title.includes("±0.1 UNLESS NOTED"), title.join("|"));
  }
  assert.equal(drawingOf({ units: "inch", tolerance: "±.010 unless noted" }).tolerance, "±.010 unless noted");
  // An older inch drawing whose note gave the millimeters in brackets: the note names inches alone.
  assert.equal(drawingOf({ units: "inch", generalNotes: "1. ALL DIMENSIONS ARE IN INCHES; VALUES IN [ ] ARE IN MILLIMETERS." }).generalNotes, "1. ALL DIMENSIONS ARE IN INCHES.");
});

test("revision block, numbered notes and zones", () => {
  const rect = (wd: number, ht: number): Prim[] => [{ t: "poly", pts: [[0, 0], [wd, 0], [wd, ht], [0, ht]], closed: true, layer: "OUTLINE" }];
  const box = { top: rect(60, 40), front: rect(60, 20), right: rect(40, 20) };
  const st = {
    ...drawingOf(),
    revisions: [
      { rev: "A", description: "Initial release", date: "2026-12-01", approved: "cc" },
      { rev: "B", description: "Surface 3.2 µm", date: "2026-12-10", approved: "cc" },
    ],
    generalNotes: "interpret per ASME Y14.5-2018.\n\nRoughness 3.2 µm unless noted.",
  };
  const sh = layoutSheet(box, { name: "t", date: "x" }, st);
  const title = texts(sh.prims, "TITLE");
  for (const t of ["REVISIONS", "REV", "DESCRIPTION", "DATE", "APPROVED", "INITIAL RELEASE", "SURFACE 3.2 µm", "2026-12-10", "CC"]) assert.ok(title.includes(t), `revision block has ${t}`);
  // The revision block stands in the upper right corner; the title block shows the latest revision.
  const revText = sh.prims.find((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && p.s === "REVISIONS")!;
  assert.ok(revText.p[0] > sh.w / 2 && revText.p[1] > sh.h - 20);
  const revCell = title.indexOf("REV", title.indexOf("DRAWING NUMBER"));
  assert.equal(title[revCell + 1], "B");
  // Notes: numbered, blank lines skipped, in capitals but for the unit after the micro sign.
  assert.deepEqual(texts(sh.prims, "NOTES"), ["NOTES, UNLESS OTHERWISE SPECIFIED:", "1. INTERPRET PER ASME Y14.5-2018.", "2. ROUGHNESS 3.2 µm UNLESS NOTED."]);
  // Zones: a B sheet has 4 columns and 3 rows, labeled on all four sides; none without zones.
  assert.equal(sh.size, "B");
  const zoneLabels = (q: Sheet) => q.prims.filter((p) => p.t === "text" && p.layer === "TITLE" && (p.p[1] < 10 || p.p[1] > q.h - 10 || p.p[0] < 10 || p.p[0] > q.w - 10)).map((p: any) => p.s).sort();
  assert.deepEqual(zoneLabels(sh), ["1", "1", "2", "2", "3", "3", "4", "4", "A", "A", "B", "B", "C", "C"]);
  assert.deepEqual(zoneLabels(layoutSheet(box, { name: "t", date: "x" }, { ...st, zones: false })), []);
});

test("flag notes: a triangle with the number of its note beside a dimension, on an edge and in place of the number in the list", () => {
  const rect = (wd: number, ht: number): Prim[] => [{ t: "poly", pts: [[0, 0], [wd, 0], [wd, ht], [0, ht]], closed: true, layer: "OUTLINE" }];
  const box = { top: rect(60, 40), front: rect(60, 20), right: rect(40, 20) };
  const st = { ...drawingOf(), generalNotes: "Deburr.\nPassivate.\nPack in foam." };
  const plain = layoutSheet(box, { name: "t", date: "x" }, st);
  const dim = plain.dims[0].key;
  const flags = [{ target: { dim }, note: 2 }, { target: { view: "front" as const, u: 30, v: 20, n: [0, 1] as V2 }, note: 1 }];
  const sh = layoutSheet(box, { name: "t", date: "x" }, { ...st, flags });
  // The list: a flagged note loses its number to the triangle, drawn with the number after the text of its line.
  assert.deepEqual(texts(sh.prims, "NOTES"), ["NOTES, UNLESS OTHERWISE SPECIFIED:", "DEBURR.", "1", "PASSIVATE.", "2", "3. PACK IN FOAM."]);
  // On the field: three sides and the number; on the edge, a leader with an arrowhead as well.
  const of = (g: string) => sh.prims.filter((p) => (p as { grp?: string }).grp === g);
  assert.deepEqual(of("flag:0").map((p) => p.t).sort(), ["line", "line", "line", "text"]);
  assert.deepEqual(of("flag:1").map((p) => p.t).sort(), ["line", "line", "line", "line", "text", "tri"]);
  assert.deepEqual(of("flag:0").filter((p) => p.t === "text").map((p: any) => p.s), ["2"]);
  assert.ok(sh.handles.some((hd) => hd.grp === "flag:0") && sh.handles.some((hd) => hd.grp === "flag:1"));
  // The flag of the dimension stands clear of its text.
  const dimText = sh.prims.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && (p as { key?: string }).key === dim).map((p) => textBox(p));
  const flagBox = sh.handles.find((hd) => hd.grp === "flag:0")!.box;
  for (const b of dimText) assert.ok(b.x1 <= flagBox.x0 || flagBox.x1 <= b.x0 || b.y1 <= flagBox.y0 || flagBox.y1 <= b.y0, `${JSON.stringify(b)} and ${JSON.stringify(flagBox)}`);
  // A flag keyed to a note that is not there is still drawn; a flag on a dimension that is gone is not, though its
  // note keeps the triangle (the panel marks the flag as not drawn).
  const odd = layoutSheet(box, { name: "t", date: "x" }, { ...st, flags: [{ target: { dim }, note: 7 }, { target: { dim: "nothing" }, note: 1 }] });
  assert.deepEqual(odd.handles.filter((hd) => hd.grp.startsWith("flag:")).map((hd) => hd.grp), ["flag:0"]);
  assert.deepEqual(texts(odd.prims, "NOTES"), ["NOTES, UNLESS OTHERWISE SPECIFIED:", "DEBURR.", "1", "2. PASSIVATE.", "3. PACK IN FOAM."]);
});

test("geometric tolerancing: datums, position frames, basic positions and the profile note, on a new drawing only", () => {
  const eng = build(holeFeatures(6));
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "g", date: "x" };
  const sh = drawingSheet(eng.body, meta, undefined, inv);
  const byKey = new Map(sh.dims.map((d) => [d.key, d.text]));
  const frame = (n: string) => sh.frames!.find((f) => f.name === n)!.box;
  const onEdge = (key: string, at: (q: V2) => boolean) => sh.prims.some((p) => p.t === "tri" && p.key === key && p.pts.some(at));
  // A is the bottom face, flat; B and C are the faces the positions run from, the larger first, each square to those before.
  assert.equal(byKey.get("datum:A"), "⏥ | 0.13");
  assert.ok(onEdge("datum:A", (q) => Math.abs(q[1] - frame("front").y0) < 0.01), "A on the bottom edge of the front view");
  assert.ok(["B", "⟂ | 0.13 | A"].includes(byKey.get("datum:B")!));
  assert.ok(onEdge("datum:B", (q) => Math.abs(q[1] - frame("top").y0) < 0.01), "B on the edge y = 0 of the top view");
  assert.ok(["C", "⟂ | 0.13 | A | B"].includes(byKey.get("datum:C")!));
  assert.ok(onEdge("datum:C", (q) => Math.abs(q[0] - frame("top").x0) < 0.01), "C on the edge x = 0");
  // A frame under each hole callout; the positions from the datums in boxes, the 0 of the ordinates not.
  const keyed = (key: string, t: string) => sh.prims.filter((p) => p.key === key && p.t === t);
  for (const k of ["dia:top:6", "dia:top:12"]) assert.deepEqual(keyed(k, "text").slice(1).map((p: any) => p.s), ["Ø0.25", "A", "B", "C"]);
  assert.equal(keyed("pos:top:x:10", "line").length, 5, "the extension line and the four sides of the box");
  assert.deepEqual(texts(sh.prims, "NOTES").slice(-2), ["3. PROFILE OF ALL SURFACES", "0.25 TO DATUMS A, B AND C."]);
  // A saved drawing has none of it.
  const saved = drawingSheet(eng.body, meta, {}, inv);
  assert.ok(!saved.dims.some((d) => d.key.startsWith("datum:")));
  assert.deepEqual(saved.prims.filter((p) => p.key === "dia:top:6" && p.t === "text").map((p: any) => p.s), ["4X Ø6"]);
  assert.equal(saved.prims.filter((p) => p.key === "pos:top:x:10" && p.t === "line").length, 1);
  // Without form tolerances the datums stand alone; inch drawings give the tolerances in inches.
  const alone = drawingSheet(eng.body, meta, { gdt: true, gdtForm: 0 }, inv);
  assert.deepEqual(["A", "B", "C"].map((l) => alone.dims.find((d) => d.key === `datum:${l}`)?.text), ["A", "B", "C"]);
  const inch = drawingSheet(eng.body, meta, { gdt: true, units: "inch" }, inv);
  assert.equal(inch.dims.find((d) => d.key === "datum:A")?.text, "⏥ | .005");
  assert.ok(texts(inch.prims, "DIMENSIONS").includes("Ø.010"));
  eng.dispose();
});

test("geometric tolerancing of a turned part: the end face is A, the outline B; a bolt circle is basic", () => {
  const holes = [0, 72, 144, 216, 288].map((a) => ({ type: "circle", x: 40 * Math.cos((a * Math.PI) / 180), y: 40 * Math.sin((a * Math.PI) / 180), r: 2.5 }));
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 50 }, ...holes] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "f", date: "x" };
  const sh = drawingSheet(eng.body, meta, { gdt: true }, inv);
  const plain = drawingSheet(eng.body, meta, {}, inv);
  const byKey = new Map(sh.dims.map((d) => [d.key, d.text]));
  assert.equal(byKey.get("datum:A"), "⏥ | 0.13");
  assert.ok(!byKey.has("datum:B"), "B hangs from the callout of the outline");
  const textsOfKey = (q: Sheet, key: string) => q.prims.filter((p) => p.key === key && p.t === "text").map((p: any) => p.s);
  assert.deepEqual(textsOfKey(sh, "dia:top:100"), ["Ø100", "Ø0.13", "A", "B"]);
  assert.deepEqual(textsOfKey(sh, "dia:top:5").slice(1), ["Ø0.25", "A", "B"]);
  assert.deepEqual(texts(sh.prims, "NOTES").slice(-1), ["0.25 TO DATUMS A AND B."]);
  // The diameter and the angle of the bolt circle stand in boxes.
  const lines = (q: Sheet, key: string) => q.prims.filter((p) => p.key === key && p.t === "line").length;
  assert.equal(lines(sh, "bc:top:80") - lines(plain, "bc:top:80"), 4);
  assert.equal(lines(sh, "bca:top:80") - lines(plain, "bca:top:80"), 4);
  eng.dispose();
});

test("angles and positions of sloped faces: grooves by included angle and apex, other slopes by angle and one end, chamfers by callout", () => {
  const prism = (pts: number[][], h: number) =>
    build([
      { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "poly", pts }] },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: h, op: "add" },
    ]);
  const meta = { name: "a", date: "x" };
  const angles = (sh: Sheet) => sh.dims.filter((d) => d.key.startsWith("ang:")).map((d) => d.text);
  const chamfers = (sh: Sheet) => sh.dims.filter((d) => d.key.startsWith("chamfer:")).map((d) => d.text);
  const positions = (sh: Sheet) => sh.dims.filter((d) => /^(vee|slope):/.test(d.key)).map((d) => `${d.key}=${d.text}`).sort();
  // Two 60 degree grooves and a 15 degree ramp, seen edge-on in the top view.
  const d60 = 4 / Math.tan(Math.PI / 6);
  const run15 = 3 / Math.tan(Math.PI / 12);
  let eng = prism([[0, 0], [40, 0], [40, 17], [40 - run15, 20], [22, 20], [18, 20 - d60], [14, 20], [12, 20], [8, 20 - d60], [4, 20], [0, 20]], 10);
  let inv = inventory(eng.body, eng.recognizeHoles());
  assert.equal(inv.slopes.length, 5);
  const sh = drawingSheet(eng.body, meta, undefined, inv);
  // Each groove also takes half its angle, from its center line.
  assert.deepEqual(sh.dims.filter((d) => d.key.startsWith("ang:")).map((d) => [d.key, d.text]), [["ang:top:v:60", "2X 60.0°"], ["ang:top:h:60", "2X 30.0°"], ["ang:top:s:15h", "15.0°"]]);
  // The grooves by the center and the depth of each apex, the ramp by the height of its end at the side of the part.
  assert.deepEqual(positions(sh), ["slope:top:y:17=17.0", "vee:top:x:18=18.0", "vee:top:x:8=8.0", "vee:top:y:13.07=2X 13.1"]);
  const center = sh.prims.find((p) => p.t === "line" && p.key === "vee:top:x:8" && Math.abs(p.a[0] - p.b[0]) < 1e-6) as Extract<SheetPrim, { t: "line" }>;
  assert.ok(center, "the extension line of a groove center rises from the apex");
  assert.deepEqual(gapsOf(inv, sh.cover), []);
  // With geometric tolerancing the angles are basic, in a box; a saved drawing without it gives them plain.
  const saved = drawingSheet(eng.body, meta, {}, inv);
  const lines = (s: Sheet, key: string) => s.prims.filter((p) => p.key === key && p.t === "line").length;
  assert.equal(lines(sh, "ang:top:v:60") - lines(saved, "ang:top:v:60"), 4);
  assert.equal(lines(sh, "vee:top:x:8") - lines(saved, "vee:top:x:8"), 4);
  // A hidden angle is a gap of the check, and showing it again closes the gap.
  const hide = { overrides: { "ang:top:s:15h": { hidden: true } } };
  const hid = drawingSheet(eng.body, meta, hide, inv);
  assert.deepEqual(angles(hid), ["2X 60°", "2X 30°"]);
  assert.deepEqual(gapsOf(inv, hid.cover).map((g) => g.text), ["Face sloped 15° from x, seen along z: no angle"]);
  assert.deepEqual(drawingCheck(eng.body, meta, hide, inv).rows.map((r) => r.fix?.show), ["ang:top:s:15h"]);
  // So is a hidden position.
  const hideAt = { overrides: { "slope:top:y:17": { hidden: true } } };
  assert.deepEqual(gapsOf(inv, drawingSheet(eng.body, meta, hideAt, inv).cover).map((g) => g.text), ["Face sloped 15° from x, seen along z: not located"]);
  assert.deepEqual(drawingCheck(eng.body, meta, hideAt, inv).rows.map((r) => r.fix?.show), ["slope:top:y:17"]);
  eng.dispose();
  // The sides of a 90 degree groove, and of a 90 degree roof, take an angle and no chamfer callout.
  // The groove takes half its angle as well; the roof does not.
  const v90: [number[][], string[][], string[]][] = [
    [[[0, 0], [30, 0], [30, 10], [19, 10], [15, 6], [11, 10], [0, 10]], [["ang:top:v:90", "90.0°"], ["ang:top:h:90", "45.0°"]], ["vee:top:x:15=15.0", "vee:top:y:6=6.0"]],
    [[[0, 0], [20, 0], [20, 10], [10, 20], [0, 10]], [["ang:top:v:90", "90.0°"]], ["vee:top:x:10=10.0"]],
  ];
  for (const [pts, want, at] of v90) {
    eng = prism(pts, 8);
    inv = inventory(eng.body, eng.recognizeHoles());
    const s = drawingSheet(eng.body, meta, undefined, inv);
    assert.deepEqual(s.dims.filter((d) => d.key.startsWith("ang:")).map((d) => [d.key, d.text]), want);
    assert.deepEqual(chamfers(s), []);
    assert.deepEqual(positions(s), at);
    assert.deepEqual(gapsOf(inv, s.cover), []);
    eng.dispose();
  }
  // Chamfers and bevels on two corners: a chamfer callout at 45 degrees, one angle with a count otherwise.
  eng = prism([[0, 0], [30, 0], [30, 8], [28, 10], [2, 10], [0, 8]], 8);
  inv = inventory(eng.body, eng.recognizeHoles());
  let s = drawingSheet(eng.body, meta, undefined, inv);
  assert.deepEqual([angles(s), chamfers(s), gapsOf(inv, s.cover)], [[], ["2X 2.0 X 45°"], []]);
  eng.dispose();
  const b = 3 * Math.sqrt(3);
  eng = prism([[0, 0], [30, 0], [30, 7], [30 - b, 10], [b, 10], [0, 7]], 8);
  inv = inventory(eng.body, eng.recognizeHoles());
  s = drawingSheet(eng.body, meta, undefined, inv);
  assert.deepEqual([angles(s), chamfers(s), positions(s), gapsOf(inv, s.cover)], [["2X 30.0°"], [], ["slope:top:y:7=2X 7.0"], []]);
  eng.dispose();
  // A slot with drafted walls: the walls nearly parallel, each given by its own angle from the vertical.
  eng = prism([[0, 0], [30, 0], [30, 10], [17, 10], [16.9, 2], [13.1, 2], [13, 10], [0, 10]], 8);
  inv = inventory(eng.body, eng.recognizeHoles());
  s = drawingSheet(eng.body, meta, undefined, inv);
  assert.deepEqual([angles(s), gapsOf(inv, s.cover)], [["2X 0.72°"], []]);
  eng.dispose();
  // A hexagonal bar: the sides that meet at the two corners in the end view, with a count.
  eng = prism([0, 60, 120, 180, 240, 300].map((a) => [20 + 10 * Math.cos((a * Math.PI) / 180), 20 + 10 * Math.sin((a * Math.PI) / 180)]), 30);
  inv = inventory(eng.body, eng.recognizeHoles());
  s = drawingSheet(eng.body, meta, undefined, inv);
  assert.deepEqual([angles(s), positions(s), gapsOf(inv, s.cover)], [["2X 120.0°"], ["vee:top:y:20=2X 8.7"], []]);
  eng.dispose();
  // A star of 16 points is a profile sloped many ways: no angle or position face by face, and its faces not checked.
  eng = prism(Array.from({ length: 32 }, (_, i) => [50 + (i % 2 ? 46 : 50) * Math.cos((Math.PI * i) / 16), 50 + (i % 2 ? 46 : 50) * Math.sin((Math.PI * i) / 16)]), 10);
  inv = inventory(eng.body, eng.recognizeHoles());
  s = drawingSheet(eng.body, meta, undefined, inv);
  assert.deepEqual([angles(s), positions(s), gapsOf(inv, s.cover), inv.slopes.length, inv.other], [[], [], [], 0, 32]);
  eng.dispose();
});

test("a set of grooves too narrow on the sheet gets a detail view of one groove, with its angles and the count of the grooves", () => {
  // Eleven 45 degree grooves 0.4 wide across the top of a bar, 3 apart.
  const d = 0.2 / Math.tan(Math.PI / 8);
  const pts: number[][] = [[0, 0], [38, 0], [38, 10]];
  for (let i = 10; i >= 0; i--) pts.push([4.2 + 3 * i, 10], [4 + 3 * i, 10 - d], [3.8 + 3 * i, 10]);
  pts.push([0, 10]);
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "poly", pts }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "g", date: "x" };
  const sh = drawingSheet(eng.body, meta, undefined, inv);
  const box = sh.handles.find((hd) => hd.grp === "gdet:top:45")?.box;
  assert.ok(box, "a detail of one groove");
  assert.equal(sh.handles.find((hd) => hd.grp === "gdet:top:45")?.scale, undefined, "made at its own scale, not resized by hand");
  // The angles stand in the detail, without a count: the label under the detail gives it.
  const angles = (q: Sheet) => q.dims.filter((x) => x.key.startsWith("ang:")).map((x) => [x.key, x.text]);
  assert.deepEqual(angles(sh), [["ang:top:v:45", "45.0°"], ["ang:top:h:45", "22.5°"]]);
  for (const key of ["ang:top:v:45", "ang:top:h:45"]) {
    for (const p of sh.prims.filter((q) => q.key === key && q.t === "text") as Extract<SheetPrim, { t: "text" }>[]) {
      assert.ok(p.p[0] > box.x0 - 1 && p.p[0] < box.x1 + 1 && p.p[1] > box.y0 - 1 && p.p[1] < box.y1 + 1, `${key} in the detail`);
    }
  }
  const title = texts(sh.prims, "TITLE");
  assert.ok(title.includes("DETAIL B") && title.includes("11 PLACES"), title.join(" | "));
  assert.ok(sh.prims.some((p) => p.t === "line" && p.layer === "CENTER" && p.key === "ang:top:h:45"), "the center line of the groove");
  // The width at the top and the depth to the apex stand in the detail as well, to two figures at least.
  const sizes = (q: Sheet) => q.dims.filter((x) => /^g[wdr]:/.test(x.key)).map((x) => [x.key, x.text]);
  assert.deepEqual(sizes(sh), [["gw:top:45", "0.40"], ["gd:top:45", "0.48"]]);
  for (const p of sh.prims.filter((q) => (q.key === "gw:top:45" || q.key === "gd:top:45") && q.t === "text") as Extract<SheetPrim, { t: "text" }>[]) {
    assert.ok(p.p[0] > box.x0 - 1 && p.p[0] < box.x1 + 1 && p.p[1] > box.y0 - 1 && p.p[1] < box.y1 + 1, `${p.key} in the detail`);
  }
  const noDepth = drawingSheet(eng.body, meta, { ...drawingOf(), overrides: { "gd:top:45": { hidden: true } } }, inv);
  assert.deepEqual(sizes(noDepth), [["gw:top:45", "0.40"]]);
  assert.ok(noDepth.hiddenDims.some((x) => x.key === "gd:top:45"));
  assert.deepEqual(gapsOf(inv, sh.cover), []);
  // Moved, the detail stands where it was put; hidden, its angles go back to the view with a count.
  const moved = drawingSheet(eng.body, meta, { ...drawingOf(), overrides: { "gdet:top:45": { at: [120, 150] } } }, inv);
  const mb = moved.handles.find((hd) => hd.grp === "gdet:top:45")!.box;
  assert.ok(Math.abs((mb.x0 + mb.x1) / 2 - 120) < 1e-6 && Math.abs((mb.y0 + mb.y1) / 2 - 150) < 1e-6);
  const hid = drawingSheet(eng.body, meta, { ...drawingOf(), overrides: { "gdet:top:45": { hidden: true } } }, inv);
  assert.ok(!hid.handles.some((hd) => hd.grp.startsWith("gdet:")));
  assert.deepEqual(angles(hid), [["ang:top:v:45", "11X 45.0°"], ["ang:top:h:45", "11X 22.5°"]]);
  assert.ok(hid.hiddenDims.some((x) => x.key === "gdet:top:45"));
  // A detail added by hand keeps its letter; the detail of the grooves takes the next.
  const both = drawingSheet(eng.body, meta, { ...drawingOf(), details: [{ view: "top", c: [2, 2], r: 2, k: 2 }] }, inv);
  assert.ok(texts(both.prims, "TITLE").includes("DETAIL C"));
  eng.dispose();
});

test("a groove with a round root: the radius of the root in the detail, and the depth to the bottom of the round", () => {
  // Eleven 45 degree grooves 0.4 wide at the top, the sides joined by a round of 0.05 tangent to both.
  const d = 0.2 / Math.tan(Math.PI / 8);
  const r = 0.05;
  const [c22, s22] = [Math.cos(Math.PI / 8), Math.sin(Math.PI / 8)];
  const P: [number, number][] = [[0, 0], [38, 0], [38, 10]];
  const bulge: number[] = [0, 0, 0];
  for (let i = 10; i >= 0; i--) {
    const [xc, yc] = [4 + 3 * i, 10 - d + r / s22];
    P.push([4.2 + 3 * i, 10], [xc + r * c22, yc - r * s22], [xc - r * c22, yc - r * s22], [3.8 + 3 * i, 10]);
    bulge.push(0, -Math.tan((3 * Math.PI) / 16), 0, 0);
  }
  P.push([0, 10]);
  bulge.push(0);
  const pts = P.map(([x, y], k) => ({ id: k + 1, x, y }));
  const segs = P.map((_, k) => ({ id: 1000 + k, a: k + 1, b: ((k + 1) % P.length) + 1, ...(bulge[k] ? { bulge: bulge[k] } : {}) }));
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "path", pts, segs, next: 5000 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const sh = drawingSheet(eng.body, { name: "g", date: "x" }, undefined, inv);
  const sizes = sh.dims.filter((x) => /^g[wdr]:/.test(x.key)).map((x) => [x.key, x.text]);
  // The bottom of the round stands r / sin(22.5°) - r above the apex of the sharp groove.
  const depth = d - r / s22 + r;
  assert.deepEqual(sizes, [["gw:top:45", "0.40"], ["gd:top:45", depth.toFixed(2)], ["gr:top:45", "R0.050"]]);
  eng.dispose();
});

test("a view whose positions crowd at the sheet scale is drawn apart at a larger scale, under its name and scale", () => {
  // Eleven grooves 0.8 apart across the 9.3 mm end of a bar 35 long: the end view is crowded at the scale of the bar.
  const d = 0.2 / Math.tan(Math.PI / 8);
  const pts: number[][] = [[0, 0], [9.3, 0], [9.3, 2.75]];
  for (let i = 10; i >= 0; i--) pts.push([0.8 + 0.8 * i, 2.75], [0.6 + 0.8 * i, 2.75 - d], [0.4 + 0.8 * i, 2.75]);
  pts.push([0, 2.75]);
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "poly", pts }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 35, op: "add" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "g", date: "x" };
  // The defaults of a new drawing, with the front, top and right views.
  const fresh = { ...drawingOf(), autoViews: false };
  const frame = (q: Sheet, v: string) => q.frames.find((f) => f.name === v)!;
  const sh = drawingSheet(eng.body, meta, fresh, inv);
  const top = frame(sh, "top");
  assert.ok(top.s >= 1.5 * sh.scale, `top ${top.s}, sheet ${sh.scale}`);
  assert.equal(frame(sh, "right").s, sh.scale, "the right view stays at the sheet scale");
  const title = texts(sh.prims, "TITLE");
  assert.ok(title.includes("TOP VIEW") && title.includes(`SCALE ${scaleLabel(top.s)}`), title.join(" | "));
  assert.ok(title.some((t) => t.startsWith("ISOMETRIC")), "the isometric view finds room elsewhere");
  assert.deepEqual(gapsOf(inv, sh.cover), []);
  // 0 keeps the view in projection at the sheet scale; a scale given by hand is kept.
  const flat = drawingSheet(eng.body, meta, { ...fresh, viewScales: { top: 0 } }, inv);
  assert.equal(frame(flat, "top").s, flat.scale);
  assert.ok(Math.abs(frame(flat, "top").x - frame(flat, "front").x) < 1e-6, "above the front view");
  assert.ok(!texts(flat.prims, "TITLE").includes("TOP VIEW"));
  const eight = drawingSheet(eng.body, meta, { ...fresh, viewScales: { top: 8 } }, inv);
  assert.equal(frame(eight, "top").s, 8);
  // A move of the front view carries the right view but not the enlarged view.
  const mv = drawingSheet(eng.body, meta, { ...fresh, moves: { front: [10, 0] } }, inv);
  assert.ok(Math.abs(frame(mv, "front").x - frame(sh, "front").x - 10) < 1e-6 && Math.abs(frame(mv, "right").x - frame(sh, "right").x - 10) < 1e-6);
  assert.ok(Math.abs(frame(mv, "top").x - top.x) < 1e-6 && Math.abs(frame(mv, "top").y - top.y) < 1e-6);
  eng.dispose();
});

test("sheets: the views spread over two sheets at a larger scale, each view on one sheet, labeled away from the front view", () => {
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50), ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 }))] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 40, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 40 }, profiles: [{ type: "rect", x: 40, y: 25, w: 30, h: 20 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 15, op: "cut" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "Block", date: "x" };
  // The defaults of a new drawing, with the front, top and right views.
  const fresh = { ...drawingOf(), autoViews: false };
  const all = (q: Sheet): Sheet[] => [q, ...(q.more ?? [])];
  const viewsOn = (q: Sheet) => q.handles.map((hd) => hd.grp).filter((g) => g.startsWith("view:")).map((g) => g.slice(5));
  const one = drawingSheet(eng.body, meta, fresh, inv);
  const two = drawingSheet(eng.body, meta, { ...fresh, sheetCount: 2 }, inv);
  assert.equal(one.more, undefined);
  assert.equal(two.sheetCount, 2);
  assert.deepEqual(all(two).map((q) => q.sheetNo), [1, 2]);
  assert.ok(two.scale > one.scale, `the views take a larger scale on two sheets (${one.scaleLabel}, ${two.scaleLabel})`);
  // Each view stands on one sheet; the first sheet carries the front view, the general notes and the full title block.
  assert.deepEqual(all(two).flatMap(viewsOn).sort(), viewsOn(one).sort());
  assert.ok(viewsOn(two).includes("front"));
  assert.ok(texts(two.prims, "TITLE").includes("1 OF 2"));
  assert.ok(texts(two.prims, "TITLE").includes("TOLERANCES, UNLESS OTHERWISE SPECIFIED"));
  const second = two.more![0];
  assert.ok(viewsOn(second).length > 0);
  assert.ok(texts(second.prims, "TITLE").includes("2 OF 2"));
  assert.ok(texts(second.prims, "TITLE").includes("BLOCK"));
  assert.ok(!texts(second.prims, "TITLE").includes("TOLERANCES, UNLESS OTHERWISE SPECIFIED"));
  assert.deepEqual(texts(second.prims, "NOTES"), []);
  for (const v of viewsOn(second).filter((n) => n !== "iso")) assert.ok(texts(second.prims, "TITLE").includes(`${v.toUpperCase()} VIEW`), `${v} view labeled`);
  assert.deepEqual(gapsOf(inv, two.cover).map((g) => g.id), gapsOf(inv, one.cover).map((g) => g.id), "the check sees all the sheets");
  // A view put on a sheet by hand stays there; at one scale the sheets carry the dimensions of one sheet, each once.
  // (On a B sheet, where the front and top views fit together beside their datum symbols.)
  const fixed = drawingSheet(eng.body, meta, { ...fresh, scale: 1, sheet: "B" }, inv);
  const pinned = drawingSheet(eng.body, meta, { ...fresh, scale: 1, sheet: "B", sheetCount: 2, onSheet: { right: 2, iso: 1 } }, inv);
  assert.deepEqual(viewsOn(pinned.more![0]), ["right"]);
  assert.ok(texts(pinned.more![0].prims, "TITLE").includes("RIGHT VIEW"));
  assert.ok(!texts(pinned.prims, "TITLE").some((t) => t.endsWith(" VIEW")), "views in projection with the front view have no label");
  assert.deepEqual(all(pinned).flatMap((q) => q.dims.map((d) => d.key)).sort(), keys(fixed));
  // Fewer sheets than the view was put on: the view goes on the last.
  assert.equal(drawingSheet(eng.body, meta, { ...fresh, scale: 1, onSheet: { right: 2 } }, inv).more, undefined);
  // One page of the PDF for each sheet; the DXF puts the sheets side by side.
  const pdf = Buffer.from(sheetToPDF(two, "Block")).toString("latin1");
  assert.match(pdf, /\/Type \/Pages \/Kids \[\d+ 0 R \d+ 0 R\] \/Count 2/);
  assert.equal(pdf.match(/\/Type \/Page /g)?.length, 2);
  const dxf = parseDXFSheet(sheetToDXF(two));
  assert.ok(texts(dxf).includes("2 OF 2"));
  assert.ok(box(dxf).x1 > 2 * two.w, "the second sheet stands right of the first");
  eng.dispose();
});

test("sheets: a section or a detail on another sheet than its cutting line or circle names the sheet and zone of each", () => {
  const eng = build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [rectProfile(80, 50), ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 }))] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 40, op: "add" },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 40 }, profiles: [{ type: "rect", x: 40, y: 25, w: 30, h: 20 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 15, op: "cut" },
  ]);
  const inv = inventory(eng.body, eng.recognizeHoles());
  const meta = { name: "Block", date: "x" };
  type Text = Extract<SheetPrim, { t: "text" }>;
  const textsOf = (q: Sheet) => q.prims.filter((p): p is Text => p.t === "text");
  const center = (b: { x0: number; y0: number; x1: number; y1: number }): V2 => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  // The zone of a point, read off the zone labels in the margin: the column label nearest in x, the row label nearest in y.
  const zoneOf = (q: Sheet, p: V2) => {
    const marks = textsOf(q).filter((t) => t.layer === "TITLE" && /^[0-9A-Z]$/.test(t.s));
    const nearest = (ts: Text[], k: 0 | 1) => ts.reduce((m, t) => (Math.abs(t.p[k] - p[k]) < Math.abs(m.p[k] - p[k]) ? t : m));
    return nearest(marks.filter((t) => /^[A-Z]$/.test(t.s) && t.p[0] < 10), 1).s + nearest(marks.filter((t) => /^\d$/.test(t.s) && t.p[1] < 10), 0).s;
  };
  const refs = (q: Sheet) => textsOf(q).filter((t) => /^(SEE|FROM) SHEET/.test(t.s));
  const gap = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));

  // The section on the second sheet, its cutting line in the top view on the first.
  const opts = { ...drawingOf(), section: true, sectionAxis: "y" as const, sheetCount: 2, onSheet: { top: 1, front: 2 } };
  const sec = drawingSheet(eng.body, meta, opts, inv);
  const [s1, s2] = [sec, sec.more![0]];
  const cut = box(s1.prims.filter((p) => p.layer === "CUTTING" && p.t === "line"));
  const hatch = box(s2.prims.filter((p) => p.layer === "HATCH"));
  const see = textsOf(s1).find((t) => t.s.startsWith("SEE SHEET"));
  assert.equal(see?.s, `SEE SHEET 2, ZONE ${zoneOf(s2, center(hatch))}`);
  const letters = textsOf(s1).filter((t) => t.layer === "CUTTING" && t.s === "A");
  assert.equal(letters.length, 2);
  assert.ok(Math.min(...letters.map((l) => gap(textBox(l), textBox(see!)))) < 15, "the reference stands by a letter of the cutting line");
  const lab = textsOf(s2).find((t) => t.s === "SECTION A-A")!;
  const from = textsOf(s2).find((t) => t.s.startsWith("FROM SHEET"));
  assert.equal(from?.s, `FROM SHEET 1, ZONE ${zoneOf(s1, center(cut))}`);
  assert.ok(textBox(lab).y1 < hatch.y0 && from!.p[1] < lab.p[1] && Math.abs(from!.p[0] - lab.p[0]) < 0.5, "the sheet of the cutting line goes under the section label");
  // Without zones the references name the sheet only; on one sheet there are none.
  const plain = drawingSheet(eng.body, meta, { ...opts, zones: false }, inv);
  assert.deepEqual(refs(plain).map((t) => t.s), ["SEE SHEET 2"]);
  assert.deepEqual(refs(plain.more![0]).map((t) => t.s), ["FROM SHEET 1"]);
  assert.deepEqual(refs(drawingSheet(eng.body, meta, { ...opts, sheetCount: 1 }, inv)), []);
  assert.deepEqual([...refs(drawingSheet(eng.body, meta, { ...opts, onSheet: { top: 2, front: 2 } }, inv).more![0])], [], "the line and the section on one sheet");

  // A detail of the top view put on the second sheet.
  const det = drawingSheet(eng.body, meta, { ...drawingOf(), sheetCount: 2, onSheet: { top: 1 }, details: [{ view: "top", c: [10, 10], r: 6, k: 2, sheet: 2 }] }, inv);
  const [d1, d2] = [det, det.more![0]];
  const circle = d2.prims.find((p) => p.t === "circle" && p.grp === "detail:0" && p.layer !== "VISIBLE" && p.layer !== "HIDDEN") as Extract<SheetPrim, { t: "circle" }>;
  const dsee = textsOf(d1).find((t) => t.s.startsWith("SEE SHEET"));
  assert.equal(dsee?.s, `SEE SHEET 2, ZONE ${zoneOf(d2, circle.c)}`);
  const letter = textsOf(d1).find((t) => t.layer === "CUTTING" && t.s === "B")!;
  assert.ok(gap(textBox(letter), textBox(dsee!)) < 15, "the reference stands by the letter of the circle");
  const parent = d1.prims.find((p) => p.t === "circle" && p.grp === "view:top" && Math.abs(p.r - 6 * d1.scale) < 1e-6) as Extract<SheetPrim, { t: "circle" }>;
  const dfrom = textsOf(d2).find((t) => t.s.startsWith("FROM SHEET"));
  assert.equal(dfrom?.s, `FROM SHEET 1, ZONE ${zoneOf(d1, parent.c)}`);
  const dlab = textsOf(d2).find((t) => t.s === "DETAIL B")!;
  const dscale = textsOf(d2).find((t) => t.s.startsWith("SCALE "))!;
  assert.ok(dlab.p[1] > dscale.p[1] && dscale.p[1] > dfrom!.p[1], "the label, the scale, then the sheet of the circle");
  assert.ok(textBox(dlab).y1 < circle.c[1] - circle.r, "all under the detail");
  eng.dispose();
});

test("the next revision: letters without I, O, Q, S, X and Z, AA after Y, and numbers count on", () => {
  const seq = ["", "A", "H", "N", "R", "Y", "AA", "AY", "BA", "YY", "3", "b", "AI", "Rev 2"].map(nextRevision);
  assert.deepEqual(seq, ["A", "B", "J", "P", "T", "AA", "AB", "BA", "BB", "AAA", "4", "C", "", ""]);
});

test("common notes: units, filled-in values, and adding", async () => {
  const { commonNotes, addNote, hasNote, convertNotes } = await import("../src/drawnotes-catalog.ts");
  const ctx = { units: "mm" as const, partNumber: "mp-100", revision: "b", material: "6061-T6 Aluminum" };
  const flat = (c: typeof ctx | { units: "inch"; partNumber: string; revision: string; material: string }) => Object.fromEntries(commonNotes(c).flatMap((g) => g.notes).map((n) => [n.id, n.text]));
  const mm = flat(ctx);
  const inch = flat({ ...ctx, units: "inch" });
  assert.deepEqual(commonNotes(ctx).map((g) => g.group), ["Edges", "Finish", "Material and treatment", "Machining defaults", "Marking and inspection", "Threads and hardware"]);
  assert.equal(mm["break-edges"], "BREAK ALL SHARP EDGES 0.25-0.5 MM.");
  assert.equal(inch["break-edges"], "BREAK ALL SHARP EDGES .010-.020 IN.");
  assert.equal(convertNotes("BREAK ALL SHARP EDGES .010-.020 IN [0.25-0.5].", { ...ctx, units: "inch" }, ctx), mm["break-edges"], "an older inch note with brackets");
  assert.match(mm["thread-class"], /6H/);
  assert.match(inch["thread-class"], /2B/);
  assert.match(mm.roughness, /RA 3\.2 µm/);
  assert.match(inch.roughness, /125 µIN/);
  // Values Mill knows.
  assert.equal(mm.material, "MATERIAL: 6061-T6 ALUMINUM.");
  assert.match(mm.mark, /PART NUMBER MP-100 AND REVISION B/);
  const blank = flat({ ...ctx, partNumber: "", revision: "", material: "" });
  assert.equal(blank.material, "MATERIAL PER TITLE BLOCK.");
  assert.match(blank.mark, /^MARK PART NUMBER AND REVISION\./);
  // No spelling outside American, and ids are unique.
  const all = commonNotes(ctx).flatMap((g) => g.notes);
  assert.equal(new Set(all.map((n) => n.id)).size, all.length);
  // Adding skips a note that is already there; the text of a note converts with the units.
  let g = addNote("", mm["deburr"]);
  g = addNote(g, mm["break-edges"]);
  assert.equal(addNote(g, mm["deburr"].toLowerCase()), g);
  assert.ok(hasNote(g, mm["break-edges"]));
  assert.equal(g.split("\n").length, 2);
  const conv = convertNotes(g + "\nMY OWN NOTE.", ctx, { ...ctx, units: "inch" });
  assert.ok(conv.includes(inch["break-edges"]) && conv.endsWith("MY OWN NOTE."));
});

test("a stepped shaft with a bore gives each shoulder", () => {
  const step = (id: string, r: number, z: number, h: number) => [
    { id: `s${id}`, type: "sketch", name: id, plane: { ...XY, offset: z }, profiles: [{ type: "circle", x: 0, y: 0, r }] },
    { id, type: "extrude", name: id, sketch: `s${id}`, distance: h, op: "add" },
  ];
  const steps = [...step("a", 15, 0, 20), ...step("b", 10, 20, 30), ...step("c", 6, 50, 12.35)];
  const bore = (depth: number) => [
    { id: "sbore", type: "sketch", name: "bore", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 4 }] },
    { id: "bore", type: "extrude", name: "bore", sketch: "sbore", distance: depth, flip: true, op: "cut" },
  ];
  for (const more of [[], bore(25), bore(70)]) {
    const eng = build([...steps, ...more]);
    const inv = inventory(eng.body, eng.recognizeHoles());
    const sheet = drawingSheet(eng.body, { name: "shaft", date: "x" }, { autoViews: true }, inv);
    const given = sheet.cover.lin.filter((q) => q.axis === 2).flatMap((q) => [q.a, q.b]);
    for (const z of [20, 50, 62.35]) assert.ok(given.some((v) => Math.abs(v - z) < 1e-6), `${more.length ? more[1].distance : "no"} bore: ${z} in ${given}`);
    assert.deepEqual(gapsOf(inv, sheet.cover).map((g) => g.text), []);
    eng.dispose();
  }
});

test("a bolt circle off the axes of the view gives the angle of a hole from the nearest axis", () => {
  const ring = (a0: number, n: number, R = 30, r = 3) => Array.from({ length: n }, (_, i) => ((a0 + (360 / n) * i) * Math.PI) / 180).map((a) => ({ type: "circle", x: R * Math.cos(a), y: R * Math.sin(a), r }));
  const square = { type: "rect", x: 0, y: 0, w: 90, h: 90 };
  const disk = { type: "circle", x: 0, y: 0, r: 45 };
  const sheetOf = (profiles: any[], st: any = {}) => {
    const eng = build([
      { id: "s", type: "sketch", name: "s", plane: XY, profiles },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" },
    ]);
    const inv = inventory(eng.body, eng.recognizeHoles());
    const meta = { name: "f", date: "x" };
    const sheet = drawingSheet(eng.body, meta, st, inv);
    const out = { sheet, turn: sheet.dims.filter((d) => d.key.startsWith("bct:")).map((d) => d.text), gaps: gapsOf(inv, sheet.cover).map((g) => g.text), check: drawingCheck(eng.body, meta, st, inv) };
    eng.dispose();
    return out;
  };
  const turned = sheetOf([square, ...ring(15, 3)]);
  assert.deepEqual(turned.turn, ["15\u00b0"]);
  assert.deepEqual(turned.gaps, []);
  assert.deepEqual(sheetOf([square, { type: "circle", x: 0, y: 0, r: 12 }, ...ring(45, 4)]).turn, ["45\u00b0"]);
  // A hole on an axis needs no angle; neither does a round part with a single bolt circle.
  assert.deepEqual(sheetOf([square, ...ring(0, 3)]).turn, []);
  assert.deepEqual(sheetOf([square, ...ring(90, 3)]).turn, []);
  assert.deepEqual(sheetOf([disk, ...ring(17, 3)]).turn, []);
  // Two bolt circles on a round part: the second is turned from the first.
  const two = sheetOf([disk, ...ring(0, 6, 36), ...ring(22.5, 3, 20, 2)]);
  assert.deepEqual(two.turn, ["7.5\u00b0"]);
  assert.deepEqual(two.gaps, []);
  // Hidden, the angle is a gap, and the check offers to show the angle.
  const hid = sheetOf([square, ...ring(15, 3)], { overrides: { "bct:top:60": { hidden: true } } });
  assert.deepEqual(hid.gaps, ["Bolt circle \u00d860 along z: angle from the axis of the view not given"]);
  assert.equal(hid.check.rows[0].fix?.show, "bct:top:60");
});
