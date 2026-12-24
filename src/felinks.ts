// The unknowns of a finite-element model of parts joined together (fekernel.ts). A node of the mesh may be free (its
// own unknowns), held, bonded to the face of another part (a tie: the node follows the point of that face it lies on),
// or carried by a rigid body (six unknowns: the motion of the body's reference point and its turn, small and in
// radians). The motion of each node is a short sum of terms, each an unknown block times a matrix: u = T x. The
// stiffness of the free model K becomes Tᵀ K T, which this file assembles block by block. Springs join two rigid
// bodies, or a rigid body and the ground.
//
// The same terms serve the heat study (dim 1): a tie then gives the temperature of the bonded node, and a held node
// stands for its fixed temperature. Rigid bodies and springs take no part in the heat study.
import { f64, i32 } from "./fepool.ts";
import type { V3 } from "./model.ts";
import type { CSR } from "./fesolve.ts";

/** A node of one part bonded to a face of another: the node follows the point of the face, x_s = Σ w_k x_{m_k}. */
export interface Tie {
  node: number;
  masters: number[];
  weights: number[];
}

/**
 * A rigid body: the motion of its reference point (the center of mass) and its turn. The nodes it carries move with
 * the body. A held body does not move. The mass is in tonnes (the unit of mass of the model); the inertia about the
 * reference point (3 × 3 by rows, t·mm², in the axes of the model) counts in a study of the modes.
 */
export interface RigidBody {
  ref: V3;
  nodes: number[];
  mass: number;
  held: boolean;
  inertia?: number[];
}

/** A spring between two rigid bodies (b = −1: the ground) at the point `at`: `axial` N/mm along `axis` (unit), `shear` N/mm across. */
export interface Spring {
  a: number;
  b: number;
  at: V3;
  axis: V3;
  axial: number;
  shear: number;
}

export interface Links {
  ties?: Tie[];
  rigid?: RigidBody[];
  springs?: Spring[];
}

/** Columns of a term's matrix: up to six (a rigid body), stored six wide whatever the block. */
export const TW = 6;

/**
 * The motion of each node in terms of the unknowns. A free node is its own block (`own`). Any other node has terms:
 * block ≥ 0 an unknown block, block −1 a support (a held node, `sup` = the node; or a held rigid body, `sup` = nn + the
 * body), each with a matrix of `dim` rows and TW columns.
 */
export interface Reduction {
  dim: number;
  blocks: number;
  /** The first unknown of each block; start[blocks] is the number of unknowns. */
  start: Int32Array;
  own: Int32Array;
  ptr: Int32Array;
  block: Int32Array;
  sup: Int32Array;
  M: Float64Array;
  /** The block of each rigid body, or −1 for a held body. */
  rigidBlock: Int32Array;
  /** How the node is joined: 0 free, 1 held, 2 carried by a rigid body, 3 tied. */
  kind: Uint8Array;
}

interface Term {
  block: number;
  sup: number;
  M: Float64Array;
}

/** The matrix that takes a rigid body's motion to the motion of a point d from its reference: u = u_ref + θ × d. */
export function rigidMatrix(d: V3, out = new Float64Array(3 * TW)): Float64Array {
  out.fill(0);
  out[0] = 1;
  out[TW + 1] = 1;
  out[2 * TW + 2] = 1;
  // θ × d = (θy dz − θz dy, θz dx − θx dz, θx dy − θy dx)
  out[4] = d[2];
  out[5] = -d[1];
  out[TW + 3] = -d[2];
  out[TW + 5] = d[0];
  out[2 * TW + 3] = d[1];
  out[2 * TW + 4] = -d[0];
  return out;
}

