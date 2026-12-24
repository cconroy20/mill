// Where the parts of an assembly model touch (fekernel.ts): the boundary nodes of one meshed part that lie on a face of
// another meshed part, each tied to the point of the 6-node boundary triangle it lies on (felinks.ts); and the boundary
// nodes that lie on a triangulated surface (the surface of a part that is not meshed: a rigid body, a spring). Pure
// module: the meshes and triangles come in as arrays.
import type { FEMesh } from "./fe.ts";
import { triShape } from "./fe.ts";
import type { Tie } from "./felinks.ts";
import type { V3 } from "./model.ts";

/** The part of each node, from the tetrahedra (−1 for a node of no tetrahedron). */
export function nodeParts(mesh: FEMesh): Int32Array {
  const out = new Int32Array(mesh.nodes.length / 3).fill(-1);
  const ne = mesh.tets.length / 10;
  for (let e = 0; e < ne; e++) for (let a = 0; a < 10; a++) out[mesh.tets[e * 10 + a]] = mesh.part ? mesh.part[e] : 0;
  return out;
}

/** The boundary triangles of each part, and the nodes on them. */
export function boundaryOf(mesh: FEMesh, nodePart: Int32Array, parts: number): { tris: number[][]; nodes: number[][] } {
  const tris: number[][] = Array.from({ length: parts }, () => []);
  const nodes: number[][] = Array.from({ length: parts }, () => []);
  const seen = new Uint8Array(nodePart.length);
  const nt = mesh.triSurface.length;
  for (let t = 0; t < nt; t++) {
    const p = nodePart[mesh.tris[t * 6]];
    if (p < 0) continue;
    tris[p].push(t);
    for (let k = 0; k < 6; k++) {
      const v = mesh.tris[t * 6 + k];
      if (!seen[v]) {
        seen[v] = 1;
        nodes[p].push(v);
      }
    }
  }
  return { tris, nodes };
}

/** A box: lowest and highest corner. */
export type Box = [V3, V3];

export function boxOfPoints(pts: ArrayLike<number>, idx?: ArrayLike<number>): Box {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  const n = idx ? idx.length : pts.length / 3;
  for (let k = 0; k < n; k++) {
    const i = idx ? idx[k] : k;
    for (let c = 0; c < 3; c++) {
      const x = pts[i * 3 + c];
      if (x < lo[c]) lo[c] = x;
      if (x > hi[c]) hi[c] = x;
    }
  }
  return [lo, hi];
}

export const boxesMeet = (a: Box, b: Box, gap: number) => [0, 1, 2].every((c) => a[0][c] <= b[1][c] + gap && b[0][c] <= a[1][c] + gap);

/** A grid of cells over triangles: each triangle listed in each cell its box (grown by `pad`) meets. */
class TriangleGrid {
  private cells = new Map<string, number[]>();
  private cell: number;
  constructor(cell: number, boxes: Box[], pad: number) {
    this.cell = cell;
    boxes.forEach(([lo, hi], t) => {
      const a = lo.map((x) => Math.floor((x - pad) / cell));
      const b = hi.map((x) => Math.floor((x + pad) / cell));
      for (let i = a[0]; i <= b[0]; i++)
        for (let j = a[1]; j <= b[1]; j++)
          for (let k = a[2]; k <= b[2]; k++) {
            const key = `${i},${j},${k}`;
            let list = this.cells.get(key);
            if (!list) this.cells.set(key, (list = []));
            list.push(t);
          }
    });
  }
  near(p: ArrayLike<number>): number[] {
    return this.cells.get(`${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)},${Math.floor(p[2] / this.cell)}`) ?? [];
  }
}

/** The point of the triangle abc closest to p, as barycentric weights of b and c (Ericson 5.1.5). */
function closestBary(p: V3, a: V3, b: V3, c: V3): [number, number] {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [0, 0];
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return [d1 / (d1 - d3), 0];
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return [0, d2 / (d2 - d6)];
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [1 - w, w];
  }
  const den = 1 / (va + vb + vc);
  return [vb * den, vc * den];
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The four flat triangles of a 6-node triangle, by its local nodes, with the (u, v) of each local node. */
const SUB = [
  [0, 3, 5],
  [3, 1, 4],
  [5, 4, 2],
  [3, 4, 5],
];
const UV: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [0.5, 0],
  [0.5, 0.5],
  [0, 0.5],
];

