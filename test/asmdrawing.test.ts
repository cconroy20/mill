// The drawing of an assembly: ASSEMBLY in the title block, a parts list, item balloons that point at their parts, and
// only the overall sizes, for reference.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { assemblySection, assemblySheet } from "../src/asmkernel.ts";
import type { PlacedBody } from "../src/asmkernel.ts";
import { BALLOON_R, sheetToDXF, sheetToPDF } from "../src/drawing.ts";
import { chainSegments, projectionPrims, projectionPrimsFast } from "../src/dxf.ts";
import { R } from "../src/kernel/index.ts";
import type { AsmRow, PartMeta } from "../src/drawing.ts";
import { hardwareDoc } from "../src/hardware.ts";
import { DRAWING_MAX_PARTS, DRAWING_MAX_PLACED } from "../src/model.ts";
import type { Feature, V3 } from "../src/model.ts";
import { explode } from "../src/explode.ts";
import type { AsmInstance, Box } from "../src/assembly.ts";
import type { Mate, MateEnd, MateGeom } from "../src/mates.ts";

before(async () => {
  await initKernel();
});

const bodyOf = (f: Feature[]) => {
  const e = new Engine();
  e.rebuild(f);
  return e.body;
};
const plate: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 6, op: "add" },
];
const Q: [number, number, number, number] = [0, 0, 0, 1];

/** A plate with two screws and a washer under each, and the parts list that goes with them. */
function fixture(): { items: PlacedBody[]; meta: PartMeta } {
  const screw = bodyOf(hardwareDoc("shcs", "M5", 16).features);
  const washer = bodyOf(hardwareDoc("washer", "M5").features);
  const base = bodyOf(plate);
  const items: PlacedBody[] = [
    { id: "i1", name: "Base plate", body: base, pos: [0, 0, 0], quat: Q, part: "p1" },
    { id: "i2", name: "Screw", body: screw, pos: [-15, 0, 7], quat: Q, part: "p2" },
    { id: "i3", name: "Screw", body: screw, pos: [15, 0, 7], quat: Q, part: "p2" },
    { id: "i4", name: "Washer", body: washer, pos: [-15, 0, 6], quat: Q, part: "p3" },
    { id: "i5", name: "Washer", body: washer, pos: [15, 0, 6], quat: Q, part: "p3" },
  ];
  const rows: AsmRow[] = [
    { item: 1, number: "MA-0101", name: "Base plate", qty: 1, material: "Aluminum 6061" },
    { item: 2, number: "91292A126", name: "Socket head cap screw ISO 4762 M5 x 16", qty: 2, material: "Steel 4140" },
    { item: 3, number: "93475A240", name: "Plain washer ISO 7089 M5", qty: 2, material: "Steel 4140" },
  ];
  return { items, meta: { name: "Test assembly", assembly: { rows, itemOf: { p1: 1, p2: 2, p3: 3 } } } };
}

const texts = (sheet: ReturnType<typeof assemblySheet>) => sheet.prims.flatMap((p) => (p.t === "text" ? [p.s] : []));
const pdfText = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

test("an assembly sheet reads ASSEMBLY, lists the parts with part numbers and quantities, and has the same text in PDF and DXF", () => {
  const { items, meta } = fixture();
  const sheet = assemblySheet(items, meta);
  const t = texts(sheet);
  assert.ok(t.includes("ASSEMBLY"));
  assert.ok(!t.includes("PART"), "the title block does not read PART");
  for (const want of ["ITEM", "PART NUMBER", "DESCRIPTION", "MATERIAL", "QTY", "MA-0101", "91292A126", "BASE PLATE", "STEEL 4140"]) assert.ok(t.includes(want), want);
  // A description too long for its column goes on two lines.
  const all = t.join(" ");
  for (const want of ["SOCKET HEAD CAP SCREW ISO 4762 M5 X 16", "PLAIN WASHER ISO 7089 M5", "ALUMINUM 6061"]) assert.ok(all.includes(want), want);
  assert.ok(!t.includes("SOCKET HEAD CAP SCREW ISO 4762 M5 X 16"), "the long description is broken");
  // The mass of the whole stands in the title block when it is known.
  assert.ok(!t.includes("MASS"));
  const heavy = texts(assemblySheet(items, { ...meta, massG: 1234 }));
  assert.ok(heavy.includes("MASS") && heavy.includes("1.234 kg"), heavy.filter((x) => /kg|g$/.test(x)).join(" "));
  const pdf = pdfText(sheetToPDF(sheet, "Test assembly"));
  const dxf = sheetToDXF(sheet);
  for (const want of t.filter((x) => /^[A-Z0-9][A-Z0-9 .-]*$/.test(x))) {
    assert.ok(pdf.includes(`(${want}) Tj`), `PDF: ${want}`);
    assert.ok(dxf.includes(want), `DXF: ${want}`);
  }
  // The list never runs over the title block or the border: every text lies inside the sheet.
  for (const p of sheet.prims) if (p.t === "text") assert.ok(p.p[0] > 0 && p.p[0] < sheet.w && p.p[1] > 0 && p.p[1] < sheet.h);
});

