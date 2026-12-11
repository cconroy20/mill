// The turn that a circular pattern applies, found from the faces it left in the stored solid.
//
// A circular pattern names each face of copy k with the number k and the name of the face it copies, so the stored
// solid holds pairs of a source face and the same face turned k steps. Given the angle of one step, the pairs fix the
// axis of the turn: a plane or a round face fixes the axis only through its direction and its position, so the pairs of
// several faces together are solved for the point where the axis crosses the plane square to it (see `turnOfPairs`).

import { frameOf } from "../model.ts";
import type { PlaneRef } from "../model.ts";
import type { SolidFace } from "./faces.ts";

type V3 = [number, number, number];

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => scale(a, 1 / norm(a));
const AX: V3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** A copy face (copy number k >= 1), the face of the source it copies, in the stored solid. */
export interface FacePair {
  k: number;
  copy: SolidFace;
  source: SolidFace;
}

/** A turn about the line through `q` along axis `axis` (0, 1 or 2 for x, y, z) by `theta` radians per copy. */
export interface Turn {
  axis: 0 | 1 | 2;
  /** A point of the line, in mm, with no component along the axis. */
  q: V3;
  /** The angle of one step, radians, right-handed about the positive axis. */
  theta: number;
}

/** The rotation of `v` about the unit vector `d` by `a` radians (Rodrigues). */
function rot(v: V3, d: V3, a: number): V3 {
  const c = Math.cos(a), s = Math.sin(a);
  const k = cross(d, v);
  const dv = dot(d, v);
  return [v[0] * c + k[0] * s + d[0] * dv * (1 - c), v[1] * c + k[1] * s + d[1] * dv * (1 - c), v[2] * c + k[2] * s + d[2] * dv * (1 - c)];
}

/**
 * The turn about an axis along x, y or z that carries every source face of the pairs onto its copy, with one step of
 * `theta` radians; null when no such turn exists or the pairs leave the position of the axis open (only faces square
 * to the axis, say). Faces of other kinds than plane, cylinder, cone, sphere and torus are passed over.
 */
export function turnOfPairs(pairs: FacePair[], axis: 0 | 1 | 2, theta: number): Turn | null {
  const d = AX[axis];
  // The two directions square to the axis: the unknown point of the axis lies in their plane.
  const e1 = AX[(axis + 1) % 3], e2 = AX[(axis + 2) % 3];
  const rows: { u: V3; rhs: number; k: number }[] = [];
  const tol = 1e-6;
  for (const { k, copy: c, source: s } of pairs) {
    if (c.type !== s.type) return null;
    const a = k * theta;
    const R = (v: V3): V3 => rot(v, d, a);
    const same = (u: V3, v: V3): boolean => norm(sub(u, v)) < tol;
    const sameLine = (u: V3, v: V3): boolean => same(u, v) || same(u, scale(v, -1));
    if (c.type === "PLANE" && c.n && s.n && c.p && s.p) {
      if (!sameLine(c.n, R(s.n))) return null;
      rows.push({ u: c.n, rhs: dot(c.n, sub(c.p, R(s.p))), k });
    } else if ((c.type === "CYLINDER" || c.type === "CONE") && c.a && s.a && c.p && s.p) {
      if (!sameLine(c.a, R(s.a))) return null;
      if (c.r !== undefined && s.r !== undefined && Math.abs(c.r - s.r) > 1e-6 * (1 + c.r)) return null;
      // A point of the source axis lands on the axis of the copy: the two directions square to the axis of the copy.
      const w = Math.abs(c.a[0]) < 0.9 ? cross(c.a, AX[0]) : cross(c.a, AX[1]);
      const u1 = unit(w), u2 = cross(c.a, u1);
      for (const u of [u1, u2]) rows.push({ u, rhs: dot(u, sub(c.p, R(s.p))), k });
    } else if ((c.type === "SPHERE" || c.type === "TORUS") && c.p && s.p) {
      for (const u of AX) rows.push({ u, rhs: dot(u, sub(c.p, R(s.p))), k });
    }
  }
  if (!rows.length) return null;
  // Unknown: q = x e1 + y e2. The point q + R(p - q) of the turned face: u . (I - R) q = u . (copy point - R source point).
  const coef = (r: { u: V3; k: number }, e: V3): number => dot(r.u, sub(e, rot(e, d, r.k * theta)));
  let m11 = 0, m12 = 0, m22 = 0, b1 = 0, b2 = 0;
  for (const r of rows) {
    const p = coef(r, e1), q = coef(r, e2);
    m11 += p * p;
    m12 += p * q;
    m22 += q * q;
    b1 += p * r.rhs;
    b2 += q * r.rhs;
  }
  const det = m11 * m22 - m12 * m12;
  // The step is large enough to tell the position of the axis only if the rows lean on it: a small determinant leaves it open.
  if (!(det > 1e-9 * (m11 + m22) ** 2)) return null;
  const x = (b1 * m22 - b2 * m12) / det, y = (m11 * b2 - m12 * b1) / det;
  const q: V3 = add3(scale(e1, x), scale(e2, y));
  for (const r of rows) if (Math.abs(coef(r, e1) * x + coef(r, e2) * y - r.rhs) > 1e-6 * (1 + Math.abs(r.rhs) + norm(q))) return null;
  return { axis, q, theta };
}

const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** One of the turns that fit the pairs, among axes along x, y and z and the angles offered; every one that fits. */
export function turnsOfPairs(pairs: FacePair[], thetas: number[]): Turn[] {
  const out: Turn[] = [];
  for (const axis of [0, 1, 2] as const)
    for (const theta of thetas) {
      const t = turnOfPairs(pairs, axis, theta);
      if (t) out.push(t);
    }
  return out;
}

/**
 * The step angles (radians, either sense) that a circular pattern of `count` instances can have, from the angles stored
 * with it: each angle is the angle between instances, or the angle that the instances share, so the step is the angle,
 * or the angle over the count, or over the count less one.
 */
export function stepAngles(angles: number[], count: number): number[] {
  const out: number[] = [];
  const put = (v: number): void => {
    if (!(Math.abs(v) > 1e-9)) return;
    for (const s of [v, -v]) if (!out.some((o) => Math.abs(o - s) < 1e-9)) out.push(s);
  };
  for (const a of angles) {
    put(a);
    if (count >= 2) put(a / count);
    if (count >= 3) put(a / (count - 1));
  }
  if (count >= 2) put((2 * Math.PI) / count);
  return out;
}

/**
 * The Mill spacing of a pattern with this step: the total angle in degrees, 360 for instances that go all the way
 * around (Mill then spaces them by 360 over the count), else the step times the count less one.
 */
export function millSpacing(theta: number, count: number): number {
  const deg = (theta * 180) / Math.PI;
  const round = Math.abs(Math.abs(theta) * count - 2 * Math.PI) < 1e-7;
  return round ? Math.sign(deg) * 360 : deg * (count - 1);
}

/**
 * The two base planes, each moved along its normal, that cross in the line of a turn: for an axis along z through
 * (x, y), the plane square to x at x and the plane square to y at y. Null when the line is the x, y or z axis itself.
 */
export function axisPlanes(t: Turn): { a: PlaneRef; b: PlaneRef } | null {
  if (norm(t.q) < 1e-6) return null;
  const names = ["YZ", "XZ", "XY"] as const;
  const ref = (i: number): PlaneRef => ({ kind: "base", name: names[i], offset: dot(frameOf({ kind: "base", name: names[i] }).n, t.q) });
  return { a: ref((t.axis + 1) % 3), b: ref((t.axis + 2) % 3) };
}
