// The sheet metal model: flat panels joined by bends. Pure geometry, no kernel.
//
// The model lives in the flat: every panel and every bend strip has a place in one flat sheet (coordinates u, v in mm),
// so the flat pattern is the model itself. A bend is a straight line in the flat with an angle and an inner radius.
// It takes a strip of the flat, θ (r + K t) long across the line, where θ is the angle, r the inner radius, t the
// thickness and K the K-factor. The folded part follows from the root panel, whose place in space is kept, by a walk
// down the tree of bends: each bend turns everything beyond it about the axis of its bend.
//
// A panel is a list of closed shapes in the flat (the outline and the holes inside it, the nesting tells which is
// which) less its clips, regions taken away from this panel alone: the cut of a relief, the piece of the panel that a
// bend or a flange took over. A cut is a region taken from the whole flat sheet, panels and strips alike; a cut that
// crosses a bend is a cut in the strip too.
//
// A panel has two faces. Side A is the face the normal of the panel points out of, at w = 0; the material lies
// beyond, from w = -t to 0.
import type { Frame, Profile, V2, V3 } from "./model.ts";
import { add, builtShapes, cross, dot, inPolygon, profileOutline, scale, sub, unit } from "./model.ts";
import type { SheetSection } from "./sheetmetal.ts";

export interface Relief {
  kind: "rect" | "round";
  /** Across the bend line, beside the flange. */
  width: number;
  /** Along the flange, back from the bend line into the panel. */
  depth: number;
}

export interface SheetSettings {
  t: number;
  /** Inner radius of a bend. */
  r: number;
  k: number;
  relief: Relief;
}

export interface SPanel {
  id: string;
  /** Closed shapes in the flat; nested ones are holes. */
  shapes: Profile[];
  /** Regions (each a list of closed shapes) taken from this panel alone. */
  clips: Profile[][];
}

/**
 * A bend between a panel and the panel beyond it. The strip starts at the point `p` of the flat on the line of the
 * bend at the side of `parent`, and runs `len` along the unit vector `m` (away from the parent). Along the line, the
 * strip runs from s0 to s1, where s is the distance along l = m turned a quarter turn counterclockwise, from `p`.
 */
export interface SBend {
  id: string;
  parent: string;
  child: string;
  p: V2;
  m: V2;
  s0: number;
  s1: number;
  /** Radians, 0 to π. */
  angle: number;
  /** True if side A is the inside of the bend: the sheet turns toward the normal of the panel. */
  up: boolean;
  /** Length of the strip: angle × (r + K t). */
  len: number;
  /** The inner radius of this bend where it is not the radius of the sheet (a hem). */
  r?: number;
  /**
   * For the bend of an edge flange: the straight length of the flange, the index of the clip it took from the parent, how
   * far in from the end of the parent the bend starts, and the indices of the bend reliefs it cut in the parent at its ends.
   */
  flange?: { wall: number; clip?: number; d: number; reliefs?: { end: "lo" | "hi"; clip: number }[] };
  /** Where the strip has material: only inside these shapes and outside these clips (a bend cut into a panel). */
  mask?: { shapes: Profile[]; clips: Profile[][] };
  /** Mitered ends of an edge flange: the flange stops at the vertical plane through the corner (see `addMiterFlange`). */
  miter?: MiterEnd[];
}

/** The end of a flange cut at the plane through the corner c of the sheet, vertical to the panel: the side nu points to is cut away. */
export interface MiterEnd {
  end: "lo" | "hi";
  c: V2;
  nu: V2;
}

export interface SheetModel {
  set: SheetSettings;
  /** The place of the first panel: flat (u, v) at o + u x + v y, side A at w = 0. */
  root: Frame;
  /** The first panel is the root. */
  panels: SPanel[];
  bends: SBend[];
  /** Regions (each a list of closed shapes) taken from the whole flat sheet. */
  cuts: Profile[][];
}

export const DEFAULT_RELIEF = (t: number): Relief => ({ kind: "rect", width: t, depth: t });

const left2 = (v: V2): V2 => [-v[1], v[0]];
const sub2 = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const dot2 = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
const at2 = (p: V2, v: V2, k: number): V2 => [p[0] + v[0] * k, p[1] + v[1] * k];
const deg = (v: V2): number => (Math.atan2(v[1], v[0]) * 180) / Math.PI;
const mm = (v: number): string => String(Math.round(v * 100) / 100);

export const cloneModel = (m: SheetModel): SheetModel => structuredClone(m);

// ---------- regions in the flat ----------

/** The outlines of the closed shapes, in the flat. */
export function loopsOf(shapes: Profile[]): V2[][] {
  return builtShapes(shapes).shapes.map((b) => profileOutline(b.profile, 96));
}

/** True if the point lies inside the region of the loops (even-odd: a loop inside a loop is a hole). */
export function inLoops(loops: V2[][], q: V2): boolean {
  return loops.filter((lp) => inPolygon(lp, q)).length % 2 === 1;
}

/** True if the point is in the material of the panel. */
export function inPanel(pn: SPanel, q: V2): boolean {
  return inLoops(loopsOf(pn.shapes), q) && !pn.clips.some((c) => inLoops(loopsOf(c), q));
}

/**
 * Where the line z = const of the frame (origin p, first axis m, second axis l = m turned a quarter turn) runs inside the
 * loops: the intervals of s.
 */
export function spans(loops: V2[][], p: V2, m: V2, z: number): [number, number][] {
  const l = left2(m);
  const xs: number[] = [];
  for (const lp of loops) {
    for (let i = 0, j = lp.length - 1; i < lp.length; j = i++) {
      const a = sub2(lp[j], p);
      const b = sub2(lp[i], p);
      const za = dot2(a, m);
      const zb = dot2(b, m);
      if (za <= z === zb <= z) continue;
      const sa = dot2(a, l);
      const sb = dot2(b, l);
      xs.push(sa + ((z - za) / (zb - za)) * (sb - sa));
    }
  }
  xs.sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 1e-9) out.push([xs[i], xs[i + 1]]);
  return out;
}

const meet = (a: [number, number][], b: [number, number][]): [number, number][] => {
  const out: [number, number][] = [];
  for (const [a0, a1] of a) for (const [b0, b1] of b) if (Math.min(a1, b1) - Math.max(a0, b0) > 1e-9) out.push([Math.max(a0, b0), Math.min(a1, b1)]);
  return out.sort((x, y) => x[0] - y[0]);
};

const without = (a: [number, number][], b: [number, number][]): [number, number][] => {
  let cur = a;
  for (const [b0, b1] of b) {
    const next: [number, number][] = [];
    for (const [a0, a1] of cur) {
      if (b1 <= a0 || b0 >= a1) next.push([a0, a1]);
      else {
        if (b0 - a0 > 1e-9) next.push([a0, b0]);
        if (a1 - b1 > 1e-9) next.push([b1, a1]);
      }
    }
    cur = next;
  }
  return cur;
};

