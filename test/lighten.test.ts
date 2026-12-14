// A lighter mesh for a scaled model: fewer triangles, the surface within the distance asked, and a closed mesh stays closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lighten, lightenReady } from "../src/lighten.ts";
import type { Mesh } from "../src/printcheck.ts";

/** A welded sphere of radius r: nu x nv quads between the poles. */
function sphere(r: number, nu: number, nv: number): Mesh {
  const p: number[] = [0, 0, r];
  const ix: number[] = [];
  for (let j = 1; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const th = (Math.PI * j) / nv, ph = (2 * Math.PI * i) / nu;
      p.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th));
    }
  p.push(0, 0, -r);
  const at = (j: number, i: number) => 1 + (j - 1) * nu + (i % nu);
  for (let i = 0; i < nu; i++) ix.push(0, at(1, i), at(1, i + 1));
  for (let j = 1; j < nv - 1; j++) for (let i = 0; i < nu; i++) ix.push(at(j, i), at(j + 1, i), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j, i + 1));
  const last = p.length / 3 - 1;
  for (let i = 0; i < nu; i++) ix.push(last, at(nv - 1, i + 1), at(nv - 1, i));
  return { positions: Float32Array.from(p), indices: Uint32Array.from(ix) };
}

/** Each edge used twice, once each way. */
function closed(m: Mesh): boolean {
  const seen = new Map<number, number>();
  const n = m.positions.length / 3;
  for (let t = 0; t < m.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const key = m.indices[t + k] * n + m.indices[t + ((k + 1) % 3)];
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
  for (const [key, c] of seen) if (c !== 1 || seen.get((key % n) * n + Math.floor(key / n)) !== 1) return false;
  return true;
}

test("a fine sphere loses most of its triangles, stays closed, and moves less than the tolerance", async () => {
  await lightenReady;
  const m = sphere(10, 200, 100);
  const l = lighten(m, 0.05);
  assert.ok(l.indices.length < m.indices.length / 10, `${l.indices.length / 3} triangles of ${m.indices.length / 3}`);
  assert.ok(closed(l));
  // The vertices stay on the sphere. The middles of the triangles lie inside it by no more than the tolerance and the
  // depth of the first mesh, 10 (1 - cos(pi / 200)) = 0.0012 mm.
  for (let k = 0; k < l.positions.length; k += 3) assert.ok(Math.abs(Math.hypot(l.positions[k], l.positions[k + 1], l.positions[k + 2]) - 10) < 0.05);
  for (let t = 0; t < l.indices.length; t += 3) {
    const c = [0, 1, 2].map((a) => (l.positions[3 * l.indices[t] + a] + l.positions[3 * l.indices[t + 1] + a] + l.positions[3 * l.indices[t + 2] + a]) / 3);
    assert.ok(10 - Math.hypot(c[0], c[1], c[2]) < 0.05 + 0.0013);
  }
  // Only the vertices in use remain.
  assert.equal(new Set(l.indices).size, l.positions.length / 3);
});

test("a large sphere, where the simplifier by itself strays 20 times the tolerance near the poles, stays within the tolerance", async () => {
  await lightenReady;
  // Radius 100: the first mesh lies 100 (1 - cos(pi / 200)) = 0.0123 mm inside the sphere between its corners.
  const m = sphere(100, 200, 100);
  const l = lighten(m, 0.05);
  assert.ok(l.indices.length < m.indices.length, `${l.indices.length / 3} triangles of ${m.indices.length / 3}`);
  assert.ok(closed(l));
  for (let t = 0; t < l.indices.length; t += 3) {
    const c = [0, 1, 2].map((a) => (l.positions[3 * l.indices[t] + a] + l.positions[3 * l.indices[t + 1] + a] + l.positions[3 * l.indices[t + 2] + a]) / 3);
    assert.ok(100 - Math.hypot(c[0], c[1], c[2]) < 0.05 + 0.0124);
  }
});

test("a mesh already light, or a tolerance of zero, gives the same mesh back", async () => {
  await lightenReady;
  const coarse = sphere(10, 8, 4);
  assert.equal(lighten(coarse, 0.05), coarse);
  const fine = sphere(10, 40, 20);
  assert.equal(lighten(fine, 0), fine);
});

/** A welded box w x w x t, each face divided n x n. */
function plate(w: number, t: number, n: number): Mesh {
  const p: number[] = [];
  const ix: number[] = [];
  const at = new Map<string, number>();
  const v = (x: number, y: number, z: number) => {
    const k = `${x},${y},${z}`;
    let i = at.get(k);
    if (i === undefined) {
      i = p.length / 3;
      at.set(k, i);
      p.push(x, y, z);
    }
    return i;
  };
  const face = (o: number[], u: number[], s: number[]) => {
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const q = (a: number, b: number) => v(o[0] + (u[0] * a + s[0] * b) / n, o[1] + (u[1] * a + s[1] * b) / n, o[2] + (u[2] * a + s[2] * b) / n);
        const a = q(i, j), b = q(i + 1, j), c = q(i + 1, j + 1), d = q(i, j + 1);
        ix.push(a, b, c, a, c, d);
      }
  };
  face([0, 0, 0], [0, w, 0], [w, 0, 0]);
  face([0, 0, t], [w, 0, 0], [0, w, 0]);
  face([0, 0, 0], [w, 0, 0], [0, 0, t]);
  face([0, w, 0], [0, 0, t], [w, 0, 0]);
  face([0, 0, 0], [0, 0, t], [0, w, 0]);
  face([w, 0, 0], [0, w, 0], [0, 0, t]);
  return { positions: Float32Array.from(p), indices: Uint32Array.from(ix) };
}

test("a plate thinner than twice the tolerance keeps its mesh; a thicker one comes down to a box, closed", async () => {
  await lightenReady;
  // At a tolerance of 0.5 mm the simplifier folds a plate 0.2 mm thick flat, with edges left open.
  const thin = plate(20, 0.2, 30);
  assert.equal(lighten(thin, 0.5), thin);
  const thick = plate(20, 2, 30);
  const l = lighten(thick, 0.5);
  assert.equal(l.indices.length / 3, 12);
  assert.ok(closed(l));
});
