// What a drawing must call out, read from the solid itself, and the check of a laid-out sheet against it. The list
// does not depend on the views chosen, so a view left out cannot hide a gap:
//   - every flat face square to x, y or z: its position along its normal;
//   - every hole: its size (diameter, and depth when blind), and the position of its center across its axis;
//   - every round boss: its diameter and the position of its center;
//   - every rounded edge: its radius;
//   - every 45 degree chamfer: its size;
//   - every other flat face square to one of the views (sloped in it, seen edge-on): its angle, and a point on it.
// Faces sloped in all three views, the faces of a profile sloped many ways (a star, a gear) and curved faces of other
// kinds are counted and reported as not checked.
import { K, R } from "./kernel/index.ts";
import { circle3 } from "./recognize.ts";
import type { V3 } from "./model.ts";
import type { RecognizedHole } from "./recognized.ts";
import { dot, sub } from "./model.ts";

export type Axis = 0 | 1 | 2;
export const AXIS_NAME = ["x", "y", "z"] as const;
/**
 * Sloped faces in more directions than this about one axis make a profile, such as a star or a gear, that a drawing
 * does not give face by face; the check counts such faces as not checked.
 */
export const MAX_SLOPE_DIRS = 8;
/** The most sloped faces along one axis that are placed face by face; past it (pads turned to odd angles) the angles and
 * the other dimensions describe them. A convention of this program. */
export const MAX_SLOPE_FACES = 24;

/** A flat face square to an axis: its coordinate along that axis. `hole` marks the floor of a hole or counterbore. */
export interface Level {
  axis: Axis;
  at: number;
  hole?: number;
  /** Area of the face, and the way the material faces along the axis (+1: the face looks toward +axis). */
  area?: number;
  out?: 1 | -1;
}
/** A hole or boss along an axis: the center across the axis (the coordinate along the axis is 0), and the radius. */
export interface RoundFeature {
  kind: "hole" | "boss";
  axis: Axis;
  c: V3;
  r: number;
  through?: boolean;
  /** For a blind hole: the coordinate along the axis where the bore ends, and that of a counterbore floor. */
  ends?: number[];
  /** For a blind hole: the coordinate along the axis of the face it is drilled from. */
  from?: number;
  /** For a hole: the persistent name of the wall of the bore (src/naming.ts), if the solid has names. */
  name?: string;
}
/** A flat face sloped in the views along `axis`, which see it edge-on: the direction of its trace in those views. */
export interface Slope {
  axis: Axis;
  t: V3;
  /** The center of the face. */
  c: V3;
  /** A face at 45 degrees: its chamfer leg. It needs a chamfer callout unless an angle gives it, as in a 90 degree groove. */
  leg?: number;
}
export interface Inventory {
  lo: V3;
  hi: V3;
  levels: Level[];
  rounds: RoundFeature[];
  /** Radii of rounded edges (part cylinders). */
  radii: number[];
  /** Leg sizes of 45 degree chamfers; NaN when the size could not be read. */
  chamfers: number[];
  /** Flat faces square to one axis and sloped to the other two, the 45 degree chamfers among them. */
  slopes: Slope[];
  /** Faces the check does not cover: sloped to all three axes, conical, spherical, toroidal or free-form. */
  other: number;
}

/**
 * Text cut into the part or raised on the part (a text shape extruded). A drawing calls the text out by a note and
 * gives the letters no dimensions; the check leaves the faces of the letters out.
 */
export interface TextMark {
  /** The extrude feature, for the key of the note. */
  id: string;
  text: string;
  /** The height of the capital letters, mm. */
  size: number;
  /** How deep the letters are cut or how high they stand, mm; null for a cut through the part. */
  depth: number | null;
  op: "cut" | "add";
  /** The normal of the profile plane, in part coordinates. */
  n: V3;
  /** The box round each letter in part coordinates: a corner, and the three edges from that corner. */
  boxes: { o: V3; e: [V3, V3, V3] }[];
}

