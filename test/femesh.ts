// Meshes for the tests of the analysis: a box of quadratic tetrahedra, and two meshes joined into one model of two parts.
import type { FEMesh } from "../src/fe.ts";

/**
 * A structured mesh of quadratic tetrahedra on the box [0, L] × [0, W] × [0, H]: each cell is cut into Kuhn's six
 * tetrahedra. Boundary triangles carry the side they lie on: 1 x = 0, 2 x = L, 3 y = 0, 4 y = W, 5 z = 0, 6 z = H.
 */
export function boxMesh(L: number, W: number, H: number, nx: number, ny: number, nz: number): FEMesh {
  const pts: number[] = [];
  const id = (i: number, j: number, k: number) => (k * (ny + 1) + j) * (nx + 1) + i;
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) pts.push((i * L) / nx, (j * W) / ny, (k * H) / nz);
  const P = (n: number) => [pts[n * 3], pts[n * 3 + 1], pts[n * 3 + 2]];
  const corners: number[][] = [];
  const paths = [[1, 2, 4], [1, 4, 2], [2, 1, 4], [2, 4, 1], [4, 1, 2], [4, 2, 1]];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        for (const path of paths) {
          let b = 0;
          const vs = [0];
          for (const s of path) vs.push((b |= s));
          const v = vs.map((m) => id(i + (m & 1), j + ((m >> 1) & 1), k + ((m >> 2) & 1)));
          const [a, p1, p2, p3] = v.map(P);
          const u = [p1, p2, p3].map((q) => q.map((x, t) => x - a[t]));
          const det = u[0][0] * (u[1][1] * u[2][2] - u[1][2] * u[2][1]) - u[0][1] * (u[1][0] * u[2][2] - u[1][2] * u[2][0]) + u[0][2] * (u[1][0] * u[2][1] - u[1][1] * u[2][0]);
          if (det < 0) [v[1], v[2]] = [v[2], v[1]];
          corners.push(v);
        }
  const mids = new Map<string, number>();
  const mid = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    let m = mids.get(key);
    if (m === undefined) {
      m = pts.length / 3;
      for (let t = 0; t < 3; t++) pts.push((pts[a * 3 + t] + pts[b * 3 + t]) / 2);
      mids.set(key, m);
    }
    return m;
  };
  const E = [[0, 1], [1, 2], [0, 2], [0, 3], [2, 3], [1, 3]];
  const tets: number[] = [];
  for (const v of corners) tets.push(...v, ...E.map(([a, b]) => mid(v[a], v[b])));
  const faces = new Map<string, { tri: number[]; count: number }>();
  for (const v of corners)
    for (const f of [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]]) {
      const tri = f.map((x) => v[x]);
      const key = [...tri].sort((a, b) => a - b).join(",");
      const o = faces.get(key);
      if (o) o.count++;
      else faces.set(key, { tri, count: 1 });
    }
  const tris: number[] = [];
  const surf: number[] = [];
  const on = (q: number[][], c: number, x: number) => q.every((p) => Math.abs(p[c] - x) < 1e-9);
  for (const { tri, count } of faces.values()) {
    if (count !== 1) continue;
    const q = tri.map(P);
    const s = on(q, 0, 0) ? 1 : on(q, 0, L) ? 2 : on(q, 1, 0) ? 3 : on(q, 1, W) ? 4 : on(q, 2, 0) ? 5 : 6;
    tris.push(...tri, mid(tri[0], tri[1]), mid(tri[1], tri[2]), mid(tri[2], tri[0]));
    surf.push(s);
  }
  return { nodes: Float64Array.from(pts), tets: Int32Array.from(tets), tris: Int32Array.from(tris), triSurface: Int32Array.from(surf) };
}

/**
 * Two meshes as one model of two parts (mesh.part 0 and 1), the second moved by `shift`. The surfaces of the second
 * are numbered from 11 (side s becomes 10 + s).
 */
export function twoParts(a: FEMesh, b: FEMesh, shift: [number, number, number]): FEMesh {
  const na = a.nodes.length / 3;
  const nodes = new Float64Array(a.nodes.length + b.nodes.length);
  nodes.set(a.nodes);
  for (let i = 0; i < b.nodes.length; i++) nodes[a.nodes.length + i] = b.nodes[i] + shift[i % 3];
  const tets = Int32Array.from([...a.tets, ...Array.from(b.tets, (v) => v + na)]);
  const tris = Int32Array.from([...a.tris, ...Array.from(b.tris, (v) => v + na)]);
  const triSurface = Int32Array.from([...a.triSurface, ...Array.from(b.triSurface, (s) => s + 10)]);
  const part = new Int32Array(tets.length / 10);
  part.fill(1, a.tets.length / 10);
  return { nodes, tets, tris, triSurface, part };
}
