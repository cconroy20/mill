// A scaled model of an assembly for 3D printing: the assembly made small enough for the print bed, as one print piece
// or as one piece for each sub-assembly at the top. Parts too small to print at the scale are left out with the
// hardware, a part thinner than a printed wall is stretched along its thin directions to the thickness of the wall, and
// a sub-assembly too small to show its parts prints as a solid outline (the convex hull of its parts). The parts of a
// piece stay separate closed shells that overlap where the parts touch; the slicer joins the shells of one object as it
// slices, so the model needs no boolean operations. Parts held to a piece only by hardware float free once the hardware
// is gone and print as loose pieces, unless kept by the hardware or the small parts that join them (kept where they
// join parts that would otherwise print apart), by small bars across a narrow gap, or by rods tied to the nearest part.
// A piece lies on the side that needs the least support, judged on the outer surface of the joined shells. Pure module:
// works on the meshes of the parts.

import type { Quat } from "./assembly.ts";
import { rotate } from "./assembly.ts";
import { convexHull } from "./hull.ts";
import { buriedFaces, closestPlaces, nearPoints, shellBox, shellGroups, sweep, touchingPairs } from "./touch.ts";
import type { Shell } from "./touch.ts";
import { principal } from "./massprops.ts";
import type { Tensor6 } from "./massprops.ts";
import type { V3 } from "./model.ts";
import { bedFrame, fitsBed, onBed, overhangArea } from "./printcheck.ts";
import { slabCuts, supportProfile } from "./support.ts";
import type { Mesh } from "./printcheck.ts";

export interface ModelSettings {
  /** The scale is the largest at which each piece fits the build volume; otherwise the model is printed at 1:ratio. */
  fit: boolean;
  ratio: number;
  /** A part whose longest side at the scale of the model is shorter than this is left out, mm. */
  minSize: number;
  /** A part thinner than `minWall` at the scale of the model is stretched to that thickness along its thin directions. */
  thicken: boolean;
  minWall: number;
  /** Bought parts other than hardware (a motor, a rail) stay in the model. Hardware is left out, unless it joins parts. */
  bought: boolean;
  /** Hardware, and parts too small for the model, stay where they join parts that would otherwise print apart. */
  joiners: boolean;
  /** Parts that would otherwise print apart are joined by small bars across a gap narrower than `gap` at the scale of the model, mm. */
  fill: boolean;
  gap: number;
  /** A part that would still print apart is tied to the nearest part by rods, where closer than `reach` at the scale of the model, mm. */
  tie: boolean;
  reach: number;
  /** One piece, or one piece for each sub-assembly at the top (the parts outside a sub-assembly make one more). */
  pieces: "whole" | "groups";
  /** A sub-assembly narrower than `outlineSize` at the scale of the model prints as a solid outline of its parts. */
  outline: boolean;
  outlineSize: number;
  /** The parts that cannot be seen from outside their piece are left out, other than those that hold the rest together (skin.ts). */
  skin: boolean;
  /** A piece that needs much support may be cut across into flat slabs that need less (support.ts). */
  slabs: boolean;
  /** A scale bar prints with the pieces, its band at most `barFraction` of the width of the bed (scalebar.ts). */
  bar: boolean;
  barFraction: number;
}

/**
 * Defaults. minSize and minWall are the smallest feature (2 mm) and the thinnest wall (0.8 mm) that print reliably by
 * fused deposition (Protolabs, "Design Rules for 3D Printing", the same source as PRINT_DEFAULTS in printers.ts).
 */
/**
 * outlineSize, 5 mm, is a convention of this program: a sub-assembly that narrow holds parts of a millimeter or less.
 * gap, 0.4 mm, is a convention of this program: approximately one printed line (0.42 mm from a 0.4 mm nozzle), a gap
 * that the lines on either side come close to closing as they print.
 * reach, 30 mm, is a convention of this program: a rod that long at the widest (TIE_WIDTH) holds a small part firmly.
 * barFraction, one half, is a convention of this program: a bar long enough to read, short enough to share a plate.
 */
export const MODEL_DEFAULTS: ModelSettings = { fit: true, ratio: 20, minSize: 2, thicken: true, minWall: 0.8, bought: true, joiners: true, fill: true, gap: 0.4, tie: true, reach: 30, pieces: "whole", outline: true, outlineSize: 5, skin: true, slabs: false, bar: true, barFraction: 0.5 };

/**
 * An outline stands for a sub-assembly only if it is compact: the volume of the hull at most this many times the
 * volume of the parts inside (a convention of this program). A cable that bends round a corner, or parts spread
 * thinly over a wide area, keep their parts.
 */
export const OUTLINE_FILL = 8;

/**
 * The mesh of a part in the model: the largest distance between the mesh and the surface at the scale of the model,
 * mm, and the largest angle between neighboring facets, radians. A convention of this program: an eighth of the width
 * of one printed line (0.42 mm, PRINT_DEFAULTS.lineWidth), and a facet for each 30 degrees of a small round.
 */
export const MODEL_TOLERANCE = 0.05;
export const MODEL_ANGLE = 0.5;

/**
 * The chord tolerance at which to mesh a part again for a model at scale `s`, mm at full size, or null where the mesh
 * the assembly shows serves as it is. The mesh shown lies within a thousandth of the diagonal of the part's box of the
 * part (tessellate() in engine.ts), which is fine enough for the model at any scale. A part is meshed again only where
 * the tolerance of the model is at least twice as coarse, so that the new mesh is lighter; a large part with thousands
 * of faces keeps its mesh, which can take minutes to make again.
 */
export function remeshTolerance(shape: PartShape, s: number): number | null {
  const diag = Math.hypot(shape.hi[0] - shape.lo[0], shape.hi[1] - shape.lo[1], shape.hi[2] - shape.lo[2]);
  const tol = MODEL_TOLERANCE / s;
  return tol >= 2 * diag * 1e-3 ? tol : null;
}

/**
 * Shells of a piece closer than this at the model, mm, are one solid in the print: Bambu Studio fills cracks narrower
 * than twice its slice gap closing radius as it slices (slice_closing_radius = 0.049 mm, src/libslic3r/PrintConfig.cpp
 * of github.com/bambulab/BambuStudio, read December 2026).
 */
export const FUSE_GAP = 0.098;

/**
 * A loose piece shorter than this at the model (mm) is left out: too small to set back in its place by hand. A
 * convention of this program.
 */
export const LOOSE_SIZE = 5;

/** The thickness of a layer of the print, mm (0.2 mm on a Bambu printer at the standard setting). */
export const LAYER = 0.2;

/** The space kept between a piece and the edge of the bed, mm, as packPlates keeps it (printcheck.ts). */
export const EDGE_GAP = 6;

/** The shape of a part in its own frame, as the model needs it: its principal directions and its extent along each. */
export interface PartShape {
  /** The principal directions of the surface of the part, thinnest extent first. */
  axes: [V3, V3, V3];
  /** The extent of the part along each axis, and the middle of the part along each (a coordinate along the axis). */
  ext: V3;
  mid: V3;
  /** The box of the part in its own frame. */
  lo: V3;
  hi: V3;
  /** The volume inside the mesh (zero for a surface or an open mesh that encloses nothing). */
  volume: number;
}

