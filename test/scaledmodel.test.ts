// A scaled model of an assembly: the shape of a part, the thickening of thin parts, the scale that fits the bed, the
// plan (what goes in, in which pieces), and a piece laid on the bed. Volumes and sizes are checked against closed forms.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bedRoom, fitScale, FUSE_GAP, layPiece, mayJoin, MODEL_DEFAULTS, niceRatio, partShape, pieceMesh, planModel, splitLoose, stretched, thickening, welded } from "../src/scaledmodel.ts";
import { shellGroups } from "../src/touch.ts";
import { convexHull } from "../src/hull.ts";
import { makePieces } from "../src/modelpieces.ts";
import type { ModelItem, ModelSettings, PartShape, ShellMesh } from "../src/scaledmodel.ts";
import type { Mesh } from "../src/printcheck.ts";
import type { V3 } from "../src/model.ts";
import type { Quat } from "../src/assembly.ts";
import { to3MFPlate } from "../src/meshexport.ts";

const close = (a: number, e: number, tol: number, label = "") => assert.ok(Math.abs(a - e) <= tol, `${label} expected ${e}, got ${a}`);
const Q0: Quat = [0, 0, 0, 1];
/** A quarter turn about X: Y goes to Z. */
const QX: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const BED: [number, number, number] = [256, 256, 250];

/** A box from `lo` to `hi`, its triangles facing out, each face with its own corners (as a kernel mesh has them). */
function box(lo: V3, hi: V3): Mesh {
  const c = (i: number): V3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  // Each face as four corners, counterclockwise seen from outside.
  const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const i of f) positions.push(...c(i));
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** The volume inside a closed mesh. */
function volume(m: Mesh): number {
  const p = m.positions;
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [3 * m.indices[t], 3 * m.indices[t + 1], 3 * m.indices[t + 2]];
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

function bounds(m: Mesh): { lo: V3; hi: V3 } {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], m.positions[i + k]);
      hi[k] = Math.max(hi[k], m.positions[i + k]);
    }
  return { lo, hi };
}

test("the shape of a part: the thin direction of a plate comes first, with the extent and the middle along each axis", () => {
  const plate = partShape(box([0, 0, 10], [100, 50, 12]))!;
  assert.deepEqual(plate.ext.map((e) => Number(e.toFixed(6))), [2, 50, 100]);
  close(Math.abs(plate.axes[0][2]), 1, 1e-9, "thin axis along Z");
  close(Math.abs(plate.axes[2][0]), 1, 1e-9, "long axis along X");
  close(Math.abs(plate.mid[0]), 11, 1e-6, "middle of the thickness");
  assert.deepEqual(plate.lo, [0, 0, 10]);
  assert.deepEqual(plate.hi, [100, 50, 12]);
  // A plate that leans 30 degrees about X in its own frame: the thin direction follows the plate, not the axes of the part.
  const m = box([0, 0, 0], [100, 50, 2]);
  const turned = { positions: new Float32Array(m.positions.length), indices: m.indices };
  for (let i = 0; i < m.positions.length; i += 3) {
    const [x, y, z] = [m.positions[i], m.positions[i + 1], m.positions[i + 2]];
    const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
    turned.positions.set([x, c * y - s * z, s * y + c * z], i);
  }
  const sh = partShape(turned)!;
  close(sh.ext[0], 2, 1e-4, "thickness of the leaning plate");
  close(Math.abs(sh.axes[0][1]), Math.sin(Math.PI / 6), 1e-6, "thin axis");
});

