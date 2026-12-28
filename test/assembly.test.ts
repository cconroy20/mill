// The assembly model: parts, placements, rotations and boxes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyPlacements, linkedWrites, placeAfterMove, refreshLinked, repeatInstance, addInstance, addPart, anglesFromQuat, applyMat, assemblyBox, assemblyMiddle, axisQuat, duplicateInstance, emptyAssembly, freeSpot, isAssemblyText, matrixOf, mulQuat, parseAssembly, placedBox, quatFromAngles, readMillAssembly, relativePlacement, removeInstance, renamePart, rotate } from "../src/assembly.ts";
import type { Quat } from "../src/assembly.ts";
import { emptyDocument, placePoint } from "../src/model.ts";
import type { PartDocument, V3 } from "../src/model.ts";

const close = (a: number[], b: number[], tol = 1e-9) => assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < tol), `expected ${b}, got ${a}`);
const plate = (name: string, w = 20): PartDocument => ({ ...emptyDocument(name), features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" },
] });

test("rotations: axis turns, the three shown angles and the matrix agree", () => {
  close(rotate(axisQuat([0, 0, 1], 90), [1, 0, 0]), [0, 1, 0]);
  close(rotate(axisQuat([1, 0, 0], 90), [0, 1, 0]), [0, 0, 1]);
  // X first, then Y, then Z, about the fixed axes.
  const q = quatFromAngles([90, 0, 90]);
  close(rotate(q, [0, 1, 0]), [0, 0, 1]); // y -> z by the X turn; z stays under the Z turn
  close(rotate(q, [1, 0, 0]), [0, 1, 0]);
  for (const a of [[0, 0, 0], [30, 0, 0], [0, 45, 0], [0, 0, -120], [20, 35, 50], [-170, 80, 10], [10, 90, 0], [25, -90, 0]] as V3[]) {
    const back = quatFromAngles(anglesFromQuat(quatFromAngles(a)));
    const p: V3 = [1, 2, 3];
    close(rotate(back, p), rotate(quatFromAngles(a), p), 1e-6);
  }
  close(anglesFromQuat(quatFromAngles([20, 35, 50])), [20, 35, 50], 1e-9);
  const m = matrixOf([5, 6, 7], axisQuat([0, 0, 1], 90));
  close(applyMat(m, [1, 0, 0]), [5, 7, 7]);
  // mulQuat(a, b) turns by b first.
  const ab = mulQuat(axisQuat([0, 0, 1], 90), axisQuat([1, 0, 0], 90));
  close(rotate(ab, [0, 1, 0]), [0, 0, 1]);
});

test("parts and placements: a part is stored once, names count up, a part with no placement goes away", () => {
  const asm = emptyAssembly("Rig");
  const a1 = addPart(asm, plate("Plate"));
  const a2 = addPart(asm, plate("Plate"));
  const b1 = addPart(asm, plate("Bar", 40), { pos: [50, 0, 0] });
  assert.equal(asm.parts.length, 2);
  assert.deepEqual(asm.instances.map((i) => i.name), ["Plate:1", "Plate:2", "Bar:1"]);
  assert.equal(a1.part, a2.part);
  assert.equal(a1.color, a2.color);
  assert.notEqual(a1.color, b1.color);
  // A different part with a name already in use gets a marked name.
  addPart(asm, plate("Plate", 30));
  assert.deepEqual(asm.parts.map((p) => p.name), ["Plate", "Bar", "Plate (2)"]);
  const copy = duplicateInstance(asm, b1.id, [0, 20, 0])!;
  assert.equal(copy.name, "Bar:2");
  assert.deepEqual(copy.pos, [50, 20, 0]);
  renamePart(asm, b1.part, "Rail");
  assert.deepEqual(asm.instances.filter((i) => i.part === b1.part).map((i) => i.name), ["Rail:1", "Rail:2"]);
  removeInstance(asm, a1.id);
  assert.equal(asm.parts.length, 3);
  removeInstance(asm, a2.id);
  assert.deepEqual(asm.parts.map((p) => p.name), ["Rail", "Plate (2)"]);
  assert.equal(addInstance(asm, b1.part).name, "Rail:3");
});

