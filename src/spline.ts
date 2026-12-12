// Splines in profile coordinates. A spline segment of a path is stored either as the points it passes through
// (the form a user draws) or as an exact B-spline (the form an import or a projected edge brings). Both reach the
// kernels as one B-spline: a through-point spline is turned into one here, so the two kernels and the sampling
// used for display, areas and hit tests all see the same curve.
import type { V2 } from "./model.ts";

/** A B-spline of any degree: clamped or not, rational when `weights` is given. `knots` are the distinct knots. */
export interface BSpline {
  degree: number;
  poles: V2[];
  weights?: number[];
  knots: number[];
  mults: number[];
}

/**
 * A spline through points: the curve passes through the point a of the segment, the interior points `through`, and
 * the point b. `ends`, when given, holds the unit directions of the curve at a and at b (both in the direction from a
 * to b). A closed spline is drawn as two segments that share one direction at each join, so the joins stay smooth
 * when any point moves.
 */
export interface ThroughSpline {
  through: V2[];
  ends?: [V2, V2];
}

/** The curve of a spline segment: through points, or an exact BSpline from its first pole (point a) to its last (point b). */
export type SplineData = ThroughSpline | BSpline;

export const isThrough = (s: SplineData): s is ThroughSpline => "through" in s;

/** The full knot vector: each knot repeated by its multiplicity. */
function fullKnots(bs: BSpline): number[] {
  const out: number[] = [];
  bs.knots.forEach((k, i) => {
    for (let j = 0; j < bs.mults[i]; j++) out.push(k);
  });
  return out;
}

/** The interval of parameters the curve is defined on. */
export function domain(bs: BSpline): [number, number] {
  const kn = fullKnots(bs);
  return [kn[bs.degree], kn[kn.length - 1 - bs.degree]];
}

/** Index of the knot span holding u, in the full knot vector. */
function span(kn: number[], p: number, nPoles: number, u: number): number {
  if (u >= kn[nPoles]) return nPoles - 1;
  if (u <= kn[p]) return p;
  let lo = p;
  let hi = nPoles;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (u < kn[mid]) hi = mid;
    else lo = mid;
  }
  return lo;
}

type H3 = [number, number, number];

/** de Boor: the point of the curve with homogeneous poles `H` and full knots `kn` at u. */
function deBoor(kn: number[], deg: number, H: H3[], u: number): H3 {
  const k = span(kn, deg, H.length, u);
  const d: H3[] = [];
  for (let j = 0; j <= deg; j++) d.push([...H[k - deg + j]] as H3);
  for (let r = 1; r <= deg; r++) {
    for (let j = deg; j >= r; j--) {
      const i = k - deg + j;
      const den = kn[i + deg - r + 1] - kn[i];
      const a = den > 0 ? (u - kn[i]) / den : 0;
      for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
    }
  }
  return d[deg];
}

/** The point and the derivative of the curve at u (homogeneous coordinates, so a rational curve works too). */
export function evalSpline(bs: BSpline, u: number, kn = fullKnots(bs)): { p: V2; d: V2 } {
  const deg = bs.degree;
  const H: H3[] = bs.poles.map((q, i) => [q[0] * (bs.weights?.[i] ?? 1), q[1] * (bs.weights?.[i] ?? 1), bs.weights?.[i] ?? 1]);
  const h = deBoor(kn, deg, H, u);
  const p: V2 = [h[0] / h[2], h[1] / h[2]];
  if (deg < 1) return { p, d: [0, 0] };
  // The derivative of the homogeneous curve is a B-spline of one degree less, on the scaled differences of poles.
  const dH: H3[] = [];
  for (let i = 0; i + 1 < H.length; i++) {
    const den = kn[i + deg + 1] - kn[i + 1];
    const f = den > 0 ? deg / den : 0;
    dH.push([f * (H[i + 1][0] - H[i][0]), f * (H[i + 1][1] - H[i][1]), f * (H[i + 1][2] - H[i][2])]);
  }
  const hd = deg === 1 ? dH[Math.max(0, Math.min(span(kn, deg, H.length, u) - 1, dH.length - 1))] : deBoor(kn.slice(1, kn.length - 1), deg - 1, dH, u);
  return { p, d: [(hd[0] - p[0] * hd[2]) / h[2], (hd[1] - p[1] * hd[2]) / h[2]] };
}

/** Points along the curve, both ends included: `perSpan` in each knot span (more for a high degree). */
export function sampleSpline(bs: BSpline, perSpan = 16): V2[] {
  const kn = fullKnots(bs);
  const [lo, hi] = domain(bs);
  const spans = bs.knots.filter((k) => k >= lo - 1e-12 && k <= hi + 1e-12);
  const out: V2[] = [];
  const n = Math.max(2, perSpan * Math.max(1, bs.degree - 1));
  for (let s = 0; s + 1 < spans.length; s++) {
    for (let i = s === 0 ? 0 : 1; i <= n; i++) out.push(evalSpline(bs, spans[s] + ((spans[s + 1] - spans[s]) * i) / n, kn).p);
  }
  return out;
}

