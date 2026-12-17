// Finite-element analysis of one part: linear elastic statics on quadratic tetrahedra. Gmsh meshes the solid (the
// desktop app runs gmsh as a program of its own, gmsh.ts); this file reads the mesh, assembles the stiffness, applies
// the supports and the loads, solves (fesolve.ts) and works out what the panel shows.
//
// Units: millimeters, newtons, megapascals (N/mm²) and tonnes per cubic millimeter, a consistent set: a force of 1 N
// moves a mass of 1 t by 1 mm/s². The elements are the 10-node tetrahedra of gmsh (element type 11), with the nodes on
// the curved faces placed on the surface; the boundary is made of 6-node triangles (type 9). Stiffness and loads use
// the 4-point rule for tetrahedra and the 3-point rule for triangles, both exact to degree 2. A supported face holds
// all three displacements of its nodes at zero. A force on faces is spread evenly over their area. A temperature field
// (feheat.ts) adds the thermal strain α (T − T_ref) in all three directions.
import type { V3 } from "./model.ts";
import { conjugateGradient, multigrid } from "./fesolve.ts";
import type { CSR } from "./fesolve.ts";

/** A mesh of quadratic tetrahedra with its boundary triangles. */
export interface FEMesh {
  /** x, y, z of each node, mm. */
  nodes: Float64Array;
  /** 10 nodes per tetrahedron: the four corners, then the middles of edges 01, 12, 02, 03, 23, 13 (gmsh's order). */
  tets: Int32Array;
  /** 6 nodes per boundary triangle: the three corners, then the middles of edges 01, 12, 20. */
  tris: Int32Array;
  /** The surface (gmsh's tag of the face) of each boundary triangle. */
  triSurface: Int32Array;
}

/** Read a mesh in gmsh's MSH 2.2 text format: the 10-node tetrahedra and the 6-node triangles of the boundary. */
export function readMsh(text: string): FEMesh {
  const lines = text.split("\n");
  let at = 0;
  const seek = (tag: string) => {
    while (at < lines.length && lines[at].trim() !== tag) at++;
    if (at >= lines.length) throw new Error(`the mesh file has no ${tag} section`);
    at++;
  };
  seek("$MeshFormat");
  const fmt = lines[at].trim().split(/\s+/);
  if (!fmt[0].startsWith("2") || fmt[1] !== "0") throw new Error("the mesh file is not in the MSH 2 text format");
  seek("$Nodes");
  const nn = parseInt(lines[at++], 10);
  const ids = new Int32Array(nn);
  const xyz = new Float64Array(nn * 3);
  let maxId = 0;
  for (let i = 0; i < nn; i++) {
    const t = lines[at++].trim().split(/\s+/);
    ids[i] = parseInt(t[0], 10);
    if (ids[i] > maxId) maxId = ids[i];
    xyz[i * 3] = parseFloat(t[1]);
    xyz[i * 3 + 1] = parseFloat(t[2]);
    xyz[i * 3 + 2] = parseFloat(t[3]);
  }
  const byId = new Int32Array(maxId + 1).fill(-1);
  for (let i = 0; i < nn; i++) byId[ids[i]] = i;
  seek("$Elements");
  const ne = parseInt(lines[at++], 10);
  const tets: number[] = [];
  const tris: number[] = [];
  const surf: number[] = [];
  let firstOrder = false;
  for (let e = 0; e < ne; e++) {
    const t = lines[at++].trim().split(/\s+/);
    const type = parseInt(t[1], 10);
    const ntags = parseInt(t[2], 10);
    const nodesAt = 3 + ntags;
    if (type === 11) {
      for (let k = 0; k < 10; k++) tets.push(byId[parseInt(t[nodesAt + k], 10)]);
    } else if (type === 9) {
      for (let k = 0; k < 6; k++) tris.push(byId[parseInt(t[nodesAt + k], 10)]);
      // With no physical groups, the tags are the physical group (0) and then the surface.
      surf.push(parseInt(t[3 + Math.min(1, ntags - 1)], 10));
    } else if (type === 4 || type === 2) firstOrder = true;
  }
  if (!tets.length) throw new Error(firstOrder ? "gmsh made first-order elements" : "the mesh has no tetrahedra");
  // Only the nodes of the tetrahedra take part; the others (on points and lines) are dropped.
  const used = new Int32Array(nn).fill(-1);
  let count = 0;
  for (const v of tets) if (used[v] < 0) used[v] = count++;
  const nodes = new Float64Array(count * 3);
  for (let i = 0; i < nn; i++) if (used[i] >= 0) nodes.set(xyz.subarray(i * 3, i * 3 + 3), used[i] * 3);
  const triNodes = Int32Array.from(tris, (v) => used[v]);
  if (triNodes.some((v) => v < 0)) throw new Error("a boundary triangle has a node that belongs to no tetrahedron");
  return { nodes, tets: Int32Array.from(tets, (v) => used[v]), tris: triNodes, triSurface: Int32Array.from(surf) };
}

// ---------- shape functions ----------

