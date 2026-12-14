// Kernel work on a whole assembly: overlap between placed parts, one STEP file of the assembly, and the bill of materials.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { K, R } from "../src/kernel/index.ts";
import { initKernel, NATIVE } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { addPart, axisQuat, emptyAssembly } from "../src/assembly.ts";
import { assemblySTEP, clearances, overlaps, placed, splitSTEP } from "../src/asmkernel.ts";
import type { PlacedBody } from "../src/asmkernel.ts";
import { billOfMaterials, bomCSV } from "../src/bom.ts";
import { groupSolids, nameSolids, stepSolids, stepTree } from "../src/stepnames.ts";
import { emptyDocument } from "../src/model.ts";
import type { Feature, PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const block = (w: number, h: number, d: number): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add" },
];
const bodyOf = (f: Feature[]) => { const e = new Engine(); e.rebuild(f); return e.body; };
const near = nearRel(1e-6);

test("overlap: parts that cross share volume; parts that touch or stand apart share none", () => {
  const plate = bodyOf(block(40, 20, 5));
  const bar = bodyOf(block(10, 10, 10));
  const item = (id: string, body: any, pos: [number, number, number], quat = [0, 0, 0, 1] as [number, number, number, number]): PlacedBody => ({ id, name: id, body, pos, quat });
  // The bar sunk 2 into the plate: 10 x 10 x 2 shared.
  let found = overlaps([item("plate", plate, [0, 0, 0]), item("bar", bar, [5, 0, 3])]);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].a, found[0].b], ["plate", "bar"]);
  near(found[0].volume, 200);
  near(found[0].box.min[2], 3); near(found[0].box.max[2], 5);
  // Resting on the plate, standing clear of the plate, and a third part far off.
  found = overlaps([item("plate", plate, [0, 0, 0]), item("bar", bar, [5, 0, 5]), item("bar2", bar, [5, 0, 30]), item("far", bar, [200, 0, 0])]);
  assert.deepEqual(found, []);
  // Turned a quarter turn about Y the bar lies on its side: x from -10 to 0 at pos x = 25 gives x 15 to 25, inside the plate end.
  found = overlaps([item("plate", plate, [0, 0, 0]), item("bar", bar, [25, 0, 0], axisQuat([0, 1, 0], -90))]);
  assert.equal(found.length, 1);
  near(found[0].volume, 5 * 10 * 5);
  // The bodies of the parts are still usable.
  near(R.measureVolume(plate), 4000);
});

