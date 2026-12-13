// Operations on paths: turning a closed shape into a path, joining paths, finding crossings, and Trim.
// A trim splits the two crossing segments at the crossing, makes the pieces share the new point, and removes
// the piece that was clicked.
import type { Anchor, AnchorAt, LineRef, PathProfile, PathSegment, Profile, SketchDim, V2 } from "./model.ts";
import { bulgeArc, cornerRadius, polySegments } from "./model.ts";
import { closestOnSpline, domain, evalSpline, sampleSpline, splineCurve, splitSpline } from "./spline.ts";
import type { BSpline } from "./spline.ts";
import { dropProfile, kindOf } from "./sketchdims.ts";


/** A line or arc between two points, for geometry. */
export interface Geo {
  a: V2;
  b: V2;
  bulge: number;
  /** For a spline segment: the curve from a to b (bulge is 0). Fractions along it are fractions of its parameter range. */
  curve?: BSpline;
}

export const geoOf = (p: PathProfile, sg: PathSegment): Geo | null => {
  const a = p.pts.find((o) => o.id === sg.a);
  const b = p.pts.find((o) => o.id === sg.b);
  if (!a || !b) return null;
  const g: Geo = { a: [a.x, a.y], b: [b.x, b.y], bulge: sg.spline ? 0 : sg.bulge || 0 };
  if (sg.spline) g.curve = splineCurve(g.a, g.b, sg.spline);
  return g;
};

/** The point at fraction u of the way along a segment (by length for a line, by angle for an arc). */
export function geoPoint(g: Geo, u: number): V2 {
  if (g.curve) {
    const [lo, hi] = domain(g.curve);
    return evalSpline(g.curve, lo + (hi - lo) * Math.max(0, Math.min(1, u))).p;
  }
  if (!g.bulge) return [g.a[0] + (g.b[0] - g.a[0]) * u, g.a[1] + (g.b[1] - g.a[1]) * u];
  const arc = bulgeArc(g.a, g.b, g.bulge);
  const t = arc.a0 + arc.sweep * u;
  return [arc.c[0] + arc.r * Math.cos(t), arc.c[1] + arc.r * Math.sin(t)];
}