/** The edges of a tetrahedron, in the order of its middle nodes 4 to 9. */
const TET_EDGES = [
  [0, 1],
  [1, 2],
  [0, 2],
  [0, 3],
  [2, 3],
  [1, 3],
];
/** Reference coordinates of the 10 nodes. */
const TET_NODES: V3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [0.5, 0, 0],
  [0.5, 0.5, 0],
  [0, 0.5, 0],
  [0, 0, 0.5],
  [0, 0.5, 0.5],
  [0.5, 0, 0.5],
];
const QA = 0.5854101966249685;
const QB = 0.1381966011250105;
/** The 4-point rule on the reference tetrahedron (volume 1/6), exact to degree 2. */
const TET_RULE: V3[] = [
  [QB, QB, QB],
  [QA, QB, QB],
  [QB, QA, QB],
  [QB, QB, QA],
];
export const TET_W = 1 / 24;
/** The 3-point rule on the reference triangle (area 1/2), exact to degree 2. */
const TRI_RULE: [number, number][] = [
  [1 / 6, 1 / 6],
  [2 / 3, 1 / 6],
  [1 / 6, 2 / 3],
];
const TRI_W = 1 / 6;

const DL: V3[] = [
  [-1, -1, -1],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Values (N, 10) and reference gradients (dN, 30) of the shape functions at a point of the reference tetrahedron. */
function tetShape(p: V3, N: Float64Array, dN: Float64Array): void {
  const L = [1 - p[0] - p[1] - p[2], p[0], p[1], p[2]];
  for (let i = 0; i < 4; i++) {
    N[i] = L[i] * (2 * L[i] - 1);
    const f = 4 * L[i] - 1;
    dN[i * 3] = f * DL[i][0];
    dN[i * 3 + 1] = f * DL[i][1];
    dN[i * 3 + 2] = f * DL[i][2];
  }
  for (let e = 0; e < 6; e++) {
    const [a, b] = TET_EDGES[e];
    const n = 4 + e;
    N[n] = 4 * L[a] * L[b];
    for (let c = 0; c < 3; c++) dN[n * 3 + c] = 4 * (L[a] * DL[b][c] + L[b] * DL[a][c]);
  }
}

/** Values and reference gradients of the 6-node triangle at (u, v). */
export function triShape(u: number, v: number, N: Float64Array, dN: Float64Array): void {
  const L = [1 - u - v, u, v];
  const dl = [
    [-1, -1],
    [1, 0],
    [0, 1],
  ];
  for (let i = 0; i < 3; i++) {
    N[i] = L[i] * (2 * L[i] - 1);
    dN[i * 2] = (4 * L[i] - 1) * dl[i][0];
    dN[i * 2 + 1] = (4 * L[i] - 1) * dl[i][1];
  }
  const edges = [
    [0, 1],
    [1, 2],
    [2, 0],
  ];
  for (let e = 0; e < 3; e++) {
    const [a, b] = edges[e];
    N[3 + e] = 4 * L[a] * L[b];
    for (let c = 0; c < 2; c++) dN[(3 + e) * 2 + c] = 4 * (L[a] * dl[b][c] + L[b] * dl[a][c]);
  }
}

/** Reference data of the tetrahedron at the quadrature points and at the nodes, computed once. */
export const QUAD = TET_RULE.map((p) => {
  const N = new Float64Array(10);
  const dN = new Float64Array(30);
  tetShape(p, N, dN);
  return { N, dN };
});
export const AT_NODES = TET_NODES.map((p) => {
  const N = new Float64Array(10);
  const dN = new Float64Array(30);
  tetShape(p, N, dN);
  return { N, dN };
});
const TRI_QUAD = TRI_RULE.map(([u, v]) => {
  const N = new Float64Array(6);
  const dN = new Float64Array(12);
  triShape(u, v, N, dN);
  return { N, dN };
});

/**
 * The gradients of the 10 shape functions in space (g, 30) for element `e` from the reference gradients dN; returns
 * the determinant of the Jacobian.
 */
export function gradients(nodes: Float64Array, tets: Int32Array, e: number, dN: Float64Array, g: Float64Array): number {
  let j00 = 0, j01 = 0, j02 = 0, j10 = 0, j11 = 0, j12 = 0, j20 = 0, j21 = 0, j22 = 0;
  for (let n = 0; n < 10; n++) {
    const v = tets[e * 10 + n] * 3;
    const x = nodes[v], y = nodes[v + 1], z = nodes[v + 2];
    const a = dN[n * 3], b = dN[n * 3 + 1], c = dN[n * 3 + 2];
    j00 += x * a; j01 += x * b; j02 += x * c;
    j10 += y * a; j11 += y * b; j12 += y * c;
    j20 += z * a; j21 += z * b; j22 += z * c;
  }
  const c00 = j11 * j22 - j12 * j21;
  const c01 = j12 * j20 - j10 * j22;
  const c02 = j10 * j21 - j11 * j20;
  const det = j00 * c00 + j01 * c01 + j02 * c02;
  const id = 1 / det;
  // The inverse of J; row c, column r holds dξ_c/dx_r.
  const i00 = c00 * id, i01 = (j02 * j21 - j01 * j22) * id, i02 = (j01 * j12 - j02 * j11) * id;
  const i10 = c01 * id, i11 = (j00 * j22 - j02 * j20) * id, i12 = (j02 * j10 - j00 * j12) * id;
  const i20 = c02 * id, i21 = (j01 * j20 - j00 * j21) * id, i22 = (j00 * j11 - j01 * j10) * id;
  for (let n = 0; n < 10; n++) {
    const a = dN[n * 3], b = dN[n * 3 + 1], c = dN[n * 3 + 2];
    g[n * 3] = a * i00 + b * i10 + c * i20;
    g[n * 3 + 1] = a * i01 + b * i11 + c * i21;
    g[n * 3 + 2] = a * i02 + b * i12 + c * i22;
  }
  return det;
}

/** The point, the area element and the shape values of a boundary triangle at a point of the 3-point rule. */
export function triPoint(nodes: Float64Array, tris: Int32Array, t: number, q: number): { area: number; N: Float64Array } {
  const { N, dN } = TRI_QUAD[q];
  let xu = 0, yu = 0, zu = 0, xv = 0, yv = 0, zv = 0;
  for (let n = 0; n < 6; n++) {
    const v = tris[t * 6 + n] * 3;
    xu += nodes[v] * dN[n * 2]; yu += nodes[v + 1] * dN[n * 2]; zu += nodes[v + 2] * dN[n * 2];
    xv += nodes[v] * dN[n * 2 + 1]; yv += nodes[v + 1] * dN[n * 2 + 1]; zv += nodes[v + 2] * dN[n * 2 + 1];
  }
  const area = Math.hypot(yu * zv - zu * yv, zu * xv - xu * zv, xu * yv - yu * xv) * TRI_W;
  return { area, N };
}

// ---------- the problem ----------

/** A study of one part, with the faces given as gmsh's surfaces. */
export interface FESetup {
  /** Young's modulus, MPa. */
  E: number;
  nu: number;
  /** g/cm³. */
  density: number;
  /** The acceleration of gravity, mm/s², or null for none. */
  gravity: V3 | null;
  /** Surfaces held fixed. */
  fixed: number[];
  /** Forces, each spread evenly over the area of its surfaces, N. */
  loads: { surfaces: number[]; force: V3 }[];
  /** Groups of surfaces whose motion as a rigid body is reported (the mean motion and the turn). */
  probes: number[][];
  /**
   * A temperature at each node (°C, feheat.ts), the linear expansion α (per kelvin) and the temperature at which the
   * part has its drawn shape (°C).
   */
  thermal?: { T: Float64Array; alpha: number; ref: number };
  /** The relative residual at which the solution stops. */
  tol?: number;
  /** Settings of the multigrid (fesolve.ts), for tests. */
  multigrid?: { theta?: number; sweeps?: number; gamma?: number };
}

/** The motion of a group of faces, fitted as a rigid body by least squares. */
export interface ProbeResult {
  /** The motion of the center of the faces, mm. */
  displacement: V3;
  /** The turn about x, y and z, radians. */
  rotation: V3;
  /** The area-weighted mean normal of the faces (unit, pointing out), for the tilt of a flat face. */
  normal: V3;
  /** The center of the faces, mm. */
  center: V3;
  /** The largest distance of a node of the faces from the fitted rigid motion, mm: the bending of the faces themselves. */
  residual: number;
}

export interface FEResult {
  nodes: number;
  elements: number;
  unknowns: number;
  iterations: number;
  residual: number;
  levels: number;
  /** The unknowns and the entries of the matrix at each level of the multigrid. */
  hierarchy: { n: number; entries: number }[];
  complexity: number;
  /** Milliseconds for the assembly, the multigrid, the solution and the results. */
  times: { assemble: number; setup: number; solve: number; results: number };
  /** The volume and the mass of the mesh, mm³ and kg. */
  volume: number;
  mass: number;
  maxDisplacement: { value: number; at: V3 };
  maxStress: { value: number; at: V3 };
  /** The sum of the applied forces (gravity included) and of the reactions at the supports, N. */
  load: V3;
  reaction: V3;
  probes: ProbeResult[];
  /** The boundary for display: linear triangles over the surface nodes, with each node's displacement (mm) and von Mises stress (MPa). */
  surface: DisplaySurface;
}

/** The nodes of the boundary triangles on the given surfaces. */
export function surfaceNodes(mesh: FEMesh, surfaces: Set<number>): Set<number> {
  const out = new Set<number>();
  const nt = mesh.triSurface.length;
  for (let t = 0; t < nt; t++) if (surfaces.has(mesh.triSurface[t])) for (let k = 0; k < 6; k++) out.add(mesh.tris[t * 6 + k]);
  return out;
}

/** Solve the study on the mesh. `onStep` hears of each step of the solution. */
export function solveFE(mesh: FEMesh, setup: FESetup, onStep?: (what: string, k?: number, rel?: number) => void): FEResult {
  const t0 = performance.now();
  const { nodes, tets } = mesh;
  const nn = nodes.length / 3;
  const ne = tets.length / 10;
  const { E, nu } = setup;
  const lambda = (E * nu) / ((1 + nu) * (1 - 2 * nu));
  const mu = E / (2 * (1 + nu));
  const rho = setup.density * 1e-9; // g/cm³ to t/mm³
  for (const s of setup.fixed) if (!mesh.triSurface.includes(s)) throw new Error(`surface ${s} is not in the mesh`);
  if (!setup.fixed.length) throw new Error("no face is held fixed");

  // The unknowns: three for each node that is not held.
  const fixedNodes = surfaceNodes(mesh, new Set(setup.fixed));
  const free = new Int32Array(nn).fill(-1);
  let nf = 0;
  for (let i = 0; i < nn; i++) if (!fixedNodes.has(i)) free[i] = nf++;
  const n = nf * 3;
  if (!n) throw new Error("all nodes are held fixed");

  // The neighbors of each free node among the free nodes, from the tetrahedra around it.
  onStep?.("assemble");
  const { nbPtr, nb } = nodePattern(tets, nn, free, nf);
  // Row 3f + i holds three entries for each neighbor of node f.
  const ptr = new Int32Array(n + 1);
  for (let f = 0; f < nf; f++) {
    const len = 3 * (nbPtr[f + 1] - nbPtr[f]);
    for (let i = 0; i < 3; i++) ptr[3 * f + i + 1] = ptr[3 * f + i] + len;
  }
  const col = new Int32Array(ptr[n]);
  for (let f = 0; f < nf; f++) {
    for (let i = 0; i < 3; i++) {
      let p = ptr[3 * f + i];
      for (let k = nbPtr[f]; k < nbPtr[f + 1]; k++) for (let j = 0; j < 3; j++) col[p++] = 3 * nb[k] + j;
    }
  }
  const val = new Float64Array(ptr[n]);
  const rhs = new Float64Array(n);
  const find = (fa: number, fb: number): number => findNeighbor(nbPtr, nb, fa, fb);

  const gq = QUAD.map(() => new Float64Array(30));
  const wq = new Float64Array(4);
  const Ke = new Float64Array(30 * 30);
  const slot = new Int32Array(100);
  let volume = 0;
  const grav = setup.gravity;
  const th = setup.thermal;
  // The thermal strain α ΔT in all three directions gives the stress −(3λ + 2μ) α ΔT on each axis.
  const beta = th ? (3 * lambda + 2 * mu) * th.alpha : 0;
  const dT = (e: number, N: Float64Array): number => {
    let t = 0;
    for (let a = 0; a < 10; a++) t += N[a] * th!.T[tets[e * 10 + a]];
    return t - th!.ref;
  };
  for (let e = 0; e < ne; e++) {
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, gq[q]);
      if (!(det > 0)) throw new Error("the mesh has an inverted element: try a finer mesh");
      wq[q] = det * TET_W;
      volume += wq[q];
      if (th) {
        // The force of the thermal strain on each node: ∫ (3λ + 2μ) α ΔT ∇N_a.
        const s = beta * dT(e, QUAD[q].N) * wq[q];
        const G = gq[q];
        for (let a = 0; a < 10; a++) {
          const fa = free[tets[e * 10 + a]];
          if (fa < 0) continue;
          rhs[3 * fa] += s * G[a * 3];
          rhs[3 * fa + 1] += s * G[a * 3 + 1];
          rhs[3 * fa + 2] += s * G[a * 3 + 2];
        }
      }
      if (grav) {
        for (let a = 0; a < 10; a++) {
          const fa = free[tets[e * 10 + a]];
          if (fa < 0) continue;
          const s = QUAD[q].N[a] * wq[q] * rho;
          rhs[3 * fa] += s * grav[0];
          rhs[3 * fa + 1] += s * grav[1];
          rhs[3 * fa + 2] += s * grav[2];
        }
      }
    }
    // The element stiffness, 30 by 30, by blocks of node pairs.
    Ke.fill(0);
    for (let q = 0; q < 4; q++) {
      const G = gq[q];
      const w = wq[q];
      for (let a = 0; a < 10; a++) {
        const ax = G[a * 3], ay = G[a * 3 + 1], az = G[a * 3 + 2];
        for (let b = 0; b < 10; b++) {
          const bx = G[b * 3], by = G[b * 3 + 1], bz = G[b * 3 + 2];
          // Block (i, j) is λ ∂i Na ∂j Nb + μ ∂j Na ∂i Nb + μ δij ∇Na·∇Nb.
          const dd = mu * (ax * bx + ay * by + az * bz);
          const r0 = a * 90 + b * 3, r1 = r0 + 30, r2 = r1 + 30;
          Ke[r0] += w * ((lambda + mu) * ax * bx + dd);
          Ke[r0 + 1] += w * (lambda * ax * by + mu * ay * bx);
          Ke[r0 + 2] += w * (lambda * ax * bz + mu * az * bx);
          Ke[r1] += w * (lambda * ay * bx + mu * ax * by);
          Ke[r1 + 1] += w * ((lambda + mu) * ay * by + dd);
          Ke[r1 + 2] += w * (lambda * ay * bz + mu * az * by);
          Ke[r2] += w * (lambda * az * bx + mu * ax * bz);
          Ke[r2 + 1] += w * (lambda * az * by + mu * ay * bz);
          Ke[r2 + 2] += w * ((lambda + mu) * az * bz + dd);
        }
      }
    }
    for (let a = 0; a < 10; a++) {
      const fa = free[tets[e * 10 + a]];
      for (let b = 0; b < 10; b++) {
        const fb = free[tets[e * 10 + b]];
        slot[a * 10 + b] = fa >= 0 && fb >= 0 ? find(fa, fb) : -1;
      }
    }
    for (let a = 0; a < 10; a++) {
      const fa = free[tets[e * 10 + a]];
      if (fa < 0) continue;
      for (let b = 0; b < 10; b++) {
        const k = slot[a * 10 + b];
        if (k < 0) continue;
        for (let i = 0; i < 3; i++) {
          const base = ptr[3 * fa + i] + 3 * k;
          const row = (a * 3 + i) * 30 + b * 3;
          val[base] += Ke[row];
          val[base + 1] += Ke[row + 1];
          val[base + 2] += Ke[row + 2];
        }
      }
    }
  }
  const mass = rho * volume * 1000; // t to kg

  // Forces on faces, spread evenly over their area.
  const applied: V3 = grav ? [rho * volume * grav[0], rho * volume * grav[1], rho * volume * grav[2]] : [0, 0, 0];
  const nodeLoad = new Float64Array(nn * 3); // the applied nodal forces, for the reactions
  if (grav) {
    for (let e = 0; e < ne; e++) {
      for (let q = 0; q < 4; q++) {
        const det = gradients(nodes, tets, e, QUAD[q].dN, gq[0]);
        for (let a = 0; a < 10; a++) {
          const v = tets[e * 10 + a];
          if (free[v] >= 0) continue;
          const s = QUAD[q].N[a] * det * TET_W * rho;
          for (let c = 0; c < 3; c++) nodeLoad[v * 3 + c] += s * grav[c];
        }
      }
    }
  }
  for (const load of setup.loads) {
    const set = new Set(load.surfaces);
    let area = 0;
    const nt = mesh.triSurface.length;
    for (let t = 0; t < nt; t++) if (set.has(mesh.triSurface[t])) for (let q = 0; q < 3; q++) area += triPoint(nodes, mesh.tris, t, q).area;
    if (!(area > 0)) throw new Error("a loaded face is not in the mesh");
    const tr = load.force.map((f) => f / area);
    for (let c = 0; c < 3; c++) applied[c] += load.force[c];
    for (let t = 0; t < nt; t++) {
      if (!set.has(mesh.triSurface[t])) continue;
      for (let q = 0; q < 3; q++) {
        const { area: dA, N } = triPoint(nodes, mesh.tris, t, q);
        for (let a = 0; a < 6; a++) {
          const v = mesh.tris[t * 6 + a];
          const fa = free[v];
          for (let c = 0; c < 3; c++) {
            const f = N[a] * dA * tr[c];
            if (fa >= 0) rhs[3 * fa + c] += f;
            else nodeLoad[v * 3 + c] += f;
          }
        }
      }
    }
  }
  const A: CSR = { n, m: n, ptr, col, val };
  const t1 = performance.now();

  // The solution: conjugate gradients with the multigrid, the rigid-body motions as the near-null vectors.
  onStep?.("prepare");
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < nn; i++) {
    cx += nodes[i * 3];
    cy += nodes[i * 3 + 1];
    cz += nodes[i * 3 + 2];
  }
  cx /= nn;
  cy /= nn;
  cz /= nn;
  const B = new Float64Array(n * 6);
  for (let i = 0; i < nn; i++) {
    const f = free[i];
    if (f < 0) continue;
    const x = nodes[i * 3] - cx, y = nodes[i * 3 + 1] - cy, z = nodes[i * 3 + 2] - cz;
    const rows = [
      [1, 0, 0, 0, z, -y],
      [0, 1, 0, -z, 0, x],
      [0, 0, 1, y, -x, 0],
    ];
    for (let c = 0; c < 3; c++) B.set(rows[c], (3 * f + c) * 6);
  }
  const start = new Int32Array(nf + 1);
  for (let f = 0; f <= nf; f++) start[f] = 3 * f;
  const mg = multigrid(A, start, B, 6, setup.multigrid);
  const tSetup = performance.now();
  onStep?.("solve");
  const sol = conjugateGradient(A, rhs, (r, z) => mg.apply(r, z), setup.tol ?? 1e-8, 2000, (k, rel) => onStep?.("solve", k, rel));
  const t2 = performance.now();

  // Results: displacements, reactions, stresses at the nodes, and the motion of the probed faces.
  const u = new Float64Array(nn * 3);
  for (let i = 0; i < nn; i++) {
    const f = free[i];
    if (f >= 0) for (let c = 0; c < 3; c++) u[i * 3 + c] = sol.x[3 * f + c];
  }
  const reaction: V3 = [0, 0, 0];
  const stressSum = new Float64Array(nn);
  const stressCount = new Int32Array(nn);
  const ue = new Float64Array(30);
  for (let e = 0; e < ne; e++) {
    for (let a = 0; a < 10; a++) for (let c = 0; c < 3; c++) ue[a * 3 + c] = u[tets[e * 10 + a] * 3 + c];
    // The reaction at a held node is the force the element puts on it: K_e u_e at that node's rows.
    let holds = false;
    for (let a = 0; a < 10; a++) if (free[tets[e * 10 + a]] < 0) holds = true;
    if (holds) {
      for (let q = 0; q < 4; q++) {
        const det = gradients(nodes, tets, e, QUAD[q].dN, gq[0]);
        const G = gq[0];
        const w = det * TET_W;
        // The stress at the point, then the force on each held node: ∫ σ ∇N_a.
        const s = stressAt(G, ue, lambda, mu, th ? beta * dT(e, QUAD[q].N) : 0);
        for (let a = 0; a < 10; a++) {
          if (free[tets[e * 10 + a]] >= 0) continue;
          const ax = G[a * 3], ay = G[a * 3 + 1], az = G[a * 3 + 2];
          reaction[0] += w * (s[0] * ax + s[3] * ay + s[5] * az);
          reaction[1] += w * (s[3] * ax + s[1] * ay + s[4] * az);
          reaction[2] += w * (s[5] * ax + s[4] * ay + s[2] * az);
        }
      }
    }
    for (let a = 0; a < 10; a++) {
      gradients(nodes, tets, e, AT_NODES[a].dN, gq[0]);
      const s = stressAt(gq[0], ue, lambda, mu, th ? beta * (th.T[tets[e * 10 + a]] - th.ref) : 0);
      const vm = Math.sqrt(0.5 * ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) + 3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2));
      const v = tets[e * 10 + a];
      stressSum[v] += vm;
      stressCount[v]++;
    }
  }
  // The reaction balances the applied load less the share applied directly on held nodes.
  let heldLoad: V3 = [0, 0, 0];
  for (let i = 0; i < nn; i++) if (free[i] < 0) for (let c = 0; c < 3; c++) heldLoad[c] += nodeLoad[i * 3 + c];
  heldLoad = heldLoad.map((x) => -x) as V3;
  const reactionTotal: V3 = [reaction[0] + heldLoad[0], reaction[1] + heldLoad[1], reaction[2] + heldLoad[2]];

  let maxU = -1, maxUAt = 0, maxS = -1, maxSAt = 0;
  const stress = new Float64Array(nn);
  for (let i = 0; i < nn; i++) {
    const d = Math.hypot(u[i * 3], u[i * 3 + 1], u[i * 3 + 2]);
    if (d > maxU) {
      maxU = d;
      maxUAt = i;
    }
    stress[i] = stressCount[i] ? stressSum[i] / stressCount[i] : 0;
    if (stress[i] > maxS) {
      maxS = stress[i];
      maxSAt = i;
    }
  }
  const at = (i: number): V3 => [nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]];

  const probes = setup.probes.map((surfaces) => probeMotion(mesh, new Set(surfaces), u));

  const surface = boundaryForDisplay(mesh, u, stress, th?.T ?? null);
  const t3 = performance.now();
  return {
    nodes: nn,
    elements: ne,
    unknowns: n,
    iterations: sol.iterations,
    residual: sol.residual,
    levels: mg.levels.length,
    hierarchy: mg.levels.map((l) => ({ n: l.A.n, entries: l.A.ptr[l.A.n] })),
    complexity: mg.complexity,
    times: { assemble: t1 - t0, setup: tSetup - t1, solve: t2 - tSetup, results: t3 - t2 },
    volume,
    mass,
    maxDisplacement: { value: maxU, at: at(maxUAt) },
    maxStress: { value: maxS, at: at(maxSAt) },
    load: applied,
    reaction: reactionTotal,
    probes,
    surface,
  };
}