test("one balloon per part, numbered as the parts list, with a leader that ends in an arrowhead on a visible edge of that part", () => {
  const { items, meta } = fixture();
  const sheet = assemblySheet(items, meta);
  const balloons = sheet.prims.filter((p) => p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9);
  assert.equal(balloons.length, 3);
  const heads = sheet.prims.filter((p) => p.t === "tri");
  for (const b of balloons) {
    if (b.t !== "circle") continue;
    // The number inside the circle is an item of the list, and its leader runs from the circle to the tip of an arrowhead.
    const num = sheet.prims.find((p) => p.t === "text" && Math.abs(p.p[0] - b.c[0]) < 1e-6 && Math.abs(p.p[1] - b.c[1]) < 2.5);
    assert.ok(num && num.t === "text" && ["1", "2", "3"].includes(num.s), "a balloon number");
    const leader = sheet.prims.find((p) => p.t === "line" && Math.abs(Math.hypot(p.a[0] - b.c[0], p.a[1] - b.c[1]) - BALLOON_R) < 1e-6);
    assert.ok(leader && leader.t === "line" && heads.some((d) => d.t === "tri" && Math.hypot(d.pts[0][0] - leader.b[0], d.pts[0][1] - leader.b[1]) < 1e-9));
    // A part placed twice has its count beside its balloon.
    const count = sheet.prims.find((p) => p.t === "text" && p.s === "2X" && Math.abs(p.p[1] + (0.718 * p.h) / 2 - b.c[1]) < 1e-6 && Math.abs(Math.abs(p.p[0] - b.c[0]) - BALLOON_R - 1.2) < 1e-6);
    assert.equal(!!count, num.t === "text" && num.s !== "1", `the count beside balloon ${num.t === "text" ? num.s : ""}`);
  }
  const nums = balloons.map((b) => (b.t === "circle" ? (sheet.prims.find((p) => p.t === "text" && Math.abs(p.p[0] - b.c[0]) < 1e-6 && Math.abs(p.p[1] - b.c[1]) < 2.5) as any).s : "")).sort();
  assert.deepEqual(nums, ["1", "2", "3"]);
  // Balloons do not touch each other.
  for (let i = 0; i < balloons.length; i++) for (let j = i + 1; j < balloons.length; j++) {
    const a = balloons[i], b = balloons[j];
    if (a.t === "circle" && b.t === "circle") assert.ok(Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) >= 2 * BALLOON_R);
  }
  if (process.env.ASMDRAW_OUT) {
    fs.writeFileSync(`${process.env.ASMDRAW_OUT}/asm.pdf`, sheetToPDF(sheet, "Test assembly"));
  }
});

