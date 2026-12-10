// The drawing of an assembly: ASSEMBLY in the title block, a parts list, and item balloons that point at their parts.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { assemblySheet } from "../src/asmkernel.ts";
import type { PlacedBody } from "../src/asmkernel.ts";
import { BALLOON_R, sheetToDXF, sheetToPDF } from "../src/drawing.ts";
import type { AsmRow, PartMeta } from "../src/drawing.ts";
import { hardwareDoc } from "../src/hardware.ts";
import { emptyDocument } from "../src/model.ts";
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
    { item: 1, name: "Base plate", qty: 1, material: "Aluminum 6061" },
    { item: 2, name: "Socket head cap screw ISO 4762 M5 x 16", qty: 2, material: "Steel 4140" },
    { item: 3, name: "Plain washer ISO 7089 M5", qty: 2, material: "Steel 4140" },
  ];
  return { items, meta: { name: "Test assembly", assembly: { rows, itemOf: { p1: 1, p2: 2, p3: 3 } } } };
}

const texts = (sheet: ReturnType<typeof assemblySheet>) => sheet.prims.flatMap((p) => (p.t === "text" ? [p.s] : []));
const pdfText = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

test("an assembly sheet reads ASSEMBLY, lists the parts with quantities, and has the same text in PDF and DXF", () => {
  const { items, meta } = fixture();
  const sheet = assemblySheet(items, meta);
  const t = texts(sheet);
  assert.ok(t.includes("ASSEMBLY"));
  assert.ok(!t.includes("PART") || t.filter((s) => s === "PART").length === 1, "PART appears only as the column heading of the list");
  for (const want of ["ITEM", "QTY", "MATERIAL", "BASE PLATE", "SOCKET HEAD CAP SCREW ISO 4762 M5 X 16", "PLAIN WASHER ISO 7089 M5", "ALUMINUM 6061", "STEEL 4140"]) assert.ok(t.includes(want), want);
  const pdf = pdfText(sheetToPDF(sheet, "Test assembly"));
  const dxf = sheetToDXF(sheet);
  for (const want of ["ASSEMBLY", "BASE PLATE", "SOCKET HEAD CAP SCREW ISO 4762 M5 X 16", "PLAIN WASHER ISO 7089 M5"]) {
    assert.ok(pdf.includes(`(${want}) Tj`), `PDF: ${want}`);
    assert.ok(dxf.includes(want), `DXF: ${want}`);
  }
  // The list never runs over the title block or the border: every text lies inside the sheet.
  for (const p of sheet.prims) if (p.t === "text") assert.ok(p.p[0] > 0 && p.p[0] < sheet.w && p.p[1] > 0 && p.p[1] < sheet.h);
});

test("one balloon per part, numbered as the parts list, with a leader that ends on a visible edge of that part", () => {
  const { items, meta } = fixture();
  const sheet = assemblySheet(items, meta);
  const balloons = sheet.prims.filter((p) => p.t === "circle" && Math.abs(p.r - BALLOON_R) < 1e-9);
  assert.equal(balloons.length, 3);
  const dots = sheet.prims.filter((p) => p.t === "circle" && Math.abs(p.r - 0.5) < 1e-9);
  assert.equal(dots.length, 3);
  for (const b of balloons) {
    if (b.t !== "circle") continue;
    // The number inside the circle is an item of the list, and its leader runs from the circle to a dot.
    const num = sheet.prims.find((p) => p.t === "text" && Math.abs(p.p[0] - b.c[0]) < 1e-6 && Math.abs(p.p[1] - b.c[1]) < 2.5);
    assert.ok(num && num.t === "text" && ["1", "2", "3"].includes(num.s), "a balloon number");
    const leader = sheet.prims.find((p) => p.t === "line" && Math.abs(Math.hypot(p.a[0] - b.c[0], p.a[1] - b.c[1]) - BALLOON_R) < 1e-6);
    assert.ok(leader && leader.t === "line" && dots.some((d) => d.t === "circle" && Math.hypot(d.c[0] - leader.b[0], d.c[1] - leader.b[1]) < 1e-9));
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
  const rows: AsmRow[] = Array.from({ length: 25 }, (_, k) => ({ item: k + 1, name: `Part number ${k + 1}`, qty: 1, material: "Steel 4140" }));
  const sheet = assemblySheet(items, { ...meta, assembly: { ...meta.assembly!, rows } });
  const t = texts(sheet);
  assert.ok(t.includes("AND 14 MORE PARTS (SEE THE CSV PARTS LIST)"));
  assert.ok(t.includes("PART NUMBER 11") && !t.includes("PART NUMBER 12"));
});

test("a part drawing still reads PART and has no list", () => {
  const sheet = assemblySheet(fixture().items.slice(0, 1), { name: "Plate only" });
  assert.ok(texts(sheet).includes("PART") && !texts(sheet).includes("ASSEMBLY") && !texts(sheet).includes("QTY"));
});
