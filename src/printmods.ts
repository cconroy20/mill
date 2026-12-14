// Changes that make a part print well on a 3D printer, worked out on a copy of the feature list: a teardrop on each
// hole that lies on its side, a 45 degree chamfer in place of a fillet on the bed, a small chamfer on the steep edges of
// the bed, a hole for a heat-set insert in place of each tapped hole, and, in an assembly, a gap at each round fit.
// The part as designed is never changed. Pure module: no DOM, no kernel. The worker builds the plan (printbuild.ts).

import type { EdgeMeta, FaceMeta, MeshData } from "./engine.ts";
import type { ChamferFeature, EdgeSig, Feature, FilletFeature, HoleFeature, V3 } from "./model.ts";
import { cross, dot, patternSources, sub, unit } from "./model.ts";
import { INSERTS } from "./holes.ts";
import { withHoleClearance } from "./printcheck.ts";
import { rotate } from "./assembly.ts";
import type { Quat } from "./assembly.ts";

/** The changes the 3D Print panel can make, each on or off, and the numbers they use. */
export interface PrintChoices {
  /** Holes that lie on their side take a teardrop. */
  teardrop: boolean;
  /** Fillets on the bed become 45 degree chamfers, and the steep edges on the bed take a chamfer of `chamfer` mm. */
  bedEdges: boolean;
  /** Tapped holes become holes for heat-set inserts. */
  inserts: boolean;
  chamfer: number;
  /** Surfaces that lean less than this from the horizontal need support (degrees). */
  angle: number;
  /** Added to the diameter of each hole of the Hole tool (mm). */
  clearance: number;
}

/**
 * One change, or one place left as drawn (with the reason), in words for the panel, under the choice that makes the
 * change (`group`). `key` names the change, so that a build can be tried again without the change.
 */
export interface PrintChange {
  key: string;
  group: "teardrop" | "bed" | "insert" | "clearance";
  text: string;
}

export interface PrintPlan {
  features: Feature[];
  changes: PrintChange[];
  skipped: PrintChange[];
}

/** The id of the chamfer added on the edges of the bed. */
export const BED_CHAMFER = "print-bed-edges";
/** A wall rises steeply from the bed when its normal is within 30 degrees of the horizontal. */
const STEEP = 0.5;
/** Distance (mm) within which a point lies on the bed. */
const ON_BED = 0.01;

/** A length in words in the unit of the window: "4 mm", "0.1575 in". */
export function lengthText(unit: "mm" | "in" = "mm"): (mm: number) => string {
  const trim = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
  return unit === "in" ? (v) => `${trim((v / 25.4).toFixed(4))} in` : (v) => `${trim(v.toFixed(3))} mm`;
}
const mm = lengthText("mm");
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Each base plane by its normal. */
const PLANE_NORMAL: Record<string, V3> = { XY: [0, 0, 1], XZ: [0, 1, 0], YZ: [1, 0, 0] };
const AXIS_DIR: Record<string, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/**
 * Why a later feature would turn the teardrop of a hole away from the top of the print: a turn of the part, a circular
 * pattern about an axis that is not upright, or a mirror in a plane that is not upright. Null if nothing does.
 */
function turnedAfter(features: Feature[], i: number, id: string, up: V3): string | null {
  for (const g of features.slice(i + 1)) {
    if (g.suppressed) continue;
    if (g.type === "orient" || (g.type === "move" && g.angle)) return `${g.name} turns the part afterward`;
    if (g.type === "pattern" && g.kind === "circular" && patternSources(g).includes(id)) {
      if (g.datum) return `${g.name} turns copies about a reference axis`;
      if (Math.abs(dot(AXIS_DIR[g.axis], up)) < 0.9999) return `${g.name} turns copies about an axis that is not upright on the bed`;
    }
    if (g.type === "mirror" && (!g.source || g.source === id)) {
      if (g.datum) return `${g.name} mirrors in a reference plane`;
      if (Math.abs(dot(PLANE_NORMAL[g.plane], up)) > 1e-4) return `${g.name} mirrors in a plane that is not upright on the bed`;
    }
  }
  return null;
}

/** True if a later feature moves the part, so that the edges stored by an earlier feature are not where the part ends up. */
const movedAfter = (features: Feature[], i: number): boolean => features.slice(i + 1).some((g) => !g.suppressed && (g.type === "orient" || g.type === "move"));

