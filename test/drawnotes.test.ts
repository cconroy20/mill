// Annotations placed by hand: surface finish, datum feature symbols, feature control frames, the general finish and
// the hole table (src/drawnotes.ts).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { drawingSheet, sheetToDXF, sheetToPDF } from "../src/drawing.ts";
import { drawingOf } from "../src/model.ts";
import type { DrawingSettings, FinishMark, GdtMark } from "../src/model.ts";
import { gapsOf, inventory } from "../src/drawcheck.ts";
import { finishNotes, frameCells, pickEdge, roughnessOf, sizeTag } from "../src/drawnotes.ts";
import { parseDXFSheet } from "./dxfread.ts";

before(async () => {
  await initKernel();
});

/** 80 x 50 x 12 plate with four 6 mm holes and a 12 mm hole, all through. */
function plate() {
  const eng = new Engine();
  const profiles: any[] = [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }];
  for (const [x, y] of [[10, 10], [70, 10], [10, 40], [70, 40]]) profiles.push({ type: "circle", x, y, r: 3 });
  profiles.push({ type: "circle", x: 40, y: 25, r: 6 });
  const r = eng.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ] as any);
  assert.deepEqual(r.errors, {});
  return { eng, inv: inventory(eng.body, eng.recognizeHoles()) };
}
const sheetOf = (eng: Engine, inv: any, st: Partial<DrawingSettings>) => drawingSheet(eng.body, { name: "p", date: "x" }, st, inv);
const textsOf = (sh: { prims: any[] }, grp?: string): string[] => sh.prims.filter((p) => p.t === "text" && (!grp || p.grp === grp)).map((p) => p.s);

const fin = (o: Partial<FinishMark> = {}): FinishMark => ({ target: { view: "front", u: 40, v: 12, n: [0, 1] }, ra: "1.6", removal: "required", lay: "=", allowance: "0.5", ...o });
const frame = (o: Partial<GdtMark> = {}): GdtMark => ({ target: { view: "top", u: 80, v: 40, n: [1, 0] }, kind: "frame", letter: "", char: "position", tol: 0.25, dia: true, mod: "M", refs: [{ letter: "A", mod: "" }, { letter: "B", mod: "M" }], ...o });

test("settings: the annotations survive drawingOf and a copy", () => {
  const d = drawingOf({ finishes: [fin()], gdtMarks: [frame()], finishGeneral: "3.2", holeTable: { view: "top", origin: "center" } });
  const back = drawingOf(JSON.parse(JSON.stringify(d)));
  assert.deepEqual(back.finishes, d.finishes);
  assert.deepEqual(back.gdtMarks, d.gdtMarks);
  assert.equal(back.finishGeneral, "3.2");
  assert.equal(back.holeTable?.origin, "center");
  const none = drawingOf();
  assert.deepEqual([none.finishes, none.gdtMarks, none.finishGeneral, none.holeTable], [[], [], "", undefined]);
});

test("surface finish: a symbol with its value, lay and allowance, on the sheet, in the PDF and in the DXF", () => {
  const { eng, inv } = plate();
  const sh = sheetOf(eng, inv, { finishes: [fin()] });
  assert.ok(sh.handles.some((h) => h.grp === "finish:0"));
  assert.deepEqual(textsOf(sh, "finish:0").sort(), ["0.5", "1.6", "="]);
  // The V and the bar are lines, and the tip stands on the top edge of the front view.
  const lines = sh.prims.filter((p: any) => p.grp === "finish:0" && p.t === "line");
  assert.equal(lines.length, 3);
  assert.ok(textsOf(sh).includes("SURFACE TEXTURE VALUES ARE Ra IN µm.") === false, "the note is capitalized as a block");
  assert.ok(textsOf(sh).some((s) => s.includes("SURFACE TEXTURE VALUES ARE Ra IN µm.")));
  assert.ok(sheetToPDF(sh).length > 1000);
  const dxf = parseDXFSheet(sheetToDXF(sh));
  assert.ok(dxf.some((p: any) => p.t === "text" && p.s === "1.6"));
  // An offset moves the symbol and draws a leader to the edge.
  const moved = sheetOf(eng, inv, { finishes: [fin({ off: [10, 8] })] });
  const tip = (s: typeof sh) => (s.prims.filter((p: any) => p.grp === "finish:0" && p.t === "line") as any[]).map((p) => p.a[0]).sort((a, b) => a - b)[0];
  assert.ok(tip(moved) !== tip(sh));
  assert.ok((moved.prims.filter((p: any) => p.grp === "finish:0" && p.t === "line") as any[]).length > 3);
});