/** The intervals of s on the line z of the frame (p, m) that are in the material of a panel. */
export function panelSpans(pn: { shapes: Profile[]; clips: Profile[][] }, p: V2, m: V2, z: number): [number, number][] {
  return without(spans(loopsOf(pn.shapes), p, m, z), pn.clips.flatMap((c) => spans(loopsOf(c), p, m, z)));
}

/** A rectangle of the flat: centered at c, `along` long in the direction m, `across` wide. */
export function rectAlong(c: V2, m: V2, along: number, across: number): Profile {
  const r = Math.round(deg(m) * 1e9) / 1e9;
  return { type: "rect", x: c[0], y: c[1], w: along, h: across, ...(r ? { rot: r } : {}) };
}

// ---------- folding ----------

function rotateAbout(v: V3, e: V3, a: number): V3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return add(add(scale(v, c), scale(cross(e, v), s)), scale(e, dot(e, v) * (1 - c)));
}

/** A frame turned by angle a about the line through c along the unit vector e. */
function rotateFrame(f: Frame, c: V3, e: V3, a: number): Frame {
  return { o: add(c, rotateAbout(sub(f.o, c), e, a)), x: rotateAbout(f.x, e, a), y: rotateAbout(f.y, e, a), n: rotateAbout(f.n, e, a) };
}

/** The tangent point of a bend on the parent side, along the line at s, the direction of the line, and the radius of side A. */
export interface BendPlace {
  /** The point of side A where the bend starts, at s along the line. */
  at(s: number): V3;
  /** The axis of the bend, the way the sheet turns about it (the right hand rule gives the sense of the turn). */
  axis: V3;
  /** A point of the axis (at s = 0). */
  center: V3;
  /** The direction along the parent that leaves it across the bend, and the normal of the parent. */
  m3: V3;
  n3: V3;
  /** Along the line, toward larger s. */
  l3: V3;
  /** +1 if the center lies on the normal side. */
  sigma: 1 | -1;
  /** Radius of side A about the axis. */
  rA: number;
}

export function bendPlace(set: SheetSettings, b: SBend, F: Frame): BendPlace {
  const sigma: 1 | -1 = b.up ? 1 : -1;
  const r = b.r ?? set.r;
  const rA = b.up ? r : r + set.t;
  const m3 = add(scale(F.x, b.m[0]), scale(F.y, b.m[1]));
  const l3 = add(scale(F.x, -b.m[1]), scale(F.y, b.m[0]));
  const at = (s: number): V3 => add(F.o, add(scale(F.x, b.p[0] - b.m[1] * s), scale(F.y, b.p[1] + b.m[0] * s)));
  const axis = unit(sigma > 0 ? cross(m3, F.n) : cross(F.n, m3));
  return { at, axis, center: add(at(0), scale(F.n, sigma * rA)), m3, n3: F.n, l3, sigma, rA };
}

/** The place of every panel in space: the root where the model has it, the rest by the bends. */
export function foldsOf(m: SheetModel): Map<string, Frame> {
  const out = new Map<string, Frame>();
  out.set(m.panels[0].id, m.root);
  for (let progress = true; progress; ) {
    progress = false;
    for (const b of m.bends) {
      const F = out.get(b.parent);
      if (!F || out.has(b.child)) continue;
      const bp = bendPlace(m.set, b, F);
      const o = sub(F.o, scale(bp.m3, b.len));
      out.set(b.child, rotateFrame({ o, x: F.x, y: F.y, n: F.n }, bp.center, bp.axis, b.angle));
      progress = true;
    }
  }
  return out;
}

/** The panel with this id. */
export function panelOf(m: SheetModel, id: string): SPanel {
  const p = m.panels.find((q) => q.id === id);
  if (!p) throw new Error("The panel is missing");
  return p;
}

// ---------- the base flange ----------

/** The model of a bent sheet from its cross-section: the panels are the straight walls, the bends the corners. */
export function modelFromSection(sec: SheetSection, frame: Frame, s: 1 | -1, width: number, id: string, set: SheetSettings): SheetModel {
  const dir3 = (v: V2): V3 => add(scale(frame.x, v[0]), scale(frame.y, v[1]));
  const w0 = sec.walls[0];
  const x = dir3(w0.u);
  const n = dir3([s * w0.u[1], -s * w0.u[0]]);
  const o0 = add(add(frame.o, add(scale(frame.x, w0.s[0]), scale(frame.y, w0.s[1]))), s < 0 ? scale(frame.n, width) : [0, 0, 0]);
  const root: Frame = { o: o0, x, y: cross(n, x), n };
  const panels: SPanel[] = sec.walls.map((w, k) => ({ id: `${id}.w${k}`, shapes: [{ type: "rect", x: w.x + w.len / 2, y: width / 2, w: w.len, h: width }], clips: [] }));
  const bends: SBend[] = sec.bends.map((b, k) => ({ id: `${id}.b${k}`, parent: `${id}.w${k}`, child: `${id}.w${k + 1}`, p: [b.x, 0], m: [1, 0], s0: 0, s1: width, angle: b.angle, up: b.up, len: b.len }));
  return { set, root, panels, bends, cuts: [] };
}

/** The model of a flat plate from closed shapes of a profile. The profile normal side is side A. */
export function modelFromPlate(profiles: Profile[], frame: Frame, s: 1 | -1, id: string, set: SheetSettings): SheetModel {
  const shapes = builtShapes(profiles).shapes.map((b) => b.profile as Profile);
  const root: Frame = { o: add(frame.o, scale(frame.n, s > 0 ? set.t : 0)), x: frame.x, y: frame.y, n: frame.n };
  return { set, root, panels: [{ id: `${id}.w0`, shapes, clips: [] }], bends: [], cuts: [] };
}

// ---------- finding a panel from space ----------

/** The flat coordinates of a point in the plane of a panel, or null if the point is not in side A or side B. */
function planar(set: SheetSettings, F: Frame, p: V3): { uv: V2; onB: boolean } | null {
  const d = sub(p, F.o);
  const w = dot(d, F.n);
  const tol = 1e-4 * (1 + set.t);
  if (Math.abs(w) < tol) return { uv: [dot(d, F.x), dot(d, F.y)], onB: false };
  if (Math.abs(w + set.t) < tol) return { uv: [dot(d, F.x), dot(d, F.y)], onB: true };
  return null;
}

// ---------- the edge flange ----------

