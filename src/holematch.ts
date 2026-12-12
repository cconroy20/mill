// Holes to match the parts next to a part: for an adapter plate, the holes, pins and screws of the parts that meet a
// flat face of the plate become holes of the plate, at the same places and of a size to suit. A tapped hole of the
// neighbor asks for a clearance hole, a clearance hole of the neighbor for a tapped hole, a screw for a clearance
// hole, and a dowel or any other bore for a hole of the same diameter. Pure module: no DOM, no kernel.
import { rotate } from "./assembly.ts";
import type { Quat } from "./assembly.ts";
import { HOLE_STANDARDS } from "./holes.ts";
import { placeLine } from "./lineup.ts";
import type { MeshLike, RoundLine } from "./lineup.ts";
import { faceFrame, toLocal } from "./model.ts";
import type { FaceSig, HoleFit, HoleKind, V2, V3 } from "./model.ts";

/** What this module needs from a face of a built part (engine.ts FaceMeta has these). */
export interface FlatFace {
  id: number;
  c: V3;
  n: V3;
  planar: boolean;
  name?: string;
}

/** The hole to make for a line of a neighbor: a standard size, or a plain hole of a diameter. */
export type HoleSpec =
  | { kind: HoleKind; standard: "iso" | "inch"; size: string; fit: HoleFit }
  | { kind: "simple"; diameter: number };

/** Holes to add on one face of the part: the face, the places in the sketch axes of the face, and the hole. */
export interface MatchedHoles {
  face: FaceSig;
  positions: V2[];
  spec: HoleSpec;
  /** The placements whose lines asked for these holes. */
  from: string[];
}

/** A tapped hole of a neighbor known from its Hole feature: a point of the axis, the direction, and the thread. */
export interface KnownThread {
  p: V3;
  d: V3;
  standard: "iso" | "inch";
  size: string;
}

/**
 * A neighbor: its placement and its lines in its own coordinates. `threads` are the tapped holes its features make;
 * with `known`, every hole of the neighbor comes from its features, so a bore the size of a tap drill that is not
 * among `threads` is a plain hole.
 */
