// A small geometry kernel for writing Parasolid geometry as STEP: vectors, NURBS curves and surfaces with first
// derivatives, knot insertion (to clamp unclamped B-splines), the analytic Parasolid surfaces with closest-point
// projection, exact rational arcs, and the cubic interpolating splines that stand in for intersection curves,
// curves in surface parameters, and rolling-ball blends. Lengths are in the Parasolid unit (meters).
//
// Translated to TypeScript from sldprt2step (xt/geom.py), Copyright the sldprt2step authors, Apache License 2.0;
// see NOTICE and LICENSE-APACHE in this folder. Changes: TypeScript. The arithmetic keeps the order of the original,
// so the two agree to the last bit wherever the math library does.

export type Vec = number[];

export class GeomError extends Error {}

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vec, s: number): Vec => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: Vec): number => Math.sqrt(dot(a, a));
export function unit(a: Vec): Vec {
  const n = norm(a);
  if (n < 1e-300) throw new GeomError("cannot normalize a zero vector");
  return [a[0] / n, a[1] / n, a[2] / n];
}
export const dist = (a: Vec, b: Vec): number => norm(sub(a, b));
export const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** A unit vector perpendicular to `a` (which need not be a unit vector). */
export function perp(a: Vec): Vec {
  const ax = Math.abs(a[0]);
  const ay = Math.abs(a[1]);
  const az = Math.abs(a[2]);
  const o: Vec = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  return unit(cross(a, o));
}

// --- B-spline basics --------------------------------------------------------------------------------------------

export function expandKnots(distinct: number[], mults: number[]): number[] {
  const out: number[] = [];
  const n = Math.min(distinct.length, mults.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < Math.trunc(mults[i]); k++) out.push(distinct[i]);
  return out;
}

/** The index i with knots[i] <= t < knots[i + 1] in the valid domain. */
export function findSpan(degree: number, t: number, knots: number[], nCtrl: number): number {
  const lo = degree;
  const hi = nCtrl; // the valid domain is [knots[degree], knots[nCtrl]]
  if (t >= knots[hi]) {
    let i = hi - 1;
    while (i > lo && knots[i] === knots[hi]) i--;
    return i;
  }
  if (t <= knots[lo]) return lo;
  let a = lo;
  let b = hi;
  while (b - a > 1) {
    const m = Math.floor((a + b) / 2);
    if (t < knots[m]) b = m;
    else a = m;
  }
  return a;
}