export interface EdgeFlangeOptions {
  /** Degrees, 0 to 180. */
  angle: number;
  /** From the outer virtual sharp to the free end, along the outer face. */
  length: number;
  position: "inside" | "outside" | "bend";
  /** The flange turns to the other face of the sheet than the face the edge was picked on. */
  flip?: boolean;
  /** How far the flange stops short of the two ends of the edge. */
  start?: number;
  end?: number;
  /** The relief to cut where the flange is narrower than its edge (the model's default when absent). */
  relief?: Relief;
  /** An inner radius for this bend in place of the radius of the sheet. */
  radius?: number;
  /** A hem: the flange folds flat against the panel (angle 180); `length` is then the straight length past the bend. */
  hem?: boolean;
  /** Points in space at the ends of the edge where a neighboring flange takes over: no relief is cut there. */
  joined?: V3[];
}

/** How far into the panel the bend of a flange starts, for each position of the flange. */
export function bendInset(position: EdgeFlangeOptions["position"], angle: number, r: number, t: number): number {
  const tn = Math.tan(angle / 2);
  return position === "inside" ? (r + t) * tn : position === "outside" ? r * tn : 0;
}

/**
 * A flange on a straight outer edge of a panel, from the two ends of the edge in space. The flange turns toward the face
 * of the sheet the edge lies on. Throws an Error that says what is wrong.
 */
export function addEdgeFlange(m0: SheetModel, id: string, pick: { a: V3; b: V3 }, o: EdgeFlangeOptions): SheetModel {
  const m = cloneModel(m0);
  const { t, k } = m.set;
  const r = o.radius ?? m.set.r;
  if (!(o.angle > 0 && o.angle < 180) && !(o.hem && o.angle === 180)) throw new Error("The angle must be between 0 and 180 degrees");
  if (!(o.length > 0)) throw new Error("Length must be positive");
  const alpha = (o.angle * Math.PI) / 180;
  const folds = foldsOf(m);
  const tol = 1e-3 * (1 + t);
  let found: { pn: SPanel; a: V2; b: V2; onB: boolean; out: V2 } | null = null;
  for (const pn of m.panels) {
    const F = folds.get(pn.id);
    if (!F) continue;
    const pa = planar(m.set, F, pick.a);
    const pb = planar(m.set, F, pick.b);
    if (!pa || !pb || pa.onB !== pb.onB) continue;
    const len = Math.hypot(pb.uv[0] - pa.uv[0], pb.uv[1] - pa.uv[1]);
    if (len < 1e-6) continue;
    const mid: V2 = [(pa.uv[0] + pb.uv[0]) / 2, (pa.uv[1] + pb.uv[1]) / 2];
    const perp = left2([(pb.uv[0] - pa.uv[0]) / len, (pb.uv[1] - pa.uv[1]) / len]);
    const one = inPanel(pn, at2(mid, perp, tol));
    const two = inPanel(pn, at2(mid, perp, -tol));
    if (one === two) continue;
    found = { pn, a: pa.uv, b: pb.uv, onB: pa.onB, out: one ? [-perp[0], -perp[1]] : perp };
    break;
  }
  if (!found) throw new Error("The edge is not a straight outer edge of a flat panel. Pick an edge along the end of a panel, on either face");
  const { pn } = found;
  const mm2 = found.out;
  const l = left2(mm2);
  let a = found.a;
  let b = found.b;
  if (dot2(sub2(b, a), l) < 0) [a, b] = [b, a];
  const L = dot2(sub2(b, a), l);
  const up = !found.onB !== !!o.flip;
  const tn = o.hem ? 0 : Math.tan(alpha / 2);
  // A hem folds all the way back: its bend ends where the panel ends, and the length is the straight part.
  const wall = o.hem ? o.length : o.length - (r + t) * tn;
  if (!(wall > 1e-6)) throw new Error(`The flange is too short for the bend. The length must be more than ${mm((r + t) * tn)} mm`);
  const s0 = o.start ?? 0;
  const s1 = L - (o.end ?? 0);
  if (!(s1 - s0 > 1e-6)) throw new Error("The flange has no width. Reduce the distances the flange stops short of the ends");
  const d = o.hem ? r + t : bendInset(o.position, alpha, r, t);
  const p = at2(a, mm2, -d);
  const len = alpha * (r + k * t);
  // The probes beside each end of the flange, on the edge line just inside the panel, before the flange takes its part.
  const probe = (s: number): V2 => at2(at2(a, l, s), mm2, -tol);
  const rel = o.relief ?? m.set.relief;
  const reliefs: { end: "lo" | "hi"; region: Profile[] }[] = [];
  const joinedUv = (o.joined ?? []).map((q) => planar(m.set, folds.get(pn.id)!, q)?.uv).filter((q): q is V2 => !!q);
  for (const end of [-1, 1] as const) {
    const edgeS = end < 0 ? s0 : s1;
    // An end that meets the next flange of a chain has no relief.
    const endPt = at2(a, l, end < 0 ? 0 : L);
    if (joinedUv.some((q) => Math.hypot(q[0] - endPt[0], q[1] - endPt[1]) <= 2 * tol)) continue;
    if (!inPanel(pn, probe(edgeS + end * 2 * tol))) continue;
    const sc = edgeS + (end * rel.width) / 2;
    const top = d + 1;
    if (rel.kind === "round") {
      reliefs.push({ end: end < 0 ? "lo" : "hi", region: [{ type: "slot", x1: at2(at2(p, mm2, -rel.depth + rel.width / 2), l, sc)[0], y1: at2(at2(p, mm2, -rel.depth + rel.width / 2), l, sc)[1], x2: at2(at2(p, mm2, top), l, sc)[0], y2: at2(at2(p, mm2, top), l, sc)[1], r: rel.width / 2 }] });
    } else {
      reliefs.push({ end: end < 0 ? "lo" : "hi", region: [rectAlong(at2(at2(p, mm2, (top - rel.depth) / 2), l, sc), mm2, top + rel.depth, rel.width)] });
    }
  }
  const sm = (s0 + s1) / 2;
  let clip: number | undefined;
  if (d > 1e-9) {
    pn.clips.push([rectAlong(at2(at2(p, mm2, (d + 1) / 2), l, sm), mm2, d + 1, s1 - s0)]);
    clip = pn.clips.length - 1;
  }
  const reliefClips = reliefs.map((rg) => ({ end: rg.end, clip: pn.clips.push(rg.region) - 1 }));
  const child: SPanel = { id: `${id}.p`, shapes: [rectAlong(at2(at2(p, mm2, len + wall / 2), l, sm), mm2, wall, s1 - s0)], clips: [] };
  m.panels.push(child);
  m.bends.push({ id: `${id}.b`, parent: pn.id, child: child.id, p, m: mm2, s0, s1, angle: alpha, up, len, ...(o.radius !== undefined ? { r: o.radius } : {}), flange: { wall, clip, d, ...(reliefClips.length ? { reliefs: reliefClips } : {}) } });
  return m;
}

