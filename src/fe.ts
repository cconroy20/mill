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
import { conjugateGradient, dropZeros, matVec, multigrid } from "./fesolve.ts";
import { lowestModes } from "./feeigen.ts";
import type { CSR } from "./fesolve.ts";
import { TW, addBlock, addElement, addNodeForce, blockPattern, blocksOf, expand, nearNull, reduce, slotOf, springBlocks, supportForces } from "./felinks.ts";
import type { Links, Reduction } from "./felinks.ts";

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
  /** A model of several parts: the part of each tetrahedron (FESetup.parts and HeatSetup.parts give their materials). */
  part?: Int32Array;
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
/**
 * A 14-point rule on the reference tetrahedron, exact to degree 5, for the mass (a product of two quadratic shape
 * functions is of degree 4). The weights sum to the volume, 1/6.
 */
export const TET_RULE5: { p: V3; w: number }[] = (() => {
  const out: { p: V3; w: number }[] = [];
  for (const [a, w] of [
    [0.0927352503108912, 0.0734930431163619],
    [0.3108859192633006, 0.1126879257180159],
  ]) {
    const b = 1 - 3 * a;
    for (const p of [[a, a, a], [b, a, a], [a, b, a], [a, a, b]]) out.push({ p: p as V3, w: w / 6 });
  }
  const c = 0.0455037041256496;
  const d = 0.5 - c;
  for (const p of [[d, c, c], [c, d, c], [c, c, d], [d, d, c], [d, c, d], [c, d, d]]) out.push({ p: p as V3, w: 0.0425460207770815 / 6 });
  return out;
})();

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
const QUAD5 = TET_RULE5.map(({ p, w }) => {
  const N = new Float64Array(10);
  const dN = new Float64Array(30);
  tetShape(p, N, dN);
  return { N, dN, w };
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
  /** The relative residual at which the solution stops (default 1e-6). */
  tol?: number;
  /** The most steps of the solution (default 2000). */
  maxSteps?: number;
  /** The residual at which the modes stop (default MODES_TOL). */
  modesTol?: number;
  /** The most steps of the eigen-solver (default 400, feeigen.ts). */
  modesSteps?: number;
  /** Settings of the multigrid (fesolve.ts), for tests. */
  multigrid?: { theta?: number; sweeps?: number; gamma?: number };
  /**
   * A model of several parts (mesh.part): the material of each part, which takes the place of E, nu, density and the
   * expansion of `thermal`. Expansion α per kelvin.
   */
  parts?: { E: number; nu: number; density: number; alpha?: number }[];
  /** How the parts are joined: ties of bonded faces, rigid bodies, springs (felinks.ts). */
  links?: Links;
  /** Forces on rigid bodies (links.rigid), N, each at a point. */
  rigidLoads?: { body: number; force: V3; at: V3 }[];
  /** The names of the parts and of the rigid bodies, for the messages. */
  /** The name of each part and rigid body for messages; `places`, where given, the placements of the study each one is. */
  names?: { parts: string[]; rigid: string[]; places?: { parts: number[]; rigid: number[][] } };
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
  /** The motion of each rigid body: of its reference point (mm) and its turn (radians). */
  rigid: { displacement: V3; rotation: V3; center: V3 }[];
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

/** A study assembled: the unknowns, the stiffness, the right side, and the mass where asked. */
interface Model {
  red: Reduction;
  A: CSR;
  M: CSR | null;
  rhs: Float64Array;
  fExt: Float64Array;
  applied: V3;
  volume: number;
  /** The mass of the mesh and of the rigid bodies, t. */
  meshMass: number;
  rigidMass: number;
  springK: Float64Array[];
  lam: number[];
  muOf: number[];
  betaOf: number[];
  dT: (e: number, N: Float64Array) => number;
}

/** The unknowns of the study, the stiffness Tᵀ K T and the forces; with `withMass`, also the mass Tᵀ M T. */
function assembleModel(mesh: FEMesh, setup: FESetup, withMass: boolean, onStep?: (what: string, k?: number, rel?: number) => void): Model {
  const { nodes, tets } = mesh;
  const nn = nodes.length / 3;
  const ne = tets.length / 10;
  const links = setup.links ?? {};
  const rigid = links.rigid ?? [];
  const springs = links.springs ?? [];
  const th = setup.thermal;
  // The material of each part (one part unless the mesh names the part of each element).
  const mats = setup.parts ?? [{ E: setup.E, nu: setup.nu, density: setup.density, alpha: th?.alpha }];
  const partOf = mesh.part;
  const lam = mats.map((m) => (m.E * m.nu) / ((1 + m.nu) * (1 - 2 * m.nu)));
  const muOf = mats.map((m) => m.E / (2 * (1 + m.nu)));
  const rhoOf = mats.map((m) => m.density * 1e-9); // g/cm³ to t/mm³
  // The thermal strain α ΔT in all three directions gives the stress −(3λ + 2μ) α ΔT on each axis.
  const betaOf = mats.map((m, p) => (th ? (3 * lam[p] + 2 * muOf[p]) * (m.alpha ?? th.alpha) : 0));
  for (const s of setup.fixed) if (!mesh.triSurface.includes(s)) throw new Error(`surface ${s} is not in the mesh`);
  if (!setup.fixed.length && !rigid.some((r) => r.held) && !springs.some((s) => s.b < 0)) throw new Error("no face is held fixed");

  // The unknowns: three for each node that is neither held, tied nor carried by a rigid body; six for each rigid body.
  const held = new Uint8Array(nn);
  for (const i of surfaceNodes(mesh, new Set(setup.fixed))) held[i] = 1;
  checkConnected(mesh, held, links, setup.names);
  const red = reduce(nodes, 3, held, links);
  const n = red.start[red.blocks];
  if (!n) throw new Error("all nodes are held fixed");

  // The blocks that couple: those of the nodes of each element, and the two bodies of each spring.
  onStep?.("assemble");
  const cliquePtr = new Int32Array(ne + springs.length + 1);
  const cl: number[] = [];
  const buf: number[] = [];
  for (let e = 0; e < ne; e++) {
    buf.length = 0;
    for (let a = 0; a < 10; a++) blocksOf(red, tets[e * 10 + a], buf);
    for (let k = 0; k < buf.length; k++) if (buf.indexOf(buf[k]) === k) cl.push(buf[k]);
    cliquePtr[e + 1] = cl.length;
  }
  springs.forEach((s, k) => {
    for (const b of [s.a, s.b]) if (b >= 0 && red.rigidBlock[b] >= 0) cl.push(red.rigidBlock[b]);
    cliquePtr[ne + k + 1] = cl.length;
  });
  const bm = blockPattern(red, cliquePtr, Int32Array.from(cl));
  const { ptr } = bm.A;
  // The mass has the pattern of the stiffness.
  const bmM = withMass ? { ...bm, A: { ...bm.A, val: new Float64Array(bm.A.val.length) } } : null;
  const me = new Float64Array(100);
  const Me = new Float64Array(30 * 30);
  const g5 = new Float64Array(30);
  const unused = new Float64Array(n);
  const rhs = new Float64Array(n);
  // The forces at each node: fNode all of them (gravity, faces, thermal), fExt those applied from outside (for the reactions).
  const fNode = new Float64Array(nn * 3);
  const fExt = new Float64Array(nn * 3);

  const gq = QUAD.map(() => new Float64Array(30));
  const wq = new Float64Array(4);
  const Ke = new Float64Array(30 * 30);
  const slot = new Int32Array(100);
  const own = red.own;
  /** Add an element matrix E of an element whose nodes are free or held, through the slots of its node pairs. */
  const addPlain = (e: number, vals: Float64Array, E: Float64Array) => {
    for (let a = 0; a < 10; a++) {
      const fa = own[tets[e * 10 + a]];
      if (fa < 0) continue;
      for (let b = 0; b < 10; b++) {
        const k = slot[a * 10 + b];
        if (k < 0) continue;
        const off = bm.colOff[k];
        for (let i = 0; i < 3; i++) {
          const base = ptr[red.start[fa] + i] + off;
          const row = (a * 3 + i) * 30 + b * 3;
          vals[base] += E[row];
          vals[base + 1] += E[row + 1];
          vals[base + 2] += E[row + 2];
        }
      }
    }
  };
  let volume = 0;
  let meshMass = 0; // t
  const grav = setup.gravity;
  const dT = (e: number, N: Float64Array): number => {
    let t = 0;
    for (let a = 0; a < 10; a++) t += N[a] * th!.T[tets[e * 10 + a]];
    return t - th!.ref;
  };
  for (let e = 0; e < ne; e++) {
    const p = partOf ? partOf[e] : 0;
    const lambda = lam[p], mu = muOf[p], rho = rhoOf[p], beta = betaOf[p];
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, gq[q]);
      if (!(det > 0)) throw new Error("the mesh has an inverted element: try a finer mesh");
      wq[q] = det * TET_W;
      volume += wq[q];
      meshMass += rho * wq[q];
      if (th && beta) {
        // The force of the thermal strain on each node: ∫ (3λ + 2μ) α ΔT ∇N_a.
        const s = beta * dT(e, QUAD[q].N) * wq[q];
        const G = gq[q];
        for (let a = 0; a < 10; a++) {
          const v = tets[e * 10 + a] * 3;
          fNode[v] += s * G[a * 3];
          fNode[v + 1] += s * G[a * 3 + 1];
          fNode[v + 2] += s * G[a * 3 + 2];
        }
      }
      if (grav) {
        for (let a = 0; a < 10; a++) {
          const v = tets[e * 10 + a] * 3;
          const s = QUAD[q].N[a] * wq[q] * rho;
          for (let c = 0; c < 3; c++) {
            fNode[v + c] += s * grav[c];
            fExt[v + c] += s * grav[c];
          }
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
    // The element mass, ρ ∫ N_a N_b on each axis, by the rule of degree 5.
    if (bmM) {
      me.fill(0);
      for (const q of QUAD5) {
        const w = gradients(nodes, tets, e, q.dN, g5) * q.w * rho;
        for (let a = 0; a < 10; a++) {
          const na = q.N[a] * w;
          for (let b = 0; b < 10; b++) me[a * 10 + b] += na * q.N[b];
        }
      }
      for (let a = 0; a < 10; a++)
        for (let b = 0; b < 10; b++) for (let i = 0; i < 3; i++) Me[(a * 3 + i) * 30 + b * 3 + i] = me[a * 10 + b];
    }
    // Most elements have only free and held nodes; the others go through the terms of their nodes.
    let plain = true;
    for (let a = 0; a < 10 && plain; a++) {
      const v = tets[e * 10 + a];
      if (own[v] < 0 && red.kind[v] !== 1) plain = false;
    }
    if (!plain) {
      const en = tets.subarray(e * 10, e * 10 + 10);
      addElement(bm, red, en, 10, Ke, rhs);
      if (bmM) addElement(bmM, red, en, 10, Me, unused);
      continue;
    }
    for (let a = 0; a < 10; a++) {
      const fa = own[tets[e * 10 + a]];
      for (let b = 0; b < 10; b++) {
        const fb = own[tets[e * 10 + b]];
        slot[a * 10 + b] = fa >= 0 && fb >= 0 ? slotOf(bm, fa, fb) : -1;
      }
    }
    addPlain(e, bm.A.val, Ke);
    if (bmM) addPlain(e, bmM.A.val, Me);
  }
  const rigidMass = rigid.reduce((s, r) => s + r.mass, 0);

  // Forces on faces, spread evenly over their area.
  const applied: V3 = grav ? [(meshMass + rigidMass) * grav[0], (meshMass + rigidMass) * grav[1], (meshMass + rigidMass) * grav[2]] : [0, 0, 0];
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
          const v = mesh.tris[t * 6 + a] * 3;
          for (let c = 0; c < 3; c++) {
            fNode[v + c] += N[a] * dA * tr[c];
            fExt[v + c] += N[a] * dA * tr[c];
          }
        }
      }
    }
  }
  const f3 = new Float64Array(3);
  for (let i = 0; i < nn; i++) {
    f3[0] = fNode[i * 3];
    f3[1] = fNode[i * 3 + 1];
    f3[2] = fNode[i * 3 + 2];
    if (f3[0] || f3[1] || f3[2]) addNodeForce(red, i, f3, rhs);
  }
  // The rigid bodies: their weight at the reference point, and forces at points of the bodies.
  rigid.forEach((r, k) => {
    const b = red.rigidBlock[k];
    if (b < 0 || !grav) return;
    for (let c = 0; c < 3; c++) rhs[red.start[b] + c] += r.mass * grav[c];
  });
  for (const l of setup.rigidLoads ?? []) {
    for (let c = 0; c < 3; c++) applied[c] += l.force[c];
    const b = red.rigidBlock[l.body];
    if (b < 0) continue;
    const r = rigid[l.body];
    const d: V3 = [l.at[0] - r.ref[0], l.at[1] - r.ref[1], l.at[2] - r.ref[2]];
    const m = cross3(d, l.force);
    for (let c = 0; c < 3; c++) {
      rhs[red.start[b] + c] += l.force[c];
      rhs[red.start[b] + 3 + c] += m[c];
    }
  }
  // The springs.
  const springK = springs.map((s) => {
    const A = red.rigidBlock[s.a];
    const B = s.b >= 0 ? red.rigidBlock[s.b] : -1;
    const sb = springBlocks(s, A >= 0 ? rigid[s.a].ref : null, B >= 0 ? rigid[s.b].ref : null);
    if (sb.aa) addBlock(bm, red, A, A, sb.aa, 6, 6);
    if (sb.bb) addBlock(bm, red, B, B, sb.bb, 6, 6);
    if (sb.ab) {
      addBlock(bm, red, A, B, sb.ab, 6, 6);
      const ba = new Float64Array(TW * TW);
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) ba[i * TW + j] = sb.ab[j * TW + i];
      addBlock(bm, red, B, A, ba, 6, 6);
    }
    return sb.K;
  });
  // The rigid bodies in the mass: m on the motion of the center of mass, the inertia on the turn.
  if (bmM)
    rigid.forEach((r, k) => {
      const b = red.rigidBlock[k];
      if (b < 0) return;
      const Y = new Float64Array(TW * TW);
      for (let c = 0; c < 3; c++) Y[c * TW + c] = r.mass;
      if (r.inertia) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) Y[(3 + i) * TW + 3 + j] = r.inertia[i * 3 + j];
      addBlock(bmM, red, b, b, Y, 6, 6);
    });
  return { red, A: bm.A, M: bmM ? bmM.A : null, rhs, fExt, applied, volume, meshMass, rigidMass, springK, lam, muOf, betaOf, dT };
}

