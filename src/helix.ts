// The helix of a Helix feature: where it runs in space, as a polyline for the view and as cubic B-splines for the
// kernel. This file has no dependency on a geometry kernel.
import type { Frame, HelixFeature, Profile, V3 } from "./model.ts";
import { add, cross, scale, toWorld } from "./model.ts";

/** A helix in space: the point on its axis where it starts, the axis (the direction of rise), and the sections. */
export interface HelixGeom {
  /** The point of the axis in the plane of the profile. */
  c: V3;
  /** The direction of rise. */
  a: V3;
  /** The direction from the axis to the start of the helix, and the direction a quarter turn on. */
  u: V3;
  w: V3;
  /** Radius at the start. */
  r0: number;
  /** +1 for a right-hand helix, -1 for a left-hand one: the sense of the turn about the axis of rise. */
  sgn: 1 | -1;
  /** The radius grows by this much per unit of rise. */
  k: number;
  sections: { pitch: number; turns: number }[];
}

/** The helix a feature describes in the plane of its profile, or the reason it cannot be made. */
export function helixGeom(f: HelixFeature, frame: Frame, profiles: Profile[]): HelixGeom | string {
  const circle = profiles.find((p) => p.type === "circle" && !p.external);
  if (!circle || circle.type !== "circle") return "The profile of a helix needs a circle";
  if (!(circle.r > 1e-9)) return "The circle of a helix needs a radius";
  const sections = [{ pitch: f.pitch, turns: f.turns }, ...(f.more ?? [])];
  for (const s of sections) {
    if (!Number.isFinite(s.pitch) || !Number.isFinite(s.turns)) return "The pitch and the turns must be numbers";
    if (!(s.turns > 0)) return "The turns of a helix must be positive";
  }
  if (!(sections[0].pitch > 0) && sections.every((s) => !(s.pitch > 0))) return "The pitch of a helix must be positive";
  if (sections.some((s) => s.pitch < 0)) return "The pitch of a helix cannot be negative";
  const ph = ((f.start ?? 0) * Math.PI) / 180;
  const a = f.reverse ? scale(frame.n, -1) : frame.n;
  const u = add(scale(frame.x, Math.cos(ph)), scale(frame.y, Math.sin(ph)));
  // A turn counterclockwise about the profile normal is right-handed when the helix rises along that normal.
  const sgn = f.clockwise ? -1 : 1;
  const k = f.taper ? Math.tan((f.taper * Math.PI) / 180) : 0;
  if (!Number.isFinite(k)) return "The taper is too large";
  return { c: toWorld(frame, [circle.x, circle.y]), a, u, w: cross(a, u), r0: circle.r, sgn, k, sections };
}

/** The unit direction of the helix at its start, in the direction of travel. */
export function helixStartTangent(g: HelixGeom): V3 {
  const dz = g.sections[0].pitch / (2 * Math.PI);
  const d = add(add(scale(g.u, g.k * dz), scale(g.w, g.r0 * g.sgn)), scale(g.a, dz));
  return scale(d, 1 / Math.hypot(d[0], d[1], d[2]));
}

/** Total rise of the helix. */
export const helixRise = (g: HelixGeom): number => g.sections.reduce((t, s) => t + s.pitch * s.turns, 0);

/** The point and the derivative with respect to the turn angle s (radians) of one section, given where the section starts. */
function at(g: HelixGeom, z0: number, ang0: number, pitch: number, s: number): { p: V3; d: V3 } {
  const z = z0 + (pitch * s) / (2 * Math.PI);
  const r = g.r0 + g.k * z;
  const ph = g.sgn * (ang0 + s);
  const cs = Math.cos(ph);
  const sn = Math.sin(ph);
  const radial = add(scale(g.u, cs), scale(g.w, sn));
  const p = add(g.c, add(scale(radial, r), scale(g.a, z)));
  const dz = pitch / (2 * Math.PI);
  const tang = add(scale(g.u, -sn), scale(g.w, cs));
  const d = add(scale(radial, g.k * dz), add(scale(tang, r * g.sgn), scale(g.a, dz)));
  return { p, d };
}

/** The helix as points, `perTurn` for each turn, ends included. */
export function helixPolyline(g: HelixGeom, perTurn = 24): V3[] {
  const out: V3[] = [];
  let z0 = 0;
  let ang = 0;
  g.sections.forEach((sec, i) => {
    const th = sec.turns * 2 * Math.PI;
    const n = Math.max(2, Math.ceil(sec.turns * perTurn));
    for (let j = i === 0 ? 0 : 1; j <= n; j++) out.push(at(g, z0, ang, sec.pitch, (th * j) / n).p);
    z0 += sec.pitch * sec.turns;
    ang += th;
  });
  return out;
}

