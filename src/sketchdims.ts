// Dimensions and constraints between sketch shapes, solved together.
//
// Every shape keeps its own numbers (position, size, rotation). A constraint is an equation on
// those numbers. The solver changes as little as possible to satisfy all the equations at once
// (damped Gauss-Newton with a minimum-norm step), under three rules that keep the result predictable:
//   1. Each constraint has a reference side (a, la, sa) and a follower side (b, lb, sb).
//      A shape that is never a follower does not move.
//   2. A shape moves rigidly. Its size or rotation changes only if a constraint needs that:
//      two points on the same shape, an angle, a parallel or perpendicular line, or an equal size.
//   3. Where several followers could move, the one further down the chain of references moves most.
import { bulgeArc, bulgeMid, profileOutline } from "./model.ts";
import { ellipseOf, ellipsePath } from "./ellipse.ts";
import type { EllipseShape } from "./ellipse.ts";
import { domain, evalSpline, isThrough, moveSplineEnds, splineCurve } from "./spline.ts";
import type { Anchor, AnchorAt, DimKind, LineRef, Profile, SizeRef, SketchDim, SketchFeature, V2 } from "./model.ts";

export interface DimProblem {
  id: string;
  message: string;
}

export interface SolveResult {
  profiles: Profile[];
  problems: DimProblem[];
  /** Measured value of every dimension that has one (driven dimensions included), by id. */
  values: Record<string, number>;
  /** Ways the sketch can still move: 0 means every shape is fully located. */
  dof: number;
}

export interface SolveOptions {
  /** Shapes to keep where they are if the constraints allow (the shape being dragged). */
  hold?: number[];
}

const TOL = 1e-6;
const RAD = Math.PI / 180;

export const kindOf = (d: Pick<SketchDim, "kind" | "axis">): DimKind => d.kind ?? (d.axis === "y" ? "dy" : "dx");

/** True for the kinds that carry a number the user types. */
export const hasValue = (k: DimKind): boolean => k === "dx" || k === "dy" || k === "dist" || k === "pline" || k === "angle";

// ---------- geometry of the shapes ----------

/** Bounding box of a profile in sketch coordinates. */
export function profileBounds(p: Profile): { x0: number; x1: number; y0: number; y1: number } {
  switch (p.type) {
    case "circle":
      return { x0: p.x - p.r, x1: p.x + p.r, y0: p.y - p.r, y1: p.y + p.r };
    case "slot":
      return {
        x0: Math.min(p.x1, p.x2) - p.r,
        x1: Math.max(p.x1, p.x2) + p.r,
        y0: Math.min(p.y1, p.y2) - p.r,
        y1: Math.max(p.y1, p.y2) + p.r,
      };
    default: {
      const pts = p.type === "rect" ? rectCorners(p) : profileOutline(p);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of pts) {
        x0 = Math.min(x0, q[0]);
        x1 = Math.max(x1, q[0]);
        y0 = Math.min(y0, q[1]);
        y1 = Math.max(y1, q[1]);
      }
      return { x0, x1, y0, y1 };
    }
  }
}

/** Corners of a rectangle (sharp, ignoring any corner radius), counterclockwise from the lower left in its own frame. */
export function rectCorners(p: Extract<Profile, { type: "rect" }>): V2[] {
  const c = Math.cos((p.rot ?? 0) * RAD);
  const s = Math.sin((p.rot ?? 0) * RAD);
  const hw = p.w / 2;
  const hh = p.h / 2;
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as V2[]).map(([u, v]) => [p.x + u * c - v * s, p.y + u * s + v * c] as V2);
}

const mid = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

