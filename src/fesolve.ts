// Sparse linear algebra for the finite-element analysis (fe.ts): matrices in compressed rows, the conjugate gradient
// method, and a preconditioner by smoothed aggregation, a form of algebraic multigrid made for elasticity.
//
// The multigrid follows Vaněk, Mandel and Brezina (1996), "Algebraic multigrid by smoothed aggregation for second and
// fourth order elliptic problems", Computing 56, 179-196, as implemented in PyAMG (smoothed_aggregation_solver): nodes
// are grouped into aggregates, the rigid-body motions restricted to each aggregate give the coarse unknowns (a QR
// factorization per aggregate), one step of damped Jacobi smooths that prolongator, and the coarse matrix is
// Pᵀ A P. The smoother on each level is a Chebyshev polynomial in D⁻¹ A, D the block diagonal (Adams, Brezina, Hu and
// Tuminaro 2003, "Parallel multigrid smoothing: polynomial versus Gauss-Seidel", J. Comput. Phys. 188, 593-610): the
// same polynomial before and after the coarse correction keeps the V-cycle symmetric, as the conjugate gradient method
// requires, and being made of products with A it runs on all the threads (fepool.ts), where Gauss-Seidel runs on one.
// The plain conjugate gradient method needs thousands of steps for a thin plate; the multigrid needs a few tens.

import { collect, getPool, f64, i32, u8, isShared, sharedCopy, OP } from "./fepool.ts";
import type { Pool } from "./fepool.ts";
import { chebRange, mulCount, mulFill, mulGroups, mvAddRows, mvRows, resRows } from "./fepar.ts";

/** A sparse matrix in compressed rows: the columns of row i are col[ptr[i]] to col[ptr[i + 1] - 1], in increasing order. */
export interface CSR {
  n: number; // rows
  m: number; // columns
  ptr: Int32Array;
  col: Int32Array;
  val: Float64Array;
}

/** Below this many entries a matrix is worked on by the main thread alone. A convention of this program. */
const PAR_MIN = 200_000;
/** Chunks of an operation per thread: more chunks even out cores of different speeds. */
const CHUNKS_PER_THREAD = 8;
/** The chunks of nodes of a multigrid level for the vector steps of the smoother. */
const SPLIT_CHUNKS = 128;

/** The rows of A cut into `count` chunks of about equal entries, at the first rows of the groups of `start` if given. */
function rowSplit(ptr: Int32Array, n: number, count: number, start?: Int32Array): Int32Array {
  const groups = start ? start.length - 1 : n;
  const first = (g: number) => (start ? start[g] : g);
  const split = new Int32Array(count + 1);
  const total = ptr[n];
  let g = 0;
  for (let c = 1; c < count; c++) {
    const want = (total * c) / count;
    while (g < groups && ptr[first(g)] < want) g++;
    split[c] = g;
  }
  split[count] = groups;
  for (let c = 1; c <= count; c++) split[c] = Math.max(split[c], split[c - 1]);
  return split;
}

/** The chunks of rows of each matrix for the threads, kept with the matrix. */
const splits = new WeakMap<Int32Array, Int32Array>();
function splitOf(A: CSR, pool: Pool): Int32Array {
  let s = splits.get(A.ptr);
  if (!s) splits.set(A.ptr, (s = rowSplit(A.ptr, A.n, pool.threads * CHUNKS_PER_THREAD)));
  return s;
}

/** The pool of threads when A is worth sharing out and the arrays live in shared memory. */
function poolFor(A: CSR, ...arrays: Float64Array[]): Pool | null {
  if (A.ptr[A.n] < PAR_MIN) return null;
  const pool = getPool();
  return pool && isShared(A.ptr) && isShared(A.col) && isShared(A.val) && arrays.every(isShared) ? pool : null;
}

/** y = A x. */
export function matVec(A: CSR, x: Float64Array, y: Float64Array): void {
  const pool = poolFor(A, x, y);
  if (!pool) return mvRows(A.ptr, A.col, A.val, x, y, 0, A.n);
  const split = splitOf(A, pool);
  pool.run(OP.mv, split.length - 1, [], [A.ptr, A.col, A.val, x, y, split]);
}

/** r = b − A x. */
function residual(A: CSR, x: Float64Array, b: Float64Array, r: Float64Array): void {
  const pool = poolFor(A, x, b, r);
  if (!pool) return resRows(A.ptr, A.col, A.val, x, b, r, 0, A.n);
  const split = splitOf(A, pool);
  pool.run(OP.res, split.length - 1, [], [A.ptr, A.col, A.val, x, b, r, split]);
}

/** y += A x. */
function matVecAdd(A: CSR, x: Float64Array, y: Float64Array): void {
  const pool = poolFor(A, x, y);
  if (!pool) return mvAddRows(A.ptr, A.col, A.val, x, y, 0, A.n);
  const split = splitOf(A, pool);
  pool.run(OP.mvAdd, split.length - 1, [], [A.ptr, A.col, A.val, x, y, split]);
}

