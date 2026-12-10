// Cuts of circles made into Hole features: the pass behind Tools > Identify Holes, which also runs when a SolidWorks
// part opens as features with File > Identify Holes on Import checked.
//
// A cut becomes holes when it runs one way from a flat face or a plane, blind, through all or up to next, and its
// profile holds only circles that stand apart, none wider than the clearance hole of the largest screw in the hole
// tables. Each diameter of the profile becomes one Hole feature in the place of the cut, and a blind hole keeps the
// flat bottom of the cut. The profile goes too, unless another feature uses the profile. The part must come out the
// same, face for face: a cut whose holes would change the part stays a cut.

import type { BuildResult } from "./engine.ts";
import type { ExtrudeFeature, FaceSig, Feature, Frame, HoleFeature, HoleFit, SketchFeature, V2 } from "./model.ts";
import { dist, faceFrame, newId, nextName, scale, toLocal, toWorld } from "./model.ts";
import { defaultHole, HOLE_STANDARDS } from "./holes.ts";

/** One cut and the Hole features that take its place. */
export interface CutHoles {
  cut: string;
  sketch: string;
  holes: HoleFeature[];
  /** The profile is used by the cut only, so the profile goes with the cut. */
  dropSketch: boolean;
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

/**
 * The cuts of `list` that can become holes, each with its Hole features. `frameOf` gives the frame of a profile where
 * the features are built (before an Orient moves the part), or null to leave that cut alone.
 */
export function planCutHoles(list: Feature[], frameOf: (sk: SketchFeature) => Frame | null, inchFirst = false, skipped?: { cut: string; why: string }[]): CutHoles[] {
  const byId = new Map(list.map((g) => [g.id, g]));
  const text = new Map(list.map((g) => [g.id, JSON.stringify(g)]));
  const plans: CutHoles[] = [];
  const skip = (cut: string, why: string): void => void skipped?.push({ cut, why });
  for (const g of list) {
    if (g.type !== "extrude" || g.op !== "cut" || g.suppressed) continue;
    const f = g as ExtrudeFeature;
    const sk = byId.get(f.sketch);
    if (sk?.type !== "sketch" || sk.suppressed) continue;
    const shapes = sk.profiles.filter((p) => !p.construction);
    if (!shapes.length || shapes.some((p) => p.type !== "circle")) continue;
    if (f.symmetric || f.distance2 !== undefined || f.upToFace || f.along || f.taper || f.newBody || (!f.throughAll && !(f.distance > 0))) {
      skip(f.id, "end");
      continue;
    }
    if (Object.keys(f.exprs ?? {}).some((k) => k !== "distance") || shapes.some((p) => Object.keys(p.exprs ?? {}).length)) {
      skip(f.id, "expressions");
      continue;
    }
    if (shapes.some((p) => p.type === "circle" && !(p.r > 0 && 2 * p.r <= WIDEST + 1e-6))) {
      skip(f.id, "wide");
      continue;
    }
    const circles = shapes as { x: number; y: number; r: number }[];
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
    const onFace = sk.plane.kind === "face" && !f.flip;
    const face: FaceSig = onFace ? (sk.plane as { sig: FaceSig }).sig : { c: frame.o.map(tidy) as FaceSig["c"], n: out.map(tidy) as FaceSig["n"] };
    const hf = faceFrame(face);
    // Other features may use the cut only as the source of a pattern or mirror, and no feature may name a face or
    // an edge that the cut made: the faces of a hole carry other names.
    const self = `"${f.id}"`;
    const named = new RegExp(`(?<![A-Za-z0-9_-])${escape(f.id)}\\.`);
    let sources = 0;
    let blocked = "";
    for (const h of list) {
      if (h.id === f.id || h.id === sk.id) continue;
      const t = text.get(h.id)!;
      if (named.test(t)) blocked = `faces named by ${h.type}`;
      else if (t.includes(self)) {
        if ((h.type === "pattern" || h.type === "mirror") && h.source === f.id) sources++;
        else blocked = `used by ${h.type}`;
      }
      if (blocked) break;
    }
    if (blocked) {
      skip(f.id, blocked);
      continue;
    }
    const groups = new Map<string, { r: number; at: V2[] }>();
    for (const c of circles) {
      const key = c.r.toFixed(6);
      const grp = groups.get(key) ?? { r: c.r, at: [] };
      grp.at.push(toLocal(hf, toWorld(frame, [c.x, c.y])).map(tidy) as V2);
      groups.set(key, grp);
    }
    // A pattern or mirror repeats one feature: the cut must become one Hole.
    if (sources && groups.size > 1) {
      skip(f.id, "repeated with diameters");
      continue;
    }
    const holes: HoleFeature[] = [];
    for (const grp of groups.values()) {
      const d = 2 * grp.r;
      const std = standardSize(d, inchFirst);
      holes.push({
        ...defaultHole("simple", std.standard, std.size, std.fit),
        id: newId("ho"),
        type: "hole",
        name: "Hole",
        face,
        ...(onFace ? {} : { fromPlane: true }),
        positions: grp.at,
        diameter: d,
        throughAll: !!f.throughAll,
        ...(f.throughAll && f.upToNext ? { upToNext: true } : {}),
        depth: f.distance > 0 ? f.distance : 1,
        ...(f.throughAll ? {} : { flatBottom: true }),
        ...(std.exact ? {} : { custom: true }),
        ...(f.bodies ? { bodies: [...f.bodies] } : {}),
        ...(!f.throughAll && f.exprs?.distance ? { exprs: { depth: f.exprs.distance } } : {}),
      } as HoleFeature);
    }
    const dropSketch = !list.some((h) => h.id !== f.id && h.id !== sk.id && text.get(h.id)!.includes(`"${sk.id}"`));
    plans.push({ cut: f.id, sketch: sk.id, holes, dropSketch });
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
    out.splice(k, 1);
    holes.forEach((h, i) => {
      h.name = nextName(out, "Hole");
      out.splice(k + i, 0, h);
    });
    if (p.dropSketch) {
      const s = out.findIndex((g) => g.id === p.sketch);
      if (s >= 0) out.splice(s, 1);
    }
    for (const g of out) if ((g.type === "pattern" || g.type === "mirror") && g.source === p.cut) g.source = holes[0].id;
  }
  return out;
}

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
  const plans = planCutHoles(list, frameOf, inchFirst);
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
