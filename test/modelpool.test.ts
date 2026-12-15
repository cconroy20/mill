// The work of a scaled model shared among helpers (modelpool.ts, modelhelper.ts): the shared tests find what the tests
// at home find, and the pieces come out the same with helpers as without.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buriedFaces, buriedRange, groupsOf, joinPairs, nearPairs, shellBox, shellGroups } from "../src/touch.ts";
import type { Shell } from "../src/touch.ts";
import { bedRoom, MODEL_DEFAULTS, partShape, planModel } from "../src/scaledmodel.ts";
import type { ModelItem, ModelSettings } from "../src/scaledmodel.ts";
import { makePieces } from "../src/modelpieces.ts";
import type { ModelJob } from "../src/modelpieces.ts";
import { modelPool } from "../src/modelpool.ts";
import type { HelperWorker } from "../src/modelpool.ts";
import { modelHelper } from "../src/modelhelper.ts";
import { lightenReady } from "../src/lighten.ts";
import { convexHull } from "../src/hull.ts";
import type { Mesh } from "../src/printcheck.ts";
import type { V3 } from "../src/model.ts";

const BED: [number, number, number] = [256, 256, 250];

/** A box from `lo` to `hi`, its triangles facing out, each face with its own corners (as a kernel mesh has them). */
function box(lo: V3, hi: V3): Mesh {
  const c = (i: number): V3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const f of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
    const base = positions.length / 3;
    for (const i of f) positions.push(...c(i));
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A ball of radius r about c: `n` rings of 2n points, its triangles facing out. */
function ball(c: V3, r: number, n: number): Mesh {
  const positions: number[] = [c[0], c[1], c[2] - r];
  for (let i = 1; i < n; i++)
    for (let j = 0; j < 2 * n; j++) {
      const th = (Math.PI * i) / n, ph = (Math.PI * j) / n;
      positions.push(c[0] + r * Math.sin(th) * Math.cos(ph), c[1] + r * Math.sin(th) * Math.sin(ph), c[2] - r * Math.cos(th));
    }
  positions.push(c[0], c[1], c[2] + r);
  const top = positions.length / 3 - 1;
  const at = (i: number, j: number) => 1 + (i - 1) * 2 * n + (j % (2 * n));
  const indices: number[] = [];
  for (let j = 0; j < 2 * n; j++) indices.push(0, at(1, j + 1), at(1, j));
  for (let i = 1; i < n - 1; i++)
    for (let j = 0; j < 2 * n; j++) indices.push(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i + 1, j));
  for (let j = 0; j < 2 * n; j++) indices.push(top, at(n - 1, j), at(n - 1, j + 1));
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Shells of boxes in one mesh, with a random scatter: some apart, some touching, some inside others. */
function scatter(count: number, seed: number): { m: Mesh; shells: Shell[] } {
  let x = seed;
  const rand = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: Shell[] = [];
  for (let k = 0; k < count; k++) {
    const lo: V3 = [rand() * 100, rand() * 100, rand() * 20];
    const size = 1 + rand() * 8;
    const b = box(lo, [lo[0] + size, lo[1] + size * rand(), lo[2] + size]);
    const base = positions.length / 3;
    positions.push(...b.positions);
    shells.push({ start: indices.length, count: b.indices.length });
    indices.push(...Array.from(b.indices, (i) => i + base));
  }
  return { m: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, shells };
}

test("the pairs that touch, tested in chunks by workers each with groups of its own, make the groups shellGroups finds", () => {
  const { m, shells } = scatter(600, 7);
  const r = 0.098;
  const whole = shellGroups(m, shells, r);
  assert.ok(new Set(whole).size > 50 && new Set(whole).size < 500, `${new Set(whole).size} groups`);
  const boxes = shells.map((s) => shellBox(m, s));
  const pairs = nearPairs(boxes, r);
  for (const workers of [1, 3, 8]) {
    // The chunks dealt out in turn, each worker with a forest of its own.
    const forests = Array.from({ length: workers }, () => shells.map((_, i) => i));
    const found: number[] = [];
    const size = 40;
    for (let k = 0; 2 * k * size < pairs.length; k++) found.push(...joinPairs(m, shells, boxes, r, pairs.slice(2 * k * size, 2 * (k + 1) * size), forests[k % workers]));
    assert.deepEqual(groupsOf(shells.map((_, i) => i), found), whole, `${workers} workers`);
  }
});

test("the buried share of the triangles, found in ranges, is the share buriedFaces finds", () => {
  const { m, shells } = scatter(300, 11);
  const whole = buriedFaces(m, shells, 0.098);
  assert.ok(whole.some((v) => v > 0) && whole.some((v) => v === 0));
  const range = buriedRange(m, shells, 0.098)!;
  const parts = new Float32Array(whole.length);
  for (let from = 0; from < whole.length; from += 500) {
    const out = new Float32Array(Math.min(whole.length, from + 500) - from);
    range(from, from + out.length, out);
    parts.set(out, from);
  }
  assert.deepEqual(parts, whole);
  // A single shell can have nothing buried.
  assert.equal(buriedRange(m, shells.slice(0, 1), 0.098), null);
});

/** Helpers that run in place, as a worker would: each message copied, then answered in turn. `log` gets the kind of each message. */
function inPlace(log: string[]): () => HelperWorker {
  return () => {
    const run = modelHelper();
    const w: HelperWorker = {
      onmessage: null,
      onerror: null,
      postMessage(msg: any, transfer?: any) {
        const copy = structuredClone(msg, { transfer: Array.isArray(transfer) ? transfer : (transfer?.transfer ?? []) });
        log.push(copy.kind);
        setTimeout(() => {
          const r = run(copy);
          if (r) w.onmessage?.({ data: structuredClone(r.reply, { transfer: r.transfer }) } as MessageEvent);
        });
      },
      terminate() {},
    };
    return w;
  };
}

/** The pieces of the job made without help and with three helpers sharing each mesh: the two must be the same. */
async function sameWithHelp(job: ModelJob, need?: (parts: string[]) => Promise<[string, Mesh][]>): Promise<{ kinds: Map<string, number>; made: Awaited<ReturnType<typeof makePieces>> }> {
  await lightenReady;
  const alone = await makePieces(structuredClone(job), undefined, need);
  const log: string[] = [];
  const help = modelPool(3, 0, inPlace(log));
  const helped = await makePieces(structuredClone(job), undefined, need, help);
  help.close();
  assert.deepStrictEqual(helped, alone);
  const kinds = new Map<string, number>();
  for (const k of log) kinds.set(k, (kinds.get(k) ?? 0) + 1);
  return { kinds, made: alone };
}

const item = (id: string, part: string, pos: V3, top?: string, kind: ModelItem["kind"] = "made", quat: [number, number, number, number] = [0, 0, 0, 1]): ModelItem => ({ id, part, name: `${part}:${id}`, pos, quat, kind, ...(top ? { top } : {}) });

test("the pieces come out the same with helpers: lighter parts and outlines, thickened plates, a screw that joins, loose parts", async () => {
  const meshes = new Map<string, Mesh>([
    ["plate", box([0, 0, 0], [200, 100, 3])],
    ["block", box([0, 0, 0], [100, 80, 60])],
    ["screw", box([-3, -3, 0], [3, 3, 20])],
    ["ball", ball([0, 0, 0], 20, 24)],
    ["rod", box([-2, -2, 0], [2, 2, 64])],
    ["collar", box([-4, -4, 0], [4, 4, 4])],
  ]);
  const shapes = new Map([...meshes].map(([k, m]) => [k, partShape(m)!]));
  const hulls = new Map([...meshes].map(([k, m]) => [k, convexHull(m.positions)!.positions]));
  const groups = [{ id: "g", name: "G" }, { id: "A", name: "Array" }, ...[0, 1, 2].map((k) => ({ id: `u${k}`, name: `Unit ${k + 1}`, parent: "A" }))];
  const items: ModelItem[] = [
    item("b", "block", [0, 0, 0], "g"),
    item("a", "plate", [0, 0, 60], "g"),
    item("c", "plate", [0, 0, 70], "g"),
    item("s", "screw", [10, 10, 58], "g", "hardware"),
    item("t", "screw", [50, 50, 40], "g", "hardware"),
    item("o", "ball", [120, 40, 30], "g"),
    item("f", "ball", [300, 300, 0], "g"),
  ];
  for (const k of [0, 1, 2]) items.push({ ...item(`r${k}`, "rod", [30 * k, 0, 0], "A"), group: `u${k}` }, { ...item(`k${k}`, "collar", [30 * k, 0, 0], "A"), group: `u${k}` });
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 10, fill: false };
  const plan = planModel(items, shapes, groups, "Rig", set, BED, (part) => hulls.get(part) ?? null);
  assert.ok(plan.thick.size > 0, "the plates are thickened");
  assert.deepEqual(plan.pieces.find((p) => p.name === "Array")!.outlines.map((o) => o.name), ["Unit 1", "Unit 2", "Unit 3"]);
  const outlined = new Set(plan.pieces.flatMap((p) => p.outlines.flatMap((o) => o.items.map((i) => i.part))));
  const job: ModelJob = {
    pieces: plan.pieces,
    scale: plan.scale,
    wall: plan.wall,
    thick: [...plan.thick],
    meshes: [...meshes].filter(([k]) => k !== "screw"),
    hulls: [...outlined].map((part): [string, Float32Array] => [part, Float32Array.from(hulls.get(part)!)]),
    room: bedRoom(BED, set),
    angle: 30,
    fill: 0,
  };
  const need = async (ids: string[]) => ids.map((id): [string, Mesh] => [id, meshes.get(id)!]);
  const { kinds, made } = await sameWithHelp(job, need);
  assert.equal(made.joined, 1);
  // The ball far from the rest is 4 mm across at the model, shorter than LOOSE_SIZE: the ball is left out. Two of the
  // outlines float free of the largest.
  assert.equal(made.dropped, 1);
  assert.deepEqual(made.made.map((m) => [m.name, m.loose]), [["G", false], ["Array", false], ["Array, loose: Unit 1", true], ["Array, loose: Unit 3", true]]);
  // The helpers made the lighter meshes and the three outlines, and shared the tests of each piece.
  assert.equal(kinds.get("outline"), 3);
  assert.equal(kinds.get("part"), 4, "the block, the plate, the ball and the screw");
  assert.ok(kinds.get("pairs")! > 0 && kinds.get("buried")! > 0);
});