/**
 * A without its zero entries. The mass matrix is assembled in the pattern of the stiffness matrix, whose blocks of 3 by
 * 3 couple the directions; the mass couples each direction only with itself, so two thirds of its entries are zero.
 */
export function dropZeros(A: CSR): CSR {
  const { n, ptr, col, val } = A;
  const nptr = i32(n + 1);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let k = ptr[i]; k < ptr[i + 1]; k++) if (val[k] !== 0) c++;
    nptr[i + 1] = nptr[i] + c;
  }
  const ncol = i32(nptr[n]);
  const nval = f64(nptr[n]);
  for (let i = 0, p = 0; i < n; i++)
    for (let k = ptr[i]; k < ptr[i + 1]; k++)
      if (val[k] !== 0) {
        ncol[p] = col[k];
        nval[p++] = val[k];
      }
  return { n, m: A.m, ptr: nptr, col: ncol, val: nval };
}

/** The transpose of A. */
export function transpose(A: CSR): CSR {
  const { n, m, ptr, col, val } = A;
  const tptr = i32(m + 1);
  for (let k = 0; k < ptr[n]; k++) tptr[col[k] + 1]++;
  for (let j = 0; j < m; j++) tptr[j + 1] += tptr[j];
  const next = tptr.slice(0, m);
  const tcol = i32(ptr[n]);
  const tval = f64(ptr[n]);
  for (let i = 0; i < n; i++) {
    for (let k = ptr[i]; k < ptr[i + 1]; k++) {
      const p = next[col[k]]++;
      tcol[p] = i;
      tval[p] = val[k];
    }
  }
  return { n: m, m: n, ptr: tptr, col: tcol, val: tval };
}

/**
 * The product A B (Gustavson's method, one row at a time), with the columns of each row sorted. The rows of A and the
 * rows of B may come in groups (`start` and `inner`: the unknowns of a node). The rows of a group of A that share their
 * columns share them in A B, so their columns are found once and their sums made together. The rows of a group of B
 * that share their columns are taken together where a row of A holds all of them, so each column of A B is found
 * once for the group. The loops are in fepar.ts; the threads take chunks of the groups of A.
 */
export function multiply(A: CSR, B: CSR, start?: Int32Array, inner?: Int32Array): CSR {
  const n = A.n;
  const m = B.m;
  const ng = start ? start.length - 1 : n;
  let dmax = 1;
  if (start) for (let g = 0; g < ng; g++) dmax = Math.max(dmax, start[g + 1] - start[g]);
  const big = A.ptr[n] + B.ptr[B.n] >= PAR_MIN;
  const pool = big ? getPool() : null;
  const par = pool && [A.ptr, A.col, A.val, B.ptr, B.col, B.val, start ?? null, inner ?? null].every((a) => isShared(a)) ? pool : null;
  const glen = (par ? u8 : (k: number) => new Uint8Array(k))(B.n).fill(1);
  const shared = (par ? u8 : (k: number) => new Uint8Array(k))(ng);
  const ptr = (par ? i32 : (k: number) => new Int32Array(k))(n + 1);
  if (inner) {
    const gi = inner.length - 1;
    if (par) {
      const split = rowSplit(B.ptr, B.n, par.threads * CHUNKS_PER_THREAD, inner);
      par.run(OP.mulGroups, split.length - 1, [], [B.ptr, B.col, inner, glen, split]);
    } else mulGroups(B.ptr, B.col, inner, 0, gi, glen);
  }
  const split = par ? rowSplit(A.ptr, n, par.threads * CHUNKS_PER_THREAD, start) : null;
  // A first pass counts the entries of each row, so the arrays are made once.
  if (par) par.run(OP.mulCount, split!.length - 1, [m, 1], [A.ptr, A.col, B.ptr, B.col, start ?? null, glen, ptr, shared, split]);
  else mulCount(A.ptr, A.col, B.ptr, B.col, start ?? null, glen, 0, ng, ptr, shared, new Int32Array(m).fill(-1));
  for (let i = 0; i < n; i++) ptr[i + 1] += ptr[i];
  const col = (par ? i32 : (k: number) => new Int32Array(k))(ptr[n]);
  const val = (par ? f64 : (k: number) => new Float64Array(k))(ptr[n]);
  if (par) par.run(OP.mulFill, split!.length - 1, [m, dmax], [A.ptr, A.col, A.val, B.ptr, B.col, B.val, start ?? null, glen, shared, ptr, col, val, null, split]);
  else mulFill(A.ptr, A.col, A.val, B.ptr, B.col, B.val, m, start ?? null, glen, shared, 0, ng, ptr, col, val, new Int32Array(m).fill(-1), new Float64Array(m * dmax));
  return { n, m, ptr, col, val };
}

/** The place of the diagonal entry in each row; -1 where a row has none. */
function diagonalAt(A: CSR): Int32Array {
  const at = new Int32Array(A.n).fill(-1);
  for (let i = 0; i < A.n; i++) {
    for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) {
      if (A.col[k] === i) {
        at[i] = k;
        break;
      }
    }
  }
  return at;
}