/** Where an anchor sits on a profile, or null if the shape has no such point. */
export function profilePoint(p: Profile, at: AnchorAt): V2 | null {
  if (at === "left" || at === "right" || at === "top" || at === "bottom") {
    const b = profileBounds(p);
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    return at === "left" ? [b.x0, cy] : at === "right" ? [b.x1, cy] : at === "top" ? [cx, b.y1] : [cx, b.y0];
  }
  if (at === "center") {
    switch (p.type) {
      case "rect":
      case "circle":
      case "text":
        return [p.x, p.y];
      case "slot":
        return [(p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2];
      case "poly": {
        const n = p.pts.length || 1;
        return [p.pts.reduce((s, q) => s + q[0], 0) / n, p.pts.reduce((s, q) => s + q[1], 0) / n];
      }
      case "path": {
        const n = p.pts.length || 1;
        return [p.pts.reduce((s, q) => s + q.x, 0) / n, p.pts.reduce((s, q) => s + q.y, 0) / n];
      }
    }
  }
  if (at === "p1" || at === "p2") {
    if (p.type === "slot") return at === "p1" ? [p.x1, p.y1] : [p.x2, p.y2];
    return profilePoint(p, "center");
  }
  const k = Number(at.slice(1));
  if (!Number.isInteger(k) || k < 0) return null;
  if (p.type === "rect" && k < 4) {
    const c = rectCorners(p);
    if (at[0] === "c") return c[k];
    if (at[0] === "e") return mid(c[k], c[(k + 1) % 4]);
  }
  if (p.type === "path") {
    // On a path the number is the id of a point (v) or of a segment (m), not a position in a list.
    if (at[0] === "v") {
      const q = p.pts.find((o) => o.id === k);
      return q ? [q.x, q.y] : null;
    }
    if (at[0] === "a") {
      const sg = p.segs.find((o) => o.id === k);
      const e = sg?.bulge ? pathEnds(p, k) : null;
      return e ? bulgeArc(e[0], e[1], sg!.bulge!).c : null;
    }
    if (at[0] === "m") {
      const e = pathEnds(p, k);
      const sg = p.segs.find((o) => o.id === k)!;
      if (e && sg.spline) {
        const bs = splineCurve(e[0], e[1], sg.spline);
        const [lo, hi] = domain(bs);
        return evalSpline(bs, (lo + hi) / 2).p;
      }
      return e ? bulgeMid(e[0], e[1], sg.bulge || 0) : null;
    }
    return null;
  }
  if (p.type === "poly" && k < p.pts.length) {
    if (at[0] === "v") return [p.pts[k][0], p.pts[k][1]];
    if (at[0] === "m") return bulgeMid(p.pts[k], p.pts[(k + 1) % p.pts.length], p.bulge?.[k] || 0);
    if (at[0] === "a") return p.bulge?.[k] ? bulgeArc(p.pts[k], p.pts[(k + 1) % p.pts.length], p.bulge[k]).c : null;
  }
  return null;
}

/** Every anchor a shape offers, for the picking interface. */
export function anchorsOf(p: Profile): AnchorAt[] {
  switch (p.type) {
    case "circle":
    case "text":
      return ["center", "left", "right", "top", "bottom"];
    case "slot":
      return ["center", "p1", "p2", "left", "right", "top", "bottom"];
    case "rect":
      return ["center", "c0", "c1", "c2", "c3", "e0", "e1", "e2", "e3"];
    case "poly":
      return ["center", ...p.pts.map((_, k) => `v${k}` as AnchorAt), ...p.pts.map((_, k) => `m${k}` as AnchorAt)];
    case "path":
      return ["center", ...p.pts.map((q) => `v${q.id}` as AnchorAt), ...p.segs.map((sg) => `m${sg.id}` as AnchorAt)];
  }
}

/** The two ends of a line on a shape, or null if the shape has no such line. */
export function profileLine(p: Profile, edge: number): [V2, V2] | null {
  if (p.type === "rect" && edge >= 0 && edge < 4) {
    const c = rectCorners(p);
    return [c[edge], c[(edge + 1) % 4]];
  }
  if (p.type === "poly" && edge >= 0 && edge < p.pts.length && !p.bulge?.[edge]) return [p.pts[edge], p.pts[(edge + 1) % p.pts.length]];
  if (p.type === "slot" && edge === 0) return [[p.x1, p.y1], [p.x2, p.y2]];
  if (p.type === "path") {
    const sg = p.segs.find((o) => o.id === edge);
    return sg && !sg.bulge && !sg.spline ? pathEnds(p, edge) : null;
  }
  return null;
}

/** The two end points of a path segment (line or arc), by segment id. */
export function pathEnds(p: Extract<Profile, { type: "path" }>, seg: number): [V2, V2] | null {
  const sg = p.segs.find((o) => o.id === seg);
  const a = sg && p.pts.find((o) => o.id === sg.a);
  const b = sg && p.pts.find((o) => o.id === sg.b);
  return a && b ? [[a.x, a.y], [b.x, b.y]] : null;
}

/** The edge numbers of the lines a shape offers: 0..n-1, or the segment ids of a path. */
export function lineEdges(p: Profile): number[] {
  if (p.type === "path") return p.segs.filter((sg) => !sg.bulge && !sg.spline).map((sg) => sg.id);
  return Array.from({ length: lineCount(p) }, (_, k) => k);
}

/** Number of lines a shape offers. */
export function lineCount(p: Profile): number {
  return p.type === "rect" ? 4 : p.type === "poly" ? p.pts.length : p.type === "slot" ? 1 : 0;
}

export function profileSize(p: Profile, prop: SizeRef["prop"]): number | null {
  if (prop === "r" && (p.type === "circle" || p.type === "slot")) return p.r;
  if (prop === "w" && p.type === "rect") return p.w;
  if (prop === "h" && p.type === "rect") return p.h;
  if (prop === "len" && p.type === "slot") return Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
  return null;
}

/** Radius of the arc on edge k of a polygon outline, or null if the edge is straight. */
export function arcRadius(p: Profile, edge: number): number | null {
  if (p.type !== "poly" || !p.bulge?.[edge]) return null;
  return bulgeArc(p.pts[edge], p.pts[(edge + 1) % p.pts.length], p.bulge[edge]).r;
}

/** The point of an anchor, or null if its profile or point does not exist. */
export function anchorPoint(profiles: Profile[], a: Anchor): V2 | null {
  if (a.kind === "origin") return [0, 0];
  const p = profiles[a.index];
  return p ? profilePoint(p, a.at) : null;
}

const lineOf = (profiles: Profile[], l: LineRef | undefined): [V2, V2] | null => (l && profiles[l.index] ? profileLine(profiles[l.index], l.edge) : null);

/** Signed distance of a point from a line (positive on the left of the direction p -> q). */
function signedDistance(pt: V2, [p, q]: [V2, V2]): number {
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  return (dx * (pt[1] - p[1]) - dy * (pt[0] - p[0])) / (Math.hypot(dx, dy) || 1);
}

/** The middle of a line (its midpoint) or of an arc edge of an outline (the point of the arc halfway along it), or null. */
export function edgeMiddle(profiles: Profile[], l: LineRef | undefined): V2 | null {
  const p = l ? profiles[l.index] : undefined;
  if (!l || !p) return null;
  const e = lineOf(profiles, l);
  if (e) return mid(e[0], e[1]);
  if (p.type === "path") {
    const sg = p.segs.find((o) => o.id === l.edge);
    const ends = sg?.bulge ? pathEnds(p, l.edge) : null;
    return ends ? bulgeMid(ends[0], ends[1], sg!.bulge!) : null;
  }
  if (p.type === "poly" && p.bulge?.[l.edge] && l.edge >= 0 && l.edge < p.pts.length) return bulgeMid(p.pts[l.edge], p.pts[(l.edge + 1) % p.pts.length], p.bulge[l.edge]);
  return null;
}

/** Center and radius of an arc segment of a path, or null if the reference is not such an arc. */
function pathArc(profiles: Profile[], l: LineRef | undefined): { c: V2; r: number } | null {
  const p = l ? profiles[l.index] : undefined;
  if (!l || !p || p.type !== "path") return null;
  const sg = p.segs.find((o) => o.id === l.edge);
  const e = sg?.bulge ? pathEnds(p, sg.id) : null;
  return sg?.bulge && e ? bulgeArc(e[0], e[1], sg.bulge) : null;
}

const lineAngle = ([p, q]: [V2, V2]): number => Math.atan2(q[1] - p[1], q[0] - p[0]);

/**
 * For a tangent constraint between a line edge and the arc edge next to it on the same outline:
 * the direction of the arc where the two edges meet, the chord length, or null if the pair is not valid.
 */
function arcTangent(profiles: Profile[], la: LineRef | undefined, lb: LineRef | undefined): { angle: number; chord: number } | null {
  if (!la || !lb || la.index !== lb.index) return null;
  const p = profiles[la.index];
  if (p && p.type === "path") {
    // A line segment and an arc segment that share a point. The line must run on through the point along the arc.
    const line = p.segs.find((o) => o.id === la.edge);
    const arc = p.segs.find((o) => o.id === lb.edge);
    const ends = arc ? pathEnds(p, arc.id) : null;
    if (!line || !arc || !ends || line.bulge || !arc.bulge) return null;
    const share = [arc.a, arc.b].find((id) => id === line.a || id === line.b);
    if (share === undefined) return null;
    const chord = Math.atan2(ends[1][1] - ends[0][1], ends[1][0] - ends[0][0]);
    const len = Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]);
    // Direction of travel along the arc at the shared point, then turned to the stored direction of the line.
    const along = share === arc.a ? chord - 2 * Math.atan(arc.bulge) : chord + 2 * Math.atan(arc.bulge);
    const lineArrives = line.b === share;
    const arcLeaves = share === arc.a;
    return { angle: lineArrives === arcLeaves ? along : along + Math.PI, chord: len };
  }
  if (!p || p.type !== "poly") return null;
  const n = p.pts.length;
  const b = p.bulge?.[lb.edge];
  if (!b || p.bulge?.[la.edge] || lb.edge < 0 || lb.edge >= n || la.edge < 0 || la.edge >= n) return null;
  const a0 = p.pts[lb.edge];
  const a1 = p.pts[(lb.edge + 1) % n];
  const chord = Math.atan2(a1[1] - a0[1], a1[0] - a0[0]);
  const len = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
  // The arc leaves its first point turned back from the chord by half its angle, and arrives turned forward by half.
  if (lb.edge === (la.edge + 1) % n) return { angle: chord - 2 * Math.atan(b), chord: len };
  if (la.edge === (lb.edge + 1) % n) return { angle: chord + 2 * Math.atan(b), chord: len };
  return null;
}
/** Wrap an angle into (-pi, pi]. */
const wrap = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/**
 * The value a dimension measures in the given shapes: a distance in mm or an angle in degrees.
 * Null for constraints without a value and for dimensions whose shapes are missing.
 */