/** The boundary for display, with the fields at its nodes: the displacement (mm), the von Mises stress (MPa) and the temperature (°C). */
export interface DisplaySurface {
  positions: Float32Array;
  /** Each 6-node triangle as four linear ones. */
  indices: Uint32Array;
  /** The surface of each linear triangle. */
  triSurface: Int32Array;
  displacement?: Float32Array;
  stress?: Float32Array;
  temperature?: Float32Array;
}

/** Each 6-node boundary triangle as four linear ones over the boundary nodes, with the fields given (per mesh node). */
export function boundaryForDisplay(mesh: FEMesh, u: Float64Array | null, stress: Float64Array | null, T: Float64Array | null): DisplaySurface {
  const nn = mesh.nodes.length / 3;
  const nt = mesh.triSurface.length;
  const sIndex = new Int32Array(nn).fill(-1);
  let ns = 0;
  for (let k = 0; k < nt * 6; k++) if (sIndex[mesh.tris[k]] < 0) sIndex[mesh.tris[k]] = ns++;
  const positions = new Float32Array(ns * 3);
  const out: DisplaySurface = { positions, indices: new Uint32Array(nt * 12), triSurface: new Int32Array(nt * 4) };
  if (u) out.displacement = new Float32Array(ns * 3);
  if (stress) out.stress = new Float32Array(ns);
  if (T) out.temperature = new Float32Array(ns);
  for (let i = 0; i < nn; i++) {
    const s = sIndex[i];
    if (s < 0) continue;
    for (let c = 0; c < 3; c++) {
      positions[s * 3 + c] = mesh.nodes[i * 3 + c];
      if (u) out.displacement![s * 3 + c] = u[i * 3 + c];
    }
    if (stress) out.stress![s] = stress[i];
    if (T) out.temperature![s] = T[i];
  }
  const SUB = [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5];
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 12; k++) out.indices[t * 12 + k] = sIndex[mesh.tris[t * 6 + SUB[k]]];
    out.triSurface.fill(mesh.triSurface[t], t * 4, t * 4 + 4);
  }
  return out;
}

