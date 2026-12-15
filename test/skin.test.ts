// The skin of a piece of a scaled model (skin.ts): which parts are seen from outside, which hidden parts are kept to
// hold the seen parts together, and the pieces made with the hidden parts left out. Also the scale bar (scalebar.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { keepHidden, seenShells, SKIN_VIEWS } from "../src/skin.ts";
import { scaleBar, scaleBarMesh } from "../src/scalebar.ts";
import { bedRoom, MODEL_DEFAULTS, partShape, planModel } from "../src/scaledmodel.ts";
import type { ModelItem, ModelSettings } from "../src/scaledmodel.ts";
import { makePieces } from "../src/modelpieces.ts";
import type { ModelJob } from "../src/modelpieces.ts";
import { modelPool } from "../src/modelpool.ts";
import type { HelperWorker } from "../src/modelpool.ts";
import { modelHelper } from "../src/modelhelper.ts";
import type { Shell } from "../src/touch.ts";
import type { Mesh } from "../src/printcheck.ts";
import type { V3 } from "../src/model.ts";

const BED: [number, number, number] = [256, 256, 250];
const close = (a: number, e: number, tol: number, label = "") => assert.ok(Math.abs(a - e) <= tol, `${label} expected ${e}, got ${a}`);

/** A box from `lo` to `hi`, its triangles facing out. */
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

/** Meshes as the shells of one mesh, in order. */
function shellsOf(list: Mesh[]): { m: Mesh; shells: Shell[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: Shell[] = [];
  for (const b of list) {
    const base = positions.length / 3;
    shells.push({ start: indices.length, count: b.indices.length });
    positions.push(...b.positions);
    indices.push(...Array.from(b.indices, (i) => i + base));
  }
  return { m: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, shells };
}

/** The six walls of a closed box from 0 to `size` along each axis, `t` thick, each wall a box. */
function walls(size: number, t: number): Mesh[] {
  const s = size;
  return [box([0, 0, 0], [s, s, t]), box([0, 0, s - t], [s, s, s]), box([0, 0, t], [t, s, s - t]), box([s - t, 0, t], [s, s, s - t]), box([t, 0, t], [s - t, t, s - t]), box([t, s - t, t], [s - t, s, s - t])];
}

test("the views of a piece: 64 directions of unit length, the 26 of a cube among them", () => {
  assert.equal(SKIN_VIEWS.length, 64);
  for (const d of SKIN_VIEWS) close(Math.hypot(...d), 1, 1e-12, "length");
  for (const d of [[1, 0, 0], [0, -1, 0], [0, 0, 1]]) assert.ok(SKIN_VIEWS.some((v) => Math.abs(v[0] - d[0]) + Math.abs(v[1] - d[1]) + Math.abs(v[2] - d[2]) < 1e-12));
});

test("a block inside a closed box of six walls is hidden; the walls are seen; a block in a box with a window is seen", () => {
  const closed = shellsOf([...walls(40, 2), box([10, 10, 2], [30, 30, 20])]);
  const seen = seenShells(closed.m, closed.shells);
  assert.deepEqual([...seen].map((x) => x > 0), [true, true, true, true, true, true, false]);
  // The top wall as two bars 8 mm apart: through the gap the block shows.
  const open = shellsOf([...walls(40, 2).slice(0, 1), box([0, 0, 38], [16, 40, 40]), box([24, 0, 38], [40, 40, 40]), ...walls(40, 2).slice(2), box([10, 10, 2], [30, 30, 20])]);
  assert.equal(seenShells(open.m, open.shells)[7] > 0, true);
  // A shell whose triangles face in is seen all the same.
  const inward = box([10, 10, 50], [30, 30, 60]);
  const flipped: Mesh = { positions: inward.positions, indices: Uint32Array.from(inward.indices, (_, k) => inward.indices[k - (k % 3) + [0, 2, 1][k % 3]]) };
  const both = shellsOf([...walls(40, 2), flipped]);
  assert.equal(seenShells(both.m, both.shells)[6] > 0, true);
});

test("a crack between blocks narrower than about two pixels does not show the blocks behind it; a wider gap does", () => {
  // A cube of 4 x 4 x 4 blocks of 10 mm: the 8 in the middle are hidden behind the 56 outside.
  const cubes = (gap: number) => {
    const list: Mesh[] = [];
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) {
      const lo: V3 = [x * (10 + gap), y * (10 + gap), z * (10 + gap)];
      list.push(box(lo, [lo[0] + 10, lo[1] + 10, lo[2] + 10]));
    }
    const { m, shells } = shellsOf(list);
    return [...seenShells(m, shells)].filter((x) => x > 0).length;
  };
  assert.equal(cubes(0), 56);
  assert.equal(cubes(0.25), 56);
  assert.equal(cubes(1.5), 64);
});

