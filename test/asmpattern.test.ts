// Component patterns that follow their source, and mirrored placements (src/asmpattern.ts).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { R } from "../src/kernel/index.ts";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { addPart, axisQuat, emptyAssembly, readMillAssembly, removeInstance, replacePart } from "../src/assembly.ts";
import type { AssemblyDocument } from "../src/assembly.ts";
import { overlaps, placed } from "../src/asmkernel.ts";
import { billOfMaterials } from "../src/bom.ts";
import { addPattern, dissolveCopy, evalPatterns, meshSymmetry, mirrorPlacement, oppositePart, removePattern, syncOppositeParts, updatePattern } from "../src/asmpattern.ts";
import { emptyDocument } from "../src/model.ts";
import type { Feature, PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const block = (w: number, h: number, d: number): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add" },
];
// A block with a smaller block on one corner and a cut through the other: handed in all three directions.
const handed = (): Feature[] => [
  ...block(20, 10, 5),
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 7, y: 3, w: 6, h: 4 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 12, op: "add" },
];
const doc = (name: string, features: Feature[]): PartDocument => ({ ...emptyDocument(name), features });
const bodyOf = (f: Feature[]) => { const e = new Engine(); e.rebuild(f); return e.body; };
const vol = (s: any) => R.measureVolume(s) as number;

const world = (asm: AssemblyDocument, id: string) => {
  const i = asm.instances.find((q) => q.id === id)!;
  return placed(bodyOf(asm.parts.find((p) => p.id === i.part)!.doc.features), i.pos, i.quat);
};

test("a linear pattern puts copies in a row, and the copies follow the source", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  const p = addPattern(asm, a.id, { kind: "line", dir: [1, 0, 0], count: 4, spacing: 30 })!;
  assert.equal(asm.instances.length, 4);
  const copies = asm.instances.filter((i) => i.pattern);
  assert.deepEqual(copies.map((i) => i.pos[0]), [30, 60, 90]);
  assert.ok(copies.every((i) => !i.fixed && i.part === a.part));
  // The source moves and turns: each solve puts the copies where the source puts them.
  const src = asm.instances.find((i) => i.id === a.id)!;
  src.pos = [0, 5, 2];
  src.quat = axisQuat([0, 0, 1], 90);
  const r = evalPatterns(asm);
  assert.equal(r.moved.length, 3);
  assert.equal(r.structural, false);
  assert.deepEqual(copies.map((i) => i.pos), [[30, 5, 2], [60, 5, 2], [90, 5, 2]]);
  assert.ok(copies.every((i) => i.quat.every((v, k) => Math.abs(v - src.quat[k]) < 1e-12)));
  // A second evaluation changes nothing.
  assert.deepEqual(evalPatterns(asm), { moved: [], structural: false });
  // The count and the spacing.
  assert.ok(updatePattern(asm, p.id, { count: 6, spacing: 10 }));
  assert.equal(asm.instances.length, 6);
  assert.deepEqual(asm.instances.filter((i) => i.pattern).map((i) => i.pos[0]).sort((x, y) => x - y), [10, 20, 30, 40, 50]);
  assert.ok(updatePattern(asm, p.id, { count: 2 }));
  assert.equal(asm.instances.length, 2);
  assert.equal(updatePattern(asm, p.id, { count: 0 }), false, "a count out of range is refused");
  assert.equal(asm.instances.length, 2);
  assert.equal(addPattern(asm, a.id, { kind: "line", dir: [0, 0, 0], count: 3, spacing: 5 }), null);
});

test("a grid has a second direction, and a circle turns about an axis", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)), {});
  addPattern(asm, a.id, { kind: "line", dir: [1, 0, 0], count: 3, spacing: 25, dir2: [0, 1, 0], count2: 2, spacing2: 15 });
  assert.equal(asm.instances.length, 6);
  assert.deepEqual(asm.instances.map((i) => i.pos.join(",")).sort(), ["0,0,0", "0,15,0", "25,0,0", "25,15,0", "50,0,0", "50,15,0"]);
  const b = emptyAssembly();
  const s = addPart(b, doc("Plate", block(20, 10, 5)));
  b.instances[0].pos = [40, 0, 0];
  addPattern(b, s.id, { kind: "circle", dir: [0, 0, 1], count: 4, spacing: 0, angle: 360 });
  const at = b.instances.map((i) => i.pos.map((v) => Math.round(v * 1e6) / 1e6 + 0).join(","));
  assert.deepEqual(at, ["40,0,0", "0,40,0", "-40,0,0", "0,-40,0"]);
  // About an axis through another point, with the turn carried by the placement.
  const c = emptyAssembly();
  const t = addPart(c, doc("Plate", block(20, 10, 5)));
  c.instances[0].pos = [10, 0, 0];
  addPattern(c, t.id, { kind: "circle", dir: [0, 0, 1], through: [10, 10, 0], count: 3, spacing: 0, angle: 180 });
  const second = c.instances[1];
  assert.ok(Math.abs(second.pos[0] - 20) < 1e-9 && Math.abs(second.pos[1] - 10) < 1e-9);
  assert.ok(Math.abs(second.quat[2] - Math.sin(Math.PI / 4)) < 1e-9);
});