/**
 * The neighbors of each free node among the free nodes, from the tetrahedra around the node: for free node f, the
 * sorted free indices nb[nbPtr[f]] to nb[nbPtr[f + 1] - 1]. `free` maps a node to its free index, or −1 for a held node.
 */
export function nodePattern(tets: Int32Array, nn: number, free: Int32Array, nf: number): { nbPtr: Int32Array; nb: Int32Array } {
  const ne = tets.length / 10;
  const tetCount = new Int32Array(nn + 1);
  for (let k = 0; k < tets.length; k++) tetCount[tets[k] + 1]++;
  for (let i = 0; i < nn; i++) tetCount[i + 1] += tetCount[i];
  const tetOf = new Int32Array(tets.length);
  const fill = tetCount.slice(0, nn);
  for (let e = 0; e < ne; e++) for (let k = 0; k < 10; k++) tetOf[fill[tets[e * 10 + k]]++] = e;
  const nbPtr = new Int32Array(nf + 1);
  const nbChunks: Int32Array[] = [];
  const stamp = new Int32Array(nn).fill(-1);
  const buf: number[] = [];
  for (let i = 0; i < nn; i++) {
    const fi = free[i];
    if (fi < 0) continue;
    buf.length = 0;
    for (let p = tetCount[i]; p < tetCount[i + 1]; p++) {
      const e = tetOf[p];
      for (let k = 0; k < 10; k++) {
        const j = tets[e * 10 + k];
        if (free[j] >= 0 && stamp[j] !== i) {
          stamp[j] = i;
          buf.push(free[j]);
        }
      }
    }
    buf.sort((a, b) => a - b);
    nbChunks.push(Int32Array.from(buf));
    nbPtr[fi + 1] = nbPtr[fi] + buf.length;
  }
  const nb = new Int32Array(nbPtr[nf]);
  nbChunks.forEach((c, fi) => nb.set(c, nbPtr[fi]));
  return { nbPtr, nb };
}