test("a plate thinner than the wall at the scale of the model is stretched across its thickness about its middle", () => {
  const m = box([0, 0, 10], [100, 50, 12]);
  const sh = partShape(m)!;
  // At 1:10 the 2 mm plate is 0.2 mm; 0.8 mm at the model is 8 mm at full size.
  const st = thickening(sh, 0.1, 0.8);
  assert.equal(st.length, 1);
  close(st[0].factor, 4, 1e-9, "factor");
  const p = stretched(m.positions, st);
  const b = bounds({ positions: p, indices: m.indices });
  close(b.lo[2], 7, 1e-4, "bottom");
  close(b.hi[2], 15, 1e-4, "top");
  close(volume({ positions: p, indices: m.indices }), 100 * 50 * 8, 1e-2, "volume");
  // A rod thin both ways is stretched both ways; a part thick enough is left unchanged.
  assert.equal(thickening(partShape(box([0, 0, 0], [3, 3, 100]))!, 0.1, 0.8).length, 2);
  assert.equal(thickening(partShape(box([0, 0, 0], [30, 30, 100]))!, 0.1, 0.8).length, 0);
});

test("the scale that fits the bed: each box on its best face, turned on the bed if need be, rounded to two figures", () => {
  // A box as large as the 400T assembly on a 256 mm bed less 6 mm at each edge.
  // The bed is taller (250 mm) than it is wide less its edges (244 mm): the long side stands up.
  const s = fitScale([[2579, 1737, 1841]], [244, 244, 250]);
  close(s, 250 / 2579, 1e-12, "the long side stands up");
  assert.equal(niceRatio(1 / s), 11);
  assert.deepEqual([10.1, 15.2, 3.27, 152, 20, 0.5].map(niceRatio), [11, 16, 3.3, 160, 20, 1]);
  // A tall, slender box stands up if it fits that way better.
  close(fitScale([[10, 10, 400]], [100, 300, 200]), 300 / 400, 1e-12, "lies along the long side of the bed");
  // The scale fits the most demanding of several boxes.
  close(fitScale([[100, 100, 100], [500, 100, 100]], [200, 200, 200]), 200 / 500, 1e-12, "two boxes");
});

/** Shapes of a few parts: a plate 200 x 100 x 3, a block 100 x 80 x 60, a screw 6 x 6 x 20, a pin 4 x 4 x 10. */
function parts(): { shapes: Map<string, PartShape>; meshes: Map<string, Mesh> } {
  const meshes = new Map<string, Mesh>([
    ["plate", box([0, 0, 0], [200, 100, 3])],
    ["block", box([0, 0, 0], [100, 80, 60])],
    ["screw", box([-3, -3, 0], [3, 3, 20])],
    ["pin", box([-2, -2, 0], [2, 2, 10])],
  ]);
  return { shapes: new Map([...meshes].map(([k, m]) => [k, partShape(m)!])), meshes: new Map([...meshes].map(([k, m]) => [k, welded(m)])) };
}

const item = (id: string, part: string, pos: V3, top?: string, kind: ModelItem["kind"] = "made", quat: Quat = Q0): ModelItem => ({ id, part, name: `${part}:${id}`, pos, quat, kind, ...(top ? { top } : {}) });