/**
 * Where a solution that did not converge is stuck: the part (or rigid body) that holds the largest share of the last
 * residual. A part joined to the rest by a sliver of contact, almost free to move, shows there.
 */
function whereStuck(mesh: FEMesh, red: Reduction, r: Float64Array, names: { parts: string[]; rigid: string[] }): string {
  const np = names.parts.length;
  const share = new Float64Array(np + names.rigid.length);
  const nodePart = new Int32Array(mesh.nodes.length / 3).fill(-1);
  const ne = mesh.tets.length / 10;
  for (let e = 0; e < ne; e++) for (let a = 0; a < 10; a++) nodePart[mesh.tets[e * 10 + a]] = mesh.part ? mesh.part[e] : 0;
  const sq = (b: number) => {
    let s = 0;
    for (let k = red.start[b]; k < red.start[b + 1]; k++) s += r[k] * r[k];
    return s;
  };
  for (let i = 0; i < nodePart.length; i++) if (red.own[i] >= 0 && nodePart[i] >= 0 && red.kind[i] === 0) share[nodePart[i]] += sq(red.own[i]);
  red.rigidBlock.forEach((b, k) => {
    if (b >= 0) share[np + k] += sq(b);
  });
  let total = 0, top = -1;
  share.forEach((s, k) => {
    total += s;
    if (top < 0 || s > share[top]) top = k;
  });
  if (!(total > 0) || top < 0) return "";
  const name = top < np ? names.parts[top] : names.rigid[top - np];
  return `; ${Math.round((100 * share[top]) / total)}% of the residual lies in ${name}, which may be held by a sliver of contact`;
}

