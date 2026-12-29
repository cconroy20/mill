// A SolidWorks part as Mill features: the feature tree of the part (tree.ts) replayed through the Mill engine, one
// feature at a time, and checked against the solid that SolidWorks stored in the file.
//
// A feature of the tree becomes the Mill feature that builds the same geometry:
//   sketch               profile: closed chains of lines and arcs as a path, full circles as circles, on a face of
//                        the part as built so far or on a base plane with an offset
//   extrude, cut         extrude by D1, with the end condition and direction read from the file; where the caps
//                        that survive in the stored solid lie elsewhere, the caps settle the direction. Where the end
//                        condition is not found, each choice is built and the one kept adds material only where the
//                        stored solid has material, or takes material only where the stored solid has none
//   revolve              revolve about the centerline of the profile, when that line is an axis of the profile plane
//   fillet, chamfer      the edges named by their two faces, found through the names Mill gives the faces. SolidWorks
//                        rolls a blend over a face narrower than the blend, which the kernel cannot do; an edge whose
//                        blend fails so is left out when the stored solid holds no face of that blend
// Reference geometry (planes, points, axes, coordinate systems) and folders add nothing to the solid and are passed
// over. A suppressed feature is carried over suppressed, or left out when Mill cannot read it. Any other feature stops
// the replay.
//
// The faces of the part carry names in both programs, and the two schemes map one to one: the side face that the
// sketch entity k swept for feature F (FACE_ID 74, F, k) is the face Mill names F.s0.gk, the caps (40, F, 0 or 1) are
// F.start and F.end, and fillet face n (72, F, n) is the face that Mill names after edge n of the fillet.
import { Engine, topoOf } from "../engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../engine.ts";
import { K, R, collectGarbage } from "../kernel/index.ts";
import { add, baseFrame, bulgeThrough, cross, dot, frameOf, norm, projectEdge, scale, sub, toLocal, turnedFrame, unit } from "../model.ts";
import type { BodyScope, ChamferFeature, EdgeSig, ExtrudeFeature, FaceSig, FilletPoint, Feature, Frame, HelixFeature, PathPoint, PathSegment, PlaneRef, Profile, SheetFeature, SketchFeature, SweepFeature, V2, V3 } from "../model.ts";
import { liveConfig, readStream } from "./container.ts";
import { solidFaces } from "./faces.ts";
import type { NamePart, SolidFace, SolidFaces } from "./faces.ts";
import { sldprtToStep } from "./index.ts";
import { chainHelices } from "./helix.ts";
import type { HelixChain, HelixPiece } from "./helix.ts";
import { bendRadii, chainOf, planeShifts, sheetSettings } from "./sheet.ts";
import { readTree } from "./tree.ts";
import { axisPlanes, millSpacing, stepAngles, turnsOfPairs } from "./turn.ts";
import { MeshTree, meshVolume } from "./meshgap.ts";
import type { TriMesh } from "./meshgap.ts";
import type { FacePair, Turn } from "./turn.ts";
import type { SwEdge, SwFaceName, SwFeature, SwFrame, SwSegment, SwSketch, SwTree } from "./tree.ts";

export interface FeatureImport {
  /** The Mill features, in order. */
  features: Feature[];
  /** The first feature that could not be carried over, and why; absent when every feature was. */
  failed?: { name: string; reason: string };
  /** Volumes in mm3: of the stored solid, of the rebuilt part, and of their symmetric difference (NaN after a stop at a feature, not measured). */
  target: number;
  volume: number;
  difference: number;
  /** True when the rebuilt part matches the stored solid. */
  ok: boolean;
  /** How each extrude, cut and revolve was settled, for the log. */
  notes: string[];
}

/** The rebuilt part matches the stored solid when the symmetric difference is below this share of its volume. */
export const MATCH = 1e-5;
/** The most that a sample point of a face may lie from the other solid, for a part with a sweep along a helix (mm). */
const HELIX_POINTS = 0.005;

/** A way to carry a feature over; `other` marks the opposite of the direction read from the file. */
type Version = { label: string; feature: Feature; other?: boolean };
/** `outside` and `missing` are measured only when the trial needs them (see `trial`); the other is left undefined. */
type Trial = { wrong: number; right: number; outside?: number; missing?: number };

/** The faces of one Hole Wizard hole or slot in the stored solid, by the number the feature gave each face. */
type HoleInst = { wrap: NamePart[]; i: number; faces: Map<number, SolidFace> };
/** What the stored faces of one hole say of it: the bore, the second end of a slot, the drill point or bottom, the countersink or counterbore. */
type HoleSpec = { kind: "simple" | "counterbore" | "countersink"; bore: SolidFace; slot?: SolidFace; point?: SolidFace; csk?: SolidFace; cb?: SolidFace; floor?: SolidFace; top: SolidFace; inst: HoleInst };

type Kind = "sketch" | "extrude" | "cut" | "revolve" | "revcut" | "fillet" | "varfillet" | "chamfer" | "hole" | "lpattern" | "cpattern" | "draft" | "rib" | "shell" | "moveface" | "move" | "mirror" | "bodymirror" | "combine" | "deletebodies" | "splitbody" | "helix" | "composite" | "sweep" | "sweepcut" | "imported" | "sheetset" | "sheetflange" | "sheetbend" | "skip" | "other";

export function kindOf(f: SwFeature, naming: Set<number>, tree: SwTree, holes: Set<number>, folded: Set<number>): Kind {
  const c = f.record.cls;
  const n = f.record.name;
  if (folded.has(f.record.id)) return "skip";
  // An imported body: the stored solid is the geometry, and no feature rebuilds it. The record of the body as converted
  // has a class the reader cannot name; it follows the base body and has nothing of its own.
  const at = tree.features.indexOf(f);
  if (c.startsWith("#") && at > 0 && tree.features[at - 1].record.cls === "moBaseBody_c" && !f.sketches.length && !Object.keys(f.params).length) return "imported";
  // The base body record itself, named for the import (Imported1, Imported-1-solid1, the German Importiert).
  if (c === "moBaseBody_c" && /^import/i.test(n)) return "imported";
  if (tree.planes.has(f.record.id) || /^Plane\d+$/.test(n)) return "skip";
  // A 3D sketch (a set of connection points or a path) adds nothing to the solid by itself.
  if (c === "moProfileFeature_c" || c === "mo3DProfileFeature_c" || /^(3D)?Sketch\d+$/.test(n)) return "sketch";
  if (/HoleWzd/.test(c) || holes.has(f.record.id)) return "hole";
  if (c === "VarFillet_c" || /^VarFillet\d+$/.test(n)) return "varfillet";
  if (c === "Fillet_c" || /^Fillet\d+$/.test(n)) return "fillet";
  if (c === "Chamfer_c" || /^Chamfer\d+$/.test(n)) return "chamfer";
  if (c === "moRevCut_c" || /^Cut-Revolve\d+$/.test(n)) return "revcut";
  if (c === "moRevolution_c" || /^(Boss-)?Revolve\d+$/.test(n)) return "revolve";
  // Helices, the composite curve that joins them, and the sweeps along them.
  if (c === "moHelix_c" || /^Helix\/Spiral\d+$/.test(n) || /^Helix\d+$/.test(n)) return "helix";
  if (c === "moCompositeCurve_c" || /^CompCurve\d+$/.test(n)) return "composite";
  if (c === "moSweepCut_c" || /^Cut-Sweep\d+$/.test(n)) return "sweepcut";
  if (c === "moSweep_c" || /^(Boss-)?Sweep\d+$/.test(n)) return "sweep";
  if (c === "moCutThin_c" || /^Cut-Extrude-Thin\d+$/.test(n)) return "cut";
  if (c === "moBossThin_c" || /^(Boss-)?Extrude-Thin\d+$/.test(n)) return "extrude";
  // Among the extrudes the record itself tells a cut from a boss, whatever the name (a feature the user renamed, or a
  // cut named Extrude).
  if (/^mo(Extrusion|ICE|Cut|Boss)_c$/.test(c) && f.record.word !== undefined) {
    if ((f.record.word & 0xff) === 0xca) return "cut";
    if ((f.record.word & 0xff) === 0x40) return "extrude";
  }
  if (c === "moCut_c" || /^Cut-Extrude\d+$/.test(n)) return "cut";
  if (/^mo(Extrusion|ICE)_c$/.test(c) || /^(Boss-)?Extrude\d+$/.test(n)) return "extrude";
  // Sheet metal: the settings records and the flange and bends read (see sheetFlange); the flat state, which only
  // shows the sheet unfolded, and the derived bends that a mirror makes (the mirror replays their sources) add nothing.
  if (c === "moTemplateSheetMetal_c" || c === "moSheetMetal_c") return "sheetset";
  if (c === "moSMBaseFlange_c") return "sheetflange";
  if (c === "moSketchBend_c") return "sheetbend";
  if (c === "moOneBend_c" || c === "moTemplateFlatPattern_c" || c === "moFlatPattern_c" || c === "moUiBend_c") return "skip";
  if (c === "moLPattern_c" || /^LPattern\d+$/.test(n)) return "lpattern";
  if (c === "moCirPattern_c" || /^CirPattern\d+$/.test(n)) return "cpattern";
  // A mirror of bodies whose record says which body each copy mirrors; otherwise read as a mirror of the features whose
  // faces it copies.
  if (c === "moMirrorSolid_c" && f.bodies?.pairs) return "bodymirror";
  if (c === "moMirrorPattern_c" || /^Mirror\d+$/.test(n)) return "mirror";
  if (c === "moRib_c" || /^Rib\d+$/.test(n)) return "rib";
  if (c === "moDraft_c" || /^Draft\d+$/.test(n)) return "draft";
  if (c === "moShell_c" || /^Shell\d+$/.test(n)) return "shell";
  if (c === "moMoveCopyBody_c" || /^Body-Move\/Copy\d+$/.test(n)) return "move";
  // Combine bodies: read when the record lists the bodies; otherwise passed over (the final volume check catches a
  // combine that mattered).
  if (c === "moCombineBodies_c" || /^Combine\d+$/.test(n)) return f.bodies ? "combine" : "skip";
  // Body-Delete/Keep: the record lists the versions it removes (a delete; how a keep is stored is not known).
  if (c === "moDeleteBody_c" || /^Body-Delete\/Keep\s*\d*$/.test(n)) return f.bodies ? "deletebodies" : "skip";
  // Split Body: the record lists the versions it makes; a Split Line is another class.
  if (c === "moSplit_c" || /^Split\d+$/.test(n)) return f.bodies ? "splitbody" : "skip";
  if (c === "moMoveFace_c" || /^Move Face\d+$/.test(n)) return "moveface";
  // Reference geometry, folders, annotations, cosmetic threads and the freeze bar add nothing to the solid.
  if (/Plane|Folder|Cabinet|Origin|RefPoint|RefAxis|CoordSys|CosmeticThread|LockFeature|PLine|Attribute|Sensor|Light|Camera|Comment|Note|Eqn|NativeConfigurationTable/.test(c)) return "skip";
  // A feature of a class the reader could not name: passed over when it makes no face of the solid (the gate at the
  // end catches a feature that changed the solid all the same).
  if (c.startsWith("#") && !naming.has(f.record.id)) return "skip";
  return "other";
}

const nameKey = (n: SwFaceName): string => `${n.feature}:${n.values.join(",")}` + (n.inner ? `(${nameKey(n.inner)})` : "");

class Fail extends Error {}

/** What a feature of the tree became in Mill, so that later features can name its faces. */
interface Made {
  id: string;
  kind: Kind;
  /** Side faces: the Mill face name (without the feature id) of each sketch entity. */
  sides?: Map<number, string>;
  /** Fillet and chamfer faces: the Mill face name of each face of the feature, by SolidWorks name. */
  faces?: Map<string, string>;
  /** The profile was read from the end cap of the stored solid: the start cap of Mill is the end cap of the file. */
  contour?: true;
  /** A pattern: copy k of a face is the face of the source named with @k. */
  pattern?: true;
  /** A mirror of features: face copies are the faces of the source with ~m. */
  mirror?: true;
  /** A split of a body: the cut faces are id.cut0 and id.cut1. */
  split?: true;
  /** A mirror: the Mill mirror feature that copies each feature (by SolidWorks feature id) that this mirror copies. */
  copies?: Map<number, string>;
  /** The faces of a mirror copy made as a stored copy of one feature: the name of the source face, then this. */
  suffix?: string;
}

/**
 * The SolidWorks sketch as Mill shapes in the Mill frame; `sides` maps entity ids to the name of the swept face.
 * Exported for the tests.
 */
export function profilesOf(sk: SwSketch, sw: SwFrame, mill: Frame, swept: Set<number>, thin?: [number, number], rib?: { dir: V3; depth: number; align?: boolean }, opposite = false, all = false, flipLines?: Set<number>): { profiles: Profile[]; sides: Map<number, string> } {
  const world = (p: V2): V3 => add(sw.o, add(scale(sw.x, p[0]), scale(sw.y, p[1])));
  const local = (p: V2): V2 => toLocal(mill, world(p));
  const tol = 1e-6;
  // The SolidWorks plane must be the Mill plane.
  const off = dot(sub(sw.o, mill.o), mill.n);
  if (Math.abs(Math.abs(dot(sw.n, mill.n)) - 1) > 1e-9 || Math.abs(off) > 1e-6 * (1 + Math.hypot(...sw.o))) throw new Fail(`${sk.name} lies off the plane chosen for the profile`);
  const sides = new Map<number, string>();
  const profiles: Profile[] = [];
  const pt = (i: number): V2 => {
    const p = sk.points[i];
    if (!p) throw new Fail(`${sk.name} refers to a point the reader could not place`);
    return p;
  };
  // Separate points at one place (the ends of entities that meet without sharing a point) count as one point: the
  // first of them in the order of the records.
  const same = new Map<number, number>();
  const firsts: number[] = [];
  sk.points.forEach((p, i) => {
    if (!p) return;
    const q = firsts.find((j) => Math.hypot(sk.points[j]![0] - p[0], sk.points[j]![1] - p[1]) < tol * (1 + Math.hypot(p[0], p[1])));
    if (q === undefined) firsts.push(i);
    else same.set(i, q);
  });
  const one = (i: number) => same.get(i) ?? i;
  const placed = (i: number) => !!sk.points[i];
  // Lines and arcs that can bound regions: drawn (not construction), with two distinct ends at points the reader placed.
  const drawn = sk.segments
    .filter((g) => !g.construction)
    .map((g) => (g.kind === "arc" ? { ...g, a: one(g.a), b: one(g.b), c: one(g.c) } : { ...g, a: one(g.a), b: one(g.b) }))
    .filter((g) => !(g.kind === "line" && g.a === g.b))
    .filter((g) => swept.has(g.id) || (placed(g.a) && placed(g.b) && (g.kind === "line" || placed(g.c))));
  // An entity drawn twice over the same ends bounds one edge: keep one copy, the copy that swept a face if one did.
  const copies = new Map<string, SwSegment>();
  for (const g of drawn) {
    const [a, b] = g.kind === "arc" && !g.ccw ? [g.b, g.a] : [g.a, g.b];
    const key = g.kind === "line" ? `l${Math.min(a, b)},${Math.max(a, b)}` : `a${a},${b},${g.c}`;
    const had = copies.get(key);
    // When neither swept a face, the copy not marked `stale` stands (an old edge left in the sketch under the live one).
    if (!had || (!swept.has(had.id) && swept.has(g.id)) || (!swept.has(had.id) && !!had.stale && !g.stale)) copies.set(key, g);
  }
  let segs = [...copies.values()];
  const full = (g: SwSegment) => g.kind === "arc" && g.a === g.b;
  // A line that swept a face of the stored solid but names a point the reader could not place (an out-of-date record):
  // its unplaced end is the nearest loose end of the outline of the other segments.
  const oneEnd = (g: SwSegment) => g.kind === "line" && swept.has(g.id) && placed(g.a) !== placed(g.b);
  if (segs.some(oneEnd)) {
    const good = segs.filter((g) => (!g.stale || swept.has(g.id)) && !full(g) && placed(g.a) && placed(g.b) && (g.kind === "line" || placed(g.c)));
    const deg = new Map<number, number>();
    for (const g of good) for (const v of [g.a, g.b]) deg.set(v, (deg.get(v) ?? 0) + 1);
    const loose = [...deg].filter(([, d]) => d === 1).map(([v]) => v);
    const taken = new Set<number>();
    segs = segs.map((g) => {
      if (!oneEnd(g)) return g;
      const known = placed(g.a) ? g.a : g.b;
      let best = -1;
      for (const v of loose)
        if (v !== known && !taken.has(v) && (best < 0 || Math.hypot(pt(v)[0] - pt(known)[0], pt(v)[1] - pt(known)[1]) < Math.hypot(pt(best)[0] - pt(known)[0], pt(best)[1] - pt(known)[1]))) best = v;
      if (best < 0) return g;
      taken.add(best).add(known);
      return placed(g.a) ? { ...g, b: best } : { ...g, a: best };
    });
  }
  // Entities marked as seldom bounding a region (`stale`) are left out, unless one swept a face of the stored solid.
  let fresh = segs.filter((g) => !g.stale || swept.has(g.id));
  if (thin || rib) return { profiles: thinBands(sk, fresh.filter((g) => !full(g)), pt, local, thin ?? [0, 0], sides, rib && { dir: [dot(rib.dir, mill.x), dot(rib.dir, mill.y)], depth: rib.depth, align: rib.align }, flipLines), sides };
  const circles = fresh.filter(full);
  const degrees = (gs: SwSegment[]) => {
    const deg = new Map<number, number>();
    for (const g of gs) for (const v of [g.a, g.b]) deg.set(v, (deg.get(v) ?? 0) + 1);
    return deg;
  };
  // Take away the loose ends: a segment with an end that no other segment shares bounds no region.
  const prune = (gs: SwSegment[]) => {
    for (let changed = true; changed; ) {
      const deg = degrees(gs);
      const keep = gs.filter((g) => deg.get(g.a)! > 1 && deg.get(g.b)! > 1);
      changed = keep.length !== gs.length;
      gs = keep;
    }
    return gs;
  };
  // A line through the loose end of another segment (a T: the outline closes on part of the line, and the rest of the
  // line runs on past it), split there. The piece whose two ends other segments share keeps the id of the line; the
  // piece that runs on bounds no region, and the pruning takes it away.
  const splitTees = (gs: SwSegment[]): SwSegment[] => {
    const deg = new Map<number, number>();
    for (const g of gs) if (!full(g)) for (const v of [g.a, g.b]) deg.set(v, (deg.get(v) ?? 0) + 1);
    const loose = [...deg].filter(([v, d]) => d === 1 && placed(v)).map(([v]) => v);
    let id = Math.max(0, ...sk.segments.map((g) => g.id)) + 1 + 2 * sk.segments.length;
    const out: SwSegment[] = [];
    for (const g of gs) {
      if (g.kind !== "line" || !placed(g.a) || !placed(g.b)) {
        out.push(g);
        continue;
      }
      const [a, b] = [pt(g.a), pt(g.b)];
      const ab: V2 = [b[0] - a[0], b[1] - a[1]];
      const len2 = ab[0] * ab[0] + ab[1] * ab[1];
      const cuts: { t: number; v: number }[] = [];
      for (const v of loose) {
        if (v === g.a || v === g.b) continue;
        const p = pt(v);
        const t = ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / len2;
        const off = Math.abs((p[0] - a[0]) * ab[1] - (p[1] - a[1]) * ab[0]) / Math.sqrt(len2);
        if (t > 1e-6 && t < 1 - 1e-6 && off < tol * (1 + Math.hypot(p[0], p[1]))) cuts.push({ t, v });
      }
      if (!cuts.length) {
        out.push(g);
        continue;
      }
      const at = [g.a, ...cuts.sort((x, y) => x.t - y.t).map((c) => c.v), g.b];
      const pieces: SwSegment[] = at.slice(1).map((v, k) => ({ ...g, a: at[k], b: v, id: id++ }));
      const shared = (v: number) => gs.some((h) => h !== g && !full(h) && (h.a === v || h.b === v));
      // The ends of the line count where another segment meets them; the cut points always do.
      (pieces.find((q) => (q.a !== g.a || shared(g.a)) && (q.b !== g.b || shared(g.b))) ?? pieces[0]).id = g.id;
      out.push(...pieces);
    }
    return out;
  };
  {
    const teed = splitTees(fresh);
    segs = [...segs.filter((g) => !fresh.includes(g)), ...teed];
    fresh = teed;
  }
  let open = prune(fresh.filter((g) => !full(g)));
  const outline = segs.filter((g) => !full(g) && swept.has(g.id));
  if ([...degrees(open).values()].some((d) => d > 2) || (!open.length && outline.length)) {
    // Where three or more segments meet, SolidWorks extruded some of the regions only. The outline is then the
    // segments that swept faces; a face that a later feature took away leaves a gap, closed by the shortest way
    // through the other segments, those marked `stale` last.
    const others = segs.filter((g) => !full(g) && !swept.has(g.id));
    const closed = closeGaps(outline, others.filter((g) => !g.stale), pt) ?? closeGaps(outline, others, pt);
    open = closed ?? prune(open.filter((g) => [g.a, g.b].every((v) => degrees(open).get(v)! <= 2) || swept.has(g.id)));
  }
  // A segment that swept a face of the stored solid but bounds no region of the segments kept: its region closes
  // through segments marked `stale` (the shared side of two rectangles drawn side by side, say). The gaps close as
  // above, and the regions found before stay.
  const lost = outline.filter((g) => !open.includes(g));
  if (lost.length) {
    const others = segs.filter((g) => !full(g) && !open.includes(g) && !lost.includes(g));
    const closed = closeGaps(lost, others.filter((g) => !g.stale), pt) ?? closeGaps(lost, others, pt);
    if (closed && ![...degrees([...open, ...closed]).values()].some((d) => d > 2)) open = [...open, ...closed];
  }
  if (!open.length) {
    // No closed outline at all: the gaps of the outline drawn close through the segments marked `stale` (an edge drawn
    // again over the same two points, say).
    const kept = fresh.filter((g) => !full(g));
    const others = segs.filter((g) => !full(g) && !kept.includes(g));
    // Last, through construction lines and arcs (edges of the part brought into the sketch and set to construction,
    // say), each with an id of its own past those of the sketch.
    const top = Math.max(0, ...sk.segments.map((g) => g.id)) + 1;
    const guides: SwSegment[] = sk.segments
      .filter((g) => g.construction && !g.stale)
      .map((g, k) => (g.kind === "arc" ? { ...g, id: top + k, a: one(g.a), b: one(g.b), c: one(g.c) } : { ...g, id: top + k, a: one(g.a), b: one(g.b) }))
      .filter((g) => g.a !== g.b && placed(g.a) && placed(g.b) && (g.kind === "line" || placed(g.c)));
    let closed = kept.length ? closeGaps(kept, others, pt) ?? closeGaps(kept, [...others, ...guides], pt) : null;
    if (!closed && kept.length) {
      // Construction lines that close the regions the drawn lines leave open (the walls of notches drawn from the edge
      // of the part, where the lines along the edge run on past the notch): the regions are the loops of the drawn and
      // construction lines together, and the stubs that run on bound none.
      const loops = prune([...kept, ...guides]);
      if (loops.length && loops.some((g) => guides.includes(g)) && ![...degrees(loops).values()].some((d) => d > 2)) closed = loops;
    }
    // Lines of which none swept a face of the stored solid, in a feature that swept faces elsewhere (its circles), cut
    // nothing, and nothing closes them.
    if (!closed && kept.length && (!swept.size || kept.some((g) => swept.has(g.id)))) {
      // Last of all, short gaps between loose ends close with straight lines: the records of the edges there point at
      // points the sketch no longer holds. A gap may be at most a quarter of the outline.
      const len = (a: number, b: number) => Math.hypot(pt(a)[0] - pt(b)[0], pt(a)[1] - pt(b)[1]);
      const loose = [...degrees(kept)].filter(([, d]) => d === 1).map(([v]) => v);
      const total = kept.reduce((t, g) => t + len(g.a, g.b), 0);
      const bridges: SwSegment[] = [];
      const left = new Set(loose);
      while (left.size >= 2) {
        let best: [number, number, number] | null = null;
        for (const a of left) for (const b of left) if (a < b && (!best || len(a, b) < best[2])) best = [a, b, len(a, b)];
        if (!best || best[2] > 0.25 * total || best[2] < 1e-9) break;
        bridges.push({ kind: "line", id: top + sk.segments.length + bridges.length, a: best[0], b: best[1], construction: false });
        left.delete(best[0]);
        left.delete(best[1]);
      }
      if (!left.size && bridges.length && ![...degrees([...kept, ...bridges]).values()].some((d) => d > 2)) closed = [...kept, ...bridges];
    }
    if (closed) open = prune(closed);
  }
  if (open.length && swept.size) {
    // Separate outlines of one sketch: a feature extrudes the outlines whose entities swept faces of its own and leaves
    // the others to the feature that made them (two bosses on one sketch).
    const comp: SwSegment[][] = [];
    for (const g of open) {
      const hit = comp.filter((c) => c.some((h) => [h.a, h.b].some((v) => v === g.a || v === g.b)));
      const merged = [g, ...hit.flat()];
      for (const c of hit) comp.splice(comp.indexOf(c), 1);
      comp.push(merged);
    }
    const mine = comp.filter((c) => c.some((g) => swept.has(g.id)));
    if (!all && mine.length && mine.length < comp.length) open = mine.flat();
  }
  // A feature that makes several bodies extrudes every outline: one profile each.
  const groups: SwSegment[][] = [];
  if (all && open.length) {
    for (const g of open) {
      const hit = groups.filter((c) => c.some((h) => [h.a, h.b].some((v) => v === g.a || v === g.b)));
      const merged = [g, ...hit.flat()];
      for (const c of hit) groups.splice(groups.indexOf(c), 1);
      groups.push(merged);
    }
  } else if (open.length) groups.push(open);
  for (const open of groups) {
    const used = new Set<number>();
    for (const g of open) used.add(g.a).add(g.b);
    const maxId = Math.max(...open.map((g) => g.id));
    const pid = (i: number) => maxId + 1 + i;
    const pts: PathPoint[] = [...used].map((i) => {
      const q = local(pt(i));
      return { id: pid(i), x: q[0], y: q[1] };
    });
    const out: PathSegment[] = open.map((g) => {
      const s: PathSegment = { id: g.id, a: pid(g.a), b: pid(g.b) };
      if (g.kind === "arc") {
        const A = pt(g.a), B = pt(g.b), C = pt(g.c);
        const a0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
        let sweep = Math.atan2(B[1] - C[1], B[0] - C[0]) - a0;
        if (g.ccw) while (sweep <= tol) sweep += 2 * Math.PI;
        else while (sweep >= -tol) sweep -= 2 * Math.PI;
        const r = Math.hypot(A[0] - C[0], A[1] - C[1]);
        const m: V2 = [C[0] + r * Math.cos(a0 + sweep / 2), C[1] + r * Math.sin(a0 + sweep / 2)];
        s.bulge = bulgeThrough(local(A), local(B), local(m));
      }
      sides.set(g.id, `s${profiles.length}.g${g.id}`);
      return s;
    });
    profiles.push({ type: "path", pts, segs: out, next: pid(Math.max(...used)) + 1 });
  }
  for (const g of circles) {
    if (g.kind !== "arc") continue;
    const A = pt(g.a), C = pt(g.c);
    const c = local(C);
    sides.set(g.id, `s${profiles.length}.0`);
    profiles.push({ type: "circle", x: c[0], y: c[1], r: Math.hypot(A[0] - C[0], A[1] - C[1]) });
  }
  if (!profiles.length) {
    // A construction line can close a profile whose other sides are drawn (a notch whose open side lies on the edge
    // of the part): count the construction lines as drawn, once.
    if (sk.segments.some((g) => g.construction)) return profilesOf({ ...sk, segments: sk.segments.map((g) => ({ ...g, construction: false })) }, sw, mill, swept, thin, rib, opposite, all, flipLines);
    // Two lines that meet at a corner, with nothing else drawn: the cut of a corner whose other two sides lie out in
    // the air beyond the part. The profile is the parallelogram the two lines span (a rectangle for a right corner),
    // and the stored solid decides in the trial whether it cuts what the file's feature cut.
    const lines = fresh.filter((g) => g.kind === "line");
    if (lines.length === 2 && fresh.length === 2) {
      const [g, h] = lines;
      const shared = [g.a, g.b].find((v) => v === h.a || v === h.b);
      if (shared !== undefined) {
        const ends = [g, h].map((x) => (x.a === shared ? x.b : x.a));
        const [A0, B0, C] = [pt(ends[0]), pt(ends[1]), pt(shared)];
        const maxId = Math.max(g.id, h.id);
        const ids = [ends[0], shared, ends[1]].map((v) => maxId + 1 + v);
        const d = maxId + 2 + Math.max(...ends, shared);
        sides.set(g.id, `s0.g${g.id}`);
        sides.set(h.id, `s0.g${h.id}`);
        if (opposite) {
          // `opposite`: the cut removes the side of the two lines away from the corner they span. SolidWorks runs the
          // lines of an open profile on to the edge of the part, so that side is everything but the span: an L-shaped
          // outline around the corner (three quarters of a parallelogram far larger than the part), whose two inner
          // sides lie along the lines as drawn.
          const u: V2 = [A0[0] - C[0], A0[1] - C[1]], v: V2 = [B0[0] - C[0], B0[1] - C[1]];
          const lu = Math.hypot(...u), lv = Math.hypot(...v);
          const M = 10 * (Math.hypot(...C) + lu + lv);
          const at = (a: number, b: number): V2 => [C[0] + (a * M * u[0]) / lu + (b * M * v[0]) / lv, C[1] + (a * M * u[1]) / lu + (b * M * v[1]) / lv];
          // Points and segments share one count of ids (`next`): the new points and sides take the ids after the last point.
          const pts: PathPoint[] = [
            { id: ids[1], ...xy(local(C)) },
            { id: ids[0], ...xy(local(at(1, 0))) },
            { id: d, ...xy(local(at(1, -1))) },
            { id: d + 1, ...xy(local(at(-1, -1))) },
            { id: d + 2, ...xy(local(at(-1, 1))) },
            { id: ids[2], ...xy(local(at(0, 1))) },
          ];
          const segs2: PathSegment[] = [
            { id: g.id, a: ids[1], b: ids[0] },
            { id: d + 3, a: ids[0], b: d },
            { id: d + 4, a: d, b: d + 1 },
            { id: d + 5, a: d + 1, b: d + 2 },
            { id: d + 6, a: d + 2, b: ids[2] },
            { id: h.id, a: ids[2], b: ids[1] },
          ];
          return { profiles: [{ type: "path", pts, segs: segs2, next: d + 7 }], sides };
        }
        const [A, B] = [A0, B0];
        const D: V2 = [A[0] + B[0] - C[0], A[1] + B[1] - C[1]];
        // Points and segments share one count of ids (`next`): the two new sides take the ids after the last point.
        const pts: PathPoint[] = [{ id: ids[0], ...xy(local(A)) }, { id: ids[1], ...xy(local(C)) }, { id: ids[2], ...xy(local(B)) }, { id: d, ...xy(local(D)) }];
        const segs2: PathSegment[] = [
          { id: g.id, a: g.a === shared ? ids[1] : ids[0], b: g.a === shared ? ids[0] : ids[1] },
          { id: h.id, a: h.a === shared ? ids[1] : ids[2], b: h.a === shared ? ids[2] : ids[1] },
          { id: d + 1, a: ids[2], b: d },
          { id: d + 2, a: d, b: ids[0] },
        ];
        return { profiles: [{ type: "path", pts, segs: segs2, next: d + 3 }], sides };
      }
    }
    // One open chain whose two ends lie on the edge of the part (a notch drawn from the edge in): the part closes it
    // by the straight line between the ends, once the end pieces that run along that line are left out.
    const chain = openChain(fresh.filter((g) => !full(g)), pt);
    if (chain) {
      const { order } = chain;
      const used = new Set<number>();
      for (const g of order) used.add(g.a).add(g.b);
      const maxId = Math.max(...order.map((g) => g.id));
      const pid = (i: number) => maxId + 1 + i;
      const closing = pid(Math.max(...used)) + 1;
      const pts: PathPoint[] = [...used].map((i) => {
        const q = local(pt(i));
        return { id: pid(i), x: q[0], y: q[1] };
      });
      const out: PathSegment[] = order.map((g) => {
        const s: PathSegment = { id: g.id, a: pid(g.a), b: pid(g.b) };
        if (g.kind === "arc") {
          const A = pt(g.a), B = pt(g.b), C = pt(g.c);
          const a0 = Math.atan2(A[1] - C[1], A[0] - C[0]);
          let sweep = Math.atan2(B[1] - C[1], B[0] - C[0]) - a0;
          if (g.ccw) while (sweep <= tol) sweep += 2 * Math.PI;
          else while (sweep >= -tol) sweep -= 2 * Math.PI;
          const r = Math.hypot(A[0] - C[0], A[1] - C[1]);
          s.bulge = bulgeThrough(local(A), local(B), local([C[0] + r * Math.cos(a0 + sweep / 2), C[1] + r * Math.sin(a0 + sweep / 2)]));
        }
        sides.set(g.id, `s0.g${g.id}`);
        return s;
      });
      out.push({ id: closing, a: pid(chain.last), b: pid(chain.first) });
      return { profiles: [{ type: "path", pts, segs: out, next: closing + 1 }], sides };
    }
    throw new Fail(`${sk.name} holds no closed outline`);
  }
  return { profiles, sides };
}

/** A point of a path profile from sketch coordinates. */
const xy = (p: V2) => ({ x: p[0], y: p[1] });

/**
 * A thin feature: each open chain of lines in the profile becomes a closed band, `thin[0]` thick on the left of the
 * chain as drawn and `thin[1]` on the right (miter joins), or the other way round for a chain with a line in
 * `flipLines`. The edge of the band that lies on each line keeps the number
 * of the line (the left edge where the band lies on both sides), so that the face it sweeps is found again by the name
 * of the line, as SolidWorks names the wall on the line.
 */
function thinBands(sk: SwSketch, segs: SwSegment[], pt: (i: number) => V2, local: (p: V2) => V2, thin0: [number, number], sides: Map<number, string>, rib?: { dir: V2; depth: number; align?: boolean }, flipLines?: Set<number>): Profile[] {
  if (!segs.length) throw new Fail(`${sk.name} holds no line to thicken`);
  if (segs.some((g) => g.kind !== "line")) throw new Fail("A thin feature of a curved profile is not read yet");
  const left = new Set(segs);
  const profiles: Profile[] = [];
  const ends = new Map<number, SwSegment[]>();
  for (const g of segs) for (const v of [g.a, g.b]) ends.set(v, [...(ends.get(v) ?? []), g]);
  if ([...ends.values()].some((l) => l.length > 2)) throw new Fail("A thin feature of a branched profile is not read yet");
  let k = 0;
  while (left.size) {
    // Start at a loose end, if the chain has one.
    const first = [...left].find((g) => ends.get(g.a)!.length === 1 || ends.get(g.b)!.length === 1);
    if (!first) throw new Fail("A thin feature of a closed profile is not read yet");
    let v = ends.get(first.a)!.length === 1 ? first.a : first.b;
    const chain: { id: number; a: V2; b: V2 }[] = [];
    let g: SwSegment | undefined = first;
    while (g && left.has(g)) {
      left.delete(g);
      const w = g.a === v ? g.b : g.a;
      chain.push({ id: g.id, a: local(pt(v)), b: local(pt(w)) });
      v = w;
      g = ends.get(v)!.find((h) => left.has(h));
    }
    // A chain named in `flipLines` has its band on the other side.
    const thin: [number, number] = chain.some((c) => flipLines?.has(c.id)) ? [thin0[1], thin0[0]] : thin0;
    // A profile carried backward leaves out the lines that run along the direction of the carry: they sweep no area.
    if (rib?.align) {
      const along = (c: { a: V2; b: V2 }) => Math.abs((c.b[0] - c.a[0]) * rib.dir[1] - (c.b[1] - c.a[1]) * rib.dir[0]) < 1e-9 * (1 + Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]));
      while (chain.length && along(chain[chain.length - 1])) chain.pop();
      while (chain.length && along(chain[0])) chain.shift();
      if (!chain.length) {
        k++;
        continue;
      }
    }
    // Offset lines: the line moved to its left by d.
    const dir = chain.map((c) => {
      const L = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1]);
      return [(c.b[0] - c.a[0]) / L, (c.b[1] - c.a[1]) / L] as V2;
    });
    const side = (d: number): V2[] => {
      const out: V2[] = [];
      chain.forEach((c, i) => {
        const nx = -dir[i][1] * d, ny = dir[i][0] * d;
        if (i === 0) out.push([c.a[0] + nx, c.a[1] + ny]);
        else {
          // The corner: the two offset lines meet at a mitered point.
          const m = (-dir[i - 1][1] * d + nx) / 2, n = (dir[i - 1][0] * d + ny) / 2;
          const dd = dir[i - 1][0] * dir[i][0] + dir[i - 1][1] * dir[i][1];
          const f = 1 / ((1 + dd) / 2);
          out.push([c.a[0] + m * f, c.a[1] + n * f]);
        }
        if (i === chain.length - 1) out.push([c.b[0] + nx, c.b[1] + ny]);
      });
      return out;
    };
    // A rib: the chain swept along `dir` for `depth`, up to the part.
    const along: V2[] = [chain[0].a, ...chain.map((c) => c.b)];
    // With `align`, each point of the chain is carried along `dir` to the point of the chain that lies farthest that way.
    const reach = rib?.align ? Math.max(...along.map((q) => q[0] * rib.dir[0] + q[1] * rib.dir[1])) : 0;
    const depthAt = (q: V2): number => (rib?.align ? reach - (q[0] * rib!.dir[0] + q[1] * rib!.dir[1]) : rib!.depth);
    const L = rib ? along : side(thin[0]);
    const R = rib ? along.map((q) => [q[0] + rib.dir[0] * depthAt(q), q[1] + rib.dir[1] * depthAt(q)] as V2).reverse() : side(-thin[1]).reverse();
    // A point of the chain that already lies farthest has no copy.
    if (rib?.align) {
      if (depthAt(along[along.length - 1]) < 1e-9) R.shift();
      if (depthAt(along[0]) < 1e-9) R.pop();
    }
    // Points that fall on the one before them (a line along the carry) are one point.
    for (let i = 0; i < R.length; i++) {
      const prev = i ? R[i - 1] : L[L.length - 1];
      if (Math.hypot(R[i][0] - prev[0], R[i][1] - prev[1]) < 1e-9) R.splice(i--, 1);
    }
    const ring = [...L, ...R];
    const pts: PathPoint[] = ring.map((q, i) => ({ id: i + 1, x: q[0], y: q[1] }));
    // Edges 0..n-1 run along the left offset (one per line), then the end, the right offset (n+1..2n, the last line
    // first), the other end. A band all on the left has its right offset on the line, which then keeps the number.
    const n = chain.length;
    const onRight = !rib && thin[1] === 0 && thin[0] > 0 && R.length === n + 1;
    const segsOut: PathSegment[] = ring.map((_, i) => {
      const line = onRight ? (i > n && i <= 2 * n ? 2 * n - i : -1) : i < n ? i : -1;
      const j = line >= 0 ? chain[line].id : 100000 + k * 1000 + i;
      return { id: j, a: i + 1, b: ((i + 1) % ring.length) + 1 };
    });
    chain.forEach((c) => sides.set(c.id, `s${k}.g${c.id}`));
    profiles.push({ type: "path", pts, segs: segsOut, next: ring.length + 1 });
    k++;
  }
  return profiles;
}

/**
 * The drawn segments as one open chain (two ends, no branch), trimmed for a closing line: an end piece that runs
 * along the line between the two ends of what is left is dropped (it lies on the edge of the part). Null when the
 * segments are not one chain, or when fewer than two segments are left. `first` and `last` are the points of the
 * closing line.
 */
export function openChain(segs: SwSegment[], pt: (i: number) => V2): { order: SwSegment[]; first: number; last: number } | null {
  if (segs.length < 3) return null;
  const deg = new Map<number, number>();
  for (const g of segs) for (const v of [g.a, g.b]) deg.set(v, (deg.get(v) ?? 0) + 1);
  const ends = [...deg].filter(([, d]) => d === 1).map(([v]) => v);
  if (ends.length !== 2 || [...deg.values()].some((d) => d > 2)) return null;
  const order: SwSegment[] = [];
  const left = new Set(segs);
  let at = ends[0];
  while (left.size) {
    const g = [...left].find((x) => x.a === at || x.b === at);
    if (!g) return null;
    left.delete(g);
    order.push(g);
    at = g.a === at ? g.b : g.a;
  }
  const ptsOf = (g: SwSegment, from: number): [number, number] => (g.a === from ? [g.a, g.b] : [g.b, g.a]);
  let first = ends[0], last = at;
  const along = (g: SwSegment, u: V2): boolean => {
    if (g.kind !== "line") return false;
    const A = pt(g.a), B = pt(g.b);
    const d: V2 = [B[0] - A[0], B[1] - A[1]];
    const len = Math.hypot(...d) * Math.hypot(...u);
    return len > 0 && Math.abs(d[0] * u[1] - d[1] * u[0]) < 1e-9 * len;
  };
  while (order.length >= 3) {
    const P = pt(first), Q = pt(last);
    const u: V2 = [Q[0] - P[0], Q[1] - P[1]];
    if (!Math.hypot(...u)) return null;
    if (along(order[0], u)) first = ptsOf(order[0], first)[1], order.shift();
    else if (along(order[order.length - 1], u)) last = ptsOf(order[order.length - 1], last)[1], order.pop();
    else break;
  }
  if (order.length < 2) return null;
  const P = pt(first), Q = pt(last);
  if (!Math.hypot(Q[0] - P[0], Q[1] - P[1])) return null;
  return { order, first, last };
}

/**
 * The segments `outline` with each gap (two loose ends) closed by the shortest path through `others`, by length;
 * null if a gap cannot be closed or if the result is not a set of loops.
 */
function closeGaps(outline: SwSegment[], others: SwSegment[], pt: (i: number) => V2): SwSegment[] | null {
  if (!outline.length) return null;
  const out = [...outline];
  const length = (g: SwSegment) => Math.hypot(pt(g.a)[0] - pt(g.b)[0], pt(g.a)[1] - pt(g.b)[1]);
  for (let guard = 0; guard < 100; guard++) {
    const deg = new Map<number, number>();
    for (const g of out) for (const v of [g.a, g.b]) deg.set(v, (deg.get(v) ?? 0) + 1);
    if ([...deg.values()].some((d) => d > 2)) return null;
    const loose = [...deg].filter(([, d]) => d === 1).map(([v]) => v);
    if (!loose.length) return out;
    // Dijkstra from the first loose end to any other loose end, through segments not yet used and around the outline.
    const used = new Set(out.map((g) => g.id));
    const free = others.filter((g) => !used.has(g.id));
    const dist = new Map<number, number>([[loose[0], 0]]);
    const via = new Map<number, SwSegment>();
    const done = new Set<number>();
    let end = -1;
    for (;;) {
      let x = -1;
      for (const [v, d] of dist) if (!done.has(v) && (x < 0 || d < dist.get(x)!)) x = v;
      if (x < 0) break;
      if (x !== loose[0] && loose.includes(x)) {
        end = x;
        break;
      }
      done.add(x);
      for (const g of free) {
        if (g.a !== x && g.b !== x) continue;
        const y = g.a === x ? g.b : g.a;
        const d = dist.get(x)! + length(g);
        // The path may not pass through a point of the outline, which would make a branch.
        if (deg.get(y) === 2) continue;
        if (!done.has(y) && d < (dist.get(y) ?? Infinity)) {
          dist.set(y, d);
          via.set(y, g);
        }
      }
    }
    if (end < 0) return null;
    for (let v = end; v !== loose[0]; ) {
      const g = via.get(v)!;
      out.push(g);
      v = g.a === v ? g.b : g.a;
    }
  }
  return null;
}

/** Base plane XY, XZ or YZ with an offset, if the frame lies on one; Mill's own frames for the three planes. */
function basePlaneOf(sw: SwFrame): PlaneRef | null {
  const n = sw.n;
  if (Math.abs(Math.abs(n[2]) - 1) < 1e-12) return { kind: "base", name: "XY", offset: sw.o[2] };
  if (Math.abs(Math.abs(n[1]) - 1) < 1e-12) return { kind: "base", name: "XZ", offset: -sw.o[1] };
  if (Math.abs(Math.abs(n[0]) - 1) < 1e-12) return { kind: "base", name: "YZ", offset: sw.o[0] };
  return null;
}

/** The base plane square to the direction `a` through the point `p`, or null when `a` runs along none of the axes. */
function basePlaneThrough(p: V3, a: V3): PlaneRef | null {
  if (Math.abs(Math.abs(a[2]) - 1) < 1e-9) return { kind: "base", name: "XY", offset: p[2] };
  if (Math.abs(Math.abs(a[1]) - 1) < 1e-9) return { kind: "base", name: "XZ", offset: -p[1] };
  if (Math.abs(Math.abs(a[0]) - 1) < 1e-9) return { kind: "base", name: "YZ", offset: p[0] };
  return null;
}

const MODEL: Omit<SwFrame, "o"> = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };

export class FeatureImporter {
  private tree: SwTree;
  private solid: SolidFaces | null;
  private step: string;
  private eng = new Engine();
  private target: any = null;
  private targetEng = new Engine();
  private backEng = new Engine();
  private vt = 0;
  /** The direction of each extrude with one of its own, once read (see alongOf). */
  private alongs = new Map<number, V3 | undefined>();
  private doc: Feature[] = [];
  /** The frames of the reference planes that the reader adds, by id (see turnedPlane). */
  private datums: Record<string, Frame> = {};
  private made = new Map<number, Made>();
  private last: BuildResult | null = null;
  /** Volume of the part outside the stored solid, and of the stored solid outside the part; null until needed. */
  private base: { outside?: number; missing?: number } | null = null;
  notes: string[] = [];
  /** Position of each feature in the tree, by node id. */
  private index = new Map<number, number>();
  private lastSw: SwFrame | null = null;
  /** For the profile just placed: what the stored faces of an open two-line corner say (see cornerOf). */
  private cornerHint: { opposite: boolean | null; side: number } | null = null;
  private stream: Uint8Array;
  /** Edges that matched an edge of a blend as well as the one returned, by edgeOf. */
  private tied: EdgeMeta[] = [];
  /** Mill walls that are pieces of one wall of the stored solid (a closed spline that the end cap splits), by the name of the first piece. */
  private pieces = new Map<string, string[]>();

  /** The Mill name of a face and of the other pieces of the same stored face, in a copy too (with its suffix). */
  private withPieces(name: string): string[] {
    const m = /^(.*?)((?:~m|@\d+)*)$/.exec(name)!;
    return [name, ...(this.pieces.get(m[1]) ?? []).map((p) => p + m[2])];
  }
  /** True while the feature being read is suppressed in SolidWorks. */
  private suppressing = false;
  /** The Mill body of each SolidWorks body version, and of the tag of each version (see SwBodies). */
  private swBody = new Map<number, string>();
  private swTag = new Map<number, string>();
  /** The Mill bodies that each split made, by node id of the split, in the order of the versions it makes. */
  private splitPieces = new Map<number, string[]>();
  /** The width of the cap that a chamfer round a groove took whole, by feature (see chamferEdges). */
  private capLegs = new Map<number, number>();
  /**
   * The SolidWorks feature being read: where its Mill features start in the document, the Mill bodies before it, and
   * the bodies its adds and cuts work on (null for Mill's own rule: an add joins what it touches, a cut cuts all).
   */
  private cur: { f: SwFeature; from: number; before: string[]; scope: BodyScope | null; vol?: Map<string, number> } | null = null;
  /**
   * Drafts of extrudes whose lean the stored faces left open (no side face of the extrude is left in the stored solid):
   * the Mill draft, its name and the body it drafts. A later cut kept to that body that removes nothing turns the lean.
   */
  /** The profiles read from an end cap of the stored solid (see contour). */
  private contoured = new Set<string>();
  private openDrafts: { id: string; name: string; body: string | undefined }[] = [];

  constructor(bytes: Uint8Array) {
    // A part with several configurations stores one feature tree for each: the tree of the configuration that holds the
    // live solid is the one that built it.
    const cfg = liveConfig(bytes);
    const stream = readStream(bytes, `Contents/Config-${cfg}-ResolvedFeatures`) ?? readStream(bytes, "Contents/Config-0-ResolvedFeatures");
    if (!stream) throw new Fail("The file holds no feature tree that Mill can read");
    this.stream = stream;
    this.solid = solidFaces(bytes);
    this.tree = readTree(stream, this.solid, readStream(bytes, `Contents/Config-${cfg}`), readStream(bytes, "swXmlContents/KeyWords"));
    this.step = sldprtToStep(bytes).step;
  }

  async run(): Promise<FeatureImport> {
    const imp = { id: "target", type: "import", name: "target", format: "step", data: this.step } as Feature;
    await this.targetEng.prepare([imp]);
    this.targetEng.rebuild([imp], { mesh: false });
    this.target = this.targetEng.body;
    // The stored solid left no material (a part of surfaces only): there is nothing to rebuild features against.
    if (!this.target) return { features: [], failed: { name: "", reason: "The stored solid holds no material, so there is nothing to rebuild the features against" }, target: 0, volume: 0, difference: NaN, ok: false, notes: this.notes };
    this.vt = R.measureVolume(this.target);
    // The stored solid is the finished part. A Body-Move/Copy later in the tree has moved it away from where the
    // features before the move built their part, so until the move is reached the stored solid is carried back.
    const mover = this.tree.features.find((g) => /MoveCopy/.test(g.record.cls ?? "") && !g.suppressed);
    const mt = mover ? this.moveTransform(mover) : null;
    if (mover && mt) await this.carryBack(mt, imp);
    this.base = { outside: 0, missing: this.vt };
    let failed: FeatureImport["failed"];
    const naming = new Set<number>();
    // Hole Wizard faces carry the type 49 in their names.
    const holes = new Set<number>();
    for (const f of this.solid?.faces ?? []) {
      for (const nm of f.names) for (const part of nm) naming.add(part.feature);
      for (const L of f.raw) for (let k = 0; k + 1 < L.length; k++) if (L[k] === 49 && naming.has(L[k + 1])) holes.add(L[k + 1]);
    }
    // Patterns and mirrors of holes alone: the hole takes the copies as more positions.
    const seeds = new Map<number, Set<number>>();
    for (const f of this.solid?.faces ?? [])
      for (const nm of f.names) for (let k = 0; k + 1 < nm.length; k++) {
        const s = seeds.get(nm[k].feature) ?? new Set<number>();
        s.add(nm[nm.length - 1].feature);
        seeds.set(nm[k].feature, s);
      }
    const folded = new Set<number>();
    for (const [p, s] of seeds) if ([...s].every((x) => holes.has(x))) folded.add(p);
    this.folded = folded;
    this.index = new Map(this.tree.features.map((f, k) => [f.record.id, k]));
    // A part of imported bodies alone: the stored geometry is the part, carried over as one import feature. It is not
    // compared with the stored solid, since the two are the same solid and share every face.
    const kinds = this.tree.features.map((f) => kindOf(f, naming, this.tree, holes, folded));
    const first = kinds.indexOf("imported");
    if (first >= 0 && kinds.every((k) => k === "skip" || k === "sketch" || k === "imported")) {
      const name = this.tree.features[first].record.name;
      this.notes.push(`${name}: an imported body, read as the stored geometry`);
      const feature = { id: "import1", type: "import", name, format: "step", data: this.step } as Feature;
      return { features: [feature], target: this.vt, volume: this.vt, difference: 0, ok: true, notes: this.notes };
    }
    for (const f of this.tree.features) {
      const kind = kindOf(f, naming, this.tree, holes, folded);
      // A suppressed feature is carried over suppressed, as read; left out when it cannot be.
      this.suppressing = !!f.suppressed && kind !== "sketch" && kind !== "skip" && kind !== "imported";
      const n = this.doc.length;
      // The shapes of the last feature (its trials, its booleans) are dead by now: freed here, not at the collector's leisure.
      collectGarbage();
      this.startBodies(f, n, kind);
      try {
        switch (kind) {
          case "skip":
          case "sketch":
            break;
          case "extrude":
          case "cut":
            if (!f.sketches.length && !Object.keys(f.params).length && this.mirrorStub(f)) break;
            this.extrudeOrAgain(f, kind);
            break;
          case "revolve":
          case "revcut":
            this.revolve(f, kind);
            break;
          case "fillet":
          case "chamfer":
            this.edges(f, kind);
            break;
          case "varfillet":
            this.edges(f, "fillet", true);
            break;
          case "hole":
            this.hole(f);
            break;
          case "lpattern":
            this.linearPattern(f);
            break;
          case "cpattern":
            this.circularPattern(f);
            break;
          case "rib":
            this.rib(f);
            break;
          case "draft":
            this.draft(f);
            break;
          case "shell":
            this.shell(f);
            break;
          case "moveface":
            this.moveFace(f);
            break;
          case "move":
            if (f === mover && this.postMove) this.carryForward();
            this.moveCopy(f);
            break;
          case "mirror":
            this.mirror(f);
            break;
          case "bodymirror":
            this.bodyMirror(f);
            break;
          case "combine":
            this.combine(f);
            break;
          case "deletebodies":
            this.deleteBodies(f);
            break;
          case "splitbody":
            this.splitBody(f);
            break;
          case "helix":
            this.helix(f);
            break;
          case "composite":
            this.composite(f);
            break;
          case "sweep":
          case "sweepcut":
            this.sweep(f, kind === "sweepcut" ? "cut" : "add");
            break;
          case "sheetset":
            break;
          case "sheetflange":
            this.sheetFlange(f);
            break;
          case "sheetbend":
            this.sheetBend(f);
            break;
          case "imported":
            throw new Fail("The part is an imported body: the stored solid is the geometry, and there are no features to rebuild");
          default:
            // A feature of a class the reader could not name, renamed by the user, that makes round faces about one axis
            // from one sketch with a single angle: a revolve.
            if (f.record.cls.startsWith("#") && f.sketches.length === 1 && f.params.D1 > 0 && f.params.D1 <= 2 * Math.PI + 1e-9 && Object.keys(f.params).length === 1 && this.solidAxis(f.record.id)) {
              this.revolve(f, "revolve");
              break;
            }
            if (/SM|SheetMetal|Flange|Hem|Jog|Miter|Bend|FlatPattern/.test(f.record.cls)) throw new Fail(`${f.record.name}: Mill does not read this kind of sheet metal feature (${f.record.cls}) yet`);
            throw new Fail("Mill does not read this kind of feature yet");
        }
        this.endBodies(f);
      } catch (err: any) {
        this.cur = null;
        if (this.suppressing) {
          this.doc.length = n;
          this.build();
          this.notes.push(`${f.record.name}: suppressed, and left out`);
          continue;
        }
        failed = { name: f.record.name, reason: err instanceof Fail ? err.message : String(err?.message ?? err) };
        break;
      }
    }
    this.suppressing = false;
    // Nothing was built (a tree of folders and planes only, or features passed over): the stored solid is the geometry.
    if (!failed && !this.doc.length) failed = { name: "", reason: "The part holds no feature that Mill reads: its stored solid is the geometry" };
    const volume = this.eng.body ? R.measureVolume(this.eng.body) : 0;
    // The boolean of a part with exact B-spline walls against the stored solid can stall for good: a stopped read skips it.
    if (this.splined && failed) return { features: this.doc, failed, target: this.vt, volume, difference: 0, ok: false, notes: this.notes };
    // A part that stopped at a feature is not measured against the stored solid: the two are not alike there, and a
    // boolean between solids that differ a good deal and share many faces can run away in time and memory. The
    // difference is NaN for a stop at a feature; only the final volume check measures it.
    let difference = failed ? NaN : Infinity;
    // A blend that would take a whole face is built a hair smaller (the engine leaves a strip of the face 0.5 um wide):
    // the strip is part of the difference, at most the hair times the size of the blend along each edge.
    const strips = this.strips();
    const allowed = MATCH * this.vt + strips;
    // A part with exact B-spline walls is first compared with no boolean, which can stall on such walls: the part
    // matches when the volumes agree and every sampled point of the faces of each solid lies on the other.
    // The volumes of such a part are integrated to a millionth: the measure at a fixed order can miss the volume under a
    // B-spline face by a few parts in 100,000, differently in the two solids.
    // A part with a sweep along a helix is checked by points, and by the volumes to the spread of the stored volume.
    if (!failed && this.helixSwept && this.eng.body) {
      const r = helixCheck(this.eng.body, this.target, allowed);
      this.notes.push(r.note);
      if (r.ok) return { features: this.doc, failed: undefined, target: this.vt, volume, difference: r.gap, ok: true, notes: this.notes };
      return { features: this.doc, failed: { name: "", reason: r.reason }, target: this.vt, volume, difference: Math.max(r.gap, allowed * (1 + 1e-9)), ok: false, notes: this.notes };
    }
    // A fillet that the kernel builds between two curved faces (two cylinders, say) is a B-spline surface fitted to the
    // rolling ball. On one part the fit lay up to 0.012 mm off the exact surface, which the stored blend follows to
    // 1e-8 mm. The boolean of two solids with fillets this close grew without end in memory. A part with free-form faces
    // is therefore compared first by points, to 0.02 mm, and by volumes integrated to a millionth.
    const freeForm = !failed && !!this.eng.body && topoOf(this.eng.body).fmeta.some((m) => /BSPLINE|BEZIER/.test(m.type));
    const [pv, pvt] = (this.splined || freeForm) && !failed && this.eng.body ? [K.preciseVolume(this.eng.body, 1e-6), K.preciseVolume(this.target, 1e-6)] : [volume, this.vt];
    if (!failed && (this.splined || this.unmeasurable) && this.eng.body && this.alike(pv, pvt, allowed)) difference = Math.abs(pv - pvt);
    else if (freeForm && this.alike(pv, pvt, allowed, 0.02)) difference = Math.abs(pv - pvt);
    // Where the booleans failed on the way, they are not run here either: the part does not match. Nor are they run on
    // a part with exact B-spline walls, where the boolean with the stored solid can stall for good.
    if (!failed && difference > allowed && (this.unmeasurable || this.splined)) {
      difference = Math.max(Math.abs(pv - pvt), allowed * (1 + 1e-9));
      failed = { name: "", reason: Math.abs(pv - pvt) > allowed ? `The rebuilt part differs from the stored solid by ${((100 * Math.abs(pv - pvt)) / pvt).toPrecision(2)}% of the volume` : "Faces of the rebuilt part lie off the stored solid" };
    }
    if (!failed && difference > allowed)
      try {
        difference = this.difference(this.eng.body);
      } catch {
        // The kernel could not combine the part with the stored solid: the robust measure below stands in.
      }
    // A sphere on the sphere of the stored solid can fool the kernel's boolean (a cut that hands back its input).
    // Measured again with the hair standoff; the two cuts must also agree with the volumes (body - target = outside -
    // missing), and where they do not, the smaller of the two sums built on one trusted cut stands.
    if (!failed && difference > allowed && this.eng.body) {
      this.robust = true;
      const o = this.cutVolume(this.eng.body, this.target), m = this.cutVolume(this.target, this.eng.body);
      this.robust = false;
      const gap = R.measureVolume(this.eng.body) - this.vt;
      // The hair measure of a part with many curved faces is good to a few cubic millimeters per cut and sometimes
      // worse, so two cuts that disagree with the volumes by more than a millionth of the volume are not both trusted.
      const tolv = 1e-6 * this.vt;
      const sum = Math.abs(o - m - gap) <= tolv ? o + m : Math.min(2 * m + gap, 2 * o - gap);
      difference = Math.min(difference, Math.max(0, sum));
      // The boolean can also be wrong while its two cuts agree with the volumes: the comparison with no boolean stands in.
      if (difference > allowed && !this.splined && this.alike(volume, this.vt, allowed)) difference = Math.abs(volume - this.vt);
    }
    const ok = !failed && difference <= allowed;
    if (!failed && !ok) failed = { name: "", reason: `The rebuilt part differs from the stored solid by ${((100 * difference) / this.vt).toPrecision(2)}% of the volume` };
    return { features: this.doc, failed, target: this.vt, volume, difference, ok, notes: this.notes };
  }

  /** The stored solid as it was before the move (target and face records), kept while the features before the move are read. */
  private postMove: { target: any; solid: SolidFaces | null } | null = null;

  /** Carry the stored solid back through the move `mt`, to compare it with the features that come before the move. */
  private async carryBack(mt: { m: number[]; t: V3 }, imp: Feature): Promise<void> {
    const { m, t } = mt;
    const cosA = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
    const angle = (Math.acos(cosA) * 180) / Math.PI;
    let axis: V3 = [0, 0, 1];
    if (angle > 1e-9) {
      const w: V3 = [m[7] - m[5], m[2] - m[6], m[3] - m[1]];
      if (norm(w) > 1e-9) axis = unit(w);
      else {
        const cols: V3[] = [[1 + m[0], m[3], m[6]], [m[1], 1 + m[4], m[7]], [m[2], m[5], 1 + m[8]]];
        axis = unit(cols.sort((p, q) => norm(q) - norm(p))[0]);
      }
    }
    // The point x of the stored solid came from R^T (x - t): the turn by minus the angle, then a shift of -R^T t.
    const rt = (v: V3): V3 => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
    const back = rt(t);
    const inverse: Feature = { id: "swback", name: "back", type: "move", dx: -back[0], dy: -back[1], dz: -back[2], angle: -angle, axis, at: [0, 0, 0] };
    await this.backEng.prepare([imp]);
    this.backEng.rebuild([imp, inverse], { mesh: false });
    if (!this.backEng.body) return;
    this.postMove = { target: this.target, solid: this.solid };
    this.target = this.backEng.body;
    if (this.solid) {
      this.solid = {
        ...this.solid,
        faces: this.solid.faces.map((g) => ({ ...g, p: g.p && (sub(rt(g.p), back) as V3), n: g.n && rt(g.n), out: g.out && rt(g.out), a: g.a && rt(g.a) })),
      };
    }
    this.base = null;
  }

  /**
   * The most volume that the strips left by blends built a hair smaller than a whole face can hold: for each such
   * blend, twice the hair times its size times the length of its edges.
   */
  private strips(): number {
    let sum = 0;
    for (const [id, hair] of Object.entries(this.last?.short ?? {})) {
      const g = this.doc.find((x) => x.id === id);
      if (!g || (g.type !== "fillet" && g.type !== "chamfer")) continue;
      const size = g.type === "fillet" ? g.radius : g.distance;
      const lengths = g.edges.reduce((acc, e) => acc + (e.len ?? 0), 0);
      sum += 2 * hair * size * lengths;
    }
    return sum;
  }

  /**
   * The part and the stored solid are alike, by a test with no boolean: the volumes agree within `allowed`, and sample
   * points of the faces of each (the vertices of a coarse mesh, up to 800) lie within `near` mm of the other solid.
   */
  private alike(volume: number, target: number, allowed: number, near = 0.01): boolean {
    if (Math.abs(volume - target) > allowed || !this.eng.body) return false;
    const on = (a: any, b: any): boolean => {
      const vs = a.mesh({ tolerance: 0.5, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
      const count = Math.floor(vs.length / 3);
      const step = Math.max(1, Math.floor(count / 800));
      for (let j = 0; j < count; j += step) {
        const pt = K.vertex([vs[3 * j], vs[3 * j + 1], vs[3 * j + 2]]);
        try {
          if (!((K.distance(pt, b)?.distance ?? Infinity) <= near)) return false;
        } finally {
          pt.delete?.();
        }
      }
      return count > 0;
    };
    const ok = on(this.eng.body, this.target) && on(this.target, this.eng.body);
    if (ok) this.notes.push("The rebuilt part matches the stored solid by volume and by points of the faces of each, which lie on the other");
    return ok;
  }

  /** Put the stored solid back as the finished part, as the features after the move compare with it. */
  private carryForward(): void {
    if (!this.postMove) return;
    this.target = this.postMove.target;
    this.solid = this.postMove.solid;
    this.postMove = null;
    this.base = null;
  }

  dispose(): void {
    this.eng.dispose();
    this.targetEng.dispose();
    this.backEng.dispose();
  }

  // ---------- helpers ----------

  private build(): BuildResult {
    this.applyScope();
    this.last = this.eng.rebuild(this.doc, { mesh: false });
    return this.last;
  }

  /** Note the bodies of the part before a feature, and the bodies the feature's adds and cuts work on. */
  private startBodies(f: SwFeature, from: number, kind: Kind): void {
    const before = this.eng.bodyList.map((b) => b.id);
    let scope: BodyScope | null = null;
    const L = f.bodies;
    if (L && !f.suppressed && before.length) {
      if (!L.in.length) scope = { newBody: true };
      else if (before.length > 1) {
        // Kept to the bodies named, when every version the feature works on is known; otherwise Mill's own rule.
        const ids = [...new Set(L.in.map((v) => this.swBody.get(v)))];
        if (ids.every((x): x is string => !!x && before.includes(x))) scope = { bodies: ids };
      }
    }
    // The volume of each body a cut works on: a cut that SolidWorks kept to named bodies changed each of them.
    const vol = scope?.bodies && /^(cut|revcut|hole)$/.test(kind) ? new Map(this.eng.bodyList.filter((b) => scope!.bodies!.includes(b.id)).map((b) => [b.id, R.measureVolume(b.shape)])) : undefined;
    this.cur = { f, from, before, scope, vol };
  }

  /**
   * Give the adds and cuts of the feature being read the bodies they work on: New body for the first add of a feature
   * that starts a body, or the bodies named.
   */
  private applyScope(): void {
    const c = this.cur;
    if (!c?.scope) return;
    let first = true;
    for (let k = c.from; k < this.doc.length; k++) {
      const g = this.doc[k] as Feature & BodyScope;
      if (!/^(extrude|revolve|sweep|loft|sheet|hole)$/.test(g.type)) continue;
      if (c.scope.newBody) {
        if (first) g.newBody = true;
        first = false;
      } else g.bodies = c.scope.bodies;
    }
  }

  /** After a feature: the Mill body of each body version it made. */
  private endBodies(f: SwFeature): void {
    const c = this.cur;
    this.cur = null;
    const L = f.bodies;
    if (!c || !L || f.suppressed) return;
    if (c.vol) for (const [id, v] of c.vol) if (this.cutNothing(id, v)) this.turnDraft(f, id, c.from, v);
    const now = this.eng.bodyList.map((b) => b.id);
    let ids: (string | undefined)[];
    if (!L.in.length) {
      // A feature that starts bodies: the bodies new since, in the order made.
      const fresh = now.filter((id) => !c.before.includes(id));
      ids = L.out.map((_, k) => fresh[k]);
      if (c.before.length && fresh.length) this.notes.push(`${f.record.name}: ${fresh.length === 1 ? "a separate body" : `${fresh.length} separate bodies`}`);
    } else {
      // A feature that works on bodies: the body that holds the result, or the one body of the part.
      const was = [...new Set(L.in.map((v) => this.swBody.get(v)))].filter((x): x is string => !!x && now.includes(x));
      const one = was[0] ?? (now.length === 1 ? now[0] : undefined);
      // Bodies made by a feature that also works on bodies: each body new since takes a version, in the order made.
      const fresh = now.filter((id) => !c.before.includes(id));
      ids = L.out.length > 1 && fresh.length >= L.out.length ? L.out.map((_, k) => fresh[k]) : L.out.map(() => one);
      if (c.scope?.bodies && c.before.length > 1) this.notes.push(`${f.record.name}: on ${c.scope.bodies.length} of the ${c.before.length} bodies`);
    }
    // A split: the version k is the piece k that Mill made.
    const pieces = this.splitPieces.get(f.record.id);
    if (pieces) ids = L.out.map((_, k) => pieces[k]);
    L.out.forEach((v, k) => {
      const id = ids[k];
      if (!id) return;
      this.swBody.set(v, id);
      if (L.tags.length === L.out.length) this.swTag.set(L.tags[k], id);
    });
  }

  /** True when the body `id` still holds the volume `v` it held before the feature just read. */
  private cutNothing(id: string, v: number): boolean {
    const b = this.eng.bodyList.find((x) => x.id === id);
    return !!b && Math.abs(R.measureVolume(b.shape) - v) <= 1e-7 * (1 + v);
  }

  /**
   * A cut that SolidWorks kept to a body and that removed nothing from that body in Mill: SolidWorks refuses a cut that
   * removes nothing, so an open draft of the body leans the other way. Turn the latest open draft of the body, and keep
   * the turn only if the cut then removes material.
   */
  private turnDraft(f: SwFeature, body: string, from: number, v: number): void {
    for (let k = this.openDrafts.length - 1; k >= 0; k--) {
      const d = this.openDrafts[k];
      if (d.body !== body) continue;
      const g = this.doc.find((x) => x.id === d.id) as (Feature & { flip?: boolean }) | undefined;
      if (!g) continue;
      const was = g.flip;
      g.flip = !was;
      const cut = this.doc.splice(from);
      this.build();
      const before = this.eng.bodyList.find((b) => b.id === body);
      const v0 = before ? R.measureVolume(before.shape) : v;
      this.doc.push(...cut);
      this.build();
      if (!this.cutNothing(body, v0)) {
        this.openDrafts.splice(k, 1);
        this.notes.push(`${d.name}: leans the other way, since ${f.record.name} removes nothing from the body otherwise`);
        return;
      }
      g.flip = was;
      this.build();
    }
  }

  /** Volume of a shape minus another; zero if either is missing or the kernel fails. */
  /** Set while a feature is tried again after no version matched, with cuts that stand off the stored solid by a hair. */
  private robust = false;
  /** Set when a measure saw a boolean of the kernel fail (the cut of a shape out of the stored solid gave more than the shape holds). */
  private garbage = false;
  /** Patterns and mirrors that copy holes alone: the holes take the copies as positions. */
  private folded = new Set<number>();
  /** Set while the versions of a feature are measured with the hair standoff from the first pass. */
  private robustFirst = false;
  /** Set while cutVolume measures a shape moved by a hair after the kernel failed on it. */
  private moving = false;
  /** Set once the drawn circles were turned to move their seams (see edges). */
  private turned = false;

  private cutVolume(a: any, b: any): number {
    if (!a) return 0;
    if (!b) return R.measureVolume(a);
    const once = (x: any): number => {
      let cut: { shape: any; history: any };
      try {
        cut = K.boolean(x, b, "cut");
      } catch (err) {
        // The two share too many surfaces for the kernel (a post as wide as a hole of the stored solid): the cut of the
        // shape moved by a hair stands in.
        if (this.moving) throw err;
        this.moving = true;
        // A move deletes the shape it moves (the part or the stored solid here), so the move starts from a copy.
        const c = x.clone().translate(2e-5, 1e-5, 1.5e-5);
        try {
          return once(c);
        } finally {
          c.delete();
          this.moving = false;
        }
      }
      const { shape, history } = cut;
      history.dispose();
      try {
        return R.measureVolume(shape);
      } catch {
        return 0;
      } finally {
        shape.delete(); // the WASM kernel frees only on delete()
      }
    };
    // Shapes that share a curved surface with the stored solid (a sphere on a sphere) can fool the kernel's boolean.
    // The cut of the shape moved by 0.01 and by 0.02 mm, run back to no move, then gives the volume. A move deletes
    // the shape it moves, so each move starts from a copy.
    if (this.robust) {
      const moved = (d: number) => {
        const c = a.clone().translate(d * 1.3, d * 0.7, d * 1.1);
        try {
          return once(c);
        } finally {
          c.delete();
        }
      };
      return Math.max(0, 2 * moved(0.01) - moved(0.02));
    }
    const v = once(a);
    return v;
  }

  /** True once a contour of exact B-splines is in the part. */
  private splined = false;
  /** A sweep along a helix was read: the part is checked by points on its faces (see helixAlike). */
  private helixSwept = false;

  private difference(body: any): number {
    return this.cutVolume(body, this.target) + this.cutVolume(this.target, body);
  }

  /** The sketch entities whose side faces of the feature are in the stored solid. */
  private swept(feature: number): Set<number> {
    const out = new Set<number>();
    for (const f of this.solid?.faces ?? [])
      for (const nm of f.names) for (const part of nm) if (part.feature === feature && (part.values.length === 1 || part.values[1] === -1)) out.add(part.values[0]);
    return out;
  }

  /** The axis of the round faces that the feature made in the stored solid, or null. */
  private solidAxis(feature: number): { p: V3; d: V3 } | null {
    for (const f of this.solid?.faces ?? []) {
      if (!f.a || !f.p || !/CYLINDER|CONE|TORUS/.test(f.type)) continue;
      if (f.names.some((nm) => nm[0]?.feature === feature)) return { p: f.p, d: f.a };
    }
    return null;
  }

  /** The Mill name of a SolidWorks face, or null when the face comes from a feature Mill did not make. */
  private millName(n: SwFaceName): string | null {
    // A cut face of a body split: Split1 values 0 and 1 wrap the face the split went through.
    if (n.inner && this.made.get(n.feature)?.split) return `${this.made.get(n.feature)!.id}.cut${Math.min(Math.max(n.values[0], 0), 1)}`;
    if (n.inner && this.made.get(n.feature)?.pattern) {
      // A copy that a Mill pattern made: the face of the source, with the number of the copy.
      if (n.values.slice(1).some((x) => x !== 0)) return null;
      const inner = this.millName(n.inner);
      return inner ? `${inner}@${n.values[0]}` : null;
    }
    if (n.inner && this.made.get(n.feature)?.mirror) {
      // The mirror image of a face of an extrude, cut or revolve, or of a face of another mirror: the face of the source
      // with ~m, once for each mirror.
      let inner = n;
      while (inner.inner && this.made.get(inner.feature)?.mirror) inner = inner.inner;
      if (inner.inner || inner === n || !/^(extrude|cut|revolve|revcut)$/.test(this.made.get(inner.feature)?.kind ?? "")) return null;
      const name = this.millName(n.inner);
      return name ? `${name}~m` : null;
    }
    if (n.inner && !n.values.length && this.made.get(n.feature)?.kind === "shell") {
      // An inner wall of a shell: Mill names the wall after the face of the part it sits behind.
      const outer = this.millName(n.inner);
      return outer ? `${this.made.get(n.feature)!.id}.in:${outer}` : null;
    }
    if (n.inner) {
      // A copy that a pattern or mirror made: named by the feature of the innermost name, if that feature folded the
      // copies in (holes do).
      let inner = n;
      while (inner.inner) inner = inner.inner;
      return this.made.get(inner.feature)?.faces?.get(nameKey(n)) ?? null;
    }
    const m = this.made.get(n.feature);
    if (!m) return null;
    if (m.kind === "extrude" || m.kind === "cut" || m.kind === "revolve" || m.kind === "revcut") {
      // A side face is (entity) or (entity, -1, 0). A cap is (0 or 1, region) or (0 or 1, region, 0), where region
      // numbers the separate outlines of the profile; Mill names the caps of the second and later outlines with #k.
      const v = n.values;
      if ((v.length === 1 || v[1] === -1) && m.sides?.has(v[0])) return `${m.id}.${m.sides.get(v[0])}${m.suffix ?? ""}`;
      if (v.length >= 2 && (v[0] === 0 || v[0] === 1) && v[1] >= 0 && v.slice(2).every((x) => x === 0)) return `${m.id}.${(v[0] === 0) !== !!m.contour ? "start" : "end"}${m.suffix ?? ""}`;
      return null;
    }
    return m.faces?.get(nameKey(n)) ?? null;
  }

  /**
   * An open profile of two lines that meet at a corner (the other two sides of the cut lie out in the air): the closed
   * profile is the parallelogram on one side of the corner, and the cut runs one way from the profile plane. The faces
   * of the feature in the stored solid settle both, with no boolean: each line is the wall of a stored face, and the
   * outward normal of that face (from the oriented face of the stored solid) points into the material that the cut
   * removed. The parallelogram spanned by the two lines lies on the removed side of both lines, or the removed side is
   * everything around the corner but that parallelogram (`opposite`). The walls lie on one side of the profile plane, and the cut runs to that side. `opposite` is
   * null and `side` 0 where the stored faces do not decide (the caller then keeps the parallelogram the lines span and
   * tries both directions).
   */
  private cornerOf(sk: SwSketch, sw: SwFrame, feature: number): { opposite: boolean | null; side: number } | null {
    const live = sk.segments.filter((g) => !g.construction && g.kind === "line" && g.a !== g.b);
    if (live.length !== 2 || sk.segments.some((g) => !g.construction && g.kind !== "line")) return null;
    const P = (i: number): V2 | null => sk.points[i] ?? null;
    const eq = (i: number, j: number): boolean => {
      const a = P(i), b = P(j);
      return !!a && !!b && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 * (1 + Math.hypot(a[0], a[1]));
    };
    const [g, h] = live;
    const ends: [number, number][] = [[g.a, g.b], [g.b, g.a]];
    const meet = ends.find(([c]) => eq(c, h.a) || eq(c, h.b));
    if (!meet) return null;
    const cG = meet[0], aG = meet[1];
    const bH = eq(cG, h.a) ? h.b : h.a;
    const [pA, pB, pC] = [P(aG), P(bH), P(cG)];
    if (!pA || !pB || !pC) return null;
    const world = (p: V2): V3 => add(sw.o, add(scale(sw.x, p[0]), scale(sw.y, p[1])));
    const [wA, wB, wC] = [world(pA), world(pB), world(pC)];
    // The stored face of each line and its oriented twin in the stored solid.
    const wall = (id: number): { n: V3; lo: number; hi: number } | null => {
      const stored = (this.solid?.faces ?? []).filter((f) => f.type === "PLANE" && f.p && f.n && f.names.some((nm) => nm[0]?.feature === feature && nm[0].values.length === 1 && nm[0].values[0] === id));
      if (stored.length !== 1) return null;
      const st = stored[0];
      const hits: { n: V3; lo: number; hi: number; d: number }[] = [];
      for (const face of this.target.faces) {
        if (face.geomType !== "PLANE") continue;
        const c = face.center;
        const bb = face.boundingBox.bounds as [V3, V3];
        const q = face.normalAt();
        const n: V3 = [q.x, q.y, q.z];
        if (Math.abs(dot(n, st.n!)) < Math.cos((2 * Math.PI) / 180) * norm(n) * norm(st.n!)) continue;
        if (Math.abs(dot(sub([c.x, c.y, c.z], st.p!), st.n!)) > 0.5) continue;
        // The stored point lies on the wall's plane near the wall: the faces of the images (mirror copies) share the plane
        // and are farther off.
        const out = [0, 1, 2].reduce((acc, i) => acc + Math.max(0, bb[0][i] - st.p![i], st.p![i] - bb[1][i]) ** 2, 0);
        let lo = Infinity, hi = -Infinity;
        for (const x of [0, 1])
          for (const y of [0, 1])
            for (const z of [0, 1]) {
              const hgt = dot(sub([bb[x][0], bb[y][1], bb[z][2]], sw.o), sw.n);
              lo = Math.min(lo, hgt);
              hi = Math.max(hi, hgt);
            }
        hits.push({ n: unit(n), lo, hi, d: Math.sqrt(out) });
      }
      hits.sort((a, b) => a.d - b.d);
      return hits.length && (hits.length === 1 || hits[1].d > 2 * hits[0].d + 1) ? hits[0] : null;
    };
    const wg = wall(g.id), wh = wall(h.id);
    if (!wg || !wh) return { opposite: null, side: 0 };
    // The line g runs from the corner to A, the line h to B. The span parallelogram lies toward B across g and toward A across h.
    const sg = dot(wg.n, sub(wB, wC)), sh = dot(wh.n, sub(wA, wC));
    const eps = 1e-6;
    const opposite = sg > eps && sh > eps ? false : sg < -eps && sh < -eps ? true : null;
    const tol = 1e-6 * (1 + Math.hypot(...sw.o));
    const lo = Math.min(wg.lo, wh.lo), hi = Math.max(wg.hi, wh.hi);
    const side = lo >= -tol ? 1 : hi <= tol ? -1 : 0;
    return { opposite, side };
  }

  /**
   * Add a profile for the sketch and return its id and the side-face names. With `shift`, the profile lies that far
   * (mm) along the normal of the SolidWorks sketch from the sketch's own plane (an extrude whose start is offset).
   */
  /** The frame of a plane of the document, a reference plane that the reader added included. */
  private frameOf(plane: PlaneRef): Frame {
    return frameOf(plane, this.datums);
  }

  /**
   * A reference plane for a sketch on a slanted plane that holds the direction of one of the model axes (a plane through
   * the axis of a turned part at 45 degrees): the base plane through that axis nearest the slanted plane, turned about
   * the axis and moved along the normal. One plane of the file is one reference plane, however many sketches lie on it.
   * Null for a plane that holds the direction of no model axis.
   */
  private turnedPlane(sk: SwSketch, sw: SwFrame): PlaneRef | null {
    const n = unit(sw.n);
    const k = [0, 1, 2].find((i) => Math.abs(n[i]) < 1e-9);
    if (k === undefined) return null;
    const d: V3 = [0, 0, 0];
    d[k] = 1;
    const from = (["XY", "XZ", "YZ"] as const).filter((b) => Math.abs(dot(baseFrame(b).n, d)) < 1e-9).sort((p, q) => Math.abs(dot(baseFrame(q).n, n)) - Math.abs(dot(baseFrame(p).n, n)))[0];
    const n0 = baseFrame(from).n;
    const angle = Math.round(((Math.atan2(dot(n, cross(d, n0)), dot(n, n0)) * 180) / Math.PI) * 1e9) / 1e9;
    const offset = dot(sw.o, n);
    const held = sk.on?.kind === "plane" ? this.tree.planes.get(sk.on.plane) : undefined;
    const id = held ? `sw${held.id}` : `sw${sk.id}p`;
    if (!this.doc.some((g) => g.id === id)) {
      const about = { kind: "base", name: (["x", "y", "z"] as const)[k] } as const;
      this.doc.push({ id, name: held?.name ?? `${sk.name} plane`, type: "plane", from: { kind: "base", name: from }, about, angle, offset });
      this.notes.push(`${held?.name ?? sk.name}: the ${from} plane turned ${angle.toPrecision(6)} degrees about the ${about.name} axis${offset ? `, moved ${offset.toPrecision(6)} mm` : ""}`);
    }
    this.datums[id] = turnedFrame(baseFrame(from), { p: [0, 0, 0], d }, angle, offset);
    return { kind: "datum", id };
  }

  /** The frame of a sketch in model space, in millimeters: the frame read from the file, or the model axes at the height of the plane or face. */
  private swFrameOf(sk: SwSketch): SwFrame {
    if (!sk.on) throw new Fail(`The placement of ${sk.name} is not read yet`);
    if (sk.on.kind === "frame" || sk.on.frame) return sk.on.frame!;
    // The model axes, at the height of the plane or face.
    let z = 0;
    if (sk.on.kind === "plane") {
      // The height of a plane made from the Front Plane. When the frame read for the plane does not face along z, that
      // frame is not the plane's own, so the offset written in the plane's record gives the height instead.
      const pl = this.tree.planes.get(sk.on.plane);
      z = pl?.frame && Math.abs(Math.abs(pl.frame.n[2]) - 1) > 1e-9 && pl.offset !== undefined ? pl.offset : (pl?.frame?.o[2] ?? 0);
    }
    else {
      const face = this.findFace(sk.on.face, null);
      if (!face) throw new Fail(`The face under ${sk.name} is not in the part as rebuilt`);
      if (Math.abs(Math.abs(face.n[2]) - 1) > 1e-9) throw new Fail(`${sk.name} has the model axes on a face that does not face along z`);
      z = face.c[2];
    }
    return { ...MODEL, o: [0, 0, z] };
  }

  private sketch(sk: SwSketch, feature: number, thin?: [number, number], tag = "", rib?: { dir: V3; depth: number }, flipLines?: Set<number>, shift = 0): { id: string; sides: Map<number, string> } {
    let sw = this.swFrameOf(sk);
    if (shift) sw = { ...sw, o: add(sw.o, scale(sw.n, shift)) };
    let plane: PlaneRef | null = null;
    if (sk.on?.kind === "face" && !shift) {
      const face = this.findFace(sk.on.face, sw);
      if (face) plane = { kind: "face", sig: { c: face.c, n: face.n, ...(face.name ? { name: face.name } : {}) } };
    }
    plane ??= basePlaneOf(sw) ?? this.turnedPlane(sk, sw);
    if (!plane) throw new Fail(`${sk.name} lies on a slanted plane, which is not read yet`);
    const corner = thin || rib ? null : this.cornerOf(sk, sw, feature);
    this.cornerHint = corner;
    if (corner) this.notes.push(`${sk.name}: corner profile ${corner.opposite === null ? "spanned by the lines" : corner.opposite ? "around the corner, away from the span of the lines" : "spanned by the lines"} by the stored walls${corner.side ? `, cut toward ${corner.side > 0 ? "+" : "-"}n` : ""}`);
    const several = (this.tree.features[this.index.get(feature) ?? -1]?.bodies?.out.length ?? 0) > 1 && !thin && !rib;
    const { profiles, sides } = profilesOf(sk, sw, this.frameOf(plane), this.swept(feature), thin, rib, !!corner?.opposite, several, flipLines);
    this.lastSw = sw;
    // A sketch that a second feature extrudes in other outlines (a feature with no sketch of its own) gets a new profile.
    let id = `sw${sk.id}${tag}`;
    while (this.doc.some((g) => g.id === id)) id += `_${feature}`;
    const name = sk.name.replace(/^Sketch(\d+)$/, "Profile$1");
    const feat: SketchFeature = { id, name, type: "sketch", plane, profiles };
    this.doc.push(feat);
    return { id, sides };
  }

  /**
   * The profile of a placed sketch. A sketch that gives no outline, for a feature whose walls in the stored solid name
   * entities the sketch does not hold (the letters of text, which the reader cannot draw), takes the contour of the
   * caps in the stored solid (see contour).
   */
  private sketchOrCaps(sk: SwSketch, f: SwFeature): { id: string; sides: Map<number, string> } {
    const n = this.doc.length;
    try {
      return this.sketch(sk, f.record.id);
    } catch (err) {
      const held = new Set(sk.segments.map((g) => g.id));
      const unheld = (this.solid?.faces ?? []).some((g) => g.names.some((nm) => nm.length === 1 && nm[0].feature === f.record.id && nm[0].values.length >= 2 && nm[0].values[1] === -1 && !held.has(nm[0].values[0])));
      if (!(err instanceof Fail) || !unheld) throw err;
      this.doc.length = n;
      try {
        const made = this.contour(sk, f);
        this.notes.push(`${sk.name}: the walls of ${f.record.name} come from entities the reader does not draw (text, say)`);
        return made;
      } catch {
        throw err;
      }
    }
  }

  /**
   * The frame that stands for a sketch with no placement: the frame that follows its reference to a face, or, where the
   * reference names a flat cap that faces along z and no frame was stored, the model axes at the height of that cap.
   */
  private nearFrame(sk: SwSketch): SwFrame | undefined {
    if (sk.near || !sk.faceRef) return sk.near;
    // The reference holds one value: the number of a cap (as the caps are named, with the outline and a zero) or of a
    // sketch entity that swept a side face.
    const ref = sk.faceRef;
    const face = [{ ...ref, values: [ref.values[0], 0, 0] }, ref].map((nm) => this.findFace(nm, null)).find((g) => g && Math.abs(Math.abs(g.n[2]) - 1) < 1e-9);
    return face ? { ...MODEL, o: [0, 0, face.c[2]] } : undefined;
  }

  /**
   * The profile of a sketch with no placement: the contour that the stored solid gives (see contour), or where it gives
   * none, the sketch placed by the frame that follows its reference to a face (see SwSketch.near).
   */
  private contourOrNear(sk: SwSketch, f: SwFeature): { id: string; sides: Map<number, string> } {
    // The frame stands first if a flat face of the part as rebuilt lies in its plane (the face the sketch is on), and the
    // frame puts the lines and arcs of the sketch on the walls that the feature made from them.
    // A sketch whose reference names a face but stores no frame has the model axes, at the height of that face.
    const near = this.nearFrame(sk);
    const onFace = (sw: SwFrame) => (this.last ?? this.build()).faces.some((g) => g.planar && Math.abs(Math.abs(dot(g.n, sw.n)) - 1) < 1e-9 && Math.abs(dot(sub(g.c, sw.o), sw.n)) < 1e-6 * (1 + Math.hypot(...g.c)));
    if (near && !this.farFrames.has(sk) && onFace(near)) {
      // The axes of the frame can lie a quarter turn or a half turn off the axes of the sketch (a hexagon looks the same
      // under a half turn, and only the walls that the features made from its lines tell the turns apart).
      const turned = (q: number): SwFrame => {
        const c = Math.round(Math.cos(q)), n = Math.round(Math.sin(q));
        return { ...near, x: add(scale(near.x, c), scale(near.y, n)), y: add(scale(near.y, c), scale(near.x, -n)) };
      };
      const frame = [near, turned(Math.PI), turned(Math.PI / 2), turned(-Math.PI / 2)].find((fr) => this.wallsFit(sk, f, fr));
      if (frame) {
        sk.on = { kind: "frame", frame };
        this.notes.push(`${sk.name}: placed by the frame that follows the reference to a face${frame === near ? "" : ", turned about the normal"}. This puts the lines on the walls of the feature`);
        return this.sketch(sk, f.record.id);
      }
    }
    try {
      return this.contour(sk, f);
    } catch (err) {
      if (!(err instanceof Fail) || !sk.near) throw err;
      sk.on = { kind: "frame", frame: sk.near };
      this.notes.push(`${sk.name}: placed by the frame that follows the reference to a face`);
      return this.sketch(sk, f.record.id);
    }
  }

  /**
   * True if the frame `sw` puts each line of the sketch that swept a flat wall of the feature in the stored solid into
   * the plane of that wall, and each arc that swept a round wall on the axis of that wall at its radius (one wall at
   * least).
   */
  private wallsFit(sk: SwSketch, f: SwFeature, sw: SwFrame): boolean {
    const world = (q: V2): V3 => add(sw.o, add(scale(sw.x, q[0]), scale(sw.y, q[1])));
    const tol = (p: V3) => 1e-6 * (1 + Math.hypot(...p));
    let checked = 0;
    for (const face of this.solid?.faces ?? []) {
      for (const nm of face.names) {
        const part = nm.find((x) => x.feature === f.record.id && (x.values.length === 1 || x.values[1] === -1));
        const g = part && sk.segments.find((x) => x.id === part.values[0] && !x.construction);
        if (!g || !face.p) continue;
        const ends = [sk.points[g.a], sk.points[g.b]];
        if (g.kind === "line" && face.type === "PLANE" && face.n) {
          if (ends.some((q) => !q)) continue;
          for (const q of ends) {
            const w = world(q!);
            if (Math.abs(dot(sub(w, face.p), face.n)) > tol(w)) return false;
          }
          checked++;
        } else if (g.kind === "arc" && (face.type === "CYLINDER" || face.type === "CONE") && face.a && face.r !== undefined) {
          const c = sk.points[g.c];
          if (!c || !ends[0]) continue;
          // The radius of a cone is the one at its point, so the sketch plane has to pass through that point.
          if (face.type === "CONE" && Math.abs(dot(sub(face.p, sw.o), sw.n)) > tol(face.p)) continue;
          const w = world(c);
          const d = sub(w, face.p);
          if (Math.hypot(...sub(d, scale(face.a, dot(d, face.a)))) > tol(w)) return false;
          if (Math.abs(Math.hypot(ends[0][0] - c[0], ends[0][1] - c[1]) - face.r) > tol(w)) return false;
          checked++;
        }
      }
    }
    return checked > 0;
  }

  /**
   * A sketch with no placement (a contour chosen on model edges, in the sketch of a derived feature): its profile is
   * the end cap of the feature in the stored solid, read edge by edge (lines, arcs, circles, exact B-splines), in the
   * plane of the cap. The feature runs into the material, against the outward normal of the stored cap.
   */
  private contour(sk: SwSketch, f: SwFeature): { id: string; sides: Map<number, string> } {
    let cap: SolidFace | undefined;
    let bare: SolidFace | undefined;
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n) continue;
      // A cap is named (1, region) or (1, region, 0); a side face (1) is the wall of sketch entity 1.
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && x.values.length >= 2 && x.values[0] === 1 && x.values.slice(1).every((y) => y === 0 || y === 100000 || y === 1));
      if (part) cap = face;
      // A file that writes the cap of a derived feature as (1) alone: the last resort, after the round walls.
      else if (face.names.some((nm) => nm[0]?.feature === f.record.id && nm[0].values.length === 1 && nm[0].values[0] === 1)) bare = face;
    }
    if (!cap) {
      try {
        return this.wallContour(sk, f);
      } catch (err) {
        if (!bare) throw err;
        cap = bare;
      }
    }
    // The stored normal of a plane can point either way: the extrude runs into the material, against the normal that points out.
    const sw: SwFrame = { ...MODEL, o: cap.p!, n: cap.out ? scale(cap.out, -1) : cap.n! };
    const plane = basePlaneOf(sw);
    if (!plane) throw new Fail(`${sk.name} lies on a slanted plane, which is not read yet`);
    const fr = this.frameOf(plane);
    const topo = topoOf(this.target);
    const tol = 1e-6 * (1 + Math.hypot(...cap.p!));
    let fi = -1;
    topo.fmeta.forEach((m, i) => {
      if (!m.planar || Math.abs(Math.abs(dot(m.n, fr.n)) - 1) > 1e-9 || Math.abs(dot(sub(m.c, fr.o), fr.n)) > tol) return;
      if (fi < 0 || m.area > topo.fmeta[fi].area) fi = i;
    });
    if (fi < 0) throw new Fail(`The end cap of ${sk.name} is not in the stored solid`);
    const profiles: Profile[] = [];
    const pts: PathPoint[] = [];
    const segs: PathSegment[] = [];
    let next = 1;
    const at = (q: V2): number => {
      const hit = pts.find((r) => Math.hypot(r.x - q[0], r.y - q[1]) < 1e-5);
      if (hit) return hit.id;
      pts.push({ id: next, x: q[0], y: q[1] });
      return next++;
    };
    // Other flat faces in the same plane (the floors of several round holes are separate faces) add their circles, which
    // the walls of the feature below confirm.
    const level = new Set<number>();
    topo.fmeta.forEach((m, i) => {
      if (i !== fi && m.planar && Math.abs(Math.abs(dot(m.n, fr.n)) - 1) <= 1e-9 && Math.abs(dot(sub(m.c, fr.o), fr.n)) <= tol) level.add(i);
    });
    // A feature made from text ends in one cap for each letter. The caps are separate faces in one plane, named
    // (1, letter, 0) in the stored solid. A face in that plane whose straight edges all lie on flat walls of the feature
    // is one of these caps; the edges of each such cap join the contour.
    const capFaces = new Set([fi]);
    const level0 = (g: SolidFace) => g.type === "PLANE" && !!g.p && !!g.n && Math.abs(Math.abs(dot(g.n, fr.n)) - 1) < 1e-9 && Math.abs(dot(sub(g.p, cap!.p!), fr.n)) < tol;
    const letters = (this.solid?.faces ?? []).filter((g) => level0(g) && g.names.some((nm) => nm.length === 1 && nm[0].feature === f.record.id && nm[0].values.length === 3 && nm[0].values[0] === 1 && nm[0].values[1] >= 0 && nm[0].values[2] === 0));
    if (letters.length > 1) {
      const flat = (this.solid?.faces ?? []).filter((g) => g.type === "PLANE" && g.p && g.n && g.names.some((nm) => nm.length === 1 && nm[0].feature === f.record.id && nm[0].values.length >= 2 && nm[0].values[1] === -1));
      const onWall = (e: EdgeMeta) => flat.some((g) => [e.a, e.b].every((q) => Math.abs(dot(sub(q, g.p!), g.n!)) < tol));
      for (const i of level) {
        const lines = topo.emeta.filter((e, ei) => !e.seam && e.type === "LINE" && topo.faceOfEdge[ei].includes(i));
        if (lines.length && lines.every(onWall)) capFaces.add(i);
      }
    }
    topo.emeta.forEach((e, ei) => {
      if (e.seam) return;
      const onCap = topo.faceOfEdge[ei].some((i) => capFaces.has(i));
      if (!onCap && !topo.faceOfEdge[ei].some((i) => level.has(i))) return;
      const pr = projectEdge(e, fr);
      if (!pr) {
        if (!onCap) return;
        throw new Fail(`An edge of the contour of ${sk.name} (${e.type}) is not read yet`);
      }
      if (!onCap && pr.type !== "circle") return;
      if (pr.type === "circle" && profiles.some((q) => q.type === "circle" && Math.hypot(q.x - pr.x, q.y - pr.y) < 1e-6 * (1 + pr.r) && Math.abs(q.r - pr.r) < 1e-6 * (1 + pr.r))) return;
      if (pr.type === "circle") profiles.push({ type: "circle", x: pr.x, y: pr.y, r: pr.r });
      else if (pr.type === "poly") segs.push({ id: next++, a: at(pr.pts[0]), b: at(pr.pts[1]), ...(pr.bulge?.[0] ? { bulge: pr.bulge[0] } : {}) });
      else if (pr.type === "path") {
        // One piece for a spline edge; an ellipse is a chain of pieces.
        for (const g of pr.segs) {
          const a = pr.pts.find((r) => r.id === g.a)!, b = pr.pts.find((r) => r.id === g.b)!;
          segs.push({ id: next++, a: at([a.x, a.y]), b: at([b.x, b.y]), ...(g.spline ? { spline: g.spline } : {}) });
        }
      }
    });
    // The end cap of the finished part also borders holes that later features cut through it. A circle is a loop of the
    // profile only if the feature has a round wall of that radius about the center: the stored walls of the feature say.
    const walls = (this.solid?.faces ?? []).filter((g) => g.type === "CYLINDER" && g.p && g.a && g.r !== undefined && g.names.some((nm) => nm[0]?.feature === f.record.id));
    const own = (q: { x: number; y: number; r: number }): boolean => {
      const c = add(fr.o, add(scale(fr.x, q.x), scale(fr.y, q.y)));
      return walls.some((g) => {
        const v = sub(c, g.p!);
        return Math.abs(g.r! - q.r) < 1e-6 * (1 + q.r) && norm(sub(v, scale(g.a!, dot(g.a!, v)))) < 1e-6 * (1 + q.r);
      });
    };
    for (let k = profiles.length - 1; k >= 0; k--) {
      const q = profiles[k];
      if (q.type === "circle" && !own(q)) profiles.splice(k, 1);
    }
    // A later blend or chamfer trims the cap of the stored solid (its circle is smaller than the wall of the feature, or
    // gone): the round walls of the feature, about an axis normal to the cap, then give the circles of the profile.
    if (!profiles.length && !segs.length) {
      for (const g of walls) {
        if (Math.abs(Math.abs(dot(g.a!, fr.n)) - 1) > 1e-9) continue;
        const v = sub(g.p!, fr.o);
        const q = { type: "circle" as const, x: dot(v, fr.x), y: dot(v, fr.y), r: g.r! };
        if (!profiles.some((o) => o.type === "circle" && Math.hypot(o.x - q.x, o.y - q.y) < 1e-6 * (1 + q.r) && Math.abs(o.r - q.r) < 1e-6 * (1 + q.r))) profiles.push(q);
      }
    }
    if (segs.length) profiles.unshift({ type: "path", pts, segs, next });
    if (!profiles.length) throw new Fail(`The end cap of ${sk.name} has no edges`);
    if (segs.some((g) => g.spline)) this.splined = true;
    this.lastSw = sw;
    let id = `sw${sk.id}c`;
    while (this.doc.some((g) => g.id === id)) id += `_${f.record.id}`;
    this.contoured.add(id);
    this.doc.push({ id, name: sk.name.replace(/^Sketch(\d+)/, "Profile$1"), type: "sketch", plane, profiles });
    this.notes.push(`${sk.name}: contour read from the end cap of the stored solid`);
    return { id, sides: this.contourSides(f, fr, profiles) };
  }

  /**
   * The names of the walls of a contour read from the end cap: each stored wall of the feature (named for an entity of
   * the sketch) stands on one edge of the contour. A plane wall holds both ends of a line, a round wall holds a
   * circle or both ends of an arc at its radius, and a free-form wall stands on the one spline left (by elimination).
   */
  private contourSides(f: SwFeature, fr: Frame, profiles: Profile[]): Map<number, string> {
    const sides = new Map<number, string>();
    const walls: { g: SolidFace; e: number }[] = [];
    for (const g of this.solid?.faces ?? [])
      for (const nm of g.names)
        if (nm.length === 1 && nm[0].feature === f.record.id && (nm[0].values.length === 1 || nm[0].values[1] === -1)) walls.push({ g, e: nm[0].values[0] });
    const world = (x: number, y: number): V3 => add(fr.o, add(scale(fr.x, x), scale(fr.y, y)));
    const tol = 1e-6 * (1 + Math.hypot(...fr.o));
    const onPlane = (g: SolidFace, q: V3): boolean => !!g.p && !!g.n && Math.abs(dot(sub(q, g.p), g.n)) < tol;
    const fromAxis = (g: SolidFace, q: V3): number => {
      const v = sub(q, g.p!);
      return norm(sub(v, scale(g.a!, dot(g.a!, v))));
    };
    const onRound = (g: SolidFace, q: V3): boolean => g.type === "CYLINDER" && !!g.p && !!g.a && g.r !== undefined && Math.abs(fromAxis(g, q) - g.r) < tol;
    const left = new Set(walls);
    const free: { seg: PathSegment; k: number; ends: number[] }[] = [];
    // The stored wall each matched segment stands on, by the points at its ends.
    const atEnd = new Map<number, SolidFace[]>();
    const hold = (pt: number, g: SolidFace): void => {
      atEnd.set(pt, [...(atEnd.get(pt) ?? []), g]);
    };
    profiles.forEach((pr, k) => {
      if (pr.type === "circle") {
        const q = world(pr.x + pr.r, pr.y), c = world(pr.x, pr.y);
        const w = [...left].find((x) => onRound(x.g, q) && fromAxis(x.g, c) < tol);
        if (w) {
          sides.set(w.e, `s${k}.0`);
          left.delete(w);
        }
        return;
      }
      if (pr.type !== "path") return;
      for (const seg of pr.segs) {
        if (seg.spline) {
          free.push({ seg, k, ends: [seg.a, seg.b] });
          continue;
        }
        const a = pr.pts.find((r) => r.id === seg.a), b = pr.pts.find((r) => r.id === seg.b);
        if (!a || !b) continue;
        const A = world(a.x, a.y), B = world(b.x, b.y);
        const w = [...left].find((x) => (seg.bulge ? onRound(x.g, A) && onRound(x.g, B) : x.g.type === "PLANE" && onPlane(x.g, A) && onPlane(x.g, B)));
        if (w) {
          sides.set(w.e, `s${k}.g${seg.id}`);
          left.delete(w);
          hold(seg.a, w.g);
          hold(seg.b, w.g);
        }
      }
    });
    // A spline stands on the free-form wall that borders the walls of the segments at its ends; one spline left takes
    // the one free-form wall left.
    let rest = [...left].filter((x) => x.g.type === "B_SURFACE");
    const open: typeof free = [];
    for (const fr of free) {
      const by = fr.ends.flatMap((pt) => atEnd.get(pt) ?? []);
      const hits = by.length ? rest.filter((x) => by.every((g) => x.g.nb.includes(g.id))) : [];
      const w = hits.length === 1 ? hits[0] : free.length === 1 && rest.length === 1 ? rest[0] : null;
      if (!w) {
        open.push(fr);
        continue;
      }
      sides.set(w.e, `s${fr.k}.g${fr.seg.id}`);
      rest = rest.filter((x) => x !== w);
    }
    // The splines left over and one free-form wall left over: one closed spline of the sketch that the end cap splits
    // into pieces, each a wall of its own in Mill. The wall is named for the first piece; the others are its pieces.
    if (open.length > 1 && rest.length === 1) {
      const id = `sw${f.record.id}`;
      sides.set(rest[0].e, `s${open[0].k}.g${open[0].seg.id}`);
      this.pieces.set(`${id}.s${open[0].k}.g${open[0].seg.id}`, open.slice(1).map((fr) => `${id}.s${fr.k}.g${fr.seg.id}`));
    }
    return sides;
  }

  /**
   * A contour that is one full circle, for a feature that left no end cap in the stored solid (a cut through the
   * part): the round wall the feature made gives the plane (through the point of the wall, square to its axis) and
   * the circle. The depth and the side are left to the versions of the feature.
   */
  private wallContour(sk: SwSketch, f: SwFeature): { id: string; sides: Map<number, string> } {
    const fail = new Fail(`The placement of ${sk.name} is not read yet`);
    const g = sk.segments.filter((x) => !x.construction);
    if (g.some((x) => x.kind !== "arc" || x.a !== x.b)) throw fail;
    // The radius of each circle of the sketch; the stored round walls of the feature, on parallel axes, place them.
    const radii: number[] = [];
    // A sketch whose points the file does not give (a null point record) has no radius: the round walls of the feature
    // are its circles, and the walls say how many there are.
    let blind = !g.length;
    for (const c of g) {
      const rim = sk.points[c.a], mid = sk.points[(c as { c: number }).c] ?? [0, 0];
      if (!rim) {
        blind = true;
        continue;
      }
      radii.push(Math.hypot(rim[0] - mid[0], rim[1] - mid[1]));
    }
    const mine = (this.solid?.faces ?? []).filter((w) => (w.type === "CYLINDER" || w.type === "CONE") && w.p && w.a && w.r !== undefined && w.names.some((nm) => nm[0]?.feature === f.record.id));
    const walls = blind ? mine.filter((w) => w.type === "CYLINDER") : mine.filter((w) => radii.some((r) => Math.abs(w.r! - r) < 1e-6 * (1 + r)));
    if (!walls.length) throw fail;
    // A cylinder the part cuts into several faces (a round cut through a hex bar leaves one arc face per side) has all
    // its faces on one axis; the faces of one axis are one circle.
    const parallel = (u: SolidFace): boolean => Math.abs(Math.abs(dot(u.a!, walls[0].a!)) - 1) < 1e-9;
    if (!walls.every(parallel)) throw fail;
    const sw: SwFrame = { ...MODEL, o: walls[0].p!, n: walls[0].a! };
    const plane = basePlaneOf(sw);
    if (!plane) throw new Fail(`${sk.name} lies on a slanted plane, which is not read yet`);
    const fr = this.frameOf(plane);
    const profiles: Profile[] = [];
    const taken: { x: number; y: number; r: number }[] = [];
    for (const w of walls) {
      const v = sub(w.p!, fr.o);
      const c = { x: dot(v, fr.x), y: dot(v, fr.y), r: w.r! };
      if (!taken.some((t) => Math.hypot(t.x - c.x, t.y - c.y) < 1e-6 * (1 + c.r) && Math.abs(t.r - c.r) < 1e-6 * (1 + c.r))) taken.push(c);
    }
    // One circle in the sketch makes one circle; with several, every distinct wall circle stands for one of them.
    if (!blind && taken.length !== g.length) throw fail;
    for (const c of taken) profiles.push({ type: "circle", x: c.x, y: c.y, r: c.r });
    this.lastSw = sw;
    let id = `sw${sk.id}c`;
    while (this.doc.some((q) => q.id === id)) id += `_${f.record.id}`;
    this.doc.push({ id, name: sk.name.replace(/^Sketch(\d+)/, "Profile$1"), type: "sketch", plane, profiles });
    this.notes.push(`${sk.name}: ${taken.length > 1 ? "circles" : "circle"} read from the round wall${taken.length > 1 ? "s" : ""} of the stored solid`);
    return { id, sides: new Map() };
  }

  /**
   * The face of the part as rebuilt that a SolidWorks face name points to: the face of that Mill name, else (with a
   * frame) a flat face in the plane of the frame.
   */
  private findFace(n: SwFaceName, sw: SwFrame | null, stored?: SolidFace | null): FaceMeta | null {
    const faces = (this.last ?? this.build()).faces;
    const name = this.millName(n);
    const onPlane = (f: FaceMeta) => !sw || (f.planar && Math.abs(Math.abs(dot(f.n, sw.n)) - 1) < 1e-9 && Math.abs(dot(sub(f.c, sw.o), sw.n)) < 1e-6 * (1 + Math.hypot(...sw.o)));
    const hits = name ? faces.filter((f) => (f.name === name || f.name?.startsWith(name + "#")) && onPlane(f)) : [];
    // Copies can share a name (the mirrors of one feature): the one nearest the plane of the stored face (the face as
    // rebuilt may lack a draft that a later feature gives the stored face, so the plane is not matched exactly).
    const g = hits.length > 1 && !sw ? (stored ?? this.solidFace(n)) : null;
    const gap = (f: FaceMeta): number => (g?.n && g.p ? Math.abs(dot(sub(f.c, g.p), g.n)) : 0);
    const named = g ? [...hits].sort((a, b) => gap(a) - gap(b))[0] : hits[0];
    if (named) return named;
    if (!sw) return null;
    return faces.find((f) => onPlane(f)) ?? null;
  }

  private sketchOf(f: SwFeature): SwSketch {
    // The last profile that holds an outline: a lone line among the sketches of a feature is a direction or a guide.
    if (!f.sketches.length) {
      // A feature with no sketch of its own that is no mirror extrudes other outlines of the sketch of the feature
      // before it (the faces it made are named for the entities of that sketch).
      const at = this.index.get(f.record.id) ?? 0;
      const prev = this.tree.features[at - 1];
      if (prev?.sketches.length) {
        const sk = this.sketchFrom(prev.sketches);
        // The walls the stored solid has for this feature are named for entities (a side face is (entity, -1, 0)). When
        // none of those entities is in the sketch before, the feature has an outline of its own (chosen on model edges).
        const walls = new Set<number>();
        for (const g of this.solid?.faces ?? []) for (const nm of g.names) if (nm.length === 1 && nm[0].feature === f.record.id && nm[0].values[1] === -1) walls.add(nm[0].values[0]);
        if (!walls.size || sk.segments.some((q) => walls.has(q.id))) return sk;
      }
      // A feature with no sketch at all (its outline chosen on model edges): the profile is read from its end cap in the
      // stored solid, as for a sketch with no placement (see contour).
      if (this.solid?.faces.some((g) => g.names.some((nm) => nm.some((x) => x.feature === f.record.id)))) return { name: f.record.name, id: -f.record.id, points: [], segments: [], on: null };
    }
    return this.sketchFrom(f.sketches);
  }

  private sketchFrom(names: string[]): SwSketch {
    const all = names.map((n) => this.tree.sketches.get(n)).filter((x): x is SwSketch => !!x);
    // A sketch of construction lines only (axes and guides, as a revolve or a pattern draws them) is no outline.
    const drawn = all.filter((x) => x.segments.some((g) => !g.construction));
    const sk = [...(drawn.length ? drawn : all)].reverse().find((x) => x.segments.some((g) => g.kind === "arc" || x.segments.length > 1)) ?? (drawn.length ? drawn : all).at(-1);
    if (!sk) throw new Fail("The profile of this feature was not found");
    return sk;
  }

  /**
   * Try each version of the feature and keep the best: the one that changes the least material wrongly (adds
   * outside the stored solid or takes from inside it), then the one that changes the most material rightly.
   */
  private choose(f: SwFeature, kind: Kind, versions: Version[], adds: boolean | "both" = kind === "extrude" || kind === "revolve"): void {
    if (this.suppressing) {
      // Nothing in the stored solid shows how the feature was built: the version read from the file.
      this.doc.push({ ...versions[0].feature, suppressed: true });
      this.build();
      this.notes.push(`${f.record.name}: ${versions[0].label}, suppressed`);
      return;
    }
    // The caps that survive in the stored solid settle the direction and the end condition of an extrude.
    if (kind === "extrude" || kind === "cut") {
      const fit = versions.filter((v) => this.capsAgree(f, v.feature as ExtrudeFeature));
      // The only version read from the file does not put its caps where the stored solid has them: a misread end
      // condition or depth, better stopped here than left to fail in a later feature.
      if (!fit.length && versions.length === 1) throw new Fail(`${versions[0].label} puts the caps of the feature, but the stored solid has none`);
      if (fit.length && fit.length < versions.length) versions = fit;
      if (fit.length === 1) versions = [{ ...fit[0], label: fit[0].label + " (caps)" }];
    }
    const tol = 1e-6 * this.vt + 1e-6;
    // A direction read from the file stands, unless the caps showed the other (above).
    // A feature that starts at an offset from its sketch has its start cap on the profile plane, so the caps cannot show
    // the direction: both are tried against the stored solid by volume (a tie goes to the direction in the file). Where the part cannot be measured (free-form walls), the direction in the file stands.
    if (versions.length === 2 && versions[1].other && (!/^started /.test(versions[0].label) || this.splined || this.measureFails(adds))) versions = [versions[0]];
    if (versions.length === 1) {
      const v = versions[0];
      this.doc.push(v.feature);
      const err = this.build().errors[v.feature.id];
      if (err) throw new Fail(err);
      this.base = null;
      this.notes.push(`${f.record.name}: ${v.label}${this.swSense(v.feature)}`);
      return;
    }
    // A trial measures the part against the stored solid with booleans, which can stall for good on exact B-spline walls,
    // and which fail on some parts (see measureFails). The faces each version makes tell the versions apart instead:
    // the right one's faces lie on the stored solid.
    if (this.splined || this.measureFails(adds)) {
      const v = this.onStored(versions);
      if (!v && this.noneBuilt) throw new Fail(`${f.record.name}: ${this.noneBuilt}`);
      if (!v) throw new Fail(`${f.record.name}: ${versions.length} versions fit the caps (${versions.map((v) => v.label).join("; ")}). A part with free-form walls cannot be measured against the stored solid to tell them apart`);
      this.doc.push(v.feature);
      this.build();
      this.base = null;
      this.notes.push(`${f.record.name}: ${v.label} (the faces lie on the stored solid)${this.swSense(v.feature)}`);
      return;
    }
    let best: (Version & Trial) | null = null;
    const errors: string[] = [];
    for (let pass = 0; pass < 2 && !(best && best.right > tol); pass++) {
      // The plain booleans told nothing apart. The faces each version makes can, with no boolean; the booleans of the
      // part moved by a hair (the second pass) can run away in time and memory where large faces of the part and the
      // stored solid all but coincide (a lens barrel 345 mm long, turned from one sketch).
      if (pass === 1 && !this.robustFirst) {
        const v = this.onStored(versions, true);
        if (v) {
          this.robust = false;
          this.doc.push(v.feature);
          this.build();
          this.base = null;
          this.notes.push(`${f.record.name}: ${v.label} (the faces lie on the stored solid)${this.swSense(v.feature)}`);
          return;
        }
      }
      this.robust = pass === 1 || this.robustFirst;
      if (pass === 1 || this.robustFirst) this.base = null;
      best = null;
      for (const v of versions) {
        const t = this.trial(v, adds, errors);
        if (!t) continue;
        // Two versions that are one cut at two extents (one way and both ways) are wrong in the same proportion when
        // later features give back a sliver of what the cut removes: the one that does more right stands.
        const rate = (u: Trial): number => (u.right > tol ? u.wrong / u.right : Infinity);
        const sameRate = !!best && rate(t) < 0.02 && rate(best) < 0.02 && Math.abs(rate(t) - rate(best)) <= 0.01 * Math.max(rate(t), rate(best));
        const better = !best || (sameRate ? t.right > best.right + tol : t.wrong < best.wrong - tol || (Math.abs(t.wrong - best.wrong) <= tol && t.right > best.right + tol));
        if (better) best = { ...v, ...t };
      }
    }
    this.robust = false;
    if (!best) throw new Fail(errors[0] ?? "No version of this feature could be built");
    if (best.right <= tol) {
      // The boolean of the part and the stored solid fails where their faces nearly coincide at a small angle (ftc_07
      // after its first draft: each cut comes out as if the two did not overlap). The faces each version makes tell the
      // versions apart instead, if the best of them lies on the stored solid.
      const v = this.onStored(versions, true);
      if (!v) throw new Fail("No version of this feature matches the stored solid");
      this.doc.push(v.feature);
      this.build();
      this.base = null;
      this.notes.push(`${f.record.name}: ${v.label} (the faces lie on the stored solid)${this.swSense(v.feature)}`);
      return;
    }
    this.doc.push(best.feature);
    this.build();
    this.base = { outside: best.outside, missing: best.missing };
    this.notes.push(`${f.record.name}: ${best.label}${this.swSense(best.feature)}`);
  }

  /**
   * True once the booleans of the part and the stored solid have come out impossible: more of the stored solid outside
   * the part than the stored solid holds, or than the box around both leaves room for beside the part (or the same of the
   * part outside the stored solid). The kernel fails so where the faces of the two nearly coincide at a small angle
   * (ftc_07 after its first draft: each cut comes out as if the two did not overlap). From then on no boolean is run
   * against the stored solid.
   */
  private measureFails(adds: boolean | "both"): boolean {
    if (this.unmeasurable) return true;
    if (!this.eng.body || !this.target) return false;
    this.base ??= {};
    if (adds !== false) this.base.outside ??= this.cutVolume(this.eng.body, this.target);
    if (adds !== true) this.base.missing ??= this.cutVolume(this.target, this.eng.body);
    const vp = R.measureVolume(this.eng.body);
    const [a0, a1] = this.eng.body.boundingBox.bounds as [V3, V3];
    const [b0, b1] = this.target.boundingBox.bounds as [V3, V3];
    const room = [0, 1, 2].reduce((acc, k) => acc * (Math.max(a1[k], b1[k]) - Math.min(a0[k], b0[k])), 1);
    const slack = 1e-6 * (this.vt + vp) + 1e-3;
    const { outside, missing } = this.base;
    const bad = (missing !== undefined && (missing > this.vt + slack || missing > room - vp + slack)) || (outside !== undefined && (outside > vp + slack || outside > room - this.vt + slack));
    if (bad) {
      this.unmeasurable = true;
      this.notes.push("The kernel cannot combine the part with the stored solid from here on: the versions of each feature are told apart by their faces");
    }
    return bad;
  }

  /** Set once the booleans of the part and the stored solid have come out impossible (see measureFails). */
  private unmeasurable = false;

  /**
   * The version whose own faces lie on the stored solid, found with no boolean: the median distance to the stored solid
   * of sample points of the faces a version makes (named for the feature, else new to the part; for a draft, the faces
   * it tilts). The best version stands if the next is at least twice as far off and 5 um farther. Versions on the
   * stored solid alike (within 2 um of the best, which is within 10 um) differ by faces that the others lack: the one
   * whose faces lie on the faces of the stored solid stands, else the one that changes the part most; where no version
   * changes the part, the first stands. Null if the faces do
   * not decide, or with `onIt` if the best version's faces lie more than 0.05 mm off the stored solid (median).
   */
  /** The error shared by every version of the last onStored call when none of them could be built, else empty. */
  private noneBuilt = "";

  private onStored(versions: Version[], onIt = false): Version | null {
    const v0 = this.eng.body ? R.measureVolume(this.eng.body) : 0;
    // A face is known by its name and its center (the copies a mirror makes carry the names of the faces they copy).
    const key = (q: FaceMeta): string => `${q.name ?? ""}@${q.c.map((x) => x.toFixed(3)).join(",")}`;
    const before = new Set(this.build().faces.map(key));
    // The median distance of sample points of the faces version `v` makes, built on the part, to the stored solid, or
    // with `skins` to its faces: NaN with the error if the version cannot be built, NaN if it makes no face.
    const measure = (v: Version, skins?: any[]): { gap: number; change: number; error?: string } => {
      this.doc.push(v.feature);
      try {
        const r = this.build();
        if (r.errors[v.feature.id] || !this.eng.body) return { gap: NaN, change: NaN, error: r.errors[v.feature.id] ?? "" };
        const topo = topoOf(this.eng.body);
        // The faces the version makes: named for the feature, or where none is (a mirror names its faces for the
        // source), the faces new to the part. A drafted face keeps the name it had.
        const prefix = `${v.feature.id}.`;
        const tilted = v.feature.type === "draft" ? new Set(v.feature.faces.map((x) => x.name).filter((x) => x)) : null;
        const own = r.faces.some((q) => q.name?.startsWith(prefix));
        const made = (q: FaceMeta): boolean => (tilted ? !!q.name && tilted.has(q.name) : own ? !!q.name?.startsWith(prefix) : !before.has(key(q)));
        const gaps: number[] = [];
        r.faces.forEach((q, i) => {
          const face = topo.faces[i];
          if (!made(q) || !face) return;
          // Against the faces, a small face is meshed finely enough to put points inside it, not only on its edges.
          const [lo, hi] = face.boundingBox.bounds as [V3, V3];
          const tolerance = skins ? Math.min(0.5, Math.max(1e-4, Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 8)) : 0.5;
          this.gapsTo(face, gaps, tolerance, skins);
        });
        // The median gap: later features reshape parts of the faces (a later blend trims a blend), which the median passes over.
        gaps.sort((x, y) => x - y);
        return { gap: gaps.length ? gaps[Math.floor(gaps.length / 2)] : NaN, change: Math.abs(R.measureVolume(this.eng.body) - v0) };
      } finally {
        this.doc.pop();
      }
    };
    const scored: { v: Version; gap: number; change: number }[] = [];
    let idle = 0, failed = 0;
    let unbuilt = "";
    this.noneBuilt = "";
    for (const v of versions) {
      const m = measure(v);
      if (m.error !== undefined) {
        unbuilt = m.error || unbuilt;
        failed++;
      } else if (!Number.isNaN(m.gap)) scored.push({ v, gap: m.gap, change: m.change });
      else if (m.change <= 1e-9 * (1 + v0)) idle++;
    }
    this.build();
    if (failed === versions.length) this.noneBuilt = unbuilt;
    // Versions that each leave the part as it was (a mirror copy that lands where the source already cut) are one part.
    if (idle === versions.length) return versions[0];
    scored.sort((a, b) => a.gap - b.gap);
    const [a, b] = scored;
    if (!a || !Number.isFinite(a.gap) || (onIt && a.gap > 0.05)) return null;
    if (!b || (b.gap >= 2 * a.gap && b.gap - a.gap >= 0.005)) return a.v;
    if (a.gap > 0.01) return null;
    const alike = scored.filter((s) => s.gap <= a.gap + 0.002);
    // A version that takes away too much leaves its faces inside the stored solid, at no distance from the solid (two
    // chamfers of one size at complementary angles, the larger of which cuts past the stored one). Measured to the
    // faces of the stored solid, the right version's faces lie on them: that version stands if the next lies at least
    // twice as far off and 2 um farther.
    if (alike.length > 1 && alike.some((s) => s.change > 1e-9 * (1 + v0))) {
      const skins = [...R.iterTopo(this.target.wrapped, "shell")].map((c: any) => R.cast(c));
      const onSkin = alike.map((s) => ({ v: s.v, gap: measure(s.v, skins).gap })).filter((s) => Number.isFinite(s.gap));
      this.build();
      onSkin.sort((p, q) => p.gap - q.gap);
      const [p, q] = onSkin;
      if (p && q && p.gap <= 0.002 && q.gap >= 2 * p.gap && q.gap - p.gap >= 0.002) return p.v;
    }
    return alike.sort((p, q) => q.change - p.change)[0].v;
  }

  /**
   * The distances to the stored solid of up to 40 mesh points of `face`, meshed to `tolerance` (mm), added to `out`. A
   * point inside the stored solid is at no distance from it; to the faces of the solid with `skins`, its shells.
   */
  private gapsTo(face: any, out: number[], tolerance = 0.5, skins?: any[]): void {
    const vs = face.mesh({ tolerance, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
    const n = Math.floor(vs.length / 3);
    const step = Math.max(1, Math.floor(n / 40));
    for (let j = 0; j < n; j += step) {
      const pt = K.vertex([vs[3 * j], vs[3 * j + 1], vs[3 * j + 2]]);
      try {
        out.push(Math.min(...(skins ?? [this.target]).map((t) => K.distance(pt, t)?.distance ?? Infinity)));
      } finally {
        pt.delete?.();
      }
    }
  }

  /**
   * Build the part with a version of the feature and measure, against the stored solid, the material the version
   * puts in the wrong place (`wrong`: added outside the stored solid, or removed from inside) and in the right place.
   * Null if the version cannot be built (the error goes to `errors`). The part is left without the version.
   */
  /** `adds` "both": a feature that can add and remove material, measured by how far the part ends from the stored solid. */
  private trial(v: Version, adds: boolean | "both", errors: string[] = []): Trial | null {
    // Each boolean against the stored solid costs seconds on a large part, so a trial measures only the side that
    // decides it: material added outside the stored solid for a feature that adds, material removed from inside it for
    // a cut. The other side is measured only for a feature that needs both ("both").
    collectGarbage();
    this.base ??= {};
    const needOut = adds !== false, needMiss = adds !== true;
    if (needOut) this.base.outside ??= this.cutVolume(this.eng.body, this.target);
    if (needMiss) this.base.missing ??= this.cutVolume(this.target, this.eng.body);
    const v0 = this.eng.body ? R.measureVolume(this.eng.body) : 0;
    this.doc.push(v.feature);
    const r = this.build();
    this.doc.pop();
    const err = r.errors[v.feature.id];
    let out: Trial | null = null;
    if (err) errors.push(err);
    else {
      const body = this.eng.body;
      const v1 = body ? R.measureVolume(body) : 0;
      const outside = needOut ? this.cutVolume(body, this.target) : undefined;
      const missing = needMiss ? this.cutVolume(this.target, body) : undefined;
      if (adds === "both") out = { wrong: outside! + missing!, right: this.base.outside! + this.base.missing! - outside! - missing!, outside, missing };
      else {
        const wrong = adds ? outside! - this.base.outside! : missing! - this.base.missing!;
        out = { wrong, right: (adds ? v1 - v0 : v0 - v1) - wrong, outside, missing };
      }
    }
    this.build();
    return out;
  }

  /**
   * True if the caps of the version lie where the caps of the feature lie in the stored solid: the start cap (0) and
   * the end cap (1), as heights along the normal of the profile plane. A cut through all has no end cap.
   */
  private capsAgree(f: SwFeature, v: ExtrudeFeature, seen?: { n: number }): boolean {
    if (v.upToFace) return true; // no depth to compare: the stored solid was tried against the version
    const sk = this.doc.find((g) => g.id === v.sketch) as SketchFeature;
    const fr = this.frameOf(sk.plane);
    const sign = (v.op === "cut" ? -1 : 1) * (v.flip ? -1 : 1);
    // A profile read from the end cap (see contour) lies on that cap: the extrude runs from the end cap to the start cap.
    const fromEnd = this.contoured.has(v.sketch) && !v.symmetric && v.distance2 === undefined;
    const s0 = fromEnd ? sign * v.distance : v.symmetric ? (-sign * v.distance) / 2 : v.distance2 !== undefined ? -sign * v.distance2 : 0;
    const s1 = fromEnd ? 0 : s0 + sign * (v.distance + (v.distance2 ?? 0));
    const tol = 1e-6 * (1 + v.distance + Math.hypot(...fr.o));
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n) continue;
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id);
      if (!part) continue;
      const vals = part.values;
      if (!(vals.length >= 2 && (vals[0] === 0 || vals[0] === 1) && vals.slice(1).every((x) => x === 0))) {
        // A cap of a drafted feature is named like a side face (1, -1, 0). Any face of the feature that lies across the
        // profile plane is a cap, and lies at the start or at the end.
        if (Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
        const at = dot(sub(face.p, fr.o), fr.n);
        if (seen) seen.n++;
        if (Math.abs(at - s0) > tol && (v.throughAll || Math.abs(at - s1) > tol)) return false;
        continue;
      }
      const par = Math.abs(dot(face.n, fr.n));
      // A cap that a later Draft feature tilted (the start cap of Boss-Extrude7 of ctc_02, 5 degrees off) has no plane to compare.
      if (par < 1 - 1e-9 && par > Math.cos((20 * Math.PI) / 180)) continue;
      if (Math.abs(par - 1) > 1e-9) return false;
      if (seen) seen.n++;
      const h = dot(sub(face.p, fr.o), fr.n);
      if (vals[0] === 0 && !(v.throughAll && v.symmetric) && Math.abs(h - s0) > tol) return false;
      if (vals[0] === 1 && (v.throughAll || Math.abs(h - s1) > tol)) return false;
      if (vals[0] === 0 && v.throughAll && v.symmetric) return false;
    }
    return true;
  }

  /** The height of the end cap of the feature in the stored solid above the profile plane, or 0. */
  private capDepth(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
      // A cap carries a name for each loop of the profile, so any of the names of the feature may be the cap's.
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && x.values[0] === 1 && x.values.slice(1).every((y) => y === 0 || y === 100000));
      if (part) {
        const h = Math.abs(dot(sub(face.p, fr.o), fr.n));
        if (h > 1e-6 * (1 + Math.hypot(...fr.o))) return h;
        // A profile read from the end cap itself lies on it: the depth is the gap to the start cap.
        let gap = 0;
        for (const g of this.solid?.faces ?? []) {
          if (g.type !== "PLANE" || !g.p || !g.n || Math.abs(Math.abs(dot(g.n, fr.n)) - 1) > 1e-9) continue;
          const st = g.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && x.values[0] === 0 && x.values.slice(1).every((y) => y === 0));
          if (st) gap = Math.max(gap, Math.abs(dot(sub(g.p, fr.o), fr.n)));
        }
        return gap;
      }
    }
    // A cap named as a start cap that lies off the profile plane is the end cap seen from the other side (a boss
    // whose profile plane is clear of the part).
    let far = 0;
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id);
      if (part && part.values[0] === 0 && part.values.slice(1).every((x) => x === 0)) far = Math.max(far, Math.abs(dot(sub(face.p, fr.o), fr.n)));
    }
    return far > 1e-6 * (1 + Math.hypot(...fr.o)) ? far : 0;
  }

  /**
   * The depth of the farthest face of the feature that lies across the profile plane in the stored solid, or 0. A cut
   * that ends at an offset from a surface has this floor, named like a side face when the cut is drafted.
   */
  private floorDepth(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    const tol = 1e-6 * (1 + Math.hypot(...fr.o));
    let far = 0;
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
      if (!face.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
      far = Math.max(far, Math.abs(dot(sub(face.p, fr.o), fr.n)));
    }
    return far > tol ? far : 0;
  }

  /** The signed height of the end cap of the feature above the profile plane (along the Mill normal), or 0 if it has none. */
  private capHeight(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && x.values[0] === 1 && x.values.slice(1).every((y) => y === 0 || y === 100000));
      if (part) return dot(sub(face.p, fr.o), fr.n);
    }
    return 0;
  }

  /** The signed height of the start cap of the feature above the profile plane (along the Mill normal), or 0 if it has none. */
  private startHeight(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && x.values[0] === 0 && x.values.slice(1).every((y) => y === 0));
      if (part) return dot(sub(face.p, fr.o), fr.n);
    }
    return 0;
  }

  /**
   * The profile `id` as a hole in a larger rectangle (the cut of what lies outside the outline), when the one outline
   * of the profile spans the whole section of the part in its plane (or with `within`, whatever its size, and a circle
   * too: a chamfer of a hex nut); null otherwise. The new profile is added to the
   * document.
   */
  private outsideOf(id: string, within = false): string | null {
    const sk = this.doc.find((g) => g.id === id) as SketchFeature | undefined;
    const body = this.eng.body;
    if (!sk || !body || sk.profiles.length !== 1 || !(sk.profiles[0].type === "path" || (within && sk.profiles[0].type === "circle"))) return null;
    const fr = this.frameOf(sk.plane);
    const [lo, hi] = body.boundingBox.bounds as [V3, V3];
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    for (const x of [lo[0], hi[0]])
      for (const y of [lo[1], hi[1]])
        for (const z of [lo[2], hi[2]]) {
          const v = sub([x, y, z], fr.o);
          const a = dot(v, fr.x), b = dot(v, fr.y);
          box[0] = Math.min(box[0], a); box[1] = Math.max(box[1], a); box[2] = Math.min(box[2], b); box[3] = Math.max(box[3], b);
        }
    const path = sk.profiles[0];
    const xs = path.type === "circle" ? [path.x - path.r, path.x + path.r] : path.type === "path" ? path.pts.map((q) => q.x) : [];
    const ys = path.type === "circle" ? [path.y - path.r, path.y + path.r] : path.type === "path" ? path.pts.map((q) => q.y) : [];
    const w = box[1] - box[0], h = box[3] - box[2];
    const tol = 1e-6 * (1 + Math.max(w, h));
    if (!within && (Math.min(...xs) > box[0] + tol || Math.max(...xs) < box[1] - tol || Math.min(...ys) > box[2] + tol || Math.max(...ys) < box[3] - tol)) return null;
    const pad = 0.1 * Math.max(w, h) + 1;
    const rect: Profile = { type: "rect", x: (box[0] + box[1]) / 2, y: (box[2] + box[3]) / 2, w: w + 2 * pad, h: h + 2 * pad };
    let out = `${id}o`;
    while (this.doc.some((g) => g.id === out)) out += "o";
    this.doc.push({ ...sk, id: out, name: `${sk.name} outside`, profiles: [rect, path] });
    return out;
  }

  /**
   * True when the one circle of sketch `id` is full of material, in the part and in the stored solid alike, next to its
   * plane (a ring just inside the circle, a hair to either side): a cut of the inside of the circle would take what the
   * stored solid keeps. No boolean is run, so it is cheap on a part where booleans run away.
   */
  private holdsMaterial(id: string): boolean {
    const sk = this.doc.find((g) => g.id === id) as SketchFeature | undefined;
    const c = sk?.profiles.length === 1 ? sk.profiles[0] : null;
    if (!sk || !c || c.type !== "circle" || !this.eng.body || !this.target) return false;
    const fr = this.frameOf(sk.plane);
    // The distance to a solid is zero inside it; the distance to a compound of solids is not.
    const solidsOf = (shape: any): any[] => [...R.iterTopo(shape.wrapped, "solid")].map((x: any) => R.cast(x));
    const inPart = solidsOf(this.eng.body);
    const inStored = solidsOf(this.target);
    const inside = (q: V3, solids: any[]): boolean => {
      const pt = K.vertex(q);
      try {
        return solids.some((s) => (K.distance(pt, s)?.distance ?? Infinity) < 1e-9);
      } finally {
        pt.delete?.();
      }
    };
    const eps = 1e-3 * Math.max(1, c.r);
    let held = true;
    for (let k = 0; k < 6 && held; k++) {
      const a = (k * Math.PI) / 3 + 0.3;
      const base = add(fr.o, add(scale(fr.x, c.x + 0.97 * c.r * Math.cos(a)), scale(fr.y, c.y + 0.97 * c.r * Math.sin(a))));
      held = [eps, -eps].some((d) => { const q = add(base, scale(fr.n, d)); return inside(q, inPart) && inside(q, inStored); });
    }
    for (const x of [...inPart, ...inStored]) x.delete?.();
    return held;
  }

  /** For the log: the direction of an extrude along the normal of the SolidWorks sketch. */
  private swSense(v: Feature): string {
    if (v.type !== "extrude" || !this.lastSw) return "";
    const sk = this.doc.find((g) => g.id === v.sketch) as SketchFeature;
    const n = this.frameOf(sk.plane).n;
    const sign = (v.op === "cut" ? -1 : 1) * (v.flip ? -1 : 1);
    return v.symmetric ? " [sw both]" : v.distance2 !== undefined ? ` [sw ${dot(n, this.lastSw.n) * sign > 0 ? "+" : "-"}n first, then the other way]` : ` [sw ${dot(n, this.lastSw.n) * sign > 0 ? "+" : "-"}n]`;
  }

  /**
   * An extrude, read again from the contour that the stored solid gives when its sketch was placed by the frame after
   * its face reference (see contourOrNear) and no version of the extrude fits: the frame can belong to a dimension of
   * the sketch, which lies in another plane.
   */
  private extrudeOrAgain(f: SwFeature, kind: "extrude" | "cut"): void {
    const docAt = this.doc.length, notesAt = this.notes.length;
    try {
      this.extrude(f, kind);
    } catch (err) {
      const sk = f.sketches.map((n) => this.tree.sketches.get(n)).find((x) => x?.on?.kind === "frame" && x.near);
      if (!(err instanceof Fail) || !sk) throw err;
      sk.on = null;
      this.farFrames.add(sk);
      this.doc.length = docAt;
      this.notes.length = notesAt;
      this.build();
      this.base = null;
      this.extrude(f, kind);
    }
  }

  /** The bends of the base flange just read that the following BaseBend records still have to account for. */
  private bendsLeft = 0;

  /**
   * The profile of a base flange as a Mill sketch: an open chain of lines as one path (the profilesOf of an extrude would
   * close it), a closed outline as for an extrude. `shift` moves the plane along the sketch normal.
   */
  private sheetSketch(sk: SwSketch, feature: number, chain: { points: number[]; closed: boolean }, shift: number, tag: string): { id: string; frame: Frame } {
    if (chain.closed) {
      const r = this.sketch(sk, feature, undefined, tag, undefined, undefined, shift);
      return { id: r.id, frame: this.frameOf((this.doc[this.doc.length - 1] as SketchFeature).plane) };
    }
    let sw = this.swFrameOf(sk);
    if (shift) sw = { ...sw, o: add(sw.o, scale(sw.n, shift)) };
    let plane: PlaneRef | null = null;
    if (sk.on?.kind === "face" && !shift) {
      const face = this.findFace(sk.on.face, sw);
      if (face) plane = { kind: "face", sig: { c: face.c, n: face.n, ...(face.name ? { name: face.name } : {}) } };
    }
    plane ??= basePlaneOf(sw) ?? this.turnedPlane(sk, sw);
    if (!plane) throw new Fail(`${sk.name} lies on a slanted plane, which is not read yet`);
    const frame = this.frameOf(plane);
    const off = dot(sub(sw.o, frame.o), frame.n);
    if (Math.abs(Math.abs(dot(sw.n, frame.n)) - 1) > 1e-9 || Math.abs(off) > 1e-6 * (1 + Math.hypot(...sw.o))) throw new Fail(`${sk.name} lies off the plane chosen for the profile`);
    const pts: PathPoint[] = [];
    const segs: PathSegment[] = [];
    chain.points.forEach((i, k) => {
      const q = sk.points[i]!;
      const l = toLocal(frame, add(sw.o, add(scale(sw.x, q[0]), scale(sw.y, q[1]))));
      pts.push({ id: k + 1, x: l[0], y: l[1] });
      if (k) segs.push({ id: 100 + k, a: k, b: k + 1 });
    });
    this.lastSw = sw;
    let id = `sw${sk.id}${tag}`;
    while (this.doc.some((g) => g.id === id)) id += `_${feature}`;
    this.doc.push({ id, name: sk.name.replace(/^Sketch(\d+)$/, "Profile$1"), type: "sketch", plane, profiles: [{ type: "path", pts, segs, next: 200 }] });
    return { id, frame };
  }

  /**
   * A base flange: a Mill sheet from the profile sketch and the settings. The sketch is the chain of lines (one face of the
   * sheet, each corner a bend) or a closed outline (a flat plate). Which side of the chain the thickness lies on, and how
   * the width extends from the sketch plane, are settled against the stored solid, which lies within the whole flange (later
   * features only take material away): the version that covers it with the least material to spare stands. The BaseBend records
   * after the flange must be the corners of the chain.
   */
  private sheetFlange(f: SwFeature): void {
    const set = sheetSettings(this.tree.features);
    if (!set) throw new Fail(`${f.record.name}: the sheet metal settings of the part (thickness, K-factor) were not found`);
    // The bends of the flange: the BaseBend records that follow it.
    const at = this.index.get(f.record.id) ?? 0;
    const bends: SwFeature[] = [];
    for (let k = at + 1; k < this.tree.features.length && this.tree.features[k].record.cls === "moSketchBend_c"; k++) bends.push(this.tree.features[k]);
    // In some files the D2 of the flange is stored in the record of its last bend.
    const width = (f.params.D2 ?? bends.find((b) => b.params.D2 > 0)?.params.D2 ?? 0) * 1000;
    if (!(width > 0)) throw new Fail(`${f.record.name}: the width of the flange was not found`);
    const sk = this.sketchOf(f);
    const chain = chainOf(sk);
    if (!chain) throw new Fail(`${sk.name}: the profile of a base flange must be one chain of lines or a closed outline`);
    const corners = chain.closed ? 0 : chain.points.length - 2;
    if (!chain.closed && bends.length !== corners) throw new Fail(`${f.record.name}: the profile has ${corners} corners and the file ${bends.length} bends`);
    // The bend radius: the inner radius of the cylinder pairs of the stored solid, else the default of the settings.
    const radii = bendRadii(this.solid?.faces ?? [], set.thickness);
    const radius = radii.length ? (radii.find((r) => Math.abs(r - set.radius) < 1e-6 * (1 + r)) ?? radii[0]) : set.radius;
    const plate = chain.closed;
    const extent = plate ? set.thickness : width;
    const base = this.doc.length;
    // Mill extrudes the profile along its own normal; the sketch normal may be the opposite one.
    const first = this.sheetSketch(sk, f.record.id, chain, 0, "");
    const sign: 1 | -1 = dot(first.frame.n, this.lastSw?.n ?? first.frame.n) >= 0 ? 1 : -1;
    this.doc.length = base;
    const tol = 1e-6 * this.vt + 1e-6;
    let best: { made: Feature[]; label: string; missing: number; spare: number } | null = null;
    const id = `sw${f.record.id}`;
    for (const sh of plate ? planeShifts(extent, sign).slice(0, 1) : planeShifts(extent, sign)) {
      for (const flip of [false, true]) {
        this.doc.length = base;
        try {
          const skId = this.sheetSketch(sk, f.record.id, chain, sh.shift, sh.shift ? "s" : "").id;
          const feature: SheetFeature = { id, name: f.record.name, type: "sheet", sketch: skId, thickness: set.thickness, radius, width: plate ? set.thickness : width, kFactor: set.kFactor, ...(flip ? { flip: true } : {}) };
          this.doc.push(feature);
          if (this.build().errors[id] || !this.eng.body) continue;
          // The cuts and holes after the flange take material from it: the flange covers the stored solid, and
          // the version that covers it with the least material to spare is the right one.
          const missing = this.cutVolume(this.target, this.eng.body);
          const spare = R.measureVolume(this.eng.body) - this.vt + missing;
          const fits = (m: number): boolean => m <= tol;
          const better = !best || (fits(missing) && !fits(best.missing)) || (fits(missing) === fits(best.missing) && (fits(missing) ? spare < best.spare - tol : missing < best.missing));
          if (better) best = { made: this.doc.slice(base), label: `${sh.label}, thickness on the ${flip ? "right" : "left"} of the profile`, missing, spare };
        } catch (err) {
          if (!(err instanceof Fail)) throw err;
        }
      }
    }
    this.doc.length = base;
    if (!best) throw new Fail(`${f.record.name}: no way to build the flange from the profile`);
    if (best.missing > tol) throw new Fail(`${f.record.name}: the stored solid has ${best.missing.toPrecision(3)} mm3 outside the flange built from the profile`);
    this.doc.push(...best.made);
    this.build();
    this.base = null;
    this.made.set(f.record.id, { id, kind: "other" });
    this.bendsLeft = bends.length;
    this.notes.push(`${f.record.name}: sheet of ${set.thickness} mm, ${corners} bends of radius ${radius} mm, ${plate ? "plate" : `${width} mm wide`}, ${best.label}`);
  }

  /**
   * A bend record. The BaseBend records after a base flange are the corners of its profile, which the flange has made. A
   * bend of its own (a sketched bend on a panel) is not read yet.
   */
  private sheetBend(f: SwFeature): void {
    if (this.bendsLeft > 0) {
      this.bendsLeft--;
      return;
    }
    throw new Fail(`${f.record.name}: a sketched bend on a panel is not read yet`);
  }

  /** Sketches whose frame after the face reference led to no extrude that fits (see extrudeOrAgain). */
  private farFrames = new Set<SwSketch>();

  private extrude(f: SwFeature, kind: "extrude" | "cut"): void {
    // D2 is the depth of a second direction: equal depths become a symmetric extrude, unequal ones an extrude with a
    // second depth (see versionsOf); D3 is a draft angle.
    // A record with a D2 but no D1 and no second end condition has the one depth under the name D2.
    if (f.params.D2 !== undefined && f.params.D1 === undefined && f.end2 === undefined) {
      f.params = { ...f.params, D1: f.params.D2 };
      delete f.params.D2;
    }
    const two = f.params.D2 !== undefined;
    if (two && Math.abs(f.params.D2 - (f.params.D1 ?? -1)) > 1e-12 && !(f.params.D1 > 0 && f.params.D2 > 0)) throw new Fail("The depths of the two directions are not read yet");
    const taper = f.params.D3 ?? 0;
    if (taper && !(Math.abs(taper) < Math.PI / 2)) throw new Fail("The angle of the draft is not read yet");
    this.cornerHint = null;
    const sk = this.sketchOf(f);
    // A thin feature: the profile is a line to thicken, on one side or the other or about the line; the stored solid
    // settles which, among the versions.
    const isThin = /Thin/.test(f.record.cls ?? "") || /-Thin\d*$/.test(f.record.name);
    let thickness = 0;
    if (isThin) {
      // D5 is the thickness (D6 the thickness of a second direction, D7 the radius of the corner fillets); D1 the
      // depth, absent for an end condition with no depth of its own.
      thickness = (f.params.D5 ?? 0) * 1000;
      if (!(thickness > 0)) throw new Fail("The thickness of the thin feature is not read yet");
    }
    const cands: { thin?: [number, number]; tag: string; label: string }[] = isThin
      ? [
          { thin: [thickness, 0], tag: "l", label: "thickened to the left" },
          { thin: [0, thickness], tag: "r", label: "thickened to the right" },
          { thin: [thickness / 2, thickness / 2], tag: "m", label: "thickened both ways" },
        ]
      : [{ tag: "", label: "" }];
    const id = `sw${f.record.id}`;
    const versions: Version[] = [];
    let sides = new Map<number, string>();
    let sketch = "";
    const sketches: string[] = [];
    // A contour drawn on model edges has no placement of its own: it is read from the end cap in the stored solid.
    const made = cands.map((cand) => ({ cand, ...(!sk.on && !isThin ? this.contourOrNear(sk, f) : isThin ? this.sketch(sk, f.record.id, cand.thin, cand.tag) : this.sketchOrCaps(sk, f)) }));
    // A stored face named for a line of the profile shows the line is a wall of the band (not the middle) and, by
    // its outward normal, which side the band lies on: outside the material for a cut, inside it for a boss. Each
    // line with such a wall gets its band on that side (separate lines of one sketch can need different sides); the
    // lines with none keep the side of the version.
    let use = made;
    if (isThin) {
      const walls = this.lineWalls(f, sk);
      if (walls.length) {
        const sign = kind === "cut" ? 1 : -1;
        const fixed: typeof made = [];
        for (const m of made) {
          if (m.cand.tag === "m") continue;
          const other = walls.filter((w) => !this.bandAgrees(m.id, w, sign)).map((w) => w.id);
          if (!other.length) {
            fixed.push(m);
            continue;
          }
          this.doc.splice(this.doc.findIndex((g) => g.id === m.id), 1);
          const again = this.sketch(sk, f.record.id, m.cand.thin, `${m.cand.tag}f`, undefined, new Set(other));
          made.push({ cand: { ...m.cand, label: `${m.cand.label}, ${other.length === 1 ? "one line" : `${other.length} lines`} the other way` }, ...again });
          if (walls.every((w) => this.bandAgrees(again.id, w, sign))) fixed.push(made[made.length - 1]);
        }
        // Versions that came out the same (every line has a wall) are tried once.
        const key = (id: string) => JSON.stringify((this.doc.find((g) => g.id === id) as SketchFeature).profiles);
        use = fixed.filter((m, i) => fixed.findIndex((q) => key(q.id) === key(m.id)) === i);
        if (!use.length) {
          use = made.filter((m) => m.cand.tag !== "m" && !m.cand.tag.endsWith("f"));
          this.notes.push(`${f.record.name}: the stored faces do not settle the side of the band`);
        }
      }
    }
    // D19 is the offset of the start from the plane of the sketch (SolidWorks: From, Offset), to either side: the
    // profile is read again on the two planes at that distance, and the stored solid settles among the versions.
    // Without a D19 record the offset can still be in the file with no parameter of its own: the stored solid then has
    // the feature's caps off the sketch plane and off its depth, and the cap and the depth give the offset.
    const startOffsets = f.params.D19 !== undefined ? [f.params.D19 * 1000] : sk.on && !isThin && use.length === 1 ? this.offsetsFromCaps(f) : [];
    const startOffset = startOffsets[0] ?? 0;
    if (startOffset > 0 && sk.on && !isThin && use.length === 1) {
      for (const off of startOffsets)
        for (const [sign, tag] of [[1, "o+"], [-1, "o-"]] as const) {
          const t = startOffsets.length > 1 ? `${tag}${startOffsets.indexOf(off)}` : tag;
          const m = this.sketch(sk, f.record.id, undefined, t, undefined, undefined, sign * off);
          use = [...use, { cand: { tag: t, label: `started ${off} mm ${sign > 0 ? "above" : "below"} the sketch` }, ...m }];
          made.push(use[use.length - 1]);
        }
    }
    for (const m of use) {
      sketch = m.id;
      sides = m.sides;
      this.versionsOf(f, kind, sketch, two, m.cand.label ? m.cand.label + ", " : "", versions);
    }
    // A drafted cut of the outside of its profile is tapered as it is made: the draft of its sides afterward would lean the
    // faces of the part, not the profile. The kept region narrows toward the far end, or widens (the stored solid settles which).
    if (kind === "cut" && f.end?.outside && taper) {
      const deg = (Math.abs(taper) * 180) / Math.PI;
      const blind = versions.splice(0);
      for (const v of blind) {
        const e = v.feature as ExtrudeFeature;
        if ((e.throughAll && e.upToNext) || e.upToFace || e.symmetric || e.distance2 !== undefined || e.along) versions.push(v);
        else for (const t of [deg, -deg]) versions.push({ ...v, label: `${v.label}, tapered ${t.toPrecision(6)} degrees`, feature: { ...e, taper: t } });
      }
    }
    // A cut whose one outline spans the whole section of the part: SolidWorks can have cut what lies outside the outline
    // (a cut that says so in its end condition is built so, above).
    // The outline as read stands unless it takes a good deal from inside the stored solid.
    let outside = kind === "cut" && !isThin && !f.end?.outside && use.length === 1 && versions.length ? this.outsideOf(use[0].id) : null;
    // An outline that does not span the part (the circle of a chamfer on a hex nut, drafted) is taken to leave what lies
    // outside it when cutting its inside only takes from the stored solid.
    let within = false;
    if (!outside && kind === "cut" && !isThin && !f.end?.outside && use.length === 1 && versions.length && taper && this.holdsMaterial(use[0].id)) within = !!(outside = this.outsideOf(use[0].id, true));
    if (outside) {
      const t = within ? null : this.trial(versions[0], false);
      const before = versions.length;
      if (within || (t && t.wrong > 1e-2 * this.vt)) this.versionsOf(f, kind, outside, two, "outside the outline, ", versions);
      if (versions.length === before) {
        this.doc.splice(this.doc.findIndex((g) => g.id === outside), 1);
        outside = null;
      } else if (within) {
        // The kept region narrows toward the far end, or widens: the faces of the part cannot be drafted afterward (see above).
        const deg = (Math.abs(taper) * 180) / Math.PI;
        // The inside of the circle holds material the stored solid keeps: the versions that cut it are out.
        const made = versions.splice(0).slice(before);
        for (const v of made) {
          const e = v.feature as ExtrudeFeature;
          if (e.throughAll || e.upToNext || e.upToFace || e.symmetric || e.distance2 !== undefined || e.along) versions.push(v);
          else for (const t2 of [deg, -deg]) versions.push({ ...v, label: `${v.label}, tapered ${t2.toPrecision(6)} degrees`, feature: { ...e, taper: t2 } });
        }
      }
    }
    for (const m of made) if (this.doc.some((g) => g.id === m.id)) sketches.push(m.id);
    if (!versions.length) throw new Fail("The depth of this feature is not read yet");
    this.made.set(f.record.id, { id, kind, sides });
    this.choose(f, kind, versions);
    if (outside && this.doc.some((g) => g.id === outside)) {
      const used = (this.doc[this.doc.length - 1] as ExtrudeFeature).sketch;
      if (used === outside) {
        // The outline became a hole of a larger shape: its side faces are the second profile's.
        this.made.get(f.record.id)!.sides = new Map([...sides].map(([k, v]) => [k, v.replace(/^s0\./, "s1.")]));
        this.doc.splice(this.doc.findIndex((g) => g.id === sketch), 1);
      } else this.doc.splice(this.doc.findIndex((g) => g.id === outside), 1);
      this.build();
    }
    // A profile read from the end cap runs from the end cap to the start cap: Mill's start cap is the end cap of the file.
    if (this.contoured.has(sketch)) this.made.get(f.record.id)!.contour = true;
    if (isThin || (startOffset > 0 && sketches.length > 1)) {
      // Keep only the profile that the chosen version uses.
      const used = (this.doc[this.doc.length - 1] as ExtrudeFeature).sketch;
      for (const sid of sketches) if (sid !== used) this.doc.splice(this.doc.findIndex((g) => g.id === sid), 1);
      this.build();
    }
    // An extrude already tapered as it was made needs no draft of its sides.
    if (taper && !(this.doc.find((g) => g.id === id && g.type === "extrude") as ExtrudeFeature | undefined)?.taper) {
      try {
        this.taperSides(f, id, sketch, (Math.abs(taper) * 180) / Math.PI);
      } catch (e) {
        // A round boss or cut whose extrude and draft will not build: a revolve of the trapezoid, if it lies on the stored cone.
        const deg = (Math.abs(taper) * 180) / Math.PI;
        if (!(e instanceof Fail)) throw e;
        if (!this.revolveTaper(f, kind, id, sketch, deg) && !this.taperAsMade(f, kind, id, deg)) throw e;
      }
    }
  }

  /**
   * An extrude whose side faces the kernel cannot draft afterward (the walls are split by the part, or lean into it):
   * the extrude is tapered as it is made instead, and the stored solid settles which way the sides lean. False (nothing changed) when no lean builds.
   */
  private taperAsMade(f: SwFeature, kind: "extrude" | "cut", id: string, deg: number): boolean {
    const at = this.doc.findIndex((g) => g.id === id && g.type === "extrude");
    if (at < 0) return false;
    const ext = this.doc[at] as ExtrudeFeature;
    if (ext.taper || ext.distance2 !== undefined || ext.symmetric || ext.throughAll || ext.upToNext || ext.upToFace) return false;
    const saved = this.doc.splice(at);
    this.build();
    const versions: Version[] = [];
    for (const flip of [false, true])
      for (const t of [deg, -deg]) versions.push({ label: `blind ${ext.distance} mm, tapered ${t.toPrecision(6)} degrees${flip ? ", reversed" : ""} as it is made (the draft of its sides would not build)`, feature: { ...ext, taper: t, flip: flip ? !ext.flip : !!ext.flip }, ...(flip ? { other: true } : {}) });
    try {
      this.choose(f, kind, versions);
      return true;
    } catch (err) {
      if (!(err instanceof Fail)) throw err;
      this.doc.splice(at);
      this.doc.push(...saved);
      this.build();
      return false;
    }
  }

  /** Set by searchDepthOnce when a cut removes material at every depth and never takes from the stored solid. */
  private openCut = false;

  /**
   * The depth of an extrude that ends on a surface the stored solid does not show as a cap. Material added beyond the
   * surface lies outside the stored solid (material cut beyond it takes from inside), so the depth is the largest one
   * that does no wrong: found by doubling, then by halving. Zero if none does.
   */
  private searchDepth(base: Omit<ExtrudeFeature, "distance">, kind: "extrude" | "cut", dir: { flip?: boolean }): number {
    // Each trial of the search is a boolean of the part against the stored solid; with free-form (swept) walls in either it
    // can grow past any memory (the thread of a screw), so such a part is not searched.
    if (this.splined) return 0;
    // Measured again with cuts that stand off the stored solid by a hair when the first measure finds nothing.
    for (const robust of [false, true]) {
      this.robust = robust;
      this.garbage = false;
      this.base = null;
      // A depth where the part and the stored solid cannot be combined, even moved by a hair (a cut that ends on a
      // surface the stored solid shares), spoils this measure; the next one, with its larger standoff, may still run.
      let d = 0;
      try {
        d = this.searchDepthOnce(base, kind, dir);
      } catch (err) {
        if (!/could not be combined/.test(String((err as Error)?.message ?? err))) throw err;
        this.garbage = true;
        this.build(); // the trial that threw left its version in the part
      }
      const spoiled = this.garbage;
      this.robust = false;
      this.garbage = false;
      this.base = null;
      // A measure that saw the kernel's boolean fail is not trusted, even if it found a depth.
      if (d && !spoiled) return d;
    }
    return 0;
  }

  private searchDepthOnce(base: Omit<ExtrudeFeature, "distance">, kind: "extrude" | "cut", dir: { flip?: boolean }): number {
    const [lo, hi] = (this.eng.body ?? this.target).boundingBox.bounds as [V3, V3];
    const diag = norm(sub(hi, lo));
    // The hair-standoff measure carries a noise of about 1e-6 of the volume.
    const tol = this.robust ? 3e-6 * this.vt : 1e-8 * this.vt + 1e-6;
    const run = (d: number) => {
      const t = this.trial({ label: "search", feature: { ...base, distance: d, ...dir } as Feature }, kind === "extrude");
      // A blend of what was added cannot be wrong by more than the volume it added: more means the boolean failed.
      if (t && t.right < -(1e-6 * this.vt + 1e-3)) this.garbage = true;
      return t;
    };
    const ok = (d: number): { wrong: number; right: number } | null => {
      const t = run(d);
      return t && t.wrong <= tol ? t : null;
    };
    let good = 0;
    let bad = 0;
    for (let d = diag / 1024; d < 4 * diag; d *= 2) {
      if (ok(d)) good = d;
      else {
        bad = d;
        break;
      }
    }
    if (good && !bad) {
      // Every depth up to four diagonals does no wrong: a cut that removes material and never leaves the stored solid
      // has no end the stored solid can show, so it runs right through the part.
      const t = ok(good);
      if (kind === "cut" && t && t.right > tol) this.openCut = true;
    }
    if (!good || !bad) return 0;
    // The hair-standoff measure is good to about 0.01 mm: no need to halve below that.
    const step = this.robust ? 2e-5 * diag : 1e-7 * diag;
    for (let k = 0; k < 30 && bad - good > step; k++) {
      const m = (good + bad) / 2;
      if (ok(m)) good = m;
      else bad = m;
    }
    const t = ok(good);
    if (!(t && t.right > tol)) return 0;
    // Where the extrude ends inside material the part already holds (a post up to a ball), every depth between the
    // surface and the far side adds the same: the middle of that range keeps the end clear of both surfaces.
    if (this.robust && kind === "extrude") {
      let lo2 = 0;
      let hi2 = good;
      for (let k = 0; k < 30 && hi2 - lo2 > step; k++) {
        const m = (lo2 + hi2) / 2;
        const u = run(m);
        if (u && u.right >= t.right - tol) hi2 = m;
        else lo2 = m;
      }
      return (hi2 + good) / 2;
    }
    return good;
  }

  /**
   * Where the round walls of a cut end, as a height along the normal of its profile plane: the farthest plane across
   * the normal or cone about it that borders the walls (the profile plane itself does not count). A wall with no such
   * face (it opens into a bore) takes the end of the others. Zero if none has one, or the ends lie on both sides.
   */
  private wallEnd(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    const faces = this.solid?.faces ?? [];
    let reach = 0;
    for (const g of faces) {
      if (g.type !== "CYLINDER" || !g.a || Math.abs(Math.abs(dot(g.a, fr.n)) - 1) > 1e-9 || !g.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
      let end = 0;
      for (const id of g.nb) {
        const q = faces.find((z) => z.id === id);
        if (!q || !q.p || !(q.type === "CONE" ? q.a : q.type === "PLANE" ? q.n : null)) continue;
        if (Math.abs(Math.abs(dot((q.type === "CONE" ? q.a : q.n)!, fr.n)) - 1) > 1e-9) continue;
        let h = dot(sub(q.p, fr.o), fr.n);
        // A cone that a later chamfer of 45 degrees made on the edge of the wall: the wall ran on through the chamfer to
        // the face beyond it, by the size of the chamfer (the cone only shows where the chamfer begins).
        const blend = q.type === "CONE" ? this.tree.features.find((x) => x.record.id === q.names[0]?.[0]?.feature) : undefined;
        if (blend && blend.record.cls === "Chamfer_c" && Math.abs((blend.params.D2 ?? 0) - Math.PI / 4) < 1e-6 && blend.params.D1 > 0) h += Math.sign(h) * blend.params.D1 * 1000;
        if (Math.abs(h) > 1e-6 * (1 + Math.abs(h)) && Math.abs(h) > Math.abs(end)) end = h;
      }
      if (!end) continue;
      if (reach && Math.sign(end) !== Math.sign(reach)) return 0;
      if (Math.abs(end) > Math.abs(reach)) reach = end;
    }
    return reach;
  }

  /**
   * The height, along the normal of the profile plane, of the point that the stored solid keeps for the faces of a
   * feature: the farthest one. Zero if the faces keep none off the plane, or if they lie on both sides of it.
   */
  private storedReach(f: SwFeature, sketch: string): number {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    let reach = 0;
    for (const g of this.solid?.faces ?? []) {
      if (!g.p || !g.names.some((nm) => nm.some((x) => x.feature === f.record.id))) continue;
      const h = dot(sub(g.p, fr.o), fr.n);
      if (Math.abs(h) <= 1e-6 * (1 + Math.abs(h))) continue;
      if (reach && Math.sign(h) !== Math.sign(reach)) return 0;
      if (Math.abs(h) > Math.abs(reach)) reach = h;
    }
    return reach;
  }

  /** The stored faces of a feature that lie on a line of its profile: the line, a point on it and the stored normal. */
  private lineWalls(f: SwFeature, sk: SwSketch): { id: number; point: V3; n: V3 }[] {
    const sw = this.lastSw;
    const out: { id: number; point: V3; n: V3 }[] = [];
    if (!sw) return out;
    const at = (p: V2): V3 => add(sw.o, add(scale(sw.x, p[0]), scale(sw.y, p[1])));
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.n) continue;
      const part = face.names.map((nm) => nm[0]).find((x) => x?.feature === f.record.id && (x.values.length === 1 || x.values[1] === -1));
      if (!part) continue;
      const g = sk.segments.find((q) => q.id === part.values[0] && q.kind === "line");
      const A = g && sk.points[g.a];
      if (!g || !A) continue;
      out.push({ id: g.id, point: at(A), n: face.out ?? face.n });
    }
    // A line with no wall of its name can still have a wall on the plane it sweeps, named by a later feature (the
    // mirror of the feature, which puts the image of another line there): the stored face on that plane.
    const dir = (f.direction && this.alongOf(f)) || sw.n;
    for (const g of sk.segments) {
      if (g.kind !== "line" || g.construction || out.some((w) => w.id === g.id)) continue;
      const A = sk.points[g.a], B = sk.points[g.b];
      if (!A || !B) continue;
      const a = at(A), b = at(B);
      const m = cross(sub(b, a), dir);
      if (norm(m) < 1e-9) continue;
      const u = unit(m);
      const tol = 1e-6 * (1 + norm(a));
      const on = (this.solid?.faces ?? []).filter((q) => q.type === "PLANE" && q.n && q.p && Math.abs(Math.abs(dot(q.n, u)) - 1) < 1e-9 && Math.abs(dot(sub(a, q.p), u)) < tol);
      const sides = new Set(on.map((q) => Math.sign(dot(q.out ?? q.n!, u))));
      if (on.length && sides.size === 1) out.push({ id: g.id, point: a, n: on[0].out ?? on[0].n! });
    }
    return out;
  }

  /** True if the band of the profile `sketch` that has line `w.id` for an edge lies on the side `sign` of the stored normal. */
  private bandAgrees(sketch: string, w: { id: number; point: V3; n: V3 }, sign: number): boolean {
    const skf = this.doc.find((g) => g.id === sketch) as SketchFeature;
    const fr = this.frameOf(skf.plane);
    for (const pr of skf.profiles) {
      if (pr.type !== "path" || !pr.segs.some((g) => g.id === w.id)) continue;
      const c = pr.pts.reduce((a, q) => add(a, add(scale(fr.x, q.x), scale(fr.y, q.y))), [0, 0, 0] as V3);
      const mid = add(fr.o, scale(c, 1 / pr.pts.length));
      return sign * dot(sub(mid, w.point), w.n) > 0;
    }
    return true;
  }

  /**
   * The face that an extrude up to a surface (end condition 4) ends on, as a reference to the part as rebuilt. The
   * record holds face references (groups of face names with a header of two 1e100 values: see sldprt-re/README.md);
   * the last of them whose first name is a face of an earlier feature is the end surface. Null if there is none, or the
   * face is not in the part as rebuilt.
   */
  private endSurfaces(f: SwFeature): FaceSig[] {
    const at = this.index.get(f.record.id) ?? 0;
    const hundred = [0x7d, 0xc3, 0x94, 0x25, 0xad, 0x49, 0xb2, 0x54]; // 1e100 as a little-endian double
    const picks: SwFaceName[] = [];
    for (const g of f.faceGroups ?? []) {
      const header = hundred.every((v, k) => this.stream[g.at - 18 + k] === v && this.stream[g.at - 10 + k] === v);
      const n = g.names[0];
      if (header && n.feature !== f.record.id && (this.index.get(n.feature) ?? Infinity) < at) picks.push(n);
    }
    // The last reference first; a name that an earlier reference repeats is tried once.
    const out: FaceSig[] = [];
    const seen = new Set<string>();
    for (const pick of picks.reverse()) {
      if (seen.has(nameKey(pick))) continue;
      seen.add(nameKey(pick));
      let m = this.findFace(pick, null);
      if (!m) {
        const g = this.solidFace(pick);
        m = g ? ((this.last ?? this.build()).faces.find((x) => onSurface(x, g)) ?? null) : null;
      }
      if (m) out.push({ c: m.c, n: m.n, ...(m.name ? { name: m.name } : {}), ...(m.planar ? {} : { t: m.type }) });
    }
    return out;
  }

  /**
   * An extrude or cut up to a surface as an Up to face feature, if the stored solid agrees. Later features cut into
   * the stored solid, so the version is judged against the blind version of the depth the old way finds (`d1` from the
   * end cap, else a search): it must put no more material in the wrong place. With no blind depth to compare, it must
   * put some material in the right place. The direction read from the file is tried first, then the other.
   */
  private upToSurface(f: SwFeature, kind: "extrude" | "cut", base: Omit<ExtrudeFeature, "distance">, flip: boolean, d1: number, why: string): Version | null {
    // The end surface is the last reference that names a face of an earlier feature; where a record lists several such
    // references, each is tried and the version that does the least wrong against the stored solid stands.
    // On a part with a sweep along a helix (a thread) the booleans against the stored solid can run away in time: the
    // faces each version makes decide, up to each surface either way.
    if (this.helixSwept) {
      const versions = this.endSurfaces(f).flatMap((up) => [flip, !flip].map((turn) => ({ label: `${why}up to surface, the face of ${up.name ?? "the part"}`, feature: { ...base, distance: 1, upToFace: true, upTo: up, ...(turn ? { flip: true } : {}) } as ExtrudeFeature })));
      return versions.length ? this.onStored(versions, true) : null;
    }
    const adds = kind === "extrude";
    const tol = 1e-6 * this.vt + 1e-6;
    const scored: { v: Version; t: Trial | null }[] = [];
    for (const up of this.endSurfaces(f)) {
      const v = this.upToSurfaceOn(f, kind, base, flip, d1, why, up);
      if (!v) continue;
      const t = this.trial(v, adds);
      scored.push({ v, t });
      // The rule's own pick stands when it puts nothing in the wrong place.
      if (scored.length === 1 && t && t.wrong <= tol) return v;
    }
    if (scored.length < 2) return scored[0]?.v ?? null;
    scored.sort((a, b) => (a.t?.wrong ?? Infinity) - (b.t?.wrong ?? Infinity) || (b.t?.right ?? 0) - (a.t?.right ?? 0));
    return scored[0].v;
  }

  /**
   * An extrude or cut that ends at an offset from a surface, where the end in the stored solid is no flat floor (the
   * groove of a knurl, whose floor is the round face of the head moved in): an Up to face feature with that offset. D1
   * is the offset. The side of the face (SolidWorks: Reverse offset) is not read: the versions take both sides of the
   * face, in both directions. The stored solid picks one, as for an end up to a surface.
   */
  private offsetFromSurface(f: SwFeature, kind: "extrude" | "cut", base: Omit<ExtrudeFeature, "distance">, flip: boolean, d1: number, why: string): Version | null {
    const versions: Version[] = [];
    for (const up of this.endSurfaces(f))
      for (const offset of [d1, -d1])
        for (const turn of [flip, !flip])
          versions.push({ label: `${why}offset from surface, ${d1.toPrecision(6)} mm ${offset > 0 ? "short of" : "past"} the face of ${up.name ?? "the part"}`, feature: { ...base, distance: 1, upToFace: true, upTo: up, offset, ...(turn ? { flip: true } : {}) } as ExtrudeFeature });
    if (!versions.length) return null;
    if (this.helixSwept) return this.onStored(versions, true);
    const adds = kind === "extrude";
    const tol = 1e-6 * this.vt + 1e-6;
    let best: { v: Version; t: Trial } | null = null;
    for (const v of versions) {
      const t = this.trial(v, adds);
      if (t && (!best || t.wrong < best.t.wrong - tol || (t.wrong <= best.t.wrong + tol && t.right > best.t.right + tol))) best = { v, t };
    }
    return best && best.t.right > tol ? best.v : null;
  }

  private upToSurfaceOn(f: SwFeature, kind: "extrude" | "cut", base: Omit<ExtrudeFeature, "distance">, flip: boolean, d1: number, why: string, up: FaceSig): Version | null {
    // A flat surface that the extrude runs along cannot end it: the depth of the record stands.
    const along = this.frameOf((this.doc.find((g) => g.id === base.sketch) as SketchFeature).plane).n;
    if (!up.t && Math.abs(dot(up.n, along)) < 1e-6) return null;
    const tol = 1e-6 * this.vt + 1e-6;
    const adds = kind === "extrude";
    let blind: Trial | null = null;
    // The depth of the record can be the true one: when the end cap of the feature in the stored solid lies at that
    // depth, the blind versions stand, and the surface (which may be a face that stops short of it) only where it does
    // exactly what the blind depth does.
    let recorded = false;
    if (d1 > 0)
      for (const turn of [flip, !flip]) {
        const seen = { n: 0 };
        if (this.capsAgree(f, { ...base, distance: d1, ...(turn ? { flip: true } : {}) }, seen) && seen.n > 0) recorded = true;
      }
    const depth = d1 > 0 ? d1 : this.searchDepth(base, kind, flip ? { flip: true } : {});
    if (depth > 0) blind = this.trial({ label: "blind", feature: { ...base, distance: depth, ...(flip ? { flip: true } : {}) } }, adds);
    let only: Version | null = null;
    // A blind depth that does nothing the way the file has it (the file's direction can disagree with the stored
    // solid) is measured the other way too: the surface is judged against the better of the two.
    if (depth > 0 && (!blind || blind.right <= tol)) {
      const other = this.trial({ label: "blind, reversed", feature: { ...base, distance: depth, ...(flip ? {} : { flip: true }) } }, adds);
      if (other && (!blind || other.right > blind.right + tol)) blind = other;
    }
    for (const turn of [flip, !flip]) {
      const feature: ExtrudeFeature = { ...base, distance: 1, upToFace: true, upTo: up, ...(turn ? { flip: true } : {}) };
      const label = `${why}up to surface, the face of ${up.name ?? "the part"}`;
      const t = this.trial({ label, feature }, adds);
      if (recorded) {
        if (t && blind && Math.abs(t.wrong - blind.wrong) <= tol && Math.abs(t.right - blind.right) <= tol) return { label, feature };
        continue;
      }
      // Against a blind depth the record gives, the surface must do better: fewer wrong, or as many right (a surface
      // that stops short of the recorded depth leaves material the stored solid does not have). A depth found by search
      // proves less: a deeper cut can take material that later features take anyway, which counts as right, so there
      // the surface stands unless it does more wrong.
      const better = (b: Trial, t: Trial) => (d1 > 0 ? t.wrong < b.wrong - tol || (t.wrong <= b.wrong + tol && t.right >= b.right - tol) : t.wrong <= b.wrong + tol);
      if (t && (blind ? better(blind, t) : t.right > tol)) return { label, feature };
      // Later features can take away all the material of the extrude. With no blind depth to compare, the direction read
      // from the file stands when the extrude builds that way and not the other (the final check judges the part).
      if (turn === flip && t && !blind) only = { label: `${label} (no trace is left in the stored solid)`, feature };
      else if (turn !== flip && t) only = null;
    }
    return only;
  }

  /**
   * The direction of an extrude that runs along a direction of its own (see SwFeature.direction): along the named
   * edge of the part as rebuilt, else where the two named faces of the stored solid meet; or across the named plane.
   * Undefined, with a note, when the reference is not read.
   */
  private alongOf(f: SwFeature): V3 | undefined {
    const d = f.direction;
    if (!d) return undefined;
    if (this.alongs.has(f.record.id)) return this.alongs.get(f.record.id);
    const lengthOf = (v: V3): number => Math.hypot(...v);
    let v: V3 | undefined;
    if (d.kind === "line" && d.names && d.names.length >= 4) {
      const e = this.edgeOf({ faces: [d.names[0], d.names[1], d.names[2], d.names[3]] }, this.last ?? this.build());
      if (e?.type === "LINE" && lengthOf(e.d) > 1e-9) v = unit(e.d);
      else {
        const a = this.solidFace(d.names[0]), b = this.solidFace(d.names[1]);
        if (a?.n && b?.n && lengthOf(cross(a.n, b.n)) > 1e-9) v = unit(cross(a.n, b.n));
      }
    } else if (d.kind === "plane" && d.names?.length) {
      const m = this.findFace(d.names[0], null), g = this.solidFace(d.names[0]);
      v = m?.planar ? m.n : g?.type === "PLANE" && g.n ? g.n : undefined;
    }
    if (!v) this.notes.push(`${f.record.name}: the direction of extrusion is not read, so the extrusion runs along the normal of the profile`);
    this.alongs.set(f.record.id, v);
    return v;
  }

  /**
   * The signed height, above the profile plane along its Mill normal, of the far end of a stored cone that the feature
   * owns: the flat faces across its edges that lie square to its axis. Null when the feature owns no cone or none of its
   * neighbors is flat and square to the axis off the profile plane.
   */
  private ownConeReach(f: SwFeature, sketch: string): number | null {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    const faces = this.solid?.faces ?? [];
    let best = 0;
    for (const g of faces) {
      if (g.type !== "CONE" || !g.a || !g.names.some((nm) => nm[0]?.feature === f.record.id) || Math.abs(Math.abs(dot(g.a, fr.n)) - 1) > 1e-9) continue;
      for (const id of g.nb) {
        const o = faces.find((q) => q.id === id);
        if (o?.type === "CYLINDER" && o.r !== undefined && g.r !== undefined && g.half && g.p && o.a && Math.abs(Math.abs(dot(o.a, g.a)) - 1) < 1e-9 && Math.abs(o.r - g.r) > 1e-6) {
          // A cylinder across an edge of the cone (the root of a thread): the cone ends where its radius is the cylinder's.
          // The radius of the cone grows by tan(half) along its axis from the point p, where it is g.r.
          const h = ((o.r - g.r) / Math.tan(g.half)) * dot(g.a, fr.n);
          const start = dot(sub(g.p, fr.o), fr.n);
          // 0.001 mm short of the cylinder: a face that ends exactly on the swept faces of a thread defeats the kernel's boolean.
          const reach = h + start;
          const short = reach - Math.sign(reach - start) * 0.001;
          if (Math.abs(h) > 1e-6 && Math.abs(short) > Math.abs(best)) best = short;
          continue;
        }
        if (!o || o.type !== "PLANE" || !o.p || !o.n || Math.abs(Math.abs(dot(o.n, fr.n)) - 1) > 1e-9) continue;
        const h = dot(sub(o.p, fr.o), fr.n);
        if (Math.abs(h) > 1e-6 && Math.abs(h) > Math.abs(best)) best = h;
      }
    }
    return best || null;
  }

  /** True if the extrude `feat`, built on the part as it stands, leaves the volume of the part as it was. */
  private addsNothing(feat: ExtrudeFeature): boolean {
    const v0 = this.eng.body ? R.measureVolume(this.eng.body) : 0;
    this.doc.push(feat);
    try {
      const r = this.build();
      return !r.errors[feat.id] && !!this.eng.body && Math.abs(R.measureVolume(this.eng.body) - v0) <= 1e-6 * this.vt + 1e-9;
    } finally {
      this.doc.pop();
      this.build();
    }
  }

  /**
   * The far end of a stored cone that the feature owns, about the normal of its profile plane: the signed height above
   * the plane, along its Mill normal, of the point of the stored solid's faces on that cone farthest from the plane (later
   * features can cut the cone into pieces), and whether the cone narrows away from the plane. Null when the feature
   * owns no such cone.
   */
  private storedConeReach(f: SwFeature, sketch: string): { reach: number; narrows: boolean } | null {
    const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
    const cones = (this.solid?.faces ?? []).filter((g) => g.type === "CONE" && g.p && g.a && g.r !== undefined && g.half && Math.abs(Math.abs(dot(g.a, fr.n)) - 1) < 1e-9 && g.names.some((nm) => nm[0]?.feature === f.record.id));
    if (!cones.length || !this.target) return null;
    // The radius of cone g at the point q, and the distance of q from the axis.
    const radiusAt = (g: SolidFace, q: V3): number => g.r! + dot(sub(q, g.p!), g.a!) * Math.tan(g.half!);
    const fromAxis = (g: SolidFace, q: V3): number => {
      const v = sub(q, g.p!);
      return norm(sub(v, scale(g.a!, dot(v, g.a!))));
    };
    const topo = topoOf(this.target);
    let best = 0;
    let narrows = true;
    topo.fmeta.forEach((m, i) => {
      if (m.type !== "CONE") return;
      const vs = topo.faces[i].mesh({ tolerance: 0.01, angularTolerance: 0.2 }).vertices as ArrayLike<number>;
      const pts: V3[] = [];
      for (let j = 0; j + 2 < vs.length; j += 3) pts.push([vs[j], vs[j + 1], vs[j + 2]]);
      if (!pts.length) return;
      const g = cones.find((c) => pts.every((q) => Math.abs(fromAxis(c, q) - radiusAt(c, q)) < 1e-3 * (1 + c.r!)));
      if (!g) return;
      for (const q of pts) {
        const h = dot(sub(q, fr.o), fr.n);
        if (Math.abs(h) > Math.abs(best)) {
          best = h;
          narrows = radiusAt(g, q) < radiusAt(g, fr.o);
        }
      }
    });
    return best ? { reach: best, narrows } : null;
  }

  /**
   * A single circle on a plane square to the z axis, extruded and drafted, as a revolve of the trapezoid it sweeps: the
   * radius at the start and `distance * tan(angle)` more or less at the end, closed to the axis. Both leans are tried and
   * the one whose cone lies within 0.05 mm of a stored cone of the feature is kept. False (nothing changed) when the
   * feature is not of that kind or no lean fits.
   */
  private revolveTaper(f: SwFeature, kind: "extrude" | "cut", id: string, sketch: string, angle: number): boolean {
    const cones = (this.solid?.faces ?? []).filter((g) => g.type === "CONE" && g.p && g.a && g.r !== undefined && g.half !== undefined && g.names.some((nm) => nm[0].feature === f.record.id));
    const sk = this.doc.find((g) => g.id === sketch) as SketchFeature | undefined;
    const ext = this.doc.find((g) => g.id === id && g.type === "extrude") as ExtrudeFeature | undefined;
    if (!cones.length || !sk || !ext || ext.distance2 !== undefined || ext.symmetric || ext.throughAll || ext.upToNext) return false;
    const circles = sk.profiles.filter((q) => !q.construction);
    if (circles.length !== 1 || circles[0].type !== "circle") return false;
    const fr = this.frameOf(sk.plane);
    if (Math.abs(Math.abs(fr.n[2]) - 1) > 1e-9) return false;
    const c = circles[0];
    const center = add(fr.o, add(scale(fr.x, c.x), scale(fr.y, c.y)));
    if (Math.hypot(center[0], center[1]) > 1e-6) return false;
    const dz = (ext.flip ? -1 : 1) * (kind === "cut" ? -1 : 1) * fr.n[2];
    const z0 = center[2], z1 = z0 + dz * ext.distance;
    const index = this.doc.findIndex((g) => g.id === id);
    const saved = this.doc.splice(index);
    const sid = `${id}r`;
    let kept = false;
    const tries: { lean: number; gap: number }[] = [];
    for (const lean of [-1, 1]) {
      const r1 = c.r + lean * ext.distance * Math.tan((angle * Math.PI) / 180);
      if (!(r1 > 0)) continue;
      const pts = [{ id: 1, x: 0, y: z0 }, { id: 2, x: c.r, y: z0 }, { id: 3, x: r1, y: z1 }, { id: 4, x: 0, y: z1 }];
      const segs = [{ id: 5, a: 1, b: 2 }, { id: 6, a: 2, b: 3 }, { id: 7, a: 3, b: 4 }, { id: 8, a: 4, b: 1 }];
      const prof: SketchFeature = { id: sid, name: sk.name, type: "sketch", plane: { kind: "base", name: "XZ", offset: 0 }, profiles: [{ type: "path", pts, segs, next: 9 }] };
      const rev = { id, name: f.record.name, type: "revolve" as const, sketch: sid, axis: "y" as const, angle: 360, op: kind === "cut" ? ("cut" as const) : ("add" as const) };
      this.doc.push(prof, rev);
      try {
        const r = this.build();
        let gap = Infinity;
        if (!r.errors[rev.id] && !r.errors[sid] && this.eng.body) {
          const topo = topoOf(this.eng.body);
          const dev: number[] = [];
          r.faces.forEach((m, i) => {
            if (!m.name?.startsWith(`${id}.`) || m.planar || !topo.faces[i]) return;
            const vs = topo.faces[i].mesh({ tolerance: 0.5, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
            for (let j = 0; j + 2 < vs.length; j += 3) {
              const q: V3 = [vs[j], vs[j + 1], vs[j + 2]];
              dev.push(Math.min(...cones.map((g) => {
                const rel = sub(q, g.p!);
                const h = dot(rel, g.a!);
                return Math.abs(norm(sub(rel, scale(g.a!, h))) - (g.r! + h * Math.tan(g.half!)));
              })));
            }
          });
          dev.sort((x, y) => x - y);
          if (dev.length) gap = dev[Math.floor(dev.length / 2)];
        }
        tries.push({ lean, gap });
      } finally {
        this.doc.splice(index);
      }
    }
    tries.sort((x, y) => x.gap - y.gap);
    const win = tries[0];
    if (win && win.gap <= 0.05) {
      const r1 = c.r + win.lean * ext.distance * Math.tan((angle * Math.PI) / 180);
      const pts = [{ id: 1, x: 0, y: z0 }, { id: 2, x: c.r, y: z0 }, { id: 3, x: r1, y: z1 }, { id: 4, x: 0, y: z1 }];
      const segs = [{ id: 5, a: 1, b: 2 }, { id: 6, a: 2, b: 3 }, { id: 7, a: 3, b: 4 }, { id: 8, a: 4, b: 1 }];
      this.doc.push({ id: sid, name: sk.name, type: "sketch", plane: { kind: "base", name: "XZ", offset: 0 }, profiles: [{ type: "path", pts, segs, next: 9 }] }, { id, name: f.record.name, type: "revolve", sketch: sid, axis: "y", angle: 360, op: kind === "cut" ? "cut" : "add" });
      this.build();
      this.notes.push(`${f.record.name}: a revolve of the cone (the extrude and draft would not build)`);
      kept = true;
    }
    if (!kept) {
      this.doc.push(...saved);
      this.build();
    }
    return kept;
  }

  /** The depth at which a draft of a single circle closes to a point (the radius over the tangent of the angle), or 0. */
  private coneDepth(f: SwFeature, sketch: string): number {
    const sk = this.doc.find((g) => g.id === sketch) as SketchFeature;
    const ps = sk.profiles.filter((p) => !p.construction);
    const angle = Math.abs(f.params.D3 ?? 0);
    if (ps.length !== 1 || ps[0].type !== "circle" || !(angle > 0 && angle < Math.PI / 2)) return 0;
    // A hair short of the apex: the kernel cannot draft a face down to a point.
    return (ps[0].r / Math.tan(angle)) * (1 - 1e-3);
  }

  /** The versions of an extrude or cut of the profile `sketch`: each depth, direction and end condition to try. */
  private versionsOf(f: SwFeature, kind: "extrude" | "cut", sketch: string, two: boolean, why: string, versions: Version[]): void {
    // Up to a vertex, a surface or the next face: no D1, and the depth is the height of the end cap.
    const d1 = f.params.D1 !== undefined ? f.params.D1 * 1000 : this.capDepth(f, sketch);
    const id = `sw${f.record.id}`;
    const along = this.alongOf(f);
    const base = { id, name: f.record.name, type: "extrude" as const, sketch, op: kind === "cut" ? ("cut" as const) : ("add" as const), ...(along ? { along } : {}), ...(kind === "cut" && f.end?.outside ? { outside: true } : {}) };
    // A boss with neither a depth nor an end condition in its record (the thumb-screw heads) is a blind boss of unknown depth.
    const end0 = f.end ?? (kind === "extrude" && !two && f.params.D1 === undefined ? ({ type: 0, reverse: false } as NonNullable<SwFeature["end"]>) : undefined);
    // The direction of a cut that takes the outside of its profile is the other way about: the valve cuts that chamfer the
    // two ends of its hex run from each end into the hex, one with the reverse flag and one without.
    const end = end0 && kind === "cut" && end0.outside ? { ...end0, reverse: !end0.reverse } : end0;
    let up: Version | null = null;
    if (end && !two) {
      // The direction: a boss runs along the normal of the SolidWorks sketch, a cut against it, unless reversed. Mill
      // runs a boss along the normal of its own frame and a cut against it, unless flipped.
      const swSign = (kind === "cut" ? -1 : 1) * (end.reverse ? -1 : 1);
      const millN = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane).n;
      const flip = (kind === "cut" ? -1 : 1) * Math.sign(dot(millN, this.lastSw!.n)) !== swSign;
      const dir = flip ? { flip: true } : {};
      const what = ["blind", "through all", "up to next", "up to vertex", "up to surface", "offset from surface", "mid-plane", "up to body"][end.type] ?? `end condition ${end.type}`;
      if (end.type === 0 && d1 > 0 && kind === "extrude" && f.end2 === 2) {
        // A second direction up to next: the boss also grows the other way from its profile until it meets the part.
        versions.push({ label: `${why}blind ${d1} mm, and up to next the other way`, feature: { ...base, distance: d1, distance2: d1, upToNext2: true, ...dir } });
        versions.push({ label: `${why}blind ${d1} mm, and up to next the other way, reversed`, feature: { ...base, distance: d1, distance2: d1, upToNext2: true, ...(flip ? {} : { flip: true }) }, other: true });
      } else if (end.type === 0 && d1 > 0) {
        versions.push({ label: `${why}blind ${d1} mm`, feature: { ...base, distance: d1, ...dir } });
        // The stored solid can overrule the direction read from the file (see choose).
        versions.push({ label: `${why}blind ${d1} mm, reversed`, feature: { ...base, distance: d1, ...(flip ? {} : { flip: true }) }, other: true });
        // A tapered cut of one circle whose taper closes the circle short of the depth in the record (the drill point
        // under a socket, with 10 mm in the record): the cone ends at its apex, and the stored solid decides.
        const apex = kind === "cut" && f.params.D3 ? this.coneDepth(f, sketch) : 0;
        if (apex > 0 && apex < d1) {
          const taper = (Math.abs(f.params.D3) * 180) / Math.PI;
          versions.push({ label: `${why}cone to the apex, ${apex.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees`, feature: { ...base, distance: apex, taper, ...dir } });
          versions.push({ label: `${why}cone to the apex, ${apex.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees, reversed`, feature: { ...base, distance: apex, taper, ...(flip ? {} : { flip: true }) }, other: true });
        }
        // A drafted boss whose cone in the stored solid runs on past the depth of the record (the cone that fills the
        // runout of a thread under a screw head): the boss is tapered as it is made and runs to the end of the stored cone.
        const cone = kind === "extrude" && f.params.D3 ? this.storedConeReach(f, sketch) : null;
        if (cone && Math.abs(cone.reach) > d1 * (1 + 1e-6) + 1e-6) {
          const taper = ((cone.narrows ? 1 : -1) * Math.abs(f.params.D3) * 180) / Math.PI;
          const depth = Math.abs(cone.reach);
          versions.push({ label: `${why}blind ${depth.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees (end of the stored cone)`, feature: { ...base, distance: depth, taper, ...(cone.reach < 0 ? { flip: true } : {}) } });
        }
        // A boss with no depth in the record that has faces of the part the same distance away on both sides of its
        // profile plane: it can run both ways to them, and the stored solid says.
        if (kind === "extrude" && f.params.D1 === undefined) {
          const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
          const sides = [false, false];
          for (const face of (this.last ?? this.build()).faces) {
            if (!face.planar || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
            const h = dot(sub(face.c, fr.o), fr.n);
            if (Math.abs(Math.abs(h) - d1) <= 1e-6 * (1 + d1)) sides[h < 0 ? 1 : 0] = true;
          }
          if (sides[0] && sides[1]) {
            versions.push({ label: `${why}mid-plane ${2 * d1} mm`, feature: { ...base, distance: 2 * d1, symmetric: true } });
            // SolidWorks names the start cap on the side its direction points to: the caps of the stored solid tell the two apart.
            versions.push({ label: `${why}mid-plane ${2 * d1} mm, reversed`, feature: { ...base, distance: 2 * d1, symmetric: true, flip: true }, other: true });
          }
        }
      }
      else if (end.type === 5 && this.floorDepth(f, sketch)) {
        // Offset from a surface: D1 is the offset, not the depth. The floor of the feature in the stored solid gives the depth.
        const depth = this.floorDepth(f, sketch);
        versions.push({ label: `${why}offset from surface, ${depth.toPrecision(6)} mm (floor)`, feature: { ...base, distance: depth, ...dir } });
      }
      else if (end.type === 5 && d1 > 0 && (up = this.offsetFromSurface(f, kind, base, flip, d1, why))) versions.push(up);
      else if (end.type === 6 && d1 > 0) versions.push({ label: `${why}mid-plane ${d1} mm`, feature: { ...base, distance: d1, symmetric: true } });
      else if (end.type === 4 && kind === "extrude" && f.params.D1 === undefined && f.params.D3 && this.ownConeReach(f, sketch)) {
        // A drafted boss up to a surface whose stored solid keeps a cone of its own: the flat faces next to the cone lie at
        // its ends, and the far one gives the depth (the face the file names can lie far beyond, on another part).
        const reach = this.ownConeReach(f, sketch)!;
        versions.push({ label: `${why}blind ${Math.abs(reach).toPrecision(6)} mm (end of the stored cone)`, feature: { ...base, distance: Math.abs(reach), ...(reach < 0 ? { flip: true } : {}) } });
      }
      else if (end.type === 4 && kind === "cut" && f.params.D1 === undefined && f.params.D3 && this.coneDepth(f, sketch) > 0) {
        // A tapered cut of one circle with no depth in the record, up to a surface: a countersink cone that ends at its
        // apex, r / tan(angle) deep, tapered as it is cut. A draft of its wall afterward would also fill the pocket of an
        // earlier cut that the cone crosses (a hex socket under a countersink).
        const depth = this.coneDepth(f, sketch);
        const taper = (Math.abs(f.params.D3) * 180) / Math.PI;
        versions.push({ label: `${why}cone to the apex, ${depth.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees`, feature: { ...base, distance: depth, taper, ...dir } });
        versions.push({ label: `${why}cone to the apex, ${depth.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees, reversed`, feature: { ...base, distance: depth, taper, ...(flip ? {} : { flip: true }) }, other: true });
      }
      else if (end.type === 4 && (up = this.upToSurface(f, kind, base, flip, d1, why))) versions.push(up);
      else if (end.type === 9 && kind === "cut") {
        // Through all both ways from the profile plane (SolidWorks: Through All - Both). A D1 in the record is the blind
        // depth left over from before; the stored solid decides between the cut through and the blind cuts (see choose).
        versions.push({ label: `${why}through all, both sides`, feature: { ...base, distance: Math.max(d1, 1), throughAll: true, symmetric: true } });
        if (d1 > 0) versions.push({ label: `${why}mid-plane ${d1} mm`, feature: { ...base, distance: d1, symmetric: true } });
      }
      else if ((end.type === 1 || end.type === 2) && kind === "cut") {
        if (end.type === 2) versions.push({ label: `${why}up to next`, feature: { ...base, distance: Math.max(d1, 1), throughAll: true, upToNext: true, ...dir } });
        if (end.type === 2 && d1 > 0) versions.push({ label: `${why}up to next, ${d1} mm`, feature: { ...base, distance: d1, ...dir } });
        versions.push({ label: `${why}through all`, feature: { ...base, distance: Math.max(d1, 1), throughAll: true, ...dir } });
        // The stored solid settles the side if the reverse flag of a cut of the outside reads the other way about.
        if (end.type === 1 && f.end?.outside) versions.push({ label: `${why}through all, reversed`, feature: { ...base, distance: Math.max(d1, 1), throughAll: true, ...(flip ? {} : { flip: true }) }, other: true });
      } else if (end.type >= 2 && end.type <= 7 && d1 > 0) {
        // A boss with no depth in the record whose caps lie the same distance on either side of its profile plane ran up
        // to a vertex, surface or body both ways.
        if (kind === "extrude" && f.params.D1 === undefined && [3, 4, 7].includes(end.type)) {
          const top = this.capHeight(f, sketch), start = this.startHeight(f, sketch);
          if (top && start && Math.abs(top + start) <= 1e-6 * (1 + d1)) versions.push({ label: `${why}${what}, ${d1} mm each way`, feature: { ...base, distance: 2 * d1, symmetric: true } });
        }
        versions.push({ label: `${why}${what}, ${d1} mm`, feature: { ...base, distance: d1, ...dir } });
        // Up to a surface with a depth in the record that the end cap of the stored solid does not have (the depth is
        // an offset or a leftover): the cap is the depth, and the caps decide (see choose).
        const cap = end.type === 4 ? this.capDepth(f, sketch) : 0;
        if (cap > 0 && Math.abs(cap - d1) > 1e-6 * (1 + d1)) {
          versions.push({ label: `${why}${what}, ${cap.toPrecision(6)} mm (end cap)`, feature: { ...base, distance: cap, ...dir } });
          versions.push({ label: `${why}${what}, ${cap.toPrecision(6)} mm (end cap), reversed`, feature: { ...base, distance: cap, ...(flip ? {} : { flip: true }) }, other: true });
        }
        // Up to a vertex, surface or body, the direction in the file can disagree with the stored solid: the caps decide (see choose).
        if ([3, 4, 7].includes(end.type)) versions.push({ label: `${why}${what}, ${d1} mm, reversed`, feature: { ...base, distance: d1, ...(flip ? {} : { flip: true }) }, other: true });
      }
      else if (end.type === 0 && kind === "cut" && !this.floorDepth(f, sketch)) {
        // A cut with no depth in the record and no floor in the stored solid goes right through: through all, in either
        // direction (the stored solid decides in choose).
        // Where the stored faces of the cut lie wholly on one side of the profile plane, the cut runs that way: Mill cuts
        // against its normal unless flipped.
        const hint = this.cornerHint;
        const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
        const want = hint?.side ? hint.side * dot(this.lastSw!.n, fr.n) : 0;
        // A cut whose floor later chamfers took away (the narrow grooves of a knurl): a round side of the cut about the
        // profile normal is stored at its far end, and that end gives the depth.
        let side = 0;
        for (const g of this.solid?.faces ?? []) {
          if (g.type !== "CYLINDER" || !g.p || !g.a || Math.abs(Math.abs(dot(g.a, fr.n)) - 1) > 1e-9 || !g.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
          const h = dot(sub(g.p, fr.o), fr.n);
          if (Math.abs(h) > 1e-6 * (1 + Math.abs(h)) && Math.abs(h) > Math.abs(side)) side = h;
        }
        const n0 = versions.length;
        if (want) versions.push({ label: `${why}through all (no depth, no floor), toward the stored walls`, feature: { ...base, distance: 1, throughAll: true, ...(want > 0 ? { flip: true } : {}) } });
        else {
          versions.push({ label: `${why}through all (no depth, no floor)`, feature: { ...base, distance: 1, throughAll: true, ...dir } });
          versions.push({ label: `${why}through all (no depth, no floor), reversed`, feature: { ...base, distance: 1, throughAll: true, ...(flip ? {} : { flip: true }) }, other: true });
        }
        // Last, so that a cut through the part, whose side also ends at the far face, stays through all; alone when the
        // stored solid holds material just past that end, inside the profile, which a cut through all would take.
        if (side) {
          const blind: Version = { label: `${why}blind ${Math.abs(side).toPrecision(6)} mm (end of the stored side)`, feature: { ...base, distance: Math.abs(side), ...(side > 0 ? { flip: true } : {}) } };
          const sk = this.doc.find((g) => g.id === sketch) as SketchFeature;
          const step = side + Math.sign(side) * Math.min(0.005, Math.abs(side) / 100);
          const past = !!this.target && sk.profiles.filter((x) => !x.construction).flatMap(insidePoints).some((q) => {
            const pt = K.vertex(add(add(fr.o, add(scale(fr.x, q[0]), scale(fr.y, q[1]))), scale(fr.n, step)));
            try {
              return (K.distance(pt, this.target)?.distance ?? Infinity) < 1e-9;
            } finally {
              pt.delete?.();
            }
          });
          if (past) versions.splice(n0);
          versions.push(blind);
        }
      }
      else if (end.type === 0 || (end.type === 1 && kind === "extrude") || (end.type >= 3 && end.type <= 7 && end.type !== 6)) {
        // A blind end with no depth in the record (an up-to-body boss stored as blind) is searched like the rest, in
        // either direction. So is a boss through all (a boss of one body of several, as the runout under a screw head):
        // the stored solid shows where it ends.
        // Up to a vertex, surface or body that left no cap in the stored solid: the depth that meets the stored solid.
        let found = 0;
        let used = dir;
        let both = false;
        if (end.type === 0 && kind === "extrude") {
          // A boss with no depth in the record runs up to the nearest flat face of the part that lies across the
          // profile plane. The later features of the file may have cut the stored solid there, so no search can say.
          const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
          let best = Infinity;
          // Only the bodies the feature works on count: a face of another body is not one it can run up to.
          const lastR = this.last ?? this.build();
          const scoped = this.cur?.scope?.bodies;
          const inScope = new Set<number>(scoped && lastR.bodies ? lastR.bodies.filter((b) => scoped.includes(b.id)).flatMap((b) => b.faces) : lastR.faces.map((_, i) => i));
          const candidates = lastR.faces.filter((_, i) => inScope.has(i));
          for (const face of candidates) {
            if (!face.planar || Math.abs(Math.abs(dot(face.n, fr.n)) - 1) > 1e-9) continue;
            const h = dot(sub(face.c, fr.o), fr.n);
            if (Math.abs(h) > 1e-6 && Math.abs(h) < best) {
              best = Math.abs(h);
              used = h < 0 ? { flip: true } : {};
            }
          }
          // The side of the boss in the stored solid (a cylinder about the profile normal that the feature owns) is
          // stored at the far end of the boss: a boss that grew into a later one has no cap, but still has that point.
          const own = (this.solid?.faces ?? []).filter((g) => g.type === "CYLINDER" && g.p && g.names.some((nm) => nm[0]?.feature === f.record.id));
          let ownDepth = 0;
          for (const g of own) {
            const h = dot(sub(g.p!, fr.o), fr.n);
            if (Math.abs(h) > 1e-6 * (1 + Math.abs(h)) && Math.abs(h) > ownDepth) {
              ownDepth = Math.abs(h);
              used = h < 0 ? { flip: true } : {};
            }
          }
          for (const g of (this.solid?.faces ?? []).filter((x) => x.type === "PLANE" && x.p && x.n && Math.abs(Math.abs(dot(x.n, fr.n)) - 1) < 1e-9 && x.names.some((nm) => nm[0]?.feature === f.record.id))) {
            const h = dot(sub(g.p!, fr.o), fr.n);
            if (Math.abs(h) > 1e-6 * (1 + Math.abs(h)) && Math.abs(h) > ownDepth) {
              ownDepth = Math.abs(h);
              used = h < 0 ? { flip: true } : {};
            }
          }
          if (ownDepth) best = ownDepth;
          if (best < Infinity) found = best;
          // Faces the same distance away on both sides of the profile plane: the boss can run both ways to them.
          if (found && candidates.some((face) => face.planar && Math.abs(Math.abs(dot(face.n, fr.n)) - 1) < 1e-9 && Math.abs(dot(sub(face.c, fr.o), fr.n) + (used.flip ? -1 : 1) * found) < 1e-6 * (1 + found))) both = true;
        }
        this.openCut = false;
        // A cut whose round walls end at a face or a cone of the stored solid (the countersink of a later feature): the
        // hole runs to that end. No search is needed, and the cut of the stored solid by a hole of its own walls is
        // the one boolean the kernel cannot do when the two share their surfaces.
        if (kind === "cut" && !found) {
          const reach = this.wallEnd(f, sketch);
          if (reach) {
            found = Math.abs(reach);
            used = reach > 0 ? { flip: true } : {};
          }
        }
        // A boss up to a vertex whose walls keep a stored point: the walls reach the far end of the boss at that point, and
        // the search is spared (its boolean can run away when the boss shares its walls with the stored solid).
        if (kind === "extrude" && !found && end.type === 3) {
          const reach = this.storedReach(f, sketch);
          if (reach) {
            found = Math.abs(reach);
            used = reach > 0 ? { flip: true } : {};
          }
        }
        if (!found) found = this.searchDepth(base, kind, dir);
        let open = !found && this.openCut;
        // The direction in the file can disagree with the stored solid: the other way is searched when this one finds nothing.
        if (!found && !open && kind === "cut") {
          const turned = dir.flip ? {} : { flip: true };
          this.openCut = false;
          found = this.searchDepth(base, kind, turned);
          open = !found && this.openCut;
          if (found || open) used = turned;
        }
        if (open) {
          // An end that left no cap and no depth: the cut is right through the part, in the direction that removes material.
          versions.push({ label: `${why}${what}, through the part (no cap, no depth)`, feature: { ...base, distance: 1, throughAll: true, ...used } });
          return;
        }
        if (kind === "extrude" && !(found && this.capsAgree(f, { ...base, distance: found, ...used } as ExtrudeFeature))) {
          // A boss with no depth in its record: besides the nearest flat face (when there is one), the points the stored solid keeps for
          // the faces of the feature (a vertex of each wall) can lie at its far end. The depths they give are tried and
          // the stored solid decides (see choose).
          const fr = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane);
          const hs: number[] = [];
          for (const g of this.solid?.faces ?? []) {
            if (!g.p || !g.names.some((nm) => nm.some((x) => x.feature === f.record.id))) continue;
            const h = dot(sub(g.p, fr.o), fr.n);
            if (Math.abs(h) > 1e-6 && !hs.some((q) => Math.abs(q - h) < 1e-6 * (1 + Math.abs(h)))) hs.push(h);
          }
          hs.sort((x, y) => Math.abs(y) - Math.abs(x));
          const had = versions.length;
          for (const h of hs.slice(0, 3)) versions.push({ label: `${why}${what}, ${Math.abs(h).toPrecision(6)} mm (stored point)`, feature: { ...base, distance: Math.abs(h), ...(h < 0 ? { flip: true } : {}) } });
          if (!found && versions.length > had) return;
        }
        // A boss with no depth whose only face left in the stored solid is a cone about the profile normal (the runout
        // under a screw head, tapered with no draft angle in the record): tapered as the cone, to its far end.
        const cone = !found && kind === "extrude" ? this.storedConeReach(f, sketch) : null;
        const n = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane).n;
        const half = cone ? (this.solid?.faces ?? []).find((g) => g.type === "CONE" && g.a && g.half && Math.abs(Math.abs(dot(g.a, n)) - 1) < 1e-9 && g.names.some((nm) => nm[0]?.feature === f.record.id))?.half : undefined;
        if (cone && half) {
          const taper = ((cone.narrows ? 1 : -1) * Math.abs(half) * 180) / Math.PI;
          const depth = Math.abs(cone.reach);
          versions.push({ label: `${why}${what}, ${depth.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees (end of the stored cone)`, feature: { ...base, distance: depth, taper, ...(cone.reach < 0 ? { flip: true } : {}) } });
          return;
        }
        if (!found) throw new Fail(`Mill cannot find the depth of an extrude ${what}`);
        versions.push({ label: `${why}${what}, ${found.toPrecision(6)} mm (found)`, feature: { ...base, distance: found, ...used } });
        if (both) versions.push({ label: `${why}mid-plane ${(2 * found).toPrecision(6)} mm (found)`, feature: { ...base, distance: 2 * found, symmetric: true } });
      } else throw new Fail(`Mill cannot find the depth of an extrude ${what}`);
    } else if (two && Math.abs(f.params.D2 - (f.params.D1 ?? -1)) > 1e-12) {
      // Two unequal depths: D1 along direction 1 and D2 the other way. Direction 1 runs along the normal of the
      // SolidWorks sketch (a cut against it) unless reversed; the caps of the stored solid can overrule that (see choose).
      if (end && end.type !== 0) throw new Fail("Mill gives a second depth to an extrude with a blind first direction only");
      const d2 = f.params.D2 * 1000;
      const swSign = (kind === "cut" ? -1 : 1) * (end?.reverse ? -1 : 1);
      const millN = this.frameOf((this.doc.find((g) => g.id === sketch) as SketchFeature).plane).n;
      const flip = (kind === "cut" ? -1 : 1) * Math.sign(dot(millN, this.lastSw!.n)) !== swSign;
      versions.push({ label: `${why}blind ${d1} mm and ${d2} mm the other way`, feature: { ...base, distance: d1, distance2: d2, ...(flip ? { flip: true } : {}) } });
      versions.push({ label: `${why}blind ${d1} mm and ${d2} mm the other way, reversed`, feature: { ...base, distance: d1, distance2: d2, ...(flip ? {} : { flip: true }) }, other: true });
      // A drafted boss whose second direction runs into material the part already holds (into the head, from the cone
      // that fills the runout of a thread under it): the boss is the first direction, tapered as it is made, on the side
      // of the stored cone and as far as the record or the stored cone reaches. A draft of its sides after the boss is
      // made would also take the teeth of the thread that the boss swallowed.
      const cone = kind === "extrude" && f.params.D3 ? this.storedConeReach(f, sketch) : null;
      if (cone && this.addsNothing({ ...base, distance: d2, ...(flip ? {} : { flip: true }) } as ExtrudeFeature)) {
        const taper = ((cone.narrows ? 1 : -1) * Math.abs(f.params.D3) * 180) / Math.PI;
        const depth = Math.max(d1, Math.abs(cone.reach));
        versions.push({ label: `${why}blind ${depth.toPrecision(6)} mm, tapered ${taper.toPrecision(6)} degrees (the side of the stored cone; the other way adds nothing)`, feature: { ...base, distance: depth, taper, ...(cone.reach < 0 ? { flip: true } : {}) } });
      }
    } else if (two) {
      // Equal depths both ways. The shape is the same either way round, but SolidWorks names the start cap on the side
      // its direction 1 points to, so the reversed version is the one whose caps agree when the file says reversed.
      // Both directions ending at an offset from a surface: D1 and D2 are the offsets, not the depths. The two caps of the
      // stored solid, the same distance from the profile plane on either side, give the depth.
      if (end && end.type === 5) {
        const top = this.capHeight(f, sketch), start = this.startHeight(f, sketch);
        if (top && start && Math.abs(top + start) <= 1e-6 * (1 + Math.abs(top)))
          versions.push({ label: `${why}offset from surface both ways, ${(2 * Math.abs(top)).toPrecision(6)} mm (caps)`, feature: { ...base, distance: 2 * Math.abs(top), symmetric: true } });
      }
      versions.push({ label: `${why}${d1} mm each way`, feature: { ...base, distance: 2 * d1, symmetric: true } });
      versions.push({ label: `${why}${d1} mm each way, reversed`, feature: { ...base, distance: 2 * d1, symmetric: true, flip: true }, other: true });
      // The second direction can be switched off in the record while its depth stays: one way, in either direction. Only
      // when neither two-way version puts its caps where the stored solid has them (ctc_02 Boss-Extrude7 runs both ways,
      // and a one-way version can agree with its caps too).
      if (!versions.slice(-2).some((v) => this.capsAgree(f, v.feature as ExtrudeFeature))) {
        versions.push({ label: `${why}${d1} mm one way`, feature: { ...base, distance: d1 } });
        versions.push({ label: `${why}${d1} mm one way, reversed`, feature: { ...base, distance: d1, flip: true }, other: true });
      }
    }
    else {
      // The end condition was not found. A feature with no depth of its own (the other outlines of a sketch) has the
      // end cap in the stored solid, and the side of the profile plane it lies on gives the direction; else try each.
      const h = f.params.D1 === undefined && kind === "extrude" ? this.capHeight(f, sketch) : 0;
      if (h) versions.push({ label: `${why}blind ${d1} mm (end cap)`, feature: { ...base, distance: d1, ...(h < 0 ? { flip: true } : {}) } });
      else if (d1 > 0) {
        versions.push({ label: `${why}blind ${d1} mm`, feature: { ...base, distance: d1 } });
        versions.push({ label: `${why}blind ${d1} mm, reversed`, feature: { ...base, distance: d1, flip: true } });
        versions.push({ label: `${why}mid-plane ${d1} mm`, feature: { ...base, distance: d1, symmetric: true } });
      }
      if (kind === "cut") {
        const dist = Math.max(d1, 1);
        versions.push({ label: `${why}through all`, feature: { ...base, distance: dist, throughAll: true } });
        versions.push({ label: `${why}through all, reversed`, feature: { ...base, distance: dist, throughAll: true, flip: true } });
        versions.push({ label: `${why}through all, both sides`, feature: { ...base, distance: dist, throughAll: true, symmetric: true } });
      }
    }
  }

  /**
   * The draft angle of an extrude: Mill has no taper on an extrude, so the side faces of the extrude just made are
   * drafted about the plane of its profile (the profile stays as drawn). Which way the sides lean, the stored solid
   * settles by trial.
   */
  private taperSides(f: SwFeature, id: string, sketch: string, angle: number): void {
    const plane = (this.doc.find((g) => g.id === sketch) as SketchFeature).plane;
    const N = this.frameOf(plane).n;
    const faces: FaceSig[] = [];
    for (const m of (this.last ?? this.build()).faces) {
      if (!m.name?.startsWith(`${id}.s`)) continue;
      if (m.planar && Math.abs(dot(m.n, N)) > 1 - 1e-9) continue;
      // A round side (a cylinder or cone) is told from a flat one by its surface type, or the draft cannot find it.
      faces.push({ c: m.c, n: m.n, name: m.name, ...(m.planar ? {} : { t: m.type }) });
    }
    if (!faces.length) throw new Fail("The sides of the drafted extrude were not found");
    // A neutral plane on a face of the part is a plane that the boss itself can swallow (the face lies under the boss): an
    // axis plane at the same height stands in for it.
    const neutral: PlaneRef = plane.kind === "face" ? (() => { const fr = this.frameOf(plane); return basePlaneThrough(fr.o, fr.n); })() ?? plane : plane;
    const base = { id: `${id}d`, name: `${f.record.name} draft`, type: "draft" as const, faces, neutral, angle };
    const label = `draft ${angle.toPrecision(6)} degrees on ${faces.length} side${faces.length === 1 ? "" : "s"}`;
    let versions: Version[] = [{ label, feature: base }, { label: `${label}, flipped`, feature: { ...base, flip: true } }];
    let open = false;
    // A taper of a degree or two hardly changes the volume, so the trial cannot tell the two ways apart. The planes of
    // the stored faces of the feature do: the way that puts the most side faces on them is the way the sides lean.
    const mine = (this.solid?.faces ?? []).filter((g) => g.type === "PLANE" && g.names.some((nm) => nm[0].feature === f.record.id));
    if (mine.length && !this.suppressing) {
      const hits = versions.map((v) => {
        this.doc.push(v.feature);
        const r = this.build();
        this.doc.pop();
        return r.errors[v.feature.id] ? -1 : r.faces.filter((m) => m.name?.startsWith(`${id}.s`) && mine.some((g) => onSurface(m, g))).length;
      });
      this.build();
      if (hits[0] !== hits[1]) versions = [versions[hits[0] > hits[1] ? 0 : 1]];
      // Faces that later features took over show nothing: a positive angle leans the way the stored faces of the others do,
      // until a later cut says otherwise (see turnDraft).
      else if ((f.params.D3 ?? 0) > 0) {
        versions = [versions[0]];
        open = true;
      }
    }
    // The sides of a boss that are cones (no flat face to lie on the stored solid): each way is measured by how near the
    // mesh of its cone sides lies to the stored cones of the feature.
    const cones = (this.solid?.faces ?? []).filter((g) => g.type === "CONE" && g.p && g.a && g.r !== undefined && g.half !== undefined && g.names.some((nm) => nm[0].feature === f.record.id));
    if (!mine.length && cones.length && versions.length === 2 && !this.suppressing) {
      const gaps = versions.map((v) => {
        this.doc.push(v.feature);
        try {
          const r = this.build();
          if (r.errors[v.feature.id] || !this.eng.body) return Infinity;
          const topo = topoOf(this.eng.body);
          const dev: number[] = [];
          r.faces.forEach((m, i) => {
            if (!m.name?.startsWith(`${id}.s`) || m.planar || !topo.faces[i]) return;
            const vs = topo.faces[i].mesh({ tolerance: 0.5, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
            for (let j = 0; j + 2 < vs.length; j += 3) {
              const q: V3 = [vs[j], vs[j + 1], vs[j + 2]];
              dev.push(Math.min(...cones.map((g) => {
                const rel = sub(q, g.p!);
                const h = dot(rel, g.a!);
                const rad = norm(sub(rel, scale(g.a!, h)));
                return Math.abs(rad - (g.r! + h * Math.tan(g.half!)));
              })));
            }
          });
          dev.sort((x, y) => x - y);
          return dev.length ? dev[Math.floor(dev.length / 2)] : Infinity;
        } finally {
          this.doc.pop();
        }
      });
      this.build();
      const best = Math.min(...gaps);
      // The only way that builds leans the wrong way: the cone does not lie on the stored cone.
      if (Number.isFinite(best) && best > 0.05) throw new Fail(`${f.record.name}: the drafted sides do not lie on the stored cone (${best.toPrecision(3)} mm off)`);
      if (Number.isFinite(Math.min(...gaps)) && Math.abs(gaps[0] - gaps[1]) > 1e-4) versions = [versions[gaps[0] < gaps[1] ? 0 : 1]];
    }
    this.choose(f, "draft", versions, "both");
    if (open) {
      // The body that holds the drafted sides.
      const r = this.last ?? this.build();
      const k = r.faces.findIndex((m) => m.name?.startsWith(`${id}.s`));
      const body = r.bodies ? r.bodies.find((b) => b.faces.includes(k))?.id : this.eng.bodyList[0]?.id;
      this.openDrafts.push({ id: base.id, name: f.record.name, body });
    }
  }

  /**
   * A Hole Wizard hole, from the faces it made in the stored solid: (49, feature, k, instance), where k numbers the
   * faces of the hole from the top: the countersink cone or the counterbore and its floor, then the bore, then the
   * drill point of a blind hole. Mill numbers the segments of its hole profile the same way, from 1 at k = 2. The
   * first face of a hole starts on the face the hole is drilled into. The copies that patterns and mirrors made of the
   * hole (names that wrap the name of a hole face) become more positions; copies on another face, another feature.
   */
  /**
   * A linear pattern in one direction: a Mill pattern of each feature it copies. The faces of the copies in the stored
   * solid give the features copied, the number of copies and the step from one copy to the next (each copy face against
   * the face of the source with the same name).
   */
  private linearPattern(f: SwFeature): void {
    const key = (parts: NamePart[]): string => parts.map((p) => `${p.feature}:${p.values.join(",")}`).join(">");
    const sources = new Map<string, SolidFace>();
    for (const face of this.solid?.faces ?? []) for (const nm of face.names) sources.set(key(nm), face);
    // Copy faces by source feature: [copy number, copy face, source face or undefined].
    const copies = new Map<number, [number, SolidFace, SolidFace | undefined][]>();
    for (const face of this.solid?.faces ?? [])
      for (const nm of face.names) {
        if (nm[0].feature !== f.record.id || nm.length < 2) continue;
        if (nm[0].values.slice(1).some((x) => x !== 0)) throw new Fail("A pattern in two directions is not read yet");
        const list = copies.get(nm[1].feature) ?? [];
        list.push([nm[0].values[0], face, sources.get(key(nm.slice(1)))]);
        copies.set(nm[1].feature, list);
      }
    if (!copies.size) {
      this.notes.push(`${f.record.name}: no copy left in the part, left out`);
      return;
    }
    const spacing = (f.params.D3 ?? 0) * 1000;
    let k = 0;
    // Holes last: a hole drilled into a boss that the same pattern copies finds the copy of the boss.
    const isHole = (id: number): number => (this.made.get(id)?.kind === "hole" ? 1 : 0);
    const inOrder = [...copies].sort((p, q) => isHole(p[0]) - isHole(q[0]));
    for (const [seed, list] of inOrder) {
      const m = this.made.get(seed);
      if (!m || m.kind === "fillet" || m.kind === "chamfer" || m.pattern) {
        const name = this.tree.features.find((g) => g.record.id === seed)?.record.name ?? "a feature";
        throw new Fail(`The pattern copies ${name}, which Mill cannot repeat`);
      }
      const count = Math.max(...list.map((c) => c[0])) + 1;
      const step = patternStep(list);
      const id = k ? `sw${f.record.id}_${k}` : `sw${f.record.id}`;
      const name = k ? `${f.record.name} (${k + 1})` : f.record.name;
      const base = { id, name, type: "pattern" as const, source: m.id, kind: "linear" as const, count };
      const versions: Version[] = [];
      const along = step ? AXES.findIndex((a) => Math.abs(Math.abs(dot(a, step)) - norm(step)) < 1e-6 * (1 + norm(step))) : -1;
      if (step && along >= 0) versions.push({ label: `${count} along ${"xyz"[along]}`, feature: { ...base, axis: "xyz"[along] as "x", spacing: dot(AXES[along], step) } });
      else if (step) throw new Fail("The pattern runs along a slanted direction, which is not read yet");
      else if (spacing > 0)
        for (let a = 0; a < 3; a++) for (const s of [spacing, -spacing]) versions.push({ label: `${count} along ${s < 0 ? "-" : ""}${"xyz"[a]}`, feature: { ...base, axis: "xyz"[a] as "x", spacing: s } });
      else throw new Fail("The spacing of the pattern is not read yet");
      // Faces that leave the step open along an axis (a hole: round faces on one axis) still rule out the steps that
      // move them off the copies in the stored solid.
      if (!step) {
        const fit = versions.filter((v) => stepFits(list, scale(AXES["xyz".indexOf((v.feature as { axis: string }).axis)], (v.feature as { spacing: number }).spacing)));
        if (fit.length && fit.length < versions.length) versions.splice(0, versions.length, ...fit);
      }
      // The plain cuts of a part that shares many surfaces with the stored solid can hand back garbage that hides a hole
      // of a few cubic millimeters: measure the copies of a hole with the cuts that stand off by a hair.
      this.robustFirst = m.kind === "hole";
      try {
        this.choose(f, "lpattern", versions, m.kind === "extrude" || m.kind === "revolve");
      } finally {
        this.robustFirst = false;
      }
      k++;
    }
    this.made.set(f.record.id, { id: `sw${f.record.id}`, kind: "lpattern", pattern: true });
  }

  /**
   * A circular pattern: a Mill pattern of each feature it copies. The faces of the copies in the stored solid give the
   * features copied and, with the angle of one step, the axis of the turn (see turn.ts); the record gives the number of
   * instances and the angles. An axis through the origin along x, y or z is the axis of the Mill pattern; any other axis
   * along one of them becomes a Mill axis of two planes. Instances left out of the pattern are not read: the part would
   * miss them, and the volume check at the end stops the import.
   */
  private circularPattern(f: SwFeature): void {
    const key = (parts: NamePart[]): string => parts.map((p) => `${p.feature}:${p.values.join(",")}`).join(">");
    const sources = new Map<string, SolidFace>();
    for (const face of this.solid?.faces ?? []) for (const nm of face.names) sources.set(key(nm), face);
    // What the pattern copies: a feature, or one feature of a mirror that it copies (the face of a copy of a mirror is
    // named for the pattern, the mirror and the feature mirrored; the Mill mirror of that feature is what repeats).
    type Seed = { feature: number; mirrored?: number; list: [number, SolidFace, SolidFace | undefined][] };
    const copies = new Map<string, Seed>();
    for (const face of this.solid?.faces ?? [])
      for (const nm of face.names) {
        if (nm[0].feature !== f.record.id || nm.length < 2) continue;
        if (nm[0].values.slice(1).some((x) => x !== 0)) throw new Fail("A pattern in two directions is not read yet");
        const inner = nm[nm.length - 1].feature;
        const mirrored = nm.length >= 3 && this.made.get(nm[1].feature)?.copies?.has(inner) ? inner : undefined;
        const id = `${nm[1].feature}/${mirrored ?? ""}`;
        const seed = copies.get(id) ?? { feature: nm[1].feature, mirrored, list: [] };
        seed.list.push([nm[0].values[0], face, sources.get(key(nm.slice(1)))]);
        copies.set(id, seed);
      }
    if (!copies.size) {
      this.notes.push(`${f.record.name}: no copy left in the part, left out`);
      return;
    }
    const seen = Math.max(...[...copies.values()].flatMap((c) => c.list.map((x) => x[0]))) + 1;
    const { count: stored, angles } = circularParams(f.params);
    // A stored integer below the last copy in the part is some other integer of the record (the instances of a second
    // direction, say); the last copy survives in the parts seen, so its number gives the count then.
    const count = stored !== undefined && stored >= seen ? stored : seen;
    if (count < 2) throw new Fail("The pattern has one instance");
    const pairs: FacePair[] = [];
    for (const c of copies.values()) for (const [k, copy, source] of c.list) if (source && k >= 1) pairs.push({ k, copy, source });
    if (!pairs.length) throw new Fail("No copy face of the pattern has a source face that turns into it");
    const turns = turnsOfPairs(pairs, stepAngles(angles, count));
    if (!turns.length) throw new Fail("No turn about an axis along x, y or z maps the faces of the pattern onto the copies (the axis may be slanted, or the faces do not fix the position of the axis)");
    // One axis feature for every turn that needs one; the ones not used are taken out again.
    const made = turns.map((turn) => ({ turn }));
    const axisIds: string[] = [];
    const entries = made.map((m) => {
      const t = m.turn;
      const planes = axisPlanes(t);
      if (!planes) return { ...m, sign: 1, axis: "xyz"[t.axis] as "x" | "y" | "z", datum: undefined as string | undefined };
      const id = `sw${f.record.id}_axis${axisIds.length ? axisIds.length + 1 : ""}`;
      this.doc.push({ id, name: `${f.record.name} axis`, type: "axis", on: { kind: "planes", a: planes.a, b: planes.b } });
      axisIds.push(id);
      const err = this.build().errors[id];
      if (err) throw new Fail(err);
      const line = this.last?.axes[id];
      if (!line) throw new Fail("The axis of the pattern could not be built");
      return { ...m, sign: dot(line.d, AXES[t.axis]) >= 0 ? 1 : -1, axis: "xyz"[t.axis] as "x" | "y" | "z", datum: id };
    });
    let k = 0;
    // Holes last: a hole drilled into a boss that the same pattern copies finds the copy of the boss.
    const isHole = (c: Seed): number => (this.made.get(c.mirrored ?? c.feature)?.kind === "hole" ? 1 : 0);
    const inOrder = [...copies.values()].sort((p, q) => isHole(p) - isHole(q));
    for (const seed of inOrder) {
      const m = this.made.get(seed.mirrored ?? seed.feature);
      const source = seed.mirrored !== undefined ? this.made.get(seed.feature)?.copies?.get(seed.mirrored) : m?.id;
      // A chamfer or a fillet is no feature Mill's pattern can repeat: one feature holds the edges of every copy.
      if (m && !m.pattern && seed.mirrored === undefined && (m.kind === "chamfer" || m.kind === "fillet")) {
        this.patternBlend(f, m.id, entries, count, k);
        k++;
        continue;
      }
      if (!m || !source || m.kind === "fillet" || m.kind === "chamfer" || m.pattern) {
        const name = this.tree.features.find((g) => g.record.id === (seed.mirrored ?? seed.feature))?.record.name ?? "a feature";
        throw new Fail(`The pattern copies ${name}, which Mill cannot repeat`);
      }
      const id = k ? `sw${f.record.id}_${k}` : `sw${f.record.id}`;
      const name = k ? `${f.record.name} (${k + 1})` : f.record.name;
      const versions: Version[] = entries.map((e) => {
        const deg = e.sign * millSpacing(e.turn.theta, count);
        const where = e.datum ? "about a reference axis" : `about ${e.axis}`;
        return { label: `${count} ${where}, ${Math.abs(deg).toPrecision(6)} deg${deg < 0 ? " backwards" : ""}`, feature: { id, name, type: "pattern", source, kind: "circular", axis: e.axis, ...(e.datum ? { datum: e.datum } : {}), count, spacing: deg } };
      });
      this.robustFirst = m.kind === "hole";
      try {
        this.choose(f, "cpattern", versions, m.kind === "extrude" || m.kind === "revolve");
      } finally {
        this.robustFirst = false;
      }
      k++;
    }
    // The axes that no pattern uses go.
    const used = new Set(this.doc.map((g) => (g as { datum?: string }).datum));
    for (const a of axisIds) {
      const at = this.doc.findIndex((g) => g.id === a);
      if (!used.has(a) && at >= 0) this.doc.splice(at, 1);
    }
    if (axisIds.some((a) => !used.has(a))) this.build();
    this.made.set(f.record.id, { id: `sw${f.record.id}`, kind: "cpattern", pattern: true });
  }

  /**
   * A circular pattern of a chamfer or a fillet, as one chamfer or fillet of the same size that holds the edges of every
   * copy: each edge of the seed turned about the axis of the pattern by the step, once for every copy. Mill finds the
   * edge of the part as rebuilt by its position and the faces it joins; the copy faces that Mill's own pattern would
   * name are not made, so no later feature can refer to them. Every turn that the faces of the copies allow is tried.
   */
  private patternBlend(f: SwFeature, seedId: string, entries: { turn: Turn; axis: "x" | "y" | "z" }[], count: number, k: number): void {
    const seed = this.doc.find((g) => g.id === seedId) as (Feature & { type: "chamfer" | "fillet"; edges: EdgeSig[] }) | undefined;
    if (!seed || (seed.type !== "chamfer" && seed.type !== "fillet") || !seed.edges?.length) throw new Fail("The blend that the pattern copies is not in the part");
    const id = k ? `sw${f.record.id}_${k}` : `sw${f.record.id}`;
    const name = k ? `${f.record.name} (${k + 1})` : f.record.name;
    const turnBy = (v: V3, t: Turn, a: number, point: boolean): V3 => {
      const d = AXES[t.axis];
      const w = point ? sub(v, t.q) : v;
      const c = Math.cos(a), sn = Math.sin(a);
      const r = add(add(scale(w, c), scale(cross(d, w), sn)), scale(d, dot(d, w) * (1 - c)));
      return point ? add(r, t.q) : r;
    };
    const versions: Version[] = entries.map((e) => {
      // The seed's own edges are blended already; the copies' edges are not. No edge is told by its name: the copies share them.
      const edges: EdgeSig[] = [];
      for (let c = 1; c < count; c++)
        for (const g of seed.edges) {
          const a = c * e.turn.theta;
          edges.push({ ...g, name: undefined, m: turnBy(g.m, e.turn, a, true), d: turnBy(g.d, e.turn, a, false), adj: g.adj?.map((q) => (q.n ? { ...q, n: turnBy(q.n, e.turn, a, false) } : q)) } as EdgeSig);
        }
      const feature = { ...seed, id, name, edges } as Feature;
      return { label: `${seed.type} of the ${count - 1} copies of ${count} about ${e.axis}, ${((e.turn.theta * 180) / Math.PI).toPrecision(6)} deg a step`, feature };
    });
    this.choose(f, "cpattern", versions, false);
  }

  /**
   * A mirror of features: a Mill mirror of the tool of each extrude, cut or revolve that it copies, across the plane
   * of the mirror. The faces of the copies in the stored solid name the features copied. The copies of a hole are
   * more positions of the hole, already read with it.
   */
  private mirror(f: SwFeature): void {
    // What the mirror copies: the features whose faces it names, and the mirrors it copies (a face of a mirror of a
    // mirror is named for the first mirror, which holds the feature). The source is the Mill feature that made the copy.
    const seeds = new Map<number, string>();
    for (const face of this.solid?.faces ?? [])
      for (const nm of face.names) {
        if (nm[0].feature !== f.record.id || nm.length < 2) continue;
        const seed = nm[nm.length - 1].feature;
        const via = nm.length >= 3 ? this.made.get(nm[1].feature)?.copies?.get(seed) : undefined;
        if (via) seeds.set(seed * 1e6 + nm[1].feature, via);
        else if (nm.length === 2 || !this.made.get(nm[1].feature)?.mirror) seeds.set(seed, this.made.get(seed)?.id ?? "");
      }
    // A record that names no plane (the reference is not read): each base plane is a version for the first copy, and the
    // stored solid decides; the rest follow the plane it chose.
    const about = f.refs.length ? this.mirrorPlane(f) : null;
    let planes: ("XY" | "XZ" | "YZ")[] = about ? [about.plane] : ["YZ", "XZ", "XY"];
    let plane = planes[0];
    let k = 0;
    const copies = new Map<number, string>();
    // In the order the features were made: a cut copies after the boss it cuts.
    const order = (key: number): number => this.index.get(key >= 1e6 ? Math.floor(key / 1e6) : key) ?? 0;
    for (const [key, source] of [...seeds].sort((a, b) => order(a[0]) - order(b[0]))) {
      const seed = key >= 1e6 ? Math.floor(key / 1e6) : key;
      const m = this.made.get(seed);
      if (m?.kind === "hole") continue;
      if (!m || !/^(extrude|cut|revolve|revcut)$/.test(m.kind) || m.pattern) {
        const name = this.tree.features.find((g) => g.record.id === seed)?.record.name ?? "a feature";
        throw new Fail(`The mirror copies ${name}, which Mill cannot mirror`);
      }
      const id = k ? `sw${f.record.id}_${k}` : `sw${f.record.id}`;
      const name = k ? `${f.record.name} (${k + 1})` : f.record.name;
      this.choose(f, "mirror", planes.map((pl) => ({ label: `${name} about ${pl}`, feature: { id, name, type: "mirror", plane: pl, source, ...(about?.datum ? { datum: about.datum } : {}) } as Feature })), "both");
      const made = this.doc.find((g) => g.id === id) as { plane?: "XY" | "XZ" | "YZ" } | undefined;
      if (made?.plane) plane = made.plane;
      planes = [plane];
      if (!copies.has(seed)) copies.set(seed, id);
      k++;
    }
    if (!k) this.notes.push(`${f.record.name}: no feature of the part is copied, left out`);
    this.made.set(f.record.id, { id: `sw${f.record.id}`, kind: "other", mirror: true, copies });
    if (k) this.mirrorDrafts(f, plane, new Set(seeds.values()));
  }

  /**
   * The drafts that tilt faces of the features a mirror copies, made again on the copies: SolidWorks copies the faces
   * as tilted (ctc_02 Mirror1 copies Boss-Extrude7, whose caps Draft2 and Draft3 tilt), while a Mill mirror copies the
   * feature as made. Each draft takes the mirror images of its faces and of its neutral plane.
   */
  private mirrorDrafts(f: SwFeature, plane: "XY" | "XZ" | "YZ", sources: Set<string>): void {
    const ax = plane === "YZ" ? 0 : plane === "XZ" ? 1 : 2;
    const flipped = (v: V3): V3 => v.map((x, i) => (i === ax ? -x : x)) as V3;
    const sig = (q: FaceSig): FaceSig => ({ ...q, c: flipped(q.c), n: flipped(q.n), ...(q.name ? { name: `${q.name}~m` } : {}) });
    const ours = (q: FaceSig): boolean => !!q.name && [...sources].some((id) => q.name!.startsWith(`${id}.`));
    for (const g of [...this.doc]) {
      if (g.type !== "draft" || g.suppressed || !g.faces.length || !g.faces.every(ours)) continue;
      let neutral: PlaneRef;
      let flip = !!g.flip;
      if (g.neutral.kind === "face") neutral = { kind: "face", sig: sig(g.neutral.sig) };
      else if (g.neutral.kind === "base") {
        // A base plane across the mirror lies at the opposite offset, and its normal (the pull) turns over.
        const across = Math.abs(this.frameOf(g.neutral).n[ax]) > 0.5;
        neutral = { ...g.neutral, ...(across && g.neutral.offset ? { offset: -g.neutral.offset } : {}) };
        if (across) flip = !flip;
      } else continue;
      const id = `${g.id}_m${f.record.id}`;
      const name = `${g.name} (${f.record.name})`;
      this.doc.push({ ...g, id, name, faces: g.faces.map(sig), neutral, ...(flip ? { flip: true } : { flip: undefined }) });
      const err = this.build().errors[id];
      if (err) {
        this.doc.pop();
        this.build();
        this.notes.push(`${f.record.name}: ${g.name} is not made again on the copy (${err})`);
      } else this.notes.push(`${f.record.name}: ${g.name} made again on the copy`);
      this.base = null;
    }
  }

  /**
   * The base plane of a mirror, and for a plane that is parallel to it but not through the origin the reference plane
   * (`datum`) that the mirror is made about, added to the document once.
   */
  private mirrorPlane(f: SwFeature): { plane: "XY" | "XZ" | "YZ"; datum?: string } {
    // Front Plane has the model axes and stores no frame.
    const frames = f.refs.map((r) => this.tree.planes.get(r)).map((p) => p?.frame ?? (p?.front ? { ...MODEL, o: [0, 0, 0] as V3 } : null));
    const frame = frames.find((x) => x);
    if (!frame) throw new Fail("The plane of the mirror is not read yet");
    const base = basePlaneOf(frame);
    if (!base || base.kind !== "base") throw new Fail("A mirror in a plane that is not square to an axis is not read yet");
    const offset = base.offset ?? 0;
    if (Math.abs(offset) <= 1e-6) return { plane: base.name };
    const id = `sw${f.record.id}p`;
    if (!this.doc.some((g) => g.id === id)) {
      this.doc.push({ id, name: `${f.record.name} plane`, type: "plane", from: { kind: "base", name: base.name }, angle: 0, offset });
      this.datums[id] = this.frameOf({ kind: "base", name: base.name, offset });
      this.notes.push(`${f.record.name}: the ${base.name} plane moved ${offset.toPrecision(6)} mm`);
    }
    return { plane: base.name, datum: id };
  }

  /**
   * A mirror of bodies: each copy is a body of its own, the mirror image of the body version that the record pairs it
   * with. The faces of a copy are named as for a mirror of features (the face of the source with ~m).
   */
  private bodyMirror(f: SwFeature): void {
    const L = f.bodies!;
    // A record that names no plane (the reference is not read): each base plane is a version, and the stored solid decides.
    const about = f.refs.length ? this.mirrorPlane(f) : null;
    const planes: ("XY" | "XZ" | "YZ")[] = about ? [about.plane] : ["YZ", "XZ", "XY"];
    const bodies = L.tags.map((t) => {
      const of = L.pairs!.find(([copy]) => copy === t)?.[1];
      return of === undefined ? undefined : this.swTag.get(of);
    });
    if (!bodies.every((b): b is string => !!b)) throw new Fail("The bodies that the mirror copies are not known");
    const id = `sw${f.record.id}`;
    const versions: Version[] = planes.map((plane) => ({ label: `${bodies.length === 1 ? "a body" : `${bodies.length} bodies`} about ${plane}`, feature: { id, name: f.record.name, type: "mirror", plane, bodies, ...(about?.datum ? { datum: about.datum } : {}) } as Feature }));
    this.choose(f, "mirror", versions, "both");
    this.made.set(f.record.id, { id, kind: "other", mirror: true, copies: new Map() });
  }

  /**
   * Combine bodies: the first body listed with the others added. The record's choice of operation (add, subtract or
   * common) is not read yet, and trying each against the stored solid is no way to tell: a subtraction or a common part
   * far from the stored solid shares many faces with it, and the boolean of the two can run away in time and memory.
   * The final volume check catches a combine that was not an add.
   */
  private combine(f: SwFeature): void {
    const L = f.bodies!;
    const ids = [...new Set(L.in.map((v) => this.swBody.get(v)))];
    if (!ids.every((x): x is string => !!x)) throw new Fail("The bodies of the combine are not known");
    const now = this.eng.bodyList.map((b) => b.id);
    const live = ids.filter((x) => now.includes(x));
    if (live.length < 2) {
      this.notes.push(`${f.record.name}: the bodies are one already, left out`);
      return;
    }
    const [target, ...tools] = live;
    const feature = { id: `sw${f.record.id}`, name: f.record.name, type: "combine", op: "add", target, tools } as Feature;
    this.choose(f, "other", [{ label: `${live.length} bodies added`, feature }], "both");
  }

  /**
   * Split Body: a body cut in two by a face of the part (the first name of the single-face reference in the record; its
   * surface is extended past its edges). The record lists the versions the split works on and the two it makes. The
   * piece on the side the face's normal points to is the first version, and keeps the body's id; the other is named
   * for the split. Later features name a version through the maps of the versions (swBody) and the cut faces
   * through Split values 0 and 1 (see millName).
   */
  private splitBody(f: SwFeature): void {
    const L = f.bodies!;
    const ids = [...new Set(L.in.map((v) => this.swBody.get(v)))];
    const now = this.eng.bodyList.map((b) => b.id);
    const body = ids.length === 1 && ids[0] && now.includes(ids[0]) ? ids[0] : ids.length === 0 && now.length === 1 ? now[0] : undefined;
    if (!body) throw new Fail("The body that the split works on is not known");
    // The tool: the first name after the reference to a single face.
    const s = Buffer.from(this.stream).toString("latin1");
    const at = s.indexOf("moSingleFaceRef_w", f.span[0]);
    const group = at >= 0 && at < f.span[1] ? f.faceGroups?.find((g) => g.at > at) : undefined;
    const name = group?.names[0];
    if (!name) {
      const plane = this.splitPlane(f);
      if (!plane) throw new Fail("The face that the split goes through is not read yet");
      const id = `sw${f.record.id}`;
      const feature = { id, name: f.record.name, type: "splitbody", body, at: plane } as Feature;
      this.choose(f, "other", [{ label: `${body} split by a plane`, feature }], "both");
      this.made.set(f.record.id, { id, kind: "other", split: true });
      this.splitPieces.set(f.record.id, [body, id, `${id}:2`]);
      return;
    }
    const m = this.solidFaces(name).map((g) => this.findFace(name, null, g)).find((x): x is FaceMeta => !!x) ?? this.findFace(name, null);
    if (!m) throw new Fail("The face that the split goes through was not found");
    const id = `sw${f.record.id}`;
    const sig: FaceSig = { c: m.c, n: m.n, ...(m.name ? { name: m.name } : {}), ...(m.planar ? {} : { t: m.type }) };
    const feature = { id, name: f.record.name, type: "splitbody", body, at: { kind: "face", sig } } as Feature;
    this.choose(f, "other", [{ label: `${body} split by a face`, feature }], "both");
    this.made.set(f.record.id, { id, kind: "other", split: true });
    this.splitPieces.set(f.record.id, [body, id, `${id}:2`]);
  }

  /**
   * A split by a reference plane (the record holds a plane reference, no face): the stored solid keeps the face the cut
   * made, and its plane is the tool. The piece on the side the tool's normal points to is the first version; a face of
   * the second piece (cut value 1) has its outward normal along the tool's normal. Only a plane square to an axis, with
   * a normal along the base plane's own, is read; the version order would be wrong otherwise.
   */
  private splitPlane(f: SwFeature): PlaneRef | null {
    const bases = [["XY", [0, 0, 1]], ["XZ", [0, -1, 0]], ["YZ", [1, 0, 0]]] as const;
    for (const g of this.solid?.faces ?? []) {
      if (g.type !== "PLANE" || !g.p || !g.n) continue;
      const nm = g.names.find((x) => x.some((p) => p.feature === f.record.id));
      const mine = nm?.find((p) => p.feature === f.record.id);
      if (!mine) continue;
      const second = mine.values[1] === 1;
      const n = second ? g.n : scale(g.n, -1);
      for (const [name, bn] of bases) {
        if (dot(n, bn as unknown as V3) < 1 - 1e-9) continue;
        return { kind: "base", name, offset: dot(g.p, bn as unknown as V3) };
      }
    }
    // No face of the split is left in the stored solid (a thread cut across it): the plane the record names is the
    // tool, taken with the normal of its base plane. The pieces come in the order of that normal whichever way the plane
    // itself faces: a screw split under its head by a plane that faces down has the head as its first piece, and the
    // cut of the thread works on the second, the shank.
    for (const r of f.refs) {
      const pl = this.tree.planes.get(r);
      const fr = pl?.frame ?? (pl?.front ? { ...MODEL, o: [0, 0, 0] as V3 } : null);
      if (!pl || !fr) continue;
      for (const [name, bn] of bases)
        if (Math.abs(Math.abs(dot(fr.n, bn as unknown as V3)) - 1) <= 1e-9) return { kind: "base", name, offset: dot(fr.o, bn as unknown as V3) };
    }
    return null;
  }

  /**
   * The offsets of the start of a blind extrude or cut from the plane of its sketch, when the record holds no D19 and
   * the stored solid shows the offset: the flat caps the feature made square to the sketch plane, none of them on the
   * plane or at the depth from it. A cap at height h is the far end of an extrude that starts at h + depth or h - depth;
   * a cap at the start is the far end of the same extrude run the other way, which the versions also try. A cap closer
   * to the plane than the depth is the far end of an extrude that starts on the other side of the plane, at depth - h.
   */
  private offsetsFromCaps(f: SwFeature): number[] {
    const sw = this.lastSw;
    const depth = (f.params.D1 ?? 0) * 1000;
    if (!sw || !(depth > 0) || !this.solid || (f.end && f.end.type !== 0)) return [];
    const hs: number[] = [];
    for (const g of this.solid.faces) {
      if (g.type !== "PLANE" || !g.p || !g.n || !g.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
      if (Math.abs(Math.abs(dot(g.n, sw.n)) - 1) > 1e-9) continue;
      hs.push(Math.abs(dot(sub(g.p, sw.o), sw.n)));
    }
    if (!hs.length) return [];
    const tol = 1e-6 * (1 + depth);
    if (hs.some((h) => h < tol || Math.abs(h - depth) < tol)) return [];
    const out: number[] = [];
    for (const h of hs) for (const v of [h + depth, Math.abs(h - depth)]) if (v > tol && !out.some((o) => Math.abs(o - v) < tol)) out.push(v);
    return out.slice(0, 4);
  }

  /** Body-Delete/Keep: the bodies the record lists are removed (read as a delete; Mill's keep is not written by the reader). */
  private deleteBodies(f: SwFeature): void {
    const L = f.bodies!;
    const ids = [...new Set(L.in.map((v) => this.swBody.get(v)))];
    if (!ids.every((x): x is string => !!x)) throw new Fail("The bodies of the delete are not known");
    const now = this.eng.bodyList.map((b) => b.id);
    const live = ids.filter((x) => now.includes(x));
    if (!live.length || live.length >= now.length) {
      this.notes.push(`${f.record.name}: no body left to remove, left out`);
      return;
    }
    const feature = { id: `sw${f.record.id}`, name: f.record.name, type: "deletebodies", bodies: live, keep: false } as Feature;
    this.choose(f, "other", [{ label: `${live.length} bodies deleted`, feature }], "both");
  }

  /**
   * A rib: the open profile is a wall of a given thickness (about the profile plane, on one side or the other) that
   * runs from the profile in a direction in the plane of the profile until it meets the part. Mill reads it as an
   * extrude (add) of the region that the profile sweeps along that direction, deeper than the part is thick; the part
   * hides the excess. The thickness and the side come from the stored faces parallel to the profile plane; the
   * direction (it must carry the faces of the profile away from their outward normals) and the depth by trial.
   */
  private rib(f: SwFeature): void {
    const thick = (f.params.D1 ?? 0) * 1000;
    if (!(thick > 0)) throw new Fail("The thickness of the rib is not read yet");
    const sk = this.sketchOf(f);
    const first = this.sketch(sk, f.record.id, undefined, "", { dir: [1, 0, 0], depth: 1 });
    const sw = this.lastSw!;
    const skf = this.doc.find((g) => g.id === first.id) as SketchFeature;
    const fr = this.frameOf(skf.plane);
    const swept = this.swept(f.record.id);
    // The extent of the wall across the profile plane, from the stored faces parallel to it.
    const hs: number[] = [];
    const freeNormals: V3[] = [];
    for (const face of this.solid?.faces ?? []) {
      if (face.type !== "PLANE" || !face.p || !face.n) continue;
      if (!face.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
      if (Math.abs(Math.abs(dot(face.n, fr.n)) - 1) < 1e-9) hs.push(dot(sub(face.p, fr.o), fr.n));
      else if (Math.abs(dot(face.n, fr.n)) < 1e-9) freeNormals.push(face.n);
    }
    if (!hs.length) throw new Fail("The faces of the rib were not found in the stored solid");
    const h0 = Math.min(...hs), h1 = Math.max(...hs);
    if (Math.abs(h1 - h0 - thick) > 1e-6 * (1 + thick)) throw new Fail("The thickness of the rib does not match the stored solid");
    const symmetric = Math.abs(h0 + h1) < 1e-6 * (1 + thick);
    if (!symmetric && Math.min(Math.abs(h0), Math.abs(h1)) > 1e-6 * (1 + thick)) throw new Fail("A rib that starts off the profile plane is not read yet");
    // Directions in the plane: along its axes and along the normals of the lines of the profile.
    const world = (a: number, b: number): V3 => add(scale(sw.x, a), scale(sw.y, b));
    const dirs: V3[] = [world(1, 0), world(0, 1)];
    for (const g of sk.segments) {
      if (g.kind !== "line" || !sk.points[g.a] || !sk.points[g.b]) continue;
      const dx = sk.points[g.b]![0] - sk.points[g.a]![0], dy = sk.points[g.b]![1] - sk.points[g.a]![1];
      const L = Math.hypot(dx, dy);
      if (L > 0) dirs.push(world(-dy / L, dx / L));
    }
    let cands: V3[] = [];
    for (const d of dirs) for (const u of [d, scale(d, -1)]) if (!cands.some((c) => norm(sub(c, u)) < 1e-9)) cands.push(u);
    // The stored normals of the faces of the profile point into the wall, so the direction runs along them.
    const behind = cands.filter((d) => freeNormals.every((n) => dot(d, n) > -1e-9) && freeNormals.some((n) => dot(d, n) > 1e-9));
    if (behind.length) cands = behind;
    const body = this.eng.body;
    if (!body) throw new Fail("A rib needs a part to grow from");
    const [lo, hi] = body.boundingBox.bounds as [V3, V3];
    const diag = norm(sub(hi, lo));
    const base = { id: `sw${f.record.id}`, name: f.record.name, type: "extrude" as const, sketch: first.id, op: "add" as const, distance: thick, ...(symmetric ? { symmetric: true } : h1 <= 1e-6 * (1 + thick) ? { flip: true } : {}) };
    const tol = 1e-6 * this.vt + 1e-6;
    // SolidWorks grows a rib until it meets the part: an add up to next, when the direction runs along an axis.
    if (this.ribToNext(f, sk, sw, fr, swept, skf, base, cands, [h0, h1], symmetric, first.sides)) return;
    let best: { dir: V3; depth: number; wrong: number; right: number; out?: number; miss?: number } | null = null;
    for (const dir of cands) {
      for (let k = 0; k < 14; k++) {
        const depth = diag * Math.pow(2, (k - 13) / 2);
        skf.profiles = profilesOf(sk, sw, fr, swept, undefined, { dir, depth }).profiles;
        const t = this.trial({ label: "rib", feature: base }, true);
        if (!t || t.wrong > tol) {
          // The wall can end between two depths of the grid: the deepest depth that still adds nothing wrong, by bisection.
          if (t && best && best.dir === dir && Math.abs(best.depth * Math.SQRT2 - depth) < 1e-9 * depth) {
            let a: number = best.depth, b: number = depth;
            for (let q = 0; q < 8; q++) {
              const mid: number = (a + b) / 2;
              skf.profiles = profilesOf(sk, sw, fr, swept, undefined, { dir, depth: mid }).profiles;
              const u = this.trial({ label: "rib", feature: base }, true);
              if (u && u.wrong <= tol) {
                a = mid;
                if (u.right > best.right) best = { dir, depth: mid, wrong: u.wrong, right: u.right, out: u.outside, miss: u.missing };
              } else b = mid;
            }
          }
          break;
        }
        if (!best || t.right > best.right + tol) best = { dir, depth, wrong: t.wrong, right: t.right, out: t.outside, miss: t.missing };
      }
    }
    if (!best || best.right <= tol) throw new Fail("No direction of the rib matches the stored solid");
    skf.profiles = profilesOf(sk, sw, fr, swept, undefined, { dir: best.dir, depth: best.depth }).profiles;
    this.made.set(f.record.id, { id: base.id, kind: "extrude", sides: first.sides });
    this.doc.push(base);
    this.build();
    this.base = { outside: best.out, missing: best.miss };
    this.notes.push(`${f.record.name}: rib ${thick} mm thick${symmetric ? " about the profile" : ""}, swept ${best.depth.toPrecision(4)} mm`);
  }

  /**
   * A rib as an add up to next. The prism of the profile, seen along the direction of growth, is a rectangle (the
   * length of the open profile by the thickness) on a plane across that direction, at the point of the profile that lies
   * farthest back; the add grows from there until it meets the part. A profile that is not across the direction leaves
   * material in front of it (the region between the profile and that plane), which a cut takes away: the cut of the
   * region the profile sweeps backward. Each direction along an axis is tried and checked against the stored solid.
   * False when none matches, with the document as it was.
   */
  private ribToNext(f: SwFeature, sk: SwSketch, sw: SwFrame, fr: Frame, swept: Set<number>, skf: SketchFeature, base: ExtrudeFeature, cands: V3[], [h0, h1]: [number, number], symmetric: boolean, sides: Map<number, string>): boolean {
    const tol = 1e-6 * this.vt + 1e-6;
    const world = (p: V2): V3 => add(sw.o, add(scale(sw.x, p[0]), scale(sw.y, p[1])));
    const ends: V3[] = [];
    for (const g of sk.segments) {
      if (g.kind !== "line" || g.construction || !sk.points[g.a] || !sk.points[g.b]) continue;
      ends.push(world(sk.points[g.a]!), world(sk.points[g.b]!));
    }
    if (!ends.length || !this.eng.body) return false;
    // The ends of the lines that do not run along `dir`.
    const across = (dir: V3): V3[] => ends.filter((_, i) => norm(cross(sub(ends[i | 1], ends[i & ~1]), dir)) > 1e-9);
    const axes: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    this.base ??= {};
    const out0 = (this.base.outside ??= this.cutVolume(this.eng.body, this.target));
    const miss0 = (this.base.missing ??= this.cutVolume(this.target, this.eng.body));
    const qid = `sw${sk.id}q${f.record.id}`;
    const growth = (dir: V3, plane: PlaneRef, profiles: Profile[]): { sketch: SketchFeature; grow: ExtrudeFeature } => ({
      sketch: { id: qid + "s", name: `${f.record.name} Profile`, type: "sketch", plane, profiles },
      grow: { id: qid, name: f.record.name, type: "extrude", sketch: qid + "s", distance: h1 - h0, op: "add", upToNext: true, ...(dot(this.frameOf(plane).n, dir) < 0 ? { flip: true } : {}) },
    });
    let best: { dir: V3; right: number; wrong: number; outside?: number; missing?: number } | null = null;
    const errs: string[] = [];
    const mark = this.doc.length;
    // The cut of the region in front of the profile: the extrusion of the add, against it.
    const trim: ExtrudeFeature = { ...base, id: qid + "t", name: `${f.record.name} trim`, op: "cut", ...(symmetric ? {} : base.flip ? { flip: undefined } : { flip: true }) };
    for (const dir of cands) {
      if (!axes.some((a) => Math.abs(Math.abs(dot(a, dir)) - 1) < 1e-9) || Math.abs(dot(dir, fr.n)) > 1e-9) continue;
      const e = unit(cross(fr.n, dir));
      const back = Math.min(...ends.map((p) => dot(p, dir)));
      const gap = across(dir).some((p) => dot(p, dir) - back > 1e-9);
      const lo = Math.min(...ends.map((p) => dot(p, e))), hi = Math.max(...ends.map((p) => dot(p, e)));
      const o = add(fr.o, scale(dir, back - dot(fr.o, dir)));
      const plane = basePlaneOf({ o, x: e, y: fr.n, n: dir });
      if (!plane) continue;
      const q = this.frameOf(plane);
      const corner = (a: number, b: number): V2 => toLocal(q, add(o, add(scale(fr.n, a), scale(e, b - dot(o, e)))));
      let pts: V2[] = [corner(h0, lo), corner(h1, lo), corner(h1, hi), corner(h0, hi)];
      const area = pts.reduce((t, p, i) => t + p[0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * p[1], 0);
      if (area < 0) pts = pts.reverse();
      const { sketch, grow } = growth(dir, plane, [{ type: "poly", pts } as Profile]);
      try {
        this.doc.push(sketch);
        if (gap) {
          // The add alone must build; then, with the trim, the part is measured against the stored solid.
          this.doc.push(grow);
          skf.profiles = profilesOf(sk, sw, fr, swept, undefined, { dir: scale(dir, -1), depth: 0, align: true }).profiles;
          const built = this.build().errors[grow.id];
          if (built) {
            errs.push(built);
            continue;
          }
        }
        this.base = { outside: 0, missing: 0 };
        const t = this.trial({ label: "rib", feature: gap ? trim : grow }, "both", errs);
        if (!t) continue;
        const wrong = t.outside! - out0;
        const right = miss0 - t.missing!;
        if (!best || wrong < best.wrong - tol || (Math.abs(wrong - best.wrong) <= tol && right > best.right + tol)) best = { dir, right, wrong, outside: t.outside, missing: t.missing };
      } finally {
        this.doc.length = mark;
        this.build();
        this.base = { outside: out0, missing: miss0 };
      }
    }
    if (!best || best.wrong > tol || best.right <= tol) {
      this.notes.push(`${f.record.name}: no direction of the rib along an axis fits the stored solid${best ? ` (${best.wrong.toPrecision(3)} mm3 outside)` : errs.length ? ` (${errs[0]})` : ""}`);
      return false;
    }
    // Rebuild the best direction for good.
    const dir = best.dir;
    const e = unit(cross(fr.n, dir));
    const back = Math.min(...ends.map((p) => dot(p, dir)));
    const gap = across(dir).some((p) => dot(p, dir) - back > 1e-9);
    const lo = Math.min(...ends.map((p) => dot(p, e))), hi = Math.max(...ends.map((p) => dot(p, e)));
    const o = add(fr.o, scale(dir, back - dot(fr.o, dir)));
    const plane = basePlaneOf({ o, x: e, y: fr.n, n: dir })!;
    const q = this.frameOf(plane);
    const corner = (a: number, b: number): V2 => toLocal(q, add(o, add(scale(fr.n, a), scale(e, b - dot(o, e)))));
    let pts: V2[] = [corner(h0, lo), corner(h1, lo), corner(h1, hi), corner(h0, hi)];
    if (pts.reduce((t, p, i) => t + p[0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * p[1], 0) < 0) pts = pts.reverse();
    const { sketch, grow } = growth(dir, plane, [{ type: "poly", pts } as Profile]);
    this.doc.push(sketch, grow);
    if (gap) {
      skf.profiles = profilesOf(sk, sw, fr, swept, undefined, { dir: scale(dir, -1), depth: 0, align: true }).profiles;
      this.doc.push({ ...trim, id: base.id, name: base.name });
      this.made.set(f.record.id, { id: base.id, kind: "extrude", sides });
    } else this.made.set(f.record.id, { id: qid, kind: "extrude", sides: new Map() });
    this.build();
    this.base = { outside: best.outside, missing: best.missing };
    this.notes.push(`${f.record.name}: rib ${h1 - h0} mm thick${symmetric ? " about the profile" : ""}, up to next${gap ? ", trimmed to the profile" : ""}`);
    return true;
  }

  /**
   * A draft about a neutral plane. The record names the neutral face and the faces to tilt among other faces; the
   * stored solid tells them apart: the tilted faces are the planes whose normal leans from the normal of the neutral
   * face by the angle of the draft (the cones of tilted round faces open by that angle). The neutral face is the one
   * that the most faces lean from. Which way the part narrows, the stored solid settles by trial.
   */
  private draft(f: SwFeature): void {
    const rad = f.params.D1 ?? 0;
    if (!(rad > 0 && rad < Math.PI / 2)) throw new Fail("The angle of the draft is not read yet");
    // Two stored faces can bear one name: a cap of a drafted feature is named like a side face (same numbers, another
    // class). The face as rebuilt for each stored face is the one that lies along it.
    type Entry = { n: SwFaceName; g: SolidFace; m: FaceMeta | null };
    const parallel = (m: FaceMeta, g: SolidFace): boolean => !!g.n && m.planar && Math.abs(dot(m.n, g.n)) > Math.cos((5 * Math.PI) / 180);
    const millFor = (n: SwFaceName, g: SolidFace): FaceMeta | null => {
      let m = this.findFace(n, null, g);
      // Faces of one feature can share a name (the caps of the regions of one profile). A face of the part as rebuilt
      // may already be turned by an earlier draft that the stored face went through too, so the one that lies nearest
      // the stored face stands in.
      const nm = this.millName(n)?.replace(/#\d+$/, "");
      if (m && nm && g.p) {
        const same = (this.last ?? this.build()).faces.filter((x) => x.name === nm || x.name?.startsWith(nm + "#"));
        const dist = (x: FaceMeta): number => norm(sub(x.c, g.p!));
        if (same.length > 1) return [...same].sort((a, b) => dist(a) - dist(b))[0];
      }
      if (!m && g.type === "B_SURFACE" && !n.inner) {
        // The curved wall of a contour read from the stored cap has no side name in Mill: the only curved wall that is
        // not round is the face.
        const walls = (this.last ?? this.build()).faces.filter((x) => x.name?.startsWith(`sw${n.feature}.s`) && !x.name.endsWith("~m") && !x.planar && x.type !== "CYLINDRE" && x.type !== "CYLINDER");
        return walls.length === 1 ? walls[0] : null;
      }
      if (g.type !== "PLANE" || !g.n || n.inner || !g.p) return m;
      const gap = (x: FaceMeta): number => Math.abs(dot(sub(x.c, g.p!), g.n!));
      // A face as rebuilt that is parallel to the stored face but a good way off it (the caps of an extrude that Mill
      // built the other way round carry each other's names) is not the face: another face of the feature may lie on it.
      if (m && parallel(m, g) && gap(m) < 1) return m;
      const prefix = `sw${n.feature}.`;
      const near = (this.last ?? this.build()).faces.filter((x) => x.name?.startsWith(prefix) && parallel(x, g));
      const best = near.sort((a, b) => gap(a) - gap(b))[0];
      return best && (!m || !parallel(m, g) || gap(best) < gap(m)) ? best : m;
    };
    const seen = new Set<string>();
    const named: Entry[] = [];
    for (const grp of f.faceGroups ?? [])
      for (const n of grp.names) {
        if (seen.has(nameKey(n))) continue;
        seen.add(nameKey(n));
        for (const g of this.solidFaces(n)) {
          const m = millFor(n, g);
          if (!named.some((x) => x.m && x.m === m && x.g === g)) named.push({ n, g, m });
        }
      }
    const tol = 1e-6;
    const leans = (g: SolidFace, N: V3): boolean =>
      (g.type === "PLANE" && !!g.n && Math.abs(Math.abs(dot(g.n, N)) - Math.sin(rad)) < tol) ||
      (g.type === "CONE" && !!g.a && g.half !== undefined && Math.abs(Math.abs(dot(g.a, N)) - 1) < tol && Math.abs(g.half - rad) < tol);
    // Leaning is mutual, so the neutral face is told apart by the part as rebuilt: the draft leaves the neutral face
    // as it was and turns the faces it tilts.
    const unturned = (x: Entry): boolean => !!x.m && x.g.type === "PLANE" && !!x.g.n && x.m.planar && Math.abs(Math.abs(dot(x.m.n, x.g.n)) - 1) < tol;
    // A draft turns a face about the line where it meets the neutral plane: the face as rebuilt and the stored face (a
    // turned copy of it) cross in a line that lies in the neutral plane. Of the parallel candidates for the neutral
    // face, the one that holds the most of these lines is the neutral face.
    const pivots = (c: Entry, o: Entry): boolean => {
      const m = o.m;
      if (!m || !m.planar || !o.g.n || !o.g.p || !c.g.n || !c.g.p) return false;
      const d = cross(m.n, o.g.n);
      const dd = dot(d, d);
      if (dd < 1e-12) return false;
      const q = scale(add(scale(cross(o.g.n, d), dot(m.n, m.c)), scale(cross(d, m.n), dot(o.g.n, o.g.p))), 1 / dd);
      return Math.abs(dot(c.g.n, d)) < 1e-6 && Math.abs(dot(sub(q, c.g.p), c.g.n)) < 1e-6 * (1 + norm(q));
    };
    // Every wall of a free-form extrude drafted about its start cap: the kernel cannot draft such walls, but the extrude
    // itself can be tapered (Extrude, Taper).
    if (this.foldTaper(f, named, rad)) return;
    let best: { neutral: Entry; faces: Entry[] } | null = null;
    let bestScore = [-1, -1];
    for (const c of named) {
      if (c.g.type !== "PLANE" || !c.g.n || !unturned(c)) continue;
      const faces = named.filter((o) => o !== c && ((leans(o.g, c.g.n!) && !unturned(o)) || (o.g.type === "B_SURFACE" && !!o.m && !o.m.planar && o.n.feature === c.n.feature)));
      const score = [faces.filter((o) => pivots(c, o)).length, faces.length];
      if (faces.length && (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1]))) {
        best = { neutral: c, faces };
        bestScore = score;
      }
    }
    // A later draft can turn the neutral face too (a draft takes its angle from the pull direction, so a later draft of
    // the same face replaces this one's turn). Then the neutral face is told apart by the part as rebuilt: a flat face
    // whose rebuilt normal is the pull direction and in whose plane the tilted faces pivot.
    if (!best) {
      const pivotsRebuilt = (c: Entry, o: Entry): boolean => {
        const m = o.m, cm = c.m;
        if (!m || !cm || !m.planar || !o.g.n || !o.g.p) return false;
        const d = cross(m.n, o.g.n);
        const dd = dot(d, d);
        if (dd < 1e-12) return false;
        const q = scale(add(scale(cross(o.g.n, d), dot(m.n, m.c)), scale(cross(d, m.n), dot(o.g.n, o.g.p))), 1 / dd);
        return Math.abs(dot(cm.n, d)) < 1e-6 && Math.abs(dot(sub(q, cm.c), cm.n)) < 1e-6 * (1 + norm(q));
      };
      let score2 = [-1, -1];
      for (const c of named) {
        if (!c.m || !c.m.planar) continue;
        const N = c.m.n;
        const faces = named.filter((o) => o !== c && o.m && o.g.type === "PLANE" && !!o.g.n && Math.abs(Math.abs(dot(o.g.n, N)) - Math.sin(rad)) < tol && pivotsRebuilt(c, o));
        const sc = [faces.length, 0];
        if (faces.length && (sc[0] > score2[0] || (sc[0] === score2[0] && sc[1] > score2[1]))) {
          best = { neutral: c, faces };
          score2 = sc;
        }
      }
    }
    if (!best) throw new Fail("The faces of the draft were not found in the stored solid");
    const sigOf = (x: Entry, what: string): FaceSig => {
      if (!x.m) throw new Fail(`${what} of ${f.record.name} is not in the part as rebuilt`);
      return { c: x.m.c, n: x.m.n, ...(x.m.name ? { name: x.m.name } : {}), ...(x.m.planar ? {} : { t: x.m.type }) };
    };
    const neutral: PlaneRef = { kind: "face", sig: sigOf(best.neutral, "The neutral face") };
    const faces = best.faces.map((x, k) => sigOf(x, `Face ${k + 1}`));
    const angle = (rad * 180) / Math.PI;
    const base = { id: `sw${f.record.id}`, name: f.record.name, type: "draft" as const, faces, neutral, angle };
    const label = `${faces.length} face${faces.length === 1 ? "" : "s"} at ${angle.toPrecision(6)} degrees`;
    // The part narrows toward the side that the tilted faces turn to: a tilted flat face, its normal turned outward
    // by the face as rebuilt, leans toward the pull. When the flat faces settle the side, no trial is needed.
    const N = neutral.sig.n;
    const sides = new Set<boolean>();
    best.faces.forEach((x, k) => {
      const g = x.g;
      if (g.type === "CONE" && g.a && g.half) {
        // A tilted cone: the normal that points out of the material leans to the side that the radius grows to
        // (toward the axis for the wall of a hole, which has the material outside it).
        const hole = x.n.feature !== undefined && this.made.get(x.n.inner ? (() => { let q = x.n; while (q.inner) q = q.inner; return q.feature; })() : x.n.feature)?.kind === "hole";
        const grow = dot(scale(g.a, Math.sign(g.half)), N);
        sides.add((hole ? grow : -grow) < 0);
        return;
      }
      if (g.type !== "PLANE" || !g.n) return;
      const out = dot(g.n, faces[k].n) >= 0 ? g.n : scale(g.n, -1);
      sides.add(dot(out, N) < 0);
    });
    const versions: Version[] = [{ label, feature: base }, { label: `${label}, flipped`, feature: { ...base, flip: true } }];
    if (sides.size === 0 && best.faces.some((x) => x.g.type === "B_SURFACE")) {
      // Curved walls of free form give no normal to read the lean from, and the boolean of a part with such walls against
      // the stored solid can stall: the side is told by points of the drafted wall, which lie on the stored solid for the
      // right side of the draft only.
      const names = best.faces.filter((x) => x.g.type === "B_SURFACE" && x.m?.name).map((x) => x.m!.name!);
      let failure = "";
      const score = (v: Version): number => {
        this.doc.push(v.feature);
        const r = this.build();
        this.doc.pop();
        let total = 0;
        if (r.errors[v.feature.id]) {
          failure = r.errors[v.feature.id];
          total = Infinity;
        }
        else {
          const topo = topoOf(this.eng.body);
          for (const nm of names) {
            const i = r.faces.findIndex((q) => q.name === nm);
            if (i < 0 || !topo.faces[i]) {
              total = Infinity;
              continue;
            }
            const vs = topo.faces[i].mesh({ tolerance: 0.5, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
            const count = Math.floor(vs.length / 3);
            const step = Math.max(1, Math.floor(count / 40));
            let sum = 0, k = 0;
            for (let j = 0; j < count; j += step) {
              const pt = K.vertex([vs[3 * j], vs[3 * j + 1], vs[3 * j + 2]]);
              try {
                sum += K.distance(pt, this.target)?.distance ?? Infinity;
              } finally {
                pt.delete?.();
              }
              k++;
            }
            total += k ? sum / k : Infinity;
          }
        }
        return total;
      };
      const sc = versions.map(score);
      this.build();
      // Neither side builds: the kernel cannot draft this wall (an extrusion of a free-form curve), and the stored solid
      // is not asked, since a boolean of the part against it can stall.
      if (!Number.isFinite(sc[0]) && !Number.isFinite(sc[1]) && failure) throw new Fail(failure);
      if (Number.isFinite(sc[0]) || Number.isFinite(sc[1])) {
        this.choose(f, "draft", [sc[0] <= sc[1] ? versions[0] : versions[1]], "both");
        return;
      }
    }
    this.choose(f, "draft", sides.size === 1 ? [versions[[...sides][0] ? 1 : 0]] : versions, "both");
  }

  /**
   * A draft that tilts every side wall of one extrude, all of them free-form (extruded splines), about its start cap:
   * the extrude is tapered instead, since the kernel cannot draft such walls. Which way the walls lean the stored solid
   * settles: the wall of the part as rebuilt lies on the stored solid for the right sign only. False when the draft is
   * of another kind (the caller then drafts as usual).
   */
  private foldTaper(f: SwFeature, named: { n: SwFaceName; g: SolidFace }[], rad: number): boolean {
    const walls = named.filter((x) => x.g.type === "B_SURFACE" && !x.n.inner);
    if (!walls.length) return false;
    const owner = walls[0].n.feature;
    if (walls.some((x) => x.n.feature !== owner)) return false;
    const made = this.made.get(owner);
    if (made?.kind !== "extrude") return false;
    // The neutral face is the start cap of the extrude.
    const startName = `${made.id}.start${made.suffix ?? ""}`;
    if (!named.some((x) => x.g.type === "PLANE" && !x.n.inner && x.n.feature === owner && (this.millName(x.n) === startName || (!!made.suffix && this.millName(x.n) === `${made.id}.end${made.suffix}`)))) return false;
    // All the side walls of the extrude in the stored solid are among the faces drafted.
    const sides = (this.solid?.faces ?? []).filter((g) => g.names.some((nm) => nm[0]?.feature === owner && nm[0].values.length === 3 && nm[0].values[1] === -1));
    if (!sides.length || sides.some((g) => g.type !== "B_SURFACE" || !walls.some((x) => x.g === g))) return false;
    const ext = this.doc.find((g) => g.id === made.id && g.type === "extrude") as ExtrudeFeature | undefined;
    if (!ext || !this.contoured.has(ext.sketch)) return false;
    if (ext.taper) {
      // The mirror image of an extrude already tapered: the mirror follows the taper, so the draft is done.
      if (!made.suffix || Math.abs(Math.abs(ext.taper) - (rad * 180) / Math.PI) > 1e-9) return false;
      this.notes.push(`${f.record.name}: the mirror of ${ext.name} follows the taper`);
      return true;
    }
    const rebuilt = (): string[] => (this.last ?? this.build()).faces.filter((x) => x.name?.startsWith(`${made.id}.s`) && !x.name.endsWith("~m")).map((x) => x.name!);
    const names = rebuilt();
    if (!names.length) return false;
    // Distances are taken to the skin of the stored solid: a point inside the solid is 0 from the solid itself, so a
    // wall that leans into the material would seem to lie on it.
    const skin = R.makeCompound(topoOf(this.target).faces.map((g: any) => g.clone()));
    const score = (sign: number): number => {
      ext.taper = sign * ((rad * 180) / Math.PI);
      const r = this.build();
      if (r.errors[ext.id]) return Infinity;
      // A wall tilted the right way lies on the stored solid, the other way it lies off it: the sample points of the walls
      // that are clear of the start cap (the pivot) say which, by their mean gap to the stored solid.
      const start = r.faces.find((q) => q.name === startName);
      if (!start) return Infinity;
      const topo = topoOf(this.eng.body);
      const here = r.faces.map((q, i) => (q.name?.startsWith(`${made.id}.s`) && !q.name.endsWith("~m") ? i : -1)).filter((i) => i >= 0);
      let sum = 0, count = 0;
      for (const i of here) {
        if (!topo.faces[i]) return Infinity;
        const vs = topo.faces[i].mesh({ tolerance: 0.5, angularTolerance: 0.3 }).vertices as ArrayLike<number>;
        const n = Math.floor(vs.length / 3);
        const step = Math.max(1, Math.floor(n / 150));
        for (let j = 0; j < n; j += step) {
          const q: V3 = [vs[3 * j], vs[3 * j + 1], vs[3 * j + 2]];
          if (Math.abs(dot(sub(q, start.c), start.n)) < 5) continue;
          const pt = K.vertex(q);
          try {
            sum += K.distance(pt, skin)?.distance ?? Infinity;
          } finally {
            pt.delete?.();
          }
          count++;
        }
      }
      return count ? sum / count : Infinity;
    };
    const sc = [score(1), score(-1)];
    skin.delete?.();
    if (!Number.isFinite(sc[0]) && !Number.isFinite(sc[1])) {
      ext.taper = undefined;
      this.build();
      return false;
    }
    ext.taper = (sc[0] <= sc[1] ? 1 : -1) * ((rad * 180) / Math.PI);
    this.build();
    this.base = null;
    this.notes.push(`${f.record.name}: tapers ${ext.name} by ${Math.abs(ext.taper).toPrecision(6)} degrees (the walls are free-form)`);
    return true;
  }

  /**
   * The faces that a feature names in its record and that existed before it: each name once, in order, from the
   * feature's own face groups. A face the feature made itself is left out.
   */
  private namedBefore(f: SwFeature): SwFaceName[] {
    const at = this.index.get(f.record.id) ?? 0;
    const seen = new Set<string>();
    const out: SwFaceName[] = [];
    for (const grp of f.faceGroups ?? [])
      for (const n of grp.names) {
        const k = nameKey(n);
        if (seen.has(k) || n.inner || n.feature === f.record.id) continue;
        seen.add(k);
        if ((this.index.get(n.feature) ?? Infinity) < at) out.push(n);
      }
    return out;
  }

  /**
   * A shell. D1 is the wall thickness. Every face of the part before the shell that the record names is either kept,
   * and then the stored solid holds a wall face named for the shell and that face, or removed to open the shell.
   * The walls tell the side as well: the stored wall of a flat face lies inside the face as rebuilt (Mill shells
   * inward) and a different wall depth would be a face with its own thickness (Mill has one thickness).
   */
  private shell(f: SwFeature): void {
    const t = (f.params.D1 ?? 0) * 1000;
    if (!(t > 0)) throw new Fail("The thickness of the shell is not read yet");
    const walled = new Set<string>();
    for (const g of this.solid?.faces ?? [])
      for (const nm of g.names) if (nm.length === 2 && nm[0].feature === f.record.id && !nm[0].values.length) walled.add(nameKey({ feature: nm[1].feature, values: nm[1].values }));
    if (!walled.size) throw new Fail("No face of the stored solid comes from this shell");
    const tol = 1e-4;
    const open: SwFaceName[] = [];
    let inward = 0;
    let outward = 0;
    let other = 0;
    for (const n of this.namedBefore(f)) {
      if (!walled.has(nameKey(n))) {
        open.push(n);
        continue;
      }
      const m = this.findFace(n, null);
      const g = this.solid?.faces.find((x) => x.names.some((nm) => nm.length === 2 && nm[0].feature === f.record.id && nameKey({ feature: nm[1].feature, values: nm[1].values }) === nameKey(n)));
      if (!m || !g || !m.planar || g.type !== "PLANE" || !g.p) continue;
      // The wall face, in the stored solid, lies a thickness inside the face of the part before the shell.
      const d = dot(sub(g.p, m.c), m.n);
      if (Math.abs(d + t) < tol * (1 + t)) inward++;
      else if (Math.abs(d - t) < tol * (1 + t)) outward++;
      else other++;
    }
    if (!open.length) throw new Fail("The faces that the shell opens were not found in the stored solid");
    if (outward) throw new Fail("Mill shells inward only, and this shell thickens outward");
    if (other && !inward) throw new Fail("The walls of this shell have more than one thickness");
    const faces = open.map((n, k) => {
      const m = this.findFace(n, null);
      if (!m) throw new Fail(`Face ${k + 1} of ${f.record.name} is not in the part as rebuilt`);
      return { c: m.c, n: m.n, ...(m.name ? { name: m.name } : {}) } as FaceSig;
    });
    const label = `${faces.length} face${faces.length === 1 ? "" : "s"} open, ${t.toPrecision(6)} thick`;
    this.made.set(f.record.id, { id: `sw${f.record.id}`, kind: "shell" });
    // SolidWorks runs the inner walls on until they meet where they part at a corner (ctc_02 Fillet1 rounds such an edge).
    this.choose(f, "shell", [{ label, feature: { id: `sw${f.record.id}`, name: f.record.name, type: "shell", thickness: t, faces, join: "intersection" } }], "both");
  }

  /**
   * A Move Face. D1 is the distance. The record names the moved faces among their neighbors; the stored solid shows
   * which moved: a flat face that lies the distance off its place in the part as rebuilt, the sign telling the side
   * (positive adds material in front of the face). Each moved face becomes a push/pull. A neighbor that leans toward
   * the push and kept its plane did not move with the face, so then only the face moves.
   */
  private moveFace(f: SwFeature): void {
    const dist = (f.params.D1 ?? 0) * 1000;
    if (!(dist > 0)) throw new Fail("The distance of the move is not read yet");
    const tol = 1e-4 * (1 + dist);
    const moved: { n: SwFaceName; m: FaceMeta; d: number }[] = [];
    for (const n of this.namedBefore(f)) {
      const g = this.solidFace(n);
      const m = this.findFace(n, null);
      if (!g || !m || g.type !== "PLANE" || !g.p || !g.n || !m.planar || Math.abs(Math.abs(dot(g.n, m.n)) - 1) > 1e-6) continue;
      const d = dot(sub(g.p, m.c), m.n);
      if (Math.abs(d) < tol) continue;
      if (Math.abs(Math.abs(d) - dist) < tol) moved.push({ n, m, d });
      else throw new Fail("A face of this move lies at a different distance from the starting position of the face");
    }
    if (!moved.length) throw new Fail("The faces that move were not found in the stored solid");
    // The pushes and the neighbors that kept their plane, as seen from the first moved face.
    const N = moved[0].m.n;
    const sign = Math.sign(moved[0].d);
    const leaning = (n: SwFaceName): boolean => {
      const m = this.findFace(n, null);
      const g = this.solidFace(n);
      if (!m || !g?.p || !g.n || !m.planar || moved.some((x) => x.m.id === m.id)) return false;
      const d = dot(sub(g.p, m.c), m.n);
      return Math.abs(d) < tol && dot(m.n, N) * sign > 1e-3;
    };
    const alone = this.namedBefore(f).some(leaning);
    moved.forEach(({ n, d }, k) => {
      // A face is found again after each push, as the part has changed.
      const cur = this.findFace(n, null);
      if (!cur) throw new Fail(`A moved face of ${f.record.name} is not in the part as rebuilt`);
      const face: FaceSig = { c: cur.c, n: cur.n, ...(cur.name ? { name: cur.name } : {}) };
      const feature = { id: `sw${f.record.id}${k ? `_${k}` : ""}`, name: f.record.name, type: "pushpull" as const, face, distance: d, ...(alone ? { alone: true, extend: true } : {}) };
      this.choose(f, "pushpull" as Kind, [{ label: `${d > 0 ? "pushed" : "pulled"} ${Math.abs(d).toPrecision(6)}${alone ? ", the face by itself" : ""}`, feature }], "both");
    });
  }

  /**
   * A Body-Move/Copy. The record holds the transform that places the body as a SolidWorks MathTransform: the nine
   * entries of a rotation matrix (row by row), a flag, the shift (three lengths in meters), then a scale. The part has
   * one body, so the feature moves it. The rotation becomes the single turn of a Mill move about the axis through the
   * origin, followed by the shift; a scale other than one, or a record that holds no such transform (a body placed by
   * mates), is not rebuilt. The copy flag and the number of copies are not read yet: the move is taken as a move, and
   * a copy shows in the final comparison with the stored solid.
   */
  /** The transform stored in a Move/Copy record: the rotation rows (row-major) and the shift in mm, or null. */
  private moveTransform(f: SwFeature): { m: number[]; t: V3 } | null {
    const [i, j] = f.span;
    const dv = new DataView(this.stream.buffer, this.stream.byteOffset, this.stream.byteLength);
    let found: { m: number[]; t: V3 } | null = null;
    for (let q = i; q + 144 <= j && !found; q++) {
      const v = Array.from({ length: 17 }, (_, k) => dv.getFloat64(q + 8 * k, true));
      const m = v.slice(0, 9);
      if (!v.every(Number.isFinite) || dv.getBigUint64(q + 72, true) !== 1n) continue;
      const rows = [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)];
      const ortho = rows.every((r, a) => rows.every((c, b) => Math.abs(r[0] * c[0] + r[1] * c[1] + r[2] * c[2] - (a === b ? 1 : 0)) < 1e-9));
      if (ortho && Math.abs(v[13] - 1) < 1e-6 && v.slice(10, 13).every((x) => Math.abs(x) < 10)) found = { m, t: [v[10] * 1000, v[11] * 1000, v[12] * 1000] };
    }
    return found;
  }

  private moveCopy(f: SwFeature): void {
    const found = this.moveTransform(f);
    if (!found) throw new Fail("This Move/Copy holds no transform that Mill reads (a body placed by mates cannot be rebuilt)");
    const { m, t } = found;
    // The turn as an axis and an angle: the angle from the trace, the axis from the part of the matrix that is
    // antisymmetric, or from the symmetric part for a half turn.
    const cosA = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
    let angle = (Math.acos(cosA) * 180) / Math.PI;
    let axis: V3 = [0, 0, 1];
    if (angle > 1e-9) {
      const w: V3 = [m[7] - m[5], m[2] - m[6], m[3] - m[1]];
      if (norm(w) > 1e-9) axis = unit(w);
      else {
        // A half turn: 2 k k^T = R + I, so the axis is the column of R + I with the largest entry.
        const cols: V3[] = [[1 + m[0], m[3], m[6]], [m[1], 1 + m[4], m[7]], [m[2], m[5], 1 + m[8]]];
        axis = unit(cols.sort((p, q) => norm(q) - norm(p))[0]);
      }
    } else angle = 0;
    const feature: Feature = { id: `sw${f.record.id}`, name: f.record.name, type: "move", dx: t[0], dy: t[1], dz: t[2], angle, axis, at: [0, 0, 0] };
    const label = `${angle ? `turned ${angle.toPrecision(6)} deg about (${axis.map((x) => x.toPrecision(4)).join(", ")}), ` : ""}shifted (${t.map((x) => x.toPrecision(6)).join(", ")})`;
    this.choose(f, "move", [{ label, feature }], "both");
  }

  /**
   * A feature with no profile and no values that made faces of its own is the copy that a mirror leaves of the feature
   * before it (a boss made on both sides of a part, with the copy in the tree under a name of its own). The copy's
   * flat faces lie opposite the faces of the original that carry the same names, so the middle between them is the
   * plane of the mirror. The copy is a Mill mirror of that feature alone (source), the faces named with ~m. Returns false if the feature is not such a copy.
   */
  private mirrorStub(f: SwFeature): boolean {
    const at = this.index.get(f.record.id) ?? 0;
    const prev = this.tree.features[at - 1];
    if (!prev || !this.solid) return false;
    // A mirror copies every face of the original, side faces included; a feature that made some faces with a twin of
    // the same name on the original and some with none (the side faces of other outlines of the same sketch, say) is
    // a profile of its own, not a mirror. A copy whose faces all lack a twin may number its walls differently: the
    // search for a plane that carries its flat faces onto the original's settles that below.
    // The end cap of the copy can carry a leading 0 where the cap of the original carries a 1 (Boss-Extrude6 of ctc_02).
    const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i] || (i === 0 && a.length === 3 && x + b[0] === 1));
    const twinOf = (mine: NamePart) => this.solid!.faces.find((o) => o.names.some((nm) => nm.length === 1 && nm[0].feature === prev.record.id && same(nm[0].values, mine.values)));
    let twinned = 0;
    let lone = 0;
    for (const g of this.solid.faces) {
      const mine = g.names.map((nm) => nm[nm.length - 1]).find((x) => x.feature === f.record.id);
      if (mine) twinOf(mine) ? twinned++ : lone++;
    }
    if (twinned && lone) return false;
    const mid: V3[] = [];
    const alts: { N: V3; c: number }[] = [];
    let N: V3 | null = null;
    for (const g of this.solid.faces) {
      if (g.type !== "PLANE" || !g.p || !g.n) continue;
      const mine = g.names.map((nm) => nm[nm.length - 1]).find((x) => x.feature === f.record.id);
      if (!mine) continue;
      const twin = this.solid.faces.find((o) => o.type === "PLANE" && o.p && o.n && o.names.some((nm) => nm.length === 1 && nm[0].feature === prev.record.id && same(nm[0].values, mine.values)));
      if (!twin) continue;
      if (Math.abs(Math.abs(dot(twin.n!, g.n)) - 1) > 1e-9) return false;
      const n = unit(sub(g.p, twin.p!));
      if (Math.abs(Math.abs(dot(n, g.n)) - 1) > 1e-9) return false;
      N ??= n;
      mid.push(scale(add(g.p, twin.p!), 0.5));
    }
    if (!N || !mid.length) {
      // The copy numbers its walls differently from the original: look for the base plane that carries every flat face
      // of the copy onto a flat face of the original (the normals match up to sign).
      const mine = this.solid.faces.filter((g) => g.type === "PLANE" && g.p && g.n && g.names.some((nm) => nm[nm.length - 1].feature === f.record.id));
      const theirs = this.solid.faces.filter((q) => q.type === "PLANE" && q.p && q.n && q.names.some((nm) => nm.length === 1 && nm[0].feature === prev.record.id));
      if (!mine.length || !theirs.length) return false;
      // The plane through c with normal a turns the plane (p, n) into the plane (p - 2 (a.p - c) a, n - 2 (a.n) a).
      const carries = (a: V3, c: number, g: SolidFace, h: SolidFace): boolean => {
        const nr = sub(h.n!, scale(a, 2 * dot(h.n!, a)));
        const pr = sub(h.p!, scale(a, 2 * (dot(a, h.p!) - c)));
        return Math.abs(Math.abs(dot(nr, g.n!)) - 1) < 1e-6 && Math.abs(dot(g.n!, sub(pr, g.p!))) < 1e-6 * (1 + norm(pr));
      };
      // Several planes can carry the same flat faces (a slanted wall lies in the mirror of its plane about more than one
      // base plane): each is a version, and the stored solid settles which.
      for (const a of AXES) {
        const g0 = mine.find((g) => Math.abs(dot(g.n!, a)) > 1e-6);
        if (!g0) continue;
        for (const h of theirs) {
          const c = dot(a, h.p!) - dot(g0.n!, sub(h.p!, g0.p!)) / (2 * dot(g0.n!, a));
          if (!mine.every((g) => theirs.some((q) => carries(a, c, g, q)))) continue;
          if (!alts.some((q) => q.N === a && Math.abs(q.c - c) < 1e-6)) alts.push({ N: a, c });
        }
      }
      if (!alts.length) return false;
      // The base planes themselves first: when the stored solid cannot tell the planes apart (a copy that lands on
      // the original), the one with no offset is the likelier.
      alts.sort((p, q) => Math.abs(p.c) - Math.abs(q.c));
    } else {
      const o = mid[0];
      if (mid.some((q) => Math.abs(dot(sub(q, o), N!)) > 1e-6 * (1 + norm(o)))) return false;
      alts.push({ N, c: dot(N, o) });
    }
    // Mill mirrors the tool of the original alone across the plane, so an edit of the original follows into the copy.
    const src = this.made.get(prev.record.id);
    if (!src || !/^(extrude|cut|revolve|revcut)$/.test(src.kind)) return false;
    const id = `sw${f.record.id}`;
    const versions: Version[] = [];
    alts.forEach((alt, k) => {
      const plane = basePlaneOf({ x: [1, 0, 0], y: [0, 1, 0], n: alt.N, o: scale(alt.N, alt.c) });
      if (!plane || plane.kind !== "base") throw new Fail("Mill mirrors across the three base planes only, and this mirror plane is slanted");
      const where: { plane: "XY" | "XZ" | "YZ"; datum?: string } = { plane: plane.name as "XY" };
      if (Math.abs(plane.offset ?? 0) > 1e-6) {
        const pid = alts.length > 1 ? `${id}p${k}` : `${id}p`;
        this.doc.push({ id: pid, name: `${f.record.name} plane`, type: "plane", from: plane, angle: 0, offset: 0 } as Feature);
        where.datum = pid;
      }
      versions.push({ label: `${prev.record.name} about ${plane.name} ${(plane.offset ?? 0).toPrecision(6)}`, feature: { id, name: f.record.name, type: "mirror", ...where, source: src.id } as Feature });
    });
    this.choose(f, "mirror", versions, "both");
    // Drop the planes of the versions that were not kept.
    const kept = (this.doc.find((g) => g.id === id) as { datum?: string } | undefined)?.datum;
    for (const v of versions) {
      const pid = (v.feature as { datum?: string }).datum;
      if (pid && pid !== kept) this.doc.splice(this.doc.findIndex((g) => g.id === pid), 1);
    }
    this.build();
    this.made.set(f.record.id, { ...src, sides: new Map([...(src.sides ?? [])].map(([k, v]) => [k, v] as [number, string])), suffix: "~m" });
    return true;
  }

  private hole(f: SwFeature): void {
    // Instances by key: the wrappers of the name and the instance number. The value maps k to the face.
    type Inst = { key: string; wrap: NamePart[]; i: number; faces: Map<number, SolidFace> };
    const inst = new Map<string, Inst>();
    for (const face of this.solid?.faces ?? []) {
      for (const nm of face.names) {
        const part = nm[nm.length - 1];
        if (part?.feature !== f.record.id || part.values.length !== 2) continue;
        const wrap = nm.slice(0, -1);
        const [k, i] = part.values;
        const key = wrap.map((w) => `${w.feature}:${w.values.join(",")}`).join("/") + `#${i}`;
        const e = inst.get(key) ?? { key, wrap, i, faces: new Map<number, SolidFace>() };
        e.faces.set(k, face);
        inst.set(key, e);
      }
    }
    // The copies that a linear pattern made together with other features are not positions of the hole: the pattern
    // copies the hole, and each copy finds the material at its own place (a hole up to the next material, drilled
    // before the pattern copied the plate it runs through, would find none). Copies that a mirror or a pattern of holes
    // alone made are positions.
    const patterned = (w: NamePart[]): boolean => w.some((p) => this.tree.features.some((g) => g.record.id === p.feature && !this.folded.has(g.record.id) && (g.record.cls === "moLPattern_c" || g.record.cls === "moCirPattern_c" || /^(L|Cir)Pattern\d+$/.test(g.record.name))));
    // A split line cuts a face of the hole into pieces and names each piece after itself: the pieces are no holes.
    const pieced = (w: NamePart[]): boolean => w.some((p) => this.tree.features.some((g) => g.record.id === p.feature && (g.record.cls === "moPLine_c" || /^Split Line\d*$/.test(g.record.name))));
    for (const [k, e] of [...inst]) if (pieced(e.wrap) && inst.size > 1) inst.delete(k);
    const seeds = [...inst.values()].filter((e) => !patterned(e.wrap));
    const all = (seeds.length ? seeds : [...inst.values()]).sort((a, b) => a.wrap.length - b.wrap.length || a.key.localeCompare(b.key));
    if (!all.length) {
      // A hole that left no face of its own (later features removed them, or it never reached the part) does
      // not shape the finished part: it passes over, and the final volume check catches a hole that mattered.
      this.notes.push(`${f.record.name}: no face of this hole is in the stored solid, so the hole is left out`);
      return;
    }
    type Spec = { kind: "simple" | "counterbore" | "countersink"; bore: SolidFace; slot?: SolidFace; point?: SolidFace; csk?: SolidFace; cb?: SolidFace; floor?: SolidFace; top: SolidFace; inst: Inst };
    const specs: Spec[] = all.map((e) => {
      const seq = [...e.faces.entries()].sort((a, b) => a[0] - b[0]).map(([, g]) => g);
      const t = seq.map((g) => g.type).join(" ");
      let i = 0;
      const sp: Partial<Spec> = { kind: "simple", top: seq[0], inst: e };
      const slot = this.slotOf(seq, e);
      if (slot) return slot as Spec;
      if (seq[0]?.type === "CONE" && seq[1]?.type === "CYLINDER") {
        sp.kind = "countersink";
        sp.csk = seq[0];
        i = 1;
      } else if (seq[0]?.type === "CYLINDER" && seq[1]?.type === "PLANE" && seq[2]?.type === "CYLINDER") {
        sp.kind = "counterbore";
        sp.cb = seq[0];
        sp.floor = seq[1];
        i = 2;
      } else if (seq.length === 2 && seq[0]?.type === "CYLINDER" && seq[1]?.type === "PLANE" && seq[0].p && seq[0].a && seq[0].r !== undefined) {
        // A counterbore cut into a bore that an earlier hole already drilled left no bore face of its own. The bore is
        // the widest round face of the stored solid on the same axis that is narrower than the counterbore.
        const c = seq[0];
        const shared = (this.solid?.faces ?? [])
          .filter((g) => {
            if (g.type !== "CYLINDER" || !g.p || !g.a || g.r === undefined || g.r >= c.r! - 1e-9) return false;
            const d = sub(g.p, c.p!);
            const along = dot(d, c.a!);
            const off = Math.hypot(...sub(d, scale(c.a!, along)));
            return Math.abs(Math.abs(dot(g.a, c.a!)) - 1) < 1e-9 && off < 1e-6 * (1 + Math.hypot(...c.p!));
          })
          .sort((g, h) => h.r! - g.r!)[0];
        if (shared) {
          sp.kind = "counterbore";
          sp.cb = c;
          sp.floor = seq[1];
          seq.push(shared);
          i = 2;
        }
      }
      else if (seq.length === 2 && seq[0]?.type === "CYLINDER" && seq[1]?.type === "CYLINDER" && seq[0].r !== undefined && seq[1].r !== undefined && seq[0].r > seq[1].r && seq[0].a && seq[1].a && Math.abs(Math.abs(dot(seq[0].a, seq[1].a)) - 1) < 1e-9) {
        // A counterbore whose floor a later feature gave to another face (the floor lies in the plane of a face of the
        // part): the floor is the flat face across the edges of both round faces, square to the axis.
        const c = seq[0], b = seq[1];
        const flat = (ids: number[]) => (this.solid?.faces ?? []).filter((g) => ids.includes(g.id) && g.type === "PLANE" && !!g.n && !!g.p && Math.abs(Math.abs(dot(g.n, c.a!)) - 1) < 1e-9);
        // The floor may be split into several faces (by a split line, say): the face across the edge of the wide bore
        // that lies in the plane of a face across the edge of the narrow one.
        const narrow = flat(b.nb);
        const floor = flat(c.nb).find((g) => narrow.some((h) => Math.abs(dot(sub(h.p!, g.p!), c.a!)) < 1e-6 * (1 + Math.hypot(...g.p!))));
        if (floor) {
          sp.kind = "counterbore";
          sp.cb = c;
          sp.floor = floor;
          i = 1;
        }
      }
      if (seq[i]?.type !== "CYLINDER" || !seq[i].p || !seq[i].a || seq[i].r === undefined) throw new Fail(`A hole of a kind Mill does not read yet (faces ${t})`);
      sp.bore = seq[i];
      if (seq[i + 1]) {
        if (seq[i + 1].type !== "CONE" || seq.length > i + 2) throw new Fail(`A hole of a kind Mill does not read yet (faces ${t})`);
        sp.point = seq[i + 1];
      }
      return sp as Spec;
    });
    // Holes that start on one plane and run the same way make one Mill hole feature.
    const groups: Spec[][] = [];
    for (const sp of specs) {
      const a = sp.bore.a!;
      const g = groups.find((h) => {
        const q = h[0];
        return Math.abs(Math.abs(dot(q.bore.a!, a)) - 1) < 1e-9 && Math.abs(dot(sub(sp.top.p!, q.top.p!), a)) < 1e-6 * (1 + Math.hypot(...q.top.p!)) && (!sp.point || !q.point || dot(sub(sp.point.p!, sp.top.p!), sub(q.point.p!, q.top.p!)) > 0) && this.sameSlot(q, sp);
      });
      if (g) g.push(sp);
      else groups.push([sp]);
    }
    const faceNames = new Map<string, string>();
    groups.forEach((group, gi) => {
      const id = gi === 0 ? `sw${f.record.id}` : `sw${f.record.id}_${gi + 1}`;
      this.holeGroup(f, group, id, gi === 0 ? f.record.name : `${f.record.name} (${gi + 1})`, faceNames);
    });
    this.made.set(f.record.id, { id: `sw${f.record.id}`, kind: "hole", faces: faceNames });
    this.base = null;
  }

  /** The centers of the two ends of a slot, as points of the axes. */
  private slotEnds(sp: HoleSpec): [V3, V3] {
    return [sp.bore.p!, sp.slot!.p!];
  }

  /** Whether two hole specs can share a feature: both round, or both slots of one length that lie along one direction. */
  private sameSlot(a: HoleSpec, b: HoleSpec): boolean {
    if (!a.slot || !b.slot) return !a.slot && !b.slot;
    const dir = (sp: HoleSpec): V3 => {
      const [p, q] = this.slotEnds(sp);
      return sub(q, p);
    };
    const u = dir(a), v = dir(b);
    return Math.abs(norm(u) - norm(v)) < 1e-6 * (1 + norm(u)) && Math.abs(Math.abs(dot(u, v)) - norm(u) * norm(v)) < 1e-9 * (1 + norm(u) * norm(v));
  }

  /**
   * A Hole Wizard slot, from the faces it made: two round faces of one radius on parallel axes (the ends), two flat
   * faces along the slot (the sides), and for a countersunk slot a cone at each end and a flat chamfer along each side.
   * A blind slot adds a flat bottom square to the axes. A slot cut by the edge of the part keeps fewer flats. Null for the faces of any other hole.
   */
  private slotOf(seq: SolidFace[], inst: HoleInst): HoleSpec | null {
    const cyl = seq.filter((g) => g.type === "CYLINDER");
    const cones = seq.filter((g) => g.type === "CONE");
    const flats = seq.filter((g) => g.type === "PLANE");
    if (cyl.length !== 2 || seq.length !== cyl.length + cones.length + flats.length || (cones.length !== 0 && cones.length !== 2)) return null;
    const [c1, c2] = cyl;
    if (!c1.p || !c1.a || c1.r === undefined || !c2.p || !c2.a || c2.r === undefined) return null;
    if (Math.abs(Math.abs(dot(c1.a, c2.a)) - 1) > 1e-9 || Math.abs(c1.r - c2.r) > 1e-9 * (1 + c1.r)) return null;
    const d = sub(c2.p, c1.p);
    const across = sub(d, scale(c1.a, dot(d, c1.a)));
    if (norm(across) < 1e-6) return null;
    // The flats square to the axes are the bottom of a blind slot, at most one; the others lie along the slot.
    const square = flats.filter((g) => g.n && Math.abs(Math.abs(dot(g.n, c1.a!)) - 1) < 1e-9);
    if (square.length > 1) return null;
    const along = flats.filter((g) => !square.includes(g));
    // A slot at the edge of the part has lost some of its flats with the material that carried them.
    if (along.length < 1 || along.length > (cones.length ? 4 : 2)) return null;
    const sp: Partial<HoleSpec> = { kind: cones.length ? "countersink" : "simple", bore: c1, slot: c2, top: cones[0] ?? c1, inst };
    if (cones.length) sp.csk = cones[0];
    if (square[0]) sp.point = square[0];
    return sp as HoleSpec;
  }

  /**
   * The plane a hole starts on when it was placed on a datum plane: the plane of a hole sketch that lies square to the
   * bore and holds the bore's position. The normal points out of the part's side of the bore, so the hole runs the way
   * the stored bore lies from the plane.
   */
  private holeStartPlane(f: SwFeature, s0: { bore: SolidFace }, a0: V3): FaceSig | null {
    const p = s0.bore.p!;
    // The sketches of every Hole Wizard hole gather under the first hole after them, so look at all of them, the
    // sketches of this feature first.
    for (const name of [...f.sketches, ...this.tree.sketches.keys()]) {
      const sk = this.tree.sketches.get(name);
      if (!sk?.on || sk.on.kind !== "plane") continue;
      let sw: SwFrame | null = sk.on.frame;
      if (!sw) {
        const pl = this.tree.planes.get(sk.on.plane);
        const z = pl?.frame && Math.abs(Math.abs(pl.frame.n[2]) - 1) > 1e-9 && pl.offset !== undefined ? pl.offset : (pl?.frame?.o[2] ?? 0);
        sw = { ...MODEL, o: [0, 0, z] };
      }
      if (Math.abs(Math.abs(dot(sw.n, a0)) - 1) > 1e-9) continue;
      // The sketch holds a point at the bore's position in the plane.
      const d = sub(p, scale(a0, dot(sub(p, sw.o), a0)));
      const q = sub(d, sw.o);
      const at: V2 = [dot(q, sw.x), dot(q, sw.y)];
      if (!sk.points.some((v) => v && Math.hypot(v[0] - at[0], v[1] - at[1]) < 1e-3)) continue;
      // Which way the bore lies from the plane: toward the planes of the stored faces across the bore's edges, or where
      // none is flat (a hole across a round part), toward the material next to the bore.
      let side = 0;
      for (const id of s0.bore.nb) {
        const g = this.solid?.faces.find((h) => h.id === id);
        if (g?.type === "PLANE" && g.p) side += dot(sub(g.p, sw.o), a0);
      }
      if (Math.abs(side) < 1e-9) side = this.materialSide(d, a0, s0.bore.r!);
      if (Math.abs(side) < 1e-9) continue;
      return { c: sw.o, n: side < 0 ? a0 : scale(a0, -1) };
    }
    return null;
  }

  /**
   * The side of the plane through `p` square to `a` on which the stored solid holds material around a bore of radius
   * `r` on the line through `p` along `a`: +1 along `a`, -1 against it, 0 if neither or both. Points just outside the bore
   * at depths up to ten radii are tried on both sides.
   */
  private materialSide(p: V3, a: V3, r: number): number {
    const u = unit(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const v = cross(a, u);
    const count = (sign: number): number => {
      let n = 0;
      for (const t of [0.5, 1, 2, 4, 10])
        for (const w of [u, v, scale(u, -1), scale(v, -1)]) {
          const pt = K.vertex(add(p, add(scale(a, sign * t * r), scale(w, 1.5 * r))));
          try {
            if ((K.distance(pt, this.target)?.distance ?? Infinity) < 1e-9) n++;
          } finally {
            pt.delete?.();
          }
        }
      return n;
    };
    const ahead = count(1), behind = count(-1);
    return ahead > 0 && behind === 0 ? 1 : behind > 0 && ahead === 0 ? -1 : 0;
  }

  private holeGroup(f: SwFeature, specs: { kind: "simple" | "counterbore" | "countersink"; bore: SolidFace; slot?: SolidFace; point?: SolidFace; csk?: SolidFace; cb?: SolidFace; floor?: SolidFace; top: SolidFace; inst: { wrap: NamePart[]; i: number; faces: Map<number, SolidFace> } }[], id: string, name: string, faceNames: Map<string, string>): void {
    type Spec = (typeof specs)[number];
    const s0 = specs[0];
    const a0 = s0.bore.a!;
    const p0 = s0.top.p!;
    // The face: flat, square to the bore, through the first point of the first hole, and (for a blind hole) facing
    // away from the drill point.
    const into = s0.point?.p ? sub(s0.point.p, p0) : null;
    const faces = (this.last ?? this.build()).faces.filter(
      (g) => g.planar && Math.abs(Math.abs(dot(g.n, a0)) - 1) < 1e-9 && Math.abs(dot(sub(g.c, p0), g.n)) < 1e-6 * (1 + Math.hypot(...p0)) && (!into || dot(g.n, into) < 0),
    );
    faces.sort((g, h) => Math.hypot(...sub(g.c, p0)) - Math.hypot(...sub(h.c, p0)));
    let face = faces[0];
    // The point that stored round faces keep is a point of the axis, not always of the plane the hole starts on. A
    // counterbore floor lies inside the material below the start face: when it lies on the wrong side of the face found,
    // the start is the nearest face above the floor that opens toward it.
    const floorAt = s0.floor?.p;
    if (face && floorAt && dot(face.n, sub(floorAt, face.c)) >= 0) {
      const above = (this.last ?? this.build()).faces
        .filter((g) => g.planar && Math.abs(Math.abs(dot(g.n, a0)) - 1) < 1e-9 && dot(g.n, a0) > 0 === dot(face!.n, a0) < 0 && dot(g.n, sub(floorAt, g.c)) < -1e-6)
        .sort((g, h) => Math.abs(dot(sub(g.c, floorAt), a0)) - Math.abs(dot(sub(h.c, floorAt), a0)));
      if (above[0]) face = above[0];
    }
    // The point that stored round faces keep can lie inside the material, short of the face the hole starts on (the
    // drill point of a blind hole is below it): the start is then the nearest face above that point that opens away from
    // the drill point.
    if (!face && into) {
      face = (this.last ?? this.build()).faces
        .filter((g) => g.planar && Math.abs(Math.abs(dot(g.n, a0)) - 1) < 1e-9 && dot(g.n, into) < 0 && dot(sub(g.c, p0), into) < 0)
        .sort((g, h) => Math.abs(dot(sub(g.c, p0), a0)) - Math.abs(dot(sub(h.c, p0), a0)))[0];
    }
    // A Hole Wizard hole placed on a datum plane has no face to start on: it drills from the plane.
    const startPlane = face ? null : this.holeStartPlane(f, s0, a0);
    if (!face && !startPlane) throw new Fail("The face the holes start on is not in the part as rebuilt");
    const sig = face ? { c: face.c, n: face.n, ...(face.name ? { name: face.name } : {}) } : startPlane!;
    const fr = this.frameOf({ kind: "face", sig });
    // Depth below the face, along the hole.
    const below = (q: V3) => -dot(sub(q, fr.o), fr.n);
    const size = (sp: Spec) => {
      const out: Record<string, number | boolean> = { diameter: 2 * sp.bore.r!, throughAll: !sp.point };
      out.depth = sp.point?.p ? below(sp.point.p) : 1;
      if (sp.slot) {
        const [p, q] = this.slotEnds(sp);
        const d = sub(q, p);
        out.slotLength = norm(sub(d, scale(a0, dot(d, a0))));
      }
      if (sp.cb && sp.floor?.p) {
        out.cboreDia = 2 * sp.cb.r!;
        out.cboreDepth = below(sp.floor.p);
      }
      if (sp.csk?.p && sp.csk.half !== undefined && sp.csk.a && sp.csk.r !== undefined) {
        // The radius of the cone where the cone meets the face.
        const v = dot(sub(fr.o, sp.csk.p), sp.csk.a);
        out.cskDia = 2 * Math.abs(sp.csk.r + v * Math.tan(sp.csk.half));
        out.cskAngle = (2 * Math.abs(sp.csk.half) * 180) / Math.PI;
      }
      return out;
    };
    const first = size(s0);
    for (const sp of specs) {
      const z = size(sp);
      if (sp.kind !== s0.kind) throw new Fail("The holes of this feature differ");
      for (const k of Object.keys(first)) {
        const x = first[k], y = z[k];
        if (typeof x === "number" ? Math.abs((y as number) - x) > 1e-6 * (1 + Math.abs(x)) : x !== y) throw new Fail("The holes of this feature differ in size or depth");
      }
    }
    // A slot sits at the middle of its two ends and lies along the line between them in the plane of the face.
    const onFace = (p: V3): V2 => toLocal(fr, sub(p, scale(a0, dot(sub(p, fr.o), fr.n) / dot(a0, fr.n))));
    const positions: V2[] = specs.map((sp) => {
      if (!sp.slot) return onFace(sp.bore.p!);
      const [p, q] = this.slotEnds(sp), u = onFace(p), v = onFace(q);
      return [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];
    });
    let slotAngle = 0;
    if (s0.slot) {
      const [u, v] = this.slotEnds(s0).map(onFace);
      // The direction of a slot is a line: the angle is taken from -90 to 90 degrees.
      slotAngle = (Math.atan2(v[1] - u[1], v[0] - u[0]) * 180) / Math.PI;
      if (slotAngle > 90 + 1e-9) slotAngle -= 180;
      else if (slotAngle <= -90 + 1e-9) slotAngle += 180;
    }
    const tapped = /Tapped/i.test(f.record.name) && s0.kind === "simple";
    const thread = f.record.name.match(/(M\d+(?:\.\d+)?x\d+(?:\.\d+)?|\d+\/\d+-\d+|#\d+-\d+)/)?.[1];
    const hole = {
      id,
      name,
      type: "hole",
      face: sig,
      ...(startPlane ? { fromPlane: true } : {}),
      positions,
      kind: tapped ? "tapped" : s0.kind,
      standard: /^M\d|mm|for M\d/.test(f.record.name) ? "iso" : "inch",
      size: "",
      fit: "normal",
      ...first,
      ...(s0.slot ? { slotAngle } : {}),
      custom: true,
      ...(tapped ? { threadDepth: first.depth, ...(thread ? { thread } : {}) } : {}),
      ...(this.suppressing ? { suppressed: true } : {}),
    } as Feature;
    specs.forEach((sp, k) => {
      for (const kk of sp.inst.faces.keys()) {
        let n: SwFaceName = { feature: f.record.id, values: [kk, sp.inst.i] };
        for (let w = sp.inst.wrap.length - 1; w >= 0; w--) n = { feature: sp.inst.wrap[w].feature, values: sp.inst.wrap[w].values, inner: n };
        faceNames.set(nameKey(n), `${id}.h${k}.${kk - 1}`);
      }
    });
    // A bore with no drill point either runs through all or stops where it first comes out of the part (Up To Next).
    // Where the two differ (the bore runs on into a cross hole or a second slab), the stored solid decides.
    let ends = first.throughAll ? "through all" : `${(first.depth as number).toPrecision(6)} mm deep`;
    let drilled: Feature = hole;
    if (first.throughAll && !this.suppressing && this.eng.body) {
      const next = { ...hole, upToNext: true } as Feature;
      // The part as it stands: a rebuild below frees the shape the engine holds, so the shape is kept as a copy.
      const before = this.eng.body.clone();
      let pick: "through all" | "up to next" | null = null;
      const volumeWith = (g: Feature): number => {
        this.doc.push(g);
        const r = this.build();
        this.doc.pop();
        return r.errors[g.id] || !this.eng.body ? NaN : R.measureVolume(this.eng.body);
      };
      const vAll = volumeWith(hole);
      const vNext = volumeWith(next);
      const tool = Number.isNaN(vNext) ? null : this.eng.lastTool;
      const tol = 1e-6 * this.vt + 1e-6;
      try {
        if (Math.abs(vAll - vNext) > 1e-6 * this.vt && tool?.full) pick = this.boreEnds(before, tool.shape, tool.full, tol);
      } finally {
        try {
          before.delete?.();
        } catch {
          /* already freed */
        }
      }
      this.build();
      if (pick) {
        if (pick === "up to next") drilled = next;
        ends = pick;
      } else if (Math.abs(vAll - vNext) > 1e-6 * this.vt) {
        // The cuts against the stored solid, plain first. Where the part and the stored solid share many surfaces the
        // kernel's boolean can hand back a shape that fills the whole stored solid, and the two versions come out
        // alike: the cuts that stand off by a hair (robust) then decide.
        for (const robust of [false, true]) {
          this.robust = robust;
          this.base = null;
          const tAll = this.trial({ label: "through all", feature: hole }, false), tNext = this.trial({ label: "up to next", feature: next }, false);
          this.robust = false;
          this.base = null;
          if (!tAll || !tNext || Math.abs(tNext.wrong - tAll.wrong) <= tol) continue;
          if (tNext.wrong < tAll.wrong) {
            drilled = next;
            ends = "up to next";
          }
          break;
        }
      }
    }
    this.doc.push(drilled);
    const err = this.build().errors[id];
    if (err) throw new Fail(err);
    this.notes.push(s0.slot ? `${name}: ${specs.length} ${s0.kind} slots of ${(first.slotLength as number).toPrecision(6)} mm between centers, ${ends}` : `${name}: ${specs.length} ${s0.kind} holes, ${ends}`);
  }

  /**
   * Holes through all or up to next, decided from the stored solid without a boolean against the whole of it (on a
   * large part that boolean takes gigabytes). The material the bores meet, the pieces of the part inside the tool
   * through all, is cut by both versions (the first run, `first`) or by the version through all only. A point inside
   * each piece, its center of mass, tells whether the stored solid keeps the piece. Through all is wrong by the pieces
   * past the first run that the stored solid keeps, up to next by the pieces past the first run that it does not.
   * Null when a piece has its center outside itself, or when the two versions are wrong alike.
   */
  private boreEnds(before: any, first: any, full: any, tol: number): "through all" | "up to next" | null {
    const a = full.clone();
    const b = before.clone();
    let inside: any;
    try {
      inside = a.intersect(b);
    } finally {
      for (const s of [a, b]) {
        try {
          s.delete?.();
        } catch {
          /* already freed */
        }
      }
    }
    try {
      const solids = (s: any): any[] => [...R.iterTopo(s.wrapped, "solid")].map((c: any) => R.cast(c));
      // A solid stands for itself only: the distance to a compound is the distance to its faces.
      const stored = solids(this.target);
      const firstBoxes = solids(first).map((s) => s.boundingBox.bounds as [V3, V3]);
      const sameBox = (p: [V3, V3], q: [V3, V3]): boolean => {
        const tolBox = 1e-7 * (1 + Math.hypot(...sub(p[1], p[0])));
        return [0, 1].every((i) => [0, 1, 2].every((j) => Math.abs(p[i][j] - q[i][j]) <= tolBox));
      };
      let wrongAll = 0;
      let wrongNext = 0;
      for (const piece of solids(inside)) {
        const props = R.measureShapeVolumeProperties(piece);
        const v: number = props.volume;
        const c = props.centerOfMass as V3;
        props.delete?.();
        if (v <= tol || firstBoxes.some((box) => sameBox(box, piece.boundingBox.bounds))) continue;
        let pt: any = K.vertex(c);
        try {
          // The distance from a solid to a point inside it is 0.
          if ((K.distance(piece, pt)?.distance ?? Infinity) > 0) {
            // A piece bent round a curved wall has its center of mass outside itself: the point of a grid over its box that
            // lies inside it and nearest the center of mass stands in.
            pt.delete?.();
            pt = null;
            let found: any = null;
            {
              const [lo, hi] = piece.boundingBox.bounds as [V3, V3];
              const N = 6;
              const grid: V3[] = [];
              for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) grid.push([lo[0] + ((i + 0.5) / N) * (hi[0] - lo[0]), lo[1] + ((j + 0.5) / N) * (hi[1] - lo[1]), lo[2] + ((k + 0.5) / N) * (hi[2] - lo[2])]);
              grid.sort((u, w) => norm(sub(u, c)) - norm(sub(w, c)));
              for (const g of grid) {
                const q = K.vertex(g);
                if ((K.distance(piece, q)?.distance ?? Infinity) === 0) {
                  found = q;
                  break;
                }
                q.delete?.();
              }
            }
            if (!found) return null;
            pt = found;
          }
          if (stored.some((s) => (K.distance(s, pt)?.distance ?? Infinity) === 0)) wrongAll += v;
          else {
            // A later feature can have cut the center of the piece away while the stored solid keeps part of it (a slot
            // that a second set of slots cut again at places a hair off). A cut through all leaves no material of the
            // piece, so a grid of points of the piece that holds a twentieth or more in the stored solid shows that the
            // piece is kept.
            const [lo, hi] = piece.boundingBox.bounds as [V3, V3];
            const N = 6;
            let inPiece = 0, kept = 0;
            for (let i = 0; i < N; i++)
              for (let j = 0; j < N; j++)
                for (let k = 0; k < N; k++) {
                  const q = K.vertex([lo[0] + ((i + 0.5) / N) * (hi[0] - lo[0]), lo[1] + ((j + 0.5) / N) * (hi[1] - lo[1]), lo[2] + ((k + 0.5) / N) * (hi[2] - lo[2])]);
                  try {
                    if ((K.distance(piece, q)?.distance ?? Infinity) !== 0) continue;
                    inPiece++;
                    if (stored.some((s) => (K.distance(s, q)?.distance ?? Infinity) === 0)) kept++;
                  } finally {
                    q.delete?.();
                  }
                }
            if (inPiece && kept >= 2 && kept / inPiece >= 0.05) wrongAll += v;
            else wrongNext += v;
          }
        } finally {
          pt?.delete?.();
        }
      }
      if (Math.abs(wrongAll - wrongNext) <= tol) return null;
      return wrongNext < wrongAll ? "up to next" : "through all";
    } finally {
      inside.delete?.();
    }
  }

  // ---- helices and sweeps ----

  /** The helices a composite curve joins, in the order the curve lists them, by node id of the curve. */
  private composites = new Map<number, number[]>();

  /** The tree feature with this node id, when it is a helix. */
  private helixFeature(id: number): SwFeature | undefined {
    return this.tree.features.find((g) => g.record.id === id && (g.record.cls === "moHelix_c" || !!g.helix));
  }

  /**
   * One helix of the tree as it lies in space (see HelixPiece), read from its record, the circle of its sketch and its
   * curve. The curve gives the start, the end and the hand, so that no convention for the start angle is needed.
   */
  private helixPiece(f: SwFeature): { piece: HelixPiece; sk: SwSketch; sw: SwFrame } {
    const rec = f.helix;
    if (!rec) throw new Fail(`The numbers of ${f.record.name} were not found in the file`);
    const wire = rec.wire;
    if (!wire) throw new Fail(`The curve of ${f.record.name} was not found in the file`);
    let withCircle = f.sketches.map((n) => this.tree.sketches.get(n)).filter((x): x is SwSketch => !!x && x.segments.some((g) => g.kind === "arc" && g.a === g.b));
    // The circle of a helix can lie in a sketch that the file lists with a later feature (the nodes of the record refer to
    // none): the sketch with a circle made last before the helix, since the nodes are numbered in the order they were made.
    if (!withCircle.length) {
      const before = [...this.tree.sketches.values()].filter((x) => x.id < f.record.id && x.segments.some((g) => g.kind === "arc" && g.a === g.b));
      before.sort((p, q) => q.id - p.id);
      withCircle = before.slice(0, 1);
    }
    const sk = withCircle[withCircle.length - 1];
    if (!sk) throw new Fail(`The sketch of ${f.record.name} holds no circle`);
    // A sketch with no placement of its own: the frame that follows its reference to a face stands if the curve of the
    // helix starts on its plane and its circle (checked below).
    const near = sk.on ? undefined : this.nearFrame(sk);
    const unplaced = !!near;
    const sw = near ?? this.swFrameOf(sk);
    const all = sk.segments.filter((g) => g.kind === "arc" && g.a === g.b);
    const drawn = all.filter((g) => !g.construction);
    const circles = drawn.length ? drawn : all;
    if (circles.length !== 1) throw new Fail(`The sketch of ${f.record.name} holds ${circles.length} circles, not one`);
    const g = circles[0];
    if (g.kind !== "arc") throw new Fail("unreachable");
    const A = sk.points[g.a], C = sk.points[g.c];
    if (!A || !C) throw new Fail(`The circle of ${f.record.name} has a point the reader could not place`);
    const world = (q: V2): V3 => add(sw.o, add(scale(sw.x, q[0]), scale(sw.y, q[1])));
    const center = world(C);
    const r = Math.hypot(A[0] - C[0], A[1] - C[1]);
    const tol = 1e-4 * (1 + r);
    const off = sub(wire.start, center);
    const rise = dot(sub(wire.end, wire.start), sw.n);
    if (Math.abs(dot(off, sw.n)) > tol) throw new Fail(`${f.record.name} does not start on the plane of the sketch`);
    const rad = sub(off, scale(sw.n, dot(off, sw.n)));
    if (Math.abs(norm(rad) - r) > tol) throw new Fail(`${f.record.name} does not start on the circle of the sketch`);
    if (Math.abs(rise) < 1e-6) throw new Fail(`${f.record.name} does not rise along the normal of the sketch`);
    if ((rise < 0) !== rec.reverse) throw new Fail(`The direction of ${f.record.name} in the record disagrees with the curve`);
    const axis = scale(sw.n, Math.sign(rise));
    const height = Math.abs(rise);
    const pitch = 1000 * rec.pitch, turns = rec.turns;
    if (Math.abs(1000 * rec.height - height) > 1e-6 * (1 + height) || Math.abs(pitch * turns - height) > 1e-6 * (1 + height)) throw new Fail(`${f.record.name} has a pitch that varies, which is not read yet`);
    const hand = dot(cross(rad, wire.tangent), axis) > 0 ? 1 : -1;
    if (unplaced) {
      sk.on = { kind: "frame", frame: sw };
      this.notes.push(`${sk.name}: placed by the frame that follows the reference to a face, which the start of ${f.record.name} confirms`);
    }
    return { piece: { id: f.record.id, start: wire.start, end: wire.end, axis, center, hand, pitch, turns }, sk, sw };
  }

  /** The Mill helix for a chain of helices on the profile `sketch`, which lies in `frame` at the start of the chain. */
  private millHelix(id: string, name: string, sketch: string, frame: Frame, ch: HelixChain): HelixFeature {
    const deg = 180 / Math.PI;
    let start = Math.atan2(dot(ch.u, frame.y), dot(ch.u, frame.x)) * deg;
    if (start < 0) start += 360;
    if (start > 360 - 1e-9 || start < 1e-9) start = 0;
    const taper = Math.atan(ch.slope) * deg;
    const [first, ...more] = ch.sections;
    return {
      id,
      name,
      type: "helix",
      sketch,
      pitch: first.pitch,
      turns: first.turns,
      ...(start ? { start } : {}),
      ...(ch.hand < 0 ? { clockwise: true } : {}),
      ...(dot(ch.axis, frame.n) < 0 ? { reverse: true } : {}),
      ...(Math.abs(taper) > 1e-9 ? { taper } : {}),
      ...(more.length ? { more } : {}),
    };
  }

  /** A helix of the tree: made here when it stands alone, with its sweep when a composite curve joins it to others. */
  private helix(f: SwFeature): void {
    const joined = this.tree.features.some((g) => (g.record.cls === "moCompositeCurve_c" || /^CompCurve\d+$/.test(g.record.name)) && g.refs.includes(f.record.id));
    const { piece, sk } = this.helixPiece(f);
    this.splined = true;
    if (joined) return;
    const ch = chainHelices([piece], null);
    if (typeof ch === "string") throw new Fail(ch);
    const { id: sketch } = this.sketch(sk, f.record.id);
    const frame = this.frameOf((this.doc[this.doc.length - 1] as SketchFeature).plane);
    const id = `sw${f.record.id}`;
    this.doc.push(this.millHelix(id, f.record.name, sketch, frame, ch));
    const err = this.build().errors[id];
    if (err) throw new Fail(err);
    this.made.set(f.record.id, { id, kind: "helix" });
    this.notes.push(`${f.record.name}: ${ch.sections[0].turns} turns of pitch ${ch.sections[0].pitch.toPrecision(5)} mm, ${ch.hand > 0 ? "right" : "left"}-hand`);
  }

  /** A composite curve: helices on one axis that follow one another, checked here and made as one helix with the sweep along it. */
  private composite(f: SwFeature): void {
    if (!f.refs.length) throw new Fail(`The curves ${f.record.name} joins were not found in the file`);
    const helices = f.refs.map((id) => this.helixFeature(id));
    if (helices.some((h) => !h)) throw new Fail(`${f.record.name} joins curves other than helices, which Mill does not read yet`);
    const ch = chainHelices(helices.map((h) => this.helixPiece(h!).piece), null);
    if (typeof ch === "string") throw new Fail(ch);
    this.composites.set(f.record.id, f.refs);
  }

  /** The profile of a sweep rests near the start of its path: the middle of the points of its sketch, in model space. */
  private sketchMiddle(sk: SwSketch): V3 | null {
    const sw = this.swFrameOf(sk);
    // The points of the drawn entities (a full circle: its center), else every point.
    const used = new Set<number>();
    for (const g of sk.segments) if (!g.construction) (g.kind === "arc" && g.a === g.b ? [g.c] : g.kind === "arc" ? [g.a, g.b, g.c] : [g.a, g.b]).forEach((k) => used.add(k));
    const drawn = [...used].map((k) => sk.points[k]).filter((q): q is V2 => !!q);
    const pts = drawn.length ? drawn : sk.points.filter((q): q is V2 => !!q);
    if (!pts.length) return null;
    const m: V2 = [pts.reduce((t, q) => t + q[0], 0) / pts.length, pts.reduce((t, q) => t + q[1], 0) / pts.length];
    return add(sw.o, add(scale(sw.x, m[0]), scale(sw.y, m[1])));
  }

  /** A sweep or a cut sweep: the profile and the path, a helix, a composite curve of helices or a sketch. */
  private sweep(f: SwFeature, op: "add" | "cut"): void {
    const kindOfRef = (id: number): "sketch" | "helix" | "composite" | null => {
      if (this.composites.has(id)) return "composite";
      if (this.helixFeature(id)) return "helix";
      const n = this.tree.names.get(id);
      return n !== undefined && this.tree.sketches.has(n) ? "sketch" : null;
    };
    const refs = f.refs.filter((id) => kindOfRef(id));
    const sketches = refs.filter((id) => kindOfRef(id) === "sketch");
    const curves = refs.filter((id) => kindOfRef(id) !== "sketch");
    if (curves.length > 1 || refs.length > 2) throw new Fail(`${f.record.name} has guide curves or more than one path, which Mill does not read yet`);
    const profileId = sketches[0] ?? undefined;
    const pathId = curves[0] ?? sketches[1];
    const profile = profileId !== undefined ? this.tree.sketches.get(this.tree.names.get(profileId)!) : this.sketchFrom(f.sketches);
    if (!profile || pathId === undefined) throw new Fail(`The profile and the path of ${f.record.name} were not found in the file`);
    const id = `sw${f.record.id}`;
    const { id: sketch } = this.sketch(profile, f.record.id);
    let path: string;
    const added: string[] = [];
    const kind = kindOfRef(pathId);
    if (kind === "helix") {
      const made = this.made.get(pathId);
      if (!made) throw new Fail(`The helix of ${f.record.name} was not made`);
      path = made.id;
      this.splined = true;
      this.helixSwept = true;
    } else if (kind === "composite") {
      const pieces = this.composites.get(pathId)!.map((h) => this.helixPiece(this.helixFeature(h)!).piece);
      const ch = chainHelices(pieces, this.sketchMiddle(profile));
      if (typeof ch === "string") throw new Fail(ch);
      const plane = basePlaneThrough(ch.start, ch.axis);
      if (!plane) throw new Fail("The axis of the helix does not run along an axis of the model, which Mill cannot lay a circle across yet");
      const frame = this.frameOf(plane);
      const c = toLocal(frame, ch.center);
      const sid = `${id}c`, hid = `${id}h`;
      this.doc.push({ id: sid, name: "Helix circle", type: "sketch", plane, profiles: [{ type: "circle", x: c[0], y: c[1], r: ch.radius }] });
      this.doc.push(this.millHelix(hid, this.tree.names.get(pathId) ?? "Helix", sid, frame, ch));
      added.push(hid);
      path = hid;
      this.splined = true;
      this.helixSwept = true;
    } else {
      path = this.sketch(this.tree.sketches.get(this.tree.names.get(pathId)!)!, f.record.id, undefined, "p").id;
    }
    // Along a composite curve of helices (a spring with closed ends), SolidWorks leaves a cross-section drawn in a plane
    // through the axis square to the helix: a spring of round wire is a true tube, and the stored volume matches the tube
    // to 0.03%, against 0.2% to 0.8% for a profile kept to the axis. Along one helix the cross-section keeps its place
    // relative to the axis (the thread of a screw, whose stored flanks lie within 0.003 mm of that sweep).
    if (op === "cut" && kind === "helix") this.clearCrest(sketch, this.helixPiece(this.helixFeature(pathId)!).piece);
    const feat: SweepFeature = { id, name: f.record.name, type: "sweep", sketch, path, op, ...(kind === "composite" ? { square: true } : {}) };
    this.doc.push(feat);
    const errors = this.build().errors;
    for (const k of [...added, id]) if (errors[k]) throw new Fail(errors[k]);
    this.made.set(f.record.id, { id, kind: op === "cut" ? "sweepcut" : "sweep" });
    this.base = null;
    this.notes.push(`${f.record.name}: ${op === "cut" ? "cut" : "boss"} along ${kind}`);
  }

  /**
   * The cross-section of a thread cut along a helix with corners on the circle of the helix (the crest of the thread
   * drawn on the round face it cuts): the kernel's boolean of the groove with the part then runs away in time and
   * memory. Each such corner moves 0.01 mm farther from the axis along the line from its neighbor nearer the axis, so
   * that the flanks inside the part stay as drawn and the groove ends just outside the part.
   */
  private clearCrest(sketch: string, piece: HelixPiece): void {
    const sk = this.doc.find((g) => g.id === sketch) as SketchFeature | undefined;
    if (!sk) return;
    const fr = this.frameOf(sk.plane);
    const along = (q: V3): V3 => sub(sub(q, piece.center), scale(piece.axis, dot(sub(q, piece.center), piece.axis)));
    const r = norm(along(piece.start));
    const reach = (p: { x: number; y: number }): number => norm(along(add(fr.o, add(scale(fr.x, p.x), scale(fr.y, p.y)))));
    let moved = 0;
    for (const prof of sk.profiles) {
      if (prof.type !== "path") continue;
      const at = new Map(prof.pts.map((p) => [p.id, p]));
      const was = new Map(prof.pts.map((p) => [p.id, { x: p.x, y: p.y }]));
      for (const p of prof.pts) {
        if (Math.abs(reach(p) - r) > 1e-6 * (1 + r)) continue;
        const segs = prof.segs.filter((g) => g.a === p.id || g.b === p.id);
        if (segs.length !== 2 || segs.some((g) => g.bulge || g.spline)) continue;
        // The neighbor nearer the axis: the flank runs from it to the corner, and on past the corner.
        const ends = segs.map((g) => was.get(g.a === p.id ? g.b : g.a)!).filter((q) => q && reach(q) < r - 1e-6);
        if (ends.length !== 1) continue;
        const q = ends[0];
        const rise = r - reach(q);
        const t = 0.01 / rise;
        const self = at.get(p.id)!;
        self.x = p.x + (p.x - q.x) * t;
        self.y = p.y + (p.y - q.y) * t;
        moved++;
      }
    }
    if (moved) {
      this.build();
      this.notes.push(`${sk.name}: ${moved} corner${moved === 1 ? "" : "s"} on the crest of the thread moved 0.01 mm out, past the round face the thread cuts`);
    }
  }

  private revolve(f: SwFeature, kind: "revolve" | "revcut"): void {
    const sk = this.sketchOf(f);
    const { id: sketch, sides } = this.sketch(sk, f.record.id);
    const feat = this.doc[this.doc.length - 1] as SketchFeature;
    const frame = this.frameOf(feat.plane);
    const sw = sk.on?.frame ?? { ...MODEL, o: [0, 0, 0] as V3 };
    // The axis: that of the round faces the revolve made in the stored solid, else a construction line. Mill turns a
    // profile about the x or y axis of its plane, moved across itself by an offset and turned in the plane by a tilt.
    let axis: "x" | "y" | null = null;
    let offset = 0;
    let tilt = 0;
    // An axis in the plane at a slant to both sketch axes: the x axis turned by `tilt` degrees, the offset across the turned axis.
    const slanted = (p: V3, q: V3): boolean => {
      const a = toLocal(frame, p), b = toLocal(frame, q);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!(len > 1e-9)) return false;
      const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
      tilt = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) * 1e9) / 1e9;
      offset = a[0] * -dy + a[1] * dx;
      axis = "x";
      return true;
    };
    const line = this.solidAxis(f.record.id);
    if (line) {
      const p = toLocal(frame, line.p);
      const off = dot(sub(line.p, frame.o), frame.n);
      if (Math.abs(off) < 1e-6 * (1 + Math.hypot(...line.p))) {
        if (Math.abs(Math.abs(dot(line.d, frame.x)) - 1) < 1e-9) [axis, offset] = ["x", p[1]];
        else if (Math.abs(Math.abs(dot(line.d, frame.y)) - 1) < 1e-9) [axis, offset] = ["y", p[0]];
        else if (Math.abs(dot(line.d, frame.n)) < 1e-9) slanted(line.p, add(line.p, line.d));
      }
    }
    for (const g of line ? [] : sk.segments) {
      if (g.kind !== "line" || !g.construction) continue;
      const A = sk.points[g.a], B = sk.points[g.b];
      if (!A || !B) continue;
      const w = (p: V2): V3 => add(sw.o, add(scale(sw.x, p[0]), scale(sw.y, p[1])));
      const a = toLocal(frame, w(A)), b = toLocal(frame, w(B));
      const tol = 1e-6 * (1 + Math.hypot(...a, ...b));
      if (Math.abs(a[1] - b[1]) < tol) [axis, offset] = ["x", a[1]];
      else if (Math.abs(a[0] - b[0]) < tol) [axis, offset] = ["y", a[0]];
      else if (Math.abs(dot(sub(w(A), frame.o), frame.n)) < tol && Math.abs(dot(sub(w(B), frame.o), frame.n)) < tol) slanted(w(A), w(B));
      if (axis) break;
    }
    if (Math.abs(offset) < 1e-9) offset = 0;
    if (!axis) throw new Fail(`The axis of ${f.record.name} does not run along an axis of the profile plane, which Mill cannot revolve about yet`);
    const angle = ((f.params.D1 ?? 2 * Math.PI) * 180) / Math.PI;
    const id = `sw${f.record.id}`;
    const base = { id, name: f.record.name, type: "revolve" as const, sketch, axis, ...(offset ? { offset } : {}), ...(tilt ? { tilt } : {}), op: kind === "revcut" ? ("cut" as const) : ("add" as const) };
    this.made.set(f.record.id, { id, kind, sides });
    // A full turn is the same solid either way round, so it has one version.
    const full = Math.abs(angle - 360) < 1e-9;
    this.choose(f, kind, [
      { label: `${angle.toFixed(3)} degrees`, feature: { ...base, angle } },
      ...(full ? [] : [{ label: `${angle.toFixed(3)} degrees, reversed`, feature: { ...base, angle: -angle } }]),
    ]);
  }

  private edges(f: SwFeature, kind: "fillet" | "chamfer", vary = false): void {
    if (!f.edges?.length) {
      // A blend that left no face of its own in the stored solid (later features cut away or replaced every face it
      // made) does not shape the finished part: it passes over. The final volume check catches a blend that mattered.
      if (this.solid && !this.solid.faces.some((g) => g.names.some((nm) => nm.some((p) => p.feature === f.record.id)))) {
        this.notes.push(`${f.record.name}: no face of this ${kind} is in the stored solid, so the ${kind} is left out`);
        return;
      }
      // A chamfer whose record lists no edge of the part: each face it made in the stored solid lies between two faces of
      // other features, and those two faces are its edge.
      const found = kind === "chamfer" ? this.chamferEdges(f) : null;
      if (!found) throw new Fail("The edges of this feature are not read yet");
      f.edges = found;
    }
    // A variable-radius fillet gives each edge two radii, D0, D01, D02, ...: edge k takes the pair 2k and 2k + 1.
    const radiusAt = (i: number): number => (f.params[i === 0 ? "D0" : `D0${i}`] ?? NaN) * 1000;
    // The edges the record lists, and the edges that the stored solid's blend faces add (see blendEdges).
    const listed: (SwEdge | null)[] = kind === "fillet" && !vary ? this.blendEdges(f) : [...f.edges];
    let size = vary ? radiusAt(0) : (f.params.D1 ?? 0) * 1000;
    // A file that keeps no parameters for its features: the round faces the fillet made in the stored solid give the radius.
    if (!(size > 0) && kind === "fillet" && !vary && f.params.D1 === undefined) {
      size = this.blendRadius(f);
      if (size > 0) this.notes.push(`${f.record.name}: the radius, ${size.toPrecision(6)} mm, is read from the round faces of the fillet in the stored solid`);
    }
    if (!(size > 0)) throw new Fail("The size of this feature is not read yet");
    // A chamfer of a distance and an angle (D2), or of two distances (D1 and D3): the angle from the face that the
    // distance runs along. Which face that is, and from which face SolidWorks measures the angle, the stored solid
    // settles below.
    let angle: number | undefined;
    if (kind === "chamfer") {
      if (f.params.D2 !== undefined && Math.abs(f.params.D2 - Math.PI / 4) > 1e-9 && Math.abs(f.params.D2 * 1000 - size) > 1e-9) angle = (f.params.D2 * 180) / Math.PI;
      else if (f.params.D3 !== undefined && Math.abs(f.params.D3 * 1000 - size) > 1e-9 * size) angle = (Math.atan2(f.params.D3 * 1000, size) * 180) / Math.PI;
      if (angle !== undefined && !(angle > 0 && angle < 90)) throw new Fail(`The angle of ${f.record.name} is not one Mill can make`);
      const leg = this.capLegs.get(f.record.id);
      if (leg !== undefined && size > leg * (1 + 1e-6) + 1e-9) {
        this.notes.push(`${f.record.name}: ${size} mm runs past the cap of the groove, so the distance is the depth of the groove, ${leg.toPrecision(6)} mm`);
        size = leg;
      }
    }
    const r = this.last ?? this.build();
    const sigs: EdgeSig[] = [];
    const metas: EdgeMeta[] = [];
    // Edge k + 1 of each signature, and whether its face is in the stored solid.
    const which: number[] = [];
    const kept = (k: number) => (this.solid?.faces ?? []).some((g) => g.names.some((nm) => nm.some((p) => p.feature === f.record.id && p.values[0] === k + 1)));
    const id = `sw${f.record.id}`;
    const faces = new Map<string, string>();
    const here = this.index.get(f.record.id) ?? 0;
    const pairKey = (e: SwEdge): string => e.faces.slice(0, 2).map(nameKey).sort().join("|");
    const later = new Set<string>();
    for (const g of this.tree.features) if ((this.index.get(g.record.id) ?? -1) > here && g.edges) for (const e of g.edges) later.add(pairKey(e));
    const taken = new Set<EdgeMeta>();
    listed.forEach((e, k) => {
      if (!e) return;
      // An edge between faces of a feature further down the tree is a stale reference (the feature was moved up
      // after the edge was picked): SolidWorks cannot use the edge either.
      if (e.faces.slice(0, 2).some((n) => (this.index.get(n.feature) ?? -1) > here)) {
        this.notes.push(`${f.record.name}: edge ${k + 1} names a later feature and is left out`);
        return;
      }
      // An edge that left no face of its own, while the blend made faces on other edges, and that a later blend
      // lists again: the later blend rounds it (the stored solid shows the later blend's faces there).
      if (!kept(k) && listed.some((_, j) => kept(j)) && later.has(pairKey(e))) {
        this.notes.push(`${f.record.name}: edge ${k + 1} is taken over by a later blend and is left out`);
        return;
      }
      // An edge that left no face of its own, while the blend made faces on other edges, and whose two faces meet along
      // an edge in the stored solid: SolidWorks listed the edge but did not round it.
      if (!kept(k) && listed.some((_, j) => kept(j)) && this.meet(e)) {
        this.notes.push(`${f.record.name}: edge ${k + 1} is not rounded in the stored solid and is left out`);
        return;
      }
      this.tied = [];
      const m = this.edgeOf(e, r, taken);
      const extra = this.tied.filter((x) => !taken.has(x));
      if (!m) {
        // An edge that left no face in the stored solid and is not in the part as rebuilt (a wall that Mill merged into
        // an older face, or a corner that later features took away) is left out: the final volume check catches a blend that mattered.
        if (!kept(k)) {
          this.notes.push(`${f.record.name}: edge ${k + 1} is not in the part as rebuilt and left no face in the stored solid, so the edge is left out`);
          return;
        }
        throw new Fail(`Edge ${k + 1} of ${f.record.name} was not found in the part as rebuilt`);
      }
      for (const x of [m, ...extra]) {
        // Two edges of the record on one edge of the part (an edge that SolidWorks splits and Mill does not): the edge
        // is rounded once, and both faces of the record are its round.
        if (taken.has(x)) continue;
        taken.add(x);
        sigs.push({ m: x.m, d: x.d, type: x.type, len: x.len, adj: x.adj, ...(x.name ? { name: x.name } : {}) });
        metas.push(x);
        which.push(k);
      }
      // Edge k makes the face (feature, k + 1).
      if (m.name) faces.set(`${f.record.id}:${k + 1}`, `${id}.f:${m.name}`);
    });
    if (!sigs.length) {
      this.notes.push(`${f.record.name}: no edge of this ${kind} is left, so the ${kind} is left out`);
      return;
    }
    this.made.set(f.record.id, { id, kind, faces });
    if (angle !== undefined) {
      const a = angle;
      const base: Feature = { id, name: f.record.name, type: "chamfer", distance: size, edges: sigs };
      const versions: Version[] = [];
      for (const at of a === 45 ? [a] : [a, 90 - a])
        for (const flip of [false, true]) versions.push({ label: `${size} mm at ${at.toFixed(3)} degrees${flip ? ", flipped" : ""}`, feature: { ...base, angle: at, ...(flip ? { flip } : {}) } });
      this.choose(f, kind, versions);
      this.flipEach(f, id, a === 45 ? [a] : [a, 90 - a]);
      return;
    }
    if (vary) return this.varFillet(f, id, sigs, metas, which, radiusAt);
    const make = (edges: EdgeSig[]): Feature => {
      const feat: Feature = kind === "fillet" ? { id, name: f.record.name, type: "fillet", radius: size, edges } : { id, name: f.record.name, type: "chamfer", distance: size, edges };
      if (this.suppressing) feat.suppressed = true;
      return feat;
    };
    if (kind === "fillet" && !this.suppressing && this.inTurn(f, id, size, listed, sigs, metas, which, faces, make)) {
      this.base = null;
      return;
    }
    this.doc.push(make(sigs));
    const res = this.build();
    if (res.errors[id] && /faulty vertices/.test(res.errors[id]) && !this.turned) {
      // A blend edge that runs on into the seam of a cylinder (the line where a drawn circle starts, as a tunnel
      // opens into a half pipe) cannot be blended: the kernel carries the blend on along the seam. Every drawn circle
      // is turned a quarter, which moves its seam off the axes of the sketch, and the blend is read again.
      this.turned = true;
      this.doc.pop();
      for (const g of this.doc) if (g.type === "sketch") for (const q of g.profiles) if (q.type === "circle") q.rot = 90;
      this.build();
      this.base = null;
      return this.edges(f, kind);
    }
    if (res.errors[id]) {
      // SolidWorks rolls a blend over a face narrower than the blend, which the kernel cannot do. When the blend of
      // such an edge left no face in the stored solid (a later feature took that corner away), the edge is left out.
      const keep = which.map((k, j) => (kept(k) ? j : -1)).filter((j) => j >= 0);
      if (!keep.length || keep.length === sigs.length) throw new Fail(res.errors[id]);
      this.doc[this.doc.length - 1] = make(keep.map((j) => sigs[j]));
      const again = this.build();
      if (again.errors[id]) throw new Fail(res.errors[id]);
      const out = which.filter((k) => !kept(k)).map((k) => k + 1);
      const those = out.length > 1 ? "those edges" : "that edge";
      this.notes.push(`${f.record.name}: edge${out.length > 1 ? "s" : ""} ${out.join(", ")} left out; the ${kind} fails with ${those}, and the stored solid holds no face of the blend along ${those}`);
      for (const k of out) faces.delete(`${f.record.id}:${k}`);
    }
    const hair = this.last?.short?.[id];
    if (hair) this.notes.push(`${f.record.name}: ${(hair * 1000).toPrecision(2)} um smaller than drawn, as at full size the ${kind} takes a whole face`);
    this.base = null;
  }

  /**
   * An angled chamfer whose edges take the distance along faces that Mill's one rule does not pick alike (the two ends
   * of a rod: the face that looks most nearly up is the end face at the top and the side at the bottom). For each of the
   * angles `angles`, each edge takes the distance along the face for which the chamfer's faces along the edge lie nearer
   * the stored solid; the angle whose faces lie nearest stands if the part as a whole comes nearer the stored solid than
   * with the chamfer as chosen.
   */
  private flipEach(f: SwFeature, id: string, angles: number[]): void {
    const at = this.doc.length - 1;
    const chosen = this.doc[at];
    if (this.suppressing || !this.target || chosen?.id !== id || chosen.type !== "chamfer" || chosen.angle === undefined || chosen.edges.length < 2) return;
    const names = chosen.edges.map((e) => e.name);
    if (names.filter((n) => n).length < 2) return;
    const tolerance = Math.min(0.5, chosen.distance / 4);
    // A face that takes too much lies inside the stored solid: the distances are to the faces of the solid.
    const skins = [...R.iterTopo(this.target.wrapped, "shell")].map((c: any) => R.cast(c));
    // The mean distance to the faces of the stored solid of mesh points of the faces made along each edge (NaN for an
    // edge with no name, whose faces cannot be told apart, and for a chamfer that cannot be built).
    const gaps = (feat: ChamferFeature): number[] => {
      this.doc[at] = feat;
      const r = this.build();
      if (r.errors[id] || !this.eng.body) return names.map(() => NaN);
      const topo = topoOf(this.eng.body);
      return names.map((n) => {
        const ds: number[] = [];
        if (n) r.faces.forEach((q, i) => q.name === `${id}.f:${n}` && topo.faces[i] && this.gapsTo(topo.faces[i], ds, tolerance, skins));
        return ds.length ? ds.reduce((x, y) => x + y, 0) / ds.length : NaN;
      });
    };
    const all = names.map((_, k) => k);
    const { flip: _f, flipEdges: _e, ...plain } = chosen;
    // Each angle with the face of each edge that its faces lie nearest, and the sum of those distances.
    let best: { feature: ChamferFeature; sum: number } | null = null;
    for (const angle of angles) {
      const one = gaps({ ...plain, angle });
      const other = gaps({ ...plain, angle, flip: true });
      const pick = all.filter((k) => other[k] < one[k] / 2 - 1e-4);
      const sum = all.reduce((t, k) => t + (pick.includes(k) ? other[k] : one[k]), 0);
      if (!Number.isFinite(sum)) continue;
      const feature: ChamferFeature = { ...plain, angle, ...(pick.length === all.length ? { flip: true } : pick.length ? { flipEdges: pick } : {}) };
      if (!best || sum < best.sum) best = { feature, sum };
    }
    this.doc[at] = chosen;
    const flips = (g: ChamferFeature) => all.map((k) => !!g.flip !== !!g.flipEdges?.includes(k)).join();
    if (!best || (best.feature.angle === chosen.angle && flips(best.feature) === flips(chosen))) {
      this.build();
      return;
    }
    const next = best.feature;
    if (!this.splined && !this.measureFails(false)) {
      // The part as a whole, measured against the stored solid: material taken from inside it is wrong.
      this.doc.pop();
      this.build();
      this.base = null;
      const tol = 1e-6 * this.vt + 1e-6;
      const [t0, t1] = [chosen, next].map((g) => this.trial({ label: "", feature: g }, false));
      const better = !!t0 && !!t1 && (t1.wrong < t0.wrong - tol || (Math.abs(t1.wrong - t0.wrong) <= tol && t1.right > t0.right + tol));
      this.doc.push(better ? next : chosen);
      this.build();
      const t = better ? t1 : t0;
      this.base = t ? { outside: t.outside, missing: t.missing } : null;
      if (!better) return;
    } else {
      this.doc[at] = next;
      this.build();
      this.base = null;
    }
    // The note of the version first chosen gives way to this one.
    if (this.notes.at(-1)?.startsWith(`${f.record.name}: `)) this.notes.pop();
    const list = (next.flipEdges ?? []).map((k) => k + 1);
    const which = list.length ? `, edge${list.length > 1 ? "s" : ""} ${list.join(", ")} along the other face` : next.flip ? ", flipped" : "";
    this.notes.push(`${f.record.name}: ${next.distance} mm at ${next.angle!.toFixed(3)} degrees${which} (the face of each edge read from the chamfer in the stored solid)`);
  }

  /**
   * Edges of a fillet that end at one vertex, at an angle (the round of a corner of a block, and above it the round of
   * the flared corner of a flange: ftc_07 Fillet1). The kernel rounds such edges together and puts a patch at the
   * vertex; SolidWorks rounds them as if one after the other, so that each round runs into the faces of the other edge
   * and the two rounds meet. Later blends name the edges between those faces. Each way is built: all edges at once, and
   * in steps, the edges between older faces first or the edges between newer faces first. The way whose part holds the
   * most of the edges that later blends name is kept, the single fillet when no way holds more. True if a way in steps
   * was kept (its fillets are in the document and the part is built).
   */
  private inTurn(f: SwFeature, id: string, radius: number, listed: (SwEdge | null)[], sigs: EdgeSig[], metas: EdgeMeta[], which: number[], faces: Map<string, string>, make: (edges: EdgeSig[]) => Feature): boolean {
    const near = (p: V3, q: V3): boolean => norm(sub(p, q)) < 1e-6 * (1 + norm(p));
    // The vertices where edges of the blend end. A junction is a vertex where exactly two straight edges of the blend
    // meet at an angle; edges that meet at any other vertex (three rounds at the corner of a block) are rounded together.
    const verts: V3[] = [];
    for (const m of metas) for (const p of [m.a, m.b]) if (!verts.some((q) => near(p, q))) verts.push(p);
    const group = metas.map((_, j) => j);
    const root = (j: number): number => (group[j] === j ? j : (group[j] = root(group[j])));
    let junctions = 0;
    for (const p of verts) {
      const at = metas.map((m, j) => (near(m.a, p) || near(m.b, p) ? j : -1)).filter((j) => j >= 0);
      const [x, y] = at.map((j) => metas[j]);
      if (at.length === 2 && x.type === "LINE" && y.type === "LINE" && Math.abs(dot(unit(x.d), unit(y.d))) < 1 - 1e-6) junctions++;
      else for (const j of at.slice(1)) group[root(j)] = root(at[0]);
    }
    if (!junctions) return false;
    const here = this.index.get(f.record.id) ?? 0;
    const probes: SwEdge[] = [];
    for (const g of this.tree.features) {
      if ((this.index.get(g.record.id) ?? -1) <= here || !g.edges) continue;
      for (const e of g.edges) if (e.faces.slice(0, 2).some((n) => n.feature === f.record.id)) probes.push(e);
    }
    if (!probes.length) return false;
    // Each group of edges rounded together takes the age of its newest edge: the later of the features of the two
    // faces of an edge. The steps run through the ages, oldest or newest first.
    const age = (j: number): number => Math.max(...(listed[which[j]]?.faces.slice(0, 2).map((n) => this.index.get(n.feature) ?? -1) ?? [-1]));
    const groupAge = new Map<number, number>();
    metas.forEach((_, j) => groupAge.set(root(j), Math.max(groupAge.get(root(j)) ?? -1, age(j))));
    const stepsOf = (olderFirst: boolean): number[][] => {
      const ages = [...new Set(groupAge.values())].sort((u, v) => (olderFirst ? u - v : v - u));
      return ages.map((g) => metas.map((_, j) => j).filter((j) => groupAge.get(root(j)) === g));
    };
    // The features of a way in steps, and the face names of the blend (each face is named by the fillet of its step).
    const wayOf = (steps: number[][]): { feats: Feature[]; names: Map<string, string> } => {
      const stepId = (s: number): string => (s === 0 ? id : `${id}t${s}`);
      const feats = steps.map((js, s): Feature => ({ id: stepId(s), name: s === 0 ? f.record.name : `${f.record.name} (${s + 1})`, type: "fillet", radius, edges: js.map((j) => sigs[j]) }));
      const names = new Map(faces);
      steps.forEach((js, s) => {
        for (const j of js) {
          const key = `${f.record.id}:${which[j] + 1}`;
          const was = names.get(key);
          if (was?.startsWith(`${id}.f:`) && metas[j].name && was === `${id}.f:${metas[j].name}`) names.set(key, `${stepId(s)}.f:${metas[j].name}`);
        }
      });
      return { feats, names };
    };
    // The edges that later blends name, found in the part built with these features; -1 if the part cannot be built.
    const found = (feats: Feature[], names: Map<string, string>): number => {
      this.made.set(f.record.id, { id, kind: "fillet", faces: names });
      this.doc.push(...feats);
      const r = this.build();
      const n = feats.some((x) => r.errors[x.id]) ? -1 : probes.filter((e) => this.edgeOf(e, r)).length;
      this.doc.splice(this.doc.length - feats.length, feats.length);
      return n;
    };
    const together = found([make(sigs)], faces);
    let best: { feats: Feature[]; names: Map<string, string>; n: number; label: string } | null = null;
    for (const olderFirst of [true, false]) {
      const steps = stepsOf(olderFirst);
      if (steps.length < 2) continue;
      const way = wayOf(steps);
      const n = found(way.feats, way.names);
      if (n > together && (!best || n > best.n)) best = { ...way, n, label: `in ${steps.length} steps, the edges between ${olderFirst ? "older" : "newer"} faces first` };
    }
    if (!best) {
      this.made.set(f.record.id, { id, kind: "fillet", faces });
      this.build();
      return false;
    }
    this.made.set(f.record.id, { id, kind: "fillet", faces: best.names });
    this.doc.push(...best.feats);
    this.build();
    this.notes.push(`${f.record.name}: rounded ${best.label} (the part then holds ${best.n} of the ${probes.length} edges that later blends name, ${Math.max(together, 0)} with one fillet)`);
    return true;
  }

  /**
   * A fillet with a radius at each end of each edge. The end faces of an edge (the last two faces of its reference)
   * say which end takes the first of the two radii; where they do not say, and for the transition between the ends,
   * each choice is built and the stored solid decides.
   */
  private varFillet(f: SwFeature, id: string, sigs: EdgeSig[], metas: EdgeMeta[], which: number[], radiusAt: (i: number) => number): void {
    const edges = f.edges!;
    const onFace = (p: V3, n: SwFaceName): boolean => {
      const gs = this.solidFaces(n).filter((g) => g.type === "PLANE" || g.type === "CYLINDER");
      return gs.length > 0 && gs.some((g) => pointOn(p, g));
    };
    const ends = (reversed: boolean): FilletPoint[] => {
      const out: FilletPoint[] = [];
      metas.forEach((m, j) => {
        const k = which[j];
        const [ra, rb] = [radiusAt(2 * k), radiusAt(2 * k + 1)];
        // The first radius is at the end on the third face of the reference and the second at the end on the
        // fourth, when those faces tell the ends apart; otherwise at the first end the kernel gives.
        const [f2, f3] = [edges[k].faces[2], edges[k].faces[3]];
        const asGiven = Number(onFace(m.a, f2)) + Number(onFace(m.b, f3));
        const other = Number(onFace(m.b, f2)) + Number(onFace(m.a, f3));
        const flip = other > asGiven;
        const swap = flip !== reversed;
        out.push({ at: m.a, radius: swap ? rb : ra }, { at: m.b, radius: swap ? ra : rb });
      });
      return out;
    };
    if (![...Array(2 * edges.length).keys()].every((i) => radiusAt(i) > 0)) throw new Fail("The radii of this feature are not read");
    const versions: Version[] = [];
    for (const reversed of [false, true])
      for (const transition of ["smooth", "straight"] as const) {
        const feature: Feature = { id, name: f.record.name, type: "fillet", radius: radiusAt(0), edges: sigs, variable: { transition, points: ends(reversed) } };
        versions.push({ label: `${transition} change of radius${reversed ? ", ends reversed" : ""}`, feature });
      }
    this.choose(f, "fillet", versions, false);
  }

  /** The face of the stored solid that bears a SolidWorks face name, or null. */
  private solidFace(n: SwFaceName): SolidFace | null {
    return this.solidFaces(n)[0] ?? null;
  }

  /**
   * The edges of a fillet: the edges the record lists, then an edge for each further blend face of the fillet in the
   * stored solid. A record can list fewer edges than the blend made faces on (the edges of a rib that the blend rounds
   * are left out of the list), and the faces of the stored solid are numbered after the edges, so the further faces
   * carry the numbers after the last listed edge. An edge comes from the two faces that a further face blends: its
   * neighbors that its surface touches along a line (a plane at the radius from the axis, a cylinder at the sum or the
   * difference of the radii), with the faces at its ends. An entry is null where no face of that number exists.
   */
  private blendEdges(f: SwFeature): (SwEdge | null)[] {
    const out: (SwEdge | null)[] = [...f.edges!];
    const mine = new Map<number, SolidFace>();
    for (const g of this.solid?.faces ?? [])
      for (const nm of g.names) if (nm.length === 1 && nm[0].feature === f.record.id && nm[0].values.length === 1 && nm[0].values[0] > out.length) mine.set(nm[0].values[0], g);
    if (!mine.size) return out;
    const byId = new Map((this.solid?.faces ?? []).map((g) => [g.id, g]));
    const named = (g: SolidFace): SwFaceName => {
      const parts = g.names[0];
      let n: SwFaceName | undefined;
      for (let k = parts.length - 1; k >= 0; k--) n = { feature: parts[k].feature, values: parts[k].values, ...(n ? { inner: n } : {}) };
      return n!;
    };
    const rounded = (g: SolidFace): boolean => g.names.some((nm) => nm.some((p) => p.feature === f.record.id));
    for (let v = out.length + 1; v <= Math.max(...mine.keys()); v++) {
      const g = mine.get(v);
      if (!g || g.type !== "CYLINDER" || !g.a || g.r === undefined || !g.p) {
        out.push(null);
        continue;
      }
      const a = g.a, r = g.r, p = g.p;
      const near = (x: number, y: number) => Math.abs(x - y) < 1e-6 * (1 + y);
      const around = g.nb.map((id) => byId.get(id)).filter((h): h is SolidFace => !!h && !rounded(h) && h.names.length > 0);
      // The faces the blend rounds touch it along a line.
      const sides = around.filter((h) => {
        if (h.type === "PLANE" && h.n && h.p) return near(dot(h.n, a), 0) && near(Math.abs(dot(h.n, sub(p, h.p))), r);
        if (h.type === "CYLINDER" && h.a && h.p && h.r !== undefined && near(Math.abs(dot(h.a, a)), 1)) {
          const d = sub(sub(p, h.p), scale(h.a, dot(h.a, sub(p, h.p))));
          return near(norm(d), r + h.r) || near(norm(d), Math.abs(h.r - r));
        }
        return false;
      });
      if (sides.length !== 2) {
        out.push(null);
        continue;
      }
      const ends = around.filter((h) => !sides.includes(h));
      const [e0, e1] = [ends[0] ?? sides[0], ends[1] ?? ends[0] ?? sides[0]];
      out.push({ faces: [named(sides[0]), named(sides[1]), named(e0), named(e1)] });
    }
    return out;
  }

  /**
   * The radius of a fillet from the faces it made in the stored solid: the radius of its cylinders and spheres and the
   * minor radius of its tori. Zero when it made none of these, or when they disagree (a variable or a conic fillet).
   */
  private blendRadius(f: SwFeature): number {
    const radii: number[] = [];
    for (const g of this.solid?.faces ?? []) {
      if (!g.names.some((nm) => nm[0]?.feature === f.record.id)) continue;
      if ((g.type === "CYLINDER" || g.type === "SPHERE" || g.type === "TORUS") && g.r !== undefined && g.r > 0) radii.push(g.r);
    }
    if (!radii.length) return 0;
    const r = radii[0];
    return radii.every((x) => Math.abs(x - r) <= 1e-6 * (1 + r)) ? r : 0;
  }

  /**
   * The edges of a chamfer from the faces it made in the stored solid: the edge of face k is between the two faces of
   * other features that the face touches. Null when a face does not touch exactly two such faces.
   */
  private chamferEdges(f: SwFeature): SwEdge[] | null {
    const mine = new Map<number, SolidFace>();
    for (const g of this.solid?.faces ?? []) for (const nm of g.names) if (nm.length === 1 && nm[0].feature === f.record.id && nm[0].values.length === 1) mine.set(nm[0].values[0], g);
    if (!mine.size) return null;
    const byId = new Map((this.solid?.faces ?? []).map((g) => [g.id, g]));
    const named = (g: SolidFace): SwFaceName => {
      const parts = g.names[0];
      let n: SwFaceName | undefined;
      for (let k = parts.length - 1; k >= 0; k--) n = { feature: parts[k].feature, values: parts[k].values, ...(n ? { inner: n } : {}) };
      return n!;
    };
    const rounded = (g: SolidFace): boolean => g.names.some((nm) => nm.some((p) => p.feature === f.record.id));
    const out: SwEdge[] = [];
    for (let v = 1; v <= Math.max(...mine.keys()); v++) {
      const g = mine.get(v);
      // A face of the chamfer that a later feature took away leaves no edge to read.
      if (!g) continue;
      let around = (g?.nb ?? []).map((id) => byId.get(id)).filter((h): h is SolidFace => !!h && !rounded(h) && h.names.length > 0);
      // A chamfer that a slot or a cut interrupts also touches the wall of that cut. The two faces of the edge it chamfered
      // lie apart on either side of it, so they are the one pair of the faces around that do not border each other; the wall
      // borders both.
      // A face of a later feature (a thread cut across the chamfer) is no face of the edge: the edge was there before it.
      if (around.length > 2) {
        const earlier = around.filter((h) => h.names.some((nm) => nm[0].feature < f.record.id));
        if (earlier.length >= 2) around = earlier;
      }
      // A conical chamfer of a circular edge between a flat face square to the cone's axis and a round wall about that
      // axis, with the walls of a cut on either side (a chamfer round the rim of a notch): the edge is the circle
      // between the flat face and the round wall.
      if (around.length > 2 && g?.type === "CONE" && g.a) {
        const flat = around.filter((h) => h.type === "PLANE" && h.n && Math.abs(Math.abs(dot(h.n, g.a!)) - 1) < 1e-6);
        const wall = around.filter((h) => h.type === "CYLINDER" && h.a && Math.abs(Math.abs(dot(h.a, g.a!)) - 1) < 1e-6);
        if (flat.length === 1 && wall.length === 1) around = [flat[0], wall[0]];
        // A chamfer as deep as the groove it rims (a knurl) takes the whole flat cap of the groove: the cone then touches
        // the round floor of the cut about its axis (the wall of the feature whose flat sides the cone also touches) and
        // the round face the cut opens into. The edge is the circle between the floor and the cap at the end toward which
        // the cone widens, the end cap if that is toward the far end of the floor (a cylinder is stored at its far end).
        const sides = new Set(around.filter((h) => h.type === "PLANE" && !flat.includes(h)).map((h) => h.names[0][0].feature));
        const floor = wall.find((h) => sides.has(h.names[0][0].feature));
        const outer = wall.find((h) => h !== floor);
        if (!flat.length && wall.length === 2 && floor?.p && floor.r !== undefined && outer?.r !== undefined && floor.names[0].length === 1 && g.p && g.r !== undefined && g.half) {
          const t = Math.tan(g.half);
          const meet = add(g.p, scale(g.a, (floor.r - g.r) / t));
          const far = dot(sub(floor.p, meet), scale(g.a, Math.sign(t))) > 0;
          const cap: SwFaceName = { feature: floor.names[0][0].feature, values: [far ? 1 : 0, 0, 0] };
          out.push({ faces: [cap, named(floor), cap, named(floor)] });
          // The cap is as wide as the groove is deep; a larger distance in the record ran past the cap (SolidWorks
          // lets a chamfer spill over), so the depth of the groove is the distance.
          const leg = Math.abs(outer.r - floor.r);
          this.capLegs.set(f.record.id, Math.min(this.capLegs.get(f.record.id) ?? Infinity, leg));
          continue;
        }
      }
      if (around.length > 2) {
        const apart: SolidFace[][] = [];
        for (let a = 0; a < around.length; a++) for (let b = a + 1; b < around.length; b++) if (!around[a].nb.includes(around[b].id) && !around[b].nb.includes(around[a].id)) apart.push([around[a], around[b]]);
        if (apart.length === 1) around = apart[0];
      }
      // A chamfer round the opening of a notch, along the faces of one feature that meet the one face of another: an edge for
      // each of the faces of the notch, with the face it opens in.
      if (around.length > 2) {
        const feat = new Map<number, SolidFace[]>();
        for (const h of around) feat.set(h.names[0][0].feature, [...(feat.get(h.names[0][0].feature) ?? []), h]);
        const groups = [...feat.values()];
        const hub = groups.length === 2 ? groups.find((x) => x.length === 1) : undefined;
        const spokes = hub ? groups.find((x) => x.length > 1) : undefined;
        if (hub && spokes) {
          for (const x of spokes) out.push({ faces: [named(hub[0]), named(x), named(hub[0]), named(x)] });
          continue;
        }
      }
      if (around.length !== 2) return null;
      out.push({ faces: [named(around[0]), named(around[1]), named(around[0]), named(around[1])] });
    }
    return out.length ? out : null;
  }

  /** True if a face of each of the first two names of the edge borders the other in the stored solid. */
  private meet(e: SwEdge): boolean {
    const a = this.solidFaces(e.faces[0]), b = this.solidFaces(e.faces[1]);
    return a.some((g) => b.some((h) => g.nb.includes(h.id)));
  }

  /** Every face of the stored solid that bears a SolidWorks face name (copies of a feature can share one). */
  private solidFaces(n: SwFaceName): SolidFace[] {
    const key = nameKey(n);
    const keyOf = (parts: NamePart[]): string => parts.map((p) => `${p.feature}:${p.values.join(",")}`).join("(") + ")".repeat(parts.length - 1);
    return this.solid?.faces.filter((f) => f.names.some((nm) => keyOf(nm) === key)) ?? [];
  }

  /**
   * The Mill edge between the two faces of a SolidWorks edge. A face is found by its Mill name, else by the surface
   * of the face of that name in the stored solid (Mill merges a face into a face of an earlier feature on the same
   * surface, and the merged face keeps the earlier name). Among several edges, the one that ends on the end faces.
   */
  private edgeOf(e: SwEdge, r: BuildResult, taken: Set<EdgeMeta> = new Set()): EdgeMeta | null {
    const byName = new Map<string, FaceMeta>();
    for (const f of r.faces) if (f.name) byName.set(f.name, f);
    // An edge name is the names of its two faces joined by "|". The name of a fillet face holds a "|" too (the edge
    // it rounds), so the split is the "|" with a face name on each side.
    const facesOf = (m: EdgeMeta): (FaceMeta | undefined)[] => {
      if (!m.name) return [];
      let first: (FaceMeta | undefined)[] = [];
      for (let bar = m.name.indexOf("|"); bar >= 0; bar = m.name.indexOf("|", bar + 1)) {
        const a = m.name.slice(0, bar);
        const rest = m.name.slice(bar + 1);
        const pair = [byName.get(a), byName.get(rest) ?? byName.get(rest.replace(/#\d+$/, ""))];
        if (pair[0] && pair[1]) return pair;
        if (!first.length) first = pair;
      }
      return first;
    };
    // A face matches by its Mill name (2) or else by its surface (1).
    const matcher = (n: SwFaceName) => {
      const name = this.millName(n);
      // Faces of one name (the two walls of a rib share the name of the profile line) are all candidates.
      const gs = this.solidFaces(n);
      const names = name ? this.withPieces(name) : [];
      return (f: FaceMeta | undefined): number => {
        if (!f) return 0;
        // The cap of a later outline is named with #k, also in a copy (sw190.start#1~m).
        if (names.some((nm) => f.name === nm || f.name?.startsWith(nm + "#") || f.name?.replace(/#\d+((?:~m|@\d+)+)$/, "$1") === nm)) return 2;
        return gs.some((g) => onSurface(f, g)) ? 1 : 0;
      };
    };
    const [A, B] = [matcher(e.faces[0]), matcher(e.faces[1])];
    const score = (m: EdgeMeta): number => {
      const [fa, fb] = facesOf(m);
      return Math.max(Math.min(A(fa), B(fb)), Math.min(A(fb), B(fa)));
    };
    const scored = r.edges.map((m) => ({ m, s: score(m) })).filter((x) => x.s > 0);
    const top = Math.max(0, ...scored.map((x) => x.s));
    let hits = scored.filter((x) => x.s === top).map((x) => x.m);
    // Mirror-image edges are named alike: an edge that an earlier edge of the blend took is not taken twice.
    if (hits.some((m) => !taken.has(m))) hits = hits.filter((m) => !taken.has(m));
    if (hits.length <= 1) return hits[0] ?? null;
    // A closed edge (both its ends lie on one of its own faces: a round boss that meets a wall all around) that Mill
    // splits at the seam of a face is two or more pieces: the blend takes them all.
    const own = new Set([nameKey(e.faces[0]), nameKey(e.faces[1])]);
    if (e.faces.length >= 4 && own.has(nameKey(e.faces[2])) && own.has(nameKey(e.faces[3]))) {
      this.tied = hits.slice(1);
      return hits[0];
    }
    // The end faces are the faces of the stored solid of that name (mirror-image corners hold one each).
    const ends = [this.solidFaces(e.faces[2]), this.solidFaces(e.faces[3])];
    const at = (p: V3, gs: SolidFace[]) => !gs.length || gs.some((g) => pointOn(p, g));
    const good = hits.filter((m) => (at(m.a, ends[0]) && at(m.b, ends[1])) || (at(m.b, ends[0]) && at(m.a, ends[1])));
    if (good.length) return good[0];
    // An edge that Mill splits in two (a hole or a cut ends on it) is two pieces, each ending on one end face: the
    // blend takes both.
    const touches = (p: V3) => ends.some((gs) => gs.some((g) => pointOn(p, g)));
    const pieces = hits.filter((m) => touches(m.a) !== touches(m.b));
    this.tied = pieces.slice(1);
    return pieces[0] ?? null;
  }
}

const AXES: V3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** True if each copy face lies where the step puts the source face, across the directions the face fixes. */
function stepFits(list: [number, SolidFace, SolidFace | undefined][], t: V3): boolean {
  for (const [k, c, s] of list) {
    if (!s || !c.p || !s.p || c.type !== s.type || k < 1) continue;
    let r = sub(sub(c.p, s.p), scale(t, k));
    if (c.type === "PLANE" && c.n) r = scale(c.n, dot(c.n, r));
    else if ((c.type === "CYLINDER" || c.type === "CONE") && c.a) r = sub(r, scale(c.a, dot(c.a, r)));
    if (norm(r) > 1e-6 * (1 + norm(sub(c.p, s.p)))) return false;
  }
  return true;
}

/**
 * The step from one copy of a pattern to the next, from copy faces and the faces of the source with the same name: a
 * plane fixes the step across the plane, a cylinder the step across the axis, a sphere or torus the whole step. Null
 * when the faces leave the step open in some direction or do not agree on one.
 */
function patternStep(list: [number, SolidFace, SolidFace | undefined][]): V3 | null {
  const rows: [V3, number][] = [];
  for (const [k, c, s] of list) {
    if (!s || !c.p || !s.p || c.type !== s.type || k < 1) continue;
    const d = sub(c.p, s.p);
    if (c.type === "PLANE" && c.n && s.n && Math.abs(dot(c.n, s.n) - 1) < 1e-9) rows.push([scale(c.n, k), dot(c.n, d)]);
    else if ((c.type === "CYLINDER" || c.type === "CONE") && c.a && s.a && Math.abs(Math.abs(dot(c.a, s.a)) - 1) < 1e-9) {
      const e1 = norm(cross(c.a, AXES[0])) > 0.5 ? scale(cross(c.a, AXES[0]), 1 / norm(cross(c.a, AXES[0]))) : scale(cross(c.a, AXES[1]), 1 / norm(cross(c.a, AXES[1])));
      const e2 = cross(c.a, e1);
      rows.push([scale(e1, k), dot(e1, d)], [scale(e2, k), dot(e2, d)]);
    } else if (c.type === "SPHERE" || c.type === "TORUS") for (const e of AXES) rows.push([scale(e, k), dot(e, d)]);
  }
  // Least squares: (sum r r^T) t = sum r b, solved by Cramer's rule; a small determinant leaves the step open.
  const M = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((a, [r]) => a + r[i] * r[j], 0)));
  const v = [0, 1, 2].map((i) => rows.reduce((a, [r, b]) => a + r[i] * b, 0));
  const det = (A: number[][]) => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  const D = det(M);
  const scaleM = Math.max(1e-300, M[0][0] + M[1][1] + M[2][2]) ** 3;
  if (!(Math.abs(D) > 1e-9 * scaleM)) return null;
  const t = [0, 1, 2].map((c) => det(M.map((row, i) => row.map((x, j) => (j === c ? v[i] : x)))) / D) as V3;
  const off = rows.some(([r, b]) => Math.abs(dot(r, t) - b) > 1e-6 * (1 + Math.abs(b)));
  return off ? null : t;
}

/**
 * Points inside a profile, in its plane: the center and points about it for a circle; for an outline of straight sides,
 * the points of a 9 x 9 grid over its box that fall inside it. Empty for other profiles.
 */
function insidePoints(q: Profile): V2[] {
  if (q.type === "circle") return [[q.x, q.y], ...[0, 1, 2, 3].map((k): V2 => [q.x + 0.5 * q.r * Math.cos((k * Math.PI) / 2), q.y + 0.5 * q.r * Math.sin((k * Math.PI) / 2)])];
  if (q.type !== "path" || !q.segs.length) return [];
  const at = new Map(q.pts.map((p) => [p.id, p]));
  const sides = q.segs.map((g) => [at.get(g.a), at.get(g.b)]).filter((e): e is [PathPoint, PathPoint] => !!e[0] && !!e[1]);
  const xs = q.pts.map((p) => p.x), ys = q.pts.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const out: V2[] = [];
  for (let i = 1; i < 10; i++)
    for (let j = 1; j < 10; j++) {
      const x = x0 + ((x1 - x0) * i) / 10, y = y0 + ((y1 - y0) * j) / 10;
      let inside = false;
      for (const [a, b] of sides) if (a.y > y !== b.y > y && x < a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
      if (inside) out.push([x, y]);
    }
  return out;
}

/** True if the point lies on the surface of a face of the stored solid (planes and cylinders; others say yes). */
function pointOn(p: V3, g: SolidFace): boolean {
  const tol = 1e-6 * (1 + Math.hypot(...p));
  if (g.type === "PLANE" && g.p && g.n) return Math.abs(dot(sub(p, g.p), g.n)) < tol;
  if (g.type === "CYLINDER" && g.p && g.a && g.r !== undefined) {
    const v = sub(p, g.p);
    return Math.abs(Math.hypot(...sub(v, scale(g.a, dot(v, g.a)))) - g.r) < tol + 1e-6 * g.r;
  }
  return true;
}

/** True if a face of the part as rebuilt lies on the surface of a face of the stored solid (planes and cylinders). */
function onSurface(f: FaceMeta, g: SolidFace): boolean {
  if (f.planar && g.type === "PLANE" && g.n) return Math.abs(Math.abs(dot(f.n, g.n)) - 1) < 1e-9 && pointOn(f.c, g);
  if (f.axis && g.type === "CYLINDER" && g.a && g.r !== undefined) {
    return Math.abs(Math.abs(dot(f.axis.d, g.a)) - 1) < 1e-9 && Math.abs(f.axis.r - g.r) < 1e-6 * (1 + g.r) && pointOn(f.axis.p, { ...g, r: 0 });
  }
  return false;
}

/**
 * The number of instances and the angles stored with a circular pattern. The dimensions of the record are doubles; the
 * count is an integer in the low half of one (the other half is the start of the next record), so a value that is no
 * angle (not in (0, 2 pi]) and holds a small integer in its low half may be the count (an integer of another meaning
 * looks the same: the caller checks it against the copies in the part).
 */
export function circularParams(params: Record<string, number>): { count: number | undefined; angles: number[] } {
  const angles: number[] = [];
  let count: number | undefined;
  const buf = new DataView(new ArrayBuffer(8));
  for (const v of Object.values(params)) {
    if (Number.isFinite(v) && Math.abs(v) > 1e-6 && Math.abs(v) < 2 * Math.PI + 1e-6) {
      angles.push(Math.abs(v));
      continue;
    }
    buf.setFloat64(0, v, true);
    const n = buf.getUint32(0, true);
    if (n >= 1 && n <= 1000 && count === undefined) count = n;
  }
  return { count, angles };
}

/**
 * The check of a part with a sweep along a helix (a spring, a thread). The walls are swept B-splines, and the exact
 * measures of the stored solid are not sound: its volume differs by about 0.1% with the precision asked of the integral,
 * and a face of its STEP translation can carry a flawed trim (the runout cone of a thread measured 0.2 mm from points
 * that lie on it). Its triangle mesh fails the other way, lying up to 0.05 mm off a swept wall near the ends of a thread
 * where the exact measure finds the wall. Each measure errs only toward "far", so a point lies on the other solid when
 * either measure finds it near. The part matches when (1) sample points of every face of each solid, the vertices of a
 * fine mesh with several on every face (at least eight a turn along a swept wall, and several across it), lie within
 * 0.005 mm of the faces (or, failing that, of the mesh) of the other solid, so that a missing turn or a pitch 2% off
 * fails, and (2) the volumes agree to twice the spread of the stored volume between two precisions plus the usual
 * allowance, or the volumes of fine meshes of the two solids agree to the usual allowance.
 */
export function helixCheck(body: any, target: any, allowed: number): { ok: boolean; reason: string; note: string; gap: number; maxDist: number } {
  const rebuilt = K.preciseVolume(body, 1e-6);
  const v6 = K.preciseVolume(target, 1e-6), v8 = K.preciseVolume(target, 1e-8);
  let gap = Math.abs(rebuilt - v6);
  const tol = allowed + 2 * Math.abs(v6 - v8);
  let how = "";
  if (gap > tol) {
    const mesh = Math.abs(meshVolume(helixMesh(body)) - meshVolume(helixMesh(target)));
    if (mesh <= allowed) {
      gap = mesh;
      how = ", by the meshes";
    }
  }
  collectGarbage();
  const first = surfaceGap(body, target);
  collectGarbage();
  const maxDist = Math.max(first, surfaceGap(target, body));
  const note = `Helix part: points of the faces lie at most ${maxDist.toPrecision(2)} mm from the other solid; the volumes differ by ${((100 * gap) / v6).toPrecision(2)}%${how} (the stored volume is good to ${((100 * Math.abs(v6 - v8)) / v6).toPrecision(2)}%)`;
  if (!(maxDist <= HELIX_POINTS)) return { ok: false, reason: `Points of the faces of the rebuilt part and of the stored solid lie up to ${maxDist.toPrecision(2)} mm from each other's surface`, note, gap, maxDist };
  if (gap > tol && !how) return { ok: false, reason: `The rebuilt part differs from the stored solid by ${((100 * gap) / v6).toPrecision(2)}% of the volume`, note, gap, maxDist };
  return { ok: true, reason: "", note, gap, maxDist };
}

/** The chord error of the meshes of the helix check (mm), well below HELIX_POINTS. */
const HELIX_CHORD = 0.0005;

/**
 * The most triangles a mesh of the helix check may hold. A long thread meshed at HELIX_CHORD all over runs to millions
 * of triangles and several gigabytes, so the faces are meshed one at a time and the chord doubles whenever the count
 * passes the share of the budget that the faces done stand for. The check is by points to 0.005 mm and by volumes
 * to 0.1%, which a chord of 0.01 mm still meets.
 */
const HELIX_TRIANGLES = 400_000;

const meshes = new WeakMap<object, TriMesh>();

/** The triangle mesh of a solid at the chord error of the helix check, within the budget of triangles (made once for a solid). */
function helixMesh(solid: any): TriMesh {
  const have = meshes.get(solid);
  if (have) return have;
  const faces: any[] = solid.faces;
  const pos: number[] = [];
  const idx: number[] = [];
  let chord = HELIX_CHORD;
  faces.forEach((f, k) => {
    const m = f.mesh({ tolerance: chord, angularTolerance: 0.1 });
    const base = pos.length / 3;
    const vs = m.vertices as ArrayLike<number>, ts = m.triangles as ArrayLike<number>;
    for (let i = 0; i < vs.length; i++) pos.push(vs[i]);
    for (let i = 0; i < ts.length; i++) idx.push(base + ts[i]);
    // Over its share of the budget at this face: the rest is meshed coarser.
    if (idx.length / 3 > (HELIX_TRIANGLES * (k + 1)) / faces.length) chord = Math.min(chord * 2, 0.02);
    if (k % 16 === 15) collectGarbage();
  });
  const out = { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
  meshes.set(solid, out);
  return out;
}

/**
 * The most that sample points of the faces of `a` lie from the faces of `b` (Infinity when a face cannot be sampled).
 * A point that the faces put over HELIX_POINTS away is measured again against a mesh of `b`, made once when first needed.
 */
export function surfaceGap(a: any, b: any): number {
  // The distance to the faces of b, not to the solid, which says 0 for a point inside it.
  const shell = R.makeCompound(b.faces);
  let tree: MeshTree | undefined;
  let worst = 0;
  try {
    const faces: any[] = a.faces;
    const pts: V3[][] = faces.map((f) => {
      const out: V3[] = [];
      // A sliver face can mesh to nothing at the usual tolerance: a finer mesh, then points along its own edges (which lie on it).
      for (const [tolerance, angularTolerance] of [[0.002, 0.25], [0.0002, 0.05]]) {
        const vs = f.mesh({ tolerance, angularTolerance }).vertices as ArrayLike<number>;
        for (let i = 0; i + 2 < vs.length; i += 3) out.push([vs[i], vs[i + 1], vs[i + 2]]);
        if (out.length) return out;
      }
      for (const e of f.edges ?? []) for (let k = 0; k <= 8; k++) {
        const q = e.pointAt(k / 8);
        out.push([q.x, q.y, q.z]);
        q.delete?.();
      }
      return out;
    });
    const total = pts.reduce((t, p) => t + p.length, 0);
    const step = Math.max(1, Math.floor(total / 2500));
    for (const list of pts) {
      // At least a few on every face; a long face is thinned to the step.
      const k = Math.max(1, Math.min(step, Math.floor(list.length / 6)));
      for (let i = 0; i < list.length; i += k) {
        const pt = K.vertex(list[i]);
        try {
          let d = K.distance(pt, shell)?.distance ?? Infinity;
          if (d > HELIX_POINTS) {
            tree ??= new MeshTree(helixMesh(b));
            d = Math.min(d, tree.distance(list[i][0], list[i][1], list[i][2]));
          }
          if (d > worst) worst = d;
        } finally {
          pt.delete?.();
        }
      }
      if (!list.length) return Infinity;
    }
  } finally {
    if (!K.native) shell.delete?.();
  }
  return worst;
}


/** Read a SolidWorks part as Mill features. The geometry kernel must be loaded. */
export async function importFeatures(bytes: Uint8Array): Promise<FeatureImport> {
  let imp: FeatureImporter;
  try {
    imp = new FeatureImporter(bytes);
  } catch (err: any) {
    return { features: [], failed: { name: "", reason: String(err?.message ?? err) }, target: 0, volume: 0, difference: 0, ok: false, notes: [] };
  }
  try {
    return await imp.run();
  } finally {
    imp.dispose();
  }
}