/** Fraction along the segment of the point on its carrier (line or circle) nearest to q; outside 0..1 means beyond an end. */
export function geoParam(g: Geo, q: V2): number {
  if (g.curve) {
    const [lo, hi] = domain(g.curve);
    return (closestOnSpline(g.curve, q).u - lo) / (hi - lo);
  }
  if (!g.bulge) {
    const dx = g.b[0] - g.a[0];
    const dy = g.b[1] - g.a[1];
    return ((q[0] - g.a[0]) * dx + (q[1] - g.a[1]) * dy) / (dx * dx + dy * dy || 1e-300);
  }
  const arc = bulgeArc(g.a, g.b, g.bulge);
  let d = Math.atan2(q[1] - arc.c[1], q[0] - arc.c[0]) - arc.a0;
  const s = Math.sign(arc.sweep) || 1;
  // Bring the angle into one turn in the direction of the arc, then let angles just behind the start read as small negatives.
  d = (((d * s) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const span = Math.abs(arc.sweep);
  if (d > span + (2 * Math.PI - span) / 2) d -= 2 * Math.PI;
  return d / span;
}

/** Bulge of the part of a segment between fractions u0 and u1. */
export const subBulge = (g: Geo, u0: number, u1: number): number => (g.bulge ? Math.tan((4 * Math.atan(g.bulge) * (u1 - u0)) / 4) : 0);

/** Distance from q to the segment. */
export function geoDistance(g: Geo, q: V2): number {
  if (g.curve) return closestOnSpline(g.curve, q).dist;
  const u = Math.max(0, Math.min(1, geoParam(g, q)));
  const p = geoPoint(g, u);
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** Points where the carriers (full line, full circle) of two segments cross. */
function carrierCrossings(g: Geo, h: Geo): V2[] {
  if (g.curve || h.curve) return curveCrossings(g, h);
  const line = (s: Geo) => ({ p: s.a, d: [s.b[0] - s.a[0], s.b[1] - s.a[1]] as V2 });
  const lineCircle = (l: { p: V2; d: V2 }, c: V2, r: number): V2[] => {
    const fx = l.p[0] - c[0];
    const fy = l.p[1] - c[1];
    const A = l.d[0] * l.d[0] + l.d[1] * l.d[1];
    const B = 2 * (fx * l.d[0] + fy * l.d[1]);
    const C = fx * fx + fy * fy - r * r;
    const disc = B * B - 4 * A * C;
    if (A < 1e-300 || disc < -1e-9 * A * r * r) return [];
    const sq = Math.sqrt(Math.max(0, disc));
    const ts = sq < 1e-9 * Math.sqrt(A) * r ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
    return ts.map((t) => [l.p[0] + l.d[0] * t, l.p[1] + l.d[1] * t] as V2);
  };
  if (!g.bulge && !h.bulge) {
    const a = line(g);
    const b = line(h);
    const den = a.d[0] * b.d[1] - a.d[1] * b.d[0];
    if (Math.abs(den) < 1e-12 * Math.hypot(...a.d) * Math.hypot(...b.d)) return []; // parallel
    const t = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / den;
    return [[a.p[0] + a.d[0] * t, a.p[1] + a.d[1] * t]];
  }
  if (!g.bulge || !h.bulge) {
    const l = line(g.bulge ? h : g);
    const arc = bulgeArc((g.bulge ? g : h).a, (g.bulge ? g : h).b, (g.bulge ? g : h).bulge);
    return lineCircle(l, arc.c, arc.r);
  }
  const c1 = bulgeArc(g.a, g.b, g.bulge);
  const c2 = bulgeArc(h.a, h.b, h.bulge);
  const dx = c2.c[0] - c1.c[0];
  const dy = c2.c[1] - c1.c[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-12 || d > c1.r + c2.r + 1e-9 || d < Math.abs(c1.r - c2.r) - 1e-9) return [];
  const along = (d * d + c1.r * c1.r - c2.r * c2.r) / (2 * d);
  const off = Math.sqrt(Math.max(0, c1.r * c1.r - along * along));
  const mx = c1.c[0] + (dx * along) / d;
  const my = c1.c[1] + (dy * along) / d;
  if (off < 1e-9 * c1.r) return [[mx, my]];
  return [[mx - (dy * off) / d, my + (dx * off) / d], [mx + (dy * off) / d, my - (dx * off) / d]];
}

/** The points where a spline meets another segment: the crossings of their sampled outlines, polished by projecting back and forth. */
function curveCrossings(g: Geo, h: Geo): V2[] {
  const poly = (s: Geo): V2[] => (s.curve ? sampleSpline(s.curve, 24) : s.bulge ? Array.from({ length: 129 }, (_, k) => geoPoint(s, k / 128)) : [s.a, s.b]);
  const A = poly(g);
  const B = poly(h);
  const out: V2[] = [];
  for (let i = 0; i + 1 < A.length; i++) {
    for (let j = 0; j + 1 < B.length; j++) {
      const d1: V2 = [A[i + 1][0] - A[i][0], A[i + 1][1] - A[i][1]];
      const d2: V2 = [B[j + 1][0] - B[j][0], B[j + 1][1] - B[j][1]];
      const den = d1[0] * d2[1] - d1[1] * d2[0];
      if (Math.abs(den) < 1e-300) continue;
      const t = ((B[j][0] - A[i][0]) * d2[1] - (B[j][1] - A[i][1]) * d2[0]) / den;
      const u = ((B[j][0] - A[i][0]) * d1[1] - (B[j][1] - A[i][1]) * d1[0]) / den;
      if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
      let pt: V2 = [A[i][0] + d1[0] * t, A[i][1] + d1[1] * t];
      for (let it = 0; it < 12; it++) {
        const on = (s: Geo, q: V2): V2 => geoPoint(s, Math.max(0, Math.min(1, geoParam(s, q))));
        const p1 = on(g, pt);
        const p2 = on(h, p1);
        pt = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
        if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) < 1e-12) break;
      }
      if (!out.some((o) => Math.hypot(o[0] - pt[0], o[1] - pt[1]) < 1e-6)) out.push(pt);
    }
  }
  return out;
}

/** Where two segments cross or touch, with the fraction along each. Ends count. */
export function crossings(g: Geo, h: Geo): { pt: V2; u: number; v: number }[] {
  const out: { pt: V2; u: number; v: number }[] = [];
  const eps = 1e-7;
  for (const pt of carrierCrossings(g, h)) {
    const u = geoParam(g, pt);
    const v = geoParam(h, pt);
    if (u < -eps || u > 1 + eps || v < -eps || v > 1 + eps) continue;
    out.push({ pt, u: Math.max(0, Math.min(1, u)), v: Math.max(0, Math.min(1, v)) });
  }
  return out;
}

/**
 * A point where a closed outline of lines, arcs and splines crosses itself, or null. Neighboring pieces may meet
 * only at the point they share. A corner that rests on another edge touches without crossing and is left alone.
 */
export function selfCrossing(p: Extract<Profile, { type: "poly" }>): V2 | null {
  const all = polySegments(p);
  const xs = all.flatMap((s) => [s.a[0], s.b[0]]);
  const ys = all.flatMap((s) => [s.a[1], s.b[1]]);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) || 1;
  const tol = 1e-6 * size;
  // A fillet that takes the whole of an edge leaves the edge with no length: drop it, so its neighbors meet.
  const segs = all.filter((s) => s.curve || s.bulge || Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) > tol);
  const n = segs.length;
  if (n < 3) return null;
  // Bounding boxes, padded by the bow of an arc and by the spread of the poles of a spline.
  const boxes = segs.map((s) => {
    let pts: V2[] = [s.a, s.b];
    let pad = tol;
    if (s.curve) pts = pts.concat(s.curve.poles);
    else if (s.bulge) {
      const arc = bulgeArc(s.a, s.b, s.bulge);
      if (Math.abs(s.bulge) > 1) pts = [[arc.c[0] - arc.r, arc.c[1] - arc.r], [arc.c[0] + arc.r, arc.c[1] + arc.r]];
      else pad += (Math.abs(s.bulge) * Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])) / 2;
    }
    const bx = pts.map((q) => q[0]);
    const by = pts.map((q) => q[1]);
    return { x0: Math.min(...bx) - pad, x1: Math.max(...bx) + pad, y0: Math.min(...by) - pad, y1: Math.max(...by) + pad };
  });
  const inside = (u: number) => u > 1e-6 && u < 1 - 1e-6;
  const order = segs.map((_, i) => i).sort((i, j) => boxes[i].x0 - boxes[j].x0);
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    for (let oj = oi + 1; oj < n && boxes[order[oj]].x0 <= boxes[i].x1; oj++) {
      const j = order[oj];
      if (boxes[j].y0 > boxes[i].y1 || boxes[j].y1 < boxes[i].y0) continue;
      // The point the two pieces share when they are neighbors.
      const shared = (j - i + n) % n === 1 ? segs[j].a : (i - j + n) % n === 1 ? segs[i].a : null;
      for (const c of crossings(segs[i], segs[j])) {
        if (shared ? Math.hypot(c.pt[0] - shared[0], c.pt[1] - shared[1]) <= 1e3 * tol : !inside(c.u) || !inside(c.v)) continue;
        return c.pt;
      }
    }
  }
  return null;
}

