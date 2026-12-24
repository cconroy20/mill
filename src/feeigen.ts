// The lowest modes of a held model: K x = λ M x, with K the stiffness and M the mass (both symmetric, K positive
// definite once the model is held, M positive definite). The solver is the locally optimal block preconditioned
// conjugate gradient method (LOBPCG, Knyazev 2001) with the multigrid of K as the preconditioner. Each step searches
// the space of the current vectors X, the preconditioned residuals W and the last steps P for the best vectors
// (Rayleigh–Ritz), so a handful of modes converge in tens of steps. The small eigenproblem of each step is solved
// densely: a Cholesky factor of the mass Gram matrix, then Jacobi rotations.
import { matVec } from "./fesolve.ts";
import { collect, f64, getPool, isShared, OP } from "./fepool.ts";
import type { Pool } from "./fepool.ts";
import { combineRange, dotsRange, gramRange, subtractRange } from "./fepar.ts";
import type { CSR } from "./fesolve.ts";

/** The eigenvalues (ascending) and eigenvectors (columns of the n × n row-major result) of a small symmetric matrix. */
export function symmetricEigen(A: Float64Array, n: number): { values: Float64Array; vectors: Float64Array } {
  const a = Float64Array.from(A);
  const v = new Float64Array(n * n);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  let scale = 0;
  for (let i = 0; i < n * n; i++) scale += a[i] * a[i];
  scale = Math.sqrt(scale) || 1;
  // Cyclic Jacobi: each rotation zeroes one off-diagonal pair.
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] * a[p * n + q];
    if (Math.sqrt(off) < 1e-15 * scale) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k * n + p], akq = a[k * n + q];
          a[k * n + p] = c * akp - s * akq;
          a[k * n + q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p * n + k], aqk = a[q * n + k];
          a[p * n + k] = c * apk - s * aqk;
          a[q * n + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p], vkq = v[k * n + q];
          v[k * n + p] = c * vkp - s * vkq;
          v[k * n + q] = s * vkp + c * vkq;
        }
      }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[i * n + i] - a[j * n + j]);
  const values = Float64Array.from(order, (i) => a[i * n + i]);
  const vectors = new Float64Array(n * n);
  order.forEach((i, col) => {
    for (let k = 0; k < n; k++) vectors[k * n + col] = v[k * n + i];
  });
  return { values, vectors };
}

/** The lower Cholesky factor of a small symmetric matrix, or null where the matrix is not safely positive definite. */
function cholesky(A: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, Math.abs(A[i * n + i]));
  for (let j = 0; j < n; j++) {
    let d = A[j * n + j];
    for (let k = 0; k < j; k++) d -= L[j * n + k] * L[j * n + k];
    if (!(d > 1e-13 * top)) return null;
    const ljj = Math.sqrt(d);
    L[j * n + j] = ljj;
    for (let i = j + 1; i < n; i++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      L[i * n + j] = s / ljj;
    }
  }
  return L;
}

/**
 * The lowest eigenpairs of A c = λ B c (small, symmetric, B positive definite): L⁻¹ A L⁻ᵀ y = λ y with B = L Lᵀ, and
 * c = L⁻ᵀ y. Returns null where B is not positive definite.
 */
function generalEigen(A: Float64Array, B: Float64Array, n: number): { values: Float64Array; vectors: Float64Array } | null {
  const L = cholesky(B, n);
  if (!L) return null;
  // C = L⁻¹ A L⁻ᵀ: first Y = L⁻¹ A (forward substitution on each column), then C = L⁻¹ Yᵀ.
  const solveL = (Min: Float64Array): Float64Array => {
    const Y = new Float64Array(n * n);
    for (let col = 0; col < n; col++)
      for (let i = 0; i < n; i++) {
        let s = Min[i * n + col];
        for (let k = 0; k < i; k++) s -= L[i * n + k] * Y[k * n + col];
        Y[i * n + col] = s / L[i * n + i];
      }
    return Y;
  };
  const Y = solveL(A);
  const Yt = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) Yt[i * n + j] = Y[j * n + i];
  const C = solveL(Yt);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const s = 0.5 * (C[i * n + j] + C[j * n + i]);
      C[i * n + j] = s;
      C[j * n + i] = s;
    }
  const { values, vectors } = symmetricEigen(C, n);
  // c = L⁻ᵀ y, by back substitution on each column.
  const out = new Float64Array(n * n);
  for (let col = 0; col < n; col++)
    for (let i = n - 1; i >= 0; i--) {
      let s = vectors[i * n + col];
      for (let k = i + 1; k < n; k++) s -= L[k * n + i] * out[k * n + col];
      out[i * n + col] = s / L[i * n + i];
    }
  return { values, vectors: out };
}