/** Solve the study on the mesh. `onStep` hears of each step of the solution. */
export function solveFE(mesh: FEMesh, setup: FESetup, onStep?: (what: string, k?: number, rel?: number) => void): FEResult {
  const t0 = performance.now();
  const { nodes, tets } = mesh;
  const nn = nodes.length / 3;
  const ne = tets.length / 10;
  const rigid = setup.links?.rigid ?? [];
  const springs = setup.links?.springs ?? [];
  const th = setup.thermal;
  const partOf = mesh.part;
  const grav = setup.gravity;
  const { red, A, rhs, fExt, applied, volume, meshMass, rigidMass, springK, lam, muOf, betaOf, dT } = assembleModel(mesh, setup, false, onStep);
  const n = red.start[red.blocks];
  const mass = (meshMass + rigidMass) * 1000; // t to kg
  const gq = [new Float64Array(30)];
  const t1 = performance.now();

  // The solution: conjugate gradients with the multigrid, the rigid-body motions as the near-null vectors.
  onStep?.("prepare");
  const nul = nearNull(red, nodes, rigid);
  const mg = multigrid(A, red.start, nul.B, nul.k, setup.multigrid);
  const tSetup = performance.now();
  onStep?.("solve");
  let sol: ReturnType<typeof conjugateGradient>;
  try {
    sol = conjugateGradient(A, rhs, (r, z) => mg.apply(r, z), setup.tol ?? 1e-6, setup.maxSteps ?? 2000, (k, rel) => onStep?.("solve", k, rel));
  } catch (err: any) {
    if (err?.r && setup.names) err.message += whereStuck(mesh, red, err.r, setup.names);
    throw err;
  }
  const t2 = performance.now();

  // Results: displacements, the motion of the rigid bodies, stresses at the nodes, the reactions and the probed faces.
  const u = expand(red, nn, sol.x);
  const bodies = rigid.map((r, k) => {
    const b = red.rigidBlock[k];
    const q = b >= 0 ? sol.x.subarray(red.start[b], red.start[b] + 6) : new Float64Array(6);
    return { displacement: [q[0], q[1], q[2]] as V3, rotation: [q[3], q[4], q[5]] as V3, center: r.ref.slice() as V3 };
  });
  const stressSum = new Float64Array(nn);
  const stressCount = new Int32Array(nn);
  const fInt = new Float64Array(nn * 3); // ∫ σ ∇N_a: the force each node takes from the elements
  const ue = new Float64Array(30);
  for (let e = 0; e < ne; e++) {
    const p = partOf ? partOf[e] : 0;
    const lambda = lam[p], mu = muOf[p], beta = betaOf[p];
    for (let a = 0; a < 10; a++) for (let c = 0; c < 3; c++) ue[a * 3 + c] = u[tets[e * 10 + a] * 3 + c];
    for (let q = 0; q < 4; q++) {
      const det = gradients(nodes, tets, e, QUAD[q].dN, gq[0]);
      const G = gq[0];
      const w = det * TET_W;
      const s = stressAt(G, ue, lambda, mu, th && beta ? beta * dT(e, QUAD[q].N) : 0);
      for (let a = 0; a < 10; a++) {
        const v = tets[e * 10 + a] * 3;
        const ax = G[a * 3], ay = G[a * 3 + 1], az = G[a * 3 + 2];
        fInt[v] += w * (s[0] * ax + s[3] * ay + s[5] * az);
        fInt[v + 1] += w * (s[3] * ax + s[1] * ay + s[4] * az);
        fInt[v + 2] += w * (s[5] * ax + s[4] * ay + s[2] * az);
      }
    }
    for (let a = 0; a < 10; a++) {
      gradients(nodes, tets, e, AT_NODES[a].dN, gq[0]);
      const s = stressAt(gq[0], ue, lambda, mu, th && beta ? beta * (th.T[tets[e * 10 + a]] - th.ref) : 0);
      const vm = Math.sqrt(0.5 * ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) + 3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2));
      const v = tets[e * 10 + a];
      stressSum[v] += vm;
      stressCount[v]++;
    }
  }
  // The supports take the residual of the nodes they hold (internal less applied force), passed through ties and
  // rigid bodies; a held rigid body also takes its own weight, and a spring to the ground its own force.
  for (let k = 0; k < nn * 3; k++) fInt[k] -= fExt[k];
  const reaction: V3 = [0, 0, 0];
  for (const [s, f] of supportForces(red, nn, fInt)) {
    for (let c = 0; c < 3; c++) reaction[c] += f[c];
    if (s < nn) continue;
    // A held rigid body: the support also carries the body's weight and the forces put on the body.
    if (grav) for (let c = 0; c < 3; c++) reaction[c] -= rigid[s - nn].mass * grav[c];
    for (const l of setup.rigidLoads ?? []) if (l.body === s - nn) for (let c = 0; c < 3; c++) reaction[c] -= l.force[c];
  }
  springs.forEach((s, k) => {
    if (s.b >= 0) return;
    const m = bodies[s.a];
    const d: V3 = [s.at[0] - m.center[0], s.at[1] - m.center[1], s.at[2] - m.center[2]];
    const tc = cross3(m.rotation, d);
    const ua: V3 = [m.displacement[0] + tc[0], m.displacement[1] + tc[1], m.displacement[2] + tc[2]];
    const K = springK[k];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) reaction[i] -= K[i * 3 + j] * ua[j];
  });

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
    reaction,
    probes,
    rigid: bodies,
    surface,
  };
}

