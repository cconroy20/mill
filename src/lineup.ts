// Holes that line up between the parts of an assembly. From the round faces of a built part and the triangles of
// the mesh come the center lines of the part: holes (a round face whose outward normals point toward the center
// line) and pins, shafts and screws (normals pointing away). Each line has the stretch the faces cover and the
// diameters of the bores on the line. A round face that goes less than three quarters of the way round (a rounded
// corner, the end of a slot) is not a hole and is left out. The lines of each placement are carried into the
// assembly, and each line of one set of placements is paired with the nearest parallel line of another set. Pure
// module: no DOM, no kernel.
import { rotate } from "./assembly.ts";
import type { Quat } from "./assembly.ts";
import type { V3 } from "./model.ts";

/** What this module needs from a face of a built part (engine.ts FaceMeta has both). */
export interface RoundFace {
  id: number;
  axis?: { p: V3; d: V3; r: number };
}

/** What this module needs from the mesh of a built part (engine.ts MeshData). */
export interface MeshLike {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  indices: ArrayLike<number>;
  faceGroups: { start: number; count: number; faceId: number }[];
}

/** A center line of a part: a hole or a pin, covering the stretch [t0, t1] along the unit vector `d` from `p`. */
export interface RoundLine {
  kind: "hole" | "pin";
  p: V3;
  d: V3;
  t0: number;
  t1: number;
  /** Diameter of the narrowest bore on the line, and of the widest (a counterbore, the head of a screw). */
  dia: number;
  wide: number;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => scale(a, 1 / (Math.hypot(...a) || 1));
/** The part of `w` across the unit vector `d`. */
const across = (w: V3, d: V3): V3 => sub(w, scale(d, dot(w, d)));

/** Two unit vectors at right angles to `d` and to each other. */
function basis(d: V3): [V3, V3] {
  const e1 = unit(across(Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], d));
  return [e1, cross(d, e1)];
}

/** Angle bins around a center line, 5 degrees each. */
const BINS = 72;
/** A bore that covers less of the circle than this is not a hole (a rounded corner covers a quarter). */
const MIN_COVER = 0.75;

/** Marks the bins whose middles lie on the arc covered by a triangle with corners at angles `a` (radians). */
function markArc(bins: Uint8Array, a: number[]): void {
  const s = [...a].sort((x, y) => x - y);
  // The largest gap between the corners, going round, is the part of the circle the triangle does not cover.
  const gaps = [s[1] - s[0], s[2] - s[1], s[0] + 2 * Math.PI - s[2]];
  const g = gaps.indexOf(Math.max(...gaps));
  const from = s[(g + 1) % 3];
  const length = 2 * Math.PI - gaps[g];
  const w = (2 * Math.PI) / BINS;
  const k0 = Math.ceil((from + Math.PI) / w - 0.5 - 1e-9);
  const k1 = Math.floor((from + length + Math.PI) / w - 0.5 + 1e-9);
  for (let k = k0; k <= k1; k++) bins[((k % BINS) + BINS) % BINS] = 1;
}

/**
 * The holes and pins of a part, in the coordinates of the part: one entry per center line and kind (a tube has a
 * hole and a pin on one line). Needs the mesh: without one the part has no lines.
 */
