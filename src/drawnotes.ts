// Annotations the user places on a drawing: surface finish symbols (ASME Y14.36), datum feature symbols and feature
// control frames (ASME Y14.5), flag notes (ASME Y14.2), the general finish note and the hole table. The functions here draw in paper
// millimeters and know nothing of the layout; layoutSheet in drawing.ts finds the anchors and passes them in.
import type { SheetPrim } from "./dxf.ts";
import type { Sheet } from "./drawing.ts";
import type { DrawingSettings, FinishLay, FinishMark, FlagMark, GdtChar, GdtMark, MarkTarget, V2 } from "./model.ts";
import { textWidth } from "./pdf.ts";
import { FLATNESS, LMC, MMC, PARALLELISM, PERPENDICULAR, POSITION, PROFILE, RUNOUT, TOTAL_RUNOUT } from "./symbols.ts";

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Primitives of one annotation and the box that bounds them, paper mm. */
export interface Placement {
  prims: SheetPrim[];
  box: Box;
}

const TEXT_H = 4.2; // the same capitals as the dimensions of the sheet
const CAP = 0.718;
const LAYER = "DIMENSIONS";
const FH = 2 * CAP * TEXT_H; // the height of a frame and of the box of a datum feature symbol
const DT_B = 3; // the triangle of a datum feature symbol: base
const DT_H = 2.6; // and height
const DT_STEM = 5; // from the triangle to the box
const LEADER = 10; // a leader runs this far from the edge to its bend
const SHOULDER = 3;
const SF_H = 6; // height of the bar of a surface finish symbol above its tip
const SF_LEG = 3.5; // the short leg
const ARROW_L = 3;
const ARROW_W = 0.5;

// ---------- names, for the controls and the text ----------

export const GDT_CHARS: { v: GdtChar; label: string; sym: string }[] = [
  { v: "position", label: "Position", sym: POSITION },
  { v: "flatness", label: "Flatness", sym: FLATNESS },
  { v: "perpendicularity", label: "Perpendicularity", sym: PERPENDICULAR },
  { v: "parallelism", label: "Parallelism", sym: PARALLELISM },
  { v: "profile", label: "Profile of a surface", sym: PROFILE },
  { v: "runout", label: "Circular runout", sym: RUNOUT },
  { v: "totalrunout", label: "Total runout", sym: TOTAL_RUNOUT },
];
/** Characteristics of form need no datum, and the others need at least one; position and runout may take a diameter. */
export const FORM_ONLY: GdtChar[] = ["flatness"];
export const LAYS: { v: FinishLay; label: string }[] = [
  { v: "", label: "None" },
  { v: "=", label: "Parallel (=)" },
  { v: "⊥", label: "Perpendicular" },
  { v: "X", label: "Crossed (X)" },
  { v: "M", label: "Multidirectional (M)" },
  { v: "C", label: "Circular (C)" },
  { v: "R", label: "Radial (R)" },
  { v: "P", label: "Particulate (P)" },
];
/** Letters a datum may take: ASME Y14.5 leaves out I, O and Q. */
export const DATUM_LETTERS = "ABCDEFGHJKLMNPRSTUVWXYZ".split("");

/** The first letter of the datums not in `used`. */
export const nextDatumLetter = (used: Iterable<string>): string => {
  const u = new Set(used);
  return DATUM_LETTERS.find((l) => !u.has(l)) ?? "A";
};

/** A roughness as typed: the number alone, with a comma read as a decimal point. Null when it is not a positive number. */
export function roughnessOf(s: string): string | null {
  const t = s.trim().replace(",", ".");
  const n = Number(t);
  return t !== "" && Number.isFinite(n) && n > 0 ? String(n) : null;
}

/** The unit of a roughness on a drawing, with the micro sign. */
export const roughnessUnit = (st: Pick<DrawingSettings, "units">): string => (st.units === "inch" ? "µin" : "µm");

/** Lines added to the general notes: the finish of all surfaces, or the unit of the symbols placed. */
export function finishNotes(st: Pick<DrawingSettings, "finishGeneral" | "finishes" | "units">): string[] {
  const ra = roughnessOf(st.finishGeneral ?? "");
  const unit = roughnessUnit(st);
  if (ra) return [`ALL SURFACES Ra ${ra} ${unit} UNLESS NOTED.`];
  if ((st.finishes ?? []).some((m) => roughnessOf(m.ra))) return [`SURFACE TEXTURE VALUES ARE Ra IN ${unit}.`];
  return [];
}