/** The principal directions of a surface: the eigenvectors of the second moments of the triangles about their center. */
function surfaceAxes(p: ArrayLike<number>, ix: ArrayLike<number>): [V3, V3, V3] | null {
  if (!ix.length) return null;
  // About the first corner, for precision far from the origin.
  const o: V3 = [p[3 * ix[0]], p[3 * ix[0] + 1], p[3 * ix[0] + 2]];
  let area = 0;
  const m1 = [0, 0, 0];
  const m2 = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    const ax = p[a] - o[0], ay = p[a + 1] - o[1], az = p[a + 2] - o[2];
    const bx = p[b] - o[0], by = p[b + 1] - o[1], bz = p[b + 2] - o[2];
    const cx = p[c] - o[0], cy = p[c + 1] - o[1], cz = p[c + 2] - o[2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const A = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    if (!(A > 0)) continue;
    area += A;
    const sx = ax + bx + cx, sy = ay + by + cy, sz = az + bz + cz;
    m1[0] += (A * sx) / 3;
    m1[1] += (A * sy) / 3;
    m1[2] += (A * sz) / 3;
    // The integral of x x^T over a triangle: A/12 (a a^T + b b^T + c c^T + s s^T), with s = a + b + c.
    const k = A / 12;
    m2[0] += k * (ax * ax + bx * bx + cx * cx + sx * sx);
    m2[1] += k * (ay * ay + by * by + cy * cy + sy * sy);
    m2[2] += k * (az * az + bz * bz + cz * cz + sz * sz);
    m2[3] += k * (ax * ay + bx * by + cx * cy + sx * sy);
    m2[4] += k * (ax * az + bx * bz + cx * cz + sx * sz);
    m2[5] += k * (ay * az + by * bz + cy * cz + sy * sz);
  }
  if (!(area > 0)) return null;
  const g = m1.map((v) => v / area);
  const cov: Tensor6 = [m2[0] / area - g[0] * g[0], m2[1] / area - g[1] * g[1], m2[2] / area - g[2] * g[2], m2[3] / area - g[0] * g[1], m2[4] / area - g[0] * g[2], m2[5] / area - g[1] * g[2]];
  return principal(cov).axes;
}

/** How far the vertices reach along a direction: the smallest and largest of p . d. */
function span(p: ArrayLike<number>, d: V3): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const s = p[i] * d[0] + p[i + 1] * d[1] + p[i + 2] * d[2];
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return [lo, hi];
}

/** The shape of a part from its mesh, or null for a mesh with no area. */
export function partShape(mesh: Mesh): PartShape | null {
  const p = mesh.positions;
  const found = surfaceAxes(p, mesh.indices);
  if (!found) return null;
  const spans = found.map((a) => span(p, a));
  const order = [0, 1, 2].sort((i, j) => spans[i][1] - spans[i][0] - (spans[j][1] - spans[j][0]));
  const lo: V3 = [0, 0, 0];
  const hi: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const d: V3 = [0, 0, 0];
    d[k] = 1;
    [lo[k], hi[k]] = span(p, d);
  }
  return {
    axes: order.map((i) => found[i]) as [V3, V3, V3],
    ext: order.map((i) => spans[i][1] - spans[i][0]) as V3,
    mid: order.map((i) => (spans[i][0] + spans[i][1]) / 2) as V3,
    lo,
    hi,
    volume: Math.abs(meshVolume(mesh)),
  };
}

/** The volume inside a closed mesh, by the triangles and the origin (negative if the triangles face in). */
export function meshVolume(m: Mesh): number {
  const p = m.positions;
  const ix = m.indices;
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** A stretch of a part along one direction about a plane through its middle: x . axis moves away from `mid` by `factor`. */
export interface Stretch {
  axis: V3;
  mid: number;
  factor: number;
}

/**
 * The stretches that make a part at least `wall` thick at scale `s` along each principal direction. A flat surface
 * (no thickness at all) is left as it is.
 */
export function thickening(shape: PartShape, s: number, wall: number): Stretch[] {
  const out: Stretch[] = [];
  for (let k = 0; k < 3; k++) {
    const e = shape.ext[k];
    if (e > 1e-9 && e * s < wall) out.push({ axis: shape.axes[k], mid: shape.mid[k], factor: wall / s / e });
  }
  return out;
}

/** The positions with the stretches applied. */
export function stretched(positions: ArrayLike<number>, st: Stretch[]): Float32Array {
  const q = Float32Array.from(positions);
  for (const { axis: a, mid, factor } of st) {
    const k = factor - 1;
    for (let i = 0; i < q.length; i += 3) {
      const t = (q[i] * a[0] + q[i + 1] * a[1] + q[i + 2] * a[2] - mid) * k;
      q[i] += t * a[0];
      q[i + 1] += t * a[1];
      q[i + 2] += t * a[2];
    }
  }
  return q;
}

/** A placement as the model sees it. */
export interface ModelItem {
  id: string;
  part: string;
  name: string;
  pos: V3;
  quat: Quat;
  /** The sub-assembly that holds the placement, and the sub-assembly at the top above it; absent outside the sub-assemblies. */
  group?: string;
  top?: string;
  kind: "made" | "bought" | "hardware";
}

/**
 * A part kept only where it joins others, with its box at the model: placed, thickened, and grown by the tolerance of
 * the model, so that the mesh of the part as made for the model lies inside.
 */
export interface ModelJoiner extends ModelItem {
  lo: V3;
  hi: V3;
}

/** A sub-assembly printed as the convex hull of its parts. */
export interface ModelOutline {
  group: string;
  name: string;
  items: ModelItem[];
  /** The box of the sub-assembly in the assembly, full size. */
  lo: V3;
  hi: V3;
}

export interface ModelPiece {
  /** The sub-assembly at the top (its id), "" for the parts outside the sub-assemblies, "*" for the whole model. */
  key: string;
  name: string;
  /** The placements printed as they are, and the sub-assemblies printed as outlines. */
  items: ModelItem[];
  outlines: ModelOutline[];
  /** The hardware and the parts too small for the model, kept as the piece is made where they join parts that would otherwise print apart. */
  joiners: ModelJoiner[];
  /** The box of the piece in the assembly, full size. */
  lo: V3;
  hi: V3;
}

/** A sub-assembly of the assembly, as the model needs it. */
export interface ModelGroup {
  id: string;
  name: string;
  parent?: string;
}

export interface ModelPlan {
  /** Millimeters of the model for each millimeter of the assembly, and the ratio it is printed at (1:ratio). */
  scale: number;
  ratio: number;
  pieces: ModelPiece[];
  /** The placements left out: too small at the scale, hardware, other bought parts, and parts with no mesh. */
  left: { small: number; hardware: number; bought: number; unbuilt: number };
  /** The thinnest wall at the model (zero when nothing is thickened). */
  wall: number;
  /** The stretch of each part thinner than the wall, by part id, and the number of placements stretched. */
  thick: Map<string, Stretch[]>;
  thickened: number;
  /** The size of the whole model at its scale, along the axes of the assembly. */
  size: V3;
  /** The shapes of the parts the plan was made from. */
  shapes: Map<string, PartShape>;
  /** The sub-assemblies printed as outlines, and the placements inside them. */
  outlined: number;
  outlinedParts: number;
  /** The corners of the convex hull of each part, in its own frame (null where the part spans no solid). */
  hullOf: (part: string) => ArrayLike<number> | null;
}

/** What the mesh of a piece needs of the plan. */
export type PieceInputs = Pick<ModelPlan, "scale" | "thick" | "wall" | "hullOf">;

/** The box of a part in its place: the eight corners of its own box, turned and moved. */
export function placedBox(shape: PartShape, pos: V3, quat: Quat): { lo: V3; hi: V3 } {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [shape.lo[0], shape.hi[0]])
    for (const y of [shape.lo[1], shape.hi[1]])
      for (const z of [shape.lo[2], shape.hi[2]]) {
        const v = rotate(quat, [x, y, z]);
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], v[k] + pos[k]);
          hi[k] = Math.max(hi[k], v[k] + pos[k]);
        }
      }
  return { lo, hi };
}