test("copies count in the parts list and in the checks like the copies of Make Copies", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  addPattern(asm, a.id, { kind: "line", dir: [1, 0, 0], count: 3, spacing: 10 }); // 10 apart in a block 20 wide: the copies overlap
  assert.equal(billOfMaterials(asm, () => 1000)[0].count, 3);
  const body = bodyOf(block(20, 10, 5));
  const found = overlaps(asm.instances.map((i) => ({ id: i.id, name: i.name, body, pos: i.pos, quat: i.quat })));
  assert.equal(found.length, 2, "the neighbors overlap and the first and the third only touch");
});

test("replacing the source replaces the copies, and deleting the source takes the copies along", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  addPattern(asm, a.id, { kind: "line", dir: [0, 1, 0], count: 3, spacing: 30 });
  const next = replacePart(asm, new Set([a.id]), doc("Bar", block(10, 10, 40)), {});
  assert.equal(asm.parts.length, 1);
  assert.equal(asm.parts[0].id, next.id);
  assert.ok(asm.instances.every((i) => i.part === next.id));
  assert.equal(asm.instances.length, 3);
  removeInstance(asm, a.id);
  assert.equal(asm.instances.length, 0);
  assert.equal(asm.patterns, undefined);
});

test("a copy deleted alone leaves its place empty, a dissolved copy is independent, and a pattern can be removed", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  const p = addPattern(asm, a.id, { kind: "line", dir: [1, 0, 0], count: 4, spacing: 30 })!;
  const [c1, c2] = asm.instances.filter((i) => i.pattern);
  removeInstance(asm, c1.id);
  evalPatterns(asm);
  assert.equal(asm.instances.length, 3, "the deleted place stays empty");
  assert.ok(dissolveCopy(asm, c2.id));
  const src = asm.instances.find((i) => i.id === a.id)!;
  src.pos = [0, 0, 7];
  evalPatterns(asm);
  assert.deepEqual(asm.instances.find((i) => i.id === c2.id)!.pos, [60, 0, 0], "the dissolved copy stays where it was");
  assert.equal(asm.instances.find((i) => i.id === c2.id)!.pattern, undefined);
  assert.equal(asm.instances.length, 3);
  removePattern(asm, p.id, false);
  assert.equal(asm.instances.length, 2);
  assert.equal(asm.patterns, undefined);
});

test("patterns are saved with the assembly, and a pattern whose source is missing is dropped on reading", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  addPattern(asm, a.id, { kind: "line", dir: [1, 0, 0], count: 3, spacing: 30 });
  const back = readMillAssembly(JSON.stringify(asm)).doc;
  assert.equal(back.patterns?.length, 1);
  assert.equal(back.instances.filter((i) => i.pattern).length, 2);
  const broken = JSON.parse(JSON.stringify(asm));
  broken.patterns[0].source = "gone";
  const r = readMillAssembly(JSON.stringify(broken)).doc;
  assert.equal(r.patterns, undefined);
  assert.ok(r.instances.every((i) => !i.pattern), "the copies become independent placements");
});