test("the plan of a model: hardware and parts too small at the scale are left out, and the pieces follow the sub-assemblies", () => {
  const { shapes } = parts();
  const items = [
    item("a", "plate", [0, 0, 0], "g1"),
    item("b", "block", [0, 0, 3], "g1"),
    item("c", "screw", [10, 10, 63], "g1", "hardware"),
    item("d", "pin", [50, 50, 63], "g1"),
    item("e", "block", [1000, 0, 0], "g2", "bought"),
    item("f", "block", [0, 2000, 0]),
  ];
  const names = [{ id: "g1", name: "Base" }, { id: "g2", name: "Drive" }];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10 };
  const plan = planModel(items, shapes, names, "Rig", set, BED);
  assert.equal(plan.ratio, 10);
  // The pin is 1 mm long at 1:10, below the 2 mm limit; the screw is hardware.
  assert.deepEqual(plan.left, { small: 1, hardware: 1, bought: 0, unbuilt: 0 });
  assert.deepEqual(plan.pieces.map((p) => [p.name, p.items.map((i) => i.id)]), [["Base", ["a", "b"]], ["Drive", ["e"]], ["Other parts", ["f"]]]);
  // The screw and the pin wait as joiners of their piece, thickened like the parts, kept only where they join others.
  assert.deepEqual(plan.pieces.map((p) => p.joiners.map((i) => i.id)), [["c", "d"], [], []]);
  // The plate is 0.3 mm at 1:10: thickened to the wall of 0.8 mm.
  assert.deepEqual([...plan.thick.keys()], ["plate", "screw", "pin"]);
  assert.equal(plan.thickened, 1);
  const none = planModel(items, shapes, names, "Rig", { ...set, joiners: false }, BED);
  assert.deepEqual(none.pieces.map((p) => p.joiners.length), [0, 0, 0]);
  assert.deepEqual([...none.thick.keys()], ["plate"]);
  close(plan.thick.get("plate")![0].factor, 8 / 3, 1e-9, "factor");
  // The whole model: from x = 0 to 1100, y = 0 to 2080, z = 0 to 63, at 1:10.
  assert.deepEqual(plan.size.map((v) => Number(v.toFixed(6))), [110, 208, 6.3]);
  // Without bought parts, and as one piece.
  const one = planModel(items, shapes, names, "Rig", { ...set, bought: false, pieces: "whole" }, BED);
  assert.deepEqual(one.pieces.map((p) => [p.name, p.items.map((i) => i.id)]), [["Rig", ["a", "b", "f"]]]);
  assert.equal(one.left.bought, 1);
  // Fit the bed: each piece on its own; "Other parts" is a single block, "Base" the largest at 200 x 100 x 63.
  const fit = planModel(items, shapes, names, "Rig", { ...set, fit: true }, BED);
  const room = bedRoom(BED, set);
  assert.equal(fit.ratio, niceRatio(1 / fitScale([[200, 100, 63], [100, 80, 60], [100, 80, 60]], room)));
  assert.equal(fit.ratio, 1);
});

test("a piece is one mesh of separate closed shells at the scale of the model, laid on the side that needs no support", () => {
  const { shapes, meshes } = parts();
  // An upright plate on a block: the plate stands on its long edge, a quarter turn about X.
  const items = [item("b", "block", [0, 0, 0], "g"), item("a", "plate", [0, 40, 60], "g", "made", QX)];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10 };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const m = pieceMesh(plan.pieces[0], plan, meshes);
  // Two closed boxes of eight corners each: the shells stay apart.
  assert.equal(m.positions.length / 3, 16);
  assert.equal(m.indices.length / 3, 24);
  // The block, and the plate thickened to 0.8 mm across Y (its thickness after the turn), each at 1:10.
  close(volume(m), 10 * 8 * 6 + 20 * 0.8 * 10, 1e-3, "volume of the shells");
  const b = bounds(m);
  close(b.hi[1] - b.lo[1], 8, 1e-5, "depth");
  close(b.hi[2], 16, 1e-5, "top of the plate");
  close(b.lo[1], 0, 1e-5, "the plate stays inside the block across Y");
  // Laid on the bed on its side: the plate sticks out past the block, and on the side nothing needs support.
  const laid = layPiece(m, bedRoom(BED, set), 30);
  assert.deepEqual(laid.down, [-1, 0, 0]);
  assert.equal(laid.overhang, 0);
  assert.ok(laid.fits);
  const lb = bounds(laid.mesh);
  for (let k = 0; k < 3; k++) close(lb.lo[k], 0, 1e-5, `corner ${k}`);
  close(lb.hi[2], 20, 1e-5, "height on the bed");
  // A shelf at the top of a block: upside down, the shelf and the block rest on the bed together and need no support.
  const shelf = planModel([item("b", "block", [0, 0, 0], "g"), item("a", "plate", [100, 0, 57], "g")], shapes, [{ id: "g", name: "G" }], "Rig", { ...set, thicken: false }, BED);
  const sm = layPiece(pieceMesh(shelf.pieces[0], shelf, meshes), bedRoom(BED, set), 30);
  assert.deepEqual(sm.down, [0, 0, 1]);
  assert.equal(sm.overhang, 0);
  close(bounds(sm.mesh).hi[2], 6, 1e-5, "height upside down");
  // A block standing on a thin plate: the bottom of the block lies inside the thickened plate, so the plate goes down
  // with nothing to support, where the bottom of the block by itself would count as an overhang of 80 mm².
  const stand = planModel([item("a", "plate", [0, 0, 0], "g"), item("b", "block", [50, 10, 3], "g")], shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const sl = layPiece(pieceMesh(stand.pieces[0], stand, meshes), bedRoom(BED, set), 30);
  assert.deepEqual(sl.down, [0, 0, -1]);
  assert.equal(sl.overhang, 0);
});