export interface SolveReport {
  iterations: number;
  /** The final residual relative to the right-hand side, |b - A x| / |b|. */
  residual: number;
}

/**
 * Solve A x = b for a symmetric positive definite A by the preconditioned conjugate gradient method, from x = 0, until
 * the residual falls below tol |b|. `precond(r, z)` sets z to an approximation of A⁻¹ r. `onStep` hears of each step.
 */
export function conjugateGradient(A: CSR, b: Float64Array, precond: (r: Float64Array, z: Float64Array) => void, tol: number, maxSteps: number, onStep?: (k: number, rel: number) => void): { x: Float64Array } & SolveReport {
  const n = A.n;
  const x = f64(n);
  const r = Float64Array.from(b);
  const z = f64(n);
  const p = f64(n);
  const q = f64(n);
  const dotv = (u: Float64Array, v: Float64Array) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += u[i] * v[i];
    return s;
  };
  const bnorm = Math.sqrt(dotv(b, b));
  if (bnorm === 0) return { x, iterations: 0, residual: 0 };
  precond(r, z);
  p.set(z);
  let rz = dotv(r, z);
  let rel = 1;
  for (let k = 1; k <= maxSteps; k++) {
    matVec(A, p, q);
    const pq = dotv(p, q);
    if (!(pq > 0)) throw new Error("the stiffness matrix is not positive definite: some part of the model is free to move");
    const alpha = rz / pq;
    for (let i = 0; i < n; i++) {
      x[i] += alpha * p[i];
      r[i] -= alpha * q[i];
    }
    rel = Math.sqrt(dotv(r, r)) / bnorm;
    onStep?.(k, rel);
    if (rel < tol) return { x, iterations: k, residual: rel };
    precond(r, z);
    const rz2 = dotv(r, z);
    const beta = rz2 / rz;
    rz = rz2;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  // The last iterate and its residual go with the error, to say where the solution is stuck.
  throw Object.assign(new Error(`the solution did not converge in ${maxSteps} steps (residual ${rel.toExponential(1)})`), { x, r });
}

// ---------- smoothed aggregation ----------

interface Level {
  A: CSR;
  diag: Int32Array;
  /** The unknowns of each node, and the inverse of each node's diagonal block (blockInverses). */
  start: Int32Array;
  inv: { off: Int32Array; val: Float64Array };
  /** The largest eigenvalue of D⁻¹ A (spectralRadius), the chunks of nodes for the threads, and a work array, for the Chebyshev smoother. */
  rho: number;
  split: Int32Array;
  d: Float64Array;
  P: CSR | null;
  R: CSR | null;
  /** Work arrays for the V-cycle at this level. */
  x: Float64Array;
  b: Float64Array;
  r: Float64Array;
  y: Float64Array;
}

export interface Multigrid {
  levels: Level[];
  /** The Cholesky factor of the coarsest matrix, dense, lower triangle by rows. */
  chol: Float64Array;
  /** The sum of the entries of all levels over those of the finest: the operator complexity. */
  complexity: number;
  apply(r: Float64Array, z: Float64Array): void;
}

/** Below this many unknowns the coarsest matrix is factored as a dense matrix. A convention of this program. */
const COARSEST = 900;
/** At most this many levels. */
const MAX_LEVELS = 12;
/** The strength of connection between two nodes: a block counts if its norm exceeds this share of the geometric mean of the two diagonal blocks (PyAMG's symmetric strength). */
const THETA = 0.06;
/**
 * A node with more neighbors than this many times the mean, and than DENSE_MIN, is dense: a rigid body of an assembly
 * (felinks.ts), joined to the nodes of the parts the body carries. A convention of this program.
 */
const DENSE_FACTOR = 10;
const DENSE_MIN = 300;

/**
 * Group nodes into aggregates (PyAMG's standard aggregation). `start[i]` to `start[i + 1]` are the unknowns of node i.
 * Returns the aggregate of each node, the number of aggregates and the dense nodes. A dense node forms an aggregate of
 * its own: grouped with its neighbors, the node would join thousands of nodes into one aggregate.
 */