export function basisFuns(span: number, t: number, degree: number, knots: number[]): number[] {
  const N = [1, ...new Array(degree).fill(0)];
  const left = new Array(degree + 1).fill(0);
  const right = new Array(degree + 1).fill(0);
  for (let j = 1; j <= degree; j++) {
    left[j] = t - knots[span + 1 - j];
    right[j] = knots[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const den = right[r + 1] + left[j - r];
      const temp = den !== 0 ? N[r] / den : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

/** Basis functions and their first derivatives (Piegl and Tiller, A2.3, n = 1). */
export function basisFunsDerivs(span: number, t: number, degree: number, knots: number[]): [number[], number[]] {
  const p = degree;
  const ndu: number[][] = [];
  for (let i = 0; i <= p; i++) ndu.push(new Array(p + 1).fill(0));
  ndu[0][0] = 1;
  const left = new Array(p + 1).fill(0);
  const right = new Array(p + 1).fill(0);
  for (let j = 1; j <= p; j++) {
    left[j] = t - knots[span + 1 - j];
    right[j] = knots[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] !== 0 ? ndu[r][j - 1] / ndu[j][r] : 0;
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const N: number[] = [];
  for (let j = 0; j <= p; j++) N.push(ndu[j][p]);
  const D = new Array(p + 1).fill(0);
  for (let r = 0; r <= p; r++) {
    let d = 0;
    const rk = r - 1;
    const pk = p - 1;
    if (r >= 1) {
      const a0 = ndu[pk + 1][rk] !== 0 ? 1 / ndu[pk + 1][rk] : 0;
      d += a0 * ndu[rk][pk];
    }
    if (r <= pk) {
      const a1 = ndu[pk + 1][r] !== 0 ? -1 / ndu[pk + 1][r] : 0;
      d += a1 * ndu[r][pk];
    }
    D[r] = d * p;
  }
  return [N, D];
}

/** A NURBS curve: control points in 2 or 3 dimensions, weights when rational. */
export class NurbsCurve {
  degree: number;
  ctrl: number[][];
  knots: number[];
  weights: number[] | null;
  dim: number;
  constructor(degree: number, ctrl: number[][], knots: number[], weights: number[] | null = null) {
    this.degree = degree;
    this.ctrl = ctrl;
    this.knots = knots;
    this.weights = weights;
    this.dim = ctrl.length ? ctrl[0].length : 3;
    if (knots.length !== ctrl.length + degree + 1) throw new GeomError(`B-curve: ${knots.length} knots for ${ctrl.length} poles of degree ${degree}`);
  }
  get t0(): number {
    return this.knots[this.degree];
  }
  get t1(): number {
    return this.knots[this.ctrl.length];
  }
  eval(t: number): number[] {
    const p = this.degree;
    const span = findSpan(p, t, this.knots, this.ctrl.length);
    const N = basisFuns(span, t, p, this.knots);
    const acc = new Array(this.dim).fill(0);
    let wsum = 0;
    for (let k = 0; k <= p; k++) {
      const idx = span - p + k;
      const w = this.weights ? this.weights[idx] : 1;
      const c = this.ctrl[idx];
      const f = N[k] * w;
      for (let d = 0; d < this.dim; d++) acc[d] += f * c[d];
      wsum += f;
    }
    return this.weights ? acc.map((a) => a / wsum) : acc;
  }
  evalDeriv(t: number): [number[], number[]] {
    const p = this.degree;
    const span = findSpan(p, t, this.knots, this.ctrl.length);
    const [N, D] = basisFunsDerivs(span, t, p, this.knots);
    const A = new Array(this.dim).fill(0);
    const Ad = new Array(this.dim).fill(0);
    let w = 0;
    let wd = 0;
    for (let k = 0; k <= p; k++) {
      const idx = span - p + k;
      const wk = this.weights ? this.weights[idx] : 1;
      const c = this.ctrl[idx];
      for (let d = 0; d < this.dim; d++) {
        A[d] += N[k] * wk * c[d];
        Ad[d] += D[k] * wk * c[d];
      }
      w += N[k] * wk;
      wd += D[k] * wk;
    }
    if (this.weights) {
      const P = A.map((a) => a / w);
      const Pd = P.map((pd, d) => (Ad[d] - wd * pd) / w);
      return [P, Pd];
    }
    return [A, Ad];
  }
  /** The same curve with a knot vector clamped to [t0, t1]. */
  clamped(): NurbsCurve {
    const p = this.degree;
    const [h2, knots2] = clampH(p, homog(this.ctrl, this.weights), [...this.knots]);
    const [pts, ws] = dehomog(h2, !!this.weights);
    return new NurbsCurve(p, pts, knots2, ws);
  }
}

const count = (xs: number[], t: number): number => xs.reduce((s, k) => s + (k === t ? 1 : 0), 0);

/** Boehm knot insertion on homogeneous control points (the weights folded in). */
export function insertKnot(degree: number, ctrl: number[][], knots: number[], t: number, times: number): [number[][], number[]] {
  const p = degree;
  for (let rep = 0; rep < times; rep++) {
    const n = ctrl.length;
    const k = findSpan(p, t, knots, n);
    if (count(knots, t) >= p + 1) break;
    const next: number[][] = [];
    for (let i = 0; i <= n; i++) {
      if (i <= k - p) next.push(ctrl[i]);
      else if (i <= k) {
        const den = knots[i + p] - knots[i];
        const a = den !== 0 ? (t - knots[i]) / den : 0;
        const q: number[] = [];
        for (let d = 0; d < ctrl[0].length; d++) q.push(a * ctrl[i][d] + (1 - a) * ctrl[i - 1][d]);
        next.push(q);
      } else next.push(ctrl[i - 1]);
    }
    knots = [...knots.slice(0, k + 1), t, ...knots.slice(k + 1)];
    ctrl = next;
  }
  return [ctrl, knots];
}

export function homog(ctrl: number[][], weights: number[] | null): number[][] {
  if (!weights) return ctrl.map((c) => [...c, 1]);
  return ctrl.map((c, i) => [...c.map((x) => x * weights[i]), weights[i]]);
}

export function dehomog(h: number[][], rational: boolean): [number[][], number[] | null] {
  const pts: number[][] = [];
  const ws: number[] = [];
  for (const c of h) {
    const w = c[c.length - 1];
    pts.push(c.slice(0, -1).map((x) => x / w));
    ws.push(w);
  }
  return [pts, rational ? ws : null];
}

/** Homogeneous control points and knots clamped to [knots[p], knots[n]]. */
function clampH(p: number, h: number[][], knots: number[]): [number[][], number[]] {
  const t0 = knots[p];
  const t1 = knots[h.length];
  const m0 = count(knots, t0);
  const m1 = count(knots, t1);
  if (m0 < p + 1) [h, knots] = insertKnot(p, h, knots, t0, p + 1 - m0);
  if (m1 < p + 1) [h, knots] = insertKnot(p, h, knots, t1, p + 1 - m1);
  const first = knots.indexOf(t0);
  const last = knots.lastIndexOf(t1);
  const knots2 = knots.slice(first, last + 1);
  const h2 = h.slice(first, last - p);
  if (knots2.length !== h2.length + p + 1) throw new GeomError("clamping produced inconsistent knot vector");
  return [h2, knots2];
}

/** A tensor-product NURBS surface; ctrl[i][j], i along u (nU), j along v (nV). */
export class NurbsSurface {
  p: number;
  q: number;
  ctrl: Vec[][];
  uKnots: number[];
  vKnots: number[];
  weights: number[][] | null;
  nU: number;
  nV: number;
  constructor(p: number, q: number, ctrl: Vec[][], uKnots: number[], vKnots: number[], weights: number[][] | null = null) {
    this.p = p;
    this.q = q;
    this.ctrl = ctrl;
    this.uKnots = uKnots;
    this.vKnots = vKnots;
    this.weights = weights;
    this.nU = ctrl.length;
    this.nV = ctrl.length ? ctrl[0].length : 0;
    if (uKnots.length !== this.nU + p + 1 || vKnots.length !== this.nV + q + 1) throw new GeomError("B-surface: inconsistent knot counts");
  }
  get u0(): number {
    return this.uKnots[this.p];
  }
  get u1(): number {
    return this.uKnots[this.nU];
  }
  get v0(): number {
    return this.vKnots[this.q];
  }
  get v1(): number {
    return this.vKnots[this.nV];
  }
  eval(u: number, v: number): Vec {
    return this.evalDerivs(u, v)[0];
  }
  evalDerivs(u: number, v: number): [Vec, Vec, Vec] {
    const su = findSpan(this.p, u, this.uKnots, this.nU);
    const sv = findSpan(this.q, v, this.vKnots, this.nV);
    const [Nu, Du] = basisFunsDerivs(su, u, this.p, this.uKnots);
    const [Nv, Dv] = basisFunsDerivs(sv, v, this.q, this.vKnots);
    const A = [0, 0, 0];
    const Au = [0, 0, 0];
    const Av = [0, 0, 0];
    let w = 0;
    let wu = 0;
    let wv = 0;
    for (let a = 0; a <= this.p; a++) {
      const i = su - this.p + a;
      const row = this.ctrl[i];
      const wrow = this.weights ? this.weights[i] : null;
      for (let b = 0; b <= this.q; b++) {
        const j = sv - this.q + b;
        const c = row[j];
        const wk = wrow ? wrow[j] : 1;
        const f = Nu[a] * Nv[b] * wk;
        const fu = Du[a] * Nv[b] * wk;
        const fv = Nu[a] * Dv[b] * wk;
        A[0] += f * c[0];
        A[1] += f * c[1];
        A[2] += f * c[2];
        Au[0] += fu * c[0];
        Au[1] += fu * c[1];
        Au[2] += fu * c[2];
        Av[0] += fv * c[0];
        Av[1] += fv * c[1];
        Av[2] += fv * c[2];
        w += f;
        wu += fu;
        wv += fv;
      }
    }
    if (this.weights) {
      const P = [A[0] / w, A[1] / w, A[2] / w];
      const Pu = [(Au[0] - wu * P[0]) / w, (Au[1] - wu * P[1]) / w, (Au[2] - wu * P[2]) / w];
      const Pv = [(Av[0] - wv * P[0]) / w, (Av[1] - wv * P[1]) / w, (Av[2] - wv * P[2]) / w];
      return [P, Pu, Pv];
    }
    return [A, Au, Av];
  }
  normal(u: number, v: number): Vec {
    let [, Su, Sv] = this.evalDerivs(u, v);
    let n = cross(Su, Sv);
    if (norm(n) < 1e-300) {
      // A degenerate point: step a little inside the domain.
      const du = (this.u1 - this.u0) * 1e-4;
      const dv = (this.v1 - this.v0) * 1e-4;
      const uu = Math.min(Math.max(u + du, this.u0), this.u1);
      const vv = Math.min(Math.max(v + dv, this.v0), this.v1);
      [, Su, Sv] = this.evalDerivs(uu, vv);
      n = cross(Su, Sv);
    }
    return unit(n);
  }
  /** The same surface with clamped knot vectors in both directions. */
  clamped(): NurbsSurface {
    const rational = !!this.weights;
    const W = this.weights;
    // Homogeneous coordinates (w x, w y, w z, w).
    const rowsH = this.ctrl.map((row, i) => row.map((c, j) => (rational ? [...c.map((x) => x * W![i][j]), W![i][j]] : [...c.map((x) => x * 1), 1])));
    // Along u: each v column is a curve.
    const newRows: number[][][] = [];
    let ukOut: number[] = [];
    for (let j = 0; j < this.nV; j++) {
      const col = rowsH.map((row) => row[j]);
      const [h2, k2] = clampH(this.p, col, [...this.uKnots]);
      if (j === 0) ukOut = k2;
      newRows.push(h2);
    }
    const nU2 = newRows[0].length;
    const grid: number[][][] = [];
    for (let i = 0; i < nU2; i++) grid.push(newRows.map((col) => col[i]));
    // Along v.
    let vkOut: number[] = [];
    const grid2: number[][][] = [];
    for (let i = 0; i < nU2; i++) {
      const [h2, k2] = clampH(this.q, grid[i], [...this.vKnots]);
      if (i === 0) vkOut = k2;
      grid2.push(h2);
    }
    const ctrl = grid2.map((row) => row.map((c) => [c[0] / c[3], c[1] / c[3], c[2] / c[3]]));
    const weights = rational ? grid2.map((row) => row.map((c) => c[3])) : null;
    return new NurbsSurface(this.p, this.q, ctrl, ukOut, vkOut, weights);
  }
}

// --- exact arcs as rational quadratic NURBS ---------------------------------------------------------------------

/**
 * The exact circular arc from angle a0 to a1 (radians, a1 > a0, span at most 2 pi). `nseg` sets the number of
 * quadratic segments (each under pi); 0 takes the fewest segments of at most 90 degrees.
 */
export function arcNurbs(center: Vec, xAxis: Vec, yAxis: Vec, radius: number, a0: number, a1: number, nseg = 0): NurbsCurve {
  const span = a1 - a0;
  if (span <= 0) throw new GeomError("arc with non-positive span");
  if (nseg <= 0) nseg = Math.max(1, Math.trunc(Math.ceil(span / (Math.PI / 2) - 1e-9)));
  if (span / nseg >= Math.PI - 1e-9) throw new GeomError("arc segment spans >= pi");
  const seg = span / nseg;
  const w = Math.cos(seg / 2);
  const ctrl: number[][] = [];
  const weights: number[] = [];
  const pt = (a: number, r: number): Vec => add(center, add(mul(xAxis, r * Math.cos(a)), mul(yAxis, r * Math.sin(a))));
  for (let s = 0; s < nseg; s++) {
    const b0 = a0 + s * seg;
    const b1 = b0 + seg;
    const bm = 0.5 * (b0 + b1);
    if (s === 0) {
      ctrl.push(pt(b0, radius));
      weights.push(1);
    }
    ctrl.push(pt(bm, radius / w));
    weights.push(w);
    ctrl.push(pt(b1, radius));
    weights.push(1);
  }
  const knots = [0, 0, 0];
  for (let s = 1; s < nseg; s++) knots.push(s / nseg, s / nseg);
  knots.push(1, 1, 1);
  return new NurbsCurve(2, ctrl, knots, weights);
}

// --- cubic interpolation through points ------------------------------------------------------------------------

/**
 * A C1 piecewise-cubic Bezier spline through `points`, as a degree-3 B-spline. Tangent directions default to
 * Catmull-Rom (chord length) estimates. The parameter is the cumulative chord length; interior knots have
 * multiplicity 3 (Bezier segments), and the ends are clamped.
 */
export function interpolateCubic(points: Vec[], tangents: Vec[] | null = null, closed = false): NurbsCurve {
  const pts: Vec[] = [];
  for (const p of points) if (!pts.length || dist(pts[pts.length - 1], p) > 1e-12) pts.push(p);
  const n = pts.length;
  if (n < 2) throw new GeomError("interpolation needs at least two distinct points");
  const chords: number[] = [];
  for (let i = 0; i < n - 1; i++) chords.push(dist(pts[i], pts[i + 1]));
  if (tangents === null) {
    tangents = [];
    for (let i = 0; i < n; i++) {
      let d: Vec;
      if (closed && n > 2) {
        const prv = i > 0 ? pts[i - 1] : pts[n - 2];
        const nxt = i < n - 1 ? pts[i + 1] : pts[1];
        tangents.push(unit(sub(nxt, prv)));
        continue;
      } else if (i === 0) {
        d = n > 2 ? sub(mul(pts[1], 4), add(pts[2], mul(pts[0], 3))) : sub(pts[1], pts[0]);
        tangents.push(norm(d) > 1e-15 ? unit(d) : unit(sub(pts[1], pts[0])));
      } else if (i === n - 1) {
        d = n > 2 ? sub(add(mul(pts[n - 1], 3), pts[n - 3]), mul(pts[n - 2], 4)) : sub(pts[n - 1], pts[n - 2]);
        tangents.push(norm(d) > 1e-15 ? unit(d) : unit(sub(pts[n - 1], pts[n - 2])));
      } else {
        d = sub(pts[i + 1], pts[i - 1]);
        tangents.push(norm(d) > 1e-15 ? unit(d) : unit(sub(pts[i + 1], pts[i])));
      }
    }
  }
  const ctrl: number[][] = [pts[0]];
  const knots = [0, 0, 0, 0];
  let s = 0;
  for (let i = 0; i < n - 1; i++) {
    const c = chords[i];
    ctrl.push(add(pts[i], mul(tangents[i], c / 3)));
    ctrl.push(sub(pts[i + 1], mul(tangents[i + 1], c / 3)));
    ctrl.push(pts[i + 1]);
    s += c;
    if (i < n - 2) knots.push(s, s, s);
  }
  knots.push(s, s, s, s);
  return new NurbsCurve(3, ctrl, knots);
}

/**
 * A loft of rows (curves that share degree, knots and weights) into a surface, cubic in u. Each row is a v curve;
 * the rows are interpolated across u as interpolateCubic does, on homogeneous control points, so rational rows (arcs)
 * stay exact.
 */
export function interpolateCubicSurfaceRows(rows: NurbsCurve[], params: number[]): NurbsSurface {
  if (rows.length < 2) throw new GeomError("lofting needs at least two rows");
  const q = rows[0].degree;
  const vk = rows[0].knots;
  const nV = rows[0].ctrl.length;
  const rational = !!rows[0].weights;
  for (const r of rows) if (r.degree !== q || r.ctrl.length !== nV || r.knots.length !== vk.length) throw new GeomError("lofting rows must share degree and knot structure");
  const H = rows.map((r) => homog(r.ctrl, r.weights));
  const n = rows.length;
  const ctrlRows: number[][][] = [];
  const uk = [params[0], params[0], params[0], params[0]];
  for (let i = 0; i < n - 1; i++) {
    const h = params[i + 1] - params[i];
    if (h <= 0) throw new GeomError("loft parameters must increase");
    const P0 = H[i];
    const P1 = H[i + 1];
    const T0 = colTangent(H, params, i);
    const T1 = colTangent(H, params, i + 1);
    if (i === 0) ctrlRows.push(P0);
    const r1: number[][] = [];
    const r2: number[][] = [];
    for (let j = 0; j < nV; j++) {
      const a: number[] = [];
      const b: number[] = [];
      for (let d = 0; d < 4; d++) {
        a.push(P0[j][d] + (T0[j][d] * h) / 3);
        b.push(P1[j][d] - (T1[j][d] * h) / 3);
      }
      r1.push(a);
      r2.push(b);
    }
    ctrlRows.push(r1, r2, P1);
    if (i < n - 2) uk.push(params[i + 1], params[i + 1], params[i + 1]);
  }
  const last = params[params.length - 1];
  uk.push(last, last, last, last);
  const ctrl = ctrlRows.map((row) => row.map((c) => [c[0] / c[3], c[1] / c[3], c[2] / c[3]]));
  const weights = rational ? ctrlRows.map((row) => row.map((c) => c[3])) : null;
  return new NurbsSurface(3, q, ctrl, uk, [...vk], weights);
}

/** dH/du at row i, for every column (finite differences). */
function colTangent(H: number[][][], params: number[], i: number): number[][] {
  const n = H.length;
  const out: number[][] = [];
  for (let j = 0; j < H[0].length; j++) {
    const t: number[] = [];
    if (n === 2) {
      const a = H[0][j];
      const b = H[1][j];
      const ha = params[1] - params[0];
      for (let d = 0; d < 4; d++) t.push((b[d] - a[d]) / ha);
    } else if (i === 0) {
      const a = H[0][j];
      const b = H[1][j];
      const c = H[2][j];
      const ha = params[1] - params[0];
      const hb = params[2] - params[1];
      // Second order, one sided.
      for (let d = 0; d < 4; d++) t.push((((b[d] - a[d]) / ha) * (2 * ha + hb)) / (ha + hb) - (((c[d] - b[d]) / hb) * ha) / (ha + hb));
    } else if (i === n - 1) {
      const a = H[n - 2][j];
      const b = H[n - 1][j];
      const c = H[n - 3][j];
      const hb = params[n - 1] - params[n - 2];
      const ha = params[n - 2] - params[n - 3];
      for (let d = 0; d < 4; d++) t.push((((b[d] - a[d]) / hb) * (2 * hb + ha)) / (ha + hb) - (((a[d] - c[d]) / ha) * hb) / (ha + hb));
    } else {
      const a = H[i - 1][j];
      const b = H[i][j];
      const c = H[i + 1][j];
      const ha = params[i] - params[i - 1];
      const hb = params[i + 1] - params[i];
      // A weighted central difference (uneven steps).
      for (let d = 0; d < 4; d++) t.push((((c[d] - b[d]) / hb) * ha + ((b[d] - a[d]) / ha) * hb) / (ha + hb));
    }
    out.push(t);
  }
  return out;
}

// --- analytic surfaces ------------------------------------------------------------------------------------------

/** eval(u, v); normal(u, v), the natural unit normal; project(p), the parameters of the closest point. */
export interface Surface {
  eval(u: number, v: number): Vec;
  normal(u: number, v: number): Vec;
  project(p: Vec): [number, number];
}

const eR = (x: Vec, y: Vec, u: number): Vec => add(mul(x, Math.cos(u)), mul(y, Math.sin(u)));

export class Plane implements Surface {
  p: Vec;
  n: Vec;
  x: Vec;
  y: Vec;
  constructor(pvec: Vec, normal: Vec, xAxis: Vec) {
    this.p = pvec;
    this.n = unit(normal);
    this.x = unit(xAxis);
    this.y = cross(this.n, this.x);
  }
  eval(u: number, v: number): Vec {
    return add(this.p, add(mul(this.x, u), mul(this.y, v)));
  }
  normal(): Vec {
    return this.n;
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.p);
    return [dot(d, this.x), dot(d, this.y)];
  }
}

export class Cylinder implements Surface {
  p: Vec;
  a: Vec;
  r: number;
  x: Vec;
  y: Vec;
  constructor(pvec: Vec, axis: Vec, radius: number, xAxis: Vec) {
    this.p = pvec;
    this.a = unit(axis);
    this.r = radius;
    this.x = unit(xAxis);
    this.y = cross(this.a, this.x);
  }
  eval(u: number, v: number): Vec {
    return add(this.p, add(mul(eR(this.x, this.y, u), this.r), mul(this.a, v)));
  }
  normal(u: number): Vec {
    return eR(this.x, this.y, u);
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.p);
    const v = dot(d, this.a);
    return [Math.atan2(dot(d, this.y), dot(d, this.x)), v];
  }
}

/**
 * A cone as Parasolid writes it: R(u, v) = P + vA + (X cos u + Y sin u)(r + v tan a). The XT Format Reference prints
 * "- vA"; SolidWorks data, and the ISO 10303-42 conical_surface, which is the same, use + vA: the apex lies on the
 * -A side and the radius grows along +A. The natural normal points out (radially out, tilted toward the apex).
 */
export class Cone implements Surface {
  p: Vec;
  a: Vec;
  r: number;
  sin: number;
  cos: number;
  tan: number;
  x: Vec;
  y: Vec;
  constructor(pvec: Vec, axis: Vec, radius: number, sinA: number, cosA: number, xAxis: Vec) {
    this.p = pvec;
    this.a = unit(axis);
    this.r = radius;
    this.sin = sinA;
    this.cos = cosA;
    this.tan = sinA / cosA;
    this.x = unit(xAxis);
    this.y = cross(this.a, this.x);
  }
  eval(u: number, v: number): Vec {
    const rho = this.r + v * this.tan;
    return add(add(this.p, mul(this.a, v)), mul(eR(this.x, this.y, u), rho));
  }
  normal(u: number, v: number): Vec {
    // N = rho (e_r - tan a A), normalized: cos a e_r - sin a A (the sign follows rho).
    const n = sub(mul(eR(this.x, this.y, u), this.cos), mul(this.a, this.sin));
    return this.r + v * this.tan < 0 ? mul(n, -1) : n;
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.p);
    const h = dot(d, this.a);
    const rr = norm(sub(d, mul(this.a, h)));
    const u = rr > 1e-300 ? Math.atan2(dot(d, this.y), dot(d, this.x)) : 0;
    // The generator line through (r, 0) in (radial, axial) coordinates, direction (sin a, cos a): closest point s.
    const s = (rr - this.r) * this.sin + h * this.cos;
    return [u, s * this.cos];
  }
}

export class Sphere implements Surface {
  c: Vec;
  r: number;
  a: Vec;
  x: Vec;
  y: Vec;
  constructor(center: Vec, radius: number, axis: Vec, xAxis: Vec) {
    this.c = center;
    this.r = radius;
    this.a = unit(axis);
    this.x = unit(xAxis);
    this.y = cross(this.a, this.x);
  }
  eval(u: number, v: number): Vec {
    return add(this.c, mul(add(mul(eR(this.x, this.y, u), Math.cos(v)), mul(this.a, Math.sin(v))), this.r));
  }
  normal(u: number, v: number): Vec {
    return add(mul(eR(this.x, this.y, u), Math.cos(v)), mul(this.a, Math.sin(v)));
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.c);
    const z = dot(d, this.a);
    const px = dot(d, this.x);
    const py = dot(d, this.y);
    const u = Math.abs(px) + Math.abs(py) > 1e-300 ? Math.atan2(py, px) : 0;
    return [u, Math.atan2(z, Math.hypot(px, py))];
  }
}

