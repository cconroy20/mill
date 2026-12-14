// The pieces of a scaled model as printed: the mesh of each piece from the meshes of its parts, each part's mesh made
// lighter once; the hardware and small parts that join others kept (meshed only where they may join two solids), and
// bars set across narrow gaps; the parts that still float free of a piece split off as loose pieces; a piece larger
// than the bed cut into sections; each piece laid on the bed; and the pieces placed on plates in a 3MF file. The work
// runs in a worker (modelworker.ts), away from the window.

import { FUSE_GAP, LOOSE_SIZE, MODEL_DEFAULTS, MODEL_TOLERANCE, layPiece, mayJoin, pieceMesh, splitLoose, welded } from "./scaledmodel.ts";
import type { ModelItem, ModelPiece, PieceInputs, ShellMesh, Stretch } from "./scaledmodel.ts";
import { shellGroups } from "./touch.ts";
import { cutToFit } from "./cutmesh.ts";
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
 * The pieces of the job, in order, each followed by the loose pieces that split off the piece; a piece larger than the
 * bed comes in sections that fit (cutmesh.ts). Also the number of parts in the loose pieces shorter than LOOSE_SIZE,
 * which are left out, the number of pieces cut with the sections they make, the number of hardware and small parts kept
 * where they join others, and the number of bars across gaps. `need` gives the meshes of parts the job lacks: the
 * joiners that may join two solids of a piece (mayJoin), asked for as the piece is made.
 */
export async function makePieces(
  job: ModelJob,
  progress?: (piece: number, of: number) => void,
  need?: (parts: string[]) => Promise<[string, Mesh][]>,
): Promise<{ made: MadePiece[]; dropped: number; cut: { pieces: number; sections: number }; joined: number; bars: number }> {
  await lightenReady;
  const hulls = new Map(job.hulls);
  const plan: PieceInputs = { scale: job.scale, wall: job.wall, thick: new Map(job.thick), hullOf: (part) => hulls.get(part) ?? null };
  const raw = new Map(job.meshes);
  // Each part's mesh welded once, the first time a piece holds the part.
  const meshes = new Map<string, Mesh>();
  const weld = (list: ModelItem[]) => {
    for (const i of list) if (!meshes.has(i.part) && raw.has(i.part)) meshes.set(i.part, welded(raw.get(i.part)!));
  };
  const light = new Map<string, Mesh>();
  const lighter = (key: string, m: Mesh) => {
    let l = light.get(key);
    if (!l) light.set(key, (l = lighten(m, MODEL_TOLERANCE / job.scale)));
    return l;
  };
  const made: MadePiece[] = [];
  let dropped = 0;
  let joined = 0;
  let bars = 0;
  const cut = { pieces: 0, sections: 0 };
  /** Lay a mesh on the bed under `name`; one larger than the bed is cut into sections, each split and laid again. */
  const lay = (m: ShellMesh, name: string, loose: boolean, cutting = true) => {
    const laid = layPiece(m, job.room, job.angle);
    const sections = laid.fits || !cutting ? [] : cutToFit(m, job.room);
    if (sections.length < 2) return void made.push({ name, mesh: laid.mesh, size: laid.size, fits: laid.fits, loose });
    cut.pieces++;
    cut.sections += sections.length;
    for (const [k, section] of sections.entries()) emit(section, `${name}, section ${k + 1} of ${sections.length}`, loose, false);
  };
  /**
   * A piece or a section: the parts that float free of the rest print as loose pieces, unless shorter than LOOSE_SIZE.
   * `solids` are the solids of the shells other than joiners, where known.
   */
  const emit = (m: ShellMesh, name: string, loose: boolean, cutting = true, solids?: number[]) => {
    const split = splitLoose(m, job.fill, job.wall || MODEL_DEFAULTS.minWall, solids);
    joined += split.joined;
    bars += split.bars;
    lay(split.main, name, loose, cutting);
    for (const l of split.loose) {
      if (longest(l) < LOOSE_SIZE) {
        dropped += l.shells.length;
        continue;
      }
      const names = l.shells.map((x) => x.name);
      lay(l, `${name}, loose: ${names[0]}${names.length > 1 ? ` and ${names.length - 1} more` : ""}`, true, cutting);
    }
  };
  for (const [k, piece] of job.pieces.entries()) {
    progress?.(k, job.pieces.length);
    // The piece without its joiners, then with the joiners that may join two of its solids, meshed only now. The parts
    // that still float free of the piece print as pieces of their own.
    weld(piece.items);
    const bare = pieceMesh({ ...piece, joiners: [] }, plan, meshes, lighter);
    const solids = shellGroups(bare, bare.shells, FUSE_GAP);
    const joiners = mayJoin(bare, solids, piece.joiners ?? []);
    if (!joiners.length) {
      emit(bare, piece.name, false, true, solids);
      continue;
    }
    const missing = [...new Set(joiners.map((i) => i.part))].filter((part) => !raw.has(part));
    if (missing.length && need) for (const [part, m] of await need(missing)) raw.set(part, m);
    weld(joiners);
    emit(pieceMesh({ ...piece, joiners }, plan, meshes, lighter), piece.name, false, true, solids);
  }
  return { made, dropped, cut, joined, bars };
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