/** The place of free node fb among the neighbors of free node fa (nodePattern). */
export function findNeighbor(nbPtr: Int32Array, nb: Int32Array, fa: number, fb: number): number {
  let lo = nbPtr[fa];
  let hi = nbPtr[fa + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = nb[mid];
    if (v === fb) return mid - nbPtr[fa];
    if (v < fb) lo = mid + 1;
    else hi = mid - 1;
  }
  throw new Error("the matrix lacks an entry");
}

/**
 * The stress (xx, yy, zz, xy, yz, zx) from the gradients G of an element and its nodal displacements, less the stress
 * `thermal` = (3λ + 2μ) α ΔT of a free thermal expansion on each axis.
 */
function stressAt(G: Float64Array, ue: Float64Array, lambda: number, mu: number, thermal = 0): number[] {
  let exx = 0, eyy = 0, ezz = 0, gxy = 0, gyz = 0, gzx = 0;
  for (let a = 0; a < 10; a++) {
    const gx = G[a * 3], gy = G[a * 3 + 1], gz = G[a * 3 + 2];
    const ux = ue[a * 3], uy = ue[a * 3 + 1], uz = ue[a * 3 + 2];
    exx += gx * ux;
    eyy += gy * uy;
    ezz += gz * uz;
    gxy += gy * ux + gx * uy;
    gyz += gz * uy + gy * uz;
    gzx += gx * uz + gz * ux;
  }
  const tr = lambda * (exx + eyy + ezz) - thermal;
  return [tr + 2 * mu * exx, tr + 2 * mu * eyy, tr + 2 * mu * ezz, mu * gxy, mu * gyz, mu * gzx];
}

