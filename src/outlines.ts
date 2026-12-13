// Flat outlines from a drawing file (DXF or SVG), as shapes of a profile. Lines, arcs and circles are kept exact;
// ellipses and Bezier curves are fitted with circular arcs to a small tolerance. A DXF SPLINE with its control points
// is kept exact, as a spline segment of a path. Lengths come out in millimeters. Pure module: text in, profile shapes out.

import type { PathPoint, PathSegment, Profile, V2 } from "./model.ts";
import { ellipseCurves } from "./ellipse.ts";
import { domain, evalSpline, mapSpline, splitSpline } from "./spline.ts";
import type { BSpline, SplineData } from "./spline.ts";

/** A piece of an outline: a line or arc from a to b (bulge as in a profile: tan of a quarter of the angle, positive counterclockwise), or a whole circle. */
type Piece = ({ a: V2; b: V2; bulge: number; spline?: SplineData } | { c: V2; r: number }) & { layer?: string };

export interface OutlineImport {
  profiles: Profile[];
  /** How many closed outlines (circles included) and how many open chains the file gave. */
  closed: number;
  open: number;
  /** What the lengths of the file were taken to be ("mm", "in", "px at 96 per inch", ...). */
  units: string;
  /** Kinds of content that were left out, with their counts ("TEXT": 3). */
  skipped: Record<string, number>;
}