/** A mode of the held model, with the shape scaled so that the largest motion of a node is MODE_SCALE. */
export interface ModeShape {
  /** Hz. */
  frequency: number;
  /** The effective mass of the mode along x, y and z, as a share of the mass of the model. */
  share: V3;
  probes: ProbeResult[];
  /** The motion of each rigid body in the mode. */
  rigid: { displacement: V3; rotation: V3; center: V3 }[];
}

export interface ModesResult {
  nodes: number;
  elements: number;
  unknowns: number;
  /** The steps of the eigen-solver. */
  iterations: number;
  levels: number;
  complexity: number;
  times: { assemble: number; setup: number; solve: number; results: number };
  volume: number;
  /** kg. */
  mass: number;
  /** Whether each mode met the tolerance of the eigen-solver. */
  converged: boolean;
  modes: ModeShape[];
  /** The boundary for display, with the shape of each mode. */
  surface: DisplaySurface;
}

/** The largest motion of a node in a mode shape as reported, mm: shapes are scaled to 1 µm. */
export const MODE_SCALE = 1e-3;

/**
 * The relative residual at which a mode counts as found. On a camera hub of 600,000 unknowns, modes found to 1e-3
 * and to 1e-4 differ by 1e-5 in frequency and by less than 1% in the tilts of probed faces; 1e-3 takes 97 steps of
 * the eigen-solver, 1e-4 takes 128 and 1e-6 takes ≈ 175.
 */