test("a long parts list goes on from the first sheet onto sheets of its own after the views, with every row and the sheet numbers counted", () => {
  const { items, meta } = fixture();
  const rows: AsmRow[] = Array.from({ length: 140 }, (_, k) => ({ item: k + 1, name: `Bracket ${k + 1}`, qty: 1, material: "Steel 4140" }));
  const sheet = assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows } });
  const sheets = [sheet, ...(sheet.more ?? [])];
  assert.ok(sheets.length >= 2, `${sheets.length} sheets`);
  const t = texts(sheet);
  assert.ok(t.includes("CONTINUED ON SHEET 2"), t.filter((x) => /CONTINUED/.test(x)).join(" "));
  assert.ok(t.includes(`1 OF ${sheets.length}`));
  // Each row stands once on one of the sheets, in order.
  const all = sheets.flatMap((sh) => texts(sh));
  for (let k = 1; k <= 140; k++) assert.equal(all.filter((x) => x === `BRACKET ${k}`).length, 1, `BRACKET ${k}`);
  assert.ok(!all.some((x) => /MORE PARTS/.test(x)));
  sheets.forEach((sh, k) => {
    assert.equal(sh.sheetNo, k + 1);
    assert.equal(sh.sheetCount, sheets.length);
    assert.ok(texts(sh).includes(`${k + 1} OF ${sheets.length}`), `sheet ${k + 1}`);
    // The list never runs over the border or the title block of its sheet.
    for (const p of sh.prims) if (p.t === "text") assert.ok(p.p[0] > 0 && p.p[0] < sh.w && p.p[1] > 0 && p.p[1] < sh.h);
  });
  // A short list stays whole on the first sheet.
  const short = texts(assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows: rows.slice(0, 12) } }));
  assert.ok(short.includes("BRACKET 12") && !short.some((x) => /CONTINUED/.test(x)));
});

test("an item drawn again on a sheet of its own: a later sheet with ITEM n and its description in the title block, its own larger scale, and the sheets numbered through", () => {
  const { items, meta } = fixture();
  const iso = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const sheet = assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, details: [{ item: 2, name: "Socket head cap screw ISO 4762 M5 x 16", ids: ["i2"] }] } }, { views: iso });
  const sheets = [sheet, ...(sheet.more ?? [])];
  assert.equal(sheets.length, 2);
  const [one, two] = sheets.map((sh) => texts(sh));
  assert.ok(one.includes("1 OF 2") && two.includes("2 OF 2"));
  assert.ok(two.includes("ITEM 2") && two.includes("SOCKET HEAD CAP SCREW ISO 4762 M5 X 16"));
  assert.ok(!two.includes("ASSEMBLY") && !two.includes("PART NUMBER"), "no parts list on the sheet of the item");
  // The screw, 21 mm long, is drawn larger than the whole, with its overall sizes for reference.
  assert.ok(sheets[1].scale > sheets[0].scale, `${sheets[1].scaleLabel} vs ${sheets[0].scaleLabel}`);
  assert.ok(two.includes("(21)"), two.filter((x) => x.startsWith("(")).join(" "));
  // Nothing on that sheet answers to the dialog.
  assert.equal(sheets[1].dims.length, 0);
  assert.ok(sheets[1].prims.every((p) => !(p as { key?: string }).key && !(p as { grp?: string }).grp));
});

test("a sub-assembly drawn again on a sheet of its own: its own parts list over the title block of that sheet, clear of the views, and a balloon for each of its lines", () => {
  const { items, meta } = fixture();
  const iso = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const rows: AsmRow[] = [
    { item: 1, number: "91292A126", name: "Socket head cap screw ISO 4762 M5 x 16", qty: 1, material: "Steel 4140" },
    { item: 2, number: "93475A240", name: "Plain washer ISO 7089 M5", qty: 1, material: "Steel 4140" },
  ];
  const details = [{ item: 2, name: "Screw with washer", ids: ["i2", "i4"], list: { rows, of: { i2: 1, i4: 2 } } }];
  const sheet = assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, details } }, { views: iso });
  const two = sheet.more![0];
  const t = texts(two);
  assert.ok(t.includes("ITEM 2") && t.includes("SCREW WITH WASHER"));
  for (const want of ["PART NUMBER", "DESCRIPTION", "MATERIAL", "QTY", "91292A126", "93475A240"]) assert.ok(t.includes(want), want);
  assert.ok(t.includes("2 OF 2"));
  // The list stands over the title block of a later sheet, and no line of a view runs into it.
  const head = two.prims.find((p) => p.t === "text" && p.s === "PART NUMBER")!;
  assert.ok(head.t === "text" && head.p[1] > 10 + 25, `${head.t === "text" && head.p[1]}`);
  const x0 = two.w - 10 - 150;
  const y1 = head.t === "text" ? head.p[1] + 5 : 0;
  for (const p of two.prims) if (p.t === "line" && p.layer === "VISIBLE") for (const q of [p.a, p.b]) assert.ok(!(q[0] > x0 && q[1] < y1), `a line of a view at ${q}`);
  // A balloon for the screw and one for the washer, numbered as the list of the sub-assembly.
  const balloons = two.prims.filter((p) => p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9);
  assert.equal(balloons.length, 2);
  const nums = two.prims.flatMap((p) => (p.t === "text" && balloons.some((b) => b.t === "circle" && Math.hypot(p.p[0] - b.c[0], p.p[1] + 1.5 - b.c[1]) < BALLOON_R) ? [p.s] : []));
  assert.deepEqual(nums.sort(), ["1", "2"]);
});