/** A tolerance of a frame: millimeters, or inches to three places without the leading zero. */
export const tolText = (mm: number, units: "mm" | "inch"): string =>
  units === "inch" ? (mm / 25.4).toFixed(3).replace(/^0\./, ".") : String(Math.round(mm * 1000) / 1000);

/** The cells of a feature control frame as text: the characteristic, the tolerance and the datum references. */
export function frameCells(m: GdtMark, units: "mm" | "inch"): string[] {
  const mod = (c: "" | "M" | "L") => (c === "M" ? MMC : c === "L" ? LMC : "");
  const sym = GDT_CHARS.find((q) => q.v === m.char)?.sym ?? POSITION;
  const cells = [sym];
  if (m.tol > 0) cells.push(`${m.dia ? "Ø" : ""}${tolText(m.tol, units)}${mod(m.mod)}`);
  for (const r of m.refs.slice(0, 3)) if (r.letter) cells.push(`${r.letter}${mod(r.mod)}`);
  return cells;
}

/** The mark as a line of text, for lists. */
export const frameLine = (m: GdtMark, units: "mm" | "inch"): string => (m.kind === "datum" ? `Datum ${m.letter}` : frameCells(m, units).join(" | "));

// ---------- geometry ----------

const boxOf = (pts: V2[]): Box => ({ x0: Math.min(...pts.map((q) => q[0])), y0: Math.min(...pts.map((q) => q[1])), x1: Math.max(...pts.map((q) => q[0])), y1: Math.max(...pts.map((q) => q[1])) });
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const line = (a: V2, b: V2): SheetPrim => ({ t: "line", a, b, layer: LAYER });
const text = (p: V2, s: string, align?: "c" | "r"): SheetPrim => ({ t: "text", p, h: TEXT_H, s, ...(align ? { align } : {}), layer: LAYER });
const rectLines = (b: Box): SheetPrim[] => [line([b.x0, b.y0], [b.x1, b.y0]), line([b.x1, b.y0], [b.x1, b.y1]), line([b.x1, b.y1], [b.x0, b.y1]), line([b.x0, b.y1], [b.x0, b.y0])];
const textBoxOf = (p: V2, s: string, align?: "c" | "r"): Box => {
  const w = textWidth(s, TEXT_H);
  const x0 = align === "c" ? p[0] - w / 2 : align === "r" ? p[0] - w : p[0];
  return { x0, y0: p[1], x1: x0 + w, y1: p[1] + TEXT_H };
};
/** The arrowhead with its tip at `tip`, pointing along `dir`. */
const arrowhead = (tip: V2, dir: V2): SheetPrim => {
  const bx = tip[0] - dir[0] * ARROW_L;
  const by = tip[1] - dir[1] * ARROW_L;
  return { t: "tri", pts: [tip, [bx - dir[1] * ARROW_W, by + dir[0] * ARROW_W], [bx + dir[1] * ARROW_W, by - dir[0] * ARROW_W]], layer: LAYER };
};
const add = (a: V2, b: V2, k = 1): V2 => [a[0] + b[0] * k, a[1] + b[1] * k];

/** Which way an outward normal points on the sheet: up, down, left or right, by the larger component (up in a tie of sides). */
type Way = "up" | "down" | "left" | "right";
const wayOf = (n: V2): Way => (Math.abs(n[1]) >= Math.abs(n[0]) * 0.9 ? (n[1] >= 0 ? "up" : "down") : n[0] >= 0 ? "right" : "left");
const unitOf = (way: Way): V2 => (way === "up" ? [0, 1] : way === "down" ? [0, -1] : way === "left" ? [-1, 0] : [1, 0]);

/** Where an annotation attaches on the sheet: a point of an edge with its outward normal, or the box of a dimension text. */
export type Anchor = { p: V2; n: V2 } | { dim: Box };

// ---------- surface finish ----------

