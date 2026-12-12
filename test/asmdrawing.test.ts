// The drawing of an assembly: ASSEMBLY in the title block, a parts list, item balloons that point at their parts, and
// only the overall sizes, for reference.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { assemblySheet } from "../src/asmkernel.ts";
import type { PlacedBody } from "../src/asmkernel.ts";
import { BALLOON_R, sheetToDXF, sheetToPDF } from "../src/drawing.ts";
import { chainSegments, projectionPrims, projectionPrimsFast } from "../src/dxf.ts";
import { R } from "../src/kernel/index.ts";
import type { AsmRow, PartMeta } from "../src/drawing.ts";
import { hardwareDoc } from "../src/hardware.ts";
import { DRAWING_MAX_PARTS, emptyDocument } from "../src/model.ts";
import type { Feature } from "../src/model.ts";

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

test("a long parts list is cut with a last row that counts the rest", () => {
  const { items, meta } = fixture();
  const rows: AsmRow[] = Array.from({ length: 25 }, (_, k) => ({ item: k + 1, name: `Bracket ${k + 1}`, qty: 1, material: "Steel 4140" }));
  const sheet = assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows } });
  const t = texts(sheet);
  assert.ok(t.includes("AND 14 MORE PARTS (SEE THE CSV PARTS LIST)"));
  assert.ok(t.includes("BRACKET 11") && !t.includes("BRACKET 12"));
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

test("a drawing of more parts than DRAWING_MAX_PARTS is refused with a message that points to the sub-assemblies", () => {
  const body = bodyOf(plate);
  const many: PlacedBody[] = Array.from({ length: DRAWING_MAX_PARTS + 1 }, (_, k) => ({ id: `i${k}`, name: "Plate", body, pos: [0, 0, 10 * k], quat: Q, part: "p1" }));
  const meta = { name: "Big", assembly: { rows: [{ item: 1, number: "", name: "Plate", qty: many.length, material: "" }], itemOf: { p1: 1 } } } as PartMeta;
  assert.throws(() => assemblySheet(many, meta), /at most 500 placed parts; this assembly has 501\. Draw a sub-assembly instead/);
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