test("a small sub-assembly prints as the solid outline of its parts; one that would fill a wide area keeps its parts", () => {
  // A rod 4 x 4 x 64 standing in a collar 8 x 8 x 4: three copies, each a sub-assembly inside the sub-assembly "Array".
  const meshes = new Map<string, Mesh>([
    ["rod", box([-2, -2, 0], [2, 2, 64])],
    ["collar", box([-4, -4, 0], [4, 4, 4])],
    ["bar", box([0, 0, 0], [200, 2, 2])],
  ]);
  const shapes = new Map([...meshes].map(([k, m]) => [k, partShape(m)!]));
  const hullOf = (part: string) => convexHull(meshes.get(part)!.positions)?.positions ?? null;
  const groups = [{ id: "A", name: "Array" }, ...[0, 1, 2].map((k) => ({ id: `u${k}`, name: `Unit ${k + 1}`, parent: "A" })), { id: "L", name: "Cable" }];
  const items: ModelItem[] = [];
  for (const k of [0, 1, 2]) {
    items.push({ ...item(`r${k}`, "rod", [30 * k, 0, 0], "A"), group: `u${k}` });
    items.push({ ...item(`c${k}`, "collar", [30 * k, 0, 0], "A"), group: `u${k}` });
  }
  // Two bars at a right angle: their hull is a wide triangle, far larger than the bars.
  items.push({ ...item("b1", "bar", [0, 200, 0], "L"), group: "L" }, { ...item("b2", "bar", [0, 200, 0], "L", "made", [0, 0, Math.SQRT1_2, Math.SQRT1_2]), group: "L" });
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 20, thicken: false };
  const plan = planModel(items, shapes, groups, "Rig", set, BED, hullOf);
  // At 1:20 a unit is 0.4 mm wide (the array 3.4 mm): the array itself becomes one outline.
  assert.equal(plan.outlined, 1);
  assert.equal(plan.outlinedParts, 6);
  const array = plan.pieces.find((p) => p.name === "Array")!;
  assert.deepEqual(array.items, []);
  assert.equal(array.outlines[0].name, "Array");
  // At 1:10 the array is 6.8 mm wide and each unit 0.8 mm: the units become outlines, one each.
  const ten = planModel(items, shapes, groups, "Rig", { ...set, ratio: 10 }, BED, hullOf);
  assert.deepEqual(ten.pieces.find((p) => p.name === "Array")!.outlines.map((o) => o.name), ["Unit 1", "Unit 2", "Unit 3"]);
  // The hull of a unit: the collar, then a frustum from the collar's top (8 x 8) to the rod's top (4 x 4), 60 high.
  const unit = 8 * 8 * 4 + (60 / 3) * (64 + 16 + 32);
  close(volume(pieceMesh(ten.pieces.find((p) => p.name === "Array")!, ten, new Map())), (3 * unit) / 1000, 1e-6, "three outlines at 1:10");
  // The bars are 2 mm wide at 1:100, narrower than the limit, but the hull would be many times their volume: they stay bars.
  const far = planModel(items, shapes, groups, "Rig", { ...set, ratio: 100 }, BED, hullOf);
  const cable = far.pieces.find((p) => p.name === "Cable")!;
  assert.deepEqual(cable.outlines, []);
  assert.deepEqual(cable.items.map((i) => i.id), ["b1", "b2"]);
  // Outlines off: the parts stay as they are, and those too small at the scale are left out.
  const off = planModel(items, shapes, groups, "Rig", { ...set, outline: false }, BED, hullOf);
  assert.equal(off.outlined, 0);
  assert.deepEqual(off.pieces.find((p) => p.name === "Array")!.items.map((i) => i.id), ["r0", "r1", "r2"]);
  assert.equal(off.left.small, 3);
});