// ---------- closed shapes as paths ----------

export interface Converted {
  path: PathProfile;
  /** Old anchor name to new anchor name, for the corners that are still points of the path. */
  anchors: Map<string, AnchorAt>;
  /** Old line number to the id of the segment that replaces the line. */
  lines: Map<number, number>;
}

/** The same outline as a path. Point and segment ids are the same every time for the same shape. */
export function toPath(p: Profile): Converted {
  const anchors = new Map<string, AnchorAt>();
  const lines = new Map<number, number>();
  if (p.type === "path") return { path: p, anchors, lines };
  const path: PathProfile = { type: "path", pts: [], segs: [], next: 1 };
  if (p.construction) path.construction = true;
  const pt = (v: V2): number => {
    path.pts.push({ id: path.next, x: v[0], y: v[1] });
    return path.next++;
  };
  const seg = (a: number, b: number, bulge = 0): number => {
    path.segs.push(bulge ? { id: path.next, a, b, bulge } : { id: path.next, a, b });
    return path.next++;
  };
  /** A closed run of pieces: each piece starts where the one before ended. */
  const ring = (pieces: { a: V2; bulge: number; anchor?: string; line?: number }[]) => {
    const ids = pieces.map((q) => pt(q.a));
    pieces.forEach((q, k) => {
      if (q.anchor) anchors.set(q.anchor, `v${ids[k]}`);
      const id = seg(ids[k], ids[(k + 1) % ids.length], q.bulge);
      if (q.line !== undefined && !q.bulge) lines.set(q.line, id);
    });
  };
  switch (p.type) {
    case "circle":
      // Two half circles, split on the horizontal through the center.
      ring([{ a: [p.x + p.r, p.y], bulge: 1 }, { a: [p.x - p.r, p.y], bulge: 1 }]);
      break;
    case "slot": {
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) {
        ring([{ a: [p.x1 + p.r, p.y1], bulge: 1 }, { a: [p.x1 - p.r, p.y1], bulge: 1 }]);
        break;
      }
      const v: V2 = [(-dy / l) * p.r, (dx / l) * p.r];
      ring([
        { a: [p.x1 - v[0], p.y1 - v[1]], bulge: 0 },
        { a: [p.x2 - v[0], p.y2 - v[1]], bulge: 1 },
        { a: [p.x2 + v[0], p.y2 + v[1]], bulge: 0 },
        { a: [p.x1 + v[0], p.y1 + v[1]], bulge: 1 },
      ]);
      break;
    }
    case "rect":
    case "poly": {
      let poly: Extract<Profile, { type: "poly" }>;
      let corner: (k: number) => string;
      if (p.type === "rect") {
        const c = Math.cos(((p.rot ?? 0) * Math.PI) / 180);
        const s = Math.sin(((p.rot ?? 0) * Math.PI) / 180);
        const pts = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as V2[]).map(([sx, sy]) => [p.x + (sx * p.w * c) / 2 - (sy * p.h * s) / 2, p.y + (sx * p.w * s) / 2 + (sy * p.h * c) / 2] as V2);
        const cr = cornerRadius(p);
        poly = cr > 1e-9 ? { type: "poly", pts, fillet: [cr, cr, cr, cr] } : { type: "poly", pts };
        corner = (k) => `c${k}`;
      } else {
        poly = p;
        corner = (k) => `v${k}`;
      }
      const filleted = (k: number) => !!poly.fillet?.[k];
      const pieces = polySegments(poly)
        .filter((sg) => Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) > 1e-9)
        .map((sg) => ({
          a: sg.a,
          bulge: sg.bulge,
          // A sharp corner is still a point of the path; a rounded corner is not.
          anchor: sg.edge >= 0 && !filleted(sg.edge) ? corner(sg.edge) : undefined,
          line: sg.edge >= 0 ? sg.edge : undefined,
        }));
      ring(pieces);
      break;
    }
  }
  return { path, anchors, lines };
}