/**
 * A surface finish symbol (ASME Y14.36): a V with its tip on the surface, the long leg ending in a bar for material
 * removal required (a circle in the V when prohibited). The roughness stands over the bar, the lay under it at the
 * right of the long leg and the machining allowance at the right of the bar. A symbol on an edge facing up stands on
 * the edge; on any other it stands on the end of a leader, so the text reads from the bottom of the sheet. A dimension
 * takes the symbol above its text.
 */
export function finishSymbol(a: Anchor, m: FinishMark): Placement {
  const prims: SheetPrim[] = [];
  const off = m.off ?? [0, 0];
  let tip: V2;
  let from: V2 | null = null; // the point of the edge a leader starts from
  const path: V2[] = [];
  if ("dim" in a) {
    tip = add([(a.dim.x0 + a.dim.x1) / 2, a.dim.y1 + 1.5], off);
  } else {
    const way = wayOf(a.n);
    from = a.p;
    if (way === "up" && !off[0] && !off[1]) tip = a.p;
    else if (way === "up") tip = add(a.p, off);
    else {
      const bend = add(add(a.p, unitOf(way), 8), off);
      path.push(bend);
      tip = way === "down" ? add(bend, [SHOULDER + 2, 0]) : bend;
    }
  }
  if (from && (path.length || Math.hypot(tip[0] - from[0], tip[1] - from[1]) > 0.5)) {
    let q = from;
    for (const w of [...path, tip]) {
      prims.push(line(q, w));
      q = w;
    }
  }
  const lt = add(tip, [Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)], SF_H / Math.sin(Math.PI / 3));
  const sh = add(tip, [-Math.cos(Math.PI / 3), Math.sin(Math.PI / 3)], SF_LEG);
  const pts: V2[] = [tip, lt, sh];
  prims.push(line(sh, tip), line(tip, lt));
  const ra = roughnessOf(m.ra);
  const lay = m.lay === "⊥" ? PERPENDICULAR : m.lay;
  const allow = m.allowance.trim();
  const barW = Math.max(6, (ra ? textWidth(ra, TEXT_H) : 0) + 2, lay ? textWidth(lay, TEXT_H) + 2 : 0);
  if (m.removal !== "any") {
    const end: V2 = [lt[0] + barW, lt[1]];
    prims.push(line(lt, end));
    pts.push(end);
  }
  if (m.removal === "prohibited") prims.push({ t: "circle", c: [tip[0], tip[1] + 2.6], r: 1.3, layer: LAYER });
  let box = boxOf(pts);
  const put = (p: V2, s: string) => {
    prims.push(text(p, s));
    box = union(box, textBoxOf(p, s));
  };
  if (ra) put([lt[0] + 1, lt[1] + 1], ra);
  if (lay) put([lt[0] + 1, lt[1] - 1 - CAP * TEXT_H], lay);
  if (allow) put([lt[0] + (m.removal === "any" ? 1.5 : barW + 1.5), lt[1] - (CAP * TEXT_H) / 2], allow);
  box = union(box, boxOf([from ?? tip, tip]));
  return { prims, box };
}

// ---------- datum feature symbols and frames ----------

/** The boxed letter with its stem, centered on `c`; `toward` is the point the stem starts from. */
function letterBox(letter: string, c: V2, toward: V2): Placement {
  const sq: Box = { x0: c[0] - FH / 2, y0: c[1] - FH / 2, x1: c[0] + FH / 2, y1: c[1] + FH / 2 };
  const dx = c[0] - toward[0];
  const dy = c[1] - toward[1];
  const end: V2 = Math.abs(dx) > Math.abs(dy) ? [c[0] - Math.sign(dx) * (FH / 2), c[1]] : [c[0], c[1] - Math.sign(dy || 1) * (FH / 2)];
  const prims: SheetPrim[] = [...rectLines(sq), text([c[0], c[1] - (CAP * TEXT_H) / 2], letter, "c"), line(toward, end)];
  return { prims, box: union(sq, boxOf([toward, end])) };
}

/**
 * A datum feature symbol: on an edge, the filled triangle with its base on the edge and the boxed letter beyond it at
 * the end of a stem; on a dimension, the boxed letter under the text of the dimension on a short stem.
 */