/**
 * The point of the curved 6-node triangle t closest to p: its (u, v), the shape values there and the distance. Starts
 * from the closest point of the four flat triangles and refines by Gauss-Newton steps, held inside the triangle.
 */
export function projectOnTri6(nodes: Float64Array, tris: Int32Array, t: number, p: V3): { u: number; v: number; N: Float64Array; d: number } {
  const X = (k: number): V3 => {
    const i = tris[t * 6 + k] * 3;
    return [nodes[i], nodes[i + 1], nodes[i + 2]];
  };
  const P = [0, 1, 2, 3, 4, 5].map(X);
  let best = Infinity, u = 0, v = 0;
  for (const [i, j, k] of SUB) {
    const [wb, wc] = closestBary(p, P[i], P[j], P[k]);
    const wa = 1 - wb - wc;
    const q = [0, 1, 2].map((c) => wa * P[i][c] + wb * P[j][c] + wc * P[k][c]);
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (d < best) {
      best = d;
      u = wa * UV[i][0] + wb * UV[j][0] + wc * UV[k][0];
      v = wa * UV[i][1] + wb * UV[j][1] + wc * UV[k][1];
    }
  }
  const N = new Float64Array(6);
  const dN = new Float64Array(12);
  const at = () => {
    triShape(u, v, N, dN);
    const x: V3 = [0, 0, 0], xu: V3 = [0, 0, 0], xv: V3 = [0, 0, 0];
    for (let k = 0; k < 6; k++)
      for (let c = 0; c < 3; c++) {
        x[c] += N[k] * P[k][c];
        xu[c] += dN[k * 2] * P[k][c];
        xv[c] += dN[k * 2 + 1] * P[k][c];
      }
    return { x, xu, xv };
  };
  for (let it = 0; it < 6; it++) {
    const { x, xu, xv } = at();
    const r = sub(p, x);
    const a = dot(xu, xu), b = dot(xu, xv), c = dot(xv, xv);
    const det = a * c - b * b;
    if (!(Math.abs(det) > 1e-30)) break;
    const gu = dot(xu, r), gv = dot(xv, r);
    let du = (c * gu - b * gv) / det;
    let dv = (a * gv - b * gu) / det;
    // Held inside the triangle.
    let nu = u + du, nv = v + dv;
    if (nu < 0) nu = 0;
    if (nv < 0) nv = 0;
    if (nu + nv > 1) {
      const s = nu + nv;
      nu /= s;
      nv /= s;
    }
    du = nu - u;
    dv = nv - v;
    u = nu;
    v = nv;
    if (Math.abs(du) + Math.abs(dv) < 1e-12) break;
  }
  const { x } = at();
  return { u, v, N: N.slice(), d: Math.hypot(x[0] - p[0], x[1] - p[1], x[2] - p[2]) };
}

/** The nodes of `nodeList` within `gap` of the boundary triangles `triList` of another part, with the closest triangle point. */
function onTriangles(mesh: FEMesh, nodeList: number[], triList: number[], gap: number, cell: number): { node: number; tri: number; N: Float64Array }[] {
  if (!nodeList.length || !triList.length) return [];
  const { nodes, tris } = mesh;
  const boxes = triList.map((t) => boxOfPoints(nodes, tris.subarray(t * 6, t * 6 + 6)));
  const grid = new TriangleGrid(cell, boxes, gap);
  const out: { node: number; tri: number; N: Float64Array }[] = [];
  const p: V3 = [0, 0, 0];
  for (const i of nodeList) {
    p[0] = nodes[i * 3];
    p[1] = nodes[i * 3 + 1];
    p[2] = nodes[i * 3 + 2];
    let best: { tri: number; N: Float64Array; d: number } | null = null;
    for (const k of grid.near(p)) {
      const [lo, hi] = boxes[k];
      if (p[0] < lo[0] - gap || p[0] > hi[0] + gap || p[1] < lo[1] - gap || p[1] > hi[1] + gap || p[2] < lo[2] - gap || p[2] > hi[2] + gap) continue;
      const hit = projectOnTri6(nodes, tris, triList[k], p);
      if (hit.d <= gap && (!best || hit.d < best.d)) best = { tri: triList[k], N: hit.N, d: hit.d };
    }
    if (best) out.push({ node: i, tri: best.tri, N: best.N });
  }
  return out;
}

