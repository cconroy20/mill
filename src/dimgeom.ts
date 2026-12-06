// Geometry of dimension graphics in the sketch: where the lines, arcs and labels of a dimension go.
// Everything here is in sketch units except where a function says pixels. A dimension is placed by its
// label: the stored `offset` is the label position minus its default position, and the lines follow the label.
import type { DimKind, Profile, SketchDim, V2 } from "./model.ts";
import { anchorPoint, kindOf, profileLine } from "./sketchdims.ts";
import type { Anchor, LineRef } from "./model.ts";

export interface DimGeom {
  /** Extension lines, from the geometry out to the dimension line. */
  ext: [V2, V2][];
  /** A straight dimension line: the two arrowhead positions, first (a side) to second (b side). */
  tips?: [V2, V2];
  /** An angle arc about c from angle a0 to a1 (radians, a1 may be smaller than a0), at radius r. */
  arc?: { c: V2; r: number; a0: number; a1: number };
  /** The label position. */
  label: V2;
}

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
const dot = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
const len = (a: V2): number => Math.hypot(a[0], a[1]);
const unit = (a: V2): V2 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l];
};
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Distance in pixels from point p to the segment a-b. */
export function segDistance(p: V2, a: V2, b: V2): number {
  const d = sub(b, a);
  const l2 = dot(d, d) || 1;
  const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / l2));
  return len(sub(p, add(a, mul(d, t))));
}

/**
 * Which distance to measure between two points while placing the label, from the pointer (all in pixels).
 * Pointer in the band above or below the pair gives dx, beside it gives dy, and near the perpendicular through
 * the middle of a slanted pair gives the aligned distance. Shift forces the aligned distance.
 */
export function pointerKind(A: V2, B: V2, P: V2, shift: boolean): "dx" | "dy" | "dist" {
  if (shift) return "dist";
  const dx = B[0] - A[0];
  const dy = B[1] - A[1];
  const l = Math.hypot(dx, dy);
  if (l < 1e-6) return "dx";
  const M: V2 = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
  const px = P[0] - M[0];
  const py = P[1] - M[1];
  const ang = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
  if (ang > 12 && ang < 78) {
    const u: V2 = [dx / l, dy / l];
    const along = px * u[0] + py * u[1];
    const perp = -px * u[1] + py * u[0];
    if (Math.abs(perp) > 12 && Math.abs(along) < 0.5 * Math.abs(perp)) return "dist";
  }
  const spanX = Math.abs(dx);
  const spanY = Math.abs(dy);
  const ox = Math.max(0, Math.min(A[0], B[0]) - P[0], P[0] - Math.max(A[0], B[0]));
  const oy = Math.max(0, Math.min(A[1], B[1]) - P[1], P[1] - Math.max(A[1], B[1]));
  if (ox === 0 && oy > 0) return "dx";
  if (oy === 0 && ox > 0) return "dy";
  if (ox === 0 && oy === 0) return Math.abs(py) / Math.max(spanY, 1) >= Math.abs(px) / Math.max(spanX, 1) ? "dx" : "dy";
  return oy >= ox ? "dx" : "dy";
}

/** The two ends of a line reference, in sketch units. */
export function lineEnds(profiles: Profile[], l: LineRef | undefined): [V2, V2] | null {
  const p = l ? profiles[l.index] : undefined;
  return p && l ? profileLine(p, l.edge) : null;
}

/** Point of an anchor, or null. */
const pt = (profiles: Profile[], a: Anchor): V2 | null => anchorPoint(profiles, a);

/** Intersection of two infinite lines, or null if they are (nearly) parallel. */
function intersect(a: [V2, V2], b: [V2, V2]): V2 | null {
  const r = sub(a[1], a[0]);
  const s = sub(b[1], b[0]);
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9 * (len(r) * len(s) || 1)) return null;
  const q = sub(b[0], a[0]);
  const t = (q[0] * s[1] - q[1] * s[0]) / den;
  return add(a[0], mul(r, t));
}