test("a part that floats free of its piece once the hardware is gone becomes a loose piece of its own", () => {
  const { shapes, meshes } = parts();
  // A block, a plate on it, and a second plate 7 mm above the first, held by screws the model leaves out. Thickened to
  // 8 mm about their middles, the plates stand 2 mm apart: 0.2 mm at the model.
  const items = [item("b", "block", [0, 0, 0], "g"), item("a", "plate", [0, 0, 60], "g"), item("c", "plate", [0, 0, 70], "g"), item("s", "screw", [5, 5, 60], "g", "hardware")];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10, joiners: false };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const m = pieceMesh(plan.pieces[0], plan, meshes);
  assert.deepEqual(m.shells.map((x) => x.name), ["block:b", "plate:a", "plate:c"]);
  const { main, loose } = splitLoose(m);
  assert.deepEqual(main.shells.map((x) => x.name), ["block:b", "plate:a"]);
  assert.deepEqual(loose.map((l) => l.shells.map((x) => x.name)), [["plate:c"]]);
  close(volume(loose[0]), 20 * 10 * 0.8, 1e-4, "the loose plate");
  assert.equal(loose[0].positions.length / 3, 8);
  // Closer than the gap the slicer closes, the plate holds on: 0.5 mm apart when thickened, 0.05 mm at the model.
  const near = planModel([items[0], items[1], { ...items[2], pos: [0, 0, 68.5] }], shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  assert.equal(splitLoose(pieceMesh(near.pieces[0], near, meshes)).loose.length, 0);
});

test("the pieces of a job, as the worker makes them: each piece laid on the bed, then the loose pieces split off each", async () => {
  const { shapes } = parts();
  // The kernel's meshes: each face with corners of its own, welded by the job.
  const raw = new Map<string, Mesh>([["plate", box([0, 0, 0], [200, 100, 3])], ["block", box([0, 0, 0], [100, 80, 60])]]);
  // A pin 2 x 2 x 40 far from the block, 4 mm long at the model: shorter than LOOSE_SIZE, so the pin is left out.
  raw.set("pin", box([-1, -1, 0], [1, 1, 40]));
  shapes.set("pin", partShape(raw.get("pin")!)!);
  const items = [item("b", "block", [0, 0, 0], "g"), item("a", "plate", [0, 0, 60], "g"), item("c", "plate", [0, 0, 70], "g"), item("d", "block", [400, 0, 0], "h"), item("p", "pin", [0, 200, 0], "g")];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10, fill: false };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }, { id: "h", name: "H" }], "Rig", set, BED);
  const job = (pl: typeof plan) => ({ pieces: pl.pieces, scale: pl.scale, wall: pl.wall, thick: [...pl.thick], meshes: [...raw], hulls: [], room: bedRoom(BED, set), angle: 30, fill: set.fill ? set.gap : 0 });
  const { made, dropped } = await makePieces(job(plan));
  assert.deepEqual(made.map((m) => [m.name, m.loose, m.fits]), [["G", false, true], ["G, loose: plate:c", true, true], ["H", false, true]]);
  // Tied, the upper plate stays with the plate 0.2 mm below. As one piece, the second block, 20 mm from the end of the
  // lower plate at the model, is tied too: the rig prints whole, but for the pin.
  const tied = await makePieces({ ...job(plan), tie: 25 });
  assert.deepEqual(tied.made.map((m) => m.name), ["G", "H"]);
  assert.equal(tied.tied.parts, 1);
  const one = await makePieces({ ...job(planModel(items, shapes, [{ id: "g", name: "G" }, { id: "h", name: "H" }], "Rig", { ...set, pieces: "whole" }, BED)), tie: 25 });
  assert.deepEqual(one.made.map((m) => m.name), ["Rig"]);
  assert.equal(one.tied.parts, 2);
  assert.equal(one.dropped, 1);
  assert.equal(dropped, 1);
  // The block with the plate on its top, laid on the side that needs no support; the loose plate flat on the bed.
  for (const m of made) {
    const b = bounds(m.mesh);
    for (let k = 0; k < 3; k++) close(b.lo[k], 0, 1e-5, `${m.name} corner ${k}`);
  }
  close(volume(made[0].mesh), 10 * 8 * 6 + 20 * 10 * 0.8, 1e-3, "the block and the plate");
  assert.deepEqual(made[1].size.map((v) => Number(v.toFixed(4))), [20, 10, 0.8]);
  close(volume(made[2].mesh), 10 * 8 * 6, 1e-3, "the second block");
});

