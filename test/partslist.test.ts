// Materials from a parts list: the CSV is read, the material names of SolidWorks and other programs are found in the
// library, and the rows are matched to the parts of an assembly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_MATERIALS } from "../src/materials.ts";
import { materialFor, parseCsv, planMaterials, readPartsList } from "../src/partslist.ts";
import type { PartsList } from "../src/partslist.ts";

test("CSV: quoted cells with separators, doubled quotes and line breaks; semicolons and tabs", () => {
  assert.deepEqual(parseCsv('a,b,c\r\n"1, 2","say ""hi""",x\n"two\nlines",,\n'), [["a", "b", "c"], ["1, 2", 'say "hi"', "x"], ["two\nlines", "", ""]]);
  assert.deepEqual(parseCsv("﻿a;b\n1;2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv("a\tb\n1\t2\n\n"), [["a", "b"], ["1", "2"]]);
});

test("a SolidWorks parts list: title lines above the headings, the item number left alone", () => {
  const text = [
    "Bill of Materials,,,,",
    ",,,,",
    "ITEM NO.,PART NUMBER,DESCRIPTION,MATERIAL,QTY.",
    '1,BR-100,Base plate,"6061-T6 (SS)",1',
    "2,SH-200,Shaft,AISI 304,2",
    "3,,Spacer,Delrin 2700 NC010,4",
    "4,KN-300,Knob,Material <not specified>,1",
  ].join("\n");
  const list = readPartsList(text) as PartsList;
  assert.equal(typeof list, "object");
  assert.deepEqual(list.columns, { number: "PART NUMBER", description: "DESCRIPTION", material: "MATERIAL" });
  assert.equal(list.rows.length, 4);
  assert.deepEqual(list.rows[2], { number: "", description: "Spacer", material: "Delrin 2700 NC010" });
  assert.match(readPartsList("PART NUMBER,QTY\nA,1") as string, /no column headed Material/);
  assert.match(readPartsList("Material,QTY\n6061,1") as string, /no column of part numbers/);
});

test("material names of SolidWorks and catalogs are found in the library; families take the nearest material", () => {
  const cases: [string, string | null, boolean?][] = [
    ["6061-T6 (SS)", "Aluminum 6061-T6", true],
    ["6061 Alloy", "Aluminum 6061-T6", true],
    ["7075-T6 (SN)", "Aluminum 7075-T6", true],
    ["1060 Alloy", "Aluminum 6061-T6", false],
    ["Aluminium", "Aluminum 6061-T6", false],
    ["AISI 304", "Stainless 304", true],
    ["AISI 316 Annealed Stainless Steel Bar (SS)", "Stainless 316", true],
    ["316L Stainless Steel", "Stainless 316L", true],
    ["17-4PH Stainless Steel", "Stainless 17-4 PH (H900)", true],
    ["Stainless Steel", "Stainless 304", false],
    ["Plain Carbon Steel", "Steel 1018", false],
    ["AISI 1020", "Steel 1018", false],
    ["AISI 4140 Steel, normalized", "Steel 4140", true],
    ["Alloy Steel", "Steel 4140", false],
    ["ASTM A36 Steel", "Steel A36", true],
    ["Steel, zinc plated", "Steel 1018", false],
    ["Gray Cast Iron (SN)", "Cast iron, gray (A48 Class 30)", true],
    ["Ductile Iron (SN)", "Cast iron, ductile (65-45-12)", true],
    ["Brass", "Brass 360", false],
    ["Tin Bearing Bronze", "Bronze 932 (bearing)", true],
    ["Beryllium Copper, UNS C17200", "Beryllium copper C172", true],
    ["Aluminum Bronze", "Bronze 954 (aluminum)", true],
    ["Ti-6Al-4V Solution treated and aged (SS)", "Ti-6Al-4V (Grade 5)", true],
    ["Commercially Pure CP-Ti (SS)", "Titanium Grade 2 (CP)", true],
    ["Invar", "Invar 36", true],
    ["Delrin 2700 NC010, Low Viscosity Acetal Copolymer", "Acetal copolymer", true],
    ["Delrin", "Acetal homopolymer (Delrin 150)", true],
    ["ABS", "ABS (Stratasys ABS-M30)", true],
    ["ABS PC", "PC Blend (Prusament)", false],
    ["PC High Viscosity", "Polycarbonate", true],
    ["Acrylic (Medium-high impact)", "Acrylic (PMMA)", true],
    ["Nylon 101", "Nylon 6/6", false],
    ["PE High Density", "HDPE", true],
    ["PTFE", "PTFE", true],
    ["PEEK", "PEEK (Victrex 450G)", true],
    ["Aluminum Oxide", "Alumina 99.5% (CoorsTek AD-995)", true],
    ["Fused Silica", "Fused silica (Corning 7980)", true],
    ["Glass", "Soda-lime glass (float)", false],
    ["Silicone", "Silicone rubber, unfilled", true],
    ["Rubber", "Buna-N (nitrile), unfilled", false],
    ["Zerodur", "Zerodur", true],
    ["N-BK7", "N-BK7", true],
    ["Stainless 316L", "Stainless 316L", true], // a name of the library itself
    ["Material <not specified>", null],
    ["", null],
    ["Unobtainium", null],
  ];
  for (const [text, want, exact] of cases) {
    const got = materialFor(text);
    assert.equal(got?.entry.name ?? null, want, `${text}`);
    if (want) assert.equal(got!.exact, exact, `exact for ${text}`);
  }
  // Each material the rules name is in the library.
  const names = new Set(ALL_MATERIALS.map((m) => m.name));
  for (const [text, want] of cases) if (want) assert.ok(names.has(want), `${want} (for ${text}) is in the library`);
});

test("rows to parts: by number, by description, by a number that begins the name; unknown, unmatched and missing", () => {
  const list = readPartsList(
    [
      "PART NUMBER,DESCRIPTION,MATERIAL",
      "BR-100,Base plate,6061-T6 (SS)",
      "SH-200,Shaft,AISI 304",
      ",Spacer,Delrin",
      "KN-300,Knob,Unobtainium",
      "CV-400,Cover,ABS",
      "BR-1,Small bracket,Brass",
      "LB-500,Label,",
    ].join("\n"),
  ) as PartsList;
  const parts = [
    { id: "p1", name: "BR-100" },
    { id: "p2", name: "sh-200.SLDPRT" },
    { id: "p3", name: "Spacer" },
    { id: "p4", name: "KN-300" },
    { id: "p5", name: "BR-100 (Default)" },
    { id: "p6", name: "BR-1_mirror" },
    { id: "p7", name: "LB-500" },
    { id: "p8", name: "Washer" },
  ];
  const plan = planMaterials(list, parts);
  assert.deepEqual(
    plan.set.map((s) => [s.part, s.entry.name, s.exact]),
    [
      ["p1", "Aluminum 6061-T6", true],
      ["p2", "Stainless 304", true],
      ["p3", "Acetal homopolymer (Delrin 150)", true],
      ["p5", "Aluminum 6061-T6", true],
      ["p6", "Brass 360", false],
    ],
  );
  assert.deepEqual(plan.unknown.map((r) => r.number), ["KN-300"]);
  assert.deepEqual(plan.unmatched.map((r) => r.number), ["CV-400"]);
  assert.deepEqual(plan.missing, ["p8"]);
  assert.equal(plan.blank, 1);
});

test("a grade by number alone yields to the name of another material; a compound comes before its family", () => {
  const name = (t: string) => materialFor(t)?.entry.name ?? null;
  assert.equal(name("Rev 2024 Delrin"), "Acetal homopolymer (Delrin 150)", "2024 is a revision here");
  assert.equal(name("Rev 1100 Delrin"), "Acetal homopolymer (Delrin 150)");
  assert.equal(name("Lead screw steel 1018"), "Steel 1018");
  assert.equal(name("Lead screw"), null, "a lead screw is no lead");
  assert.equal(name("Polyethylene terephthalate"), "PET");
  // A grade beside the name of its own family, or by itself, still counts.
  assert.equal(name("Aluminum 2024-T3"), "Aluminum 2024-T3");
  assert.equal(name("AISI 1045 steel"), "Steel 1045");
  assert.equal(name("Stainless steel 316L"), "Stainless 316L");
  assert.equal(name("A36 steel plate"), "Steel A36");
  assert.equal(name("304"), "Stainless 304");
  assert.equal(name("Lead"), "Lead");
});