test("a quantity written by hand, such as AR, stands in the QTY column in place of the count, and the balloon of the item then shows no count", () => {
  const { items, meta } = fixture();
  const views = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const before = texts(assemblySheet(items, meta, { views, autoViews: false }));
  assert.equal(before.filter((x) => x === "2X").length, 2);
  const rows = meta.assembly!.rows.map((r) => (r.item === 3 ? { ...r, qtyText: "ar" } : r));
  const t = texts(assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows } }, { views, autoViews: false }));
  assert.ok(t.includes("AR"));
  assert.equal(t.filter((x) => x === "2X").length, 1, "the screws keep their count; the washers have none");
});

test("materials in the general notes: one note for each material after the notes of the drawing, and no MATERIAL column", () => {
  const { items, meta } = fixture();
  const t = texts(assemblySheet(items, meta, { materialNotes: true, generalNotes: "Break sharp edges" }));
  assert.ok(!t.includes("MATERIAL"), "no MATERIAL column");
  assert.ok(t.includes("1. BREAK SHARP EDGES"), t.filter((x) => /^\d\./.test(x)).join(" | "));
  assert.ok(t.includes("2. MATERIAL OF ITEM 1: ALUMINUM 6061"));
  assert.ok(t.includes("3. MATERIAL OF ITEMS 2 AND 3: STEEL 4140"));
  // The description takes the width of the material column, as on a list with no material named.
  assert.ok(t.includes("PLAIN WASHER ISO 7089 M5"));
  // Off: the column, and no such notes.
  const off = texts(assemblySheet(items, meta, { generalNotes: "Break sharp edges" }));
  assert.ok(off.includes("MATERIAL") && !off.some((x) => x.includes("MATERIAL OF")));
});

test("a parts list with no material named leaves the MATERIAL column out and gives its width to the description", () => {
  const { items, meta } = fixture();
  const rows: AsmRow[] = meta.assembly!.rows.map((r) => ({ ...r, material: "" }));
  const t = texts(assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows } }));
  assert.ok(!t.includes("MATERIAL"));
  for (const want of ["ITEM", "PART NUMBER", "DESCRIPTION", "QTY", "BASE PLATE"]) assert.ok(t.includes(want), want);
  // The wider column holds on one line a description that the narrower column breaks.
  assert.ok(t.includes("PLAIN WASHER ISO 7089 M5"));
  assert.ok(!texts(assemblySheet(items, meta)).includes("PLAIN WASHER ISO 7089 M5"));
});

test("an assembly gives only its overall sizes, in parentheses, and none of the dimensions or callouts of its parts", () => {
  const { items, meta } = fixture();
  const sheet = assemblySheet(items, meta);
  const dims = sheet.dims.filter((d) => !d.key.startsWith("balloon:"));
  assert.deepEqual(dims.map((d) => d.key).sort(), ["overall:x", "overall:y", "overall:z"]);
  assert.deepEqual(dims.map((d) => d.text).sort(), ["(21.0)", "(40.0)", "(60.0)"]);
  assert.ok(!texts(sheet).some((x) => x.includes("\u00d8")), "no diameter callouts");
});