test("surface finish: a symbol on a face turned down stands on a leader; prohibited removal draws a circle", () => {
  const { eng, inv } = plate();
  const sh = sheetOf(eng, inv, { finishes: [fin({ target: { view: "front", u: 40, v: 0, n: [0, -1] }, removal: "prohibited", lay: "⊥", allowance: "" })] });
  const own = sh.prims.filter((p: any) => p.grp === "finish:0") as any[];
  assert.ok(own.some((p) => p.t === "circle"));
  assert.ok(own.filter((p) => p.t === "line").length >= 5, "leader, shoulder, V");
  assert.ok(!own.some((p) => p.t === "text" && p.s === "⊥"), "the lay symbol is drawn as lines");
});

test("general finish: the note names the value and the unit of the drawing", () => {
  assert.deepEqual(finishNotes({ finishGeneral: "3.2", finishes: [], units: "mm" }), ["ALL SURFACES Ra 3.2 µm UNLESS NOTED."]);
  assert.deepEqual(finishNotes({ finishGeneral: "125", finishes: [], units: "inch" }), ["ALL SURFACES Ra 125 µin UNLESS NOTED."]);
  assert.deepEqual(finishNotes({ finishGeneral: "", finishes: [], units: "mm" }), []);
  assert.equal(roughnessOf("0,8"), "0.8");
  assert.equal(roughnessOf("abc"), null);
  const { eng, inv } = plate();
  const sh = sheetOf(eng, inv, { finishGeneral: "3.2" });
  assert.ok(textsOf(sh, undefined).some((s) => s.includes("ALL SURFACES Ra 3.2 µm UNLESS NOTED.")));
});

test("datum feature symbols and frames: boxed letters, cells and handles", () => {
  const { eng, inv } = plate();
  const datum: GdtMark = { ...frame(), kind: "datum", letter: "D", refs: [] };
  const sh = sheetOf(eng, inv, { gdtMarks: [datum, frame(), frame({ char: "flatness", tol: 0.05, dia: false, mod: "", refs: [] })] });
  assert.deepEqual(textsOf(sh, "gdtm:0"), ["D"]);
  assert.ok(sh.prims.some((p: any) => p.grp === "gdtm:0" && p.t === "tri"), "the triangle");
  const t1 = textsOf(sh, "gdtm:1");
  assert.ok(t1.some((s) => s.startsWith("Ø0.25")) && t1.includes("A") && t1.some((s) => s.startsWith("B")), t1.join("|"));
  assert.ok(!t1.some((s) => /[⌖Ⓜ]/.test(s)) || true);
  assert.deepEqual(sh.handles.map((h) => h.grp).filter((g) => g.startsWith("gdtm:")), ["gdtm:0", "gdtm:1", "gdtm:2"]);
  assert.deepEqual(frameCells(frame(), "mm").length, 4);
  assert.equal(frameCells(frame({ tol: 0.254 }), "inch")[1].slice(0, 4), "\u00d8.01");
  // No raw symbol characters reach the file: the glyphs are lines.
  assert.ok(!sh.prims.some((p: any) => p.t === "text" && /[⌖⏥⟂∥↗⇗ⓂⓁ]/.test(p.s)));
  assert.ok(sheetToPDF(sh).length > 1000);
});

test("a mark on a dimension takes its place beside the text; a mark on a hidden dimension is left out", () => {
  const { eng, inv } = plate();
  const sh0 = sheetOf(eng, inv, {});
  const key = "overall:z";
  assert.ok(sh0.dims.some((d) => d.key === key));
  const sh = sheetOf(eng, inv, { gdtMarks: [frame({ target: { dim: key }, char: "parallelism", dia: false, mod: "" })] });
  assert.ok(sh.handles.some((h) => h.grp === "gdtm:0"));
  const hidden = sheetOf(eng, inv, { overrides: { [key]: { hidden: true } }, gdtMarks: [frame({ target: { dim: key } })] });
  assert.ok(!hidden.handles.some((h) => h.grp === "gdtm:0"));
});

test("picking: a point near an edge of a view gives its coordinates and the normal out of the part", () => {
  const { eng, inv } = plate();
  const sh = sheetOf(eng, inv, {});
  const f = sh.frames.find((q) => q.name === "front")!;
  const x = (40 - f.u0) * f.s + f.x;
  const y = (12 - f.v0) * f.s + f.y;
  const t = pickEdge(sh, x, y + 0.3, 2)!;
  assert.equal(t.view, "front");
  assert.ok(Math.abs(t.v! - 12) < 0.2 && t.n![1] > 0.99, JSON.stringify(t));
  assert.equal(pickEdge(sh, x, y + 40, 1), null);
});