test("boxes: a placed part, the whole assembly, and a free spot beside it", () => {
  const asm = emptyAssembly();
  const box = { min: [-10, -5, 0] as V3, max: [10, 5, 5] as V3 };
  const a = addPart(asm, plate("Plate"));
  a.pos = [100, 0, 0];
  a.quat = axisQuat([0, 0, 1], 90);
  const pb = placedBox(box, a);
  close(pb.min, [95, -10, 0]);
  close(pb.max, [105, 10, 5]);
  const spot = freeSpot(asm, () => box, box);
  const b = addInstance(asm, a.part, spot);
  const all = assemblyBox(asm, () => box)!;
  assert.ok(placedBox(box, b).min[0] > pb.max[0], "the new part does not overlap");
  close([all.min[0], all.min[2]], [95, 0]);
  b.hidden = true;
  close(assemblyBox(asm, () => box)!.max, [105, 10, 5]);
});

test("the middle of an assembly: the body of a tripod, not the middle of the box, and an exploded view leaves the middle in place", () => {
  // A body 400 mm across on the Z axis, and three legs 1 m long reaching out at 0, 120 and 240 degrees. The box of the
  // assembly reaches 1.2 m along +X and 0.6 m along -X, so the middle of the box lies 0.3 m off the axis.
  const asm = emptyAssembly();
  const boxes: Record<string, { min: V3; max: V3 }> = {};
  const vols: Record<string, number> = {};
  const body = addPart(asm, plate("Body"));
  boxes[body.part] = { min: [-200, -200, 0], max: [200, 200, 300] };
  vols[body.part] = 400 * 400 * 300;
  const leg = addPart(asm, plate("Leg"));
  boxes[leg.part] = { min: [200, -20, 0], max: [1200, 20, 40] };
  vols[leg.part] = 1000 * 40 * 40;
  addInstance(asm, leg.part).quat = axisQuat([0, 0, 1], 120);
  addInstance(asm, leg.part).quat = axisQuat([0, 0, 1], 240);
  const boxOf = (id: string) => boxes[id];
  const all = assemblyBox(asm, boxOf)!;
  assert.ok((all.min[0] + all.max[0]) / 2 > 250, `the box is off the axis: ${all.min[0]}, ${all.max[0]}`);
  // The legs stand around the axis: the boxes of the turned legs are wider than the legs, but their middles lie on the
  // circle 700 mm out at 0, 120 and 240 degrees, which sum to nothing.
  close(assemblyMiddle(asm, boxOf, (id) => vols[id])!, [0, 0, (150 * vols[body.part] + 3 * 20 * vols[leg.part]) / (vols[body.part] + 3 * vols[leg.part])], 1e-6);
  // The parts pushed out from the middle along the line to the middle of each part: the middle stays where it was.
  const from = assemblyMiddle(asm, boxOf, (id) => vols[id])!;
  const apart = { ...asm, instances: asm.instances.map((i) => {
    const b = placedBox(boxOf(i.part), i);
    return { ...i, pos: i.pos.map((v, a) => v + 0.9 * ((b.min[a] + b.max[a]) / 2 - from[a])) as V3 };
  }) };
  close(assemblyMiddle(apart, boxOf, (id) => vols[id])!, from, 1e-6);
  // A hidden part does not count (the body hidden: the legs); no volume: no middle.
  body.hidden = true;
  close(assemblyMiddle(asm, boxOf, (id) => vols[id])!, [0, 0, 20], 1e-6);
  assert.equal(assemblyMiddle(asm, boxOf, () => 0), null);
});

