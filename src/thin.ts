// Thin walls from the lines and arcs of a sketch: the wall of a thin extrude and the region of a rib.
//
// A chain is a list of directed pieces, each a line or an arc (a bulge, as in a path segment). The wall of a chain is
// the union of one closed polygon for each piece (the piece offset to both sides of the chain, as a band) and one for
// each corner (the fill on the outside of the turn). The engine fuses the polygons in the plane. Offsetting piece by
// piece keeps every edge a line or an arc and needs no trimming at the inner side of a corner, where the bands
// overlap.

import { bulgeArc, cornerRadius, pathChains, polySegments } from "./model.ts";
import type { PathProfile, Profile, V2 } from "./model.ts";

/** A line (bulge 0) or an arc from a to b. */
export interface Piece {
  a: V2;
  b: V2;
  bulge: number;
}

export interface Chain {
  pieces: Piece[];
  closed: boolean;
}

type Poly = Extract<Profile, { type: "poly" }>;

const LIMIT = "A thin wall and a rib are made of lines and arcs. Replace the spline or the text with lines and arcs";

const len = (p: Piece): number => Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]);

/** The sweep of an arc piece, counterclockwise positive, with its center and radius. */
function arcOf(p: Piece): { c: V2; r: number; sweep: number } {
  const g = bulgeArc(p.a, p.b, p.bulge);
  return { c: g.c, r: g.r, sweep: g.sweep };
}

/** The unit direction of travel at the start (end false) or the end of a piece. */
export function tangent(p: Piece, end: boolean): V2 {
  if (!p.bulge) {
    const l = len(p) || 1;
    return [(p.b[0] - p.a[0]) / l, (p.b[1] - p.a[1]) / l];
  }
  const g = arcOf(p);
  const at = end ? p.b : p.a;
  const s = g.sweep > 0 ? 1 : -1;
  return [(-s * (at[1] - g.c[1])) / g.r, (s * (at[0] - g.c[0])) / g.r];
}

/** The piece with its direction reversed. */
const reversed = (p: Piece): Piece => ({ a: p.b, b: p.a, bulge: -p.bulge });

/** Twice the area that a closed chain encloses; positive when the chain runs counterclockwise. */
function areaOf(pieces: Piece[]): number {
  let a = 0;
  for (const p of pieces) {
    a += (p.a[0] * p.b[1] - p.b[0] * p.a[1]) / 2;
    if (p.bulge) {
      const g = arcOf(p);
      a += (g.r * g.r * (g.sweep - Math.sin(g.sweep))) / 2;
    }
  }
  return a;
}

/** The pieces of a closed outline, counterclockwise. */
function loopOf(poly: Poly): Chain {
  if (poly.curves?.some(Boolean)) throw new Error(LIMIT);
  let pieces: Piece[] = polySegments(poly)
    .map((s) => ({ a: s.a, b: s.b, bulge: s.bulge }))
    .filter((p) => len(p) > 1e-9);
  if (areaOf(pieces) < 0) pieces = pieces.map(reversed).reverse();
  return { pieces, closed: true };
}

/**
 * The chains of the shapes of a sketch: a closed one for each rectangle, circle, slot, outline and closed loop of a
 * path, and an open one for each open chain of a path, which runs from the end with the lowest point number.
 */
export function chainsOf(profiles: Profile[]): Chain[] {
  const out: Chain[] = [];
  for (const p of profiles) {
    if (p.construction) continue;
    switch (p.type) {
      case "text":
        throw new Error(LIMIT);
      case "circle":
        out.push(loopOf({ type: "poly", pts: [[p.x + p.r, p.y], [p.x - p.r, p.y]], bulge: [1, 1] }));
        break;
      case "rect": {
        const rad = ((p.rot ?? 0) * Math.PI) / 180;
        const cs = Math.cos(rad);
        const sn = Math.sin(rad);
        const pts = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as V2[]).map(([sx, sy]) => {
          const x = (sx * p.w) / 2;
          const y = (sy * p.h) / 2;
          return [p.x + x * cs - y * sn, p.y + x * sn + y * cs] as V2;
        });
        const cr = cornerRadius(p);
        out.push(loopOf({ type: "poly", pts, ...(cr > 1e-9 ? { fillet: [cr, cr, cr, cr] } : {}) }));
        break;
      }
      case "slot": {
        const dx = p.x2 - p.x1;
        const dy = p.y2 - p.y1;
        const l = Math.hypot(dx, dy);
        if (l < 1e-9) {
          out.push(loopOf({ type: "poly", pts: [[p.x1 + p.r, p.y1], [p.x1 - p.r, p.y1]], bulge: [1, 1] }));
          break;
        }
        const v: V2 = [-dy / l, dx / l];
        const pts: V2[] = [
          [p.x1 - v[0] * p.r, p.y1 - v[1] * p.r],
          [p.x2 - v[0] * p.r, p.y2 - v[1] * p.r],
          [p.x2 + v[0] * p.r, p.y2 + v[1] * p.r],
          [p.x1 + v[0] * p.r, p.y1 + v[1] * p.r],
        ];
        out.push(loopOf({ type: "poly", pts, bulge: [0, 1, 0, 1] }));
        break;
      }
      case "poly":
        out.push(loopOf(p));
        break;
      case "path":
        out.push(...pathOf(p));
        break;
    }
  }
  return out;
}