test("the hidden parts kept are those on the path of least volume between seen solids; the others go", () => {
  // Shells: 0 and 1 are seen and apart; 2 (small) and 3 (large) each touch both; 4 touches 0 alone; 5 touches nothing seen.
  const hidden = Uint8Array.from([0, 0, 1, 1, 1, 1]);
  const group = Int32Array.from([0, 1, -1, -1, -1, -1]);
  const pairs = [2, 0, 2, 1, 3, 0, 3, 1, 4, 0];
  const weight = [100, 50, 5, 500, 1, 1];
  const { keep, solids } = keepHidden(hidden, group, pairs, weight);
  assert.deepEqual([...keep], [0, 0, 1, 0, 0, 0]);
  assert.deepEqual([...solids], [0, 0, 0, -1, -1, -1]);
  // A chain of two light shells costs less than one heavy shell.
  const chain = keepHidden(Uint8Array.from([0, 0, 1, 1, 1]), Int32Array.from([0, 1, -1, -1, -1]), [2, 0, 2, 3, 3, 1, 4, 0, 4, 1], [10, 10, 3, 3, 100]);
  assert.deepEqual([...chain.keep], [0, 0, 1, 1, 0]);
  // Three seen solids, the middle one joined to each of the others.
  const three = keepHidden(Uint8Array.from([0, 0, 0, 1, 1]), Int32Array.from([0, 1, 2, -1, -1]), [3, 0, 3, 1, 4, 1, 4, 2], [10, 10, 10, 1, 1]);
  assert.deepEqual([...three.keep], [0, 0, 0, 1, 1]);
  assert.deepEqual([...three.solids], [0, 0, 0, 0, 0]);
  // Seen solids that no hidden shell joins stay apart.
  const apart = keepHidden(Uint8Array.from([0, 0, 1]), Int32Array.from([0, 1, -1]), [2, 0], [1, 1, 1]);
  assert.deepEqual([...apart.keep], [0, 0, 0]);
  assert.deepEqual([...apart.solids], [0, 1, -1]);
});

/** A closed box of walls with a block inside, and a lid held 0.2 mm above the box by a pin through the gap. */
function boxed(): { job: Omit<ModelJob, "skin">; set: ModelSettings } {
  const meshes = new Map<string, Mesh>([
    ["bottom", box([0, 0, 0], [40, 40, 2])],
    ["side", box([0, 0, 0], [2, 40, 36])],
    ["end", box([0, 0, 0], [36, 2, 36])],
    ["block", box([0, 0, 0], [20, 20, 18])],
    ["lid", box([0, 0, 0], [40, 40, 2])],
    ["pin", box([0, 0, 0], [4, 4, 2.6])],
  ]);
  const Q: [number, number, number, number] = [0, 0, 0, 1];
  const at = (id: string, part: string, pos: V3): ModelItem => ({ id, part, name: `${part}:${id}`, pos, quat: Q, kind: "made", top: "g" });
  const items = [
    at("a", "bottom", [0, 0, 0]),
    at("b", "bottom", [0, 0, 38]),
    at("c", "side", [0, 0, 2]),
    at("d", "side", [38, 0, 2]),
    at("e", "end", [2, 0, 2]),
    at("f", "end", [2, 38, 2]),
    at("g", "block", [10, 10, 2]),
    // The lid 0.2 mm above the box, held by a pin from inside the top wall up into the lid.
    at("h", "lid", [0, 0, 40.2]),
    at("i", "pin", [18, 18, 39]),
  ];
  const shapes = new Map([...meshes].map(([k, m]) => [k, partShape(m)!]));
  const set: ModelSettings = { ...MODEL_DEFAULTS, fit: false, ratio: 1, thicken: false, fill: false, minSize: 1 };
  const plan = planModel(items, shapes, [{ id: "g", name: "Box" }], "Box", set, BED);
  return { job: { pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [...plan.thick], meshes: [...meshes], hulls: [], room: bedRoom(BED, set), angle: 30, fill: 0 }, set };
}

