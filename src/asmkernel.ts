// Kernel work on a whole assembly: placed solids checked for overlap, written to one STEP file, and a STEP file
// with several solids split into its solids. Runs in the worker (and directly in Node for tests).
import { K, R } from "./kernel/index.ts";
import { NO_IGES } from "./iges.ts";
import { shareImport } from "./engine.ts";
import type { Quat } from "./assembly.ts";
import { DRAWING_MAX_PARTS, drawingTooLarge } from "./model.ts";
import type { V3, DrawingSettings } from "./model.ts";
import { drawingSheet, isoAnchors } from "./drawing.ts";
import type { PartMeta, Sheet } from "./drawing.ts";
import { fromXcaf } from "./stepnames.ts";
import type { StepNode, StepSolid } from "./stepnames.ts";

export interface PlacedBody {
  id: string;
  name: string;
  /** The solid of the part, in part coordinates. Not consumed. */
  body: any;
  pos: V3;
  quat: Quat;
  color?: string;
  /**
   * The part this is an instance of, or on a drawing the line of the parts list that holds the placement (a part or a
   * sub-assembly): the placements of one line share a balloon.
   */
  part?: string;
}

export interface Overlap {
  a: string;
  b: string;
  /** Volume shared by the two parts, mm^3. */
  volume: number;
  /** The box around the shared volume. */
  box: { min: V3; max: V3 };
  /** The kernel could not intersect the two parts, so the check cannot tell: volume is 0 and box is where the boxes of the parts meet. */
  failed?: true;
}

/** A copy of a solid moved to its place in the assembly. The caller deletes the copy. */
export function placed(body: any, pos: V3, quat: Quat): any {
  let shape = body.clone();
  const [x, y, z, w] = quat;
  const s = Math.hypot(x, y, z);
  if (s > 1e-12) {
    const angle = (2 * Math.atan2(s, w) * 180) / Math.PI;
    shape = shape.rotate(angle, [0, 0, 0], [x / s, y / s, z / s]);
  }
  if (pos[0] || pos[1] || pos[2]) shape = shape.translate(pos[0], pos[1], pos[2]);
  return shape;
}

/**
 * Pairs of placed parts that share volume. Parts that only touch (a face on a face) share none. A shared volume
 * below one millionth of the smaller part is taken as touching. A pair the kernel cannot intersect is listed as failed.
 */
export function overlaps(items: PlacedBody[]): Overlap[] {
  const shapes = items.map((i) => placed(i.body, i.pos, i.quat));
  const boxes = shapes.map((s) => s.boundingBox.bounds as [V3, V3]);
  const vols = shapes.map((s) => R.measureVolume(s) as number);
  // A surface body (faces that enclose nothing) has no volume to share with another part.
  const solid = shapes.map((s) => {
    for (const _one of R.iterTopo(s.wrapped, "solid")) {
      void _one;
      return true;
    }
    return false;
  });
  const out: Overlap[] = [];
  try {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const [a0, a1] = boxes[i];
        const [b0, b1] = boxes[j];
        if (!solid[i] || !solid[j]) continue;
        if ([0, 1, 2].some((k) => a1[k] <= b0[k] || b1[k] <= a0[k])) continue; // the boxes do not overlap
        let common: any = null;
        try {
          common = shapes[i].clone().intersect(shapes[j].clone());
          const volume = common ? (R.measureVolume(common) as number) : 0;
          if (volume > 1e-6 * Math.min(vols[i], vols[j]) && volume > 1e-9) {
            const [lo, hi] = common.boundingBox.bounds as [V3, V3];
            out.push({ a: items[i].id, b: items[j].id, volume, box: { min: [...lo] as V3, max: [...hi] as V3 } });
          }
        } catch {
          // The check cannot say: the pair is listed, so a failed intersection does not read as no overlap.
          const min = [0, 1, 2].map((k) => Math.max(a0[k], b0[k])) as V3;
          const max = [0, 1, 2].map((k) => Math.min(a1[k], b1[k])) as V3;
          out.push({ a: items[i].id, b: items[j].id, volume: 0, box: { min, max }, failed: true });
        } finally {
          common?.delete?.();
        }
      }
    }
  } finally {
    for (const s of shapes) s.delete?.();
  }
  return out;
}