// ---------- corners ----------

/** The span of the bend of an edge flange changed to s0..s1: the flange and the part it took from its panel follow. */
function setFlangeSpan(m: SheetModel, b: SBend, s0: number, s1: number): void {
  if (!b.flange) throw new Error("The bend is not the bend of an edge flange");
  const l = left2(b.m);
  const sm = (s0 + s1) / 2;
  b.s0 = s0;
  b.s1 = s1;
  panelOf(m, b.child).shapes = [rectAlong(at2(at2(b.p, b.m, b.len + b.flange.wall / 2), l, sm), b.m, b.flange.wall, s1 - s0)];
  if (b.flange.clip !== undefined) {
    const d = b.flange.d;
    const parent = panelOf(m, b.parent);
    parent.clips[b.flange.clip] = [rectAlong(at2(at2(b.p, b.m, (d + 1) / 2), l, sm), b.m, d + 1, s1 - s0)];
  }
}

export interface CornerOptions {
  /** The relief cut in the panel at the corner: a square, a circle, or none (a tear: the bends part with no material taken). */
  relief: "rect" | "round" | "tear";
  /** Side of the square or diameter of the circle; the model's relief width when absent. */
  size?: number;
  /**
   * "gap": both flanges stop short of the corner. "overlap": the first runs to the corner, the second stops short.
   * "closed": both flanges run on until they meet, mitered at the plane that halves the corner.
   */
  close: "gap" | "overlap" | "closed";
  /** The clearance (mm) between the bend zones of the two flanges at the corner; for "closed", between the two mitered ends. */
  gap: number;
}

/**
 * A corner where two edge flanges of one panel meet. Each bend starts a distance d (see `bendInset`) in from the end of
 * its panel, so at the corner the bend zones can overlap in the flat. Each flange is shortened at the corner, if it is not
 * short enough already, so that the bend zones part by the clearance `gap`. A closed corner instead runs both flanges
 * on, past the corner of the panel, until they meet at the vertical plane that halves the corner, as in a miter flange;
 * `gap` then parts the two cut ends, and the bend reliefs at those ends of the flanges are filled in. A relief is cut in
 * the panel where the two bend lines cross.
 */
export function addCorner(m0: SheetModel, aId: string, bId: string, o: CornerOptions): SheetModel {
  const m = cloneModel(m0);
  const a = m.bends.find((q) => q.id === `${aId}.b`);
  const b = m.bends.find((q) => q.id === `${bId}.b`);
  if (!a?.flange || !b?.flange) throw new Error("A corner joins two edge flanges");
  if (a.parent !== b.parent) throw new Error("The two flanges are not on the same panel");
  if (!(o.gap >= 0)) throw new Error("The gap cannot be negative");
  const la = left2(a.m);
  const lb = left2(b.m);
  const det = la[0] * lb[1] - la[1] * lb[0];
  if (Math.abs(det) < 1e-9) throw new Error("The two flanges are on parallel edges, which do not meet at a corner");
  // The corner of the panel: where the two edge lines cross, and the corner of the bend lines, where the two tangent lines cross.
  const cross2 = (pa: V2, pb: V2): { sa: number; sb: number } => {
    const dp = sub2(pb, pa);
    return { sa: (dp[0] * lb[1] - dp[1] * lb[0]) / det, sb: (dp[0] * la[1] - dp[1] * la[0]) / det };
  };
  const edgeA = at2(a.p, a.m, a.flange.d);
  const edgeB = at2(b.p, b.m, b.flange.d);
  const k = cross2(edgeA, edgeB);
  const tolerance = 1e-3 * (1 + m.set.t);
  // How far short of the corner of the panel a flange ends, at the end near it (negative: it runs past the corner).
  const shortOf = (bd: SBend, sCorner: number): { end: "lo" | "hi"; e: number } => {
    const hi = sCorner - bd.s1;
    const lo = bd.s0 - sCorner;
    return Math.abs(hi) <= Math.abs(lo) ? { end: "hi", e: hi } : { end: "lo", e: lo };
  };
  const ea = shortOf(a, k.sa);
  const eb = shortOf(b, k.sb);
  // A closed corner runs a flange that stops short on to the corner; the other closes keep the flanges as far as they reach.
  if (o.close !== "closed" && (ea.e > a.flange.d + b.flange.d + 1e-6 + tolerance || eb.e > a.flange.d + b.flange.d + 1e-6 + tolerance)) throw new Error("The flanges do not both reach the corner");
  const trim = (bd: SBend, cur: { end: "lo" | "hi"; e: number }, need: number): void => {
    const by = Math.max(0, need - cur.e);
    if (by <= 1e-9) return;
    if (cur.end === "lo") setFlangeSpan(m, bd, bd.s0 + by, bd.s1);
    else setFlangeSpan(m, bd, bd.s0, bd.s1 - by);
  };
  if (o.close === "closed") closeCorner(m, a, ea.end, b, eb.end, at2(edgeA, la, k.sa), o.gap);
  else {
    if (o.close === "gap") trim(a, ea, b.flange.d + o.gap);
    trim(b, eb, a.flange.d + o.gap);
  }
  const t2 = cross2(a.p, b.p);
  const tangentCorner = at2(a.p, la, t2.sa);
  const size = o.size ?? m.set.relief.width;
  const pn = panelOf(m, a.parent);
  if (o.relief === "rect" && size > 0) pn.clips.push([rectAlong(tangentCorner, [1, 0], size, size)]);
  if (o.relief === "round" && size > 0) pn.clips.push([{ type: "circle", x: tangentCorner[0], y: tangentCorner[1], r: size / 2 }]);
  return m;
}

/**
 * Runs the ends of two edge flanges near the corner C of their panel on until they meet at the vertical plane through C
 * that halves the angle between the two edges, each cut back gap/2 from it. The bend reliefs at those ends are filled in.
 */