/**
 * The box at the model of a part placed and thickened: the corners of the box of the part along its own axes, grown by
 * the tolerance of the model (MODEL_TOLERANCE at the model), stretched, turned, moved and scaled. A part meshed again
 * for the model departs from the mesh shown by less than that tolerance.
 */
function joinerBox(sh: PartShape, st: Stretch[], i: ModelItem, scale: number): { lo: V3; hi: V3 } {
  const grow = MODEL_TOLERANCE / scale;
  const corners: number[] = [];
  for (const a of [-1, 1])
    for (const b of [-1, 1])
      for (const c of [-1, 1]) {
        const sign = [a, b, c];
        const q: V3 = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const t = sh.mid[k] + sign[k] * (sh.ext[k] / 2 + grow);
          for (let n = 0; n < 3; n++) q[n] += t * sh.axes[k][n];
        }
        corners.push(...q);
      }
  const p = stretched(corners, st);
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < p.length; k += 3) {
    const v = rotate(i.quat, [p[k], p[k + 1], p[k + 2]]);
    for (let n = 0; n < 3; n++) {
      lo[n] = Math.min(lo[n], (v[n] + i.pos[n]) * scale);
      hi[n] = Math.max(hi[n], (v[n] + i.pos[n]) * scale);
    }
  }
  return { lo, hi };
}

/**
 * The largest scale at which each box (full size) fits the volume `room`: on any of its faces, and turned on the bed if
 * that helps. A box with no size takes no part.
 */
export function fitScale(sizes: V3[], room: V3): number {
  let s = Infinity;
  const [bx, by, bz] = room;
  for (const e of sizes) {
    let best = 0;
    for (const v of [0, 1, 2]) {
      const a = e[(v + 1) % 3], b = e[(v + 2) % 3];
      const flat = Math.min(Math.max(bx, by) / Math.max(a, b, 1e-9), Math.min(bx, by) / Math.max(Math.min(a, b), 1e-9));
      best = Math.max(best, Math.min(bz / Math.max(e[v], 1e-9), flat));
    }
    s = Math.min(s, best);
  }
  return s;
}

/** A ratio for 1:n with two significant figures, rounded up so that the model is no larger than asked: 10.1 gives 11. */
export function niceRatio(n: number): number {
  if (!(n > 1)) return 1;
  const step = Math.pow(10, Math.floor(Math.log10(n)) - 1);
  return Number((Math.ceil(n / step - 1e-9) * step).toPrecision(2));
}

/** The room on the bed for one piece: the bed less the space kept at its edges and an allowance for the thickened parts. */
export function bedRoom(bed: [number, number, number], set: ModelSettings): V3 {
  const allow = set.thicken ? set.minWall : 0;
  return [bed[0] - 2 * EDGE_GAP - 2 * allow, bed[1] - 2 * EDGE_GAP - 2 * allow, bed[2] - 2 * allow];
}

/** The corners of the parts of a set of placements, each part by the corners of its hull, in their places. */
export function placedCorners(items: ModelItem[], hullOf: (part: string) => ArrayLike<number> | null): Float64Array {
  let n = 0;
  for (const i of items) n += hullOf(i.part)?.length ?? 0;
  const out = new Float64Array(n);
  let o = 0;
  for (const i of items) {
    const h = hullOf(i.part);
    if (!h) continue;
    const [x, y, z, w] = i.quat;
    const r = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
    for (let k = 0; k < h.length; k += 3) {
      const a = h[k], b = h[k + 1], c = h[k + 2];
      out[o++] = r[0] * a + r[1] * b + r[2] * c + i.pos[0];
      out[o++] = r[3] * a + r[4] * b + r[5] * c + i.pos[1];
      out[o++] = r[6] * a + r[7] * b + r[8] * c + i.pos[2];
    }
  }
  return out;
}

/** The solid outline of a set of placements: the convex hull of their parts, full size, in the assembly; null if they span no solid. */
export function outlineMesh(items: ModelItem[], hullOf: (part: string) => ArrayLike<number> | null): Mesh | null {
  return convexHull(placedCorners(items, hullOf));
}

/**
 * The plan of the model: which placements go in, in which pieces, at which scale, which parts are thickened, and which
 * sub-assemblies print as outlines. `shapes` holds the shape of each part that has a mesh, `hullOf` the corners of the
 * hull of each part (asked for only where a sub-assembly may become an outline).
 */