/** How far a fitted arc may stand from the curve of the file, in mm. */
const FIT = 0.005;
/** Ends closer than this (mm) are one point. */
const JOIN = 0.01;

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const dist = (a: V2, b: V2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cross = (a: V2, b: V2): number => a[0] * b[1] - a[1] * b[0];

// ---------- arcs ----------

/** The center of the arc from a to b with the given bulge, and its radius. */
function arcCenter(a: V2, b: V2, bulge: number): { c: V2; r: number } {
  const l = dist(a, b) / 2;
  const r = (l * (1 + bulge * bulge)) / (2 * Math.abs(bulge));
  // From the middle of the chord, the center lies to the left for a counterclockwise arc below a half circle.
  const h = (l * (1 - bulge * bulge)) / (2 * bulge);
  const d: V2 = [(b[0] - a[0]) / (2 * l), (b[1] - a[1]) / (2 * l)];
  return { c: [(a[0] + b[0]) / 2 - d[1] * h, (a[1] + b[1]) / 2 + d[0] * h], r };
}

/** An arc about c from angle a0 to a1 (radians, counterclockwise), as pieces of at most a half circle. A full turn is a circle. */
function arcPieces(c: V2, r: number, a0: number, a1: number): Piece[] {
  let sweep = a1 - a0;
  while (sweep <= 1e-12) sweep += 2 * Math.PI;
  if (sweep > 2 * Math.PI - 1e-9) return [{ c, r }];
  const n = sweep > Math.PI + 1e-9 ? 2 : 1;
  const at = (t: number): V2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  return Array.from({ length: n }, (_q, k) => ({ a: at(a0 + (sweep * k) / n), b: at(a0 + (sweep * (k + 1)) / n), bulge: Math.tan(sweep / n / 4) }));
}

/** A segment from a to b with a bulge of any size, as pieces of at most a half circle. */
function bulgePieces(a: V2, b: V2, bulge: number): Piece[] {
  if (Math.abs(bulge) < 1e-9) return [{ a, b, bulge: 0 }];
  if (Math.abs(bulge) <= 1 + 1e-9) return [{ a, b, bulge }];
  const { c, r } = arcCenter(a, b, bulge);
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  const sweep = 4 * Math.atan(Math.abs(bulge));
  // Clockwise arcs are laid out counterclockwise from the far end and turned round.
  if (bulge > 0) return arcPieces(c, r, a0, a0 + sweep);
  const a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  return arcPieces(c, r, a1, a1 + sweep)
    .reverse()
    .map((p) => ("c" in p ? p : { a: p.b, b: p.a, bulge: -p.bulge }));
}

/**
 * Fit a smooth curve f(t), t from t0 to t1, with circular arcs (and lines where the curve is straight). A span is
 * taken as one arc through its two ends and its middle if the curve stays within FIT of that arc; otherwise the
 * span is halved.
 */
function fitCurve(f: (t: number) => V2, t0: number, t1: number, out: Piece[], depth = 0): void {
  const a = f(t0);
  const b = f(t1);
  const m = f((t0 + t1) / 2);
  const chord = dist(a, b);
  const split = () => {
    fitCurve(f, t0, (t0 + t1) / 2, out, depth + 1);
    fitCurve(f, (t0 + t1) / 2, t1, out, depth + 1);
  };
  if (depth >= 14) return void (chord > 1e-9 && out.push({ a, b, bulge: 0 }));
  if (chord < 1e-9) return dist(a, m) < 1e-9 ? undefined : split(); // a closed span is halved first
  const probes = [0.125, 0.25, 0.375, 0.625, 0.75, 0.875].map((u) => f(t0 + (t1 - t0) * u));
  const side = cross(sub(m, a), sub(b, a)) / chord; // signed distance of the middle from the chord (positive: to the right)
  if (Math.abs(side) < FIT / 4) {
    // Straight to within the tolerance, if the rest of the span agrees and runs forward along the chord.
    const along = (p: V2) => ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / (chord * chord);
    const ok = [m, ...probes].every((p) => Math.abs(cross(sub(p, a), sub(b, a))) / chord <= FIT && along(p) > -0.01 && along(p) < 1.01);
    return ok ? void out.push({ a, b, bulge: 0 }) : split();
  }
  // The circle through the two ends and the middle.
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  const ux = ((a[0] ** 2 + a[1] ** 2) * (m[1] - b[1]) + (m[0] ** 2 + m[1] ** 2) * (b[1] - a[1]) + (b[0] ** 2 + b[1] ** 2) * (a[1] - m[1])) / d;
  const uy = ((a[0] ** 2 + a[1] ** 2) * (b[0] - m[0]) + (m[0] ** 2 + m[1] ** 2) * (a[0] - b[0]) + (b[0] ** 2 + b[1] ** 2) * (m[0] - a[0])) / d;
  const c: V2 = [ux, uy];
  const r = dist(c, a);
  const l = chord / 2;
  const deep = Math.sqrt(Math.max(0, r * r - l * l));
  // More than a half circle if the center and the middle of the curve lie on the same side of the chord.
  const major = cross(sub(c, a), sub(b, a)) * side > 0;
  const bulge = (Math.sign(side) * (major ? r + deep : r - deep)) / l;
  if (Math.abs(bulge) > 1 || !probes.every((p) => Math.abs(dist(p, c) - r) <= FIT)) return split();
  out.push({ a, b, bulge });
}

// ---------- pieces to profile shapes ----------

/**
 * Join pieces end to end. A chain that closes on itself, with no branch, becomes an outline (a closed shape of
 * the profile); what is left (open chains, branches) becomes free lines and arcs, one path for each connected set.
 */
export function joinPieces(pieces: Piece[]): { profiles: Profile[]; closed: number; open: number } {
  const profiles: Profile[] = [];
  let closed = 0;
  let open = 0;
  // Points within JOIN of each other are one point: found through a grid of cells of that size.
  const nodes: V2[] = [];
  const cells = new Map<string, number[]>();
  const nodeOf = (p: V2): number => {
    const gx = Math.floor(p[0] / JOIN);
    const gy = Math.floor(p[1] / JOIN);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) for (const k of cells.get(`${gx + dx},${gy + dy}`) ?? []) if (dist(nodes[k], p) <= JOIN) return k;
    const k = nodes.push(p) - 1;
    const key = `${gx},${gy}`;
    const cell = cells.get(key);
    if (cell) cell.push(k);
    else cells.set(key, [k]);
    return k;
  };
  interface Seg {
    a: number;
    b: number;
    bulge: number;
    spline?: SplineData;
  }
  const segs: Seg[] = [];
  const have = new Set<string>();
  for (const p of pieces) {
    if ("c" in p) {
      if (p.r > JOIN) {
        profiles.push({ type: "circle", x: p.c[0], y: p.c[1], r: p.r });
        closed++;
      }
      continue;
    }
    const a = nodeOf(p.a);
    const b = nodeOf(p.b);
    if (a === b) continue; // shorter than the joining distance
    if (p.spline) {
      segs.push({ a, b, bulge: 0, spline: p.spline });
      continue;
    }
    // The same line or arc drawn twice counts once.
    const key = a < b ? `${a},${b},${p.bulge.toFixed(6)}` : `${b},${a},${(-p.bulge).toFixed(6)}`;
    if (have.has(key)) continue;
    have.add(key);
    segs.push({ a, b, bulge: p.bulge });
  }
  const at = new Map<number, number[]>(); // node -> the segments that end there
  segs.forEach((s, k) => {
    for (const n of [s.a, s.b]) {
      const list = at.get(n);
      if (list) list.push(k);
      else at.set(n, [k]);
    }
  });
  // Connected sets of segments.
  const set = segs.map(() => -1);
  let sets = 0;
  segs.forEach((_s, k) => {
    if (set[k] >= 0) return;
    const todo = [k];
    set[k] = sets;
    while (todo.length) {
      const s = segs[todo.pop()!];
      for (const n of [s.a, s.b]) for (const j of at.get(n)!) if (set[j] < 0) todo.push(((set[j] = sets), j));
    }
    sets++;
  });
  for (let g = 0; g < sets; g++) {
    const mine = segs.map((_s, k) => k).filter((k) => set[k] === g);
    const used = new Set<number>(mine.flatMap((k) => [segs[k].a, segs[k].b]));
    const ring = [...used].every((n) => at.get(n)!.length === 2) && mine.length >= 2;
    // A ring with a spline in it stays a path: only a path holds splines.
    if (ring && !mine.some((k) => segs[k].spline)) {
      // Walk round the ring from its first segment.
      const pts: V2[] = [];
      const bulge: number[] = [];
      let seg = mine[0];
      let from = segs[seg].a;
      for (let step = 0; step < mine.length; step++) {
        const s = segs[seg];
        const forward = s.a === from;
        pts.push(nodes[from]);
        bulge.push(forward ? s.bulge : -s.bulge);
        from = forward ? s.b : s.a;
        seg = at.get(from)!.find((k) => k !== seg)!;
      }
      // A ring of two segments needs an arc (two lines between the same two points enclose nothing).
      if (pts.length > 2 || bulge.some((q) => Math.abs(q) > 1e-9)) {
        profiles.push(bulge.some((q) => Math.abs(q) > 1e-9) ? { type: "poly", pts, bulge } : { type: "poly", pts });
        closed++;
        continue;
      }
    }
    // Free lines and arcs: the points take ids in the order they appear.
    const ids = new Map<number, number>();
    const pts: PathPoint[] = [];
    let next = 1;
    const idOf = (n: number): number => {
      let id = ids.get(n);
      if (id === undefined) {
        id = next++;
        ids.set(n, id);
        pts.push({ id, x: nodes[n][0], y: nodes[n][1] });
      }
      return id;
    };
    const out: PathSegment[] = mine.map((k) => {
      const s = segs[k];
      const seg: PathSegment = { id: 0, a: idOf(s.a), b: idOf(s.b) };
      if (s.spline) seg.spline = s.spline;
      else if (Math.abs(s.bulge) > 1e-9) seg.bulge = s.bulge;
      return seg;
    });
    for (const s of out) s.id = next++;
    profiles.push({ type: "path", pts, segs: out, next });
    if (ring) closed++;
    else open++;
  }
  return { profiles, closed, open };
}