test("overlap: a pair the kernel cannot intersect is listed as failed, not as clear", () => {
  const plate = bodyOf(block(40, 20, 5));
  const bar = bodyOf(block(10, 10, 10));
  // A plate whose copies refuse to intersect, as a kernel error would.
  const balky = (shape: any): any => new Proxy(shape, {
    get(t, k) {
      if (k === "clone") return () => balky(t.clone());
      if (k === "intersect") return () => { throw new Error("BRep_API: command not done"); };
      const v = t[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const item = (id: string, body: any, pos: [number, number, number]): PlacedBody => ({ id, name: id, body, pos, quat: [0, 0, 0, 1] });
  const found = overlaps([item("plate", balky(plate), [0, 0, 0]), item("bar", bar, [5, 0, 3]), item("far", bar, [200, 0, 0])]);
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].a, found[0].b, found[0].failed, found[0].volume], ["plate", "bar", true, 0]);
  // The box is where the boxes of the two parts meet.
  near(found[0].box.min[2], 3); near(found[0].box.max[2], 5);
});

test("clearance: parts closer than the limit, leaving out parts that touch or overlap", () => {
  const plate = bodyOf(block(40, 20, 5));
  const bar = bodyOf(block(10, 10, 10));
  const item = (id: string, body: any, pos: [number, number, number]): PlacedBody => ({ id, name: id, body, pos, quat: [0, 0, 0, 1] });
  // The plate top is at z = 5. One bar hangs 0.4 above, one rests on the plate, one is sunk in, one is 3 above.
  const found = clearances([item("plate", plate, [0, 0, 0]), item("near", bar, [-12, 0, 5.4]), item("rest", bar, [12, 0, 5]), item("sunk", bar, [0, 0, 3]), item("high", bar, [0, 0, 8])], 1);
  assert.deepEqual(found.map((c) => [c.a, c.b]), [["plate", "near"]]);
  near(found[0].gap, 0.4);
  near(found[0].pa[2], 5); near(found[0].pb[2], 5.4);
  // A wider limit takes in the bar 3 above the plate; the pairs come closest first.
  const wide = clearances([item("plate", plate, [0, 0, 0]), item("near", bar, [-12, 0, 5.4]), item("high", bar, [6, 0, 8])], 5);
  assert.deepEqual(wide.map((c) => [c.b, +c.gap.toFixed(6)]), [["near", 0.4], ["high", 3]]);
  near(R.measureVolume(plate), 4000);
});

test("one STEP file holds every placed part in its place, and splits back into its solids", async () => {
  const plate = bodyOf(block(40, 20, 5));
  const bar = bodyOf(block(10, 10, 10));
  const blob = assemblySTEP([
    { id: "a", name: "Plate:1", body: plate, pos: [0, 0, 0], quat: [0, 0, 0, 1], color: "#8fb5ea" },
    { id: "b", name: "Bar:1", body: bar, pos: [50, 0, 0], quat: axisQuat([0, 0, 1], 90) },
    { id: "c", name: "Bar:2", body: bar, pos: [50, 40, 7], quat: [0, 0, 0, 1] },
  ]);
  const text = await blob.text();
  assert.ok(text.startsWith("ISO-10303-21"));
  assert.match(text, /Plate:1/);
  assert.match(text, /Bar:2/);
  const split = await splitSTEP(text);
  assert.equal(split.places.length, 3);
  // Each placed solid, built from its distinct solid and moved to its place, has the right volume and top.
  const vols: number[] = [];
  const tops: number[] = [];
  for (const pl of split.places) {
    const e = new Engine();
    const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: split.format, data: split.parts[pl.part] }];
    await e.prepare(feats);
    const r = e.rebuild(feats);
    assert.deepEqual(r.errors, {});
    vols.push(+r.volume.toFixed(3));
    const at = placed(e.body, pl.pos, pl.quat);
    tops.push(+(at.boundingBox.bounds[1][2] as number).toFixed(3));
  }
  assert.deepEqual(vols.sort((a, b) => a - b), [1000, 1000, 4000]);
  assert.deepEqual(tops.sort((a, b) => a - b), [5, 10, 17]); // each solid keeps its place
  // The native kernel hands the pieces over in its own text form; the WebAssembly kernel as STEP texts, and a
  // STEP text with one solid splits into that one solid.
  assert.equal(split.format, NATIVE ? "brep" : "step");
  if (split.format === "step") {
    const one = await splitSTEP(split.parts[0]);
    assert.equal(one.parts.length, 1);
    assert.deepEqual(one.places, [{ part: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] }]);
  }
  console.log(`   our own STEP assembly reads back as ${split.parts.length} distinct solids in ${split.places.length} places`);
});

test("solids that are one shape in several places fall in one group, numbered in the order of their first solids", async () => {
  const text = await assemblySTEP([
    { id: "a", name: "Bar:1", body: bodyOf(block(10, 10, 10)), pos: [0, 0, 0], quat: [0, 0, 0, 1] },
    { id: "b", name: "Plate:1", body: bodyOf(block(40, 20, 5)), pos: [0, 30, 0], quat: [0, 0, 0, 1] },
    { id: "c", name: "Post:1", body: bodyOf(block(5, 5, 30)), pos: [50, 0, 0], quat: [0, 0, 0, 1] },
  ]).text();
  const shape: any = await R.importSTEP(new Blob([text]));
  const read = [...R.iterTopo(shape.wrapped, "solid")];
  // The bar and the post once more, each taken from its place: the same geometry as before.
  const solids = [...read, K.unplaced(read[0]), K.unplaced(read[2])];
  assert.deepEqual(Array.from(K.partnerGroups(solids)), [0, 1, 2, 0, 2]);
  // The groups the kernel makes in one pass are the groups that comparing each solid with the others gives.
  const firsts: any[] = [];
  const pairwise = solids.map((s) => {
    const g = firsts.findIndex((f) => K.partner(f, s));
    return g >= 0 ? g : firsts.push(s) - 1;
  });
  assert.deepEqual(Array.from(K.partnerGroups(solids)), pairwise);
  shape.delete?.();
});