const GL = [
  [-0.9602898564975363, 0.1012285362903763],
  [-0.7966664774136267, 0.2223810344533745],
  [-0.5255324099163290, 0.3137066458778873],
  [-0.1834346424956498, 0.3626837833783620],
  [0.1834346424956498, 0.3626837833783620],
  [0.5255324099163290, 0.3137066458778873],
  [0.7966664774136267, 0.2223810344533745],
  [0.9602898564975363, 0.1012285362903763],
];

/** The integral of (x dy - y dx) / 2 along the curve: the signed area it adds to a closed outline. */
export function splineAreaTerm(bs: BSpline): number {
  const kn = fullKnots(bs);
  const [lo, hi] = domain(bs);
  const spans = bs.knots.filter((k) => k >= lo - 1e-12 && k <= hi + 1e-12);
  let a = 0;
  for (let s = 0; s + 1 < spans.length; s++) {
    const h = (spans[s + 1] - spans[s]) / 2;
    const m = (spans[s + 1] + spans[s]) / 2;
    for (const [x, w] of GL) {
      const { p, d } = evalSpline(bs, m + h * x, kn);
      a += (w * h * (p[0] * d[1] - p[1] * d[0])) / 2;
    }
  }
  return a;
}

/** The point of the curve nearest q, and its distance. Coarse samples, then a golden-section search. */
export function closestOnSpline(bs: BSpline, q: V2): { u: number; p: V2; dist: number } {
  const kn = fullKnots(bs);
  const [lo, hi] = domain(bs);
  const n = 8 * Math.max(4, bs.poles.length);
  const d2 = (u: number) => {
    const p = evalSpline(bs, u, kn).p;
    return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
  };
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i <= n; i++) {
    const v = d2(lo + ((hi - lo) * i) / n);
    if (v < bd) {
      bd = v;
      best = i;
    }
  }
  let a = lo + ((hi - lo) * Math.max(0, best - 1)) / n;
  let b = lo + ((hi - lo) * Math.min(n, best + 1)) / n;
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = d2(c);
  let fd = d2(d);
  for (let it = 0; it < 60 && b - a > 1e-12 * (hi - lo); it++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = d2(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = d2(d);
    }
  }
  const u = (a + b) / 2;
  const p = evalSpline(bs, u, kn).p;
  return { u, p, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

/** Centripetal parameters of the points on [0, 1], so that the curve does not loop between close points. */
function centripetal(pts: V2[]): number[] {
  const t = [0];
  for (let i = 1; i < pts.length; i++) t.push(t[i - 1] + Math.sqrt(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]) || 1e-9));
  return t.map((v) => v / t[t.length - 1]);
}

/** Solves A x = b for the two columns of b at once, by elimination with partial pivoting; rows are [...A, bx, by]. */
function solveRows(rows: number[][]): V2[] {
  const n = rows.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[piv][c])) piv = r;
    [rows[c], rows[piv]] = [rows[piv], rows[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = rows[r][c] / rows[c][c];
      if (f !== 0) for (let q = c; q < n + 2; q++) rows[r][q] -= f * rows[c][q];
    }
  }
  return rows.map((row, i) => [row[n] / row[i], row[n + 1] / row[i]] as V2);
}

/** Distinct knots and their multiplicities, from the full knot vector. */
function compactKnots(kn: number[]): { knots: number[]; mults: number[] } {
  const knots: number[] = [];
  const mults: number[] = [];
  for (const k of kn) {
    if (knots.length && Math.abs(knots[knots.length - 1] - k) < 1e-12) mults[mults.length - 1]++;
    else {
      knots.push(k);
      mults.push(1);
    }
  }
  return { knots, mults };
}

/**
 * The cubic B-spline through the points with given unit directions at the two ends (The NURBS Book, 9.2.2): two
 * poles more than points, the first and last spans set by the directions, scaled by the length of the chords.
 */