function closeCorner(m: SheetModel, a: SBend, endA: "lo" | "hi", b: SBend, endB: "lo" | "hi", C: V2, gap: number): void {
  const la = left2(a.m);
  const lb = left2(b.m);
  // The directions along the two edges from the corner into the flanges.
  const dirA: V2 = endA === "lo" ? la : [-la[0], -la[1]];
  const dirB: V2 = endB === "lo" ? lb : [-lb[0], -lb[1]];
  const sum: V2 = [dirA[0] + dirB[0], dirA[1] + dirB[1]];
  const sl = Math.hypot(sum[0], sum[1]);
  if (sl < 1e-6) throw new Error("The two flanges are on edges in one line, which do not meet at a corner");
  const bis: V2 = [sum[0] / sl, sum[1] / sl];
  const tol = 0.01 * (1 + m.set.t);
  if (!inLoops(loopsOf(panelOf(m, a.parent).shapes), at2(C, bis, 10 * tol))) throw new Error("A closed corner needs a corner that points out of the sheet: at a reflex corner the two flanges would unfold on top of each other in the flat. Use Gap or Overlap");
  if (a.miter?.some((e) => e.end === endA) || b.miter?.some((e) => e.end === endB)) throw new Error("A flange already ends in a miter at this corner");
  const pv = left2(bis);
  const nuA: V2 = dot2(pv, dirB) > 0 ? pv : [-pv[0], -pv[1]];
  const nuB: V2 = [-nuA[0], -nuA[1]];
  (a.miter ??= []).push({ end: endA, c: at2(C, nuA, -gap / 2), nu: nuA });
  (b.miter ??= []).push({ end: endB, c: at2(C, nuB, -gap / 2), nu: nuB });
  const parent = panelOf(m, a.parent);
  // Half the angle of the corner. Past the edge line, the plane of the miter runs out of the sheet at this angle to the edge.
  const cotHalf = 1 / Math.tan(Math.acos(Math.min(1, dot2(dirA, bis))));
  for (const [bd, end] of [[a, endA], [b, endB]] as const) {
    for (const rl of bd.flange!.reliefs ?? []) if (rl.end === end) parent.clips[rl.clip] = [];
    // The folded wall and bend are cut from the span of the flange, so the span runs past the corner as far as the
    // outer face of the flange, h out from the edge line, still lies on the near side of the plane.
    const h = Math.max(0, planOffset(m.set, bd, bd.len), planOffset(m.set, bd, bd.len + bd.flange!.wall)) + m.set.t - bd.flange!.d;
    const sC = dot2(sub2(C, bd.p), left2(bd.m));
    const past = h * cotHalf + tol;
    if (end === "lo") setFlangeSpan(m, bd, Math.min(bd.s0, sC - past), bd.s1);
    else setFlangeSpan(m, bd, bd.s0, Math.max(bd.s1, sC + past));
    applyMiter(m, bd, bd.s0, bd.s1);
  }
}

// ---------- the miter flange ----------

/** The distance from the start of the bend, in the plan of the parent, of the neutral surface of the flange at flat distance mf from the start of the bend. */
function planOffset(set: SheetSettings, b: SBend, mf: number): number {
  const rho = (b.r ?? set.r) + set.k * set.t;
  return mf <= b.len ? rho * Math.sin(mf / rho) : rho * Math.sin(b.angle) + (mf - b.len) * Math.cos(b.angle);
}

/** Where the plane of a miter end meets the neutral surface of the flange at flat distance mf from the start of the bend: the coordinate s along the bend. */
function seamS(set: SheetSettings, b: SBend, e: MiterEnd, mf: number): number {
  const q = at2(b.p, b.m, planOffset(set, b, mf));
  return dot2(sub2(e.c, q), e.nu) / dot2(left2(b.m), e.nu);
}

/** A point of the flat, from the distance s along the bend and the distance mf across it from the start of the bend. */
const flatAt = (b: SBend, s: number, mf: number): V2 => at2(at2(b.p, b.m, mf), left2(b.m), s);

/** The rectangle of the wall of an edge flange before its miters cut it: the folded solid is cut at the planes. */
export function flangeRect(b: SBend): Profile {
  return rectAlong(flatAt(b, (b.s0 + b.s1) / 2, b.len + b.flange!.wall / 2), b.m, b.flange!.wall, b.s1 - b.s0);
}

/** The flat shapes of a flange with mitered ends: the wall and the strip are cut at the seam of the neutral surface. */
function applyMiter(m: SheetModel, b: SBend, s0: number, s1: number): void {
  const fl = b.flange!;
  const lo = b.miter!.find((e) => e.end === "lo");
  const hi = b.miter!.find((e) => e.end === "hi");
  const sLo = (mf: number): number => (lo ? seamS(m.set, b, lo, mf) : s0);
  const sHi = (mf: number): number => (hi ? seamS(m.set, b, hi, mf) : s1);
  const N = 24;
  const zs = Array.from({ length: N + 1 }, (_, i) => (b.len * i) / N);
  const all = [...zs, b.len + fl.wall];
  // The flange, and the part of the panel it takes, reach as far as the seam needs: past the corner of a convex sheet by the wall, past a reflex corner by the bend.
  setFlangeSpan(m, b, Math.min(s0, ...(lo ? all.map(sLo) : [])), Math.max(s1, ...(hi ? all.map(sHi) : [])));
  for (const mf of all) if (sHi(mf) - sLo(mf) < 1e-6) throw new Error("The flange is too short for the miter. Make the flange longer or the angle smaller");
  const wall = (mf: number, s: number): V2 => flatAt(b, s, mf);
  const a = b.len;
  const c = b.len + fl.wall;
  panelOf(m, b.child).shapes = [{ type: "poly", pts: [wall(a, sLo(a)), wall(a, sHi(a)), wall(c, sHi(c)), wall(c, sLo(c))] }];
  b.mask = { shapes: [{ type: "poly", pts: [...zs.map((z) => flatAt(b, sLo(z), z)), ...zs.slice().reverse().map((z) => flatAt(b, sHi(z), z))] }], clips: [] };
}

/**
 * The edges in the order of the chain they form, from the ends of each edge in space. A chain that closes starts at the first
 * edge. Throws if the edges do not form one chain: an end shared by three edges, two separate chains, or an edge that meets none.
 */
function orderChain(picks: { a: V3; b: V3 }[], tol: number): { a: V3; b: V3 }[] {
  const notChain = (): Error => new Error("The edges are not one chain. Pick edges that meet end to end at corners of the sheet");
  const n = picks.length;
  const pt = (i: number, e: 0 | 1): V3 => (e === 0 ? picks[i].a : picks[i].b);
  const near = (p: V3, q: V3): boolean => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= tol;
  // For each end of each edge, the ends of other edges that meet it.
  const meet = (i: number, e: 0 | 1): [number, 0 | 1][] => {
    const out: [number, 0 | 1][] = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      for (const f of [0, 1] as const) if (near(pt(i, e), pt(j, f))) out.push([j, f]);
    }
    return out;
  };
  for (let i = 0; i < n; i++) for (const e of [0, 1] as const) if (meet(i, e).length > 1) throw notChain();
  let start = -1;
  let inEnd: 0 | 1 = 0;
  for (let i = 0; i < n && start < 0; i++) {
    for (const e of [0, 1] as const) {
      if (meet(i, e).length === 0) {
        start = i;
        inEnd = e;
        break;
      }
    }
  }
  const closed = start < 0;
  if (closed) {
    start = 0;
    inEnd = 0;
  }
  const order = [start];
  let cur = start;
  let out: 0 | 1 = inEnd === 0 ? 1 : 0;
  for (;;) {
    const next = meet(cur, out)[0];
    if (!next || next[0] === start) break;
    order.push(next[0]);
    cur = next[0];
    out = next[1] === 0 ? 1 : 0;
  }
  if (order.length !== n) throw notChain();
  return order.map((i) => picks[i]);
}