/** Whether a point of the part lies in the box of a letter of a text, within `tol` (mm). */
export function inText(texts: readonly TextMark[], q: V3, tol: number): boolean {
  for (const t of texts) {
    for (const b of t.boxes) {
      const w = sub(q, b.o);
      // The three edges of a box are square to one another, so the point is inside when its part along each edge is.
      const inside = b.e.every((e) => {
        const len = Math.hypot(...e);
        const s = len > 0 ? dot(w, e) / len : 0;
        return s >= -tol && s <= len + tol;
      });
      if (inside) return true;
    }
  }
  return false;
}

/** The axis a unit vector runs along, or null. */
const axisOf = (d: V3): Axis | null => {
  for (const k of [0, 1, 2] as Axis[]) if (Math.abs(Math.abs(d[k]) - 1) < 1e-6) return k;
  return null;
};
/** A point on a line along axis k, with its coordinate along the axis set to 0. */
const across = (p: V3, k: Axis): V3 => {
  const q: V3 = [p[0], p[1], p[2]];
  q[k] = 0;
  return q;
};

const vec = (v: any): V3 => (Array.isArray(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z]);

const cache = new WeakMap<object, Inventory>();

/** The inventory of a solid, kept for the life of the solid. `holes` are the holes recognized in it. */
export function inventoryOf(body: any, holes: () => RecognizedHole[], texts: readonly TextMark[] = []): Inventory {
  let inv = cache.get(body);
  if (!inv) {
    inv = inventory(body, holes(), texts);
    cache.set(body, inv);
  }
  return inv;
}