export const MODES_TOL = 1e-3;

/**
 * The lowest `count` modes of the held model: K x = ω² M x, with the mass of the elements (consistent, by the rule of
 * degree 5) and of the rigid bodies (mass and inertia). Loads, gravity and heat play no part.
 */
export function solveModes(mesh: FEMesh, setup: FESetup, count: number, onStep?: (what: string, k?: number, rel?: number) => void): ModesResult {
  const t0 = performance.now();
  const nn = mesh.nodes.length / 3;
  const rigid = setup.links?.rigid ?? [];
  const { red, A, M: Mfull, volume, meshMass, rigidMass } = assembleModel(mesh, { ...setup, gravity: null, loads: [], thermal: undefined, rigidLoads: [] }, true, onStep);
  const n = red.start[red.blocks];
  const total = meshMass + rigidMass;
  if (!(total > 0) || !Mfull) throw new Error("the model has no mass: give the parts a density");
  const M = dropZeros(Mfull);
  const t1 = performance.now();
  onStep?.("prepare");
  const nul = nearNull(red, mesh.nodes, rigid);
  const mg = multigrid(A, red.start, nul.B, nul.k, setup.multigrid);
  const tSetup = performance.now();
  onStep?.("modes");
  // The start: the static shapes under the mass pushed along each rigid motion (gravity along x, y, z and its turns).
  const column = (k: number) => {
    const v = new Float64Array(n);
    for (let i = 0; i < n; i++) v[i] = nul.B[i * nul.k + k];
    return v;
  };
  const massOf = (v: Float64Array) => {
    const f = new Float64Array(n);
    matVec(M, v, f);
    return f;
  };
  const start = Array.from({ length: nul.k }, (_, k) => {
    const z = new Float64Array(n);
    mg.apply(massOf(column(k)), z);
    return z;
  });
  const eig = lowestModes(A, M, Math.min(count, Math.floor(n / 4)), (r, z) => mg.apply(r, z), { start, tol: setup.modesTol ?? MODES_TOL, maxSteps: setup.modesSteps, onStep: (k, worst) => onStep?.("modes", k, worst) });
  const t2 = performance.now();

  // The effective mass along each axis: (xᵀ M r)² for the rigid translation r, with xᵀ M x = 1.
  const pushes = [0, 1, 2].map((k) => massOf(column(k)));
  const dot = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  };
  const shapes: Float64Array[] = [];
  const modes: ModeShape[] = eig.vectors.map((x, k) => {
    const u = expand(red, nn, x);
    let top = 0;
    for (let i = 0; i < nn; i++) top = Math.max(top, Math.hypot(u[i * 3], u[i * 3 + 1], u[i * 3 + 2]));
    rigid.forEach((_, j) => {
      const b = red.rigidBlock[j];
      if (b >= 0) top = Math.max(top, Math.hypot(x[red.start[b]], x[red.start[b] + 1], x[red.start[b] + 2]));
    });
    const s = top > 0 ? MODE_SCALE / top : 1;
    for (let i = 0; i < u.length; i++) u[i] *= s;
    shapes.push(u);
    const share = pushes.map((p) => dot(x, p) ** 2 / total) as V3;
    const bodies = rigid.map((r, j) => {
      const b = red.rigidBlock[j];
      const q = b >= 0 ? x.subarray(red.start[b], red.start[b] + 6) : new Float64Array(6);
      return { displacement: [q[0] * s, q[1] * s, q[2] * s] as V3, rotation: [q[3] * s, q[4] * s, q[5] * s] as V3, center: r.ref.slice() as V3 };
    });
    return { frequency: Math.sqrt(Math.max(eig.values[k], 0)) / (2 * Math.PI), share, probes: setup.probes.map((sf) => probeMotion(mesh, new Set(sf), u)), rigid: bodies };
  });
  const surface = boundaryForDisplay(mesh, shapes[0] ?? null, null, null);
  surface.modes = shapes.map((u, k) => (k === 0 ? surface.displacement! : displayField(mesh, u)));
  const t3 = performance.now();
  return {
    nodes: nn,
    elements: mesh.tets.length / 10,
    unknowns: n,
    iterations: eig.iterations,
    levels: mg.levels.length,
    complexity: mg.complexity,
    times: { assemble: t1 - t0, setup: tSetup - t1, solve: t2 - tSetup, results: t3 - t2 },
    volume,
    mass: total * 1000,
    converged: eig.converged,
    modes,
    surface,
  };
}