/**
 * Edge flanges along a chain of edges, each meeting the next at a corner of the sheet, with a miter at each corner. The
 * folded solid is cut at the vertical plane through the corner that halves the angle between the two edges, so that the
 * two flanges meet along that plane without a gap or an overlap. In the flat, each flange is cut where the plane meets
 * its neutral surface: the wall at a straight line, the bend at a curve. A chain whose last edge meets the first closes.
 * The flanges are numbered `${id}#1`, `${id}#2` and so on.
 */
export function addMiterFlange(m0: SheetModel, id: string, picks: { a: V3; b: V3 }[], o: Omit<EdgeFlangeOptions, "start" | "end" | "hem">): SheetModel {
  if (picks.length < 2) throw new Error("A miter flange needs two or more edges, each meeting the next at a corner");
  if (!(o.angle > 0 && o.angle < 180)) throw new Error("The angle must be between 0 and 180 degrees");
  picks = orderChain(picks, 0.01 * (1 + m0.set.t));
  let m = m0;
  const ids = picks.map((_, i) => `${id}#${i + 1}`);
  const same = (p: V3, q: V3): boolean => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= 0.01 * (1 + m0.set.t);
  picks.forEach((pk, i) => {
    const joined = picks.filter((_, j) => j !== i).flatMap((q) => [q.a, q.b]).filter((q) => same(q, pk.a) || same(q, pk.b));
    m = addEdgeFlange(m, ids[i], pk, { ...o, joined });
  });
  m = cloneModel(m);
  const bends = ids.map((q) => m.bends.find((b) => b.id === `${q}.b`)!);
  const span = bends.map((b) => [b.s0, b.s1] as [number, number]);
  const tol = 0.01 * (1 + m.set.t);
  const join = (ia: number, ib: number, must: boolean): void => {
    const a = bends[ia];
    const b = bends[ib];
    if (a.parent !== b.parent) throw new Error("The edges are not edges of one panel");
    const la = left2(a.m);
    const lb = left2(b.m);
    if (Math.abs(la[0] * lb[1] - la[1] * lb[0]) < 1e-9) {
      if (must) throw new Error("The edges are not a chain. Pick them in order, each meeting the next at a corner of the sheet");
      return;
    }
    const ea = at2(a.p, a.m, a.flange!.d);
    const eb = at2(b.p, b.m, b.flange!.d);
    let best: { da: number; ca: "lo" | "hi"; cb: "lo" | "hi" } | null = null;
    for (const ca of ["lo", "hi"] as const) {
      for (const cb of ["lo", "hi"] as const) {
        const d = Math.hypot(...(sub2(at2(ea, la, ca === "lo" ? span[ia][0] : span[ia][1]), at2(eb, lb, cb === "lo" ? span[ib][0] : span[ib][1])) as V2));
        if (!best || d < best.da) best = { da: d, ca, cb };
      }
    }
    if (!best || best.da > tol) {
      if (must) throw new Error("The edges are not a chain. Pick them in order, each meeting the next at a corner of the sheet");
      return;
    }
    const C = at2(ea, la, best.ca === "lo" ? span[ia][0] : span[ia][1]);
    const dirA: V2 = best.ca === "lo" ? la : [-la[0], -la[1]];
    const dirB: V2 = best.cb === "lo" ? lb : [-lb[0], -lb[1]];
    const sum: V2 = [dirA[0] + dirB[0], dirA[1] + dirB[1]];
    const sl = Math.hypot(sum[0], sum[1]);
    if (sl < 1e-6) throw new Error("Two edges of the chain are collinear. Pick the straight run as one edge");
    const bis: V2 = [sum[0] / sl, sum[1] / sl];
    // At a reflex corner the folded flanges meet well enough, but their flat shapes unfold into the notch on top of each other.
    if (!inLoops(loopsOf(panelOf(m, a.parent).shapes), at2(C, bis, 10 * tol))) throw new Error("A miter needs a corner that points out of the sheet: at a reflex corner the two flanges would unfold on top of each other in the flat. Flange the two edges one at a time and add a Corner");
    const pv = left2(bis);
    const nuA: V2 = dot2(pv, dirB) > 0 ? pv : [-pv[0], -pv[1]];
    (a.miter ??= []).push({ end: best.ca, c: C, nu: nuA });
    (b.miter ??= []).push({ end: best.cb, c: C, nu: [-nuA[0], -nuA[1]] });
  };
  for (let i = 0; i + 1 < bends.length; i++) join(i, i + 1, true);
  if (bends.length >= 3) join(bends.length - 1, 0, false);
  bends.forEach((b, i) => {
    if (b.miter?.length) applyMiter(m, b, span[i][0], span[i][1]);
  });
  return m;
}

// ---------- the sketched bend ----------

/**
 * A bend along a line drawn on a panel, from the two ends of the line in space. `side` +1 moves the part of the panel to
 * the left of the line as seen from side A, going from the first end to the second; -1 the part to the right. A
 * positive angle turns the moving part toward the normal of the panel (side A inside the bend), a negative angle away
 * from it.
 */
export function addSketchedBend(m0: SheetModel, id: string, line: { a: V3; b: V3 }, o: { angle: number; side: 1 | -1 }): SheetModel {
  const m = cloneModel(m0);
  const ang = Math.abs(o.angle);
  if (!(ang > 0 && ang < 180)) throw new Error("The angle must be between 0 and 180 degrees, either way");
  const alpha = (ang * Math.PI) / 180;
  const folds = foldsOf(m);
  let host: { pn: SPanel; a: V2; b: V2 } | null = null;
  for (const pn of m.panels) {
    const F = folds.get(pn.id);
    if (!F) continue;
    const pa = planar(m.set, F, line.a);
    const pb = planar(m.set, F, line.b);
    if (!pa || !pb || pa.onB !== pb.onB) continue;
    if (Math.hypot(pb.uv[0] - pa.uv[0], pb.uv[1] - pa.uv[1]) < 1e-6) continue;
    if (!inPanel(pn, [(pa.uv[0] + pb.uv[0]) / 2, (pa.uv[1] + pb.uv[1]) / 2])) continue;
    host = { pn, a: pa.uv, b: pb.uv };
    break;
  }
  if (!host) throw new Error("The line is not on a flat panel. Draw the line in a profile on a flat face of the sheet");
  const { pn } = host;
  const lineDir = unit2(sub2(host.b, host.a));
  // The flat is seen from side A, whichever face the line was drawn on, so left is left as seen from side A.
  const mm2: V2 = o.side > 0 ? left2(lineDir) : [-left2(lineDir)[0], -left2(lineDir)[1]];
  const c: V2 = [(host.a[0] + host.b[0]) / 2, (host.a[1] + host.b[1]) / 2];
  splitBend(m, pn, c, mm2, alpha, o.angle > 0, `${id}.p`, `${id}.b`);
  return m;
}

