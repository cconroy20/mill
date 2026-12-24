// The loops of the sparse algebra (fesolve.ts, feeigen.ts) over a range of rows, so that the main thread and the worker
// threads (fepool.ts, feworker.ts) run the same code on their own parts of a matrix or a vector. Nothing here imports
// another module: the worker loads this file by itself.

/** y[i] = Σ_k val[k] x[col[k]] for rows r0 to r1 − 1. */
export function mvRows(ptr: Int32Array, col: Int32Array, val: Float64Array, x: Float64Array, y: Float64Array, r0: number, r1: number): void {
  for (let i = r0; i < r1; i++) {
    let s = 0;
    for (let k = ptr[i]; k < ptr[i + 1]; k++) s += val[k] * x[col[k]];
    y[i] = s;
  }
}

/** r = b − A x for rows r0 to r1 − 1. */
export function resRows(ptr: Int32Array, col: Int32Array, val: Float64Array, x: Float64Array, b: Float64Array, r: Float64Array, r0: number, r1: number): void {
  for (let i = r0; i < r1; i++) {
    let s = b[i];
    for (let k = ptr[i]; k < ptr[i + 1]; k++) s -= val[k] * x[col[k]];
    r[i] = s;
  }
}

/** y += A x for rows r0 to r1 − 1. */
export function mvAddRows(ptr: Int32Array, col: Int32Array, val: Float64Array, x: Float64Array, y: Float64Array, r0: number, r1: number): void {
  for (let i = r0; i < r1; i++) {
    let s = 0;
    for (let k = ptr[i]; k < ptr[i + 1]; k++) s += val[k] * x[col[k]];
    y[i] += s;
  }
}

/** Whether the d rows of a matrix from r0 share their columns. */
function share(ptr: Int32Array, col: Int32Array, r0: number, d: number): boolean {
  const len = ptr[r0 + 1] - ptr[r0];
  for (let r = 1; r < d; r++) {
    const a = ptr[r0 + r];
    if (ptr[r0 + r + 1] - a !== len) return false;
    for (let k = 0; k < len; k++) if (col[a + k] !== col[ptr[r0] + k]) return false;
  }
  return true;
}

/**
 * The groups of rows of B (`inner`, groups g0 to g1 − 1) whose rows share their columns: the length of each such group
 * at its first row in glen (which starts as all 1).
 */
export function mulGroups(Bptr: Int32Array, Bcol: Int32Array, inner: Int32Array, g0: number, g1: number, glen: Uint8Array): void {
  for (let g = g0; g < g1; g++) {
    const e = inner[g + 1] - inner[g];
    if (e > 1 && share(Bptr, Bcol, inner[g], e)) glen[inner[g]] = e;
  }
}

/** The rows of B taken together at place q of a row of A of length len from a0. */
function span(Acol: Int32Array, glen: Uint8Array, a0: number, q: number, len: number): number {
  const j = Acol[a0 + q];
  const e = glen[j];
  return e > 1 && q + e <= len && Acol[a0 + q + e - 1] === j + e - 1 ? e : 1;
}

function countRow(Aptr: Int32Array, Acol: Int32Array, Bptr: Int32Array, Bcol: Int32Array, glen: Uint8Array, mark: Int32Array, i: number): number {
  let c = 0;
  const a0 = Aptr[i];
  const len = Aptr[i + 1] - a0;
  for (let q = 0; q < len; ) {
    const j = Acol[a0 + q];
    for (let kb = Bptr[j]; kb < Bptr[j + 1]; kb++) {
      const l = Bcol[kb];
      if (mark[l] !== i) {
        mark[l] = i;
        c++;
      }
    }
    q += span(Acol, glen, a0, q, len);
  }
  return c;
}

/**
 * The first pass of the product A B (fesolve.ts multiply) over the groups g0 to g1 − 1 of rows of A (`start`; null for
 * one row each): the entries of each row into cnt[row + 1], and in shared[g] whether the rows of group g share their
 * columns in A. `mark` (B's columns long) must hold no row of these groups.
 */
export function mulCount(Aptr: Int32Array, Acol: Int32Array, Bptr: Int32Array, Bcol: Int32Array, start: Int32Array | null, glen: Uint8Array, g0: number, g1: number, cnt: Int32Array, shared: Uint8Array, mark: Int32Array): void {
  for (let g = g0; g < g1; g++) {
    const r0 = start ? start[g] : g;
    const r1 = start ? start[g + 1] : g + 1;
    const d = r1 - r0;
    if (d > 1 && share(Aptr, Acol, r0, d)) {
      shared[g] = 1;
      const c = countRow(Aptr, Acol, Bptr, Bcol, glen, mark, r0);
      for (let r = r0; r < r1; r++) cnt[r + 1] = c;
    } else {
      shared[g] = 0;
      for (let r = r0; r < r1; r++) cnt[r + 1] = countRow(Aptr, Acol, Bptr, Bcol, glen, mark, r);
    }
  }
}

