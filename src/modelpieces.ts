// The pieces of a scaled model as printed: the mesh of each piece from the meshes of its parts, each part's mesh made
// lighter once; the parts hidden inside a piece left out, other than those that hold the seen parts together (skin.ts);
// the hardware and small parts that join others kept (meshed only where they may join two solids), bars set across
// narrow gaps, and rods that tie the parts still loose to the nearest part; the parts that still float free of a piece
// split off as loose pieces; a piece that needs much support cut across into flat slabs (support.ts), and a piece larger
// than the bed cut into sections; each piece laid on the bed on the side that needs the least support; and the pieces
// placed on plates in a 3MF file. The work runs in a worker (modelworker.ts), away from the window, with helpers on
// other cores where given (modelpool.ts).

import { FUSE_GAP, LAYER, LOOSE_SIZE, MODEL_DEFAULTS, MODEL_TOLERANCE, layDowns, layPiece, mayJoin, openFrom, openShare, pieceMesh, placedCorners, shellsOf, splitLoose, welded } from "./scaledmodel.ts";
import type { ModelItem, ModelOutline, ModelPiece, PieceInputs, ShellMesh, Stretch } from "./scaledmodel.ts";
import { shellBox, shellGroups, sweep, touchPairs } from "./touch.ts";
import { keepHidden, seenShells, shellVolumes } from "./skin.ts";
import type { ModelHelp } from "./modelpool.ts";
import { cutAcross, cutToFit } from "./cutmesh.ts";
import { lighten, lightenReady } from "./lighten.ts";
import { packPlates } from "./printcheck.ts";
import type { Mesh } from "./printcheck.ts";
import { to3MFPlateDeflated } from "./meshexport.ts";
import type { V3 } from "./model.ts";

/** The pieces to make, with what they need of the plan, in a form that crosses to a worker. */
export interface ModelJob {
  pieces: ModelPiece[];
  scale: number;
  wall: number;
  thick: [string, Stretch[]][];
  /**
   * The mesh of each part in its own frame, as shown or meshed again. The joiners of a piece may be missing: makePieces
   * asks for the meshes of those that may join two solids.
   */
  meshes: [string, Mesh][];
  /** The corners of the convex hull of each part inside an outline, in its own frame. */
  hulls: [string, Float32Array][];
  /** The room on the bed for one piece, and the steepest overhang that prints without support (degrees from the horizontal). */
  room: V3;
  angle: number;
  /** Parts closer than this at the model (mm) are joined by bars across the gap; zero for none. */
  fill: number;
  /** A part still loose and closer than this to the rest at the model (mm) is tied to the rest by rods; zero for none. */
  tie?: number;
  /** The parts that cannot be seen from outside their piece are left out, other than those that hold the rest together. */
  skin?: boolean;
  /** A piece that needs much support may be cut across into flat slabs that need less (support.ts). */
  slabs?: boolean;
  /** The scale bar, flat on the bed with its corner at the origin (scalebar.ts), placed on the plates after the pieces. */
  bar?: { name: string; mesh: Mesh; size: V3 };
}

/** A piece as made: its mesh on the bed, with its corner at the origin. */
export interface MadePiece {
  name: string;
  mesh: Mesh;
  size: V3;
  fits: boolean;
  loose: boolean;
}

/**
 * The steps of making a piece, as makePieces reports them: the meshes of the parts made lighter and placed, the parts
 * hidden inside the piece found, the solids found, the parts joined and the gaps filled, and the pieces laid on the bed
 * (cut into sections where too large).
 */
export type ModelStep = "mesh" | "skin" | "solids" | "join" | "lay";

/**
 * The pieces of the job, in order, each followed by the loose pieces that split off the piece; a piece larger than the
 * bed comes in sections that fit, and a piece cut across in slabs (cutmesh.ts). Also the number of parts in the loose
 * pieces shorter than LOOSE_SIZE, which are left out, the number of pieces cut with the sections they make, the number
 * of pieces cut across with the slabs they make, the number of hardware and small parts kept
 * where they join others, the number of bars across gaps, and the placements and outlines left out as hidden. `need`
 * gives the meshes of parts the job lacks: the joiners that may join two solids of a piece (mayJoin), asked for as the
 * piece is made. `progress` hears of each piece and each step of the piece as the step begins. `help`, where given, shares the work among helpers on other cores:
 * the lighter meshes of the parts and outlines, and the tests of a large piece (the parts seen, the solids, the parts
 * that touch, the buried triangles, the support of each way down). The pieces come out the same with help as without.
 */