export function roundLines(faces: RoundFace[], mesh: MeshLike | null): RoundLine[] {
  if (!mesh) return [];
  const groups = new Map<number, { start: number; count: number }[]>();
  for (const g of mesh.faceGroups) {
    const list = groups.get(g.faceId);
    if (list) list.push(g);
    else groups.set(g.faceId, [g]);
  }
  const P = mesh.positions;
  const N = mesh.normals;
  const I = mesh.indices;
  const at = (v: number): V3 => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  interface Bore { r: number; t0: number; t1: number; bins: Uint8Array }
  interface Line { kind: "hole" | "pin"; p: V3; d: V3; e1: V3; e2: V3; tol: number; bores: Bore[] }
  const lines: Line[] = [];
  for (const f of faces) {
    const gs = f.axis ? groups.get(f.id) : undefined;
    if (!gs || !f.axis) continue;
    const { p, r } = f.axis;
    const d = unit(f.axis.d);
    // Hole or pin: the outward normals point toward the center line, or away from the line.
    let lean = 0;
    let n = 0;
    for (const g of gs)
      for (let i = g.start; i < g.start + g.count; i++) {
        const v = I[i];
        const out = across(sub(at(v), p), d);
        const len = Math.hypot(...out);
        if (len < 1e-9) continue;
        lean += (N[3 * v] * out[0] + N[3 * v + 1] * out[1] + N[3 * v + 2] * out[2]) / len;
        n++;
      }
    if (!n || Math.abs(lean / n) < 0.5) continue;
    const kind = lean < 0 ? "hole" : "pin";
    const tol = 1e-3 * Math.max(1, r);
    let line = lines.find((q) => q.kind === kind && Math.abs(dot(q.d, d)) > 0.99999 && Math.hypot(...across(sub(p, q.p), q.d)) < Math.max(tol, q.tol));
    if (!line) {
      const [e1, e2] = basis(d);
      line = { kind, p, d, e1, e2, tol, bores: [] };
      lines.push(line);
    }
    let bore = line.bores.find((b) => Math.abs(b.r - r) < Math.max(tol, line!.tol));
    if (!bore) {
      bore = { r, t0: Infinity, t1: -Infinity, bins: new Uint8Array(BINS) };
      line.bores.push(bore);
    }
    for (const g of gs)
      for (let i = g.start; i + 2 < g.start + g.count; i += 3) {
        const angles: number[] = [];
        for (let j = 0; j < 3; j++) {
          const rel = sub(at(I[i + j]), line.p);
          const t = dot(rel, line.d);
          if (t < bore.t0) bore.t0 = t;
          if (t > bore.t1) bore.t1 = t;
          angles.push(Math.atan2(dot(rel, line.e2), dot(rel, line.e1)));
        }
        markArc(bore.bins, angles);
      }
  }
  const out: RoundLine[] = [];
  for (const q of lines) {
    const round = q.bores.filter((b) => b.bins.reduce((s, x) => s + x, 0) >= MIN_COVER * BINS);
    if (!round.length) continue;
    out.push({
      kind: q.kind,
      p: q.p,
      d: q.d,
      t0: Math.min(...round.map((b) => b.t0)),
      t1: Math.max(...round.map((b) => b.t1)),
      dia: 2 * Math.min(...round.map((b) => b.r)),
      wide: 2 * Math.max(...round.map((b) => b.r)),
    });
  }
  return out;
}

/** A line of a part carried into the assembly by a placement. */
export function placeLine(l: RoundLine, pos: V3, quat: Quat): RoundLine {
  return { ...l, p: add(rotate(quat, l.p), pos), d: unit(rotate(quat, l.d)) };
}

/** A line in the assembly, with the placement that holds the line. */
export interface Placed {
  /** Placement id and name. */
  id: string;
  name: string;
  line: RoundLine;
}

/** A line of the first set with the nearest parallel line of the second, or with none. */
export interface Pairing {
  a: Placed;
  b: Placed | null;
  /** Distance between the two center lines, in millimeters. */
  offset: number;
  /** The move of `a` that puts the line of `a` on the line of `b`. */
  shift: V3;
  /** Angle between the lines, in degrees. */
  angle: number;
  /** Distance along the line between the stretches the two cover; 0 where the stretches meet or overlap. */
  gap: number;
}

/** Lines closer than this to parallel are compared. */
const PARALLEL = Math.cos((1 * Math.PI) / 180);
/** At most this angle, in degrees, for two lines to count as lined up. */
const MOST_TILT = 0.1;

const middleOf = (l: RoundLine): V3 => add(l.p, scale(l.d, (l.t0 + l.t1) / 2));

/** True for a pair that lines up within `tol` millimeters. */
export const linedUp = (q: Pairing, tol: number): boolean => q.b !== null && q.offset <= tol && q.angle <= MOST_TILT;

/**
 * Pairs each line of `as` with the parallel line of `bs` (of another placement) that lines up best: the nearest
 * along the line among those within `tol` millimeters, or else the one with the smallest offset. A line of `bs`
 * counts only if the two holes overlap when seen along the line (offset less than the mean of the diameters).
 * Where the two sets share lines, a pair is reported once.
 */
