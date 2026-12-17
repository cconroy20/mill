// Steady heat conduction in one part, on the quadratic tetrahedra of fe.ts: the temperature at each node, given faces
// held at a temperature, heat put into faces and faces cooled by the air. The temperature field can then load the
// elastic study (fe.ts) through the thermal strain.
//
// Units: millimeters, watts and degrees Celsius (a temperature difference is in kelvin). The conductivity k is entered
// in W/(m·K) and the film coefficient h in W/(m²·K); the assembly works in W/(mm·K) and W/(mm²·K). The conduction
// matrix ∫ k ∇N_a·∇N_b dV uses the 4-point rule (exact for straight-sided elements); the film term ∫ h N_a N_b dA uses
// a 6-point rule on the triangles, exact to degree 4. Heat put into faces is spread evenly over their area.
import type { V3 } from "./model.ts";
import { conjugateGradient, multigrid } from "./fesolve.ts";
import type { CSR } from "./fesolve.ts";
import { QUAD, TET_W, findNeighbor, gradients, nodePattern, surfaceNodes, triPoint, triShape } from "./fe.ts";
import type { FEMesh } from "./fe.ts";

export interface HeatSetup {
  /** Thermal conductivity, W/(m·K). */
  conductivity: number;
  /** Surfaces held at a temperature, °C. */
  fixed: { surfaces: number[]; T: number }[];
  /** Heat put into surfaces, W, spread evenly over their area. */
  heat: { surfaces: number[]; power: number }[];
  /** Surfaces cooled by air at temperature T (°C) with the film coefficient h, W/(m²·K). */
  cooled: { surfaces: number[]; h: number; T: number }[];
  /** Groups of surfaces whose mean temperature is reported. */
  probes: number[][];
  /** The relative residual at which the solution stops. */
  tol?: number;
}

export interface HeatResult {
  unknowns: number;
  iterations: number;
  residual: number;
  /** Milliseconds for the assembly, the multigrid and the solution. */
  times: { assemble: number; setup: number; solve: number };
  min: { value: number; at: V3 };
  max: { value: number; at: V3 };
  /** The heat put in, W. */
  heatIn: number;
  /** The heat that leaves through each group of faces held at a temperature, W (negative where heat enters). */
  heatOutFixed: number[];
  /** The heat that each group of cooled faces gives to the air, W. */
  heatOutCooled: number[];
  /** The area-weighted mean temperature of each probed group of faces, °C. */
  probes: number[];
}

/** The 6-point rule on the reference triangle (Dunavant), exact to degree 4: u, v and the weight (summing to 1/2). */
const TRI6_RULE: [number, number, number][] = (() => {
  const a = 0.445948490915965, wa = 0.223381589678011 / 2;
  const b = 0.091576213509771, wb = 0.109951743655322 / 2;
  return [
    [a, a, wa],
    [1 - 2 * a, a, wa],
    [a, 1 - 2 * a, wa],
    [b, b, wb],
    [1 - 2 * b, b, wb],
    [b, 1 - 2 * b, wb],
  ];
})();
const TRI6 = TRI6_RULE.map(([u, v, w]) => {
  const N = new Float64Array(6);
  const dN = new Float64Array(12);
  triShape(u, v, N, dN);
  return { N, dN, w };
});

/** The area element (|∂x/∂u × ∂x/∂v| times the weight) of boundary triangle t at a point of the 6-point rule. */
function tri6Area(nodes: Float64Array, tris: Int32Array, t: number, q: number): number {
  const { dN, w } = TRI6[q];
  let xu = 0, yu = 0, zu = 0, xv = 0, yv = 0, zv = 0;
  for (let n = 0; n < 6; n++) {
    const v = tris[t * 6 + n] * 3;
    xu += nodes[v] * dN[n * 2]; yu += nodes[v + 1] * dN[n * 2]; zu += nodes[v + 2] * dN[n * 2];
    xv += nodes[v] * dN[n * 2 + 1]; yv += nodes[v + 1] * dN[n * 2 + 1]; zv += nodes[v + 2] * dN[n * 2 + 1];
  }
  return Math.hypot(yu * zv - zu * yv, zu * xv - xu * zv, xu * yv - yu * xv) * w;
}

