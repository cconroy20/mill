// Drawing sheet: orthographic views in third-angle projection (optionally a full section), automatic
// dimensions, diameter and radius callouts, border and title block. Produces a neutral list of sheet
// primitives (millimeters on paper) that the DXF writer, the PDF writer and the preview all consume.
import { R } from "./kernel/index.ts";
import type { Prim, SheetPrim, TextPrim } from "./dxf.ts";
import { primSegments, projectionPrims, projectionPrimsFast, writeDXF } from "./dxf.ts";
import type { AuxView, DetailView, DimOverride, DrawingSettings, SectionView, SheetSize, V2, V3 } from "./model.ts";
import { drawingOf, inPolygon, MAX_SHEETS, SCALES, SHEETS, scaleLabel, TOL_CLASSES } from "./model.ts";
import type { SheetView } from "./model.ts";
import type { ChamferNote, HoleNote } from "./holes.ts";
import { noteAt, threadSpec } from "./holes.ts";
import type { ThreadNote } from "./threads.ts";
import { fitDeviations } from "./fits.ts";
import { clipToCircle, convexHull, DETAIL_LETTERS, FreeSpace, growConvex, offsetConvex, placeConvex } from "./detail.ts";
import { textWidth, writePDFPages } from "./pdf.ts";
import { AXIS_NAME, gapsOf, Joiner, MAX_SLOPE_DIRS, MAX_SLOPE_FACES } from "./drawcheck.ts";
import type { Axis, Cover, Gap, Inventory, RoundFeature, Slope, TextMark } from "./drawcheck.ts";
import { isoX, isoY, shadeIso } from "./shade.ts";
import { DEPTH, FLATNESS, MMC, PERPENDICULAR, POSITION, PROFILE, symbolAdvance, symbolStrokes } from "./symbols.ts";
import { viewOffsets } from "./drawlayout.ts";
import type { AuxData, InclinedFace } from "./drawviews.ts";
import { auxProjection, breakLine, breakMaps, breakPrims, cutArrow, cutLine, inclinedFaces, phantomDashes, PARENT_UV, sectionPlanes, sectionProjection, squeeze, VIEW_OF_AXIS } from "./drawviews.ts";
import { anchorOf, coordText, datumSymbol as userDatum, finishNotes, finishSymbol, FLAG_BOX_SPOTS, FLAG_EDGE_SPOTS, FLAG_SIDE, flagSymbol, flagTriangle, frameSymbol, holeTable, sizeTag } from "./drawnotes.ts";
import type { HoleRow } from "./drawnotes.ts";
export { moveAlone, moveAll, viewOffsets } from "./drawlayout.ts";
import type { Shade } from "./shade.ts";
import type { FlatPattern } from "./sheetmetal.ts";

export interface PartMeta {
  name: string;
  material?: { name: string; density: number }; // density in g/cm3
  volumeMm3?: number;
  date?: string; // ISO; defaults to today
  /** Callouts of hole features (src/holes.ts); a circle of matching diameter gets the standard callout. */
  holes?: HoleNote[];
  /** Threads of the thread features (src/threads.ts): the minor diameter is drawn as thin lines along the axis. The callouts go in `holes`. */
  threads?: ThreadNote[];
  /** Chamfer features: distance (both legs, 45 degrees) and the number of edges chamfered with it. */
  chamfers?: ChamferNote[];
  /** An assembly drawing: the title block reads ASSEMBLY, and the sheet carries a parts list and balloons. */
  assembly?: AsmSheetInfo;
  /** The mass of an assembly in grams, for the title block, when each of its parts has one. */
  massG?: number;
  /** Text cut into the part or raised on it: called out by a note, the letters given no dimensions. */
  texts?: TextMark[];
  /**
   * A sheet that goes on a drawing begun on other sheets (the sheet of an item of an assembly): the shorter title
   * block of a later sheet, with `label` and `value` in its first box in place of ASSEMBLY and the name.
   */
  cont?: { label: string; value: string };
  /** A sheet metal part: the flat pattern, drawn as a view of the drawing; or why the part has none. */
  flat?: FlatPattern;
  flatError?: string;
}

/** One row of the parts list of an assembly drawing. */
export interface AsmRow {
  item: number;
  /** The part number: the drawing number of a made part, the catalog number of a bought one. */
  number?: string;
  /** The description of the item (by default the name of the part). */
  name: string;
  qty: number;
  /** Written in the QTY column in place of the count, as "AR" (as required); the balloon then shows no count. */
  qtyText?: string;
  material: string;
}

export interface AsmSheetInfo {
  rows: AsmRow[];
  /** Item number of each part id (assemblySheet reads it to find the balloon targets). */
  itemOf?: Record<string, number>;
  /**
   * One balloon per item: the point on a visible edge of the part, in the coordinates of the isometric projection,
   * and other such points, for the sheet to aim at the one nearest the edge of the view.
   */
  balloons?: { item: number; p: V2; alt?: V2[] }[];
  /**
   * The items drawn again on sheets of their own after the assembly: the item number, its description and the
   * placements of one copy. A sub-assembly comes with its own parts list (`list.rows`) and the line of that list of
   * each of its placements (`list.of`, by placement id), for the parts list and the balloons of its sheet.
   */
  details?: { item: number; name: string; ids: string[]; list?: { rows: AsmRow[]; of: Record<string, number> } }[];
  /** The exploded isometric view: a trail from each part that moved back toward its place, in the coordinates of the assembly. */
  trails?: [V3, V3][];
}

export type { ChamferNote };

/**
 * Full section of the part and the half that is kept. A plane normal to y is seen from the front (the kept half
 * is behind the plane); a plane normal to x is seen from the right (the kept half is left of the plane).
 */
export interface SectionData {
  axis: "x" | "y" | "z";
  /** Visible lines of the kept half in the coordinates of the view it replaces (front for y, right for x). */
  front: Prim[];
  boundary: V2[][]; // polylines around the cut face in the same coordinates, for the hatching
  cut: number; // coordinate of the cutting plane along its axis (y or x)
  /** The bounding box range of the axis, for the offset limit. */
  lo: number;
  hi: number;
  /** An offset section: the coordinate of each plane of the cutting line, and where the line steps from one to the next (drawviews.ts). */
  legs?: number[];
  walls?: number[];
  /**
   * A section of an assembly: the cut faces of each part on their own, each part hatched in its own style (see
   * HATCH_STYLES), so that parts side by side are told apart. `boundary` holds them all.
   */
  parts?: { boundary: V2[][]; style: number }[];
}

export interface ViewPrims {
  top: Prim[];
  front: Prim[];
  right: Prim[];
  /** The left, back and bottom views, projected only when asked for. */
  left?: Prim[];
  back?: Prim[];
  bottom?: Prim[];
  /** What the drawing must call out (drawcheck.ts); without it the sheet adds no dimensions for missed faces. */
  inv?: Inventory;
  iso?: Prim[];
  /**
   * The extents of the solid, for a sheet with the isometric view alone: the top, front and right views are then not
   * projected and are empty.
   */
  box?: { lo: V3; hi: V3 };
  /** The shaded picture of the part for the isometric view (shade.ts), `px` pixels along the longer side. */
  shade?: (px: number) => Shade | null;
  section?: SectionData;
  /** The sections and auxiliary views of the settings in order (null where a cut leaves nothing), and the inclined faces for the dialog. */
  more?: { sections: (SectionData | null)[]; aux: (AuxData | null)[]; faces: InclinedFace[]; box: { lo: V3; hi: V3 } };
}

/** A picture on the sheet: the shaded isometric view, under the lines of the view, in the box (sheet mm). */
export interface SheetImage {
  grp: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  shade: Shade;
}

export type { SheetSize };

/** One dimension on the sheet (or hidden from it), for the dialog. */
export interface DimInfo {
  key: string;
  desc: string; // what the dimension measures, in words
  text: string; // value as drawn
  /** The view the dimension belongs to on the sheet, which carries it along when the view is dragged. */
  grp?: string;
  /** How a drag moves it: a dimension line only across its own direction (x or y), a callout anywhere. */
  drag?: Drag;
  /** A dimension line: the sign of the way out from the view along the drag axis. */
  out?: number;
  /** A callout: the bend of the leader, paper mm from the origin of its view. */
  anchor?: V2;
}

export type Drag = "x" | "y" | "xy";

/** A part of the sheet that can be dragged as a whole: a view, a detail view or a note, with its box on paper. */
export interface Handle {
  grp: string;
  box: { x0: number; y0: number; x1: number; y1: number };
  drag: Drag;
  /** The scale the part is drawn at inside it (paper / model), for the views and detail views that can be resized. */
  scale?: number;
}

export interface Sheet {
  size: SheetSize;
  w: number; // mm
  h: number;
  scale: number; // paper / model
  scaleLabel: string;
  prims: SheetPrim[];
  dims: DimInfo[]; // dimensions drawn
  hiddenDims: DimInfo[]; // automatic dimensions the user has hidden
  /** The views drawn: those of the settings, or for a new drawing those chosen for it (drawingSheet). */
  views?: DrawingSettings["views"];
  /** The added sections drawn: those of the settings, with those chosen for a new drawing (drawingSheet). */
  sections?: SectionView[];
  fits: boolean; // false when a fixed sheet and scale leave the views outside the border
  /** The section as drawn: its axis, the offset after clamping, and the largest offset the part allows (mm). */
  section?: { axis: "x" | "y" | "z"; offset: number; limit: number };
  /**
   * The views of drawviews.ts as drawn, on the first sheet: for each section its plane within the limit, whether it
   * stands on the sheet, the inclined faces to choose an auxiliary view from, and the box of the part for the breaks.
   */
  extras?: { short?: boolean; sections: { offset: number; limit: number; shown: boolean; letter: string; run: [number, number]; mid: number }[]; aux: { shown: boolean; letter: string }[]; faces: InclinedFace[]; box: { lo: V3; hi: V3 } };
  /**
   * A sheet metal part, on the first sheet: whether the flat pattern view stands on the drawing, its scale and sheet,
   * or why the part has no flat pattern.
   */
  flat?: { shown: boolean; scale?: number; sheet?: number; error?: string };
  /** Pictures under the lines: the shaded isometric view. */
  images: SheetImage[];
  /** What the sheet dimensions and calls out, in part coordinates, for the check (drawcheck.ts). */
  cover: Cover;
  /**
   * Where each view stands on the sheet, for turning a click into the coordinates of the view: a point (u, v) of
   * the view is drawn at ((u - u0) * s + x, (v - v0) * s + y), s the scale of the view. The box is the view without
   * its dimensions.
   */
  frames: { name: AnyView; u0: number; v0: number; x: number; y: number; s: number; box: { x0: number; y0: number; x1: number; y1: number } }[];
  handles: Handle[];
  /** The number of this sheet, from 1, and how many sheets the drawing has. */
  sheetNo: number;
  sheetCount: number;
  /**
   * The sheets after the first, on the first sheet only. The first sheet carries what belongs to the whole drawing:
   * the hidden dimensions, `fits`, `cover`, `views` and `section`.
   */
  more?: Sheet[];
}

export { SHEETS, SCALES, scaleLabel };

// Sizes on paper, millimeters. They do not change with the drawing scale. Text sizes are em heights; the capitals
// stand CAP times as tall. The values follow ASME Y14.2 and the SolidWorks drawing defaults.
/** The most position dimensions on one side of a view; past it the holes of the view are listed in a hole table. A convention of this program. */
const MAX_POSITIONS = 12;
const MARGIN = 10; // sheet edge to border
const PAD = 8; // border to content
const CAP = 0.718; // cap height of Helvetica, per em
export const TEXT_H = 4.2; // dimensions, callouts and notes: capitals 3 mm tall, the ASME minimum
const TOL_H = TEXT_H; // tolerances stand as tall as the dimension they follow
const TOL_GAP = 1.2; // between the two rows of stacked limits
const VIEW_H = 8.2; // section and detail labels, cutting-plane and detail letters: capitals 5.9 mm tall
const LABEL_H = 2.8; // field labels of the title block: capitals 2 mm tall
export const ARROW_L = 3;
export const ARROW_W = 0.5; // half width
const DIM_OFF0 = 10; // view edge to the first dimension line
const SP = 8; // between stacked dimension lines
export const EXT_GAP = 1.3; // between the part and an extension line
export const EXT_OVER = 3.2; // an extension line runs this far past its dimension line
const GROOVE_DETAIL_OPEN = 5; // paper mm: grooves narrower than this on the sheet get a detail view
const GROOVE_DETAIL_R = 36; // paper mm: the largest radius of the circle of a groove detail, at the largest round scale
const GROOVE_DETAIL_PAD = 12; // paper mm: room beside and above the circle of a groove detail for its angles
/** A detail view of holes of the hole table whose tags crowd at the sheet scale: the tags stand in the detail. */
interface TagDetail {
  key: string;
  d: DetailView;
  placed?: { pg: number; ox: number; oy: number; ks: number; box: Box };
}
const TAG_ROOM = 7; // paper mm: tagged holes closer than this crowd their tags
const TAG_DETAIL_DESC = "Detail view of holes of the hole table, with their tags";
const GROOVE_DETAIL_DESC = "Detail view of one groove, with the angles of the grooves";

/** A detail view made for a set of grooves, and where it stands once placed (paper mm). */
interface GrooveDetail {
  pv: Placed;
  vee: Vee;
  n: number;
  key: string;
  d: DetailView;
  placed?: { pg: number; ox: number; oy: number; ks: number; box: Box };
}

/** The largest scale of a detail, 1, 2, 2.5, 4, 5 or 8 times a power of ten, at most `v`. */
function detailScale(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  return [8, 5, 4, 2.5, 2, 1].map((k) => k * p).find((q) => q <= v + 1e-9) ?? p;
}
export const TEXT_CLR = 1; // a dimension line stops this far short of its text
export const SHOULDER = 6; // horizontal end of a leader
const GAP_X = 12; // clearance between the dimensions of the front view and of the right view
const GAP_Y = 14; // clearance between the front and top views beyond their dimensions
// Center marks: a solid cross at the center, a gap, then center-line arms that reach CM_OVER beyond the circle.
const CM_CROSS = 2;
const CM_GAP = 2;
const CM_OVER = 2;
// Center lines: long dash, gap, short dash, gap.
const CL_LONG = 15.24;
const CL_SHORT = 1.27;
const CL_GAP = 1.27;
const TB_W = 150; // title block, parts list and revision block


/** Number format of the drawing: up to 2 decimals, trailing zeros dropped. */
export function fmtDim(v: number): string {
  const s = Number(v.toFixed(2)).toString();
  return s === "-0" ? "0" : s;
}

const trimNum = (v: number, dp: number): string => {
  const s = Number(v.toFixed(dp)).toString();
  return s === "-0" ? "0" : s;
};

/** The fewest decimals (up to `max`) that write `v` exactly, or -1 when none do. */
const exactDecimals = (v: number, max: number): number => {
  for (let d = 0; d <= max; d++) if (Math.abs(Number(v.toFixed(d)) - v) < 5e-7 * Math.max(1, Math.abs(v))) return d;
  return -1;
};

/**
 * `v` rounded to `d` decimals, a half away from zero (6.35 to 6.4). A value less than 1e-6 below the half counts as
 * the half, so a measured 6.3499999 rounds as 6.35 does.
 */
const roundHalfUp = (v: number, d: number): number => {
  const k = 10 ** d;
  return (Math.sign(v) * Math.round((Math.abs(v) + 1e-6) * k)) / k;
};

/**
 * A value in the drawing's units as the sheet writes it. With a tolerance block the value is rounded to the decimals
 * of its class `dp`, trailing zeros kept, so the value printed tells the class (6.35 prints as 6.4 in the X.X class;
 * a dimension that must show 6.35 takes the X.XX class); inches drop the leading zero (.250). Without the block,
 * `dp` decimals at most and trailing zeros dropped.
 */
function numText(v: number, dp: number, st: DrawingSettings): string {
  if (st.tolStyle !== "block") return noLead(trimNum(v, dp), st.units);
  let s = roundHalfUp(v, dp).toFixed(dp);
  if (Number(s) === 0) s = s.replace("-", "");
  return noLead(s, st.units);
}

/** An inch value without its leading zero (ASME Y14.5: .250, -.5); millimeters keep it. */
const noLead = (s: string, units: "mm" | "inch"): string => (units === "inch" ? s.replace(/^([+-]?)0\./, "$1.") : s);

/** The decimals of a dimension: its own choice, or the sheet's. */
const dpOf = (ov: DimOverride | undefined, st: DrawingSettings): number => ov?.dp ?? st.decimals;

/** Capitals, as the sheet letters its notes and blocks. A unit after the micro sign stays as typed (3.2 µm), and so does Ra. */
const caps = (s: string): string => s.replace(/\u00b5[A-Za-z]*|\bRa\b|(?:(?!\bRa\b)[^\u00b5])+/g, (m) => (m[0] === "\u00b5" || m === "Ra" ? m : m.toUpperCase()));

// ---------- geometry helpers ----------

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function primBox(p: Prim): Box {
  const pts: V2[] = [];
  if (p.t === "line") pts.push(p.a, p.b);
  else if (p.t === "poly") pts.push(...p.pts);
  else if (p.t === "circle") pts.push([p.c[0] - p.r, p.c[1] - p.r], [p.c[0] + p.r, p.c[1] + p.r]);
  else {
    const rad = Math.PI / 180;
    const at = (d: number): V2 => [p.c[0] + p.r * Math.cos(d * rad), p.c[1] + p.r * Math.sin(d * rad)];
    let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
    if (sweep === 0) sweep = 360;
    pts.push(at(p.a0), at(p.a0 + sweep));
    for (let q = Math.ceil(p.a0 / 90) * 90; q < p.a0 + sweep; q += 90) pts.push(at(q));
  }
  return {
    x0: Math.min(...pts.map((q) => q[0])),
    y0: Math.min(...pts.map((q) => q[1])),
    x1: Math.max(...pts.map((q) => q[0])),
    y1: Math.max(...pts.map((q) => q[1])),
  };
}

function boxOfPts(pts: V2[]): Box {
  return { x0: Math.min(...pts.map((q) => q[0])), y0: Math.min(...pts.map((q) => q[1])), x1: Math.max(...pts.map((q) => q[0])), y1: Math.max(...pts.map((q) => q[1])) };
}

function boxOf(prims: Prim[]): Box {
  const bs = prims.map(primBox);
  if (!bs.length) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return {
    x0: Math.min(...bs.map((b) => b.x0)),
    y0: Math.min(...bs.map((b) => b.y0)),
    x1: Math.max(...bs.map((b) => b.x1)),
    y1: Math.max(...bs.map((b) => b.y1)),
  };
}

/** Scale by s about the reference corner and move that corner to (ox, oy). */
function place(p: Prim, b: { x0: number; y0: number }, s: number, ox: number, oy: number): Prim {
  const pt = (q: V2): V2 => [(q[0] - b.x0) * s + ox, (q[1] - b.y0) * s + oy];
  switch (p.t) {
    case "line":
      return { ...p, a: pt(p.a), b: pt(p.b) };
    case "poly":
      return { ...p, pts: p.pts.map(pt) };
    case "circle":
      return { ...p, c: pt(p.c), r: p.r * s };
    case "arc":
      return { ...p, c: pt(p.c), r: p.r * s };
  }
}

/** Rename the projection layers and drop duplicate lines (HLR reports shared edges twice). */
function clean(prims: Prim[], seams: { p: number; r: number }[] = []): Prim[] {
  const seen = new Set<string>();
  const out: Prim[] = [];
  const key = (p: Prim) => {
    if (p.t !== "line") return "";
    const f = (q: V2) => `${q[0].toFixed(5)},${q[1].toFixed(5)}`;
    const a = f(p.a);
    const b = f(p.b);
    return `${p.layer}|${a < b ? a + ">" + b : b + ">" + a}`;
  };
  for (const p of prims) {
    const q = { ...p, layer: p.layer === "HIDDEN" ? "HIDDEN" : "VISIBLE" } as Prim;
    const k = key(q);
    if (k) {
      if (seen.has(k)) continue;
      seen.add(k);
    }
    out.push(q);
  }
  return dropSeams(out, seams);
}

/**
 * A cylinder wall seen edge-on in the right view shows its seam as a hidden line at the hole center, between the
 * two silhouette lines. Drop hidden vertical lines at the given centers (`p`) that have both silhouettes (p +- r).
 */
function dropSeams(prims: Prim[], seams: { p: number; r: number }[]): Prim[] {
  const vert = prims.filter((q): q is Extract<Prim, { t: "line" }> => q.t === "line" && q.layer === "HIDDEN" && Math.abs(q.a[0] - q.b[0]) < 1e-6 * Math.max(1, Math.abs(q.a[0])));
  const tol = 1e-4 * Math.max(1, ...vert.map((l) => Math.abs(l.b[1] - l.a[1])));
  const has = (x: number) => vert.some((l) => Math.abs(l.a[0] - x) < tol);
  const drop = new Set<Prim>();
  for (const l of vert) if (seams.some((sm) => Math.abs(l.a[0] - sm.p) < tol && has(sm.p - sm.r) && has(sm.p + sm.r))) drop.add(l);
  return drop.size ? prims.filter((q) => !drop.has(q)) : prims;
}

/**
 * Mark the lines of a view that belong to the letters of a text (TextMark) with the number of the text: the lines
 * that lie wholly within the box of one of the letters as the view sees the box. The lines are drawn; a note gives
 * the text, and the letters take no dimensions. Returns `prims`.
 */
function markText(view: AnyView, prims: Prim[], texts: readonly TextMark[]): Prim[] {
  if (!texts.length) return prims;
  const m = AXMAP[view];
  const uv = (q: V3): V2 => [m.u[1] * q[m.u[0]], m.v[1] * q[m.v[0]]];
  const outlines: { k: number; poly: V2[]; box: Box }[] = [];
  texts.forEach((t, k) => {
    // The ends of the lines of a letter lie on the edges of its box: a margin of a few percent of the letter height.
    const tol = 0.03 * t.size;
    for (const b of t.boxes) {
      const corners: V2[] = [];
      for (const i of [0, 1]) for (const j of [0, 1]) for (const l of [0, 1]) corners.push(uv([0, 1, 2].map((a) => b.o[a] + i * b.e[0][a] + j * b.e[1][a] + l * b.e[2][a]) as V3));
      const poly = growConvex(convexHull(corners), tol, tol);
      outlines.push({ k, poly, box: boxOfPts(poly) });
    }
  });
  const inside = (poly: V2[], q: V2): boolean => {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) < 0) return false;
    }
    return true;
  };
  for (const p of prims) {
    const pts = primSegments(p).flat();
    for (const o of outlines) {
      if (!pts.every((q) => q[0] >= o.box.x0 && q[0] <= o.box.x1 && q[1] >= o.box.y0 && q[1] <= o.box.y1)) continue;
      // A line may run on from one letter into the next where the letters touch.
      const own = outlines.filter((q) => q.k === o.k);
      if (pts.every((q) => own.some((w) => inside(w.poly, q)))) {
        p.mark = o.k;
        break;
      }
    }
  }
  return prims;
}

type Seg = [V2, V2];

const segsOf = (p: SheetPrim): Seg[] => (p.t === "text" || p.t === "tri" ? [] : primSegments(p));

export function textBox(t: TextPrim): Box {
  const w = textWidth(t.s, t.h);
  const sx = t.align === "c" ? -w / 2 : t.align === "r" ? -w : 0;
  const rot = ((t.rot ?? 0) * Math.PI) / 180;
  const co = Math.cos(rot);
  const si = Math.sin(rot);
  const cs: V2[] = [
    [sx, -0.25 * t.h],
    [sx + w, -0.25 * t.h],
    [sx + w, 0.85 * t.h],
    [sx, 0.85 * t.h],
  ].map(([u, v]) => [t.p[0] + u * co - v * si, t.p[1] + u * si + v * co] as V2);
  return { x0: Math.min(...cs.map((c) => c[0])), x1: Math.max(...cs.map((c) => c[0])), y0: Math.min(...cs.map((c) => c[1])), y1: Math.max(...cs.map((c) => c[1])) };
}

const inflate = (b: Box, d: number): Box => ({ x0: b.x0 - d, y0: b.y0 - d, x1: b.x1 + d, y1: b.y1 + d });
const boxesHit = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** The pieces of a segment that lie outside the boxes (Liang-Barsky clip of each box, the clipped stretches left out). */
function segOutside(a: V2, b: V2, boxes: Box[]): Seg[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const cuts: [number, number][] = [];
  for (const r of boxes) {
    let t0 = 0;
    let t1 = 1;
    const clip = (p: number, q: number): boolean => {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
      return true;
    };
    if (clip(-dx, a[0] - r.x0) && clip(dx, r.x1 - a[0]) && clip(-dy, a[1] - r.y0) && clip(dy, r.y1 - a[1]) && t1 > t0) cuts.push([t0, t1]);
  }
  cuts.sort((p, q) => p[0] - q[0]);
  const out: Seg[] = [];
  let from = 0;
  const at = (t: number): V2 => [a[0] + dx * t, a[1] + dy * t];
  for (const [t0, t1] of cuts) {
    if (t0 > from + 1e-6) out.push([at(from), at(t0)]);
    from = Math.max(from, t1);
  }
  if (from < 1 - 1e-6) out.push([at(from), at(1)]);
  return out;
}

/** Does the segment touch the box (Liang-Barsky clip)? */
function segHitsBox(a: V2, b: V2, r: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a[0] - r.x0) && clip(dx, r.x1 - a[0]) && clip(-dy, a[1] - r.y0) && clip(dy, r.y1 - a[1]);
}

/** Whether two segments cross or pass closer than `clr` to each other. */
/** Whether two segments lie along each other: nearly parallel, closer than `d` and side by side for over a millimeter. */
function segsAlong(a: Seg, b: Seg, d = 0.6): boolean {
  const ax = a[1][0] - a[0][0];
  const ay = a[1][1] - a[0][1];
  const La = Math.hypot(ax, ay);
  const Lb = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1]);
  if (La < 1e-9 || Lb < 1e-9) return false;
  const ux = ax / La;
  const uy = ay / La;
  // b's ends across a's line, and along it.
  const across = (p: V2) => (p[0] - a[0][0]) * -uy + (p[1] - a[0][1]) * ux;
  const along = (p: V2) => (p[0] - a[0][0]) * ux + (p[1] - a[0][1]) * uy;
  if (Math.abs(across(b[0])) > d || Math.abs(across(b[1])) > d) return false;
  const lo = Math.max(0, Math.min(along(b[0]), along(b[1])));
  const hi = Math.min(La, Math.max(along(b[0]), along(b[1])));
  return hi - lo > 1;
}

function segsNear(a: Seg, b: Seg, clr: number): boolean {
  if (segsCross(a, b)) return true;
  if (clr <= 0) return false;
  if (Math.min(a[0][0], a[1][0]) > Math.max(b[0][0], b[1][0]) + clr || Math.min(b[0][0], b[1][0]) > Math.max(a[0][0], a[1][0]) + clr) return false;
  if (Math.min(a[0][1], a[1][1]) > Math.max(b[0][1], b[1][1]) + clr || Math.min(b[0][1], b[1][1]) > Math.max(a[0][1], a[1][1]) + clr) return false;
  const ptSeg = (p: V2, s: Seg): number => {
    const dx = s[1][0] - s[0][0];
    const dy = s[1][1] - s[0][1];
    const L2 = dx * dx + dy * dy;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s[0][0]) * dx + (p[1] - s[0][1]) * dy) / L2)) : 0;
    return Math.hypot(p[0] - s[0][0] - t * dx, p[1] - s[0][1] - t * dy);
  };
  return Math.min(ptSeg(a[0], b), ptSeg(a[1], b), ptSeg(b[0], a), ptSeg(b[1], a)) < clr;
}

function segsCross(a: Seg, b: Seg): boolean {
  const o = (p: V2, q: V2, r: V2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(b[0], b[1], a[0]);
  const d2 = o(b[0], b[1], a[1]);
  const d3 = o(a[0], a[1], b[0]);
  const d4 = o(a[0], a[1], b[1]);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * The obstacles of a sheet in a grid of cells, for the callout search: `within` gives, in their order, those whose box
 * meets a box. `reach` covers the tests of the search: the clearance of a leader (segsNear) and a line along a
 * leader (segsAlong).
 */
function obstacleIndex(obstacles: Obstacle[]): { reach: number; within: (q: Box) => Obstacle[] } {
  const CELL = 10;
  const n = obstacles.length;
  // The box of each obstacle: x0, y0, x1, y1.
  const bx = new Float64Array(4 * n);
  const cells = new Map<number, number[]>();
  const wide: number[] = [];
  const at = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
  let clr = 0;
  for (let k = 0; k < n; k++) {
    const [a, b] = obstacles[k].seg;
    const x0 = Math.min(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]);
    const x1 = Math.max(a[0], b[0]);
    const y1 = Math.max(a[1], b[1]);
    bx.set([x0, y0, x1, y1], 4 * k);
    clr = Math.max(clr, obstacles[k].clr);
    const [i0, i1, j0, j1] = [Math.floor(x0 / CELL), Math.floor(x1 / CELL), Math.floor(y0 / CELL), Math.floor(y1 / CELL)];
    // A long slanted line would fill many cells: such lines are tried for each box.
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) {
      wide.push(k);
      continue;
    }
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = cells.get(at(i, j));
      if (list) list.push(k);
      else cells.set(at(i, j), [k]);
    }
  }
  // The query that last took each obstacle: an obstacle in several cells is taken once.
  const seen = new Int32Array(n);
  let query = 0;
  return {
    reach: Math.max(clr, 0.6) + 1e-6,
    within: (q: Box) => {
      query++;
      const ks: number[] = [];
      const take = (k: number) => {
        if (seen[k] === query) return;
        seen[k] = query;
        const o = 4 * k;
        if (bx[o] <= q.x1 && q.x0 <= bx[o + 2] && bx[o + 1] <= q.y1 && q.y0 <= bx[o + 3]) ks.push(k);
      };
      for (const k of wide) take(k);
      for (let i = Math.floor(q.x0 / CELL); i <= Math.floor(q.x1 / CELL); i++) {
        for (let j = Math.floor(q.y0 / CELL); j <= Math.floor(q.y1 / CELL); j++) {
          const list = cells.get(at(i, j));
          if (list) for (const k of list) take(k);
        }
      }
      ks.sort((a, b) => a - b);
      return ks.map((k) => obstacles[k]);
    },
  };
}

/** The styles of hatching that tell the parts of an assembly section apart: the angle (degrees) and the spacing (paper mm). */
export const HATCH_STYLES: { angle: number; spacing: number }[] = [
  { angle: 45, spacing: 3 },
  { angle: 135, spacing: 3 },
  { angle: 45, spacing: 1.8 },
  { angle: 135, spacing: 1.8 },
  { angle: 45, spacing: 4.5 },
  { angle: 135, spacing: 4.5 },
];

/** Hatch lines at `angle` degrees inside the region bounded by the segments (even-odd rule). */
function hatchLines(segs: Seg[], spacing: number, angle = 45): Seg[] {
  if (!segs.length) return [];
  const t = (angle * Math.PI) / 180;
  const d: V2 = [Math.cos(t), Math.sin(t)];
  const n: V2 = [-Math.sin(t), Math.cos(t)];
  const qOf = (p: V2) => p[0] * n[0] + p[1] * n[1];
  const pOf = (p: V2) => p[0] * d[0] + p[1] * d[1];
  let qmin = Infinity;
  let qmax = -Infinity;
  for (const [a, b] of segs) for (const q of [qOf(a), qOf(b)]) (qmin = Math.min(qmin, q)), (qmax = Math.max(qmax, q));
  const out: Seg[] = [];
  for (let q0 = Math.ceil(qmin / spacing) * spacing + spacing / 2; q0 < qmax; q0 += spacing) {
    const ps: number[] = [];
    for (const [a, b] of segs) {
      const qa = qOf(a);
      const qb = qOf(b);
      if (qa <= q0 !== qb <= q0) ps.push(pOf(a) + ((q0 - qa) / (qb - qa)) * (pOf(b) - pOf(a)));
    }
    ps.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ps.length; i += 2) {
      if (ps[i + 1] - ps[i] < 0.4) continue;
      out.push([
        [d[0] * ps[i] + n[0] * q0, d[1] * ps[i] + n[1] * q0],
        [d[0] * ps[i + 1] + n[0] * q0, d[1] * ps[i + 1] + n[1] * q0],
      ]);
    }
  }
  return out;
}

// ---------- dimension text ----------

/** A dimension label: the main text and, for limit tolerances, two small stacked lines. */
/**
 * A center line from a to b as dashes: long dashes at both ends and short dashes between, the long dashes stretched
 * or shrunk from CL_LONG so that the pattern ends evenly. A line too short for one short dash stays whole.
 */
function chainSegs(a: V2, b: V2): Seg[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const u: V2 = [(b[0] - a[0]) / (len || 1), (b[1] - a[1]) / (len || 1)];
  const at = (t: number): V2 => [a[0] + u[0] * t, a[1] + u[1] * t];
  return chainParts(len).map(([t0, t1]) => [at(t0), at(t1)]);
}

/** The dashes of a chain line `len` long, as spans along it: long dashes at both ends, a short dash between each two. */
function chainParts(len: number): [number, number][] {
  const unit = CL_SHORT + 2 * CL_GAP;
  let n = Math.max(1, Math.round((len + unit) / (CL_LONG + unit)));
  while (n > 1 && (len - (n - 1) * unit) / n < CL_LONG / 2) n--;
  if (n === 1) return [[0, len]];
  const long = (len - (n - 1) * unit) / n;
  const out: [number, number][] = [];
  let t = 0;
  for (let i = 0; i < n; i++) {
    out.push([t, t + long]);
    t += long;
    if (i < n - 1) {
      out.push([t + CL_GAP, t + CL_GAP + CL_SHORT]);
      t += unit;
    }
  }
  return out;
}

interface Label {
  main: string;
  upper?: string;
  lower?: string;
  /** A basic dimension: the text of `main` from this index on stands in a box (a count before it stays outside). */
  box?: number;
}

const signed = (v: number, dp: number): string => (v > 0 ? "+" : v < 0 ? "-" : "") + trimNum(Math.abs(v), dp);

/**
 * The limits of a tolerance in the drawing's units: "±0.05", or the upper and lower deviations. With a tolerance
 * block the two deviations share their decimals, padded with zeros, and the size takes them too (`dp`).
 */
function limitsOf(tol: { sym: number } | { upper: number; lower: number }, st: DrawingSettings, dp: number): { sym?: string; upper?: string; lower?: string; dp: number } {
  const conv = (v: number) => (st.units === "inch" ? v / 25.4 : v);
  const vals = "sym" in tol ? [Math.abs(tol.sym)] : [tol.upper, tol.lower];
  if (st.tolStyle !== "block") {
    const nz = (t: string) => noLead(t, st.units);
    return "sym" in tol ? { sym: `±${nz(trimNum(conv(vals[0]), 4))}`, dp } : { upper: nz(signed(conv(vals[0]), 4)), lower: nz(signed(conv(vals[1]), 4)), dp };
  }
  const d = Math.max(dp, ...vals.map((v) => exactDecimals(conv(v), 4)));
  const fmt = (v: number) => numText(conv(v), d, st);
  // A zero limit is a plain 0 in millimeters; in inches it keeps the decimals and the sign of its side (-.000).
  const sgn = (v: number, upper: boolean) => (Math.abs(v) < 1e-12 ? (st.units === "inch" ? (upper ? "+" : "-") + fmt(0) : "0") : (v > 0 ? "+" : "-") + fmt(Math.abs(v)));
  return "sym" in tol ? { sym: `±${fmt(vals[0])}`, dp: d } : { upper: sgn(vals[0], true), lower: sgn(vals[1], false), dp: d };
}

/** Text of a dimension of `mm` millimeters in the chosen units, with the override applied. */
function labelOf(mm: number, ov: DimOverride | undefined, st: DrawingSettings): Label {
  const inch = st.units === "inch";
  const conv = (v: number) => (inch ? v / 25.4 : v);
  // A fit class takes the place of a tolerance: the class follows the size, its limits stand stacked after it.
  const fit = ov?.fit ? fitDeviations(mm, ov.fit) : null;
  const tol = fit && typeof fit === "object" ? fit : ov?.tol;
  const lim = tol ? limitsOf(tol, st, dpOf(ov, st)) : null;
  // The origin of a set of ordinates is a plain 0; a size with a fit class is a basic size, written plainly (12 H7).
  const basic = !!fit && typeof fit === "object" && !inch;
  const value = st.tolStyle === "block" && Math.abs(mm) < 1e-9 ? "0" : basic ? trimNum(mm, 4) : numText(conv(mm), lim?.dp ?? dpOf(ov, st), st);
  let main = (ov?.prefix ?? "") + value;
  const label: Label = { main };
  if (fit && typeof fit === "object") main += ` ${ov!.fit!.trim()}`;
  if (lim?.sym) main += ` ${lim.sym}`;
  main += ov?.suffix ?? "";
  label.main = main;
  if (lim?.upper !== undefined) {
    label.upper = lim.upper;
    label.lower = lim.lower;
  }
  return label;
}

const labelWidth = (l: Label): number =>
  textWidth(l.main, TEXT_H) + (l.box !== undefined ? 2 * BOX_PAD : 0) + (l.upper !== undefined ? 0.8 + Math.max(textWidth(l.upper, TOL_H), textWidth(l.lower ?? "", TOL_H)) : 0);

const labelPlain = (l: Label): string => (l.upper !== undefined ? `${l.main} ${l.upper}/${l.lower}` : l.main);

/**
 * The numbers of a hole callout (after Ø, R, ↧ and "X ") in the chosen units and decimals, with the override
 * applied. The name of an inch thread after a count (2X 1/4-20 UNC, 2X 10-32 UNF, 2X 1 1/2-6 UNC) is not a length.
 */
function calloutLines(lines: string[], ov: DimOverride | undefined, st: DrawingSettings): string[] {
  const inch = st.units === "inch";
  const dp = dpOf(ov, st);
  // The size of a fit class is the first diameter or radius of the callout, in millimeters.
  const size = Number(/(?:Ø|R)(\d+(?:\.\d+)?)/.exec(lines[0])?.[1] ?? NaN);
  const fit = ov?.fit && size > 0 ? fitDeviations(size, ov.fit) : null;
  const tol = fit && typeof fit === "object" ? fit : ov?.tol;
  const lim = tol ? limitsOf(tol, st, dp) : null;
  // That size is a basic size, written plainly, under a fit class; with limits of its own it takes their decimals.
  const basic = !!fit && typeof fit === "object" && !inch;
  let first = true;
  const out = lines.map((t, li) =>
    inch || st.tolStyle === "block"
      ? t.replace(/(Ø|R|X |\u21a7 )(\d+(?:\.\d+)?)(?![\d.]|°|[/-]\d| \d+\/\d)/g, (_m, p: string, v: string) => {
          const isSize = li === 0 && first && (p === "Ø" || p === "R");
          if (isSize) first = false;
          if (isSize && basic) return `${p}${v}`;
          const d = isSize && lim ? lim.dp : dp;
          return `${p}${numText(inch ? Number(v) / 25.4 : Number(v), d, st)}`;
        })
      : t,
  );
  if (lim) {
    const lims = lim.sym ? ` ${lim.sym}` : ` ${lim.upper}/${lim.lower}`;
    const add = fit && typeof fit === "object" ? ` ${ov!.fit!.trim()} (${lims.trim()})` : lims;
    out[0] = out[0].replace(/((?:Ø|R)\.?\d+(?:\.\d+)?(?: \[[\d.]+\])?)/, `$1${add}`);
  }
  if (ov?.prefix) out[0] = ov.prefix + out[0];
  if (ov?.suffix) out[out.length - 1] += ov.suffix;
  return out;
}

// ---------- geometric tolerancing (ASME Y14.5) ----------

const FH = 2 * CAP * TEXT_H; // a feature control frame and the box of a datum feature symbol: twice the capitals
/** Paper room beside a view for a datum feature symbol by itself: the shortest leader, the box and a gap. */
const DATUM_ROOM = 4 + FH + 2;
const DT_B = 3; // the triangle of a datum feature symbol: base
const DT_H = 2.6; // and height
const DT_STEM = 1.5; // from the triangle of a symbol hung on a frame or a shoulder to the box
const FRAME_GAP = 2; // between a line of a callout and a frame under it
const BOX_PAD = 0.8; // the box of a basic dimension: clearance beside the text
const BOX_PADV = 1; // and above and below the capitals
const SYM_H = 0.8 * TEXT_H; // the characteristic in the first cell of a frame

/** Callout lines that are not plain text: a feature control frame (its cells split by "|"), a datum feature symbol (its letter), a basic dimension (its text). */
const FRAME = "\u0001";
const DATUM = "\u0002";
const BASIC = "\u0003";

/** A datum feature: a flat face at the low end of an axis, or the round outline of a part turned about the axis. */
interface Datum {
  letter: string;
  axis: Axis;
  at?: number; // a flat face: its coordinate along the axis
  round?: { c: V3; r: number }; // a round outline: its center (the coordinate along the axis 0) and radius
}
interface Gdt {
  datums: Datum[];
  /** The letters of the datum reference frame, in order. */
  refs: string[];
  /** The general note of the profile of the surfaces, or null. */
  note: string | null;
}

/** A tolerance of a frame or a note: millimeters as given, inches to three places without the leading zero. */
const gdtNum = (mm: number, st: DrawingSettings): string => (st.units === "inch" ? (mm / 25.4).toFixed(3).replace(/^0\./, ".") : trimNum(mm, 3));

/**
 * The datums of a part. The largest flat face at the low end of an axis is datum A; the faces at the low ends of the
 * other two axes are B and C, the larger first. The positions of the views run from the same faces. A part turned about
 * an axis (`turned`) takes the end face as A and the outline as B. Faces must show edge-on in a view (`edgeOn`), an
 * outline as a circle (`faceOn`).
 */
function gdtOf(inv: Inventory, st: DrawingSettings, edgeOn: Set<Axis>, faceOn: Set<Axis>, turned: { axis: Axis; c: V3; r: number } | null): Gdt | null {
  const { lo, hi } = inv;
  const ext = [0, 1, 2].map((k) => hi[k] - lo[k]);
  const size = Math.hypot(...ext) || 1;
  const tol = 1e-4 * size;
  const AX: Axis[] = [2, 1, 0];
  // The area of the flat faces at the low end of each axis (outside faces, though one round a bore reads as a hole's
  // floor), and the share of the part's extent across the axis they cover.
  const area = [0, 1, 2].map((k) => inv.levels.filter((l) => l.axis === k && l.out === -1 && Math.abs(l.at - lo[k]) < tol).reduce((a, l) => a + (l.area ?? 0), 0));
  const share = [0, 1, 2].map((k) => {
    const across = ext[(k + 1) % 3] * ext[(k + 2) % 3];
    return across > 0 ? area[k] / across : 0;
  });
  const datums: Datum[] = [];
  const next = () => "ABC"[datums.length];
  if (turned && faceOn.has(turned.axis)) {
    const k = turned.axis;
    if (share[k] >= 0.2 && edgeOn.has(k)) datums.push({ letter: next(), axis: k, at: lo[k] });
    datums.push({ letter: next(), axis: k, round: { c: turned.c, r: turned.r } });
  } else {
    const order = AX.filter((k) => edgeOn.has(k) && share[k] >= 0.1).sort((a, b) => area[b] - area[a] || AX.indexOf(a) - AX.indexOf(b));
    if (!order.length || share[order[0]] < 0.25) return null;
    for (const k of order) datums.push({ letter: next(), axis: k, at: lo[k] });
  }
  if (!datums.length) return null;
  const refs = datums.map((d) => d.letter);
  const list = refs.length === 1 ? refs[0] : `${refs.slice(0, -1).join(", ")} AND ${refs[refs.length - 1]}`;
  const note = st.gdtProfile > 0 ? `PROFILE OF ALL SURFACES ${PROFILE} ${gdtNum(st.gdtProfile, st)} TO DATUM${refs.length > 1 ? "S" : ""} ${list}.` : null;
  return { datums, refs, note };
}

/** The callout lines of a datum feature: the frame of its form or orientation, with the datum feature symbol under it. */
function datumLines(d: Datum, g: Gdt, st: DrawingSettings): string[] {
  const prior = g.datums.slice(0, g.datums.indexOf(d)).map((q) => q.letter);
  const t = st.gdtForm > 0 ? gdtNum(st.gdtForm, st) : null;
  if (!t || (d.round && !prior.length)) return [DATUM + d.letter];
  // A primary face is flat; a later face stands square to the earlier datums, an outline by its axis.
  const frame = !prior.length ? `${FLATNESS}|${t}` : `${PERPENDICULAR}|${d.round ? "\u00d8" : ""}${t}|${prior.join("|")}`;
  return [FRAME + frame, DATUM + d.letter];
}

/** The position frame of a hole: a diameter at maximum material condition, to the datums. */
const positionLine = (g: Gdt, st: DrawingSettings): string => `${FRAME}${POSITION}|\u00d8${gdtNum(st.gdtPosition, st)}${MMC}|${g.refs.join("|")}`;

/** The cells of a frame line and their widths: the characteristic in a square, the others as wide as their text. */
function frameCells(t: string): { cells: string[]; ws: number[]; w: number } {
  const cells = t.slice(1).split("|");
  const ws = cells.map((q, i) => (i === 0 ? FH : Math.max(FH, textWidth(q, TEXT_H) + 2.4)));
  return { cells, ws, w: ws.reduce((a, b) => a + b, 0) };
}

/** A callout line as plain text, for the lists of dimensions. */
const plainLine = (t: string): string => (t[0] === FRAME ? t.slice(1).split("|").join(" | ") : t[0] === DATUM ? `Datum ${t.slice(1)}` : t[0] === BASIC ? t.slice(1) : t);

/** The four sides of a box as lines. */
const boxLines = (b: Box, layer: string): SheetPrim[] => [
  { t: "line", a: [b.x0, b.y0], b: [b.x1, b.y0], layer },
  { t: "line", a: [b.x1, b.y0], b: [b.x1, b.y1], layer },
  { t: "line", a: [b.x1, b.y1], b: [b.x0, b.y1], layer },
  { t: "line", a: [b.x0, b.y1], b: [b.x0, b.y0], layer },
];
const unionBox = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });

/**
 * A datum feature symbol: the filled triangle with its base on a line at `base`, a stem of `stem` from its tip along
 * `dir` (one of the axes), and the boxed letter beyond. `box` bounds the whole.
 */
function datumSymbol(letter: string, base: V2, dir: V2, stem: number): { prims: SheetPrim[]; box: Box } {
  const n: V2 = [-dir[1], dir[0]];
  const tip: V2 = [base[0] + dir[0] * DT_H, base[1] + dir[1] * DT_H];
  const near: V2 = [tip[0] + dir[0] * stem, tip[1] + dir[1] * stem];
  const c: V2 = [near[0] + (dir[0] * FH) / 2, near[1] + (dir[1] * FH) / 2];
  const sq: Box = { x0: c[0] - FH / 2, y0: c[1] - FH / 2, x1: c[0] + FH / 2, y1: c[1] + FH / 2 };
  const ends: V2[] = [[base[0] + (n[0] * DT_B) / 2, base[1] + (n[1] * DT_B) / 2], [base[0] - (n[0] * DT_B) / 2, base[1] - (n[1] * DT_B) / 2]];
  const prims: SheetPrim[] = [
    { t: "tri", pts: [ends[0], ends[1], tip], layer: dimLayer },
    { t: "line", a: tip, b: near, layer: dimLayer },
    ...boxLines(sq, dimLayer),
    { t: "text", p: [c[0], c[1] - (CAP * TEXT_H) / 2], h: TEXT_H, s: letter, align: "c", layer: dimLayer },
  ];
  return { prims, box: [boxOfPts(ends), boxOfPts([tip, near])].reduce(unionBox, sq) };
}

/**
 * The lines of a callout at the end of its leader (from p0 on the feature to the bend p1, the shoulder toward
 * `side`): text down from the shoulder, frames under the text (a frame as the first line meets the shoulder), and a
 * datum feature symbol hung under the frame before it, or from the shoulder on the side away from the leader.
 * `stack` bounds the lines under one another, `extra` a symbol on the shoulder.
 */
function calloutBlock(lines: string[], p0: V2, p1: V2, side: number): { stack: Box; extra: Box[]; prims: SheetPrim[] } {
  const capH = CAP * TEXT_H;
  const lineGap = TEXT_H * 1.2;
  const p2: V2 = [p1[0] + side * SHOULDER, p1[1]];
  const xa = p2[0] + side * 0.8;
  const prims: SheetPrim[] = [];
  const boxes: Box[] = [];
  const extra: Box[] = [];
  let bottom = p2[1];
  let frame: Box | null = null;
  let afterText = false;
  lines.forEach((t, i) => {
    if (t[0] === FRAME) {
      const { cells, ws, w } = frameCells(t);
      const top = i === 0 ? p2[1] + FH / 2 : bottom - FRAME_GAP;
      const xn = i === 0 ? p2[0] : xa;
      const b: Box = { x0: side > 0 ? xn : xn - w, y0: top - FH, x1: side > 0 ? xn + w : xn, y1: top };
      prims.push(...boxLines(b, dimLayer));
      let x = b.x0;
      const ym = (b.y0 + b.y1) / 2;
      cells.forEach((q, k) => {
        if (k) prims.push({ t: "line", a: [x, b.y0], b: [x, b.y1], layer: dimLayer });
        const h = k === 0 ? SYM_H : TEXT_H;
        prims.push({ t: "text", p: [x + ws[k] / 2, ym - (CAP * h) / 2], h, s: q, align: "c", layer: dimLayer });
        x += ws[k];
      });
      boxes.push(b);
      bottom = b.y0;
      frame = b;
      afterText = false;
      return;
    }
    if (t[0] === DATUM) {
      if (frame) {
        const sym = datumSymbol(t.slice(1), [(frame.x0 + frame.x1) / 2, frame.y0], [0, -1], DT_STEM);
        prims.push(...sym.prims);
        boxes.push(sym.box);
        bottom = sym.box.y0;
        frame = null;
      } else {
        const up = p0[1] < p1[1] - 0.5;
        const sym = datumSymbol(t.slice(1), [p1[0] + (side * SHOULDER) / 2, p1[1]], [0, up ? 1 : -1], DT_STEM);
        prims.push(...sym.prims);
        extra.push(sym.box);
      }
      afterText = false;
      return;
    }
    const basic = t[0] === BASIC;
    const text = basic ? t.slice(1) : t;
    const pad = basic ? BOX_PADV : 0;
    const top = i === 0 ? p2[1] + capH / 2 + pad : bottom - (afterText ? lineGap - capH : FRAME_GAP);
    const base = top - pad - capH;
    const tp: TextPrim = { t: "text", p: [xa + (basic ? side * BOX_PAD : 0), base], h: TEXT_H, s: text, align: side > 0 ? "l" : "r", layer: dimLayer };
    prims.push(tp);
    let b = textBox(tp);
    if (basic) {
      const w = textWidth(text, TEXT_H) + 2 * BOX_PAD;
      const r: Box = { x0: side > 0 ? xa : xa - w, y0: base - BOX_PADV, x1: side > 0 ? xa + w : xa, y1: base + capH + BOX_PADV };
      prims.push(...boxLines(r, dimLayer));
      b = unionBox(b, r);
    }
    boxes.push(b);
    bottom = base - pad;
    frame = null;
    afterText = true;
  });
  return { stack: boxes.reduce(unionBox), extra, prims };
}

/**
 * Leaders to a flat face seen edge-on along the line a-b: from points along it, square to it on the outside (`out`)
 * or, unless `square`, aslant.
 */
function faceTarget(a: V2, b: V2, out: V2, square: boolean): Target {
  const cands: Cand[] = [];
  const at = (f: number): V2 => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  for (const f of [0.5, 0.35, 0.65, 0.25, 0.75, 0.1, 0.9]) for (const deg of square ? [0] : [0, 30, -30, 45, -45]) {
    const r = (deg * Math.PI) / 180;
    cands.push({ p0: at(f), d: [out[0] * Math.cos(r) - out[1] * Math.sin(r), out[0] * Math.sin(r) + out[1] * Math.cos(r)] });
  }
  const snap = (q: V2): Cand => {
    const L2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1;
    const f = Math.min(0.9, Math.max(0.1, ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / L2));
    const p0 = at(f);
    return { p0, d: square ? out : toward(p0, q) };
  };
  return { own: [[a, b]], cands, snap };
}

// ---------- callout targets and regions ----------

/** Where a leader starts (on the feature) and which way it first runs. */
interface Cand {
  p0: V2;
  d: V2;
  inward?: boolean; // runs into the concave side of an arc
}
interface Target {
  own: Seg[]; // the feature's own lines, which the leader may touch
  cands: Cand[];
  /** The start of a leader that runs to the bend `q`, for a callout moved by hand. */
  snap(q: V2): Cand;
}
type CircleP = Extract<Prim, { t: "circle" }>;
type ArcP = Extract<Prim, { t: "arc" }>;

const dirAt = (deg: number): V2 => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
const toward = (a: V2, b: V2): V2 => {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
};

function circleTarget(p: CircleP): Target {
  const out: Cand[] = [];
  const first = [45, 135, -45, -135];
  const rest: number[] = [];
  for (let a = -180; a < 180; a += 15) if (!first.includes(a)) rest.push(a);
  for (const a of [...first, ...rest]) {
    const d = dirAt(a);
    out.push({ p0: [p.c[0] + p.r * d[0], p.c[1] + p.r * d[1]], d });
  }
  // A leader points at the center: it leaves the circle on the line from the center to the bend.
  const snap = (q: V2): Cand => {
    const d = toward(p.c, q);
    return { p0: [p.c[0] + p.r * d[0], p.c[1] + p.r * d[1]], d };
  };
  return { own: segsOf(p), cands: out, snap };
}

function arcTarget(p: ArcP): Target {
  let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
  if (sweep === 0) sweep = 360;
  const out: Cand[] = [];
  for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
    const a = p.a0 + sweep * f;
    const d = dirAt(a);
    const p0: V2 = [p.c[0] + p.r * d[0], p.c[1] + p.r * d[1]];
    out.push({ p0, d });
    out.push({ p0, d: [-d[0], -d[1]], inward: true });
  }
  // Leaders slanted off the radius, the last resort where the radial ones run into lines or text.
  for (const f of [0.5, 0.35, 0.65]) {
    const d = dirAt(p.a0 + sweep * f);
    const p0: V2 = [p.c[0] + p.r * d[0], p.c[1] + p.r * d[1]];
    for (const turn of [40, -40, 70, -70]) {
      const t = (turn * Math.PI) / 180;
      out.push({ p0, d: [d[0] * Math.cos(t) - d[1] * Math.sin(t), d[0] * Math.sin(t) + d[1] * Math.cos(t)] });
    }
  }
  // On the line from the center to the bend where the arc runs there; otherwise from the nearer end of the arc.
  const snap = (q: V2): Cand => {
    const a = (((Math.atan2(q[1] - p.c[1], q[0] - p.c[0]) * 180) / Math.PI - p.a0) % 360 + 360) % 360;
    const deg = a <= sweep ? p.a0 + a : a - sweep < 360 - a ? p.a0 + sweep : p.a0;
    const e = dirAt(deg);
    const p0: V2 = [p.c[0] + p.r * e[0], p.c[1] + p.r * e[1]];
    return { p0, d: toward(p0, q) };
  };
  return { own: segsOf(p), cands: out, snap };
}

function lineTarget(a: V2, b: V2): Target {
  const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  const out: Cand[] = [];
  for (const off of [90, -90, 60, -60, 120, -120, 30, -30, 150, -150]) out.push({ p0: mid, d: dirAt(ang + off) });
  return { own: [[a, b]], cands: out, snap: (q) => ({ p0: mid, d: toward(mid, q) }) };
}

/** Closed regions of a view: the outline of the part and the holes, slots and pockets inside it. */
interface Loops {
  where(q: V2): "out" | "part" | "pocket" | "void";
}

function loopsOf(prims: Prim[]): Loops {
  interface Loop {
    pts: V2[];
    area: number;
    arcs: boolean;
  }
  const loops: Loop[] = [];
  const area = (pts: V2[]) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[(i + 1) % pts.length];
      a += pts[i][0] * q[1] - q[0] * pts[i][1];
    }
    return Math.abs(a) / 2;
  };
  const segs: { a: V2; b: V2; arc: boolean }[] = [];
  for (const p of prims) {
    if (p.t === "circle") {
      const pts: V2[] = [];
      for (let i = 0; i < 32; i++) pts.push([p.c[0] + p.r * Math.cos((i * Math.PI) / 16), p.c[1] + p.r * Math.sin((i * Math.PI) / 16)]);
      loops.push({ pts, area: area(pts), arcs: true });
    } else if (p.t === "poly" && p.closed) loops.push({ pts: p.pts, area: area(p.pts), arcs: p.pts.length > 8 });
    else for (const [a, b] of primSegments(p)) segs.push({ a, b, arc: p.t !== "line" });
  }
  const nk = (q: V2) => `${Math.round(q[0] * 200)},${Math.round(q[1] * 200)}`;
  const adj = new Map<string, number[]>();
  segs.forEach((sg, i) => {
    for (const q of [sg.a, sg.b]) {
      const k = nk(q);
      adj.set(k, [...(adj.get(k) ?? []), i]);
    }
  });
  const used = new Set<number>();
  for (let i = 0; i < segs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const start = nk(segs[i].a);
    const pts: V2[] = [segs[i].a];
    let arcs = segs[i].arc;
    let at = nk(segs[i].b);
    let q = segs[i].b;
    let closed = at === start;
    while (!closed) {
      pts.push(q);
      const next = (adj.get(at) ?? []).find((j) => !used.has(j));
      if (next === undefined) break;
      used.add(next);
      const sg = segs[next];
      arcs ||= sg.arc;
      const fwd = nk(sg.a) === at;
      q = fwd ? sg.b : sg.a;
      at = nk(q);
      closed = at === start;
    }
    if (closed && pts.length > 2) loops.push({ pts, area: area(pts), arcs });
  }
  loops.sort((x, y) => y.area - x.area);
  const outer = loops[0];
  const inner = loops.filter((l) => outer && l.area < 0.98 * outer.area && l.area > 0.01);
  const inside = (q: V2, pts: V2[]) => inPolygon(pts, q);
  return {
    where(q) {
      if (!outer || !inside(q, outer.pts)) return "out";
      let w: "part" | "pocket" | "void" = "part";
      for (const l of inner) {
        if (!inside(q, l.pts)) continue;
        if (l.arcs) return "void";
        w = "pocket";
      }
      return w;
    },
  };
}

/** Text of a chamfer callout in the form "4X 2 X 45°": count, size and the 45 degree angle. */
function chamferLines(distance: number, count: number, ov: DimOverride | undefined, st: DrawingSettings): string[] {
  const inch = st.units === "inch";
  const conv = (v: number) => (inch ? v / 25.4 : v);
  const tol = ov?.tol;
  const lim = tol ? limitsOf(tol, st, dpOf(ov, st)) : null;
  let t = `${count > 1 ? `${count}X ` : ""}${numText(conv(distance), lim?.dp ?? dpOf(ov, st), st)}`;
  if (lim) t += lim.sym ? ` ${lim.sym}` : ` ${lim.upper}/${lim.lower}`;
  return [(ov?.prefix ?? "") + t + " X 45°" + (ov?.suffix ?? "")];
}

/**
 * The note of a text: ENGRAVE "TEXT" and the height of the letters and the depth (THRU for a cut through the part),
 * or RAISE "TEXT" by the height the letters stand.
 */
function textLines(t: TextMark, ov: DimOverride | undefined, st: DrawingSettings): string[] {
  const dp = dpOf(ov, st);
  const num = (mm: number) => numText(st.units === "inch" ? mm / 25.4 : mm, dp, st);
  const lines =
    t.op === "cut"
      ? [`ENGRAVE "${t.text}"`, `${num(t.size)} HIGH CHARACTERS ${t.depth === null ? "THRU" : `${num(t.depth)} DEEP`}`]
      : [`RAISE "${t.text}" ${num(t.depth ?? 0)}`, `${num(t.size)} HIGH CHARACTERS`];
  if (ov?.prefix) lines[0] = ov.prefix + lines[0];
  if (ov?.suffix) lines[lines.length - 1] += ov.suffix;
  return lines;
}

// ---------- dimension model ----------

type ViewName = "front" | "top" | "right";
/** Views that dimension and call out only what the three main views miss. */
type Extra = "left" | "back" | "bottom";
type AnyView = ViewName | Extra;
const isMain = (n: AnyView): n is ViewName => n === "front" || n === "top" || n === "right";
type Side = "left" | "right" | "top" | "bottom";
type Kind = "overall" | "pos" | "step" | "pocket" | "size";
const SIDES: Side[] = ["left", "right", "top", "bottom"];
const ALL_VIEWS: AnyView[] = ["front", "top", "right", "left", "back", "bottom"];
const AXES: Record<AnyView, [string, string]> = { front: ["x", "z"], top: ["x", "y"], right: ["y", "z"], left: ["y", "z"], back: ["x", "z"], bottom: ["x", "y"] };
/** The axis of the part along the horizontal (u) and vertical (v) axis of a view, with the sign, and the axis it looks along. */
const AXMAP: Record<AnyView, { u: [Axis, number]; v: [Axis, number]; look: Axis }> = {
  front: { u: [0, 1], v: [2, 1], look: 1 },
  top: { u: [0, 1], v: [1, 1], look: 2 },
  right: { u: [1, 1], v: [2, 1], look: 0 },
  left: { u: [1, -1], v: [2, 1], look: 0 },
  back: { u: [0, -1], v: [2, 1], look: 1 },
  bottom: { u: [0, 1], v: [1, -1], look: 2 },
};
/** The main view that sees what the left, back or bottom view sees, from the other side. */
const PAIR: Partial<Record<AnyView, ViewName>> = { left: "right", back: "front", bottom: "top" };
/** A point of a view in part coordinates, the coordinate along the line of sight 0. */
const toPart = (view: AnyView, u: number, v: number): V3 => {
  const m = AXMAP[view];
  const q: V3 = [0, 0, 0];
  q[m.u[0]] = m.u[1] * u;
  q[m.v[0]] = m.v[1] * v;
  return q;
};

/** Part extents in model coordinates. */
interface Ext {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}
/** Range of the horizontal (u) and vertical (v) axis of a view. */
function rangeOf(view: AnyView, e: Ext): { u: [number, number]; v: [number, number] } {
  if (view === "front") return { u: [e.x0, e.x1], v: [e.z0, e.z1] };
  if (view === "top") return { u: [e.x0, e.x1], v: [e.y0, e.y1] };
  // Seen from the left, y runs right to left; seen from the back, x does. Seen from below, with the front edge up
  // toward the front view, y runs downward.
  if (view === "left") return { u: [-e.y1, -e.y0], v: [e.z0, e.z1] };
  if (view === "back") return { u: [-e.x1, -e.x0], v: [e.z0, e.z1] };
  if (view === "bottom") return { u: [e.x0, e.x1], v: [-e.y1, -e.y0] };
  return { u: [e.y0, e.y1], v: [e.z0, e.z1] };
}

/** A dimension to draw along one side of a view; coordinates are model millimeters in the view's own axes. */
interface Item {
  key?: string; // absent for the datum "0" of an ordinate set
  kind: Kind;
  desc: string;
  a: number; // span along the dimension axis, a <= b
  b: number;
  value: number; // millimeters
  ea: number | null; // across the axis, where the extension line at a starts (null: the view edge)
  eb: number | null;
  pad?: number; // paper millimeters of extra clearance at the b end (center marks)
  count?: number; // features that share the dimension, shown as "6X"
  /** Spans the dimension fixes without drawing them: a slot's width also places its sides about its center. */
  implied?: { axis: Axis; a: number; b: number }[];
  /** A basic dimension (geometric tolerancing): it locates a feature from a datum, and a frame tolerates the feature. */
  basic?: boolean;
  /** A reference dimension, drawn in parentheses: the overall sizes of an assembly. */
  ref?: boolean;
}

/** The label of a dimension of a stack, with the count of the features it locates. */
function itemLabel(it: Item, st: DrawingSettings): Label {
  const ov = it.key ? st.overrides[it.key] : undefined;
  const l = labelOf(it.value, ov, st);
  if (it.basic && !ov?.tol && !ov?.fit) l.box = 0;
  if (it.ref) l.main = `(${l.main})`;
  if (!it.count || it.count < 2) return l;
  const pre = `${it.count}X `;
  return { ...l, main: pre + l.main, ...(l.box !== undefined ? { box: pre.length } : {}) };
}

/** The dimensions of a side drawn as ordinates: positions and step heights, in the ordinate style only. */
const ordinatesOf = (items: Item[], style: DrawingSettings["dimStyle"]): Item[] => (style === "ordinate" ? items.filter((i) => i.kind === "pos" || i.kind === "step") : []);

const r2 = (v: number): number => Math.round(v * 100) / 100 || 0;
const kn = (v: number): string => String(r2(v));

/** A feature located by its center: a circle, a full-round arc, or a slot or pad with half extents hu and hv. */
interface Feature {
  c: V2;
  r: number;
  hu?: number;
  hv?: number;
  slot?: boolean;
}
const halfU = (f: Feature): number => f.hu ?? f.r;
const halfV = (f: Feature): number => f.hv ?? f.r;

type Arc = Extract<Prim, { t: "arc" }>;
const sweepOf = (p: Arc): number => (((p.a1 - p.a0) % 360) + 360) % 360;

/** A slot or pad of a view: two half-circle ends joined by straight sides, along the view's u or v axis. */
interface Slot {
  c: V2;
  r: number;
  hu: number;
  hv: number;
  ends: [Arc, Arc];
}

/**
 * The slots and pads of a view, found as pairs of half circles of one radius that face away from each other along u
 * or v, with straight sides between their ends. An outline that is the whole view (a link with round ends) is not one.
 */
function slotsOf(vis: Prim[], rangeU: number, rangeV: number): Slot[] {
  const halves = vis.filter((p): p is Arc => p.t === "arc" && Math.abs(sweepOf(p) - 180) < 0.5);
  const lines = vis.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line");
  const out: Slot[] = [];
  const used = new Set<Arc>();
  const pairs: { a: Arc; b: Arc; k: 0 | 1; d: number }[] = [];
  for (let i = 0; i < halves.length; i++) {
    for (let j = i + 1; j < halves.length; j++) {
      const [a, b] = halves[i].c[0] + halves[i].c[1] <= halves[j].c[0] + halves[j].c[1] ? [halves[i], halves[j]] : [halves[j], halves[i]];
      const tol = 1e-4 * Math.max(1, a.r);
      if (Math.abs(a.r - b.r) > tol) continue;
      const du = b.c[0] - a.c[0];
      const dv = b.c[1] - a.c[1];
      const along0 = Math.abs(dv) < tol && du > tol;
      if (!along0 && !(Math.abs(du) < tol && dv > tol)) continue;
      const k: 0 | 1 = along0 ? 0 : 1;
      // The middle of each end points away from the other end.
      const mid = (p: Arc) => ((p.a0 + sweepOf(p) / 2) * Math.PI) / 180;
      const dir = (p: Arc): number => (k === 0 ? Math.cos(mid(p)) : Math.sin(mid(p)));
      if (dir(a) > -0.99 || dir(b) < 0.99) continue;
      pairs.push({ a, b, k, d: k === 0 ? du : dv });
    }
  }
  pairs.sort((p, q) => p.d - q.d);
  for (const { a, b, k, d } of pairs) {
    if (used.has(a) || used.has(b)) continue;
    const o = 1 - k;
    const tol = 1e-4 * Math.max(1, a.r, d);
    // Both straight sides run between the ends.
    const sideRuns = [-1, 1].every((sg) => {
      const at = a.c[o] + sg * a.r;
      let len = 0;
      for (const l of lines) {
        if (Math.abs(l.a[o] - at) > tol || Math.abs(l.b[o] - at) > tol) continue;
        const lo = Math.max(Math.min(l.a[k], l.b[k]), a.c[k]);
        const hi = Math.min(Math.max(l.a[k], l.b[k]), b.c[k]);
        if (hi > lo) len += hi - lo;
      }
      return len > 0.99 * d;
    });
    if (!sideRuns) continue;
    const half = d / 2 + a.r;
    const hu = k === 0 ? half : a.r;
    const hv = k === 1 ? half : a.r;
    if (Math.abs(2 * hu - rangeU) < 0.02 && Math.abs(2 * hv - rangeV) < 0.02) continue;
    used.add(a);
    used.add(b);
    out.push({ c: [(a.c[0] + b.c[0]) / 2, (a.c[1] + b.c[1]) / 2], r: a.r, hu, hv, ends: [a, b] });
  }
  return out;
}

/**
 * Circles, slots and pads, and the other full-round arcs of a view: the features whose centers get positions. A slot
 * or pad stands for its two ends; with `slots` false the ends count as arcs of their own.
 */
function circleFeatures(vis: Prim[], rangeU: number, rangeV: number, slots = true): Feature[] {
  const seen = new Set<string>();
  const out: Feature[] = [];
  const add = (f: Feature) => {
    const k = `${kn(f.c[0])},${kn(f.c[1])},${kn(f.r)},${kn(halfU(f))},${kn(halfV(f))}`;
    if (seen.has(k)) return;
    seen.add(k);
    // The outer circle of a round part is already covered by the overall size.
    if (!f.slot && Math.abs(2 * f.r - rangeU) < 0.02 && Math.abs(2 * f.r - rangeV) < 0.02) return;
    out.push(f);
  };
  const sl = slots ? slotsOf(vis, rangeU, rangeV) : [];
  const ends = new Set<Prim>(sl.flatMap((q) => q.ends));
  for (const p of vis) {
    if (p.t === "circle") add({ c: p.c, r: p.r });
    else if (p.t === "arc" && !ends.has(p) && sweepOf(p) >= 179) add({ c: p.c, r: p.r });
  }
  for (const q of sl) add({ c: q.c, r: q.r, hu: q.hu, hv: q.hv, slot: true });
  return out;
}

/** A bolt circle of a view: n holes of one size equally spaced round a circle of radius R about c. */
interface Pattern {
  view: AnyView;
  c: V2;
  R: number;
  n: number;
  /** The holes' centers, by angle from the u axis; `r` the largest circle about each (a countersink). */
  centers: V2[];
  angles: number[]; // degrees
  r: number;
}

const near2 = (a: V2, b: V2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4 * Math.max(1, Math.hypot(a[0], a[1]));

/**
 * The bolt circles of a view: three or more holes of one size equally spaced round a whole circle. Four holes are a
 * bolt circle only about something round (a bore or the outline); about nothing they stay a rectangle.
 */
function patternsOf(view: AnyView, feats: Feature[], vis: Prim[]): Pattern[] {
  const byR = new Map<string, V2[]>();
  for (const f of feats) {
    if (f.slot) continue;
    const cs = byR.get(kn(f.r)) ?? [];
    if (!cs.some((q) => near2(q, f.c))) cs.push(f.c);
    byR.set(kn(f.r), cs);
  }
  const out: Pattern[] = [];
  for (const cs of byR.values()) {
    const n = cs.length;
    if (n < 3) continue;
    const c: V2 = [cs.reduce((t, q) => t + q[0], 0) / n, cs.reduce((t, q) => t + q[1], 0) / n];
    const R = Math.hypot(cs[0][0] - c[0], cs[0][1] - c[1]);
    const tol = 1e-4 * Math.max(1, R);
    if (R < 10 * tol || cs.some((q) => Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - R) > tol)) continue;
    const ang = (q: V2) => (((Math.atan2(q[1] - c[1], q[0] - c[0]) * 180) / Math.PI) % 360 + 360) % 360;
    const sorted = [...cs].sort((p, q) => ang(p) - ang(q));
    const angles = sorted.map(ang);
    const step = 360 / n;
    if (angles.some((a, i) => Math.abs((((angles[(i + 1) % n] - a) % 360) + 360) % 360 - step) > 0.01)) continue;
    if (n === 4 && !vis.some((p) => (p.t === "circle" || p.t === "arc") && Math.hypot(p.c[0] - c[0], p.c[1] - c[1]) < tol)) continue;
    if (out.some((p) => near2(p.c, c) && Math.abs(p.R - R) < tol)) continue;
    const r = Math.max(...feats.filter((f) => !f.slot && sorted.some((q) => near2(q, f.c))).map((f) => f.r));
    out.push({ view, c, R, n, centers: sorted, angles, r });
  }
  return out;
}

interface Extracted {
  stacks: Record<AnyView, Record<Side, Item[]>>;
  patterns: Pattern[];
  /** One radius callout per radius; `full` when every arc of it is the end of a slot or pad, whose width sets it. */
  radii: Map<string, { view: AnyView; count: number; r: number; full: boolean; hidden?: boolean }>;
}

// ---------- sloped faces seen edge-on ----------

/** A sloped line of a view: its ends, and its direction in degrees from the u axis, in [0, 180). */
interface SLine {
  a: V2;
  b: V2;
  th: number;
}

/** A V groove or ridge of a view: its two sides, the end of each near the apex and the far end, the apex, and the angle between the sides. */
interface Vee {
  a: SLine;
  b: SLine;
  na: V2;
  fa: V2;
  nb: V2;
  fb: V2;
  X: V2;
  inc: number;
  groove: boolean;
}

const unitV2 = (a: V2, b: V2): V2 => {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
};

/** The sloped lines among the visible lines of a view, collinear pieces joined. Ends closer than `eps` meet. */
function slopedLines(vis: Prim[], eps: number, minLen: number): SLine[] {
  const raw: SLine[] = [];
  for (const p of vis) {
    if (p.t !== "line" || Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) < minLen) continue;
    const d = unitV2(p.a, p.b);
    const th = ((((Math.atan2(d[1], d[0]) * 180) / Math.PI) % 180) + 180) % 180;
    if (th < 0.01 || th > 179.99 || Math.abs(th - 90) < 0.01) continue;
    raw.push({ a: p.a, b: p.b, th });
  }
  const out: SLine[] = [];
  for (const l of raw) {
    const d = unitV2(l.a, l.b);
    const t = (p: V2) => (p[0] - l.a[0]) * d[0] + (p[1] - l.a[1]) * d[1];
    const m = out.find((q) => {
      if (Math.abs(q.th - l.th) > 1e-3) return false;
      const off = (q.a[0] - l.a[0]) * -d[1] + (q.a[1] - l.a[1]) * d[0];
      if (Math.abs(off) > eps) return false;
      const [q0, q1] = [t(q.a), t(q.b)].sort((x, y) => x - y);
      const [l0, l1] = [0, t(l.b)].sort((x, y) => x - y);
      return q0 <= l1 + eps && l0 <= q1 + eps;
    });
    if (!m) {
      out.push({ ...l });
      continue;
    }
    const pts = [m.a, m.b, l.a, l.b].sort((x, y) => t(x) - t(y));
    m.a = pts[0];
    m.b = pts[3];
  }
  return out;
}

/**
 * The V grooves and ridges of a view, and its other sloped lines. Two mirrored lines that meet make a groove or a
 * ridge; the sides of a groove may also be joined by a round or a floor. The apex lies at or beyond the ends the sides
 * join at, within twice the length of each side. The sides of a groove pair before those of a ridge, and sides that meet before those joined by a round or a
 * floor. Two sloped lines on either side of a face of the part are bevels or chamfers, and stay apart.
 */
function veesOf(vis: Prim[], eps: number, minLen: number): { vees: Vee[]; rest: SLine[] } {
  const lines = slopedLines(vis, eps, minLen);
  // A profile sloped many ways, such as a star or a gear, is not given face by face (MAX_SLOPE_DIRS).
  const off45 = lines.filter((l) => Math.abs(Math.min(l.th, 180 - l.th, Math.abs(l.th - 90)) - 45) >= 0.01);
  if (off45.length > MAX_SLOPE_FACES || new Set(off45.map((l) => Math.round(l.th * 100))).size > MAX_SLOPE_DIRS) return { vees: [], rest: [] };
  if (lines.length < 2) return { vees: [], rest: lines };
  const meet = (p: V2, q: V2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < eps;
  const ends = (p: Prim): [V2, V2] | null => {
    if (p.t === "line") return [p.a, p.b];
    if (p.t !== "arc") return null;
    const at = (a: number): V2 => [p.c[0] + p.r * Math.cos((a * Math.PI) / 180), p.c[1] + p.r * Math.sin((a * Math.PI) / 180)];
    return [at(p.a0), at(p.a1)];
  };
  // Two ends joined: the same point, or the ends of one line or arc. The ends are kept by grid cell of size eps.
  const cell = (p: V2): [number, number] => [Math.round(p[0] / eps), Math.round(p[1] / eps)];
  const byCell = new Map<string, [V2, V2][]>();
  for (const r of vis) {
    const e = ends(r);
    if (!e) continue;
    for (const p of e) {
      const k = cell(p).join(",");
      byCell.set(k, [...(byCell.get(k) ?? []), e]);
    }
  }
  const around = (p: V2): [V2, V2][] => {
    const [i, j] = cell(p);
    const out: [V2, V2][] = [];
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) out.push(...(byCell.get(`${i + di},${j + dj}`) ?? []));
    return out;
  };
  const joined = (p: V2, q: V2): boolean => meet(p, q) || around(p).some((e) => (meet(e[0], p) && meet(e[1], q)) || (meet(e[0], q) && meet(e[1], p)));
  const cross = (a: V2, da: V2, b: V2, db: V2): V2 | null => {
    const den = da[0] * db[1] - da[1] * db[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((b[0] - a[0]) * db[1] - (b[1] - a[1]) * db[0]) / den;
    return [a[0] + da[0] * t, a[1] + da[1] * t];
  };
  const loops = loopsOf(vis);
  const pairs: (Vee & { score: number })[] = [];
  const byTh = new Map<number, SLine[]>();
  for (const l of lines) byTh.set(Math.round(l.th * 100), [...(byTh.get(Math.round(l.th * 100)) ?? []), l]);
  for (const a of lines) {
    const k = Math.round((180 - a.th) * 100);
    for (const b of [k - 1, k, k + 1].flatMap((j) => byTh.get(j) ?? [])) {
      if (b === a || a.th > b.th || Math.abs(a.th + b.th - 180) > 0.01) continue;
      for (const [na, fa, nb, fb] of [[a.a, a.b, b.a, b.b], [a.a, a.b, b.b, b.a], [a.b, a.a, b.a, b.b], [a.b, a.a, b.b, b.a]] as V2[][]) {
        if (!joined(na, nb)) continue;
        const X = cross(na, unitV2(na, fa), nb, unitV2(nb, fb));
        if (!X) continue;
        const beyond = (n: V2, f: V2) => (X[0] - n[0]) * (n[0] - f[0]) + (X[1] - n[1]) * (n[1] - f[1]) > -eps;
        if (!beyond(na, fa) || !beyond(nb, fb)) continue;
        // The apex stands close to the sides, not far past a round or a floor, as for two faces nearly parallel.
        const close = (n: V2, f: V2) => Math.hypot(X[0] - n[0], X[1] - n[1]) <= 2 * Math.hypot(f[0] - n[0], f[1] - n[1]) + eps;
        if (!close(na, fa) || !close(nb, fb)) continue;
        const d1 = unitV2(X, fa);
        const d2 = unitV2(X, fb);
        const inc = (Math.acos(Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1]))) * 180) / Math.PI;
        const len = (p: V2) => Math.hypot(p[0] - X[0], p[1] - X[1]);
        const mn: V2 = [(na[0] + nb[0]) / 2, (na[1] + nb[1]) / 2];
        const mf: V2 = [(fa[0] + fb[0]) / 2, (fa[1] + fb[1]) / 2];
        const groove = loops.where([mn[0] + (mf[0] - mn[0]) * 0.25, mn[1] + (mf[1] - mn[1]) * 0.25]) !== "part";
        const gap = Math.hypot(na[0] - nb[0], na[1] - nb[1]);
        if (!groove && gap >= eps) continue;
        const score = (groove ? 0 : 10) + (gap < eps ? 0 : 1 + gap / Math.max(len(fa), len(fb)));
        pairs.push({ a, b, na, fa, nb, fb, X, inc, groove, score });
        break;
      }
    }
  }
  const used = new Set<SLine>();
  const vees: Vee[] = [];
  for (const { score: _, ...q } of pairs.sort((x, y) => x.score - y.score)) {
    if (used.has(q.a) || used.has(q.b)) continue;
    used.add(q.a);
    used.add(q.b);
    vees.push(q);
  }
  return { vees, rest: lines.filter((l) => !used.has(l)) };
}

/** Choose the automatic dimensions of the shown views. Nothing is dimensioned twice. */
function extract(vw: Partial<Record<AnyView, { vis: Prim[]; hid: Prim[] }>>, ext: Ext, st: DrawingSettings, holeDias: Set<string>, inv?: Inventory, sizesOnly = false): Extracted {
  const stacks = Object.fromEntries(ALL_VIEWS.map((v) => [v, { left: [], right: [], top: [], bottom: [] }])) as unknown as Extracted["stacks"];
  const diag = Math.hypot(ext.x1 - ext.x0, ext.y1 - ext.y0, ext.z1 - ext.z0) || 1;
  const tol = 1e-4 * diag;
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  // Overall size: width under the front view, height beside it, depth beside the top view.
  const overall = (view: AnyView, side: Side, axis: "x" | "y" | "z") => {
    const rg = rangeOf(view, ext);
    const horizontal = side === "top" || side === "bottom";
    const [a, b] = horizontal ? rg.u : rg.v;
    const name = axis === "x" ? "width" : axis === "y" ? "depth" : "height";
    stacks[view][side].push({ key: `overall:${axis}`, kind: "overall", desc: `Overall ${name}`, a, b, value: b - a, ea: null, eb: null });
  };
  if (vw.front) overall("front", "bottom", "x");
  else if (vw.top) overall("top", "top", "x");
  else if (vw.back) overall("back", "bottom", "x");
  else if (vw.bottom) overall("bottom", "bottom", "x");
  if (vw.front) overall("front", "right", "z");
  else if (vw.right) overall("right", "right", "z");
  else if (vw.left) overall("left", "left", "z");
  else if (vw.back) overall("back", "right", "z");
  if (vw.top) overall("top", "right", "y");
  else if (vw.right) overall("right", "bottom", "y");
  else if (vw.left) overall("left", "bottom", "y");
  else if (vw.bottom) overall("bottom", "right", "y");
  // A drawing of an assembly gives only the overall sizes, for reference; each part has a drawing of its own.
  if (sizesOnly) {
    for (const v of ALL_VIEWS) for (const sd of SIDES) for (const it of stacks[v][sd]) it.ref = true;
    return { stacks, radii: new Map(), patterns: [] };
  }

  // Circle centers: one dimension per distinct coordinate and view.
  const feats: Partial<Record<AnyView, Feature[]>> = {};
  const patterns: Pattern[] = [];
  const roundViews: AnyView[] = [];
  for (const view of ALL_VIEWS) {
    const data = vw[view];
    if (!data) continue;
    const rg = rangeOf(view, ext);
    feats[view] = circleFeatures(data.vis, rg.u[1] - rg.u[0], rg.v[1] - rg.v[0]);
    // The left, back and bottom views take only the circles their main view does not show.
    const pair = PAIR[view];
    if (pair && feats[pair]) feats[view] = feats[view]!.filter((f) => !feats[pair]!.some((g) => sameCircle(view, f, pair, g)));
    // The holes of a bolt circle are placed by its diameter and angle. On a round part the features about the center
    // of the outline need no position: the outline places them.
    const outline = data.vis.find((p): p is CircleP => p.t === "circle" && Math.abs(2 * p.r - (rg.u[1] - rg.u[0])) < 0.02 && Math.abs(2 * p.r - (rg.v[1] - rg.v[0])) < 0.02);
    if (outline) roundViews.push(view);
    const pats = patternsOf(view, feats[view]!, data.vis);
    patterns.push(...pats);
    const onPattern = (f: Feature) => !f.slot && pats.some((p) => p.centers.some((q) => near2(q, f.c)));
    const atCenter = (q: V2) => !!outline && near2(q, outline.c);
    const placedFeats: (Feature & { pseudo?: boolean })[] = feats[view]!.filter((f) => !onPattern(f) && !atCenter(f.c));
    // A bolt circle about no other feature has its center placed, and not counted.
    for (const p of pats) if (!atCenter(p.c) && !placedFeats.some((f) => near2(f.c, p.c))) placedFeats.push({ c: p.c, r: 0, pseudo: true });
    const [au, av] = AXES[view];
    const uSide: Side = view === "top" || view === "right" ? "top" : "bottom";
    const vSide: Side = view === "right" || view === "back" ? "right" : "left";
    // Each coordinate counts the distinct centers on it: the circles of a counterbore share one.
    const byU = new Map<string, { u: number; lo: number; hi: number; at: Set<string> }>();
    const byV = new Map<string, { v: number; lo: number; hi: number; at: Set<string> }>();
    for (const f of placedFeats) {
      const ku = kn(f.c[0]);
      const kv = kn(f.c[1]);
      const e = byU.get(ku) ?? { u: f.c[0], lo: Infinity, hi: -Infinity, at: new Set<string>() };
      e.lo = Math.min(e.lo, f.c[1] - halfV(f));
      e.hi = Math.max(e.hi, f.c[1] + halfV(f));
      if (!f.pseudo) e.at.add(kv);
      byU.set(ku, e);
      const g = byV.get(kv) ?? { v: f.c[1], lo: Infinity, hi: -Infinity, at: new Set<string>() };
      g.lo = Math.min(g.lo, f.c[0] - halfU(f));
      g.hi = Math.max(g.hi, f.c[0] + halfU(f));
      if (!f.pseudo) g.at.add(ku);
      byV.set(kv, g);
    }
    for (const [k, e] of byU) {
      const value = e.u - rg.u[0];
      if (value < 0.005) continue;
      stacks[view][uSide].push({ key: `pos:${view}:${au}:${k}`, kind: "pos", desc: `${cap(view)} view: ${au.toUpperCase()} position of a circle center`, a: rg.u[0], b: e.u, value, ea: null, eb: uSide === "bottom" ? e.lo : e.hi, pad: CM_OVER, count: e.at.size });
    }
    for (const [k, e] of byV) {
      const value = e.v - rg.v[0];
      if (value < 0.005) continue;
      stacks[view][vSide].push({ key: `pos:${view}:${av}:${k}`, kind: "pos", desc: `${cap(view)} view: ${av.toUpperCase()} position of a circle center`, a: rg.v[0], b: e.v, value, ea: null, eb: vSide === "left" ? e.lo : e.hi, pad: CM_OVER, count: e.at.size });
    }
    // Slots and pads of one size: a length and a width, each on the side across from the positions along its axis,
    // drawn on the instance nearest that side. The two also place the straight sides about the centers.
    const groups = new Map<string, Feature[]>();
    for (const f of feats[view]!) {
      if (!f.slot) continue;
      const k = `${kn(halfU(f) * 2)}x${kn(halfV(f) * 2)}`;
      groups.set(k, [...(groups.get(k) ?? []), f]);
    }
    const away: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
    for (const [k, fs] of groups) {
      const { r } = fs[0];
      const hu = halfU(fs[0]);
      const hv = halfV(fs[0]);
      const long = hu >= hv ? "u" : "v";
      const what = (dir: "u" | "v") => (dir === long ? "length" : "width");
      const spans = (dir: "u" | "v") => {
        const [axis, sg] = AXMAP[view][dir];
        const h = dir === "u" ? hu : hv;
        return fs.flatMap((f) => {
          const m = f.c[dir === "u" ? 0 : 1];
          return [{ axis, a: sg * (m - h), b: sg * m }, { axis, a: sg * m, b: sg * (m + h) }];
        });
      };
      const sU = away[uSide];
      const fu = fs.reduce((p, q) => ((sU === "bottom" ? q.c[1] < p.c[1] : q.c[1] > p.c[1]) ? q : p));
      // An extension line at either end of the u span leaves the slot where its outline turns: at the end of a straight side.
      const eu = fu.c[1] + (sU === "bottom" ? -1 : 1) * (hv - r);
      stacks[view][sU].push({ key: `slot:${view}:${k}:${au}`, kind: "size", desc: `${cap(view)} view: ${what("u")} of a slot or pad`, a: fu.c[0] - hu, b: fu.c[0] + hu, value: 2 * hu, ea: eu, eb: eu, count: fs.length, implied: spans("u") });
      const sV = away[vSide];
      const fv = fs.reduce((p, q) => ((sV === "left" ? q.c[0] < p.c[0] : q.c[0] > p.c[0]) ? q : p));
      const ev = fv.c[0] + (sV === "left" ? -1 : 1) * (hu - r);
      stacks[view][sV].push({ key: `slot:${view}:${k}:${av}`, kind: "size", desc: `${cap(view)} view: ${what("v")} of a slot or pad`, a: fv.c[1] - hv, b: fv.c[1] + hv, value: 2 * hv, ea: ev, eb: ev, count: fs.length, implied: spans("v") });
    }
  }

  // The diameter of a round outline gives the overall size on both axes of its view.
  for (const view of roundViews) {
    const axes = [AXMAP[view].u[0], AXMAP[view].v[0]];
    for (const v2 of ALL_VIEWS) for (const sd of SIDES) stacks[v2][sd] = stacks[v2][sd].filter((it) => !(it.kind === "overall" && axes.includes(partSpan(v2, sd, it).axis)));
  }

  // Step heights (visible levels) and pocket depths (hidden levels) in the views of the lower row. A level drawn
  // with a solid line in any of them is dimensioned there before any view draws the level dashed.
  const levelsSeen = new Set<string>();
  const lower: AnyView[] = ["front", "right", "back", "left"];
  const prep = new Map<AnyView, { rg: ReturnType<typeof rangeOf>; ranges: [number, number][]; zRanges: [number, number][]; touches: (q: V2) => boolean; mid: number }>();
  for (const view of lower) {
    const data = vw[view];
    if (!data) continue;
    const rg = rangeOf(view, ext);
    // Holes drawn in another view have their walls here as horizontal lines; the hole callout covers them.
    const [ua, us] = AXMAP[view].u;
    const ranges: [number, number][] = [];
    for (const f of (feats.top ?? []).filter((q) => !q.slot && holeDias.has(fmtDim(2 * q.r)))) {
      const cu = us * f.c[ua as 0 | 1]; // the top view draws x and y as its u and v
      ranges.push([cu - f.r, cu + f.r]);
    }
    const zRanges: [number, number][] = [];
    const across: AnyView[] = view === "front" || view === "back" ? ["right", "left"] : ["front", "back"];
    for (const o of across) for (const f of feats[o] ?? []) zRanges.push([f.c[1] - halfV(f), f.c[1] + halfV(f)]);
    const ends: V2[] = [];
    for (const p of data.vis) {
      if (p.t === "arc") {
        const rad = Math.PI / 180;
        ends.push([p.c[0] + p.r * Math.cos(p.a0 * rad), p.c[1] + p.r * Math.sin(p.a0 * rad)], [p.c[0] + p.r * Math.cos(p.a1 * rad), p.c[1] + p.r * Math.sin(p.a1 * rad)]);
      } else if (p.t === "line" && Math.abs(p.a[0] - p.b[0]) > tol && Math.abs(p.a[1] - p.b[1]) > tol) ends.push(p.a, p.b);
    }
    const touches = (q: V2) => ends.some((e) => Math.hypot(e[0] - q[0], e[1] - q[1]) < 10 * tol);
    prep.set(view, { rg, ranges, zRanges, touches, mid: (rg.u[0] + rg.u[1]) / 2 });
  }
  for (const hidden of [false, true]) {
    for (const view of lower) {
      const data = vw[view];
      const pp = prep.get(view);
      if (!data || !pp) continue;
      const { rg, ranges, zRanges, touches, mid } = pp;
      for (const p of hidden ? data.hid : data.vis) {
        if (p.t !== "line" || Math.abs(p.a[1] - p.b[1]) > tol) continue;
        const L = p.a[1];
        const ua = Math.min(p.a[0], p.b[0]);
        const ub = Math.max(p.a[0], p.b[0]);
        if (ub - ua < 0.5 || L < rg.v[0] + 10 * tol || L > rg.v[1] - 10 * tol) continue;
        if (touches(p.a) || touches(p.b)) continue;
        if (ranges.some(([lo, hi]) => ua >= lo - 10 * tol && ub <= hi + 10 * tol)) continue;
        if (zRanges.some(([lo, hi]) => L >= lo - 10 * tol && L <= hi + 10 * tol)) continue;
        // Known faces: a line at a height where the part has no flat face is the wall of a hole or a round.
        if (inv && !inv.levels.some((l) => l.axis === 2 && l.hole === undefined && Math.abs(l.at - L) < 10 * tol)) continue;
        const kind: Kind = hidden ? "pocket" : "step";
        const key = `${kind}:z:${kn(L)}`;
        const other = `${hidden ? "step" : "pocket"}:z:${kn(L)}`;
        if (levelsSeen.has(key) || levelsSeen.has(other)) continue;
        levelsSeen.add(key);
        const side: Side = view === "right" || view === "back" ? "right" : view === "left" ? "left" : (ua + ub) / 2 < mid ? "left" : "right";
        const eEnd = side === "left" ? ua : ub;
        if (hidden) {
          // Depth is measured from the surface around the pocket: the lowest visible level above the floor that spans it.
          const um = (ua + ub) / 2;
          let topRef = rg.v[1];
          for (const q of data.vis) {
            if (q.t !== "line" || Math.abs(q.a[1] - q.b[1]) > tol) continue;
            if (q.a[1] > L + 10 * tol && q.a[1] < topRef && um >= Math.min(q.a[0], q.b[0]) - tol && um <= Math.max(q.a[0], q.b[0]) + tol) topRef = q.a[1];
          }
          stacks[view][side].push({ key, kind, desc: "Pocket depth", a: L, b: topRef, value: topRef - L, ea: eEnd, eb: null });
        }
        else stacks[view][side].push({ key, kind, desc: "Step height", a: rg.v[0], b: L, value: L - rg.v[0], ea: null, eb: eEnd });
      }
    }
  }

  // Radii: one callout per distinct radius, in the view that shows the most arcs of that radius.
  const radii: Extracted["radii"] = new Map();
  for (const view of ["top", "front", "right", "left", "back", "bottom"] as const) {
    const data = vw[view];
    if (!data) continue;
    const extra = !isMain(view);
    const rg = rangeOf(view, ext);
    const ends = new Set<Prim>(slotsOf(data.vis, rg.u[1] - rg.u[0], rg.v[1] - rg.v[0]).flatMap((q) => q.ends));
    const counts = new Map<string, { n: number; r: number; seen: Set<string>; full: boolean }>();
    for (const p of data.vis) {
      if (p.t !== "arc") continue;
      const k = kn(p.r);
      const e = counts.get(k) ?? { n: 0, r: p.r, seen: new Set(), full: true };
      const id = `${kn(p.c[0])},${kn(p.c[1])},${kn(p.a0)}`;
      if (!e.seen.has(id)) (e.seen.add(id), e.n++);
      e.full &&= ends.has(p);
      counts.set(k, e);
    }
    for (const [k, e] of counts) {
      const cur = radii.get(k);
      if (!cur || (!extra && e.n > cur.count)) radii.set(k, { view, count: e.n, r: e.r, full: e.full });
    }
  }
  // A radius that no view shows as a visible arc, dimensioned on a hidden arc where its override asks (hiddenArc).
  for (const view of ["top", "front", "right", "left", "back", "bottom"] as const) {
    const data = vw[view];
    if (!data) continue;
    for (const p of data.hid) {
      if (p.t !== "arc") continue;
      const k = kn(p.r);
      if (radii.has(k) || !st.overrides[`rad:${k}`]?.hiddenArc) continue;
      radii.set(k, { view, count: 1, r: p.r, full: false, hidden: true });
    }
  }
  if (inv) fillGaps(vw, ext, stacks, holeDias, inv, st.dimStyle);
  slopePositions(vw, ext, stacks);
  if (st.dimStyle === "ordinate") overallsAsOrdinates(stacks, ext);
  return { stacks, radii, patterns };
}

/**
 * Positions of the sloped faces of the views that see them edge-on, from the edges of the view. A V groove or ridge
 * is placed by its apex: the coordinate across its opening (its center) on the side it opens toward, and the
 * coordinate along the opening on the side nearer the apex. The centers of the grooves of one angle in a view are
 * given together unless the dimensions already give them all. Any other sloped line is placed by one end: the end
 * with one coordinate given gets the other, on the side with the shorter extension line. Coordinates the dimensions
 * already give are not given again, and features at one coordinate share a dimension with a count.
 */
function slopePositions(vw: Partial<Record<AnyView, { vis: Prim[]; hid: Prim[] }>>, ext: Ext, stacks: Record<AnyView, Record<Side, Item[]>>): void {
  const lin: { axis: Axis; a: number; b: number }[] = [];
  for (const view of ALL_VIEWS) for (const sd of SIDES) for (const it of stacks[view][sd]) lin.push(...spansOf(view, sd, it));
  const box = { lo: [ext.x0, ext.y0, ext.z0], hi: [ext.x1, ext.y1, ext.z1] } as unknown as Inventory;
  const join = new Joiner(box, lin);
  const tol = 1e-4 * (Math.hypot(ext.x1 - ext.x0, ext.y1 - ext.y0, ext.z1 - ext.z0) || 1);
  const cap = (q: string) => q[0].toUpperCase() + q.slice(1);
  const seen = new Set<string>(); // features placed, by the axis of the view and their points in part coordinates
  const order: AnyView[] = ["front", "top", "right", "left", "back", "bottom"];
  for (const view of order) {
    const data = vw[view];
    if (!data) continue;
    const rg = rangeOf(view, ext);
    const [au, av] = AXES[view];
    const located = (dir: "u" | "v", at: number) => join.located(AXMAP[view][dir][0], AXMAP[view][dir][1] * at);
    const look = AXMAP[view].look;
    const tag = (pts: V2[]) => `${look}:${pts.map((q) => toPart(view, q[0], q[1]).map(kn).join(",")).join(";")}`;
    // The side a v coordinate goes on: the right view and the back view keep to the right, the left view to the left.
    const vSideOf = (u: number): Side => (view === "right" || view === "back" ? "right" : view === "left" ? "left" : u - rg.u[0] <= rg.u[1] - u ? "left" : "right");
    const uSide: Side = view === "top" || view === "right" ? "top" : "bottom";
    // Each wanted coordinate: its direction, value, side, the point the extension line starts at, and what it places.
    type Want = { dir: "u" | "v"; at: number; side: Side; from: V2; key: string; desc: string };
    const wants: Want[] = [];
    const { vees, rest } = veesOf(data.vis, 10 * tol, 10 * tol);
    const sets = new Map<string, Want[]>();
    for (const q of vees) {
      const t = tag([q.X]);
      if (seen.has(t)) continue;
      seen.add(t);
      const d1 = unitV2(q.X, q.fa);
      const d2 = unitV2(q.X, q.fb);
      const o = unitV2([0, 0], [d1[0] + d2[0], d1[1] + d2[1]]);
      // A groove opens away from its apex; a ridge points its apex out of the part.
      const out: V2 = q.groove ? o : [-o[0], -o[1]];
      const what = q.groove ? "a V groove" : "a ridge";
      const acrossV = Math.abs(out[1]) > Math.abs(out[0]);
      const center: Want = acrossV
        ? { dir: "u", at: q.X[0], side: out[1] > 0 ? "top" : "bottom", from: q.X, key: `vee:${view}:${au}`, desc: `${cap(view)} view: ${au.toUpperCase()} position of the center of ${what}` }
        : { dir: "v", at: q.X[1], side: out[0] > 0 ? "right" : "left", from: q.X, key: `vee:${view}:${av}`, desc: `${cap(view)} view: ${av.toUpperCase()} position of the center of ${what}` };
      const id = String(Math.round(q.inc * 100) / 100);
      sets.set(id, [...(sets.get(id) ?? []), center]);
      const tip: Want = acrossV
        ? { dir: "v", at: q.X[1], side: vSideOf(q.X[0]), from: q.X, key: `vee:${view}:${av}`, desc: `${cap(view)} view: ${av.toUpperCase()} position of the apex of ${what}` }
        : { dir: "u", at: q.X[0], side: uSide, from: q.X, key: `vee:${view}:${au}`, desc: `${cap(view)} view: ${au.toUpperCase()} position of the apex of ${what}` };
      if (!located(tip.dir, tip.at)) wants.push(tip);
    }
    for (const set of sets.values()) if (set.some((w) => !located(w.dir, w.at))) wants.push(...set);
    for (const l of rest) {
      const fromH = Math.min(l.th, 180 - l.th);
      if (Math.abs(Math.min(fromH, Math.abs(l.th - 90)) - 45) < 0.01) continue; // a chamfer: its callout places it
      const t = tag([l.a, l.b].sort((p, q) => p[0] - q[0] || p[1] - q[1]));
      if (seen.has(t)) continue;
      seen.add(t);
      const has = (e: V2) => [located("u", e[0]), located("v", e[1])];
      if ([l.a, l.b].some((e) => has(e).every(Boolean))) continue;
      const desc = (dir: "u" | "v") => `${cap(view)} view: ${(dir === "u" ? au : av).toUpperCase()} position of the end of a sloped face`;
      let best: (Want & { len: number }) | null = null;
      for (const e of [l.a, l.b]) {
        const [hu, hv] = has(e);
        if (hu === hv) continue;
        const w: Want & { len: number } = hu
          ? (() => {
              const side = vSideOf(e[0]);
              return { dir: "v", at: e[1], side, from: e, key: `slope:${view}:${av}`, desc: desc("v"), len: Math.abs(e[0] - (side === "left" ? rg.u[0] : rg.u[1])) };
            })()
          : { dir: "u", at: e[0], side: uSide, from: e, key: `slope:${view}:${au}`, desc: desc("u"), len: Math.abs(e[1] - (uSide === "bottom" ? rg.v[0] : rg.v[1])) };
        if (!best || w.len < best.len - tol || (Math.abs(w.len - best.len) <= tol && w.dir === "v" && best.dir === "u")) best = w;
      }
      if (best) wants.push(best);
      else {
        const e = l.a;
        wants.push({ dir: "u", at: e[0], side: uSide, from: e, key: `slope:${view}:${au}`, desc: desc("u") }, { dir: "v", at: e[1], side: vSideOf(e[0]), from: e, key: `slope:${view}:${av}`, desc: desc("v") });
      }
    }
    // One dimension for each coordinate, on the side of its first feature, from the feature nearest that side.
    const groups = new Map<string, Want[]>();
    for (const w of wants) {
      const k = `${w.dir}:${kn(w.at)}`;
      groups.set(k, [...(groups.get(k) ?? []), w]);
    }
    for (const ws of groups.values()) {
      const w = ws[0];
      const range = w.dir === "u" ? rg.u : rg.v;
      const value = w.at - range[0];
      if (value < 0.005) continue;
      const across = ws.map((q) => q.from[w.dir === "u" ? 1 : 0]);
      const eb = w.side === "bottom" || w.side === "left" ? Math.min(...across) : Math.max(...across);
      const count = new Set(ws.map((q) => `${kn(q.from[0])},${kn(q.from[1])}`)).size;
      const it: Item = { key: `${w.key}:${kn(w.at)}`, kind: "pos", desc: w.desc, a: range[0], b: w.at, value, ea: null, eb, count };
      stacks[view][w.side].push(it);
      join.add(partSpan(view, w.side, it));
    }
  }
}

/**
 * In the ordinate style the overall size is the last ordinate of a set on its axis: the set on its own side when there
 * is one, else the largest set on the axis in any view. An axis without ordinates keeps its linear dimension.
 */
function overallsAsOrdinates(stacks: Record<AnyView, Record<Side, Item[]>>, ext: Ext): void {
  const axisOf = (view: AnyView, side: Side): Axis => AXMAP[view][side === "top" || side === "bottom" ? "u" : "v"][0];
  for (const view of ALL_VIEWS) {
    for (const side of SIDES) {
      for (const it of [...stacks[view][side]]) {
        if (it.kind !== "overall") continue;
        const axis = axisOf(view, side);
        let best: { view: AnyView; side: Side; n: number } | null = null;
        for (const v2 of ALL_VIEWS) {
          for (const s2 of SIDES) {
            if (axisOf(v2, s2) !== axis) continue;
            const own = v2 === view && s2 === side;
            const n = ordinatesOf(stacks[v2][s2], "ordinate").length * (own ? 1000 : 1);
            if (n && (!best || n > best.n)) best = { view: v2, side: s2, n };
          }
        }
        if (!best) continue;
        stacks[view][side] = stacks[view][side].filter((q) => q !== it);
        const rg = rangeOf(best.view, ext);
        const [a, b] = best.side === "top" || best.side === "bottom" ? rg.u : rg.v;
        stacks[best.view][best.side].push({ ...it, kind: "pos", a, b, value: b - a, ea: null, eb: null });
      }
    }
  }
}

/** Whether a circle of a left, back or bottom view is a circle of its main view, seen from the other side. */
function sameCircle(view: AnyView, f: Feature, pair: AnyView, g: Feature): boolean {
  const a = toPart(view, f.c[0], f.c[1]);
  const b = toPart(pair, g.c[0], g.c[1]);
  return Math.abs(f.r - g.r) < 1e-4 && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4 * Math.max(1, Math.hypot(...a));
}

/** The spans a dimension of a stack fixes: its own and those it implies. */
const spansOf = (view: AnyView, side: Side, it: Item): { axis: Axis; a: number; b: number }[] => [partSpan(view, side, it), ...(it.implied ?? [])];

/** A dimension of a stack as the two part coordinates it joins along an axis. */
function partSpan(view: AnyView, side: Side, it: Item): { axis: Axis; a: number; b: number } {
  const [axis, sg] = AXMAP[view][side === "top" || side === "bottom" ? "u" : "v"];
  return { axis, a: sg * it.a, b: sg * it.b };
}

/**
 * Dimensions for the flat faces and hole ends the rules above leave unplaced: each such coordinate gets a dimension
 * from the edge of a view in which the face shows edge-on, visible if any shown view sees the face, else hidden.
 * Hidden dimensions count as given here, so hiding one does not bring another in its place.
 */
function fillGaps(vw: Partial<Record<AnyView, { vis: Prim[]; hid: Prim[] }>>, ext: Ext, stacks: Record<AnyView, Record<Side, Item[]>>, holeDias: Set<string>, inv: Inventory, style: DrawingSettings["dimStyle"]): void {
  const lin: Cover["lin"] = [];
  for (const view of ALL_VIEWS) for (const sd of SIDES) for (const it of stacks[view][sd]) for (const sp of spansOf(view, sd, it)) lin.push({ ...sp, key: it.key ?? "" });
  const join = new Joiner(inv, lin);
  const want: { axis: Axis; at: number; desc: string }[] = [];
  for (const l of inv.levels) if (l.hole === undefined) want.push({ axis: l.axis, at: l.at, desc: `${AXIS_NAME[l.axis].toUpperCase()} position of a flat face` });
  for (const f of inv.rounds) if (f.ends && !holeDias.has(fmtDim(2 * f.r))) for (const e of f.ends) want.push({ axis: f.axis, at: e, desc: `Depth of a \u00d8${fmtDim(2 * f.r)} hole` });
  const order: AnyView[] = ["front", "top", "right", "left", "back", "bottom"];
  type Line = Extract<Prim, { t: "line" }>;
  // The side a face's dimension goes on, beside the end of its edge line nearer the view's edge.
  const sideOf = (view: AnyView, dir: "u" | "v", line: Line | null): Side => {
    if (dir === "u") return view === "top" || view === "right" ? "top" : "bottom";
    const rg = rangeOf(view, ext);
    const mid = (rg.u[0] + rg.u[1]) / 2;
    const lu = line ? (line.a[0] + line.b[0]) / 2 : mid;
    return view === "right" || view === "back" ? "right" : view === "left" ? "left" : lu < mid ? "left" : "right";
  };
  for (const w of want) {
    if (join.located(w.axis, w.at)) continue;
    // The views that show the axis, and in each the edge line of the face: visible first, then hidden. In the ordinate
    // style a side that already holds ordinates comes next, the most first, so that an axis keeps to one set.
    let best: { view: AnyView; dir: "u" | "v"; at: number; line: Line | null; side: Side; score: number } | null = null;
    for (const view of order) {
      const data = vw[view];
      if (!data) continue;
      for (const dir of ["u", "v"] as const) {
        const [axis, sg] = AXMAP[view][dir];
        if (axis !== w.axis) continue;
        const at = sg * w.at;
        const k = dir === "u" ? 0 : 1;
        const tol = 1e-4 * Math.max(1, Math.abs(at));
        const edge = (ps: Prim[]) => ps.find((p): p is Line => p.t === "line" && Math.abs(p.a[k] - at) < tol && Math.abs(p.b[k] - at) < tol);
        const v = edge(data.vis);
        const line = v ?? edge(data.hid) ?? null;
        const side = sideOf(view, dir, line);
        const score = (v ? 2000 : line ? 1000 : 0) + Math.min(999, ordinatesOf(stacks[view][side], style).length);
        if (!best || score > best.score) best = { view, dir, at, line, side, score };
      }
    }
    if (!best) continue;
    const rg = rangeOf(best.view, ext);
    const range = best.dir === "u" ? rg.u : rg.v;
    const value = best.at - range[0];
    if (value < 0.005) continue;
    const side = best.side;
    let eb: number | null = null;
    if (best.line) {
      const k = best.dir === "u" ? 1 : 0;
      eb = side === "bottom" || side === "left" ? Math.min(best.line.a[k], best.line.b[k]) : Math.max(best.line.a[k], best.line.b[k]);
    }
    const key = `level:${AXIS_NAME[w.axis]}:${kn(w.at)}`;
    const it: Item = { key, kind: "pos", desc: w.desc, a: range[0], b: best.at, value, ea: null, eb };
    stacks[best.view][side].push(it);
    join.add(partSpan(best.view, side, it));
  }
}

// ---------- stacks of dimensions along the sides of a view ----------

interface OrdinatePlan {
  L: number; // longest label
  shift: Map<Item, number>; // paper mm the label stands from its feature along the side
  end: number; // paper mm from the view edge to the ends of the extension lines
  depth: number;
}

/** Ordinate extension lines that jog run straight to JOG0 past the view edge, then aslant over JOG_L. */
const JOG0 = 2.5;
const JOG_L = 2.5;

/**
 * Ordinate labels sit at the ends of their extension lines. Labels closer than the text height spread apart along the
 * side, as little as they can in order, and their extension lines jog just outside the view (ASME Y14.5).
 */
function ordinatePlan(pos: Item[], st: DrawingSettings, s: number): OrdinatePlan {
  const sorted = [...pos].sort((p, q) => p.b - q.b);
  let L = textWidth("0", TEXT_H);
  let H = CAP * TEXT_H;
  for (const p of sorted) {
    const size = labelSize(itemLabel(p, st));
    L = Math.max(L, size.w);
    H = Math.max(H, size.h);
  }
  const at = spread(sorted.map((p) => p.b * s), H + 1.6);
  const shift = new Map<Item, number>();
  let jog = false;
  sorted.forEach((p, k) => {
    const d = at[k] - p.b * s;
    shift.set(p, Math.abs(d) < 0.05 ? 0 : d);
    jog ||= Math.abs(d) >= 0.05;
  });
  const end = jog ? JOG0 + JOG_L + 2.5 : 5;
  return { L, shift, end, depth: end + 1 + L + 2 };
}

/** Positions for points in ascending order at least `gap` apart, each moved as little as it can (clusters center on their targets). */
function spread(xs: number[], gap: number): number[] {
  const cl: { first: number; n: number; sum: number }[] = [];
  for (const x of xs) {
    // A cluster of n points from index i stands at mean(x_j - (j - i) gap); `sum` keeps the sum of x_j - (j - i) gap.
    cl.push({ first: x, n: 1, sum: x });
    while (cl.length > 1) {
      const b = cl[cl.length - 1];
      const a = cl[cl.length - 2];
      if (a.first + a.n * gap <= b.first + 1e-9) break;
      a.sum += b.sum - b.n * a.n * gap;
      a.n += b.n;
      a.first = a.sum / a.n;
      cl.pop();
    }
  }
  const out: number[] = [];
  for (const c of cl) for (let j = 0; j < c.n; j++) out.push(c.first + j * gap);
  return out;
}

/** The datum "0" is part of an ordinate set. It sits on the first level. */
function withDatum(pos: Item[], datum: number): Item[] {
  return [{ kind: "pos", desc: "Datum", a: datum, b: datum, value: 0, ea: null, eb: null }, ...pos];
}

function rowsOf(items: Item[], style: DrawingSettings["dimStyle"]): Item[] {
  const datumBased = style === "baseline" ? items.filter((i) => i.kind === "step" || i.kind === "pos").sort((p, q) => p.b - q.b) : [];
  const topBased = items.filter((i) => i.kind === "pocket").sort((p, q) => q.a - p.a);
  const overall = items.filter((i) => i.kind === "overall");
  const sizes = items.filter((i) => i.kind === "size");
  return [...sizes, ...datumBased, ...topBased, ...overall];
}

/**
 * The step between the stacked dimension lines of a side, and how far the outermost label reaches past its line. A
 * dimension line along the view's top or bottom carries its label in line, so the lines stand SP apart. A vertical
 * line carries a horizontal label across itself: its neighbors stand clear of half the widest label, and when two
 * labels would then meet, clear of the whole.
 */
function rowStep(rows: Item[], horizontal: boolean, st: DrawingSettings, s: number): { step: number; reach: number } {
  if (horizontal || !rows.length) return { step: SP, reach: 5 };
  const labels = rows.map((it) => itemLabel(it, st));
  const wide = Math.max(...labels.map((l) => labelSize(l).w));
  const step = Math.max(SP, Math.ceil(wide / 2 + EXT_OVER + 1));
  const boxes = rows.map((it, k) => {
    const { w, h } = labelSize(labels[k]);
    const lo = Math.min(it.a, it.b) * s;
    const hi = Math.max(it.a, it.b) * s;
    const m = isNarrow("v", lo, hi, labels[k]) ? hi + ARROW_L + 1 + TEXT_CLR + h / 2 : (lo + hi) / 2;
    return { x0: k * step - w / 2, x1: k * step + w / 2, y0: m - h / 2, y1: m + h / 2 };
  });
  const meet = boxes.some((p, i) => boxes.some((q, j) => j > i && boxesHit(inflate(p, 0.6), q)));
  return { step: meet ? Math.max(SP, Math.ceil(wide + 2)) : step, reach: wide / 2 + 2 };
}

/**
 * The offset of the first dimension line of a side from the view, past the ordinates of that side (`ordDepth`, or
 * null without them). On a left or right side the labels stand across the line, so the line keeps half the widest
 * label clear of the view.
 */
const rowStart = (ordDepth: number | null, horizontal: boolean, reach: number): number =>
  ordDepth === null ? Math.max(DIM_OFF0, horizontal ? 0 : reach) : ordDepth + (horizontal ? 2 : Math.max(2, reach));

function sideDepth(items: Item[], datum: number, st: DrawingSettings, s: number, horizontal: boolean): number {
  if (!items.length) return 0;
  const pos = ordinatesOf(items, st.dimStyle);
  const rows = rowsOf(items, st.dimStyle);
  const ordDepth = pos.length ? ordinatePlan(withDatum(pos, datum), st, s).depth : null;
  const { step, reach } = rowStep(rows, horizontal, st, s);
  if (!rows.length) return ordDepth ?? 0;
  return rowStart(ordDepth, horizontal, reach) + (rows.length - 1) * step + reach;
}

// ---------- drawing context ----------

/** A line of the sheet that callouts keep clear of, with how bad it is for text or a leader to meet the line. */
interface Obstacle {
  seg: Seg;
  id: string;
  text: number; // cost of a callout text box touching the line
  leader: number; // cost of a leader crossing the line
  clr: number; // a leader passing closer than this (paper mm) counts as crossing
  key?: string;
}
interface TextObstacle {
  box: Box;
  key?: string;
  /** The name of a view or a detail: a leader never runs through it. */
  title?: boolean;
}

interface Ctx {
  out: SheetPrim[];
  obstacles: Obstacle[];
  texts: TextObstacle[];
  dims: DimInfo[];
  hidden: DimInfo[];
  /** The draggable part of the sheet that primitives added now belong to. */
  grp?: string;
  /** Add a primitive; an obstacle to callouts unless `obstacle` is false, at the costs of its layer or `cost`. */
  add(p: SheetPrim, obstacle?: boolean, key?: string, cost?: [number, number, number]): void;
}

/** Cost of meeting a line of this layer: [text box on it, leader across it, clearance a leader keeps from it]. */
const LAYER_COST: Record<string, [number, number, number]> = {
  DIMENSIONS: [14, 8, 0.6],
  CUTTING: [14, 8, 0.6],
  VISIBLE: [4, 0.15, 0],
  HIDDEN: [2.5, 0.05, 0],
  CENTER: [2, 0.3, 0],
};

const dimLayer = "DIMENSIONS";
/** Extension lines: thin and open, so a leader may cross one where nothing better is free; text on one is as bad as on a dimension line. */
const EXT_COST: [number, number, number] = [14, 3, 0.6];

function arrow(c: Ctx, tip: V2, dir: V2, key?: string): void {
  // Filled triangle with its tip at `tip`, base ARROW_L back along -dir.
  const bx = tip[0] - dir[0] * ARROW_L;
  const by = tip[1] - dir[1] * ARROW_L;
  c.add({ t: "tri", pts: [tip, [bx - dir[1] * ARROW_W, by + dir[0] * ARROW_W], [bx + dir[1] * ARROW_W, by - dir[0] * ARROW_W]], layer: dimLayer }, false, key);
}
const dline = (c: Ctx, a: V2, b: V2, key?: string) => c.add({ t: "line", a, b, layer: dimLayer }, true, key);
const eline = (c: Ctx, a: V2, b: V2, key?: string) => c.add({ t: "line", a, b, layer: dimLayer }, true, key, EXT_COST);

/** The paper size of a label set horizontally: its width, and the height of its capitals (two rows for stacked limits). */
function labelSize(l: Label): { w: number; h: number } {
  return { w: labelWidth(l), h: l.upper !== undefined ? 2 * CAP * TOL_H + TOL_GAP : CAP * TEXT_H + (l.box !== undefined ? 2 * BOX_PADV : 0) };
}

/** A label set horizontally (unidirectional, ASME Y14.5) with the middle of its capitals at (x, y). */
function putLabel(c: Ctx, label: Label, x: number, y: number, key?: string): void {
  const { w } = labelSize(label);
  const x0 = x - w / 2;
  const pad = label.box !== undefined ? BOX_PAD : 0;
  c.add({ t: "text", p: [x0 + pad, y - (CAP * TEXT_H) / 2], h: TEXT_H, s: label.main, align: "l", layer: dimLayer }, true, key);
  if (label.box !== undefined) {
    const bx0 = x0 + textWidth(label.main.slice(0, label.box), TEXT_H);
    const r: Box = { x0: bx0, y0: y - (CAP * TEXT_H) / 2 - BOX_PADV, x1: x0 + w, y1: y + (CAP * TEXT_H) / 2 + BOX_PADV };
    for (const p of boxLines(r, dimLayer)) c.add(p, true, key);
  }
  if (label.upper === undefined) return;
  const tx = x0 + textWidth(label.main, TEXT_H) + 0.8;
  c.add({ t: "text", p: [tx, y + TOL_GAP / 2], h: TOL_H, s: label.upper, align: "l", layer: dimLayer }, true, key);
  c.add({ t: "text", p: [tx, y - TOL_GAP / 2 - CAP * TOL_H], h: TOL_H, s: label.lower ?? "", align: "l", layer: dimLayer }, true, key);
}

/** The extent of a label along a dimension line that runs along `o`. */
const labelAlong = (o: "h" | "v", l: Label): number => (o === "h" ? labelSize(l).w : labelSize(l).h);

/** A dimension too short for its label between the arrows: the arrows stand outside, the label beyond the upper end. */
const isNarrow = (o: "h" | "v", a: number, b: number, l: Label): boolean => b - a < labelAlong(o, l) + 2 * TEXT_CLR + 2 * ARROW_L + 2;

/** The room of the text of an ordinate: along the side within `half` of `at`, across it from `lo` to `hi` (paper mm). */
interface OrdGap {
  at: number;
  half: number;
  lo: number;
  hi: number;
}

/**
 * One linear dimension. `o` is the axis it measures; a < b are paper coordinates along it, `line` is where the
 * dimension line sits across it, and ea and eb are where the extension lines at a and b start. The label stands
 * horizontal in a break of the dimension line, or, when the dimension is too short, in line beyond its upper end.
 */
function dimLine(c: Ctx, o: "h" | "v", a: number, b: number, line: number, ea: number, eb: number, label: Label, key?: string, gaps: OrdGap[] = []): void {
  const P = (al: number, cr: number): V2 => (o === "h" ? [al, cr] : [cr, al]);
  const U: V2 = o === "h" ? [1, 0] : [0, 1];
  const sa = line >= ea ? 1 : -1;
  const sb = line >= eb ? 1 : -1;
  // An extension line stops short of the text of an ordinate that stands on its line.
  const ext = (al: number, c0: number, c1: number) => {
    const lo = Math.min(c0, c1);
    const hi = Math.max(c0, c1);
    const cuts = gaps.filter((g) => Math.abs(g.at - al) < g.half && g.hi > lo && g.lo < hi).sort((x, y) => x.lo - y.lo);
    let from = lo;
    const pieces: [number, number][] = [];
    for (const g of cuts) {
      if (g.lo > from) pieces.push([from, g.lo]);
      from = Math.max(from, g.hi);
    }
    if (from < hi) pieces.push([from, hi]);
    for (const [x0, x1] of pieces) eline(c, c0 <= c1 ? P(al, x0) : P(al, x1), c0 <= c1 ? P(al, x1) : P(al, x0), key);
  };
  ext(a, ea + sa * EXT_GAP, line + sa * EXT_OVER);
  ext(b, eb + sb * EXT_GAP, line + sb * EXT_OVER);
  const along = labelAlong(o, label);
  if (isNarrow(o, a, b, label)) {
    dline(c, P(a - ARROW_L - 1, line), P(b + ARROW_L + 1, line), key);
    arrow(c, P(a, line), U, key);
    arrow(c, P(b, line), [-U[0], -U[1]], key);
    const m = b + ARROW_L + 1 + TEXT_CLR + along / 2;
    putLabel(c, label, ...P(m, line), key);
  } else {
    const m = (a + b) / 2;
    const half = along / 2 + TEXT_CLR;
    dline(c, P(a, line), P(m - half, line), key);
    dline(c, P(m + half, line), P(b, line), key);
    arrow(c, P(a, line), [-U[0], -U[1]], key);
    arrow(c, P(b, line), U, key);
    putLabel(c, label, ...P(m, line), key);
  }
}

/** Where a view sits on the sheet: model-to-paper maps for its two axes and its paper box. */
interface Placed {
  name: AnyView;
  pg: number; // the sheet, from 0
  s: number; // the scale of the view, paper / model
  tu: (u: number) => number;
  tv: (v: number) => number;
  pb: Box;
  prims: Prim[]; // paper coordinates, the lines of the letters of a text left out
  /** The lines of the letters of the texts, in paper coordinates (markText). */
  marks?: Prim[];
}

/**
 * The value of an ordinate at the end of its extension line (`lineAt`, paper mm across the side), centered on the line
 * at `p` and reading along it: across the sheet on a left or right side, up the sheet on a top or bottom side. Limits
 * stand stacked after the value, as in putLabel.
 */
function ordinateLabel(c: Ctx, label: Label, horizontal: boolean, p: number, lineAt: number, sg: number, key?: string): void {
  const w = labelWidth(label);
  const t0 = sg > 0 ? lineAt + 1 : lineAt - 1 - w; // where the label starts along its reading direction
  const mid = (CAP * TEXT_H) / 2;
  // A point of the label: `r` along the reading direction, `up` toward the tops of the letters from the middle line.
  const at = (r: number, up: number): V2 => (horizontal ? [p - up, r] : [r, p + up]);
  const rot = horizontal ? 90 : undefined;
  const pad = label.box !== undefined ? BOX_PAD : 0;
  c.add({ t: "text", p: at(t0 + pad, -mid), h: TEXT_H, s: label.main, rot, align: "l", layer: dimLayer }, true, key);
  if (label.box !== undefined) {
    const r0 = t0 + textWidth(label.main.slice(0, label.box), TEXT_H);
    const r1 = t0 + w;
    const corners: V2[] = [at(r0, -mid - BOX_PADV), at(r1, -mid - BOX_PADV), at(r1, mid + BOX_PADV), at(r0, mid + BOX_PADV)];
    corners.forEach((q, i) => c.add({ t: "line", a: q, b: corners[(i + 1) % 4], layer: dimLayer }, true, key));
  }
  if (label.upper === undefined) return;
  const tx = t0 + textWidth(label.main, TEXT_H) + 0.8;
  c.add({ t: "text", p: at(tx, TOL_GAP / 2), h: TOL_H, s: label.upper, rot, align: "l", layer: dimLayer }, true, key);
  c.add({ t: "text", p: at(tx, -TOL_GAP / 2 - CAP * TOL_H), h: TOL_H, s: label.lower ?? "", rot, align: "l", layer: dimLayer }, true, key);
}

function emitSide(c: Ctx, pv: Placed, side: Side, items: Item[], st: DrawingSettings, s: number, ext: Ext): void {
  if (!items.length) return;
  const horizontal = side === "top" || side === "bottom";
  const sg = side === "bottom" || side === "left" ? -1 : 1;
  const edge = side === "bottom" ? pv.pb.y0 : side === "top" ? pv.pb.y1 : side === "left" ? pv.pb.x0 : pv.pb.x1;
  const along = (m: number) => (horizontal ? pv.tu(m) : pv.tv(m));
  const across = (m: number) => (horizontal ? pv.tv(m) : pv.tu(m));
  const o: "h" | "v" = horizontal ? "h" : "v";
  const rg = rangeOf(pv.name, ext);
  const datum = (horizontal ? rg.u : rg.v)[0];
  const ov = (it: Item) => (it.key ? st.overrides[it.key] : undefined);
  const pos = ordinatesOf(items, st.dimStyle);
  let ordDepth: number | null = null;
  // The outline of the view nearest the side, along the line of an ordinate at q (paper mm along the side): where no
  // line comes within 1.5 mm of the ordinate at the view edge (the top of a leg, seen from the end), the extension line
  // starts at the outline. A face drafted a little short of the edge keeps the start at the edge.
  const outline = pos.length ? pv.prims.filter((p) => p.layer === "VISIBLE").flatMap((p) => segsOf(p)) : [];
  const touchesEdge = (q: number): boolean => {
    const lo = Math.min(edge, edge - sg);
    const hi = Math.max(edge, edge - sg);
    return outline.some(([a, b]) => {
      const [A, B] = horizontal ? [a[0], b[0]] : [a[1], b[1]];
      const [ca, cb] = horizontal ? [a[1], b[1]] : [a[0], b[0]];
      let t0 = 0;
      let t1 = 1;
      if (Math.abs(cb - ca) < 1e-9) {
        if (ca < lo - 1e-6 || ca > hi + 1e-6) return false;
      } else {
        const ta = (lo - ca) / (cb - ca);
        const tb = (hi - ca) / (cb - ca);
        t0 = Math.max(0, Math.min(ta, tb));
        t1 = Math.min(1, Math.max(ta, tb));
        if (t0 > t1) return false;
      }
      const x0 = A + (B - A) * t0;
      const x1 = A + (B - A) * t1;
      return q >= Math.min(x0, x1) - 1.5 && q <= Math.max(x0, x1) + 1.5;
    });
  };
  const outlineAt = (q: number): number => {
    let best: number | null = null;
    for (const [a, b] of outline) {
      const [A, B] = horizontal ? [a[0], b[0]] : [a[1], b[1]];
      const [ca, cb] = horizontal ? [a[1], b[1]] : [a[0], b[0]];
      if (Math.min(A, B) > q + 0.05 || Math.max(A, B) < q - 0.05) continue;
      const c = Math.abs(B - A) < 1e-9 ? (sg > 0 ? Math.max(ca, cb) : Math.min(ca, cb)) : ca + (cb - ca) * Math.max(0, Math.min(1, (q - A) / (B - A)));
      if (best === null || sg * (c - best) > 0) best = c;
    }
    return best === null || sg * (edge - best) < 1 ? edge : best;
  };
  const gaps: OrdGap[] = [];
  if (pos.length) {
    const set = withDatum(pos, datum);
    const plan = ordinatePlan(set, st, s);
    ordDepth = plan.depth;
    for (const it of set) {
      let lineAt = edge + sg * (plan.end + (ov(it)?.offset ?? 0));
      const q = along(it.b);
      const d = plan.shift.get(it) ?? 0;
      const p = q + d;
      const from = it.eb === null ? (touchesEdge(q) ? edge : outlineAt(q)) : across(it.eb) + sg * (it.pad ?? 0);
      const label = itemLabel(it, st);
      const key = it.key;
      const P = (al: number, cr: number): V2 => (horizontal ? [al, cr] : [cr, al]);
      const e0 = from + sg * EXT_GAP;
      if (d) {
        // Straight out past the view edge (and past the feature, where it stands outside), aslant to the label's place, then on.
        const j0 = sg > 0 ? Math.max(edge + JOG0, e0 + 0.5) : Math.min(edge - JOG0, e0 - 0.5);
        const j1 = j0 + sg * JOG_L;
        if (sg * (lineAt - j1) < 1) lineAt = j1 + sg;
        for (const [a, b] of [[P(q, e0), P(q, j0)], [P(q, j0), P(p, j1)], [P(p, j1), P(p, lineAt)]] as Seg[]) c.add({ t: "line", a, b, layer: dimLayer }, true, key, EXT_COST);
      } else c.add({ t: "line", a: P(q, e0), b: P(q, lineAt), layer: dimLayer }, true, key, EXT_COST);
      ordinateLabel(c, label, horizontal, p, lineAt, sg, key);
      const lw = labelWidth(label);
      gaps.push({ at: p, half: (CAP * TEXT_H) / 2 + 1, lo: (sg > 0 ? lineAt : lineAt - lw - 2) , hi: sg > 0 ? lineAt + lw + 2 : lineAt });
      if (key) c.dims.push({ key, desc: it.desc, text: labelPlain(label), grp: c.grp, drag: horizontal ? "y" : "x", out: sg });
    }
  }
  const rows = rowsOf(items, st.dimStyle);
  const { step, reach } = rowStep(rows, horizontal, st, s);
  const start = rowStart(ordDepth, horizontal, reach);
  rows.forEach((it, k) => {
    const line = edge + sg * (start + k * step + (ov(it)?.offset ?? 0));
    const a = along(it.a);
    const b = along(it.b);
    const ea = it.ea === null ? edge : across(it.ea);
    const eb = it.eb === null ? edge : across(it.eb) + sg * (it.pad ?? 0);
    const label = itemLabel(it, st);
    dimLine(c, o, Math.min(a, b), Math.max(a, b), line, a <= b ? ea : eb, a <= b ? eb : ea, label, it.key, gaps);
    if (it.key) c.dims.push({ key: it.key, desc: it.desc, text: labelPlain(label), grp: c.grp, drag: horizontal ? "y" : "x", out: sg });
  });
}

// ---------- layout ----------

interface Geo {
  W: number;
  D: number;
  H: number;
}

type Depths = Record<AnyView, Record<Side, number>>;

interface Plan {
  X0: number; // paper x of the part's left edge in the front and top views
  Y0: number; // paper y of the part's bottom edge in the front and right views
  XR: number; // paper x of the right view's left edge
  XL: number; // paper x of the left view's left edge
  XB: number; // paper x of the back view's left edge
  YT: number; // paper y of the top view's lower edge
  YB: number; // paper y of the bottom view's lower edge
  sheet: { size: SheetSize; w: number; h: number };
  scale: number;
  fits: boolean;
  /** The size of the arrangement with the dimensions, paper mm. */
  gw: number;
  gh: number;
  /** Each view with its dimensions, where the arrangement puts it on the sheet, paper mm. */
  parts: Box[];
}

/**
 * The symbol of third-angle projection (ASME Y14.3, ISO 128): a truncated cone seen from the side, with the view of its
 * small end to the right of it, and the center lines of the two views. `cx`, `cy` is the middle of the symbol.
 */
function thirdAngleSymbol(c: { add: (p: SheetPrim, keep: boolean) => void }, cx: number, cy: number): void {
  const D = 5; // the large end; the small end is half as wide, and the cone as long as the large end is wide
  const gap = D / 2;
  const x0 = cx - (D + gap + D) / 2;
  const x1 = x0 + D;
  const ec = x1 + gap + D / 2; // the center of the end view
  const line = (a: V2, b: V2, layer = "TITLE") => c.add({ t: "line", a, b, layer }, false);
  line([x0, cy - D / 2], [x0, cy + D / 2]);
  line([x1, cy - D / 4], [x1, cy + D / 4]);
  line([x0, cy + D / 2], [x1, cy + D / 4]);
  line([x0, cy - D / 2], [x1, cy - D / 4]);
  c.add({ t: "circle", c: [ec, cy], r: D / 2, layer: "TITLE" }, false);
  c.add({ t: "circle", c: [ec, cy], r: D / 4, layer: "TITLE" }, false);
  line([x0 - 0.8, cy], [ec + D / 2 + 0.8, cy], "DIMENSIONS");
  line([ec, cy - D / 2 - 0.8], [ec, cy + D / 2 + 0.8], "DIMENSIONS");
}

function titleBlockHeight(meta: PartMeta, st: DrawingSettings): number {
  return 14 + (meta.material || meta.massG !== undefined || st.quantity.trim() ? 11 : 0) + tolRowHeight(st) + 11 + 11;
}

const TOLBLOCK_H = 3.5; // entries of the tolerance block: capitals 2.5 mm tall
const TOLBLOCK_GAP = 4; // baseline to baseline

/** The entries of the tolerance block: ["X.X", "±0.2"] for each class with a tolerance, then the angles. */
function tolEntries(st: DrawingSettings): [string, string][] {
  const inch = st.units === "inch";
  const classes = TOL_CLASSES[st.units];
  const tols = st.tolBlock[st.units];
  const out: [string, string][] = [];
  classes.forEach((d, i) => {
    const t = tols[i];
    if (!(t > 0)) return;
    const pattern = (inch ? "" : "X") + (d ? "." + "X".repeat(d) : "");
    // The tolerance takes the decimals of its class, or more where it needs them (X.X ±0.25).
    const tt = t.toFixed(Math.max(d, exactDecimals(t, 4)));
    out.push([pattern, `\u00b1${inch ? tt.replace(/^0\./, ".") : tt}`]);
  });
  if (st.tolAngle > 0) out.push(["ANGLES", `\u00b1${trimNum(st.tolAngle, 2)}\u00b0`]);
  return out;
}

const TOLBLOCK_TOP = 7.2; // top of the cell to the baseline of the first entry, below the field label

/** Height of the row of the title block with the tolerances: the block in two lines, or the general note. */
function tolRowHeight(st: DrawingSettings): number {
  if (st.tolStyle !== "block") return st.tolerance.trim() ? 11 : 0;
  const n = tolEntries(st).length;
  return n ? Math.max(11, TOLBLOCK_TOP + TOLBLOCK_GAP * (Math.min(n, 2) - 1) + 2.4) : 0;
}

const REV_HEAD = 6; // the REVISIONS heading of the revision block
const REV_COLS = 5; // the row of column names
const REV_ROW = 7; // one revision
const REV_W = [14, 78, 30, 28]; // REV, DESCRIPTION, DATE, APPROVED; they add up to TB_W

const revisionsOf = (st: DrawingSettings) => (st.revisions ?? []).filter((r) => r.rev.trim() || r.description.trim() || r.date.trim() || r.approved.trim());
const revBlockHeight = (st: DrawingSettings): number => {
  const n = revisionsOf(st).length;
  return n ? REV_HEAD + REV_COLS + REV_ROW * n : 0;
};

const NOTE_GAP = TEXT_H * 1.3; // baseline to baseline of the lines of a note
const NOTE_PAD = 5; // the general notes keep this far from the border

/** Room over the first line of a flagged note, so its triangle keeps clear of the line above. */
const FLAG_ROOM = 2;

/**
 * The general notes as the sheet prints them: NOTES, UNLESS OTHERWISE SPECIFIED: over the notes numbered 1, 2...,
 * each wrapped to `maxW` with its later lines under the text of its first line. A note with a flag note on the sheet
 * takes the triangle of the flag in place of its number (`flag` on its first line). `y` runs down from the first
 * baseline. Null without notes.
 */
function generalNoteLines(st: DrawingSettings, maxW: number): { lines: { x: number; y: number; s: string; flag?: number }[]; w: number; h: number } | null {
  const notes = caps(st.generalNotes ?? "").split("\n").map((t) => t.trim()).filter(Boolean);
  if (!notes.length) return null;
  const flagged = new Set((st.flags ?? []).map((f) => f.note));
  const anyFlag = notes.some((_, i) => flagged.has(i + 1));
  const th = st.noteTextH ?? TEXT_H;
  const gap = NOTE_GAP * (th / TEXT_H);
  const ind = Math.max(textWidth(`${notes.length}. `, th), anyFlag ? FLAG_SIDE + 1.5 : 0);
  const lines: { x: number; y: number; s: string; flag?: number }[] = [{ x: 0, y: 0, s: "NOTES, UNLESS OTHERWISE SPECIFIED:" }];
  let y = 0;
  notes.forEach((t, i) => {
    const num = `${i + 1}. `;
    const flag = flagged.has(i + 1);
    let line = "";
    let first = true;
    const flush = () => {
      y += gap + (first && flag ? FLAG_ROOM : 0);
      if (first && flag) lines.push({ x: ind, y, s: line, flag: i + 1 });
      else lines.push({ x: first ? ind - textWidth(num, th) : ind, y, s: first ? num + line : line });
      first = false;
      line = "";
    };
    for (const word of t.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ind + textWidth(next, th) > maxW) flush();
      line = line ? `${line} ${word}` : word;
    }
    if (line) flush();
  });
  const w = Math.max(...lines.map((l) => l.x + textWidth(l.s, th)));
  return { lines, w, h: y + CAP * th };
}

/** The general notes stand in the upper left or the upper right corner of the first sheet, never elsewhere. */
type NotesCorner = "ul" | "ur";

/** The box of the general notes, w by h, in a top corner of the sheet: upper right goes under the revision block (top at `revY0`). */
function notesBoxAt(corner: NotesCorner, w: number, h: number, sw: number, sh: number, revY0: number | null): Box {
  const top = corner === "ur" && revY0 != null ? revY0 - 5 : sh - MARGIN;
  const x0 = corner === "ul" ? MARGIN : sw - MARGIN - w;
  return { x0, y0: top - h, x1: x0 + w, y1: top };
}

/**
 * The blocks of the sheet the views keep clear of: the title block with the parts list over it (lower right), the
 * revision block (upper right) and the general notes (upper left, or upper right under the revision block).
 */
function sheetBlocks(meta: PartMeta, st: DrawingSettings, w: number, h: number, corner: NotesCorner = "ul"): { title: Box; rev: Box | null; notes: Box | null } {
  const lstH = listHeight(meta, st, h);
  // A sheet that goes on a drawing (the sheet of a sub-assembly drawn on its own) has its parts list over its title block.
  if (meta.cont) return lstH ? { ...contBlocks(w), title: { x0: w - MARGIN - TB_W, y0: MARGIN, x1: w - MARGIN, y1: MARGIN + CONT_TB_H + lstH + LIST_GAP } } : contBlocks(w);
  const reserveH = titleBlockHeight(meta, st) + (lstH ? lstH + LIST_GAP : 0);
  const revH = revBlockHeight(st);
  const gn = generalNoteLines(st, Math.min(160, w - 2 * MARGIN - TB_W - 40));
  return {
    title: { x0: w - MARGIN - TB_W, y0: MARGIN, x1: w - MARGIN, y1: MARGIN + reserveH },
    rev: revH ? { x0: w - MARGIN - TB_W, y0: h - MARGIN - revH, x1: w - MARGIN, y1: h - MARGIN } : null,
    notes: gn ? notesBoxAt(corner, gn.w + 2 * NOTE_PAD, gn.h + 2 * NOTE_PAD, w, h, revH ? h - MARGIN - revH : null) : null,
  };
}
const blockList = (b: ReturnType<typeof sheetBlocks>): Box[] => [b.title, ...(b.rev ? [b.rev] : []), ...(b.notes ? [b.notes] : [])];

/** The title block of a sheet after the first (ASME Y14.1): the part over the drawing number, revision, size, scale and sheet. */
const CONT_TB_H = 14 + 11;
const contBlocks = (w: number): ReturnType<typeof sheetBlocks> => ({ title: { x0: w - MARGIN - TB_W, y0: MARGIN, x1: w - MARGIN, y1: MARGIN + CONT_TB_H }, rev: null, notes: null });

/** The label under a projected view on a sheet without the front view, which it is projected from. */
const VIEW_LABEL: Record<AnyView, string> = { front: "FRONT VIEW", top: "TOP VIEW", right: "RIGHT VIEW", left: "LEFT VIEW", back: "BACK VIEW", bottom: "BOTTOM VIEW" };
const LABEL_GAP = 4; // the dimensions under a view to the top of its label
const LABEL_ROOM = LABEL_GAP + CAP * VIEW_H + 3;
/** Baseline to baseline of the lines under the name of a section or detail view: the scale of a detail, and, on a sheet apart from the cutting line or circle, where that stands. */
const TITLE_LINE = 2.5 + CAP * TEXT_H;

/** The zones of a sheet (ASME Y14.1), each approximately 108 by 110 mm: columns numbered from 1 at the right, rows lettered from A at the bottom. */
const zoneGrid = (w: number, h: number) => ({ ncol: Math.max(2, Math.round(w / 108)), nrow: Math.max(2, Math.round(h / 110)) });
/** The zone of a point of the sheet, such as C4. */
function zoneAt(w: number, h: number, p: V2): string {
  const { ncol, nrow } = zoneGrid(w, h);
  const i = Math.min(ncol - 1, Math.max(0, Math.floor(((p[0] - MARGIN) / (w - 2 * MARGIN)) * ncol)));
  const j = Math.min(nrow - 1, Math.max(0, Math.floor(((p[1] - MARGIN) / (h - 2 * MARGIN)) * nrow)));
  return `${String.fromCharCode(65 + j)}${ncol - i}`;
}

const LIST_ROW = 7; // height of a row of the parts list with one line of text
const LIST_LINE = 4.6; // each further line of a row
const LIST_PAD = 8; // the columns of a parts list on a sheet of its own keep this far from the border and apart
const LIST_FIRST_MAX = 0.62; // the list on the first sheet stands at most this share of the height inside the border
const LIST_GAP = 7; // the list stands this far above the title block
type ListRow = AsmSheetInfo["rows"][number];
/** The columns of the parts list, as wide together as the title block under it. */
const LIST_COLS: { w: number; head: string; cell: (r: ListRow) => string }[] = [
  { w: 14, head: "ITEM", cell: (r) => String(r.item) },
  { w: 34, head: "PART NUMBER", cell: (r) => caps(r.number ?? "") },
  { w: 52, head: "DESCRIPTION", cell: (r) => caps(r.name) },
  { w: 36, head: "MATERIAL", cell: (r) => caps(r.material) },
  { w: 14, head: "QTY", cell: (r) => caps(r.qtyText?.trim() || String(r.qty)) },
];
/** The columns of a parts list with no material named: the description takes the width of the material column. */
const LIST_COLS_PLAIN = LIST_COLS.filter((k) => k.head !== "MATERIAL").map((k) => (k.head === "DESCRIPTION" ? { ...k, w: k.w + 36 } : k));

/**
 * The text of a cell of the parts list in at most two lines, broken at spaces: at the full height if it fits, else
 * smaller, down to 2.8 mm; a line still too long is cut short with "~".
 */
function listCell(value: string, w: number): { lines: string[]; h: number } {
  const room = w - 3;
  const words = value.split(/\s+/).filter(Boolean);
  const wrap = (h: number): string[] => {
    const lines: string[] = [];
    let cur = "";
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (!cur || textWidth(next, h) <= room || lines.length === 1) cur = next;
      else {
        lines.push(cur);
        cur = word;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  };
  let h = TEXT_H;
  let lines = wrap(h);
  while (h > 2.8 && lines.some((l) => textWidth(l, h) > room)) {
    h -= 0.2;
    lines = wrap(h);
  }
  lines = lines.map((l) => {
    let t = l;
    while (t.length > 1 && textWidth(t, h) > room) t = t.slice(0, -2) + "~";
    return t;
  });
  return { lines, h };
}

type ListRowLayout = { cells: { lines: string[]; h: number }[]; h: number };
interface ListLayout {
  /** The columns, without MATERIAL when no row names a material. */
  cols: typeof LIST_COLS;
  /** The header: the lines of each cell and the height of the row. */
  head: ListRowLayout;
  /** Each row of the list, laid out as the header. */
  rows: ListRowLayout[];
}
const listCache = new WeakMap<AsmSheetInfo, ListLayout | null>();

/** The parts list: the header and all the rows, each cell in at most two lines. */
function listLines(meta: PartMeta): ListLayout | null {
  const asm = meta.assembly;
  if (!asm?.rows.length) return null;
  if (listCache.has(asm)) return listCache.get(asm)!;
  const cols = asm.rows.some((r) => r.material.trim()) ? LIST_COLS : LIST_COLS_PLAIN;
  const texts = [cols.map((k) => k.head), ...asm.rows.map((r) => cols.map((k) => k.cell(r)))];
  const rows = texts.map((t) => {
    const cells = t.map((v, i) => listCell(v, cols[i].w));
    return { cells, h: LIST_ROW + (Math.max(...cells.map((q) => q.lines.length)) - 1) * LIST_LINE };
  });
  const out = { cols, head: rows[0], rows: rows.slice(1) };
  listCache.set(asm, out);
  return out;
}

/**
 * The part of the parts list on the first sheet of height `h`: the header and the rows that fit between the title
 * block and the revision block, up to LIST_FIRST_MAX of the height; when rows are left over, a last row says on which
 * sheet the list goes on. `n` rows are shown; `h` is the height of the whole, 0 for a part drawing.
 */
function listOnFirst(meta: PartMeta, st: DrawingSettings, h: number): { lst: ListLayout; n: number; h: number } | null {
  const lst = listLines(meta);
  if (!lst) return null;
  const inside = h - 2 * MARGIN;
  const revH = meta.cont ? 0 : revBlockHeight(st);
  const room = Math.min(LIST_FIRST_MAX * inside, inside - (meta.cont ? CONT_TB_H : titleBlockHeight(meta, st)) - LIST_GAP - (revH ? revH + 10 : 0) - 4);
  let used = lst.head.h + lst.rows.reduce((t, r) => t + r.h, 0);
  if (used <= room) return { lst, n: lst.rows.length, h: used };
  // Rows that do not fit leave room for the row that sends the reader on; at least one row stays.
  used = lst.head.h + LIST_ROW;
  let n = 0;
  while (n < lst.rows.length - 1 && (n === 0 || used + lst.rows[n].h <= room)) used += lst.rows[n++].h;
  return { lst, n, h: used };
}

/** The parts lists with the materials taken out, by the list with them, so that the layout of a list is kept (listCache). */
const plainLists = new WeakMap<AsmSheetInfo, AsmSheetInfo>();

/**
 * A drawing of an assembly with `materialNotes` set: the materials of the items go to the end of the general notes, one
 * note for each material with the items made of it, and the parts list loses its MATERIAL column.
 */
function withMaterialNotes(meta: PartMeta, opts?: Partial<DrawingSettings>): { meta: PartMeta; opts?: Partial<DrawingSettings> } {
  const asm = meta.assembly;
  if (!opts?.materialNotes || !asm?.rows.some((r) => r.material.trim())) return { meta, opts };
  const byMaterial = new Map<string, number[]>();
  for (const r of asm.rows) {
    const mat = caps(r.material.trim());
    if (mat) byMaterial.set(mat, [...(byMaterial.get(mat) ?? []), r.item]);
  }
  const listed = (ns: number[]) => (ns.length === 1 ? `ITEM ${ns[0]}` : ns.length === 2 ? `ITEMS ${ns[0]} AND ${ns[1]}` : `ITEMS ${ns.slice(0, -1).join(", ")}, AND ${ns[ns.length - 1]}`);
  const lines = [...byMaterial].map(([mat, ns]) => `MATERIAL OF ${listed(ns)}: ${mat}`);
  let plain = plainLists.get(asm);
  if (!plain) plainLists.set(asm, (plain = { ...asm, rows: asm.rows.map((r) => ({ ...r, material: "" })) }));
  const notes = (opts.generalNotes ?? "").trim();
  return { meta: { ...meta, assembly: plain }, opts: { ...opts, generalNotes: [notes, ...lines].filter(Boolean).join("\n") } };
}

/** Height of the parts list on the first sheet of height `h`, with its header, or 0 for a part drawing. */
function listHeight(meta: PartMeta, st: DrawingSettings, h: number): number {
  return listOnFirst(meta, st, h)?.h ?? 0;
}

/**
 * A column of the parts list, its upper left corner at (x0, ytop): the header and the rows, ruled; with `more`, a last
 * row whose note runs across the columns after the first.
 */
function drawList(c: { add: (p: SheetPrim, obstacle?: boolean) => void }, lst: ListLayout, rows: ListRowLayout[], x0: number, ytop: number, more?: string): void {
  const x1 = x0 + TB_W;
  const all = [lst.head, ...rows];
  const h = all.reduce((t, r) => t + r.h, 0) + (more ? LIST_ROW : 0);
  const line = (a: V2, b: V2) => c.add({ t: "line", a, b, layer: "TITLE" }, false);
  line([x0, ytop], [x1, ytop]);
  line([x1, ytop], [x1, ytop - h]);
  line([x1, ytop - h], [x0, ytop - h]);
  line([x0, ytop - h], [x0, ytop]);
  let y = ytop;
  all.forEach((row, ri) => {
    if (ri > 0) line([x0, y], [x1, y]);
    let cx = x0;
    row.cells.forEach((cell, ci) => {
      if (ci > 0) line([cx, y], [cx, y - row.h]);
      // The lines of a cell stand in the middle of the row; the item numbers and counts are centered in their columns.
      const mid = ci === 0 || ci === lst.cols.length - 1;
      const y0 = y - (row.h - CAP * cell.h - (cell.lines.length - 1) * LIST_LINE) / 2 - CAP * cell.h;
      cell.lines.forEach((t, li) => c.add({ t: "text", p: [mid ? cx + lst.cols[ci].w / 2 : cx + 1.5, y0 - li * LIST_LINE], h: cell.h, s: t, ...(mid ? { align: "c" as const } : {}), layer: "TITLE" }, false));
      cx += lst.cols[ci].w;
    });
    y -= row.h;
  });
  if (more) {
    line([x0, y], [x1, y]);
    line([x0 + LIST_COLS[0].w, y], [x0 + LIST_COLS[0].w, y - LIST_ROW]);
    const cell = listCell(more, TB_W - LIST_COLS[0].w);
    c.add({ t: "text", p: [x0 + LIST_COLS[0].w + 1.5, y - (LIST_ROW + CAP * cell.h) / 2], h: cell.h, s: cell.lines.join(" "), layer: "TITLE" }, false);
  }
}

/** Arrange the shown views for one sheet and scale; null when they do not fit outside the title block. */
function arrange(sh: { size: SheetSize; w: number; h: number }, s: number, geo: Geo, dp: Depths, shown: Record<AnyView, boolean>, blocksAt: (w: number, h: number) => Box[], loose: boolean): Plan | null {
  const W = geo.W * s;
  const D = geo.D * s;
  const H = geo.H * s;
  const area: Box = { x0: MARGIN + PAD, y0: MARGIN + PAD, x1: sh.w - MARGIN - PAD, y1: sh.h - MARGIN - PAD };
  const lower = shown.front || shown.right || shown.left || shown.back;
  // The top, front and bottom views stand in one column: the widest dimensions on either side set the column.
  const colLeft = Math.max(dp.front.left, shown.bottom ? dp.bottom.left : 0);
  const colRight = Math.max(dp.front.right, shown.bottom ? dp.bottom.right : 0);
  const colL = Math.max(colLeft, dp.top.left, 0);
  // The left view stands left of the front view (or of the right view without it), clear of its dimensions.
  const gapL = shown.left ? Math.max(dp.left.right + (shown.front ? colLeft : shown.right ? dp.right.left : 0) + GAP_X, 20) : 0;
  const bottom = Math.max(dp.front.bottom, dp.right.bottom, dp.left.bottom, dp.back.bottom, 0);
  const frontTop = Math.max(dp.front.top, dp.right.top, dp.left.top, dp.back.top);
  const gapX = shown.front && shown.right ? Math.max(colRight + dp.right.left + GAP_X, 20) : 0;
  // Offsets from the group origin (lower left of the whole arrangement). The bottom view stands lowest, under the
  // front view and its dimensions (under the whole row without the front view).
  const X0 = shown.left ? Math.max(colL, dp.left.left + D + gapL) : colL;
  const YB = dp.bottom.bottom;
  const under = shown.bottom ? YB + D + dp.bottom.top + GAP_Y : 0;
  const Y0 = lower ? Math.max(bottom, under + (shown.front ? dp.front.bottom : bottom)) : under;
  const XR = X0 + (shown.front ? W : 0) + gapX;
  const XL = X0 - gapL - D;
  // The back view stands right of the right view (or of the front view without it), clear of its dimensions.
  const XB = shown.right ? XR + D + Math.max(dp.right.right + dp.back.left + GAP_X, 20) : shown.front ? X0 + W + Math.max(colRight + dp.back.left + GAP_X, 20) : XR;
  const lowerTop = Y0 + (lower ? H : 0);
  const YT = shown.top ? (lower ? lowerTop + frontTop + dp.top.bottom + GAP_Y : Y0 + dp.top.bottom) : 0;
  const parts: Box[] = [];
  if (shown.front) parts.push({ x0: X0 - dp.front.left, y0: Y0 - dp.front.bottom, x1: X0 + W + dp.front.right, y1: lowerTop + frontTop });
  if (shown.right) parts.push({ x0: XR - dp.right.left, y0: Y0 - dp.right.bottom, x1: XR + D + dp.right.right, y1: lowerTop + dp.right.top });
  if (shown.top) parts.push({ x0: X0 - dp.top.left, y0: YT - dp.top.bottom, x1: X0 + W + dp.top.right, y1: YT + D + dp.top.top });
  if (shown.left) parts.push({ x0: XL - dp.left.left, y0: Y0 - dp.left.bottom, x1: XL + D + dp.left.right, y1: lowerTop + dp.left.top });
  if (shown.back) parts.push({ x0: XB - dp.back.left, y0: Y0 - dp.back.bottom, x1: XB + W + dp.back.right, y1: lowerTop + dp.back.top });
  if (shown.bottom) parts.push({ x0: X0 - dp.bottom.left, y0: 0, x1: X0 + W + dp.bottom.right, y1: YB + D + dp.bottom.top });
  const gw = Math.max(...parts.map((p) => p.x1));
  const gh = Math.max(...parts.map((p) => p.y1));
  const blocks = blocksAt(sh.w, sh.h).map((b) => inflate(b, 5));
  const fitsArea = gw <= area.x1 - area.x0 && gh <= area.y1 - area.y0;
  if (!fitsArea && !loose) return null;
  // Center the views in the free sheet area; when that runs into a block of the sheet, slide them left, then up or
  // down, or beside the block. Room is kept to the right of the top view for the isometric view when the views leave
  // enough of it.
  const free = area.x1 - area.x0 - gw;
  const isoRoom = Math.min(free, Math.max(0, 60 - (dp.top.right + 8)));
  const inX = (x: number) => x >= area.x0 - 1e-9 && x + gw <= area.x1 + 1e-9;
  const inY = (y: number) => y >= area.y0 - 1e-9 && y + gh <= area.y1 + 1e-9;
  const xs = [(area.x0 + area.x1 - gw) / 2 - isoRoom / 2, area.x0, area.x1 - gw].map((x) => Math.max(area.x0, x));
  const ys = [(area.y0 + area.y1 - gh) / 2, area.y1 - gh, area.y0];
  for (const b of blocks) {
    xs.push(...[b.x1, b.x0 - gw].filter(inX));
    ys.push(...[b.y1, b.y0 - gh].filter(inY));
  }
  const hits = (moved: Box[]) => moved.some((p) => blocks.some((b) => boxesHit(p, b)));
  for (const y of ys) {
    for (const x of xs) {
      const moved = parts.map((p) => ({ x0: p.x0 + x, y0: p.y0 + y, x1: p.x1 + x, y1: p.y1 + y }));
      if (!hits(moved) || (loose && x === xs[0] && y === ys[0])) {
        return { X0: X0 + x, Y0: Y0 + y, XR: XR + x, XL: XL + x, XB: XB + x, YT: YT + y, YB: YB + y, sheet: sh, scale: s, fits: fitsArea && !hits(moved), gw, gh, parts: moved };
      }
    }
  }
  return null;
}

function fmtMass(g: number): string {
  const t = (v: number, dp: number) => Number(v.toFixed(dp)).toString();
  return g >= 1000 ? `${t(g / 1000, 3)} kg` : `${t(g, g < 10 ? 2 : 1)} g`;
}

function isoDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const BALLOON_R = 4.5; // radius of an item balloon on the sheet
const BALLOON_GAP = 5; // the outline of the view to the nearest point of a balloon on the ring
const BALLOON_ROOM = 2 * BALLOON_R + BALLOON_GAP; // the ring of balloons beyond the box of the view
const BALLOON_COUNT_W = 10; // a count such as "6X" beside a balloon
const ISO_PAD = 4; // clear space kept around the main isometric view

/** A balloon: its item, the point it aims at (in the coordinates of the isometric projection) and the count of the item. */
interface BalloonSpec {
  item: number;
  p: V2;
  /** Other points on the part; the balloon aims at the one of all nearest the outline of the view. */
  alt?: V2[];
  qty?: number;
  /** Put by hand: the center of the balloon, paper mm from the center of the view. */
  at?: V2;
}

/**
 * Item balloons around the isometric view: a circle with the item number, joined by a leader to an arrowhead on an
 * edge of the part, and the count of the item ("6X") beside a balloon whose item occurs more than once. `outline` is
 * the convex outline of the view on the sheet, counterclockwise; `toPaper` maps a point of the projection to the sheet.
 * The circles stand on a ring a little outside the outline, in the order of their direction from the middle of the
 * view, and are spread so that no two touch. A count on the top or bottom of the ring stands after its balloon,
 * counterclockwise, in room kept for it; one on a side stands outside its balloon. A balloon put by hand stays where
 * it was put. Each balloon is listed in `c.dims`, to be dragged.
 */
function drawBalloons(c: Ctx, balloons: BalloonSpec[], outline: V2[], toPaper: (q: V2) => V2): void {
  const ring = offsetConvex(outline, BALLOON_R + BALLOON_GAP);
  const cx = outline.reduce((t, p) => t + p[0], 0) / outline.length;
  const cy = outline.reduce((t, p) => t + p[1], 0) / outline.length;
  const n = ring.length;
  const lens = ring.map((p, i) => Math.hypot(ring[(i + 1) % n][0] - p[0], ring[(i + 1) % n][1] - p[1]));
  const per = lens.reduce((t, l) => t + l, 0);
  // Position along the ring, from its first corner, counterclockwise.
  const at = (u: number): V2 => {
    let t = ((u % per) + per) % per;
    for (let i = 0; i < n; i++) {
      if (t <= lens[i] || i === n - 1) {
        const k = lens[i] ? Math.min(1, t / lens[i]) : 0;
        const a = ring[i];
        const b = ring[(i + 1) % n];
        return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
      }
      t -= lens[i];
    }
    return ring[0];
  };
  const along = (d: V2): number => {
    // Where the ray from the middle along d leaves the ring.
    let u0 = 0;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const e: V2 = [b[0] - a[0], b[1] - a[1]];
      const den = d[0] * e[1] - d[1] * e[0];
      if (Math.abs(den) > 1e-12) {
        const s = ((a[0] - cx) * e[1] - (a[1] - cy) * e[0]) / den;
        const w = ((a[0] - cx) * d[1] - (a[1] - cy) * d[0]) / den;
        if (s > 0 && w >= -1e-9 && w <= 1 + 1e-9) return u0 + Math.max(0, Math.min(1, w)) * lens[i];
      }
      u0 += lens[i];
    }
    return 0;
  };
  // The point nearest the outline, for a short leader. Points up to 4 mm inside count alike; a point on the outline
  // itself counts as a little deeper, since its arrowhead would touch the silhouette.
  const depth = (q: V2) => {
    const d = Math.min(...outline.map((o, i) => distToSeg(q, o, outline[(i + 1) % outline.length])));
    return d < 1.5 ? 5.5 - d : Math.max(d, 4);
  };
  const items = balloons.map((b) => {
    const cands = [b.p, ...(b.alt ?? [])].map(toPaper);
    const a = cands.reduce((best, q) => (depth(q) < depth(best) - 1e-6 ? q : best));
    const dx = a[0] - cx;
    const dy = a[1] - cy;
    const len = Math.hypot(dx, dy) || 1;
    return { ...b, a, u: along([dx / len || 1, dy / len]) };
  });
  // The balloons placed by the sheet share the ring; those put by hand stand apart from it.
  const onRing = items.filter((b) => !b.at).sort((x, y) => x.u - y.u);
  const want = onRing.map((b) => b.u);
  // The direction of the ring at u, counterclockwise: a count goes along a ring that runs across the sheet.
  const tangent = (u: number): V2 => {
    const p = at(u - 0.5);
    const q = at(u + 0.5);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
  };
  const countText = (b: { qty?: number }) => ((b.qty ?? 1) > 1 ? `${b.qty}X` : "");
  const across = (u: number) => Math.abs(tangent(u)[0]) > 0.7;
  const room = (b: (typeof onRing)[number]) => 2 * BALLOON_R + 2 + (countText(b) && across(b.u) ? textWidth(countText(b), TEXT_H) + 1.2 : 0);
  // Spread twice: the room for a count depends on where its balloon ends up.
  for (let pass = 0; pass < 2; pass++) {
    onRing.forEach((b, i) => (b.u = want[i]));
    for (let i = 1; i < onRing.length; i++) onRing[i].u = Math.max(onRing[i].u, onRing[i - 1].u + room(onRing[i - 1]));
    // If the last ones ran past the start of the first, shift the whole run back.
    const last = onRing[onRing.length - 1];
    const over = onRing.length ? last.u + room(last) - (onRing[0].u + per) : 0;
    if (over > 0) for (const b of onRing) b.u -= over;
  }
  for (const b of items) {
    const key = `balloon:${b.item}`;
    const P: V2 = b.at ? [cx + b.at[0], cy + b.at[1]] : at(b.u);
    const dx = b.a[0] - P[0];
    const dy = b.a[1] - P[1];
    const n = Math.hypot(dx, dy) || 1;
    const dir: V2 = [dx / n, dy / n];
    // A balloon set down on its own target has no leader.
    if (n > BALLOON_R + ARROW_L) {
      c.add({ t: "line", a: [P[0] + dir[0] * BALLOON_R, P[1] + dir[1] * BALLOON_R], b: b.a, layer: dimLayer }, false, key);
      arrow(c, b.a, dir, key);
    }
    c.add({ t: "circle", c: P, r: BALLOON_R, layer: dimLayer }, false, key);
    const label = String(b.item);
    const h = label.length > 2 ? TEXT_H * 0.75 : TEXT_H;
    c.add({ t: "text", p: [P[0], P[1] - (CAP * h) / 2], h, s: label, align: "c", layer: "TITLE" }, false, key);
    // The count: after the balloon along a ring that runs across the sheet, else on the side away from the view;
    // clear of the leader either way.
    if (countText(b)) {
      const t = b.at ? null : tangent(b.u);
      let right = t && Math.abs(t[0]) > 0.7 ? t[0] > 0 : P[0] >= cx;
      if (right ? dir[0] > 0.7 : dir[0] < -0.7) right = !right;
      c.add({ t: "text", p: [P[0] + (right ? 1 : -1) * (BALLOON_R + 1.2), P[1] - (CAP * TEXT_H) / 2], h: TEXT_H, s: countText(b), align: right ? "l" : "r", layer: "TITLE" }, false, key);
    }
    c.dims.push({ key, desc: `Balloon of item ${b.item}`, text: (b.qty ?? 1) > 1 ? `${b.item} (${b.qty}X)` : label, grp: c.grp, drag: "xy", anchor: [P[0] - cx, P[1] - cy] });
  }
}

/**
 * Text with dimensioning symbols (symbols.ts) split into runs of plain text and the lines of each symbol, so that the
 * PDF, the DXF and the preview draw the same symbols without a font for them. Each piece keeps the key and the group
 * of its text.
 */
function expandSymbols(prims: SheetPrim[]): SheetPrim[] {
  const out: SheetPrim[] = [];
  for (const p of prims) {
    if (p.t !== "text" || ![...p.s].some((ch) => symbolAdvance(ch) !== undefined)) {
      out.push(p);
      continue;
    }
    const w = textWidth(p.s, p.h);
    const rot = ((p.rot ?? 0) * Math.PI) / 180;
    const co = Math.cos(rot);
    const si = Math.sin(rot);
    const at = (u: number, v: number): V2 => [p.p[0] + u * co - v * si, p.p[1] + u * si + v * co];
    let x = p.align === "c" ? -w / 2 : p.align === "r" ? -w : 0;
    let run = "";
    let runX = x;
    // Each run drops the spaces at its ends; a leading space moves the run's start instead.
    const flush = () => {
      const s = run.trim();
      if (s) out.push({ ...p, p: at(runX + textWidth(run.slice(0, run.length - run.trimStart().length), p.h), 0), s, align: "l" });
      run = "";
    };
    for (const ch of p.s) {
      const strokes = symbolStrokes(ch);
      if (!strokes) {
        if (!run) runX = x;
        run += ch;
        x += textWidth(ch, p.h);
        continue;
      }
      flush();
      for (const line of strokes) {
        for (let i = 0; i + 1 < line.length; i++) {
          const { t: _t, s: _s, h: _h, p: _p, rot: _r, align: _a, ...rest } = p;
          out.push({ ...rest, t: "line", a: at(x + line[i][0] * p.h, line[i][1] * p.h), b: at(x + line[i + 1][0] * p.h, line[i + 1][1] * p.h) } as SheetPrim);
        }
      }
      x += textWidth(ch, p.h);
    }
    flush();
  }
  return out;
}

const isFull = (p: Prim): p is Extract<Prim, { t: "circle" }> => p.t === "circle";
/** The views that can carry the cutting line of a section, the one a stepped line needs first. */
const HOSTS: Record<"x" | "y" | "z", ("top" | "front" | "right")[]> = { y: ["top", "right"], x: ["top", "front"], z: ["front", "right"] };

/** Lay out the sheet from the projected views. `opts` are the drawing settings (missing fields take the defaults). */
export function layoutSheet(views: ViewPrims, meta0: PartMeta, opts0?: Partial<DrawingSettings>): Sheet {
  const { meta, opts } = withMaterialNotes(meta0, opts0);
  let sh = layoutOnce(views, meta, opts);
  // A section or auxiliary view (drawviews.ts) that finds no room on the sheet takes the next smaller scale; a scale
  // chosen by hand is kept.
  for (let k = 0; k < 6 && sh.extras?.short && drawingOf(opts).scale === "auto"; k++) {
    const smaller = Math.max(0, ...SCALES.filter((q) => q < sh.scale * (1 - 1e-9)));
    if (!smaller) break;
    const again = layoutOnce(views, meta, { ...opts, scale: smaller });
    if (again.scale >= sh.scale) break;
    sh = again;
  }
  return sh;
}

function layoutOnce(views: ViewPrims, meta: PartMeta, opts?: Partial<DrawingSettings>): Sheet {
  const st0 = drawingOf(opts);
  // A drawing of an assembly: the overall sizes for reference, the parts list and the balloons, and none of the
  // dimensions, callouts and detail views of a part.
  const asm = !!meta.assembly;
  // The lines of the letters of a text are drawn and marked (markText): a note gives the text, and the letters take no dimensions.
  const texts = asm ? [] : (meta.texts ?? []);
  const top = markText("top", clean(views.top), texts);
  const frontFull = markText("front", clean(views.front), texts);
  // Holes along z: their seam lines show in the right view at the hole centers (y).
  const topHoles = circleFeatures(top.filter((p) => p.layer === "VISIBLE" && p.mark === undefined), Infinity, Infinity, false);
  const rightFull = markText("right", clean(views.right, topHoles.map((f) => ({ p: f.c[1], r: f.r }))), texts);
  // Seen from the left, the seams of the holes along z stand at -y.
  // The cache of projections keeps a view once projected: a view the settings leave off is not prepared.
  const leftView = views.left && st0.views.left ? markText("left", clean(views.left, topHoles.map((f) => ({ p: -f.c[1], r: f.r }))), texts) : null;
  const backView = views.back && st0.views.back ? markText("back", clean(views.back), texts) : null;
  const bottomView = views.bottom && st0.views.bottom ? markText("bottom", clean(views.bottom), texts) : null;
  const vis = (ps: Prim[]) => ps.filter((p) => p.layer === "VISIBLE");
  const bF = boxOf(vis(frontFull));
  const bT = boxOf(vis(top));
  const bR = boxOf(vis(rightFull));
  const ext: Ext = views.box && !frontFull.length
    ? { x0: views.box.lo[0], x1: views.box.hi[0], y0: views.box.lo[1], y1: views.box.hi[1], z0: views.box.lo[2], z1: views.box.hi[2] }
    : {
        x0: Math.min(bF.x0, bT.x0),
        x1: Math.max(bF.x1, bT.x1),
        y0: Math.min(bT.y0, bR.x0),
        y1: Math.max(bT.y1, bR.x1),
        z0: Math.min(bF.y0, bR.y0),
        z1: Math.max(bF.y1, bR.y1),
      };
  const geo: Geo = { W: ext.x1 - ext.x0, D: ext.y1 - ext.y0, H: ext.z1 - ext.z0 };
  // Breaks (drawviews.ts): the views along an axis with a break are shorter by the stretch left out, less the gap.
  const lo3: V3 = [ext.x0, ext.y0, ext.z0];
  const hi3: V3 = [ext.x1, ext.y1, ext.z1];
  const breaksOf = (v: AnyView) => (asm ? {} : breakMaps(st0.breaks, AXMAP[v], lo3, hi3));
  const cutBy = (k: number): number => {
    const m = breakMaps(asm ? [] : st0.breaks, { u: [k, 1], v: [-1, 1] }, lo3, hi3).u;
    return m ? m.z1 - m.z0 - m.g : 0;
  };
  const geoA: Geo = { W: geo.W - cutBy(0), D: geo.D - cutBy(1), H: geo.H - cutBy(2) };

  // Geometric tolerancing takes the faces of a part, which a drawing of an assembly does not have. A part is turned
  // about an axis when the view along the axis shows its outline as one circle. The profile note follows the general notes.
  const showsView = (n: AnyView): boolean => (n === "front" || n === "top" || n === "right" ? st0.views[n] : st0.views[n] && !!views[n]);
  const edgeOn = new Set<Axis>(ALL_VIEWS.filter(showsView).flatMap((n) => [AXMAP[n].u[0], AXMAP[n].v[0]]));
  const faceOn = new Set<Axis>(ALL_VIEWS.filter(showsView).map((n) => AXMAP[n].look));
  let turned: { axis: Axis; c: V3; r: number } | null = null;
  for (const [n, ps, b] of [["top", top, bT], ["front", frontFull, bF], ["right", rightFull, bR]] as const) {
    const o = vis(ps).find((p): p is CircleP => p.t === "circle" && Math.abs(2 * p.r - (b.x1 - b.x0)) < 0.02 && Math.abs(2 * p.r - (b.y1 - b.y0)) < 0.02);
    // A circle inside a square outline does not make a turned part.
    const corner = vis(ps).some((p) => p.t === "line" && [p.a, p.b].some((q) => Math.min(q[0] - b.x0, b.x1 - q[0]) < 0.02 && Math.min(q[1] - b.y0, b.y1 - q[1]) < 0.02));
    if (o && !corner) turned ??= { axis: AXMAP[n].look, c: toPart(n, o.c[0], o.c[1]), r: o.r };
  }
  const gd = st0.gdt && views.inv ? gdtOf(views.inv, st0, edgeOn, faceOn, turned) : null;
  const addNotes = [gd?.note, ...finishNotes(st0)].filter((t): t is string => !!t);
  let st = addNotes.length ? { ...st0, generalNotes: [st0.generalNotes.trim(), ...addNotes].filter(Boolean).join("\n") } : st0;

  // A section normal to y replaces the front view; one normal to x replaces the right view.
  // A section added in the list (drawviews.ts) that replaces a view takes the place of the section of the settings.
  const repIdx = st.section ? -1 : st.sections.findIndex((q, i) => q.replaces && !!views.more?.sections[i]);
  const sec = st.section ? views.section : repIdx >= 0 ? views.more!.sections[repIdx]! : undefined;
  const secPrims = sec
    ? markText(VIEW_OF_AXIS[sec.axis], clean(sec.front).filter((p) => p.layer === "VISIBLE" && !(p.t === "poly" && (primBox(p).x1 - primBox(p).x0 < 1e-6 || primBox(p).y1 - primBox(p).y0 < 1e-6))), texts)
    : [];
  const front = sec && sec.axis === "y" ? secPrims : frontFull;
  const right = sec && sec.axis === "x" ? secPrims : rightFull;
  const topV = sec && sec.axis === "z" ? secPrims : top;

  const shown: Record<AnyView, boolean> = { front: st.views.front, top: st.views.top, right: st.views.right, left: st.views.left && !!leftView, back: st.views.back && !!backView, bottom: st.views.bottom && !!bottomView };
  const anyOrtho = shown.front || shown.top || shown.right || shown.left || shown.back || shown.bottom;
  const fitShown = anyOrtho ? shown : { front: true, top: true, right: true, left: false, back: false, bottom: false };
  // The lines the dimensions are found from: those of the letters of a text left out.
  const data: Partial<Record<AnyView, { vis: Prim[]; hid: Prim[] }>> = {};
  const dimData = (ps: Prim[]) => ({ vis: ps.filter((p) => p.layer === "VISIBLE" && p.mark === undefined), hid: ps.filter((p) => p.layer === "HIDDEN" && p.mark === undefined) });
  if (shown.front) data.front = dimData(front);
  if (shown.top) data.top = dimData(topV);
  if (shown.right) data.right = dimData(right);
  if (shown.left) data.left = dimData(leftView!);
  if (shown.back) data.back = dimData(backView!);
  if (shown.bottom) data.bottom = dimData(bottomView!);

  // Automatic dimensions, minus the ones the user hid.
  const noteKey = (d: number) => fmtDim(d);
  const holeDias = new Set((meta.holes ?? []).flatMap((n) => [noteKey(n.dia), ...n.aux.map(noteKey)]));
  // A hole with no hole or thread feature (a circle cut by an extrusion) is called out by its diameter, and a depth
  // stands in the view from the side. If other holes of that diameter have another depth or a callout of their own, the
  // diameter does not tell the holes apart. The callout then says THRU or gives the depth.
  const bored = (views.inv?.rounds ?? []).filter((q) => q.kind === "hole");
  const plainEnd = new Map<RoundFeature, string>();
  {
    const noted = new Set((meta.holes ?? []).filter((n) => !n.slot).map((n) => noteKey(n.dia)));
    const plain = new Map<string, RoundFeature[]>();
    for (const q of bored) {
      const k = noteKey(2 * q.r);
      if (noteAt(meta.holes ?? [], noteKey, k, q.axis, q, bored, new Set()) < 0) plain.set(k, [...(plain.get(k) ?? []), q]);
    }
    const endOf = (q: RoundFeature): string => (q.through ? "THRU" : q.ends && q.from !== undefined ? `${DEPTH} ${fmtDim(Math.abs(q.ends[0] - q.from))}` : "");
    for (const [k, qs] of plain) {
      const mixed = noted.has(k) || new Set(qs.map(endOf)).size > 1;
      for (const q of qs) if (mixed || (holeDias.has(k) && !q.through)) plainEnd.set(q, endOf(q));
      // The callouts give the depths, so the view from the side does not, except for the floor of a counterbore.
      if (mixed && qs.every((q) => !(q.ends && q.ends.length > (q.through ? 0 : 1)))) holeDias.add(k);
    }
  }
  const all = extract(data, ext, st, holeDias, views.inv, asm);
  const hiddenDims: DimInfo[] = [];
  const stacks = all.stacks;
  for (const v of ALL_VIEWS) {
    for (const sd of SIDES) {
      stacks[v][sd] = stacks[v][sd].filter((it) => {
        if (!it.key || !st.overrides[it.key]?.hidden) return true;
        hiddenDims.push({ key: it.key, desc: it.desc, text: labelPlain(itemLabel({ ...it, key: undefined }, st)) });
        return false;
      });
    }
  }
  // The hole table: the holes of one view are listed and tagged, and the positions and bolt circles of the view are
  // left out when the table gives every circle of it (a boss or a slot keeps them).
  // Holes whose positions repeat little (holes on pads turned to odd angles) would take a position dimension each: past
  // MAX_POSITIONS on one side of a view, the holes of that view go to a hole table, as if the table had been asked for.
  if (!asm && !st.holeTable && views.inv) {
    let most: { view: AnyView; n: number } | null = null;
    for (const v of ALL_VIEWS) {
      if (!shown[v]) continue;
      const n = Math.max(...SIDES.map((sd) => stacks[v][sd].filter((it) => (it.key ?? "").startsWith(`pos:${v}:`)).length));
      if (n > MAX_POSITIONS && (!most || n > most.n)) most = { view: v, n };
    }
    if (most) st = { ...st, holeTable: { view: most.view as NonNullable<DrawingSettings["holeTable"]>["view"], origin: "corner" } };
  }
  const tabView: AnyView | null = !asm && st.holeTable && views.inv && shown[st.holeTable.view as AnyView] ? (st.holeTable.view as AnyView) : null;
  if (tabView && !views.inv!.rounds.some((q) => q.kind === "boss" && q.axis === AXMAP[tabView].look)) {
    for (const sd of SIDES) stacks[tabView][sd] = stacks[tabView][sd].filter((it) => !(it.key ?? "").startsWith(`pos:${tabView}:`));
  }
  // Circle centers and the positions of sloped faces placed from a datum face are basic dimensions.
  const gdTol = 1e-4 * Math.hypot(geo.W, geo.D, geo.H);
  if (gd) {
    for (const v of ALL_VIEWS) {
      for (const sd of SIDES) {
        for (const it of stacks[v][sd]) {
          if (!/^(pos|vee|slope):/.test(it.key ?? "")) continue;
          const sp = partSpan(v, sd, it);
          if (gd.datums.some((d) => d.at !== undefined && d.axis === sp.axis && Math.abs(d.at - sp.a) < gdTol)) it.basic = true;
        }
      }
    }
  }
  const depthsAt = (s: number): Depths => {
    const out = {} as Depths;
    for (const v of ALL_VIEWS) {
      out[v] = {} as Record<Side, number>;
      const rg = rangeOf(v, ext);
      for (const sd of SIDES) out[v][sd] = sideDepth(stacks[v][sd], (sd === "top" || sd === "bottom" ? rg.u : rg.v)[0], st, s, sd === "top" || sd === "bottom");
      // Room beside a view for the datum feature symbol of a face the view shows edge-on, which would otherwise run off
      // the sheet when the view stands at its edge.
      for (const d of gd?.datums ?? []) {
        if (d.at === undefined) continue;
        const m = AXMAP[v];
        const sd: Side | null = m.u[0] === d.axis ? (m.u[1] > 0 ? "left" : "right") : m.v[0] === d.axis ? (m.v[1] > 0 ? "bottom" : "top") : null;
        if (sd) out[v][sd] = Math.max(out[v][sd], DATUM_ROOM);
      }
    }
    return out;
  };

  const tbH = titleBlockHeight(meta, st);
  const ansi = SHEETS.slice(0, 4);
  const scales = st.scale === "auto" ? SCALES : [st.scale];

  // The sheets: the projected views go on the sheets in the way that gives the largest scale; each view put on a sheet by
  // hand stays there. The first sheet keeps clear of the title block with the parts list above it, the revision block
  // and the general notes; a later sheet keeps clear of its shorter title block.
  const N = Math.min(MAX_SHEETS, Math.max(1, Math.floor(Number(st.sheetCount) || 1)));
  const pinOf = (v: SheetView): number | undefined => {
    const k = st.onSheet?.[v];
    return typeof k === "number" && Number.isFinite(k) && k >= 1 ? Math.min(N, Math.floor(k)) - 1 : undefined;
  };
  const hasIso = st.views.iso && !!views.iso;
  const isoVis = hasIso ? vis(clean(views.iso!)) : [];
  /** The outline of the isometric view: the convex hull of its lines, from the lower left corner of their box. */
  const isoHull: V2[] = (() => {
    if (!isoVis.length) return [];
    const b = boxOf(isoVis);
    return convexHull(isoVis.flatMap((p) => primSegments(p)).flatMap(([a, c]): V2[] => [[a[0] - b.x0, a[1] - b.y0], [c[0] - b.x0, c[1] - b.y0]]));
  })();
  // Without projected views the isometric view is the main view of the sheet, drawn at the scale of the sheet.
  const isoMain = !anyOrtho && isoVis.length > 0;
  const drawn = isoMain ? [] : ALL_VIEWS.filter((v) => fitShown[v]);
  const isoPin = hasIso ? pinOf("iso") : undefined;
  // Sheets that hold something besides the projected views, and the isometric view free to fill an empty sheet.
  const holds = new Set<number>();
  if (isoPin !== undefined) holds.add(isoPin);
  for (const d of st.details) if (typeof d.sheet === "number" && d.sheet >= 1) holds.add(Math.min(N, Math.floor(d.sheet)) - 1);
  for (const n of st.notes ?? []) if (n.text.trim() && typeof n.sheet === "number" && n.sheet >= 1) holds.add(Math.min(N, Math.floor(n.sheet)) - 1);
  const floating = hasIso && isoPin === undefined ? 1 : 0;
  const areaOf: Record<AnyView, number> = { front: geoA.W * geoA.H, top: geoA.W * geoA.D, right: geoA.D * geoA.H, left: geoA.D * geoA.H, back: geoA.W * geoA.H, bottom: geoA.W * geoA.D };
  // A view on a sheet without the front view is labeled with its name, under its dimensions; the section has its own label.
  const labeled = (v: AnyView, here: Set<AnyView>): boolean => anyOrtho && shown.front && v !== "front" && !here.has("front") && !(sec && VIEW_OF_AXIS[sec.axis] === v);
  // The section replaces the front view (a cut across y) or the right view (a cut across x). The cutting line stands in
  // the top view, else in the other of the two that shows the plane edge-on.
  const secName: AnyView | undefined = sec && shown[VIEW_OF_AXIS[sec.axis]] ? VIEW_OF_AXIS[sec.axis] : undefined;
  const hostOf = (sd: SectionData): AnyView | undefined => {
    const list = HOSTS[sd.axis].filter((h) => shown[h]);
    return (sd.walls?.length ? list.filter((h) => h === HOSTS[sd.axis][0]) : list)[0];
  };
  const cutHost: AnyView | undefined = !secName ? undefined : hostOf(sec!);
  let notesCorner: NotesCorner = "ul";
  const blocksOf = (k: number, w: number, h: number, notes: boolean) => {
    if (k) return contBlocks(w);
    const b = sheetBlocks(meta, st, w, h, notesCorner);
    return notes ? b : { ...b, notes: null };
  };
  const depthCache = new Map<number, Depths>();
  const depthsOf = (s: number): Depths => {
    let d = depthCache.get(s);
    if (!d) depthCache.set(s, (d = depthsAt(s)));
    return d;
  };
  /** The arrangement of the views `members` on sheet k; null when they do not fit (unless `loose`). */
  const arrangeSheet = (k: number, sh: { size: SheetSize; w: number; h: number }, s: number, members: AnyView[], loose: boolean, notes: boolean): Plan | null => {
    if (!members.length) return { X0: 0, Y0: 0, XR: 0, XL: 0, XB: 0, YT: 0, YB: 0, sheet: sh, scale: s, fits: true, gw: 0, gh: 0, parts: [] };
    const here = new Set(members);
    const d0 = depthsOf(s);
    const under = (v: AnyView) => (labeled(v, here) ? LABEL_ROOM : v === secName ? LABEL_ROOM + (cutHost && !here.has(cutHost) ? TITLE_LINE : 0) : 0);
    const dp = members.some((v) => under(v) > 0) ? (Object.fromEntries(ALL_VIEWS.map((v) => [v, { ...d0[v], bottom: d0[v].bottom + under(v) }])) as Depths) : d0;
    const sub = Object.fromEntries(ALL_VIEWS.map((v) => [v, here.has(v)])) as Record<AnyView, boolean>;
    return arrange(sh, s, geoA, dp, sub, (w, h) => blockList(blocksOf(k, w, h, notes)), loose);
  };
  interface Spread {
    sheetOf: Record<AnyView, number>;
    plans: Plan[];
    score: number;
  }
  /**
   * The best way to put the views on the sheets at one size and scale, or null when none fits (unless `loose`). Lower
   * scores are better: a sheet left empty costs most, then each view apart from the front view, then large views on
   * later sheets, then the fullest sheet.
   */
  const spreadAt = (sh: { size: SheetSize; w: number; h: number }, s: number, loose = false): Spread | null => {
    const memo = new Map<string, Plan | null>();
    const planOf = (k: number, members: AnyView[]): Plan | null => {
      const key = `${k ? 1 : 0}|${members.join(",")}`;
      if (!memo.has(key)) memo.set(key, arrangeSheet(k, sh, s, members, loose, false));
      return memo.get(key)!;
    };
    const room = (sh.w - 2 * (MARGIN + PAD)) * (sh.h - 2 * (MARGIN + PAD));
    const total = drawn.reduce((t, v) => t + areaOf[v], 0) || 1;
    const fi = drawn.indexOf("front");
    const a: number[] = drawn.map(() => 0);
    let best: Spread | null = null;
    const choices = (v: AnyView): number[] => {
      // Without projected views drawn, the default views only size the sheet.
      if (!anyOrtho) return [0];
      const pin = pinOf(v);
      return pin !== undefined ? [pin] : Array.from({ length: N }, (_, k) => k);
    };
    const rec = (i: number): void => {
      if (i < drawn.length) {
        for (const k of choices(drawn[i])) {
          a[i] = k;
          rec(i + 1);
        }
        return;
      }
      // The first sheet carries a projected view, unless each was put on another sheet by hand; the front view, unless
      // it was.
      if (anyOrtho && !a.includes(0) && drawn.some((v) => pinOf(v) === undefined)) return;
      if (fi >= 0 && a[fi] !== 0 && pinOf("front") === undefined) return;
      const plans: Plan[] = [];
      let bad = 0;
      for (let k = 0; k < N; k++) {
        const p = planOf(k, drawn.filter((_, j) => a[j] === k));
        if (!p) return;
        plans.push(p);
        if (!p.fits) bad++;
      }
      let empty = 0;
      for (let k = 0; k < N; k++) if (!a.includes(k) && !holds.has(k)) empty++;
      const apart = fi < 0 ? 0 : a.filter((k) => k !== a[fi]).length;
      const order = drawn.reduce((t, v, j) => t + a[j] * areaOf[v], 0) / total;
      const fill = Math.max(...plans.map((p) => p.gw * p.gh)) / room;
      const score = 1000 * bad + 100 * Math.max(0, empty - floating) + 10 * apart + order + fill;
      if (!best || score < best.score - 1e-9) best = { sheetOf: Object.fromEntries(ALL_VIEWS.map((v) => [v, drawn.includes(v) ? a[drawn.indexOf(v)] : 0])) as Record<AnyView, number>, plans, score };
    };
    rec(0);
    return best;
  };
  // The main isometric view takes the sheet and scale at which it finds clear space on the sheet, with room around it for
  // the balloons of an assembly. It stands in the upper right of the sheet, as it does beside projected views.
  const balloonCount = (meta.assembly?.balloons ?? []).length;
  const isoMx = ISO_PAD + (balloonCount ? BALLOON_ROOM + BALLOON_COUNT_W : 0);
  const isoMy = ISO_PAD + (balloonCount ? BALLOON_ROOM : 0);
  /**
   * The box of the main isometric view at scale q on the first sheet, nearest the upper right corner, with the outline
   * of the view (grown by the room for the balloons) clear of the blocks of the sheet; the outline, on the sheet. An
   * outline keeps the empty corners of the view's box free, so the view can reach over the parts list.
   */
  const isoSpotAt = (sh: { w: number; h: number }, q: number, notes: boolean): { box: Box; foot: V2[] } | null => {
    const bI = boxOf(isoVis);
    const bl = sheetBlocks(meta, st, sh.w, sh.h, notesCorner);
    const foot = growConvex(isoHull.map((p): V2 => [p[0] * q, p[1] * q]), isoMx, isoMy);
    const area: Box = { x0: MARGIN + PAD, y0: MARGIN + PAD, x1: sh.w - MARGIN - PAD, y1: sh.h - MARGIN - PAD };
    const fb = { x0: Math.min(...foot.map((p) => p[0])), x1: Math.max(...foot.map((p) => p[0])), y0: Math.min(...foot.map((p) => p[1])), y1: Math.max(...foot.map((p) => p[1])) };
    const want: V2 = [area.x1 - fb.x1, area.y1 - fb.y1];
    const t = placeConvex(foot, area, blockList(notes ? bl : { ...bl, notes: null }), want);
    if (!t) return null;
    return { box: { x0: t[0], y0: t[1], x1: t[0] + (bI.x1 - bI.x0) * q, y1: t[1] + (bI.y1 - bI.y0) * q }, foot: foot.map((p): V2 => [p[0] + t[0], p[1] + t[1]]) };
  };
  const fitAt = (sh: { size: SheetSize; w: number; h: number }, q: number): Spread | null => {
    const sp = spreadAt(sh, q);
    return sp && (!isoMain || isoSpotAt(sh, q, false)) ? sp : null;
  };
  let spread: Spread | null = null;
  if (st.sheet === "auto") {
    outer: for (const group of [ansi.slice(0, 2), ansi.slice(2, 3), ansi.slice(3)]) {
      for (const s of scales) {
        for (const sh of group) {
          spread = fitAt(sh, s);
          if (spread) break outer;
        }
      }
    }
    if (!spread) {
      if (st.scale === "auto") throw new Error("The part is too large for a drawing sheet");
      spread = spreadAt(ansi[3], st.scale as number, true);
    }
  } else {
    const sh = SHEETS.find((q) => q.size === st.sheet) ?? SHEETS[0];
    for (const s of scales) {
      spread = fitAt(sh, s);
      if (spread) break;
    }
    if (!spread) spread = spreadAt(sh, scales[scales.length - 1], true);
  }
  if (!spread) throw new Error("The part is too large for a drawing sheet");
  const { sheetOf, plans } = spread;
  const membersOf = (k: number) => drawn.filter((v) => sheetOf[v] === k);
  // The general notes take the upper left corner of the first sheet when the views at this scale leave the corner
  // free, else the upper right corner under the revision block; otherwise they go into the free space nearest a top
  // corner once the views are drawn. Notes never cost the views a scale.
  const { scale: s, sheet } = plans[0];
  let blocks = sheetBlocks(meta, st, sheet.w, sheet.h);
  if (blocks.notes) {
    let withNotes: Plan | null = null;
    for (const corner of ["ul", "ur"] as const) {
      notesCorner = corner;
      withNotes = plans[0].fits && (!isoMain || isoSpotAt(sheet, s, true)) ? arrangeSheet(0, sheet, s, membersOf(0), false, true) : null;
      if (withNotes) break;
    }
    if (withNotes) {
      plans[0] = withNotes;
      blocks = sheetBlocks(meta, st, sheet.w, sheet.h, notesCorner);
    } else {
      notesCorner = "ul";
      blocks.notes = null;
    }
  }
  const dp = depthsAt(s);

  // A projected view whose positions crowd at the sheet scale, six or more of the ordinates of a side (and most of
  // them) spreading apart on jogged extension lines, is drawn by itself at the smallest standard scale at which they
  // stand straight, from 1.5 to four times the sheet scale. It stands out of projection, under its name and scale (ASME Y14.3), and the other views on
  // its sheet are arranged without it. The front view and the section keep the sheet scale. A scale chosen for a view
  // by hand is kept; 0 keeps the view in projection.
  const BIG_LABEL = LABEL_GAP + CAP * VIEW_H + TITLE_LINE + 3; // the name and scale under an enlarged view
  const BIG_ROOM = 8; // paper mm kept clear around an enlarged view and its dimensions
  /** The size of view v at scale q with its dimensions and the name and scale under them, paper mm. */
  const bigSize = (v: AnyView, q: number) => {
    const rg = rangeOf(v, ext);
    const dv = depthsOf(q)[v];
    return { w: (rg.u[1] - rg.u[0]) * q + dv.left + dv.right, h: (rg.v[1] - rg.v[0]) * q + dv.bottom + dv.top + BIG_LABEL, dv };
  };
  /** The scale chosen for a view by hand, if any (0: in projection). */
  const viewScaleOf = (v: AnyView): number | undefined => (st.viewScales as Partial<Record<AnyView, number>> | undefined)?.[v];
  /** The lower left corner of each enlarged view as placed, before any move by hand. */
  const bigAt = new Map<AnyView, V2>();
  const crowdedAt = (v: AnyView, q: number): boolean => {
    const rg = rangeOf(v, ext);
    return SIDES.some((sd) => {
      const pos = ordinatesOf(stacks[v][sd], "ordinate");
      if (pos.length < 3) return false;
      const plan = ordinatePlan(withDatum(pos, (sd === "top" || sd === "bottom" ? rg.u : rg.v)[0]), st, q);
      const jogged = [...plan.shift.values()].filter((d) => d !== 0).length;
      return jogged >= 6 && 2 * jogged >= plan.shift.size;
    });
  };
  const enlarged = new Map<AnyView, number>();
  if (anyOrtho && !asm) {
    for (const v of drawn) {
      if (v === "front" || v === secName) continue;
      const asked = viewScaleOf(v);
      if (typeof asked === "number" && Number.isFinite(asked)) {
        if (asked > s * (1 + 1e-9)) enlarged.set(v, asked);
        continue;
      }
      if (!crowdedAt(v, s)) continue;
      const q = [...SCALES].reverse().find((x) => x >= 1.5 * s * (1 - 1e-9) && x <= 4 * s * (1 + 1e-9) && !crowdedAt(v, x));
      if (q) enlarged.set(v, q);
    }
    // Each enlarged view takes the clear space of its sheet nearest the place it would have in projection, with its
    // dimensions and its name and scale under them; an automatic enlargement steps down, to no less than 1.5 times
    // the sheet scale, to find room. A view that finds none stays in projection.
    const area: Box = { x0: MARGIN + PAD, y0: MARGIN + PAD, x1: sheet.w - MARGIN - PAD, y1: sheet.h - MARGIN - PAD };
    const HOME: Record<AnyView, V2> = { front: [0, 0], top: [0, 1], bottom: [0, -1], right: [1, 0], back: [1, 0], left: [-1, 0] };
    for (const k of new Set([...enlarged.keys()].map((v) => sheetOf[v]))) {
      for (let pass = 0; pass < 3; pass++) {
        const mine = [...enlarged.keys()].filter((v) => sheetOf[v] === k);
        if (!mine.length) break;
        const p = arrangeSheet(k, sheet, s, membersOf(k).filter((v) => !enlarged.has(v)), false, k === 0 && !!blocks.notes);
        if (!p) {
          for (const v of mine) enlarged.delete(v);
          break;
        }
        const space = new FreeSpace(sheet.w, sheet.h);
        for (const b of blockList(k ? contBlocks(sheet.w) : blocks)) space.box(b.x0 - 5, b.y0 - 5, b.x1 + 5, b.y1 + 5);
        for (const b of p.parts) space.box(b.x0 - GAP_X / 2, b.y0 - GAP_Y / 2, b.x1 + GAP_X / 2, b.y1 + GAP_Y / 2);
        const front: Box | null = membersOf(k).includes("front") ? { x0: p.X0, y0: p.Y0, x1: p.X0 + geoA.W * s, y1: p.Y0 + geoA.H * s } : null;
        let dropped = false;
        for (const v of mine) {
          const asked = typeof viewScaleOf(v) === "number";
          const steps = asked ? [enlarged.get(v)!] : [...SCALES].reverse().filter((x) => x >= 1.5 * s * (1 - 1e-9) && x <= enlarged.get(v)! * (1 + 1e-9)).reverse();
          let found = false;
          for (const q of steps) {
            // With room around it for the callouts placed later (a datum frame, the letter of a detail).
            const { w: w0, h: h0, dv } = bigSize(v, q);
            const w = w0 + 2 * BIG_ROOM;
            const h = h0 + 2 * BIG_ROOM;
            const d = HOME[v];
            const home: V2 = front ? [(front.x0 + front.x1) / 2 + d[0] * ((front.x1 - front.x0 + w) / 2 + 20), (front.y0 + front.y1) / 2 + d[1] * ((front.y1 - front.y0 + h) / 2 + 20)] : [(area.x0 + area.x1) / 2, (area.y0 + area.y1) / 2];
            const spot = space.find(w, h, area, (x, y) => Math.hypot(x + w / 2 - home[0], y + h / 2 - home[1]) / 1000);
            if (!spot?.clear) continue;
            space.box(spot.x, spot.y, spot.x + w, spot.y + h);
            enlarged.set(v, q);
            bigAt.set(v, [spot.x + BIG_ROOM + dv.left, spot.y + BIG_ROOM + BIG_LABEL + dv.bottom]);
            found = true;
            break;
          }
          if (!found) {
            enlarged.delete(v);
            dropped = true;
          }
        }
        if (!dropped) {
          plans[k] = p;
          break;
        }
      }
    }
  }

  /** A sheet as it is drawn: its arrangement, its primitives and the parts of it that can be dragged. */
  interface Page {
    k: number;
    plan: Plan;
    c: Ctx;
    blocks: ReturnType<typeof sheetBlocks>;
    blockBoxes: Box[];
    handles: Handle[];
    images: SheetImage[];
    frames: Sheet["frames"];
  }
  const newCtx = (): Ctx => {
    const self: Ctx = {
      out: [],
      obstacles: [],
      texts: [],
      dims: [],
      hidden: [],
      add(p, obstacle = true, key, cost) {
        const q = key || self.grp ? ({ ...p, ...(key ? { key } : {}), ...(self.grp ? { grp: self.grp } : {}) } as SheetPrim) : p;
        self.out.push(q);
        if (obstacle) {
          const [text, leader, clr] = cost ?? LAYER_COST[p.layer ?? "VISIBLE"] ?? LAYER_COST.VISIBLE;
          for (const seg of segsOf(p)) self.obstacles.push({ seg, id: seg.toString(), text, leader, clr, key });
        }
        if (p.t === "text" && obstacle) self.texts.push({ box: textBox(p), key, ...(p.layer === "TITLE" ? { title: true } : {}) });
      },
    };
    return self;
  };
  const pages: Page[] = plans.map((plan, k) => {
    const b = k ? contBlocks(sheet.w) : blocks;
    return { k, plan, c: newCtx(), blocks: b, blockBoxes: blockList(b), handles: [], images: [], frames: [] };
  });
  // Primitives go to the sheet in use.
  let P = pages[0];
  let c = P.c;
  const use = (k: number) => {
    P = pages[k];
    c = P.c;
  };

  // Views, where the arrangement of their sheet puts them and then as far as they were moved by hand (see viewOffsets).
  const mv = st.moves ?? {};
  // An enlarged view stands apart from the others: no view carries it, and it carries none.
  const off = viewOffsets(mv, shown.front && shown.right, (a, b) => sheetOf[a] !== sheetOf[b] || enlarged.has(a) || enlarged.has(b));
  const planOfView = (v: AnyView) => pages[sheetOf[v]].plan;
  const at: Record<AnyView, V2> = {
    front: [planOfView("front").X0 + off.front[0], planOfView("front").Y0 + off.front[1]],
    top: [planOfView("top").X0 + off.top[0], planOfView("top").YT + off.top[1]],
    right: [planOfView("right").XR + off.right[0], planOfView("right").Y0 + off.right[1]],
    left: [planOfView("left").XL + off.left[0], planOfView("left").Y0 + off.left[1]],
    back: [planOfView("back").XB + off.back[0], planOfView("back").Y0 + off.back[1]],
    bottom: [planOfView("bottom").X0 + off.bottom[0], planOfView("bottom").YB + off.bottom[1]],
  };
  for (const [v, p] of bigAt) at[v] = [p[0] + off[v][0], p[1] + off[v][1]];
  const scaleOf = (name: AnyView | "iso"): number | undefined => {
    const v = st.scales?.[name];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const placed: Placed[] = [];
  // The frames of all the sheets, to find a view by name.
  const frames: Sheet["frames"] = [];
  /** The lines of each view as drawn, with the breaks closed up, in the coordinates the view has before its break. */
  const closedUp = new Map<AnyView, Prim[]>();
  const mk = (name: AnyView, ps: Prim[], refU: number, refV: number, [x0, y0]: V2): void => {
    use(sheetOf[name]);
    c.grp = `view:${name}`;
    const rg = rangeOf(name, ext);
    // The projected views take the scale of the sheet, but for an enlarged view.
    const sv = enlarged.get(name) ?? s;
    const ox = x0;
    const oy = y0;
    const fr = { name, u0: refU, v0: refV, x: ox, y: oy, s: sv, box: { x0: 0, y0: 0, x1: 0, y1: 0 } };
    frames.push(fr);
    P.frames.push(fr);
    // A break leaves out a stretch: the lines close up, and the maps of the view take the same step.
    const brk = breaksOf(name);
    if (brk.u) ps = breakPrims(ps, 0, brk.u);
    if (brk.v) ps = breakPrims(ps, 1, brk.v);
    closedUp.set(name, ps);
    const moved = ps.map((p) => place(p, { x0: refU, y0: refV }, sv, ox, oy));
    const tu = (u: number) => (squeeze(u, brk.u) - refU) * sv + ox;
    const tv = (v: number) => (squeeze(v, brk.v) - refV) * sv + oy;
    const pv: Placed = { name, pg: P.k, s: sv, tu, tv, pb: { x0: tu(rg.u[0]), x1: tu(rg.u[1]), y0: tv(rg.v[0]), y1: tv(rg.v[1]) }, prims: moved.filter((p) => p.mark === undefined), marks: moved.filter((p) => p.mark !== undefined) };
    fr.box = { ...pv.pb };
    P.handles.push({ grp: c.grp, box: { ...pv.pb }, drag: "xy", scale: sv });
    placed.push(pv);
    moved.forEach((p) => c.add(p));
    // The break lines stand where the two ends of the part meet the gap.
    for (const [d, b] of [["u", brk.u], ["v", brk.v]] as const) {
      if (!b) continue;
      for (const z of [b.z0, b.z1]) {
        const lo = d === "u" ? pv.pb.y0 : pv.pb.x0;
        const hi = d === "u" ? pv.pb.y1 : pv.pb.x1;
        c.add({ t: "poly", pts: breakLine(d === "u" ? tu(z) : tv(z), lo - 1.5, hi + 1.5, d === "u"), closed: false, layer: "BREAK" }, false);
      }
    }
  };
  if (shown.front) mk("front", front, ext.x0, ext.z0, at.front);
  if (shown.top) mk("top", topV, ext.x0, ext.y0, at.top);
  if (shown.right) mk("right", right, ext.y0, ext.z0, at.right);
  if (shown.left) mk("left", leftView!, -ext.y1, ext.z0, at.left);
  if (shown.back) mk("back", backView!, -ext.x1, ext.z0, at.back);
  if (shown.bottom) mk("bottom", bottomView!, ext.x0, -ext.y1, at.bottom);
  const pvOf = (n: AnyView) => placed.find((p) => p.name === n);
  const viewPrims = (n: AnyView): Prim[] => (n === "front" ? front : n === "top" ? topV : n === "right" ? right : n === "left" ? leftView ?? [] : n === "back" ? backView ?? [] : bottomView ?? []);

  // Center marks of circles: a solid cross at the center and, round a circle large enough, center-line arms past a
  // gap that reach CM_OVER beyond the circle. A small circle gets the cross alone, reaching CM_OVER beyond it.
  for (const pv of asm ? [] : placed) {
    use(pv.pg);
    c.grp = `view:${pv.name}`;
    const rg = rangeOf(pv.name, ext);
    // A bolt circle: its center line, and a radial center line through each hole, reaching past it.
    const pats = all.patterns.filter((p) => p.view === pv.name);
    for (const pt of pats) {
      const cx = pv.tu(pt.c[0]);
      const cy = pv.tv(pt.c[1]);
      const R = pt.R * pv.s;
      // The dashes repeat from hole to hole, so that a long dash runs through each hole.
      const per = (2 * Math.PI * R) / pt.n;
      for (let i = 0; i < pt.n; i++) {
        const a0 = pt.angles[i];
        for (const [t0, t1] of chainParts(per)) c.add({ t: "arc", c: [cx, cy], r: R, a0: a0 + (t0 / R) * (180 / Math.PI), a1: a0 + (t1 / R) * (180 / Math.PI), layer: "CENTER" });
      }
      const reach = pt.r * pv.s + CM_OVER;
      for (const a of pt.angles) {
        const d = dirAt(a);
        c.add({ t: "line", a: [cx + d[0] * (R - reach), cy + d[1] * (R - reach)], b: [cx + d[0] * (R + reach), cy + d[1] * (R + reach)], layer: "CENTER" });
      }
    }
    // One mark for the features about a center (a hole in a pad), reaching past the largest along each axis.
    const marks = new Map<string, { c: V2; ru: number; rv: number }>();
    for (const f of circleFeatures(vis(viewPrims(pv.name)).filter((p) => p.mark === undefined), rg.u[1] - rg.u[0], rg.v[1] - rg.v[0])) {
      if (!f.slot && pats.some((p) => p.centers.some((q) => near2(q, f.c)))) continue;
      const k = `${kn(f.c[0])},${kn(f.c[1])}`;
      const m = marks.get(k) ?? { c: f.c, ru: 0, rv: 0 };
      m.ru = Math.max(m.ru, halfU(f));
      m.rv = Math.max(m.rv, halfV(f));
      marks.set(k, m);
    }
    for (const f of marks.values()) {
      const cx = pv.tu(f.c[0]);
      const cy = pv.tv(f.c[1]);
      const reachU = f.ru * pv.s + CM_OVER;
      const reachV = f.rv * pv.s + CM_OVER;
      const small = Math.min(reachU, reachV) - CM_CROSS - CM_GAP < 1.5;
      const cu = small ? reachU : CM_CROSS;
      const cv = small ? reachV : CM_CROSS;
      c.add({ t: "line", a: [cx - cu, cy], b: [cx + cu, cy], layer: "CENTER" });
      c.add({ t: "line", a: [cx, cy - cv], b: [cx, cy + cv], layer: "CENTER" });
      if (small) continue;
      const from = CM_CROSS + CM_GAP;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const reach = dx ? reachU : reachV;
        for (const [a, b] of chainSegs([cx + dx * from, cy + dy * from], [cx + dx * reach, cy + dy * reach])) c.add({ t: "line", a, b, layer: "CENTER" });
      }
    }
    // A thread, simplified as ASME Y14.6 shows it, in a view across the axis. On a shaft, two thin lines at the minor
    // diameter; in a bore, two hidden lines at the major diameter (the bore itself shows the minor). Where the thread
    // stops short of the end of its face, a line across at the major diameter marks the end of the thread.
    for (const th of asm ? [] : meta.threads ?? []) {
      const am = AXMAP[pv.name];
      if (Math.abs(th.p1[am.look] - th.p0[am.look]) > 1e-6) continue;
      const at = (q: V3): V2 => [pv.tu(am.u[1] * q[am.u[0]]), pv.tv(am.v[1] * q[am.v[0]])];
      const a = at(th.p0);
      const b = at(th.p1);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const side = (dia: number): V2 => [(-(b[1] - a[1]) / len) * (dia / 2) * pv.s, ((b[0] - a[0]) / len) * (dia / 2) * pv.s];
      const dia = th.external ? th.minor : th.major;
      const layer = th.external ? dimLayer : "HIDDEN";
      const n = side(dia);
      for (const sg of [1, -1]) c.add({ t: "line", a: [a[0] + sg * n[0], a[1] + sg * n[1]], b: [b[0] + sg * n[0], b[1] + sg * n[1]], layer });
      if (!th.full) {
        const e = side(th.major);
        c.add({ t: "line", a: [b[0] + e[0], b[1] + e[1]], b: [b[0] - e[0], b[1] - e[1]], layer: th.external ? "VISIBLE" : "HIDDEN" });
      }
    }
  }

  // Cross-references between sheets (ASME Y14.3): by the letters of a cutting line or a detail circle, the sheet and
  // zone of the view; under the view, the sheet and zone of the line or circle. They are placed once the rest is drawn.
  const crossRefs: { k: number; grp: string; near: V2[]; s: string }[] = [];
  /** Where the far end of a cross-reference stands: its sheet, and its zone when the sheets have zones. */
  const whereIs = (k: number, p: V2) => `SHEET ${k + 1}${st.zones ? `, ZONE ${zoneAt(sheet.w, sheet.h, p)}` : ""}`;
  let extrasInfo: Sheet["extras"];
  let secFrom = ""; // the line under the section label when the cutting line stands on another sheet

  /**
   * The cutting line of a section on the view `hostName`, which shows the plane edge-on: phantom dashes, with a step at
   * each wall of an offset section, and an arrow and the letter at each end (ASME Y14.3). Returns where the letters
   * stand, and on a sheet apart from the section, the line under the section label.
   */
  const cutOn = (sd: SectionData, hostName: AnyView | undefined, letter: string): { letters: V2[]; pg: number; grp: string; mid: V2; dir: V2 } | null => {
    const host = hostName ? pvOf(hostName) : undefined;
    const line = host && (hostName === "front" || hostName === "top" || hostName === "right") ? cutLine(sd, hostName, host, 4) : null;
    if (!host || !line) return null;
    use(host.pg);
    c.grp = `view:${host.name}`;
    for (const [a, b] of phantomDashes(line.pts)) c.add({ t: "line", a, b, layer: "CUTTING" });
    // Arrows at both ends point the way the section is viewed; the letter stands beyond each.
    const letters: V2[] = [];
    const aw = textWidth(letter, VIEW_H);
    for (const end of [line.pts[0], line.pts[line.pts.length - 1]]) {
      const ar = cutArrow(end, line.dir, aw, CAP * VIEW_H);
      c.add({ t: "line", a: ar.shaft[0], b: ar.shaft[1], layer: "CUTTING" });
      c.add({ t: "tri", pts: ar.head, layer: "CUTTING" }, false);
      const horizontal = Math.abs(line.dir[0]) > 0.5;
      const [lx, ly] = ar.letter;
      if (horizontal) c.add({ t: "text", p: [lx + (line.dir[0] < 0 ? aw / 2 : -aw / 2), ly - (CAP * VIEW_H) / 2], h: VIEW_H, s: letter, align: line.dir[0] < 0 ? "r" : "l", layer: "CUTTING" });
      else c.add({ t: "text", p: [lx, ly - (CAP * VIEW_H) / 2], h: VIEW_H, s: letter, align: "c", layer: "CUTTING" });
      letters.push([lx, ly]);
    }
    return { letters, pg: host.pg, grp: c.grp, mid: [(line.pts[0][0] + line.pts[line.pts.length - 1][0]) / 2, (line.pts[0][1] + line.pts[line.pts.length - 1][1]) / 2], dir: line.dir };
  };
  /** A cutting line or view arrow on sheet `pg` and the view it belongs to on sheet `at.pg`: the cross-references of each (ASME Y14.3). */
  const refer = (done: { letters: V2[]; pg: number; grp: string; mid: V2 }, at: { pg: number; at: V2 }): string => {
    if (done.pg === at.pg) return "";
    crossRefs.push({ k: done.pg, grp: done.grp, near: done.letters, s: `SEE ${whereIs(at.pg, at.at)}` });
    return `FROM ${whereIs(done.pg, done.mid)}`;
  };
  /** The hatching of the cut faces of a section in the view `pf`, with the stretch of a break left out. */
  const hatchSection = (sd: SectionData, pf: Placed, brk: { u?: ReturnType<typeof breaksOf>["u"]; v?: ReturnType<typeof breaksOf>["v"] }) => {
    // An assembly: each part in its own style.
    if (sd.parts) {
      for (const part of sd.parts) {
        const segs: Seg[] = [];
        for (const poly of part.boundary) for (let i = 0; i + 1 < poly.length; i++) segs.push([[pf.tu(poly[i][0]), pf.tv(poly[i][1])], [pf.tu(poly[i + 1][0]), pf.tv(poly[i + 1][1])]]);
        const hs = HATCH_STYLES[part.style] ?? HATCH_STYLES[0];
        for (const [a, b] of hatchLines(segs, hs.spacing, hs.angle)) c.add({ t: "line", a, b, layer: "HATCH" }, false);
      }
      return;
    }
    if (!brk.u && !brk.v) {
      const segs: Seg[] = [];
      for (const poly of sd.boundary) for (let i = 0; i + 1 < poly.length; i++) segs.push([[pf.tu(poly[i][0]), pf.tv(poly[i][1])], [pf.tu(poly[i + 1][0]), pf.tv(poly[i + 1][1])]]);
      for (const [a, b] of hatchLines(segs, 3)) c.add({ t: "line", a, b, layer: "HATCH" }, false);
      return;
    }
    // With a break, the lines are found on the whole section and the stretch is left out of them.
    const segs: Seg[] = [];
    for (const poly of sd.boundary) for (let i = 0; i + 1 < poly.length; i++) segs.push([poly[i], poly[i + 1]]);
    let lines: Prim[] = hatchLines(segs, 3 / pf.s).map(([a, b]) => ({ t: "line", a, b, layer: "HATCH" }));
    if (brk.u) lines = breakPrims(lines, 0, brk.u);
    if (brk.v) lines = breakPrims(lines, 1, brk.v);
    const rg = rangeOf(pf.name, ext);
    const lu = (q: number) => pf.tu(rg.u[0]) + (q - rg.u[0]) * pf.s;
    const lv = (q: number) => pf.tv(rg.v[0]) + (q - rg.v[0]) * pf.s;
    for (const l of lines) if (l.t === "line") c.add({ ...l, a: [lu(l.a[0]), lv(l.a[1])], b: [lu(l.b[0]), lv(l.b[1])] }, false);
  };

  // Section: hatching, and the cutting line in a view that shows the plane edge-on. The label goes under the section
  // view once its dimensions are in place.
  const secView = secName ? pvOf(secName) : undefined;
  if (sec && secView) {
    use(secView.pg);
    c.grp = `view:${secView.name}`;
    hatchSection(sec, secView, breaksOf(secView.name));
    const done = cutOn(sec, cutHost, "A");
    if (done) secFrom = refer(done, { pg: secView.pg, at: [(secView.pb.x0 + secView.pb.x1) / 2, (secView.pb.y0 + secView.pb.y1) / 2] });
  }

  // Dimension stacks.
  void dp;
  const cover: Cover = { lin: [], circles: [], radii: [], chamfers: [] };
  for (const pv of placed) {
    use(pv.pg);
    c.grp = `view:${pv.name}`;
    for (const sd of SIDES) {
      emitSide(c, pv, sd, stacks[pv.name][sd], st, pv.s, ext);
      for (const it of stacks[pv.name][sd]) if (it.key) for (const sp of spansOf(pv.name, sd, it)) cover.lin.push({ ...sp, key: it.key });
    }
  }

  /** The bottom of the lines and dimensions of a view that stand under a label of half width `half`. */
  const lowUnder = (pv: Placed, half: number): number => {
    const cx = (pv.pb.x0 + pv.pb.x1) / 2;
    let low = pv.pb.y0;
    for (const p of c.out) {
      if (p.grp !== c.grp) continue;
      const b = p.t === "text" ? textBox(p) : p.t === "tri" ? boxOfPts(p.pts) : primBox(p);
      if (b.x1 > cx - half && b.x0 < cx + half) low = Math.min(low, b.y0);
    }
    return low;
  };

  // The name under a view on a sheet without the front view, in the room kept for it under the dimensions, and the
  // name and scale under an enlarged view (TOP VIEW, SCALE 6:1). The callouts, placed later, keep clear of them.
  for (const pv of placed) {
    const here = new Set(placed.filter((q) => q.pg === pv.pg && !enlarged.has(q.name)).map((q) => q.name));
    const big = enlarged.has(pv.name);
    if (!big && !labeled(pv.name, here)) continue;
    use(pv.pg);
    c.grp = `view:${pv.name}`;
    const lines = [{ s: VIEW_LABEL[pv.name], h: VIEW_H }, ...(big ? [{ s: `SCALE ${scaleLabel(pv.s)}`, h: TEXT_H }] : [])];
    let y = lowUnder(pv, Math.max(...lines.map((l) => textWidth(l.s, l.h))) / 2 + 2) - LABEL_GAP - CAP * VIEW_H;
    for (const l of lines) {
      c.add({ t: "text", p: [(pv.pb.x0 + pv.pb.x1) / 2, y], h: l.h, s: l.s, align: "c", layer: "TITLE" });
      y -= TITLE_LINE;
    }
  }

  // The section label under the section view: SECTION A-A and, when the cutting line stands on another sheet, where.
  // The section has the scale of the sheet, so no scale is given (ASME Y14.3).
  if (sec && secView) {
    use(secView.pg);
    c.grp = `view:${secView.name}`;
    const lines = [{ s: "SECTION A-A", h: VIEW_H }, ...(secFrom ? [{ s: secFrom, h: TEXT_H }] : [])];
    let y = lowUnder(secView, Math.max(...lines.map((l) => textWidth(l.s, l.h))) / 2 + 2) - LABEL_GAP - CAP * VIEW_H;
    for (const l of lines) {
      c.add({ t: "text", p: [(secView.pb.x0 + secView.pb.x1) / 2, y], h: l.h, s: l.s, align: "c", layer: "TITLE" });
      y -= TITLE_LINE;
    }
  }

  // The free corner for the isometric view on sheet k: right of the top view, above the right view, clear of the
  // title block.
  const sheetArea: Box = { x0: MARGIN + PAD, y0: MARGIN + PAD, x1: sheet.w - MARGIN - PAD, y1: sheet.h - MARGIN - PAD };
  // The corner is found from the views in projection; the enlarged views keep it clear as detail views do.
  const pvOn = (k: number, n: AnyView) => placed.find((p) => p.name === n && p.pg === k && !enlarged.has(n));
  const isoRegion = (k: number): Box => {
    const bl = pages[k].blocks;
    const tbBox = bl.title;
    const area = sheetArea;
    let rx0 = area.x0;
    let ry0 = area.y0;
    if (anyOrtho) {
      const ptop = pvOn(k, "top");
      const pr = pvOn(k, "right");
      const pf = pvOn(k, "front");
      // Right of the top view and its dimensions, above the right view and its dimensions.
      rx0 = ptop ? ptop.pb.x1 + dp.top.right + 8 : (pf ? pf.pb.x1 + dp.front.right : area.x0) + 8;
      const lowerTop = Math.max(pf?.pb.y1 ?? -Infinity, pr?.pb.y1 ?? -Infinity, pvOn(k, "left")?.pb.y1 ?? -Infinity, pvOn(k, "back")?.pb.y1 ?? -Infinity);
      ry0 = Number.isFinite(lowerTop) ? lowerTop + Math.max(dp.right.top, dp.front.top, dp.left.top, dp.back.top, 0) + 8 : area.y0;
      if (!ptop && !pr) rx0 = (pf ? pf.pb.x1 + dp.front.right : area.x0) + 8;
    }
    const rx1 = area.x1;
    if (rx1 > tbBox.x0 && ry0 < tbBox.y1 + 12) ry0 = tbBox.y1 + 12;
    // Below the revision block, and clear of the general notes.
    const ry1 = bl.rev && rx1 > bl.rev.x0 ? Math.min(area.y1, bl.rev.y0 - 8) : area.y1;
    if (bl.notes && rx0 < bl.notes.x1 && ry0 < bl.notes.y1 + 8) ry0 = bl.notes.y1 + 8;
    return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 };
  };
  // The isometric view stands on the sheet it was put on, or on the sheet with the most room for it.
  const roomOf = (q: Box) => Math.min(q.x1 - q.x0, q.y1 - q.y0);
  const isoK = !isoVis.length ? 0 : (isoPin ?? (isoMain ? 0 : pages.reduce((b, pg) => (roomOf(isoRegion(pg.k)) > roomOf(isoRegion(b)) + 1e-6 ? pg.k : b), 0)));

  // Detail views: a circle with its letter on the view, and the lines inside the circle drawn again larger in free
  // space near the view, inside a circle of their own, over the label DETAIL B (2:1). They are placed before the
  // isometric view, which then keeps clear of them. A detail stands on the sheet of its view unless put on another.
  const detailBoxes: Box[][] = pages.map(() => []);
  // An enlarged view with its dimensions, its label and the room kept around them for its callouts.
  const bigBoxes: Box[][] = pages.map(() => []);
  // The main isometric view keeps its place on the first sheet, with the ring of balloons about it; the notes and the
  // details placed next keep clear of it.
  const isoMainSpot = isoMain && (isoPin ?? 0) === 0 ? isoSpotAt(sheet, s, !!blocks.notes) : null;
  const isoMainBox = isoMainSpot?.box ?? null;
  for (const pv of placed) {
    if (!enlarged.has(pv.name)) continue;
    const d = depthsOf(pv.s)[pv.name];
    const b = inflate({ x0: pv.pb.x0 - d.left, y0: pv.pb.y0 - d.bottom - BIG_LABEL, x1: pv.pb.x1 + d.right, y1: pv.pb.y1 + d.top }, BIG_ROOM);
    detailBoxes[pv.pg].push(b);
    bigBoxes[pv.pg].push(b);
  }
  let detailsFit = true;
  /** Free space on sheet k: clear of its lines, texts, views and blocks. */
  const freeSpace = (k: number): FreeSpace => {
    const pg = pages[k];
    const space = new FreeSpace(sheet.w, sheet.h);
    for (const o of pg.c.obstacles) space.segment(o.seg[0], o.seg[1]);
    for (const t of pg.c.texts) space.box(t.box.x0, t.box.y0, t.box.x1, t.box.y1);
    for (const pv of placed) if (pv.pg === k) space.box(pv.pb.x0, pv.pb.y0, pv.pb.x1, pv.pb.y1);
    for (const b of pg.blockBoxes) space.box(b.x0 - 5, b.y0 - 5, b.x1 + 5, b.y1 + 5);
    for (const b of bigBoxes[k]) space.box(b.x0, b.y0, b.x1, b.y1);
    if (k === 0 && isoMainSpot) space.polygon(isoMainSpot.foot);
    return space;
  };

  // The general notes, on the first sheet in their corner or in the free space nearest it; the details, the isometric
  // view and the callouts keep clear of them.
  const gnMaxW = Math.min(160, sheet.w - 2 * MARGIN - TB_W - 40);
  let gn = generalNoteLines(st, gnMaxW);
  let notesBox = blocks.notes;
  if (gn && !notesBox) {
    const space = freeSpace(0);
    const border: Box = { x0: MARGIN, y0: MARGIN, x1: sheet.w - MARGIN, y1: sheet.h - MARGIN };
    const M = 4; // clearance beyond the padding of the block
    let best: { box: Box; g: NonNullable<typeof gn>; clear: boolean } | null = null;
    for (const maxW of [gnMaxW, 120, 90, 70]) {
      const g = generalNoteLines(st, Math.min(maxW, gnMaxW))!;
      const w = g.w + 2 * NOTE_PAD;
      const h = g.h + 2 * NOTE_PAD;
      // Nearest the upper left corner, or the upper right corner under the revision block, flush with the border.
      const ul = notesBoxAt("ul", w, h, sheet.w, sheet.h, blocks.rev?.y0 ?? null);
      const ur = notesBoxAt("ur", w, h, sheet.w, sheet.h, blocks.rev?.y0 ?? null);
      const spot = space.find(w + 2 * M, h + 2 * M, { x0: border.x0 - M, y0: border.y0 - M, x1: border.x1 + M, y1: border.y1 + M }, (x, y) => Math.min(Math.hypot(x - (ul.x0 - M), y - (ul.y0 - M)), Math.hypot(x - (ur.x0 - M), y - (ur.y0 - M))) / 1000);
      if (!spot) continue;
      const box = { x0: spot.x + M, y0: spot.y + M, x1: spot.x + M + w, y1: spot.y + M + h };
      if (!best || (spot.clear && !best.clear)) best = { box, g, clear: spot.clear };
      if (spot.clear) break;
    }
    if (best) {
      notesBox = best.box;
      gn = best.g;
      if (!best.clear) detailsFit = false;
    }
  }
  if (gn && notesBox) {
    use(0);
    c.grp = undefined;
    const x = notesBox.x0 + NOTE_PAD;
    const nth = st.noteTextH ?? TEXT_H;
    const yTop = notesBox.y1 - NOTE_PAD - CAP * nth;
    for (const l of gn.lines) {
      c.add({ t: "text", p: [x + l.x, yTop - l.y], h: nth, s: l.s, layer: "NOTES" });
      // A flagged note: the triangle of its flag, with the number on the baseline of the note.
      if (l.flag) for (const p of flagTriangle([x + l.x - 1.5 - FLAG_SIDE / 2, yTop - l.y - 1], l.flag, "NOTES").prims) c.add(p);
    }
    detailBoxes[0].push(notesBox);
  }
  // A set of grooves too narrow on the sheet for their angles gets a detail view of its own, lettered after the details
  // added by hand: a circle about the groove nearest the middle of the set, that groove drawn again at a round scale in
  // a circle up to 72 mm across, and the number of grooves under the label ("11 PLACES"). The angles of the grooves
  // stand in the detail.
  const grooveDetails = new Map<string, GrooveDetail>();
  if (!asm) {
    const seen = new Set<string>();
    const order: AnyView[] = ["front", "top", "right", "left", "back", "bottom"];
    for (const pv of [...placed].sort((p, q) => order.indexOf(p.name) - order.indexOf(q.name))) {
      const sets = new Map<string, Vee[]>();
      for (const q of veesOf(pv.prims.filter((p) => p.layer === "VISIBLE"), 0.02, 0.2).vees) {
        const id = String(Math.round(q.inc * 100) / 100);
        sets.set(id, [...(sets.get(id) ?? []), q]);
      }
      for (const [id, vs] of sets) {
        // The angle pass gives a set once for the views along one axis, in the first of them.
        const along = `${AXMAP[pv.name].look}:${id}`;
        if (seen.has(along)) continue;
        seen.add(along);
        const open = Math.max(...vs.map((q) => Math.hypot(q.fa[0] - q.fb[0], q.fa[1] - q.fb[1])));
        if (open >= GROOVE_DETAIL_OPEN) continue;
        const key = `gdet:${pv.name}:${id}`;
        if (st.overrides[key]?.hidden) {
          hiddenDims.push({ key, desc: GROOVE_DETAIL_DESC, text: "DETAIL" });
          continue;
        }
        const mid: V2 = [vs.reduce((t, q) => t + q.X[0], 0) / vs.length, vs.reduce((t, q) => t + q.X[1], 0) / vs.length];
        const vee = vs.reduce((b, q) => (Math.hypot(q.X[0] - mid[0], q.X[1] - mid[1]) < Math.hypot(b.X[0] - mid[0], b.X[1] - mid[1]) - 1e-6 ? q : b));
        const toView = (p: V2): V2 => [(p[0] - pv.tu(0)) / pv.s, (p[1] - pv.tv(0)) / pv.s];
        const pts = [vee.X, vee.fa, vee.fb].map(toView);
        const c0: V2 = [(Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2, (Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2];
        const r = 1.3 * Math.max(...pts.map((p) => Math.hypot(p[0] - c0[0], p[1] - c0[1])));
        const ks = detailScale(GROOVE_DETAIL_R / r);
        if (ks < 2 * s) continue;
        grooveDetails.set(`ang:${pv.name}:v:${id}`, { pv, vee, n: vs.length, key, d: { view: pv.name, c: c0, r, k: ks / s, at: st.overrides[key]?.at } });
      }
    }
  }
  // Holes of the hole table whose tags would crowd at the sheet scale (closer than TAG_ROOM on paper) get a detail
  // view of each group, at a round scale that spreads them, in a circle up to 72 mm across; their tags stand there.
  const tagDetails: TagDetail[] = [];
  const tabPv = tabView ? pvOf(tabView) : null;
  if (tabPv) {
    const toView = (p: V2): V2 => [(p[0] - tabPv.tu(0)) / tabPv.s, (p[1] - tabPv.tv(0)) / tabPv.s];
    const holes: { c: V2; r: number }[] = [];
    for (const f of circleFeatures(tabPv.prims.filter((p) => p.layer === "VISIBLE"), Infinity, Infinity, false)) {
      if (f.slot || f.r > 10) continue;
      const c = toView(f.c);
      const r = f.r / tabPv.s;
      const same = holes.find((h) => Math.hypot(h.c[0] - c[0], h.c[1] - c[1]) < 0.02);
      if (same) same.r = Math.max(same.r, r);
      else holes.push({ c, r });
    }
    const link = TAG_ROOM / s;
    const group = holes.map((_, i) => i);
    const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
    for (let i = 0; i < holes.length; i++) for (let j = i + 1; j < holes.length; j++) if (Math.hypot(holes[i].c[0] - holes[j].c[0], holes[i].c[1] - holes[j].c[1]) < link) group[root(i)] = root(j);
    const sets = new Map<number, typeof holes>();
    holes.forEach((h, i) => sets.set(root(i), [...(sets.get(root(i)) ?? []), h]));
    let n = 0;
    for (const hs of sets.values()) {
      if (hs.length < 2) continue;
      const key = `tdet:${tabView}:${n++}`;
      if (st.overrides[key]?.hidden) {
        hiddenDims.push({ key, desc: TAG_DETAIL_DESC, text: "DETAIL" });
        continue;
      }
      const c0: V2 = [(Math.min(...hs.map((h) => h.c[0])) + Math.max(...hs.map((h) => h.c[0]))) / 2, (Math.min(...hs.map((h) => h.c[1])) + Math.max(...hs.map((h) => h.c[1]))) / 2];
      let gapMin = Infinity;
      for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) gapMin = Math.min(gapMin, Math.hypot(hs[i].c[0] - hs[j].c[0], hs[i].c[1] - hs[j].c[1]));
      const reach = Math.max(...hs.map((h) => Math.hypot(h.c[0] - c0[0], h.c[1] - c0[1]) + h.r));
      const r = reach + Math.max(2, 0.25 * reach);
      // The smallest sheet scale that spreads the holes, at least twice the sheet scale, and small enough for the circle.
      const want = Math.max(TAG_ROOM / Math.max(gapMin, 1e-6), 2 * s);
      const ks = [...SCALES].sort((a, b) => a - b).find((q) => q >= want * (1 - 1e-9));
      if (!ks || ks * r > GROOVE_DETAIL_R * (1 + 1e-9)) continue;
      tagDetails.push({ key, d: { view: tabView!, c: c0, r, k: ks / s, at: st.overrides[key]?.at } });
    }
  }
  // The letters of details, sections and auxiliary views, which the tags of the hole table leave to them.
  const usedLetters = new Set<string>(sec ? ["A"] : []);
  const asked: { d: DetailView; i: number; letter: string; grp: string; g?: GrooveDetail; t?: TagDetail }[] = st.details.map((d, i) => ({ d, i, letter: DETAIL_LETTERS[i] ?? "?", grp: `detail:${i}` })).filter(({ d }) => d.r > 0 && d.k > 0 && pvOf(d.view));
  {
    let i = st.details.length;
    for (const g of grooveDetails.values()) asked.push({ d: g.d, i: -1, letter: DETAIL_LETTERS[i++] ?? "?", grp: g.key, g });
    for (const t of tagDetails) asked.push({ d: t.d, i: -1, letter: DETAIL_LETTERS[i++] ?? "?", grp: t.key, t });
  }
  for (const a of asked) usedLetters.add(a.letter);
  const letterSpots = new Map<DetailView, V2>();
  if (asked.length) {
    for (const { d, letter, g } of asked) {
      const pv = pvOf(d.view)!;
      use(pv.pg);
      c.grp = `view:${pv.name}`;
      const cx = pv.tu(d.c[0]);
      const cy = pv.tv(d.c[1]);
      const R0 = d.r * pv.s;
      c.add({ t: "circle", c: [cx, cy], r: R0, layer: dimLayer }, true, g?.key);
      // The letter stands up and to the right of the circle, or where it touches the fewest lines and labels around
      // the circle, on a leader where it stands off the circle.
      const lw = textWidth(letter, VIEW_H);
      const lh = CAP * VIEW_H;
      const costOf = (b: Box, lead: Seg | null): number => {
        let k = 0;
        if (b.x0 < sheetArea.x0 || b.x1 > sheetArea.x1 || b.y0 < sheetArea.y0 || b.y1 > sheetArea.y1) k += 100;
        if (P.blockBoxes.some((q) => boxesHit(b, q))) k += 100;
        // Inside the outline of the view, the letter reads as a mark on the part.
        if (boxesHit(b, inflate(pv.pb, -0.5))) k += 6;
        const hit = inflate(b, 0.5);
        for (const o of c.obstacles) {
          if (segHitsBox(o.seg[0], o.seg[1], hit)) k += o.text;
          // A leader may cross extension lines; across the lines of the part it would read as part of the view.
          if (lead && segsCross(o.seg, lead)) k += o.text < 10 ? 2 : 0.6;
          // Along a line, it reads as part of that line.
          if (lead && segsAlong(lead, o.seg)) k += 4;
        }
        // A leader through a value strikes the value out.
        for (const t of c.texts) if (boxesHit(hit, t.box)) k += 10;
        else if (lead && segHitsBox(lead[0], lead[1], inflate(t.box, 0.3))) k += 20;
        return k;
      };
      const out = R0 + 1.2;
      const p0: V2 = [cx + out * Math.SQRT1_2, cy + out * Math.SQRT1_2];
      let best = { p: p0, lead: null as Seg | null, cost: costOf({ x0: p0[0], y0: p0[1], x1: p0[0] + lw, y1: p0[1] + lh }, null) };
      if (best.cost > 0) {
        for (const gap of [1.2, 5, 10, 16, 24, 32, 40]) {
          for (const deg of [45, 135, -45, -135, 90, -90, 0, 180, 67.5, 112.5, -67.5, -112.5]) {
            const u: V2 = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
            const half = Math.min(Math.abs(u[0]) > 1e-6 ? lw / 2 / Math.abs(u[0]) : Infinity, Math.abs(u[1]) > 1e-6 ? lh / 2 / Math.abs(u[1]) : Infinity);
            const m: V2 = [cx + u[0] * (R0 + gap + half), cy + u[1] * (R0 + gap + half)];
            const lead: Seg | null = gap > 1.5 ? [[cx + u[0] * R0, cy + u[1] * R0], [cx + u[0] * (R0 + gap - 0.8), cy + u[1] * (R0 + gap - 0.8)]] : null;
            const cost = costOf({ x0: m[0] - lw / 2, y0: m[1] - lh / 2, x1: m[0] + lw / 2, y1: m[1] + lh / 2 }, lead) + gap * 0.05;
            if (cost < best.cost - 1e-9) best = { p: [m[0] - lw / 2, m[1] - lh / 2], lead, cost };
          }
        }
      }
      if (best.lead) c.add({ t: "line", a: best.lead[0], b: best.lead[1], layer: dimLayer }, true, g?.key);
      c.add({ t: "text", p: best.p, h: VIEW_H, s: letter, align: "l", layer: "CUTTING" }, true, g?.key);
      letterSpots.set(d, [best.p[0] + lw / 2, best.p[1] + lh / 2]);
    }
    /** The center of the letter by the circle of a detail. */
    const letterAt = (d: (typeof st.details)[number]): V2 => letterSpots.get(d)!;
    const spaces = new Map<number, FreeSpace>();
    for (const { d, letter, grp, g, t } of asked) {
      const pv = pvOf(d.view)!;
      const dk = typeof d.sheet === "number" && d.sheet >= 1 ? Math.min(N, Math.floor(d.sheet)) - 1 : pv.pg;
      if (!spaces.has(dk)) spaces.set(dk, freeSpace(dk));
      const space = spaces.get(dk)!;
      const iso = isoVis.length && isoK === dk ? isoRegion(dk) : null;
      const cx = pv.tu(d.c[0]);
      const cy = pv.tv(d.c[1]);
      const ks = s * d.k;
      const R = d.r * ks;
      const label = `DETAIL ${letter}`;
      const scaleLine = `SCALE ${scaleLabel(ks)}`;
      // On a sheet apart from its circle, a third line says where the circle stands.
      const from = dk !== pv.pg ? `FROM ${whereIs(pv.pg, [cx, cy])}` : "";
      const fromH = from ? TITLE_LINE : 0;
      // A detail of a set of grooves says how many there are, and keeps room beside and above its circle for the angles.
      const places = g && g.n > 1 ? `${g.n} PLACES` : "";
      const placesH = places ? TITLE_LINE : 0;
      const pad = g ? GROOVE_DETAIL_PAD : 0;
      const labH = CAP * VIEW_H + TITLE_LINE + placesH + fromH; // the label and the lines under it
      const gap = 3;
      const w = Math.max(2 * R + 2 * pad, textWidth(label, VIEW_H), textWidth(scaleLine, TEXT_H), from ? textWidth(from, TEXT_H) : 0) + 2 * gap;
      const hgt = 2 * R + pad + labH + 3 + 2 * gap;
      // A detail moved by hand stands where it was put.
      const spot = d.at
        ? { x: d.at[0] - w / 2, y: d.at[1] - hgt / 2, clear: true }
        : space.find(w, hgt, sheetArea, (x, y) => {
            let k = Math.hypot(x + w / 2 - cx, y + hgt / 2 - cy) / 1000;
            if (iso && boxesHit({ x0: x, y0: y, x1: x + w, y1: y + hgt }, iso)) k += 1;
            return k;
          });
      if (!spot) {
        detailsFit = false;
        continue;
      }
      if (!spot.clear) detailsFit = false;
      use(dk);
      c.grp = grp;
      const ox = spot.x + w / 2;
      const oy = spot.y + gap + labH + 3 + R;
      // On a view with a break, the circle is where the closed-up lines are.
      const dc: V2 = [squeeze(d.c[0], breaksOf(d.view).u), squeeze(d.c[1], breaksOf(d.view).v)];
      const toDetail = (p: Prim) => place(p, { x0: dc[0], y0: dc[1] }, ks, ox, oy);
      for (const p of clipToCircle(closedUp.get(d.view) ?? viewPrims(d.view), dc, d.r)) c.add(toDetail(p));
      // A detail of the section keeps its hatching.
      if (sec && secView && secView.name === d.view && !breaksOf(d.view).u && !breaksOf(d.view).v) {
        const segs: Seg[] = [];
        for (const poly of sec.boundary) for (let i = 0; i + 1 < poly.length; i++) segs.push([[(poly[i][0] - d.c[0]) * ks + ox, (poly[i][1] - d.c[1]) * ks + oy], [(poly[i + 1][0] - d.c[0]) * ks + ox, (poly[i + 1][1] - d.c[1]) * ks + oy]]);
        const lines: Prim[] = hatchLines(segs, 3).map(([a, b]) => ({ t: "line", a, b, layer: "HATCH" }));
        for (const p of clipToCircle(lines, [ox, oy], R)) c.add(p, false);
      }
      // The angles of a groove detail may cross its circle, as they would an outline of the part.
      c.add({ t: "circle", c: [ox, oy], r: R, layer: dimLayer }, true, g?.key, g ? LAYER_COST.VISIBLE : undefined);
      c.add({ t: "text", p: [ox, spot.y + gap + fromH + placesH + TITLE_LINE], h: VIEW_H, s: label, align: "c", layer: "TITLE" }, true, g?.key);
      c.add({ t: "text", p: [ox, spot.y + gap + fromH + placesH], h: TEXT_H, s: scaleLine, align: "c", layer: "TITLE" }, true, g?.key);
      if (places) c.add({ t: "text", p: [ox, spot.y + gap + fromH], h: TEXT_H, s: places, align: "c", layer: "TITLE" }, true, g?.key);
      if (from) c.add({ t: "text", p: [ox, spot.y + gap], h: TEXT_H, s: from, align: "c", layer: "TITLE" });
      const b: Box = { x0: spot.x, y0: spot.y, x1: spot.x + w, y1: spot.y + hgt };
      space.box(b.x0, b.y0, b.x1, b.y1);
      detailBoxes[dk].push(b);
      // A groove detail keeps the scale it was made at; it moves, and its angles move with it.
      P.handles.push({ grp: c.grp, box: b, drag: "xy", ...(g ? {} : { scale: ks }) });
      if (g) {
        g.placed = { pg: dk, ox, oy, ks, box: b };
        c.dims.push({ key: g.key, desc: GROOVE_DETAIL_DESC, text: label, grp: c.grp });
      }
      if (t) {
        t.placed = { pg: dk, ox, oy, ks, box: b };
        c.dims.push({ key: t.key, desc: TAG_DETAIL_DESC, text: label, grp: c.grp });
      }
      if (from) crossRefs.push({ k: pv.pg, grp: `view:${pv.name}`, near: [letterAt(d)], s: `SEE ${whereIs(dk, [ox, oy])}` });
    }
  }

  // More views (drawviews.ts): sections added to the list, which stand out of projection under their names, and auxiliary
  // views. The cutting line or view arrow goes on its host view first, so that the views placed next keep clear of it.
  // A view is placed in the free space nearest the way its arrows point, on the sheet of its host unless put on another.
  if (views.more) {
    const more = views.more;
    const letters = [...(sec ? [] : ["A"]), ...DETAIL_LETTERS.slice(st.details.length + grooveDetails.size + tagDetails.length)];
    let nextLetter = 0;
    const letterOf = new Map<string, string>();
    interface Made {
      grp: string;
      label: string;
      alias: AnyView;
      prims: Prim[];
      /** The box of the lines in the coordinates of the view, and the dimensions on each side. */
      box: Box;
      stacks: Record<Side, Item[]>;
      depth: Record<Side, number>;
      host: Placed;
      home: V2;
      pin?: number;
      at?: V2;
      cut: { letters: V2[]; pg: number; grp: string; mid: V2 };
      hatch?: SectionData;
      key: string;
    }
    const made: Made[] = [];
    const visibleOnly = (ps: Prim[]) => clean(ps).filter((p) => p.layer === "VISIBLE" && !(p.t === "poly" && (primBox(p).x1 - primBox(p).x0 < 1e-6 || primBox(p).y1 - primBox(p).y0 < 1e-6)));
    const emptyStacks = (): Record<Side, Item[]> => ({ left: [], right: [], top: [], bottom: [] });
    /** The dimensions of a view of its own: those no other view gives, with their keys marked for the view, less the hidden. */
    const keep = (i: number, alias: AnyView, items: Record<Side, Item[]>, tag: string): Record<Side, Item[]> => {
      const own = tag === "xa"; // the sizes of an auxiliary view are in its own axes, not those of the part
      const out = emptyStacks();
      const tol = 1e-4 * Math.hypot(geo.W, geo.D, geo.H);
      for (const sd of SIDES) {
        out[sd] = items[sd]
          .filter((it) => it.kind !== "overall")
          .filter((it) => own || !spansOf(alias, sd, it).every((sp) => cover.lin.some((l) => l.axis === sp.axis && Math.abs(l.a - sp.a) < tol && Math.abs(l.b - sp.b) < tol)))
          .map((it) => ({ ...it, ...(it.key ? { key: `${tag}${i}:${it.key}` } : {}) }))
          .filter((it) => {
            if (!it.key || !st.overrides[it.key]?.hidden) return true;
            hiddenDims.push({ key: it.key, desc: it.desc, text: labelPlain(itemLabel({ ...it, key: undefined }, st)) });
            return false;
          });
      }
      return out;
    };
    const depthOf = (stacks: Record<Side, Item[]>, rg: { u: [number, number]; v: [number, number] }) => {
      const d = {} as Record<Side, number>;
      for (const sd of SIDES) d[sd] = sideDepth(stacks[sd], (sd === "top" || sd === "bottom" ? rg.u : rg.v)[0], st, s, sd === "top" || sd === "bottom");
      return d;
    };
    st.sections.forEach((sv, i) => {
      if (i === repIdx) return;
      const sd = more.sections[i];
      const letter = letters[nextLetter++] ?? "?";
      letterOf.set(`s${i}`, letter);
      usedLetters.add(letter);
      if (!sd) return;
      const hostName = hostOf(sd);
      const host = hostName ? pvOf(hostName) : undefined;
      const cut = host ? cutOn(sd, hostName, letter) : null;
      if (!host || !cut) return;
      const alias = VIEW_OF_AXIS[sd.axis];
      const prims = visibleOnly(sd.front);
      const rg = rangeOf(alias, ext);
      let stacks = emptyStacks();
      // The section of an assembly has no dimensions: the views of the assembly give its sizes.
      if (!asm) {
        try {
          stacks = keep(i, alias, extract({ [alias]: dimData(prims) }, ext, st, holeDias, views.inv).stacks[alias], "xs");
        } catch {
          /* the view is drawn without dimensions */
        }
      }
      made.push({ grp: `xs:${i}`, label: `SECTION ${letter}-${letter}`, alias, prims, box: { x0: rg.u[0], x1: rg.u[1], y0: rg.v[0], y1: rg.v[1] }, stacks, depth: depthOf(stacks, rg), host, home: cut.dir, pin: sv.sheet, at: sv.at, cut, hatch: sd, key: `${i}` });
    });
    st.auxViews.forEach((av, i) => {
      const ad = more.aux[i];
      const letter = letters[nextLetter++] ?? "?";
      letterOf.set(`a${i}`, letter);
      usedLetters.add(letter);
      const host = ad ? pvOf(ad.parent) : undefined;
      if (!ad || !host) return;
      // The view arrow on the parent, aimed at the trace of the face and square to it.
      const pa = PARENT_UV[ad.parent];
      const p0: V2 = [host.tu(av.c[0] * pa.r[0] + av.c[1] * pa.r[1] + av.c[2] * pa.r[2]), host.tv(av.c[0] * pa.u[0] + av.c[1] * pa.u[1] + av.c[2] * pa.u[2])];
      use(host.pg);
      c.grp = `view:${host.name}`;
      const out = ad.toward;
      const end: V2 = [p0[0] + out[0] * 12.6, p0[1] + out[1] * 12.6];
      const aw = textWidth(letter, VIEW_H);
      const ar = cutArrow(end, [-out[0], -out[1]], aw, CAP * VIEW_H);
      c.add({ t: "line", a: ar.shaft[0], b: ar.shaft[1], layer: "CUTTING" });
      c.add({ t: "tri", pts: ar.head, layer: "CUTTING" }, false);
      const ext1 = Math.abs(out[0]) > 0.5 ? aw / 2 + 0.5 : (CAP * VIEW_H) / 2;
      const lp: V2 = [end[0] + out[0] * (1.5 + ext1), end[1] + out[1] * (1.5 + ext1)];
      c.add({ t: "text", p: [lp[0], lp[1] - (CAP * VIEW_H) / 2], h: VIEW_H, s: letter, align: "c", layer: "CUTTING" });
      const prims = visibleOnly(ad.prims);
      if (!prims.length) return;
      const box = boxOf(prims);
      const stacks = emptyStacks();
      const f = ad.face;
      if (f && f.u1 - f.u0 > 0.01 && f.v1 - f.v0 > 0.01) {
        stacks.bottom.push({ key: "w", kind: "size", desc: `True width of the face of view ${letter}`, a: f.u0, b: f.u1, value: f.u1 - f.u0, ea: f.v0, eb: f.v0 });
        stacks.right.push({ key: "h", kind: "size", desc: `True height of the face of view ${letter}`, a: f.v0, b: f.v1, value: f.v1 - f.v0, ea: f.u1, eb: f.u1 });
      }
      const kept = keep(i, "front", stacks, "xa");
      made.push({ grp: `xa:${i}`, label: `VIEW ${letter}`, alias: "front", prims, box, stacks: kept, depth: depthOf(kept, { u: [box.x0, box.x1], v: [box.y0, box.y1] }), host, home: out, pin: av.sheet, at: av.at, cut: { letters: [], pg: host.pg, grp: `view:${host.name}`, mid: p0 }, key: `a${i}` });
    });
    const spaces = new Map<number, FreeSpace>();
    const shownKeys = new Set<string>();
    let noRoom = false;
    for (const m of made) {
      const dk = typeof m.pin === "number" && m.pin >= 1 ? Math.min(N, Math.floor(m.pin)) - 1 : m.host.pg;
      if (!spaces.has(dk)) spaces.set(dk, freeSpace(dk));
      const space = spaces.get(dk)!;
      const rg = { u: [m.box.x0, m.box.x1] as [number, number], v: [m.box.y0, m.box.y1] as [number, number] };
      const d = m.depth;
      const lines = [{ s: m.label, h: VIEW_H }];
      const apart = dk !== m.host.pg;
      const labH = LABEL_GAP + CAP * VIEW_H + (apart ? TITLE_LINE : 0) + 3;
      const gap = 3;
      const vw = (rg.u[1] - rg.u[0]) * s;
      const vh = (rg.v[1] - rg.v[0]) * s;
      const w = Math.max(vw + d.left + d.right, textWidth(m.label, VIEW_H)) + 2 * gap;
      const hgt = vh + d.top + d.bottom + labH + 2 * gap;
      const hc: V2 = [(m.host.pb.x0 + m.host.pb.x1) / 2, (m.host.pb.y0 + m.host.pb.y1) / 2];
      const far = Math.abs(m.home[0]) * ((m.host.pb.x1 - m.host.pb.x0) / 2 + w / 2) + Math.abs(m.home[1]) * ((m.host.pb.y1 - m.host.pb.y0) / 2 + hgt / 2) + 20;
      const home: V2 = [hc[0] + m.home[0] * far, hc[1] + m.home[1] * far];
      const spot = m.at ? { x: m.at[0] - w / 2, y: m.at[1] - hgt / 2, clear: true } : space.find(w, hgt, sheetArea, (x, y) => Math.hypot(x + w / 2 - home[0], y + hgt / 2 - home[1]) / 1000);
      if (!spot || !spot.clear) noRoom = true;
      if (!spot) {
        detailsFit = false;
        continue;
      }
      if (!spot.clear) detailsFit = false;
      shownKeys.add(m.key);
      use(dk);
      c.grp = m.grp;
      const ox = spot.x + gap + d.left + (w - 2 * gap - vw - d.left - d.right) / 2;
      const oy = spot.y + gap + labH + d.bottom;
      const tu = (u: number) => (u - rg.u[0]) * s + ox;
      const tv = (v: number) => (v - rg.v[0]) * s + oy;
      const prims = m.prims.map((p) => place(p, { x0: rg.u[0], y0: rg.v[0] }, s, ox, oy));
      prims.forEach((p) => c.add(p));
      const pb: Box = { x0: tu(rg.u[0]), x1: tu(rg.u[1]), y0: tv(rg.v[0]), y1: tv(rg.v[1]) };
      const pv: Placed = { name: m.alias, pg: dk, s, tu, tv, pb, prims };
      if (m.hatch) hatchSection(m.hatch, pv, {});
      for (const sd of SIDES) {
        emitSide(c, pv, sd, m.stacks[sd], st, s, ext);
        if (m.hatch) for (const it of m.stacks[sd]) if (it.key) for (const sp of spansOf(m.alias, sd, it)) cover.lin.push({ ...sp, key: it.key });
      }
      const from = refer(m.cut, { pg: dk, at: [(pb.x0 + pb.x1) / 2, (pb.y0 + pb.y1) / 2] });
      const all = [...lines, ...(from ? [{ s: from, h: TEXT_H }] : [])];
      let y = lowUnder(pv, Math.max(...all.map((l) => textWidth(l.s, l.h))) / 2 + 2) - LABEL_GAP - CAP * VIEW_H;
      for (const l of all) {
        c.add({ t: "text", p: [(pb.x0 + pb.x1) / 2, y], h: l.h, s: l.s, align: "c", layer: "TITLE" });
        y -= TITLE_LINE;
      }
      const b: Box = { x0: spot.x, y0: spot.y, x1: spot.x + w, y1: spot.y + hgt };
      space.box(b.x0, b.y0, b.x1, b.y1);
      detailBoxes[dk].push(b);
      P.handles.push({ grp: m.grp, box: b, drag: "xy" });
    }
    // For the dialog: what each section and view came to.
    const [blo, bhi] = [lo3, hi3];
    extrasInfo = {
      ...(noRoom ? { short: true } : {}),
      sections: st.sections.map((sv, i) => {
        const pl = sectionPlanes(sv, more.box.lo, more.box.hi);
        const k = pl.axis;
        return { offset: pl.legs[0] - (more.box.lo[k] + more.box.hi[k]) / 2, limit: pl.limit, shown: i === repIdx ? !!secName : shownKeys.has(String(i)), letter: i === repIdx ? "A" : letterOf.get(`s${i}`) ?? "", run: pl.run, mid: (pl.run[0] + pl.run[1]) / 2 };
      }),
      aux: st.auxViews.map((_, i) => ({ shown: shownKeys.has(`a${i}`), letter: letterOf.get(`a${i}`) ?? "" })),
      faces: more.faces,
      box: { lo: blo, hi: bhi },
    };
  }

  // The flat pattern of a sheet metal part: the outline laid flat, the bend lines as phantom lines with a note on each
  // bend (UP 90° R2), and for reference the overall sizes and the places of the bend lines, under FLAT PATTERN, its
  // scale and the thickness. The view stands in free space on the sheet of the front view, or on the sheet it was put
  // on, at the sheet scale or a smaller standard scale down to 1/2.5 of it that finds room; a drawing on a sheet chosen
  // by the layout takes a larger sheet before a smaller scale than that. A scale set by hand is kept.
  let flatInfo: Sheet["flat"];
  if (!asm && (meta.flat || meta.flatError)) flatInfo = { shown: false, ...(meta.flatError ? { error: meta.flatError } : {}) };
  const fp = !asm && !st.flat?.hidden ? meta.flat : undefined;
  if (fp && fp.w > 0 && fp.h > 0) {
    const host = pvOf("front") ?? placed[0];
    const fk = typeof st.flat?.sheet === "number" && st.flat.sheet >= 1 ? Math.min(N, Math.floor(st.flat.sheet)) - 1 : (host?.pg ?? 0);
    const outline: Prim[] = fp.prims.flatMap((p) => (p.layer === "OUTLINE" && p.t !== "text" && p.t !== "tri" ? [{ ...p, layer: "VISIBLE" } as Prim] : []));
    const bendLines = fp.prims.filter((p): p is Extract<SheetPrim, { t: "line" }> => p.layer === "BEND" && p.t === "line");
    const tol = 1e-6 * (fp.w + fp.h) + 1e-9;
    const pts = outline.flatMap((p) => segsOf(p).flat());
    /** The extreme of the outline at the coordinate `at` along axis k: the low end along the other axis, where an extension line starts. */
    const lowAt = (k: 0 | 1, at: number): number | null => {
      let best: number | null = null;
      for (const q of pts) if (Math.abs(q[k] - at) < 1e-3 * (fp.w + fp.h)) best = best === null ? q[1 - k] : Math.min(best, q[1 - k]);
      return best;
    };
    /** The bend lines square to axis k (constant k), at each place once, with the low end of the lowest. */
    const bendsAcross = (k: 0 | 1) => {
      const at = new Map<string, { v: number; low: number }>();
      for (const l of bendLines) {
        if (Math.abs(l.a[k] - l.b[k]) > tol) continue;
        const id = l.a[k].toFixed(4);
        const low = Math.min(l.a[1 - k], l.b[1 - k]);
        const was = at.get(id);
        if (!was || low < was.low) at.set(id, { v: l.a[k], low });
      }
      return [...at.values()].sort((p, q) => p.v - q.v);
    };
    const stacks: Record<Side, Item[]> = { left: [], right: [], top: [], bottom: [] };
    bendsAcross(0).forEach((b, i) => stacks.bottom.push({ key: `flat:x${i + 1}`, kind: "pos", desc: `Bend line ${i + 1} across the flat pattern, from the left end`, a: 0, b: b.v, value: b.v, ea: lowAt(0, 0), eb: b.low, ref: true }));
    bendsAcross(1).forEach((b, i) => stacks.left.push({ key: `flat:y${i + 1}`, kind: "pos", desc: `Bend line ${i + 1} along the flat pattern, from the bottom end`, a: 0, b: b.v, value: b.v, ea: lowAt(1, 0), eb: b.low, ref: true }));
    stacks.bottom.push({ key: "flat:w", kind: "overall", desc: "Width of the flat pattern", a: 0, b: fp.w, value: fp.w, ea: lowAt(0, 0), eb: lowAt(0, fp.w), ref: true });
    stacks.left.push({ key: "flat:h", kind: "overall", desc: "Height of the flat pattern", a: 0, b: fp.h, value: fp.h, ea: lowAt(1, 0), eb: lowAt(1, fp.h), ref: true });
    for (const sd of SIDES) {
      stacks[sd] = stacks[sd].filter((it) => {
        if (!it.key || !st.overrides[it.key]?.hidden) return true;
        hiddenDims.push({ key: it.key, desc: it.desc, text: labelPlain(itemLabel({ ...it, key: undefined }, st)) });
        return false;
      });
    }
    const flatExt: Ext = { x0: 0, x1: fp.w, y0: 0, y1: 0, z0: 0, z1: fp.h };
    const fmt = (mm: number) => labelOf(mm, undefined, st).main;
    const label = [{ s: "FLAT PATTERN", h: VIEW_H }, { s: "", h: TEXT_H }, ...(fp.thickness ? [{ s: `THICKNESS ${fmt(fp.thickness)}`, h: TEXT_H }] : [])];
    const gap = 3;
    // The note of each bend, along the stretch of the bend line that holds its place, reading from the left or from below.
    const notes = (fp.labels ?? []).flatMap((lb) => {
      const bd = fp.bends[lb.n - 1];
      const l = bendLines.find((q) => {
        const dx = q.b[0] - q.a[0];
        const dy = q.b[1] - q.a[1];
        const len = Math.hypot(dx, dy) || 1;
        return Math.abs((lb.at[0] - q.a[0]) * dy - (lb.at[1] - q.a[1]) * dx) / len < 1e-6 * (fp.w + fp.h) + 1e-6;
      });
      if (!bd || !l) return [];
      let dir: V2 = [l.b[0] - l.a[0], l.b[1] - l.a[1]];
      const len = Math.hypot(dir[0], dir[1]) || 1;
      dir = [dir[0] / len, dir[1] / len];
      if (dir[0] < -1e-9 || (Math.abs(dir[0]) <= 1e-9 && dir[1] < 0)) dir = [-dir[0], -dir[1]];
      const s = `${bd.up ? "UP" : "DOWN"} ${trimNum(bd.angle, 1)}° R${fmt(bd.r)}`;
      const end = (l.b[0] - l.a[0]) * dir[0] + (l.b[1] - l.a[1]) * dir[1] > 0 ? l.b : l.a;
      return [{ at: lb.at, dir, len, s, tw: textWidth(s, TEXT_H), end }];
    });
    /** A note longer than its stretch of the bend line at scale ks goes on past the end of the line, outside the outline. */
    const past = (q: (typeof notes)[number], ks: number) => q.tw + 2 > q.len * ks;
    const sizeAt = (ks: number) => {
      const d = {} as Record<Side, number>;
      for (const sd of SIDES) d[sd] = sideDepth(stacks[sd], 0, st, ks, sd === "top" || sd === "bottom");
      for (const q of notes) {
        if (!past(q, ks)) continue;
        d.top = Math.max(d.top, q.end[1] * ks + (2 + q.tw) * q.dir[1] - fp.h * ks);
        d.right = Math.max(d.right, q.end[0] * ks + (2 + q.tw) * q.dir[0] - fp.w * ks);
      }
      label[1].s = `SCALE ${scaleLabel(ks)}`;
      const labH = LABEL_GAP + CAP * VIEW_H + (label.length - 1) * TITLE_LINE + 3;
      const vw = fp.w * ks;
      const vh = fp.h * ks;
      return { d, labH, vw, vh, w: Math.max(vw + d.left + d.right, ...label.map((l) => textWidth(l.s, l.h))) + 2 * gap, hgt: vh + d.top + d.bottom + labH + 2 * gap };
    };
    const space = freeSpace(fk);
    for (const b of detailBoxes[fk]) space.box(b.x0, b.y0, b.x1, b.y1);
    const iso = isoVis.length && isoK === fk && !isoMainBox ? isoRegion(fk) : null;
    const hc: V2 = host && host.pg === fk ? [(host.pb.x0 + host.pb.x1) / 2, (host.pb.y0 + host.pb.y1) / 2] : [(sheetArea.x0 + sheetArea.x1) / 2, (sheetArea.y0 + sheetArea.y1) / 2];
    const larger = st.sheet === "auto" && SHEETS.slice(0, 4).some((q) => q.w * q.h > sheet.w * sheet.h + 1e-6);
    const down = SCALES.filter((q) => q <= s * (1 + 1e-9));
    const tries = st.flat?.scale && st.flat.scale > 0 ? [st.flat.scale] : larger ? down.filter((q) => q >= s / 2.5 - 1e-9) : down;
    let pick: { ks: number; z: ReturnType<typeof sizeAt>; spot: { x: number; y: number; clear: boolean } } | null = null;
    for (const ks of tries) {
      const z = sizeAt(ks);
      const spot = st.flat?.at
        ? { x: st.flat.at[0] - z.w / 2, y: st.flat.at[1] - z.hgt / 2, clear: true }
        : space.find(z.w, z.hgt, sheetArea, (x, y) => Math.hypot(x + z.w / 2 - hc[0], y + z.hgt / 2 - hc[1]) / 1000 + (iso && boxesHit({ x0: x, y0: y, x1: x + z.w, y1: y + z.hgt }, iso) ? 1 : 0));
      if (!spot) continue;
      pick = { ks, z, spot };
      if (spot.clear) break;
    }
    if (!pick || !pick.spot.clear) detailsFit = false;
    if (pick) {
      const { ks, spot } = pick;
      const { d, labH, vw, vh, w, hgt } = sizeAt(ks);
      use(fk);
      c.grp = "flat";
      const ox = spot.x + gap + d.left + (w - 2 * gap - vw - d.left - d.right) / 2;
      const oy = spot.y + gap + labH + d.bottom;
      const tu = (u: number) => u * ks + ox;
      const tv = (v: number) => v * ks + oy;
      const prims = outline.map((p) => place(p, { x0: 0, y0: 0 }, ks, ox, oy));
      prims.forEach((p) => c.add(p));
      for (const l of bendLines) for (const [a, b] of phantomDashes([[tu(l.a[0]), tv(l.a[1])], [tu(l.b[0]), tv(l.b[1])]])) c.add({ t: "line", a, b, layer: "CENTER" });
      // Each note beside the middle of its stretch of the bend line; one longer than the stretch past its end, on the line.
      for (const q of notes) {
        const up: V2 = [-q.dir[1], q.dir[0]];
        const rot = (Math.atan2(q.dir[1], q.dir[0]) * 180) / Math.PI;
        const out = past(q, ks);
        const at: V2 = out
          ? [tu(q.end[0]) + 2 * q.dir[0] - up[0] * ((CAP * TEXT_H) / 2), tv(q.end[1]) + 2 * q.dir[1] - up[1] * ((CAP * TEXT_H) / 2)]
          : [tu(q.at[0]) + up[0] * 1, tv(q.at[1]) + up[1] * 1];
        c.add({ t: "text", p: at, h: TEXT_H, s: q.s, ...(Math.abs(rot) > 1e-6 ? { rot } : {}), align: out ? "l" : "c", layer: "NOTES" });
      }
      const pb: Box = { x0: ox, x1: ox + vw, y0: oy, y1: oy + vh };
      const pv: Placed = { name: "front", pg: fk, s: ks, tu, tv, pb, prims };
      for (const sd of SIDES) emitSide(c, pv, sd, stacks[sd], st, ks, flatExt);
      let y = lowUnder(pv, Math.max(...label.map((q) => textWidth(q.s, q.h))) / 2 + 2) - LABEL_GAP - CAP * VIEW_H;
      for (const q of label) {
        c.add({ t: "text", p: [(pb.x0 + pb.x1) / 2, y], h: q.h, s: q.s, align: "c", layer: "TITLE" });
        y -= TITLE_LINE;
      }
      const b: Box = { x0: spot.x, y0: spot.y, x1: spot.x + w, y1: spot.y + hgt };
      detailBoxes[fk].push(b);
      P.handles.push({ grp: "flat", box: b, drag: "xy", scale: ks });
      flatInfo = { shown: true, scale: ks, sheet: fk + 1 };
    }
  }

  // Isometric view in the upper right of the free corner of its sheet, visible lines only, beside any detail views there.
  // A flat part (see FLAT) shows all there is in its projected views: its isometric view is a small picture, ISO_SMALL
  // across.
  if (isoVis.length) {
    use(isoK);
    const bI = boxOf(isoVis);
    const flatPart = (() => {
      const e = [geo.W, geo.D, geo.H].sort((a, b) => a - b);
      return e[1] > 0 && e[0] <= FLAT * e[1];
    })();
    const isoCap = flatPart ? ISO_SMALL / Math.max(bI.x1 - bI.x0, bI.y1 - bI.y0) : Infinity;
    let reg = isoMainBox ?? isoRegion(isoK);
    for (const b0 of isoMainBox ? [] : detailBoxes[isoK]) {
      const b = inflate(b0, 4);
      if (!boxesHit(b, reg)) continue;
      const left = { ...reg, x1: Math.min(reg.x1, b.x0) };
      const rightOf = { ...reg, x0: Math.max(reg.x0, b.x1) };
      const below = { ...reg, y1: Math.min(reg.y1, b.y0) };
      const above = { ...reg, y0: Math.max(reg.y0, b.y1) };
      // The part of the corner that keeps its upper right, if the view fits there; else the largest part.
      const upper = roomOf(rightOf) >= roomOf(above) ? rightOf : above;
      reg = roomOf(upper) >= 40 ? upper : [left, rightOf, below, above].reduce((m, q) => (roomOf(q) > roomOf(m) ? q : m));
    }
    // A corner too small for the view, as where an enlarged view stands in it, gives way to clear space in the upper
    // right of the sheet, at the largest size that finds one down to 40 mm across; else to the clear space nearest the
    // corner at the largest size that finds one. The callouts placed later keep room beside the views.
    if (!isoMainBox && !(reg.x1 - reg.x0 >= 40 && reg.y1 - reg.y0 - 8 >= 40) && !mv.iso && !scaleOf("iso") && !(meta.assembly?.balloons ?? []).length) {
      const space = freeSpace(isoK);
      for (const pv of placed) if (pv.pg === isoK) space.box(pv.pb.x0 - 12, pv.pb.y0 - 12, pv.pb.x1 + 12, pv.pb.y1 + 12);
      for (const b of detailBoxes[isoK]) space.box(b.x0 - 4, b.y0 - 4, b.x1 + 4, b.y1 + 4);
      const bw = bI.x1 - bI.x0;
      const bh = bI.y1 - bI.y0;
      const midX = (sheetArea.x0 + sheetArea.x1) / 2;
      const midY = (sheetArea.y0 + sheetArea.y1) / 2;
      let first: Box | null = null;
      for (let si = Math.min(s, isoCap); ; si *= 0.85) {
        const W = Math.max(40, (bw * si) / 0.9);
        const H = Math.max(40, (bh * si) / 0.9) + 8;
        const spot = space.find(W, H, sheetArea, (x, y) => Math.hypot(x + W - sheetArea.x1, y + H - sheetArea.y1) / 1000);
        if (spot?.clear) {
          const box: Box = { x0: spot.x, y0: spot.y, x1: spot.x + W, y1: spot.y + H };
          first ??= box;
          if (box.x1 > midX && box.y1 > midY) {
            first = box;
            break;
          }
        }
        if (Math.max(bw, bh) * si * 0.85 < 0.9 * 40) break;
      }
      if (first) reg = first;
    }
    const rx0 = reg.x0;
    const ry0 = reg.y0;
    const rx1 = reg.x1;
    const ry1 = reg.y1;
    const rw = rx1 - rx0;
    const rh = ry1 - ry0 - 8;
    const isoAt = mv.iso;
    const isoScale = scaleOf("iso");
    if (isoMainBox || (rw >= 40 && rh >= 40) || isoAt || isoScale) {
      c.grp = "view:iso";
      // Balloons stand in a ring around the view, so the view takes less of the free corner.
      const balloons = meta.assembly?.balloons ?? [];
      const fill = balloons.length ? 0.62 : 0.9;
      // Moved by hand into a corner too small for the view at the sheet scale: drawn about 60 mm across.
      const room = rw >= 40 && rh >= 40 ? [rw, rh] : [60 / fill, 60 / fill];
      const si = isoScale ?? (isoMainBox ? s : Math.min(s, isoCap, (fill * room[0]) / (bI.x1 - bI.x0), (fill * room[1]) / (bI.y1 - bI.y0)));
      const iw = (bI.x1 - bI.x0) * si;
      const ih = (bI.y1 - bI.y0) * si;
      // In the upper right of its corner, with room for the ring of balloons.
      const mx = balloons.length ? BALLOON_ROOM + BALLOON_COUNT_W : ISO_PAD;
      const my = balloons.length ? BALLOON_ROOM : ISO_PAD;
      const ox = isoAt ? isoAt[0] - iw / 2 : isoMainBox ? (rx0 + rx1 - iw) / 2 : Math.max(rx0, rx1 - iw - mx);
      const oy = isoAt ? isoAt[1] - ih / 2 : isoMainBox ? (ry0 + ry1 - ih) / 2 : Math.max(ry0 + 8, ry1 - ih - my);
      P.handles.push({ grp: c.grp, box: { x0: ox, y0: oy, x1: ox + iw, y1: oy + ih }, drag: "xy", scale: si });
      // The faces in the colors of the working 3D view, under the lines: about 300 pixels to the inch on paper.
      const px = Math.min(2400, Math.max(800, Math.ceil((Math.max(iw, ih) * 300) / 25.4 / 400) * 400));
      const sh = views.shade?.(px);
      if (sh) P.images.push({ grp: c.grp, x0: (sh.x0 - bI.x0) * si + ox, y0: (sh.y0 - bI.y0) * si + oy, x1: (sh.x1 - bI.x0) * si + ox, y1: (sh.y1 - bI.y0) * si + oy, shade: sh });
      isoVis.forEach((p) => c.add(place(p, bI, si, ox, oy)));
      // An exploded view: thin phantom lines from the parts moved back toward their places.
      for (const [a, b] of meta.assembly?.trails ?? []) {
        const pa: V2 = [(isoX(a[0], a[1]) - bI.x0) * si + ox, (isoY(a[0], a[1], a[2]) - bI.y0) * si + oy];
        const pb: V2 = [(isoX(b[0], b[1]) - bI.x0) * si + ox, (isoY(b[0], b[1], b[2]) - bI.y0) * si + oy];
        if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) < 2) continue;
        for (const [p, q] of phantomDashes([pa, pb])) c.add({ t: "line", a: p, b: q, layer: "CENTER" }, false);
      }
      // The main view at the scale of the sheet needs no name.
      const capY = balloons.length ? oy - 7 - 2 * BALLOON_R - 2 : oy - 7;
      if (!isoMainBox || Math.abs(si - s) > 1e-9) {
        // Under the middle of the view, moved sideways as far as needed to stay inside the border.
        const cap = Math.abs(si - s) > 1e-9 ? "ISOMETRIC, NOT TO SCALE" : "ISOMETRIC";
        const half = textWidth(cap, TEXT_H) / 2;
        const cx = Math.min(Math.max(ox + iw / 2, sheetArea.x0 + half), sheetArea.x1 - half);
        c.add({ t: "text", p: [cx, capY], h: TEXT_H, s: cap, align: "c", layer: "TITLE" });
      }
      // A balloon hidden by hand goes to the list of hidden dimensions, to be shown again.
      const qty = new Map((meta.assembly?.rows ?? []).map((r) => [r.item, r.qtyText?.trim() ? 1 : r.qty] as const));
      const specs = balloons.flatMap((b): BalloonSpec[] => {
        const key = `balloon:${b.item}`;
        const ov = st.overrides[key];
        if (ov?.hidden) {
          hiddenDims.push({ key, desc: `Balloon of item ${b.item}`, text: String(b.item) });
          return [];
        }
        return [{ ...b, qty: qty.get(b.item), ...(ov?.at ? { at: ov.at } : {}) }];
      });
      if (specs.length) {
        // The balloons stand on a ring about the outline of the view.
        const outline = isoHull.map((p): V2 => [p[0] * si + ox, p[1] * si + oy]);
        drawBalloons(c, specs, outline.length >= 3 ? outline : [[ox, oy], [ox + iw, oy], [ox + iw, oy + ih], [ox, oy + ih]], (q) => [(q[0] - bI.x0) * si + ox, (q[1] - bI.y0) * si + oy]);
      }
    }
  }

  // Callouts (diameter, radius, chamfer): one per view and diameter, one per radius, one per chamfer size; "4X"
  // when several share it. A circle that matches a hole feature gets that feature's callout lines; its
  // counterbore or countersink circle does not get a callout of its own.
  const holeNotes: HoleNote[] = meta.holes ?? [];
  const BLOCK_BOXES = pages.map((pg) => pg.blockBoxes.map((b) => inflate(b, 1)));
  const CALL_AREA: Box = { x0: MARGIN + 3, y0: MARGIN + 3, x1: sheet.w - MARGIN - 3, y1: sheet.h - MARGIN - 3 };
  const originOf = (pv: Placed): V2 => {
    const f = frames.find((q) => q.name === pv.name)!;
    return [f.x, f.y];
  };
  /** The callouts placed by the search, each able to search again for its place. */
  const searched: { key: string; place: () => boolean }[] = [];
  interface CalloutOpt {
    /** A datum feature symbol by itself, at the end of a stem square to the face. */
    term?: "datum";
    /** The text of the callout in the lists of dimensions, when not its first line. */
    text?: string;
    /** Text over the part costs more: a symbol outside the views reads as belonging to the face it points at. */
    clear?: boolean;
  }
  /** The lines of a callout at the end of a leader from p0 to the bend p1, the shoulder toward `side`. */
  const blockOf = (lines: string[], opt: CalloutOpt) => (p0: V2, p1: V2, side: number) => {
    if (!opt.term) return calloutBlock(lines, p0, p1, side);
    const d = toward(p0, p1);
    const dir: V2 = Math.abs(d[0]) >= Math.abs(d[1]) ? [Math.sign(d[0]) || 1, 0] : [0, Math.sign(d[1]) || 1];
    const sym = datumSymbol(lines[0].slice(1), p0, dir, Math.max(0.5, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) - DT_H));
    return { stack: sym.box, extra: [] as Box[], prims: sym.prims };
  };
  const LENS = [4, 6, 8, 11, 14, 18, 23, 29, 36, 45, 56, 70];
  /** The best place for a callout among its targets' leaders: the start, the leader length and the side of the shoulder. */
  const searchCallout = (targets: Target[], lines: string[], voids: Loops, opt: CalloutOpt): { cost: number; cand: Cand; len: number; side: number } | null => {
    const block = blockOf(lines, opt);
    let best: { cost: number; cand: Cand; len: number; side: number } | null = null;
    const near = obstacleIndex(c.obstacles);
    targets.forEach((t, ti) => {
      const own = new Set(t.own.map((sg) => sg.toString()));
      t.cands.forEach((cand, ci) => {
        const sides = opt.term ? [1] : Math.abs(cand.d[0]) > 0.25 ? [cand.d[0] >= 0 ? 1 : -1] : [1, -1];
        for (const len of LENS) {
          for (const side of sides) {
            const p1: V2 = [cand.p0[0] + cand.d[0] * len, cand.p0[1] + cand.d[1] * len];
            const p2: V2 = opt.term ? p1 : [p1[0] + side * SHOULDER, p1[1]];
            const blk = block(cand.p0, p1, side);
            const tbx = blk.stack;
            const all = [tbx, ...blk.extra];
            // Length costs a little, and a long leader more for each millimeter past 30.
            let cost = len * 0.02 + Math.max(0, len - 30) * 0.05 + ti * 0.002 + ci * 0.0005 + (cand.inward ? 0.3 : 0);
            if (all.some((b) => b.x0 < CALL_AREA.x0 || b.x1 > CALL_AREA.x1 || b.y0 < CALL_AREA.y0 || b.y1 > CALL_AREA.y1)) cost += 100;
            if (all.some((q) => BLOCK_BOXES[P.k].some((b) => boxesHit(q, b)))) cost += 100;
            // A symbol on the shoulder keeps clear of the leader.
            if (blk.extra.some((b) => segHitsBox(cand.p0, p1, inflate(b, 0.3)))) cost += 50;
            if (best && cost >= best.cost) continue;
            const hitBoxes = all.map((b) => inflate(b, 0.8));
            const textHits = all.map((b) => inflate(b, 0.5));
            // Only a line within reach of the text, the leader or the shoulder adds to the cost.
            const reach = near.reach;
            const lead = (a: V2, b: V2): Box => ({ x0: Math.min(a[0], b[0]) - reach, y0: Math.min(a[1], b[1]) - reach, x1: Math.max(a[0], b[0]) + reach, y1: Math.max(a[1], b[1]) + reach });
            const span = [...hitBoxes, lead(cand.p0, p1), ...(opt.term ? [] : [lead(p1, p2)])].reduce((m, b) => ({ x0: Math.min(m.x0, b.x0), y0: Math.min(m.y0, b.y0), x1: Math.max(m.x1, b.x1), y1: Math.max(m.y1, b.y1) }));
            for (const o of near.within(span)) {
              if (own.has(o.id)) continue;
              if (hitBoxes.some((b) => segHitsBox(o.seg[0], o.seg[1], b))) cost += o.text;
              if (segsNear(o.seg, [cand.p0, p1], o.clr) || (!opt.term && segsNear(o.seg, [p1, p2], o.clr))) cost += o.leader;
              // A leader lying along a line reads as part of it.
              if (segsAlong([cand.p0, p1], o.seg) || (!opt.term && segsAlong([p1, p2], o.seg))) cost += 4;
              if (best && cost >= best.cost) break;
            }
            if (best && cost >= best.cost) continue;
            for (const o of c.texts) {
              if (textHits.some((b) => boxesHit(b, o.box))) cost += o.title ? 30 : 60;
              // A leader through text makes the text unreadable: worse than crossing a dimension line (LAYER_COST).
              else if (segHitsBox(cand.p0, p1, inflate(o.box, 0.4)) || (!opt.term && segHitsBox(p1, p2, inflate(o.box, 0.4)))) cost += o.title ? 20 : 12;
            }
            // Text inside a hole, slot or pocket is worse than text over the plain part, which is worse than text outside.
            const pts: V2[] = [[(tbx.x0 + tbx.x1) / 2, (tbx.y0 + tbx.y1) / 2], [tbx.x0, tbx.y0], [tbx.x1, tbx.y0], [tbx.x0, tbx.y1], [tbx.x1, tbx.y1]];
            let inside = 0;
            for (const q of pts) {
              const where = voids.where(q);
              if (where === "void") cost += 8;
              else if (where === "pocket") cost += 1;
              else if (where === "part") inside++;
            }
            if (inside) cost += opt.clear ? 3 * inside : 0.8;
            // Over another view, a symbol reads as belonging to that view.
            if (opt.clear && all.some((b) => placed.some((q) => q.pg === P.k && boxesHit(b, inflate(q.pb, -0.5))))) cost += 25;
            // So does a leader that runs across a view.
            if (opt.clear && placed.some((q) => q.pg === P.k && (segHitsBox(cand.p0, p1, inflate(q.pb, -0.5)) || (!opt.term && segHitsBox(p1, p2, inflate(q.pb, -0.5)))))) cost += 25;
            const mid: V2 = [(cand.p0[0] + p1[0]) / 2, (cand.p0[1] + p1[1]) / 2];
            if (voids.where(mid) === "void" || voids.where(p1) === "void") cost += 2;
            if (!best || cost < best.cost) best = { cost, cand, len, side };
          }
        }
      });
    });
    return best;
  };
  /** Draw a callout; false when no place was found for the callout. */
  const callout = (pv: Placed, targets: Target[], lines: string[], key: string, desc: string, voids: Loops, opt: CalloutOpt = {}): boolean => {
    const org = originOf(pv);
    const block = blockOf(lines, opt);
    use(pv.pg);
    c.grp = `view:${pv.name}`;
    // A callout moved by hand keeps its bend where it was put; the leader runs from the nearest target.
    const hand = st.overrides[key]?.at;
    if (hand) {
      const p1: V2 = [org[0] + hand[0], org[1] + hand[1]];
      const cand = targets.map((t) => t.snap(p1)).reduce((m, q) => (Math.hypot(q.p0[0] - p1[0], q.p0[1] - p1[1]) < Math.hypot(m.p0[0] - p1[0], m.p0[1] - p1[1]) ? q : m));
      drawCallout(cand.p0, p1, Math.abs(p1[0] - cand.p0[0]) < 0.5 ? (cand.d[0] >= 0 ? 1 : -1) : p1[0] > cand.p0[0] ? 1 : -1);
      return true;
    }
    const place = (): boolean => {
      use(pv.pg);
      c.grp = `view:${pv.name}`;
      const best = searchCallout(targets, lines, voids, opt);
      if (!best) return false;
      const { cand, len, side } = best;
      drawCallout(cand.p0, [cand.p0[0] + cand.d[0] * len, cand.p0[1] + cand.d[1] * len], side);
      return true;
    };
    if (!place()) return false;
    searched.push({ key, place });
    return true;
    function drawCallout(p0: V2, p1: V2, side: number): void {
      if (!opt.term) {
        const p2: V2 = [p1[0] + side * SHOULDER, p1[1]];
        dline(c, p0, p1, key);
        dline(c, p1, p2, key);
        arrow(c, p0, toward(p1, p0), key);
      }
      for (const p of block(p0, p1, side).prims) c.add(p, p.t !== "tri", key);
      c.dims.push({ key, desc, text: opt.text ?? plainLine(lines[0]), grp: c.grp, drag: "xy", anchor: [p1[0] - org[0], p1[1] - org[1]] });
    }
  };
  const wantHide = (key: string, desc: string, text: string): boolean => {
    if (!st.overrides[key]?.hidden) return false;
    hiddenDims.push({ key, desc, text });
    return true;
  };
  // Bolt circles: the angle between two neighboring holes, as "6X 60°", on an arc outside the circle (and outside a
  // round outline about it), with the radial center lines of the two holes carried out as its extension lines. The
  // diameter comes after the hole callouts, by a leader to the center line circle.
  const polarAt = new Map<Pattern, boolean>();
  const unturned = new Set<Pattern>(); // bolt circles off the axes of the view, until an angle gives the turn
  const bcaTaken: { pg: number; C: V2; Rd: number }[] = [];
  for (const pt of all.patterns) {
    const v = pvOf(pt.view);
    if (!v) continue;
    use(v.pg);
    c.grp = `view:${v.name}`;
    const C: V2 = [v.tu(pt.c[0]), v.tv(pt.c[1])];
    const R = pt.R * v.s;
    const step = 360 / pt.n;
    const key = `bca:${pt.view}:${kn(2 * pt.R)}`;
    const ov = st.overrides[key];
    const label: Label = { main: `${pt.n}X ${ov?.prefix ?? ""}${trimNum(step, st.decimals)}\u00b0${ov?.suffix ?? ""}`, ...(gd ? { box: `${pt.n}X `.length } : {}) };
    const desc = `${pt.view[0].toUpperCase() + pt.view.slice(1)} view: angle between the holes of a bolt circle`;
    if (wantHide(key, desc, label.main)) continue;
    // The two neighboring holes whose middle is nearest the upper right.
    let i0 = 0;
    let off = Infinity;
    pt.angles.forEach((a, i) => {
      const d = Math.abs(((a + step / 2 - 45 + 540) % 360) - 180);
      if (d < off - 1e-6) (off = d), (i0 = i);
    });
    const reach = pt.r * v.s + CM_OVER;
    let rim = R + reach;
    for (const p of v.prims) if (p.t === "circle" && p.layer === "VISIBLE" && Math.hypot(p.c[0] - C[0], p.c[1] - C[1]) < 1e-3 && p.r > R) rim = Math.max(rim, p.r);
    const outlined = rim > R + reach + 1e-6;
    const at = (r: number, a: number): V2 => [C[0] + r * Math.cos((a * Math.PI) / 180), C[1] + r * Math.sin((a * Math.PI) / 180)];
    const { w, h } = labelSize(label);
    const arrowDeg = (r: number) => (((ARROW_L + 1) / r) * 180) / Math.PI;
    interface BcaWay {
      t1: number;
      Rd: number;
      arcs: [number, number][];
      lc: V2;
      cost: number;
      /** The arc crosses the border of the sheet or the title block, or lies on the arc of another bolt circle. */
      bad: boolean;
    }
    const PAGE = inflate(CALL_AREA, 2); // an arc may come closer to the border than text
    /**
     * One way to draw the angle from the hole at angle t1 to the next, at radius Rd: the label in a break of the arc,
     * `turn` off the middle, or (null) in the middle, beyond the arc where there is no room. `strict` also counts the
     * lines of the part under the label and the other views and lines under the arc.
     */
    const bcaWay = (t1: number, Rd: number, turn: number | null, k: number, strict = false): BcaWay | null => {
      const t2 = t1 + step;
      const m = (t1 + t2) / 2;
      const a = turn === null ? null : m + turn;
      const half = (((Math.hypot(w, h) / 2 + TEXT_CLR) / Rd) * 180) / Math.PI;
      let arcs: [number, number][];
      let lc: V2;
      if (a === null) {
        const room = step - 2 * half > 2 * arrowDeg(Rd);
        arcs = room ? [[t1, m - half], [m + half, t2]] : [[t1, t2]];
        lc = at(room ? Rd : Rd + Math.hypot(w, h) / 2 + 1.5, m);
      } else {
        if (a - half < t1 + arrowDeg(Rd) || a + half > t2 - arrowDeg(Rd)) return null;
        arcs = [[t1, a - half], [a + half, t2]];
        lc = at(Rd, a);
      }
      // The cost of the label: farther out, off the middle, over text, off the sheet.
      let cost = Math.abs(Rd - rim) * 0.02 + k * 3 + (a === null ? 0 : 3);
      const box: Box = { x0: lc[0] - w / 2, y0: lc[1] - h / 2, x1: lc[0] + w / 2, y1: lc[1] + h / 2 };
      if (box.x0 < CALL_AREA.x0 || box.x1 > CALL_AREA.x1 || box.y0 < CALL_AREA.y0 || box.y1 > CALL_AREA.y1) cost += 100;
      if (BLOCK_BOXES[P.k].some((q) => boxesHit(box, q))) cost += 100;
      // Only the label counts, not the arc: an arc crosses the lines and ordinate texts of the part as a matter of course,
      // and the label stands where it did unless something is there.
      const exts: Seg[] = [t1, t2].map((t): Seg => [at(R + reach, t), at(Rd + EXT_OVER, t)]);
      const tips = [at(Rd, t1), at(Rd, t2)];
      for (const t of c.texts) {
        if (boxesHit(inflate(box, 0.5), t.box)) cost += 60;
        // The arrows stand off text; an extension line is broken round it (below), at a small cost.
        const tb = inflate(t.box, 0.3);
        if (tips.some((q) => boxesHit(tb, { x0: q[0] - ARROW_L, y0: q[1] - ARROW_L, x1: q[0] + ARROW_L, y1: q[1] + ARROW_L}))) cost += 60;
        if (exts.some((sg) => segHitsBox(sg[0], sg[1], tb))) cost += 3;
      }
      // Text, and dimension and extension lines through the label count; the lines of the part do not.
      const hit = inflate(box, 0.8);
      // Where the arc stands outside a round outline, the lines of the part keep off the label too; inside the part they
      // are all about it, and only the lines of dimensions count.
      for (const o of c.obstacles) if ((o.text >= 14 || strict || (outlined && a === null)) && segHitsBox(o.seg[0], o.seg[1], hit)) cost += o.text;
      const clash = bcaTaken.some((q) => q.pg === P.k && Math.hypot(q.C[0] - C[0], q.C[1] - C[1]) < 1e-3 && Math.abs(q.Rd - Rd) < 4);
      if (clash) cost += 20;
      const ps = Array.from({ length: 25 }, (_, i) => at(Rd, t1 + (step * i) / 24));
      const within = (q: V2, z: Box) => q[0] > z.x0 && q[0] < z.x1 && q[1] > z.y0 && q[1] < z.y1;
      const off = ps.some((q) => !within(q, PAGE) || BLOCK_BOXES[P.k].some((z) => within(q, z)));
      if (off) cost += 100;
      if (strict) {
        if (placed.some((v2) => v2.pg === P.k && v2 !== v && ps.some((q) => within(q, v2.pb)))) cost += 25;
        for (const o of c.obstacles) for (let i = 0; i + 1 < ps.length; i++) if (segsCross(o.seg, [ps[i], ps[i + 1]])) cost += 0.6;
      }
      return { t1, Rd, arcs, lc, cost, bad: off || clash };
    };
    // The first radius clear of the rim, then further out; off the middle of the arc where the middle is taken.
    let way: BcaWay | null = null;
    if (ov?.offset !== undefined) way = bcaWay(pt.angles[i0], rim + 6 + ov.offset, null, 0);
    else {
      for (let k = 0; k < 4; k++) {
        for (const a of [null, step / 4, -step / 4]) {
          const q = bcaWay(pt.angles[i0], rim + 6 + 5 * k, a, k);
          if (q && (!way || q.cost < way.cost)) way = q;
        }
      }
      // No clear place there: any two neighboring holes, on an arc beyond the rim or between the bolt circle and the rim.
      if (way?.bad) {
        const radii = [0, 1, 2, 3].flatMap((k) => [[rim + 6 + 5 * k, k], ...(R + reach + 6 + 5 * k < rim - 3 ? [[R + reach + 6 + 5 * k, k]] : [])]);
        way = null;
        for (const t of pt.angles) {
          for (const [r, k] of radii) {
            for (const a of [null, step / 4, -step / 4]) {
              const q = bcaWay(t, r, a, k, true);
              if (q && t !== pt.angles[i0]) q.cost += 2;
              if (q && (!way || q.cost < way.cost)) way = q;
            }
          }
        }
      }
    }
    const { t1, Rd, arcs, lc } = way!;
    const t2 = t1 + step;
    bcaTaken.push({ pg: P.k, C, Rd });
    const stand = c.texts.map((t) => inflate(t.box, 0.5));
    for (const a of [t1, t2]) for (const [p, q] of segOutside(at(R + reach, a), at(Rd + EXT_OVER, a), stand)) eline(c, p, q, key);
    for (const [a0, a1] of arcs) c.add({ t: "arc", c: C, r: Rd, a0, a1, layer: dimLayer }, true, key);
    const rad = (a: number) => (a * Math.PI) / 180;
    arrow(c, at(Rd, t1), [Math.sin(rad(t1)), -Math.cos(rad(t1))], key);
    arrow(c, at(Rd, t2), [-Math.sin(rad(t2)), Math.cos(rad(t2))], key);
    putLabel(c, label, lc[0], lc[1], key);
    c.dims.push({ key, desc, text: label.main, grp: c.grp });
    polarAt.set(pt, true);
  }

  // Angles of sloped faces, in a view that sees them edge-on. Two mirrored lines that meet make a groove or a ridge;
  // the sides of a groove may also be joined by a round or a floor. Each is given by the angle between its sides
  // ("11X 45.0°"). Any other sloped line is given by its angle from the nearer axis of the view, at one of its ends.
  // Lines at 45° are left to the chamfer callouts. With geometric tolerancing the angles are basic: the profile of all
  // surfaces holds the faces.
  const angleFaces: { axis: Axis; dirs: V3[] }[] = [];
  if (!asm) {
    const EPS = 0.02; // paper mm: ends that meet
    const angleText = (deg: number): string => {
      const v = Math.round(deg * 1e4) / 1e4;
      if (st.tolStyle !== "block") return trimNum(v, 2);
      const d = exactDecimals(v, 2);
      return v.toFixed(Math.max(1, d < 0 ? 2 : d));
    };
    const unit = (a: V2, b: V2): V2 => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    };
    const meet = (p: V2, q: V2) => Math.hypot(p[0] - q[0], p[1] - q[1]) < EPS;
    const deg = (d: V2) => (Math.atan2(d[1], d[0]) * 180) / Math.PI;
    /** One angle to draw: its apex, the directions of its two sides, and how far the line of each side reaches from the apex. */
    interface AngleCand {
      X: V2;
      d1: V2;
      d2: V2;
      reach1: number;
      reach2: number;
      /** Where the extension line along each side starts, when the side's line ends short of the arc. */
      from1: number;
      from2: number;
      /** The smallest radius of the arc: the sides of a groove with a round root start this far from the apex. */
      min?: number;
      /** A line drawn with the angle at any radius, as the radial center line from the middle of a bolt circle to a hole. */
      line?: Seg;
    }
    /**
     * The way to draw an angle at radius Rd: its arcs, extension lines, arrows and label box. The label stands on the
     * bisector (in a break of the arc, or beyond the arc), in a break halfway between the bisector and a side, or past
     * one side, the arc running on to the label. Null when the label does not fit in a break halfway to a side.
     */
    const layoutAngle = (k: AngleCand, Rd: number, label: Label, by: "mid" | "q1" | "q2" | "a1" | "a2" = "mid", far = 0) => {
      let a1 = deg(k.d1);
      let a2 = deg(k.d2);
      let [f1, f2] = [k.from1, k.from2];
      let [r1, r2] = [k.reach1, k.reach2];
      if ((((a2 - a1) % 360) + 360) % 360 > 180) {
        [a1, a2] = [a2, a1];
        [f1, f2] = [f2, f1];
        [r1, r2] = [r2, r1];
      }
      const sweep = (((a2 - a1) % 360) + 360) % 360;
      a2 = a1 + sweep;
      const at = (r: number, a: number): V2 => [k.X[0] + r * Math.cos((a * Math.PI) / 180), k.X[1] + r * Math.sin((a * Math.PI) / 180)];
      const exts: Seg[] = [];
      if (k.line) exts.push(k.line);
      if (Rd > r1) exts.push([at(f1, a1), at(Rd + EXT_OVER, a1)]);
      if (Rd > r2) exts.push([at(f2, a2), at(Rd + EXT_OVER, a2)]);
      const { w, h } = labelSize(label);
      const m = (a1 + a2) / 2;
      const half = (((Math.hypot(w, h) / 2 + TEXT_CLR) / Rd) * 180) / Math.PI;
      const span = (sweep * Math.PI * Rd) / 180;
      const inside = span >= 2 * ARROW_L + 2; // room for the arrows between the sides
      const room = inside && sweep - 2 * half > (((2 * (ARROW_L + 1)) / Rd) * 180) / Math.PI;
      const out = ((ARROW_L + 2.5) / Rd) * (180 / Math.PI); // arcs beyond the sides for arrows outside
      let arcs: [number, number][] = !inside ? [[a1 - out, a2 + out]] : room ? [[a1, m - half], [m + half, a2]] : [[a1, a2]];
      // Beyond the arc, the label clears the arc along the bisector.
      const mr = (m * Math.PI) / 180;
      const edge = Math.min(Math.abs(Math.cos(mr)) > 1e-6 ? w / 2 / Math.abs(Math.cos(mr)) : Infinity, Math.abs(Math.sin(mr)) > 1e-6 ? h / 2 / Math.abs(Math.sin(mr)) : Infinity);
      let lc = at(room ? Rd : Rd + edge + 1.5 + far, m);
      if (by === "q1" || by === "q2") {
        const q = by === "q1" ? (a1 + m) / 2 : (m + a2) / 2;
        const arrow = (((ARROW_L + 1) / Rd) * 180) / Math.PI;
        if (!inside || q - half < a1 + arrow || q + half > a2 - arrow) return null;
        lc = at(Rd, q);
        arcs = [[a1, q - half], [q + half, a2]];
      } else if (by !== "mid") {
        // The arc runs a little past the side (or past the arrow outside it), and the label stands off its end.
        const past = (inside ? 0 : out) + ((1.5 / Rd) * 180) / Math.PI;
        const ae = by === "a2" ? a2 + past : a1 - past;
        const er = (ae * Math.PI) / 180;
        const sg = by === "a2" ? 1 : -1;
        const tx = -Math.sin(er) * sg;
        const ty = Math.cos(er) * sg;
        const off = Math.min(Math.abs(tx) > 1e-6 ? w / 2 / Math.abs(tx) : Infinity, Math.abs(ty) > 1e-6 ? h / 2 / Math.abs(ty) : Infinity) + 1;
        const E = at(Rd, ae);
        lc = [E[0] + tx * off, E[1] + ty * off];
        arcs = by === "a2" ? [[inside ? a1 : a1 - out, ae]] : [[ae, inside ? a2 : a2 + out]];
      }
      const box: Box = { x0: lc[0] - w / 2, y0: lc[1] - h / 2, x1: lc[0] + w / 2, y1: lc[1] + h / 2 };
      return { a1, a2, arcs, exts, lc, box, inside, room, at };
    };
    /** The cost of an angle laid out so: its label over lines, texts, other views or the edge of the sheet, its lines across others. */
    const angleCost = (pv: Placed, L: NonNullable<ReturnType<typeof layoutAngle>>, Rd: number): number => {
      let cost = Rd * 0.02;
      const b = L.box;
      if (b.x0 < CALL_AREA.x0 || b.x1 > CALL_AREA.x1 || b.y0 < CALL_AREA.y0 || b.y1 > CALL_AREA.y1) cost += 100;
      if (BLOCK_BOXES[P.k].some((q) => boxesHit(b, q))) cost += 100;
      const segs: Seg[] = [...L.exts];
      // Its own extension lines stand off the label.
      for (const [p, q] of L.exts) if (segHitsBox(p, q, inflate(b, 1))) cost += 9;
      for (const [a0, a1] of L.arcs) {
        const ps = Array.from({ length: 9 }, (_, i) => L.at(Rd, a0 + ((a1 - a0) * i) / 8));
        for (let i = 0; i + 1 < ps.length; i++) segs.push([ps[i], ps[i + 1]]);
      }
      const hit = inflate(b, 0.8);
      for (const o of c.obstacles) {
        // A label struck by a line of the part is as hard to read as one struck by a dimension line.
        if (segHitsBox(o.seg[0], o.seg[1], hit)) cost += Math.max(o.text, 8);
        for (const s of segs) if (segsCross(o.seg, s)) cost += 0.6;
      }
      for (const t of c.texts) {
        if (boxesHit(inflate(b, 0.5), t.box)) cost += 40;
        // The arcs and extension lines keep off text as well.
        const tb = inflate(t.box, 0.3);
        if (segs.some((sg) => segHitsBox(sg[0], sg[1], tb))) cost += 40;
      }
      if (placed.some((q) => q.pg === P.k && q !== pv && boxesHit(b, inflate(q.pb, -0.5)))) cost += 25;
      if (boxesHit(b, inflate(pv.pb, -0.5))) cost += 3;
      return cost;
    };
    const drawAngle = (L: NonNullable<ReturnType<typeof layoutAngle>>, Rd: number, label: Label, key: string) => {
      for (const [a, b] of L.exts) eline(c, a, b, key);
      for (const [a0, a1] of L.arcs) c.add({ t: "arc", c: L.at(0, 0), r: Rd, a0, a1, layer: dimLayer }, true, key);
      const rad = (a: number) => (a * Math.PI) / 180;
      // Arrows point at the sides: from inside the angle, or from beyond the sides where the angle is too narrow.
      const s = L.inside ? 1 : -1;
      arrow(c, L.at(Rd, L.a1), [s * Math.sin(rad(L.a1)), -s * Math.cos(rad(L.a1))], key);
      arrow(c, L.at(Rd, L.a2), [-s * Math.sin(rad(L.a2)), s * Math.cos(rad(L.a2))], key);
      putLabel(c, label, L.lc[0], L.lc[1], key);
    };
    /** The angle between the sides of a groove or ridge, from its apex. */
    const veeCand = (q: Vee): AngleCand => {
      const len = (p: V2) => Math.hypot(p[0] - q.X[0], p[1] - q.X[1]);
      return { X: q.X, d1: unit(q.X, q.fa), d2: unit(q.X, q.fb), reach1: len(q.fa), reach2: len(q.fb), from1: len(q.fa) + EXT_GAP, from2: len(q.fb) + EXT_GAP, min: Math.max(len(q.na), len(q.nb)) + 1 };
    };
    /** The cheapest way to draw an angle in a view or a detail, off the arcs of angles drawn at radii `taken`; null if none. */
    const bestAngle = (host: Placed, cands: AngleCand[], label: Label, ov: DimOverride | undefined, taken: number[] = [], detail = false) => {
      let best: { L: NonNullable<ReturnType<typeof layoutAngle>>; Rd: number; cost: number } | null = null;
      for (const k of cands.slice(0, 24)) {
        const near = Math.max(k.reach1 < 1e8 ? k.reach1 : 0, k.reach2);
        const lo = Math.max(2, k.min ?? 0);
        // Where the sides start well away from the apex, also between there and their far ends, and just past them.
        const own = k.min && k.min > 4 ? [k.min + 2, (k.min + near) / 2, near + 4] : [];
        const radii = [8, 12, 17, 24, ...(near > 16 ? [near * 0.6, near * 0.85] : []), ...own].map((r) => r + (ov?.offset ?? 0)).filter((r) => r > lo);
        for (const Rd of radii) {
          // The bisector first; off the bisector where it is taken, as by the center line of a groove.
          // Beyond a narrow angle the label may stand further out, clear of a crowded band.
          for (const [by, far] of [["mid", 0], ["mid", 6], ["mid", 12], ["q1", 0], ["q2", 0], ["a1", 0], ["a2", 0]] as const) {
            // A detail has no crowded band of ordinates to clear: its labels stay by their arcs.
            if (far && detail) continue;
            const L = layoutAngle(k, Rd, label, by, far);
            if (!L || (far && L.room)) continue;
            const cost = angleCost(host, L, Rd) + (by === "mid" ? far / 6 : 4) + (taken.some((r) => Math.abs(r - Rd) < 4) ? 20 : 0);
            if (!best || cost < best.cost) best = { L, Rd, cost };
          }
        }
      }
      return best;
    };
    const look = (pv: Placed) => AXMAP[pv.name].look;
    /** A direction of a view in part coordinates, unit length, its sign fixed so a line has one direction. */
    const dir3 = (pv: Placed, d: V2): V3 => {
      const q = toPart(pv.name, d[0], d[1]);
      const l = Math.hypot(...q) || 1;
      const i = q.findIndex((v) => Math.abs(v) > 1e-9);
      const sg = q[i] < 0 ? -1 : 1;
      return [(sg * q[0]) / l, (sg * q[1]) / l, (sg * q[2]) / l];
    };
    const seenOf = (pv: Placed, dirs: V3[]) => dirs.map((d) => `${look(pv)}:${d.map((v) => v.toFixed(5)).join(",")}`);
    const VIEW_TITLE: Record<AnyView, string> = { front: "Front", top: "Top", right: "Right", left: "Left", back: "Back", bottom: "Bottom" };
    const given = new Set<string>(); // angles given, by the axis of the view and what they give
    /** Enough decimals for a small size of a groove: two figures at least, three decimals at most. */
    const fineLabel = (mm: number, key: string): Label => {
      const v = st.units === "inch" ? mm / 25.4 : mm;
      const dp = Math.max(st.decimals, Math.min(3, Math.ceil(-Math.log10(Math.max(v, 1e-6))) + 1));
      return labelOf(mm, { dp, ...st.overrides[key] }, st);
    };
    const grooveSizes = (pv: Placed, det: GrooveDetail, at: NonNullable<GrooveDetail["placed"]>, q: Vee, b: V2, T: (p: V2) => V2, id: string, title: string) => {
      const ks = at.ks;
      // A groove that opens up or down the sheet has its width across the sheet and its depth up it; one that opens
      // sideways, the other way round. A runs along the top face, C out of the groove (sg the way out).
      const vert = Math.abs(b[1]) > Math.abs(b[0]);
      const A = (p: V2) => (vert ? p[0] : p[1]);
      const C = (p: V2) => (vert ? p[1] : p[0]);
      const sg = Math.sign(vert ? b[1] : b[0]) || 1;
      const top = (C(q.fa) + C(q.fb)) / 2;
      // The bottom: the apex where the sides meet, else the lowest point of the round or the floor that joins them.
      let root: V2 = q.X;
      let arc: Extract<Prim, { t: "arc" }> | null = null;
      const o = det.vee;
      if (Math.hypot(o.na[0] - o.nb[0], o.na[1] - o.nb[1]) > EPS) {
        const close = (p: V2, r: V2) => Math.hypot(p[0] - r[0], p[1] - r[1]) < EPS;
        const ends = (p: Extract<Prim, { t: "arc" }>): [V2, V2] => [0, 1].map((k) => {
          const a = ((k ? p.a1 : p.a0) * Math.PI) / 180;
          return [p.c[0] + p.r * Math.cos(a), p.c[1] + p.r * Math.sin(a)] as V2;
        }) as [V2, V2];
        const found = pv.prims.find((p): p is Extract<Prim, { t: "arc" }> => p.t === "arc" && p.layer === "VISIBLE" && ((close(ends(p)[0], o.na) && close(ends(p)[1], o.nb)) || (close(ends(p)[0], o.nb) && close(ends(p)[1], o.na))));
        const m = ks / pv.s;
        if (found) {
          arc = { ...found, c: T(found.c), r: found.r * m };
          root = [arc.c[0] - b[0] * arc.r, arc.c[1] - b[1] * arc.r];
        } else root = [(q.na[0] + q.nb[0]) / 2, (q.na[1] + q.nb[1]) / 2];
      }
      const lo = Math.min(A(q.fa), A(q.fb));
      const hi = Math.max(A(q.fa), A(q.fb));
      // A label stays wholly inside the circle of the detail or wholly outside it: the first of the places offered
      // (paper mm out from `base`, the way `dir` goes along C or A) where it does.
      const cc: V2 = [at.ox, at.oy];
      const R = det.d.r * ks;
      const clearOfCircle = (mid: V2, w: number, h: number) => {
        const ds = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => Math.hypot(mid[0] + (i * w) / 2 - cc[0], mid[1] + (j * h) / 2 - cc[1]));
        return ds.every((d) => d < R - 0.8) || ds.every((d) => d > R + 0.8);
      };
      const pt = (a: number, cr: number): V2 => (vert ? [a, cr] : [cr, a]);
      // The labels read across the sheet (unidirectional).
      const lineFor = (offs: number[], at0: (off: number) => number, mid: (line: number) => V2, label: Label): number => {
        const bw = labelWidth(label) + 1;
        const bh = CAP * TEXT_H + 1;
        for (const off of offs) if (clearOfCircle(mid(at0(off)), bw, bh)) return at0(off);
        // Past the circle.
        let off = offs[0];
        while (off < 4 * R && !clearOfCircle(mid(at0(off)), bw, bh)) off += 1;
        return at0(off);
      };
      const wKey = `gw:${id}`;
      const wDesc = `${title} view: width of a groove at the top, in the detail`;
      const width = (hi - lo) / ks;
      const wl = fineLabel(width, wKey);
      if (!wantHide(wKey, wDesc, labelPlain(wl))) {
        const extra = st.overrides[wKey]?.offset ?? 0;
        const line = lineFor([10, 7, 5].map((k) => k + extra), (off) => top + sg * off, (ln) => pt((lo + hi) / 2, ln), wl);
        dimLine(c, vert ? "h" : "v", lo, hi, line, top, top, wl, wKey);
        c.dims.push({ key: wKey, desc: wDesc, text: labelPlain(wl), grp: c.grp, drag: vert ? "y" : "x", out: sg });
      }
      const dKey = `gd:${id}`;
      const dDesc = `${title} view: depth of a groove, in the detail`;
      const depth = Math.abs(top - C(root)) / ks;
      const dl = fineLabel(depth, dKey);
      if (depth > 1e-9 && !wantHide(dKey, dDesc, labelPlain(dl))) {
        // Beside the groove, past its far end at the top: from the top face down to the bottom.
        const extra = st.overrides[dKey]?.offset ?? 0;
        const [a, e] = C(root) < top ? [C(root), top] : [top, C(root)];
        const line = lineFor([8, 6, 4.5].map((k) => k + extra), (off) => hi + off, (ln) => pt(ln, (a + e) / 2), dl);
        const atRoot = A(root);
        dimLine(c, vert ? "v" : "h", a, e, line, a === C(root) ? atRoot : hi, a === C(root) ? hi : atRoot, dl, dKey);
        c.dims.push({ key: dKey, desc: dDesc, text: labelPlain(dl), grp: c.grp, drag: vert ? "x" : "y", out: 1 });
      }
      if (arc) {
        const rKey = `gr:${id}`;
        const rDesc = `${title} view: radius of the root of a groove, in the detail`;
        const rl = fineLabel(arc.r / ks, rKey);
        if (!wantHide(rKey, rDesc, `R${labelPlain(rl)}`)) callout({ name: pv.name, pg: at.pg, s: ks, tu: (u) => u, tv: (v) => v, pb: at.box, prims: [] }, [arcTarget(arc)], [`R${rl.main}`], rKey, rDesc, loopsOf([]));
      }
    };
    const order: AnyView[] = ["front", "top", "right", "left", "back", "bottom"];
    for (const pv of [...placed].sort((p, q) => order.indexOf(p.name) - order.indexOf(q.name))) {
      use(pv.pg);
      c.grp = `view:${pv.name}`;
      const { vees, rest: others } = veesOf(pv.prims.filter((p) => p.layer === "VISIBLE"), EPS, 0.2);
      if (!vees.length && !others.length) continue;
      const grooves = new Map<string, { k: AngleCand; n: number; cands: AngleCand[]; deg: number; vees: Vee[] }>();
      for (const q of vees) {
        const k = veeCand(q);
        const id = String(Math.round(q.inc * 100) / 100);
        const g = grooves.get(id);
        if (g) {
          g.n++;
          g.cands.push(k);
          g.vees.push(q);
        } else grooves.set(id, { k, n: 1, cands: [k], deg: q.inc, vees: [q] });
      }
      type Ask = { cands: AngleCand[]; n: number; deg: number; key: string; desc: string; dirs: V3[]; id: string; vees?: Vee[] };
      const asks: Ask[] = [];
      for (const [id, g] of grooves) {
        const dirs = [dir3(pv, g.k.d1), dir3(pv, g.k.d2)];
        asks.push({ cands: g.cands, n: g.n, deg: g.deg, key: `ang:${pv.name}:v:${id}`, desc: `${VIEW_TITLE[pv.name]} view: angle between the sides of a groove or ridge`, dirs, id, vees: g.vees });
      }
      // Other sloped lines, one angle for each slope from the nearer axis of the view: mirrored faces share one ("2X 30.0°").
      const rest = new Map<string, SLine[]>();
      for (const l of others) {
        const fromH = Math.min(l.th, 180 - l.th);
        const fromV = Math.abs(l.th - 90);
        if (Math.abs(Math.min(fromH, fromV) - 45) < 0.01) continue;
        const id = `${Math.round(Math.min(fromH, fromV) * 100) / 100}${fromH < fromV ? "h" : "v"}`;
        rest.set(id, [...(rest.get(id) ?? []), l]);
      }
      for (const [id, ls] of rest) {
        const th = ls[0].th;
        const fromH = Math.min(th, 180 - th);
        const fromV = Math.abs(th - 90);
        const cands: AngleCand[] = [];
        for (const l of ls) {
          for (const [P0, P1] of [[l.a, l.b], [l.b, l.a]] as [V2, V2][]) {
            const d1 = unit(P0, P1);
            const axes: V2[] = fromH <= fromV ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]];
            const r = axes.find((q) => q[0] * d1[0] + q[1] * d1[1] > 0)!;
            // The reference runs from the corner; a line of the part already along it carries it that far.
            let along = 0;
            for (const p of pv.prims) {
              if (p.t !== "line" || p.layer !== "VISIBLE") continue;
              for (const [s0, s1] of [[p.a, p.b], [p.b, p.a]] as [V2, V2][]) {
                const u = unit(s0, s1);
                if (meet(s0, P0) && u[0] * r[0] + u[1] * r[1] > 1 - 1e-6) along = Math.max(along, Math.hypot(s1[0] - s0[0], s1[1] - s0[1]));
              }
            }
            const len = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]);
            cands.push({ X: P0, d1, d2: r, reach1: len, reach2: along, from1: len + EXT_GAP, from2: along ? along + EXT_GAP : EXT_GAP });
          }
        }
        const dirs = ls.map((l) => dir3(pv, unit(l.a, l.b)));
        asks.push({ cands, n: ls.length, deg: Math.min(fromH, fromV), key: `ang:${pv.name}:s:${id}`, desc: `${VIEW_TITLE[pv.name]} view: angle of a sloped face`, dirs, id });
      }
      for (const ask of asks) {
        // A face whose angle another view along the same axis already gives is not given again.
        if (seenOf(pv, ask.dirs).every((s) => given.has(s))) continue;
        const ov = st.overrides[ask.key];
        // The angles of a set of grooves with a detail view stand in the detail, whose label gives their number.
        const det = grooveDetails.get(ask.key);
        const at = det?.placed;
        let host: Placed = pv;
        let vs = ask.vees ?? [];
        let cands = ask.cands;
        let toDetail: ((p: V2) => V2) | null = null;
        if (det && at) {
          const m = at.ks / pv.s;
          const cx = pv.tu(det.d.c[0]);
          const cy = pv.tv(det.d.c[1]);
          const T = (p: V2): V2 => [at.ox + (p[0] - cx) * m, at.oy + (p[1] - cy) * m];
          toDetail = T;
          host = { name: pv.name, pg: at.pg, s: at.ks, tu: (u) => at.ox + (u - det.d.c[0]) * at.ks, tv: (v) => at.oy + (v - det.d.c[1]) * at.ks, pb: at.box, prims: [] };
          const q = det.vee;
          vs = [{ ...q, X: T(q.X), na: T(q.na), fa: T(q.fa), nb: T(q.nb), fb: T(q.fb) }];
          cands = vs.map(veeCand);
          use(at.pg);
          c.grp = det.key;
        }
        const count = ask.n > 1 && !at ? `${ask.n}X ` : "";
        const label: Label = { main: `${count}${ov?.prefix ?? ""}${angleText(ask.deg)}°${ov?.suffix ?? ""}`, ...(gd ? { box: count.length } : {}) };
        angleFaces.push({ axis: look(pv), dirs: ask.dirs });
        // A groove square to an edge of the view also takes half its angle, from its center line ("22.5°").
        const bis = vs.map((q) => {
          const a = unit(q.X, q.fa);
          const b = unit(q.X, q.fb);
          return unit([0, 0], [a[0] + b[0], a[1] + b[1]]);
        });
        const halved = vs.length > 0 && vs.every((q) => q.groove) && bis.every((d) => Math.min(Math.abs(d[0]), Math.abs(d[1])) < 1e-4);
        const hkey = `ang:${pv.name}:h:${ask.id}`;
        // A detail draws the center line of its groove first, from beyond the apex to past the arcs; the angles keep off it.
        if (at && halved) {
          const X = vs[0].X;
          const b = bis[0];
          const top = Math.max(24, Math.hypot(vs[0].fa[0] - X[0], vs[0].fa[1] - X[1]) + 4) + Math.max(0, ov?.offset ?? 0, st.overrides[hkey]?.offset ?? 0) + EXT_OVER;
          for (const [p0, p1] of chainSegs([X[0] - 3 * b[0], X[1] - 3 * b[1]], [X[0] + top * b[0], X[1] + top * b[1]])) c.add({ t: "line", a: p0, b: p1, layer: "CENTER" }, true, hkey, [14, 0.3, 0]);
        }
        // The detail of a groove square to an edge also gives the width of the groove at the top, its depth to the
        // apex (or to the bottom of a round or a floor between the sides), and the radius of a round root. These are
        // drawn before the angles, which keep clear of them.
        if (at && det && toDetail && halved && vs[0].groove) grooveSizes(pv, det, at, vs[0], bis[0], toDetail, `${pv.name}:${ask.id}`, VIEW_TITLE[pv.name]);
        const taken: number[] = [];
        if (!wantHide(ask.key, ask.desc, label.main)) {
          const best = bestAngle(host, cands, label, ov, [], !!at);
          if (best) {
            drawAngle(best.L, best.Rd, label, ask.key);
            c.dims.push({ key: ask.key, desc: ask.desc, text: label.main, grp: c.grp });
            (cover.angles ??= []).push({ axis: look(pv), dirs: ask.dirs, key: ask.key });
            for (const s of seenOf(pv, ask.dirs)) given.add(s);
            taken.push(best.Rd);
          }
        }
        if (halved) {
          const hov = st.overrides[hkey];
          const hlabel: Label = { main: `${count}${hov?.prefix ?? ""}${angleText(ask.deg / 2)}°${hov?.suffix ?? ""}`, ...(gd ? { box: count.length } : {}) };
          const hdesc = `${VIEW_TITLE[pv.name]} view: half the angle of a groove, from the center line`;
          if (!wantHide(hkey, hdesc, hlabel.main)) {
            // In a view the center line is an extension line from the apex; a detail draws the center line itself.
            const hc: AngleCand[] = vs.flatMap((q, i) =>
              [[q.na, q.fa], [q.nb, q.fb]].map(([n, f]) => {
                const len = Math.hypot(f[0] - q.X[0], f[1] - q.X[1]);
                return { X: q.X, d1: bis[i], d2: unit(q.X, f), reach1: at ? 1e9 : 0, reach2: len, from1: at ? 1e9 : EXT_GAP, from2: len + EXT_GAP, min: Math.hypot(n[0] - q.X[0], n[1] - q.X[1]) + 1 };
              }),
            );
            const best = bestAngle(host, hc, hlabel, hov, taken, !!at);
            if (best) {
              drawAngle(best.L, best.Rd, hlabel, hkey);
              c.dims.push({ key: hkey, desc: hdesc, text: hlabel.main, grp: c.grp });
            }
          }
        }
        if (at) {
          use(pv.pg);
          c.grp = `view:${pv.name}`;
        }
      }
    }

    // The turn of a bolt circle: the spacing does not place the holes about the center unless a hole lies on an axis of
    // the view. The angle from the nearest axis to a hole then places the circle. Round parts with nothing but the bolt
    // circle and circles about its center need no angle, as no direction differs from another.
    for (const pt of all.patterns) {
      const pv = pvOf(pt.view);
      if (!pv) continue;
      const C: V2 = [pv.tu(pt.c[0]), pv.tv(pt.c[1])];
      const off = (a: number) => a - 90 * Math.round(a / 90);
      const least = Math.min(...pt.angles.map((a) => Math.abs(off(a))));
      if (least < 0.01) continue;
      const about = (q: V2) => [C, ...pt.centers.map((p): V2 => [pv.tu(p[0]), pv.tv(p[1])])].some((p) => meet(p, q));
      if (pv.prims.every((p) => (p.layer !== "VISIBLE" && p.layer !== "HIDDEN") || ((p.t === "circle" || p.t === "arc") && about(p.c)))) continue;
      unturned.add(pt);
      use(pv.pg);
      c.grp = `view:${pv.name}`;
      const key = `bct:${pt.view}:${kn(2 * pt.R)}`;
      const ov = st.overrides[key];
      const desc = `${VIEW_TITLE[pt.view]} view: angle of a bolt circle from the axis of the view`;
      const label: Label = { main: `${ov?.prefix ?? ""}${trimNum(least, Math.max(2, st.decimals))}\u00b0${ov?.suffix ?? ""}`, ...(gd ? { box: 0 } : {}) };
      if (wantHide(key, desc, label.main)) continue;
      const dir = (a: number): V2 => [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)];
      // The radial center line runs from the center to the hole and past it; the axis is an extension line from the center.
      const reach = (pt.R + pt.r) * pv.s + CM_OVER;
      const mark = (pt.R - pt.r) * pv.s - CM_OVER;
      const along = (r: number, a: number): V2 => [C[0] + r * dir(a)[0], C[1] + r * dir(a)[1]];
      const cands = pt.angles
        .filter((a) => Math.abs(off(a)) < least + 1e-3)
        .map((a): AngleCand => ({ X: C, d1: dir(a - off(a)), d2: dir(a), reach1: 0, reach2: reach, from1: EXT_GAP, from2: reach + EXT_GAP, min: 4.5, ...(mark > EXT_GAP ? { line: [along(EXT_GAP, a), along(mark, a)] as Seg } : {}) }));
      const best = bestAngle(pv, cands, label, ov);
      if (!best) continue;
      drawAngle(best.L, best.Rd, label, key);
      c.dims.push({ key, desc, text: label.main, grp: c.grp });
      unturned.delete(pt);
    }
  }

  /** The full circles of a view, each with its center in part coordinates and its radius on the part. */
  const circlesOf = (pv: Placed) => {
    const f = frames.find((q) => q.name === pv.name)!;
    return pv.prims
      .filter((p): p is Extract<Prim, { t: "circle" }> => isFull(p) && p.layer === "VISIBLE")
      .map((q) => ({ q, c: toPart(pv.name, (q.c[0] - f.x) / f.s + f.u0, (q.c[1] - f.y) / f.s + f.v0), r: q.r / f.s }));
  };
  const near3 = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4 * Math.max(1, Math.hypot(...a));

  // Datum feature symbols on flat faces, in a view that shows the face edge-on, under the frame of the face's form or
  // orientation where the frame finds a clear place, else by itself. A round datum hangs from the callout of its diameter.
  if (gd) {
    for (const d of gd.datums) {
      if (d.at === undefined) continue;
      const hosts: { pv: Placed; segs: Seg[]; out: V2; voids: Loops }[] = [];
      for (const pv of placed) {
        const m = AXMAP[pv.name];
        for (const dir of ["u", "v"] as const) {
          if (m[dir][0] !== d.axis) continue;
          const sg = m[dir][1];
          const at = dir === "u" ? pv.tu(sg * d.at) : pv.tv(sg * d.at);
          const k = dir === "u" ? 0 : 1;
          // The visible lines on the edge, joined where they meet (a round edge seen edge-on comes as a polyline).
          const spans = pv.prims
            .filter((p) => p.layer === "VISIBLE")
            .flatMap((p) => segsOf(p))
            .filter(([a, b]) => Math.abs(a[k] - at) < 0.05 && Math.abs(b[k] - at) < 0.05)
            .map(([a, b]) => [Math.min(a[1 - k], b[1 - k]), Math.max(a[1 - k], b[1 - k])] as [number, number])
            .sort((p, q) => p[0] - q[0]);
          const joined: [number, number][] = [];
          for (const q of spans) {
            const last = joined[joined.length - 1];
            if (last && q[0] <= last[1] + 0.1) last[1] = Math.max(last[1], q[1]);
            else joined.push([...q]);
          }
          const pt = (w: number): V2 => (k === 0 ? [at, w] : [w, at]);
          const segs: Seg[] = joined
            .filter(([a, b]) => b - a >= 4)
            .sort((p, q) => q[1] - q[0] - (p[1] - p[0]))
            .slice(0, 3)
            .map(([a, b]): Seg => [pt(a), pt(b)]);
          if (segs.length) hosts.push({ pv, segs, out: dir === "u" ? [sg > 0 ? -1 : 1, 0] : [0, sg > 0 ? -1 : 1], voids: loopsOf(pv.prims.filter((p) => p.layer === "VISIBLE")) });
        }
      }
      if (!hosts.length) continue;
      const key = `datum:${d.letter}`;
      const desc = `Datum ${d.letter}`;
      const framed = datumLines(d, gd, st);
      const ways = [framed, ...(framed.length > 1 ? [[DATUM + d.letter]] : [])];
      // Listed by the frame, or by the letter when the symbol stands by itself.
      const textOf = (lines: string[]) => (lines.length > 1 ? plainLine(lines[0]) : d.letter);
      if (wantHide(key, desc, textOf(framed))) continue;
      const optOf = (lines: string[]): CalloutOpt => ({ ...(lines.length === 1 ? { term: "datum" as const } : {}), text: textOf(lines), clear: true });
      const targetsOf = (h: (typeof hosts)[number], lines: string[]) => h.segs.map(([a, b]) => faceTarget(a, b, h.out, lines.length === 1));
      // The frame where the frame finds a clear place in some view; the symbol by itself where none is clear.
      let pick: { h: (typeof hosts)[number]; lines: string[] } | null = null;
      for (const lines of ways) {
        let best = Infinity;
        for (const h of hosts) {
          use(h.pv.pg);
          const r = searchCallout(targetsOf(h, lines), lines, h.voids, optOf(lines));
          const cost = r ? r.cost + (isMain(h.pv.name) ? 0 : 0.5) : Infinity;
          if (cost < best) (best = cost), (pick = { h, lines });
        }
        if (best < 20) break;
      }
      if (!pick) continue;
      // Moved by hand: in the view whose face the bend lies nearest.
      const hand = st.overrides[key]?.at;
      if (hand) {
        let near = Infinity;
        for (const h of hosts) {
          const o = originOf(h.pv);
          const q: V2 = [o[0] + hand[0], o[1] + hand[1]];
          for (const t of targetsOf(h, pick.lines)) {
            const p0 = t.snap(q).p0;
            const dist = Math.hypot(q[0] - p0[0], q[1] - p0[1]);
            if (dist < near) (near = dist), (pick = { h, lines: pick.lines });
          }
        }
      }
      const { h, lines } = pick;
      callout(h.pv, targetsOf(h, lines), lines, key, desc, h.voids, optOf(lines));
    }
  }
  /** A hole of the part, seen along `look` in a view: its circle (center and radius in part coordinates). */
  const isHole = (e: { c: V3; r: number }, look: Axis): boolean => !!views.inv?.rounds.some((q) => q.kind === "hole" && q.axis === look && Math.abs(q.r - e.r) < 1e-4 * Math.max(1, q.r) && near3(q.c, e.c));
  /**
   * Whether basic dimensions locate a circle of a view from the datums: positions from datum faces along both axes of
   * the view, or a round datum the circle is centered on or about whose center it lies on a bolt circle.
   */
  const locatable = (v: Placed, e: { c: V3 }): boolean => {
    if (!gd) return false;
    const m = AXMAP[v.name];
    const rd = gd.datums.find((d) => d.round && d.axis === m.look);
    if (rd) return near3(e.c, rd.round!.c) || all.patterns.some((p) => p.view === v.name && near3(toPart(v.name, p.c[0], p.c[1]), rd.round!.c) && p.centers.some((q) => near3(toPart(v.name, q[0], q[1]), e.c)));
    const flat = (dir: "u" | "v") => m[dir][1] === 1 && gd.datums.some((d) => d.at !== undefined && d.axis === m[dir][0]);
    return flat("u") && flat("v");
  };
  /** The holes listed in the hole table (drawnotes.ts), with their circles on the sheet. */
  const tabled: { v: Placed; qc: V2; qr: number; u: number; w: number; size: string; depth: string; dia: number; tag?: string }[] = [];
  for (const v of asm ? [] : placed) {
    use(v.pg);
    c.grp = `view:${v.name}`;
    // The left, back and bottom views call out only the circles their main view does not show.
    const pair = PAIR[v.name] ? pvOf(PAIR[v.name]!) : undefined;
    const paired = pair ? circlesOf(pair) : [];
    const found = circlesOf(v).filter((e) => !paired.some((g) => Math.abs(g.r - e.r) < 1e-4 && near3(g.c, e.c)));
    const inView = circlesOf(v);
    const keyOf = (e: { q: { r: number } }) => fmtDim((2 * e.q.r) / v.s);
    // The diameters of the circles concentric with a circle of the view, itself included.
    const ringsAt = (e: { c: V3 }) => new Set(inView.filter((g) => near3(g.c, e.c)).map(keyOf));
    // A counterbore or countersink circle round the bore of a hole feature gets no callout of its own.
    const isAux = (e: (typeof found)[number]) => {
      const k = keyOf(e);
      const rings = ringsAt(e);
      return holeNotes.some((n) => n.aux.some((a) => noteKey(a) === k) && rings.has(noteKey(n.dia)));
    };
    // The hole of the solid that a circle shows. Of two blind holes on one axis, the one drilled from the side in view.
    const high = v.name === "top" || v.name === "right" || v.name === "back" ? 1 : -1;
    const boreOf = (e: (typeof found)[number]): RoundFeature | undefined =>
      bored
        .filter((q) => q.axis === AXMAP[v.name].look && Math.abs(q.r - e.r) < 1e-4 * Math.max(1, q.r) && near3(q.c, e.c))
        .sort((p, q) => high * ((q.from ?? 0) - (p.from ?? 0)))[0];
    const groups = new Map<string, { k: string; note?: HoleNote; end: string; cs: (typeof found)[number]["q"][] }>();
    for (const e of found) {
      if (isAux(e)) continue;
      const k = keyOf(e);
      const q = boreOf(e);
      const i = noteAt(holeNotes, noteKey, k, AXMAP[v.name].look, q, bored, ringsAt(e));
      const end = (i < 0 && q && plainEnd.get(q)) || "";
      const g = groups.get(`${k}|${i}|${end}`) ?? { k, note: holeNotes[i], end, cs: [] };
      g.cs.push(e.q);
      groups.set(`${k}|${i}|${end}`, g);
    }
    // The first group of a diameter keeps the plain key, so the settings saved with older drawings still apply.
    const seenKeys = new Map<string, number>();
    for (const { k, note, end, cs } of groups.values()) {
      const nth = (seenKeys.get(k) ?? 0) + 1;
      seenKeys.set(k, nth);
      const count = cs.length > 1 ? `${cs.length}X ` : "";
      const key = nth === 1 ? `dia:${v.name}:${k}` : `dia:${v.name}:${k}:${nth}`;
      // A thread named on the callout, or the thread of a tapped hole: the callout names it, and a thin arc of about
      // three quarters of a circle marks the other diameter of the thread (the major one round a hole drilled to the
      // minor, the minor one inside a shaft turned to the major). The open quarter faces up and to the right.
      const named = st.overrides[key]?.thread?.trim().toUpperCase();
      const threadName = named || note?.thread;
      const spec = threadName ? threadSpec(threadName) : null;
      if (spec && !st.overrides[key]?.hidden) {
        for (const q of cs) {
          const d = (2 * q.r) / v.s;
          const other = d < spec.major - 1e-6 ? spec.major : spec.minor;
          if (Math.abs(other - d) > 1e-6) c.add({ t: "arc", c: q.c, r: (other / 2) * v.s, a0: 100, a1: 350, layer: dimLayer }, false);
        }
      }
      const base = named ? [`${count}${named}`] : note ? note.lines.map((t, i) => (i === 0 ? count + t : t)) : [`${count}Ø${k}${end && ` ${end}`}`];
      const desc = `${v.name[0].toUpperCase() + v.name.slice(1)} view: diameter ${k}`;
      // A hole listed in the table gets a tag in the view and no callout.
      if (tabView === v.name && views.inv) {
        const look = AXMAP[v.name].look;
        const mine = found.filter((e) => cs.includes(e.q));
        if (mine.length && mine.every((e) => isHole(e, look))) {
          // The depth column says THRU for a through hole, so the size does not.
          const throughAll = mine.every((e) => views.inv!.rounds.find((q) => q.kind === "hole" && q.axis === look && Math.abs(q.r - e.r) < 1e-4 * Math.max(1, q.r) && near3(q.c, e.c))?.through);
          const size = calloutLines(named ? [named] : note ? note.lines : [`Ø${k}`], st.overrides[key], st).map(plainLine).map((t) => (throughAll ? t.replace(/\s+THRU$/, "") : t)).join(" ");
          for (const e of mine) {
            const rf = views.inv.rounds.find((q) => q.kind === "hole" && q.axis === look && Math.abs(q.r - e.r) < 1e-4 * Math.max(1, q.r) && near3(q.c, e.c));
            const end = rf?.ends?.[0];
            const depth = rf?.through ? "THRU" : end === undefined ? "" : coordText(Math.abs(end - (rf?.from ?? views.inv.hi[look])), st.units, st.decimals);
            tabled.push({ v, qc: e.q.c, qr: e.q.r, u: (e.q.c[0] - v.tu(0)) / v.s, w: (e.q.c[1] - v.tv(0)) / v.s, size, depth, dia: 2 * e.r });
            // The table gives the size, the depth and the position of the hole from the low end of each axis across it.
            cover.circles.push({ axis: look, c: e.c, r: e.r, key: "holetable", note: true });
            for (const ax of [0, 1, 2] as Axis[]) if (ax !== look) cover.lin.push({ axis: ax, a: views.inv.lo[ax], b: e.c[ax], key: "holetable" });
          }
          continue;
        }
      }
      if (wantHide(key, desc, calloutLines(base, undefined, st)[0])) continue;
      let lines = calloutLines(base, st.overrides[key], st);
      // Geometric tolerancing: the outline of a turned part is a datum; a hole located from the datums takes a position frame.
      if (gd) {
        const look = AXMAP[v.name].look;
        const mine = found.filter((e) => cs.includes(e.q));
        const rd = gd.datums.find((d) => d.round && d.axis === look && mine.some((e) => Math.abs(e.r - d.round!.r) < 1e-4 * Math.max(1, e.r) && near3(e.c, d.round!.c)));
        if (rd) lines = [...lines, ...datumLines(rd, gd, st)];
        else if (mine.length && mine.every((e) => isHole(e, look) && locatable(v, e))) lines = [...lines, positionLine(gd, st)];
      }
      if (!callout(v, cs.map(circleTarget), lines, key, desc, loopsOf(v.prims.filter((p) => p.layer === "VISIBLE")))) continue;
      for (const e of found) {
        if (!cs.includes(e.q)) continue;
        const look = AXMAP[v.name].look;
        cover.circles.push({ axis: look, c: e.c, r: e.r, key, note: !!named || !!note || (!!end && boreOf(e)?.ends?.length === 1 && !boreOf(e)?.through) });
        // A diameter also places the circle's sides about its center.
        for (const ax of [0, 1, 2] as Axis[]) if (ax !== look) cover.lin.push({ axis: ax, a: e.c[ax] - e.r, b: e.c[ax], key }, { axis: ax, a: e.c[ax], b: e.c[ax] + e.r, key });
      }
    }
    // The tags of the table: A, B, ... for the sizes from the largest, and 1, 2, ... for the holes of a size, in reading order.
    if (tabView === v.name && tabled.length) {
      const sizes = [...new Map(tabled.map((q) => [q.size, q.dia] as const))].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).map(([t]) => t);
      // A letter of a size skips the letters of the detail and section views on the sheet (DETAIL B, not tag B1).
      const tagLetters = [..."ABCDEFGHJKLMNPRSTUVWXYZ"].filter((l) => !usedLetters.has(l));
      for (const [i, size] of sizes.entries()) {
        tabled
          .filter((q) => q.size === size)
          .sort((p, q) => q.w - p.w || p.u - q.u)
          .forEach((q, j) => (q.tag = `${tagLetters[i] ?? sizeTag(i)}${j + 1}`));
      }
      // Each tag stands beside its hole, at the upper right unless lines or other labels are there, in the detail view
      // of its group if the holes crowd.
      // rim is the circle of a detail view: a tag there stays wholly inside it, clear of the circle.
      const tagAt = (o: V2, rr: number, tag: string, rim?: { c: V2; r: number }): void => {
        const w = textWidth(tag, TEXT_H);
        const ht = 1.1 * TEXT_H; // the box of textBox: 0.25 h below the baseline to 0.85 h above
        let best: { p: V2; lead: Seg | null; cost: number } | null = null;
        // Beside the hole first; where every side is on lines, farther out on a short leader.
        for (const gap of [0.8, 3, 6, 10]) {
          for (const deg of [45, 135, -45, -135, 0, 180, 90, -90]) {
            const u: V2 = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
            const half = Math.min(Math.abs(u[0]) > 1e-6 ? w / 2 / Math.abs(u[0]) : Infinity, Math.abs(u[1]) > 1e-6 ? ht / 2 / Math.abs(u[1]) : Infinity);
            const m: V2 = [o[0] + u[0] * (rr + gap + half), o[1] + u[1] * (rr + gap + half)];
            const b: Box = { x0: m[0] - w / 2, y0: m[1] - ht / 2, x1: m[0] + w / 2, y1: m[1] + ht / 2 };
            const lead: Seg | null = gap > 1 ? [[o[0] + u[0] * (rr + 0.3), o[1] + u[1] * (rr + 0.3)], [o[0] + u[0] * (rr + gap + 0.2), o[1] + u[1] * (rr + gap + 0.2)]] : null;
            const hit = inflate(b, 0.3);
            let cost = gap > 1 ? 1 + gap / 4 : 0;
            for (const ob of c.obstacles) {
              if (segHitsBox(ob.seg[0], ob.seg[1], hit)) cost += Math.max(1, ob.text);
              if (lead && segsCross(ob.seg, lead)) cost += 2;
            }
            for (const tx of c.texts) if (boxesHit(hit, tx.box)) cost += 40;
            if (rim) {
              const far = Math.max(...[[hit.x0, hit.y0], [hit.x1, hit.y0], [hit.x0, hit.y1], [hit.x1, hit.y1]].map(([x, y]) => Math.hypot(x - rim.c[0], y - rim.c[1])));
              if (far > rim.r - 0.5) cost += 20;
            }
            if (!best || cost < best.cost - 1e-9) best = { p: [b.x0, b.y0 + 0.25 * TEXT_H], lead, cost };
          }
          if (best && best.cost <= (gap > 1 ? 1 + gap / 4 : 0)) break;
        }
        if (best!.lead) c.add({ t: "line", a: best!.lead[0], b: best!.lead[1], layer: dimLayer }, false);
        c.add({ t: "text", p: best!.p, h: TEXT_H, s: tag, align: "l", layer: dimLayer });
      };
      for (const q of tabled) {
        const t = tagDetails.find((x) => x.placed && Math.hypot(q.u - x.d.c[0], q.w - x.d.c[1]) < x.d.r);
        if (t?.placed) {
          const at = t.placed;
          const was = P;
          use(at.pg);
          const o: V2 = [at.ox + (q.u - t.d.c[0]) * at.ks, at.oy + (q.w - t.d.c[1]) * at.ks];
          tagAt(o, q.qr * (at.ks / v.s), q.tag!, { c: [at.ox, at.oy], r: t.d.r * at.ks });
          use(was.k);
          continue;
        }
        tagAt(q.qc, q.qr, q.tag!);
      }
    }
  }
  for (const pt of all.patterns) {
    const v = pvOf(pt.view);
    if (!v) continue;
    const key = `bc:${pt.view}:${kn(2 * pt.R)}`;
    // The bolt circle is given as a diameter, or as a radius where its override asks.
    const asRadius = !!st.overrides[key]?.radius;
    const base = [asRadius ? `R${fmtDim(pt.R)}` : `\u00d8${fmtDim(2 * pt.R)}`];
    const desc = `${pt.view[0].toUpperCase() + pt.view.slice(1)} view: bolt circle ${asRadius ? "radius" : "diameter"}`;
    if (wantHide(key, desc, calloutLines(base, undefined, st)[0])) continue;
    const circ: CircleP = { t: "circle", c: [v.tu(pt.c[0]), v.tv(pt.c[1])], r: pt.R * v.s, layer: "CENTER" };
    // The diameter of a bolt circle is basic, unless it has a tolerance of its own.
    const bov = st.overrides[key];
    const bl = calloutLines(base, bov, st);
    if (gd && !bov?.tol && !bov?.fit) bl[0] = BASIC + bl[0];
    if (!callout(v, [circleTarget(circ)], bl, key, desc, loopsOf(v.prims.filter((p) => p.layer === "VISIBLE")))) continue;
    if (polarAt.get(pt)) (cover.polar ??= []).push({ axis: AXMAP[pt.view].look, c: toPart(pt.view, pt.c[0], pt.c[1]), R: pt.R, key, ...(unturned.has(pt) ? { turned: true } : {}) });
  }
  for (const [k, e] of all.radii) {
    const v = pvOf(e.view);
    if (!v) continue;
    const arcs = v.prims.filter((p): p is Extract<Prim, { t: "arc" }> => p.t === "arc" && p.layer === (e.hidden ? "HIDDEN" : "VISIBLE") && kn(p.r / v.s) === k);
    if (!arcs.length) continue;
    // The ends of slots and pads are full radii: "R" alone, the width giving the size (ASME Y14.5).
    const base = [`${e.count > 1 ? `${e.count}X ` : ""}R${e.full ? "" : k}`];
    const key = `rad:${k}`;
    const desc = `Radius R${k}`;
    if (wantHide(key, desc, calloutLines(base, undefined, st)[0])) continue;
    if (callout(v, arcs.map(arcTarget), calloutLines(base, st.overrides[key], st), key, desc, loopsOf(v.prims.filter((p) => p.layer === "VISIBLE")))) cover.radii.push({ r: e.r, key });
  }

  // Chamfers: one callout per distinct size, aimed at a 45 degree line of that leg length in the view that shows most of them.
  // Chamfers of the part's chamfer features, and those found on the solid with no feature behind them.
  const chamferList: ChamferNote[] = [...(meta.chamfers ?? [])];
  // 45 degree faces that an angle gives, shown or hidden, such as the sides of a 90 degree groove, are no chamfers.
  const angled = (sl: Slope) => angleFaces.some((q) => q.axis === sl.axis && q.dirs.some((d) => Math.abs(d[0] * sl.t[0] + d[1] * sl.t[1] + d[2] * sl.t[2]) > 1 - 1e-6));
  for (const leg of views.inv?.chamfers ?? []) {
    if (!Number.isFinite(leg)) continue;
    const faces = (views.inv?.slopes ?? []).filter((sl) => sl.leg !== undefined && Math.abs(sl.leg - leg) < 1e-6 * Math.max(1, leg));
    if (faces.length && faces.every(angled)) continue;
    const have = chamferList.find((q) => Math.abs(q.distance - leg) < 1e-3 * Math.max(1, leg));
    if (!have) chamferList.push({ distance: Math.round(leg * 1e4) / 1e4, count: 1, found: true } as ChamferNote & { found: boolean });
    else if ((have as { found?: boolean }).found) have.count++;
  }
  for (const ch of chamferList) {
    const k = kn(ch.distance);
    const key = `chamfer:${k}`;
    const desc = `Chamfer ${k} X 45\u00b0`;
    let found: { v: Placed; lines: Seg[] } | null = null;
    for (const v of placed) {
      const want = ch.distance * v.s * Math.SQRT2;
      const lines: Seg[] = [];
      for (const p of v.prims) {
        if (p.t !== "line" || p.layer !== "VISIBLE") continue;
        const dx = Math.abs(p.a[0] - p.b[0]);
        const dy = Math.abs(p.a[1] - p.b[1]);
        if (Math.abs(dx - dy) > 0.02 * Math.max(dx, dy) + 0.01 || Math.abs(Math.hypot(dx, dy) - want) > 0.03 * want + 0.05) continue;
        lines.push([p.a, p.b]);
      }
      if (lines.length && (!found || lines.length > found.lines.length)) found = { v, lines };
    }
    if (!found) continue;
    const base = chamferLines(ch.distance, ch.count, undefined, st);
    if (wantHide(key, desc, base[0])) continue;
    if (callout(found.v, found.lines.map(([a, b]) => lineTarget(a, b)), chamferLines(ch.distance, ch.count, st.overrides[key], st), key, desc, loopsOf(found.v.prims.filter((p) => p.layer === "VISIBLE")))) cover.chamfers.push({ d: ch.distance, key });
  }

  // Text: a note by a leader to the letters, in the view that looks most squarely at the letters. Engraved text gives
  // the depth of the letters; raised text gives the height the letters stand.
  texts.forEach((t, k) => {
    let best: { v: Placed; lines: Prim[]; facing: number } | null = null;
    for (const v of placed) {
      const lines = (v.marks ?? []).filter((p) => p.mark === k && p.layer === "VISIBLE");
      const facing = Math.abs(t.n[AXMAP[v.name].look]);
      if (lines.length && (!best || facing > best.facing + 1e-6 || (Math.abs(facing - best.facing) <= 1e-6 && lines.length > best.lines.length))) best = { v, lines, facing };
    }
    if (!best) return;
    const key = `text:${t.id}`;
    const desc = `Text ${t.op === "cut" ? "engraved" : "raised"}: "${t.text}"`;
    const base = textLines(t, undefined, st);
    if (wantHide(key, desc, base.join(" "))) return;
    const targets = best.lines.flatMap((p): Target[] => (p.t === "arc" ? [arcTarget(p)] : p.t === "circle" ? [circleTarget(p)] : primSegments(p).map(([a, b]) => lineTarget(a, b))));
    callout(best.v, targets, textLines(t, st.overrides[key], st), key, desc, loopsOf(best.v.prims.filter((p) => p.layer === "VISIBLE")));
  });

  // A callout placed early can take the place a later one needed: each searches again, with all the others in place.
  const unplace = (key: string) => {
    const keep = <T,>(arr: T[], has: (q: T) => boolean) => {
      let j = 0;
      for (const q of arr) if (!has(q)) arr[j++] = q;
      arr.length = j;
    };
    for (const { c } of pages) {
      keep(c.out, (p) => (p as { key?: string }).key === key);
      keep(c.obstacles, (o) => o.key === key);
      keep(c.texts, (t) => t.key === key);
      keep(c.dims, (d) => d.key === key);
    }
  };
  for (let pass = 0; pass < 2; pass++) {
    for (const q of searched) {
      unplace(q.key);
      q.place();
    }
  }

  // Each cross-reference in the free space nearest one of the letters it belongs to: clear of the lines and texts,
  // which may leave it inside the outline of a view, and of the hatching, the shaded picture and the details.
  for (const r of crossRefs) {
    use(r.k);
    c.grp = r.grp;
    const space = new FreeSpace(sheet.w, sheet.h);
    for (const o of P.c.obstacles) space.segment(o.seg[0], o.seg[1]);
    for (const t of P.c.texts) space.box(t.box.x0 - 1, t.box.y0 - 1, t.box.x1 + 1, t.box.y1 + 1);
    for (const b of P.blockBoxes) space.box(b.x0 - 5, b.y0 - 5, b.x1 + 5, b.y1 + 5);
    for (const b of [...detailBoxes[r.k], ...(secView && secView.pg === r.k ? [secView.pb] : [])]) space.box(b.x0, b.y0, b.x1, b.y1);
    // The shaded picture of the isometric view fills the hull of its lines.
    for (const im of P.images) space.polygon(convexHull(P.c.out.filter((q) => q.grp === im.grp && q.t !== "text").flatMap((q) => (q.t === "tri" ? q.pts : segsOf(q).flat()))));
    const w = textWidth(r.s, TEXT_H) + 2;
    const h = CAP * TEXT_H + 2;
    // A spot outside the outlines of the views is better, by up to 15 mm farther from the letter.
    const views = placed.filter((q) => q.pg === r.k).map((q) => q.pb);
    let best: { x: number; y: number; clear: boolean; d: number } | null = null;
    for (const a of r.near) {
      const dist = (x: number, y: number) => {
        const b = { x0: x, y0: y, x1: x + w, y1: y + h };
        return Math.hypot(x + w / 2 - a[0], y + h / 2 - a[1]) + (views.some((v) => boxesHit(b, v)) ? 15 : 0);
      };
      const reach = 20;
      const area = { x0: Math.max(sheetArea.x0, a[0] - w - reach), y0: Math.max(sheetArea.y0, a[1] - h - reach), x1: Math.min(sheetArea.x1, a[0] + w + reach), y1: Math.min(sheetArea.y1, a[1] + h + reach) };
      const spot = space.find(w, h, area, dist);
      if (!spot) continue;
      const d = dist(spot.x, spot.y);
      if (!best || (spot.clear && !best.clear) || (spot.clear === best.clear && d < best.d)) best = { ...spot, d };
    }
    const at: V2 = best ? [best.x + 1, best.y + 1] : [r.near[0][0], r.near[0][1] - VIEW_H];
    c.add({ t: "text", p: at, h: TEXT_H, s: r.s, align: best ? "l" : "c", layer: "NOTES" });
  }

  // The rows of the parts list that the first sheet leaves over go on sheets of their own after the views, in columns
  // read from the left: the column at the right edge stands over the title block, the others reach down to the border.
  const listPages: { x0: number; ytop: number; rows: ListRowLayout[] }[][] = [];
  {
    const first = listOnFirst(meta, st, sheet.h);
    let left = first ? first.lst.rows.slice(first.n) : [];
    const head = first?.lst.head.h ?? 0;
    const top = sheet.h - MARGIN - LIST_PAD;
    const x0s: number[] = [];
    for (let x1 = sheet.w - MARGIN; x1 - TB_W >= MARGIN + LIST_PAD - 1e-9; x1 -= TB_W + LIST_PAD) x0s.unshift(x1 - TB_W);
    while (left.length) {
      const cols: { x0: number; ytop: number; rows: ListRowLayout[] }[] = [];
      x0s.forEach((x0, j) => {
        if (!left.length) return;
        const bottom = j === x0s.length - 1 ? MARGIN + CONT_TB_H + LIST_GAP : MARGIN + LIST_PAD;
        let room = top - bottom - head;
        let n = 0;
        while (n < left.length && (n === 0 || left[n].h <= room)) room -= left[n++].h;
        cols.push({ x0, ytop: top, rows: left.slice(0, n) });
        left = left.slice(n);
      });
      listPages.push(cols);
    }
    for (let j = 0; j < listPages.length; j++) {
      const k = pages.length;
      const b = contBlocks(sheet.w);
      pages.push({ k, plan: { X0: 0, Y0: 0, XR: 0, XL: 0, XB: 0, YT: 0, YB: 0, sheet, scale: s, fits: true, gw: 0, gh: 0, parts: [] }, c: newCtx(), blocks: b, blockBoxes: blockList(b), handles: [], images: [], frames: [] });
    }
  }
  const NT = pages.length;

  // Border, zones and title block of each sheet; the revision block and the parts list on the first sheet only.
  for (const pg of pages) {
    use(pg.k);
    c.grp = undefined;
    const bx0 = MARGIN;
    const by0 = MARGIN;
    const bx1 = sheet.w - MARGIN;
    const by1 = sheet.h - MARGIN;
    const rect = (x0_: number, y0_: number, x1_: number, y1_: number, layer: string) => {
      c.add({ t: "line", a: [x0_, y0_], b: [x1_, y0_], layer }, false);
      c.add({ t: "line", a: [x1_, y0_], b: [x1_, y1_], layer }, false);
      c.add({ t: "line", a: [x1_, y1_], b: [x0_, y1_], layer }, false);
      c.add({ t: "line", a: [x0_, y1_], b: [x0_, y0_], layer }, false);
    };
    rect(bx0, by0, bx1, by1, "BORDER");

    // Zones: ticks from the border out into the margin, the columns numbered from 1 at the right and the rows lettered
    // from A at the bottom, on all four sides.
    if (st.zones) {
      const { ncol, nrow } = zoneGrid(sheet.w, sheet.h);
      const zw = (bx1 - bx0) / ncol;
      const zh = (by1 - by0) / nrow;
      const tick = MARGIN * 0.6;
      const mid = MARGIN / 2;
      for (let i = 1; i < ncol; i++) {
        const x = bx0 + i * zw;
        c.add({ t: "line", a: [x, by0], b: [x, by0 - tick], layer: "TITLE" }, false);
        c.add({ t: "line", a: [x, by1], b: [x, by1 + tick], layer: "TITLE" }, false);
      }
      for (let j = 1; j < nrow; j++) {
        const y = by0 + j * zh;
        c.add({ t: "line", a: [bx0, y], b: [bx0 - tick, y], layer: "TITLE" }, false);
        c.add({ t: "line", a: [bx1, y], b: [bx1 + tick, y], layer: "TITLE" }, false);
      }
      const zy = (CAP * TEXT_H) / 2;
      for (let i = 0; i < ncol; i++) {
        const x = bx0 + (i + 0.5) * zw;
        const label = String(ncol - i);
        c.add({ t: "text", p: [x, mid - zy], h: TEXT_H, s: label, align: "c", layer: "TITLE" }, false);
        c.add({ t: "text", p: [x, sheet.h - mid - zy], h: TEXT_H, s: label, align: "c", layer: "TITLE" }, false);
      }
      for (let j = 0; j < nrow; j++) {
        const y = by0 + (j + 0.5) * zh - zy;
        const label = String.fromCharCode(65 + j);
        c.add({ t: "text", p: [mid, y], h: TEXT_H, s: label, align: "c", layer: "TITLE" }, false);
        c.add({ t: "text", p: [sheet.w - mid, y], h: TEXT_H, s: label, align: "c", layer: "TITLE" }, false);
      }
    }

    const tx0 = bx1 - TB_W;
    type Cell = { w: number; label: string; value: string; big?: boolean; draw?: (x0: number, y0: number, x1: number, y1: number) => void };
    const rows: { h: number; cells: Cell[] }[] = [];
    const date = meta.date ?? isoDate();
    // The first sheet of a drawing carries what belongs to the whole drawing; a sheet that goes on a drawing does not.
    const lead = pg.k === 0 && !meta.cont;
    rows.push({ h: 14, cells: [{ w: TB_W, label: meta.cont?.label ?? (meta.assembly ? "ASSEMBLY" : "PART"), value: caps(meta.cont?.value ?? (meta.name || "Untitled")), big: true }] });
    const qty = st.quantity.trim();
    const revs = revisionsOf(st);
    const revNow = caps(st.revision.trim() || (revs.length ? revs[revs.length - 1].rev : ""));
    if (lead && (meta.material || meta.massG !== undefined || qty)) {
      const mass = meta.massG !== undefined ? fmtMass(meta.massG) : meta.material && meta.volumeMm3 !== undefined ? fmtMass((meta.volumeMm3 / 1000) * meta.material.density) : "";
      const material = caps(meta.material?.name ?? "");
      // An assembly has the materials of its parts in the parts list, and its whole mass here.
      rows.push({
        h: 11,
        cells: meta.assembly
          ? qty
            ? [{ w: 122, label: "MASS", value: mass }, { w: 28, label: "QTY", value: qty }]
            : [{ w: TB_W, label: "MASS", value: mass }]
          : qty
            ? [{ w: 76, label: "MATERIAL", value: material }, { w: 46, label: "MASS", value: mass }, { w: 28, label: "QTY", value: qty }]
            : [{ w: 92, label: "MATERIAL", value: material }, { w: 58, label: "MASS", value: mass }],
      });
    }
    // The tolerances: a block of one tolerance for each class of decimals, in columns of two, or the general note.
    const entries = lead && st.tolStyle === "block" ? tolEntries(st) : [];
    if (entries.length) {
      rows.push({
        h: tolRowHeight(st),
        cells: [
          {
            w: TB_W,
            label: "TOLERANCES, UNLESS OTHERWISE SPECIFIED",
            value: "",
            draw: (x0, _y0, _x1, y1) => {
              let gx = x0 + 1.5;
              for (let g = 0; g < entries.length; g += 2) {
                const group = entries.slice(g, g + 2);
                const pw = Math.max(...group.map(([a]) => textWidth(a, TOLBLOCK_H))) + 2;
                const tw = Math.max(...group.map(([, b]) => textWidth(b, TOLBLOCK_H)));
                group.forEach(([a, b], row) => {
                  const y = y1 - TOLBLOCK_TOP - row * TOLBLOCK_GAP;
                  c.add({ t: "text", p: [gx, y], h: TOLBLOCK_H, s: a, layer: "TITLE" }, false);
                  c.add({ t: "text", p: [gx + pw, y], h: TOLBLOCK_H, s: b, layer: "TITLE" }, false);
                });
                gx += pw + tw + 7;
              }
            },
          },
        ],
      });
    } else if (lead && st.tolStyle !== "block" && st.tolerance.trim()) rows.push({ h: 11, cells: [{ w: TB_W, label: "GENERAL TOLERANCE", value: caps(st.tolerance.trim()) }] });
    // A later sheet: the part over the drawing number, revision, size, scale and sheet.
    if (lead) {
      rows.push({
        h: 11,
        cells: [
          { w: 24, label: "SCALE", value: scaleLabel(s) },
          { w: 24, label: "UNITS", value: st.units === "inch" ? "IN" : "MM" },
          { w: 30, label: "DATE", value: date },
          { w: 16, label: "SIZE", value: sheet.size },
          { w: 26, label: "SHEET", value: `1 OF ${NT}` },
          { w: 30, label: "3RD ANGLE", value: "", draw: (x0, y0, x1) => thirdAngleSymbol(c, (x0 + x1) / 2, y0 + 3.9) },
        ],
      });
      rows.push({
        h: 11,
        cells: [
          { w: 55, label: "DRAWN BY", value: caps(st.drawnBy) },
          { w: 65, label: "DRAWING NUMBER", value: caps(st.number), big: true },
          { w: 30, label: "REV", value: revNow },
        ],
      });
    } else {
      rows.push({
        h: 11,
        cells: [
          { w: 62, label: "DRAWING NUMBER", value: caps(st.number), big: true },
          { w: 20, label: "REV", value: revNow },
          { w: 20, label: "SIZE", value: sheet.size },
          { w: 24, label: "SCALE", value: scaleLabel(s) },
          { w: 24, label: "SHEET", value: `${pg.k + 1} OF ${NT}` },
        ],
      });
    }
    rect(tx0, by0, bx1, by0 + (lead ? tbH : CONT_TB_H), "TITLE");
    let ytop = by0 + (lead ? tbH : CONT_TB_H);
    rows.forEach((row, ri) => {
      const ybot = ytop - row.h;
      if (ri > 0) c.add({ t: "line", a: [tx0, ytop], b: [bx1, ytop], layer: "TITLE" }, false);
      let cx = tx0;
      row.cells.forEach((cell, ci) => {
        if (ci > 0) c.add({ t: "line", a: [cx, ytop], b: [cx, ybot], layer: "TITLE" }, false);
        c.add({ t: "text", p: [cx + 1.5, ytop - 3.2], h: LABEL_H, s: cell.label, layer: "TITLE" }, false);
        if (cell.draw) cell.draw(cx, ybot, cx + cell.w, ytop);
        else {
          let h = cell.big ? 6.35 : TEXT_H;
          while (h > 2.2 && textWidth(cell.value, h) > cell.w - 3) h -= 0.25;
          let value = cell.value;
          while (value.length > 1 && textWidth(value, h) > cell.w - 3) value = value.slice(0, -2) + "~";
          c.add({ t: "text", p: [cx + 1.5, ybot + 2.6], h, s: value, layer: "TITLE" }, false);
        }
        cx += cell.w;
      });
      ytop = ybot;
    });

    // The revision block in the upper right corner: REVISIONS over the columns REV, DESCRIPTION, DATE and APPROVED.
    if (lead && blocks.rev) {
      const r = blocks.rev;
      rect(r.x0, r.y0, r.x1, r.y1, "TITLE");
      c.add({ t: "line", a: [r.x0, r.y1 - REV_HEAD], b: [r.x1, r.y1 - REV_HEAD], layer: "TITLE" }, false);
      c.add({ t: "text", p: [(r.x0 + r.x1) / 2, r.y1 - REV_HEAD + (REV_HEAD - CAP * TEXT_H) / 2], h: TEXT_H, s: "REVISIONS", align: "c", layer: "TITLE" }, false);
      const heads = ["REV", "DESCRIPTION", "DATE", "APPROVED"];
      const yh = r.y1 - REV_HEAD;
      c.add({ t: "line", a: [r.x0, yh - REV_COLS], b: [r.x1, yh - REV_COLS], layer: "TITLE" }, false);
      let cx = r.x0;
      REV_W.forEach((w, ci) => {
        if (ci > 0) c.add({ t: "line", a: [cx, yh], b: [cx, r.y0], layer: "TITLE" }, false);
        c.add({ t: "text", p: [cx + w / 2, yh - REV_COLS + (REV_COLS - CAP * LABEL_H) / 2], h: LABEL_H, s: heads[ci], align: "c", layer: "TITLE" }, false);
        revs.forEach((rv, ri) => {
          const value = caps([rv.rev, rv.description, rv.date, rv.approved][ci].trim());
          if (!value) return;
          let h = TEXT_H;
          while (h > 2.2 && textWidth(value, h) > w - 3) h -= 0.25;
          let text = value;
          while (text.length > 1 && textWidth(text, h) > w - 3) text = text.slice(0, -2) + "~";
          const yb = yh - REV_COLS - (ri + 1) * REV_ROW;
          c.add({ t: "text", p: ci === 1 ? [cx + 1.5, yb + (REV_ROW - CAP * h) / 2] : [cx + w / 2, yb + (REV_ROW - CAP * h) / 2], h, s: text, align: ci === 1 ? undefined : "c", layer: "TITLE" }, false);
        });
        cx += w;
      });
      revs.forEach((_rv, ri) => {
        if (ri < revs.length - 1) c.add({ t: "line", a: [r.x0, yh - REV_COLS - (ri + 1) * REV_ROW], b: [r.x1, yh - REV_COLS - (ri + 1) * REV_ROW], layer: "TITLE" }, false);
      });
    }

    // The parts list over the title block of the first sheet, and the rest of it on the sheets that follow the views.
    const first = pg.k === 0 ? listOnFirst(meta, st, sheet.h) : null;
    if (first) {
      const ltop = by0 + (lead ? tbH : CONT_TB_H) + LIST_GAP + first.h;
      const rest = first.lst.rows.length - first.n;
      // The sheets of an item drawn on its own are numbered when they join the drawing (joinSheets).
      drawList(c, first.lst, first.lst.rows.slice(0, first.n), tx0, ltop, rest ? (meta.cont ? "CONTINUED ON THE NEXT SHEET" : `CONTINUED ON SHEET ${N + 1}`) : undefined);
    }
    for (const col of listPages[pg.k - N] ?? []) drawList(c, listLines(meta)!, col.rows, col.x0, col.ytop);
  }

  // Notes: lines of text in the free space nearest the lower left corner of their sheet, or where they were put.
  const notes = (st.notes ?? []).map((n, i) => ({ n, i, lines: caps(n.text).split("\n").map((t) => t.trimEnd()) })).filter((q) => q.lines.some((t) => t.trim()));
  if (notes.length) {
    const spaces = new Map<number, FreeSpace>();
    for (const { n, i, lines } of notes) {
      const nk = typeof n.sheet === "number" && n.sheet >= 1 ? Math.min(N, Math.floor(n.sheet)) - 1 : 0;
      if (!spaces.has(nk)) {
        const sp = freeSpace(nk);
        for (const hd of pages[nk].handles) sp.box(hd.box.x0 - 2, hd.box.y0 - 2, hd.box.x1 + 2, hd.box.y1 + 2);
        spaces.set(nk, sp);
      }
      const space = spaces.get(nk)!;
      const w = Math.max(...lines.map((t) => textWidth(t, TEXT_H))) + 2;
      const hgt = lines.length * NOTE_GAP + 1;
      const spot = n.at ? { x: n.at[0], y: n.at[1] - hgt } : space.find(w, hgt, sheetArea, (x, y) => Math.hypot(x - sheetArea.x0, y - sheetArea.y0) / 1000);
      if (!spot) continue;
      use(nk);
      c.grp = `note:${i}`;
      lines.forEach((t, k) => {
        if (t) c.add({ t: "text", p: [spot.x + 1, spot.y + hgt - TEXT_H - k * NOTE_GAP], h: TEXT_H, s: t, layer: "NOTES" });
      });
      const b = { x0: spot.x, y0: spot.y, x1: spot.x + w, y1: spot.y + hgt };
      space.box(b.x0, b.y0, b.x1, b.y1);
      P.handles.push({ grp: c.grp, box: b, drag: "xy" });
      c.grp = undefined;
    }
  }

  // Annotations placed by hand (drawnotes.ts): surface finish symbols, datum feature symbols and feature control frames.
  {
    const frameOf = (view: string) => {
      for (const pg of pages) {
        const f = pg.frames.find((q) => q.name === view);
        if (f) return { x: f.x, y: f.y, s: f.s, u0: f.u0, v0: f.v0, page: pg.k };
      }
      return undefined;
    };
    const dimBox = (key: string): { page: number; box: Box } | undefined => {
      for (const pg of pages) {
        const ts = pg.c.out.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && (p as { key?: string }).key === key);
        if (ts.length) return { page: pg.k, box: ts.map((t) => textBox(t)).reduce((a, b) => unionBox(a, b)) };
      }
      return undefined;
    };
    const emit = (grp: string, a: ReturnType<typeof anchorOf>, page: number, draw: (an: NonNullable<ReturnType<typeof anchorOf>>) => { prims: SheetPrim[]; box: Box }) => {
      if (!a) return;
      const q = draw(a);
      use(page);
      c.grp = grp;
      for (const p of q.prims) c.add(p, false);
      P.handles.push({ grp, box: q.box, drag: "xy" });
      c.grp = undefined;
    };
    const place = (t: { view?: string; dim?: string }, flip: boolean | undefined, target: Parameters<typeof anchorOf>[0], grp: string, draw: (an: NonNullable<ReturnType<typeof anchorOf>>) => { prims: SheetPrim[]; box: Box }) => {
      const page = t.dim !== undefined ? dimBox(t.dim)?.page : t.view ? frameOf(t.view)?.page : undefined;
      if (page === undefined) return;
      emit(grp, anchorOf(target, flip, frameOf, (k) => dimBox(k)?.box), page, draw);
    };
    if (!asm) {
      (st.finishes ?? []).forEach((m, i) => place(m.target, m.flip, m.target, `finish:${i}`, (an) => finishSymbol(an, m)));
      (st.gdtMarks ?? []).forEach((m, i) => place(m.target, m.flip, m.target, `gdtm:${i}`, (an) => (m.kind === "datum" ? userDatum(an, m) : frameSymbol(an, m, st.units))));
    }
    // Flag notes, on part and assembly drawings: beside a dimension or a balloon (the box of its text, or of its circle
    // and count), or on an edge of a view at the end of a leader. Each takes the first of its places that meets the
    // fewest lines and texts of the sheet, the flags placed before it among them.
    const keyedOf = (key: string) => {
      for (const pg of pages) {
        const boxes = pg.c.out.filter((p) => (p as { key?: string }).key === key).flatMap((p) => (p.t === "text" ? [textBox(p)] : p.t === "circle" ? [{ x0: p.c[0] - p.r, y0: p.c[1] - p.r, x1: p.c[0] + p.r, y1: p.c[1] + p.r }] : []));
        if (boxes.length) return { page: pg.k, box: boxes.reduce((a, b) => unionBox(a, b)) };
      }
      return undefined;
    };
    /** How many lines, circles, texts and pictures of a page meet the box, and 100 for a box past the border. */
    const crowd = (k: number, b0: Box): number => {
      const b = inflate(b0, 0.6);
      let n = b.x0 < MARGIN || b.y0 < MARGIN || b.x1 > sheet.w - MARGIN || b.y1 > sheet.h - MARGIN ? 100 : 0;
      for (const p of pages[k].c.out) {
        if (p.t === "line") n += segHitsBox(p.a, p.b, b) ? 1 : 0;
        else if (p.t === "poly") for (let i = 0; i + 1 < p.pts.length; i++) n += segHitsBox(p.pts[i], p.pts[i + 1], b) ? 1 : 0;
        else if (p.t === "text") n += boxesHit(textBox(p), b) ? 2 : 0;
        else if (p.t === "circle" || p.t === "arc") {
          // The circle crosses the box: its center is within r of the nearest point of the box, and beyond r of the farthest.
          const dx = Math.max(b.x0 - p.c[0], 0, p.c[0] - b.x1);
          const dy = Math.max(b.y0 - p.c[1], 0, p.c[1] - b.y1);
          const fx = Math.max(Math.abs(p.c[0] - b.x0), Math.abs(p.c[0] - b.x1));
          const fy = Math.max(Math.abs(p.c[1] - b.y0), Math.abs(p.c[1] - b.y1));
          n += Math.hypot(dx, dy) <= p.r && Math.hypot(fx, fy) >= p.r ? 1 : 0;
        } else if (p.t === "tri") n += boxesHit(boxOfPts(p.pts), b) ? 1 : 0;
      }
      for (const im of pages[k].images) n += boxesHit({ x0: im.x0, y0: im.y0, x1: im.x1, y1: im.y1 }, b) ? 1 : 0;
      return n;
    };
    (st.flags ?? []).forEach((m, i) => {
      const t = m.target;
      const kb = t.dim !== undefined ? keyedOf(t.dim) : undefined;
      const page = kb?.page ?? (t.view ? frameOf(t.view)?.page : undefined);
      const an = kb ? { dim: kb.box } : anchorOf(t, false, frameOf, (q) => dimBox(q)?.box);
      if (page === undefined || !an) return;
      const spots = "dim" in an ? FLAG_BOX_SPOTS : FLAG_EDGE_SPOTS;
      let best = spots[0];
      let low = Infinity;
      for (const sp of spots) {
        // The triangle is what must stand clear: its three sides, the last lines of the symbol (a leader starts on a
        // line of the view).
        const sides = flagSymbol(an, m, sp).prims.filter((p): p is Extract<SheetPrim, { t: "line" }> => p.t === "line").slice(-3);
        const n = crowd(page, boxOfPts(sides.flatMap((p) => [p.a, p.b])));
        if (n < low) [low, best] = [n, sp];
        if (n === 0) break;
      }
      emit(`flag:${i}`, an, page, (a) => flagSymbol(a, m, best));
    });
  }

  // The hole table, in free space toward the upper right corner of the sheet of its view, or where it was put.
  if (tabView && tabled.length) {
    const pg = tabled[0].v.pg;
    const rows: HoleRow[] = [];
    const first = [...tabled].sort((p, q) => (p.tag! < q.tag! ? -1 : p.tag! > q.tag! ? 1 : 0))[0];
    const rg = rangeOf(tabView, ext);
    const origin: V2 = st.holeTable!.origin === "center" ? [(rg.u[0] + rg.u[1]) / 2, (rg.v[0] + rg.v[1]) / 2] : st.holeTable!.origin === "first" ? [first.u, first.w] : [rg.u[0], rg.v[0]];
    // The origin of a table from the center is marked: a center mark in the view, labeled 0,0.
    if (st.holeTable!.origin === "center") {
      use(pg);
      c.grp = `view:${tabView}`;
      const ov = tabled[0].v;
      const ox = ov.tu(origin[0]);
      const oy = ov.tv(origin[1]);
      c.add({ t: "line", a: [ox - CM_CROSS, oy], b: [ox + CM_CROSS, oy], layer: "CENTER" }, false);
      c.add({ t: "line", a: [ox, oy - CM_CROSS], b: [ox, oy + CM_CROSS], layer: "CENTER" }, false);
      c.add({ t: "text", p: [ox + CM_CROSS + 0.8, oy - CM_CROSS - CAP * TEXT_H], h: TEXT_H, s: "0,0", align: "l", layer: dimLayer }, true);
      c.grp = undefined;
    }
    const tagKey = (t: string) => [t.replace(/\d+$/, ""), Number(t.replace(/^\D+/, ""))] as const;
    for (const q of [...tabled].sort((p, r) => { const a = tagKey(p.tag!); const b = tagKey(r.tag!); return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]; })) {
      rows.push({ tag: q.tag!, x: coordText(q.u - origin[0], st.units, st.decimals), y: coordText(q.w - origin[1], st.units, st.decimals), size: q.size, depth: q.depth });
    }
    const sp = freeSpace(pg);
    for (const hd of pages[pg].handles) sp.box(hd.box.x0 - 2, hd.box.y0 - 2, hd.box.x1 + 2, hd.box.y1 + 2);
    const maxH = sheetArea.y1 - sheetArea.y0;
    const probe = holeTable(rows, [0, 0], st.units, maxH).box;
    const w = probe.x1 - probe.x0;
    const hgt = -probe.y0;
    const at = st.holeTable!.at;
    const spot = at ? { x: at[0], y: at[1] - hgt, clear: true } : sp.find(w, hgt, sheetArea, (x, y) => Math.hypot(x + w - sheetArea.x1, y + hgt - sheetArea.y1) / 1000);
    // A table with no clear room asks for the next larger sheet, as a detail view does.
    if (!spot || !spot.clear) detailsFit = false;
    if (spot) {
      const q = holeTable(rows, [spot.x, spot.y + hgt], st.units, maxH);
      use(pg);
      c.grp = "holetable";
      for (const p of q.prims) c.add(p, false);
      P.handles.push({ grp: c.grp, box: q.box, drag: "xy" });
      c.grp = undefined;
    }
  }

  // Anything moved by hand must stay inside the border.
  let inside = true;
  if (Object.keys(mv).length || st.holeTable?.at || (st.finishes ?? []).some((m) => m.off) || (st.gdtMarks ?? []).some((m) => m.off) || (st.flags ?? []).some((m) => m.off) || Object.keys(st.scales ?? {}).length || Object.keys(st.viewScales ?? {}).length || st.details.some((d) => d.at) || (st.notes ?? []).some((n) => n.at) || Object.values(st.overrides).some((o) => o.at || o.offset)) {
    outside: for (const pg of pages) {
      for (const p of pg.c.out) {
        if (!p.grp) continue;
        const b = p.t === "text" ? textBox(p) : p.t === "tri" ? boxOfPts(p.pts) : primBox(p);
        if (b.x0 < MARGIN - 0.5 || b.y0 < MARGIN - 0.5 || b.x1 > sheet.w - MARGIN + 0.5 || b.y1 > sheet.h - MARGIN + 0.5) {
          inside = false;
          break outside;
        }
      }
    }
  }

  // Detail views and a hole table that found no free space on the smallest sheet go to a larger sheet at the same scale.
  if (!detailsFit && st.sheet === "auto") {
    const larger = SHEETS.slice(0, 4).filter((q) => q.w * q.h > sheet.w * sheet.h);
    for (const q of larger) {
      const next = layoutSheet(views, meta, { ...st0, sheet: q.size, scale: s });
      if (next.fits || q === larger[larger.length - 1]) return next;
    }
  }
  const fits = plans.every((p) => p.fits) && detailsFit && inside;
  const out: Sheet[] = pages.map((pg) => ({
    size: sheet.size,
    w: sheet.w,
    h: sheet.h,
    scale: s,
    scaleLabel: scaleLabel(s),
    prims: expandSymbols(pg.c.out),
    dims: pg.c.dims,
    hiddenDims: pg.k ? [] : hiddenDims,
    fits,
    images: pg.images,
    cover: pg.k ? { lin: [], circles: [], radii: [], chamfers: [] } : cover,
    frames: pg.frames,
    handles: pg.handles,
    sheetNo: pg.k + 1,
    sheetCount: NT,
  }));
  return { ...out[0], ...(NT > 1 ? { more: out.slice(1) } : {}), ...(extrasInfo ? { extras: extrasInfo } : {}), ...(flatInfo ? { flat: flatInfo } : {}), section: st.section && sec ? { axis: sec.axis, offset: sec.cut - (sec.lo + sec.hi) / 2, limit: Math.max(0, (sec.hi - sec.lo) / 2 - Math.max(0.01, 1e-4 * (sec.hi - sec.lo))) } : undefined };
}

// ---------- engine-facing entry points ----------

/**
 * Drop the wall lines that show through holes in the isometric view (cylinder seams and silhouettes):
 * straight edges lying inside a closed curve made only of curved edges, i.e. a hole outline.
 */
function dropIsoSeams(prims: Prim[]): Prim[] {
  const box = boxOf(prims);
  const tol = 1e-5 * Math.max(1, box.x1 - box.x0, box.y1 - box.y0);
  const near = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
  // Join curved pieces end to end; keep the chains that close.
  const chains: V2[][] = prims.filter((p): p is Extract<Prim, { t: "poly" }> => p.t === "poly").map((p) => [...p.pts]);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < chains.length; i++) {
      for (let j = 0; j < chains.length; j++) {
        if (i === j) continue;
        const a = chains[i];
        const b = chains[j];
        let joined: V2[] | null = null;
        if (near(a[a.length - 1], b[0])) joined = [...a, ...b.slice(1)];
        else if (near(a[a.length - 1], b[b.length - 1])) joined = [...a, ...b.slice(0, -1).reverse()];
        else if (near(a[0], b[0])) joined = [...a.slice(1).reverse(), ...b];
        if (joined) {
          chains.splice(Math.max(i, j), 1);
          chains.splice(Math.min(i, j), 1, joined);
          merged = true;
          break outer;
        }
      }
    }
  }
  const loops = chains.filter((c) => c.length > 3 && near(c[0], c[c.length - 1]));
  const inside = (q: V2, loop: V2[]) => inPolygon(loop, q);
  return prims.filter((p) => {
    if (p.t !== "line") return true;
    // Wall lines of a hole run along z, which is vertical on the screen; edges of a slot or pocket do not.
    if (Math.abs(p.a[0] - p.b[0]) > 1e-3 * Math.abs(p.a[1] - p.b[1])) return true;
    const m: V2 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
    return !loops.some((l) => inside(m, l));
  });
}

const vec = (v: any): [number, number, number] => {
  const out: [number, number, number] = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

/** Clamp the section offset to the inside of the bounding box range [lo, hi]. */
function sectionPlane(lo: number, hi: number, offset: number): { at: number; offset: number; limit: number } {
  const mid = (lo + hi) / 2;
  const limit = Math.max(0, (hi - lo) / 2 - Math.max(0.01, 1e-4 * (hi - lo)));
  const off = Math.min(limit, Math.max(-limit, Number.isFinite(offset) ? offset : 0));
  return { at: mid + off, offset: off, limit };
}

/**
 * Full section normal to `axis` at `offset` mm from the middle of the bounding box. A cut normal to y keeps the
 * half behind the plane (y above it) and is seen from the front; a cut normal to x keeps the half left of the plane
 * and is seen from the right. Returns null when the cut leaves no flat face to hatch.
 */
function sectionData(body: any, axis: "x" | "y", offset: number): SectionData | null {
  const [bmin, bmax] = body.boundingBox.bounds as [number[], number[]];
  const k = axis === "y" ? 1 : 0;
  const plane = sectionPlane(bmin[k], bmax[k], offset);
  const pad = 10 + Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]);
  const lo: number[] = [bmin[0] - pad, bmin[1] - pad, bmin[2] - pad];
  const hi: number[] = [bmax[0] + pad, bmax[1] + pad, bmax[2] + pad];
  if (axis === "y") hi[1] = plane.at;
  else lo[0] = plane.at;
  const tool = R.makeBox(lo as V3, hi as V3);
  let half: any = null;
  try {
    half = body.cut(tool);
    const boundary: V2[][] = [];
    for (const f of half.faces) {
      if (f.geomType !== "PLANE") continue;
      const n = vec(f.normalAt());
      const c = vec(f.center);
      if (Math.abs(n[k] - (axis === "y" ? -1 : 1)) > 1e-6 || Math.abs(c[k] - plane.at) > 1e-6) continue;
      for (const e of f.edges) {
        const pts: V2[] = [];
        const steps = e.geomType === "LINE" ? 1 : 32;
        for (let i = 0; i <= steps; i++) {
          const q = vec(e.pointAt(i / steps));
          pts.push(axis === "y" ? [q[0], q[2]] : [q[1], q[2]]);
        }
        boundary.push(pts);
      }
    }
    if (!boundary.length) return null;
    return { axis, front: projectionPrims(half, axis === "y" ? "front" : "left"), boundary, cut: plane.at, lo: bmin[k], hi: bmax[k] };
  } finally {
    try {
      tool.delete?.();
      half?.delete?.();
    } catch {
      /* memory is reclaimed with the worker */
    }
  }
}

const viewCache = new WeakMap<object, ViewPrims>();
const viewFastCache = new WeakMap<object, ViewPrims>();
const isoCache = new WeakMap<object, Prim[]>();
const isoFastCache = new WeakMap<object, Prim[]>();
const isoOnlyCache = new WeakMap<object, ViewPrims>();

/**
 * The deflection (mm) of the mesh on which the views of an assembly are found (projectionPrimsFast): 1/20000 of the
 * diagonal of its box, far finer than a line on the sheet at the scale that fits the assembly. A coarser mesh lets
 * pieces of hidden edges show through curved faces.
 */
export function fastDeflection(body: any): number {
  let d = deflections.get(body);
  if (d === undefined) {
    // The quick box: the exact box of a whole assembly takes seconds.
    const [lo, hi] = (body.quickBox ?? body.boundingBox).bounds as [V3, V3];
    deflections.set(body, (d = Math.max(0.005, 5e-5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]))));
  }
  return d;
}
const deflections = new WeakMap<object, number>();

/** The isometric view of the solid, its visible lines only; found on a mesh with deflection `fast` (mm) if given. */
function isoPrims(body: any, fast?: number): Prim[] {
  const cache = fast ? isoFastCache : isoCache;
  let v = cache.get(body);
  if (!v) cache.set(body, (v = fast ? projectionPrimsFast(body, isoCamera(), fast) : dropIsoSeams(projectionPrims(body, isoCamera()).filter((p) => p.layer !== "HIDDEN"))));
  return v;
}
const sectionCache = new WeakMap<object, Map<string, SectionData | null>>();

/**
 * Projected views of the solid: top, front and right (visible and hidden) plus an isometric view; the left and back
 * views and the section on request. With `fast` (a deflection, mm) the views are found on a mesh, visible lines only,
 * as for a whole assembly.
 */
export function projectViews(body: any, opts: { section?: boolean; axis?: "x" | "y" | "z"; offset?: number; left?: boolean; back?: boolean; bottom?: boolean; fast?: number; sections?: SectionView[]; aux?: AuxView[] } = {}): ViewPrims {
  if (!body) throw new Error("Nothing to export");
  const fast = opts.fast;
  const proj = (view: string) => (fast ? projectionPrimsFast(body, view, fast) : projectionPrims(body, view));
  const views = fast ? viewFastCache : viewCache;
  let v = views.get(body);
  if (!v) {
    // replicad names its top/bottom and left/right planes from the other side, so the true
    // third-angle top view is its "bottom" plane and the right view is its "left" plane.
    v = {
      top: proj("bottom"),
      front: proj("front"),
      right: proj("left"),
      iso: isoPrims(body, fast),
    };
    views.set(body, v);
  }
  // replicad's "right" plane gives the true left view and its "top" plane the true bottom view (x to the right, the
  // front edge up); its "back" plane is the true back view.
  if (opts.left && !v.left) v.left = proj("right");
  if (opts.back && !v.back) v.back = proj("back");
  if (opts.bottom && !v.bottom) v.bottom = proj("top");
  const more = !fast ? moreViews(body, opts.sections ?? [], opts.aux ?? []) : undefined;
  if (!opts.section) return more ? { ...v, more } : v;
  const axis = opts.axis ?? "y";
  const k = axis === "y" ? 1 : 0;
  const [bmin, bmax] = body.boundingBox.bounds as [number[], number[]];
  const at = sectionPlane(bmin[k], bmax[k], opts.offset ?? 0).at;
  const cache = sectionCache.get(body) ?? new Map<string, SectionData | null>();
  sectionCache.set(body, cache);
  const key = `${axis}:${at.toFixed(4)}`;
  if (!cache.has(key)) cache.set(key, axis === "z" ? sectionProjection(body, { axis, offset: opts.offset ?? 0 }) : sectionData(body, axis, opts.offset ?? 0));
  return { ...v, section: cache.get(key) ?? undefined, ...(more ? { more } : {}) };
}

const moreCache = new WeakMap<object, Map<string, SectionData | AuxData | null>>();
/** The sections and auxiliary views of the settings, found once for each body and kept (a move on the sheet does not cut the part again). */
function moreViews(body: any, sections: SectionView[], aux: AuxView[]): NonNullable<ViewPrims["more"]> {
  const cache = moreCache.get(body) ?? new Map<string, SectionData | AuxData | null>();
  moreCache.set(body, cache);
  const get = <T extends SectionData | AuxData>(key: string, make: () => T | null): T | null => {
    if (!cache.has(key)) {
      if (cache.size >= 24) cache.delete(cache.keys().next().value!);
      let v: T | null = null;
      try {
        v = make();
      } catch {
        v = null;
      }
      cache.set(key, v);
    }
    return cache.get(key) as T | null;
  };
  const [lo, hi] = body.boundingBox.bounds as [V3, V3];
  return {
    sections: sections.map((q) => get(`s|${q.axis}|${q.offset}|${JSON.stringify(q.steps ?? [])}`, () => sectionProjection(body, q))),
    aux: aux.map((q) => get(`a|${q.n.join(",")}|${q.c.join(",")}`, () => auxProjection(body, q))),
    faces: inclinedFaces(body),
    box: { lo, hi },
  };
}

const isoCamera = () => new R.ProjectionCamera([0, 0, 0], [1, -1, 1], [1, 1, 0]);

/**
 * Points of the isometric view of the whole at which to aim the balloon of each item: on a visible line of the whole
 * that is a line of an instance of the part and of no other part. Each item gets the point nearest the middle of the
 * instance first and a few others spread over the instance, for the sheet to choose the one nearest the edge of the
 * view. The lines of a part are found as they are needed, since hidden-line removal takes most of the time of an
 * assembly drawing: the instances of each part nearest the viewer, one after another until a few points show, and
 * another part when its outline covers a point.
 */
export function isoAnchors(whole: any, shapes: { part: string; item: number; shape: any }[]): { item: number; p: V2; alt?: V2[] }[] {
  const lineSegs = (prims: Prim[]): Seg[] => prims.flatMap((p) => primSegments(p));
  // The same mesh as the sheet, so that a line of a part falls on the line of the whole.
  const fast = fastDeflection(whole);
  const wholeSegs = lineSegs(isoPrims(whole, fast));
  const all = wholeSegs.flatMap((sg) => [sg[0], sg[1]]);
  const diag = all.length ? Math.hypot(Math.max(...all.map((q) => q[0])) - Math.min(...all.map((q) => q[0])), Math.max(...all.map((q) => q[1])) - Math.min(...all.map((q) => q[1]))) : 1;
  const tol = 1e-3 * diag;
  const onWhole = segIndex(wholeSegs, tol, diag / 80);
  // The outline of each instance in the projection, from the corners of its box (the quick box: the exact box of a
  // part with many faces takes long).
  const bounds = shapes.map((x) => (x.shape.quickBox ?? x.shape.boundingBox).bounds as [V3, V3]);
  const boxes = shapes.map((_, i) => {
    const [lo, hi] = bounds[i];
    const cs = [0, 1, 2, 3, 4, 5, 6, 7].map((k): V2 => {
      const q: V3 = [k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]];
      return [isoX(q[0], q[1]), isoY(q[0], q[1], q[2])];
    });
    return { x0: Math.min(...cs.map((q) => q[0])) - tol, y0: Math.min(...cs.map((q) => q[1])) - tol, x1: Math.max(...cs.map((q) => q[0])) + tol, y1: Math.max(...cs.map((q) => q[1])) + tol };
  });
  const lines = new Map<number, { segs: Seg[]; on: (q: V2) => boolean }>();
  const linesOf = (i: number) => {
    let v = lines.get(i);
    if (!v) {
      const segs = lineSegs(isoPrims(shapes[i].shape, fast));
      lines.set(i, (v = { segs, on: segIndex(segs, tol, diag / 80) }));
    }
    return v;
  };
  const inBox = (q: V2, b: Box) => q[0] >= b.x0 && q[0] <= b.x1 && q[1] >= b.y0 && q[1] <= b.y1;
  // The instances whose outline covers a point, from a grid of the outlines.
  const cell = diag / 40;
  const grid = new Map<string, number[]>();
  boxes.forEach((b, j) => {
    for (let gx = Math.floor(b.x0 / cell); gx <= Math.floor(b.x1 / cell); gx++) {
      for (let gy = Math.floor(b.y0 / cell); gy <= Math.floor(b.y1 / cell); gy++) {
        const k = `${gx},${gy}`;
        const list = grid.get(k);
        if (list) list.push(j);
        else grid.set(k, [j]);
      }
    }
  });
  const covering = (q: V2) => (grid.get(`${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)}`) ?? []).filter((j) => inBox(q, boxes[j]));
  const out: { item: number; p: V2; alt?: V2[] }[] = [];
  const parts = [...new Set(shapes.map((x) => x.part))];
  for (const part of parts) {
    // The instances nearest the viewer (the eye looks along -(1, -1, 1)) show the most.
    const own = shapes
      .flatMap((x, i) => (x.part === part ? [i] : []))
      .map((i) => {
        const [lo, hi] = bounds[i];
        return { i, near: hi[0] + lo[0] - hi[1] - lo[1] + hi[2] + lo[2] };
      })
      .sort((a, b) => b.near - a.near)
      .map((x) => x.i);
    const hits: V2[] = [];
    for (const i of own.slice(0, 3)) {
      if (hits.length >= 4) break;
      const { segs } = linesOf(i);
      // Three points on each line, one on a short line (the socket of a small screw), none on a speck.
      const pts = segs.flatMap(([a, b]) => {
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        return l < 2 * tol ? [] : (l < 8 * tol ? [0.5] : [0.5, 0.3, 0.7]).map((t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as V2);
      });
      const bb = boxes[i];
      const mid: V2 = [(bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2];
      pts.sort((p, q) => Math.hypot(p[0] - mid[0], p[1] - mid[1]) - Math.hypot(q[0] - mid[0], q[1] - mid[1]));
      const spread = 0.15 * Math.hypot(bb.x1 - bb.x0, bb.y1 - bb.y0);
      for (const q of pts) {
        if (hits.length >= 8) break;
        if (hits.some((h) => Math.hypot(h[0] - q[0], h[1] - q[1]) < spread)) continue;
        if (!onWhole(q)) continue;
        // Where many parts overlap in the view, finding the lines of each would take long: try another point.
        const others = covering(q).filter((j) => shapes[j].part !== part);
        if (others.length > 24 || others.some((j) => linesOf(j).on(q))) continue;
        hits.push(q);
      }
    }
    if (hits.length) out.push({ item: shapes[own[0]].item, p: hits[0], ...(hits.length > 1 ? { alt: hits.slice(1) } : {}) });
  }
  return out;
}

/** A test for a point on one of the segments (within `tol`), with the segments sorted into square cells of side `cell`. */
function segIndex(segs: Seg[], tol: number, cell: number): (q: V2) => boolean {
  const grid = new Map<string, Seg[]>();
  for (const sg of segs) {
    const [a, b] = sg;
    const i0 = Math.floor((Math.min(a[0], b[0]) - tol) / cell);
    const i1 = Math.floor((Math.max(a[0], b[0]) + tol) / cell);
    const j0 = Math.floor((Math.min(a[1], b[1]) - tol) / cell);
    const j1 = Math.floor((Math.max(a[1], b[1]) + tol) / cell);
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const k = `${i},${j}`;
        const list = grid.get(k);
        if (list) list.push(sg);
        else grid.set(k, [sg]);
      }
    }
  }
  return (q) => (grid.get(`${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)}`) ?? []).some(([a, b]) => distToSeg(q, a, b) < tol);
}

function distToSeg(q: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L)) : 0;
  return Math.hypot(q[0] - (a[0] + t * dx), q[1] - (a[1] + t * dy));
}

/** The shaded picture of the isometric view, or none if the part cannot be meshed. */
function shadeOf(body: any, px: number): Shade | null {
  try {
    return shadeIso(body, px);
  } catch {
    return null;
  }
}

/**
 * `inv` is what the drawing must call out (drawcheck.ts inventoryOf); a part drawing passes it, an assembly does not.
 * With `shaded` false the isometric view has its lines but not the picture under them (for the check).
 */
export function drawingSheet(body: any, meta: PartMeta, settings?: Partial<DrawingSettings>, inv?: Inventory, shaded = true, asm?: AsmViews): Sheet {
  const m = { ...meta };
  if (m.volumeMm3 === undefined && body) {
    try {
      m.volumeMm3 = R.measureVolume(body);
    } catch {
      /* mass is left out */
    }
  }
  let st = drawingOf(settings);
  if (st.autoViews && inv) {
    const chosen = chooseViews(body, m, st, inv, shaded);
    // The sheet of the views chosen was laid out in the search.
    if (chosen.sheet) return chosen.sheet;
    st = { ...st, views: chosen.views, sections: chosen.sections, autoViews: false };
  }
  st = { ...st, autoViews: false };
  // A sheet with the isometric view alone projects nothing else: the extents of the solid size the sheet. Hidden-line
  // removal over a whole assembly takes the most time of a drawing.
  const isoOnly = !!body && typeof body === "object" && st.views.iso && !st.section && !ALL_VIEWS.some((n) => st.views[n]);
  // The views of an assembly are found on a mesh, far faster than on the exact surfaces of hundreds of parts.
  const fast = m.assembly && body && typeof body === "object" ? fastDeflection(body) : undefined;
  const isoOf = (shape: any): ViewPrims => {
    // The quick box: no size is given on such a sheet, and the exact box of a whole assembly takes seconds.
    const [lo, hi] = (shape.quickBox ?? shape.boundingBox).bounds as [V3, V3];
    return { top: [], front: [], right: [], iso: isoPrims(shape, fast), box: { lo, hi } };
  };
  const views: ViewPrims = isoOnly && asm?.iso
    ? isoOf(asm.iso)
    : isoOnly
    ? (isoOnlyCache.get(body) ??
      (() => {
        // The quick box: no size is given on such a sheet, and the exact box of a whole assembly takes seconds.
        const [lo, hi] = (body.quickBox ?? body.boundingBox).bounds as [V3, V3];
        const v: ViewPrims = { top: [], front: [], right: [], iso: isoPrims(body, fast), box: { lo, hi } };
        isoOnlyCache.set(body, v);
        return v;
      })())
    : viewsOf(body, { section: st.section, axis: st.sectionAxis, offset: st.sectionOffset, left: st.views.left, back: st.views.back, bottom: st.views.bottom, fast, sections: st.sections, aux: st.auxViews });
  const shade = shaded && body && st.views.iso ? (px: number) => shadeOf(body, px) : undefined;
  // The sections of an assembly are cut part by part (asmkernel.ts); an exploded isometric view is drawn from the parts moved.
  let all: ViewPrims = asm?.iso && !isoOnly ? { ...views, iso: isoPrims(asm.iso, fast) } : views;
  if (asm?.section && st.sections.length && body && typeof body === "object") {
    const [lo, hi] = (body.quickBox ?? body.boundingBox).bounds as [V3, V3];
    all = { ...all, more: { sections: st.sections.map((q) => asm.section!(q)), aux: [], faces: [], box: { lo, hi } } };
  }
  return { ...layoutSheet({ ...all, ...(inv ? { inv } : {}), ...(shade ? { shade } : {}) }, m, st), views: { ...st.views }, sections: st.sections.map((q) => ({ ...q })) };
}

/** What the views of an assembly take from the placed parts, besides the whole (asmkernel.ts). */
export interface AsmViews {
  /** The section on the planes given, each part cut on its own. */
  section?: (sv: SectionView) => SectionData | null;
  /** The parts exploded, as one shape: the isometric view shows them in place of the whole. */
  iso?: any;
}

/** The longer side of the isometric view of a flat part beside its projected views, paper mm. */
const ISO_SMALL = 55;

/** A part is flat, nearly a plate, when its thinnest side is at most this share of its next side. */
const FLAT = 0.135;

/** True for a flat part (see FLAT), from the box of the solid. */
function isFlat(body: any): boolean {
  try {
    const [lo, hi] = body.boundingBox.bounds as [V3, V3];
    const e = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]].sort((a, b) => a - b);
    return e[1] > 0 && e[0] <= FLAT * e[1];
  } catch {
    return false;
  }
}

/**
 * The time the choice of views may take, in milliseconds: past it, a new drawing takes the views of the settings. The
 * tests lift the limit, so that a slow machine chooses as a fast one does.
 */
export const CHOOSE_LIMIT = { ms: 8000 };

/**
 * The views of a new drawing: the fewest projected views that call out what the drawing must give (drawcheck.ts),
 * found by laying the sheet out with each choice. The front view is always drawn. The view that leaves the fewest
 * items missing joins next (top, right, left, bottom, back on a tie), until no view leaves fewer; a view the others
 * make needless then goes. A blind hole whose depth no view gives gets a section through its axis. A part with faces
 * the check cannot judge (curved or sloped many ways) keeps the top and right views, but a flat part (its thinnest side
 * at most FLAT of the next) starts from the front view alone. The isometric view stays as set.
 * A part whose layouts take so long that the search would pass CHOOSE_LIMIT keeps the views of the settings. `sheet` is
 * the sheet of the views chosen, when the search laid it out.
 */
function chooseViews(body: any, meta: PartMeta, st: DrawingSettings, inv: Inventory, shaded: boolean): Pick<DrawingSettings, "views" | "sections"> & { sheet?: Sheet } {
  const t0 = performance.now();
  const late = () => performance.now() - t0 > CHOOSE_LIMIT.ms;
  const ORDER = ["top", "right", "left", "bottom", "back"] as const;
  const flat = isFlat(body);
  const keep = inv.other > 0 && !flat ? new Set<string>(["front", "top", "right"]) : new Set<string>(["front"]);
  const sheets = new Map<string, Sheet>();
  const gapsWith = (views: DrawingSettings["views"], sections: SectionView[]): Gap[] | null => {
    try {
      const sheet = drawingSheet(body, meta, { ...st, views, sections, autoViews: false }, inv, shaded);
      sheets.set(JSON.stringify([views, sections]), sheet);
      return gapsOf(inv, sheet.cover);
    } catch {
      return null;
    }
  };
  const done = (views: DrawingSettings["views"], sections: SectionView[]) => ({ views, sections, sheet: sheets.get(JSON.stringify([views, sections])) });
  let views: DrawingSettings["views"] = { front: true, top: keep.has("top"), right: keep.has("right"), left: false, back: false, bottom: false, iso: st.views.iso };
  let sections = st.sections;
  const start = gapsWith(views, sections);
  if (!start) return done(st.views, st.sections);
  let gaps: Gap[] = start;
  while (gaps.length) {
    let best: { v: (typeof ORDER)[number]; g: Gap[] } | null = null;
    for (const v of ORDER) {
      if (views[v]) continue;
      // Out of time before the views call out what they can: the views of the settings.
      if (late()) return done(st.views, st.sections);
      const g = gapsWith({ ...views, [v]: true }, sections);
      if (g && g.length < (best?.g.length ?? gaps.length)) best = { v, g };
    }
    if (!best) break;
    views = { ...views, [best.v]: true };
    gaps = best.g;
  }
  for (const v of [...ORDER].reverse()) {
    if (!views[v] || keep.has(v) || late()) continue;
    const without = { ...views, [v]: false };
    const ids = new Set<string>(gaps.map((q) => q.id));
    const g = gapsWith(without, sections);
    if (g && g.every((q) => ids.has(q.id))) {
      views = without;
      gaps = g;
    }
  }
  // The depth of a blind hole: a section through its axis, along the first axis across it that the sheet can cut.
  for (const hole of gaps.filter((q) => q.id.endsWith(":depth") && q.round)) {
    if (sections.length >= st.sections.length + 3 || !gaps.some((q) => q.id === hole.id)) continue;
    const round = hole.round!;
    for (const axis of [1, 0, 2].filter((k) => k !== round.axis)) {
      if (late()) break;
      const sv: SectionView = { axis: (["x", "y", "z"] as const)[axis], offset: round.c[axis] - (inv.lo[axis] + inv.hi[axis]) / 2 };
      const g = gapsWith(views, [...sections, sv]);
      if (g && g.length < gaps.length && !g.some((q) => q.id === hole.id)) {
        sections = [...sections, sv];
        gaps = g;
        break;
      }
    }
  }
  return done(views, sections);
}

/** A line of the drawing check: what is not called out, and the change that would call it out, if one would. */
export interface CheckRow {
  id: string;
  text: string;
  fix?: { label: string; views?: Partial<DrawingSettings["views"]>; show?: string; section?: "x" | "y"; sheet?: SheetSize; detail?: DetailView; addSheet?: boolean; addSection?: SectionView };
  /** What to try by hand when no change the check can make calls the item out. */
  hint?: string;
}
export interface CheckResult {
  rows: CheckRow[];
  /** Faces the check does not cover (sloped, conical, curved). */
  notChecked: number;
}

/**
 * Check a part drawing: every flat face, hole, boss, rounded edge and chamfer of the part called out at least once on
 * the sheet as laid out. For each gap the check tries the changes the drawing allows (showing a dimension that was
 * hidden, turning on a view or the section, a detail view, a larger sheet, another sheet) and names the first that
 * closes the gap. An item that none closes gets a hint of what to try by hand.
 */
export function drawingCheck(body: any, meta: PartMeta, settings: Partial<DrawingSettings> | undefined, inv: Inventory): CheckResult {
  const first = drawingSheet(body, meta, settings, inv, false);
  // The changes are tried on the views drawn: those chosen for a new drawing, if so.
  const st = { ...drawingOf(settings), views: { ...drawingOf(settings).views, ...first.views }, sections: first.sections ?? drawingOf(settings).sections, autoViews: false };
  const gaps = gapsOf(inv, first.cover);
  const rows: CheckRow[] = gaps.map((g) => ({ id: g.id, text: g.text }));
  const open = () => rows.filter((r) => !r.fix);
  const attempt = (patch: Partial<DrawingSettings>, fix: CheckRow["fix"]) => {
    if (!open().length) return;
    let after: Set<string>;
    try {
      after = new Set(gapsOf(inv, drawingSheet(body, meta, { ...st, ...patch }, inv, false).cover).map((g) => g.id));
    } catch {
      return;
    }
    for (const r of open()) if (!after.has(r.id)) r.fix = fix;
  };
  const hidden = Object.entries(st.overrides).filter(([, o]) => o.hidden).map(([k]) => k);
  for (const key of hidden.slice(0, 40)) {
    const o = { ...st.overrides[key] };
    delete o.hidden;
    attempt({ overrides: { ...st.overrides, [key]: o } }, { label: "Show", show: key });
  }
  const NAMES: Record<AnyView, string> = { front: "Front", top: "Top", right: "Right", left: "Left", back: "Back", bottom: "Bottom" };
  for (const v of ALL_VIEWS) if (!st.views[v]) attempt({ views: { ...st.views, [v]: true } }, { label: `Turn On ${NAMES[v]}`, views: { [v]: true } });
  if (!st.section) for (const axis of ["y", "x"] as const) attempt({ section: true, sectionAxis: axis }, { label: "Turn On Section", section: axis });
  // A hole or boss drawn too small for its callouts: a detail view about the first of the group, twice the size, in a
  // view drawn along its axis.
  for (const g of gaps) {
    if (!g.round || rows.find((r) => r.id === g.id)?.fix) continue;
    const round = g.round;
    for (const view of ALL_VIEWS) {
      const m = AXMAP[view];
      if (!st.views[view] || m.look !== round.axis) continue;
      const detail: DetailView = { view, c: [m.u[1] * round.c[m.u[0]], m.v[1] * round.c[m.v[0]]], r: niceDetailRadius(4 * round.r), k: 2 };
      attempt({ details: [...st.details, detail] }, { label: "Add Detail", detail });
      if (rows.find((r) => r.id === g.id)?.fix) break;
    }
  }
  // The depth of a blind hole: a section through its axis, along the first axis across it whose view the sheet shows.
  for (const g of gaps) {
    const round = g.round;
    if (!g.id.endsWith(":depth") || !round || rows.find((r) => r.id === g.id)?.fix) continue;
    const [lo, hi] = inv.lo.length ? [inv.lo, inv.hi] : [[0, 0, 0], [0, 0, 0]];
    for (const axis of [1, 0, 2].filter((k) => k !== round.axis)) {
      const sv: SectionView = { axis: (["x", "y", "z"] as const)[axis], offset: round.c[axis] - (lo[axis] + hi[axis]) / 2 };
      attempt({ sections: [...st.sections, sv] }, { label: "Add Section", addSection: sv });
      if (rows.find((r) => r.id === g.id)?.fix) break;
    }
  }
  // A larger sheet of the same series, at the same scale: more room between the views.
  const series = SHEETS.filter((q) => /^A\d$/.test(q.size) === /^A\d$/.test(first.size));
  const bigger = series[series.findIndex((q) => q.size === first.size) + 1];
  if (bigger) attempt({ sheet: bigger.size, scale: first.scale }, { label: `Sheet ${bigger.size}`, sheet: bigger.size });
  // Another sheet of the same size and scale: the views spread over the sheets.
  if (st.sheetCount < MAX_SHEETS) attempt({ sheetCount: st.sheetCount + 1 }, { label: "Add Sheet", addSheet: true });
  for (const r of rows) if (!r.fix) r.hint = checkHint(r.id, st);
  return { rows, notChecked: inv.other };
}

/** A round radius for a detail view: 1, 2, 2.5 or 5 times a power of ten, at least `v`. */
function niceDetailRadius(v: number): number {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((q) => q >= v - 1e-9) ?? 10 * p;
}

/** What to try by hand for an item that no change of the views, section, details or sheet calls out. */
function checkHint(id: string, st: DrawingSettings): string {
  const [kind, axis] = id.split(":");
  const along = (k: number): string => {
    const views = ALL_VIEWS.filter((v) => AXMAP[v].look === k);
    return views.some((v) => st.views[v]) ? "" : `Turn on the ${views.map((v) => v[0].toUpperCase() + v.slice(1)).join(" or ")} view. `;
  };
  const room = "Drag the views apart or choose a larger scale to make room.";
  if (kind === "extent" || kind === "level") return `${room} A view that shows the face edge-on gives the position of the face.`;
  if (kind === "hole" || kind === "boss") {
    const what = id.endsWith(":depth") ? "Section A-A through the hole shows the depth. " : "";
    return `${along(Number(axis))}${what}${room}`;
  }
  if (kind === "radius") return `The radius is called out in a view that shows the rounded edge as an arc. ${room}`;
  if (kind === "chamfer") return `The chamfer is called out in a view that shows the chamfer as a 45° line. ${room}`;
  if (kind === "angle") return `${along(Number(axis))}The angle is given in a view that shows the sloped face edge-on. ${room}`;
  if (kind === "slopeat") return `${along(Number(axis))}The position is given in a view that shows the sloped face edge-on. ${room}`;
  return room;
}

/**
 * The projected views of a body, kept for the body as long as the body lives: moving a view or a dimension lays the
 * sheet out again without projecting the part again. A few section choices are kept for each body.
 */
const projections = new WeakMap<object, Map<string, ViewPrims>>();
function viewsOf(body: any, opts: { section: boolean; axis: "x" | "y" | "z"; offset: number; left: boolean; back: boolean; bottom: boolean; fast?: number; sections?: SectionView[]; aux?: AuxView[] }): ViewPrims {
  if (!body || typeof body !== "object") return projectViews(body, opts);
  const key = `${opts.section ? `${opts.axis}|${opts.offset}` : "-"}|${opts.left ? "L" : ""}${opts.back ? "B" : ""}${opts.bottom ? "U" : ""}${opts.fast ? `|F${opts.fast}` : ""}|${JSON.stringify([opts.sections?.map((q) => [q.axis, q.offset, q.steps]), opts.aux?.map((q) => [q.c, q.n])])}`;
  const kept = projections.get(body) ?? new Map<string, ViewPrims>();
  projections.set(body, kept);
  let v = kept.get(key);
  if (!v) {
    v = projectViews(body, opts);
    if (kept.size >= 12) kept.delete(kept.keys().next().value!);
    kept.set(key, v);
  }
  return v;
}

/** The words of the title block of a sheet that has no views: a flat layout, drawn at one scale. */
export interface FrameInfo {
  name: string;
  size: string;
  scale: number;
  number?: string;
  drawnBy?: string;
  revision?: string;
  /** ISO date; today by default. */
  date?: string;
  units?: "mm" | "in";
}

/** The height of the title block of `sheetFrame`, mm. */
export const FRAME_TB_H = 14 + 11 + 11;

/**
 * The border and the title block of a sheet of the given size (landscape, mm), as the drawing sheets of parts have
 * them: the border, then the part name over a row of scale, units, date, size and sheet, over a row of drawn by,
 * drawing number and revision, lower right. `drawing` is the area inside the border and above the title block.
 */
export function sheetFrame(w: number, h: number, info: FrameInfo): { prims: SheetPrim[]; drawing: { x0: number; y0: number; x1: number; y1: number } } {
  const prims: SheetPrim[] = [];
  const line = (a: V2, b: V2, layer: string) => prims.push({ t: "line", a, b, layer });
  const rect = (x0: number, y0: number, x1: number, y1: number, layer: string) => {
    line([x0, y0], [x1, y0], layer);
    line([x1, y0], [x1, y1], layer);
    line([x1, y1], [x0, y1], layer);
    line([x0, y1], [x0, y0], layer);
  };
  const bx0 = MARGIN;
  const by0 = MARGIN;
  const bx1 = w - MARGIN;
  const by1 = h - MARGIN;
  rect(bx0, by0, bx1, by1, "BORDER");
  const tx0 = bx1 - TB_W;
  const rows: { h: number; cells: { w: number; label: string; value: string; big?: boolean }[] }[] = [
    { h: 14, cells: [{ w: TB_W, label: "PART", value: caps(info.name || "Untitled"), big: true }] },
    {
      h: 11,
      cells: [
        { w: 28, label: "SCALE", value: scaleLabel(info.scale) },
        { w: 28, label: "UNITS", value: info.units === "in" ? "IN" : "MM" },
        { w: 38, label: "DATE", value: info.date ?? isoDate() },
        { w: 24, label: "SIZE", value: info.size },
        { w: 32, label: "SHEET", value: "1 OF 1" },
      ],
    },
    {
      h: 11,
      cells: [
        { w: 55, label: "DRAWN BY", value: caps(info.drawnBy ?? "") },
        { w: 65, label: "DRAWING NUMBER", value: caps(info.number ?? ""), big: true },
        { w: 30, label: "REV", value: caps(info.revision ?? "") },
      ],
    },
  ];
  rect(tx0, by0, bx1, by0 + FRAME_TB_H, "TITLE");
  let ytop = by0 + FRAME_TB_H;
  rows.forEach((row, ri) => {
    const ybot = ytop - row.h;
    if (ri > 0) line([tx0, ytop], [bx1, ytop], "TITLE");
    let cx = tx0;
    row.cells.forEach((cell, ci) => {
      if (ci > 0) line([cx, ytop], [cx, ybot], "TITLE");
      prims.push({ t: "text", p: [cx + 1.5, ytop - 3.2], h: LABEL_H, s: cell.label, layer: "TITLE" });
      let th = cell.big ? 6.35 : TEXT_H;
      while (th > 2.2 && textWidth(cell.value, th) > cell.w - 3) th -= 0.25;
      let value = cell.value;
      while (value.length > 1 && textWidth(value, th) > cell.w - 3) value = value.slice(0, -2) + "~";
      prims.push({ t: "text", p: [cx + 1.5, ybot + 2.6], h: th, s: value, layer: "TITLE" });
      cx += cell.w;
    });
    ytop = ybot;
  });
  return { prims, drawing: { x0: bx0 + PAD, y0: by0 + FRAME_TB_H + PAD, x1: bx1 - PAD, y1: by1 - PAD } };
}

/** The sheets of a drawing: the first and those after it. */
export const sheetsOf = (sheet: Sheet): Sheet[] => [sheet, ...(sheet.more ?? [])];

/**
 * Sheets as one drawing, numbered from 1 in order: the number of each sheet and the SHEET box of each title block
 * ("2 OF 5"). The first sheet carries the others.
 */
export function joinSheets(sheets: Sheet[]): Sheet {
  const n = sheets.length;
  const out = sheets.map(({ more: _more, ...sh }, k): Sheet => ({
    ...sh,
    sheetNo: k + 1,
    sheetCount: n,
    prims: sh.prims.map((p) => (p.t === "text" && p.layer === "TITLE" && /^\d+ OF \d+$/.test(p.s) ? { ...p, s: `${k + 1} OF ${n}` } : p)),
  }));
  return { ...out[0], ...(n > 1 ? { more: out.slice(1) } : {}) };
}

/** A primitive moved by (dx, dy). */
function shifted(p: SheetPrim, dx: number, dy: number): SheetPrim {
  const m = (q: V2): V2 => [q[0] + dx, q[1] + dy];
  switch (p.t) {
    case "line":
      return { ...p, a: m(p.a), b: m(p.b) };
    case "circle":
    case "arc":
      return { ...p, c: m(p.c) };
    case "poly":
    case "tri":
      return { ...p, pts: p.pts.map(m) } as SheetPrim;
    case "text":
      return { ...p, p: m(p.p) };
    default:
      return p;
  }
}

/** DXF of sheets side by side from left to right, 20 mm apart (the sheets of a drawing, or of several drawings). */
export function sheetsToDXF(sheets: Sheet[]): string {
  let x = 0;
  const prims = sheets.flatMap((sh) => {
    const at = x;
    x += sh.w + 20;
    return at ? sh.prims.map((p) => shifted(p, at, 0)) : sh.prims;
  });
  return writeDXF(prims, { noDefaultLayer: true });
}
/** DXF of the drawing: the sheets side by side from left to right, 20 mm apart. */
export const sheetToDXF = (sheet: Sheet): string => sheetsToDXF(sheetsOf(sheet));
/** PDF of the drawing, one page for each sheet. */
export const sheetToPDF = (sheet: Sheet, title = "Drawing"): Uint8Array => sheetsToPDF(sheetsOf(sheet), title);
/** PDF of sheets, one page for each, each page the size of its sheet. */
export const sheetsToPDF = (sheets: Sheet[], title = "Drawing"): Uint8Array =>
  writePDFPages(
    sheets.map((sh) => ({
      prims: sh.prims,
      width: sh.w,
      height: sh.h,
      images: (sh.images ?? []).map((m) => ({ x0: m.x0, y0: m.y0, x1: m.x1, y1: m.y1, w: m.shade.w, h: m.shade.h, rgbZ: m.shade.rgbZ, alphaZ: m.shade.alphaZ })),
    })),
    title,
  );
