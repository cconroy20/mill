// Inertia of a solid from its triangle mesh. The native kernel has no inertia call, so both kernels take the same
// path: the solid is meshed finely and the second moments of the enclosed volume are summed over the triangles with
// the divergence theorem (each triangle and the origin make a tetrahedron, and the second moments of a tetrahedron are
// exact). The sum is exact for the mesh; the mesh differs from the solid by the chord tolerance of the tessellation,
// so curved surfaces carry an error of that order (test/massprops.test.ts measures it against closed forms).

import type { V3 } from "./model.ts";

/** Second moments of the volume about the center of mass, per unit density: xx, yy, zz, xy, xz, yz of the inertia tensor (mm^5). */
export type Tensor6 = [number, number, number, number, number, number];

export interface Inertia {
  /** Inertia tensor about the center of mass for a density of one: Ixx, Iyy, Izz, Ixy, Ixz, Iyz with the products as the negative integrals (mm^5). */
  tensor: Tensor6;
  /** Volume of the mesh (mm^3). */
  volume: number;
  /** Center of mass of the mesh (mm). */
  center: V3;
}

/** Inertia tensor about the center of mass for a density of one, from a closed triangle mesh. `place` moves each vertex first. */
export function meshInertia(positions: ArrayLike<number>, indices: ArrayLike<number>, place?: (p: V3) => V3): Inertia | null {
  const n = positions.length / 3;
  if (n < 4 || indices.length < 12) return null;
  const P = new Float64Array(positions.length);
  for (let i = 0; i < n; i++) {
    let p: V3 = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    if (place) p = place(p);
    P[3 * i] = p[0];
    P[3 * i + 1] = p[1];
    P[3 * i + 2] = p[2];
  }
  // Work about the mean of the vertices, which keeps the sums small for a part far from the origin.
  const o: V3 = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) o[k] += P[3 * i + k] / n;
  let vol = 0;
  const m1: V3 = [0, 0, 0]; // first moments
  const c = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz second moments
  for (let t = 0; t < indices.length; t += 3) {
    const a = [0, 0, 0], b = [0, 0, 0], d = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      a[k] = P[3 * indices[t] + k] - o[k];
      b[k] = P[3 * indices[t + 1] + k] - o[k];
      d[k] = P[3 * indices[t + 2] + k] - o[k];
    }
    const v = (a[0] * (b[1] * d[2] - b[2] * d[1]) - a[1] * (b[0] * d[2] - b[2] * d[0]) + a[2] * (b[0] * d[1] - b[1] * d[0])) / 6;
    vol += v;
    for (let k = 0; k < 3; k++) m1[k] += (v / 4) * (a[k] + b[k] + d[k]);
    const s = [a[0] + b[0] + d[0], a[1] + b[1] + d[1], a[2] + b[2] + d[2]];
    const q = (i: number, j: number) => (v / 20) * (a[i] * a[j] + b[i] * b[j] + d[i] * d[j] + s[i] * s[j]);
    c[0] += q(0, 0);
    c[1] += q(1, 1);
    c[2] += q(2, 2);
    c[3] += q(0, 1);
    c[4] += q(0, 2);
    c[5] += q(1, 2);
  }
  if (!(Math.abs(vol) > 0)) return null;
  const sign = vol < 0 ? -1 : 1; // an inside-out mesh gives the same answer
  vol *= sign;
  const g = [m1[0] * sign / vol, m1[1] * sign / vol, m1[2] * sign / vol];
  // Move the second moments to the center of mass: C_g = C - V g g^T.
  const cg = [
    sign * c[0] - vol * g[0] * g[0],
    sign * c[1] - vol * g[1] * g[1],
    sign * c[2] - vol * g[2] * g[2],
    sign * c[3] - vol * g[0] * g[1],
    sign * c[4] - vol * g[0] * g[2],
    sign * c[5] - vol * g[1] * g[2],
  ];
  const tr = cg[0] + cg[1] + cg[2];
  return { tensor: [tr - cg[0], tr - cg[1], tr - cg[2], -cg[3], -cg[4], -cg[5]], volume: vol, center: [o[0] + g[0], o[1] + g[1], o[2] + g[2]] };
}

