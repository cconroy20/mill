// Shells that touch: within a distance, crossing, or one inside another; and the connected groups of shells.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buriedFaces, closestPlaces, insideShell, shellGroups, shellsTouch, trianglesNear } from "../src/touch.ts";
import type { Shell } from "../src/touch.ts";
import type { Mesh } from "../src/printcheck.ts";

type V = [number, number, number];
/** Boxes, each a closed shell of 12 triangles facing out, in one mesh. */
function boxes(list: [V, V][]): { m: Mesh; shells: Shell[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const shells: Shell[] = [];
  for (const [lo, hi] of list) {
    const base = positions.length / 3;
    for (let i = 0; i < 8; i++) positions.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
    const start = indices.length;
    for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) indices.push(base + a, base + b, base + c, base + a, base + c, base + d);
    shells.push({ start, count: indices.length - start });
  }
  return { m: { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, shells };
}

test("two triangles are near where a corner, an edge or a crossing comes within the distance", () => {
  const t: [V, V, V] = [[0, 0, 0], [10, 0, 0], [0, 10, 0]];
  assert.ok(trianglesNear(t, [[2, 2, 0.05], [3, 2, 5], [2, 3, 5]], 0.1), "a corner just above the face");
  assert.ok(!trianglesNear(t, [[2, 2, 0.2], [3, 2, 5], [2, 3, 5]], 0.1), "a corner too far above");
  assert.ok(trianglesNear(t, [[2, 2, -1], [3, 2, 1], [2, 5, 1]], 0.01), "crossing through the face");
  // Edges that pass each other 0.05 apart, with each corner far from the other triangle.
  assert.ok(trianglesNear([[0, 0, 0], [10, 0, 0], [5, -5, 0]], [[5, -3, 0.05], [5, 3, 0.05], [5, 0, 5]], 0.1), "edge past edge");
});

test("boxes touch face to face, across a small gap, edge over edge, or one inside the other", () => {
  const { m, shells } = boxes([
    [[0, 0, 0], [10, 10, 10]],
    [[10, 2, 2], [20, 8, 8]], // face to face with the first
    [[20.05, 0, 0], [30, 10, 10]], // 0.05 from the second
    [[40, 0, 0], [50, 1, 1]], // a bar along X
    [[44, -5, 1.05], [45, 5, 2.05]], // a bar along Y that passes 0.05 above it
    [[2, 2, 2], [3, 3, 3]], // inside the first, touching nothing
    [[100, 0, 0], [101, 1, 1]], // far away
  ]);
  assert.ok(shellsTouch(m, shells[0], shells[1], 0.1));
  assert.ok(shellsTouch(m, shells[1], shells[2], 0.1));
  assert.ok(!shellsTouch(m, shells[1], shells[2], 0.01));
  assert.ok(shellsTouch(m, shells[3], shells[4], 0.1));
  assert.ok(!shellsTouch(m, shells[0], shells[5], 0.1));
  assert.ok(insideShell(m, shells[0], [2.5, 2.5, 2.5]));
  assert.ok(!insideShell(m, shells[0], [12, 5, 5]));
  assert.deepEqual(shellGroups(m, shells, 0.1), [0, 0, 0, 1, 1, 0, 2]);
  assert.deepEqual(shellGroups(m, shells, 0.01), [0, 0, 1, 2, 3, 0, 4]);
  // The slack of each shell adds to the reach of a pair: 0.02 + 0.01 falls short of the 0.05 between the second and third
  // boxes and 0.02 + 0.03 bridges it; a large slack on one far shell joins no others.
  const slack = (s2: number) => [0, 0.02, s2, 0, 0, 0, 0];
  assert.deepEqual(shellGroups(m, shells, 0.01, slack(0.01)), [0, 0, 1, 2, 3, 0, 4]);
  assert.deepEqual(shellGroups(m, shells, 0.01, slack(0.03)), [0, 0, 0, 1, 2, 0, 3]);
  assert.deepEqual(shellGroups(m, shells, 0.01, [0, 0, 0, 0, 0, 0, 0.04]), [0, 0, 1, 2, 3, 0, 4]);
});

test("the faces of a shell inside another, or against another across a crack, are buried", () => {
  const { m, shells } = boxes([
    [[0, 0, 0], [20, 10, 1]], // a plate
    [[5, 2, 1], [15, 8, 7]], // a block standing on the plate
    [[6, 3, 0.2], [7, 4, 0.8]], // a pin inside the plate
    [[20.05, 0, 0], [30, 10, 1]], // a plate 0.05 past the end of the first
    [[0, 20, 0], [10, 30, 10]], // apart from the rest
  ]);
  /** The buried area of the faces of a shell, by face: bottom, top, front, back, left, right. */
  const buried = (s: number, flags: Float32Array) => {
    const out: number[] = [];
    for (let f = 0; f < 6; f++) {
      let a = 0;
      for (let k = 0; k < 2; k++) {
        const t = shells[s].start / 3 + 2 * f + k;
        const [i, j, l] = [0, 1, 2].map((c) => 3 * m.indices[3 * t + c]);
        const p = m.positions;
        const u = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]];
        const w = [p[l] - p[i], p[l + 1] - p[i + 1], p[l + 2] - p[i + 2]];
        a += (flags[t] * Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])) / 2;
      }
      out.push(Number(a.toFixed(2)));
    }
    return out;
  };
  const b = buriedFaces(m, shells, 0.098);
  // The top of the plate lies under the block over 10 x 6 mm, sampled at 64 points in each of its two triangles.
  const plate = buried(0, b);
  assert.ok(Math.abs(plate[1] - 60) < 6, `top of the plate ${plate[1]}`);
  // The right end of the plate faces the second plate across 0.05 mm.
  assert.deepEqual([plate[0], plate[2], plate[3], plate[4], plate[5]], [0, 0, 0, 0, 10]);
  // The bottom of the block rests on the plate; its other faces stand free.
  assert.deepEqual(buried(1, b), [60, 0, 0, 0, 0, 0]);
  assert.deepEqual(buried(2, b), [1, 1, 0.6, 0.6, 0.6, 0.6]);
  assert.deepEqual(buried(3, b), [0, 0, 0, 0, 10, 0]);
  assert.deepEqual(buried(3, buriedFaces(m, shells, 0.01)), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(buried(4, b), [0, 0, 0, 0, 0, 0]);
});