export function datumSymbol(a: Anchor, m: GdtMark): Placement {
  const off = m.off ?? [0, 0];
  if ("dim" in a) {
    const top: V2 = [(a.dim.x0 + a.dim.x1) / 2, a.dim.y0 - 0.5];
    return letterBox(m.letter, add(add(top, [0, -(DT_STEM / 2 + FH / 2)]), off), top);
  }
  const d = unitOf(wayOf(a.n));
  const n: V2 = [-d[1], d[0]];
  const tip = add(a.p, d, DT_H);
  const ends: V2[] = [add(a.p, n, DT_B / 2), add(a.p, n, -DT_B / 2)];
  const c = add(add(tip, d, DT_STEM + FH / 2), off);
  const lb = letterBox(m.letter, c, tip);
  return { prims: [{ t: "tri", pts: [ends[0], ends[1], tip], layer: LAYER }, ...lb.prims], box: union(lb.box, boxOf([...ends, tip])) };
}

/** A frame with its left middle at `at`, or its right middle when `rightAligned`. */
export function frameBox(cells: string[], at: V2, rightAligned = false): Placement {
  const ws = cells.map((q, i) => (i === 0 ? FH : Math.max(FH, textWidth(q, TEXT_H) + 2.4)));
  const w = ws.reduce((x, y) => x + y, 0);
  const x0 = rightAligned ? at[0] - w : at[0];
  const b: Box = { x0, y0: at[1] - FH / 2, x1: x0 + w, y1: at[1] + FH / 2 };
  const prims: SheetPrim[] = rectLines(b);
  let x = x0;
  cells.forEach((q, i) => {
    if (i > 0) prims.push(line([x, b.y0], [x, b.y1]));
    prims.push(text([x + ws[i] / 2, at[1] - (CAP * TEXT_H) / 2], q, "c"));
    x += ws[i];
  });
  return { prims, box: b };
}

/**
 * A feature control frame: on an edge, at the end of a leader with an arrowhead on the edge, a bend and a short
 * shoulder; on a dimension, beside its text on a short stem.
 */
export function frameSymbol(a: Anchor, m: GdtMark, units: "mm" | "inch"): Placement {
  const off = m.off ?? [0, 0];
  const cells = frameCells(m, units);
  if ("dim" in a) {
    const mid: V2 = [a.dim.x1 + 0.5, (a.dim.y0 + a.dim.y1) / 2];
    const at = add(add(mid, [2, 0]), off);
    const fb = frameBox(cells, at);
    return { prims: [line(mid, at), ...fb.prims], box: union(fb.box, boxOf([mid, at])) };
  }
  const way = wayOf(a.n);
  const d = unitOf(way);
  const bend = add(add(a.p, d, LEADER), off);
  const sx = way === "left" ? -1 : 1;
  const sh = add(bend, [sx * SHOULDER, 0]);
  const fb = frameBox(cells, sh, sx < 0);
  const len = Math.hypot(bend[0] - a.p[0], bend[1] - a.p[1]) || 1;
  const dir: V2 = [(a.p[0] - bend[0]) / len, (a.p[1] - bend[1]) / len];
  return { prims: [line(bend, a.p), arrowhead(a.p, dir), line(bend, sh), ...fb.prims], box: union(fb.box, boxOf([a.p, bend, sh])) };
}

// ---------- flag notes ----------

export const FLAG_SIDE = 8.5; // a side of the triangle of a flag note, wide enough for a digit at the dimension height
const FLAG_H = (FLAG_SIDE * Math.sqrt(3)) / 2;
const FLAG_BASE = 1; // the base of the triangle to the baseline of its number
const FLAG_LEADER = 8; // an edge to the nearest point of its flag

/**
 * The triangle of a flag note, pointing up with the middle of its base at `b`, and the number of the note inside it
 * on a baseline FLAG_BASE over the base. A number of two digits is set smaller to fit.
 */