export interface Clearance {
  a: string;
  b: string;
  /** The smallest distance between the two parts, mm. */
  gap: number;
  /** The two points that are that close, one on each part. */
  pa: V3;
  pb: V3;
}

/** Parts closer than this, in millimeters, touch: faces laid on faces by a mate are this close or closer. */
const TOUCH = 1e-3;

/**
 * Pairs of placed parts closer than `limit` millimeters that do not touch. Parts that touch or share volume (the
 * overlap check finds those) are left out. Only pairs whose boxes come within `limit` of each other are measured.
 */
export function clearances(items: PlacedBody[], limit: number): Clearance[] {
  const shapes = items.map((i) => placed(i.body, i.pos, i.quat));
  const boxes = shapes.map((s) => s.boundingBox.bounds as [V3, V3]);
  const out: Clearance[] = [];
  try {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const [a0, a1] = boxes[i];
        const [b0, b1] = boxes[j];
        if ([0, 1, 2].some((k) => a1[k] + limit <= b0[k] || b1[k] + limit <= a0[k])) continue; // the boxes are too far apart
        const d = K.distance(shapes[i], shapes[j]);
        if (d && d.distance > TOUCH && d.distance < limit) out.push({ a: items[i].id, b: items[j].id, gap: d.distance, pa: d.a, pb: d.b });
      }
    }
  } finally {
    for (const s of shapes) s.delete?.();
  }
  return out.sort((x, y) => x.gap - y.gap);
}

/** Every placed part in its place, as one shape (for a drawing of the assembly). The caller deletes the shape. */
export function assemblyShape(items: PlacedBody[]): any {
  if (!items.length) throw new Error("The assembly has no parts to draw");
  return R.makeCompound(items.map((i) => placed(i.body, i.pos, i.quat)));
}

/** Each solid, numbered, to tell one list of placed solids from another. */
const solidIds = new WeakMap<object, number>();
let nextSolidId = 1;
const solidId = (b: object): number => {
  let k = solidIds.get(b);
  if (k === undefined) solidIds.set(b, (k = nextSolidId++));
  return k;
};

/**
 * The assembly drawn last, kept while the drawing dialog draws it again with other settings: the whole as one shape
 * (its views are kept with it, see viewsOf in drawing.ts) and the balloon points of each numbering of the parts.
 */
let lastDrawn: { sig: string; whole: any; balloons: Map<string, ReturnType<typeof isoAnchors>> } | null = null;

/**
 * The drawing sheet of an assembly: the views of the whole, the parts list from `meta.assembly`, and one balloon
 * for each part that has an item number in `meta.assembly.itemOf`, aimed at the first instance in `items`.
 */
export function assemblySheet(items: PlacedBody[], meta: PartMeta, settings?: Partial<DrawingSettings>): Sheet {
  if (items.length > DRAWING_MAX_PARTS) throw new Error(drawingTooLarge(items.length));
  // The whole hangs on the solids and their places alone; the lines of the parts list (`part`) change only the balloons.
  const sig = items.map((i) => `${solidId(i.body)}@${i.pos.join(",")}/${i.quat.join(",")}`).join("|");
  if (lastDrawn?.sig !== sig) {
    lastDrawn?.whole.delete?.();
    lastDrawn = null;
    lastDrawn = { sig, whole: assemblyShape(items), balloons: new Map() };
  }
  const { whole } = lastDrawn;
  let m = meta;
  const asm = meta.assembly;
  if (asm?.itemOf) {
    const key = JSON.stringify([asm.itemOf, items.map((i) => i.part ?? "")]);
    let balloons = lastDrawn.balloons.get(key);
    if (!balloons) {
      const shapes: any[] = [];
      try {
        const targets = items.flatMap((i) => (i.part !== undefined && asm.itemOf![i.part] !== undefined ? [{ part: i.part, item: asm.itemOf![i.part], shape: placed(i.body, i.pos, i.quat) }] : []));
        for (const t of targets) shapes.push(t.shape); // one at a time: an assembly can have half a million
        balloons = isoAnchors(whole, targets);
      } finally {
        for (const sh of shapes) sh.delete?.();
      }
      lastDrawn.balloons.set(key, balloons);
    }
    m = { ...meta, assembly: { ...asm, balloons } };
  }
  // The views of an assembly are line drawings, without the shaded picture of a part drawing.
  return drawingSheet(whole, m, settings, undefined, false);
}

