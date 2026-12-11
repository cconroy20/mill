// Sheet metal: a bent sheet made from an open chain of lines, and the flat pattern of the finished part.
//
// The chain is one face of the sheet, side A. The thickness lies to the left of the chain (to the right with `flip`),
// and the sheet is extruded along the normal of the profile plane. Each corner of the chain becomes a bend: the inner
// face of the bend has the bend radius and the outer face the bend radius plus the thickness, about one center.
//
// The flat pattern unrolls each bend about the surface that keeps its length, at a fraction K of the thickness from
// the inner face (the K-factor), so a bend of angle θ takes θ (r + K t) of the length of the flat sheet. The pattern
// is read from the finished solid: the faces of side A are laid flat, the walls by a turn and a shift and the bends
// by unrolling, so the holes and cuts made after the bends are in the pattern too.
import { K } from "./kernel/index.ts";
import { edgePrim, primSegments } from "./dxf.ts";
import type { Prim, SheetPrim } from "./dxf.ts";
import type { Frame, V2, V3 } from "./model.ts";
import { add, dot, scale, sub, toWorld, unit } from "./model.ts";

/** A straight wall of the sheet: where side A starts, the direction along the chain, the length, and where it starts in the flat. */
export interface SheetWall {
  s: V2;
  u: V2;
  len: number;
  x: number;
}

/**
 * A bend: its center, the point where side A enters the bend, the angle (radians), the way the chain turns (+1 to the
 * left), the radius of side A, where the bend starts in the flat and how much length the bend takes there, and whether
 * the bend rises toward side A (up, seen from side A).
 */
export interface SheetBend {
  c: V2;
  a: V2;
  angle: number;
  turn: 1 | -1;
  rA: number;
  x: number;
  len: number;
  up: boolean;
}

/** The cross-section of a bent sheet: a closed outline of lines and arcs in the profile plane, with its walls and bends. */
export interface SheetSection {
  outline: { type: "poly"; pts: V2[]; bulge: number[] };
  walls: SheetWall[];
  bends: SheetBend[];
  /** Length of the flat sheet along the chain. */
  length: number;
}

const cross2 = (a: V2, b: V2): number => a[0] * b[1] - a[1] * b[0];
const dot2 = (a: V2, b: V2): number => a[0] * b[0] + a[1] * b[1];
const left = (v: V2): V2 => [-v[1], v[0]];
const step = (p: V2, v: V2, m: number): V2 => [p[0] + v[0] * m, p[1] + v[1] * m];
const mm = (v: number): string => String(Math.round(v * 100) / 100);

/**
 * The cross-section of a sheet of thickness t bent along the chain of points, with inner bend radius r and K-factor kf.
 * Returns a message when the chain cannot be bent.
 */