// ---------- DXF ----------

/** Millimeters for one drawing unit, by the $INSUNITS code of a DXF file. */
const DXF_UNITS: Record<number, [number, string]> = { 1: [25.4, "in"], 2: [304.8, "ft"], 4: [1, "mm"], 5: [10, "cm"], 6: [1000, "m"], 8: [25.4e-6, "microinches"], 9: [0.0254, "mils"], 10: [914.4, "yd"], 13: [0.001, "microns"], 14: [100, "dm"] };

type Pair = [number, string];
type Mat = [number, number, number, number, number, number]; // x' = a x + c y + e, y' = b x + d y + f
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m: Mat, p: V2): V2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

/** The pieces of one piece after a change of coordinates. A change that keeps circles round moves the ends; any other is fitted again. */
function movePiece(p: Piece, m: Mat, out: Piece[]): void {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const det = m[0] * m[3] - m[1] * m[2];
  const round = Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy) && Math.abs(m[0] * m[2] + m[1] * m[3]) <= 1e-9 * sx * sy;
  if ("c" in p) {
    if (round) return void out.push({ c: apply(m, p.c), r: p.r * sx });
    const f = (t: number): V2 => apply(m, [p.c[0] + p.r * Math.cos(t), p.c[1] + p.r * Math.sin(t)]);
    for (let q = 0; q < 4; q++) fitCurve(f, (q * Math.PI) / 2, ((q + 1) * Math.PI) / 2, out);
    return;
  }
  // An affine change carries a spline exactly: the poles move, the weights and knots stay.
  if (p.spline) return void out.push({ a: apply(m, p.a), b: apply(m, p.b), bulge: 0, spline: mapSpline(p.spline, (q) => apply(m, q)) });
  if (Math.abs(p.bulge) < 1e-9 || round) return void out.push({ a: apply(m, p.a), b: apply(m, p.b), bulge: det < 0 ? -p.bulge : p.bulge });
  const { c, r } = arcCenter(p.a, p.b, p.bulge);
  const a0 = Math.atan2(p.a[1] - c[1], p.a[0] - c[0]);
  const sweep = 4 * Math.atan(p.bulge);
  fitCurve((t) => apply(m, [c[0] + r * Math.cos(a0 + sweep * t), c[1] + r * Math.sin(a0 + sweep * t)]), 0, 1, out);
}

/** A point of a B-spline curve (de Boor), with weights if the curve is rational. */
function splinePoint(degree: number, knots: number[], ctrl: V2[], weights: number[], u: number): V2 {
  const n = ctrl.length - 1;
  let k = degree;
  while (k < n && u >= knots[k + 1]) k++;
  const d: [number, number, number][] = [];
  for (let j = 0; j <= degree; j++) {
    const w = weights[k - degree + j] ?? 1;
    d.push([ctrl[k - degree + j][0] * w, ctrl[k - degree + j][1] * w, w]);
  }
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const span = knots[i + degree - r + 1] - knots[i];
      const t = span > 0 ? (u - knots[i]) / span : 0;
      d[j] = [d[j - 1][0] * (1 - t) + d[j][0] * t, d[j - 1][1] * (1 - t) + d[j][1] * t, d[j - 1][2] * (1 - t) + d[j][2] * t];
    }
  }
  return [d[degree][0] / d[degree][2], d[degree][1] / d[degree][2]];
}

/** The group codes of a DXF file with their values, in order. */
export function dxfPairs(text: string): [number, string][] {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  return pairs;
}

/** What a caller may ask of the DXF reader: the length of one drawing unit in mm (in place of the one the file names), a factor on all lengths, and ellipses kept as exact splines (in place of arcs fitted to them). */
export interface DXFOptions {
  unitMm?: number;
  scale?: number;
  exactEllipses?: boolean;
}