/** `texts`: the text shapes of the part, whose letters are left out (TextMark). */
export function inventory(body: any, holes: RecognizedHole[], texts: readonly TextMark[] = []): Inventory {
  const [lo, hi] = body.boundingBox.bounds as [V3, V3];
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const tol = 1e-5 * size;
  const inv: Inventory = { lo, hi, levels: [], rounds: [], radii: [], chamfers: [], slopes: [], other: 0 };
  // The middle of a face of a letter lies in the box of the letter, as the middle of any face lies within a box round the face.
  const letterTol = 1e-3 * size;
  const ofLetter = (f: any): boolean => {
    if (!texts.length) return false;
    try {
      return inText(texts, vec(f.center), letterTol);
    } catch {
      return false;
    }
  };

  // Holes along an axis; the coaxial cylinders and cones that belong to them are not features of their own. A round
  // pit in the text (the dot of an engraved i) is a letter, not a hole.
  const hs = holes.filter((h) => !inText(texts, h.at, letterTol)).map((h) => ({ h, axis: axisOf(h.dir) }));
  /** The hole a face belongs to: on its axis and, for a flat face (area given), no larger than its widest circle. */
  const onHole = (p: V3, d: V3, r?: number, area?: number): number => {
    for (let i = 0; i < hs.length; i++) {
      const { h } = hs[i];
      if (Math.abs(Math.abs(dot(d, h.dir)) - 1) > 1e-6) continue;
      const w = sub(p, h.at);
      const t = dot(w, h.dir);
      if (Math.hypot(w[0] - h.dir[0] * t, w[1] - h.dir[1] * t, w[2] - h.dir[2] * t) > 1e-4 * size) continue;
      const widest = Math.max(h.diameter, h.cbore?.diameter ?? 0, h.csink?.diameter ?? 0) / 2;
      if (area !== undefined && area > Math.PI * widest * widest * 1.001 + tol) continue;
      if (r === undefined) return i;
      const radii = [h.diameter / 2, ...(h.cbore ? [h.cbore.diameter / 2] : []), ...(h.csink ? [h.csink.diameter / 2] : [])];
      if (radii.some((q) => Math.abs(q - r) < 1e-4 * size)) return i;
    }
    return -1;
  };
  hs.forEach(({ h, axis }) => {
    if (axis === null) {
      inv.other++;
      return;
    }
    const ends: number[] = [];
    if (!h.through) ends.push(h.at[axis] + h.dir[axis] * ((h.cbore?.depth ?? 0) + h.depth));
    if (h.cbore) ends.push(h.at[axis] + h.dir[axis] * h.cbore.depth);
    inv.rounds.push({ kind: "hole", axis, c: across(h.at, axis), r: h.diameter / 2, through: h.through, ends: ends.length ? ends : undefined, ...(h.through ? {} : { from: h.at[axis] }), ...(h.name === undefined ? {} : { name: h.name }) });
  });

  // Round faces: whole turns not in a hole are bosses, part turns are rounded edges.
  interface Cyl {
    p: V3;
    d: V3;
    r: number;
    t0: number;
    t1: number;
    turn: number;
  }
  const cyls: Cyl[] = [];
  for (const f of body.faces as any[]) {
    if (ofLetter(f)) continue;
    const sd = K.surface(f);
    if (sd.type === "plane") {
      let n: V3;
      let c: V3;
      try {
        n = vec(f.normalAt());
        c = vec(f.center);
      } catch {
        inv.other++;
        continue;
      }
      const len = Math.hypot(...n) || 1;
      n = [n[0] / len, n[1] / len, n[2] / len];
      const k = axisOf(n);
      if (k !== null) {
        let area: number | undefined;
        try {
          area = R.measureArea(f);
        } catch {
          area = undefined;
        }
        const hole = area === undefined ? -1 : onHole(c, n, undefined, area);
        inv.levels.push({ axis: k, at: c[k], ...(hole >= 0 ? { hole } : {}), ...(area !== undefined ? { area } : {}), out: n[k] > 0 ? 1 : -1 });
        continue;
      }
      // Square to one axis: seen edge-on along it, where its trace runs across the normal.
      const big = [0, 1, 2].filter((j) => Math.abs(n[j]) > 1e-6);
      const slope = (leg?: number) => {
        const axis = ([0, 1, 2] as Axis[]).find((j) => !big.includes(j))!;
        const t: V3 = [0, 0, 0];
        t[big[0]] = -n[big[1]];
        t[big[1]] = n[big[0]];
        const sg = t[big[0]] < 0 || (t[big[0]] === 0 && t[big[1]] < 0) ? -1 : 1;
        inv.slopes.push({ axis, t: [t[0] * sg, t[1] * sg, t[2] * sg], c, ...(leg !== undefined ? { leg } : {}) });
      };
      // 45 degrees to two axes: a chamfer on a straight edge; its leg is the extent of the face along those axes.
      if (big.length === 2 && Math.abs(Math.abs(n[big[0]]) - Math.abs(n[big[1]])) < 1e-4) {
        let leg = NaN;
        try {
          const [a, b] = f.boundingBox.bounds as [V3, V3];
          leg = Math.min(b[big[0]] - a[big[0]], b[big[1]] - a[big[1]]);
        } catch {
          /* size unknown */
        }
        inv.chamfers.push(leg);
        slope(leg);
      } else if (big.length === 2) slope();
      else inv.other++;
      continue;
    }
    if (sd.type === "cylinder" || sd.type === "cone") {
      const s = K.surfaceRange(f);
      try {
        if (s.type === "cylinder" && s.cylinder) {
          const { p, d: d0, r } = s.cylinder;
          if (onHole(p, d0, r) >= 0) continue;
          const sg = d0[0] + d0[1] + d0[2] >= 0 ? 1 : -1;
          const d: V3 = [d0[0] * sg, d0[1] * sg, d0[2] * sg];
          const ends = [s.v0 * sg, s.v1 * sg].sort((a, b) => a - b);
          cyls.push({ p, d, r, t0: ends[0], t1: ends[1], turn: Math.abs(s.u1 - s.u0) });
        } else if (s.type === "cone") {
          // A cone on a hole axis is a countersink or a drill point; another at 45 degrees is a chamfer on a round
          // edge, whose leg is the length of the cone along its axis. The axis joins the centers of the end rings.
          const ring = (v: number) => circle3(s.value(s.u0, v), s.value((s.u0 + s.u1) / 2, v), s.value(s.u0 + (s.u1 - s.u0) * 0.999, v));
          const ra = ring(s.v0);
          const rb = ring(s.v1);
          if (ra && rb) {
            const w = sub(rb.c, ra.c);
            const dAlong = Math.hypot(...w);
            const d: V3 = dAlong > tol ? [w[0] / dAlong, w[1] / dAlong, w[2] / dAlong] : [0, 0, 1];
            if (onHole(ra.c, d) >= 0) continue;
            const dAcross = Math.abs(rb.r - ra.r);
            if (axisOf(d) !== null && dAlong > tol && Math.abs(dAlong - dAcross) < 1e-3 * Math.max(dAlong, dAcross)) {
              inv.chamfers.push(dAlong);
              continue;
            }
          }
          inv.other++;
        }
      } finally {
        s.dispose();
      }
      continue;
    }
    inv.other++;
  }

  // Cylinder faces on one line with one radius make one round (a drawn circle is two half faces).
  const merged: Cyl[] = [];
  for (const cy of cyls) {
    const m = merged.find((q) => {
      if (Math.abs(dot(q.d, cy.d)) < 1 - 1e-9 || Math.abs(q.r - cy.r) > 1e-6 * size) return false;
      const w = sub(cy.p, q.p);
      const t = dot(w, q.d);
      return Math.hypot(w[0] - q.d[0] * t, w[1] - q.d[1] * t, w[2] - q.d[2] * t) < 1e-5 * size && Math.abs(cy.t0 + t - q.t0) < tol && Math.abs(cy.t1 + t - q.t1) < tol;
    });
    if (m) m.turn += cy.turn;
    else merged.push({ ...cy });
  }
  for (const cy of merged) {
    const k = axisOf(cy.d);
    if (cy.turn > 2 * Math.PI - 1e-3) {
      if (k === null) inv.other++;
      else inv.rounds.push({ kind: "boss", axis: k, c: across(cy.p, k), r: cy.r });
    } else inv.radii.push(cy.r);
  }
  for (const k of [0, 1, 2] as Axis[]) {
    const on = inv.slopes.filter((q) => q.axis === k && q.leg === undefined);
    if (on.length <= MAX_SLOPE_FACES && new Set(on.map((q) => q.t.map((v) => v.toFixed(4)).join(","))).size <= MAX_SLOPE_DIRS) continue;
    inv.slopes = inv.slopes.filter((q) => !on.includes(q));
    inv.other += on.length;
  }
  return inv;
}

