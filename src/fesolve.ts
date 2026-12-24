// Sparse linear algebra for the finite-element analysis (fe.ts): matrices in compressed rows, the conjugate gradient
// method, and a preconditioner by smoothed aggregation, a form of algebraic multigrid made for elasticity.
//
// The multigrid follows Vaněk, Mandel and Brezina (1996), "Algebraic multigrid by smoothed aggregation for second and
// fourth order elliptic problems", Computing 56, 179-196, as implemented in PyAMG (smoothed_aggregation_solver): nodes
// are grouped into aggregates, the rigid-body motions restricted to each aggregate give the coarse unknowns (a QR
// factorization per aggregate), one step of damped Jacobi smooths that prolongator, and the coarse matrix is
// Pᵀ A P. A V-cycle with one forward and one backward Gauss-Seidel sweep is symmetric, as the conjugate gradient
// method requires. The plain conjugate gradient method needs thousands of steps for a thin plate; the multigrid
// needs a few tens.

/** A sparse matrix in compressed rows: the columns of row i are col[ptr[i]] to col[ptr[i + 1] - 1], in increasing order. */
export interface CSR {
  n: number; // rows
  m: number; // columns
  ptr: Int32Array;
  col: Int32Array;
  val: Float64Array;
}

/** y = A x. */
export function matVec(A: CSR, x: Float64Array, y: Float64Array): void {
  const { n, ptr, col, val } = A;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = ptr[i]; k < ptr[i + 1]; k++) s += val[k] * x[col[k]];
    y[i] = s;
  }
}

/**
 * A without its zero entries. The mass matrix is assembled in the pattern of the stiffness matrix, whose blocks of 3 by
 * 3 couple the directions; the mass couples each direction only with itself, so two thirds of its entries are zero.
 */
export function dropZeros(A: CSR): CSR {
  const { n, ptr, col, val } = A;
  const nptr = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let k = ptr[i]; k < ptr[i + 1]; k++) if (val[k] !== 0) c++;
    nptr[i + 1] = nptr[i] + c;
  }
  const ncol = new Int32Array(nptr[n]);
  const nval = new Float64Array(nptr[n]);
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
  const tptr = new Int32Array(m + 1);
  for (let k = 0; k < ptr[n]; k++) tptr[col[k] + 1]++;
  for (let j = 0; j < m; j++) tptr[j + 1] += tptr[j];
  const next = tptr.slice(0, m);
  const tcol = new Int32Array(ptr[n]);
  const tval = new Float64Array(ptr[n]);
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
 * once for the group.
 */
