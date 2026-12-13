// Cuts of circles made into Hole features: the pass behind Tools > Identify Holes, which also runs when a SolidWorks
// part opens as features with File > Identify Holes on Import checked.
//
// A cut becomes holes when it runs one way from a flat face or a plane, blind, through all or up to next, and its
// profile holds only circles that stand apart, none wider than the clearance hole of the largest screw in the hole
// tables. Each diameter of the profile becomes one Hole feature in the place of the cut, and a blind hole keeps the
// flat bottom of the cut. A blind cut that leaves no floor in the part comes out of the part, so its holes go through.
// The holes start on the face of the profile, or on the plane of the profile where a hole on the face would change the
// part. The profile goes too, unless another feature uses the profile. A later feature that names a face or an edge of
// the cut (a chamfer on the rim of a hole, a profile on the floor) names the face of the hole in its place instead. The
// part must come out the same, face for face: a cut whose holes would change the part stays a cut.

import type { BuildResult } from "./engine.ts";
import type { ExtrudeFeature, FaceSig, Feature, Frame, HoleFeature, HoleFit, SketchFeature, V2, V3 } from "./model.ts";
import { dist, patternSources, faceFrame, newId, nextName, scale, toLocal, toWorld } from "./model.ts";
import { defaultHole, HOLE_STANDARDS } from "./holes.ts";
import { cmp3 } from "./naming.ts";

/**
 * Where the faces of a cut of circles go among the faces of its holes, each as [hole, position]: the wall of the circle
 * at each profile index, and the floors (and start caps) in the order naming.ts numbers them, by the place of their
 * centers (cmp3).
 */
interface Naming {
  side: Record<number, [number, number]>;
  floors: [number, number][];
}

/** One cut and the Hole features that take its place. */
export interface CutHoles {
  cut: string;
  sketch: string;
  holes: HoleFeature[];
  /** Holes to try in turn when `holes` change the part: blind in place of through, then on the plane of the profile. */
  others?: HoleFeature[][];
  /** The profile is used by the cut only, so the profile goes with the cut. */
  dropSketch: boolean;
  naming: Naming;
}

/** The widest clearance hole of the screw sizes in the hole tables, mm. */
const WIDEST = Math.max(...HOLE_STANDARDS.flatMap((s) => s.sizes.flatMap((z) => Object.values(z.clearance).filter((v): v is number => v !== undefined))));

/** The screw size of a round hole: the size and fit whose clearance hole has the diameter, else the nearest size. */
export function standardSize(d: number, inchFirst = false): { standard: "iso" | "inch"; size: string; fit: HoleFit; exact: boolean } {
  const order = inchFirst ? [...HOLE_STANDARDS].reverse() : HOLE_STANDARDS;
  for (const st of order)
    for (const z of st.sizes)
      for (const fit of st.fits) if (Math.abs((z.clearance[fit] ?? Infinity) - d) < 5e-3) return { standard: st.id, size: z.id, fit, exact: true };
  // No clearance hole has the diameter: the size whose clearance or tap drill comes nearest, keeping the diameter.
  let best = { standard: order[0].id, size: order[0].sizes[0].id, err: Infinity };
  for (const st of order)
    for (const z of st.sizes)
      for (const v of [...Object.values(z.clearance), z.tapDrill]) if (v !== undefined && Math.abs(v - d) < best.err) best = { standard: st.id, size: z.id, err: Math.abs(v - d) };
  return { standard: best.standard, size: best.size, fit: "normal", exact: false };
}

/** Snap away rounding noise, and -0. */
const tidy = (x: number): number => Math.round(x * 1e9) / 1e9 || 0;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The number of faces of a build that the end of a cut made: the floors of the cut, named `<id>.end` (naming.ts). */
export function floorsOf(result: BuildResult, cut: string): number {
  const floor = new RegExp(`^${escape(cut)}\\.end(#\\d+)?$`);
  return result.faces.filter((q) => q.name && floor.test(q.name)).length;
}

/**
 * The cuts of `list` that can become holes, each with its Hole features. `frameOf` gives the frame of a profile where
 * the features are built (before an Orient moves the part), or null to leave that cut alone. `floors` gives the number
 * of floors a cut left in the part: a blind cut with none comes out of the part, so the holes go through, up to the
 * far side of the material they meet first, with blind holes in reserve.
 */