const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * Each part of the model must reach a support (a held face, a held rigid body, a spring to the ground) through the
 * parts and bodies it is joined to; a part that does not would be free to move. The names, where given, go in the message.
 */
function checkConnected(mesh: FEMesh, held: Uint8Array, links: Links, names?: FESetup["names"]): void {
  let np = 1;
  if (mesh.part) for (let e = 0; e < mesh.part.length; e++) np = Math.max(np, mesh.part[e] + 1);
  const rigid = links.rigid ?? [];
  const nr = rigid.length;
  const up = Array.from({ length: np + nr + 1 }, (_, i) => i); // the last is the ground
  const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
  const join = (a: number, b: number) => {
    up[find(a)] = find(b);
  };
  const G = np + nr;
  const nodePart = new Int32Array(mesh.nodes.length / 3).fill(-1);
  const ne = mesh.tets.length / 10;
  for (let e = 0; e < ne; e++) for (let a = 0; a < 10; a++) nodePart[mesh.tets[e * 10 + a]] = mesh.part ? mesh.part[e] : 0;
  for (let i = 0; i < held.length; i++) if (held[i] && nodePart[i] >= 0) join(nodePart[i], G);
  for (const t of links.ties ?? []) for (const m of t.masters) if (nodePart[t.node] >= 0 && nodePart[m] >= 0) join(nodePart[t.node], nodePart[m]);
  rigid.forEach((r, k) => {
    if (r.held) join(np + k, G);
    for (const i of r.nodes) if (nodePart[i] >= 0) join(np + k, nodePart[i]);
  });
  for (const s of links.springs ?? []) join(np + s.a, s.b >= 0 ? np + s.b : G);
  const loose: string[] = [];
  const places: number[] = []; // the placements of the study that nothing holds, for a remedy offered with the message
  for (let p = 0; p < np; p++)
    if (find(p) !== find(G)) {
      loose.push(names?.parts[p] ?? `part ${p + 1}`);
      if (names?.places) places.push(names.places.parts[p]);
    }
  for (let k = 0; k < nr; k++)
    if (find(np + k) !== find(G)) {
      loose.push(names?.rigid[k] ?? `rigid body ${k + 1}`);
      if (names?.places) places.push(...names.places.rigid[k]);
    }
  if (loose.length) {
    // Names with commas in them are kept apart by semicolons.
    const sep = loose.some((n) => n.includes(",")) ? "; " : ", ";
    const list = loose.length > 4 ? `${loose.slice(0, 4).join(sep)} and ${loose.length - 4} more` : loose.join(sep);
    const one = loose.length === 1;
    const msg = np + nr > 1 ? `nothing holds ${list}. Hold a face of ${one ? "the part" : "one of the parts"} or of a part that touches ${one ? "the part" : "any of the parts"}, or leave ${one ? "the part" : "the parts"} out` : "no face is held fixed";
    throw Object.assign(new Error(msg), places.length ? { loose: places } : {});
  }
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
  /** 1 at the vertices of rigid parts and springs, which have no stress or temperature (an assembly, fekernel.ts). */
  plain?: Uint8Array;
  /** A study of the modes: the shape of each mode at the vertices (`displacement` is the first). */
  modes?: Float32Array[];
}