test("with the skin only, the block inside the box is left out and the pin that holds the lid stays", async () => {
  const { job } = boxed();
  const whole = await makePieces({ ...job, skin: false });
  assert.deepEqual(whole.hidden, { parts: 0, outlines: 0 });
  const skin = await makePieces({ ...job, skin: true });
  // One piece, the lid on it: the pin, hidden in the gap, holds it.
  assert.deepEqual(skin.made.map((m) => [m.name, m.loose]), [["Box", false]]);
  assert.deepEqual(skin.hidden, { parts: 1, outlines: 0 });
  const vol = (m: Mesh) => {
    const p = m.positions;
    let v = 0;
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [3 * m.indices[t], 3 * m.indices[t + 1], 3 * m.indices[t + 2]];
      v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
  };
  close(vol(whole.made[0].mesh) - vol(skin.made[0].mesh), 20 * 20 * 18, 1e-2, "the block left out");
});

test("the skin found by helpers is the skin found at home", async () => {
  const { job } = boxed();
  const home = await makePieces({ ...job, skin: true });
  // Helpers that run in place, sharing every piece.
  const kinds = new Set<string>();
  const pool = modelPool(3, 1, () => {
    const run = modelHelper();
    const w: HelperWorker = {
      onmessage: null,
      onerror: null,
      postMessage(msg: any, transfer?: any) {
        const copy = structuredClone(msg, { transfer: Array.isArray(transfer) ? transfer : (transfer?.transfer ?? []) });
        kinds.add(copy.kind);
        setTimeout(() => {
          const r = run(copy);
          if (r) w.onmessage?.({ data: structuredClone(r.reply, { transfer: r.transfer }) } as MessageEvent);
        });
      },
      terminate() {},
    };
    return w;
  });
  const helped = await makePieces({ ...job, skin: true }, undefined, undefined, pool);
  pool.close();
  assert.ok(kinds.has("seen") && kinds.has("touch"), [...kinds].join(", "));
  assert.deepEqual(helped.hidden, home.hidden);
  assert.deepEqual(Array.from(helped.made[0].mesh.positions), Array.from(home.made[0].mesh.positions));
  assert.deepEqual(Array.from(helped.made[0].mesh.indices), Array.from(home.made[0].mesh.indices));
});

test("the scale bar stands for the longest round length that fits in the share of the bed, and its mesh is closed", () => {
  // At 1:7.5, half of a bed 350 mm wide holds 1312 mm at full size: the bar stands for 1 m, 133 mm long.
  const bar = scaleBar(1 / 7.5, 175, 338, "mm", "1:7.5")!;
  assert.equal(bar.label, "1 m");
  close(bar.length, 1000 / 7.5, 1e-9, "length");
  assert.equal(bar.parts, 5);
  assert.equal(scaleBar(1 / 16, 128, 244, "mm", "1:16")!.label, "2 m");
  assert.equal(scaleBar(1 / 12, 175, 338, "in", "1:12")!.label, "5 ft");
  assert.equal(scaleBar(1 / 7.5, 0.05, 338, "mm", "1:7.5"), null);
  for (const b of [bar, scaleBar(1 / 7.5, 30, 338, "mm", "1:7.5")!]) {
    const { mesh, size } = scaleBarMesh(b, "1:7.5");
    // Each edge of a triangle is met once the other way: every shell is closed.
    const edges = new Map<string, number>();
    const ix = mesh.indices;
    for (let t = 0; t < ix.length; t += 3) for (let k = 0; k < 3; k++) edges.set(`${ix[t + k]},${ix[t + ((k + 1) % 3)]}`, (edges.get(`${ix[t + k]},${ix[t + ((k + 1) % 3)]}`) ?? 0) + 1);
    for (const [key, n] of edges) {
      const [a, c] = key.split(",");
      assert.equal(n, 1, key);
      assert.equal(edges.get(`${c},${a}`), 1, `${key} reversed`);
    }
    // On the bed, its corner at the origin.
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.positions.length; i += 3) for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], mesh.positions[i + k]);
      hi[k] = Math.max(hi[k], mesh.positions[i + k]);
    }
    for (let k = 0; k < 3; k++) {
      close(lo[k], 0, 1e-4, `corner ${k}`);
      close(hi[k], size[k], 1e-4, `size ${k}`);
    }
    assert.ok(size[0] > b.length);
  }
});