function pathOf(p: PathProfile): Chain[] {
  const c = pathChains(p);
  if (c.branches.length) throw new Error("A chain of the profile branches: three or more segments meet at one point");
  const out: Chain[] = c.loops.map((l) => loopOf(l.poly));
  const inLoop = new Set(c.loops.flatMap((l) => l.segIds));
  const at = new Map(p.pts.map((q) => [q.id, q]));
  const rest = p.segs.filter((s) => !inLoop.has(s.id) && at.has(s.a) && at.has(s.b) && s.a !== s.b);
  if (rest.some((s) => s.spline)) throw new Error(LIMIT);
  const uses = new Map<number, typeof rest>();
  for (const s of rest) for (const id of [s.a, s.b]) uses.set(id, [...(uses.get(id) ?? []), s]);
  const seen = new Set<number>();
  for (const start of [...c.openEnds].sort((x, y) => x - y)) {
    let seg = uses.get(start)?.[0];
    if (!seg || seen.has(seg.id)) continue;
    const pieces: Piece[] = [];
    let from = start;
    while (seg && !seen.has(seg.id)) {
      seen.add(seg.id);
      const a = at.get(from)!;
      const to: number = seg.a === from ? seg.b : seg.a;
      const b = at.get(to)!;
      const bulge = (seg.bulge || 0) * (seg.a === from ? 1 : -1);
      const piece: Piece = { a: [a.x, a.y], b: [b.x, b.y], bulge };
      if (len(piece) > 1e-9) pieces.push(piece);
      const here: typeof seg = seg;
      seg = (uses.get(to) ?? []).find((s) => s.id !== here.id);
      from = to;
    }
    if (pieces.length) out.push({ pieces, closed: false });
  }
  return out;
}

/** True if a profile list holds an open chain (a line, an arc or a chain of them that does not close). */
export function hasOpenChain(profiles: Profile[]): boolean {
  return profiles.some((p) => !p.construction && p.type === "path" && pathChains(p).openEnds.length > 0);
}

/** The point of a piece offset by d to its left, at the start or the end. */
function offsetPoint(p: Piece, end: boolean, d: number): V2 {
  const t = tangent(p, end);
  const q = end ? p.b : p.a;
  return [q[0] - t[1] * d, q[1] + t[0] * d];
}

/**
 * The polygons whose union is the wall of the chains: the band from `lo` to `hi` (lo below hi, measured to the left of
 * the direction of travel; a closed chain runs counterclockwise, so its left is the inside) round each chain.
 */