export function planModel(
  items: ModelItem[],
  shapes: Map<string, PartShape>,
  groups: ModelGroup[],
  name: string,
  set: ModelSettings,
  bed: [number, number, number],
  hullOf: (part: string) => ArrayLike<number> | null = () => null,
): ModelPlan {
  const left = { small: 0, hardware: 0, bought: 0, unbuilt: 0 };
  const candidates: ModelItem[] = [];
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const keyOf = (i: ModelItem) => (set.pieces === "whole" ? "*" : (i.top ?? ""));
  // The hardware and the parts too small for the model, by piece: kept as the piece is made where they join parts.
  const spare = new Map<string, ModelItem[]>();
  const keepSpare = (i: ModelItem) => {
    if (set.joiners && shapes.has(i.part)) (spare.get(keyOf(i)) ?? spare.set(keyOf(i), []).get(keyOf(i))!).push(i);
  };
  for (const i of items) {
    if (i.kind === "hardware") {
      left.hardware++;
      keepSpare(i);
    } else if (i.kind === "bought" && !set.bought) left.bought++;
    else if (!shapes.has(i.part)) left.unbuilt++;
    else candidates.push(i);
  }
  const boxes = new Map<string, { lo: V3; hi: V3 }>();
  const boxOf = (list: ModelItem[], extra: { lo: V3; hi: V3 }[] = []) => {
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    const grow = (b: { lo: V3; hi: V3 }) => {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], b.lo[k]);
        hi[k] = Math.max(hi[k], b.hi[k]);
      }
    };
    for (const i of list) {
      let b = boxes.get(i.id);
      if (!b) boxes.set(i.id, (b = placedBox(shapes.get(i.part)!, i.pos, i.quat)));
      grow(b);
    }
    extra.forEach(grow);
    return { lo, hi };
  };
  const byKey = new Map<string, ModelItem[]>();
  for (const i of candidates) {
    const k = keyOf(i);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(i);
  }
  // The scale: the parts that are too small drop out only after it is set, which can only make a piece smaller.
  let ratio = set.ratio > 0 ? set.ratio : MODEL_DEFAULTS.ratio;
  if (set.fit && byKey.size) {
    const sizes = [...byKey.values()].map((list) => {
      const b = boxOf(list);
      return [b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]] as V3;
    });
    ratio = niceRatio(1 / fitScale(sizes, bedRoom(bed, set)));
  }
  const scale = 1 / ratio;

  // The outlines: from the top of the tree down, the first sub-assembly narrower than the limit that holds two parts or
  // more and whose hull is compact. Sub-assemblies of the same parts share the test of compactness.
  const outlines: ModelOutline[] = [];
  const inOutline = new Set<string>();
  if (set.outline && groups.length) {
    const kids = new Map<string, string[]>();
    for (const g of groups) if (g.parent && groupById.has(g.parent)) (kids.get(g.parent) ?? kids.set(g.parent, []).get(g.parent)!).push(g.id);
    const direct = new Map<string, ModelItem[]>();
    for (const i of candidates) if (i.group) (direct.get(i.group) ?? direct.set(i.group, []).get(i.group)!).push(i);
    const memo = new Map<string, ModelItem[]>();
    const members = (g: string): ModelItem[] => {
      let m = memo.get(g);
      if (!m) memo.set(g, (m = [...(direct.get(g) ?? []), ...(kids.get(g) ?? []).flatMap(members)]));
      return m;
    };
    // The box of a sub-assembly, from the boxes of the parts and of the sub-assemblies of the next level. Each box is
    // found once.
    const groupBoxes = new Map<string, { lo: V3; hi: V3 }>();
    const groupBox = (g: string): { lo: V3; hi: V3 } => {
      let b = groupBoxes.get(g);
      if (!b) groupBoxes.set(g, (b = boxOf(direct.get(g) ?? [], (kids.get(g) ?? []).map(groupBox))));
      return b;
    };
    const compact = new Map<string, boolean>();
    const visit = (g: string): void => {
      const m = members(g);
      if (m.length < 2) return;
      const b = groupBox(g);
      const e = [0, 1, 2].map((k) => b.hi[k] - b.lo[k]).sort((x, y) => x - y);
      if (e[1] * scale < set.outlineSize) {
        const sig = m.map((i) => i.part).sort().join(",");
        let ok = compact.get(sig);
        if (ok === undefined) {
          const hull = outlineMesh(m, hullOf);
          const parts = m.reduce((a, i) => a + shapes.get(i.part)!.volume, 0);
          ok = !!hull && parts > 0 && meshVolume(hull) <= OUTLINE_FILL * parts;
          compact.set(sig, ok);
        }
        if (ok) {
          outlines.push({ group: g, name: groupById.get(g)!.name, items: m, lo: b.lo, hi: b.hi });
          for (const i of m) inOutline.add(i.id);
          return;
        }
      }
      for (const k of kids.get(g) ?? []) visit(k);
    };
    for (const g of groups) if (!g.parent || !groupById.has(g.parent)) visit(g.id);
  }
  const outlinesByKey = new Map<string, ModelOutline[]>();
  let outlined = 0;
  let outlinedParts = 0;
  for (const o of outlines) {
    const e = [0, 1, 2].map((k) => o.hi[k] - o.lo[k]);
    if (Math.max(...e) * scale < set.minSize) {
      left.small += o.items.length;
      continue;
    }
    outlined++;
    outlinedParts += o.items.length;
    const k = keyOf(o.items[0]);
    (outlinesByKey.get(k) ?? outlinesByKey.set(k, []).get(k)!).push(o);
  }

  const thick = new Map<string, Stretch[]>();
  let thickened = 0;
  const pieces: ModelPiece[] = [];
  for (const [key, list] of byKey) {
    const kept = list.filter((i) => {
      if (inOutline.has(i.id)) return false;
      const sh = shapes.get(i.part)!;
      if (Math.max(...sh.ext) * scale < set.minSize) {
        left.small++;
        keepSpare(i);
        return false;
      }
      if (set.thicken) {
        let st = thick.get(i.part);
        if (!st) thick.set(i.part, (st = thickening(sh, scale, set.minWall)));
        if (st.length) thickened++;
      }
      return true;
    });
    const outs = outlinesByKey.get(key) ?? [];
    if (!kept.length && !outs.length) continue;
    const { lo, hi } = boxOf(kept, outs);
    // A part kept to join others is thickened like the rest.
    const joiners = (spare.get(key) ?? []).map((i): ModelJoiner => {
      const sh = shapes.get(i.part)!;
      if (set.thicken && !thick.has(i.part)) thick.set(i.part, thickening(sh, scale, set.minWall));
      return { ...i, ...joinerBox(sh, thick.get(i.part) ?? [], i, scale) };
    });
    pieces.push({ key, name: key === "*" ? name : key === "" ? "Other parts" : (groupById.get(key)?.name ?? "Sub-assembly"), items: kept, outlines: outs, joiners, lo, hi });
  }
  for (const [part, st] of thick) if (!st.length) thick.delete(part);
  // The pieces in the order of the assembly's tree: the sub-assemblies first, the loose parts last.
  pieces.sort((a, b) => (a.key === "") === (b.key === "") ? 0 : a.key === "" ? 1 : -1);
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of pieces)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p.lo[k]);
      hi[k] = Math.max(hi[k], p.hi[k]);
    }
  const size: V3 = pieces.length ? [(hi[0] - lo[0]) * scale, (hi[1] - lo[1]) * scale, (hi[2] - lo[2]) * scale] : [0, 0, 0];
  return { scale, ratio, pieces, left, wall: set.thicken ? set.minWall : 0, thick, thickened, size, shapes, outlined, outlinedParts, hullOf };
}

/**
 * A mesh with each vertex once: corners that round to the same multiple of 1e-5 mm along each axis are one vertex, and
 * triangles that collapse are dropped. The vertices keep the order in which they first come. The work is done in typed
 * arrays (a table of the rounded corners, found by a hash), so that a large mesh takes little of the memory that
 * scripts share.
 */
export function welded(m: Mesh): Mesh {
  const p = m.positions;
  const nv = p.length / 3;
  const remap = new Uint32Array(nv);
  const verts = new Float32Array(p.length);
  const keys = new Float64Array(p.length);
  let size = 1;
  while (size < 2 * nv) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const same = (a: number, b: number) => a === b || (a !== a && b !== b);
  let n = 0;
  for (let i = 0; i < nv; i++) {
    const x = Math.round(p[3 * i] * 1e5), y = Math.round(p[3 * i + 1] * 1e5), z = Math.round(p[3 * i + 2] * 1e5);
    let h = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & (size - 1);
    let j = table[h];
    while (j >= 0 && !(same(keys[3 * j], x) && same(keys[3 * j + 1], y) && same(keys[3 * j + 2], z))) {
      h = (h + 1) & (size - 1);
      j = table[h];
    }
    if (j < 0) {
      j = n++;
      table[h] = j;
      keys[3 * j] = x;
      keys[3 * j + 1] = y;
      keys[3 * j + 2] = z;
      verts[3 * j] = p[3 * i];
      verts[3 * j + 1] = p[3 * i + 1];
      verts[3 * j + 2] = p[3 * i + 2];
    }
    remap[i] = j;
  }
  const tris = new Uint32Array(m.indices.length);
  let t3 = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = remap[m.indices[t]], b = remap[m.indices[t + 1]], c = remap[m.indices[t + 2]];
    if (a !== b && b !== c && a !== c) {
      tris[t3++] = a;
      tris[t3++] = b;
      tris[t3++] = c;
    }
  }
  return { positions: verts.slice(0, 3 * n), indices: tris.slice(0, t3) };
}