/** Rewrite or drop the dimensions and constraints that refer to shape `index`, after its points and lines changed names. */
function remapDims(dims: SketchDim[], index: number, to: number, anchor: (at: AnchorAt) => AnchorAt | null, line: (edge: number) => number | null): { dims: SketchDim[]; dropped: number } {
  let dropped = 0;
  const out: SketchDim[] = [];
  for (const d of dims) {
    let ok = true;
    const A = (a: Anchor): Anchor => {
      if (a.kind !== "profile" || a.index !== index) return a;
      const at = anchor(a.at);
      if (at === null) ok = false;
      return { kind: "profile", index: to, at: at ?? a.at };
    };
    const L = (l: LineRef | undefined): LineRef | undefined => {
      if (!l || l.index !== index) return l;
      const e = line(l.edge);
      if (e === null) ok = false;
      return { index: to, edge: e ?? l.edge };
    };
    const n: SketchDim = { ...d, a: A(d.a), b: A(d.b) };
    if (d.la) n.la = L(d.la);
    if (d.lb) n.lb = L(d.lb);
    // A size (radius, width) has no meaning on a path; fixing a shape keeps its meaning.
    if ((d.sa && d.sa.index === index) || (d.sb && d.sb.index === index)) ok = false;
    if (kindOf(d) === "fix" && d.a.kind === "profile" && d.a.index === index) {
      out.push({ ...d, a: { kind: "profile", index: to, at: "center" } });
      continue;
    }
    if (ok) out.push(n);
    else dropped++;
  }
  return { dims: out, dropped };
}

export interface Sketch {
  profiles: Profile[];
  dims: SketchDim[];
}

/** Make shape `index` a path in place, keeping the dimensions and constraints that still have a meaning. */
export function convertToPath(sk: Sketch, index: number): { sketch: Sketch; dropped: number } {
  const p = sk.profiles[index];
  if (!p || p.type === "path") return { sketch: sk, dropped: 0 };
  const c = toPath(p);
  const profiles = sk.profiles.slice();
  profiles[index] = c.path;
  const r = remapDims(sk.dims, index, index, (at) => c.anchors.get(at) ?? null, (e) => c.lines.get(e) ?? null);
  return { sketch: { profiles, dims: r.dims }, dropped: r.dropped };
}

/** Take path `from` into path `into` (new ids for its points and segments) and remove shape `from`. Returns the new position of `into`. */
export function mergePaths(sk: Sketch, into: number, from: number): { sketch: Sketch; index: number } {
  const a = JSON.parse(JSON.stringify(sk.profiles[into])) as PathProfile;
  const b = sk.profiles[from] as PathProfile;
  const map = new Map<number, number>();
  for (const q of b.pts) {
    map.set(q.id, a.next);
    a.pts.push({ id: a.next++, x: q.x, y: q.y });
  }
  for (const sg of b.segs) {
    map.set(-sg.id, a.next); // segment ids are kept apart from point ids by the sign
    a.segs.push({ ...sg, id: a.next++, a: map.get(sg.a)!, b: map.get(sg.b)! });
  }
  const profiles = sk.profiles.slice();
  profiles[into] = a;
  const num = (at: AnchorAt) => Number(at.slice(1));
  const r = remapDims(
    sk.dims,
    from,
    into,
    (at) => (at[0] === "v" ? (`v${map.get(num(at))}` as AnchorAt) : at[0] === "m" ? (`m${map.get(-num(at))}` as AnchorAt) : at[0] === "a" ? (`a${map.get(-num(at))}` as AnchorAt) : null),
    (e) => map.get(-e) ?? null,
  );
  const d = dropProfile(profiles, r.dims, from);
  return { sketch: { profiles: d.profiles, dims: d.dims }, index: from < into ? into - 1 : into };
}