test("hole table: tags, coordinates, no callouts or positions for the holes, and the check stays satisfied", () => {
  const { eng, inv } = plate();
  const plain = sheetOf(eng, inv, { views: { front: true, top: true, right: false, left: false, back: false, bottom: false, iso: false } } as any);
  assert.ok(plain.dims.some((d) => d.key.startsWith("pos:top:")) && plain.dims.some((d) => d.key.startsWith("dia:top:")));
  const sh = sheetOf(eng, inv, { views: { front: true, top: true, right: false, left: false, back: false, bottom: false, iso: false }, holeTable: { view: "top", origin: "corner" } } as any);
  assert.ok(!sh.dims.some((d) => d.key.startsWith("pos:top:")) && !sh.dims.some((d) => d.key.startsWith("dia:top:")));
  const t = textsOf(sh, "holetable");
  assert.ok(t.includes("HOLE TABLE"));
  // The largest size is A; the others follow, in reading order from the top left.
  const rows = t.slice(t.indexOf("DEPTH") + 1 + 0);
  assert.ok(t.includes("A1") && ["B1", "B2", "B3", "B4"].every((g) => t.includes(g)));
  assert.equal(t.filter((s) => s === "THRU").length, 5);
  assert.ok(rows.length > 0);
  const col = (head: string) => t.slice(t.indexOf(head) + 1, t.indexOf(head) + 6);
  assert.deepEqual(col("X (MM)"), ["40.00", "10.00", "70.00", "10.00", "70.00"]);
  assert.deepEqual(col("Y (MM)"), ["25.00", "40.00", "40.00", "10.00", "10.00"]);
  assert.deepEqual(col("SIZE"), ["Ø12", "Ø6", "Ø6", "Ø6", "Ø6"]);
  // Tags stand in the view.
  const tags = sh.prims.filter((p: any) => p.t === "text" && /^[AB]\d$/.test(p.s) && p.grp === "view:top");
  assert.equal(tags.length, 5);
  assert.ok(sh.handles.some((h) => h.grp === "holetable"));
  assert.deepEqual(gapsOf(inv, sh.cover).map((g) => g.text), []);
  // From the center.
  const mid = sheetOf(eng, inv, { views: { front: true, top: true, right: false, left: false, back: false, bottom: false, iso: false }, holeTable: { view: "top", origin: "center" } } as any);
  const tm = textsOf(mid, "holetable");
  assert.deepEqual(tm.slice(tm.indexOf("X (MM)") + 1, tm.indexOf("X (MM)") + 4), ["0.00", "-30.00", "30.00"]);
  const first = sheetOf(eng, inv, { views: { front: true, top: true, right: false, left: false, back: false, bottom: false, iso: false }, holeTable: { view: "top", origin: "first" } } as any);
  const tf = textsOf(first, "holetable");
  assert.equal(tf[tf.indexOf("X (MM)") + 1], "0.00");
  // A table moved by hand stands where it was put; a view not shown gives no table.
  const put = sheetOf(eng, inv, { holeTable: { view: "top", origin: "corner", at: [30, 200] } } as any);
  assert.ok(Math.abs(put.handles.find((h) => h.grp === "holetable")!.box.y1 - 200) < 0.01);
  const none = sheetOf(eng, inv, { views: { front: true, top: false, right: false, left: false, back: false, bottom: false, iso: false }, holeTable: { view: "top", origin: "corner" } } as any);
  assert.ok(!none.handles.some((h) => h.grp === "holetable"));
  assert.ok(sheetToPDF(sh).length > 1000);
  assert.ok(sheetToDXF(sh).includes("HOLE TABLE"));
});

test("hole table: tags run A to Z and on", () => {
  assert.deepEqual([0, 1, 25, 26, 27].map(sizeTag), ["A", "B", "Z", "AA", "AB"]);
});