/** The pieces of the outlines of a DXF file, in millimeters: the one DXF reader of the app. */
export function readDXF(text: string, opts: DXFOptions = {}): { pieces: Piece[]; units: string; skipped: Record<string, number> } {
  const pairs: Pair[] = dxfPairs(text);
  const skipped: Record<string, number> = {};
  // The unit of the drawing, from the header.
  let scale = 1;
  let units = "mm (the file names no unit)";
  const iu = pairs.findIndex((p) => p[0] === 9 && p[1] === "$INSUNITS");
  if (iu >= 0 && pairs[iu + 1]) {
    const u = DXF_UNITS[parseInt(pairs[iu + 1][1], 10)];
    if (u) [scale, units] = u;
  }
  if (opts.unitMm !== undefined && opts.unitMm > 0) {
    scale = opts.unitMm;
    units = "the chosen unit";
  }
  if (opts.scale !== undefined && opts.scale > 0) scale *= opts.scale;
  // Entities, each as its list of pairs. A POLYLINE keeps its vertices; a block keeps its entities.
  interface Entity {
    kind: string;
    f: Pair[];
    verts?: Pair[][];
  }
  const section = (name: string): Pair[] => {
    const i = pairs.findIndex((p, k) => p[0] === 2 && p[1] === name && pairs[k - 1]?.[0] === 0 && pairs[k - 1][1] === "SECTION");
    if (i < 0) return [];
    const j = pairs.findIndex((p, k) => k > i && p[0] === 0 && p[1] === "ENDSEC");
    return pairs.slice(i + 1, j < 0 ? undefined : j);
  };
  const entities = (list: Pair[]): Entity[] => {
    const out: Entity[] = [];
    let cur: Entity | null = null;
    let poly: Entity | null = null;
    for (const p of list) {
      if (p[0] === 0) {
        cur = { kind: p[1], f: [] };
        if (p[1] === "VERTEX" && poly) (poly.verts ??= []).push(cur.f);
        else if (p[1] === "SEQEND") poly = null;
        else {
          out.push(cur);
          poly = p[1] === "POLYLINE" ? cur : null;
        }
      } else cur?.f.push(p);
    }
    return out;
  };
  // Blocks by name, for INSERT.
  const blocks = new Map<string, { base: V2; items: Entity[] }>();
  {
    let name = "";
    let base: V2 = [0, 0];
    let items: Entity[] = [];
    for (const e of entities(section("BLOCKS"))) {
      if (e.kind === "BLOCK") {
        name = e.f.find((p) => p[0] === 2)?.[1] ?? "";
        base = [parseFloat(e.f.find((p) => p[0] === 10)?.[1] ?? "0"), parseFloat(e.f.find((p) => p[0] === 20)?.[1] ?? "0")];
        items = [];
      } else if (e.kind === "ENDBLK") blocks.set(name, { base, items });
      else items.push(e);
    }
  }
  const pieces: Piece[] = [];
  const num = (f: Pair[], code: number, or = 0): number => {
    const p = f.find((q) => q[0] === code);
    return p ? parseFloat(p[1]) : or;
  };
  const all = (f: Pair[], code: number): number[] => f.filter((q) => q[0] === code).map((q) => parseFloat(q[1]));
  const rad = Math.PI / 180;
  const emit = (e: Entity, m: Mat, depth: number, inherit?: string): void => {
    const f = e.f;
    // A shape of a block on layer 0 takes the layer of the INSERT.
    const own = f.find((q) => q[0] === 8)?.[1];
    const layer = own === "0" && inherit !== undefined ? inherit : own;
    if (num(f, 67) === 1) return; // paper space
    // An entity drawn on a plane that faces away (extrusion along -z) is mirrored in x.
    const flip = num(f, 230, 1) < 0;
    const mm: Mat = flip ? mul(m, [-1, 0, 0, 1, 0, 0]) : m;
    const local: Piece[] = [];
    switch (e.kind) {
      case "LINE":
        local.push({ a: [num(f, 10), num(f, 20)], b: [num(f, 11), num(f, 21)], bulge: 0 });
        break;
      case "CIRCLE":
        local.push({ c: [num(f, 10), num(f, 20)], r: num(f, 40) });
        break;
      case "ARC":
        local.push(...arcPieces([num(f, 10), num(f, 20)], num(f, 40), num(f, 50) * rad, num(f, 51) * rad));
        break;
      case "LWPOLYLINE":
      case "POLYLINE": {
        const pts: { p: V2; bulge: number }[] = [];
        if (e.kind === "LWPOLYLINE") {
          for (const q of f) {
            if (q[0] === 10) pts.push({ p: [parseFloat(q[1]), 0], bulge: 0 });
            else if (q[0] === 20 && pts.length) pts[pts.length - 1].p[1] = parseFloat(q[1]);
            else if (q[0] === 42 && pts.length) pts[pts.length - 1].bulge = parseFloat(q[1]);
          }
        } else {
          if (num(f, 70) & (16 | 64)) return void (skipped["POLYLINE (mesh)"] = (skipped["POLYLINE (mesh)"] ?? 0) + 1);
          for (const v of e.verts ?? []) pts.push({ p: [num(v, 10), num(v, 20)], bulge: num(v, 42) });
        }
        const loop = (num(f, 70) & 1) === 1;
        for (let k = 0; k + 1 < pts.length || (loop && k < pts.length); k++) {
          const a = pts[k];
          const b = pts[(k + 1) % pts.length];
          if (dist(a.p, b.p) > 1e-12) local.push(...bulgePieces(a.p, b.p, a.bulge));
        }
        break;
      }
      case "ELLIPSE": {
        const c: V2 = [num(f, 10), num(f, 20)];
        const major: V2 = [num(f, 11), num(f, 21)];
        const ratio = num(f, 40, 1);
        const u0 = num(f, 41, 0);
        let u1 = num(f, 42, 2 * Math.PI);
        while (u1 <= u0 + 1e-12) u1 += 2 * Math.PI;
        const at = (u: number): V2 => [c[0] + major[0] * Math.cos(u) - major[1] * ratio * Math.sin(u), c[1] + major[1] * Math.cos(u) + major[0] * ratio * Math.sin(u)];
        if (opts.exactEllipses) {
          const v: V2 = [-major[1] * ratio, major[0] * ratio];
          for (const bs of ellipseCurves(c, major, v, u0, u1 - u0)) local.push({ a: bs.poles[0], b: bs.poles[bs.poles.length - 1], bulge: 0, spline: bs });
          break;
        }
        const n = Math.max(1, Math.ceil((u1 - u0) / (Math.PI / 2) - 1e-9));
        for (let k = 0; k < n; k++) fitCurve(at, u0 + ((u1 - u0) * k) / n, u0 + ((u1 - u0) * (k + 1)) / n, local);
        break;
      }
      case "SPLINE": {
        const degree = num(f, 71, 3);
        const knots = all(f, 40);
        const xs = all(f, 10);
        const ys = all(f, 20);
        const ctrl: V2[] = xs.map((x, k) => [x, ys[k] ?? 0]);
        const weights = all(f, 41);
        const flags = num(f, 70, 0);
        const first = knots[0];
        const last = knots[knots.length - 1];
        const clamped = knots.length > 2 * degree + 1 && knots.slice(0, degree + 1).every((k) => k === first) && knots.slice(-degree - 1).every((k) => k === last);
        if (ctrl.length > degree && knots.length === ctrl.length + degree + 1 && clamped && !(flags & 2) && (weights.length === 0 || weights.length === ctrl.length)) {
          // Kept exact: one spline from the first control point to the last (a closed one is cut in two).
          const ks: number[] = [];
          const ms: number[] = [];
          for (const k of knots) {
            if (ks.length && Math.abs(ks[ks.length - 1] - k) < 1e-12) ms[ms.length - 1]++;
            else {
              ks.push(k);
              ms.push(1);
            }
          }
          const bs: BSpline = { degree, poles: ctrl, knots: ks, mults: ms };
          if (weights.length) bs.weights = weights;
          const a = ctrl[0];
          const b = ctrl[ctrl.length - 1];
          if (dist(a, b) > 1e-9) local.push({ a, b, bulge: 0, spline: bs });
          else {
            const [lo, hi] = domain(bs);
            const mid = (lo + hi) / 2;
            const [s1, s2] = splitSpline(bs, mid);
            const at = evalSpline(bs, mid).p;
            local.push({ a, b: at, bulge: 0, spline: s1 }, { a: at, b, bulge: 0, spline: s2 });
          }
        } else if (ctrl.length > degree && knots.length === ctrl.length + degree + 1) {
          // Each span between two knots is a smooth piece.
          const ends = [...new Set(knots.slice(degree, ctrl.length + 1))].sort((p, q) => p - q);
          const last = ends[ends.length - 1];
          for (let k = 0; k + 1 < ends.length; k++) fitCurve((u) => splinePoint(degree, knots, ctrl, weights, Math.min(u, last - 1e-12 * Math.abs(last || 1))), ends[k], ends[k + 1], local);
        } else {
          // No usable control points: straight lines through the fit points.
          const fx = all(f, 11);
          const fy = all(f, 21);
          if (fx.length >= 3 && Math.hypot(fx[0] - fx[fx.length - 1], fy[0] - fy[fy.length - 1]) > 1e-9) {
            // A curve given by fit points only: a spline through them.
            local.push({ a: [fx[0], fy[0]], b: [fx[fx.length - 1], fy[fx.length - 1]], bulge: 0, spline: { through: fx.slice(1, -1).map((x, k) => [x, fy[k + 1]] as V2) } });
          } else for (let k = 0; k + 1 < fx.length; k++) local.push({ a: [fx[k], fy[k]], b: [fx[k + 1], fy[k + 1]], bulge: 0 });
          if (fx.length < 2) skipped.SPLINE = (skipped.SPLINE ?? 0) + 1;
        }
        break;
      }
      case "INSERT": {
        const block = blocks.get(f.find((q) => q[0] === 2)?.[1] ?? "");
        if (!block || depth > 8) return void (skipped.INSERT = (skipped.INSERT ?? 0) + 1);
        const t = num(f, 50) * rad;
        const sx = num(f, 41, 1);
        const sy = num(f, 42, 1);
        // Place: move the base point of the block to the origin, scale, turn, move to the insertion point.
        const place = mul(mul([1, 0, 0, 1, num(f, 10), num(f, 20)], [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0]), mul([sx, 0, 0, sy, 0, 0], [1, 0, 0, 1, -block.base[0], -block.base[1]]));
        for (const inner of block.items) emit(inner, mul(mm, place), depth + 1, layer);
        return;
      }
      case "POINT":
      case "VIEWPORT":
      case "ATTDEF":
      case "ATTRIB":
        return; // nothing to draw
      default:
        skipped[e.kind] = (skipped[e.kind] ?? 0) + 1;
        return;
    }
    const from = pieces.length;
    for (const p of local) movePiece(p, mm, pieces);
    if (layer !== undefined) for (let k = from; k < pieces.length; k++) pieces[k].layer = layer;
  };
  for (const e of entities(section("ENTITIES"))) emit(e, [scale, 0, 0, scale, 0, 0], 0);
  return { pieces, units, skipped };
}