test("a piece larger than the bed comes in sections that fit, each closed, with the volume of the piece", async () => {
  const { shapes } = parts();
  // A bar 400 x 80 x 60 with a block on its end, at full size: longer than the bed of 256 mm, so cut in two.
  const raw = new Map<string, Mesh>([["bar", box([0, 0, 0], [400, 80, 60])], ["block", box([0, 0, 0], [100, 80, 60])]]);
  shapes.set("bar", partShape(raw.get("bar")!)!);
  const items = [item("r", "bar", [0, 0, 0], "g"), item("b", "block", [300, 0, 60], "g")];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 1 };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const { made, cut } = await makePieces({ pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [...plan.thick], meshes: [...raw], hulls: [], room: bedRoom(BED, set), angle: 30, fill: set.fill ? set.gap : 0 });
  assert.deepEqual(made.map((m) => [m.name, m.fits]), [["G, section 1 of 2", true], ["G, section 2 of 2", true]]);
  assert.deepEqual(cut, { pieces: 1, sections: 2 });
  close(made.reduce((a, m) => a + volume(m.mesh), 0), 400 * 80 * 60 + 100 * 80 * 60, 1, "the sections");
});

test("the 3MF of a model keeps the shells of a piece apart where they touch", () => {
  const two = box([0, 0, 0], [10, 10, 10]);
  const both: Mesh = { positions: new Float32Array([...welded(two).positions, ...welded(two).positions]), indices: new Uint32Array([...welded(two).indices, ...welded(two).indices.map((i) => i + 8)]) };
  const text = new TextDecoder("latin1").decode(to3MFPlate([{ name: "piece", mesh: both, size: [10, 10], welded: true }], [{ object: 0, x: 6, y: 6 }], "model"));
  assert.equal([...text.matchAll(/<vertex /g)].length, 16);
  assert.equal([...text.matchAll(/<triangle /g)].length, 24);
  // Written as a part, the same corners would be merged.
  const merged = new TextDecoder("latin1").decode(to3MFPlate([{ name: "piece", mesh: { ...both, normals: new Float32Array(both.positions.length) } as any, size: [10, 10] }], [{ object: 0, x: 6, y: 6 }], "model"));
  assert.equal([...merged.matchAll(/<vertex /g)].length, 8);
});

test("a screw that holds a plate to the rest stays in the model; a screw into one part alone goes", () => {
  const { shapes, meshes } = parts();
  // The screw (6 mm across, 20 long) runs from the plate on the block up through the plate 7 mm above. A second screw
  // stands in the block alone, joining nothing.
  const items = [
    item("b", "block", [0, 0, 0], "g"),
    item("a", "plate", [0, 0, 60], "g"),
    item("c", "plate", [0, 0, 70], "g"),
    item("s", "screw", [10, 10, 58], "g", "hardware"),
    item("t", "screw", [50, 50, 40], "g", "hardware"),
  ];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10, fill: false };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const m = pieceMesh(plan.pieces[0], plan, meshes);
  assert.deepEqual(m.shells.map((x) => [x.name, !!x.joiner]), [["block:b", false], ["plate:a", false], ["plate:c", false], ["screw:s", true], ["screw:t", true]]);
  const { main, loose, joined, bars } = splitLoose(m, 0);
  assert.deepEqual(main.shells.map((x) => x.name), ["block:b", "plate:a", "plate:c", "screw:s"]);
  assert.equal(loose.length, 0);
  assert.equal(joined, 1);
  assert.equal(bars, 0);
});