// ---------- trim ----------

/** The segment of any shape nearest to q, addressed as the segment id the shape has (or would have) as a path. */
export function nearestSegment(profiles: Profile[], q: V2, reach: number): { index: number; seg: number; dist: number } | null {
  let best: { index: number; seg: number; dist: number } | null = null;
  profiles.forEach((p, index) => {
    const path = toPath(p).path;
    for (const sg of path.segs) {
      const g = geoOf(path, sg);
      if (!g) continue;
      const d = geoDistance(g, q);
      if (d <= reach && (!best || d < best.dist)) best = { index, seg: sg.id, dist: d };
    }
  });
  return best;
}

interface Cut {
  u: number;
  pt: V2;
}

/** Where other segments cross the inside of segment `seg` of shape `index`, sorted along the segment. */
function cutsOn(profiles: Profile[], index: number, seg: number): { g: Geo; cuts: Cut[] } | null {
  const path = toPath(profiles[index]).path;
  const sg = path.segs.find((o) => o.id === seg);
  const g = sg ? geoOf(path, sg) : null;
  if (!sg || !g) return null;
  const cuts: Cut[] = [];
  profiles.forEach((p, j) => {
    const other = toPath(p).path;
    for (const o of other.segs) {
      if (j === index && o.id === seg) continue;
      const h = geoOf(other, o);
      if (!h) continue;
      for (const c of crossings(g, h)) if (c.u > 1e-6 && c.u < 1 - 1e-6 && !cuts.some((k) => Math.abs(k.u - c.u) < 1e-6)) cuts.push({ u: c.u, pt: c.pt });
    }
  });
  cuts.sort((a, b) => a.u - b.u);
  return { g, cuts };
}

/** The piece of a segment that a trim at q would remove: its two ends as fractions, and points along the piece for a preview. */
export function trimPiece(profiles: Profile[], index: number, seg: number, q: V2): { u0: number; u1: number; pts: V2[]; whole: boolean } | null {
  const c = cutsOn(profiles, index, seg);
  if (!c) return null;
  const uc = Math.max(0, Math.min(1, geoParam(c.g, q)));
  const below = c.cuts.filter((k) => k.u < uc);
  const above = c.cuts.filter((k) => k.u >= uc);
  const u0 = below.length ? below[below.length - 1].u : 0;
  const u1 = above.length ? above[0].u : 1;
  const n = c.g.curve ? 64 : c.g.bulge ? 24 : 1;
  const pts: V2[] = [];
  for (let k = 0; k <= n; k++) pts.push(geoPoint(c.g, u0 + ((u1 - u0) * k) / n));
  return { u0, u1, pts, whole: u0 === 0 && u1 === 1 };
}

/** Split a segment of a path at a point on the segment. The first part keeps the id; returns the id of the point and of the second part. */
function splitAt(path: PathProfile, segId: number, pt: V2): { point: number; second: number | null } {
  const sg = path.segs.find((o) => o.id === segId)!;
  const g = geoOf(path, sg)!;
  // A crossing at an end of the segment needs no split: the end point is the point.
  if (Math.hypot(pt[0] - g.a[0], pt[1] - g.a[1]) < 1e-6) return { point: sg.a, second: null };
  if (Math.hypot(pt[0] - g.b[0], pt[1] - g.b[1]) < 1e-6) return { point: sg.b, second: null };
  const u = geoParam(g, pt);
  if (g.curve) {
    // Cut the curve at the point: both pieces are exact B-splines of the same curve.
    const [lo, hi] = domain(g.curve);
    const [l, r] = splitSpline(g.curve, lo + (hi - lo) * u);
    const mid = path.pts.find((o) => Math.hypot(o.x - pt[0], o.y - pt[1]) < 1e-6)?.id ?? path.next++;
    if (!path.pts.some((o) => o.id === mid)) path.pts.push({ id: mid, x: pt[0], y: pt[1] });
    const rest: PathSegment = { id: path.next++, a: mid, b: sg.b, spline: r };
    sg.b = mid;
    sg.spline = l;
    path.segs.push(rest);
    return { point: mid, second: rest.id };
  }
  let point = path.pts.find((o) => Math.hypot(o.x - pt[0], o.y - pt[1]) < 1e-6)?.id;
  if (point === undefined) {
    point = path.next++;
    path.pts.push({ id: point, x: pt[0], y: pt[1] });
  }
  const second: PathSegment = { id: path.next++, a: point, b: sg.b };
  const b1 = subBulge(g, 0, u);
  const b2 = subBulge(g, u, 1);
  sg.b = point;
  if (b1) sg.bulge = b1;
  else delete sg.bulge;
  if (b2) second.bulge = b2;
  path.segs.push(second);
  return { point, second: second.id };
}