test("an assembly drawn with the isometric view only: the view is the main view of the sheet, at the sheet scale and without a name", () => {
  const { items, meta } = fixture();
  const views = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const sheet = assemblySheet(items, meta, { views, autoViews: false });
  const iso = sheet.handles.find((h) => h.grp === "view:iso")!;
  assert.ok(iso, "the isometric view is drawn");
  assert.deepEqual(sheet.handles.map((h) => h.grp), ["view:iso"]);
  assert.equal(iso.scale, sheet.scale, "at the scale of the sheet");
  assert.ok(!texts(sheet).some((x) => x.startsWith("ISOMETRIC")), "no name under the main view");
  // Larger than in the corner beside three views, and the balloons stand clear of the title block and the list.
  const corner = assemblySheet(items, meta).handles.find((h) => h.grp === "view:iso")!;
  assert.ok(iso.box.x1 - iso.box.x0 > 1.5 * (corner.box.x1 - corner.box.x0), `${iso.box.x1 - iso.box.x0} vs ${corner.box.x1 - corner.box.x0}`);
  const tb = sheet.prims.filter((p) => p.t === "text" && p.s === "ITEM")[0];
  for (const p of sheet.prims) if (p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9 && tb?.t === "text") assert.ok(!(p.c[0] + BALLOON_R > tb.p[0] - 2 && p.c[1] - BALLOON_R < tb.p[1] + 8), "a balloon clear of the parts list");
});

test("a balloon moved by hand stays where it was put; one hidden by hand is listed with the hidden dimensions", () => {
  const { items, meta } = fixture();
  const views = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const first = assemblySheet(items, meta, { views, autoViews: false });
  const iso = first.handles.find((h) => h.grp === "view:iso")!;
  const mid = [(iso.box.x0 + iso.box.x1) / 2, (iso.box.y0 + iso.box.y1) / 2];
  const sheet = assemblySheet(items, meta, { views, autoViews: false, overrides: { "balloon:1": { at: [-30, 20] }, "balloon:3": { hidden: true } } });
  const circles = sheet.prims.filter((p) => p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9);
  assert.equal(circles.length, 2);
  assert.ok(circles.some((p) => p.t === "circle" && Math.hypot(p.c[0] - (mid[0] - 30), p.c[1] - (mid[1] + 20)) < 1e-6), "balloon 1 where it was put");
  assert.deepEqual(sheet.hiddenDims.map((d) => d.key), ["balloon:3"]);
  assert.deepEqual(sheet.dims.find((d) => d.key === "balloon:1")?.anchor, [-30, 20]);
});

test("a sub-assembly on one line of the parts list: one balloon for it, with the count of its copies", () => {
  // Each screw and its washer form a sub-assembly, the two copies alike: two lines, the plate and the screw set.
  const { items } = fixture();
  const grouped = items.map((i) => (i.part === "p1" ? i : { ...i, part: "group:g1" }));
  const rows: AsmRow[] = [
    { item: 1, number: "MA-0101", name: "Base plate", qty: 1, material: "Aluminum 6061" },
    { item: 2, number: "MA-0200", name: "Screw set", qty: 2, material: "" },
  ];
  const sheet = assemblySheet(grouped, { name: "Grouped", assembly: { rows, itemOf: { p1: 1, "group:g1": 2 } } });
  assert.deepEqual(sheet.dims.filter((d) => d.key.startsWith("balloon:")).map((d) => d.key).sort(), ["balloon:1", "balloon:2"]);
  assert.equal(sheet.dims.find((d) => d.key === "balloon:2")?.text, "2 (2X)");
  for (const want of ["SCREW SET", "MA-0200"]) assert.ok(texts(sheet).includes(want), want);
});

test("the views of an assembly are found on a mesh (on the exact surfaces where the kernel has no mesh projection): the edges of a plate seen in the isometric view, as the exact projection gives them", () => {
  const body = bodyOf(plate);
  const cam = new R.ProjectionCamera([0, 0, 0], [1, -1, 1], [1, 1, 0]);
  const fast = projectionPrimsFast(body, cam, 0.01);
  const exact = projectionPrims(body, cam).filter((p) => p.layer !== "HIDDEN");
  // Nine edges of a box show in an isometric view, each one straight line.
  assert.equal(fast.length, 9, JSON.stringify(fast.map((p) => p.t)));
  assert.ok(fast.every((p) => p.t === "line"));
  const ends = (ps: ReturnType<typeof projectionPrims>): [number, number][] => ps.flatMap((p) => (p.t === "line" ? [p.a, p.b] : []));
  for (const q of ends(fast)) assert.ok(ends(exact).some((e) => Math.hypot(e[0] - q[0], e[1] - q[1]) < 1e-6), `an end of an edge at ${q}`);
});