test("the rest of the assembly as seen from one part", () => {
  const asm = emptyAssembly();
  const home = addPart(asm, plate("A"));
  const other = addPart(asm, plate("B", 30));
  home.pos = [10, 0, 0];
  home.quat = axisQuat([0, 0, 1], 90);
  other.pos = [10, 20, 0];
  other.quat = axisQuat([0, 0, 1], 90);
  const rel = relativePlacement(home, other);
  close(rel.pos, [20, 0, 0]); // 20 along world y is 20 along the x of a part turned a quarter turn
  close(rel.quat as number[], [0, 0, 0, 1]);
  // A point of the other part, placed in the world and then brought into the frame of home, agrees.
  const p: V3 = [3, 4, 5];
  const world = applyMat(matrixOf(other.pos, other.quat), p);
  const inv: Quat = [-home.quat[0], -home.quat[1], -home.quat[2], home.quat[3]];
  close(applyMat(matrixOf(rel.pos, rel.quat), p), rotate(inv, [world[0] - 10, world[1], world[2]]));
});

test("files: an assembly round-trips, and bad files are refused", () => {
  const asm = emptyAssembly("Rig");
  addPart(asm, plate("Plate"));
  const text = JSON.stringify(asm);
  assert.ok(isAssemblyText(text));
  assert.ok(!isAssemblyText(JSON.stringify(plate("x"))));
  assert.deepEqual(parseAssembly(text), { ...JSON.parse(text), mates: [] });
  assert.equal(asm.instances[0].fixed, true, "the first part placed is fixed");
  assert.throws(() => parseAssembly(JSON.stringify(plate("x"))), /not a Mill assembly/);
  // A placement of a part that is missing is dropped, and a bad rotation becomes no rotation.
  const broken = JSON.parse(text);
  broken.instances.push({ id: "zz", part: "missing", name: "Ghost:1", pos: [0, 0, 0], quat: [0, 0, 0, 1] });
  broken.instances[0].quat = "x";
  const back = parseAssembly(JSON.stringify(broken));
  assert.equal(back.instances.length, 1);
  assert.deepEqual(back.instances[0].quat, [0, 0, 0, 1]);
  assert.deepEqual(readMillAssembly(JSON.stringify(broken)).notes, ["1 placement names a part the file does not hold. The placement was left out"]);
  // A part whose document cannot be read opens empty, with its placements, and the rest of the assembly opens.
  const bad = JSON.parse(text);
  addPart(bad, plate("Second"));
  bad.parts[0].doc = { format: "something else" };
  const read = readMillAssembly(JSON.stringify(bad));
  assert.deepEqual(read.notes, ['The part "Plate" cannot be read and opens empty']);
  assert.deepEqual(read.doc.parts[0].doc.features, []);
  assert.equal(read.doc.parts[1].doc.features.length, plate("Second").features.length);
  assert.equal(read.doc.instances.length, 2);
  // The drawing of the assembly is kept with it; a drawing that is not an object is dropped.
  const drawn = { ...JSON.parse(text), drawing: { sheet: "B", items: { [asm.parts[0].id]: { number: "MA-0101" } } } };
  assert.deepEqual(parseAssembly(JSON.stringify(drawn)).drawing, drawn.drawing);
  assert.equal(parseAssembly(JSON.stringify({ ...drawn, drawing: "B" })).drawing, undefined);
  // So is the drawing of a sub-assembly, kept with the sub-assembly.
  const grouped = JSON.parse(text);
  grouped.groups = [{ id: "g1", name: "Frame", drawing: { number: "MA-0200", subassembliesAsParts: true } }, { id: "g2", name: "Legs", drawing: [1] }];
  grouped.instances[0].group = "g1";
  const groups = parseAssembly(JSON.stringify(grouped)).groups!;
  assert.deepEqual(groups[0].drawing, { number: "MA-0200", subassembliesAsParts: true });
  assert.equal(groups[1].drawing, undefined, "a drawing that is not an object is dropped");
  // The setup of the analysis is kept with the assembly, less the parts and placements the file does not hold.
  const face = { name: "e1.end", type: "PLANE", c: [0, 0, 10] as V3, n: [0, 0, 1] as V3 };
  const studied = { ...JSON.parse(text), study: { gravity: "-x", force: [0, 0, -100], parts: [{ part: asm.parts[0].id, role: "rigid", mass: "5.7" }, { part: "gone", role: "out" }], faces: [{ role: "hold", inst: asm.instances[0].id, face }, { role: "probe", inst: "gone", face }, { role: "load", inst: asm.instances[0].id, face: { type: "PLANE" } }] } };
  assert.deepEqual(parseAssembly(JSON.stringify(studied)).study, { gravity: "-x", force: [0, 0, -100], parts: [{ part: asm.parts[0].id, role: "rigid", mass: "5.7" }], faces: [{ role: "hold", inst: asm.instances[0].id, face }] });
  assert.equal(parseAssembly(JSON.stringify({ ...studied, study: [1] })).study, undefined, "a study that is not an object is dropped");
});

