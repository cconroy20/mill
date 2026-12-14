// The convex hull of points: a closed mesh facing out that holds the points, checked on a cube and on a sphere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convexHull } from "../src/hull.ts";
import type { Hull } from "../src/hull.ts";

function volume(h: Hull): number {
  const p = h.positions;
  let v = 0;
  for (let t = 0; t < h.indices.length; t += 3) {
    const [a, b, c] = [3 * h.indices[t], 3 * h.indices[t + 1], 3 * h.indices[t + 2]];
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return v;
}

/** Each edge of a closed mesh is used twice, once in each direction. */
function closed(h: Hull): boolean {
  const seen = new Map<string, number>();
  for (let t = 0; t < h.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const key = `${h.indices[t + k]},${h.indices[t + ((k + 1) % 3)]}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  for (const [key, count] of seen) {
    const [u, v] = key.split(",");
    if (count !== 1 || seen.get(`${v},${u}`) !== 1) return false;
  }
  return true;
}

/** True if no point lies outside a face of the hull by more than `tol`. */
function holds(h: Hull, pts: number[], tol: number): boolean {
  const p = h.positions;
  for (let t = 0; t < h.indices.length; t += 3) {
    const [a, b, c] = [3 * h.indices[t], 3 * h.indices[t + 1], 3 * h.indices[t + 2]];
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(n[0], n[1], n[2]);
    if (!(l > 0)) continue;
    for (let i = 0; i < pts.length; i += 3) {
      const d = (n[0] * (pts[i] - p[a]) + n[1] * (pts[i + 1] - p[a + 1]) + n[2] * (pts[i + 2] - p[a + 2])) / l;
      if (d > tol) return false;
    }
  }
  return true;
}

test("the hull of a cube's corners and points inside it is the cube", () => {
  const pts: number[] = [];
  for (let i = 0; i < 8; i++) pts.push(i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0);
  for (let i = 0; i < 200; i++) pts.push(1 + ((i * 37) % 8), 1 + ((i * 53) % 8), 1 + ((i * 71) % 8));
  // Points on the faces and edges of the cube add no corners.
  pts.push(5, 5, 0, 10, 5, 5, 0, 0, 5, 5, 10, 10);
  const h = convexHull(pts)!;
  assert.equal(h.positions.length / 3, 8);
  assert.ok(closed(h));
  assert.ok(Math.abs(volume(h) - 1000) < 1e-6, `volume ${volume(h)}`);
  assert.ok(holds(h, pts, 1e-6));
});

test("the hull of points on a sphere holds the points and approaches the volume of the sphere", () => {
  const pts: number[] = [];
  // A Fibonacci lattice of 3000 points on a sphere of radius 50, moved off the origin.
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const z = 1 - (2 * i + 1) / N;
    const r = Math.sqrt(1 - z * z);
    const t = i * Math.PI * (3 - Math.sqrt(5));
    pts.push(1000 + 50 * r * Math.cos(t), -200 + 50 * r * Math.sin(t), 30 + 50 * z);
  }
  const h = convexHull(pts)!;
  assert.equal(h.positions.length / 3, N);
  assert.ok(closed(h));
  const v = volume(h);
  const sphere = (4 / 3) * Math.PI * 50 ** 3;
  assert.ok(v < sphere && v > 0.995 * sphere, `volume ${v} of ${sphere}`);
  assert.ok(holds(h, pts, 1e-4));
});

test("points that span no solid have no hull", () => {
  assert.equal(convexHull([0, 0, 0, 1, 0, 0, 0, 1, 0]), null);
  assert.equal(convexHull([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0.5, 0.5, 0]), null);
  assert.equal(convexHull([0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]), null);
});