/** The fixture with holes through the plate, a second plate under it, and the screws and washers marked as hardware left whole in sections. */
function sectionFixture(): { items: PlacedBody[]; meta: PartMeta } {
  const { items, meta } = fixture();
  const holed = (t: number): Feature[] => [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: -15, y: 0, r: 2.75 }, { type: "circle", x: 15, y: 0, r: 2.75 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: t, op: "add" },
  ];
  items[0] = { ...items[0], body: bodyOf(holed(6)) };
  for (const it of items.slice(1)) Object.assign(it, { hardware: true, whole: true });
  items.push({ id: "i6", name: "Under plate", body: bodyOf(holed(8)), pos: [0, 0, -8], quat: Q, part: "p4" });
  meta.assembly!.rows.push({ item: 4, number: "MA-0102", name: "Under plate", qty: 1, material: "Steel 4140" });
  meta.assembly!.itemOf!.p4 = 4;
  return { items, meta };
}

const rangeOf = (polys: [number, number][][], k: 0 | 1) => {
  const v = polys.flat().map((q) => q[k]);
  return [Math.min(...v), Math.max(...v)];
};

test("an assembly section cuts each part on its own and hatches the parts that touch in different styles; the screws along the plane are drawn whole, and are hatched when the plane crosses them", () => {
  const { items } = sectionFixture();
  // Through the center lines of the screws: the two plates are cut, and the screws and washers are not.
  const y = assemblySection(items, { axis: "y", offset: 0 })!;
  assert.equal(y.parts!.length, 2);
  assert.notEqual(y.parts![0].style, y.parts![1].style);
  for (const p of y.parts!) assert.ok(rangeOf(p.boundary, 1)[1] <= 6 + 1e-6, "only the plates are cut");
  // The head of each screw is still drawn, whole, in the section (its top at z = 12).
  for (const x of [-15, 15]) {
    const pts = y.front.flatMap((p) => (p.t === "line" ? [p.a, p.b] : p.t === "poly" ? p.pts : []));
    assert.ok(pts.some((q) => Math.abs(q[1] - 12) < 1e-3 && Math.abs(q[0] - x) < 4.5), `the head of the screw at x = ${x}`);
  }
  // A screw not marked whole is cut like any other part.
  assert.equal(assemblySection(items.map((i) => ({ ...i, whole: false })), { axis: "y", offset: 0 })!.parts!.length, 6);
  // Across the screws: each screw is hatched, both in one style (one part), and in a style other than the plate around it.
  const z = assemblySection(items, { axis: "z", offset: 0 })!;
  const screws = z.parts!.filter((p) => rangeOf(p.boundary, 0)[1] - rangeOf(p.boundary, 0)[0] < 6);
  const plates = z.parts!.filter((p) => !screws.includes(p));
  assert.equal(screws.length, 2);
  assert.equal(plates.length, 1);
  assert.equal(screws[0].style, screws[1].style);
  assert.notEqual(screws[0].style, plates[0].style);
});

test("an assembly section on the sheet: SECTION A-A in place of the front view, with the cutting line on the top view and the hatching of the two plates at two angles", () => {
  const { items, meta } = sectionFixture();
  const views = { front: true, top: true, right: false, left: false, back: false, bottom: false, iso: false };
  const sheet = assemblySheet(items, meta, { views, sections: [{ axis: "y", offset: 0, replaces: true }] });
  const t = texts(sheet);
  assert.ok(t.includes("SECTION A-A"), t.filter((x) => /SECTION/.test(x)).join(" "));
  assert.ok(sheet.prims.some((p) => p.layer === "CUTTING"), "the cutting line");
  const slopes = new Set(sheet.prims.flatMap((p) => (p.t === "line" && p.layer === "HATCH" ? [Math.sign((p.b[0] - p.a[0]) * (p.b[1] - p.a[1]))] : [])));
  assert.deepEqual([...slopes].sort(), [-1, 1]);
  // Only the overall sizes and the balloons: no dimension of a part in the section.
  assert.ok(sheet.dims.every((d) => d.key.startsWith("overall:") || d.key.startsWith("balloon:")), sheet.dims.map((d) => d.key).join(" "));
});