export class Torus implements Surface {
  c: Vec;
  a: Vec;
  R: number;
  rr: number;
  x: Vec;
  y: Vec;
  constructor(center: Vec, axis: Vec, major: number, minor: number, xAxis: Vec) {
    this.c = center;
    this.a = unit(axis);
    this.R = major;
    this.rr = minor;
    this.x = unit(xAxis);
    this.y = cross(this.a, this.x);
  }
  eval(u: number, v: number): Vec {
    return add(this.c, add(mul(eR(this.x, this.y, u), this.R + this.rr * Math.cos(v)), mul(this.a, this.rr * Math.sin(v))));
  }
  normal(u: number, v: number): Vec {
    const n = add(mul(eR(this.x, this.y, u), Math.cos(v)), mul(this.a, Math.sin(v)));
    // The natural normal is dP/du x dP/dv: the sign follows R + r cos v.
    return this.R + this.rr * Math.cos(v) < 0 ? mul(n, -1) : n;
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.c);
    const z = dot(d, this.a);
    const px = dot(d, this.x);
    const py = dot(d, this.y);
    const u = Math.abs(px) + Math.abs(py) > 1e-300 ? Math.atan2(py, px) : 0;
    // rho = R + r cos v and z = r sin v hold for doughnut, apple and lemon alike.
    return [u, Math.atan2(z, Math.hypot(px, py) - this.R)];
  }
}