export function wallPolys(chains: Chain[], lo: number, hi: number): Poly[] {
  const out: Poly[] = [];
  for (const chain of chains) {
    const { pieces } = chain;
    for (const p of pieces) {
      if (p.bulge) {
        const g = arcOf(p);
        // The radius at an offset d: a counterclockwise arc has its center on the left.
        const s = g.sweep > 0 ? 1 : -1;
        if (g.r - s * lo < 1e-6 || g.r - s * hi < 1e-6) throw new Error("The wall is thicker than the radius of an arc of the profile. Use a thinner wall or a larger arc");
      }
      const bulge = p.bulge ? [p.bulge, 0, -p.bulge, 0] : undefined;
      out.push({ type: "poly", pts: [offsetPoint(p, false, lo), offsetPoint(p, true, lo), offsetPoint(p, true, hi), offsetPoint(p, false, hi)], ...(bulge ? { bulge } : {}) });
    }
    const n = pieces.length;
    for (let i = 0; i < (chain.closed ? n : n - 1); i++) {
      const p = pieces[i];
      const q = pieces[(i + 1) % n];
      const t1 = tangent(p, true);
      const t2 = tangent(q, false);
      const turn = Math.atan2(t1[0] * t2[1] - t1[1] * t2[0], t1[0] * t2[0] + t1[1] * t2[1]);
      if (Math.abs(turn) < 1e-7) continue;
      // A left turn leaves the gap on the right, a right turn on the left; a wall that does not reach that side has none.
      const left = turn < 0;
      const s = left ? hi : -lo;
      if (!(s > 0)) continue;
      const side = left ? 1 : -1;
      const v = p.b;
      const a: V2 = [v[0] - t1[1] * side * s, v[1] + t1[0] * side * s];
      const b: V2 = [v[0] - t2[1] * side * s, v[1] + t2[0] * side * s];
      const flat = !p.bulge && !q.bulge;
      const k = 1 + (t1[0] * t2[0] + t1[1] * t2[1]);
      if (flat && k > 0.25) {
        // A mitered corner: the two offset lines run on to meet.
        const m: V2 = [v[0] + (a[0] - v[0] + b[0] - v[0]) / k, v[1] + (a[1] - v[1] + b[1] - v[1]) / k];
        out.push({ type: "poly", pts: [v, a, m, b] });
      } else out.push({ type: "poly", pts: [v, a, b], bulge: [0, Math.tan(turn / 4), 0] });
    }
  }
  return out;
}

/** The band edges of a wall of this thickness to one side or the other, or centered. */
export function wallRange(t: number, side: "one" | "other" | "mid" | undefined): [number, number] {
  if (side === "other") return [0, t];
  if (side === "mid") return [-t / 2, t / 2];
  return [-t, 0];
}

/** Split an arc at the points where its tangent runs along `dir`, so that each part is monotone across `dir`. */
function split(p: Piece, dir: V2): Piece[] {
  if (!p.bulge) return [p];
  const g = arcOf(p);
  const a0 = Math.atan2(p.a[1] - g.c[1], p.a[0] - g.c[0]);
  // The tangent runs along dir where the radius is square to it.
  const base = Math.atan2(dir[0], -dir[1]);
  const cuts: number[] = [];
  for (const phi of [base, base + Math.PI]) {
    let u = (phi - a0) / (g.sweep > 0 ? 1 : -1);
    u = ((u % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const t = u / Math.abs(g.sweep);
    if (t > 1e-6 && t < 1 - 1e-6) cuts.push(t);
  }
  cuts.sort((x, y) => x - y);
  const at = (t: number): V2 => [g.c[0] + g.r * Math.cos(a0 + g.sweep * t), g.c[1] + g.r * Math.sin(a0 + g.sweep * t)];
  const out: Piece[] = [];
  let from = 0;
  for (const t of [...cuts, 1]) {
    out.push({ a: from === 0 ? p.a : at(from), b: t === 1 ? p.b : at(t), bulge: Math.tan((g.sweep * (t - from)) / 4) });
    from = t;
  }
  return out;
}

/**
 * The polygons whose union is the region between a chain and the line it is carried to: the chain, extended by
 * `extend` along its end tangents, moved by `reach` along `dir`.
 */
export function sweepPolys(chain: Chain, dir: V2, reach: number, extend: number): Poly[] {
  const first = chain.pieces[0];
  const last = chain.pieces[chain.pieces.length - 1];
  const t0 = tangent(first, false);
  const t1 = tangent(last, true);
  const pieces: Piece[] = [
    { a: [first.a[0] - t0[0] * extend, first.a[1] - t0[1] * extend], b: first.a, bulge: 0 },
    ...chain.pieces,
    { a: last.b, b: [last.b[0] + t1[0] * extend, last.b[1] + t1[1] * extend], bulge: 0 },
  ];
  const move = (q: V2): V2 => [q[0] + dir[0] * reach, q[1] + dir[1] * reach];
  const out: Poly[] = [];
  for (const whole of pieces)
    for (const p of split(whole, dir)) {
      const bulge = p.bulge ? [p.bulge, 0, -p.bulge, 0] : undefined;
      out.push({ type: "poly", pts: [p.a, p.b, move(p.b), move(p.a)], ...(bulge ? { bulge } : {}) });
    }
  return out;
}

/** The direction square to the line from the start of a chain to its end, on its left; null for a chain that returns to its start. */
export function leftOfChord(chain: Chain): V2 | null {
  const a = chain.pieces[0].a;
  const b = chain.pieces[chain.pieces.length - 1].b;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return l > 1e-9 ? [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] : null;
}
