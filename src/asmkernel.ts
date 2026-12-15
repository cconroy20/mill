// Kernel work on a whole assembly: placed solids checked for overlap, written to one STEP file, and a STEP file
// with several solids split into its solids. Runs in the worker (and directly in Node for tests).
import { K, R } from "./kernel/index.ts";
import { NO_IGES } from "./iges.ts";
import { shareImport } from "./engine.ts";
import type { Quat } from "./assembly.ts";
import { rotate } from "./assembly.ts";
import { insideLoops, KEEP_ABOVE, sectionPlanes } from "./drawviews.ts";
import { projectionPrimsFast } from "./dxf.ts";
import type { SectionView, V2 } from "./model.ts";
import { DRAWING_MAX_PARTS, DRAWING_MAX_PLACED, drawingTooLarge } from "./model.ts";
import type { V3, DrawingSettings } from "./model.ts";
import { drawingOf } from "./model.ts";
import { drawingSheet, HATCH_STYLES, isoAnchors, joinSheets, sheetsOf } from "./drawing.ts";
import type { AsmSheetInfo, PartMeta, SectionData, Sheet } from "./drawing.ts";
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
  /** Hardware, which the limit on the parts of a drawing does not count. */
  hardware?: boolean;
  /** Left whole by a section whose plane runs along its center line (a screw, a pin, a shaft). */
  whole?: boolean;
  /** How far the exploded view moves the part from its place, mm. */
  off?: V3;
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

/**
 * The center line of a part in its own frame, for the parts a section leaves whole: the axis of its box whose length
 * stands apart from the other two (the length of a screw or a pin, the thickness of a washer or a nut).
 */
const axisCache = new WeakMap<object, V3>();
function ownAxis(body: any): V3 {
  let a = axisCache.get(body);
  if (!a) {
    const [lo, hi] = (body.quickBox ?? body.boundingBox).bounds as [V3, V3];
    const e = [0, 1, 2].map((k) => hi[k] - lo[k]);
    const pairs: [number, number][] = [[Math.abs(e[0] - e[1]), 2], [Math.abs(e[0] - e[2]), 1], [Math.abs(e[1] - e[2]), 0]];
    const k = pairs.sort((p, q) => p[0] - q[0])[0][1];
    a = [0, 0, 0];
    a[k] = 1;
    axisCache.set(body, a);
  }
  return a;
}

/**
 * A section of an assembly on the planes of `sv` (drawviews.ts): each part cut on its own, the parts on the side the
 * section takes away left out. A part marked `whole` (a screw, a pin, a shaft) whose center line lies along the
 * plane is drawn whole, uncut and unhatched (ASME Y14.3); one cut across its center line is cut as any other. The
 * cut faces of each part take a hatching style of their own, a different one from each part whose cut faces touch
 * theirs; the cut faces of one part, wherever they lie, share a style. The lines are found on a mesh, as the views
 * of an assembly are. Null when the plane cuts no part.
 */