/** A mesh of separate closed shells, each named for the placement or the sub-assembly it stands for. */
export interface ShellMesh extends Mesh {
  /**
   * Each shell with the name of the placement or sub-assembly; `joiner` marks a part kept only where it joins others,
   * `outline` a sub-assembly printed as its outline.
   */
  shells: (Shell & { name: string; joiner?: boolean; outline?: boolean })[];
}

/** The mesh of a part in its own frame as a piece holds the part: welded, then thickened by the stretches, if any. */
export function thickened(m: Mesh, st: Stretch[] | undefined): Mesh {
  return st ? { positions: stretched(m.positions, st), indices: m.indices } : m;
}

/**
 * The mesh of an outline, full size in the assembly, thickened like a part where the outline is thinner than the wall;
 * null where the hull of the parts spans no solid.
 */
export function outlineSolid(o: ModelOutline, plan: PieceInputs): Mesh | null {
  return outlineStretched(outlineMesh(o.items, plan.hullOf), plan);
}

/** The hull of an outline (outlineMesh) thickened where thinner than the wall, as outlineSolid gives the outline. */
export function outlineStretched(hull: Mesh | null, plan: Pick<PieceInputs, "scale" | "wall">): Mesh | null {
  if (!hull) return null;
  const sh = plan.wall > 0 ? partShape(hull) : null;
  const st = sh ? thickening(sh, plan.scale, plan.wall) : [];
  return { positions: st.length ? stretched(hull.positions, st) : hull.positions, indices: hull.indices };
}

/**
 * The mesh of one piece at the scale of the model, along the axes of the assembly: each placement a closed shell of its
 * own (the meshes of the parts are welded each on its own, never to one another), then each outline, then each part
 * kept only where it joins others (marked `joiner`). `meshes` holds the mesh of each part, welded, in the part's own
 * frame. `lighter`, if given, gives the mesh of each part (after any thickening) and of each outline, made lighter, in
 * the units of the assembly, from `make`, which gives the mesh before (null for none); the key names the part, or the
 * outline's sub-assembly after "outline:". A lighter mesh found already, on another core, needs no `make`.
 */
export function pieceMesh(piece: ModelPiece, plan: PieceInputs, meshes: Pick<Map<string, Mesh>, "get">, lighter?: (key: string, make: () => Mesh | null) => Mesh | null): ShellMesh {
  const shells: ShellMesh["shells"] = [];
  const joiners = piece.joiners ?? [];
  // The mesh of each part of the piece in its own frame, thickened.
  const local = new Map<string, Mesh>();
  for (const i of [...piece.items, ...joiners]) {
    if (local.has(i.part)) continue;
    const make = () => {
      const m = meshes.get(i.part);
      return m ? thickened(m, plan.thick.get(i.part)) : null;
    };
    const m = lighter ? lighter(i.part, make) : make();
    if (m) local.set(i.part, m);
  }
  let nv = 0;
  let nt = 0;
  for (const i of [...piece.items, ...joiners]) {
    const m = local.get(i.part);
    if (!m) continue;
    nv += m.positions.length;
    nt += m.indices.length;
  }
  // The outlines, full size in the assembly.
  const outs: (Mesh & { name: string })[] = [];
  for (const o of piece.outlines) {
    const m = lighter ? lighter(`outline:${o.group}`, () => outlineSolid(o, plan)) : outlineSolid(o, plan);
    if (!m) continue;
    outs.push({ name: o.name, ...m });
    nv += m.positions.length;
    nt += m.indices.length;
  }
  const positions = new Float32Array(nv);
  const indices = new Uint32Array(nt);
  let v = 0;
  let t = 0;
  const s = plan.scale;
  const place = (i: ModelItem, joiner: boolean) => {
    const m = local.get(i.part);
    if (!m) return;
    const p = m.positions;
    const [x, y, z, w] = i.quat;
    const r = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
    for (let k = 0; k < p.length; k += 3) {
      const a = p[k], b = p[k + 1], c = p[k + 2];
      positions[v + k] = (r[0] * a + r[1] * b + r[2] * c + i.pos[0]) * s;
      positions[v + k + 1] = (r[3] * a + r[4] * b + r[5] * c + i.pos[1]) * s;
      positions[v + k + 2] = (r[6] * a + r[7] * b + r[8] * c + i.pos[2]) * s;
    }
    const base = v / 3;
    for (let k = 0; k < m.indices.length; k++) indices[t + k] = m.indices[k] + base;
    shells.push({ start: t, count: m.indices.length, name: i.name, ...(joiner ? { joiner } : {}) });
    v += p.length;
    t += m.indices.length;
  };
  for (const i of piece.items) place(i, false);
  for (const m of outs) {
    const p = m.positions;
    for (let k = 0; k < p.length; k++) positions[v + k] = p[k] * s;
    const base = v / 3;
    for (let k = 0; k < m.indices.length; k++) indices[t + k] = m.indices[k] + base;
    shells.push({ start: t, count: m.indices.length, name: m.name, outline: true });
    v += p.length;
    t += m.indices.length;
  }
  for (const i of joiners) place(i, true);
  return { positions, indices, shells };
}

/**
 * The shells of a mesh as a mesh of their own, with only the vertices they use, each shell with its name (and, with
 * `marks`, its marks as a joiner or an outline). The work is done in typed arrays, for the large mesh of a piece.
 */
export function shellsOf(m: ShellMesh, which: number[], marks = false): ShellMesh {
  const remap = new Int32Array(m.positions.length / 3).fill(-1);
  let nt = 0;
  for (const w of which) nt += m.shells[w].count;
  const indices = new Uint32Array(nt);
  const used: number[] = [];
  const shells: ShellMesh["shells"] = [];
  let t = 0;
  for (const w of which) {
    const sh = m.shells[w];
    const start = t;
    for (let k = sh.start; k < sh.start + sh.count; k++) {
      const i = m.indices[k];
      if (remap[i] < 0) {
        remap[i] = used.length;
        used.push(i);
      }
      indices[t++] = remap[i];
    }
    shells.push({ start, count: sh.count, name: sh.name, ...(marks && sh.joiner ? { joiner: true } : {}), ...(marks && sh.outline ? { outline: true } : {}) });
  }
  const positions = new Float32Array(3 * used.length);
  used.forEach((i, j) => positions.set(m.positions.subarray(3 * i, 3 * i + 3), 3 * j));
  return { positions, indices, shells };
}

/**
 * The most bars across the gap between two solids, and the least distance between two of the bars at the model, mm.
 * Conventions of this program.
 */
const MOST_BARS = 8;
const BAR_SPACING = 5;

/**
 * The joiners that may join two solids of a piece, found from boxes before the joiners are meshed: a joiner whose box
 * comes within FUSE_GAP of a shell of a solid other than the largest, and the joiners whose boxes reach such a joiner
 * through others. A cluster of joiners that touches two solids touches a solid other than the largest, so splitLoose
 * keeps none of the joiners left out here. `m` is the piece without its joiners, `solids` the solid of each shell, as
 * shellGroups finds them with FUSE_GAP.
 */