// ---------- what a sheet shows ----------

/** The dimensions and callouts of a laid-out sheet in the coordinates of the part (see layoutSheet). */
export interface Cover {
  /** Linear dimensions: the axis and the two coordinates they join. */
  lin: { axis: Axis; a: number; b: number; key: string }[];
  /** Diameter callouts: the circles named, seen along `axis` (center with the coordinate along the axis 0). */
  circles: { axis: Axis; c: V3; r: number; key: string; note: boolean }[];
  radii: { r: number; key: string }[];
  chamfers: { d: number; key: string }[];
  /**
   * Bolt circles given by a diameter and an angle: seen along `axis`, radius R about c. `turned` marks one whose holes
   * lie off the axes of the view with no angle on the sheet to say by how much.
   */
  polar?: { axis: Axis; c: V3; R: number; key: string; turned?: boolean }[];
  /** Angles seen along `axis`: the directions of the lines they measure between. */
  angles?: { axis: Axis; dirs: V3[]; key: string }[];
}

/** The angle of a slope from the nearer of the two axes across its view, rounded to 0.01 degree, and that axis. */
export function slopeAngle(s: Slope): { deg: number; from: Axis } {
  const [a, b] = ([0, 1, 2] as Axis[]).filter((k) => k !== s.axis);
  const toA = (Math.acos(Math.min(1, Math.abs(s.t[a]))) * 180) / Math.PI;
  const toB = (Math.acos(Math.min(1, Math.abs(s.t[b]))) * 180) / Math.PI;
  return toA <= toB ? { deg: Math.round(toA * 100) / 100, from: a } : { deg: Math.round(toB * 100) / 100, from: b };
}

/** A gap: what is not called out, as one line of the report. `id` names the gap across layouts. */
export interface Gap {
  id: string;
  text: string;
  /** A hole or boss: the center, axis and radius of the first of the group (for a detail view about it). */
  round?: { c: V3; axis: Axis; r: number };
}

const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

/**
 * Coordinates joined by dimensions, one set of groups per axis. A coordinate is located when the dimensions join the
 * coordinate to the low end of the part along that axis.
 */