export function flagTriangle(b: V2, n: number, layer = LAYER): Placement {
  const s = String(n);
  const pts: V2[] = [[b[0] - FLAG_SIDE / 2, b[1]], [b[0] + FLAG_SIDE / 2, b[1]], [b[0], b[1] + FLAG_H]];
  const prims: SheetPrim[] = [0, 1, 2].map((i) => ({ t: "line", a: pts[i], b: pts[(i + 1) % 3], layer }));
  prims.push({ t: "text", p: [b[0], b[1] + FLAG_BASE], h: s.length > 1 ? TEXT_H * 0.8 : TEXT_H, s, align: "c", layer });
  return { prims, box: boxOf(pts) };
}

/** The point where the ray from the centroid of a flag (base middle `b`) toward `q` leaves the triangle. */
function flagExit(b: V2, q: V2): V2 {
  const c: V2 = [b[0], b[1] + FLAG_H / 3];
  const d: V2 = [q[0] - c[0], q[1] - c[1]];
  const pts: V2[] = [[b[0] - FLAG_SIDE / 2, b[1]], [b[0] + FLAG_SIDE / 2, b[1]], [b[0], b[1] + FLAG_H]];
  let t = Infinity;
  for (let i = 0; i < 3; i++) {
    const a = pts[i];
    const e: V2 = [pts[(i + 1) % 3][0] - a[0], pts[(i + 1) % 3][1] - a[1]];
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-12) continue;
    const s = ((a[0] - c[0]) * e[1] - (a[1] - c[1]) * e[0]) / den;
    const w = ((a[0] - c[0]) * d[1] - (a[1] - c[1]) * d[0]) / den;
    if (s > 0 && w >= -1e-9 && w <= 1 + 1e-9) t = Math.min(t, s);
  }
  return Number.isFinite(t) ? add(c, d, t) : c;
}

/**
 * A place for a flag note. Beside the box of a dimension or a balloon: the side (1 right, -1 left), level with the
 * middle of the box (lift 0) or over (1) or under (-1) its corner on that side, `k` places out. On an edge: the leader
 * turned 45 degrees from the normal toward one side, `reach` mm from the edge to the flag.
 */
export interface FlagSpot {
  side: 1 | -1;
  lift: -1 | 0 | 1;
  k: number;
  reach: number;
}
const spot = (side: 1 | -1, lift: -1 | 0 | 1, k = 0, reach = FLAG_LEADER): FlagSpot => ({ side, lift, k, reach });
/** The places tried beside a box, in order of preference. */
export const FLAG_BOX_SPOTS: FlagSpot[] = [spot(1, 0), spot(-1, 0), spot(1, 1), spot(-1, 1), spot(1, -1), spot(-1, -1), spot(1, 0, 1), spot(-1, 0, 1)];
/** The places tried on an edge, in order of preference. */
export const FLAG_EDGE_SPOTS: FlagSpot[] = [spot(1, 0), spot(-1, 0), spot(1, 0, 0, 13), spot(-1, 0, 0, 13)];

/** A flag note on the field of the sheet, at the place `at` beside a dimension or a balloon, or on an edge of a view. */
export function flagSymbol(a: Anchor, m: FlagMark, at: FlagSpot): Placement {
  const off = m.off ?? [0, 0];
  if ("dim" in a) {
    const edge = at.side > 0 ? a.dim.x1 : a.dim.x0;
    const b: V2 =
      at.lift === 0
        ? [edge + at.side * (1.5 + FLAG_SIDE / 2 + at.k * (FLAG_SIDE + 1)), (a.dim.y0 + a.dim.y1) / 2 - FLAG_H / 2]
        : [edge + at.side * 0.5, at.lift > 0 ? a.dim.y1 + 1 : a.dim.y0 - 1 - FLAG_H];
    return flagTriangle(add(b, off), m.note);
  }
  const n = unitOf(wayOf(a.n));
  // The leader turns from the normal toward the right or the left, or up or down on an edge that faces sideways.
  const t: V2 = n[1] !== 0 ? [at.side, 0] : [0, at.side];
  const u: V2 = [(n[0] + t[0]) / Math.SQRT2, (n[1] + t[1]) / Math.SQRT2];
  // The centroid stands `reach` plus the reach of the triangle along u from the edge.
  const c0 = add(a.p, u, at.reach + FLAG_H / 3);
  const b: V2 = add([c0[0], c0[1] - FLAG_H / 3], off);
  const end = flagExit(b, a.p);
  const len = Math.hypot(end[0] - a.p[0], end[1] - a.p[1]) || 1;
  const dir: V2 = [(a.p[0] - end[0]) / len, (a.p[1] - end[1]) / len];
  const tri = flagTriangle(b, m.note);
  return { prims: [line(end, a.p), arrowhead(a.p, dir), ...tri.prims], box: union(tri.box, boxOf([a.p, end])) };
}