test("only the joiners that may join two solids are meshed: the worker asks for the screw through both plates, not the screw in the block", async () => {
  const { shapes, meshes } = parts();
  const items = [
    item("b", "block", [0, 0, 0], "g"),
    item("a", "plate", [0, 0, 60], "g"),
    item("c", "plate", [0, 0, 70], "g"),
    item("s", "screw", [10, 10, 58], "g", "hardware"),
    item("t", "screw", [50, 50, 40], "g", "hardware"),
  ];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10, fill: false };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const piece = plan.pieces[0];
  // The box of each joiner holds the joiner's mesh as placed, thickened to 0.8 mm across, at the model.
  const full = pieceMesh(piece, plan, meshes);
  for (const [k, j] of piece.joiners.entries()) {
    const sh = full.shells[full.shells.length - 2 + k];
    for (let t = sh.start; t < sh.start + sh.count; t++)
      for (let n = 0; n < 3; n++) {
        const v = full.positions[3 * full.indices[t] + n];
        assert.ok(v >= j.lo[n] && v <= j.hi[n], `${j.id} corner ${v} in ${j.lo[n]} to ${j.hi[n]}`);
      }
    // The box is grown by the tolerance of the model, 0.5 mm full size, before the stretch of 0.8 / 0.6 across the screw.
    close(j.hi[0] - j.lo[0], (6 + 2 * 0.5) * (0.8 / 0.6) * 0.1, 1e-5, `${j.id} width`);
  }
  // The block and the lower plate are one solid, the largest; the upper plate another. The screw in the block reaches
  // only the largest solid and joins nothing.
  const bare = pieceMesh({ ...piece, joiners: [] }, plan, meshes);
  const solids = shellGroups(bare, bare.shells, FUSE_GAP);
  assert.deepEqual(solids, [0, 0, 1]);
  assert.deepEqual(mayJoin(bare, solids, piece.joiners).map((j) => j.id), ["s"]);
  // A piece in one solid needs no joiner.
  assert.deepEqual(mayJoin(bare, [0, 0, 0], piece.joiners), []);
  // The job holds no mesh of the screw: the worker asks for the screw once, for the piece with two solids.
  const asked: string[][] = [];
  const job = { pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [...plan.thick], meshes: [...meshes].filter(([k]) => k !== "screw"), hulls: [], room: bedRoom(BED, set), angle: 30, fill: 0 };
  const { made, joined } = await makePieces(job, undefined, async (ids) => {
    asked.push(ids);
    return ids.map((id) => [id, meshes.get(id)!] as [string, Mesh]);
  });
  assert.deepEqual(asked, [["screw"]]);
  assert.equal(joined, 1);
  assert.deepEqual(made.map((m) => [m.name, m.loose]), [["G", false]]);
  // Without the request the screw has no mesh and the upper plate prints loose.
  const alone = await makePieces(job);
  assert.deepEqual(alone.made.map((m) => [m.name, m.loose]), [["G", false], ["G, loose: plate:c", true]]);
});