export function measureDim(profiles: Profile[], d: Pick<SketchDim, "a" | "b" | "axis"> & Partial<SketchDim>): number | null {
  const kind = kindOf(d);
  if (kind === "angle") {
    const la = lineOf(profiles, d.la);
    if (!la) return null;
    if (!d.lb) return wrap(lineAngle(la)) / RAD;
    const lb = lineOf(profiles, d.lb);
    return lb ? wrap(lineAngle(lb) - lineAngle(la)) / RAD : null;
  }
  if (kind === "pline") {
    const la = lineOf(profiles, d.la);
    const pb = anchorPoint(profiles, d.b);
    return la && pb ? Math.abs(signedDistance(pb, la)) : null;
  }
  if (kind !== "dx" && kind !== "dy" && kind !== "dist") return null;
  const pa = anchorPoint(profiles, d.a);
  const pb = anchorPoint(profiles, d.b);
  if (!pa || !pb) return null;
  if (kind === "dist") return Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
  return kind === "dx" ? pb[0] - pa[0] : pb[1] - pa[1];
}

export function translateProfile(p: Profile, dx: number, dy: number): Profile {
  switch (p.type) {
    case "rect":
    case "circle":
    case "text":
      return { ...p, x: p.x + dx, y: p.y + dy };
    case "slot":
      return { ...p, x1: p.x1 + dx, y1: p.y1 + dy, x2: p.x2 + dx, y2: p.y2 + dy };
    case "poly":
      return { ...p, pts: p.pts.map((q) => [q[0] + dx, q[1] + dy] as V2) };
    case "path":
      return { ...p, pts: p.pts.map((q) => ({ ...q, x: q.x + dx, y: q.y + dy })) };
  }
}

// ---------- the solver ----------

/** One adjustable number of a shape. `add` changes the shape in place. */
interface Param {
  profile: number;
  add: (delta: number) => void;
  weight: number;
}

interface Roles {
  /** Shapes on the reference side. */
  refs: number[];
  /** Shapes on the follower side. */
  followers: number[];
  /** Shapes whose size may change, whose rotation may change, and single sizes that may change. */
  shape: number[];
  rotate: number[];
  size: SizeRef[];
  /** Arc edges whose bend may change. */
  bend: LineRef[];
}

const profileIndex = (a: Anchor): number | null => (a.kind === "profile" ? a.index : null);