/**
 * The motion of the faces on `surfaces` as a rigid body, by least squares over the nodes of their triangles, each node
 * weighted by the area of its triangles.
 */
export function probeMotion(mesh: FEMesh, surfaces: Set<number>, u: Float64Array): ProbeResult {
  const { nodes, tris, triSurface } = mesh;
  const weight = new Map<number, number>();
  const normal: V3 = [0, 0, 0];
  for (let t = 0; t < triSurface.length; t++) {
    if (!surfaces.has(triSurface[t])) continue;
    const v = [0, 1, 2].map((k) => tris[t * 6 + k] * 3);
    const e1 = [0, 1, 2].map((c) => nodes[v[1] + c] - nodes[v[0] + c]);
    const e2 = [0, 1, 2].map((c) => nodes[v[2] + c] - nodes[v[0] + c]);
    const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
    const area = Math.hypot(nx, ny, nz) / 2;
    normal[0] += nx / 2;
    normal[1] += ny / 2;
    normal[2] += nz / 2;
    for (let k = 0; k < 6; k++) {
      const i = tris[t * 6 + k];
      weight.set(i, (weight.get(i) ?? 0) + area / 6);
    }
  }
  if (!weight.size) throw new Error("a probed face is not in the mesh");
  const nl = Math.hypot(...normal) || 1;
  const pts = [...weight].map(([i, w]) => ({ p: [nodes[i * 3], nodes[i * 3 + 1], nodes[i * 3 + 2]] as V3, d: [u[i * 3], u[i * 3 + 1], u[i * 3 + 2]] as V3, w }));
  const fit = rigidFit(pts);
  return { ...fit, normal: normal.map((x) => x / nl) as V3 };
}

