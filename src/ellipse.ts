// Ellipses as exact B-splines. Mill has no ellipse shape: an ellipse (or an elliptic arc) is a chain of rational
// quadratic B-spline pieces, built the way a NURBS circle is, so both kernels, the DXF writer and the sampler take it
// as the spline it is.
import type { PathProfile, V2 } from "./model.ts";
import type { BSpline } from "./spline.ts";

/**
 * The pieces of the ellipse point(t) = c + u cos t + v sin t, from t0 through `sweep` (negative runs the other way),
 * as exact spline pieces each of at most a quarter turn (one rational quadratic arc; the kernels take a longer
 * piece with an interior knot a little off). A full turn gives four pieces. Each piece runs from its first pole
 * to its last; the pieces follow one another.
 */
export function ellipseCurves(c: V2, u: V2, v: V2, t0: number, sweep: number): BSpline[] {
  const at = (t: number, r = 1): V2 => [c[0] + r * (u[0] * Math.cos(t) + v[0] * Math.sin(t)), c[1] + r * (u[1] * Math.cos(t) + v[1] * Math.sin(t))];
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const out: BSpline[] = [];
  for (let p = 0; p < pieces; p++) {
    const s0 = t0 + (sweep * p) / pieces;
    const ps = sweep / pieces;
    const arcs = Math.max(1, Math.ceil(Math.abs(ps) / (Math.PI / 2) - 1e-9));
    const th = ps / arcs;
    const w = Math.cos(th / 2);
    const poles: V2[] = [at(s0)];
    const weights = [1];
    for (let k = 0; k < arcs; k++) {
      poles.push(at(s0 + th * (k + 0.5), 1 / w), at(s0 + th * (k + 1)));
      weights.push(w, 1);
    }
    const knots = Array.from({ length: arcs + 1 }, (_, k) => k);
    const mults = knots.map((_, k) => (k === 0 || k === arcs ? 3 : 2));
    out.push({ degree: 2, poles, weights, knots, mults });
  }
  return out;
}

type V3 = [number, number, number];

/**
 * The ellipse through sample points of one plane (at least 5, not all on a circle's worth of noise): center, semi-major
 * vector and semi-minor vector, or null when the points are not an ellipse. Least-squares conic fit.
 */
export function fitEllipse(pts: V3[]): { c: V3; u: V3; v: V3 } | null {
  if (pts.length < 6) return null;
  const o = pts[0];
  // A plane basis from the farthest point and the point that makes the widest triangle.
  const d = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const cr = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const nrm = (p: V3): number => Math.hypot(p[0], p[1], p[2]);
  const dt = (p: V3, q: V3): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  let far = pts[0];
  for (const p of pts) if (nrm(d(p, o)) > nrm(d(far, o))) far = p;
  const ex = d(far, o);
  const lx = nrm(ex);
  if (lx === 0) return null;
  const x: V3 = [ex[0] / lx, ex[1] / lx, ex[2] / lx];
  let n: V3 = [0, 0, 0];
  for (const p of pts) {
    const c = cr(x, d(p, o));
    if (nrm(c) > nrm(n)) n = c;
  }
  const ln = nrm(n);
  if (ln < 1e-9 * lx * lx) return null;
  n = [n[0] / ln, n[1] / ln, n[2] / ln];
  const y = cr(n, x);
  const scale = lx;
  const q = pts.map((p): V2 => [dt(d(p, o), x) / scale, dt(d(p, o), y) / scale]);
  if (q.some((p, i) => Math.abs(dt(d(pts[i], o), n)) > 1e-5 * scale)) return null;
  // Normal equations of the conic A x^2 + B xy + C y^2 + D x + E y + F = 0: the eigenvector of the least eigenvalue.
  const M = Array.from({ length: 6 }, () => new Array(6).fill(0));
  for (const [px, py] of q) {
    const r = [px * px, px * py, py * py, px, py, 1];
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) M[i][j] += r[i] * r[j];
  }
  const { vals, vecs } = jacobi(M);
  let k = 0;
  for (let i = 1; i < 6; i++) if (vals[i] < vals[k]) k = i;
  const [A, B, C, D, E, F] = vecs.map((row) => row[k]);
  const det = 4 * A * C - B * B;
  if (det <= 1e-12 * (A * A + B * B + C * C)) return null;
  const cx = (B * E - 2 * C * D) / det;
  const cy = (B * D - 2 * A * E) / det;
  const F0 = (D * cx + E * cy) / 2 + F;
  // Quadratic form [[A, B/2], [B/2, C]]: eigenvalues l1, l2 and axes.
  const tr = A + C, df = A - C;
  const rt = Math.sqrt(df * df + B * B);
  const l1 = (tr + rt) / 2, l2 = (tr - rt) / 2;
  if (!(-F0 / l1 > 0 && -F0 / l2 > 0)) return null;
  const ang = 0.5 * Math.atan2(B, df); // direction of the eigenvalue l1
  const e1: V2 = [Math.cos(ang), Math.sin(ang)], e2: V2 = [-Math.sin(ang), Math.cos(ang)];
  const r1 = Math.sqrt(-F0 / l1), r2 = Math.sqrt(-F0 / l2);
  const [major, a, minor, b]: [V2, number, V2, number] = r1 >= r2 ? [e1, r1, e2, r2] : [e2, r2, e1, r1];
  const w = (e: V2, s: number): V3 => [(e[0] * x[0] + e[1] * y[0]) * s * scale, (e[0] * x[1] + e[1] * y[1]) * s * scale, (e[0] * x[2] + e[1] * y[2]) * s * scale];
  const cw = w([cx, cy], 1);
  return { c: [o[0] + cw[0], o[1] + cw[1], o[2] + cw[2]], u: w(major, a), v: w(minor, b) };
}