/** Why a constraint cannot be used, or null if it is well formed. */
function structural(profiles: Profile[], d: SketchDim): string | null {
  const kind = kindOf(d);
  const gone = "Refers to a shape or point that no longer exists";
  const pt = (a: Anchor) => anchorPoint(profiles, a) !== null;
  const ln = (l: LineRef | undefined) => lineOf(profiles, l) !== null;
  switch (kind) {
    case "dx":
    case "dy":
    case "dist":
    case "coincident":
    case "concentric":
    case "horizontal":
    case "vertical":
    case "symmetric":
      if (!pt(d.a) || !pt(d.b) || (d.la && !ln(d.la))) return gone;
      if (d.a.kind === "origin" && d.b.kind === "origin") return "Both points are the origin";
      if (d.a.kind === "profile" && d.b.kind === "profile" && d.a.index === d.b.index && d.a.at === d.b.at) return "Both points are the same point";
      return null;
    case "pline":
      if (!ln(d.la) || !pt(d.b)) return gone;
      return d.b.kind === "origin" ? "The point cannot be the origin" : null;
    case "online":
      if (!ln(d.la) || !pt(d.b)) return gone;
      return null;
    case "midpoint":
      if (!edgeMiddle(profiles, d.la) || !pt(d.b)) return gone;
      return null;
    case "tangent": {
      if (d.lb) return ln(d.la) && arcTangent(profiles, d.la, d.lb) ? null : "Tangency needs a line and the arc next to the line";
      if (!ln(d.la) || !pt(d.b)) return gone;
      const p = d.b.kind === "profile" ? profiles[d.b.index] : null;
      return p && (p.type === "circle" || p.type === "slot") ? null : "Tangency needs a circle or a slot";
    }
    case "cocircular":
      return pathArc(profiles, d.la) && pathArc(profiles, d.lb) ? null : gone;
    case "angle":
      if (!ln(d.la) || (d.lb && !ln(d.lb))) return gone;
      return null;
    case "parallel":
    case "perpendicular":
    case "collinear":
      if (!ln(d.la) || !ln(d.lb)) return gone;
      return d.la!.index === d.lb!.index && d.la!.edge === d.lb!.edge ? "Both lines are the same line" : null;
    case "equal": {
      if (!d.sa || !d.sb) return gone;
      const pa = profiles[d.sa.index];
      const pb = profiles[d.sb.index];
      if (!pa || !pb || profileSize(pa, d.sa.prop) === null || profileSize(pb, d.sb.prop) === null) return gone;
      return null;
    }
    case "fix":
      return d.a.kind === "profile" && profiles[d.a.index] ? null : gone;
  }
}

/** Which shapes a constraint refers to and what the constraint may change. */
function rolesOf(profiles: Profile[], d: SketchDim): Roles {
  const kind = kindOf(d);
  const r: Roles = { refs: [], followers: [], shape: [], rotate: [], size: [], bend: [] };
  const pair = (ref: number | null, fol: number | null) => {
    if (ref !== null && fol !== null && ref === fol) {
      // Two points of one shape: the shape itself has to change, and need not move.
      r.shape.push(fol);
      return;
    }
    if (fol === null && ref !== null) {
      // The follower is the origin, which cannot move, so the roles swap.
      r.followers.push(ref);
      return;
    }
    if (ref !== null) r.refs.push(ref);
    if (fol !== null) r.followers.push(fol);
  };
  switch (kind) {
    case "concentric":
      // The follower arc of an outline gives way first by its bend, then by the points of the outline.
      for (const an of [d.b.kind === "origin" ? d.a : d.b]) if (an.kind === "profile" && an.at[0] === "a") r.bend.push({ index: an.index, edge: Number(an.at.slice(1)) });
      pair(profileIndex(d.a), profileIndex(d.b));
      break;
    case "dx":
    case "dy":
    case "dist":
    case "coincident":
    case "horizontal":
    case "vertical":
      pair(profileIndex(d.a), profileIndex(d.b));
      break;
    case "symmetric":
      pair(profileIndex(d.a), profileIndex(d.b));
      // About a line: the line stays put and both points move to mirror each other.
      if (d.la) {
        r.refs.push(d.la.index);
        const ia = profileIndex(d.a);
        if (ia !== null && ia !== d.la.index && !r.followers.includes(ia)) r.followers.push(ia);
      }
      break;
    case "cocircular":
      // The bends of both arcs give way first, then the points of the path.
      r.bend.push(d.la!, d.lb!);
      r.shape.push(d.la!.index);
      break;
    case "tangent":
      if (d.lb) {
        // A line and the arc next to the line, on one outline: the bend of the arc changes first, then the corners.
        r.bend.push(d.lb);
        r.shape.push(d.lb.index);
        break;
      }
      pair(d.la!.index, profileIndex(d.b));
      break;
    case "pline":
      pair(d.la!.index, profileIndex(d.b));
      break;
    case "midpoint":
      // With the origin as the point, the line slides until its middle is at the origin.
      if (d.b.kind === "origin") r.followers.push(d.la!.index);
      else pair(d.la!.index, profileIndex(d.b));
      break;
    case "collinear":
      if (d.lb!.index !== d.la!.index) {
        r.refs.push(d.la!.index);
        r.followers.push(d.lb!.index);
      } else r.shape.push(d.lb!.index);
      r.rotate.push(d.lb!.index);
      break;
    case "online":
      // With the origin as the point, the line has to come to the origin.
      if (d.b.kind === "origin") {
        r.followers.push(d.la!.index);
        r.rotate.push(d.la!.index);
      } else pair(d.la!.index, profileIndex(d.b));
      break;
    case "angle":
      if (d.lb && d.lb.index !== d.la!.index) {
        r.refs.push(d.la!.index);
        r.followers.push(d.lb.index);
        r.rotate.push(d.lb.index);
      } else {
        r.rotate.push(d.la!.index);
        if (d.lb) r.shape.push(d.la!.index);
      }
      break;
    case "parallel":
    case "perpendicular":
      if (d.lb!.index !== d.la!.index) {
        r.refs.push(d.la!.index);
        r.followers.push(d.lb!.index);
      }
      r.rotate.push(d.lb!.index);
      if (d.lb!.index === d.la!.index) r.shape.push(d.lb!.index);
      break;
    case "equal":
      if (d.sa!.index !== d.sb!.index) {
        r.refs.push(d.sa!.index);
        r.followers.push(d.sb!.index);
      }
      r.size.push(d.sb!);
      break;
    case "fix":
      break;
  }
  void profiles;
  return r;
}