/**
 * Trim: remove the piece of a segment under q, between the nearest crossings on either side. The segments that
 * cross there are split and share the new end points. A segment with no crossing is removed whole.
 */
export function trim(sk: Sketch, index: number, seg: number, q: V2): { sketch: Sketch; dropped: number; index: number } | null {
  const piece = trimPiece(sk.profiles, index, seg, q);
  if (!piece) return null;
  let dropped = 0;
  // The shape that is trimmed becomes a path, and so does every shape of the same kind (built or guide) that bounds the piece.
  let cur: Sketch = { profiles: sk.profiles, dims: sk.dims };
  const conv = convertToPath(cur, index);
  cur = conv.sketch;
  dropped += conv.dropped;
  const target0 = cur.profiles[index] as PathProfile;
  const g0 = geoOf(target0, target0.segs.find((o) => o.id === seg)!)!;
  const ends = [piece.u0 > 0 ? geoPoint(g0, piece.u0) : null, piece.u1 < 1 ? geoPoint(g0, piece.u1) : null];
  const touches = (p: Profile, pt: V2) => {
    const path = toPath(p).path;
    return path.segs.some((o) => {
      const g = geoOf(path, o);
      return !!g && geoDistance(g, pt) < 1e-6;
    });
  };
  for (let j = cur.profiles.length - 1; j >= 0; j--) {
    if (j === index) continue;
    const p = cur.profiles[j];
    if (!p.construction !== !target0.construction) continue;
    if (!ends.some((e) => e && touches(p, e))) continue;
    const c = convertToPath(cur, j);
    dropped += c.dropped;
    const m = mergePaths(c.sketch, index, j);
    cur = m.sketch;
    index = m.index;
  }
  const path = JSON.parse(JSON.stringify(cur.profiles[index])) as PathProfile;
  const dims = cur.dims.slice();
  const newDim = (la: number, lb: number): SketchDim => keepTogether(index, path.next, la, lb, false);
  // Split the cutters at the two ends of the piece; a straight cutter stays straight through the new point.
  for (const e of ends) {
    if (!e) continue;
    for (const o of path.segs.slice()) {
      if (o.id === seg) continue;
      const g = geoOf(path, o);
      if (!g || geoDistance(g, e) > 1e-6) continue;
      const s = splitAt(path, o.id, e);
      if (s.second !== null && !o.spline) dims.push(o.bulge ? keepTogether(index, path.next, o.id, s.second, true) : newDim(o.id, s.second));
    }
  }
  // Split the target at the ends of the piece (the later end first, so the fractions of the earlier one still hold), then remove the piece.
  let remove = seg;
  let after: number | null = null;
  if (ends[1]) after = splitAt(path, seg, ends[1]).second; // the part beyond the piece, as a new segment
  if (ends[0]) {
    const s = splitAt(path, seg, ends[0]);
    if (s.second !== null) remove = s.second; // the piece is now the second part of this split
  }
  path.segs = path.segs.filter((o) => o.id !== remove);
  // When the start of the target went and a later part remains, that part takes over the id of the target,
  // so dimensions, constraints and face names on the segment stay with what is left of the segment.
  if (remove === seg && after !== null) {
    const rest = path.segs.find((o) => o.id === after);
    if (rest) rest.id = seg;
  }
  const used = new Set(path.segs.flatMap((o) => [o.a, o.b]));
  path.pts = path.pts.filter((o) => used.has(o.id));
  const profiles = cur.profiles.slice();
  profiles[index] = path;
  // Dimensions and constraints on what no longer exists go with it.
  const segIds = new Set(path.segs.map((o) => o.id));
  const alive = (a: Anchor) => a.kind !== "profile" || a.index !== index || a.at === "center" || (a.at[0] === "v" ? used.has(Number(a.at.slice(1))) : a.at[0] === "m" || a.at[0] === "a" ? segIds.has(Number(a.at.slice(1))) : false);
  const lineAlive = (l: LineRef | undefined) => !l || l.index !== index || segIds.has(l.edge);
  const kept = dims.filter((d) => alive(d.a) && alive(d.b) && lineAlive(d.la) && lineAlive(d.lb));
  dropped += dims.length - kept.length;
  if (!path.segs.length) {
    const d = dropProfile(profiles, kept, index);
    return { sketch: { profiles: d.profiles, dims: d.dims }, dropped, index: -1 };
  }
  return { sketch: { profiles, dims: kept }, dropped, index };
}