function interpolateEnds(pts: V2[], e0: V2, e1: V2): BSpline {
  const n = pts.length - 1;
  const p = 3;
  const N = n + 3;
  const ts = centripetal(pts);
  let chord = 0;
  for (let i = 1; i <= n; i++) chord += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const kn: number[] = new Array(p + 1).fill(0);
  for (let j = 1; j <= n - p + 2; j++) {
    let s = 0;
    for (let i = j - 1; i <= j + p - 2; i++) s += ts[i];
    kn.push(s / p);
  }
  for (let i = 0; i <= p; i++) kn.push(1);
  const row = () => new Array(N + 2).fill(0);
  const rows: number[][] = [];
  const first = row();
  first[0] = 1;
  first[N] = pts[0][0];
  first[N + 1] = pts[0][1];
  rows.push(first);
  const f0 = (kn[p + 1] / p) * chord;
  const d0 = row();
  d0[0] = -1;
  d0[1] = 1;
  d0[N] = e0[0] * f0;
  d0[N + 1] = e0[1] * f0;
  rows.push(d0);
  for (let k = 1; k < n; k++) {
    const r = row();
    const at = span(kn, p, N, ts[k]);
    const basis = basisFunctions(kn, p, at, ts[k]);
    for (let j = 0; j <= p; j++) r[at - p + j] = basis[j];
    r[N] = pts[k][0];
    r[N + 1] = pts[k][1];
    rows.push(r);
  }
  const f1 = ((1 - kn[N - 1]) / p) * chord;
  const d1 = row();
  d1[N - 2] = -1;
  d1[N - 1] = 1;
  d1[N] = e1[0] * f1;
  d1[N + 1] = e1[1] * f1;
  rows.push(d1);
  const last = row();
  last[N - 1] = 1;
  last[N] = pts[n][0];
  last[N + 1] = pts[n][1];
  rows.push(last);
  const poles = solveRows(rows);
  poles[0] = [pts[0][0], pts[0][1]];
  poles[N - 1] = [pts[n][0], pts[n][1]];
  return { degree: p, poles, ...compactKnots(kn) };
}

/**
 * The cubic B-spline through the points (fewer points give a line or a parabola): centripetal parameters and
 * knots by averaging (The NURBS Book, 9.2.1), so the curve does not loop between close points. With `ends`, the
 * curve leaves the first point and reaches the last in the given directions.
 */
export function interpolate(pts: V2[], ends?: [V2, V2]): BSpline {
  const n = pts.length - 1;
  if (n < 1) throw new Error("A spline needs two points");
  if (ends) return interpolateEnds(pts, ends[0], ends[1]);
  const deg = Math.min(3, n);
  const ts = centripetal(pts);
  const kn: number[] = new Array(deg + 1).fill(0);
  for (let j = 1; j <= n - deg; j++) {
    let s = 0;
    for (let i = j; i < j + deg; i++) s += ts[i];
    kn.push(s / deg);
  }
  for (let i = 0; i <= deg; i++) kn.push(1);
  // Solve N c = pts, with N[i][j] the basis function j at parameter i.
  const rows: number[][] = [];
  for (let i = 0; i <= n; i++) {
    const row = new Array(n + 1).fill(0);
    const k = span(kn, deg, n + 1, ts[i]);
    const basis = basisFunctions(kn, deg, k, ts[i]);
    for (let j = 0; j <= deg; j++) row[k - deg + j] = basis[j];
    rows.push([...row, pts[i][0], pts[i][1]]);
  }
  const poles = solveRows(rows);
  poles[0] = [pts[0][0], pts[0][1]];
  poles[n] = [pts[n][0], pts[n][1]];
  return { degree: deg, poles, ...compactKnots(kn) };
}

function basisFunctions(kn: number[], p: number, k: number, u: number): number[] {
  const N = new Array(p + 1).fill(0);
  N[0] = 1;
  const left: number[] = [];
  const right: number[] = [];
  for (let j = 1; j <= p; j++) {
    left[j] = u - kn[k + 1 - j];
    right[j] = kn[k + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const den = right[r + 1] + left[j - r];
      const tmp = den > 0 ? N[r] / den : 0;
      N[r] = saved + right[r + 1] * tmp;
      saved = left[j - r] * tmp;
    }
    N[j] = saved;
  }
  return N;
}

/** The B-spline of a segment from point a to point b. */
export function splineCurve(a: V2, b: V2, s: SplineData): BSpline {
  if (isThrough(s)) return interpolate([a, ...s.through, b], s.ends);
  // The ends of the curve are the points of the segment, even if one of them was moved without the curve.
  const n = s.poles.length;
  if (s.poles[0][0] === a[0] && s.poles[0][1] === a[1] && s.poles[n - 1][0] === b[0] && s.poles[n - 1][1] === b[1]) return s;
  return { ...s, poles: s.poles.map((p, i) => (i === 0 ? [a[0], a[1]] : i === n - 1 ? [b[0], b[1]] : p) as V2) };
}

/** The same curve walked the other way. */
export function reverseSpline(s: SplineData): SplineData {
  if (isThrough(s)) return { through: [...s.through].reverse(), ...(s.ends ? { ends: [[-s.ends[1][0], -s.ends[1][1]], [-s.ends[0][0], -s.ends[0][1]]] as [V2, V2] } : {}) };
  const lo = s.knots[0];
  const hi = s.knots[s.knots.length - 1];
  const out: BSpline = {
    degree: s.degree,
    poles: [...s.poles].reverse(),
    knots: s.knots.map((k) => lo + hi - k).reverse(),
    mults: [...s.mults].reverse(),
  };
  if (s.weights) out.weights = [...s.weights].reverse();
  return out;
}