export function assemblySection(items: PlacedBody[], sv: SectionView): SectionData | null {
  if (!items.length) return null;
  const shapes = items.map((i) => placed(i.body, i.pos, i.quat));
  const made: any[] = [];
  const tools: any[] = [];
  let all: any = null;
  try {
    const boxes = shapes.map((s) => (s.quickBox ?? s.boundingBox).bounds as [V3, V3]);
    const lo = [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b[0][k]))) as V3;
    const hi = [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b[1][k]))) as V3;
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    const pl = sectionPlanes(sv, lo, hi);
    const k = pl.axis;
    const r = pl.runAxis;
    const pad = 10 + diag;
    const above = KEEP_ABOVE[sv.axis];
    // One box for each leg takes away the side of its plane that the section does not keep.
    const bounds = [lo[r] - pad, ...pl.walls, hi[r] + pad];
    const away: [V3, V3][] = pl.legs.map((at, i) => {
      const a: V3 = [lo[0] - pad, lo[1] - pad, lo[2] - pad];
      const b: V3 = [hi[0] + pad, hi[1] + pad, hi[2] + pad];
      if (above) b[k] = at;
      else a[k] = at;
      a[r] = bounds[i];
      b[r] = bounds[i + 1];
      return [a, b];
    });
    for (const [a, b] of away) tools.push(R.makeBox(a, b));
    const sign = above ? -1 : 1;
    const to2 = (q: V3): V2 => (sv.axis === "y" ? [q[0], q[2]] : sv.axis === "x" ? [q[1], q[2]] : [q[0], q[1]]);
    const vec = (v: any): V3 => {
      const out: V3 = [v.x, v.y, v.z];
      v.delete?.();
      return out;
    };
    const kept: any[] = [];
    const cuts: { body: object; boundary: V2[][]; box: { x0: number; y0: number; x1: number; y1: number } }[] = [];
    items.forEach((it, j) => {
      const [blo, bhi] = boxes[j];
      const meets = away.some(([a, b]) => [0, 1, 2].every((q) => blo[q] < b[q] && a[q] < bhi[q]));
      if (!meets) return void kept.push(shapes[j]);
      if (away.some(([a, b]) => [0, 1, 2].every((q) => a[q] <= blo[q] && bhi[q] <= b[q]))) return; // wholly taken away
      if (it.whole && Math.abs(rotate(it.quat, ownAxis(it.body))[k]) < 0.5) return void kept.push(shapes[j]);
      let half = shapes[j];
      for (const t of tools) {
        half = half.cut(t);
        made.push(half);
      }
      const boundary: V2[][] = [];
      for (const f of half.faces) {
        if (f.geomType !== "PLANE") continue;
        const n = vec(f.normalAt());
        const c = vec(f.center);
        if (Math.abs(n[k] - sign) > 1e-6) continue;
        let leg = 0;
        while (leg < pl.walls.length && c[r] > pl.walls[leg]) leg++;
        if (Math.abs(c[k] - pl.legs[leg]) > 1e-6) continue;
        for (const e of f.edges) {
          const pts: V2[] = [];
          const steps = e.geomType === "LINE" ? 1 : 32;
          for (let i = 0; i <= steps; i++) pts.push(to2(vec(e.pointAt(i / steps))));
          boundary.push(pts);
        }
      }
      kept.push(half);
      if (!boundary.length) return;
      const xs = boundary.flat().map((q) => q[0]);
      const ys = boundary.flat().map((q) => q[1]);
      cuts.push({ body: it.body, boundary, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } });
    });
    if (!cuts.length || !kept.length) return null;
    // A style for each part: the first that no part touching it has, the parts with the largest cut faces first.
    const touch = 1e-3 * diag + 1e-6;
    const near = (a: (typeof cuts)[number]["box"], b: (typeof cuts)[number]["box"]) => a.x0 <= b.x1 + touch && b.x0 <= a.x1 + touch && a.y0 <= b.y1 + touch && b.y0 <= a.y1 + touch;
    const bodies = [...new Set(cuts.map((q) => q.body))];
    const area = (b: object) => cuts.filter((q) => q.body === b).reduce((t, q) => t + (q.box.x1 - q.box.x0) * (q.box.y1 - q.box.y0), 0);
    const styleOf = new Map<object, number>();
    for (const b of bodies.sort((p, q) => area(q) - area(p))) {
      const taken = new Set<number>();
      for (const q of cuts) if (q.body !== b && styleOf.has(q.body) && cuts.some((m) => m.body === b && near(m.box, q.box))) taken.add(styleOf.get(q.body)!);
      let st = 0;
      while (taken.has(st) && st < HATCH_STYLES.length - 1) st++;
      styleOf.set(b, st);
    }
    all = R.makeCompound(kept);
    const fast = Math.max(0.005, 5e-5 * diag);
    // A round edge seen edge-on (the top of the head of a screw drawn whole) comes as a flat polyline, which the sheet
    // would drop: it is a line.
    let prims = projectionPrimsFast(all, sv.axis === "y" ? "front" : sv.axis === "x" ? "left" : "bottom", fast).map((p) => {
      if (p.t !== "poly") return p;
      const xs = p.pts.map((q) => q[0]);
      const ys = p.pts.map((q) => q[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      if (x1 - x0 >= 1e-6 && y1 - y0 >= 1e-6) return p;
      return { t: "line" as const, a: [x0, y0] as V2, b: [x1, y1] as V2, ...(p.layer ? { layer: p.layer } : {}) };
    });
    const boundary = cuts.flatMap((q) => q.boundary);
    // Step walls: lines along a wall inside the cut faces on both sides of it.
    if (pl.walls.length) {
      const d = 1e-3 * diag;
      const along = (a: V2, b: V2, w: number) => Math.abs(a[0] - w) < 1e-6 * diag && Math.abs(b[0] - w) < 1e-6 * diag;
      prims = prims.filter((p) => {
        if (p.t !== "line") return true;
        const w = pl.walls.find((x) => along(p.a, p.b, x));
        if (w === undefined) return true;
        const m: V2 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
        return !(insideLoops(boundary, [w - d, m[1]]) && insideLoops(boundary, [w + d, m[1]]));
      });
    }
    return { axis: sv.axis, front: prims, boundary, cut: pl.legs[0], lo: lo[k], hi: hi[k], legs: pl.legs, walls: pl.walls, parts: cuts.map((q) => ({ boundary: q.boundary, style: styleOf.get(q.body)! })) };
  } finally {
    try {
      all?.delete?.();
      for (const t of tools) t.delete?.();
      for (const m of made) m.delete?.();
      for (const s of shapes) s.delete?.();
    } catch {
      /* memory is reclaimed with the worker */
    }
  }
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
let lastDrawn: { sig: string; whole: any; balloons: Map<string, ReturnType<typeof isoAnchors>>; details: Map<string, any>; sections: Map<string, SectionData | null> } | null = null;

/** The placements `items` in their places as one shape, kept in `kept` under their signature (the caller does not delete it). */
function keptShape(kept: Map<string, any>, items: PlacedBody[]): any {
  const sig = items.map((i) => `${solidId(i.body)}@${i.pos.join(",")}/${i.quat.join(",")}`).join("|");
  let shape = kept.get(sig);
  if (!shape) {
    // A few at most: the items drawn on sheets of their own.
    if (kept.size >= 8) {
      const [first, old] = kept.entries().next().value!;
      kept.delete(first);
      old.delete?.();
    }
    kept.set(sig, (shape = assemblyShape(items)));
  }
  return shape;
}

/**
 * The settings of the sheet of an item drawn on its own: the four views of a new drawing at the largest scale that fits
 * a sheet of the size of the assembly's, with the words of the title block of the assembly's.
 */
function itemSettings(st: ReturnType<typeof drawingOf>, size: string): Partial<DrawingSettings> {
  return {
    sheet: size as DrawingSettings["sheet"],
    scale: "auto",
    sheetCount: 1,
    views: { front: true, top: true, right: true, left: false, back: false, bottom: false, iso: true },
    autoViews: false,
    gdt: false,
    units: st.units,
    decimals: st.decimals,
    zones: st.zones,
    number: st.number,
    revision: st.revision,
    drawnBy: st.drawnBy,
    generalNotes: "",
    ...(st.materialNotes ? { materialNotes: true } : {}),
  };
}

/**
 * The drawing sheet of an assembly: the views of the whole, the parts list from `meta.assembly`, and one balloon
 * for each part that has an item number in `meta.assembly.itemOf`, aimed at the first instance in `items`.
 */
export function assemblySheet(items: PlacedBody[], meta: PartMeta, settings?: Partial<DrawingSettings>): Sheet {
  const parts = items.filter((i) => !i.hardware).length;
  if (parts > DRAWING_MAX_PARTS) throw new Error(drawingTooLarge(parts));
  if (items.length > DRAWING_MAX_PLACED) throw new Error(drawingTooLarge(items.length, "assembly", true));
  // The whole hangs on the solids and their places alone; the lines of the parts list (`part`) change only the balloons.
  const sig = items.map((i) => `${solidId(i.body)}@${i.pos.join(",")}/${i.quat.join(",")}`).join("|");
  if (lastDrawn?.sig !== sig) {
    lastDrawn?.whole.delete?.();
    for (const d of lastDrawn?.details.values() ?? []) d.delete?.();
    lastDrawn = null;
    lastDrawn = { sig, whole: assemblyShape(items), balloons: new Map(), details: new Map(), sections: new Map() };
  }
  const { whole } = lastDrawn;
  // The exploded view: the isometric view and its balloons show the parts moved, the other views the parts in place.
  const moved = items.some((i) => i.off) ? items.map((i) => (i.off ? { ...i, pos: [i.pos[0] + i.off[0], i.pos[1] + i.off[1], i.pos[2] + i.off[2]] as V3 } : i)) : null;
  const iso = moved ? keptShape(lastDrawn.details, moved) : undefined;
  let m = meta;
  const asm = meta.assembly;
  if (asm?.itemOf) {
    const shown = moved ?? items;
    const key = JSON.stringify([asm.itemOf, items.map((i) => i.part ?? ""), moved ? items.map((i) => i.off ?? 0) : 0]);
    let balloons = lastDrawn.balloons.get(key);
    if (!balloons) {
      const shapes: any[] = [];
      try {
        const targets = shown.flatMap((i) => (i.part !== undefined && asm.itemOf![i.part] !== undefined ? [{ part: i.part, item: asm.itemOf![i.part], shape: placed(i.body, i.pos, i.quat) }] : []));
        for (const t of targets) shapes.push(t.shape); // one at a time: an assembly can have half a million
        balloons = isoAnchors(iso ?? whole, targets);
      } finally {
        for (const sh of shapes) sh.delete?.();
      }
      lastDrawn.balloons.set(key, balloons);
    }
    m = { ...meta, assembly: { ...asm, balloons } };
  }
  // The views of an assembly are line drawings, without the shaded picture of a part drawing. A section is cut part by
  // part, and kept while the dialog draws the sheet again.
  const sections = lastDrawn.sections;
  const section = (sv: SectionView): SectionData | null => {
    const key = `${sv.axis}|${sv.offset}|${JSON.stringify(sv.steps ?? [])}|${items.map((i) => (i.whole ? 1 : 0)).join("")}`;
    if (!sections.has(key)) {
      if (sections.size >= 6) sections.delete(sections.keys().next().value!);
      let sd: SectionData | null = null;
      try {
        sd = assemblySection(items, sv);
      } catch {
        sd = null;
      }
      sections.set(key, sd);
    }
    return sections.get(key)!;
  };
  const sheet = drawingSheet(whole, m, settings, undefined, false, { section, ...(iso ? { iso } : {}) });
  const details = (asm?.details ?? []).map((d) => ({ d, own: items.filter((i) => d.ids.includes(i.id)) })).filter((x) => x.own.length);
  if (!details.length) return sheet;
  // Each item drawn again on a sheet of its own, larger, after the sheets of the assembly (and of its parts list).
  // Those sheets show what they show: no dimension of theirs is hidden or moved in the dialog.
  const st = drawingOf(settings);
  const pages = sheetsOf(sheet);
  for (const { d, own } of details) {
    const shape = keptShape(lastDrawn!.details, own);
    // A sub-assembly: its own parts list, with a balloon for each line on its isometric view.
    let list: AsmSheetInfo = { rows: [] };
    if (d.list?.rows.length) {
      const key = JSON.stringify([d.ids, d.list.of]);
      let balloons = lastDrawn!.balloons.get(key);
      if (!balloons) {
        const shapes: any[] = [];
        try {
          const targets = own.flatMap((i) => (d.list!.of[i.id] !== undefined ? [{ part: `item:${d.list!.of[i.id]}`, item: d.list!.of[i.id], shape: placed(i.body, i.pos, i.quat) }] : []));
          for (const t of targets) shapes.push(t.shape);
          balloons = isoAnchors(shape, targets);
        } finally {
          for (const sh of shapes) sh.delete?.();
        }
        lastDrawn!.balloons.set(key, balloons);
      }
      list = { rows: d.list.rows, balloons };
    }
    const one = drawingSheet(shape, { name: meta.name, assembly: list, cont: { label: `ITEM ${d.item}`, value: d.name } }, itemSettings(st, sheet.size), undefined, false);
    for (const pg of sheetsOf(one)) {
      pages.push({
        ...pg,
        prims: pg.prims.map(({ key: _key, grp: _grp, ...p }) => p as typeof pg.prims[number]),
        dims: [],
        hiddenDims: [],
        handles: [],
        frames: [],
        images: [],
      });
    }
  }
  return joinSheets(pages);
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
    const groupOf = K.partnerGroups(solids);
    solids.forEach((s, k) => (groups[groupOf[k]] ??= { first: s, members: [] }).members.push(k));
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