/** One IGES file with every placed part as a solid in its place (IGES holds no names or colors of parts here). Native kernel only. */
export function assemblyIGES(items: PlacedBody[]): Blob {
  if (!items.length) throw new Error("The assembly has no parts to export");
  if (typeof R.exportIGES !== "function") throw new Error(NO_IGES);
  const shapes = items.map((i) => placed(i.body, i.pos, i.quat));
  try {
    return R.exportIGES(shapes.map((shape) => ({ shape })));
  } finally {
    for (const s of shapes) s.delete?.();
  }
}

/** An IGES file as STEP text, which the rest of the program reads as it reads any STEP file. Native kernel only. */
export async function igesToSTEP(text: string): Promise<string> {
  if (typeof R.importIGES !== "function") throw new Error(NO_IGES);
  const shape: any = await R.importIGES(new Blob([text]));
  try {
    return await (shape.blobSTEP() as Blob).text();
  } finally {
    shape.delete?.();
  }
}

/** One STEP file with every placed part as a named, colored solid in its place. */
export function assemblySTEP(items: PlacedBody[]): Blob {
  if (!items.length) throw new Error("The assembly has no parts to export");
  const shapes = items.map((i) => placed(i.body, i.pos, i.quat));
  try {
    return R.exportSTEP(items.map((i, k) => ({ shape: shapes[k], name: i.name, color: i.color })), { unit: "MM", modelUnit: "MM" } as any);
  } finally {
    for (const s of shapes) s.delete?.();
  }
}

export interface SplitStep {
  /** The distinct solids, each as text: STEP, or the kernel's own form; or, with format "ref", the name of the solid in the geometry cache of the desktop app (see `format`). */
  parts: string[];
  /** The form of the entries of `parts`. */
  format: "step" | "brep" | "ref";
  /** The number of faces of each distinct solid (used to match the part names in the file). */
  faces: number[];
  /** Every solid of the file: which distinct solid, and where the solid sits. */
  places: { part: number; pos: V3; quat: Quat }[];
  /** How the solids nest in sub-assemblies (stepnames.ts, Nesting), in the order of `places`; absent if the kernel cannot tell. */
  nesting?: { parents: number[]; members: number[][] };
  /** How many of the parts are surface parts (skins that enclose no volume), which come last in `parts` and `places`. */
  surfaces?: number;
  /** For a file read from disk (format "ref"): the names of the products of the file, which the window would otherwise read from the text (stepnames.ts). */
  names?: { solids: StepSolid[]; tree: StepNode | null };
}

/** A rotation matrix (rows) as a unit quaternion. */
function quatOfMatrix(m: number[][]): Quat {
  const t = m[0][0] + m[1][1] + m[2][2];
  let q: Quat;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4];
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
    q = [s / 4, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s];
  } else if (m[1][1] > m[2][2]) {
    const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
    q = [(m[0][1] + m[1][0]) / s, s / 4, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s];
  } else {
    const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
    q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, s / 4, (m[1][0] - m[0][1]) / s];
  }
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/**
 * The solids of a STEP file. A file from another CAD program stores a part that is used many times (a screw)
 * as one shape with many placements; those come back as one distinct solid and its placements. A solid that is
 * stored only once keeps its place in its own geometry (position zero, no turn).
 */