// ---------- picking, for the preview ----------

/** The distance from a point to a segment, and the nearest point of it. */
function nearOnSegment(q: V2, a: V2, b: V2): { d: number; p: V2 } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  const p: V2 = [a[0] + t * dx, a[1] + t * dy];
  return { d: Math.hypot(q[0] - p[0], q[1] - p[1]), p };
}

/**
 * The edge of a view nearest the point (x, y) of the sheet, within `tol` mm: its visible lines, circles and arcs, and
 * the extension lines of the dimensions. The target holds the point in the coordinates of the view and the normal
 * pointing away from the middle of the view.
 */
export function pickEdge(sheet: Sheet, x: number, y: number, tol: number): MarkTarget | null {
  const q: V2 = [x, y];
  let best: { d: number; p: V2; n: V2; name: string } | null = null;
  const take = (d: number, p: V2, n: V2, grp: string | undefined) => {
    const name = grp?.startsWith("view:") ? grp.slice(5) : "";
    if (d <= tol && name && (!best || d < best.d)) best = { d, p, n, name };
  };
  for (const pr of sheet.prims) {
    const keyed = !!(pr as { key?: string }).key;
    const grp = (pr as { grp?: string }).grp;
    const fr = sheet.frames.find((f) => `view:${f.name}` === grp);
    if (!fr) continue;
    const mid: V2 = [(fr.box.x0 + fr.box.x1) / 2, (fr.box.y0 + fr.box.y1) / 2];
    const segs: [V2, V2][] = [];
    if (pr.t === "line" && ((pr.layer ?? "VISIBLE") === "VISIBLE" || keyed)) segs.push([pr.a, pr.b]);
    else if (pr.t === "poly" && (pr.layer ?? "VISIBLE") === "VISIBLE") for (let i = 0; i + 1 < pr.pts.length; i++) segs.push([pr.pts[i], pr.pts[i + 1]]);
    else if ((pr.t === "circle" || pr.t === "arc") && (pr.layer ?? "VISIBLE") === "VISIBLE") {
      const r = Math.hypot(q[0] - pr.c[0], q[1] - pr.c[1]);
      if (r < 1e-9) continue;
      const u: V2 = [(q[0] - pr.c[0]) / r, (q[1] - pr.c[1]) / r];
      let ok = true;
      if (pr.t === "arc") {
        const ang = ((Math.atan2(u[1], u[0]) * 180) / Math.PI - pr.a0 + 720) % 360;
        let sweep = (((pr.a1 - pr.a0) % 360) + 360) % 360;
        if (sweep === 0) sweep = 360;
        ok = ang <= sweep;
      }
      if (ok) take(Math.abs(r - pr.r), add(pr.c, u, pr.r), u, grp);
      continue;
    }
    for (const [a, b] of segs) {
      const { d, p } = nearOnSegment(q, a, b);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) continue;
      let n: V2 = [-dy / l, dx / l];
      if ((p[0] - mid[0]) * n[0] + (p[1] - mid[1]) * n[1] < 0) n = [-n[0], -n[1]];
      take(d, p, n, grp);
    }
  }
  const hit = best as { d: number; p: V2; n: V2; name: string } | null;
  if (!hit) return null;
  const fr = sheet.frames.find((f) => f.name === hit.name)!;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { view: hit.name as MarkTarget["view"], u: r3((hit.p[0] - fr.x) / fr.s + fr.u0), v: r3((hit.p[1] - fr.y) / fr.s + fr.v0), n: [r3(hit.n[0]), r3(hit.n[1])] };
}