/**
 * The rigid motion d ≈ t + θ × (p - c) that best fits the displacements d of the weighted points p, with c their
 * weighted center: t is the motion of the center and θ the turn (small, radians).
 */
export function rigidFit(pts: { p: V3; d: V3; w: number }[]): { displacement: V3; rotation: V3; center: V3; residual: number } {
  let W = 0;
  const c: V3 = [0, 0, 0];
  const t: V3 = [0, 0, 0];
  for (const { p, d, w } of pts) {
    W += w;
    for (let k = 0; k < 3; k++) {
      c[k] += w * p[k];
      t[k] += w * d[k];
    }
  }
  for (let k = 0; k < 3; k++) {
    c[k] /= W;
    t[k] /= W;
  }
  // With r measured from the weighted center, the turn decouples from the mean motion:
  // Σ w [r]×ᵀ[r]× θ = Σ w r × (d - t), where [r]×ᵀ[r]× = |r|² I - r rᵀ.
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b: V3 = [0, 0, 0];
  for (const { p, d, w } of pts) {
    const r = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const e = [d[0] - t[0], d[1] - t[1], d[2] - t[2]];
    const rr = r[0] * r[0] + r[1] * r[1] + r[2] * r[2];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i * 3 + j] += w * ((i === j ? rr : 0) - r[i] * r[j]);
    b[0] += w * (r[1] * e[2] - r[2] * e[1]);
    b[1] += w * (r[2] * e[0] - r[0] * e[2]);
    b[2] += w * (r[0] * e[1] - r[1] * e[0]);
  }
  const theta = solve3(M, b);
  let residual = 0;
  for (const { p, d } of pts) {
    const r = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const fit = [t[0] + theta[1] * r[2] - theta[2] * r[1], t[1] + theta[2] * r[0] - theta[0] * r[2], t[2] + theta[0] * r[1] - theta[1] * r[0]];
    residual = Math.max(residual, Math.hypot(d[0] - fit[0], d[1] - fit[1], d[2] - fit[2]));
  }
  return { displacement: t, rotation: theta, center: c, residual };
}