/** Residuals of one constraint: zero when satisfied. Lengths in mm; angles scaled to a comparable length. */
function residual(profiles: Profile[], d: SketchDim, sign: number): number[] {
  const kind = kindOf(d);
  const pa = () => anchorPoint(profiles, d.a)!;
  const pb = () => anchorPoint(profiles, d.b)!;
  const la = () => lineOf(profiles, d.la)!;
  const lb = () => lineOf(profiles, d.lb)!;
  const len = (l: [V2, V2]) => Math.hypot(l[1][0] - l[0][0], l[1][1] - l[0][1]) || 1;
  switch (kind) {
    case "dx":
      return [pb()[0] - pa()[0] - d.value];
    case "dy":
      return [pb()[1] - pa()[1] - d.value];
    case "dist": {
      const a = pa();
      const b = pb();
      return [Math.hypot(b[0] - a[0], b[1] - a[1]) - d.value];
    }
    case "coincident":
    case "concentric": {
      const a = pa();
      const b = pb();
      return [b[0] - a[0], b[1] - a[1]];
    }
    case "horizontal":
      return [pb()[1] - pa()[1]];
    case "vertical":
      return [pb()[0] - pa()[0]];
    case "symmetric": {
      const a = pa();
      const b = pb();
      if (d.la) {
        // The middle of a and b lies on the line, and the line from a to b crosses the line squarely.
        const l = la();
        const L = len(l);
        return [signedDistance([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], l), ((b[0] - a[0]) * (l[1][0] - l[0][0]) + (b[1] - a[1]) * (l[1][1] - l[0][1])) / L];
      }
      return d.axis === "x" ? [a[0] + b[0], b[1] - a[1]] : [a[1] + b[1], b[0] - a[0]];
    }
    case "pline":
      return [sign * signedDistance(pb(), la()) - d.value];
    case "online":
      return [signedDistance(pb(), la())];
    case "midpoint": {
      const m = edgeMiddle(profiles, d.la)!;
      const b = pb();
      return [b[0] - m[0], b[1] - m[1]];
    }
    case "collinear": {
      const a = la();
      const [p, q] = lb();
      return [signedDistance(p, a), signedDistance(q, a)];
    }
    case "tangent": {
      if (d.lb) {
        const t = arcTangent(profiles, d.la, d.lb)!;
        return [t.chord * wrap(t.angle - lineAngle(la()))];
      }
      const p = profiles[(d.b as Extract<Anchor, { kind: "profile" }>).index] as Extract<Profile, { type: "circle" | "slot" }>;
      return [sign * signedDistance(pb(), la()) - p.r];
    }
    case "angle": {
      const a = la();
      if (!d.lb) return [len(a) * wrap(lineAngle(a) - d.value * RAD)];
      const b = lb();
      return [len(b) * wrap(lineAngle(b) - lineAngle(a) - d.value * RAD)];
    }
    case "parallel":
    case "perpendicular": {
      const a = la();
      const b = lb();
      const ax = a[1][0] - a[0][0], ay = a[1][1] - a[0][1];
      const bx = b[1][0] - b[0][0], by = b[1][1] - b[0][1];
      const v = kind === "parallel" ? ax * by - ay * bx : ax * bx + ay * by;
      return [v / len(a)];
    }
    case "cocircular": {
      // Two arcs that share a point lie on one circle when their centers agree.
      const a = pathArc(profiles, d.la)!;
      const b = pathArc(profiles, d.lb)!;
      return [b.c[0] - a.c[0], b.c[1] - a.c[1]];
    }
    case "equal":
      return [profileSize(profiles[d.sb!.index], d.sb!.prop)! - profileSize(profiles[d.sa!.index], d.sa!.prop)!];
    case "fix":
      return [];
  }
}

/** Solve A x = b in place by Gaussian elimination with partial pivoting; A is small and dense. */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-300) continue;
    [A[c], A[piv]] = [A[piv], A[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = Math.abs(A[r][r]) < 1e-300 ? 0 : s / A[r][r];
  }
  return x;
}

/** Rank of a matrix (rows x cols) by elimination. */
function rank(M: number[][], cols: number): number {
  const A = M.map((r) => r.slice());
  let scale = 0;
  for (const r of A) for (const v of r) scale = Math.max(scale, Math.abs(v));
  const eps = (scale || 1) * 1e-8;
  let rk = 0;
  for (let c = 0; c < cols && rk < A.length; c++) {
    let piv = rk;
    for (let r = rk + 1; r < A.length; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < eps) continue;
    [A[rk], A[piv]] = [A[piv], A[rk]];
    for (let r = rk + 1; r < A.length; r++) {
      const f = A[r][c] / A[rk][c];
      for (let k = c; k < cols; k++) A[r][k] -= f * A[rk][k];
    }
    rk++;
  }
  return rk;
}

const clone = (p: Profile): Profile => JSON.parse(JSON.stringify(p));
const round9 = (v: number): number => Math.round(v * 1e9) / 1e9;