test("the closest places of one set of shells to another: corner to face, across the middle of a large face, and none past the reach", () => {
  const { m, shells } = boxes([
    [[0, 0, 0], [100, 100, 2]], // a plate of two large triangles a side
    [[40, 40, 12], [44, 44, 16]], // a cube 10 above the middle of the plate
    [[0, 0, 40], [4, 4, 44]], // a cube 38 above a corner of the plate
    [[200, 0, 0], [204, 4, 4]], // a cube far from the rest
  ]);
  // The cube above the middle: its lower face, at points 1 mm apart, lies 10 above the plate. Within 0.5 of the closest
  // come points low on its sides too.
  assert.ok(closestPlaces(m, [shells[1]], [shells[0], shells[2], shells[3]], 30, 0.5).some((q) => q.d > 10.1));
  const mid = closestPlaces(m, [shells[1]], [shells[0], shells[2], shells[3]], 30, 0);
  assert.ok(mid.length >= 4, `${mid.length} places`);
  for (const q of mid) {
    assert.ok(Math.abs(q.d - 10) < 1e-6, `distance ${q.d}`);
    assert.equal(q.shell, 0);
    assert.ok(Math.abs(q.b[2] - 2) < 1e-6 && Math.abs(q.a[2] - 12) < 1e-6);
  }
  // From the plate, the cube above its middle is the nearest of the three, found from points inside the large faces.
  const plate = closestPlaces(m, [shells[0]], [shells[1], shells[2], shells[3]], 50, 0);
  assert.ok(plate.length > 0 && Math.abs(plate[0].d - 10) < 1e-6 && plate[0].shell === 0, JSON.stringify(plate[0]));
  // The cube above the corner is 38 away: none within a reach of 30, found within 40.
  assert.equal(closestPlaces(m, [shells[2]], [shells[0], shells[3]], 30, 1).length, 0);
  const corner = closestPlaces(m, [shells[2]], [shells[0], shells[3]], 40, 0);
  assert.ok(Math.abs(corner[0].d - 38) < 1e-6 && corner[0].shell === 0);
  // The places come closest first.
  for (let k = 1; k < mid.length; k++) assert.ok(mid[k].d >= mid[k - 1].d);
});