test("the pieces come out the same with helpers: many cubes in groups that print loose, and a piece cut into sections", async () => {
  const cube = box([0, 0, 0], [12, 12, 12]);
  const shapes = new Map([["cube", partShape(cube)!]]);
  // Four layers, each of twenty rows of twenty cubes: the cubes of a row stand side by side where the row is even and
  // 2 mm apart where odd, and each cube stands on the cube below.
  const items: ModelItem[] = [];
  for (let k = 0; k < 4; k++) for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) items.push(item(`c${k}-${i}-${j}`, "cube", [j * (i % 2 ? 14 : 12), i * 12.5, 12 * k], "g"));
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 2, fill: false };
  const plan = planModel(items, shapes, [{ id: "g", name: "G" }], "Rig", set, BED);
  const job: ModelJob = { pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [], meshes: [["cube", cube]], hulls: [], room: bedRoom(BED, set), angle: 30, fill: 0 };
  const { kinds, made } = await sameWithHelp(job);
  // The ten even rows are solids 0.25 mm apart at the model, wider than FUSE_GAP: one row is the piece, the other rows and
  // the 200 columns of cubes of the odd rows print loose.
  assert.equal(made.made.length, 1 + 9 + 200);
  assert.ok(kinds.get("pairs")! > 10, `${kinds.get("pairs")} chunks of pairs`);
  assert.ok(kinds.get("buried")! > 3, `${kinds.get("buried")} ranges of triangles`);
  // A bar 400 mm long with a block on its end, at full size: longer than the bed, so cut in two.
  const bar = box([0, 0, 0], [400, 80, 60]);
  const block = box([0, 0, 0], [100, 80, 60]);
  const one: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 1 };
  const long = planModel([item("r", "bar", [0, 0, 0], "g"), item("b", "block", [300, 0, 60], "g")], new Map([["bar", partShape(bar)!], ["block", partShape(block)!]]), [{ id: "g", name: "G" }], "Rig", one, BED);
  const cut = await sameWithHelp({ pieces: long.pieces, scale: long.scale, wall: long.wall, thick: [...long.thick], meshes: [["bar", bar], ["block", block]], hulls: [], room: bedRoom(BED, one), angle: 30, fill: one.gap });
  assert.deepEqual(cut.made.cut, { pieces: 1, sections: 2 });
});