export function planCutHoles(
  list: Feature[],
  frameOf: (sk: SketchFeature) => Frame | null,
  inchFirst = false,
  skipped?: { cut: string; why: string }[],
  floors?: (cut: string) => number,
): CutHoles[] {
  const byId = new Map(list.map((g) => [g.id, g]));
  const text = new Map(list.map((g) => [g.id, JSON.stringify(g)]));
  const plans: CutHoles[] = [];
  const skip = (cut: string, why: string): void => void skipped?.push({ cut, why });
  for (const g of list) {
    if (g.type !== "extrude" || g.op !== "cut" || g.suppressed) continue;
    const f = g as ExtrudeFeature;
    const sk = byId.get(f.sketch);
    if (sk?.type !== "sketch" || sk.suppressed) continue;
    const shapes = sk.profiles.map((p, i) => ({ p, i })).filter((q) => !q.p.construction);
    if (!shapes.length || shapes.some((q) => q.p.type !== "circle")) continue;
    if (f.symmetric || f.distance2 !== undefined || f.upToFace || f.along || f.taper || f.newBody || (!f.throughAll && !(f.distance > 0))) {
      skip(f.id, "end");
      continue;
    }
    if (Object.keys(f.exprs ?? {}).some((k) => k !== "distance") || shapes.some((q) => Object.keys(q.p.exprs ?? {}).length)) {
      skip(f.id, "expressions");
      continue;
    }
    if (shapes.some((q) => q.p.type === "circle" && !(q.p.r > 0 && 2 * q.p.r <= WIDEST + 1e-6))) {
      skip(f.id, "wide");
      continue;
    }
    const circles = shapes.map((q) => ({ ...(q.p as { x: number; y: number; r: number }), i: q.i }));
    // Circles that overlap or nest make one region, or a ring: not holes.
    let apart = true;
    for (let i = 0; i < circles.length && apart; i++)
      for (let j = i + 1; j < circles.length; j++)
        if (Math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y) < circles[i].r + circles[j].r - 1e-9) {
          apart = false;
          break;
        }
    if (!apart) {
      skip(f.id, "overlap");
      continue;
    }
    const frame = frameOf(sk);
    if (!frame) {
      skip(f.id, "frame");
      continue;
    }
    // The holes run into the part against the outward normal of the face or plane they start on.
    const out = f.flip ? scale(frame.n, -1) : frame.n;
    // On the face of the profile when the cut starts on that face; else, or when a hole on the face (whose tool starts
    // above the face) changes the part, on the plane of the profile.
    const onFace = sk.plane.kind === "face" && !f.flip;
    const plane: FaceSig = { c: frame.o.map(tidy) as FaceSig["c"], n: out.map(tidy) as FaceSig["n"] };
    // Other features may use the cut only as the source of a pattern or mirror. A feature that names a face or an edge
    // of the cut must name only faces the holes make.
    const self = `"${f.id}"`;
    const named = new RegExp(`(?<![A-Za-z0-9_-])${escape(f.id)}\\.`);
    let sources = 0;
    let blocked = "";
    const users: Feature[] = [];
    for (const h of list) {
      if (h.id === f.id || h.id === sk.id) continue;
      const t = text.get(h.id)!;
      if (named.test(t)) users.push(h);
      if (t.includes(self)) {
        if ((h.type === "pattern" ? patternSources(h).includes(f.id) : h.type === "mirror" && h.source === f.id)) sources++;
        else blocked = `used by ${h.type}`;
      }
      if (blocked) break;
    }
    if (blocked) {
      skip(f.id, blocked);
      continue;
    }
    const groups = new Map<string, { r: number; at: V3[] }>();
    const side: Record<number, [number, number]> = {};
    const where: [number, number][] = [];
    for (const c of circles) {
      const key = c.r.toFixed(6);
      if (!groups.has(key)) groups.set(key, { r: c.r, at: [] });
      const grp = groups.get(key)!;
      const at: [number, number] = [[...groups.keys()].indexOf(key), grp.at.length];
      side[c.i] = at;
      where.push(at);
      grp.at.push(toWorld(frame, [c.x, c.y]));
    }
    const centers = circles.map((c) => toWorld(frame, [c.x, c.y]));
    const naming: Naming = { side, floors: circles.map((_, j) => j).sort((a, b) => cmp3(centers[a], centers[b])).map((j) => where[j]) };
    const dummy = [...groups.keys()].map((_, g) => ({ id: `h${g}` }));
    const lost = users.find((h) => carried(h, renamer(f.id, naming, dummy)) === null);
    if (lost) {
      skip(f.id, `names a hole does not make, in ${lost.type}`);
      continue;
    }
    // A pattern or mirror repeats one feature: the cut must become one Hole.
    if (sources && groups.size > 1) {
      skip(f.id, "repeated with diameters");
      continue;
    }
    const make = (through: boolean, face: FaceSig, fromPlane: boolean): HoleFeature[] => [...groups.values()].map((grp) => {
      const d = tidy(2 * grp.r);
      const hf = faceFrame(face);
      const std = standardSize(d, inchFirst);
      return {
        ...defaultHole("simple", std.standard, std.size, std.fit),
        id: newId("ho"),
        type: "hole",
        name: "Hole",
        face,
        ...(fromPlane ? { fromPlane: true } : {}),
        positions: grp.at.map((p) => toLocal(hf, p).map(tidy) as V2),
        diameter: d,
        throughAll: through,
        ...((f.throughAll && f.upToNext) || (through && !f.throughAll) ? { upToNext: true } : {}),
        depth: f.distance > 0 ? tidy(f.distance) : 1,
        ...(through ? {} : { flatBottom: true }),
        ...(std.exact ? {} : { custom: true }),
        ...(f.bodies ? { bodies: [...f.bodies] } : {}),
        ...(!through && f.exprs?.distance ? { exprs: { depth: f.exprs.distance } } : {}),
      } as HoleFeature;
    });
    const exits = !f.throughAll && floors?.(f.id) === 0;
    const ends = exits ? [true, false] : [!!f.throughAll];
    const variants: HoleFeature[][] = [];
    if (onFace) for (const through of ends) variants.push(make(through, (sk.plane as { sig: FaceSig }).sig, false));
    for (const through of ends) variants.push(make(through, plane, true));
    const dropSketch = !list.some((h) => h.id !== f.id && h.id !== sk.id && text.get(h.id)!.includes(`"${sk.id}"`));
    plans.push({ cut: f.id, sketch: sk.id, holes: variants[0], ...(variants.length > 1 ? { others: variants.slice(1) } : {}), dropSketch, naming });
  }
  return plans;
}