export function sheetSection(chain: V2[], t: number, r: number, kf: number, flip: boolean): SheetSection | string {
  if (!(t > 0)) return "Thickness must be positive";
  if (!(r >= 0)) return "The bend radius cannot be negative";
  if (!(kf >= 0 && kf <= 1)) return "The K-factor must lie between 0 and 1";
  // Repeated points and corners that do not turn are dropped.
  const pts: V2[] = [];
  for (const p of chain) {
    const q = pts[pts.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9) pts.push(p);
  }
  for (let i = pts.length - 2; i >= 1; i--) {
    const d0: V2 = [pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]];
    const d1: V2 = [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]];
    if (Math.abs(cross2(d0, d1)) <= 1e-9 * Math.hypot(...d0) * Math.hypot(...d1) && dot2(d0, d1) > 0) pts.splice(i, 1);
  }
  if (pts.length < 2) return "The profile has no length";
  const s = flip ? -1 : 1;
  const n = pts.length - 1;
  const d: V2[] = [];
  const len: number[] = [];
  for (let k = 0; k < n; k++) {
    const l = Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
    d.push([(pts[k + 1][0] - pts[k][0]) / l, (pts[k + 1][1] - pts[k][1]) / l]);
    len.push(l);
  }
  // The bends, and the length of each line the bend at either end of the line takes.
  const T = new Array<number>(n + 1).fill(0);
  const corners: { theta: number; turn: 1 | -1; rA: number; c: V2; a1: V2; a2: V2; up: boolean }[] = [];
  for (let j = 1; j < n; j++) {
    const phi = Math.atan2(cross2(d[j - 1], d[j]), dot2(d[j - 1], d[j]));
    const theta = Math.abs(phi);
    if (theta > Math.PI - 1e-6) return `The profile turns back on itself at corner ${j}. A bend must be less than 180°`;
    const turn: 1 | -1 = phi > 0 ? 1 : -1;
    // Side A is the inside of the bend when the sheet lies away from the center of the bend.
    const up = s * turn < 0;
    const rA = up ? r : r + t;
    T[j] = rA * Math.tan(theta / 2);
    const a1 = step(pts[j], d[j - 1], -T[j]);
    const a2 = step(pts[j], d[j], T[j]);
    corners.push({ theta, turn, rA, c: step(a1, left(d[j - 1]), turn * rA), a1, a2, up });
  }
  const walls: SheetWall[] = [];
  const bends: SheetBend[] = [];
  let x = 0;
  for (let k = 0; k < n; k++) {
    const straight = len[k] - T[k] - T[k + 1];
    if (straight < 1e-6) return `Line ${k + 1} of the profile is ${mm(len[k])} mm long. The bends at its ends need more than ${mm(T[k] + T[k + 1])} mm`;
    walls.push({ s: step(pts[k], d[k], T[k]), u: d[k], len: straight, x });
    x += straight;
    if (k < n - 1) {
      const c = corners[k];
      const bl = c.theta * (r + kf * t);
      bends.push({ c: c.c, a: c.a1, angle: c.theta, turn: c.turn, rA: c.rA, x, len: bl, up: c.up });
      x += bl;
    }
  }
  // The outline: side A from the start of the chain to the end, across the end, side B back, and across the start.
  const off = (p: V2, k: number): V2 => step(p, left(d[k]), s * t);
  const out: V2[] = [pts[0]];
  const bulge: number[] = [0];
  corners.forEach((c) => {
    out.push(c.a1, c.a2);
    bulge.push(c.turn * Math.tan(c.theta / 4), 0);
  });
  out.push(pts[n], off(pts[n], n - 1));
  bulge.push(0, 0);
  for (let j = corners.length - 1; j >= 0; j--) {
    const c = corners[j];
    out.push(off(c.a2, j + 1), off(c.a1, j));
    bulge.push(-c.turn * Math.tan(c.theta / 4), 0);
  }
  out.push(off(pts[0], 0));
  bulge.push(0);
  return { outline: { type: "poly", pts: out, bulge }, walls, bends, length: x };
}

/** What the engine keeps of a sheet metal feature for its flat pattern, in the coordinates of the part. */
export interface SheetInfo {
  /** The profile plane. */
  frame: Frame;
  /** +1: the thickness lies to the left of the chain (for a flat plate, along the normal of the plane). */
  s: 1 | -1;
  t: number;
  r: number;
  /** The bent sheet; null for a flat plate. */
  section: SheetSection | null;
}

/** The flat pattern: outline, bend lines and bend notes, with the lower left corner of the sheet at the origin. */
export interface FlatPattern {
  prims: SheetPrim[];
  w: number;
  h: number;
  bends: { angle: number; up: boolean; r: number }[];
  /** Where each bend is numbered in a drawing: the bend number (from 1, as in `bends`) and a point at the middle of its line. */
  labels?: { n: number; at: V2 }[];
  /** The thickness of the sheet (mm). */
  thickness?: number;
}

const tuple = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

export function shiftPrim(p: SheetPrim, dx: number, dy: number): SheetPrim {
  const m = (q: V2): V2 => [q[0] + dx, q[1] + dy];
  switch (p.t) {
    case "line":
      return { ...p, a: m(p.a), b: m(p.b) };
    case "circle":
    case "arc":
      return { ...p, c: m(p.c) };
    case "poly":
      return { ...p, pts: p.pts.map(m) };
    case "text":
      return { ...p, p: m(p.p) };
    case "tri":
      return { ...p, pts: p.pts.map(m) as [V2, V2, V2] };
  }
}