function aggregate(A: CSR, start: Int32Array, theta: number): { agg: Int32Array; count: number; dense: Uint8Array } {
  const nn = start.length - 1;
  const nodeOf = new Int32Array(A.n);
  for (let i = 0; i < nn; i++) for (let d = start[i]; d < start[i + 1]; d++) nodeOf[d] = i;
  // The squared norm of each block of A, by node pairs.
  const norm2 = new Float64Array(nn);
  const nbPtr = new Int32Array(nn + 1);
  const nbList: number[] = [];
  const nbW: number[] = [];
  const mark = new Int32Array(nn).fill(-1);
  const acc = new Float64Array(nn);
  const seen: number[] = [];
  for (let i = 0; i < nn; i++) {
    seen.length = 0;
    for (let d = start[i]; d < start[i + 1]; d++) {
      for (let k = A.ptr[d]; k < A.ptr[d + 1]; k++) {
        const j = nodeOf[A.col[k]];
        if (mark[j] !== i) {
          mark[j] = i;
          acc[j] = 0;
          seen.push(j);
        }
        acc[j] += A.val[k] * A.val[k];
      }
    }
    for (const j of seen) {
      if (j === i) norm2[i] = acc[j];
      else {
        nbList.push(j);
        nbW.push(acc[j]);
      }
    }
    nbPtr[i + 1] = nbList.length;
  }
  // Dense nodes.
  const dense = new Uint8Array(nn);
  const limit = Math.max(DENSE_MIN, (DENSE_FACTOR * nbPtr[nn]) / Math.max(nn, 1));
  for (let i = 0; i < nn; i++) if (nbPtr[i + 1] - nbPtr[i] > limit) dense[i] = 1;
  // Strong neighbors, none of them dense.
  const strong: number[][] = [];
  for (let i = 0; i < nn; i++) {
    const s: number[] = [];
    if (!dense[i]) {
      for (let k = nbPtr[i]; k < nbPtr[i + 1]; k++) {
        const j = nbList[k];
        if (!dense[j] && nbW[k] > theta * theta * Math.sqrt(norm2[i] * norm2[j]) && nbW[k] > 0) s.push(j);
      }
    }
    strong.push(s);
  }
  const agg = new Int32Array(nn).fill(-1);
  let count = 0;
  // Pass 1: a node whose strong neighbors are all free starts an aggregate with them.
  for (let i = 0; i < nn; i++) {
    if (agg[i] >= 0) continue;
    if (strong[i].some((j) => agg[j] >= 0)) continue;
    agg[i] = count;
    for (const j of strong[i]) agg[j] = count;
    count++;
  }
  // Pass 2: a node left over joins the aggregate of a strong neighbor from pass 1.
  const first = Int32Array.from(agg);
  for (let i = 0; i < nn; i++) {
    if (agg[i] >= 0) continue;
    for (const j of strong[i]) {
      if (first[j] >= 0) {
        agg[i] = first[j];
        break;
      }
    }
  }
  // Pass 3: what remains forms aggregates of its own.
  for (let i = 0; i < nn; i++) {
    if (agg[i] >= 0) continue;
    agg[i] = count;
    for (const j of strong[i]) if (agg[j] < 0) agg[j] = count;
    count++;
  }
  return { agg, count, dense };
}

/**
 * The tentative prolongator: for each aggregate, the near-null vectors B (one row per unknown, `k` columns) restricted
 * to the unknowns of the aggregate and made orthonormal (Q of a QR factorization by modified Gram-Schmidt, twice).
 * Columns that depend on the others within an aggregate are dropped, so an aggregate has up to k coarse unknowns.
 * Returns P, the coarse near-null vectors (the R factors) and the unknowns of each coarse node.
 */
function tentative(start: Int32Array, agg: Int32Array, count: number, B: Float64Array, k: number): { P: CSR; Bc: Float64Array; startc: Int32Array } {
  const nn = start.length - 1;
  const n = start[nn];
  const members: number[][] = Array.from({ length: count }, () => []);
  for (let i = 0; i < nn; i++) members[agg[i]].push(i);
  const rowsOf = (a: number) => members[a].flatMap((i) => Array.from({ length: start[i + 1] - start[i] }, (_, d) => start[i] + d));
  const qCols: Float64Array[][] = [];
  const rFac: Float64Array[] = [];
  const startc = i32(count + 1);
  const rowsAll: number[][] = [];
  for (let a = 0; a < count; a++) {
    const rows = rowsOf(a);
    rowsAll.push(rows);
    const m = rows.length;
    const qs: Float64Array[] = [];
    const R: number[][] = []; // R[l][j]
    for (let j = 0; j < k; j++) {
      const v = new Float64Array(m);
      for (let t = 0; t < m; t++) v[t] = B[rows[t] * k + j];
      const v0 = norm(v);
      for (let pass = 0; pass < 2; pass++) {
        for (let l = 0; l < qs.length; l++) {
          let s = 0;
          for (let t = 0; t < m; t++) s += qs[l][t] * v[t];
          for (let t = 0; t < m; t++) v[t] -= s * qs[l][t];
          R[l][j] += s;
        }
      }
      const nv = norm(v);
      if (nv > 1e-10 * Math.max(v0, 1e-300) && nv > 1e-300) {
        for (let t = 0; t < m; t++) v[t] /= nv;
        qs.push(v);
        const row = new Array(k).fill(0);
        row[j] = nv;
        R.push(row);
      }
    }
    qCols.push(qs);
    startc[a + 1] = startc[a] + qs.length;
    const Rf = new Float64Array(qs.length * k);
    for (let l = 0; l < qs.length; l++) for (let j = 0; j < k; j++) Rf[l * k + j] = R[l][j];
    rFac.push(Rf);
  }
  // P has one row per fine unknown; each row holds the entries of its aggregate's columns.
  const ptr = i32(n + 1);
  const rowAgg = new Int32Array(n);
  const rowPos = new Int32Array(n);
  for (let a = 0; a < count; a++) {
    rowsAll[a].forEach((r, t) => {
      rowAgg[r] = a;
      rowPos[r] = t;
    });
  }
  for (let r = 0; r < n; r++) ptr[r + 1] = ptr[r] + qCols[rowAgg[r]].length;
  const col = i32(ptr[n]);
  const val = f64(ptr[n]);
  for (let r = 0; r < n; r++) {
    const a = rowAgg[r];
    const qs = qCols[a];
    for (let l = 0; l < qs.length; l++) {
      col[ptr[r] + l] = startc[a] + l;
      val[ptr[r] + l] = qs[l][rowPos[r]];
    }
  }
  const Bc = new Float64Array(startc[count] * k);
  for (let a = 0; a < count; a++) Bc.set(rFac[a], startc[a] * k);
  return { P: { n, m: startc[count], ptr, col, val }, Bc, startc };
}