/** A curve given as t -> [point, tangent]. */
export type CurveFn = (t: number) => [Vec, Vec];

export class SweptSurface implements Surface {
  section: CurveFn;
  t0: number;
  t1: number;
  d: Vec;
  constructor(section: CurveFn, t0: number, t1: number, sweep: Vec) {
    this.section = section;
    this.t0 = t0;
    this.t1 = t1;
    this.d = unit(sweep);
  }
  eval(u: number, v: number): Vec {
    return add(this.section(u)[0], mul(this.d, v));
  }
  normal(u: number): Vec {
    return unit(cross(this.section(u)[1], this.d));
  }
  project(p: Vec): [number, number] {
    // Minimize over u the distance from p to the line C(u) + v D.
    let best: [number, number, number] | null = null;
    const n = 64;
    for (let i = 0; i <= n; i++) {
      const t = this.t0 + ((this.t1 - this.t0) * i) / n;
      const [c] = this.section(t);
      const dd = sub(p, c);
      const v = dot(dd, this.d);
      const e = norm(sub(dd, mul(this.d, v)));
      if (best === null || e < best[0]) best = [e, t, v];
    }
    let t = best![1];
    const lo = Math.max(this.t0, t - (this.t1 - this.t0) / n);
    const hi = Math.min(this.t1, t + (this.t1 - this.t0) / n);
    const f = (tt: number): number => {
      const [c] = this.section(tt);
      const dd = sub(p, c);
      return norm(sub(dd, mul(this.d, dot(dd, this.d))));
    };
    t = golden(f, lo, hi);
    const [c] = this.section(t);
    return [t, dot(sub(p, c), this.d)];
  }
}