export async function splitSTEP(text: string): Promise<SplitStep> {
  // The native kernel reads the file through XCAF: the names, the structure and the colors come with the shape.
  // A file that XCAF cannot read, and the WebAssembly kernel, take the plain reader (the names are then read from the text).
  let shape: any;
  if (typeof R.importSTEPXcaf === "function") shape = await R.importSTEPXcaf(new Blob([text])).catch(() => null);
  shape ??= await R.importSTEP(new Blob([text]));
  try {
    // The native kernel hands each solid over in its own text form, which is written and read back many times
    // faster than STEP; the WebAssembly kernel keeps to STEP.
    const format: "step" | "brep" = K.native ? "brep" : "step";
    const split = await splitShape(shape, format, async (wrapped) => {
      const solid: any = R.cast(wrapped);
      const out: string = format === "brep" ? solid.serialize() : await (solid.blobSTEP() as Blob).text();
      shareImport(out, solid); // the part made from this text need not read the text again
      return out;
    }, text);
    if (shape.wrapped?.xcaf) split.names = fromXcaf(shape.wrapped.xcaf);
    return split;
  } finally {
    shape.delete?.();
  }
}

/**
 * The solids of a shape read from a STEP file, grouped and placed as in `splitSTEP`. `emit` turns each distinct
 * solid into the entry of `parts`: a text, or the name under which the solid was stored. `whole` is the text of
 * the file, for a file of one solid (null when the file was read from disk).
 */
export async function splitShape(shape: any, format: SplitStep["format"], emit: (wrapped: any, index: number) => Promise<string>, whole: string | null): Promise<SplitStep> {
  {
    const solids: any[] = [];
    for (const s of R.iterTopo(shape.wrapped, "solid")) solids.push(s);
    // Surface parts: skins and faces that enclose no volume (a vendor model that is not a solid). Each comes in as a part for display.
    const loose: any[] = K.looseSurfaces(shape.wrapped);
    if (solids.length + loose.length <= 1 && whole !== null) return { parts: [whole], format: "step", faces: [solids.length ? (R.cast(solids[0]) as any).faces.length : 0], places: [{ part: 0, pos: [0, 0, 0], quat: [0, 0, 0, 1] }] };
    if (!solids.length && !loose.length) throw new Error("The STEP file contains no solid and no surface");
    // Group the solids that are one shape placed several times.
    const groups: { first: any; members: number[] }[] = [];
    solids.forEach((s, k) => {
      const g = groups.find((q) => K.partner(q.first, s));
      if (g) g.members.push(k);
      else groups.push({ first: s, members: [k] });
    });
    const out: SplitStep = { parts: [], format, faces: [], places: solids.map(() => ({ part: 0, pos: [0, 0, 0] as V3, quat: [0, 0, 0, 1] as Quat })) };
    const nesting = K.nesting(shape.wrapped);
    if (nesting) out.nesting = nesting;
    const stepOf = (wrapped: any): Promise<string> => emit(wrapped, out.parts.length);
    for (const g of groups) {
      // The placement of each member, as a rigid motion. Anything else (a mirror, a scale) is kept in the geometry.
      const motions = g.members.map((k) => {
        const { m, pos, scale } = K.placement(solids[k]);
        const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
        const rigid = Math.abs(det - 1) < 1e-6 && Math.abs(scale - 1) < 1e-9;
        return rigid ? { pos, quat: quatOfMatrix(m) } : null;
      });
      if (g.members.length > 1 && motions.every((m) => m)) {
        const base = K.unplaced(g.first);
        const index = out.parts.push(await stepOf(base)) - 1;
        out.faces.push((R.cast(base) as any).faces.length);
        g.members.forEach((k, j) => (out.places[k] = { part: index, ...motions[j]! }));
      } else {
        for (const k of g.members) {
          out.places[k] = { part: out.parts.push(await stepOf(solids[k])) - 1, pos: [0, 0, 0], quat: [0, 0, 0, 1] };
          out.faces.push((R.cast(solids[k]) as any).faces.length);
        }
      }
    }
    for (const g of loose) {
      out.places.push({ part: out.parts.push(await stepOf(g)) - 1, pos: [0, 0, 0], quat: [0, 0, 0, 1] });
      out.faces.push((R.cast(g) as any).faces.length);
    }
    if (loose.length) out.surfaces = loose.length;
    return out;
  }
}