export async function makePieces(
  job: ModelJob,
  progress?: (piece: number, of: number, step: ModelStep) => void,
  need?: (parts: string[]) => Promise<[string, Mesh][]>,
  help?: ModelHelp,
): Promise<{ made: MadePiece[]; dropped: number; cut: { pieces: number; sections: number }; slabbed: { pieces: number; slabs: number }; joined: number; bars: number; tied: { parts: number; rods: number }; hidden: { parts: number; outlines: number } }> {
  await lightenReady;
  const hulls = new Map(job.hulls);
  const plan: PieceInputs = { scale: job.scale, wall: job.wall, thick: new Map(job.thick), hullOf: (part) => hulls.get(part) ?? null };
  const raw = new Map(job.meshes);
  const tol = MODEL_TOLERANCE / job.scale;
  // Each part's mesh welded once, the first time a piece holds the part.
  const welds = new Map<string, Mesh>();
  const meshes = {
    get: (part: string): Mesh | undefined => {
      let m = welds.get(part);
      const r = raw.get(part);
      if (!m && r) welds.set(part, (m = welded(r)));
      return m;
    },
  };
  // The lighter mesh of each part and outline, made once: here, or by the helpers before the piece needs the mesh.
  const light = new Map<string, Mesh | null>();
  const lighter = (key: string, make: () => Mesh | null) => {
    if (light.has(key)) return light.get(key)!;
    const m = make();
    const l = m ? lighten(m, tol) : null;
    light.set(key, l);
    return l;
  };
  /** The help, while the helpers work; a helper that fails leaves the rest of the work to be done here. */
  let helping = help;
  const helped = async <T>(there: (h: ModelHelp) => Promise<T>, here: () => T): Promise<T> => {
    if (!helping) return here();
    try {
      return await there(helping);
    } catch {
      helping = undefined;
      return here();
    }
  };
  const large = (m: Mesh) => !!helping && m.indices.length / 3 >= helping.from;
  /** The lighter meshes of the parts and outlines not yet made, made by the helpers. */
  const prepare = async (items: ModelItem[], outlines: ModelOutline[]) => {
    if (!helping) return;
    const parts = [...new Set(items.map((i) => i.part))].filter((part) => !light.has(part) && raw.has(part));
    const outs = outlines.filter((o) => !light.has(`outline:${o.group}`));
    if (!parts.length && !outs.length) return;
    const got = await helped(
      (h) =>
        h.light(
          parts.map((part) => ({ key: part, mesh: raw.get(part)!, stretch: plan.thick.get(part) })),
          outs.map((o) => ({ key: `outline:${o.group}`, points: o.items.reduce((n, i) => n + (hulls.get(i.part)?.length ?? 0) / 3, 0), corners: () => placedCorners(o.items, plan.hullOf) })),
          { tol, scale: job.scale, wall: job.wall },
        ),
      () => [],
    );
    for (const [key, m] of got) light.set(key, m);
  };
  const made: MadePiece[] = [];
  const hidden = { parts: 0, outlines: 0 };
  /**
   * The piece without the shells hidden inside it, other than those that hold the seen shells together, with the solid
   * of each shell kept; null where the piece keeps every shell.
   */
  const skin = async (m: ShellMesh): Promise<{ mesh: ShellMesh; solids: number[] } | null> => {
    if (!job.skin || m.shells.length < 2) return null;
    say("skin");
    const big = large(m);
    const seen = big ? await helped((h) => h.seen(m, m.shells), () => seenShells(m, m.shells)) : seenShells(m, m.shells);
    const hide = Uint8Array.from(seen, (x) => Number(!(x > 0)));
    const shown = m.shells.flatMap((_, i) => (hide[i] ? [] : [i]));
    if (shown.length === m.shells.length || !shown.length) return null;
    // The solids of the seen shells alone, then the hidden shells that join them, from the pairs that touch.
    const subset = shown.map((i) => m.shells[i]);
    const among = big ? await helped((h) => h.groups(m, subset, FUSE_GAP), () => shellGroups(m, subset, FUSE_GAP)) : shellGroups(m, subset, FUSE_GAP);
    const group = new Int32Array(m.shells.length).fill(-1);
    shown.forEach((i, k) => (group[i] = among[k]));
    let pairs: ArrayLike<number> = new Int32Array(0);
    if (new Set(among).size > 1) {
      const boxes = m.shells.map((s) => shellBox(m, s));
      const near: number[] = [];
      sweep(boxes, FUSE_GAP, (i, j) => {
        if (hide[i] || hide[j]) near.push(i, j);
      });
      const want = Int32Array.from(near);
      pairs = big ? await helped((h) => h.touch(m, m.shells, want, FUSE_GAP), () => touchPairs(m, m.shells, boxes, FUSE_GAP, want)) : touchPairs(m, m.shells, boxes, FUSE_GAP, want);
    }
    const { keep, solids } = keepHidden(hide, group, pairs, shellVolumes(m, m.shells));
    const kept = m.shells.flatMap((_, i) => (hide[i] && !keep[i] ? [] : [i]));
    for (let i = 0; i < m.shells.length; i++) if (hide[i] && !keep[i]) hidden[m.shells[i].outline ? "outlines" : "parts"]++;
    return { mesh: shellsOf(m, kept, true), solids: kept.map((i) => solids[i]) };
  };
  let dropped = 0;
  let joined = 0;
  let bars = 0;
  const tied = { parts: 0, rods: 0 };
  const cut = { pieces: 0, sections: 0 };
  const slabbed = { pieces: 0, slabs: 0 };
  // The piece in hand and the step last reported, so that a step is reported once as the step begins.
  let current = 0;
  let last: ModelStep | null = null;
  const say = (step: ModelStep) => {
    if (step === last) return;
    last = step;
    progress?.(current, job.pieces.length, step);
  };
  /**
   * Lay a mesh on the bed under `name`. One larger than the bed is cut into sections, and one that needs much support may
   * be cut across into flat slabs (`slabbing`); each section or slab is split and laid again.
   */
  const lay = async (m: ShellMesh, name: string, loose: boolean, cutting = true, slabbing = true): Promise<void> => {
    say("lay");
    // The share of each triangle on the outer surface, found by the helpers for a large mesh of several shells.
    const found = m.shells.length > 1 && large(m) ? await helped(async (h) => { const b = await h.buried(m, m.shells, FUSE_GAP); return b ? openFrom(b) : null; }, () => undefined) : undefined;
    const open = found === undefined ? openShare(m) : found;
    // The support of each way down, planned by the helpers for a large mesh.
    const slabs = slabbing && !!job.slabs;
    const plans = large(m) ? await helped((h) => h.plan(m, m.shells, layDowns(m, open), job.angle, job.room, slabs), () => undefined) : undefined;
    const laid = layPiece(m, job.room, job.angle, open, slabs, plans);
    const cutUp = laid.cuts.length ? cutAcross(m, laid.down, laid.cuts) : [];
    if (cutUp.length > 1) {
      slabbed.pieces++;
      slabbed.slabs += cutUp.length;
      for (const [k, slab] of cutUp.entries()) await emit(slab, `${name}, slab ${k + 1} of ${cutUp.length}`, loose, cutting, undefined, laid.down);
      return;
    }
    const sections = laid.fits || !cutting ? [] : cutToFit(m, job.room);
    if (sections.length < 2) return void made.push({ name, mesh: laid.mesh, size: laid.size, fits: laid.fits, loose });
    cut.pieces++;
    cut.sections += sections.length;
    for (const [k, section] of sections.entries()) await emit(section, `${name}, section ${k + 1} of ${sections.length}`, loose, false);
  };
  /**
   * A piece, a section or a slab: the parts that float free of the rest print as loose pieces, unless shorter than
   * LOOSE_SIZE. `solids` are the solids of the shells other than joiners, where known. A slab, cut across with `across`
   * toward the bed, is not cut into slabs again; a loose bit of the slab thinner than a layer across the cut (a film
   * the cut shaves off a face) is left out.
   */
  const emit = async (m: ShellMesh, name: string, loose: boolean, cutting = true, solids?: number[], across?: V3): Promise<void> => {
    say("join");
    const split = splitLoose(m, job.fill, job.wall || MODEL_DEFAULTS.minWall, solids, { tie: job.tie ?? 0, across });
    joined += split.joined;
    bars += split.bars;
    tied.parts += split.tied;
    tied.rods += split.rods;
    await lay(split.main, name, loose, cutting, !across);
    for (const l of split.loose) {
      if (longest(l) < LOOSE_SIZE || (across && thickness(l, across) < LAYER)) {
        dropped += l.shells.length;
        continue;
      }
      const names = l.shells.map((x) => x.name);
      await lay(l, `${name}, loose: ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}`, true, cutting, !across);
    }
  };
  for (const [k, piece] of job.pieces.entries()) {
    current = k;
    last = null;
    say("mesh");
    // The piece without its joiners, then with the joiners that may join two of its solids, meshed only now. The parts
    // that still float free of the piece print as pieces of their own.
    await prepare(piece.items, piece.outlines);
    const whole = pieceMesh({ ...piece, joiners: [] }, plan, meshes, lighter);
    // The parts hidden inside the piece go, other than those that hold the rest together.
    const skinned = await skin(whole);
    const bare = skinned?.mesh ?? whole;
    say("solids");
    const solids = skinned?.solids ?? (large(bare) ? await helped((h) => h.groups(bare, bare.shells, FUSE_GAP), () => shellGroups(bare, bare.shells, FUSE_GAP)) : shellGroups(bare, bare.shells, FUSE_GAP));
    const joiners = mayJoin(bare, solids, piece.joiners ?? []);
    if (!joiners.length) {
      await emit(bare, piece.name, false, true, solids);
      continue;
    }
    const missing = [...new Set(joiners.map((i) => i.part))].filter((part) => !raw.has(part));
    if (missing.length && need) for (const [part, m] of await need(missing)) raw.set(part, m);
    await prepare(joiners, []);
    await emit(withJoiners(bare, pieceMesh({ ...piece, items: [], outlines: [], joiners }, plan, meshes, lighter)), piece.name, false, true, solids);
  }
  return { made, dropped, cut, slabbed, joined, bars, tied, hidden };
}

