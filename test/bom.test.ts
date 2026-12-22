// The parts list: parts and sub-assemblies kept out, pieces listed with another part, and the list by sub-assembly (src/bom.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { billOfMaterials, bomCSV, bomHost, bomInstances, bomTree, bomTreeCSV } from "../src/bom.ts";
import { readMillAssembly } from "../src/assembly.ts";
import type { AsmGroup, AsmInstance, AsmPart, AssemblyDocument } from "../src/assembly.ts";
import { emptyDocument } from "../src/model.ts";

const AL = { name: "Aluminum 6061-T6", density: 2.7 };
const part = (id: string, name: string, extra: Partial<AsmPart> = {}): AsmPart => ({ id, name, doc: { ...emptyDocument(name), material: AL }, ...extra });
let n = 0;
const at = (p: string, group?: string): AsmInstance => ({ id: `i${n++}`, part: p, name: p, pos: [0, 0, 0], quat: [0, 0, 0, 1], ...(group ? { group } : {}) });
const asmOf = (parts: AsmPart[], instances: AsmInstance[], groups: AsmGroup[] = []): AssemblyDocument => ({ format: "mill-assembly", version: 1, name: "A", units: "mm", parts, instances, ...(groups.length ? { groups } : {}) });
const vol = () => 1000; // 2.7 g each

// A frame to mount in (reference), a shutter drawn open and closed, a stage of two solids in each of two rotators, and loose screws.
function sample(): AssemblyDocument {
  const parts = [
    part("frame", "Frame"),
    part("blade", "Blade"),
    part("body", "Stage body", { purchased: true }),
    part("ring", "Stage ring", { purchased: true, bomWith: "body" }),
    part("plate", "Plate"),
    part("screw", "Screw M3 x 6", { purchased: true, hardware: true }),
    part("lug", "Lug", { bom: false }),
  ];
  const groups: AsmGroup[] = [
    { id: "gf", name: "Hub" , bom: false },
    { id: "gs", name: "Shutter" },
    { id: "go", name: "Open", parent: "gs" },
    { id: "gc", name: "Closed", parent: "gs", bom: false },
    { id: "r1", name: "Rotator 1" },
    { id: "r2", name: "Rotator 2" },
  ];
  const instances = [
    at("frame", "gf"),
    at("blade", "go"), at("blade", "go"), at("blade", "gc"), at("blade", "gc"),
    ...["r1", "r2"].flatMap((g) => [at("body", g), at("ring", g), at("plate", g), at("screw", g), at("screw", g)]),
    at("screw"), at("lug"),
  ];
  return asmOf(parts, instances, groups);
}

test("parts and sub-assemblies kept out of the list, at any depth", () => {
  const asm = sample();
  const counted = bomInstances(asm);
  assert.equal(asm.instances.length - counted.length, 4); // the frame, two closed blades, the lug
  const rows = billOfMaterials(asm, vol);
  const count = Object.fromEntries(rows.map((r) => [r.name, r.count]));
  assert.deepEqual(count, { Blade: 2, "Stage body": 2, Plate: 2, "Screw M3 x 6": 5 });
  // `all` counts every placement on its own line, for a mass of everything placed.
  const all = billOfMaterials(asm, vol, undefined, { all: true });
  assert.equal(all.reduce((s, r) => s + r.count, 0), asm.instances.length);
});

test("a piece listed with its item adds its mass to the line of the item", () => {
  const rows = billOfMaterials(sample(), vol);
  const stage = rows.find((r) => r.part === "body")!;
  assert.deepEqual(stage.pieces, ["Stage ring"]);
  assert.equal(stage.count, 2);
  assert.ok(Math.abs(stage.total! - 4 * 2.7) < 1e-9);
  assert.ok(Math.abs(stage.each! - 2 * 2.7) < 1e-9);
  // Without its item in the list, a piece keeps a line of its own.
  const asm = sample();
  asm.instances = asm.instances.filter((i) => i.part !== "body");
  assert.ok(billOfMaterials(asm, vol).some((r) => r.part === "ring"));
  // The CSV counts the lines that remain.
  const csv = bomCSV(rows).trim().split("\n");
  assert.equal(csv.length, 1 + 4 + 1);
  assert.match(csv[csv.length - 1], /^,Total,,,,11,/);
});

test("the chain of listed-with ends at a part found, and a loop ends", () => {
  const parts = [part("a", "A", { bomWith: "b" }), part("b", "B", { bomWith: "c" }), part("c", "C"), part("x", "X", { bomWith: "y" }), part("y", "Y", { bomWith: "x" }), part("z", "Z", { bomWith: "gone" })];
  const byId = new Map(parts.map((p) => [p.id, p]));
  assert.equal(bomHost(byId, "a"), "c");
  assert.equal(bomHost(byId, "x"), "y");
  assert.equal(bomHost(byId, "z"), "z");
});

test("the list by sub-assembly: copies share a line, totals multiply, kept-out lines are gone", () => {
  const tree = bomTree(sample(), vol);
  const names = tree.map((l) => l.group?.name ?? l.row!.name);
  assert.deepEqual(names, ["Shutter", "Rotator", "Screw M3 x 6"]);
  const shutter = tree[0];
  assert.deepEqual(shutter.children.map((l) => l.group?.name ?? l.row!.name), ["Open"]);
  assert.equal(shutter.children[0].children[0].qty, 2);
  const rotator = tree[1];
  assert.equal(rotator.qty, 2);
  assert.equal(rotator.item, "2");
  const lines = Object.fromEntries(rotator.children.map((l) => [l.row!.name, [l.item, l.qty, l.total]]));
  assert.deepEqual(lines, { "Stage body": ["2.1", 1, 2], Plate: ["2.2", 1, 2], "Screw M3 x 6": ["2.3", 2, 4] });
  assert.ok(Math.abs(rotator.mass! - 5 * 2.7) < 1e-9); // body + ring, plate, two screws
  const csv = bomTreeCSV(tree).trim().split("\n");
  assert.equal(csv[0].split(",")[0], "Item");
  assert.ok(csv.some((l) => l.startsWith('2.3,2,"  Screw M3 x 6"') || l.startsWith("2.3,2,  Screw M3 x 6")));
  assert.ok(csv.some((l) => /^2,1,Rotator,,Sub-assembly,,2,2,/.test(l)));
});

test("a piece placed in another sub-assembly than its item is counted with the item", () => {
  const asm = sample();
  asm.parts.push(part("plug", "Plug", { purchased: true, bomWith: "cable" }), part("cable", "Cable", { purchased: true }));
  asm.instances.push(at("plug", "r1"), at("cable"));
  const tree = bomTree(asm, vol);
  const flat = (ls: typeof tree): string[] => ls.flatMap((l) => [l.group?.name ?? l.row!.name, ...flat(l.children)]);
  assert.ok(!flat(tree).includes("Plug"));
  assert.ok(flat(tree).includes("Cable"));
});

test("the file keeps the settings, and drops ones that name nothing", () => {
  const asm = sample();
  asm.parts.push(part("odd", "Odd", { bomWith: "nowhere" }), part("self", "Self", { bomWith: "self" }));
  const back = readMillAssembly(JSON.stringify(asm)).doc;
  assert.equal(back.parts.find((p) => p.id === "ring")!.bomWith, "body");
  assert.equal(back.parts.find((p) => p.id === "lug")!.bom, false);
  assert.equal(back.groups!.find((g) => g.id === "gc")!.bom, false);
  assert.equal(back.parts.find((p) => p.id === "odd")!.bomWith, undefined);
  assert.equal(back.parts.find((p) => p.id === "self")!.bomWith, undefined);
});