// ---------- SVG ----------

/** Millimeters for one unit of an SVG length. */
const SVG_UNITS: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, "": 25.4 / 96 };
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

function svgLength(text: string | undefined): { mm: number; unit: string } | null {
  const m = text?.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([a-z%]*)$/i);
  if (!m || !(m[2].toLowerCase() in SVG_UNITS)) return null;
  return { mm: parseFloat(m[1]) * SVG_UNITS[m[2].toLowerCase()], unit: m[2].toLowerCase() };
}

function svgTransform(text: string | undefined): Mat {
  let m: Mat = IDENT;
  for (const [, name, args] of (text ?? "").matchAll(/([a-zA-Z]+)\s*\(([^)]*)\)/g)) {
    const v = (args.match(NUMBER) ?? []).map(Number);
    const rad = Math.PI / 180;
    let t: Mat = IDENT;
    if (name === "matrix" && v.length === 6) t = v as Mat;
    else if (name === "translate") t = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
    else if (name === "scale") t = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
    else if (name === "rotate") {
      const c = Math.cos((v[0] ?? 0) * rad);
      const s = Math.sin((v[0] ?? 0) * rad);
      t = mul(mul([1, 0, 0, 1, v[1] ?? 0, v[2] ?? 0], [c, s, -s, c, 0, 0]), [1, 0, 0, 1, -(v[1] ?? 0), -(v[2] ?? 0)]);
    } else if (name === "skewX") t = [1, 0, Math.tan((v[0] ?? 0) * rad), 1, 0, 0];
    else if (name === "skewY") t = [1, Math.tan((v[0] ?? 0) * rad), 0, 1, 0, 0];
    m = mul(m, t);
  }
  return m;
}