/** True for an edge stored by a fillet that lies on the bed: next to a flat face that faces the bed, at the level of the bed. */
function edgeOnBed(e: EdgeSig, down: V3, level: number): boolean {
  if (Math.abs(dot(e.m, down) - level) > ON_BED) return false;
  if (e.adj?.length) return e.adj.some((a) => a.t === "PLANE" && !!a.n && dot(a.n, down) > 0.9999);
  return Math.abs(dot(e.d, down)) < 1e-6;
}

/**
 * The feature list for the print, laid with `down` toward the bed, the bed at `level` along `down`. Changes named in
 * `drop` are left out, each with the reason given there (a change that stopped the part from building).
 */
export function planFeatures(features: Feature[], down: V3, level: number, choices: PrintChoices, drop: Map<string, string> = new Map(), len: (mm: number) => string = mm): PrintPlan {
  const up: V3 = [0 - down[0], 0 - down[1], 0 - down[2]]; // no negative zeros
  const changes: PrintChange[] = [];
  const skipped: PrintChange[] = [];
  const out: Feature[] = [];
  const sideways = Math.sin((choices.angle * Math.PI) / 180);
  const dropped = (key: string, group: PrintChange["group"], name: string): boolean => {
    const why = drop.get(key);
    if (why === undefined) return false;
    skipped.push({ key, group, text: `${name}: left as drawn, since ${why}` });
    return true;
  };
  features.forEach((f, i) => {
    if (f.suppressed) return void out.push(f);
    if (f.type === "hole") {
      let g: HoleFeature = f;
      const n = f.positions.length;
      if (choices.inserts && f.kind === "tapped" && !dropped(`insert:${f.id}`, "insert", f.name)) {
        const z = INSERTS[f.standard === "inch" ? "inch" : "iso"].find((s) => s.id === f.size);
        const key = `insert:${f.id}`;
        if (!z) skipped.push({ key, group: "insert", text: `${f.name}: stays tapped, since the table of inserts has no ${f.thread ?? f.size} insert` });
        else if (!f.throughAll && f.depth < z.length[0]) skipped.push({ key, group: "insert", text: `${f.name}: stays tapped, since the hole is ${len(f.depth)} deep and the shortest ${z.label} insert is ${len(z.length[0])} long` });
        else {
          g = { ...f, kind: "insert", size: z.id, diameter: z.hole, thread: `${z.label} HEAT-SET INSERT` };
          delete g.threadDepth;
          delete g.custom;
          if (g.exprs) {
            const { diameter: _d, ...rest } = g.exprs;
            g.exprs = rest;
          }
          changes.push({ key, group: "insert", text: `${f.name}: ${z.label}, ⌀${len(z.hole)}, ${f.throughAll ? "through" : `${len(f.depth)} deep`}${n > 1 ? ` (${n} holes)` : ""}` });
        }
      }
      // A hole for an insert stays round: the insert holds by the plastic all round.
      if (choices.teardrop && g.kind !== "insert" && Math.abs(dot(unit(f.face.n), down)) < sideways && !dropped(`teardrop:${f.id}`, "teardrop", f.name)) {
        const why = turnedAfter(features, i, f.id, up);
        const key = `teardrop:${f.id}`;
        if (why) skipped.push({ key, group: "teardrop", text: `${f.name}: stays round, since ${why}` });
        else {
          g = { ...g, teardrop: up };
          changes.push({ key, group: "teardrop", text: `${f.name}: ${plural(n, "hole")}, ⌀${len(g.diameter)}` });
        }
      }
      return void out.push(g);
    }
    if (f.type === "fillet" && choices.bedEdges && !f.variable) {
      const onBed = f.edges.filter((e) => edgeOnBed(e, down, level));
      if (!onBed.length || dropped(`fillet:${f.id}`, "bed", f.name)) return void out.push(f);
      if (movedAfter(features, i)) {
        skipped.push({ key: `fillet:${f.id}`, group: "bed", text: `${f.name}: stays round, since a later feature moves the part` });
        return void out.push(f);
      }
      changes.push({ key: `fillet:${f.id}`, group: "bed", text: `${f.name}: ${plural(onBed.length, "rounded edge")} of ${len(f.radius)} become${onBed.length === 1 ? "s a 45° chamfer" : " 45° chamfers"}` });
      const chamfer: ChamferFeature = { id: f.id, type: "chamfer", name: f.name, distance: f.radius, edges: onBed };
      if (onBed.length === f.edges.length) return void out.push(chamfer);
      // The edges on the bed are chamfered first, then the rest are rounded.
      const rest: FilletFeature = { ...f, edges: f.edges.filter((e) => !onBed.includes(e)) };
      return void out.push({ ...chamfer, id: `${f.id}-bed`, name: `${f.name} (bed)` }, rest);
    }
    out.push(f);
  });
  const holes = out.filter((f) => f.type === "hole" && !f.suppressed).length;
  if (choices.clearance && holes) changes.push({ key: "clearance", group: "clearance", text: `${plural(holes, "Hole feature")}: ${len(choices.clearance)} larger on the diameter` });
  return { features: withHoleClearance(out, choices.clearance), changes, skipped };
}