function norm(v: Float64Array): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  return Math.sqrt(s);
}

/**
 * The inverse of the diagonal block of each node (start[i] to start[i + 1] - 1), dense by rows, one after another:
 * node i's block starts at off[i].
 */
function blockInverses(A: CSR, start: Int32Array): { off: Int32Array; val: Float64Array } {
  const nn = start.length - 1;
  const off = i32(nn + 1);
  for (let i = 0; i < nn; i++) off[i + 1] = off[i] + (start[i + 1] - start[i]) ** 2;
  const val = f64(off[nn]);
  for (let i = 0; i < nn; i++) {
    const d0 = start[i];
    const d = start[i + 1] - d0;
    const M = new Float64Array(d * 2 * d);
    for (let r = 0; r < d; r++) {
      for (let k = A.ptr[d0 + r]; k < A.ptr[d0 + r + 1]; k++) {
        const c = A.col[k] - d0;
        if (c >= 0 && c < d) M[r * 2 * d + c] = A.val[k];
      }
      M[r * 2 * d + d + r] = 1;
    }
    // Gauss-Jordan elimination with partial pivoting on [block | I].
    for (let c = 0; c < d; c++) {
      let piv = c;
      for (let r = c + 1; r < d; r++) if (Math.abs(M[r * 2 * d + c]) > Math.abs(M[piv * 2 * d + c])) piv = r;
      if (!(Math.abs(M[piv * 2 * d + c]) > 0)) throw new Error("a diagonal block of the stiffness matrix is singular: some part of the model is free to move");
      if (piv !== c) for (let t = 0; t < 2 * d; t++) [M[c * 2 * d + t], M[piv * 2 * d + t]] = [M[piv * 2 * d + t], M[c * 2 * d + t]];
      const p = M[c * 2 * d + c];
      for (let t = 0; t < 2 * d; t++) M[c * 2 * d + t] /= p;
      for (let r = 0; r < d; r++) {
        if (r === c) continue;
        const f = M[r * 2 * d + c];
        if (f) for (let t = 0; t < 2 * d; t++) M[r * 2 * d + t] -= f * M[c * 2 * d + t];
      }
    }
    for (let r = 0; r < d; r++) for (let c = 0; c < d; c++) val[off[i] + r * d + c] = M[r * 2 * d + d + c];
  }
  return { off, val };
}

/** y = D⁻¹ x for the block diagonal D, in place. */
function blockSolve(start: Int32Array, inv: { off: Int32Array; val: Float64Array }, y: Float64Array): void {
  const nn = start.length - 1;
  const t = new Float64Array(6);
  for (let i = 0; i < nn; i++) {
    const d0 = start[i];
    const d = start[i + 1] - d0;
    const o = inv.off[i];
    for (let r = 0; r < d; r++) {
      let s = 0;
      for (let c = 0; c < d; c++) s += inv.val[o + r * d + c] * y[d0 + c];
      t[r] = s;
    }
    for (let r = 0; r < d; r++) y[d0 + r] = t[r];
  }
}

/** The diagonal blocks of A, laid out as blockInverses lays out their inverses. */
function diagBlocks(A: CSR, start: Int32Array, off: Int32Array): Float64Array {
  const nn = start.length - 1;
  const val = new Float64Array(off[nn]);
  for (let i = 0; i < nn; i++) {
    const d0 = start[i];
    const d = start[i + 1] - d0;
    for (let r = 0; r < d; r++)
      for (let k = A.ptr[d0 + r]; k < A.ptr[d0 + r + 1]; k++) {
        const c = A.col[k] - d0;
        if (c >= 0 && c < d) val[off[i] + r * d + c] = A.val[k];
      }
  }
  return val;
}