/** The pieces of the `d` text of an SVG path, in the coordinates of the path. Curves are given as functions, to be fitted after the change to millimeters. */
type Curve = { line: [V2, V2] } | { f: (t: number) => V2; parts: number };

function svgPath(d: string): Curve[] {
  const out: Curve[] = [];
  let i = 0;
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++;
  };
  const number = (): number => {
    skip();
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(d);
    if (!m || m.index !== i) throw new Error("not a number");
    i = NUMBER.lastIndex;
    return parseFloat(m[0]);
  };
  const flag = (): number => {
    skip();
    const c = d[i++];
    if (c !== "0" && c !== "1") throw new Error("not a flag");
    return +c;
  };
  const more = (): boolean => {
    skip();
    return i < d.length && /[-+.\d]/.test(d[i]);
  };
  let cur: V2 = [0, 0];
  let start: V2 = [0, 0];
  let lastCtrl: V2 | null = null; // the last control point of the curve before, for the smooth forms
  let lastKind = "";
  const lineTo = (p: V2) => {
    if (dist(cur, p) > 0) out.push({ line: [cur, p] });
    cur = p;
  };
  try {
    while (i < d.length) {
      skip();
      if (i >= d.length) break;
      const cmd = d[i++];
      const rel = cmd === cmd.toLowerCase();
      const pt = (): V2 => {
        const x = number();
        const y = number();
        return rel ? [cur[0] + x, cur[1] + y] : [x, y];
      };
      const kind = cmd.toUpperCase();
      if (kind === "Z") {
        lineTo(start);
        lastKind = "Z";
        continue;
      }
      if (!"MLHVCSQTA".includes(kind)) throw new Error("unknown command");
      let first = true;
      do {
        if (kind === "M") {
          if (first) {
            cur = pt();
            start = cur;
          } else lineTo(pt()); // more pairs after a move are lines
        } else if (kind === "L") lineTo(pt());
        else if (kind === "H") {
          const x = number();
          lineTo([rel ? cur[0] + x : x, cur[1]]);
        } else if (kind === "V") {
          const y = number();
          lineTo([cur[0], rel ? cur[1] + y : y]);
        } else if (kind === "C" || kind === "S") {
          const p0 = cur;
          const p1: V2 = kind === "C" ? pt() : lastCtrl && "CS".includes(lastKind) ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur;
          const p2 = pt();
          const p3 = pt();
          out.push({ f: (t) => { const u = 1 - t; return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]; }, parts: 2 });
          lastCtrl = p2;
          cur = p3;
        } else if (kind === "Q" || kind === "T") {
          const p0 = cur;
          const p1: V2 = kind === "Q" ? pt() : lastCtrl && "QT".includes(lastKind) ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur;
          const p2 = pt();
          out.push({ f: (t) => { const u = 1 - t; return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]; }, parts: 1 });
          lastCtrl = p1;
          cur = p2;
        } else if (kind === "A") {
          let rx = Math.abs(number());
          let ry = Math.abs(number());
          const phi = (number() * Math.PI) / 180;
          const large = flag();
          const sweep = flag();
          const p0 = cur;
          const p1 = pt();
          cur = p1;
          if (rx < 1e-12 || ry < 1e-12) {
            if (dist(p0, p1) > 0) out.push({ line: [p0, p1] });
          } else if (dist(p0, p1) > 0) {
            // From the two ends to the center (the construction of the SVG standard).
            const cp = Math.cos(phi);
            const sp = Math.sin(phi);
            const dx = (p0[0] - p1[0]) / 2;
            const dy = (p0[1] - p1[1]) / 2;
            const x1 = cp * dx + sp * dy;
            const y1 = -sp * dx + cp * dy;
            const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
            if (lam > 1) {
              rx *= Math.sqrt(lam);
              ry *= Math.sqrt(lam);
            }
            const q = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1))) * (large === sweep ? -1 : 1);
            const cxp = (q * rx * y1) / ry;
            const cyp = (-q * ry * x1) / rx;
            const cx = cp * cxp - sp * cyp + (p0[0] + p1[0]) / 2;
            const cy = sp * cxp + cp * cyp + (p0[1] + p1[1]) / 2;
            const t0 = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
            let dt = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx) - t0;
            if (sweep && dt < 0) dt += 2 * Math.PI;
            if (!sweep && dt > 0) dt -= 2 * Math.PI;
            const rx0 = rx;
            const ry0 = ry;
            out.push({ f: (t) => { const a = t0 + dt * t; return [cx + rx0 * Math.cos(a) * cp - ry0 * Math.sin(a) * sp, cy + rx0 * Math.cos(a) * sp + ry0 * Math.sin(a) * cp]; }, parts: Math.max(1, Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9)) });
          }
        }
        if (!"CSQT".includes(kind)) lastCtrl = null;
        lastKind = kind;
        first = false;
      } while (more());
    }
  } catch {
    // A path that cannot be read to its end keeps what was read.
  }
  return out;
}