export function pairLines(as: Placed[], bs: Placed[], tol: number): Pairing[] {
  // The lines of `bs` by direction: one group for lines within a degree or two, sorted along one cross direction.
  interface Item { u: number; v: number; q: Placed; mid: V3 }
  interface Group { d: V3; e1: V3; e2: V3; items: Item[]; most: number }
  const groups: Group[] = [];
  const near = Math.cos((2 * Math.PI) / 180);
  for (const q of bs) {
    let g = groups.find((h) => Math.abs(dot(h.d, q.line.d)) > near);
    if (!g) {
      const [e1, e2] = basis(q.line.d);
      g = { d: q.line.d, e1, e2, items: [], most: 0 };
      groups.push(g);
    }
    const mid = middleOf(q.line);
    g.items.push({ u: dot(mid, g.e1), v: dot(mid, g.e2), q, mid });
    g.most = Math.max(g.most, q.line.dia);
  }
  for (const g of groups) g.items.sort((x, y) => x.u - y.u);
  const out: Pairing[] = [];
  const seen = new Set<string>();
  const keyOf = new Map<Placed, string>();
  const key = (q: Placed): string => {
    let k = keyOf.get(q);
    if (k === undefined) {
      k = `${q.id}#${keyOf.size}`;
      keyOf.set(q, k);
    }
    return k;
  };
  for (const a of as) {
    const la = a.line;
    const midA = middleOf(la);
    let best: Pairing | null = null;
    const better = (c: Pairing): boolean => {
      if (!best) return true;
      const cl = linedUp(c, tol);
      const bl = linedUp(best, tol);
      if (cl !== bl) return cl;
      return cl ? c.gap < best.gap - 1e-9 || (Math.abs(c.gap - best.gap) <= 1e-9 && c.offset < best.offset) : c.offset < best.offset;
    };
    for (const g of groups) {
      if (Math.abs(dot(g.d, la.d)) <= near) continue;
      const reach = (la.dia + g.most) / 2 + 1e-6;
      const u = dot(midA, g.e1);
      const v = dot(midA, g.e2);
      // The first item with u at least u - reach.
      let lo = 0;
      let hi = g.items.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (g.items[m].u < u - reach) lo = m + 1;
        else hi = m;
      }
      for (let k = lo; k < g.items.length && g.items[k].u <= u + reach; k++) {
        const it = g.items[k];
        if (Math.abs(it.v - v) > reach || it.q.id === a.id) continue;
        const lb = it.q.line;
        const c = dot(la.d, lb.d);
        if (Math.abs(c) < PARALLEL) continue;
        const shift = across(sub(it.mid, la.p), la.d);
        const offset = Math.hypot(...shift);
        if (offset >= (la.dia + lb.dia) / 2) continue;
        const s0 = dot(sub(add(lb.p, scale(lb.d, lb.t0)), la.p), la.d);
        const s1 = dot(sub(add(lb.p, scale(lb.d, lb.t1)), la.p), la.d);
        const gap = Math.max(0, Math.max(la.t0, Math.min(s0, s1)) - Math.min(la.t1, Math.max(s0, s1)));
        const angle = (Math.acos(Math.min(1, Math.abs(c))) * 180) / Math.PI;
        const cand: Pairing = { a, b: it.q, offset, shift, angle, gap };
        if (better(cand)) best = cand;
      }
    }
    const found: Pairing = best ?? { a, b: null, offset: 0, shift: [0, 0, 0], angle: 0, gap: 0 };
    if (found.b) {
      const ka = key(a);
      const kb = key(found.b);
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(k)) continue;
      seen.add(k);
    }
    out.push(found);
  }
  return out;
}

/** A length in millimeters, to about a micrometer for small numbers. */
function len(v: number): string {
  const a = Math.abs(v);
  return a < 1 ? v.toFixed(3) : a < 10 ? v.toFixed(2) : a < 100 ? v.toFixed(1) : v.toFixed(0);
}
const vecText = (v: V3): string => `[${v.map((x) => +x.toFixed(3) || 0).join(", ")}]`;
const plural = (n: number, word: string): string => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const what = (l: RoundLine): string => `${l.kind} Ø${len(l.dia)}${l.wide > l.dia + 1e-6 ? ` (Ø${len(l.wide)} at the widest)` : ""}`;
/** The axis a direction runs along, or the direction itself. */
function along(d: V3): string {
  for (const [k, name] of [[0, "x"], [1, "y"], [2, "z"]] as const) if (Math.abs(d[k]) > 0.99999) return `along ${name}`;
  return `along ${vecText(d)}`;
}

/** How many pairs of each kind the report lists one by one. */
const LISTED = 8;

/**
 * The report for the user and for Claude: how many lines line up, the lines that are off with the distance and
 * the move that would line the lines up (grouped where several lines of one placement are off by the same move), and
 * the lines with none in line.
 */