/** The largest eigenvalue of the symmetric tridiagonal matrix with diagonal a and off-diagonal b (b[k] joins k and k + 1), by bisection on Sturm counts. */
function tridiagonalMax(a: number[], b: number[]): number {
  const m = a.length;
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < m; k++) {
    const r = (k > 0 ? Math.abs(b[k - 1]) : 0) + (k < m - 1 ? Math.abs(b[k]) : 0);
    lo = Math.min(lo, a[k] - r);
    hi = Math.max(hi, a[k] + r);
  }
  // The number of eigenvalues below t.
  const below = (t: number) => {
    let count = 0, q = 1;
    for (let k = 0; k < m; k++) {
      q = a[k] - t - (k > 0 ? (b[k - 1] * b[k - 1]) / q : 0);
      if (q === 0) q = 1e-300;
      if (q < 0) count++;
    }
    return count;
  };
  for (let it = 0; it < 100 && hi - lo > 1e-12 * Math.max(1, Math.abs(hi)); it++) {
    const t = (lo + hi) / 2;
    if (below(t) < m) lo = t;
    else hi = t;
  }
  return hi;
}

/** Steps of the Lanczos method for the largest eigenvalue of D⁻¹ A. A convention of this program. */
const LANCZOS_STEPS = 30;

/**
 * An estimate of the largest eigenvalue of D⁻¹ A, D the block diagonal of A: the largest Ritz value of the Lanczos
 * method in the inner product of D (no reorthogonalization: lost orthogonality repeats eigenvalues, it does not move
 * the largest). The top eigenvectors of an assembly can sit in a small part of it, where the power method finds them
 * only after many steps.
 */
function spectralRadius(A: CSR, start: Int32Array, inv: { off: Int32Array; val: Float64Array }): number {
  const n = A.n;
  const nn = start.length - 1;
  const D = diagBlocks(A, start, inv.off);
  const mulD = (x: Float64Array, out: Float64Array) => {
    for (let b = 0; b < nn; b++) {
      const d0 = start[b];
      const d = start[b + 1] - d0;
      const o = inv.off[b];
      for (let r = 0; r < d; r++) {
        let s = 0;
        for (let c = 0; c < d; c++) s += D[o + r * d + c] * x[d0 + c];
        out[d0 + r] = s;
      }
    }
  };
  const dotv = (u: Float64Array, v: Float64Array) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += u[i] * v[i];
    return s;
  };
  // A fixed pseudo-random start.
  let v = f64(n);
  let seed = 12345;
  for (let i = 0; i < n; i++) v[i] = (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5;
  let Dv = new Float64Array(n);
  mulD(v, Dv);
  const b0 = Math.sqrt(dotv(v, Dv));
  for (let i = 0; i < n; i++) {
    v[i] /= b0;
    Dv[i] /= b0;
  }
  let Dprev = new Float64Array(n);
  let beta = 0;
  const alphas: number[] = [];
  const betas: number[] = [];
  const u = f64(n);
  const steps = Math.min(LANCZOS_STEPS, n);
  for (let j = 0; j < steps; j++) {
    matVec(A, v, u);
    const alpha = dotv(v, u);
    alphas.push(alpha);
    for (let i = 0; i < n; i++) u[i] -= alpha * Dv[i] + beta * Dprev[i];
    const z = f64(n);
    z.set(u);
    blockSolve(start, inv, z);
    const bn = Math.sqrt(Math.max(dotv(z, u), 0));
    if (!(bn > 1e-14 * Math.abs(alpha))) break;
    betas.push(bn);
    beta = bn;
    const nextD = Dprev;
    for (let i = 0; i < n; i++) {
      z[i] /= bn;
      nextD[i] = u[i] / bn;
    }
    Dprev = Dv;
    Dv = nextD;
    v = z;
  }
  return tridiagonalMax(alphas, betas.slice(0, alphas.length - 1));
}

/**
 * The smoothed prolongator (I - ω D⁻¹ A) P with D the block diagonal of A and ω = (4/3) / ρ(D⁻¹ A). The rows of one
 * node share their columns in A P (the rows of a node in A share their columns, and so do the rows of a node in P),
 * so D⁻¹ mixes rows entry by entry.
 */
function smooth(A: CSR, start: Int32Array, inv: { off: Int32Array; val: Float64Array }, P: CSR, rho: number): CSR {
  const omega = 4 / 3 / rho;
  const AP = multiply(A, P, start, start);
  const nn = start.length - 1;
  const tmp = new Float64Array(6);
  for (let i = 0; i < nn; i++) {
    const d0 = start[i];
    const d = start[i + 1] - d0;
    const len = AP.ptr[d0 + 1] - AP.ptr[d0];
    for (let r = 1; r < d; r++) {
      const a = AP.ptr[d0 + r];
      if (AP.ptr[d0 + r + 1] - a !== len) throw new Error("the rows of a node differ in their columns");
      for (let k = 0; k < len; k++) if (AP.col[a + k] !== AP.col[AP.ptr[d0] + k]) throw new Error("the rows of a node differ in their columns");
    }
    const o = inv.off[i];
    for (let k = 0; k < len; k++) {
      for (let r = 0; r < d; r++) {
        let s = 0;
        for (let c = 0; c < d; c++) s += inv.val[o + r * d + c] * AP.val[AP.ptr[d0 + c] + k];
        tmp[r] = s;
      }
      for (let r = 0; r < d; r++) AP.val[AP.ptr[d0 + r] + k] = -omega * tmp[r];
    }
  }
  // P - ω D⁻¹ A P: the pattern of A P holds that of P, since A has its diagonal blocks.
  for (let i = 0; i < AP.n; i++) {
    let kp = P.ptr[i];
    for (let k = AP.ptr[i]; k < AP.ptr[i + 1] && kp < P.ptr[i + 1]; k++) {
      if (AP.col[k] === P.col[kp]) {
        AP.val[k] += P.val[kp];
        kp++;
      }
    }
  }
  return AP;
}