/** A cubic B-spline in space: distinct knots with their multiplicities, and the poles. */
export interface Curve3 {
  degree: number;
  poles: V3[];
  knots: number[];
  mults: number[];
}

// The cubic basis functions of every pole at the parameter t (Cox-de Boor), for the knot vector `U` with repeats.
function basis(U: number[], deg: number, t: number): number[] {
  const m = U.length - deg - 1;
  let span = deg;
  while (span < m - 1 && t >= U[span + 1]) span++;
  const N = new Array(m).fill(0);
  const left: number[] = [];
  const right: number[] = [];
  const v = [1];
  for (let j = 1; j <= deg; j++) {
    left[j] = t - U[span + 1 - j];
    right[j] = U[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const tmp = v[r] / (right[r + 1] + left[j - r]);
      v[r] = saved + right[r + 1] * tmp;
      saved = left[j - r] * tmp;
    }
    v[j] = saved;
  }
  for (let j = 0; j <= deg; j++) N[span - deg + j] = v[j];
  return N;
}

/** Solve A x = b for several right-hand sides by Gauss elimination with pivoting. */
function solve(A: number[][], B: number[][]): number[][] {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let j = c; j < M[r].length; j++) M[r][j] -= f * M[c][j];
    }
  }
  const X: number[][] = [];
  for (let i = n - 1; i >= 0; i--) {
    X[i] = [];
    for (let q = 0; q < B[0].length; q++) {
      let s = M[i][n + q];
      for (let j = i + 1; j < n; j++) s -= M[i][j] * X[j][q];
      X[i][q] = s / M[i][i];
    }
  }
  return X;
}

/** A long helix is cut into edges of this many turns, so that each face of the sweep is a short strip: the kernel meshes several short faces far faster than one long one. */
const TURNS_PER_EDGE = 1;

/**
 * One cubic B-spline along a piece of the helix: the spline through points a twelfth of a turn apart that has the
 * exact tangents at the ends, which follows the helix to about 1e-4 of its radius.
 */
function curveOf(g: HelixGeom, z0: number, ang: number, pitch: number, turns: number): Curve3 {
  const th = turns * 2 * Math.PI;
  const n = Math.max(2, Math.ceil(turns * 12));
  const h = th / n;
  const D: V3[] = [];
  for (let i = 0; i <= n; i++) D.push(at(g, z0, ang, pitch, h * i).p);
  const t0 = at(g, z0, ang, pitch, 0).d;
  const t1 = at(g, z0, ang, pitch, th).d;
  const knots = Array.from({ length: n + 1 }, (_v, i) => i);
  const mults = knots.map((_v, i) => (i === 0 || i === n ? 4 : 1));
  const U: number[] = [];
  knots.forEach((v, i) => { for (let q = 0; q < mults[i]; q++) U.push(v); });
  const np = n + 3;
  // The rows: the curve passes through each point, and its derivative (with respect to the knot index) at the two ends.
  const A: number[][] = [];
  const B: number[][] = [];
  for (let i = 0; i <= n; i++) {
    A.push(basis(U, 3, i));
    B.push(D[i]);
  }
  // At a clamped end the derivative is 3 (P1 - P0) per unit of the knot index.
  const end0 = new Array(np).fill(0);
  end0[0] = -3;
  end0[1] = 3;
  const end1 = new Array(np).fill(0);
  end1[np - 2] = -3;
  end1[np - 1] = 3;
  A.push(end0);
  B.push(scale(t0, h));
  A.push(end1);
  B.push(scale(t1, h));
  if (A.length !== np) throw new Error("The helix curve has the wrong number of poles");
  const P = solve(A, B).map((q) => [q[0], q[1], q[2]] as V3);
  return { degree: 3, poles: P, knots, mults };
}

export function helixCurves(g: HelixGeom): Curve3[] {
  const out: Curve3[] = [];
  let z0 = 0;
  let ang = 0;
  for (const sec of g.sections) {
    const parts = Math.max(1, Math.round(sec.turns / TURNS_PER_EDGE));
    for (let part = 0; part < parts; part++) {
      const turns = sec.turns / parts;
      out.push(curveOf(g, z0, ang, sec.pitch, turns));
      z0 += sec.pitch * turns;
      ang += turns * 2 * Math.PI;
    }
  }
  return out;
}