/** The constraint that keeps the two parts of a split segment in line: parallel for a line, one circle for an arc. */
function keepTogether(index: number, stamp: number, la: number, lb: number, arc: boolean): SketchDim {
  return { id: `sp${stamp}_${la}_${lb}`, kind: arc ? "cocircular" : "parallel", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, la: { index, edge: la }, lb: { index, edge: lb } };
}

/** Split the segment under q in two at q. A closed shape becomes a path first. */
export function split(sk: Sketch, index: number, seg: number, q: V2): { sketch: Sketch; dropped: number } | null {
  const conv = convertToPath(sk, index);
  const path = JSON.parse(JSON.stringify(conv.sketch.profiles[index])) as PathProfile;
  const sg = path.segs.find((o) => o.id === seg);
  const g = sg ? geoOf(path, sg) : null;
  if (!sg || !g) return null;
  const u = geoParam(g, q);
  if (u < 0.02 || u > 0.98) return null; // too near an end to be a new point
  const wasArc = !!sg.bulge;
  const s = splitAt(path, seg, geoPoint(g, u));
  if (s.second === null) return null;
  if (sg.spline) {
    const profiles = conv.sketch.profiles.slice();
    profiles[index] = path;
    return { sketch: { profiles, dims: conv.sketch.dims }, dropped: conv.dropped };
  }
  const profiles = conv.sketch.profiles.slice();
  profiles[index] = path;
  return { sketch: { profiles, dims: [...conv.sketch.dims, keepTogether(index, path.next, seg, s.second, wasArc)] }, dropped: conv.dropped };
}

/** How many segments end at each point of a path. */
const degrees = (p: PathProfile): Map<number, number> => {
  const d = new Map<number, number>();
  for (const sg of p.segs) for (const id of [sg.a, sg.b]) d.set(id, (d.get(id) ?? 0) + 1);
  return d;
};

/** Fraction along the carrier of g at q, measured forward from the start without wrapping back: 0..(one full turn) for an arc. */
function forwardParam(g: Geo, q: V2): number {
  if (!g.bulge) return geoParam(g, q);
  const arc = bulgeArc(g.a, g.b, g.bulge);
  const s = Math.sign(arc.sweep) || 1;
  let d = (Math.atan2(q[1] - arc.c[1], q[0] - arc.c[0]) - arc.a0) * s;
  d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return d / Math.abs(arc.sweep);
}

/** Where the segment under q would end if its free end nearest q were extended to the next crossing. */
export function extendTarget(profiles: Profile[], index: number, seg: number, q: V2): { end: "a" | "b"; to: V2; pts: V2[] } | null {
  const p = profiles[index];
  if (!p || p.type !== "path") return null;
  const sg = p.segs.find((o) => o.id === seg);
  const g = sg ? geoOf(p, sg) : null;
  if (!sg || !g || g.curve) return null; // a spline is not extended
  const deg = degrees(p);
  const free = (["a", "b"] as const).filter((e) => deg.get(sg[e]) === 1);
  if (!free.length) return null;
  const end = free.length === 2 ? (geoParam(g, q) < 0.5 ? "a" : "b") : free[0];
  // Work on the segment turned so that the free end is its far end.
  const fwd: Geo = end === "b" ? g : { a: g.b, b: g.a, bulge: -g.bulge };
  const turn = fwd.bulge ? (2 * Math.PI) / Math.abs(4 * Math.atan(fwd.bulge)) : Infinity;
  let best: { u: number; pt: V2 } | null = null;
  profiles.forEach((other, j) => {
    const path = toPath(other).path;
    for (const o of path.segs) {
      if (j === index && o.id === seg) continue;
      const h = geoOf(path, o);
      if (!h) continue;
      for (const pt of carrierCrossings(fwd, h)) {
        const v = geoParam(h, pt);
        if (v < -1e-7 || v > 1 + 1e-7) continue;
        const u = forwardParam(fwd, pt);
        if (u <= 1 + 1e-6 || u >= turn - 1e-6) continue; // not beyond the free end
        if (!best || u < best.u) best = { u, pt };
      }
    }
  });
  if (!best) return null;
  const hit: { u: number; pt: V2 } = best;
  const pts: V2[] = [];
  const n = fwd.bulge ? 24 : 1;
  for (let k = 0; k <= n; k++) pts.push(geoPoint(fwd, 1 + ((hit.u - 1) * k) / n));
  return { end, to: hit.pt, pts };
}