/**
 * The smoothed prolongator with the rows of the dense nodes taken from the tentative one. A smoothed row of a dense
 * node reaches the aggregates of all of the node's neighbors; with the node's column of A, that row would make A P,
 * and the coarse matrix, nearly full near the node.
 */
function keepRows(Ps: CSR, Pt: CSR, start: Int32Array, dense: Uint8Array): CSR {
  if (!dense.some((x) => x)) return Ps;
  const nn = start.length - 1;
  const fromT = new Uint8Array(Ps.n);
  for (let i = 0; i < nn; i++) if (dense[i]) fromT.fill(1, start[i], start[i + 1]);
  const ptr = i32(Ps.n + 1);
  for (let r = 0; r < Ps.n; r++) ptr[r + 1] = ptr[r] + (fromT[r] ? Pt.ptr[r + 1] - Pt.ptr[r] : Ps.ptr[r + 1] - Ps.ptr[r]);
  const col = i32(ptr[Ps.n]);
  const val = f64(ptr[Ps.n]);
  for (let r = 0; r < Ps.n; r++) {
    const Q = fromT[r] ? Pt : Ps;
    col.set(Q.col.subarray(Q.ptr[r], Q.ptr[r + 1]), ptr[r]);
    val.set(Q.val.subarray(Q.ptr[r], Q.ptr[r + 1]), ptr[r]);
  }
  return { n: Ps.n, m: Ps.m, ptr, col, val };
}

/** Dense Cholesky factor of A (n by n), lower triangle by rows. */
function denseCholesky(A: CSR): Float64Array {
  const n = A.n;
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) L[i * n + A.col[k]] = A.val[k];
  for (let j = 0; j < n; j++) {
    let d = L[j * n + j];
    for (let k = 0; k < j; k++) d -= L[j * n + k] * L[j * n + k];
    if (!(d > 0)) throw new Error("the coarsest matrix is not positive definite: some part of the model is free to move");
    const ljj = Math.sqrt(d);
    L[j * n + j] = ljj;
    for (let i = j + 1; i < n; i++) {
      let s = L[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      L[i * n + j] = s / ljj;
    }
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) L[i * n + j] = 0;
  return L;
}

function choleskySolve(L: Float64Array, n: number, b: Float64Array, x: Float64Array): void {
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * n + k] * x[k];
    x[i] = s / L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k];
    x[i] = s / L[i * n + i];
  }
}

/**
 * The Chebyshev smoother has degree CHEB_DEGREE and aims at the eigenvalues of D⁻¹ A from ρ' / CHEB_RATIO to ρ', with
 * ρ' = CHEB_SAFETY ρ above the estimate ρ of the largest (spectralRadius). On the camera hub degrees 1, 2 and 3 took
 * 156, 101 and 86 steps of the conjugate gradient method, and degree 2 the least time; ratios of 10 to 30 and safety
 * factors of 1.1 and 1.2 made no difference. Conventions of this program, after Adams, Brezina, Hu and Tuminaro (2003).
 */
const CHEB_DEGREE = 2;
const CHEB_RATIO = 30;
const CHEB_SAFETY = 1.2;

/** d = a d + c D⁻¹ r, x += d over the nodes of the level (L.d, L.r, L.x). */
function chebStep(L: Level, a: number, c: number): void {
  const pool = poolFor(L.A, L.r, L.d, L.x, L.inv.val);
  if (pool && isShared(L.start) && isShared(L.inv.off)) {
    pool.run(OP.cheb, L.split.length - 1, [], [L.start, L.inv.off, L.inv.val, L.r, L.d, L.x, L.split, new Float64Array([a, c])]);
    return;
  }
  chebRange(L.start, L.inv.off, L.inv.val, L.r, L.d, L.x, a, c, 0, L.start.length - 1);
}

/**
 * The Chebyshev polynomial smoother of degree CHEB_DEGREE in D⁻¹ A on L.A x = L.b, x being L.x. It uses only products
 * with A, so the threads share all of it. `zero`: x is zero at the start.
 */