/** The unknowns of the model: `held` marks the held nodes. */
export function reduce(nodes: Float64Array, dim: 1 | 3, held: Uint8Array, links: Links = {}): Reduction {
  const nn = nodes.length / 3;
  const kind = new Uint8Array(nn);
  for (let i = 0; i < nn; i++) if (held[i]) kind[i] = 1;
  const rigid = dim === 3 ? (links.rigid ?? []) : [];
  const rigidOf = new Int32Array(nn).fill(-1);
  rigid.forEach((r, k) => {
    for (const i of r.nodes) if (kind[i] === 0) {
      kind[i] = 2;
      rigidOf[i] = k;
    }
  });
  const tieOf = new Int32Array(nn).fill(-1);
  (links.ties ?? []).forEach((t, k) => {
    if (kind[t.node] === 0) {
      kind[t.node] = 3;
      tieOf[t.node] = k;
    }
  });
  const own = new Int32Array(nn).fill(-1);
  const size: number[] = [];
  for (let i = 0; i < nn; i++) if (kind[i] === 0) {
    own[i] = size.length;
    size.push(dim);
  }
  const rigidBlock = new Int32Array(rigid.length).fill(-1);
  rigid.forEach((r, k) => {
    if (!r.held) {
      rigidBlock[k] = size.length;
      size.push(6);
    }
  });

  // The terms of each node that is not free; a tie takes the terms of its masters, weighted.
  const terms: (Term[] | null)[] = new Array(nn).fill(null);
  const state = new Uint8Array(nn); // ties: 1 being resolved, 2 resolved
  const identity = (w: number): Float64Array => {
    const M = new Float64Array(dim * TW);
    for (let r = 0; r < dim; r++) M[r * TW + r] = w;
    return M;
  };
  const termsOf = (i: number): Term[] => {
    if (own[i] >= 0) return [{ block: own[i], sup: -1, M: identity(1) }];
    if (terms[i]) return terms[i]!;
    if (kind[i] === 1) return (terms[i] = [{ block: -1, sup: i, M: identity(1) }]);
    if (kind[i] === 2) {
      const k = rigidOf[i];
      const r = rigid[k];
      const M = rigidMatrix([nodes[i * 3] - r.ref[0], nodes[i * 3 + 1] - r.ref[1], nodes[i * 3 + 2] - r.ref[2]]);
      return (terms[i] = [{ block: rigidBlock[k], sup: rigidBlock[k] < 0 ? nn + k : -1, M }]);
    }
    // A tie. A chain of ties that comes back to this node is cut here: the node becomes free.
    state[i] = 1;
    const t = links.ties![tieOf[i]];
    const merged = new Map<string, Term>();
    let loop = false;
    for (let k = 0; k < t.masters.length && !loop; k++) {
      const m = t.masters[k];
      if (state[m] === 1) {
        loop = true;
        break;
      }
      for (const q of termsOf(m)) {
        const key = q.block >= 0 ? `b${q.block}` : `s${q.sup}`;
        let into = merged.get(key);
        if (!into) merged.set(key, (into = { block: q.block, sup: q.sup, M: new Float64Array(dim * TW) }));
        const w = t.weights[k];
        for (let j = 0; j < dim * TW; j++) into.M[j] += w * q.M[j];
      }
    }
    state[i] = 2;
    if (loop) {
      kind[i] = 0;
      own[i] = size.length;
      size.push(dim);
      return termsOf(i);
    }
    return (terms[i] = [...merged.values()]);
  };
  for (let i = 0; i < nn; i++) if (kind[i] !== 0) termsOf(i);

  const ptr = new Int32Array(nn + 1);
  for (let i = 0; i < nn; i++) ptr[i + 1] = ptr[i] + (own[i] >= 0 ? 0 : terms[i]!.length);
  const nt = ptr[nn];
  const block = new Int32Array(nt);
  const sup = new Int32Array(nt);
  const M = new Float64Array(nt * dim * TW);
  for (let i = 0; i < nn; i++) {
    if (own[i] >= 0) continue;
    terms[i]!.forEach((q, j) => {
      const at = ptr[i] + j;
      block[at] = q.block;
      sup[at] = q.sup;
      M.set(q.M, at * dim * TW);
    });
  }
  const start = new Int32Array(size.length + 1);
  for (let b = 0; b < size.length; b++) start[b + 1] = start[b] + size[b];
  return { dim, blocks: size.length, start, own, ptr, block, sup, M, rigidBlock, kind };
}

/** The unknown blocks the node moves with (none for a held node). */
export function blocksOf(red: Reduction, i: number, out: number[]): void {
  if (red.own[i] >= 0) {
    out.push(red.own[i]);
    return;
  }
  for (let t = red.ptr[i]; t < red.ptr[i + 1]; t++) if (red.block[t] >= 0) out.push(red.block[t]);
}

/** The matrix Tᵀ K T in compressed rows, the rows of each block sharing their columns, with the place of each pair of blocks. */
export interface BlockMatrix {
  A: CSR;
  /** The neighbors of each block, sorted: nb[nbPtr[B]] to nb[nbPtr[B + 1] − 1]. */
  nbPtr: Int32Array;
  nb: Int32Array;
  /** For each neighbor entry, the first column of the neighbor's block in the rows of the block. */
  colOff: Int32Array;
}