test("an exploded view moves each part out of the part it is mated to: along the center line of a round face, else along the normal of a flat face, else out from the middle; a direction or a distance set by hand is used in place of the one found", () => {
  const inst = (id: string, pos: V3, fixed = false): AsmInstance => ({ id, part: id, name: id, pos, quat: Q, ...(fixed ? { fixed } : {}) });
  const own: Record<string, Box> = {
    plate: { min: [-30, -20, 0], max: [30, 20, 6] },
    cover: { min: [-30, -20, 0], max: [30, 20, 4] },
    screw: { min: [-4, -4, 0], max: [4, 4, 20] },
    pin: { min: [-10, -1, -1], max: [10, 1, 1] },
  };
  const insts = [inst("plate", [0, 0, 0], true), inst("cover", [0, 0, 6]), inst("screw", [-15, 0, 10]), inst("pin", [50, 0, 3])];
  const face = (name: string) => ({ name, type: "", c: [0, 0, 0] as V3, n: [0, 0, 1] as V3 });
  const mates: Mate[] = [
    { id: "m1", name: "m1", kind: "flat", a: { inst: "plate", face: face("top") }, b: { inst: "cover", face: face("bottom") } },
    { id: "m2", name: "m2", kind: "axis", a: { inst: "cover", face: face("hole") }, b: { inst: "screw", face: face("shank") } },
  ];
  // The center line of the hole points down, into the plate: the screw still goes up and out.
  const geomOf = (end: MateEnd): MateGeom | null => (end.face.name === "top" ? { kind: "plane", p: [0, 0, 6], n: [0, 0, 1] } : end.face.name === "hole" ? { kind: "axis", p: [-15, 0, 0], d: [0, 0, -1] } : null);
  const units = insts.map((i) => ({ members: [i], item: i.id }));
  const run = (st = {}) => explode(units, (i) => own[i.id], mates, (e) => geomOf(e), st);
  const near = (a: V3 | undefined, b: V3) => !!a && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9;
  // The gap is 0.12 of the diagonal of the whole: x from -30 to 60, y from -20 to 20, z from 0 to 30.
  const gap = 0.12 * Math.hypot(90, 40, 30);
  const ex = run();
  assert.ok(!ex.off.has("plate"), "the fixed part stays");
  assert.ok(near(ex.off.get("cover"), [0, 0, 4 + gap]), `cover ${ex.off.get("cover")}`);
  assert.ok(near(ex.off.get("screw"), [0, 0, 4 + gap + 20 + gap]), `screw ${ex.off.get("screw")}`);
  assert.ok(near(ex.off.get("pin"), [20 + gap, 0, 0]), `pin ${ex.off.get("pin")}`);
  // A trail for each part that moved, from its place (moved with the part it is mated to) to where it went, as long as the gap.
  assert.equal(ex.trails.length, 3);
  const screwTrail = ex.trails.find(([a]) => Math.abs(a[0] + 15) < 1e-9)!;
  assert.ok(near(screwTrail[0], [-15, 0, 30 + 4 + gap]) && near(screwTrail[1], [-15, 0, 30 + 4 + 2 * gap]), JSON.stringify(screwTrail));
  // Set by hand: a direction and a distance; a part that stays with the part it is mated to; twice the spacing.
  assert.ok(near(run({ items: { screw: { dir: "-x", dist: 25 } } }).off.get("screw"), [-25, 0, 4 + gap]));
  const stays = run({ items: { screw: { dir: "none" } } });
  assert.ok(near(stays.off.get("screw"), [0, 0, 4 + gap]));
  assert.equal(stays.trails.length, 2);
  assert.ok(near(run({ spread: 2 }).off.get("cover"), [0, 0, 2 * (4 + gap)]));
});

test("an exploded assembly sheet: the isometric view of the parts moved apart, with a balloon on each part and the trails drawn as thin dashed lines", () => {
  const { items, meta } = fixture();
  const views = { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true };
  const plain = assemblySheet(items, meta, { views, autoViews: false });
  // The screws go up 30 mm and the washers 10 mm, out of the plate.
  const off: Record<string, V3> = { i2: [0, 0, 30], i3: [0, 0, 30], i4: [0, 0, 10], i5: [0, 0, 10] };
  const moved = items.map((i) => (off[i.id] ? { ...i, off: off[i.id] } : i));
  const trails: [V3, V3][] = [[[-15, 0, 7], [-15, 0, 16]], [[15, 0, 7], [15, 0, 16]], [[-15, 0, 6], [-15, 0, 16]], [[15, 0, 6], [15, 0, 16]]];
  const sheet = assemblySheet(moved, { ...meta, assembly: { ...meta.assembly!, trails } }, { views, autoViews: false });
  const center = (sh: typeof sheet) => sh.prims.filter((p) => p.t === "line" && p.layer === "CENTER").length;
  assert.ok(center(sheet) > center(plain) + 4, `${center(sheet)} vs ${center(plain)} center lines`);
  assert.equal(sheet.prims.filter((p) => p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9).length, 3);
  // The parts moved apart stand taller in the view than the parts in place: from z = -9 to 12 in place, from 0 to 42 moved.
  const tall = (sh: typeof sheet) => {
    const v = sh.handles.find((h) => h.grp === "view:iso")!.box;
    return (v.y1 - v.y0) / sh.scale;
  };
  assert.ok(tall(sheet) > tall(plain) + 15, `${tall(sheet)} vs ${tall(plain)}`);
});