export class Joiner {
  private nodes: number[][] = [[], [], []];
  private parent: number[][] = [[], [], []];
  readonly tol: number;
  private inv: Inventory;
  constructor(inv: Inventory, lin: { axis: Axis; a: number; b: number }[] = []) {
    this.inv = inv;
    const size = Math.hypot(inv.hi[0] - inv.lo[0], inv.hi[1] - inv.lo[1], inv.hi[2] - inv.lo[2]) || 1;
    this.tol = Math.max(2e-3, 1e-6 * size);
    for (const l of lin) this.add(l);
  }
  private node(k: Axis, v: number): number {
    const i = this.nodes[k].findIndex((q) => Math.abs(q - v) < this.tol);
    if (i >= 0) return i;
    this.nodes[k].push(v);
    this.parent[k].push(this.nodes[k].length - 1);
    return this.nodes[k].length - 1;
  }
  private find(k: Axis, i: number): number {
    const p = this.parent[k];
    while (p[i] !== i) i = p[i] = p[p[i]];
    return i;
  }
  add(l: { axis: Axis; a: number; b: number }): void {
    const a = this.find(l.axis, this.node(l.axis, l.a));
    const b = this.find(l.axis, this.node(l.axis, l.b));
    if (a !== b) this.parent[l.axis][a] = b;
  }
  located(k: Axis, v: number): boolean {
    return this.find(k, this.node(k, v)) === this.find(k, this.node(k, this.inv.lo[k]));
  }
  /** The coordinates along an axis that the dimensions locate. */
  values(k: Axis): number[] {
    const root = this.find(k, this.node(k, this.inv.lo[k]));
    return this.nodes[k].filter((_, i) => this.find(k, i) === root);
  }
}

