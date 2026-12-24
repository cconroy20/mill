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
import { QUAD, TET_W, gradients, surfaceNodes, triPoint, triShape } from "./fe.ts";
import type { FEMesh } from "./fe.ts";
import { addElement, addNodeForce, blockPattern, blocksOf, expand, nearNull, reduce, slotOf, supportForces } from "./felinks.ts";
import type { Tie } from "./felinks.ts";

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
  /** The most steps of the solution (default 2000). */
  maxSteps?: number;
  /** A model of several parts (mesh.part): the conductivity of each part, W/(m·K), in place of `conductivity`. */
  parts?: { conductivity: number }[];
  /** Nodes of one part bonded to the faces of another (felinks.ts). */
  links?: { ties?: Tie[] };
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
  const kOf = (setup.parts ?? [{ conductivity: setup.conductivity }]).map((p) => p.conductivity / 1000); // W/(mm·K)
  if (!kOf.every((k) => k > 0)) throw new Error("the thermal conductivity must be positive");
  if (!setup.fixed.length && !setup.cooled.length) throw new Error("the heat has no way out: hold a face at a temperature or cool a face");
  const partOf = mesh.part;

  // The nodes held at a temperature: each takes the temperature of the first group that names it.
  const T = new Float64Array(nn);
  const group = new Int32Array(nn).fill(-1);
  const held = new Uint8Array(nn);
  setup.fixed.forEach((f, g) => {
    for (const i of surfaceNodes(mesh, new Set(f.surfaces))) {
      if (group[i] >= 0) continue;
      group[i] = g;
      held[i] = 1;
      T[i] = f.T;
    }
  });
  const red = reduce(nodes, 1, held, { ties: setup.links?.ties });
  const n = red.start[red.blocks];
  if (!n) throw new Error("all nodes are held at a temperature");
  const heldT = (sup: number) => T[sup];

  onStep?.("assemble");
  // The matrix over the unknowns; the share of each held node's temperature moves to the right side.
  const cliquePtr = new Int32Array(ne + 1);
  const cl: number[] = [];
  const buf: number[] = [];
  for (let e = 0; e < ne; e++) {
    buf.length = 0;
    for (let a = 0; a < 10; a++) blocksOf(red, tets[e * 10 + a], buf);
    for (let k = 0; k < buf.length; k++) if (buf.indexOf(buf[k]) === k) cl.push(buf[k]);
    cliquePtr[e + 1] = cl.length;
  }
  const bm = blockPattern(red, cliquePtr, Int32Array.from(cl));
  const { ptr, val } = bm.A;
  const rhs = new Float64Array(n);
  const own = red.own;
  // An element matrix over m nodes: directly where each node is free or held, else through the terms of its nodes.
  const add = (en: ArrayLike<number>, m: number, Ke: Float64Array) => {
    for (let a = 0; a < m; a++) if (own[en[a]] < 0 && red.kind[en[a]] !== 1) return addElement(bm, red, en, m, Ke, rhs, heldT);
    for (let a = 0; a < m; a++) {
      const fa = own[en[a]];
      if (fa < 0) continue;
      for (let b = 0; b < m; b++) {
        const kab = Ke[a * m + b];
        const fb = own[en[b]];
        if (fb >= 0) val[ptr[red.start[fa]] + bm.colOff[slotOf(bm, fa, fb)]] += kab;
        else rhs[red.start[fa]] -= kab * T[en[b]];
      }
    }
  };
  const Ke = new Float64Array(100);
  const G = new Float64Array(30);
  for (let e = 0; e < ne; e++) {
    const k = kOf[partOf ? partOf[e] : 0];
    Ke.fill(0);
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, G);
      if (!(det > 0)) throw new Error("the mesh has an inverted element: try a finer mesh");
      const w = det * TET_W * k;
      for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) Ke[a * 10 + b] += w * (G[a * 3] * G[b * 3] + G[a * 3 + 1] * G[b * 3 + 1] + G[a * 3 + 2] * G[b * 3 + 2]);
    }
    add(tets.subarray(e * 10, e * 10 + 10), 10, Ke);
  }

  // Heat put into faces.
  let heatIn = 0;
  const source = new Float64Array(nn); // the heat at each node from the faces and the air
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
    add(tris.subarray(t * 6, t * 6 + 6), 6, He);
  }
  const f1 = new Float64Array(1);
  for (let i = 0; i < nn; i++) {
    if (!source[i]) continue;
    f1[0] = source[i];
    addNodeForce(red, i, f1, rhs);
  }
  const A: CSR = bm.A;
  const t1 = performance.now();

  onStep?.("prepare");
  const nul = nearNull(red, nodes, []);
  const mg = multigrid(A, red.start, nul.B, 1);
  const tSetup = performance.now();
  onStep?.("solve");
  const sol = conjugateGradient(A, rhs, (r, z) => mg.apply(r, z), setup.tol ?? 1e-10, setup.maxSteps ?? 2000, (it, rel) => onStep?.("solve", it, rel));
  T.set(expand(red, nn, sol.x, heldT));
  const t2 = performance.now();

  // The heat through the held faces: the conduction and film terms at each node (K T) less the heat put in there is
  // the heat the node must lose; through the ties it reaches the held nodes, whose faces take it away.
  const KT = new Float64Array(nn);
  for (let e = 0; e < ne; e++) {
    const k = kOf[partOf ? partOf[e] : 0];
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
      for (let a = 0; a < 10; a++) KT[tets[e * 10 + a]] += w * (G[a * 3] * gx + G[a * 3 + 1] * gy + G[a * 3 + 2] * gz);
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
        for (let a = 0; a < 6; a++) KT[tris[t * 6 + a]] += N[a] * dA * tq;
      }
    }
  });
  for (let i = 0; i < nn; i++) KT[i] -= source[i];
  const heatOutFixed = setup.fixed.map(() => 0);
  for (const [s, q] of supportForces(red, nn, KT)) heatOutFixed[group[s]] -= q[0];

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