/** Principal moments (ascending) and the unit axis of each, from the symmetric tensor (Jacobi rotations). */
export function principal(t: Tensor6): { moments: V3; axes: [V3, V3, V3] } {
  const A = [
    [t[0], t[3], t[4]],
    [t[3], t[1], t[5]],
    [t[4], t[5], t[2]],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 60; sweep++) {
    const off = Math.abs(A[0][1]) + Math.abs(A[0][2]) + Math.abs(A[1][2]);
    if (off <= 1e-15 * (Math.abs(A[0][0]) + Math.abs(A[1][1]) + Math.abs(A[2][2]))) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (A[p][q] === 0) continue;
      const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
      const tt = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(tt * tt + 1);
      const sn = tt * cs;
      for (let k = 0; k < 3; k++) {
        const akp = A[k][p], akq = A[k][q];
        A[k][p] = cs * akp - sn * akq;
        A[k][q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = A[p][k], aqk = A[q][k];
        A[p][k] = cs * apk - sn * aqk;
        A[q][k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = V[k][p], vkq = V[k][q];
        V[k][p] = cs * vkp - sn * vkq;
        V[k][q] = sn * vkp + cs * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => A[i][i] - A[j][j]);
  const axes = order.map((i) => {
    const v: V3 = [V[0][i], V[1][i], V[2][i]];
    // A sign that does not depend on the sweep: the largest component positive.
    const big = Math.abs(v[0]) >= Math.abs(v[1]) && Math.abs(v[0]) >= Math.abs(v[2]) ? 0 : Math.abs(v[1]) >= Math.abs(v[2]) ? 1 : 2;
    return (v[big] < 0 ? [-v[0], -v[1], -v[2]] : v) as V3;
  }) as [V3, V3, V3];
  return { moments: order.map((i) => A[i][i]) as V3, axes };
}

/** Parallel-axis shift: the tensor of a body (mass m, tensor about its own center) about a point at offset d from that center. */
export function shiftTensor(t: Tensor6, m: number, d: V3): Tensor6 {
  const d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  return [t[0] + m * (d2 - d[0] * d[0]), t[1] + m * (d2 - d[1] * d[1]), t[2] + m * (d2 - d[2] * d[2]), t[3] - m * d[0] * d[1], t[4] - m * d[0] * d[2], t[5] - m * d[1] * d[2]];
}

/** Tensor turned by the rotation matrix R (rows): R T R^T. */
export function turnTensor(t: Tensor6, R: number[][]): Tensor6 {
  const T = [[t[0], t[3], t[4]], [t[3], t[1], t[5]], [t[4], t[5], t[2]]];
  const RT = R.map((r) => [0, 1, 2].map((j) => r[0] * T[0][j] + r[1] * T[1][j] + r[2] * T[2][j]));
  const out = (i: number, j: number) => RT[i][0] * R[j][0] + RT[i][1] * R[j][1] + RT[i][2] * R[j][2];
  return [out(0, 0), out(1, 1), out(2, 2), out(0, 1), out(0, 2), out(1, 2)];
}

/** The tensor in the units shown: mass unit and length unit. `rho` is g/cm^3 and the tensor is in mm^5 for a density of one. */
export function scaledTensor(t: Tensor6, rho: number, unit: "mm" | "in"): { values: Tensor6; unit: string } {
  const kgPerMm3 = rho * 1e-6;
  if (unit === "mm") return { values: t.map((x) => x * kgPerMm3) as Tensor6, unit: "kg·mm²" };
  const f = (kgPerMm3 * 2.2046226218) / 645.16;
  return { values: t.map((x) => x * f) as Tensor6, unit: "lb·in²" };
}

/** The tensor and the principal moments with their axes as two small HTML tables, for a tensor already in `unit`. */
export function inertiaTables(values: Tensor6, unit: string): string {
  const p = principal(values);
  const f = (x: number) => x.toPrecision(4);
  const [xx, yy, zz, xy, xz, yz] = values;
  const rows = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]].map((q) => `<tr>${q.map((x) => `<td>${f(x)}</td>`).join("")}</tr>`).join("");
  const axes = p.moments.map((m, i) => `<tr><td>${f(m)}</td><td>${p.axes[i].map((x) => x.toFixed(3)).join(", ")}</td></tr>`).join("");
  return `<div>Tensor about the center of mass, ${unit}</div><table class="inertia">${rows}</table><div>Principal moments, ${unit}, and axes</div><table class="inertia">${axes}</table>`;
}