/** Lines that continue one another end to end, joined into one: a wall and a bend side by side make one straight side. */
export function joinLines(prims: SheetPrim[]): SheetPrim[] {
  type L = Extract<SheetPrim, { t: "line" }>;
  const lines = prims.filter((p): p is L => p.t === "line").map((p) => ({ ...p }));
  const rest = prims.filter((p) => p.t !== "line");
  const same = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  // Two lines are joined only where nothing else ends: a corner of three pieces stays as drawn.
  const ends = (q: V2) => prims.reduce((n, p) => n + primSegments(p as Prim).filter(([a, b], k, all) => (k === 0 && same(a, q)) || (k === all.length - 1 && same(b, q))).length, 0);
  for (let joined = true; joined; ) {
    joined = false;
    for (let i = 0; i < lines.length && !joined; i++) {
      for (let j = i + 1; j < lines.length && !joined; j++) {
        const p = lines[i];
        const q = lines[j];
        const u: V2 = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
        const v: V2 = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
        if (Math.abs(cross2(u, v)) > 1e-9 * Math.hypot(...u) * Math.hypot(...v)) continue;
        const pairs: [V2, V2, V2][] = [[p.a, q.a, p.b], [p.a, q.b, p.b], [p.b, q.a, p.a], [p.b, q.b, p.a]];
        for (const [x, y, far] of pairs) {
          if (!same(x, y) || ends(x) !== 2) continue;
          const other = same(y, q.a) ? q.b : q.a;
          lines[i] = { ...p, a: far, b: other };
          lines.splice(j, 1);
          joined = true;
          break;
        }
      }
    }
  }
  return [...lines, ...rest];
}