test("a placement repeated in a row and around a circle", () => {
  const asm = emptyAssembly();
  addPart(asm, plate("Plate"));
  const screw = addPart(asm, plate("Screw", 4), { pos: [30, 0, 5] });
  const row = repeatInstance(asm, screw.id, { kind: "line", axis: "y", count: 3, spacing: 12 });
  assert.deepEqual(row.map((i) => i.pos), [[30, 12, 5], [30, 24, 5]]);
  assert.deepEqual(row.map((i) => i.name), ["Screw:2", "Screw:3"]);
  assert.ok(row.every((i) => i.part === screw.part && i.color === screw.color));
  // Six on a full circle about Z: 60 degrees apart, each turned with its place, none on top of the first.
  const ring = repeatInstance(asm, screw.id, { kind: "circle", axis: "z", count: 6, angle: 360 });
  assert.equal(ring.length, 5);
  close(ring[0].pos, [15, 30 * Math.sin(Math.PI / 3), 5], 1e-8);
  close(ring[2].pos, [-30, 0, 5], 1e-8);
  close(rotate(ring[2].quat, [1, 0, 0]), [-1, 0, 0], 1e-9);
  // Three over a quarter circle: at 0, 45 and 90 degrees.
  const arc = repeatInstance(asm, screw.id, { kind: "circle", axis: "z", count: 3, angle: 90 });
  close(arc[1].pos, [0, 30, 5], 1e-8);
  assert.deepEqual(repeatInstance(asm, screw.id, { kind: "line", axis: "x", count: 1, spacing: 5 }), []);
  assert.deepEqual(repeatInstance(asm, "nope", { kind: "line", axis: "x", count: 3, spacing: 5 }), []);
});

test("copies of many placements: a whole sub-assembly is copied as a sub-assembly, some of its parts stay in it", () => {
  const asm = emptyAssembly();
  asm.groups = [{ id: "g1", name: "Stage" }, { id: "g2", name: "Posts", parent: "g1" }, { id: "g3", name: "Base" }];
  const plate1 = addPart(asm, plate("Plate"));
  const post1 = addPart(asm, plate("Post", 4), { pos: [10, 0, 5] });
  const post2 = addInstance(asm, post1.part, [-10, 0, 5]);
  const base = addPart(asm, plate("Foot", 2), { pos: [0, 0, -5] });
  plate1.group = "g1";
  post1.group = post2.group = "g2";
  base.group = "g3";
  // The whole stage, twice, 100 mm apart along x: two new stages, each with its own Posts inside.
  const stage = [plate1, post1, post2];
  const made = copyPlacements(asm, stage, 2, (src, k) => ({ pos: [src.pos[0] + 100 * k, src.pos[1], src.pos[2]], quat: [...src.quat] as Quat }));
  assert.equal(made.length, 6);
  assert.deepEqual(asm.groups.map((g) => g.name), ["Stage", "Posts", "Base", "Stage (2)", "Posts (2)", "Stage (3)", "Posts (3)"]);
  const groupOf = (id: string) => asm.groups!.find((g) => g.id === id)!;
  assert.equal(groupOf(groupOf(made[1].group!).parent!).name, "Stage (2)", "the copied Posts sit in the copied Stage");
  assert.equal(groupOf(made[3].group!).name, "Stage (3)");
  assert.deepEqual(made.map((i) => i.pos[0]), [100, 110, 90, 200, 210, 190]);
  assert.deepEqual(made.map((i) => i.name), ["Plate:2", "Post:3", "Post:4", "Plate:3", "Post:5", "Post:6"]);
  assert.ok(made.every((i) => !i.fixed), "a copy of the fixed first part is free");
  // One post of the original Posts: the copy stays in Posts, and no group is made.
  const before = asm.groups.length;
  const one = copyPlacements(asm, [post1], 1, (src) => ({ pos: [src.pos[0], 20, src.pos[2]], quat: src.quat }));
  assert.equal(one[0].group, "g2");
  assert.equal(asm.groups.length, before);
});