/**
 * Bend the panel `pn` along the line through c square to the unit vector mm2, which points to the part that moves. The
 * line is the middle of the strip of the bend. The stationary part keeps the panel and its name; the moving part is
 * the new panel `moveId`. Changes the model.
 */
function splitBend(m: SheetModel, pn: SPanel, c: V2, mm2: V2, alpha: number, up: boolean, moveId: string, bendId: string): SPanel {
  const { t, r, k } = m.set;
  const l = left2(mm2);
  const len = alpha * (r + k * t);
  const p = at2(c, mm2, -len / 2);
  const chord = panelSpans(pn, p, mm2, len / 2).find(([x0, x1]) => x0 <= 0 && 0 <= x1);
  if (!chord) throw new Error("The line is not on the material of the panel");
  const [s0, s1] = chord;
  // The side that moves cannot hold the base: the bend through which the panel hangs on the base stays on the other side.
  const hang = m.bends.find((b) => b.child === pn.id);
  const centroid = (b: SBend): V2 => at2(at2(b.p, b.m, b.len / 2), left2(b.m), (b.s0 + b.s1) / 2);
  if (hang && dot2(sub2(centroid(hang), c), mm2) > 0) throw new Error("The part that moves holds the base. Choose the other side to move");
  const loops = loopsOf(pn.shapes);
  const all = loops.flat();
  const diag = all.length ? Math.hypot(Math.max(...all.map((q) => q[0])) - Math.min(...all.map((q) => q[0])), Math.max(...all.map((q) => q[1])) - Math.min(...all.map((q) => q[1]))) : 100;
  const big = 2 * diag + 2 * len + 20;
  const keep: SPanel = { id: pn.id, shapes: pn.shapes, clips: [...pn.clips, [rectAlong(at2(at2(p, mm2, big / 2), l, 0), mm2, big, 2 * big)]] };
  const move: SPanel = { id: moveId, shapes: pn.shapes, clips: [...pn.clips, [rectAlong(at2(at2(p, mm2, len - big / 2), l, 0), mm2, big, 2 * big)]] };
  const mask = { shapes: pn.shapes, clips: pn.clips };
  m.panels[m.panels.indexOf(pn)] = keep;
  m.panels.push(move);
  for (const b of m.bends) if (b.parent === pn.id && dot2(sub2(centroid(b), c), mm2) > 0) b.parent = move.id;
  m.bends.push({ id: bendId, parent: pn.id, child: move.id, p, m: mm2, s0, s1, angle: alpha, up, len, mask });
  return move;
}

/**
 * A jog: two bends of one angle in opposite senses along parallel lines, which carry the part beyond the line a height
 * `offset` (mm, along the normal, between the two flat parts) up (a positive angle) or down. The line is the middle of the first
 * bend; the second follows, with the straight slope between them as long as the offset needs.
 */
export function addJog(m0: SheetModel, id: string, line: { a: V3; b: V3 }, o: { angle: number; side: 1 | -1; offset: number }): SheetModel {
  const m = cloneModel(m0);
  const { t, r, k } = m.set;
  const ang = Math.abs(o.angle);
  if (!(ang > 0 && ang < 180)) throw new Error("The angle must be between 0 and 180 degrees, either way");
  if (!(o.offset > 0)) throw new Error("The offset must be positive");
  const alpha = (ang * Math.PI) / 180;
  const need = (2 * r + t) * (1 - Math.cos(alpha));
  const slope = (o.offset - need) / Math.sin(alpha);
  if (!(slope > 1e-6)) throw new Error(`The offset is too small for the two bends. It must be more than ${mm(need)} mm`);
  const first = addSketchedBend(m0, id, line, { angle: o.angle, side: o.side });
  // The second bend runs on from the first: the strip, the slope and half of the second strip along the moving direction.
  const b1 = first.bends[first.bends.length - 1];
  const c1 = at2(b1.p, b1.m, b1.len / 2);
  const c2 = at2(c1, b1.m, b1.len + slope);
  const out = first;
  const moving = panelOf(out, b1.child);
  splitBend(out, moving, c2, b1.m, alpha, !(o.angle > 0), `${id}.q`, `${id}.c`);
  void m;
  void k;
  return out;
}

const unit2 = (v: V2): V2 => {
  const n = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / n, v[1] / n];
};

// ---------- cuts ----------

/** A rigid map of the plane, perhaps with a reflection: q -> A q + c. */
interface Map2 {
  a: [number, number, number, number];
  c: V2;
}

const mapPoint = (f: Map2, q: V2): V2 => [f.a[0] * q[0] + f.a[1] * q[1] + f.c[0], f.a[2] * q[0] + f.a[3] * q[1] + f.c[1]];
const mapDir = (f: Map2, q: V2): V2 => [f.a[0] * q[0] + f.a[1] * q[1], f.a[2] * q[0] + f.a[3] * q[1]];

/** A closed shape of a profile moved into the flat. Throws for a shape that is not lines, arcs and circles. */
function mapShape(p: Profile, f: Map2): Profile {
  const flip = f.a[0] * f.a[3] - f.a[1] * f.a[2] < 0;
  switch (p.type) {
    case "rect": {
      const [x, y] = mapPoint(f, [p.x, p.y]);
      const turn = (((p.rot ?? 0) * Math.PI) / 180);
      const d = mapDir(f, [Math.cos(turn), Math.sin(turn)]);
      const rot = Math.round(deg(d) * 1e9) / 1e9;
      return { type: "rect", x, y, w: p.w, h: p.h, ...(rot ? { rot } : {}), ...(p.cr ? { cr: p.cr } : {}) };
    }
    case "circle": {
      const [x, y] = mapPoint(f, [p.x, p.y]);
      return { type: "circle", x, y, r: p.r };
    }
    case "slot": {
      const [x1, y1] = mapPoint(f, [p.x1, p.y1]);
      const [x2, y2] = mapPoint(f, [p.x2, p.y2]);
      return { type: "slot", x1, y1, x2, y2, r: p.r };
    }
    case "poly": {
      if (p.curves?.some(Boolean)) throw new Error("A cut in a sheet takes lines, arcs and circles. A spline cannot be laid on the flat sheet");
      return { type: "poly", pts: p.pts.map((q) => mapPoint(f, q)), ...(p.bulge ? { bulge: p.bulge.map((v) => (flip ? -v : v)) } : {}), ...(p.fillet ? { fillet: p.fillet } : {}) };
    }
    default:
      throw new Error("A cut in a sheet takes lines, arcs and circles");
  }
}