export function readSVG(text: string): { pieces: Piece[]; units: string; skipped: Record<string, number> } {
  const skipped: Record<string, number> = {};
  const clean = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");
  const attrs = (raw: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const m of raw.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = m[2] ?? m[3] ?? "";
    return out;
  };
  // Curves in the coordinates of the file, each with the change of coordinates of its element.
  const found: { curve: Curve | { c: V2; r: number }; m: Mat }[] = [];
  let page: { w: number; h: number; unit: string; box: [number, number, number, number] | null } | null = null;
  const stack: { m: Mat; hidden: boolean }[] = [{ m: IDENT, hidden: false }];
  const HIDE = new Set(["defs", "clippath", "mask", "pattern", "symbol", "marker", "metadata", "title", "desc", "style", "script", "text", "foreignobject", "lineargradient", "radialgradient", "filter"]);
  for (const tag of clean.matchAll(/<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g)) {
    const name = tag[2].toLowerCase().replace(/^svg:/, "");
    if (tag[1]) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a = attrs(tag[3]);
    const top = stack[stack.length - 1];
    const hidden = top.hidden || HIDE.has(name) || a.display === "none" || /display\s*:\s*none/.test(a.style ?? "");
    const m = mul(top.m, svgTransform(a.transform));
    if (name === "svg" && !page) {
      const box = (a.viewBox?.match(NUMBER) ?? []).map(Number);
      const w = svgLength(a.width);
      const h = svgLength(a.height);
      page = { w: w?.mm ?? NaN, h: h?.mm ?? NaN, unit: w && w.unit !== "" && w.unit !== "px" ? w.unit : "", box: box.length === 4 ? (box as [number, number, number, number]) : null };
    }
    if (!hidden) {
      const n = (key: string): number => parseFloat(a[key] ?? "0") || 0;
      const add = (curves: Curve[]) => found.push(...curves.map((curve) => ({ curve, m })));
      if (name === "path") add(svgPath(a.d ?? ""));
      else if (name === "line") add([{ line: [[n("x1"), n("y1")], [n("x2"), n("y2")]] }]);
      else if (name === "polyline" || name === "polygon") {
        const v = (a.points?.match(NUMBER) ?? []).map(Number);
        const pts: V2[] = [];
        for (let k = 0; k + 1 < v.length; k += 2) pts.push([v[k], v[k + 1]]);
        if (name === "polygon" && pts.length > 2) pts.push(pts[0]);
        add(pts.slice(1).map((p, k) => ({ line: [pts[k], p] as [V2, V2] })));
      } else if (name === "rect") {
        const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")];
        let rx = a.rx !== undefined ? n("rx") : a.ry !== undefined ? n("ry") : 0;
        let ry = a.ry !== undefined ? n("ry") : rx;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        if (w > 0 && h > 0) add(svgPath(rx > 0 && ry > 0 ? `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z` : `M${x} ${y}H${x + w}V${y + h}H${x}Z`));
      } else if (name === "circle") {
        if (n("r") > 0) found.push({ curve: { c: [n("cx"), n("cy")], r: n("r") }, m });
      } else if (name === "ellipse") {
        const [cx, cy, rx, ry] = [n("cx"), n("cy"), n("rx"), n("ry")];
        if (rx > 0 && ry > 0) add([{ f: (t) => [cx + rx * Math.cos(2 * Math.PI * t), cy + ry * Math.sin(2 * Math.PI * t)], parts: 4 }]);
      } else if (name === "use" || name === "image") skipped[name] = (skipped[name] ?? 0) + 1;
    } else if (name === "text" && !top.hidden) skipped.text = (skipped.text ?? 0) + 1;
    if (!tag[4]) stack.push({ m, hidden });
  }
  // From the units of the file to millimeters, with y turned upward (an SVG page has y downward).
  const px = SVG_UNITS.px;
  let sx = px;
  let sy = px;
  let ox = 0;
  let oy = 0;
  let units = "px at 96 per inch";
  if (page?.box && page.box[2] > 0 && page.box[3] > 0) {
    [ox, oy] = page.box;
    if (isFinite(page.w)) {
      sx = page.w / page.box[2];
      sy = isFinite(page.h) ? page.h / page.box[3] : sx;
      if (page.unit) units = page.unit;
    }
  } else if (page?.unit) units = page.unit; // lengths with a unit and no view box: one user unit is still one px
  const height = page?.box ? page.box[3] * sy : isFinite(page?.h ?? NaN) ? page!.h : NaN;
  const toMm = (flipAt: number): Mat => [sx, 0, 0, -sy, -ox * sx, oy * sy + flipAt];
  const pieces: Piece[] = [];
  const build = (flipAt: number): void => {
    pieces.length = 0;
    for (const { curve, m } of found) {
      const mm = mul(toMm(flipAt), m);
      if ("c" in curve) movePiece(curve, mm, pieces);
      else if ("line" in curve) {
        const a = apply(mm, curve.line[0]);
        const b = apply(mm, curve.line[1]);
        if (dist(a, b) > 1e-9) pieces.push({ a, b, bulge: 0 });
      } else for (let k = 0; k < curve.parts; k++) fitCurve((t) => apply(mm, curve.f(t)), k / curve.parts, (k + 1) / curve.parts, pieces);
    }
  };
  if (isFinite(height)) build(height);
  else {
    // No page height: the drawing is turned over about its own lowest point.
    build(0);
    let low = Infinity;
    for (const p of pieces) low = Math.min(low, ...("c" in p ? [p.c[1] - p.r] : [p.a[1], p.b[1]]));
    if (isFinite(low) && low !== 0) build(-low);
  }
  return { pieces, units, skipped };
}