test("copies of many placements take about as long as reading the assembly", () => {
  const asm = emptyAssembly();
  const first = addPart(asm, plate("Bolt", 2));
  const placer = Array.from({ length: 50000 }, (_, k) => addInstanceFast(asm, first.part, k));
  const t0 = performance.now();
  const made = copyPlacements(asm, placer.slice(0, 20000), 1, (src) => ({ pos: [src.pos[0], src.pos[1] + 50, 0], quat: src.quat }));
  const ms = performance.now() - t0;
  assert.equal(made.length, 20000);
  assert.equal(new Set(asm.instances.map((i) => i.name)).size, asm.instances.length, "every name once");
  // 15 ms on a recent Mac; a build machine busy with the other test files took 2.9 s. A name search over the whole
  // assembly for each copy would take minutes, so 10 s still tells the two apart.
  assert.ok(ms < 10000, `20,000 copies in ${ms.toFixed(0)} ms`);
});

/** A placement with no name search, for a large test assembly. */
function addInstanceFast(asm: ReturnType<typeof emptyAssembly>, part: string, k: number) {
  const inst = { id: `i${k}`, part, name: `Bolt:x${k}`, pos: [k, 0, 0] as V3, quat: [0, 0, 0, 1] as Quat };
  asm.instances.push(inst);
  return inst;
}