/**
 * Solve the symmetric 3 by 3 system M x = b. Points along one line leave the turn about that line unknown: the
 * pseudo-inverse then gives that part of the turn as zero.
 */
function solve3(M: number[], b: V3): V3 {
  // Jacobi eigen-decomposition of the symmetric matrix, then the pseudo-inverse.
  const A = M.slice();
  const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const apq = A[p * 3 + q];
      off += apq * apq;
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (A[q * 3 + q] - A[p * 3 + p]) / (2 * apq);
      const tt = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(tt * tt + 1);
      const sn = tt * cs;
      for (let k = 0; k < 3; k++) {
        const akp = A[k * 3 + p], akq = A[k * 3 + q];
        A[k * 3 + p] = cs * akp - sn * akq;
        A[k * 3 + q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = A[p * 3 + k], aqk = A[q * 3 + k];
        A[p * 3 + k] = cs * apk - sn * aqk;
        A[q * 3 + k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = V[k * 3 + p], vkq = V[k * 3 + q];
        V[k * 3 + p] = cs * vkp - sn * vkq;
        V[k * 3 + q] = sn * vkp + cs * vkq;
      }
    }
    if (off < 1e-30) break;
  }
  const lam = [A[0], A[4], A[8]];
  const top = Math.max(...lam.map(Math.abs));
  const x: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(lam[k]) <= 1e-9 * top) continue;
    const vk = [V[k], V[3 + k], V[6 + k]];
    const s = (vk[0] * b[0] + vk[1] * b[1] + vk[2] * b[2]) / lam[k];
    for (let i = 0; i < 3; i++) x[i] += s * vk[i];
  }
  return x;
}