/** Frame of an angle dimension: the vertex, the two ray directions (radians) and the signed sweep from the first to the second. */
export function angleFrame(profiles: Profile[], d: Pick<SketchDim, "la" | "lb">): { c: V2; a0: number; sweep: number; minR: number } | null {
  const la = lineEnds(profiles, d.la);
  if (!la) return null;
  const angA = Math.atan2(la[1][1] - la[0][1], la[1][0] - la[0][0]);
  if (!d.lb) return { c: la[0], a0: 0, sweep: wrap(angA), minR: 0 };
  const lb = lineEnds(profiles, d.lb);
  if (!lb) return null;
  const angB = Math.atan2(lb[1][1] - lb[0][1], lb[1][0] - lb[0][0]);
  let c = intersect(la, lb);
  if (!c) {
    const m1: V2 = [(la[0][0] + la[1][0]) / 2, (la[0][1] + la[1][1]) / 2];
    const m2: V2 = [(lb[0][0] + lb[1][0]) / 2, (lb[0][1] + lb[1][1]) / 2];
    c = [(m1[0] + m2[0]) / 2, (m1[1] + m2[1]) / 2];
  }
  const near = (l: [V2, V2]) => Math.min(len(sub(l[0], c!)), len(sub(l[1], c!)));
  return { c, a0: angA, sweep: wrap(angB - angA), minR: Math.max(near(la), near(lb)) };
}

/** Default label position of a dimension, with `lane` shifting dimensions that have no stored offset out of each other's way. */
export function labelDefault(profiles: Profile[], d: SketchDim, ppu: number, lane = 0): V2 | null {
  const kind = kindOf(d);
  const off = (26 + 14 * (lane % 3)) / ppu;
  if (kind === "dx" || kind === "dy" || kind === "dist") {
    const a = pt(profiles, d.a);
    const b = pt(profiles, d.b);
    if (!a || !b) return null;
    const m: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (kind === "dx") return [m[0], Math.min(a[1], b[1]) - off];
    if (kind === "dy") return [Math.min(a[0], b[0]) - off, m[1]];
    const u = unit(sub(b, a));
    let n: V2 = [-u[1], u[0]];
    if (n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] > 0)) n = mul(n, -1);
    return add(m, mul(n, off));
  }
  if (kind === "pline") {
    const l = lineEnds(profiles, d.la);
    const b = pt(profiles, d.b);
    if (!l || !b) return null;
    const { u, n, dist } = plineFrame(l, b);
    return add(add(b, mul(u, off)), mul(n, -dist / 2));
  }
  if (kind === "angle") {
    const f = angleFrame(profiles, d);
    if (!f) return null;
    const r = Math.max(off + 18 / ppu, f.minR + 14 / ppu);
    const phi = f.a0 + f.sweep / 2;
    return add(f.c, [r * Math.cos(phi), r * Math.sin(phi)]);
  }
  return null;
}

function plineFrame(l: [V2, V2], b: V2): { u: V2; n: V2; dist: number } {
  const u = unit(sub(l[1], l[0]));
  const left: V2 = [-u[1], u[0]];
  const sd = dot(sub(b, l[0]), left);
  return { u, n: sd < 0 ? mul(left, -1) : left, dist: Math.abs(sd) };
}