/**
 * The pattern of the matrix from groups of blocks that couple (`cliques`: the blocks of an element, of a spring): two
 * blocks are neighbors when a group holds both. The values start at zero.
 */
export function blockPattern(red: Reduction, cliquePtr: Int32Array, cliques: Int32Array): BlockMatrix {
  const nb0 = red.blocks;
  const nc = cliquePtr.length - 1;
  const count = new Int32Array(nb0 + 1);
  for (let k = 0; k < cliques.length; k++) count[cliques[k] + 1]++;
  for (let b = 0; b < nb0; b++) count[b + 1] += count[b];
  const cliqueOf = new Int32Array(cliques.length);
  const fill = count.slice(0, nb0);
  for (let c = 0; c < nc; c++) for (let k = cliquePtr[c]; k < cliquePtr[c + 1]; k++) cliqueOf[fill[cliques[k]]++] = c;
  const nbPtr = new Int32Array(nb0 + 1);
  const chunks: Int32Array[] = new Array(nb0);
  const stamp = new Int32Array(nb0).fill(-1);
  const buf: number[] = [];
  for (let b = 0; b < nb0; b++) {
    buf.length = 0;
    for (let p = count[b]; p < count[b + 1]; p++) {
      const c = cliqueOf[p];
      for (let k = cliquePtr[c]; k < cliquePtr[c + 1]; k++) {
        const j = cliques[k];
        if (stamp[j] !== b) {
          stamp[j] = b;
          buf.push(j);
        }
      }
    }
    if (stamp[b] !== b) buf.push(b); // a block in no group still has its diagonal
    buf.sort((x, y) => x - y);
    chunks[b] = Int32Array.from(buf);
    nbPtr[b + 1] = nbPtr[b] + buf.length;
  }
  const nb = new Int32Array(nbPtr[nb0]);
  const colOff = new Int32Array(nbPtr[nb0]);
  const { start } = red;
  const n = start[nb0];
  const ptr = i32(n + 1);
  for (let b = 0; b < nb0; b++) {
    nb.set(chunks[b], nbPtr[b]);
    let w = 0;
    for (let k = nbPtr[b]; k < nbPtr[b + 1]; k++) {
      colOff[k] = w;
      const j = nb[k];
      w += start[j + 1] - start[j];
    }
    for (let r = start[b]; r < start[b + 1]; r++) ptr[r + 1] = ptr[r] + w;
  }
  const col = i32(ptr[n]);
  for (let b = 0; b < nb0; b++) {
    for (let r = start[b]; r < start[b + 1]; r++) {
      let p = ptr[r];
      for (let k = nbPtr[b]; k < nbPtr[b + 1]; k++) {
        const j = nb[k];
        for (let c = start[j]; c < start[j + 1]; c++) col[p++] = c;
      }
    }
  }
  // In shared memory, for the threads of the solvers (fepool.ts).
  return { A: { n, m: n, ptr, col, val: f64(ptr[n]) }, nbPtr, nb, colOff };
}

/** The neighbor entry of block C among the neighbors of block B. */
export function slotOf(bm: BlockMatrix, B: number, C: number): number {
  let lo = bm.nbPtr[B];
  let hi = bm.nbPtr[B + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = bm.nb[mid];
    if (v === C) return mid;
    if (v < C) lo = mid + 1;
    else hi = mid - 1;
  }
  throw new Error("the matrix lacks an entry");
}

/** Add Y (rows of block B by columns of block C, `rows` × `cols`, row stride TW) into the matrix. */
export function addBlock(bm: BlockMatrix, red: Reduction, B: number, C: number, Y: Float64Array, rows: number, cols: number): void {
  const k = slotOf(bm, B, C);
  const { ptr, val } = bm.A;
  const off = bm.colOff[k];
  const r0 = red.start[B];
  for (let i = 0; i < rows; i++) {
    const base = ptr[r0 + i] + off;
    for (let j = 0; j < cols; j++) val[base + j] += Y[i * TW + j];
  }
}

const blockSize = (red: Reduction, B: number) => red.start[B + 1] - red.start[B];

/**
 * The terms of node i as (block, sup, matrix offset into M, or −1 for the identity of a free node). Calls `visit` once
 * for each term.
 */
export function eachTerm(red: Reduction, i: number, visit: (block: number, sup: number, M: Float64Array | null, at: number) => void): void {
  if (red.own[i] >= 0) {
    visit(red.own[i], -1, null, 0);
    return;
  }
  const s = red.dim * TW;
  for (let t = red.ptr[i]; t < red.ptr[i + 1]; t++) visit(red.block[t], red.sup[t], red.M, t * s);
}