test("linked part files: the assembly follows the files when opened, and the files follow the assembly when saved", async () => {
  const asm = emptyAssembly("Rig");
  const disk = new Map<string, string>();
  const read = async (path: string) => disk.get(path) ?? null;
  const seen = new Map<string, string>();
  disk.set("/parts/plate.mill", JSON.stringify(plate("Plate")));
  disk.set("/parts/pin.step", "ISO-10303-21; first");
  const a = addPart(asm, plate("Plate"), { source: "plate.mill", path: "/parts/plate.mill" });
  addPart(asm, { ...emptyDocument("Pin"), features: [{ id: "i", type: "import", name: "Import", format: "step", data: "ISO-10303-21; first" }] }, { source: "pin.step", path: "/parts/pin.step" });
  addPart(asm, plate("Loose", 33)); // not linked
  // Nothing differs yet.
  assert.deepEqual(await refreshLinked(asm, read, seen), { changed: [], missing: [] });
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: [] });
  // The files change on disk: a wider, renamed plate and a new STEP file.
  disk.set("/parts/plate.mill", JSON.stringify(plate("Base Plate", 50)));
  disk.set("/parts/pin.step", "ISO-10303-21; second");
  assert.deepEqual(await refreshLinked(asm, read, seen), { changed: ["Base Plate", "Pin"], missing: [] });
  const part = asm.parts.find((p) => p.id === a.part)!;
  assert.equal((part.doc.features[0] as any).profiles[0].w, 50);
  assert.equal(asm.instances[0].name, "Base Plate:1");
  assert.equal((asm.parts[1].doc.features[0] as any).data, "ISO-10303-21; second");
  // The part is edited inside the assembly: the save writes the Mill file again, and never the STEP file.
  (part.doc.features[1] as any).distance = 9;
  (asm.parts[1].doc.features as any[]).push({ id: "x", type: "mirror", name: "Mirror", plane: "XY" });
  const { writes } = await linkedWrites(asm, read, seen);
  assert.deepEqual(writes.map((w) => w.path), ["/parts/plate.mill"]);
  assert.equal(JSON.parse(writes[0].text).features[1].distance, 9);
  disk.set(writes[0].path, writes[0].text);
  seen.set(writes[0].path, JSON.stringify(JSON.parse(writes[0].text)));
  // The file is changed elsewhere after the save. The assembly, changed or not, never writes over the newer file.
  disk.set("/parts/plate.mill", JSON.stringify({ ...part.doc, features: [part.doc.features[0], { ...part.doc.features[1], distance: 12 }] }));
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: ["plate.mill"] });
  (part.doc.features[1] as any).distance = 4;
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: ["plate.mill"] });
  // A file the assembly has not read is not written either.
  assert.deepEqual(await linkedWrites(asm, read, new Map()), { writes: [], newer: ["plate.mill"] });
  // A missing or broken file leaves the copy in the assembly alone, and a save neither makes nor replaces such a file.
  disk.delete("/parts/plate.mill");
  disk.set("/parts/pin.step", "ISO-10303-21; third");
  assert.deepEqual(await refreshLinked(asm, read, seen), { changed: ["Pin"], missing: ["Base Plate"] });
  assert.equal(asm.parts[1].doc.features.length, 2, "features added on top of the import are kept");
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: [] });
  disk.set("/parts/plate.mill", "not json");
  assert.deepEqual(await refreshLinked(asm, read, seen), { changed: [], missing: [] });
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: [] });
  // A project moved to another folder: a file missing from its path is found by name beside the assembly file.
  disk.delete("/parts/plate.mill");
  disk.delete("/parts/pin.step");
  disk.set("/moved/plate.mill", JSON.stringify(plate("Base Plate", 50)));
  assert.deepEqual(await refreshLinked(asm, read, seen, "/moved"), { changed: ["Base Plate"], missing: ["Pin"] });
  assert.equal(part.path, "/moved/plate.mill");
  assert.equal((part.doc.features[1] as any).distance, 5);
  assert.equal(asm.parts[1].path, "/parts/pin.step");
  // A path that does not end in .mill is never written, whatever the file holds.
  part.path = "/etc/important.json";
  disk.set("/etc/important.json", JSON.stringify(plate("x")));
  seen.set("/etc/important.json", JSON.stringify(plate("x")));
  assert.deepEqual(await linkedWrites(asm, read, seen), { writes: [], newer: [] });
});

test("a part moved in its own frame by an Orient keeps its place in the assembly when its placement takes the move back", () => {
  // The Orient of a part with y up: a quarter turn about x lays the part down, a quarter turn about z sets the long side
  // along x, then the shift centers the part over the origin.
  const place = { turns: [{ axis: [1, 0, 0] as V3, angle: 90 }, { axis: [0, 0, 1] as V3, angle: 90 }], shift: [3, -7, 12.5] as V3 };
  const before = { pos: [40, -15, 8] as V3, quat: axisQuat([0.3, -1, 0.5], 37) as Quat };
  const after = placeAfterMove(before.pos, before.quat, place);
  const world = (at: { pos: V3; quat: Quat }, p: V3): V3 => rotate(at.quat, p).map((v, k) => v + at.pos[k]) as V3;
  for (const p of [[0, 0, 0], [10, 0, 0], [0, 25, -4], [-6, 3, 9]] as V3[]) close(world(after, placePoint(p, [place])), world(before, p), 1e-9);
  close([Math.hypot(...after.quat)], [1]);
});