// ---------- the import ----------

/** True if a file is a drawing this module reads, by its name or by how its text begins. */
export function outlineKind(name: string, text: string): "dxf" | "svg" | null {
  if (/\.dxf$/i.test(name)) return "dxf";
  if (/\.svg$/i.test(name)) return "svg";
  const head = text.slice(0, 2000);
  if (/<svg[\s>]/i.test(head)) return "svg";
  if (/^\s*0\s*\r?\n\s*SECTION\s*\r?\n/.test(head)) return "dxf";
  return null;
}

/**
 * The outlines of a DXF file, joined within each layer (shapes on different layers are never joined), each shape
 * tagged with the name of its layer in `layer`. The pieces of an entity with no layer go to layer "0".
 */
export function importDXFLayers(text: string): OutlineImport & { layers: string[] } {
  const { pieces, units, skipped } = readDXF(text);
  const names: string[] = [];
  for (const p of pieces) if (!names.includes(p.layer ?? "0")) names.push(p.layer ?? "0");
  const profiles: Profile[] = [];
  let closed = 0;
  let open = 0;
  for (const name of names) {
    const r = joinPieces(pieces.filter((p) => (p.layer ?? "0") === name));
    for (const q of r.profiles) profiles.push({ ...q, layer: name });
    closed += r.closed;
    open += r.open;
  }
  return { profiles, closed, open, units, skipped, layers: names };
}

/** The outlines of a DXF or SVG file as the shapes of one profile, in millimeters. */
export function importOutlines(kind: "dxf" | "svg", text: string, opts: DXFOptions = {}): OutlineImport {
  const { pieces, units, skipped } = kind === "dxf" ? readDXF(text, opts) : readSVG(text);
  return { ...joinPieces(pieces), units, skipped };
}