/**
 * Add an element matrix Ke over the nodes `en` (m nodes, dim each; Ke is (m·dim)² by rows) through the terms of its
 * nodes. Where the column term is a support with a known value (`value`: the held temperature of the heat study), the
 * product goes to the right side instead.
 */
export function addElement(bm: BlockMatrix, red: Reduction, en: ArrayLike<number>, m: number, Ke: Float64Array, rhs: Float64Array, value?: (sup: number) => number): void {
  const d = red.dim;
  const n = m * d;
  const X = new Float64Array(d * TW);
  const Y = new Float64Array(TW * TW);
  const ident = new Float64Array(d * TW);
  for (let r = 0; r < d; r++) ident[r * TW + r] = 1;
  const Mof = (M: Float64Array | null, at: number) => (M ? M.subarray(at, at + d * TW) : ident);
  for (let a = 0; a < m; a++) {
    eachTerm(red, en[a], (Ba, _sa, MA, atA) => {
      if (Ba < 0) return;
      const Ma = Mof(MA, atA);
      const bsA = blockSize(red, Ba);
      for (let b = 0; b < m; b++) {
        eachTerm(red, en[b], (Bb, sb, MB, atB) => {
          const Mb = Mof(MB, atB);
          const bsB = Bb >= 0 ? blockSize(red, Bb) : TW;
          // X = K_ab Mb (d × bsB), then Y = Maᵀ X (bsA × bsB).
          X.fill(0);
          for (let i = 0; i < d; i++)
            for (let k = 0; k < d; k++) {
              const kik = Ke[(a * d + i) * n + b * d + k];
              if (kik === 0) continue;
              for (let j = 0; j < bsB; j++) X[i * TW + j] += kik * Mb[k * TW + j];
            }
          if (Bb >= 0) {
            Y.fill(0);
            for (let i = 0; i < bsA; i++) for (let j = 0; j < bsB; j++) {
              let s = 0;
              for (let k = 0; k < d; k++) s += Ma[k * TW + i] * X[k * TW + j];
              Y[i * TW + j] = s;
            }
            addBlock(bm, red, Ba, Bb, Y, bsA, bsB);
          } else if (value) {
            // A support with a known value v: K_ab Mb v moves to the right side (the value is a scalar per support; d = 1).
            const v = value(sb);
            if (v === 0) return;
            for (let i = 0; i < bsA; i++) {
              let s = 0;
              for (let k = 0; k < d; k++) s += Ma[k * TW + i] * X[k * TW] * v;
              rhs[red.start[Ba] + i] -= s;
            }
          }
        });
      }
    });
  }
}

/** Add the force f (dim values) at node i to the right side, through the node's terms: rhs += Mᵀ f. */
export function addNodeForce(red: Reduction, i: number, f: ArrayLike<number>, rhs: Float64Array): void {
  const d = red.dim;
  eachTerm(red, i, (B, _s, M, at) => {
    if (B < 0) return;
    const s0 = red.start[B];
    if (!M) {
      for (let c = 0; c < d; c++) rhs[s0 + c] += f[c];
      return;
    }
    const bs = blockSize(red, B);
    for (let j = 0; j < bs; j++) {
      let s = 0;
      for (let r = 0; r < d; r++) s += M[at + r * TW + j] * f[r];
      rhs[s0 + j] += s;
    }
  });
}

/** The value at each node (dim per node) from the unknowns x; a support takes `value(sup)` (a held temperature), else 0. */
export function expand(red: Reduction, nn: number, x: Float64Array, value?: (sup: number) => number): Float64Array {
  const d = red.dim;
  const out = new Float64Array(nn * d);
  for (let i = 0; i < nn; i++) {
    eachTerm(red, i, (B, sup, M, at) => {
      if (B < 0) {
        if (!value) return;
        const v = value(sup);
        if (M) for (let r = 0; r < d; r++) out[i * d + r] += M[at + r * TW] * v;
        return;
      }
      const s0 = red.start[B];
      if (!M) {
        for (let r = 0; r < d; r++) out[i * d + r] += x[s0 + r];
        return;
      }
      const bs = blockSize(red, B);
      for (let r = 0; r < d; r++) {
        let s = 0;
        for (let j = 0; j < bs; j++) s += M[at + r * TW + j] * x[s0 + j];
        out[i * d + r] += s;
      }
    });
  }
  return out;
}