export function mayJoin(m: ShellMesh, solids: number[], joiners: ModelJoiner[]): ModelJoiner[] {
  if (!joiners.length) return [];
  // The largest solid by triangles: a piece in one solid needs no joiner.
  const size = new Map<number, number>();
  m.shells.forEach((s, i) => size.set(solids[i], (size.get(solids[i]) ?? 0) + s.count));
  if (size.size < 2) return [];
  let largest = -1;
  for (const [k, n] of size) if (largest < 0 || n > size.get(largest)!) largest = k;
  const n = m.shells.length;
  const boxes = [...m.shells.map((s) => shellBox(m, s)), ...joiners.map((j) => ({ lo: j.lo, hi: j.hi }))];
  const near = new Uint8Array(joiners.length);
  const up = joiners.map((_, k) => k);
  const find = (k: number): number => {
    while (up[k] !== k) k = up[k] = up[up[k]];
    return k;
  };
  sweep(boxes, FUSE_GAP, (i, j) => {
    const [a, b] = i < j ? [i, j] : [j, i];
    if (b < n) return;
    if (a >= n) up[find(a - n)] = find(b - n);
    else if (solids[a] !== largest) near[b - n] = 1;
  });
  const wanted = new Set<number>();
  near.forEach((v, k) => v && wanted.add(find(k)));
  return joiners.filter((_, k) => wanted.has(find(k)));
}

/**
 * The ties of a loose part: rods from the closest places, within TIE_SLACK of the closest (mm at the model). A rod is
 * TIE_SLENDER times as long as it is wide, no narrower than TIE_WIDTH[0] and no wider than TIE_WIDTH[1]. Conventions
 * of this program: a rod of three printed lines or more, which stands the weight of a small part.
 */
const TIE_SLACK = 2;
const TIE_SLENDER = 8;
const TIE_WIDTH = [1.2, 3];
/** The most rods to one loose part, and the least distance between two of them as a share of the part's length. */
const MOST_TIES = 4;
const TIE_SPREAD = 1 / 3;

/**
 * A piece split where its shells do not hold together: the largest connected solid (by volume), then each part or set
 * of parts that would float free of it, as loose pieces to print on their own. Shells closer than FUSE_GAP hold
 * together, and so does a shell inside another. A shell marked `joiner` stays, with the joiners that touch it, where
 * the joiners together touch two solids or more; the other joiners go. Solids still apart and closer than `fill` (mm,
 * at the model) are joined by square bars `width` wide across the gap: the closest places first, up to MOST_BARS for
 * each pair of solids, BAR_SPACING apart. A solid still apart, LOOSE_SIZE long or longer and within `tie` (mm, at the
 * model) of another, is then tied to the nearest by rods: the smallest solids first, until no solid can be tied. A
 * solid thinner than LAYER along `across` (a film that a cut across shaves off a face) is not tied. Also the number of
 * joiners kept, the number of bars, the number of solids tied and the number of rods. `solids`, when given, holds the
 * solid of each shell that is not a joiner, in order, as shellGroups finds them with FUSE_GAP.
 */
export function splitLoose(m: ShellMesh, fill = 0, width = MODEL_DEFAULTS.minWall, solids?: number[], { tie = 0, across }: { tie?: number; across?: V3 } = {}): { main: ShellMesh; loose: ShellMesh[]; joined: number; bars: number; tied: number; rods: number } {
  const all = m.shells.map((_, i) => i);
  const parts = all.filter((i) => !m.shells[i].joiner);
  const spare = all.filter((i) => m.shells[i].joiner);
  if (!parts.length) return { main: m, loose: [], joined: 0, bars: 0, tied: 0, rods: 0 };
  // The solid of each shell (-1 for a joiner not kept), as a set of solids joined since.
  const solid = new Int32Array(m.shells.length).fill(-1);
  const first = solids ?? shellGroups(m, parts.map((i) => m.shells[i]), FUSE_GAP);
  parts.forEach((i, k) => (solid[i] = first[k]));
  const up = Array.from({ length: Math.max(...first) + 1 }, (_, k) => k);
  const find = (k: number): number => {
    while (up[k] !== k) k = up[k] = up[up[k]];
    return k;
  };
  let joined = 0;
  if (spare.length) {
    // Joiners that touch form a cluster; a cluster that touches two solids or more stays and joins them.
    const cluster = new Map(spare.map((i, k) => [i, k]));
    const groups = shellGroups(m, spare.map((i) => m.shells[i]), FUSE_GAP);
    const touched = new Map<number, Set<number>>();
    for (const [i, j] of touchingPairs(m, m.shells, FUSE_GAP, (i, j) => cluster.has(i) !== cluster.has(j))) {
      const [s, p] = cluster.has(i) ? [i, j] : [j, i];
      const g = groups[cluster.get(s)!];
      (touched.get(g) ?? touched.set(g, new Set()).get(g)!).add(solid[p]);
    }
    for (const [g, solids] of touched) {
      if (solids.size < 2) continue;
      const [a, ...rest] = solids;
      for (const b of rest) up[find(b)] = find(a);
      for (const i of spare)
        if (groups[cluster.get(i)!] === g) {
          solid[i] = a;
          joined++;
        }
    }
  }
  // Bars across the narrow gaps between solids still apart: the closest points across each gap, by the pair of solids.
  const bars: Mesh[] = [];
  const barSolid: number[] = [];
  if (fill > FUSE_GAP) {
    const kept = all.filter((i) => solid[i] >= 0);
    const boxes = kept.map((i) => shellBox(m, m.shells[i]));
    const across = new Map<string, { a: V3; b: V3; d: number; sa: number; sb: number }[]>();
    sweep(boxes, fill, (x, y) => {
      const sa = find(solid[kept[x]]), sb = find(solid[kept[y]]);
      if (sa === sb) return;
      const key = sa < sb ? `${sa},${sb}` : `${sb},${sa}`;
      const list = across.get(key) ?? across.set(key, []).get(key)!;
      for (const q of nearPoints(m, m.shells[kept[x]], m.shells[kept[y]], fill, boxes[x], boxes[y])) if (q.d > 1e-6) list.push({ ...q, sa, sb });
    });
    const mid = (q: { a: V3; b: V3 }): V3 => [(q.a[0] + q.b[0]) / 2, (q.a[1] + q.b[1]) / 2, (q.a[2] + q.b[2]) / 2];
    for (const list of across.values()) {
      if (!list.length) continue;
      list.sort((p, q) => p.d - q.d);
      const chosen: V3[] = [];
      for (const q of list) {
        if (chosen.length >= MOST_BARS) break;
        const c = mid(q);
        if (chosen.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]) < BAR_SPACING)) continue;
        chosen.push(c);
        bars.push(squareBar(q.a, q.b, width));
        barSolid.push(q.sa);
      }
      up[find(list[0].sb)] = find(list[0].sa);
    }
  }
  // Rods from each solid still apart to the nearest other solid within `tie`.
  const filled = bars.length;
  let tied = 0;
  if (tie > 0) {
    const kept = all.filter((i) => solid[i] >= 0);
    const boxes = new Map(kept.map((i) => [i, shellBox(m, m.shells[i])]));
    const volumes = new Map(kept.map((i) => [i, Math.abs(meshVolume({ positions: m.positions, indices: m.indices.subarray(m.shells[i].start, m.shells[i].start + m.shells[i].count) }))]));
    /** The longest side of the box of a list of shells. */
    const lengthOf = (list: number[]) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const i of list)
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], boxes.get(i)!.lo[k]);
          hi[k] = Math.max(hi[k], boxes.get(i)!.hi[k]);
        }
      return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    };
    // Solids that nothing lies near, by the shells they hold: tried again only once joined to another.
    const alone = new Set<string>();
    for (;;) {
      const bySolid = new Map<number, number[]>();
      for (const i of kept) (bySolid.get(find(solid[i])) ?? bySolid.set(find(solid[i]), []).get(find(solid[i]))!).push(i);
      if (bySolid.size < 2) break;
      const volume = (list: number[]) => list.reduce((a, i) => a + volumes.get(i)!, 0);
      const ranked = [...bySolid.entries()].sort((a, b) => volume(a[1]) - volume(b[1]));
      // The largest solid stays where it is; of the rest, the smallest that may be tied.
      const next = ranked.slice(0, -1).find(([, list]) => {
        if (alone.has(list.join()) || lengthOf(list) < LOOSE_SIZE) return false;
        if (!across) return true;
        let a = Infinity, b = -Infinity;
        for (const i of list)
          for (let k = m.shells[i].start; k < m.shells[i].start + m.shells[i].count; k++) {
            const v = 3 * m.indices[k];
            const t = m.positions[v] * across[0] + m.positions[v + 1] * across[1] + m.positions[v + 2] * across[2];
            if (t < a) a = t;
            if (t > b) b = t;
          }
        return b - a >= LAYER;
      });
      if (!next) break;
      const [root, list] = next;
      const own = new Set(list);
      const others = kept.filter((i) => !own.has(i));
      const places = closestPlaces(m, list.map((i) => m.shells[i]), others.map((i) => m.shells[i]), tie, TIE_SLACK);
      if (!places.length) {
        alone.add(list.join());
        continue;
      }
      // The rods go to the solid nearest of all.
      const to = find(solid[others[places[0].shell]]);
      const chosen: V3[] = [];
      const spread = Math.max(BAR_SPACING, lengthOf(list) * TIE_SPREAD);
      for (const q of places) {
        if (chosen.length >= MOST_TIES) break;
        if (find(solid[others[q.shell]]) !== to || q.d <= 1e-6) continue;
        const c: V3 = [(q.a[0] + q.b[0]) / 2, (q.a[1] + q.b[1]) / 2, (q.a[2] + q.b[2]) / 2];
        if (chosen.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1], o[2] - c[2]) < spread)) continue;
        chosen.push(c);
        bars.push(squareBar(q.a, q.b, Math.min(TIE_WIDTH[1], Math.max(TIE_WIDTH[0], width, q.d / TIE_SLENDER))));
        barSolid.push(root);
      }
      up[find(root)] = to;
      tied++;
    }
  }
  const whole = bars.length ? withShells(m, bars.map((b, k) => ({ ...b, name: k < filled ? "Bar across a gap" : "Rod to a loose part" }))) : m;
  const groupOf = (i: number) => (i < m.shells.length ? (solid[i] < 0 ? -1 : find(solid[i])) : find(barSolid[i - m.shells.length]));
  const byGroup = new Map<number, number[]>();
  whole.shells.forEach((_, i) => {
    const g = groupOf(i);
    if (g >= 0) (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(i);
  });
  const members = [...byGroup.values()];
  if (members.length === 1 && members[0].length === whole.shells.length && !spare.length) return { main: whole, loose: [], joined, bars: filled, tied, rods: bars.length - filled };
  const volume = members.map((list) => list.reduce((a, i) => a + Math.abs(meshVolume({ positions: whole.positions, indices: whole.indices.subarray(whole.shells[i].start, whole.shells[i].start + whole.shells[i].count) })), 0));
  const main = volume.indexOf(Math.max(...volume));
  return { main: shellsOf(whole, members[main]), loose: members.filter((_, g) => g !== main).map((list) => shellsOf(whole, list)), joined, bars: filled, tied, rods: bars.length - filled };
}