/** The exact B-splines of a path follow the end points the solver moved. */
function followEnds(before: Profile, after: Profile): void {
  if (before.type !== "path" || after.type !== "path") return;
  // An ellipse is rebuilt from its numbers at each step, so its pieces already follow its points.
  if (ellipseOf(before)) return;
  const was = new Map(before.pts.map((q) => [q.id, q]));
  const now = new Map(after.pts.map((q) => [q.id, q]));
  for (const sg of after.segs) {
    if (!sg.spline || isThrough(sg.spline)) continue;
    const a0 = was.get(sg.a), a1 = now.get(sg.a), b0 = was.get(sg.b), b1 = now.get(sg.b);
    if (a0 && a1 && b0 && b1) sg.spline = moveSplineEnds(sg.spline, [a1.x - a0.x, a1.y - a0.y], [b1.x - b0.x, b1.y - b0.y]);
  }
}

function roundProfile(p: Profile): void {
  const o = p as any;
  for (const k of Object.keys(o)) if (typeof o[k] === "number") o[k] = round9(o[k]);
  if (p.type === "poly") p.pts = p.pts.map((q) => [round9(q[0]), round9(q[1])] as V2);
  if (p.type === "poly" && p.bulge) p.bulge = p.bulge.map(round9);
  if (p.type === "path") p.pts = p.pts.map((q) => ({ ...q, x: round9(q.x), y: round9(q.y) }));
}

/** The adjustable numbers of the shapes: translation, and size or rotation where a constraint asks for them. */
function buildParams(
  out: Profile[],
  movable: (i: number) => boolean,
  weight: (i: number) => number,
  shape: Set<number>,
  rotate: Set<number>,
  sizes: SizeRef[],
  bends: LineRef[] = [],
): Param[] {
  const params: Param[] = [];
  out.forEach((p0, i) => {
    const w = weight(i);
    const push = (add: (d: number) => void, scale = 1) => params.push({ profile: i, add, weight: w * scale });
    const p = () => out[i] as any;
    const wantShape = shape.has(i);
    const wantRot = rotate.has(i);
    const ell = p0.type === "path" ? ellipseOf(p0) : null;
    if (ell) {
      // An ellipse keeps its shape: its center, radii and angle are the numbers, and the four pieces are rebuilt from them.
      const edit = (f: (e: EllipseShape, d: number) => Partial<EllipseShape>) => (d: number) => {
        const e = ellipseOf(out[i] as any);
        if (e) out[i] = ellipsePath({ ...e, ...f(e, d) }, out[i] as any);
      };
      if (movable(i)) {
        push(edit((e, d) => ({ x: e.x + d })));
        push(edit((e, d) => ({ y: e.y + d })));
      }
      const stiff = 0.1;
      if (wantShape) {
        push(edit((e, d) => ({ a: Math.max(e.a + d, 1e-4) })), stiff);
        push(edit((e, d) => ({ b: Math.max(e.b + d, 1e-4) })), stiff);
      }
      // One degree of rotation moves the end of the long axis about a * pi / 180.
      if (wantShape || wantRot) push(edit((e, d) => ({ rot: e.rot + d / ((e.a * RAD) || 1) })), stiff);
      return;
    }
    if (p0.type === "path") {
      // Every point of a path moves by itself, so a dimension on one point leaves the rest of the path where it is.
      if (movable(i) || wantShape || wantRot) {
        p0.pts.forEach((_, k) => {
          push((d) => (p().pts[k].x += d));
          push((d) => (p().pts[k].y += d));
        });
      }
      for (const bd of bends) {
        const k = bd.index === i ? p0.segs.findIndex((o) => o.id === bd.edge && o.bulge) : -1;
        if (k < 0) continue;
        // As for an outline: the bend of the arc gives way long before the points do, and never crosses zero.
        push((d) => {
          const b0 = p().segs[k].bulge;
          const b1 = b0 + d * 0.02;
          p().segs[k].bulge = Math.sign(b1) === Math.sign(b0) && Math.abs(b1) > 1e-4 ? b1 : Math.sign(b0) * 1e-4;
        }, 4e6);
      }
      return;
    }
    if (movable(i)) {
      push((d) => (out[i] = translateProfile(out[i], d, 0)));
      push((d) => (out[i] = translateProfile(out[i], 0, d)));
    }
    // Changing a shape is a last resort next to moving it, so these carry a smaller weight.
    const stiff = 0.1;
    if (p0.type === "rect") {
      if (wantShape) {
        push((d) => (p().w += d), stiff);
        push((d) => (p().h += d), stiff);
      }
      // One degree of rotation moves a corner about (half diagonal) * pi / 180 mm.
      if (wantRot) push((d) => (p().rot = (p().rot ?? 0) + d / (Math.hypot(p().w, p().h) * 0.5 * RAD || 1)), stiff);
    } else if (p0.type === "slot") {
      if (wantShape || wantRot) {
        push((d) => (p().x2 += d), stiff);
        push((d) => (p().y2 += d), stiff);
      }
    } else if (p0.type === "poly") {
      if (wantShape || wantRot) {
        p0.pts.forEach((_, k) => {
          push((d) => (p().pts[k][0] += d), stiff);
          push((d) => (p().pts[k][1] += d), stiff);
        });
      }
    }
    for (const bd of bends) {
      // The bend of an arc is far cheaper to change than the corners of the outline, so the corners stay where they were put.
      if (bd.index === i && p0.type === "poly" && p0.bulge?.[bd.edge]) push((d) => {
        // The arc keeps its side: a bend that would cross zero stops just short of a straight line.
        const b0 = p().bulge[bd.edge];
        const b1 = b0 + d * 0.02;
        p().bulge[bd.edge] = Math.sign(b1) === Math.sign(b0) && Math.abs(b1) > 1e-4 ? b1 : Math.sign(b0) * 1e-4;
      }, 4e6);
    }
    for (const s of sizes) {
      if (s.index !== i) continue;
      if (s.prop === "r" && (p0.type === "circle" || p0.type === "slot")) push((d) => (p().r += d), stiff);
      else if ((s.prop === "w" || s.prop === "h") && p0.type === "rect" && !wantShape) push((d) => (p()[s.prop] += d), stiff);
      else if (s.prop === "len" && p0.type === "slot" && !(wantShape || wantRot)) {
        // Lengthen the slot along its own axis, keeping the first center in place.
        push((d) => {
          const q = p();
          const l = Math.hypot(q.x2 - q.x1, q.y2 - q.y1) || 1;
          q.x2 += (d * (q.x2 - q.x1)) / l;
          q.y2 += (d * (q.y2 - q.y1)) / l;
        }, stiff);
      }
    }
  });
  return params;
}