/** The vertex for display of each node on the boundary (−1 for a node inside), and the number of vertices. */
function displayIndex(mesh: FEMesh): { sIndex: Int32Array; ns: number } {
  const sIndex = new Int32Array(mesh.nodes.length / 3).fill(-1);
  let ns = 0;
  for (let k = 0; k < mesh.tris.length; k++) if (sIndex[mesh.tris[k]] < 0) sIndex[mesh.tris[k]] = ns++;
  return { sIndex, ns };
}

/** A field of three values per node (a mode shape) at the vertices of boundaryForDisplay. */
export function displayField(mesh: FEMesh, u: Float64Array): Float32Array {
  const { sIndex, ns } = displayIndex(mesh);
  const out = new Float32Array(ns * 3);
  for (let i = 0; i < sIndex.length; i++) {
    const v = sIndex[i];
    if (v >= 0) for (let c = 0; c < 3; c++) out[v * 3 + c] = u[i * 3 + c];
  }
  return out;
}

/** Each 6-node boundary triangle as four linear ones over the boundary nodes, with the fields given (per mesh node). */
export function boundaryForDisplay(mesh: FEMesh, u: Float64Array | null, stress: Float64Array | null, T: Float64Array | null): DisplaySurface {
  const nn = mesh.nodes.length / 3;
  const nt = mesh.triSurface.length;
  const { sIndex, ns } = displayIndex(mesh);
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