/** A square bar `width` wide from a to b, reaching width / 2 past each end, into the shell there. */
function squareBar(a: V3, b: V3, width: number): Mesh {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const u: V3 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len, (b[2] - a[2]) / len];
  // Two directions across the bar, v x w = u.
  const t: V3 = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const v0: V3 = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]];
  const vl = Math.hypot(...v0);
  const v: V3 = [v0[0] / vl, v0[1] / vl, v0[2] / vl];
  const w: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const h = width / 2;
  const positions: number[] = [];
  // Four corners round each end, counterclockwise about u.
  for (const [end, sign] of [[a, -1], [b, 1]] as [V3, number][])
    for (const [sv, sw] of [[-1, -1], [1, -1], [1, 1], [-1, 1]])
      for (let k = 0; k < 3; k++) positions.push(end[k] + sign * h * u[k] + sv * h * v[k] + sw * h * w[k]);
  const indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];
  for (let k = 0; k < 4; k++) {
    const k1 = (k + 1) % 4;
    indices.push(k, k1, k1 + 4, k, k1 + 4, k + 4);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** The mesh with more shells after its own. */
function withShells(m: ShellMesh, extra: (Mesh & { name: string })[]): ShellMesh {
  const nv = m.positions.length + extra.reduce((a, e) => a + e.positions.length, 0);
  const nt = m.indices.length + extra.reduce((a, e) => a + e.indices.length, 0);
  const positions = new Float32Array(nv);
  const indices = new Uint32Array(nt);
  positions.set(m.positions);
  indices.set(m.indices);
  const shells = [...m.shells];
  let v = m.positions.length;
  let t = m.indices.length;
  for (const e of extra) {
    positions.set(e.positions, v);
    for (let k = 0; k < e.indices.length; k++) indices[t + k] = e.indices[k] + v / 3;
    shells.push({ start: t, count: e.indices.length, name: e.name });
    v += e.positions.length;
    t += e.indices.length;
  }
  return { positions, indices, shells };
}

export interface LaidPiece {
  /** The direction of the assembly that points at the bed. */
  down: V3;
  /** The mesh in the frame of the bed, with its corner at the origin, and its size along X, Y and Z. */
  mesh: Mesh;
  size: V3;
  /**
   * The area that needs support (mm², at the scale of the model), the volume of the support (mm³, after the cuts), and
   * whether the piece fits the room on the bed.
   */
  overhang: number;
  support: number;
  fits: boolean;
  /** The heights above the bed of the cuts into flat slabs, from the bottom up; none where the piece prints whole. */
  cuts: number[];
}

/** The area of the triangles that lie on the bed when the mesh is laid with `down` toward it (within 0.05 mm of the bed). */
function contactArea(mesh: Mesh, d: V3, open: Float32Array | null): number {
  const p = mesh.positions;
  const ix = mesh.indices;
  const bed = span(p, d)[1];
  let area = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    const sa = p[a] * d[0] + p[a + 1] * d[1] + p[a + 2] * d[2];
    const sb = p[b] * d[0] + p[b + 1] * d[1] + p[b + 2] * d[2];
    const sc = p[c] * d[0] + p[c + 1] * d[1] + p[c + 2] * d[2];
    if (Math.min(sa, sb, sc) < bed - 0.05) continue;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    // Facing the bed: the outward normal points the way of `down`.
    if (nx * d[0] + ny * d[1] + nz * d[2] > 0) area += ((open ? open[t / 3] : 1) * Math.hypot(nx, ny, nz)) / 2;
  }
  return area;
}