/** The flat pattern of the sheet from the finished solid. */
export function flatPattern(body: any, info: SheetInfo): FlatPattern {
  if (!body) throw new Error("There is no solid");
  const { frame, s, t } = info;
  const sec = info.section;
  const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
  const tol = 1e-6 * (1 + Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]));
  const dir3 = (v: V2): V3 => add(scale(frame.x, v[0]), scale(frame.y, v[1]));
  const inPlane = (p: V3): V2 => [dot(sub(p, frame.o), frame.x), dot(sub(p, frame.o), frame.y)];
  const across = (p: V3): number => s * dot(sub(p, frame.o), frame.n);
  // Each wall laid flat: a frame for edgePrim whose x runs along the flat sheet and whose y runs across it.
  const wallFrames = (sec?.walls ?? []).map((w) => {
    const start = toWorld(frame, w.s);
    const u = dir3(w.u);
    const outward = dir3([s * w.u[1], -s * w.u[0]]);
    return { w, start, u, outward, flat: { o: sub(start, scale(u, w.x)), x: u, y: scale(frame.n, s), n: outward } as Frame };
  });
  const pieces: { hash: number; prim: Prim; bend?: number }[] = [];
  for (const face of body.faces as any[]) {
    const type = face.geomType as string;
    if (type === "PLANE") {
      const c = tuple(face.center);
      const nrm = unit(tuple(face.normalAt()));
      let flat: Frame | null = null;
      if (!sec) {
        // A flat plate is seen from the side its normal points to, as the profile was drawn.
        if (dot(nrm, frame.n) > 1 - 1e-6 && Math.abs(dot(sub(c, frame.o), frame.n) - (s > 0 ? t : 0)) < tol) flat = frame;
      } else {
        const hit = wallFrames.find((wf) => {
          if (dot(nrm, wf.outward) < 1 - 1e-6 || Math.abs(dot(sub(c, wf.start), wf.outward)) > tol) return false;
          const along = dot(sub(c, wf.start), wf.u);
          return along > -tol && along < wf.w.len + tol;
        });
        if (hit) flat = hit.flat;
      }
      if (!flat) continue;
      for (const e of face.edges as any[]) pieces.push({ hash: e.hashCode, prim: edgePrim(e, flat) });
    } else if (type === "CYLINDRE" && sec) {
      const ax = K.cylinderAxis(face);
      if (!ax || Math.abs(Math.abs(dot(unit(ax.d), frame.n)) - 1) > 1e-6) continue;
      const c2 = inPlane(ax.p);
      const j = sec.bends.findIndex((b) => Math.abs(ax.r - b.rA) < tol && Math.hypot(c2[0] - b.c[0], c2[1] - b.c[1]) < tol);
      if (j < 0) continue;
      const b = sec.bends[j];
      const v0: V2 = [b.a[0] - b.c[0], b.a[1] - b.c[1]];
      const unroll = (p: V3): V2 => {
        const q = inPlane(p);
        const v: V2 = [q[0] - b.c[0], q[1] - b.c[1]];
        const alpha = Math.max(0, Math.min(b.angle, b.turn * Math.atan2(cross2(v0, v), dot2(v0, v))));
        return [b.x + (alpha / b.angle) * b.len, across(p)];
      };
      for (const e of face.edges as any[]) {
        const steps = e.geomType === "LINE" ? 1 : 24;
        const pts: V2[] = [];
        for (let i = 0; i <= steps; i++) pts.push(unroll(tuple(e.pointAt(i / steps))));
        const a = pts[0];
        const z = pts[pts.length - 1];
        const chord = Math.hypot(z[0] - a[0], z[1] - a[1]);
        const bow = Math.max(...pts.map((q) => Math.abs(cross2([z[0] - a[0], z[1] - a[1]], [q[0] - a[0], q[1] - a[1]])) / (chord || 1)));
        pieces.push({ hash: e.hashCode, bend: j, prim: chord > 1e-9 && bow < 1e-6 ? { t: "line", a, b: z } : { t: "poly", pts, closed: false } });
      }
    }
  }
  // An edge that two of the faces share is where a wall meets a bend: inside the sheet, not part of the outline.
  const count = new Map<number, number>();
  for (const p of pieces) count.set(p.hash, (count.get(p.hash) ?? 0) + 1);
  const outline = joinLines(pieces.filter((p) => count.get(p.hash) === 1).map((p) => ({ ...p.prim, layer: "OUTLINE" })));
  if (!outline.length) throw new Error("The flat pattern found no face of the sheet. A feature after the sheet may have moved the part");
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of outline) {
    for (const [a, b] of primSegments(p as Prim)) {
      x0 = Math.min(x0, a[0], b[0]);
      x1 = Math.max(x1, a[0], b[0]);
      y0 = Math.min(y0, a[1], b[1]);
      y1 = Math.max(y1, a[1], b[1]);
    }
  }
  const marks: SheetPrim[] = [];
  const bends: FlatPattern["bends"] = [];
  (sec?.bends ?? []).forEach((b, j) => {
    // The bend line runs across the middle of the bend, over the stretch of the bend that is left.
    const ys = pieces.filter((p) => p.bend === j).flatMap((p) => primSegments(p.prim).flat().map((q) => q[1]));
    if (!ys.length) return;
    const x = b.x + b.len / 2;
    const lo = Math.min(...ys);
    const hi = Math.max(...ys);
    const deg = Math.round(((b.angle * 180) / Math.PI) * 10) / 10;
    const r = b.up ? b.rA : b.rA - t;
    bends.push({ angle: deg, up: b.up, r });
    marks.push({ t: "line", a: [x, lo], b: [x, hi], layer: "BEND" });
    // The note runs along the bend line, at most 2.5 mm high and short enough to stay within the line.
    const th = Math.max(0.5, Math.min(2.5, 0.07 * (hi - lo)));
    marks.push({ t: "text", p: [x - 0.4 * th, (lo + hi) / 2], h: th, s: `${b.up ? "UP" : "DOWN"} ${deg}° R${mm(r)}`, rot: 90, align: "c", layer: "NOTES" });
  });
  return { prims: [...outline, ...marks].map((p) => shiftPrim(p, -x0, -y0)), w: x1 - x0, h: y1 - y0, bends };
}