test("a helper that fails leaves the work to the model worker, with the same pieces", async () => {
  const cube = box([0, 0, 0], [12, 12, 12]);
  const items = [item("a", "cube", [0, 0, 0], "g"), item("b", "cube", [12, 0, 0], "g"), item("c", "cube", [40, 0, 0], "g")];
  const set: ModelSettings = { ...MODEL_DEFAULTS, pieces: "groups", fit: false, ratio: 2, fill: false };
  const plan = planModel(items, new Map([["cube", partShape(cube)!]]), [{ id: "g", name: "G" }], "Rig", set, BED);
  const job: ModelJob = { pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [], meshes: [["cube", cube]], hulls: [], room: bedRoom(BED, set), angle: 30, fill: 0 };
  await lightenReady;
  const alone = await makePieces(structuredClone(job));
  const broken = modelPool(2, 0, () => {
    const w: HelperWorker = {
      onmessage: null,
      onerror: null,
      postMessage() {
        setTimeout(() => w.onerror?.({ message: "no helper", preventDefault() {} } as ErrorEvent));
      },
      terminate() {},
    };
    return w;
  });
  assert.deepStrictEqual(await makePieces(structuredClone(job), undefined, undefined, broken), alone);
  assert.deepEqual(alone.made.map((m) => m.name), ["G", "G, loose: cube:c"]);
});