/** The outward normals of the largest flat areas of a mesh (triangles grouped by a normal within approximately 1 degree). */
function flatNormals(mesh: Mesh, count: number, open: Float32Array | null): V3[] {
  const p = mesh.positions;
  const ix = mesh.indices;
  const groups = new Map<string, { n: V3; a: number }>();
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz);
    const share = open ? open[t / 3] : 1;
    if (!(twice > 0) || !share) continue;
    const key = `${Math.round((nx / twice) * 60)},${Math.round((ny / twice) * 60)},${Math.round((nz / twice) * 60)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { n: [0, 0, 0], a: 0 }));
    g.n[0] += (share * nx) / 2;
    g.n[1] += (share * ny) / 2;
    g.n[2] += (share * nz) / 2;
    g.a += (share * twice) / 2;
  }
  return [...groups.values()]
    .sort((x, y) => y.a - x.a)
    .slice(0, count)
    .map((g) => {
      const l = Math.hypot(...g.n);
      return [g.n[0] / l, g.n[1] / l, g.n[2] / l] as V3;
    });
}

/**
 * How much of each triangle lies on the outer surface of a mesh of shells, as a slicer joins the shells, from 0 to 1:
 * a triangle inside another shell or against one (closer than FUSE_GAP) needs no support and never lies on the bed.
 * Null for a mesh with one shell.
 */
export function openShare(m: Mesh | ShellMesh): Float32Array | null {
  if (!("shells" in m) || m.shells.length < 2) return null;
  return openFrom(buriedFaces(m, m.shells, FUSE_GAP));
}

/** The share of each triangle on the outer surface from the share buried (buriedFaces with FUSE_GAP), in place; null where none is buried. */
export function openFrom(share: Float32Array): Float32Array | null {
  if (!share.some((x) => x > 0)) return null;
  for (let t = 0; t < share.length; t++) share[t] = 1 - share[t];
  return share;
}

/**
 * The area that needs support with `down` toward the bed: triangles that face downward and lean less than `angle`
 * degrees from the horizontal, other than those on the bed (overhangArea of printcheck.ts), each counted for its share
 * on the outer surface.
 */
function supportArea(mesh: Mesh, d: V3, angle: number, open: Float32Array | null): number {
  if (!open) return overhangArea(mesh, d, angle);
  const limit = Math.cos((angle * Math.PI) / 180);
  const p = mesh.positions;
  const ix = mesh.indices;
  const bed = span(p, d)[1];
  let area = 0;
  for (let t = 0; t < ix.length / 3; t++) {
    if (!open[t]) continue;
    const a = 3 * ix[3 * t], b = 3 * ix[3 * t + 1], c = 3 * ix[3 * t + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz);
    if (twice < 1e-12 || (nx * d[0] + ny * d[1] + nz * d[2]) / twice <= limit) continue;
    const sa = p[a] * d[0] + p[a + 1] * d[1] + p[a + 2] * d[2];
    const sb = p[b] * d[0] + p[b + 1] * d[1] + p[b + 2] * d[2];
    const sc = p[c] * d[0] + p[c + 1] * d[1] + p[c + 2] * d[2];
    if (Math.min(sa, sb, sc) >= bed - ON_BED) continue;
    area += (open[t] * twice) / 2;
  }
  return area;
}

/** A triangle lies on the bed within this distance of the bed, mm, as in printcheck.ts. */
const ON_BED = 0.02;

/** A piece rests on the bed if this much of it (mm², at the scale of the model) lies on the bed: a pad of 2 x 2 mm. */
const REST = 4;

/**
 * The ways down a piece may be laid: the sides of the assembly's box, then the outward normals of the largest flat areas
 * of the piece. `open` is the share of each triangle on the outer surface (openShare).
 */
export function layDowns(mesh: Mesh | ShellMesh, open: Float32Array | null): V3[] {
  const downs: V3[] = [];
  const add = (v: V3) => {
    if (!downs.some((o) => o[0] * v[0] + o[1] * v[1] + o[2] * v[2] > 1 - 1e-6)) downs.push(v);
  };
  for (const v of [[0, 0, -1], [0, 0, 1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]] as V3[]) add(v);
  for (const n of flatNormals(mesh, 12, open)) add(n);
  return downs;
}

/** The support of a piece laid with `down` toward the bed: as laid, or after the cuts into flat slabs (support.ts). */
export interface SupportPlan {
  /** The volume of support (mm³), the score of the plan (the support plus the penalty for the bits), and the cuts. */
  support: number;
  score: number;
  cuts: number[];
}

/** The support plan of one way down: with `slabs`, the cuts into flat slabs, where the piece fits the room that way. */
export function supportPlan(mesh: Mesh | ShellMesh, down: V3, angle: number, room: V3, slabs: boolean): SupportPlan {
  const fits = fitsBed(bedFrame(mesh, down, [0, 0]).size, [room[0], room[1], room[2]]);
  const profile = supportProfile(mesh, down, angle);
  const plan = slabs && fits ? slabCuts(profile) : null;
  return plan ? { support: plan.volume, score: plan.score, cuts: plan.at } : { support: profile.volume, score: profile.volume, cuts: [] };
}

/**
 * Lay a piece on the bed: on a side of the assembly's box or on one of the largest flat areas of the piece (layDowns),
 * choosing a way that fits the room on the bed, rests on the bed, and needs the least support (support.ts; then the
 * least area to support, the lowest print, and the largest contact with the bed). With `slabs`, a piece that fits may be
 * cut across into flat slabs that need less support, each bit printed apart counted as SLAB_PENALTY of support; the cuts
 * come back with the piece laid whole. `open` is the share of each triangle on the outer surface (openShare), where
 * found already; `plans`, the support plan of each way down of layDowns, where found already (by helpers).
 */
export function layPiece(mesh: Mesh | ShellMesh, room: V3, angle: number, open = openShare(mesh), slabs = false, plans?: SupportPlan[]): LaidPiece {
  const downs = layDowns(mesh, open);
  const tried = downs.map((d, k) => {
    const frame = bedFrame(mesh, d, [0, 0]);
    const plan = plans?.[k] ?? supportPlan(mesh, d, angle, room, slabs);
    return {
      down: d,
      size: frame.size,
      fits: fitsBed(frame.size, [room[0], room[1], room[2]]),
      support: plan.support,
      score: plan.score,
      cuts: plan.cuts,
      overhang: supportArea(mesh, d, angle, open),
      contact: contactArea(mesh, d, open),
    };
  });
  // Amounts within half a percent of the largest count as equal, so that rounding does not decide the order.
  const most = tried.reduce((a, o) => Math.max(a, o.score), 1);
  const widest = tried.reduce((a, o) => Math.max(a, o.overhang), 1);
  const band = (o: { score: number }) => Math.round((o.score / most) * 200);
  const areaBand = (o: { overhang: number }) => Math.round((o.overhang / widest) * 200);
  const rests = (o: { contact: number }) => Number(o.contact >= REST);
  tried.sort((a, b) => Number(b.fits) - Number(a.fits) || rests(b) - rests(a) || band(a) - band(b) || areaBand(a) - areaBand(b) || a.size[2] - b.size[2] || b.contact - a.contact);
  const best = tried[0];
  // The piece with its corner at the origin: a bed of the size of the piece itself.
  const frame = bedFrame(mesh, best.down, [best.size[0], best.size[1]]);
  return { down: best.down, mesh: onBed(mesh, frame), size: frame.size, overhang: best.overhang, support: best.support, fits: best.fits, cuts: best.cuts };
}