export function lineReport(pairs: Pairing[], tol: number, heading: string): string {
  if (!pairs.length) return `${heading}: Mill found no holes or pins (Mill finds round faces that go most of the way round).`;
  const lined = pairs.filter((q) => linedUp(q, tol));
  const off = pairs.filter((q) => q.b && !linedUp(q, tol));
  const lone = pairs.filter((q) => !q.b);
  const parts: string[] = [];
  // Lined up, by the kinds and diameters of the two.
  const kinds = new Map<string, number>();
  for (const q of lined) {
    const k = `${what(q.a.line)} with ${what(q.b!.line)}`;
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
  }
  const byKind = [...kinds].sort((x, y) => y[1] - x[1]);
  parts.push(
    `${lined.length.toLocaleString("en-US")} of ${pairs.length.toLocaleString("en-US")} line up within ${len(tol)} mm` +
      (byKind.length ? ` (${byKind.slice(0, LISTED).map(([k, n]) => `${n.toLocaleString("en-US")} ${k}`).join("; ")}${byKind.length > LISTED ? "; and others" : ""})` : "") +
      ".",
  );
  // Off, grouped by the placement and the move that would line the lines up.
  if (off.length) {
    const groups = new Map<string, Pairing[]>();
    for (const q of off) {
      const k = `${q.a.id}|${q.b!.id}|${q.shift.map((x) => x.toFixed(3)).join(",")}|${q.angle.toFixed(2)}`;
      const list = groups.get(k);
      if (list) list.push(q);
      else groups.set(k, [q]);
    }
    const sorted = [...groups.values()].sort((x, y) => y.length - x.length);
    // One move lines up the lines of two placements only where none of the pairs of the two line up already and
    // the pairs that are off are off by one move. Otherwise the two parts space their holes differently.
    const pairKey = (q: Pairing): string => `${q.a.id}|${q.b!.id}`;
    const groupsOf = new Map<string, number>();
    for (const g of sorted) groupsOf.set(pairKey(g[0]), (groupsOf.get(pairKey(g[0])) ?? 0) + 1);
    const linedOf = new Map<string, number>();
    for (const q of lined) linedOf.set(pairKey(q), (linedOf.get(pairKey(q)) ?? 0) + 1);
    const oneMove = (q: Pairing): boolean => groupsOf.get(pairKey(q)) === 1 && !linedOf.get(pairKey(q));
    const lines = sorted.slice(0, LISTED).map((g) => {
      const q = g[0];
      const tilt = q.angle > MOST_TILT ? `, tilted ${q.angle.toFixed(2)}°` : "";
      const one = g.length === 1;
      const who = one ? `The ${what(q.a.line)} of ${q.a.name} at ${vecText(middleOf(q.a.line))}` : `${g.length} ${q.a.line.kind}s of ${q.a.name}`;
      const head = `${who} ${one ? "is" : "are each"} ${len(q.offset)} mm off the ${q.b!.line.kind}${one ? "" : "s"} of ${q.b!.name}${tilt}`;
      if (oneMove(q)) return `${head}; moving ${q.a.name} by ${vecText(q.shift)} would line up ${one ? "the two" : `all ${g.length}`}.`;
      return `${head}, which ${one ? "lies" : "lie"} ${vecText(q.shift)} away.`;
    });
    // A sentence for each two placements whose holes are spaced differently.
    const spacing: string[] = [];
    const told = new Set<string>();
    for (const g of sorted.slice(0, LISTED)) {
      const q = g[0];
      const k = pairKey(q);
      if (oneMove(q) || told.has(k)) continue;
      told.add(k);
      const n = linedOf.get(k) ?? 0;
      const m = off.filter((x) => pairKey(x) === k).length;
      const all = n + m === 2 ? "both" : `all ${(n + m).toLocaleString("en-US")}`;
      spacing.push(`${q.a.name} and ${q.b!.name} do not space their holes alike: ${n.toLocaleString("en-US")} ${n === 1 ? "lines" : "line"} up and ${m.toLocaleString("en-US")} ${m === 1 ? "does" : "do"} not, so no one move of ${q.a.name} lines up ${all}.`);
    }
    parts.push(`${off.length.toLocaleString("en-US")} ${off.length === 1 ? "is" : "are"} off. ${[...lines, ...spacing].join(" ")}${sorted.length > LISTED ? ` And ${plural(sorted.length - LISTED, "other group")}.` : ""}`);
  }
  if (lone.length) {
    const listed = lone.slice(0, LISTED).map((q) => `${q.a.name} ${what(q.a.line)} at ${vecText(middleOf(q.a.line))} ${along(q.a.line.d)}`);
    parts.push(`${lone.length.toLocaleString("en-US")} ${lone.length === 1 ? "has" : "have"} no hole or pin in line: ${listed.join("; ")}${lone.length > LISTED ? `; and ${lone.length - LISTED} more` : ""}.`);
  }
  return `${heading}: ${parts.join(" ")}`;
}
