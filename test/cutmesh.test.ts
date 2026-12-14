// A piece cut by a plane: both halves closed again, the volume kept; a ring cut across leaves a cap with a hole; and a
// piece too large for the bed cut into slabs that fit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cutPlan, cutShells, cutToFit } from "../src/cutmesh.ts";
import type { ShellMesh } from "../src/scaledmodel.ts";
import type { V3 } from "../src/model.ts";

const close = (a: number, e: number, tol: number, label = "") => assert.ok(Math.abs(a - e) <= tol, `${label} expected ${e}, got ${a}`);

function volume(m: { positions: ArrayLike<number>; indices: ArrayLike<number> }, start = 0, count = m.indices.length): number {
  const p = m.positions;
  let v = 0;
  for (let t = start; t < start + count; t += 3) {
    const [a, b, c] = [3 * m.indices[t], 3 * m.indices[t + 1], 3 * m.indices[t + 2]];
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

/** Each edge of each shell used twice, once each way; with `pinched`, as many times each way. */
function closed(m: ShellMesh, pinched = false): boolean {
  for (const s of m.shells) {
    const seen = new Map<string, number>();
    for (let t = s.start; t < s.start + s.count; t += 3)
      for (let k = 0; k < 3; k++) {
        const key = `${m.indices[t + k]},${m.indices[t + ((k + 1) % 3)]}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    for (const [key, c] of seen) {
      const [a, b] = key.split(",");
      if ((!pinched && c !== 1) || seen.get(`${b},${a}`) !== c) return false;
    }
  }
  return true;
}

/** Welded boxes, one shell each. */
function boxes(list: [V3, V3][]): ShellMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: ShellMesh["shells"] = [];
  for (const [k, [lo, hi]] of list.entries()) {
    const base = positions.length / 3;
    for (let i = 0; i < 8; i++) positions.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
    const start = indices.length;
    for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) indices.push(base + a, base + b, base + c, base + a, base + c, base + d);
    shells.push({ start, count: indices.length - start, name: `box ${k}` });
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), shells };
}

/** A welded torus about Z: radius R to the middle of the tube, tube radius r. */
function torus(R: number, r: number, nu: number, nv: number): ShellMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < nu; i++)
    for (let j = 0; j < nv; j++) {
      const a = (2 * Math.PI * i) / nu, b = (2 * Math.PI * j) / nv;
      positions.push((R + r * Math.cos(b)) * Math.cos(a), (R + r * Math.cos(b)) * Math.sin(a), r * Math.sin(b));
    }
  const at = (i: number, j: number) => (i % nu) * nv + (j % nv);
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices), shells: [{ start: 0, count: indices.length, name: "ring" }] };
}

test("two boxes cut across: each half closed, the volume of each box shared at the plane", () => {
  const m = boxes([[[0, 0, 0], [10, 4, 2]], [[2, 1, 2], [4, 3, 8]], [[20, 0, 0], [22, 2, 2]]]);
  const { below, above } = cutShells(m, [1, 0, 0], 3);
  assert.ok(closed(below) && closed(above));
  assert.deepEqual(below.shells.map((s) => s.name), ["box 0", "box 1"]);
  assert.deepEqual(above.shells.map((s) => s.name), ["box 0", "box 1", "box 2"]);
  close(volume(below), 3 * 4 * 2 + 1 * 2 * 6, 1e-4, "below");
  close(volume(above), 7 * 4 * 2 + 1 * 2 * 6 + 2 * 2 * 2, 1e-4, "above");
});

test("a ring cut through the middle of its tube: each cap is an annulus, and the halves hold half the volume each", () => {
  const m = torus(10, 3, 48, 24);
  const whole = volume(m);
  // The tube's mesh meets the plane z = 0 at its corners: the plane moves by a hair and still halves the ring.
  const { below, above } = cutShells(m, [0, 0, 1], 0);
  assert.ok(closed(below) && closed(above));
  close(volume(below), whole / 2, 1e-3 * whole, "below");
  close(volume(above), whole / 2, 1e-3 * whole, "above");
  // The cap lies on the plane with a hole in the middle: nothing of the half below reaches inside radius 7.
  let inner = Infinity;
  for (let i = 0; i < below.positions.length; i += 3) inner = Math.min(inner, Math.hypot(below.positions[i], below.positions[i + 1]));
  assert.ok(inner > 6.9, `inner radius ${inner}`);
});

test("a piece too long for the bed is cut into the fewest equal slabs that fit", () => {
  const room: V3 = [240, 240, 240];
  assert.equal(cutPlan([200, 100, 50], room), null);
  assert.deepEqual(cutPlan([500, 100, 50], room), { axis: 0, n: 3 });
  // Turned on the bed, a box 300 long fits along the diagonal of no plate: cut in two.
  assert.deepEqual(cutPlan([300, 200, 50], room), { axis: 0, n: 2 });
  const m = boxes([[[0, 0, 0], [500, 100, 50]]]);
  const slabs = cutToFit(m, room);
  assert.equal(slabs.length, 3);
  for (const s of slabs) {
    assert.ok(closed(s));
    close(volume(s), (500 / 3) * 100 * 50, 1, "slab");
  }
  // Too large across two axes: cut along one, then the slabs along the other.
  const square = cutToFit(boxes([[[0, 0, 0], [500, 500, 100]]]), room);
  assert.equal(square.length, 9);
  // A plane that would pass within 1 µm of a vertex moves by 2.5 µm, and the volume of a slab changes with the plane.
  for (const s of square) {
    assert.ok(closed(s));
    close(volume(s), (500 / 3) * (500 / 3) * 100, 300, "square");
  }
  close(square.reduce((a, s) => a + volume(s), 0), 500 * 500 * 100, 1, "squares");
});

test("a shell of two boxes that meet along an edge, cut across the edge: each half closed, with the volume of both boxes", () => {
  // One shell, welded: the two boxes share the corners of the edge x = y = 10, where four triangles meet.
  const two = boxes([[[0, 0, 0], [10, 10, 10]], [[10, 10, 0], [20, 20, 10]]]);
  const at = new Map<string, number>();
  const positions: number[] = [];
  const map = Array.from({ length: two.positions.length / 3 }, (_, i) => {
    const key = `${two.positions[3 * i]},${two.positions[3 * i + 1]},${two.positions[3 * i + 2]}`;
    if (!at.has(key)) {
      at.set(key, positions.length / 3);
      positions.push(two.positions[3 * i], two.positions[3 * i + 1], two.positions[3 * i + 2]);
    }
    return at.get(key)!;
  });
  const m: ShellMesh = { positions: Float32Array.from(positions), indices: two.indices.map((i) => map[i]), shells: [{ start: 0, count: two.indices.length, name: "pair" }] };
  const { below, above } = cutShells(m, [0, 0, 1], 4);
  assert.ok(closed(below, true) && closed(above, true));
  close(volume(below), 2 * 10 * 10 * 4, 1e-3, "below");
  close(volume(above), 2 * 10 * 10 * 6, 1e-3, "above");
});