/** The mesh of a piece with the shells of its joiners after its own, as pieceMesh places them. */
function withJoiners(m: ShellMesh, joiners: ShellMesh): ShellMesh {
  if (!joiners.shells.length) return m;
  const positions = new Float32Array(m.positions.length + joiners.positions.length);
  positions.set(m.positions);
  positions.set(joiners.positions, m.positions.length);
  const indices = new Uint32Array(m.indices.length + joiners.indices.length);
  indices.set(m.indices);
  const base = m.positions.length / 3;
  for (let k = 0; k < joiners.indices.length; k++) indices[m.indices.length + k] = joiners.indices[k] + base;
  const shells = [...m.shells, ...joiners.shells.map((s) => ({ ...s, start: s.start + m.indices.length }))];
  return { positions, indices, shells };
}

/** The extent of a mesh along a direction of unit length. */
function thickness(m: Mesh, d: V3): number {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) {
    const s = m.positions[i] * d[0] + m.positions[i + 1] * d[1] + m.positions[i + 2] * d[2];
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return hi - lo;
}

/** The longest side of the box of a mesh along the axes. */
function longest(m: Mesh): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      if (m.positions[i + k] < lo[k]) lo[k] = m.positions[i + k];
      if (m.positions[i + k] > hi[k]) hi[k] = m.positions[i + k];
    }
  return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * The 3MF file of the pieces, placed on as many plates of the bed's size as they take, each piece kept as separate
 * shells; and the number of plates. Plates stand side by side, 20 mm apart.
 */
export async function modelFile(made: MadePiece[], bed: [number, number], title: string): Promise<{ data: ArrayBuffer; plates: number }> {
  const objects = made.map((m) => ({ name: m.name, mesh: m.mesh, size: [m.size[0], m.size[1]] as [number, number], welded: true }));
  const spots = packPlates(objects.map((o) => o.size), bed);
  const items = spots.map((s, k) => ({ object: k, x: s.x + s.plate * (bed[0] + 20), y: s.y, turned: s.turned }));
  return { data: await to3MFPlateDeflated(objects, items, title), plates: Math.max(...spots.map((s) => s.plate)) + 1 };
}