test("mirrorPlacement: the placed image of the part is the mirror image of the placed part", () => {
  const body = bodyOf(handed());
  const opposite = bodyOf([...handed(), { id: "m", type: "mirror", name: "m", plane: "YZ", replace: true }]);
  near(vol(opposite), vol(body));
  for (const plane of [{ o: [50, 0, 0], n: [1, 0, 0] }, { o: [0, 0, 8], n: [0, 0, 1] }, { o: [10, 20, 30], n: [1, 2, -1] }] as { o: [number, number, number]; n: [number, number, number] }[]) {
    const src = { pos: [12, -7, 3] as [number, number, number], quat: axisQuat([1, 1, 0], 33) };
    const at = mirrorPlacement(src.pos, src.quat, plane);
    const n = Math.hypot(...plane.n);
    const unitN = plane.n.map((v) => v / n) as [number, number, number];
    const x: [number, number, number] = Math.abs(unitN[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0];
    const reflected = placed(body, src.pos, src.quat).mirror(new R.Plane(plane.o, x, unitN), plane.o);
    const image = placed(opposite, at.pos, at.quat);
    const common = reflected.clone().intersect(image.clone());
    near(vol(common), vol(body), 1e-5);
  }
});

const near = (a: number, b: number, rel = 1e-6) => assert.ok(Math.abs(a - b) <= rel * Math.max(1, Math.abs(b)), `${a} is not ${b}`);

test("a handed part gets an opposite-hand part, made again when the source changes; a symmetric part is placed again", () => {
  const meshOf = (f: Feature[]) => new Engine().rebuild(f).mesh!.positions;
  assert.equal(meshSymmetry(meshOf(handed())), null);
  const sym = meshSymmetry(meshOf(block(20, 10, 5)));
  assert.ok(sym);
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Bracket", handed()));
  const plane = { o: [60, 0, 0] as [number, number, number], n: [1, 0, 0] as [number, number, number] };
  const m = addPattern(asm, a.id, { kind: "mirror", dir: [0, 0, 1], count: 2, spacing: 0, plane })!;
  assert.equal(asm.instances.length, 2);
  assert.equal(asm.parts.length, 2);
  const opp = asm.parts.find((p) => p.mirrorOf === a.part)!;
  assert.equal(opp.name, "Bracket (opposite hand)");
  assert.equal(asm.instances[1].part, opp.id);
  assert.equal(oppositePart(asm, a.part), opp);
  // The mirror follows the source.
  asm.instances[0].pos = [5, 4, 3];
  evalPatterns(asm);
  const common = world(asm, asm.instances[1].id).intersect(world(asm, asm.instances[0].id).mirror(new R.Plane(plane.o, [0, 1, 0], plane.n), plane.o));
  near(vol(common), vol(bodyOf(handed())), 1e-5);
  // The source part changes: the opposite hand is made again.
  assert.deepEqual(syncOppositeParts(asm), []);
  asm.parts[0].doc = { ...asm.parts[0].doc, features: [...handed(), { id: "e3", type: "extrude", name: "e3", sketch: "s2", distance: 14, op: "add" }] };
  assert.deepEqual(syncOppositeParts(asm), [opp.id]);
  assert.equal(asm.parts.find((p) => p.id === opp.id)!.doc.features.length, handed().length + 2);
  // Through a file and back, the opposite hand is still known.
  const back = readMillAssembly(JSON.stringify(asm)).doc;
  assert.deepEqual(syncOppositeParts(back), []);
  removePattern(asm, m.id, false);
  assert.equal(asm.parts.length, 1, "the opposite hand leaves when it is no longer placed");

  // A symmetric part is placed again: the same part, no new part.
  const b = emptyAssembly();
  const blk = addPart(b, doc("Block", block(20, 10, 5)));
  b.instances[0].pos = [3, 1, 0];
  addPattern(b, blk.id, { kind: "mirror", dir: [0, 0, 1], count: 2, spacing: 0, plane, symmetric: { ...sym!, stamp: stampOf(b) } });
  assert.equal(b.parts.length, 1);
  assert.equal(b.instances[1].part, blk.part);
  const c2 = world(b, b.instances[1].id).intersect(world(b, b.instances[0].id).mirror(new R.Plane(plane.o, [0, 1, 0], plane.n), plane.o));
  near(vol(c2), 1000, 1e-5);
});

import { featuresStamp } from "../src/asmpattern.ts";
function stampOf(asm: AssemblyDocument): string {
  return featuresStamp(asm.parts[0].doc.features);
}

test("a circle about the center line of a round face follows the part of the face", () => {
  const asm = emptyAssembly();
  const a = addPart(asm, doc("Plate", block(20, 10, 5)));
  const b = addPart(asm, doc("Hub", block(10, 10, 5)));
  const hub = asm.instances.find((i) => i.id === b.id)!;
  hub.pos = [50, 0, 0];
  const src = asm.instances.find((i) => i.id === a.id)!;
  src.pos = [80, 0, 0];
  // The face axis runs along z through (2, 0) of the hub: world (52, 0, z).
  const p = addPattern(asm, a.id, { kind: "circle", dir: [0, 0, 1], count: 4, spacing: 0, angle: 360, axisOf: { inst: b.id, p: [2, 0, 0], d: [0, 0, 1] } })!;
  assert.deepEqual(p.through, [52, 0, 0]);
  const copies = asm.instances.filter((i) => i.pattern);
  assert.deepEqual(copies.map((i) => i.pos.map((v) => Math.round(v * 1e6) / 1e6 + 0)), [[52, 28, 0], [24, 0, 0], [52, -28, 0]]);
  // The hub moves and turns a quarter turn about x: the axis lies along y now.
  hub.pos = [50, 10, 0];
  hub.quat = axisQuat([1, 0, 0], 90);
  evalPatterns(asm);
  assert.ok(Math.abs(p.dir[1]) > 0.999 && Math.abs(p.dir[2]) < 1e-9);
  assert.ok(copies.every((i) => Math.abs(i.pos[1]) < 1e-6 && Math.abs(Math.hypot(i.pos[0] - 52, i.pos[2]) - 28) < 1e-6), "the copies turn about the new axis, at the radius of the source");
  // Deleted, the part leaves the axis where it was; the file round trip drops the dangling reference.
  const kept = [...p.dir];
  removeInstance(asm, b.id);
  evalPatterns(asm);
  assert.deepEqual(p.dir, kept);
  assert.equal(readMillAssembly(JSON.stringify(asm)).doc.patterns?.[0].axisOf, undefined);
});