/** The anchor of a target on the sheet of its view, or null when the view or the dimension is not on the sheet. */
export function anchorOf(t: MarkTarget, flip: boolean | undefined, frameOf: (view: string) => { x: number; y: number; s: number; u0: number; v0: number } | undefined, dimBox: (key: string) => Box | undefined): Anchor | null {
  if (t.dim !== undefined) {
    const b = dimBox(t.dim);
    return b ? { dim: b } : null;
  }
  const f = t.view ? frameOf(t.view) : undefined;
  if (!f || t.u === undefined || t.v === undefined) return null;
  const n = t.n ?? [0, 1];
  return { p: [(t.u - f.u0) * f.s + f.x, (t.v - f.v0) * f.s + f.y], n: flip ? [-n[0], -n[1]] : [n[0], n[1]] };
}

// ---------- hole table ----------

export interface HoleRow {
  tag: string;
  x: string;
  y: string;
  size: string;
  depth: string;
}

/** Tags of the sizes: A, B, ... Z, AA, AB, ... */
export const sizeTag = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26)));

const TB_ROW = 7;
const TB_HEAD = ["TAG", "X", "Y", "SIZE", "DEPTH"];

/** The height of a table of `n` rows, with its title and column heads. */
export const tableHeight = (n: number): number => (n + 2) * TB_ROW;

/**
 * The hole table with its upper left corner at `at`: a title, the column heads and a row for each hole. A table taller
 * than `maxH` goes in blocks side by side that repeat the heads.
 */
export function holeTable(rows: HoleRow[], at: V2, units: "mm" | "inch", maxH: number): Placement {
  const per = Math.max(1, Math.floor(maxH / TB_ROW) - 2);
  const blocks: HoleRow[][] = [];
  for (let i = 0; i < rows.length; i += per) blocks.push(rows.slice(i, i + per));
  const unit = units === "inch" ? " (IN)" : " (MM)";
  const cols = TB_HEAD.map((hd, k) => {
    const cells = rows.map((r) => [r.tag, r.x, r.y, r.size, r.depth][k]);
    return Math.max(...[hd + (k === 1 || k === 2 ? unit : ""), ...cells].map((s) => textWidth(s, TEXT_H))) + 3;
  });
  const bw = cols.reduce((x, y) => x + y, 0);
  const prims: SheetPrim[] = [];
  const L = (a: V2, b: V2) => prims.push({ t: "line", a, b, layer: "TITLE" });
  const T = (p: V2, s: string, align?: "c") => prims.push({ t: "text", p, h: TEXT_H, s, ...(align ? { align } : {}), layer: "TITLE" });
  const base = (top: number) => top - (TB_ROW + CAP * TEXT_H) / 2;
  let box: Box = { x0: at[0], y0: at[1], x1: at[0], y1: at[1] };
  blocks.forEach((blk, bi) => {
    const x0 = at[0] + bi * bw;
    const h = (blk.length + 2) * TB_ROW;
    const b: Box = { x0, y0: at[1] - h, x1: x0 + bw, y1: at[1] };
    box = union(box, b);
    for (const ln of rectLines(b)) prims.push({ ...ln, layer: "TITLE" });
    T([x0 + bw / 2, base(at[1])], bi === 0 ? "HOLE TABLE" : "HOLE TABLE (CONTINUED)", "c");
    for (let r = 1; r <= blk.length + 1; r++) L([x0, at[1] - r * TB_ROW], [x0 + bw, at[1] - r * TB_ROW]);
    let x = x0;
    cols.forEach((w, k) => {
      if (k > 0) L([x, at[1] - TB_ROW], [x, b.y0]);
      T([x + w / 2, base(at[1] - TB_ROW)], TB_HEAD[k] + (k === 1 || k === 2 ? unit : ""), "c");
      blk.forEach((r, ri) => T([x + w / 2, base(at[1] - (ri + 2) * TB_ROW)], [r.tag, r.x, r.y, r.size, r.depth][k], "c"));
      x += w;
    });
  });
  return { prims, box };
}

/** A coordinate of the table: millimeters to the decimals of the sheet, inches to three places. */
export const coordText = (mm: number, units: "mm" | "inch", dp: number): string => {
  const v = units === "inch" ? mm / 25.4 : mm;
  let s = (Math.abs(v) < 5e-4 ? 0 : v).toFixed(units === "inch" ? 3 : Math.max(1, Math.min(dp, 3)));
  if (units === "inch") s = s.replace(/^(-?)0\./, "$1.");
  return s;
};