export class SpunSurface implements Surface {
  profile: CurveFn;
  t0: number;
  t1: number;
  base: Vec;
  a: Vec;
  constructor(profile: CurveFn, t0: number, t1: number, base: Vec, axis: Vec) {
    this.profile = profile;
    this.t0 = t0;
    this.t1 = t1;
    this.base = base;
    this.a = unit(axis);
  }
  eval(u: number, v: number): Vec {
    const [c] = this.profile(u);
    const z = add(this.base, mul(this.a, dot(sub(c, this.base), this.a)));
    const r = sub(c, z);
    return add(z, add(mul(r, Math.cos(v)), mul(cross(this.a, r), Math.sin(v))));
  }
  normal(u: number, v: number): Vec {
    const [c, tc] = this.profile(u);
    const z = add(this.base, mul(this.a, dot(sub(c, this.base), this.a)));
    const r = sub(c, z);
    // dP/du = rotate(tc), dP/dv = rotate(A x r)
    return unit(cross(rotate(tc, this.a, v), rotate(cross(this.a, r), this.a, v)));
  }
  project(p: Vec): [number, number] {
    const d = sub(p, this.base);
    const h = dot(d, this.a);
    const radial = sub(d, mul(this.a, h));
    const rr = norm(radial);
    // The u that minimizes the distance in the (axial, radial) half-plane.
    const f = (t: number): number => {
      const [c] = this.profile(t);
      const dc = sub(c, this.base);
      const hc = dot(dc, this.a);
      const rc = norm(sub(dc, mul(this.a, hc)));
      return Math.hypot(hc - h, rc - rr);
    };
    const n = 64;
    let best = 0;
    let fb = Infinity;
    for (let i = 0; i <= n; i++) {
      const fi = f(this.t0 + ((this.t1 - this.t0) * i) / n);
      if (fi < fb) {
        fb = fi;
        best = i;
      }
    }
    let t = this.t0 + ((this.t1 - this.t0) * best) / n;
    t = golden(f, Math.max(this.t0, t - (this.t1 - this.t0) / n), Math.min(this.t1, t + (this.t1 - this.t0) / n));
    const [c] = this.profile(t);
    const dc = sub(c, this.base);
    const rcv = sub(dc, mul(this.a, dot(dc, this.a)));
    if (norm(rcv) < 1e-300 || rr < 1e-300) return [t, 0];
    const x = unit(rcv);
    const y = cross(this.a, x);
    return [t, Math.atan2(dot(radial, y), dot(radial, x))];
  }
}