/** The gaps of a sheet: what the inventory asks for and the sheet does not give. */
export function gapsOf(inv: Inventory, cover: Cover): Gap[] {
  const join = new Joiner(inv, cover.lin);
  const tol = join.tol;
  const located = (k: Axis, v: number) => join.located(k, v);
  const gaps: Gap[] = [];
  const NAME = ["width (x)", "depth (y)", "height (z)"];
  for (const k of [0, 1, 2] as Axis[]) if (inv.hi[k] - inv.lo[k] > tol && !located(k, inv.hi[k])) gaps.push({ id: `extent:${k}`, text: `Overall ${NAME[k]}: not given` });

  // Flat faces; the floors of holes count with their holes, and the far end of a missing overall size with that size.
  const seen = new Set<string>();
  for (const l of inv.levels) {
    if (l.hole !== undefined) continue;
    if (gaps.some((g) => g.id === `extent:${l.axis}`) && Math.abs(l.at - inv.hi[l.axis]) < tol) continue;
    const id = `level:${l.axis}:${fmt(l.at)}`;
    if (seen.has(id) || located(l.axis, l.at)) continue;
    seen.add(id);
    gaps.push({ id, text: `Flat face at ${AXIS_NAME[l.axis]} = ${fmt(l.at)}: position not given` });
  }

  // Holes and bosses, grouped by kind, size and what is missing.
  const groups = new Map<string, { f: RoundFeature; miss: string; n: number }>();
  const add = (id: string, f: RoundFeature, miss: string) => {
    const g = groups.get(id);
    if (g) g.n++;
    else groups.set(id, { f, miss, n: 1 });
  };
  for (const f of inv.rounds) {
    const other = ([0, 1, 2] as Axis[]).filter((k) => k !== f.axis);
    const call = cover.circles.find((q) => q.axis === f.axis && Math.abs(q.r - f.r) < tol && other.every((k) => Math.abs(q.c[k] - f.c[k]) < tol));
    // A boss as wide as the part, in its middle, is the part itself: the overall sizes give its diameter and place.
    const whole = f.kind === "boss" && other.every((k) => Math.abs(inv.hi[k] - inv.lo[k] - 2 * f.r) < tol && Math.abs((inv.hi[k] + inv.lo[k]) / 2 - f.c[k]) < tol);
    if (whole) continue;
    const base = `${f.kind}:${f.axis}:${fmt(f.r)}:${f.through ? 1 : 0}`;
    if (!call) add(`${base}:size`, f, "no size callout");
    // A hole on a bolt circle is placed by the circle, once the circle's center is.
    const onCircle = (cover.polar ?? []).some((p) => p.axis === f.axis && Math.abs(Math.hypot(...other.map((k) => f.c[k] - p.c[k])) - p.R) < tol && other.every((k) => located(k, p.c[k])));
    if (!onCircle && !other.every((k) => located(k, f.c[k]))) add(`${base}:place`, f, "position not given");
    if (f.ends && !call?.note && !f.ends.every((e) => located(f.axis, e))) add(`${base}:depth`, f, "depth not given");
  }
  for (const [id, { f, miss, n }] of groups) {
    const noun = f.kind === "hole" ? (n > 1 ? "Holes" : "Hole") : n > 1 ? "Bosses" : "Boss";
    const kind = f.kind === "hole" ? (f.through ? " through" : " blind") : "";
    gaps.push({ id, text: `${noun} \u00d8${fmt(2 * f.r)}${kind} along ${AXIS_NAME[f.axis]}${n > 1 ? `, ${n} places` : ""}: ${miss}`, round: { c: f.c, axis: f.axis, r: f.r } });
  }

  for (const p of cover.polar ?? []) if (p.turned) gaps.push({ id: `turned:${p.axis}:${fmt(p.R)}:${p.c.map(fmt).join(",")}`, text: `Bolt circle \u00d8${fmt(2 * p.R)} along ${AXIS_NAME[p.axis]}: angle from the axis of the view not given` });

  for (const r of [...new Set(inv.radii.map(fmt))]) if (!cover.radii.some((q) => Math.abs(q.r - Number(r)) < tol)) gaps.push({ id: `radius:${r}`, text: `Rounded edge R${r}: no radius callout` });
  // A sloped face is given when an angle measures from a line along it.
  const angled = (s: Slope) => (cover.angles ?? []).some((q) => q.axis === s.axis && q.dirs.some((d) => Math.abs(d[0] * s.t[0] + d[1] * s.t[1] + d[2] * s.t[2]) > 1 - 1e-6));
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-3 * Math.max(1, b) + tol;
  for (const d of [...new Set(inv.chamfers.map((v) => (Number.isFinite(v) ? fmt(v) : "?")))]) {
    const ok = d === "?" ? cover.chamfers.length > 0 : cover.chamfers.some((q) => same(q.d, Number(d)));
    // 45 degree faces that an angle gives, such as the sides of a 90 degree groove, need no chamfer callout.
    const faces = inv.slopes.filter((s) => s.leg !== undefined && (d === "?" ? !Number.isFinite(s.leg) : same(s.leg, Number(d))));
    if (!ok && !(faces.length && faces.every(angled))) gaps.push({ id: `chamfer:${d}`, text: d === "?" ? "Chamfer: no callout" : `Chamfer ${d} × 45°: no callout` });
  }

  // Sloped faces other than chamfers need an angle and a point: two located coordinates that meet on the face's line,
  // within the part, as at the apex of a groove whose root is rounded.
  const pointed = (s: Slope) => {
    const [a, b] = ([0, 1, 2] as Axis[]).filter((k) => k !== s.axis);
    const A = join.values(a);
    const B = join.values(b);
    return A.some((x) =>
      B.some((y) => {
        const da = x - s.c[a];
        const db = y - s.c[b];
        return Math.abs(da * -s.t[b] + db * s.t[a]) < tol && x >= inv.lo[a] - tol && x <= inv.hi[a] + tol && y >= inv.lo[b] - tol && y <= inv.hi[b] + tol;
      }),
    );
  };
  const slopes = new Map<string, { s: Slope; n: number; what: string }>();
  for (const s of inv.slopes) {
    if (s.leg !== undefined && !angled(s)) continue;
    const { deg, from } = slopeAngle(s);
    const asks: [string, string][] = [];
    if (!angled(s)) asks.push(["angle", "no angle"]);
    if (!pointed(s)) asks.push(["slopeat", "not located"]);
    for (const [kind, what] of asks) {
      const id = `${kind}:${s.axis}:${AXIS_NAME[from]}:${deg}`;
      const g = slopes.get(id);
      if (g) g.n++;
      else slopes.set(id, { s, n: 1, what });
    }
  }
  for (const [id, { s, n, what }] of slopes) {
    const { deg, from } = slopeAngle(s);
    gaps.push({ id, text: `${n > 1 ? `${n} faces` : "Face"} sloped ${deg}\u00b0 from ${AXIS_NAME[from]}, seen along ${AXIS_NAME[s.axis]}: ${what}` });
  }
  return gaps;
}