/** Extend the free end of a path segment to the next crossing; the segment met there is split and shares the point. */
export function extend(sk: Sketch, index: number, seg: number, q: V2): { sketch: Sketch; dropped: number; index: number } | null {
  const t = extendTarget(sk.profiles, index, seg, q);
  if (!t) return null;
  let cur: Sketch = sk;
  let dropped = 0;
  const flag = !sk.profiles[index].construction;
  const touches = (p: Profile) => {
    const path = toPath(p).path;
    return path.segs.some((o) => {
      const g = geoOf(path, o);
      return !!g && geoDistance(g, t.to) < 1e-6;
    });
  };
  for (let j = cur.profiles.length - 1; j >= 0; j--) {
    if (j === index || !cur.profiles[j].construction !== flag || !touches(cur.profiles[j])) continue;
    const c = convertToPath(cur, j);
    dropped += c.dropped;
    const m = mergePaths(c.sketch, index, j);
    cur = m.sketch;
    index = m.index;
  }
  const path = JSON.parse(JSON.stringify(cur.profiles[index])) as PathProfile;
  const dims = cur.dims.slice();
  const sg = path.segs.find((o) => o.id === seg)!;
  const g = geoOf(path, sg)!;
  const fwd: Geo = t.end === "b" ? g : { a: g.b, b: g.a, bulge: -g.bulge };
  const u = forwardParam(fwd, t.to);
  // Split what is met there, so that the end of the extended segment is a shared point.
  let point: number | undefined;
  for (const o of path.segs.slice()) {
    if (o.id === seg) continue;
    const h = geoOf(path, o);
    if (!h || geoDistance(h, t.to) > 1e-6) continue;
    const s = splitAt(path, o.id, t.to);
    point = s.point;
    if (s.second !== null && !o.spline) dims.push(keepTogether(index, path.next, o.id, s.second, !!o.bulge));
  }
  const old = sg[t.end];
  if (point === undefined) {
    // The crossing is on a shape of the other kind (a guide): the end moves there without a shared point.
    const pt = path.pts.find((o) => o.id === old)!;
    [pt.x, pt.y] = t.to;
  } else {
    sg[t.end] = point;
    const used = new Set(path.segs.flatMap((o) => [o.a, o.b]));
    path.pts = path.pts.filter((o) => used.has(o.id));
  }
  if (fwd.bulge) {
    const b = Math.tan((4 * Math.atan(fwd.bulge) * u) / 4);
    sg.bulge = t.end === "b" ? b : -b;
  }
  const profiles = cur.profiles.slice();
  profiles[index] = path;
  const used = new Set(path.pts.map((o) => o.id));
  const kept = dims.filter((d) => [d.a, d.b].every((a) => a.kind !== "profile" || a.index !== index || a.at[0] !== "v" || used.has(Number(a.at.slice(1)))));
  return { sketch: { profiles, dims: kept }, dropped: dropped + dims.length - kept.length, index };
}

/**
 * Join: point `from` of path `index` now lies on another path point; make the two one point. With `other` a second
 * path, that path is taken into the first. Returns null if nothing lies there.
 */
export function weld(sk: Sketch, index: number, from: number): { sketch: Sketch; index: number } | null {
  const p = sk.profiles[index];
  if (!p || p.type !== "path") return null;
  const me = p.pts.find((o) => o.id === from);
  if (!me) return null;
  const at = (q: { x: number; y: number }) => Math.hypot(q.x - me.x, q.y - me.y) < 1e-6;
  let cur = sk;
  // A point of another path of the same kind at this spot: take that path in first.
  const j = cur.profiles.findIndex((o, k) => k !== index && o.type === "path" && !o.construction === !p.construction && o.pts.some(at));
  if (j >= 0) {
    const m = mergePaths(cur, index, j);
    cur = m.sketch;
    index = m.index;
  }
  const path = JSON.parse(JSON.stringify(cur.profiles[index])) as PathProfile;
  const twin = path.pts.find((o) => o.id !== from && at(o));
  if (!twin) return null;
  // A segment between the two points would have no length once they are one.
  path.segs = path.segs.filter((o) => !((o.a === from && o.b === twin.id) || (o.b === from && o.a === twin.id)));
  for (const o of path.segs) {
    if (o.a === from) o.a = twin.id;
    if (o.b === from) o.b = twin.id;
  }
  path.pts = path.pts.filter((o) => o.id !== from);
  const profiles = cur.profiles.slice();
  profiles[index] = path;
  const fix = (a: Anchor): Anchor => (a.kind === "profile" && a.index === index && a.at === `v${from}` ? { ...a, at: `v${twin.id}` as AnchorAt } : a);
  const dims = cur.dims.map((d) => ({ ...d, a: fix(d.a), b: fix(d.b) })).filter((d) => !(d.a.kind === "profile" && d.b.kind === "profile" && d.a.index === d.b.index && d.a.at === d.b.at && kindOf(d) !== "fix"));
  return { sketch: { profiles, dims }, index };
}