/**
 * The surface interface over a NurbsSurface, with a cached grid of samples for projection. `ext` widens the
 * parameter domain of projections (Parasolid B-surfaces may extend past their knot range).
 */
export class NurbsSurfaceAdapter implements Surface {
  s: NurbsSurface;
  grid: number;
  ext: [number, number, number, number];
  private samples: [number, number, Vec][] | null = null;
  last: [number, number] | null = null;
  constructor(s: NurbsSurface, ext: [number, number, number, number] | null = null, grid = 20) {
    this.s = s;
    this.grid = grid;
    const du = s.u1 - s.u0;
    const dv = s.v1 - s.v0;
    this.ext = ext ?? [s.u0 - 0.25 * du, s.u1 + 0.25 * du, s.v0 - 0.25 * dv, s.v1 + 0.25 * dv];
  }
  eval(u: number, v: number): Vec {
    return this.s.eval(u, v);
  }
  normal(u: number, v: number): Vec {
    return this.s.normal(u, v);
  }
  private gridSamples(): [number, number, Vec][] {
    if (!this.samples) {
      const s = this.s;
      const g = this.grid;
      const out: [number, number, Vec][] = [];
      for (let i = 0; i <= g; i++) {
        const u = s.u0 + ((s.u1 - s.u0) * i) / g;
        for (let j = 0; j <= g; j++) {
          const v = s.v0 + ((s.v1 - s.v0) * j) / g;
          out.push([u, v, s.eval(u, v)]);
        }
      }
      this.samples = out;
    }
    return this.samples;
  }
  project(p: Vec): [number, number] {
    let best: [number, number, number] | null = null;
    for (const [u, v, q] of this.gridSamples()) {
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const dz = q[2] - p[2];
      const d = dx * dx + dy * dy + dz * dz;
      if (best === null || d < best[0]) best = [d, u, v];
    }
    const cands: [number, number][] = [[best![1], best![2]]];
    if (this.last) cands.push(this.last);
    let res: [number, number, number] | null = null;
    for (const [u0, v0] of cands) {
      const r = newtonProject(this.s, p, u0, v0, this.ext);
      if (res === null || r[2] < res[2]) res = r;
    }
    this.last = [res![0], res![1]];
    return [res![0], res![1]];
  }
}