/** Lines and label of a dimension whose label sits at L. Null for constraints without a value and for missing shapes. */
export function dimGeometry(profiles: Profile[], d: SketchDim, L: V2, ppu: number): DimGeom | null {
  const kind = kindOf(d);
  const gap = 3 / ppu;
  const over = 4 / ppu;
  if (kind === "dx" || kind === "dy") {
    const a = pt(profiles, d.a);
    const b = pt(profiles, d.b);
    if (!a || !b) return null;
    const k = kind === "dx" ? 0 : 1;
    const o = 1 - k;
    const side = L[o];
    const at = (u: number, v: number): V2 => (k === 0 ? [u, v] : [v, u]);
    const ext = [a, b].map((q) => {
      const e = side >= q[o] ? 1 : -1;
      return [at(q[k], q[o] + gap * e), at(q[k], side + over * e)] as [V2, V2];
    });
    return { ext, tips: [at(a[k], side), at(b[k], side)], label: L };
  }
  if (kind === "dist") {
    const a = pt(profiles, d.a);
    const b = pt(profiles, d.b);
    if (!a || !b || len(sub(b, a)) < 1e-12) return null;
    const u = unit(sub(b, a));
    let n: V2 = [-u[1], u[0]];
    if (n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] > 0)) n = mul(n, -1);
    const m: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const s = dot(sub(L, m), n);
    const e = s >= 0 ? 1 : -1;
    const ext = [a, b].map((q) => [add(q, mul(n, gap * e)), add(q, mul(n, s + over * e))] as [V2, V2]);
    return { ext, tips: [add(a, mul(n, s)), add(b, mul(n, s))], label: L };
  }
  if (kind === "pline") {
    const l = lineEnds(profiles, d.la);
    const b = pt(profiles, d.b);
    if (!l || !b) return null;
    const { u, n, dist } = plineFrame(l, b);
    const w = dot(sub(L, b), u);
    const bw = add(b, mul(u, w));
    const fw = sub(bw, mul(n, dist));
    const ext: [V2, V2][] = [];
    const e = w >= 0 ? 1 : -1;
    if (Math.abs(w) > gap) ext.push([add(b, mul(u, gap * e)), add(b, mul(u, w + over * e))]);
    // The foot of the dimension line may lie beyond the end of the segment: reach it with an extension line.
    const t = dot(sub(fw, l[0]), u);
    const total = len(sub(l[1], l[0]));
    if (t < 0) ext.push([l[0], add(fw, mul(u, -over))]);
    else if (t > total) ext.push([l[1], add(fw, mul(u, over))]);
    return { ext, tips: [fw, bw], label: L };
  }
  if (kind === "angle") {
    const f = angleFrame(profiles, d);
    if (!f) return null;
    const v = sub(L, f.c);
    const r = Math.max(len(v), 6 / ppu);
    const phi = Math.atan2(v[1], v[0]);
    let a0 = f.a0;
    let a1 = f.a0 + f.sweep;
    // Stretch the arc to the label when the label sits outside the angle.
    const delta = wrap(phi - f.a0);
    if (f.sweep >= 0) {
      if (delta < 0) a0 = f.a0 + delta;
      else if (delta > f.sweep) a1 = f.a0 + delta;
    } else {
      if (delta > 0) a0 = f.a0 + delta;
      else if (delta < f.sweep) a1 = f.a0 + delta;
    }
    const ext: [V2, V2][] = [];
    const rayLine = (ang: number, l: [V2, V2] | null) => {
      const E: V2 = add(f.c, [r * Math.cos(ang), r * Math.sin(ang)]);
      if (!l) return;
      const u = unit(sub(l[1], l[0]));
      const t = dot(sub(E, l[0]), u);
      const total = len(sub(l[1], l[0]));
      // The point where the arc meets this line: reach it from the nearer end of the line when it lies beyond.
      if (t < 0) ext.push([l[0], add(E, mul(u, -over))]);
      else if (t > total) ext.push([l[1], add(E, mul(u, over))]);
    };
    if (d.lb) {
      rayLine(f.a0, lineEnds(profiles, d.la));
      rayLine(f.a0 + f.sweep, lineEnds(profiles, d.lb));
    }
    return { ext, arc: { c: f.c, r, a0, a1 }, label: add(f.c, [r * Math.cos(phi), r * Math.sin(phi)]) };
  }
  return null;
}

/** True for the kinds drawn as a dimension (with a value and a line) rather than as a badge. */
export const isDimension = (k: DimKind): boolean => k === "dx" || k === "dy" || k === "dist" || k === "pline" || k === "angle";

/** Mirror axis for a symmetric pair: the sketch axis that lies between the two points (axis "x" mirrors across the y axis). */
export function mirrorAxis(a: V2, b: V2): "x" | "y" {
  const acrossY = a[0] * b[0] < 0;
  const acrossX = a[1] * b[1] < 0;
  if (acrossY !== acrossX) return acrossY ? "x" : "y";
  return Math.abs(a[0] + b[0]) + Math.abs(b[1] - a[1]) <= Math.abs(a[1] + b[1]) + Math.abs(b[0] - a[0]) ? "x" : "y";
}