/**
 * Bond two meshed parts where they touch: the boundary nodes of each part within `gap` of the other's boundary. The
 * side with more such nodes (the finer mesh there) follows the other: each of its nodes is tied to the point of the
 * other part's boundary triangle it lies on. `cell` sizes the search grid (the element size suits).
 */
export function bondParts(mesh: FEMesh, a: { nodes: number[]; tris: number[] }, b: { nodes: number[]; tris: number[] }, gap: number, cell: number): Tie[] {
  const ab = onTriangles(mesh, a.nodes, b.tris, gap, cell);
  const ba = onTriangles(mesh, b.nodes, a.tris, gap, cell);
  const use = ab.length >= ba.length ? ab : ba;
  return use.map(({ node, tri, N }) => ({ node, masters: Array.from(mesh.tris.subarray(tri * 6, tri * 6 + 6)), weights: Array.from(N) }));
}

/**
 * The nodes of `nodeList` within `reach` of a surface given as flat triangles (positions and indices, as a solid's
 * tessellation gives them), with the triangle each is nearest and the distance to that triangle. A first pass: the
 * caller checks the candidates against the exact surface.
 */
export function nearSurface(nodes: Float64Array, nodeList: number[], positions: ArrayLike<number>, indices: ArrayLike<number>, reach: number, cell: number): { node: number; tri: number; d: number }[] {
  const nt = indices.length / 3;
  if (!nt || !nodeList.length) return [];
  const P = (k: number): V3 => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]];
  const boxes: Box[] = [];
  for (let t = 0; t < nt; t++) boxes.push(boxOfPoints(positions, [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]]));
  const grid = new TriangleGrid(cell, boxes, reach);
  const out: { node: number; tri: number; d: number }[] = [];
  for (const i of nodeList) {
    const p: V3 = [nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]];
    let best = reach, bestT = -1;
    for (const t of grid.near(p)) {
      const a = P(indices[t * 3]), b = P(indices[t * 3 + 1]), c = P(indices[t * 3 + 2]);
      const [wb, wc] = closestBary(p, a, b, c);
      const wa = 1 - wb - wc;
      const d = Math.hypot(wa * a[0] + wb * b[0] + wc * c[0] - p[0], wa * a[1] + wb * b[1] + wc * c[1] - p[1], wa * a[2] + wb * b[2] + wc * c[2] - p[2]);
      if (d <= best) {
        best = d;
        bestT = t;
      }
    }
    if (bestT >= 0) out.push({ node: i, tri: bestT, d: best });
  }
  return out;
}

/** The mean of the given nodes. */
export function centerOf(nodes: Float64Array, list: number[]): V3 {
  const c: V3 = [0, 0, 0];
  for (const i of list) for (let k = 0; k < 3; k++) c[k] += nodes[i * 3 + k];
  return c.map((x) => x / (list.length || 1)) as V3;
}

/**
 * A contact patch: the boundary triangles `triList` whose corners are all among the given nodes, their area and
 * their center (area 0 where the nodes lie along a line or at a point: parts that meet at an edge).
 */
export function patchOf(mesh: FEMesh, list: number[], triList: number[]): { c: V3; area: number } {
  const on = new Set(list);
  const c: V3 = [0, 0, 0];
  let area = 0;
  const { nodes, tris } = mesh;
  for (const t of triList) {
    const [a, b, d] = [tris[t * 6], tris[t * 6 + 1], tris[t * 6 + 2]];
    if (!on.has(a) || !on.has(b) || !on.has(d)) continue;
    const u = [0, 1, 2].map((k) => nodes[b * 3 + k] - nodes[a * 3 + k]);
    const v = [0, 1, 2].map((k) => nodes[d * 3 + k] - nodes[a * 3 + k]);
    const A = 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    for (let k = 0; k < 3; k++) c[k] += (A * (nodes[a * 3 + k] + nodes[b * 3 + k] + nodes[d * 3 + k])) / 3;
    area += A;
  }
  return { c: area > 0 ? (c.map((x) => x / area) as V3) : centerOf(nodes, list), area };
}