/** The list with the cuts of `plans` made into their holes. The list given is not changed. */
export function applyCutHoles(list: Feature[], plans: CutHoles[]): Feature[] {
  const out: Feature[] = JSON.parse(JSON.stringify(list));
  for (const p of plans) {
    const k = out.findIndex((g) => g.id === p.cut);
    if (k < 0) continue;
    const holes: HoleFeature[] = JSON.parse(JSON.stringify(p.holes));
    // A hole on the face of the profile takes the face as the profile now names the face: a cut made into holes
    // before this one may have renamed the face.
    const sk = out.find((g) => g.id === p.sketch);
    if (sk?.type === "sketch" && sk.plane.kind === "face") for (const h of holes) if (!h.fromPlane) h.face = { ...sk.plane.sig };
    out.splice(k, 1);
    holes.forEach((h, i) => {
      h.name = nextName(out, "Hole");
      out.splice(k + i, 0, h);
    });
    if (p.dropSketch) {
      const s = out.findIndex((g) => g.id === p.sketch);
      if (s >= 0) out.splice(s, 1);
    }
    for (const g of out) {
      if (g.type === "pattern" && g.sources) g.sources = g.sources.map((id) => (id === p.cut ? holes[0].id : id));
      if ((g.type === "pattern" || g.type === "mirror") && g.source === p.cut) g.source = holes[0].id;
    }
    // Names of faces and edges of the cut become names of the faces of the holes.
    const rename = renamer(p.cut, p.naming, holes);
    for (let i = 0; i < out.length; i++) if (!holes.includes(out[i] as HoleFeature)) out[i] = carried(out[i], rename) ?? out[i];
  }
  return out;
}

/**
 * A rename of the names a cut gave its faces (naming.ts) to the names the faces of `holes` take in the same places:
 * the wall of profile circle p (`<cut>.s<p>.0`) to the wall of its hole (`<hole>.h<k>.1`), a floor (`<cut>.end`, with
 * `#j` when the cut has several circles) to the flat bottom (`.h<k>.2`) and a start cap to the top (`.h<k>.0`). Marks
 * that later steps add after a name (#, @, ~) stay. The faces of an edge name are put in order again. Null for a name
 * the rename cannot carry: another face of the cut, or an edge beside a face whose own name holds an edge.
 */
function renamer(cut: string, naming: Naming, holes: { id: string }[]): (s: string) => string | null {
  const source = `(?<![A-Za-z0-9_-])${escape(cut)}\\.([^#|@~:]*)`;
  const has = new RegExp(source);
  const many = naming.floors.length > 1;
  const face = (s: string): string | null => {
    let out = "";
    let at = 0;
    for (const m of s.matchAll(new RegExp(source, "g"))) {
      out += s.slice(at, m.index);
      at = m.index! + m[0].length;
      const wall = /^s(\d+)\.0$/.exec(m[1]);
      let place: [number, number] | undefined;
      let seg: number;
      if (wall) {
        place = naming.side[Number(wall[1])];
        seg = 1;
      } else if (m[1] === "end" || m[1] === "start") {
        seg = m[1] === "end" ? 2 : 0;
        if (many) {
          const j = /^#(\d+)/.exec(s.slice(at));
          if (!j) return null;
          at += j[0].length;
          place = naming.floors[Number(j[1])];
        } else place = naming.floors[0];
      } else return null;
      if (!place) return null;
      out += `${holes[place[0]].id}.h${place[1]}.${seg}`;
    }
    return out + s.slice(at);
  };
  return (s: string): string | null => {
    if (!has.test(s)) return s;
    const bars = s.split("|").length - 1;
    if (bars === 0) return face(s);
    if (bars > 1) return null;
    // An edge "a|b", or the face a fillet or chamfer makes along one ("f1.f:a|b").
    const along = /^(.*\.(?:f|cap):)([^|]*)\|([^|]*)$/.exec(s);
    const [head, a0, b0] = along ? [along[1], along[2], along[3]] : ["", ...s.split("|")];
    if (has.test(head)) return null;
    const a = face(a0);
    const b = face(b0);
    if (a === null || b === null) return null;
    return head + (a < b ? `${a}|${b}` : `${b}|${a}`);
  };
}