/**
 * The edges on the bed where a wall rises steeply: a flat wall within 30 degrees of upright, or a round wall about an
 * upright center line (a boss, or a hole that opens on the bed). The first layers of a print spread out a little at
 * these edges (elephant's foot), which a small chamfer takes up.
 */
export function bedEdges(faces: FaceMeta[], edges: EdgeMeta[], down: V3, level: number): EdgeMeta[] {
  const at = (p: V3) => Math.abs(dot(p, down) - level) <= ON_BED;
  const upright = faces.filter((f) => f.axis && Math.abs(dot(f.axis.d, down)) > 0.9999);
  const bedFace = (a: { t: string; n?: V3 }) => a.t === "PLANE" && !!a.n && dot(a.n, down) > 0.9999;
  return edges.filter((e) => {
    if (e.seam || !at(e.a) || !at(e.b) || !at(e.m) || e.adj.length !== 2) return false;
    const k = e.adj.findIndex(bedFace);
    if (k < 0) return false;
    const wall = e.adj[1 - k];
    if (wall.t === "PLANE") return !!wall.n && Math.abs(dot(wall.n, down)) < STEEP;
    if (wall.t !== "CYLINDRE") return false;
    // The round wall about an upright line that the edge runs around.
    return upright.some((f) => {
      const rel = sub(e.m, f.axis!.p);
      const off = sub(rel, [f.axis!.d[0] * dot(rel, f.axis!.d), f.axis!.d[1] * dot(rel, f.axis!.d), f.axis!.d[2] * dot(rel, f.axis!.d)]);
      return Math.abs(Math.hypot(...off) - f.axis!.r) < 1e-3 * (1 + f.axis!.r);
    });
  });
}

/** The edge as a chamfer stores it. */
export const sigOf = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, ...(e.name ? { name: e.name } : {}) });

/** The plan with a chamfer of `distance` on the edges, at the end of the feature list. */
export function withBedChamfer(plan: PrintPlan, edges: EdgeMeta[], distance: number, len: (mm: number) => string = mm): PrintPlan {
  if (!edges.length || !(distance > 0)) return plan;
  const f: ChamferFeature = { id: BED_CHAMFER, type: "chamfer", name: "Edges on the bed", distance, edges: edges.map(sigOf) };
  return { features: [...plan.features, f], changes: [...plan.changes, { key: "bed", group: "bed", text: `${plural(edges.length, "steep edge")}: a chamfer of ${len(distance)}` }], skipped: plan.skipped };
}

/**
 * The change to leave out when the feature `failed` did not build: the change made at that feature, or else the last
 * change made before it. Null if no change comes before the feature (the part does not build as designed either).
 */
export function changeAt(plan: PrintPlan, failed: string): string | null {
  if (failed === BED_CHAMFER) return "bed";
  const keyOf = (id: string): string[] => {
    const base = id.endsWith("-bed") ? id.slice(0, -4) : id;
    return plan.changes.filter((c) => c.key.endsWith(`:${base}`)).map((c) => c.key);
  };
  const at = plan.features.findIndex((f) => f.id === failed);
  for (let i = at; i >= 0; i--) {
    const keys = keyOf(plan.features[i].id);
    if (keys.length) return keys[keys.length - 1];
  }
  return null;
}

// ---------- fits in an assembly ----------

/** A round face of a built part: the center line (a point and a unit direction), the radius, how far the face runs along the line, and which way the face looks. */
export interface RoundFace {
  face: number;
  p: V3;
  d: V3;
  r: number;
  t0: number;
  t1: number;
  /** The wall of a hole (the face looks toward the center line), as opposed to the outside of a shaft. */
  bore: boolean;
}

