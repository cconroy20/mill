// Sub-assemblies: the product tree of a STEP file, its match to the nesting the kernel reports, and groups in an assembly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupSolids, stepTree } from "../src/stepnames.ts";
import type { Nesting } from "../src/stepnames.ts";
import { addInstance, addPart, bulkPlacer, duplicateInstance, emptyAssembly, groupInstances, parseAssembly, removeGroup, removeInstance } from "../src/assembly.ts";
import { emptyDocument } from "../src/model.ts";

/** The records of a small STEP assembly: products by name, each a part with solids (face counts) or an assembly of other products. */
function stepText(products: { name: string; faces?: number[]; uses?: string[] }[]): string {
  const lines: string[] = [];
  let id = 10;
  const pd = new Map<string, number>();
  for (const p of products) {
    const product = id++, formation = id++, def = id++, shape = id++, rep = id++, sdr = id++;
    pd.set(p.name, def);
    lines.push(`#${product}=PRODUCT('${p.name}','${p.name}','',(#2));`);
    lines.push(`#${formation}=PRODUCT_DEFINITION_FORMATION('','',#${product});`);
    lines.push(`#${def}=PRODUCT_DEFINITION('design','',#${formation},#3);`);
    lines.push(`#${shape}=PRODUCT_DEFINITION_SHAPE('','',#${def});`);
    const solids: number[] = [];
    for (const n of p.faces ?? []) {
      const solid = id++, shell = id++;
      solids.push(solid);
      lines.push(`#${solid}=MANIFOLD_SOLID_BREP('body',#${shell});`);
      lines.push(`#${shell}=CLOSED_SHELL('',(${Array.from({ length: n }, () => `#${id++}`).join(",")}));`);
    }
    lines.push(`#${rep}=${solids.length ? "ADVANCED_BREP_SHAPE_REPRESENTATION" : "SHAPE_REPRESENTATION"}('',(${[...solids, 5].map((q) => `#${q}`).join(",")}),#4);`);
    lines.push(`#${sdr}=SHAPE_DEFINITION_REPRESENTATION(#${shape},#${rep});`);
  }
  for (const p of products) for (const u of p.uses ?? []) lines.push(`#${id++}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('${id}','${u}','',#${pd.get(p.name)},#${pd.get(u)},$);`);
  return `ISO-10303-21;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

const RIG = stepText([
  { name: "Rig", uses: ["Stage", "Base_Default<As Machined>", "Stage"] },
  { name: "Stage", uses: ["Plate", "Screw", "Screw"] },
  { name: "Plate", faces: [10] },
  { name: "Screw", faces: [7] },
  { name: "Base_Default<As Machined>", faces: [6] },
]);

test("the product tree of a STEP file: the top assembly, its components in the order of the file, and a shared sub-assembly", () => {
  const top = stepTree(RIG)!;
  assert.equal(top.name, "Rig");
  assert.deepEqual(top.children.map((c) => c.name), ["Stage", "Base", "Stage"]); // the SolidWorks configuration tail is dropped
  assert.equal(top.children[0], top.children[2], "a sub-assembly used twice is one node");
  assert.deepEqual(top.children[0].children.map((c) => [c.name, c.faces]), [["Plate", [10]], ["Screw", [7]], ["Screw", [7]]]);
  assert.equal(stepTree(stepText([{ name: "Alone", faces: [6] }])), null);
});

// The shape the kernel reads from RIG: compound 0 holds a compound (Stage), a solid (Base), a compound (Stage).
const NEST: Nesting = { parents: [-1, 0, 0], members: [[1, -4, 2], [-1, -2, -3], [-5, -6, -7]] };
const FACES = [10, 7, 7, 6, 10, 7, 7];

test("sub-assemblies take their names from the file, and every solid the name of its product", () => {
  const g = groupSolids(NEST, stepTree(RIG), FACES);
  assert.deepEqual(g.groups, [{ name: "Stage", parent: null }, { name: "Stage", parent: null }]);
  assert.deepEqual(g.of, [0, 0, 0, null, 1, 1, 1]);
  assert.deepEqual(g.names, ["Plate", "Screw", "Screw", "Base", "Plate", "Screw", "Screw"]);
});

test("a face count that the kernel reports differently does not break the match", () => {
  const faces = [...FACES];
  faces[0] = 12; // the kernel split two faces of the plate
  assert.deepEqual(groupSolids(NEST, stepTree(RIG), faces).names[0], "Plate");
});

test("members in the reverse order of the file are matched by their kinds and face counts", () => {
  const rig = stepText([{ name: "Rig", uses: ["Lid", "Box"] }, { name: "Lid", faces: [8] }, { name: "Box", uses: ["Wall", "Floor"] }, { name: "Wall", faces: [6] }, { name: "Floor", faces: [9] }]);
  // The shape lists the box first, and inside the box the floor first.
  const g = groupSolids({ parents: [-1, 0], members: [[1, -3], [-1, -2]] }, stepTree(rig), [9, 6, 8]);
  assert.deepEqual(g.groups, [{ name: "Box", parent: null }]);
  assert.deepEqual(g.names, ["Floor", "Wall", "Lid"]);
});

test("where the file and the shape disagree the groups are kept and numbered, with no names", () => {
  const g = groupSolids({ parents: [-1, 0], members: [[1, -3, -4], [-1, -2]] }, stepTree(RIG), [6, 6, 6, 6]);
  assert.deepEqual(g.groups, [{ name: "Group 1", parent: null }]);
  assert.deepEqual(g.of, [0, 0, null, null]);
  assert.deepEqual(g.names, [null, null, null, null]);
  // No product tree at all: the same.
  assert.deepEqual(groupSolids(NEST, null, FACES).groups.map((q) => q.name), ["Group 1", "Group 2"]);
});

test("a part stored as a compound: one solid makes no group, several solids make a group named for the part", () => {
  const rig = stepText([{ name: "Rig", uses: ["Pin", "Frame"] }, { name: "Pin", faces: [3] }, { name: "Frame", faces: [6, 6] }]);
  const g = groupSolids({ parents: [-1, 0, 0], members: [[1, 2], [-1], [-2, -3]] }, stepTree(rig), [3, 6, 6]);
  assert.deepEqual(g.groups, [{ name: "Frame", parent: null }]);
  assert.deepEqual(g.of, [null, 0, 0]);
  assert.deepEqual(g.names, ["Pin", "Frame", "Frame"]);
});

test("groups in an assembly: members at any depth, delete, copies, and a file with loose ends", () => {
  const asm = emptyAssembly("rig");
  const a = addPart(asm, emptyDocument("A"));
  const b = addPart(asm, emptyDocument("B"));
  const c = addInstance(asm, b.part);
  const d = addPart(asm, emptyDocument("D"));
  asm.groups = [{ id: "g1", name: "Stage" }, { id: "g2", name: "Clamp", parent: "g1" }];
  a.group = "g1"; b.group = "g2"; c.group = "g2";
  asm.mates = [{ id: "m1", kind: "flat", a: { inst: a.id, face: "f" }, b: { inst: d.id, face: "f" } } as any];
  assert.deepEqual(groupInstances(asm, "g1").map((i) => i.id), [a.id, b.id, c.id]);
  assert.deepEqual(groupInstances(asm, "g2").map((i) => i.id), [b.id, c.id]);
  assert.equal(duplicateInstance(asm, b.id, [5, 0, 0])!.group, "g2");
  // Deleting the inner group takes its parts, the part document no longer placed, and the group itself.
  removeGroup(asm, "g2");
  assert.deepEqual(asm.instances.map((i) => i.id), [a.id, d.id]);
  assert.deepEqual(asm.parts.map((p) => p.name), ["A", "D"]);
  assert.deepEqual(asm.groups, [{ id: "g1", name: "Stage" }]);
  // The last part of a group deleted on its own: the group goes, and the mate of the part too.
  removeInstance(asm, a.id);
  assert.equal(asm.groups, undefined);
  assert.equal(asm.mates!.length, 0);
  // A file that names a group or a parent that does not exist is tidied on reading.
  const text = JSON.stringify({ ...asm, groups: [{ id: "g9", name: "Loose", parent: "nowhere" }, { name: "no id" }], instances: [{ ...d, group: "gone" }] });
  const read = parseAssembly(text);
  assert.deepEqual(read.groups, [{ id: "g9", name: "Loose" }]);
  assert.equal(read.instances[0].group, undefined);
});

test("many placements at once: names as one at a time would give them, one color for each part, colors around the distinct parts", () => {
  const asm = emptyAssembly("big");
  const place = bulkPlacer(asm);
  const screw = place.part({ ...emptyDocument("Screw"), features: [] });
  for (let k = 0; k < 1000; k++) place.place(screw.id);
  const others = Array.from({ length: 6 }, (_, k) => place.part({ ...emptyDocument(`Plate ${k}`), features: [] }));
  for (const p of others) place.place(p.id);
  assert.equal(asm.instances.length, 1006);
  assert.deepEqual(asm.instances.slice(0, 3).map((i) => i.name), ["Screw:1", "Screw:2", "Screw:3"]);
  assert.equal(asm.instances[0].fixed, true);
  assert.equal(new Set(asm.instances.slice(0, 1000).map((i) => i.color)).size, 1, "the copies of one part share a color");
  // The screw, placed a thousand times, takes one color: the plates get the other colors, not all the same one.
  assert.equal(new Set(asm.instances.slice(1000).map((i) => i.color)).size, 6);
  assert.ok(!asm.instances.slice(1000).some((i) => i.color === asm.instances[0].color));
});