/**
 * Solve the dimensions and constraints. Returns new profiles (the input is not modified), the constraints
 * that could not be used or could not be met, the measured value of each dimension, and the freedom left.
 */
export function solveSketch(profiles: Profile[], dims: SketchDim[], opts: SolveOptions = {}): SolveResult {
  const problems: DimProblem[] = [];
  const live: SketchDim[] = [];
  for (const d of dims) {
    if (d.driven && kindOf(d) !== "fix") continue;
    const msg = structural(profiles, d);
    if (msg) problems.push({ id: d.id, message: msg });
    else live.push(d);
  }

  const n = profiles.length;
  const fixed = new Set<number>();
  for (const d of live) if (kindOf(d) === "fix") fixed.add((d.a as Extract<Anchor, { kind: "profile" }>).index);
  // A projected edge is where the part puts the edge; nothing in the profile moves that shape.
  profiles.forEach((p, i) => p.external && fixed.add(i));
  const equations = live.filter((d) => kindOf(d) !== "fix");
  const roles = equations.map((d) => rolesOf(profiles, d));

  // Depth of each shape in the chain of references: a shape that only serves as a reference has depth 0.
  const follower = new Set<number>();
  for (const r of roles) for (const f of r.followers) follower.add(f);
  const depth = new Array<number>(n).fill(0);
  for (const f of follower) depth[f] = 1;
  for (let pass = 0; pass < n; pass++) {
    let changed = false;
    for (const r of roles) {
      for (const ref of r.refs) {
        for (const f of r.followers) {
          if (f !== ref && depth[f] < depth[ref] + 1 && depth[ref] + 1 <= n) {
            depth[f] = depth[ref] + 1;
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
  const shape = new Set<number>();
  const rotate = new Set<number>();
  const sizes: SizeRef[] = [];
  const bends: LineRef[] = [];
  for (const r of roles) {
    r.shape.forEach((i) => shape.add(i));
    r.rotate.forEach((i) => rotate.add(i));
    sizes.push(...r.size);
    for (const b of r.bend) if (!bends.some((q) => q.index === b.index && q.edge === b.edge)) bends.push(b);
  }

  // Signs of the point-to-line distances are taken from the starting position so a point stays on its side.
  const signs = equations.map((d) => {
    const k = kindOf(d);
    if ((k !== "pline" && k !== "tangent") || d.lb) return 1;
    return signedDistance(anchorPoint(profiles, d.b)!, lineOf(profiles, d.la)!) < 0 ? -1 : 1;
  });

  /**
   * Least squares from the drawn positions, over the equations `use`. With `nudge`, the start first moves a little
   * in a fixed scatter. At points in a line, or at two points in one place, a distance has no slope across the line
   * or away from the point, and the solver could never leave the start. Once the nudged start converges, the scatter
   * is taken back out and the solve runs again, so the shapes that no constraint holds end where they were drawn.
   */
  const attempt = (hold: Set<number>, use: number[], nudge = false): { out: Profile[]; res: number[][]; ok: boolean } => {
    const out = profiles.map(clone);
    const params = buildParams(
      out,
      (i) => follower.has(i) && !fixed.has(i) && !hold.has(i),
      (i) => Math.pow(30, Math.min(depth[i], 4) - 1),
      shape,
      rotate,
      sizes,
      bends,
    );
    const evalAll = (): number[][] => use.map((k) => residual(out, equations[k], signs[k]));
    const flat = (r: number[][]): number[] => r.flat();
    const norm = (v: number[]): number => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    let res = evalAll();
    let r = flat(res);
    const m = r.length;
    if (m === 0 || params.length === 0) return { out, res, ok: norm(r) < TOL };
    const converge = () => {
      let lambda = 1e-9;
      for (let iter = 0; iter < 80 && Math.max(...r.map(Math.abs)) > 1e-11; iter++) {
        // Jacobian by central differences.
        const h = 1e-6;
        const J: number[][] = Array.from({ length: m }, () => new Array<number>(params.length).fill(0));
        params.forEach((p, j) => {
          p.add(h);
          const plus = flat(evalAll());
          p.add(-2 * h);
          const minus = flat(evalAll());
          p.add(h);
          // Entries below the noise of the differences are exact zeros: this equation does not depend on this number.
          for (let i = 0; i < m; i++) {
            const v = (plus[i] - minus[i]) / (2 * h);
            J[i][j] = Math.abs(v) < 1e-6 ? 0 : v;
          }
        });
        // Minimum-norm step in weighted coordinates: step = W J^T (J W J^T + lambda I)^-1 (-r).
        let improved = false;
        for (let tries = 0; tries < 12 && !improved; tries++) {
          const A: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
          let trace = 0;
          for (let i = 0; i < m; i++) {
            for (let k = i; k < m; k++) {
              let s = 0;
              for (let j = 0; j < params.length; j++) s += J[i][j] * params[j].weight * J[k][j];
              A[i][k] = A[k][i] = s;
            }
            trace += A[i][i];
          }
          const damp = lambda * (trace / m || 1);
          for (let i = 0; i < m; i++) A[i][i] += damp;
          const y = solveLinear(A, r.map((v) => -v));
          const step = params.map((p, j) => {
            let s = 0;
            for (let i = 0; i < m; i++) s += J[i][j] * y[i];
            return p.weight * s;
          });
          params.forEach((p, j) => p.add(step[j]));
          const next = evalAll();
          const nr = flat(next);
          if (norm(nr) < norm(r) || norm(nr) < 1e-11) {
            res = next;
            r = nr;
            lambda = Math.max(lambda / 10, 1e-12);
            improved = true;
          } else {
            params.forEach((p, j) => p.add(-step[j]));
            lambda *= 10;
          }
        }
        if (!improved) break;
      }
    };
    // A fixed scatter near 1e-3 (millimeters for a position), the same on every solve. The numbers of a shape come in
    // x, y pairs, so a point set apart from another one heads to the right and a little up.
    const scatter = params.map((_, j) => (j % 2 ? 3e-4 : 1e-3) * (1 + 0.5 * Math.sin(12.9898 * (j + 1) + 78.233)));
    if (nudge) {
      params.forEach((p, j) => p.add(scatter[j]));
      res = evalAll();
      r = flat(res);
    }
    converge();
    if (nudge && Math.max(...r.map(Math.abs)) < TOL) {
      params.forEach((p, j) => p.add(-scatter[j]));
      res = evalAll();
      r = flat(res);
      converge();
    }
    return { out, res, ok: Math.max(...r.map(Math.abs)) < TOL };
  };

  const held = new Set<number>((opts.hold ?? []).filter((i) => i >= 0 && i < n));
  const unmet = (res: number[]) => res.some((v) => Math.abs(v) > TOL);
  const solve = (use: number[]) => {
    let sol = attempt(held, use);
    if (!sol.ok && held.size) sol = attempt(new Set(), use);
    // Only a distance can be stuck at its start, so other conflicts are not solved again.
    const stuck = () => use.some((k, j) => kindOf(equations[k]) === "dist" && unmet(sol.res[j]));
    for (const h of held.size ? [held, new Set<number>()] : [held]) {
      if (sol.ok || !stuck()) break;
      const again = attempt(h, use, true);
      if (again.ok) sol = again;
    }
    return { ...sol, use };
  };
  let sol = solve(equations.map((_, k) => k));
  // Constraints in conflict pull the shapes to a compromise that meets none of the constraints, and the sketch would
  // keep that compromise. The newest constraint not met is left out until the rest can be met. The shapes then meet
  // the others; the constraints left out are the ones reported.
  for (let tries = 0; !sol.ok && tries < 8; tries++) {
    const failing = sol.use.filter((_, j) => unmet(sol.res[j]));
    if (!failing.length) break;
    sol = solve(sol.use.filter((k) => k !== failing[failing.length - 1]));
  }
  const out = sol.out;
  equations.forEach((d, k) => {
    if (unmet(residual(out, d, signs[k]))) problems.push({ id: d.id, message: "Conflicts with another dimension or constraint" });
  });
  out.forEach(roundProfile);
  out.forEach((p, i) => followEnds(profiles[i], p));

  // Freedom left: every shape may move, plus the sizes the constraints opened up, minus what the constraints pin.
  let dof = 0;
  {
    const probe = out.map(clone);
    const params = buildParams(probe, (i) => !fixed.has(i), () => 1, shape, rotate, sizes, bends);
    const good = equations.map((d, k) => ({ d, s: signs[k] })).filter(({ d }) => !problems.some((p) => p.id === d.id));
    const evalAll = (): number[] => good.flatMap(({ d, s }) => residual(probe, d, s));
    const m = evalAll().length;
    const J: number[][] = Array.from({ length: m }, () => new Array<number>(params.length).fill(0));
    const h = 1e-6;
    params.forEach((p, j) => {
      p.add(h);
      const plus = evalAll();
      p.add(-2 * h);
      const minus = evalAll();
      p.add(h);
      for (let i = 0; i < m; i++) J[i][j] = (plus[i] - minus[i]) / (2 * h);
    });
    dof = params.length - (m ? rank(J, params.length) : 0);
  }

  const values: Record<string, number> = {};
  for (const d of dims) {
    const v = measureDim(out, d);
    if (v !== null) values[d.id] = round9(v);
  }
  return { profiles: out, problems, values, dof };
}

/** The profiles a sketch feature builds from: stored profiles with its dimensions and constraints applied. */
export function solvedProfiles(sk: Pick<SketchFeature, "profiles" | "dims">): Profile[] {
  return sk.dims && sk.dims.length ? solveSketch(sk.profiles, sk.dims).profiles : sk.profiles;
}

/** Remove a profile, dropping the constraints that use it and renumbering the rest. */
export function dropProfile(profiles: Profile[], dims: SketchDim[], index: number): { profiles: Profile[]; dims: SketchDim[] } {
  const usesA = (a: Anchor) => a.kind === "profile" && a.index === index;
  const usesR = (r: { index: number } | undefined) => !!r && r.index === index;
  const shiftA = (a: Anchor): Anchor => (a.kind === "profile" && a.index > index ? { ...a, index: a.index - 1 } : a);
  const shiftR = <T extends { index: number }>(r: T | undefined): T | undefined => (r && r.index > index ? { ...r, index: r.index - 1 } : r);
  return {
    profiles: profiles.filter((_, i) => i !== index),
    dims: dims
      .filter((d) => !usesA(d.a) && !usesA(d.b) && !usesR(d.la) && !usesR(d.lb) && !usesR(d.sa) && !usesR(d.sb))
      .map((d) => {
        const o: SketchDim = { ...d, a: shiftA(d.a), b: shiftA(d.b) };
        if (d.la) o.la = shiftR(d.la);
        if (d.lb) o.lb = shiftR(d.lb);
        if (d.sa) o.sa = shiftR(d.sa);
        if (d.sb) o.sb = shiftR(d.sb);
        return o;
      }),
  };
}