/** The round faces of a built part, with the length of each along its center line from the triangles of the mesh. */
export function roundFaces(faces: FaceMeta[], mesh: MeshData | null): RoundFace[] {
  if (!mesh) return [];
  const groups = new Map(mesh.faceGroups.map((g) => [g.faceId, g]));
  const out: RoundFace[] = [];
  for (const f of faces) {
    if (!f.axis || !(f.axis.r > 0)) continue;
    const g = groups.get(f.id);
    if (!g) continue;
    const { p, d, r } = f.axis;
    let t0 = Infinity;
    let t1 = -Infinity;
    for (let i = g.start; i < g.start + g.count; i++) {
      const v = 3 * mesh.indices[i];
      const t = (mesh.positions[v] - p[0]) * d[0] + (mesh.positions[v + 1] - p[1]) * d[1] + (mesh.positions[v + 2] - p[2]) * d[2];
      if (t < t0) t0 = t;
      if (t > t1) t1 = t;
    }
    if (!(t1 - t0 > 1e-6)) continue;
    // The face looks away from the center line on a shaft and toward the line in a hole.
    const rel = sub(f.c, p);
    const out0 = sub(rel, [d[0] * dot(rel, d), d[1] * dot(rel, d), d[2] * dot(rel, d)]);
    out.push({ face: f.id, p, d, r, t0, t1, bore: dot(out0, f.n) < 0 });
  }
  return out;
}

/** A placed part for the search for fits: where the part is, whether the part is printed, and its round faces. */
export interface FitPlacement {
  inst: string;
  part: string;
  name: string;
  pos: V3;
  quat: Quat;
  printed: boolean;
  rounds: RoundFace[];
}

/**
 * The cut that loosens a fit, in the coordinates of the part: the bore is cut out to radius `r` (a cylinder), or with
 * `shaft` the shaft of that radius is turned down to radius `r` (a tube), along the center line from t0 to t1.
 */
export interface FitCut {
  p: V3;
  d: V3;
  t0: number;
  t1: number;
  r: number;
  shaft?: number;
}

export interface Fit {
  key: string;
  /** The face of the changed part that the cut follows. */
  face: number;
  bore: { inst: string; name: string; r: number };
  shaft: { inst: string; name: string; r: number };
  /** The gap between the two faces now (mm on the radius; below zero for a press fit). */
  gap: number;
  /** The part that is changed, and the cut. */
  part: string;
  side: "bore" | "shaft";
  cut: FitCut;
}

/** The faces fitSteps handles between pauses. */
const STEP = 2000;

/**
 * The round fits between placed parts that are tighter than `gap` (mm, the gap wanted between the faces): a hole and a
 * shaft on one center line, of nearly one radius (the shaft at most 10 percent larger), that overlap along the line. At
 * least one of the two parts is printed. The printed bore is cut larger; where only the shaft is printed, the shaft
 * is turned down. Each fit is found once.
 */