test("a plate across a narrow gap is joined by bars, the closest places first and 5 mm apart; a wider gap stays open", () => {
  const { shapes, meshes } = parts();
  // Thickened to 8 mm about their middles, the plates stand 2 mm apart: 0.2 mm at the model, narrower than the gap of 0.4 mm.
  const items = [item("b", "block", [0, 0, 0], "g"), item("a", "plate", [0, 0, 60], "g"), item("c", "plate", [0, 0, 70], "g")];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10 };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const m = pieceMesh(plan.pieces[0], plan, meshes);
  const { main, loose, bars } = splitLoose(m, set.gap, set.minWall);
  assert.equal(loose.length, 0);
  // The plates face each other over 20 x 10 mm at the model: the bars stand at least 5 mm apart, eight at most.
  assert.ok(bars >= 2 && bars <= 8, `${bars} bars`);
  const added = main.shells.filter((x) => x.name === "Bar across a gap");
  assert.equal(added.length, bars);
  for (const b of added) {
    // Each bar 0.8 mm square, as long as the gap and 0.4 mm more at each end.
    close(Math.abs(volume({ positions: main.positions, indices: main.indices.subarray(b.start, b.start + b.count) })), 0.8 * 0.8 * (0.2 + 0.8), 1e-4, "bar");
  }
  // Bars across gaps narrower than 0.15 mm leave the plate 0.2 mm away loose.
  assert.equal(splitLoose(m, 0.15, set.minWall).loose.length, 1);
});

/** Boxes as the shells of one mesh, named in order. */
function shellBoxes(list: [string, V3, V3][]): ShellMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: ShellMesh["shells"] = [];
  for (const [name, lo, hi] of list) {
    const b = box(lo, hi);
    const base = positions.length / 3;
    shells.push({ start: indices.length, count: b.indices.length, name });
    positions.push(...b.positions);
    indices.push(...Array.from(b.indices, (i) => i + base));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), shells };
}

test("a loose part within reach is tied to the nearest part by rods, the smallest first; one out of reach or too small stays loose", () => {
  const m = shellBoxes([
    ["base", [0, 0, 0], [40, 40, 10]],
    ["above", [10, 10, 20], [20, 20, 25]], // 10 above the base
    ["beside", [60, 0, 0], [70, 10, 8]], // 20 past the end of the base
    ["far", [100, 0, 0], [110, 10, 8]], // 30 past "beside", 60 past the base
    ["speck", [0, 60, 0], [3, 63, 3]], // 20 from the base, shorter than LOOSE_SIZE
  ]);
  const near = splitLoose(m, 0, 0.8, undefined, { tie: 25 });
  assert.equal(near.tied, 2);
  assert.deepEqual(near.loose.map((l) => l.shells.map((x) => x.name)).sort(), [["far"], ["speck"]]);
  const rods = near.main.shells.filter((x) => x.name === "Rod to a loose part");
  assert.equal(rods.length, near.rods);
  assert.ok(near.rods >= 2 && near.rods <= 8, `${near.rods} rods`);
  // Each rod spans its gap and half its width more at each end; 1.25 mm wide over 10 mm, 2.5 mm wide over 20 mm.
  for (const r of rods) {
    const v = Math.abs(volume({ positions: near.main.positions, indices: near.main.indices.subarray(r.start, r.start + r.count) }));
    const ok = [10, 20].some((d) => Math.abs(v - (d / 8) ** 2 * (d + d / 8)) < 1e-3);
    assert.ok(ok, `rod of volume ${v}`);
  }
  // With a reach of 35 the far part ties to "beside", which ties to the base: one piece but for the speck.
  const all = splitLoose(m, 0, 0.8, undefined, { tie: 35 });
  assert.equal(all.tied, 3);
  assert.deepEqual(all.loose.map((l) => l.shells.map((x) => x.name)), [["speck"]]);
  // Without a reach nothing is tied.
  const none = splitLoose(m, 0, 0.8);
  assert.equal(none.tied, 0);
  assert.equal(none.loose.length, 4);
});

test("a film that a cut across shaves off a face is not tied", () => {
  const m = shellBoxes([
    ["base", [0, 0, 0], [40, 40, 10]],
    ["film", [0, 0, 12], [20, 20, 12.1]], // 0.1 thick, 2 above the base
  ]);
  assert.equal(splitLoose(m, 0, 0.8, undefined, { tie: 25 }).tied, 1);
  const cut = splitLoose(m, 0, 0.8, undefined, { tie: 25, across: [0, 0, -1] });
  assert.equal(cut.tied, 0);
  assert.equal(cut.loose.length, 1);
});