/** A copy of `v` with each string (and key) renamed; null when a name cannot be carried. */
function carried<T>(v: T, rename: (s: string) => string | null): T | null {
  const walk = (x: any): any => {
    if (typeof x === "string") {
      const y = rename(x);
      if (y === null) throw lostName;
      return y;
    }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [walk(k), walk(y)]));
    return x;
  };
  try {
    return walk(v);
  } catch (err) {
    if (err === lostName) return null;
    throw err;
  }
}
const lostName = new Error("a name the holes do not make");

/**
 * True when two builds hold the same solid: the same volume and area, and the same faces, matched one to one by area
 * and center. A hole that lands elsewhere, runs deeper or takes material the cut left fails the match.
 */
export function sameSolid(a: BuildResult, b: BuildResult): boolean {
  if (!a.bbox || !b.bbox || !a.mesh || !b.mesh) return false;
  const size = Math.max(1, dist(a.bbox.min, a.bbox.max));
  const rel = (x: number, y: number, t: number) => Math.abs(x - y) <= t * Math.max(1, Math.abs(x), Math.abs(y));
  if (!rel(a.volume, b.volume, 1e-6) || !rel(a.area, b.area, 1e-6)) return false;
  if (a.faces.length !== b.faces.length || dist(a.bbox.min, b.bbox.min) > 1e-6 * size || dist(a.bbox.max, b.bbox.max) > 1e-6 * size) return false;
  const left = [...a.faces].sort((p, q) => p.area - q.area);
  const used = new Array<boolean>(left.length).fill(false);
  for (const f of b.faces) {
    let hit = -1;
    for (let i = 0; i < left.length; i++) {
      if (used[i]) continue;
      const g = left[i];
      if (g.area > f.area * (1 + 1e-6) + 1e-9) break;
      if (g.planar === f.planar && rel(g.area, f.area, 1e-6) && dist(g.c, f.c) <= 1e-6 * size) {
        hit = i;
        break;
      }
    }
    if (hit < 0) return false;
    used[hit] = true;
  }
  return true;
}

/** True when `after` shows no error that `before` did not. */
const noNewErrors = (before: BuildResult, after: BuildResult): boolean => Object.keys(after.errors).every((id) => id in before.errors);

/**
 * Make the cuts of `list` into holes wherever the part comes out the same. `before` is the build of `list` as it
 * stands; `build` builds a list. All the cuts are tried at once; when the part changes, each half of them is tried
 * on its own, and so on down to the single cut that changes the part, which stays a cut.
 */
export async function identifyHoles(
  list: Feature[],
  before: BuildResult,
  frameOf: (sk: SketchFeature) => Frame | null,
  build: (list: Feature[]) => Promise<BuildResult | null>,
  inchFirst = false,
): Promise<{ list: Feature[]; result: BuildResult; made: { cut: string; holes: string[] }[]; kept: string[] }> {
  const plans = planCutHoles(list, frameOf, inchFirst, undefined, (cut) => floorsOf(before, cut));
  let current = list;
  let result = before;
  const made: { cut: string; holes: string[] }[] = [];
  const kept: string[] = [];
  const attempt = async (set: CutHoles[]): Promise<void> => {
    const next = applyCutHoles(current, set);
    const r = await build(next);
    if (r && noNewErrors(before, r) && sameSolid(before, r)) {
      current = next;
      result = r;
      made.push(...set.map((p) => ({ cut: p.cut, holes: p.holes.map((h) => h.id) })));
      return;
    }
    if (!r) throw new Error("The part could not be built");
    if (set.length === 1) {
      const [next, ...rest] = set[0].others ?? [];
      if (next) return attempt([{ ...set[0], holes: next, others: rest }]);
      kept.push(set[0].cut);
      return;
    }
    const half = Math.ceil(set.length / 2);
    await attempt(set.slice(0, half));
    await attempt(set.slice(half));
  };
  if (plans.length) await attempt(plans);
  return { list: current, result, made, kept };
}