const dot = (a: Float64Array, b: Float64Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * The vectors here are long (three numbers per node), so the operations on many of them go through the rows a chunk at
 * a time: a chunk of each vector stays in the cache while it is used, and each vector is read once from memory.
 */
const CHUNK = 4096;

/** The pool of threads and the rows of each chunk, for vectors of length n in shared memory; null to stay on one thread. */
function parFor(n: number, ...vs: Float64Array[]): { pool: Pool; rows: number; chunks: number } | null {
  if (n < 100_000) return null;
  const pool = getPool();
  if (!pool || !vs.every(isShared)) return null;
  const rows = Math.max(CHUNK, Math.ceil(n / (pool.threads * 4) / CHUNK) * CHUNK);
  return { pool, rows, chunks: Math.ceil(n / rows) };
}

/** The dot product of b with each vector of `as`, into out. */
function dots(as: Float64Array[], b: Float64Array, out: Float64Array): void {
  out.fill(0, 0, as.length);
  const n = b.length;
  const par = parFor(n, b, ...as);
  if (par) {
    const part = f64(par.chunks * as.length);
    par.pool.run(OP.dots, par.chunks, [par.rows], [as, b, part]);
    for (let c = 0; c < par.chunks; c++) for (let j = 0; j < as.length; j++) out[j] += part[c * as.length + j];
    return;
  }
  const tmp = new Float64Array(as.length);
  for (let i0 = 0; i0 < n; i0 += CHUNK) {
    dotsRange(as, b, tmp, 0, i0, Math.min(n, i0 + CHUNK));
    for (let j = 0; j < as.length; j++) out[j] += tmp[j];
  }
}

/** v −= Σ_j h[j] qs[j]. */
function subtract(qs: Float64Array[], h: Float64Array, v: Float64Array): void {
  const n = v.length;
  const par = parFor(n, v, ...qs);
  if (par) return par.pool.run(OP.subtract, par.chunks, [par.rows], [qs, h.slice(0, qs.length), v]);
  for (let i0 = 0; i0 < n; i0 += CHUNK) subtractRange(qs, h, v, i0, Math.min(n, i0 + CHUNK));
}

/** The columns 0 to cols − 1 of a combination: Σ_k vs[k] c[k * stride + col] for k from `from`. */
function combine(vs: Float64Array[], c: Float64Array, stride: number, cols: number, from = 0): Float64Array[] {
  const n = vs[0].length;
  const out: Float64Array[] = [];
  for (let col = 0; col < cols; col++) out.push(f64(n));
  const par = parFor(n, ...vs);
  if (par) {
    par.pool.run(OP.combine, par.chunks, [par.rows, stride, from], [vs, c, out]);
    return out;
  }
  for (let i0 = 0; i0 < n; i0 += CHUNK) combineRange(vs, c, stride, from, out, i0, Math.min(n, i0 + CHUNK));
  return out;
}

/** The symmetric matrices Sᵀ AS and Sᵀ BS (s by s), one product of each pair, mirrored. */
function gram(S: Float64Array[], AS: Float64Array[], BS: Float64Array[]): { GA: Float64Array; GB: Float64Array } {
  const s = S.length;
  const n = S[0].length;
  const GA = new Float64Array(s * s);
  const GB = new Float64Array(s * s);
  const add = (part: Float64Array, o: number) => {
    for (let q = 0; q < s * s; q++) {
      GA[q] += part[o + q];
      GB[q] += part[o + s * s + q];
    }
  };
  const par = parFor(n, ...S, ...AS, ...BS);
  if (par) {
    const part = f64(par.chunks * 2 * s * s);
    par.pool.run(OP.gram, par.chunks, [par.rows], [S, AS, BS, part]);
    for (let c = 0; c < par.chunks; c++) add(part, c * 2 * s * s);
  } else {
    const part = new Float64Array(2 * s * s);
    for (let i0 = 0; i0 < n; i0 += CHUNK) {
      gramRange(S, AS, BS, part, 0, i0, Math.min(n, i0 + CHUNK));
      add(part, 0);
    }
  }
  for (let i = 0; i < s; i++)
    for (let j = i + 1; j < s; j++) {
      GA[j * s + i] = GA[i * s + j];
      GB[j * s + i] = GB[i * s + j];
    }
  return { GA, GB };
}

/**
 * B-orthonormalize the vectors V against the B-orthonormal vectors Q (with B Q given as BQ) and among themselves, by
 * classical Gram–Schmidt twice. A vector that the projections shrink below 1e-8 of its length is dependent and dropped.
 */
function orthonormalize(V: Float64Array[], Q: Float64Array[], BQ: Float64Array[], B: CSR): { V: Float64Array[]; BV: Float64Array[] } {
  const outV: Float64Array[] = [];
  const outB: Float64Array[] = [];
  const h = new Float64Array(Q.length + V.length);
  for (const v0 of V) {
    const v = f64(v0.length);
    v.set(v0);
    const n0 = Math.sqrt(dot(v, v));
    if (!(n0 > 0)) continue;
    const qs = [...Q, ...outV];
    const bqs = [...BQ, ...outB];
    for (let pass = 0; pass < 2; pass++) {
      dots(bqs, v, h);
      subtract(qs, h, v);
    }
    if (!(Math.sqrt(dot(v, v)) > 1e-8 * n0)) continue;
    const bv = f64(v.length);
    matVec(B, v, bv);
    const nv = Math.sqrt(Math.max(dot(v, bv), 0));
    if (!(nv > 0)) continue;
    for (let i = 0; i < v.length; i++) {
      v[i] /= nv;
      bv[i] /= nv;
    }
    outV.push(v);
    outB.push(bv);
  }
  return { V: outV, BV: outB };
}

export interface ModesReport {
  /** The eigenvalues λ = ω², ascending (s⁻² in the units of the model). */
  values: number[];
  /** The mode shapes, each with xᵀ M x = 1. */
  vectors: Float64Array[];
  iterations: number;
  /** The relative residual of each mode: ‖K x − λ M x‖ / (λ ‖M x‖). */
  residuals: number[];
  /** Whether every mode asked for met the tolerance. */
  converged: boolean;
}

/**
 * The `count` lowest modes of K x = λ M x. `precond` applies an approximate inverse of K (one cycle of the multigrid).
 * `start` gives vectors to begin from (static shapes under loads of the mass work well); random vectors fill the rest.
 */
export function lowestModes(
  K: CSR,
  M: CSR,
  count: number,
  precond: (r: Float64Array, z: Float64Array) => void,
  opts: { start?: Float64Array[]; tol?: number; maxSteps?: number; guard?: number; onStep?: (k: number, worst: number) => void } = {},
): ModesReport {
  const n = K.n;
  const tol = opts.tol ?? 1e-6;
  const maxSteps = opts.maxSteps ?? 400;
  const m = Math.min(count + (opts.guard ?? Math.max(3, Math.ceil(count / 2))), Math.floor(n / 3));
  if (count < 1 || m < count) throw new Error("the model has too few unknowns for its modes");

  // Starting vectors: those given, then smooth random vectors (a cycle of the multigrid on random values).
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  const X0: Float64Array[] = [];
  for (const s of opts.start ?? []) if (X0.length < m) X0.push(Float64Array.from(s));
  while (X0.length < m) {
    const r = new Float64Array(n);
    for (let i = 0; i < n; i++) r[i] = rand();
    const z = new Float64Array(n);
    precond(r, z);
    X0.push(z);
  }
  const prod = (A: CSR, v: Float64Array) => {
    const y = f64(n);
    matVec(A, v, y);
    return y;
  };
  let o = orthonormalize(X0, [], [], M);
  // Fill again where starting vectors were dependent.
  while (o.V.length < m) {
    const r = new Float64Array(n);
    for (let i = 0; i < n; i++) r[i] = rand();
    const z = new Float64Array(n);
    precond(r, z);
    const more = orthonormalize([z], o.V, o.BV, M);
    o = { V: [...o.V, ...more.V], BV: [...o.BV, ...more.BV] };
  }
  // Rayleigh–Ritz on the starting space.
  let X: Float64Array[] = o.V;
  let BX: Float64Array[] = o.BV;
  let AX: Float64Array[] = X.map((x) => prod(K, x));
  const ritz = (S: Float64Array[], AS: Float64Array[], BS: Float64Array[]) => {
    const s = S.length;
    const { GA, GB } = gram(S, AS, BS);
    return generalEigen(GA, GB, s);
  };
  {
    const e = ritz(X, AX, BX);
    if (!e) throw new Error("the modes cannot be found: the mass of the model is not positive");
    const c = e.vectors;
    const nx = X.length;
    const Xn = combine(X, c, nx, m);
    const AXn = combine(AX, c, nx, m);
    const BXn = combine(BX, c, nx, m);
    X = Xn;
    AX = AXn;
    BX = BXn;
  }
  let lambda = X.map((x, j) => dot(x, AX[j]));

  let P: Float64Array[] = [];
  let residuals: number[] = new Array(m).fill(Infinity);
  let step = 0;
  for (; step < maxSteps; step++) {
    // Residuals of the current vectors; those not yet converged stay active.
    const R: Float64Array[] = [];
    const active: number[] = [];
    for (let j = 0; j < m; j++) {
      const r = new Float64Array(n);
      const ax = AX[j], bx = BX[j], l = lambda[j];
      for (let i = 0; i < n; i++) r[i] = ax[i] - l * bx[i];
      const rel = Math.sqrt(dot(r, r)) / (Math.abs(l) * Math.sqrt(dot(bx, bx)) || 1);
      residuals[j] = rel;
      if (rel > tol) {
        active.push(j);
        R.push(r);
      }
    }
    const worst = Math.max(...residuals.slice(0, count));
    opts.onStep?.(step, worst);
    collect();
    if (worst <= tol) break;

    // The preconditioned residuals, B-orthonormal to X.
    const W0 = R.map((r) => {
      const z = new Float64Array(n);
      precond(r, z);
      return z;
    });
    const w = orthonormalize(W0, X, BX, M);
    const W = w.V, BW = w.BV;
    const AW = W.map((z) => prod(K, z));
    // The last steps of the active vectors, B-orthonormal among themselves and to X and W.
    let Pk: Float64Array[] = [], APk: Float64Array[] = [], BPk: Float64Array[] = [];
    if (P.length) {
      const keep = active.filter((j) => j < P.length);
      const p = orthonormalize(keep.map((j) => P[j]), [...X, ...W], [...BX, ...BW], M);
      // The projections changed P, so A P is taken again (one product for each active vector).
      Pk = p.V;
      BPk = p.BV;
      APk = Pk.map((z) => prod(K, z));
    }
    const S = [...X, ...W, ...Pk];
    const AS = [...AX, ...AW, ...APk];
    const BS = [...BX, ...BW, ...BPk];
    const e = ritz(S, AS, BS);
    if (!e) {
      // The search space lost its independence: start the last steps afresh.
      P = [];
      continue;
    }
    const s = S.length;
    const c = e.vectors;
    const Xn = combine(S, c, s, m);
    const AXn = combine(AS, c, s, m);
    const BXn = combine(BS, c, s, m);
    // The step: the part of the new vector outside the old X.
    const Pn = combine(S, c, s, m, m);
    X = Xn;
    AX = AXn;
    BX = BXn;
    P = Pn;
    lambda = Array.from(e.values.subarray(0, m));
  }
  // Normalize each mode to xᵀ M x = 1 (it is, up to rounding).
  const vectors = X.slice(0, count).map((x, j) => {
    const s = 1 / Math.sqrt(dot(x, BX[j]));
    return x.map((v) => v * s);
  });
  return { values: lambda.slice(0, count), vectors, iterations: step, residuals: residuals.slice(0, count), converged: Math.max(...residuals.slice(0, count)) <= tol };
}