export interface Neighbor {
  id: string;
  pos: V3;
  quat: Quat;
  lines: RoundLine[];
  threads?: KnownThread[];
  known?: boolean;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
/** The part of `w` across the unit vector `d`. */
const across = (w: V3, d: V3): V3 => sub(w, scale(d, dot(w, d)));

/** Lines within a degree of the normal of a face cross the face square. */
const SQUARE = Math.cos((1 * Math.PI) / 180);
/** A line of a neighbor counts when the stretch the line covers comes this close to the face (mm). */
export const MATCH_GAP = 1;
/** Diameters within this of a table value are taken as that value (mm). */
const SAME = 0.03;

/** A line of a neighbor in the coordinates of the part placed at `pos`, `quat`. */
function intoPart(l: RoundLine, pos: V3, quat: Quat): RoundLine {
  const back = conj(quat);
  return { ...l, p: rotate(back, sub(l.p, pos)), d: rotate(back, l.d) };
}

/** Whether the point lies on the face: inside one of the triangles of the face, seen along the normal. */
function onFace(mesh: MeshLike, face: FlatFace, x: V3): boolean {
  const g = mesh.faceGroups.find((q) => q.faceId === face.id);
  if (!g) return false;
  const f = faceFrame({ c: face.c, n: face.n });
  const p = toLocal(f, x);
  const at = (k: number): V2 => {
    const i = mesh.indices[k] * 3;
    const q = toLocal(f, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
    return [q[0], q[1]];
  };
  const eps = 1e-9;
  for (let k = g.start; k < g.start + g.count; k += 3) {
    const a = at(k);
    const b = at(k + 1);
    const c = at(k + 2);
    const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    const s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    if ((s1 >= -eps && s2 >= -eps && s3 >= -eps) || (s1 <= eps && s2 <= eps && s3 <= eps)) return true;
  }
  return false;
}

/**
 * The hole that suits a line of a neighbor. A tapped hole of the neighbor (`thread`, from its Hole feature) takes a
 * clearance hole of the same thread. So does a bore the size of a tap drill, unless the holes of the neighbor are
 * `known` from its features (then the bore is a plain hole: a 5 mm hole is not read as the tap drill of M6). A bore
 * the size of a clearance hole takes a tapped hole; a screw (a pin with a head) takes a clearance hole of its thread;
 * a pin with no head (a dowel, a shaft) and anything else, a plain hole of the same diameter.
 */
export function specFor(l: RoundLine, how: { thread?: { standard: "iso" | "inch"; size: string }; known?: boolean } = {}): HoleSpec {
  if (l.kind === "hole" && how.thread) return { kind: "simple", standard: how.thread.standard, size: how.thread.size, fit: "normal" };
  const d = l.dia;
  if (l.kind === "pin" && l.wide <= d + SAME) return { kind: "simple", diameter: Math.round(d * 1000) / 1000 };
  // A bore at a whole or half millimeter is metric: a 2 mm dowel hole is not the 1.994 mm tap drill of #3-48.
  const metric = Math.abs(2 * d - Math.round(2 * d)) < 0.01;
  const standards = HOLE_STANDARDS.filter((st) => !(metric && st.id === "inch"));
  for (const st of standards) {
    for (const z of st.sizes) {
      if (l.kind === "pin" && Math.abs(z.nominal - d) <= SAME) return { kind: "simple", standard: st.id, size: z.id, fit: "normal" };
      if (l.kind === "hole" && !how.known && Math.abs(z.tapDrill - d) <= SAME) return { kind: "simple", standard: st.id, size: z.id, fit: "normal" };
    }
  }
  if (l.kind === "hole") {
    for (const st of standards) {
      for (const z of st.sizes) if (Object.values(z.clearance).some((c) => c !== undefined && Math.abs(c - d) <= SAME)) return { kind: "tapped", standard: st.id, size: z.id, fit: "normal" };
    }
  }
  return { kind: "simple", diameter: Math.round(d * 1000) / 1000 };
}

/**
 * The holes a part needs to match its neighbors. `faces` and `mesh` are the built part, placed at `pos`, `quat`;
 * `own` are the lines of the part itself (a place the part already has a hole is left alone). Each line of a
 * neighbor that runs square to a flat face of the part, crosses the face where the part has material, and covers a
 * stretch that reaches within MATCH_GAP of the face on the outside (or passes through the face, as a screw does)
 * gives one hole. Holes are grouped by face and by hole.
 */
export function matchHoles(part: { faces: FlatFace[]; mesh: MeshLike; pos: V3; quat: Quat; own: RoundLine[] }, neighbors: Neighbor[]): MatchedHoles[] {
  const flat = part.faces.filter((f) => f.planar);
  const out: MatchedHoles[] = [];
  const seen: V3[][] = [];
  for (const nb of neighbors) {
    for (const line of nb.lines) {
      const l = intoPart(placeLine(line, nb.pos, nb.quat), part.pos, part.quat);
      // A line the part already has a hole on.
      if (part.own.some((o) => o.kind === "hole" && Math.abs(dot(o.d, l.d)) > SQUARE && Math.hypot(...sub(sub(o.p, l.p), scale(l.d, dot(sub(o.p, l.p), l.d)))) < 0.05)) continue;
      let best: { face: FlatFace; x: V3; score: number } | null = null;
      for (const f of flat) {
        const along = dot(f.n, l.d);
        if (Math.abs(along) < SQUARE) continue;
        // Where the line meets the plane of the face, and the heights of the ends of the stretch over the face.
        const t = dot(f.n, sub(f.c, l.p)) / along;
        const x = add(l.p, scale(l.d, t));
        const h0 = dot(f.n, sub(add(l.p, scale(l.d, l.t0)), f.c));
        const h1 = dot(f.n, sub(add(l.p, scale(l.d, l.t1)), f.c));
        const hi = Math.max(h0, h1);
        const lo = Math.min(h0, h1);
        if (hi < -1e-6 || lo > MATCH_GAP) continue;
        if (!onFace(part.mesh, f, x)) continue;
        // A stretch wholly outside the face (two parts that touch) wins over one that passes through.
        const score = (lo >= -1e-6 ? 1e6 : 0) + hi;
        if (!best || score > best.score) best = { face: f, x, score };
      }
      if (!best) continue;
      // One hole for one place, from whichever neighbor named the place first.
      if (seen.some(([x]) => Math.hypot(...sub(x, best!.x)) < 0.05)) continue;
      seen.push([best.x]);
      // A tapped hole of the neighbor on the same axis as the line.
      const thread = line.kind === "hole" ? nb.threads?.find((q) => Math.abs(dot(q.d, line.d)) > SQUARE && Math.hypot(...across(sub(q.p, line.p), line.d)) < 0.05) : undefined;
      const spec = specFor(l, { thread, known: nb.known });
      const sig: FaceSig = { c: best.face.c, n: best.face.n, ...(best.face.name ? { name: best.face.name } : {}) };
      const frame = faceFrame(sig);
      const q = toLocal(frame, best.x);
      const pos: V2 = [Math.round(q[0] * 1e6) / 1e6, Math.round(q[1] * 1e6) / 1e6];
      const key = JSON.stringify(spec);
      const group = out.find((g) => g.face.c === best!.face.c && JSON.stringify(g.spec) === key);
      if (group) {
        group.positions.push(pos);
        if (!group.from.includes(nb.id)) group.from.push(nb.id);
      } else out.push({ face: sig, positions: [pos], spec, from: [nb.id] });
    }
  }
  return out;
}
