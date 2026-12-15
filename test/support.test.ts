// The support a piece of a scaled model needs on the bed, and the flat slabs that need less (support.ts); the side a
// piece is laid on (layPiece); and the pieces cut across into slabs as they are made (makePieces).
import { test } from "node:test";
import assert from "node:assert/strict";
import { slabCuts, supportProfile } from "../src/support.ts";
import { bedRoom, layPiece, MODEL_DEFAULTS, partShape, planModel } from "../src/scaledmodel.ts";
import type { ModelItem, ModelSettings, ShellMesh } from "../src/scaledmodel.ts";
import { makePieces } from "../src/modelpieces.ts";
import { modelPool } from "../src/modelpool.ts";
import type { HelperWorker } from "../src/modelpool.ts";
import { modelHelper } from "../src/modelhelper.ts";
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
function piece(list: Mesh[]): ShellMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: ShellMesh["shells"] = [];
  for (const [k, b] of list.entries()) {
    const base = positions.length / 3;
    shells.push({ start: indices.length, count: b.indices.length, name: `s${k}` });
    positions.push(...b.positions);
    indices.push(...Array.from(b.indices, (i) => i + base));
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), shells };
}

/** A prism across Y from y0 to y1, its section the triangle `tri` in (x, z). */
function prism(tri: [number, number][], y0: number, y1: number): Mesh {
  const positions = [...tri.map(([x, z]) => [x, y0, z]), ...tri.map(([x, z]) => [x, y1, z])].flat();
  const indices = [0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0];
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A mesh with its triangles turned to face in. */
const inward = (m: Mesh): Mesh => ({ positions: m.positions, indices: Uint32Array.from(m.indices, (_, k) => m.indices[k - (k % 3) + [0, 2, 1][k % 3]]) });

/** A base 20 x 20 x 4, a post 4 x 4 x 80 standing at its center, and a cap 10 x 10 x 2 on the post. */
const postWithCap = () => [box([0, 0, 0], [20, 20, 4]), box([8, 8, 4], [12, 12, 84]), box([5, 5, 84], [15, 15, 86])];

/** The six walls of a closed box from 0 to `size` along each axis, `t` thick, each wall a box. */
function walls(size: number, t: number): Mesh[] {
  const s = size;
  return [box([0, 0, 0], [s, s, t]), box([0, 0, s - t], [s, s, s]), box([0, 0, t], [t, s, s - t]), box([s - t, 0, t], [s, s, s - t]), box([t, 0, t], [s - t, t, s - t]), box([t, s - t, t], [s - t, s, s - t])];
}

test("the support under an overhang reaches down to the piece below or the bed; a shell facing in counts the same", () => {
  // Standing on the base: under the cap, from the top of the base up to the cap.
  close(supportProfile(piece(postWithCap()), [0, 0, -1], 30).volume, (100 - 16) * 80, 1e-6, "standing");
  // On its side: under the post from the bed up 8 mm, and under the cap up 5 mm.
  close(supportProfile(piece(postWithCap()), [1, 0, 0], 30).volume, 4 * 80 * 8 + 10 * 2 * 5, 1e-6, "on its side");
  const [base, post, cap] = postWithCap();
  close(supportProfile(piece([base, inward(post), inward(cap)]), [0, 0, -1], 30).volume, (100 - 16) * 80, 1e-6, "facing in");
  // A wedge 10 mm deep across Y, standing on its lowest edge: an underside leaning 60 degrees from the horizontal takes
  // no support; one leaning 20 degrees takes support from the bed up to the underside, where the space is 0.4 mm tall
  // or more (the columns are 0.25 mm wide, so the sum comes within a few percent of the integral).
  const wedge = (deg: number) => prism([[0, 40], [10, 40], [0, 40 - 10 * Math.tan((deg * Math.PI) / 180)]], 0, 10);
  close(supportProfile(piece([wedge(60)]), [0, 0, -1], 30).volume, 0, 1e-6, "steep");
  const t20 = Math.tan((20 * Math.PI) / 180);
  const x0 = 0.4 / t20;
  close(supportProfile(piece([wedge(20)]), [0, 0, -1], 30).volume, (10 * t20 * (100 - x0 * x0)) / 2, 6, "shallow");
  // Upside down, on the cap: under the base, down to the cap or the bed.
  const up = supportProfile(piece(postWithCap()), [0, 0, 1], 30);
  close(up.volume, (400 - 100) * 82 + (100 - 16) * 80, 1e-6, "upside down");
  close(up.height, 86, 1e-6, "height");
});

test("a piece is laid on the side that needs the least volume of support, not the least area", () => {
  // Standing, the cap needs 84 mm² of support 80 mm tall; on its side, the post needs 320 mm² 8 mm tall.
  const laid = layPiece(piece(postWithCap()), bedRoom(BED, MODEL_DEFAULTS), 30);
  assert.equal(Math.abs(laid.down[2]), 0, `down ${laid.down}`);
  close(laid.support, 4 * 80 * 8 + 10 * 2 * 5, 1e-6, "support");
  close(laid.overhang, 4 * 80 + 10 * 2, 1e-6, "area");
  assert.deepEqual(laid.cuts, []);
});

test("a closed box is cut under its lid where the support inside outweighs a joint; legs cut free count as bits", () => {
  // A box 60 mm on a side with walls 2 mm thick: 56³ of support under the lid, cut just under the lid.
  const big = slabCuts(supportProfile(piece(walls(60, 2)), [0, 0, -1], 30));
  assert.equal(big.at.length, 1);
  assert.ok(big.at[0] > 57.9 && big.at[0] < 58, `cut at ${big.at[0]}`);
  assert.equal(big.bits, 2);
  assert.ok(big.volume < 0.1 * 56 * 56, `left ${big.volume}`);
  // A box 40 mm on a side holds 36³ = 46,656 mm³, less than the penalty of one joint: printed whole.
  assert.deepEqual(slabCuts(supportProfile(piece(walls(40, 2)), [0, 0, -1], 30)).at, []);
  // A table, its top 40 x 40 x 4 on four legs 4 x 4 x 30: a cut under the top frees the four legs, five bits in all.
  const table = piece([box([0, 0, 30], [40, 40, 34]), ...[[0, 0], [36, 0], [0, 36], [36, 36]].map(([x, y]) => box([x, y, 0], [x + 4, y + 4, 30]))]);
  const prof = supportProfile(table, [0, 0, -1], 30);
  close(prof.volume, (1600 - 64) * 30, 1e-6, "under the top");
  assert.deepEqual(slabCuts(prof, 12_000).at, [], "four extra bits outweigh the support");
  const cheap = slabCuts(prof, 8_000);
  assert.equal(cheap.at.length, 1);
  assert.equal(cheap.bits, 5);
  // Laid with slabs, the box is cut; laid without, the box prints whole.
  const room = bedRoom(BED, MODEL_DEFAULTS);
  assert.equal(layPiece(piece(walls(60, 2)), room, 30, null, true).cuts.length, 1);
  assert.deepEqual(layPiece(piece(walls(60, 2)), room, 30, null, false).cuts, []);
});

test("a closed box is made as two slabs, the box and its lid, each laid with no support", async () => {
  const meshes = new Map<string, Mesh>([
    ["bottom", box([0, 0, 0], [60, 60, 2])],
    ["side", box([0, 0, 0], [2, 60, 56])],
    ["end", box([0, 0, 0], [56, 2, 56])],
  ]);
  const Q: [number, number, number, number] = [0, 0, 0, 1];
  const at = (id: string, part: string, pos: V3): ModelItem => ({ id, part, name: `${part}:${id}`, pos, quat: Q, kind: "made", top: "g" });
  const items = [at("a", "bottom", [0, 0, 0]), at("b", "bottom", [0, 0, 58]), at("c", "side", [0, 0, 2]), at("d", "side", [58, 0, 2]), at("e", "end", [2, 0, 2]), at("f", "end", [2, 58, 2])];
  const shapes = new Map([...meshes].map(([k, m]) => [k, partShape(m)!]));
  const set: ModelSettings = { ...MODEL_DEFAULTS, fit: false, ratio: 1, thicken: false, fill: false, minSize: 1 };
  const plan = planModel(items, shapes, [{ id: "g", name: "Box" }], "Box", set, BED);
  const job = { pieces: plan.pieces, scale: plan.scale, wall: plan.wall, thick: [...plan.thick], meshes: [...meshes], hulls: [], room: bedRoom(BED, set), angle: 30, fill: 0 };
  const whole = await makePieces({ ...job, slabs: false });
  assert.deepEqual(whole.made.map((m) => m.name), ["Box"]);
  assert.deepEqual(whole.slabbed, { pieces: 0, slabs: 0 });
  const cut = await makePieces({ ...job, slabs: true });
  assert.deepEqual(cut.made.map((m) => m.name), ["Box, slab 1 of 2", "Box, slab 2 of 2"]);
  assert.deepEqual(cut.slabbed, { pieces: 1, slabs: 2 });
  const [low, lid] = cut.made;
  close(low.size[2], 58, 0.1, "the box");
  close(lid.size[2], 2, 0.1, "the lid");
  for (const m of cut.made) assert.ok(supportProfile(m.mesh, [0, 0, -1], 30).volume < 1, `${m.name} needs support`);
  // Helpers that run in place, planning each way down of every piece: the same slabs.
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
  const helped = await makePieces({ ...job, slabs: true }, undefined, undefined, pool);
  pool.close();
  assert.ok(kinds.has("plan"), [...kinds].join(", "));
  assert.deepEqual(helped.made.map((m) => m.name), cut.made.map((m) => m.name));
  for (const [k, m] of helped.made.entries()) assert.deepEqual(Array.from(m.mesh.positions), Array.from(cut.made[k].mesh.positions));
});
