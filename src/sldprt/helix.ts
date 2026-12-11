// Helices of a SolidWorks part as one Mill helix. A composite curve joins helices (the closed ends and the active coils
// of a spring, say); Mill holds those as one helix of several sections on one axis. This file has no dependency on a
// geometry kernel: it works on points and directions in millimeters.
import type { V3 } from "./tree.ts";

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => mul(a, 1 / len(a));

/**
 * One helix of the tree in space. `axis` is the unit direction of rise from `start` to `end`; `hand` is +1 for a
 * right-hand helix and -1 for a left-hand one (a physical property: it does not change with the direction of travel);
 * `center` is any point of the axis. Pitch and turns are the stored numbers; the height is pitch times turns.
 */
export interface HelixPiece {
  id: number;
  start: V3;
  end: V3;
  axis: V3;
  center: V3;
  hand: 1 | -1;
  pitch: number;
  turns: number;
}

/** A chain of helices as one helix: where it starts, which way it rises, and its sections in order. */
export interface HelixChain {
  /** The first point of the chain. */
  start: V3;
  /** The point of the axis level with the start, the direction of rise and the unit direction from the axis to the start. */
  center: V3;
  axis: V3;
  u: V3;
  radius: number;
  hand: 1 | -1;
  /** Growth of the radius per unit of rise (tan of the taper angle). */
  slope: number;
  sections: { pitch: number; turns: number }[];
  /** The pieces in order of travel, and whether each is traveled from its start to its end. */
  order: { id: number; forward: boolean }[];
}

const radial = (p: V3, c: V3, a: V3): V3 => {
  const d = sub(p, c);
  return sub(d, mul(a, dot(d, a)));
};

/**
 * Join helices into one chain that starts at the end nearest to `near` (the first end when `near` is null), or return
 * why the helices do not form one helix of Mill: not one chain, not one axis, not one hand, a turn back, a different
 * taper, or a pitch that varies.
 */
export function chainHelices(pieces: HelixPiece[], near: V3 | null): HelixChain | string {
  if (!pieces.length) return "The curve holds no helix";
  const p0 = pieces[0];
  const size = Math.max(1e-9, ...pieces.map((p) => len(sub(p.end, p.start))), ...pieces.map((p) => len(radial(p.start, p0.center, p0.axis))));
  const tol = 1e-5 * size + 1e-6;
  for (const p of pieces) {
    if (Math.abs(Math.abs(dot(p.axis, p0.axis)) - 1) > 1e-6) return "The helices of the curve do not share one axis";
    if (len(cross(sub(p.center, p0.center), p0.axis)) > tol) return "The helices of the curve do not share one axis";
    if (p.hand !== p0.hand) return "The helices of the curve do not all turn the same way";
    if (!(p.pitch > 0) || !(p.turns > 0)) return "A helix of the curve has no pitch or no turns";
  }
  // The ends: a point that one piece alone has.
  const ends: { id: number; atStart: boolean; p: V3 }[] = [];
  for (const p of pieces) {
    ends.push({ id: p.id, atStart: true, p: p.start }, { id: p.id, atStart: false, p: p.end });
  }
  const near2 = (a: V3, b: V3) => len(sub(a, b)) <= tol;
  const open = ends.filter((e) => ends.filter((f) => near2(e.p, f.p)).length === 1);
  if (open.length !== 2) return open.length === 0 && pieces.length > 0 ? "The curve is closed or loops back on itself, which Mill cannot make as a helix" : "The helices of the curve do not join into one chain";
  const first = near ? (len(sub(open[0].p, near)) <= len(sub(open[1].p, near)) ? open[0] : open[1]) : open[0];
  // Walk the chain from that end.
  const order: { id: number; forward: boolean }[] = [];
  const used = new Set<number>();
  let at = first.p;
  for (let k = 0; k < pieces.length; k++) {
    const next = pieces.find((p) => !used.has(p.id) && (near2(p.start, at) || near2(p.end, at)));
    if (!next) return "The helices of the curve do not join into one chain";
    const forward = near2(next.start, at);
    used.add(next.id);
    order.push({ id: next.id, forward });
    at = forward ? next.end : next.start;
  }
  const by = new Map(pieces.map((p) => [p.id, p]));
  // One direction of rise along the whole chain.
  const dir = (o: { id: number; forward: boolean }): V3 => mul(by.get(o.id)!.axis, o.forward ? 1 : -1);
  const axis = dir(order[0]);
  for (const o of order) if (dot(dir(o), axis) < 1 - 1e-6) return "The helices of the curve do not all rise the same way, which Mill cannot make as one helix";
  const sections: { pitch: number; turns: number }[] = [];
  let slope: number | null = null;
  for (const o of order) {
    const p = by.get(o.id)!;
    const [a, b] = o.forward ? [p.start, p.end] : [p.end, p.start];
    const rise = dot(sub(b, a), axis);
    if (Math.abs(rise - p.pitch * p.turns) > 1e-6 * size + 1e-9) return "A helix of the curve has a pitch that varies, which is not read yet";
    const k = (len(radial(b, p0.center, axis)) - len(radial(a, p0.center, axis))) / rise;
    if (slope === null) slope = k;
    else if (Math.abs(k - slope) > 1e-6) return "The helices of the curve taper differently, which Mill cannot make as one helix";
    sections.push({ pitch: p.pitch, turns: p.turns });
  }
  // The turns must carry the angle on: each piece starts where the sections before it end.
  const start = first.p;
  const r0 = radial(start, p0.center, axis);
  const radius = len(r0);
  if (!(radius > 1e-9)) return "The helix starts on its axis";
  const u = mul(r0, 1 / radius);
  const w = cross(axis, u);
  const hand = p0.hand;
  let angle = 0;
  for (let i = 0; i < order.length; i++) {
    if (i > 0) {
      const p = by.get(order[i].id)!;
      const d = radial(order[i].forward ? p.start : p.end, p0.center, axis);
      const off = Math.atan2(dot(d, w), dot(d, u)) - hand * angle;
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) * len(d) > tol) return "The helices of the curve do not start where the turns of the one before end";
    }
    angle += 2 * Math.PI * sections[i].turns;
  }
  return { start, center: sub(start, r0), axis, u, radius, hand, slope: slope ?? 0, sections, order };
}