test("a drawing of more parts than DRAWING_MAX_PARTS besides the hardware, or of more placements than DRAWING_MAX_PLACED, is refused with a message that points to the sub-assemblies", () => {
  const body = bodyOf(plate);
  const meta = (n: number) => ({ name: "Big", assembly: { rows: [{ item: 1, number: "", name: "Plate", qty: n, material: "" }], itemOf: { p1: 1 } } }) as PartMeta;
  const parts: PlacedBody[] = Array.from({ length: DRAWING_MAX_PARTS + 1 }, (_, k) => ({ id: `i${k}`, name: "Plate", body, pos: [0, 0, 10 * k], quat: Q, part: "p1" }));
  assert.throws(() => assemblySheet(parts, meta(parts.length)), /at most 100 placed parts besides the hardware; this assembly has 101\. Draw a sub-assembly instead/);
  const all: PlacedBody[] = Array.from({ length: DRAWING_MAX_PLACED + 1 }, (_, k) => ({ id: `i${k}`, name: "Plate", body, pos: [0, 0, 10 * k], quat: Q, part: "p1", hardware: k >= 50 }));
  assert.throws(() => assemblySheet(all, meta(all.length)), /at most 500 placed parts, hardware included; this assembly has 501\. Draw a sub-assembly instead/);
});

test("straight pieces joined into lines and polylines: a run in line becomes one line, a curve one polyline, and a corner or a branch point ends each", () => {
  const segs = new Float64Array([
    // Three pieces in line.
    0, 0, 1, 0, 1, 0, 2, 0, 2, 0, 3, 0,
    // A square, its pieces out of order and one reversed.
    10, 0, 11, 0, 11, 1, 10, 1, 11, 0, 11, 1, 10, 1, 10, 0,
    // Three pieces that meet at one point.
    20, 0, 21, 0, 21, 0, 22, 0, 21, 0, 21, 1,
    // A quarter circle in six pieces, 15° each.
    ...[0, 1, 2, 3, 4, 5].flatMap((k) => [30 + Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12), 30 + Math.cos(((k + 1) * Math.PI) / 12), Math.sin(((k + 1) * Math.PI) / 12)]),
  ]);
  const out = chainSegments(segs, "OUTLINE", 1e-6);
  const lines = out.filter((p) => p.t === "line");
  const polys = out.filter((p) => p.t === "poly");
  // The square: four lines, each corner ending one.
  assert.equal(lines.filter((p) => p.t === "line" && Math.min(p.a[0], p.b[0]) >= 10 && Math.max(p.a[0], p.b[0]) <= 11).length, 4, "the four sides of the square");
  assert.ok(lines.some((p) => p.t === "line" && Math.min(p.a[0], p.b[0]) === 0 && Math.max(p.a[0], p.b[0]) === 3), "the run in line is one line");
  assert.equal(lines.filter((p) => p.t === "line" && Math.min(p.a[0], p.b[0]) >= 20 && Math.max(p.a[0], p.b[0]) <= 22).length, 3, "three lines from the branch point");
  assert.equal(polys.length, 1, "the quarter circle");
  assert.ok(polys[0].t === "poly" && polys[0].pts.length === 7);
});

test("a part drawing still reads PART and has no list", () => {
  const sheet = assemblySheet(fixture().items.slice(0, 1), { name: "Plate only" });
  assert.ok(texts(sheet).includes("PART") && !texts(sheet).includes("ASSEMBLY") && !texts(sheet).includes("QTY"));
});