/** The curve with every point carried by an affine map (translation, rotation, mirror, scaling): weights are unchanged. */
export function mapSpline(s: SplineData, f: (p: V2) => V2): SplineData {
  if (isThrough(s)) {
    if (!s.ends) return { through: s.through.map(f) };
    // A direction goes by the linear part of the map, and is scaled back to unit length.
    const o = f([0, 0]);
    const dir = (t: V2): V2 => {
      const q = f(t);
      const v: V2 = [q[0] - o[0], q[1] - o[1]];
      const l = Math.hypot(v[0], v[1]) || 1;
      return [v[0] / l, v[1] / l];
    };
    return { through: s.through.map(f), ends: [dir(s.ends[0]), dir(s.ends[1])] };
  }
  const out: BSpline = { degree: s.degree, poles: s.poles.map(f), knots: [...s.knots], mults: [...s.mults] };
  if (s.weights) out.weights = [...s.weights];
  return out;
}

/**
 * The curve with the end points of its segment moved: a through-point spline follows by itself; the poles of an
 * exact B-spline move by the shift of the end points, blended along the pole list (a shift of both ends alike
 * moves the whole curve).
 */
export function moveSplineEnds(s: SplineData, da: V2, db: V2): SplineData {
  if (isThrough(s) || (!da[0] && !da[1] && !db[0] && !db[1])) return s;
  const n = s.poles.length;
  const out: BSpline = { ...s, poles: s.poles.map((p, i) => {
    const f = n > 1 ? i / (n - 1) : 0;
    return [p[0] + da[0] + (db[0] - da[0]) * f, p[1] + da[1] + (db[1] - da[1]) * f] as V2;
  }) };
  return out;
}

/** Parameters of the curve where it is cut at the parameter u: two B-splines (knot insertion to full multiplicity). */
export function splitSpline(bs: BSpline, u: number): [BSpline, BSpline] {
  const deg = bs.degree;
  let kn = fullKnots(bs);
  let H: [number, number, number][] = bs.poles.map((p, i) => [p[0] * (bs.weights?.[i] ?? 1), p[1] * (bs.weights?.[i] ?? 1), bs.weights?.[i] ?? 1]);
  const [lo, hi] = domain(bs);
  const cnt = kn.filter((k) => Math.abs(k - u) < 1e-12).length;
  for (let r = cnt; r < deg; r++) {
    const k = span(kn, deg, H.length, u);
    const nH: [number, number, number][] = [];
    for (let i = 0; i <= H.length; i++) {
      if (i <= k - deg) nH.push(H[i]);
      else if (i > k) nH.push(H[i - 1]);
      else {
        const den = kn[i + deg] - kn[i];
        const a = den > 0 ? (u - kn[i]) / den : 0;
        nH.push([0, 1, 2].map((c) => (1 - a) * H[i - 1][c] + a * H[i][c]) as [number, number, number]);
      }
    }
    kn = [...kn.slice(0, k + 1), u, ...kn.slice(k + 1)];
    H = nH;
  }
  // Now u is a knot of multiplicity deg: the pole at its first position ends the left part.
  const first = kn.indexOf(kn.find((k) => Math.abs(k - u) < 1e-12)!);
  const nl = first; // poles of the left part: indices 0 .. first - 1 ... plus the pole at the knot
  const mk = (kk: number[], hh: [number, number, number][]): BSpline => {
    const knots: number[] = [];
    const mults: number[] = [];
    for (const v of kk) {
      if (knots.length && Math.abs(knots[knots.length - 1] - v) < 1e-12) mults[mults.length - 1]++;
      else {
        knots.push(v);
        mults.push(1);
      }
    }
    const rational = hh.some((h) => Math.abs(h[2] - 1) > 1e-12);
    const out: BSpline = { degree: deg, poles: hh.map((h) => [h[0] / h[2], h[1] / h[2]] as V2), knots, mults };
    if (rational) out.weights = hh.map((h) => h[2]);
    return out;
  };
  // Left: knots up to and including the first u, closed with u to full multiplicity deg + 1; poles 0 .. nl - 1 + 1.
  const leftKn = [...kn.slice(0, first), ...new Array(deg + 1).fill(u)];
  const leftH = H.slice(0, leftKn.length - deg - 1);
  const rightKn = [...new Array(deg + 1).fill(u), ...kn.slice(first + deg)];
  const rightH = H.slice(H.length - (rightKn.length - deg - 1));
  void nl;
  void lo;
  void hi;
  return [mk(leftKn, leftH), mk(rightKn, rightH)];
}