/**
 * A cut or a hole through the sheet, from the closed shapes of a profile on a panel. The cut is laid on the flat sheet
 * square to the panel; where the shapes reach past the panel, the cut goes on in the flat, across the bend and into the
 * panel beyond it.
 */
export function addCut(m0: SheetModel, sketch: { frame: Frame; profiles: Profile[] }): SheetModel {
  const m = cloneModel(m0);
  const f = sketch.frame;
  const folds = foldsOf(m);
  const shapes = builtShapes(sketch.profiles).shapes.map((b) => b.profile as Profile);
  if (!shapes.length) throw new Error("The profile has no closed shape to cut");
  const tol = 1e-4 * (1 + m.set.t);
  const sample = loopsOf(shapes).flatMap((lp) => lp.slice(0, 1));
  // A cut square to a panel reaches every panel parallel to its plane that lies under it; the plane need not be a face.
  const maps: Map2[] = [];
  let first: Map2 | null = null;
  for (const pn of m.panels) {
    const F = folds.get(pn.id);
    if (!F || Math.abs(Math.abs(dot(f.n, F.n)) - 1) > 1e-6) continue;
    const d = sub(f.o, F.o);
    const map: Map2 = { a: [dot(f.x, F.x), dot(f.y, F.x), dot(f.x, F.y), dot(f.y, F.y)], c: [dot(d, F.x), dot(d, F.y)] };
    const w = dot(d, F.n);
    if (!first && (Math.abs(w) <= tol || Math.abs(w + m.set.t) <= tol)) first = map;
    if (sample.some((q) => inPanel(pn, mapPoint(map, q)))) maps.push(map);
  }
  if (!maps.length && first) maps.push(first);
  if (!maps.length) throw new Error("The profile is not over a flat panel of the sheet. Draw it on a flat face");
  for (const map of maps) m.cuts.push(shapes.map((s) => mapShape(s, map)));
  return m;
}

// ---------- strips ----------

/** A piece of a bend strip for the solid: angles φ0 to φ1 (fractions of the bend angle) over the spans s of the strip. */
export interface Wedge {
  z0: number;
  z1: number;
  spans: [number, number][];
}

/**
 * A region taken across the strip of a bend, as wedges: the strip is cut into slices across the bend, with a break at
 * every corner of the region, and a slice is no wider than `step` (mm of the strip). Slices with the same spans join.
 * A region with straight edges square or parallel to the bend gives exactly its wedges. A region with a slanted or round edge gets
 * a staircase, finer with a smaller step.
 */
export function stripWedges(b: SBend, loops: V2[][], step: number): Wedge[] {
  const l = left2(b.m);
  const zs = new Set<number>([0, b.len]);
  for (const lp of loops) for (const q of lp) {
    const z = dot2(sub2(q, b.p), b.m);
    if (z > 1e-9 && z < b.len - 1e-9) zs.add(Math.round(z * 1e9) / 1e9);
  }
  const sorted = [...zs].sort((x, y) => x - y);
  const cuts: number[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const n = Math.max(1, Math.ceil((sorted[i + 1] - sorted[i]) / step));
    for (let j = 0; j < n; j++) cuts.push(sorted[i] + ((sorted[i + 1] - sorted[i]) * j) / n);
  }
  cuts.push(b.len);
  void l;
  const out: Wedge[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const z = (cuts[i] + cuts[i + 1]) / 2;
    const sp = meet(spans(loops, b.p, b.m, z), [[b.s0, b.s1]]);
    if (!sp.length) continue;
    const last = out[out.length - 1];
    const same = last && Math.abs(last.z1 - cuts[i]) < 1e-9 && last.spans.length === sp.length && last.spans.every((s, j) => Math.abs(s[0] - sp[j][0]) < 1e-6 && Math.abs(s[1] - sp[j][1]) < 1e-6);
    if (same) last.z1 = cuts[i + 1];
    else out.push({ z0: cuts[i], z1: cuts[i + 1], spans: sp });
  }
  return out;
}

/** True if the loops leave no part of the strip's rectangle uncovered (so a mask would change nothing). */
export function coversStrip(b: SBend, shapes: Profile[], clips: Profile[][]): boolean {
  const loops = loopsOf(shapes);
  const zs = [0.02, 0.25, 0.5, 0.75, 0.98].map((f) => f * b.len);
  return zs.every((z) => {
    const sp = without(meet(spans(loops, b.p, b.m, z), [[b.s0, b.s1]]), clips.flatMap((c) => spans(loopsOf(c), b.p, b.m, z)));
    return sp.length === 1 && Math.abs(sp[0][0] - b.s0) < 1e-6 && Math.abs(sp[0][1] - b.s1) < 1e-6;
  }) && loopsOf(shapes).every((lp) => lp.every((q) => !(dot2(sub2(q, b.p), b.m) > 1e-6 && dot2(sub2(q, b.p), b.m) < b.len - 1e-6)));
}

// ---------- the flat pattern ----------

/** A bend line of the flat pattern: the line across the middle of the strip, with the stretch of it that has material. */
export interface BendLine {
  /** The position of the bend in the model. */
  bend: number;
  a: V2;
  b: V2;
  angle: number;
  up: boolean;
  r: number;
}

/** The bend lines of the flat: across the middle of each strip, broken where a cut crosses it. */
export function bendLines(m: SheetModel): BendLine[] {
  const out: BendLine[] = [];
  m.bends.forEach((b, bi) => {
    const z = b.len / 2;
    let sp: [number, number][] = [[b.s0, b.s1]];
    if (b.mask) sp = meet(sp, panelSpans(b.mask, b.p, b.m, z));
    sp = without(sp, m.cuts.flatMap((c) => spans(loopsOf(c), b.p, b.m, z)));
    const l = left2(b.m);
    for (const [x0, x1] of sp) out.push({ bend: bi, a: at2(at2(b.p, b.m, z), l, x0), b: at2(at2(b.p, b.m, z), l, x1), angle: b.angle, up: b.up, r: b.r ?? m.set.r });
  });
  return out;
}

/** A region of the strip as shapes in the flat: its rectangle. */
export function stripRect(b: SBend): Profile {
  return rectAlong(at2(at2(b.p, b.m, b.len / 2), left2(b.m), (b.s0 + b.s1) / 2), b.m, b.len, b.s1 - b.s0);
}