function chebyshev(L: Level, zero: boolean): void {
  const { x, b } = L;
  const lmax = CHEB_SAFETY * L.rho;
  const lmin = lmax / CHEB_RATIO;
  const theta = (lmax + lmin) / 2;
  const delta = (lmax - lmin) / 2;
  if (zero) L.r.set(b);
  else residual(L.A, x, b, L.r);
  chebStep(L, 0, 1 / theta);
  const sigma = theta / delta;
  let rhoOld = 1 / sigma;
  for (let k = 1; k < CHEB_DEGREE; k++) {
    residual(L.A, x, b, L.r);
    const rho = 1 / (2 * sigma - rhoOld);
    chebStep(L, rho * rhoOld, (2 * rho) / delta);
    rhoOld = rho;
  }
}

// The two steps of a coarser level are functions of their own so that their large temporaries (the prolongator before
// keepRows, the product A P) die with the call: a local of the level loop stays reachable until the loop overwrites it.

/** The smoothed prolongator, with the tentative rows kept where `dense` says (keepRows). */
function prolongator(A: CSR, start: Int32Array, inv: { off: Int32Array; val: Float64Array }, T: CSR, rho: number, dense: Uint8Array): CSR {
  return keepRows(smooth(A, start, inv, T, rho), T, start, dense);
}

/** The Galerkin product R A P. */
function galerkin(A: CSR, P: CSR, R: CSR, start: Int32Array, startc: Int32Array): CSR {
  const AP = multiply(A, P, start, start);
  return multiply(R, AP, startc, start);
}

/**
 * The multigrid hierarchy of A. `start` gives the unknowns of each node (three for a node of the finite-element mesh);
 * `B` holds `k` near-null vectors, one row per unknown (the six rigid-body motions for elasticity).
 */
export function multigrid(A: CSR, start: Int32Array, B: Float64Array, k: number, opts: { theta?: number; sweeps?: number; gamma?: number } = {}): Multigrid {
  const theta = opts.theta ?? THETA;
  const sweeps = opts.sweeps ?? 1;
  const gamma = opts.gamma ?? 1;
  const levels: Level[] = [];
  let Al = A;
  let st = sharedCopy(start);
  let Bl = B;
  const fineEntries = A.ptr[A.n];
  let entries = 0;
  for (;;) {
    // The products of the level above (A P above all, the largest array of the setup) are garbage by now, as are, at
    // the first level, the arrays the caller assembled this matrix from.
    collect(true);
    const diag = diagonalAt(Al);
    for (let i = 0; i < Al.n; i++) if (diag[i] < 0 || !(Al.val[diag[i]] > 0)) throw new Error("a row of the stiffness matrix has no positive diagonal: some part of the model is free to move");
    const inv = blockInverses(Al, st);
    const rho = Al.n > COARSEST ? spectralRadius(Al, st, inv) : 1;
    const level: Level = { A: Al, diag, start: st, inv, P: null, R: null, x: f64(Al.n), b: f64(Al.n), r: f64(Al.n), y: f64(Al.n), rho, split: rowSplit(Al.ptr, Al.n, SPLIT_CHUNKS, st), d: f64(Al.n) };
    levels.push(level);
    entries += Al.ptr[Al.n];
    if (Al.n <= COARSEST || levels.length >= MAX_LEVELS) break;
    const { agg, count, dense } = aggregate(Al, st, theta);
    const t = tentative(st, agg, count, Bl, k);
    if (t.P.m >= Al.n * 0.85) break; // the aggregation no longer coarsens
    const P = prolongator(Al, st, inv, t.P, rho, dense);
    collect(true);
    const R = transpose(P);
    level.P = P;
    level.R = R;
    Al = galerkin(Al, P, R, st, t.startc);
    st = t.startc;
    Bl = t.Bc;
  }
  collect(true);
  const last = levels[levels.length - 1];
  if (last.A.n > 4000) throw new Error(`the multigrid stopped coarsening at ${last.A.n} unknowns`);
  const chol = denseCholesky(last.A);
  const vcycle = (l: number) => {
    const L = levels[l];
    if (l === levels.length - 1) {
      choleskySolve(chol, L.A.n, L.b, L.x);
      return;
    }
    L.x.fill(0);
    for (let s = 0; s < sweeps; s++) chebyshev(L, s === 0);
    residual(L.A, L.x, L.b, L.r);
    const C = levels[l + 1];
    matVec(L.R!, L.r, C.b);
    vcycle(l + 1);
    // A W-cycle visits each coarser level twice: the second visit corrects the first.
    if (gamma > 1 && l + 1 < levels.length - 1) {
      C.y.set(C.x);
      matVec(C.A, C.y, C.r);
      for (let i = 0; i < C.A.n; i++) C.b[i] -= C.r[i];
      vcycle(l + 1);
      for (let i = 0; i < C.A.n; i++) C.x[i] += C.y[i];
    }
    // x += P x_c
    matVecAdd(L.P!, C.x, L.x);
    for (let s = 0; s < sweeps; s++) chebyshev(L, false);
  };
  return {
    levels,
    chol,
    complexity: entries / fineEntries,
    apply(r, z) {
      levels[0].b.set(r);
      vcycle(0);
      z.set(levels[0].x);
    },
  };
}