/**
 * The second pass of the product A B over the groups g0 to g1 − 1: the sorted columns and the values of their rows, at
 * the places `ptr` gives. `mark` (B's columns long) must hold no row of these groups; `acc` holds B's columns times the
 * largest group.
 */
export function mulFill(
  Aptr: Int32Array,
  Acol: Int32Array,
  Aval: Float64Array,
  Bptr: Int32Array,
  Bcol: Int32Array,
  Bval: Float64Array,
  m: number,
  start: Int32Array | null,
  glen: Uint8Array,
  shared: Uint8Array,
  g0: number,
  g1: number,
  ptr: Int32Array,
  col: Int32Array,
  val: Float64Array,
  mark: Int32Array,
  acc: Float64Array,
): void {
  const bo = new Int32Array(64);
  // The d rows from r0, which share their columns in A: row r0 + r sums into acc[r * m + l].
  const rows = (r0: number, d: number): void => {
    const a0 = Aptr[r0];
    const len = Aptr[r0 + 1] - a0;
    let p = ptr[r0];
    for (let q = 0; q < len; ) {
      const j = Acol[a0 + q];
      const e = span(Acol, glen, a0, q, len);
      for (let u = 0; u < e; u++) bo[u] = Bptr[j + u];
      const nb = Bptr[j + 1] - Bptr[j];
      for (let t = 0; t < nb; t++) {
        const l = Bcol[bo[0] + t];
        const fresh = mark[l] !== r0;
        if (fresh) {
          mark[l] = r0;
          col[p++] = l;
        }
        for (let r = 0; r < d; r++) {
          const ar = Aptr[r0 + r] + q;
          let s = 0;
          for (let u = 0; u < e; u++) s += Aval[ar + u] * Bval[bo[u] + t];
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
  for (let g = g0; g < g1; g++) {
    const r0 = start ? start[g] : g;
    const r1 = start ? start[g + 1] : g + 1;
    if (shared[g]) rows(r0, r1 - r0);
    else for (let r = r0; r < r1; r++) rows(r, 1);
  }
}

/** The dot products of b with each vector of `as` over rows i0 to i1 − 1, into out[o + j]. */
export function dotsRange(as: Float64Array[], b: Float64Array, out: Float64Array, o: number, i0: number, i1: number): void {
  for (let j = 0; j < as.length; j++) {
    const a = as[j];
    let s = 0;
    for (let i = i0; i < i1; i++) s += a[i] * b[i];
    out[o + j] = s;
  }
}

/** v −= Σ_j h[j] qs[j] over rows i0 to i1 − 1. */
export function subtractRange(qs: Float64Array[], h: Float64Array, v: Float64Array, i0: number, i1: number): void {
  for (let j = 0; j < qs.length; j++) {
    const q = qs[j];
    const w = h[j];
    for (let i = i0; i < i1; i++) v[i] -= w * q[i];
  }
}

/** out[col] = Σ_k vs[k] c[k * stride + col] for k from `from`, over rows i0 to i1 − 1. */
export function combineRange(vs: Float64Array[], c: Float64Array, stride: number, from: number, out: Float64Array[], i0: number, i1: number): void {
  for (let col = 0; col < out.length; col++) {
    const o = out[col];
    o.fill(0, i0, i1);
    for (let k = from; k < vs.length; k++) {
      const w = c[k * stride + col];
      if (w === 0) continue;
      const v = vs[k];
      for (let i = i0; i < i1; i++) o[i] += w * v[i];
    }
  }
}

/** The upper triangles of Sᵀ AS and Sᵀ BS over rows i0 to i1 − 1, into out from o (s² for each). */
export function gramRange(S: Float64Array[], AS: Float64Array[], BS: Float64Array[], out: Float64Array, o: number, i0: number, i1: number): void {
  const s = S.length;
  for (let i = 0; i < s; i++) {
    const x = S[i];
    for (let j = i; j < s; j++) {
      const a = AS[j], b = BS[j];
      let sa = 0, sb = 0;
      for (let q = i0; q < i1; q++) {
        sa += x[q] * a[q];
        sb += x[q] * b[q];
      }
      out[o + i * s + j] = sa;
      out[o + s * s + i * s + j] = sb;
    }
  }
}

/**
 * A step of the Chebyshev smoother (fesolve.ts) over the nodes n0 to n1 − 1: d = a d + c D⁻¹ r with D the block
 * diagonal (its inverses in inv), then x += d.
 */
export function chebRange(start: Int32Array, invOff: Int32Array, invVal: Float64Array, r: Float64Array, d: Float64Array, x: Float64Array, a: number, c: number, n0: number, n1: number): void {
  for (let i = n0; i < n1; i++) {
    const d0 = start[i];
    const nd = start[i + 1] - d0;
    const o = invOff[i];
    for (let p = 0; p < nd; p++) {
      let s = 0;
      for (let q = 0; q < nd; q++) s += invVal[o + p * nd + q] * r[d0 + q];
      const v = a * d[d0 + p] + c * s;
      d[d0 + p] = v;
      x[d0 + p] += v;
    }
  }
}