/** Damped Gauss-Newton closest-point iteration from (u, v), within dom. */
export function newtonProject(s: NurbsSurface, p: Vec, u: number, v: number, dom: [number, number, number, number]): [number, number, number] {
  const [u0, u1, v0, v1] = dom;
  let [S, Su, Sv] = s.evalDerivs(u, v);
  let d = dist(S, p);
  for (let it = 0; it < 60; it++) {
    const r = sub(S, p);
    const a11 = dot(Su, Su);
    const a12 = dot(Su, Sv);
    const a22 = dot(Sv, Sv);
    const b1 = -dot(r, Su);
    const b2 = -dot(r, Sv);
    const det = a11 * a22 - a12 * a12;
    if (Math.abs(det) < 1e-300) break;
    const du = (b1 * a22 - b2 * a12) / det;
    const dv = (a11 * b2 - a12 * b1) / det;
    let step = 1;
    let improved = false;
    for (let h = 0; h < 12; h++) {
      const un = Math.min(Math.max(u + step * du, u0), u1);
      const vn = Math.min(Math.max(v + step * dv, v0), v1);
      const [Sn, Sun, Svn] = s.evalDerivs(un, vn);
      const dn = dist(Sn, p);
      if (dn <= d) {
        u = un;
        v = vn;
        S = Sn;
        Su = Sun;
        Sv = Svn;
        d = dn;
        improved = true;
        break;
      }
      step *= 0.5;
    }
    if (!improved || (Math.abs(du) < 1e-13 && Math.abs(dv) < 1e-13)) break;
  }
  return [u, v, d];
}

export function rotate(v: Vec, axis: Vec, ang: number): Vec {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return add(add(mul(v, c), mul(cross(axis, v), s)), mul(axis, dot(axis, v) * (1 - c)));
}

export function golden(f: (t: number) => number, a: number, b: number, iters = 60): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let i = 0; i < iters; i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  return 0.5 * (a + b);
}