export function findFits(placed: FitPlacement[], gap: number): Fit[] {
  const steps = fitSteps(placed, gap);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * The search of findFits in steps: the search pauses (yields) after each STEP faces, so that a caller can spread the
 * search of a large assembly over time and keep the window responsive. The value at the end is the fits.
 */
export function* fitSteps(placed: FitPlacement[], gap: number): Generator<void, Fit[], void> {
  // A count of the faces handled, for the pauses.
  let n = 0;
  interface World {
    at: FitPlacement;
    f: RoundFace;
    p: V3;
    d: V3;
    t0: number;
    t1: number;
  }
  const all: World[] = [];
  for (const at of placed) {
    for (const f of at.rounds) {
      const p = add3(rotate(at.quat, f.p), at.pos);
      const d = unit(rotate(at.quat, f.d));
      all.push({ at, f, p, d, t0: f.t0, t1: f.t1 });
      if (++n % STEP === 0) yield;
    }
  }
  // The faces grouped by the line they lie on: by direction (either way along the line) and by the point of the line
  // nearest the origin, each rounded. Neighboring cells are searched as well.
  const cell = 0.5;
  const lineKey = (d: V3, q: V3, dq: V3 = [0, 0, 0]): string => `${d.map((v) => Math.round(v * 1e3)).join(",")}|${q.map((v, k) => Math.round(v / cell) + dq[k]).join(",")}`;
  const canon = (d: V3): V3 => {
    const k = Math.abs(d[0]) > 1e-9 ? 0 : Math.abs(d[1]) > 1e-9 ? 1 : 2;
    return d[k] < 0 ? [-d[0], -d[1], -d[2]] : d;
  };
  const foot = (p: V3, d: V3): V3 => sub(p, [d[0] * dot(p, d), d[1] * dot(p, d), d[2] * dot(p, d)]);
  const grid = new Map<string, World[]>();
  for (const w of all) {
    if (++n % STEP === 0) yield;
    if (w.f.bore) continue;
    const d = canon(w.d);
    const key = lineKey(d, foot(w.p, d));
    const list = grid.get(key);
    if (list) list.push(w);
    else grid.set(key, [w]);
  }
  const fits: Fit[] = [];
  const near: V3[] = [];
  for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) near.push([a, b, c]);
  for (const bore of all) {
    if (++n % STEP === 0) yield;
    if (!bore.f.bore) continue;
    const d = canon(bore.d);
    const q = foot(bore.p, d);
    const seen = new Set<World>();
    for (const dq of near) {
      for (const shaft of grid.get(lineKey(d, q, dq)) ?? []) {
        if (seen.has(shaft) || shaft.at.inst === bore.at.inst) continue;
        seen.add(shaft);
        if (!bore.at.printed && !shaft.at.printed) continue;
        const r = bore.f.r;
        const s = shaft.f.r;
        if (!(s <= r * 1.1 && r - s < gap - 1e-6)) continue;
        if (Math.abs(dot(bore.d, shaft.d)) < 1 - 1e-6) continue;
        const off = sub(shaft.p, bore.p);
        const across = sub(off, [bore.d[0] * dot(off, bore.d), bore.d[1] * dot(off, bore.d), bore.d[2] * dot(off, bore.d)]);
        if (Math.hypot(...across) > 0.01 + 1e-4 * r) continue;
        // The two faces overlap along the line: the span of the shaft, measured along the line of the bore from the
        // point of the bore (a turn keeps lengths, so the spans of the part hold in place).
        const k = dot(shaft.d, bore.d) > 0 ? 1 : -1;
        const base = dot(off, bore.d);
        const s0 = base + k * shaft.t0;
        const s1 = base + k * shaft.t1;
        const lo = Math.max(bore.t0, Math.min(s0, s1));
        const hi = Math.min(bore.t1, Math.max(s0, s1));
        if (hi - lo < 0.1) continue;
        const side = bore.at.printed ? "bore" : "shaft";
        const cut: FitCut = side === "bore" ? { p: bore.f.p, d: bore.f.d, t0: bore.f.t0, t1: bore.f.t1, r: s + gap } : { p: shaft.f.p, d: shaft.f.d, t0: shaft.f.t0, t1: shaft.f.t1, r: Math.max(r - gap, s * 0.5), shaft: s };
        fits.push({
          key: `${bore.at.inst}:${bore.f.face}|${shaft.at.inst}:${shaft.f.face}`,
          bore: { inst: bore.at.inst, name: bore.at.name, r },
          shaft: { inst: shaft.at.inst, name: shaft.at.name, r: s },
          face: side === "bore" ? bore.f.face : shaft.f.face,
          gap: r - s,
          part: side === "bore" ? bore.at.part : shaft.at.part,
          side,
          cut,
        });
      }
    }
  }
  return fits;
}

/** The cuts each part needs for the fits, by part id: one cut for each face, the largest change where fits share a face. */
export function cutsByPart(fits: Fit[]): Map<string, FitCut[]> {
  const byFace = new Map<string, { part: string; cut: FitCut }>();
  for (const fit of fits) {
    const face = `${fit.part}:${fit.face}`;
    const was = byFace.get(face);
    const more = !was || (fit.side === "bore" ? fit.cut.r > was.cut.r : fit.cut.r < was.cut.r);
    if (more) byFace.set(face, { part: fit.part, cut: fit.cut });
  }
  const out = new Map<string, FitCut[]>();
  for (const { part, cut } of byFace.values()) out.set(part, [...(out.get(part) ?? []), cut]);
  return out;
}

const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** A unit vector square to `d`. */
export function across(d: V3): V3 {
  return unit(cross(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
}