export function multiply(A: CSR, B: CSR, start?: Int32Array, inner?: Int32Array): CSR {
  const n = A.n;
  const m = B.m;
  const ng = start ? start.length - 1 : n;
  const first = (g: number) => (start ? start[g] : g);
  /** Whether the d rows of M from r0 share their columns. */
  const share = (M: CSR, r0: number, d: number): boolean => {
    const len = M.ptr[r0 + 1] - M.ptr[r0];
    for (let r = 1; r < d; r++) {
      const a = M.ptr[r0 + r];
      if (M.ptr[r0 + r + 1] - a !== len) return false;
      for (let k = 0; k < len; k++) if (M.col[a + k] !== M.col[M.ptr[r0] + k]) return false;
    }
    return true;
  };
  let dmax = 1;
  const shared = new Uint8Array(ng);
  for (let g = 0; g < ng; g++) {
    const d = first(g + 1) - first(g);
    if (d > 1 && share(A, first(g), d)) {
      shared[g] = 1;
      dmax = Math.max(dmax, d);
    }
  }
  // The groups of rows of B that share their columns: the length of the group at its first row, 1 elsewhere.
  const glen = new Uint8Array(B.n).fill(1);
  if (inner) {
    for (let g = 0; g + 1 < inner.length; g++) {
      const e = inner[g + 1] - inner[g];
      if (e > 1 && share(B, inner[g], e)) glen[inner[g]] = e;
    }
  }
  const mark = new Int32Array(m).fill(-1);
  const acc = new Float64Array(m * dmax);
  const ptr = new Int32Array(n + 1);
  /** The rows of B taken together at place q of a row of A of length len from a0. */
  const span = (a0: number, q: number, len: number): number => {
    const j = A.col[a0 + q];
    const e = glen[j];
    return e > 1 && q + e <= len && A.col[a0 + q + e - 1] === j + e - 1 ? e : 1;
  };
  // A first pass counts the entries of each row, so the arrays are made once.
  const countRow = (i: number): number => {
    let c = 0;
    const a0 = A.ptr[i];
    const len = A.ptr[i + 1] - a0;
    for (let q = 0; q < len; ) {
      const j = A.col[a0 + q];
      for (let kb = B.ptr[j]; kb < B.ptr[j + 1]; kb++) {
        const l = B.col[kb];
        if (mark[l] !== i) {
          mark[l] = i;
          c++;
        }
      }
      q += span(a0, q, len);
    }
    return c;
  };
  for (let g = 0; g < ng; g++) {
    const r0 = first(g);
    const r1 = first(g + 1);
    if (shared[g]) {
      const c = countRow(r0);
      for (let r = r0; r < r1; r++) ptr[r + 1] = ptr[r] + c;
    } else for (let r = r0; r < r1; r++) ptr[r + 1] = ptr[r] + countRow(r);
  }
  mark.fill(-1);
  const col = new Int32Array(ptr[n]);
  const val = new Float64Array(ptr[n]);
  const bo = new Int32Array(64);
  /** The d rows from r0, which share their columns in A: row r0 + r sums into acc[r * m + l]. */
  const rows = (r0: number, d: number): void => {
    const a0 = A.ptr[r0];
    const len = A.ptr[r0 + 1] - a0;
    let p = ptr[r0];
    for (let q = 0; q < len; ) {
      const j = A.col[a0 + q];
      const e = span(a0, q, len);
      for (let u = 0; u < e; u++) bo[u] = B.ptr[j + u];
      const nb = B.ptr[j + 1] - B.ptr[j];
      for (let t = 0; t < nb; t++) {
        const l = B.col[bo[0] + t];
        const fresh = mark[l] !== r0;
        if (fresh) {
          mark[l] = r0;
          col[p++] = l;
        }
        for (let r = 0; r < d; r++) {
          const ar = A.ptr[r0 + r] + q;
          let s = 0;
          for (let u = 0; u < e; u++) s += A.val[ar + u] * B.val[bo[u] + t];
          if (fresh) acc[r * m + l] = s;
          else acc[r * m + l] += s;
        }
      }
      q += e;
    }
    // Typed arrays sort numerically.
    const c = p - ptr[r0];
    col.subarray(ptr[r0], p).sort();
    for (let r = 0; r < d; r++) {
      const o = ptr[r0 + r];
      if (r) col.copyWithin(o, ptr[r0], ptr[r0] + c);
      for (let k = 0; k < c; k++) val[o + k] = acc[r * m + col[o + k]];
    }
  };
  for (let g = 0; g < ng; g++) {
    const r0 = first(g);
    const r1 = first(g + 1);
    if (shared[g]) rows(r0, r1 - r0);
    else for (let r = r0; r < r1; r++) rows(r, 1);
  }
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
  const x = new Float64Array(n);
  const r = Float64Array.from(b);
  const z = new Float64Array(n);
  const p = new Float64Array(n);
  const q = new Float64Array(n);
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
  const startc = new Int32Array(count + 1);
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
  const ptr = new Int32Array(n + 1);
  const rowAgg = new Int32Array(n);
  const rowPos = new Int32Array(n);
  for (let a = 0; a < count; a++) {
    rowsAll[a].forEach((r, t) => {
      rowAgg[r] = a;
      rowPos[r] = t;
    });
  }
  for (let r = 0; r < n; r++) ptr[r + 1] = ptr[r] + qCols[rowAgg[r]].length;
  const col = new Int32Array(ptr[n]);
  const val = new Float64Array(ptr[n]);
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
  const off = new Int32Array(nn + 1);
  for (let i = 0; i < nn; i++) off[i + 1] = off[i] + (start[i + 1] - start[i]) ** 2;
  const val = new Float64Array(off[nn]);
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

/** An estimate of the largest eigenvalue of D⁻¹ A by the power method. */
function spectralRadius(A: CSR, start: Int32Array, inv: { off: Int32Array; val: Float64Array }): number {
  const n = A.n;
  let x = new Float64Array(n);
  let y = new Float64Array(n);
  // A fixed start that is not orthogonal to the top eigenvector in practice.
  for (let i = 0; i < n; i++) x[i] = 1 + ((i * 7919) % 13) / 13;
  let rho = 0;
  for (let it = 0; it < 15; it++) {
    matVec(A, x, y);
    blockSolve(start, inv, y);
    const nrm = norm(y);
    rho = nrm / norm(x);
    for (let i = 0; i < n; i++) y[i] /= nrm;
    [x, y] = [y, x];
  }
  return rho;
}

/**
 * The smoothed prolongator (I - ω D⁻¹ A) P with D the block diagonal of A and ω = (4/3) / ρ(D⁻¹ A). The rows of one
 * node share their columns in A P (the rows of a node in A share their columns, and so do the rows of a node in P),
 * so D⁻¹ mixes rows entry by entry.
 */
function smooth(A: CSR, start: Int32Array, inv: { off: Int32Array; val: Float64Array }, P: CSR): CSR {
  const omega = 4 / 3 / spectralRadius(A, start, inv);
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
  const ptr = new Int32Array(Ps.n + 1);
  for (let r = 0; r < Ps.n; r++) ptr[r + 1] = ptr[r] + (fromT[r] ? Pt.ptr[r + 1] - Pt.ptr[r] : Ps.ptr[r + 1] - Ps.ptr[r]);
  const col = new Int32Array(ptr[Ps.n]);
  const val = new Float64Array(ptr[Ps.n]);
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
 * One sweep of block Gauss-Seidel (a node's unknowns together), forward or backward. `zero` says that x is zero at the
 * start of a forward sweep: the unknowns of a node and of the nodes after it are still zero when the node is reached,
 * so only the columns before the node count.
 */
function gaussSeidel(L: Level, b: Float64Array, x: Float64Array, forward: boolean, zero = false): void {
  const { ptr, col, val } = L.A;
  const { start, inv } = L;
  const nn = start.length - 1;
  const res = new Float64Array(6);
  for (let t = 0; t < nn; t++) {
    const i = forward ? t : nn - 1 - t;
    const d0 = start[i];
    const d = start[i + 1] - d0;
    if (zero) {
      for (let r = 0; r < d; r++) {
        let s = b[d0 + r];
        for (let k = ptr[d0 + r]; k < ptr[d0 + r + 1]; k++) {
          const c = col[k];
          if (c >= d0) break;
          s -= val[k] * x[c];
        }
        res[r] = s;
      }
    } else {
      for (let r = 0; r < d; r++) {
        let s = b[d0 + r];
        for (let k = ptr[d0 + r]; k < ptr[d0 + r + 1]; k++) s -= val[k] * x[col[k]];
        res[r] = s;
      }
    }
    const o = inv.off[i];
    for (let r = 0; r < d; r++) {
      let s = 0;
      for (let c = 0; c < d; c++) s += inv.val[o + r * d + c] * res[c];
      x[d0 + r] += s;
    }
  }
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
  let st = start;
  let Bl = B;
  const fineEntries = A.ptr[A.n];
  let entries = 0;
  for (;;) {
    const diag = diagonalAt(Al);
    for (let i = 0; i < Al.n; i++) if (diag[i] < 0 || !(Al.val[diag[i]] > 0)) throw new Error("a row of the stiffness matrix has no positive diagonal: some part of the model is free to move");
    const inv = blockInverses(Al, st);
    const level: Level = { A: Al, diag, start: st, inv, P: null, R: null, x: new Float64Array(Al.n), b: new Float64Array(Al.n), r: new Float64Array(Al.n), y: new Float64Array(Al.n) };
    levels.push(level);
    entries += Al.ptr[Al.n];
    if (Al.n <= COARSEST || levels.length >= MAX_LEVELS) break;
    const { agg, count, dense } = aggregate(Al, st, theta);
    const t = tentative(st, agg, count, Bl, k);
    if (t.P.m >= Al.n * 0.85) break; // the aggregation no longer coarsens
    const P = keepRows(smooth(Al, st, inv, t.P), t.P, st, dense);
    const R = transpose(P);
    level.P = P;
    level.R = R;
    const AP = multiply(Al, P, st, st);
    Al = multiply(R, AP, t.startc, st);
    st = t.startc;
    Bl = t.Bc;
  }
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
    for (let s = 0; s < sweeps; s++) gaussSeidel(L, L.b, L.x, true, s === 0);
    matVec(L.A, L.x, L.r);
    for (let i = 0; i < L.A.n; i++) L.r[i] = L.b[i] - L.r[i];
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
    const P = L.P!;
    for (let i = 0; i < P.n; i++) {
      let s = 0;
      for (let q = P.ptr[i]; q < P.ptr[i + 1]; q++) s += P.val[q] * C.x[P.col[q]];
      L.x[i] += s;
    }
    for (let s = 0; s < sweeps; s++) gaussSeidel(L, L.b, L.x, false);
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