test("bill of materials: one row per distinct part, with counts, masses and a total", () => {
  const asm = emptyAssembly("Rig");
  const doc = (name: string, w: number, material?: PartDocument["material"]): PartDocument => ({ ...emptyDocument(name), features: block(w, 10, 5), material });
  const p = addPart(asm, doc("Plate", 40, { name: "Aluminum 6061-T6", density: 2.7 }));
  addPart(asm, doc("Plate", 40, { name: "Aluminum 6061-T6", density: 2.7 })).hidden = true;
  const b = addPart(asm, doc('Bar, 1/4"', 10), { source: "bar.mill" });
  const vol = new Map([[p.part, 2000], [b.part, 500]]);
  const rows = billOfMaterials(asm, (id) => vol.get(id));
  assert.deepEqual(rows.map((r) => [r.name, r.count, r.material, r.each, r.total]), [["Plate", 2, "Aluminum 6061-T6", 5.4, 10.8], ['Bar, 1/4"', 1, "", null, null]]);
  const csv = bomCSV(rows).split("\n");
  assert.equal(csv[0], "Item,Part,Part number,Description,Vendor,Quantity,Purchased,Material,Magnetic,Mass each (g),Mass total (g),File");
  assert.equal(csv[1], "1,Plate,,,,2,,Aluminum 6061-T6,no,5.4,10.8,");
  assert.equal(csv[2], '2,"Bar, 1/4""",,,,1,,,,,,bar.mill');
  assert.equal(csv[3], ",Total,,,,3,,,,,10.8,parts with no material are left out of the mass");
  // A part marked purchased says so in its row.
  const bar = asm.parts.find((q) => q.id === b.part)!;
  bar.purchased = true;
  assert.equal(bomCSV(billOfMaterials(asm, (id) => vol.get(id))).split("\n")[2], '2,"Bar, 1/4""",,,,1,yes,,,,,bar.mill');
  bar.hardware = true;
  assert.equal(bomCSV(billOfMaterials(asm, (id) => vol.get(id))).split("\n")[2], '2,"Bar, 1/4""",,,,1,hardware,,,,,bar.mill');
  // The part number, the description and the vendor set on a part; a catalog number in the name stands in for a part number.
  bar.doc.drawing = { number: "BR-104" };
  bar.doc.description = "Bar, quarter inch";
  bar.doc.vendor = "McMaster-Carr";
  assert.equal(bomCSV(billOfMaterials(asm, (id) => vol.get(id))).split("\n")[2], '2,"Bar, 1/4""",BR-104,"Bar, quarter inch",McMaster-Carr,1,hardware,,,,,bar.mill');
  bar.doc.drawing = {};
  bar.name = "91290A115 screw";
  assert.equal(billOfMaterials(asm, (id) => vol.get(id))[1].number, "91290A115");
});

// An optional STEP assembly from another CAD program, for the tests on a real file: set MILL_TEST_STEP_ASSEMBLY to its path.
const real = process.env.MILL_TEST_STEP_ASSEMBLY ?? "";
test("a real STEP assembly: repeated solids come back as one part placed many times", { skip: !real || !fs.existsSync(real) }, async () => {
  const split = await splitSTEP(fs.readFileSync(real, "utf8"));
  console.log(`   ${split.places.length} solids, ${split.parts.length} distinct`);
  assert.ok(split.places.length > 10);
  assert.ok(split.parts.length <= split.places.length);
  // The names in the file reach the solids.
  const names = nameSolids(stepSolids(fs.readFileSync(real, "utf8")), split.parts.map((_p, k) => ({ faces: split.faces[k], uses: split.places.filter((pl) => pl.part === k).length })));
  console.log("   names:", names.join(" | "));
  assert.ok(names.some(Boolean), "at least one solid is named from the file");
  assert.ok(split.places.every((p) => p.part >= 0 && p.part < split.parts.length && Math.abs(Math.hypot(...p.quat) - 1) < 1e-9));
});

test("a real STEP assembly: the native kernel reports the sub-assemblies, which take their names from the file", { skip: !NATIVE || !real || !fs.existsSync(real) }, async () => {
  const text = fs.readFileSync(real, "utf8");
  const split = await splitSTEP(text);
  assert.ok(split.nesting, "the nesting of the solids");
  const g = groupSolids(split.nesting!, stepTree(text), split.places.map((pl) => split.faces[pl.part]));
  console.log(`   ${g.groups.length} groups, ${g.names.filter(Boolean).length} of ${g.names.length} solids named`);
  assert.equal(g.of.length, split.places.length);
  assert.ok(g.groups.length >= 1);
  assert.ok(g.groups.every((q) => !/^Group \d+$/.test(q.name)), "every group is named from the file");
  assert.ok(g.names.every(Boolean), "every solid is matched to a product");
  // Each group holds at least two solids, at any depth.
  const size = g.groups.map(() => 0);
  for (const o of g.of) for (let c = o; c !== null; c = g.groups[c].parent) size[c]++;
  assert.ok(size.every((n) => n >= 2));
});