/** Solve for the temperature at each node of the mesh (°C). */
export function solveHeat(mesh: FEMesh, setup: HeatSetup, onStep?: (what: string, k?: number, rel?: number) => void): HeatResult & { T: Float64Array } {
  const t0 = performance.now();
  const { nodes, tets, tris, triSurface } = mesh;
  const nn = nodes.length / 3;
  const ne = tets.length / 10;
  const nt = triSurface.length;
  const k = setup.conductivity / 1000; // W/(mm·K)
  if (!(k > 0)) throw new Error("the thermal conductivity must be positive");
  if (!setup.fixed.length && !setup.cooled.length) throw new Error("the heat has no way out: hold a face at a temperature or cool a face");

  // The nodes held at a temperature: each takes the temperature of the first group that names it.
  const T = new Float64Array(nn);
  const group = new Int32Array(nn).fill(-1);
  setup.fixed.forEach((f, g) => {
    for (const i of surfaceNodes(mesh, new Set(f.surfaces))) {
      if (group[i] >= 0) continue;
      group[i] = g;
      T[i] = f.T;
    }
  });
  const free = new Int32Array(nn).fill(-1);
  let n = 0;
  for (let i = 0; i < nn; i++) if (group[i] < 0) free[i] = n++;
  if (!n) throw new Error("all nodes are held at a temperature");

  onStep?.("assemble");
  // The matrix over the free nodes, and the share of each held node's temperature moved to the right side. The rows
  // of the held nodes are kept apart (fixedRow) to give the heat through the faces at a temperature.
  const { nbPtr, nb } = nodePattern(tets, nn, free, n);
  const val = new Float64Array(nb.length);
  const rhs = new Float64Array(n);
  const fixedRow = new Float64Array(nn); // (K T − f) at the held nodes, built as the terms come in
  const add = (a: number, b: number, kab: number) => {
    const fa = free[a];
    const fb = free[b];
    if (fa >= 0) {
      if (fb >= 0) val[nbPtr[fa] + findNeighbor(nbPtr, nb, fa, fb)] += kab;
      else rhs[fa] -= kab * T[b];
    }
  };
  const Ke = new Float64Array(100);
  const G = new Float64Array(30);
  for (let e = 0; e < ne; e++) {
    Ke.fill(0);
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, G);
      if (!(det > 0)) throw new Error("the mesh has an inverted element: try a finer mesh");
      const w = det * TET_W * k;
      for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) Ke[a * 10 + b] += w * (G[a * 3] * G[b * 3] + G[a * 3 + 1] * G[b * 3 + 1] + G[a * 3 + 2] * G[b * 3 + 2]);
    }
    for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) add(tets[e * 10 + a], tets[e * 10 + b], Ke[a * 10 + b]);
  }

  // Heat put into faces.
  let heatIn = 0;
  const source = new Float64Array(nn); // the heat at each node from the faces and the air, for the balance at held nodes
  const areaOf = (set: Set<number>) => {
    let area = 0;
    for (let t = 0; t < nt; t++) if (set.has(triSurface[t])) for (let q = 0; q < 3; q++) area += triPoint(nodes, tris, t, q).area;
    return area;
  };
  for (const h of setup.heat) {
    const set = new Set(h.surfaces);
    const area = areaOf(set);
    if (!(area > 0)) throw new Error("a heated face is not in the mesh");
    heatIn += h.power;
    const flux = h.power / area;
    for (let t = 0; t < nt; t++) {
      if (!set.has(triSurface[t])) continue;
      for (let q = 0; q < 3; q++) {
        const { area: dA, N } = triPoint(nodes, tris, t, q);
        for (let a = 0; a < 6; a++) source[tris[t * 6 + a]] += N[a] * dA * flux;
      }
    }
  }
  // Faces cooled by the air: h ∫ N_a N_b dA on the left, h T_air ∫ N_a dA on the right.
  const film: { tri: number; h: number; T: number }[] = [];
  for (const c of setup.cooled) {
    const set = new Set(c.surfaces);
    const h = c.h / 1e6; // W/(mm²·K)
    for (let t = 0; t < nt; t++) if (set.has(triSurface[t])) film.push({ tri: t, h, T: c.T });
  }
  const He = new Float64Array(36);
  for (const { tri: t, h, T: air } of film) {
    He.fill(0);
    for (let q = 0; q < 6; q++) {
      const dA = tri6Area(nodes, tris, t, q) * h;
      const N = TRI6[q].N;
      for (let a = 0; a < 6; a++) {
        source[tris[t * 6 + a]] += N[a] * dA * air;
        for (let b = 0; b < 6; b++) He[a * 6 + b] += N[a] * N[b] * dA;
      }
    }
    for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) add(tris[t * 6 + a], tris[t * 6 + b], He[a * 6 + b]);
  }
  for (let i = 0; i < nn; i++) if (free[i] >= 0) rhs[free[i]] += source[i];
  const A: CSR = { n, m: n, ptr: nbPtr, col: nb, val };
  const t1 = performance.now();

  onStep?.("prepare");
  const start = new Int32Array(n + 1);
  for (let i = 0; i <= n; i++) start[i] = i;
  const mg = multigrid(A, start, new Float64Array(n).fill(1), 1);
  const tSetup = performance.now();
  onStep?.("solve");
  const sol = conjugateGradient(A, rhs, (r, z) => mg.apply(r, z), setup.tol ?? 1e-10, 2000, (it, rel) => onStep?.("solve", it, rel));
  for (let i = 0; i < nn; i++) if (free[i] >= 0) T[i] = sol.x[free[i]];
  const t2 = performance.now();

  // The heat through the held faces: at each held node, the heat put in there less the conduction and film terms
  // (K T), which is the heat the face must take away. Positive means the face takes heat out of the part.
  for (let e = 0; e < ne; e++) {
    let held = false;
    for (let a = 0; a < 10; a++) if (group[tets[e * 10 + a]] >= 0) held = true;
    if (!held) continue;
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, G);
      const w = det * TET_W * k;
      let gx = 0, gy = 0, gz = 0;
      for (let b = 0; b < 10; b++) {
        const tb = T[tets[e * 10 + b]];
        gx += G[b * 3] * tb;
        gy += G[b * 3 + 1] * tb;
        gz += G[b * 3 + 2] * tb;
      }
      for (let a = 0; a < 10; a++) {
        const v = tets[e * 10 + a];
        if (group[v] >= 0) fixedRow[v] += w * (G[a * 3] * gx + G[a * 3 + 1] * gy + G[a * 3 + 2] * gz);
      }
    }
  }
  const heatOutCooled = setup.cooled.map(() => 0);
  let filmAt = 0;
  setup.cooled.forEach((c, g) => {
    const set = new Set(c.surfaces);
    for (let t = 0; t < nt; t++) {
      if (!set.has(triSurface[t])) continue;
      const { h, T: air } = film[filmAt++];
      for (let q = 0; q < 6; q++) {
        const dA = tri6Area(nodes, tris, t, q) * h;
        const N = TRI6[q].N;
        let tq = 0;
        for (let a = 0; a < 6; a++) tq += N[a] * T[tris[t * 6 + a]];
        heatOutCooled[g] += (tq - air) * dA;
        for (let a = 0; a < 6; a++) {
          const v = tris[t * 6 + a];
          if (group[v] >= 0) fixedRow[v] += N[a] * dA * tq;
        }
      }
    }
  });
  const heatOutFixed = setup.fixed.map(() => 0);
  for (let i = 0; i < nn; i++) if (group[i] >= 0) heatOutFixed[group[i]] += source[i] - fixedRow[i];

  let lo = 0, hi = 0;
  for (let i = 1; i < nn; i++) {
    if (T[i] < T[lo]) lo = i;
    if (T[i] > T[hi]) hi = i;
  }
  const at = (i: number): V3 => [nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]];
  const probes = setup.probes.map((surfaces) => {
    const set = new Set(surfaces);
    let sum = 0, area = 0;
    for (let t = 0; t < nt; t++) {
      if (!set.has(triSurface[t])) continue;
      for (let q = 0; q < 6; q++) {
        const dA = tri6Area(nodes, tris, t, q);
        let tq = 0;
        for (let a = 0; a < 6; a++) tq += TRI6[q].N[a] * T[tris[t * 6 + a]];
        sum += tq * dA;
        area += dA;
      }
    }
    if (!(area > 0)) throw new Error("a probed face is not in the mesh");
    return sum / area;
  });
  return {
    T,
    unknowns: n,
    iterations: sol.iterations,
    residual: sol.residual,
    times: { assemble: t1 - t0, setup: tSetup - t1, solve: t2 - tSetup },
    min: { value: T[lo], at: at(lo) },
    max: { value: T[hi], at: at(hi) },
    heatIn,
    heatOutFixed,
    heatOutCooled,
    probes,
  };
}