/**
 * The force (or heat) that each support takes: the residual r at each node (dim per node: internal less applied)
 * passed through the terms that are supports, Mᵀ r, summed by support. Returns the first `dim` components per support
 * (a held rigid body's force, not its moment).
 */
export function supportForces(red: Reduction, nn: number, r: Float64Array): Map<number, Float64Array> {
  const d = red.dim;
  const out = new Map<number, Float64Array>();
  for (let i = 0; i < nn; i++) {
    if (red.own[i] >= 0) continue;
    for (let t = red.ptr[i]; t < red.ptr[i + 1]; t++) {
      if (red.block[t] >= 0) continue;
      const s = red.sup[t];
      let acc = out.get(s);
      if (!acc) out.set(s, (acc = new Float64Array(d)));
      const at = t * d * TW;
      for (let j = 0; j < d; j++) {
        let v = 0;
        for (let k = 0; k < d; k++) v += red.M[at + k * TW + j] * r[i * d + k];
        acc[j] += v;
      }
    }
  }
  return out;
}

/**
 * The stiffness of a spring as matrices on its two bodies: the motion of the point `at` on body x is G_x q_x with
 * G_x = [I, −[at − ref_x]×]; the stretch δ = G_b q_b − G_a q_a; K = axial e eᵀ + shear (I − e eᵀ). Returns K_aa,
 * K_ab, K_bb (6 × 6, rows by TW), each null where the body is held or the ground.
 */
export function springBlocks(s: Spring, refA: V3 | null, refB: V3 | null): { aa: Float64Array | null; ab: Float64Array | null; bb: Float64Array | null; K: Float64Array } {
  const e = s.axis;
  const K = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) K[i * 3 + j] = s.axial * e[i] * e[j] + s.shear * ((i === j ? 1 : 0) - e[i] * e[j]);
  const G = (ref: V3) => rigidMatrix([s.at[0] - ref[0], s.at[1] - ref[1], s.at[2] - ref[2]]);
  const prod = (Ga: Float64Array, Gb: Float64Array, sign: number) => {
    const out = new Float64Array(TW * TW);
    for (let i = 0; i < 6; i++)
      for (let j = 0; j < 6; j++) {
        let v = 0;
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) v += Ga[p * TW + i] * K[p * 3 + q] * Gb[q * TW + j];
        out[i * TW + j] = sign * v;
      }
    return out;
  };
  const Ga = refA ? G(refA) : null;
  const Gb = refB ? G(refB) : null;
  return { aa: Ga ? prod(Ga, Ga, 1) : null, ab: Ga && Gb ? prod(Ga, Gb, -1) : null, bb: Gb ? prod(Gb, Gb, 1) : null, K };
}

/** The near-null vectors of the blocks for the multigrid: the six rigid motions of the whole model (dim 3), or ones (dim 1). */
export function nearNull(red: Reduction, nodes: Float64Array, rigid: RigidBody[]): { B: Float64Array; k: number } {
  const n = red.start[red.blocks];
  if (red.dim === 1) return { B: new Float64Array(n).fill(1), k: 1 };
  const nn = nodes.length / 3;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < nn; i++) {
    cx += nodes[i * 3];
    cy += nodes[i * 3 + 1];
    cz += nodes[i * 3 + 2];
  }
  cx /= nn || 1;
  cy /= nn || 1;
  cz /= nn || 1;
  const B = new Float64Array(n * 6);
  const point = (row: number, x: number, y: number, z: number) => {
    const rows = [
      [1, 0, 0, 0, z, -y],
      [0, 1, 0, -z, 0, x],
      [0, 0, 1, y, -x, 0],
    ];
    for (let c = 0; c < 3; c++) B.set(rows[c], (row + c) * 6);
  };
  for (let i = 0; i < nn; i++) if (red.own[i] >= 0) point(red.start[red.own[i]], nodes[i * 3] - cx, nodes[i * 3 + 1] - cy, nodes[i * 3 + 2] - cz);
  rigid.forEach((r, k) => {
    const b = red.rigidBlock[k];
    if (b < 0) return;
    const s0 = red.start[b];
    point(s0, r.ref[0] - cx, r.ref[1] - cy, r.ref[2] - cz);
    for (let c = 0; c < 3; c++) B[(s0 + 3 + c) * 6 + 3 + c] = 1;
  });
  return { B, k: 6 };
}