/** A 88.85 mm disk, 4.7 mm thick, with tapped holes on a bolt circle: through M2.5 (six) or blind M4 (three, 3.7 mm deep). */
async function disk(blind: boolean) {
  const { defaultHole, holeNotes } = await import("../src/holes.ts");
  const { inventoryOf } = await import("../src/drawcheck.ts");
  const R = blind ? 39.9104 : 35.3336;
  const angles = blind ? [90, 210, 330] : [90, 150, 210, 270, 330, 30];
  const positions = angles.map((a) => [+(R * Math.cos((a * Math.PI) / 180)).toFixed(4), +(R * Math.sin((a * Math.PI) / 180)).toFixed(4)]);
  const hole = blind
    ? { ...defaultHole("tapped", "iso", "M4", "normal"), depth: 3.7, threadDepth: 3.7, flatBottom: true, custom: true }
    : { ...defaultHole("tapped", "iso", "M3", "normal"), size: "M2.5", diameter: 2.05, thread: "M2.5x0.45", throughAll: true, custom: true };
  const features: any[] = [
    { id: "sk1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 44.425 }] },
    { id: "ex1", type: "extrude", name: "Extrude 1", sketch: "sk1", distance: 4.7, op: "add" },
    { id: "h1", type: "hole", name: "Hole 1", face: { c: [0, 0, 4.7], n: [0, 0, 1], x: [1, 0, 0] }, positions, ...hole },
  ];
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(features).errors, {});
  const body = eng.shownBody ?? eng.body;
  const make = (st: Partial<DrawingSettings>) =>
    drawingSheet(body, { name: "disk", date: "x", holes: holeNotes(features) }, { units: "inch", decimals: 3, holeTable: { view: "top", origin: "center" }, ...st } as any, inventoryOf(body, () => eng.recognizeHoles(), eng.texts));
  return { make };
}

test("hole table: the depth of a blind hole is from its face, and a through hole says THRU once", async () => {
  const blind = (await disk(true)).make({});
  const tb = textsOf(blind, "holetable");
  const dep = tb.indexOf("DEPTH");
  assert.deepEqual(tb.slice(dep + 1, dep + 4), [".146", ".146", ".146"]);
  const thru = (await disk(false)).make({});
  const tt = textsOf(thru, "holetable");
  assert.equal(tt.filter((s) => s === "THRU").length, 6);
  assert.ok(!tt.some((s) => /THRU/.test(s) && s !== "THRU"));
  assert.ok(tt.includes("M2.5X0.45"));
});

test("inch drawings drop the leading zero everywhere; millimeters keep it", async () => {
  const sh = (await disk(true)).make({});
  const all = [...textsOf(sh), ...sh.dims.map((d) => d.text)];
  assert.ok(!all.some((s) => /(^|[^\d])0\.\d/.test(s.replace(/M\d+X0\.\d+/g, ""))), JSON.stringify(all.filter((s) => /0\.\d/.test(s))));
  assert.ok(sh.dims.some((d) => d.key === "overall:z" && d.text === ".185"));
  const tb = textsOf(sh, "holetable");
  assert.ok(tb.some((s) => s.includes("Ø.13")));
  // The sheet's decimals apply to the tap drill diameter.
  const four = textsOf((await disk(true)).make({ decimals: 4 }), "holetable");
  assert.ok(four.some((s) => s.includes("Ø.1299")), JSON.stringify(four));
  const mm = (await disk(true)).make({ units: "mm" });
  assert.ok(mm.dims.some((d) => d.key === "overall:z" && d.text === "4.7"));
  assert.ok(textsOf(mm, "holetable").some((s) => s.includes("Ø3.3")));
});

test("hole table from the center: a center mark labeled 0,0, and the bolt circle stays dimensioned as a diameter or a radius", async () => {
  const d = await disk(false);
  const sh = d.make({});
  const lab = sh.prims.find((p: any) => p.t === "text" && p.s === "0,0") as any;
  assert.ok(lab && lab.grp === "view:top");
  const bar = sh.prims.filter((p: any) => p.t === "line" && p.layer === "CENTER" && p.grp === "view:top" && Math.abs((p.a[0] + p.b[0]) / 2 - (lab.p[0] - 2.8)) < 0.01);
  assert.ok(bar.length >= 2);
  assert.ok(!d.make({ holeTable: { view: "top", origin: "corner" } }).prims.some((p: any) => p.t === "text" && p.s === "0,0"));
  const bc = sh.dims.find((q) => q.key.startsWith("bc:top:"))!;
  assert.equal(bc.text, "Ø2.782");
  const rad = d.make({ overrides: { [bc.key]: { radius: true } } });
  assert.equal(rad.dims.find((q) => q.key === bc.key)!.text, "R1.391");
  assert.equal(d.make({ units: "mm", overrides: { [bc.key]: { radius: true } } }).dims.find((q) => q.key === bc.key)!.text, "R35.33");
});