/** Eigenvalues and eigenvectors (columns of vecs) of a small symmetric matrix by Jacobi rotations. */
function jacobi(M: number[][]): { vals: number[]; vecs: number[][] } {
  const n = M.length;
  const A = M.map((r) => r.slice());
  const V: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] * A[i][j];
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(A[p][q]) < 1e-300) continue;
        const th = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = A[k][p], akq = A[k][q];
          A[k][p] = c * akp - s * akq;
          A[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = A[p][k], aqk = A[q][k];
          A[p][k] = c * apk - s * aqk;
          A[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return { vals: A.map((r, i) => r[i]), vecs: V };
}

/**
 * Start parameter and signed sweep of an elliptic edge, from points along it in order (the first is its start, the
 * last its end): the turn of the parameter angle, summed step by step.
 */
export function ellipseSweep(e: { c: V3; u: V3; v: V3 }, pts: V3[]): { t0: number; sweep: number } {
  const dt = (p: V3, q: V3): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const uu = dt(e.u, e.u), vv = dt(e.v, e.v);
  const par = (p: V3): number => {
    const r: V3 = [p[0] - e.c[0], p[1] - e.c[1], p[2] - e.c[2]];
    return Math.atan2(dt(r, e.v) / vv, dt(r, e.u) / uu);
  };
  let sweep = 0;
  let prev = par(pts[0]);
  const t0 = prev;
  for (let i = 1; i < pts.length; i++) {
    const t = par(pts[i]);
    let dd = t - prev;
    while (dd > Math.PI) dd -= 2 * Math.PI;
    while (dd <= -Math.PI) dd += 2 * Math.PI;
    sweep += dd;
    prev = t;
  }
  return { t0, sweep };
}

/** The numbers of an ellipse sketch shape: center, the semi-axes a (along the direction rot) and b (across it), and rot in degrees. Drawn with a >= b. */
export interface EllipseShape {
  x: number;
  y: number;
  a: number;
  b: number;
  rot: number;
}

const RAD = Math.PI / 180;

/** The vectors u and v of the point(t) = c + u cos t + v sin t form: the semi-axis a along rot and b across it. */
function axes(e: EllipseShape): { c: V2; u: V2; v: V2 } {
  const cs = Math.cos(e.rot * RAD);
  const sn = Math.sin(e.rot * RAD);
  return { c: [e.x, e.y], u: [e.a * cs, e.a * sn], v: [-e.b * sn, e.b * cs] };
}

/**
 * A closed path of four exact rational spline pieces for the ellipse, with its points at the ends of the axes
 * (point 1 at the end of the axis a, then counterclockwise). The ids of `keep`, if given, carry over so that
 * dimensions and constraints that name the points and segments survive an edit of the numbers.
 */
export function ellipsePath(e: EllipseShape, keep?: PathProfile): PathProfile {
  const { c, u, v } = axes(e);
  const pieces = ellipseCurves(c, u, v, 0, 2 * Math.PI);
  const ids = keep && keep.pts.length === 4 && keep.segs.length === 4 ? { pts: keep.pts.map((q) => q.id), segs: keep.segs.map((q) => q.id), next: keep.next } : { pts: [1, 2, 3, 4], segs: [101, 102, 103, 104], next: 200 };
  return {
    type: "path",
    pts: pieces.map((bs, k) => ({ id: ids.pts[k], x: bs.poles[0][0], y: bs.poles[0][1] })),
    segs: pieces.map((bs, k) => ({ id: ids.segs[k], a: ids.pts[k], b: ids.pts[(k + 1) % 4], spline: bs })),
    next: ids.next,
  };
}

/**
 * The numbers of a path that is an ellipse made by ellipsePath (possibly moved, turned or mirrored since), or null for
 * any other path, or one that has been bent out of an ellipse by a constraint on one of its points.
 */
export function ellipseOf(p: PathProfile): EllipseShape | null {
  if (p.pts.length !== 4 || p.segs.length !== 4) return null;
  const [p0, p1, p2, p3] = p.pts;
  const c: V2 = [(p0.x + p2.x) / 2, (p0.y + p2.y) / 2];
  const scale = Math.max(Math.hypot(p0.x - p2.x, p0.y - p2.y), Math.hypot(p1.x - p3.x, p1.y - p3.y), 1e-9);
  const tol = 1e-6 * scale;
  if (Math.abs((p1.x + p3.x) / 2 - c[0]) > tol || Math.abs((p1.y + p3.y) / 2 - c[1]) > tol) return null;
  const u: V2 = [p0.x - c[0], p0.y - c[1]];
  const v: V2 = [p1.x - c[0], p1.y - c[1]];
  const lu = Math.hypot(u[0], u[1]);
  const lv = Math.hypot(v[0], v[1]);
  if (lu < tol || lv < tol || Math.abs(u[0] * v[0] + u[1] * v[1]) > 1e-6 * lu * lv) return null;
  // Every piece must be the exact quarter, from one point to the next, and not a distorted one.
  const want = ellipseCurves(c, u, v, 0, 2 * Math.PI);
  for (let k = 0; k < 4; k++) {
    const sg = p.segs[k];
    const bs = sg.spline;
    if (!bs || "through" in bs || sg.a !== p.pts[k].id || sg.b !== p.pts[(k + 1) % 4].id || bs.poles.length !== want[k].poles.length) return null;
    if (bs.poles.some((q, i) => Math.hypot(q[0] - want[k].poles[i][0], q[1] - want[k].poles[i][1]) > tol)) return null;
  }
  // A mirrored ellipse runs clockwise from point 1 and is left to the point editor.
  if (u[0] * v[1] - u[1] * v[0] < 0) return null;
  return { x: c[0], y: c[1], a: lu, b: lv, rot: Math.atan2(u[1], u[0]) / RAD };
}

/** The point of the offset curve at the parameter t: the point of the ellipse moved d along its outward normal. */
function offsetPoint(e: EllipseShape, d: number, t: number): V2 {
  const { c, u, v } = axes(e);
  const L = Math.hypot(e.b * Math.cos(t), e.a * Math.sin(t));
  const x = e.a * Math.cos(t) + (d * e.b * Math.cos(t)) / L;
  const y = e.b * Math.sin(t) + (d * e.a * Math.sin(t)) / L;
  return [c[0] + (x * u[0]) / e.a + (y * v[0]) / e.b, c[1] + (x * u[1]) / e.a + (y * v[1]) / e.b];
}

/**
 * The curve a distance `d` from an ellipse (outward for d > 0, inward for d < 0). It is no ellipse, so the result is a
 * closed path of four spline pieces, one from each end of an axis to the next, each through 47 points of the exact
 * offset curve, spaced evenly along it, and tangent to it at the ends of the axes. A message
 * when an inward distance reaches the smallest radius of curvature of the ellipse (b^2 / a at the ends of the major
 * axis), where the offset curve forms cusps.
 */
export function ellipseOffset(e: EllipseShape, d: number): PathProfile | string {
  const lo = Math.min(e.a, e.b);
  const hi = Math.max(e.a, e.b);
  if (d < 0 && -d >= (lo * lo) / hi - 1e-9) return `The offset of an ellipse cannot go inward by ${Math.round(-d * 1e6) / 1e6}: the curve would fold at the ends of the long axis`;
  const per = 48;
  const rot = e.rot * RAD;
  const cs = Math.cos(rot);
  const sn = Math.sin(rot);
  const ends: V2[] = [0, 1, 2, 3].map((k) => offsetPoint(e, d, (k * Math.PI) / 2));
  const dir = (k: number): V2 => {
    // The offset curve has the tangent of the ellipse where the axes cross it: (-sin t) along a, (cos t) along b.
    const t = (k * Math.PI) / 2;
    const s = -Math.sin(t);
    const c = Math.cos(t);
    return [s * cs - c * sn, s * sn + c * cs];
  };
  const pts = ends.map((q, k) => ({ id: k + 1, x: q[0], y: q[1] }));
  const segs = [0, 1, 2, 3].map((k) => {
    // Equal steps of arc length along the offset curve put the points close together where it bends hard.
    const fine = 400;
    const ts: number[] = [];
    const cum: number[] = [0];
    let prev = offsetPoint(e, d, (k * Math.PI) / 2);
    for (let i = 0; i <= fine; i++) {
      const t = ((k + i / fine) * Math.PI) / 2;
      ts.push(t);
      const q = offsetPoint(e, d, t);
      if (i) cum.push(cum[i - 1] + Math.hypot(q[0] - prev[0], q[1] - prev[1]));
      prev = q;
    }
    const through: V2[] = [];
    for (let i = 1, j = 0; i < per; i++) {
      const want = (cum[fine] * i) / per;
      while (cum[j + 1] < want) j++;
      const f = (want - cum[j]) / (cum[j + 1] - cum[j] || 1);
      through.push(offsetPoint(e, d, ts[j] + f * (ts[j + 1] - ts[j])));
    }
    return { id: 101 + k, a: k + 1, b: ((k + 1) % 4) + 1, spline: { through, ends: [dir(k), dir(k + 1)] as [V2, V2] } };
  });
  return { type: "path", pts, segs, next: 200 };
}
