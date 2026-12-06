// Putting hardware into a hole: from the round face of a hole that was clicked, find the stack of bores on the
// same center line (a counterbore over a bore), the side the hardware comes in from, and the flat face that a
// head of a given diameter comes to rest on. Pure module: no DOM, no kernel.
import type { V3 } from "./model.ts";

/** What this module needs from a face of a built part (engine.ts FaceMeta has all of these). */
export interface HoleFace {
  id: number;
  c: V3;
  n: V3;
  planar: boolean;
  area: number;
  axis?: { p: V3; d: V3; r: number };
}

export interface Seat<F extends HoleFace> {
  /** The narrowest bore of the stack: the round face the shank is lined up with. */
  bore: F;
  /** The flat face the head (or the end of a pin) meets. */
  face: F;
  /** The point of the center line in the plane of that face. */
  point: V3;
  /** Unit vector along the center line, out of the hole toward the side the hardware comes from. */
  out: V3;
  /** Diameter of the narrowest bore. */
  diameter: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (p: V3, d: V3, t: number): V3 => [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];

/**
 * The stretch of a center line that a round face covers, as [t0, t1] along `d` from `p`. The length follows from
 * the area; a face that is only part of the way round (half a hole in an imported solid) has its centroid off
 * the center line, which gives the angle the face covers.
 */
function span(f: HoleFace, p: V3, d: V3): [number, number] {
  const ax = f.axis!;
  const tc = dot(sub(f.c, p), d);
  // How far the centroid lies from the center line of the face itself.
  const own = sub(f.c, ax.p);
  const to = dot(own, ax.d);
  const off = Math.hypot(...sub(own, [ax.d[0] * to, ax.d[1] * to, ax.d[2] * to]));
  // The centroid of an arc of half angle x lies r sin(x) / x from the center.
  let half = Math.PI;
  const ratio = Math.min(1, off / ax.r);
  if (ratio > 1e-3) {
    let lo = 1e-6;
    let hi = Math.PI;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (Math.sin(mid) / mid > ratio) lo = mid;
      else hi = mid;
    }
    half = (lo + hi) / 2;
  }
  const h = f.area / (ax.r * 2 * half);
  return [tc - h / 2, tc + h / 2];
}

/** Round faces on the center line of `picked`, the picked face among them. */
function stack<F extends HoleFace>(faces: F[], picked: F): { f: F; r: number; t0: number; t1: number }[] {
  const { p, d, r } = picked.axis!;
  const tol = 1e-3 * Math.max(1, r);
  const out: { f: F; r: number; t0: number; t1: number }[] = [];
  for (const f of faces) {
    if (!f.axis || Math.abs(dot(f.axis.d, d)) < 0.99999) continue;
    const rel = sub(f.axis.p, p);
    const t = dot(rel, d);
    if (Math.hypot(...sub(rel, [d[0] * t, d[1] * t, d[2] * t])) > tol) continue;
    const [t0, t1] = span(f, p, d);
    out.push({ f, r: f.axis.r, t0, t1 });
  }
  return out;
}

/**
 * Where a piece of hardware with a head of diameter `head` comes to rest in the hole of the round face `picked`.
 * `toEye` points from the hole toward the viewer (in the coordinates of the part): the hardware comes in from
 * the side that is looked at. Coming in, the head passes every bore wider than the head and stops on the flat
 * face around the first bore that is narrower; a head narrower than every bore stops at the narrowest.
 */
export function seatInHole<F extends HoleFace>(faces: F[], picked: F, toEye: V3, head: number): Seat<F> | null {
  if (!picked.axis) return null;
  const { p, d } = picked.axis;
  const bores = stack(faces, picked);
  if (!bores.length) return null;
  const sign = dot(toEye, d) >= 0 ? 1 : -1;
  const out: V3 = [d[0] * sign, d[1] * sign, d[2] * sign];
  // s runs along `out`: larger s is nearer the side the hardware comes from.
  const tops = bores.map((b) => ({ ...b, top: Math.max(b.t0 * sign, b.t1 * sign) })).sort((a, b) => b.top - a.top);
  const narrow = tops.reduce((a, b) => (b.r < a.r - 1e-9 ? b : a));
  const stop = tops.find((b) => 2 * b.r < head - 1e-6) ?? narrow;
  const rMax = Math.max(...tops.map((b) => b.r));
  const tol = 1e-3 * Math.max(1, rMax);
  // Flat faces that look toward the incoming hardware, with their height along the center line.
  const flats = faces.filter((f) => f.planar && dot(f.n, out) > 0.9999).map((f) => ({ f, s: dot(sub(f.c, p), out), far: Math.hypot(...sub(sub(f.c, p), [out[0] * dot(sub(f.c, p), out), out[1] * dot(sub(f.c, p), out), out[2] * dot(sub(f.c, p), out)])) }));
  let at = flats.filter((q) => Math.abs(q.s - stop.top) < tol);
  if (!at.length) {
    // No flat face right at the mouth of the bore (a countersink, a chamfered mouth): the next flat face outward.
    const next = flats.filter((q) => q.s > stop.top - tol && q.s - stop.top < 3 * rMax + 1).sort((a, b) => a.s - b.s);
    if (next.length) at = flats.filter((q) => Math.abs(q.s - next[0].s) < tol);
  }
  if (!at.length) return null;
  const best = at.reduce((a, b) => (b.far < a.far ? b : a));
  return { bore: narrow.f, face: best.f, point: along(p, out, best.s), out, diameter: 2 * narrow.r };
}

/**
 * The holes like the picked one: round faces of the same radius with parallel center lines that cover the same
 * stretch along the line (the holes of one pattern, or of one Hole feature). One face per center line, the
 * picked face first.
 */
export function holesLike<F extends HoleFace>(faces: F[], picked: F): F[] {
  if (!picked.axis) return [];
  const { p, d, r } = picked.axis;
  const tol = 1e-3 * Math.max(1, r);
  const [a0, a1] = span(picked, p, d);
  const found: F[] = [picked];
  const lines: V3[] = [[0, 0, 0]];
  for (const f of faces) {
    if (f === picked || !f.axis || Math.abs(f.axis.r - r) > tol || Math.abs(dot(f.axis.d, d)) < 0.99999) continue;
    const [t0, t1] = span(f, p, d);
    if (Math.abs(t0 - a0) > 10 * tol || Math.abs(t1 - a1) > 10 * tol) continue;
    const rel = sub(f.axis.p, p);
    const t = dot(rel, d);
    const side = sub(rel, [d[0] * t, d[1] * t, d[2] * t]);
    if (lines.some((q) => Math.hypot(...sub(q, side)) < tol)) continue; // the other half of a hole already taken
    lines.push(side);
    found.push(f);
  }
  return found;
}
