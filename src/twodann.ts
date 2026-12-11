// Dimensions and callouts of a 2D design on a sheet, in the dimension style of the drawing sheets of parts: arrowheads
// 3 mm long, text 4.2 mm high set horizontal in a break of the dimension line, extension lines thin. The sheet is
// in paper millimeters; `P` takes a point of the design to the paper. Pure module.
import type { Profile, SketchDim, V2 } from "./model.ts";
import type { FilePrim } from "./dxf.ts";
import { ARROW_L, ARROW_W, EXT_GAP, EXT_OVER, SHOULDER, TEXT_CLR, TEXT_H, fmtDim } from "./drawing.ts";
import { textWidth } from "./pdf.ts";
import { dimGeometry, isDimension, labelDefault } from "./dimgeom.ts";
import { kindOf, measureDim } from "./sketchdims.ts";

const LAYER = "DIMENSIONS";
const CAPH = 0.718 * TEXT_H;

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: V2): number => Math.hypot(a[0], a[1]);
const unit = (a: V2): V2 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l];
};

function arrow(out: FilePrim[], tip: V2, dir: V2): void {
  const bx = tip[0] - dir[0] * ARROW_L;
  const by = tip[1] - dir[1] * ARROW_L;
  out.push({ t: "tri", pts: [tip, [bx - dir[1] * ARROW_W, by + dir[0] * ARROW_W], [bx + dir[1] * ARROW_W, by - dir[0] * ARROW_W]], layer: LAYER });
}
const line = (out: FilePrim[], a: V2, b: V2): void => void out.push({ t: "line", a, b, layer: LAYER });
/** A label with the middle of its capitals at c. */
const label = (out: FilePrim[], s: string, c: V2): void => void out.push({ t: "text", p: [c[0] - textWidth(s, TEXT_H) / 2, c[1] - CAPH / 2], h: TEXT_H, s, align: "l", layer: LAYER });

/** One straight dimension line between arrow tips a and b, with its label at the middle of a break (or beside, if the line is too short). */
function straight(out: FilePrim[], a: V2, b: V2, text: string, at: V2): void {
  const span = len(sub(b, a));
  const u = unit(sub(b, a));
  const w = textWidth(text, TEXT_H);
  if (span < 2 * ARROW_L + 1) {
    // Too short for arrows inside: they stand outside, pointing in, and the label stands beyond.
    line(out, [a[0] - u[0] * (ARROW_L + 1), a[1] - u[1] * (ARROW_L + 1)], [b[0] + u[0] * (ARROW_L + 1), b[1] + u[1] * (ARROW_L + 1)]);
    arrow(out, a, u);
    arrow(out, b, [-u[0], -u[1]]);
    label(out, text, [b[0] + u[0] * (ARROW_L + 1 + TEXT_CLR) + Math.abs(u[0]) * w / 2, b[1] + u[1] * (ARROW_L + 1 + TEXT_CLR) + Math.abs(u[1]) * CAPH]);
    return;
  }
  arrow(out, a, [-u[0], -u[1]]);
  arrow(out, b, u);
  // The break runs along the line over the label; the label sits where the stored position projects on the line.
  const t = Math.max(0, Math.min(span, (at[0] - a[0]) * u[0] + (at[1] - a[1]) * u[1]));
  const half = (Math.abs(u[0]) * w + Math.abs(u[1]) * CAPH) / 2 + TEXT_CLR;
  const m = Math.max(half, Math.min(span - half, t));
  const P = (s: number): V2 => [a[0] + u[0] * s, a[1] + u[1] * s];
  if (m - half > 0) line(out, a, P(m - half));
  if (m + half < span) line(out, P(m + half), b);
  label(out, text, P(m));
}

/** Points of an arc at paper radius r from angle a0 to a1 (radians), as one arc primitive in degrees. */
function arcPrim(out: FilePrim[], c: V2, r: number, a0: number, a1: number): void {
  const lo = Math.min(a0, a1);
  const hi = Math.max(a0, a1);
  out.push({ t: "arc", c, r, a0: (lo * 180) / Math.PI, a1: (hi * 180) / Math.PI, layer: LAYER });
}

export interface Annot {
  prims: FilePrim[];
  /** How many dimensions and callouts were drawn. */
  count: number;
}

/**
 * The dimensions of the design (distances and angles) and the Ø and R callouts of its shapes, on a sheet at `scale`.
 * Dimensions of shapes on a hidden layer and construction shapes are left out, as are driven values that cannot be measured.
 */
export function annotations(profiles: Profile[], dims: SketchDim[], hidden: (p: Profile) => boolean, P: (q: V2) => V2, scale: number): Annot {
  const out: FilePrim[] = [];
  let count = 0;
  // The pixel scale at which the default label offset is 11 mm of paper: the sketch uses 26 px.
  const ppu = (26 * scale) / 11.3;
  const usable = (d: SketchDim): boolean => {
    const idx: number[] = [];
    for (const a of [d.a, d.b]) if (a.kind === "profile") idx.push(a.index);
    for (const l of [d.la, d.lb]) if (l) idx.push(l.index);
    return idx.every((i) => profiles[i] && !hidden(profiles[i]));
  };
  let lane = 0;
  for (const d of dims) {
    const kind = kindOf(d);
    if (!isDimension(kind) || !usable(d)) continue;
    const v = measureDim(profiles, d);
    if (v === null) continue;
    let def = labelDefault(profiles, d, d.offset ? 1 : ppu, d.offset ? 0 : lane++);
    if (!def) continue;
    if (d.offset) def = [def[0] + d.offset[0], def[1] + d.offset[1]];
    const g = dimGeometry(profiles, d, def, ppu);
    if (!g) continue;
    for (const e of g.ext) {
      // The extension lines run from just off the shape to just past the dimension line, as on a drawing.
      const a = P(e[0]);
      const b = P(e[1]);
      const u = unit(sub(b, a));
      line(out, [a[0] + u[0] * EXT_GAP, a[1] + u[1] * EXT_GAP], [b[0] + u[0] * (EXT_OVER - 1), b[1] + u[1] * (EXT_OVER - 1)]);
    }
    const text = kind === "angle" ? `${fmtDim(Math.abs(v))}°` : fmtDim(Math.abs(v));
    const paren = d.driven ? (s: string) => `(${s})` : (s: string) => s;
    if (g.tips) straight(out, P(g.tips[0]), P(g.tips[1]), paren(text), P(g.label));
    else if (g.arc) {
      const c = P(g.arc.c);
      const r = g.arc.r * scale;
      arcPrim(out, c, r, g.arc.a0, g.arc.a1);
      const tang = (ang: number, sg: number): V2 => [-Math.sin(ang) * sg, Math.cos(ang) * sg];
      const at = (ang: number): V2 => [c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)];
      const fwd = g.arc.a1 >= g.arc.a0 ? 1 : -1;
      arrow(out, at(g.arc.a0), tang(g.arc.a0, -fwd));
      arrow(out, at(g.arc.a1), tang(g.arc.a1, fwd));
      label(out, paren(text), P(g.label));
    }
    count++;
  }
  // Callouts: a leader from the rim at 45 degrees, ending in a shoulder and the text.
  profiles.forEach((p) => {
    if (!p.callout || p.construction || hidden(p)) return;
    let c: V2 | null = null;
    let r = 0;
    if (p.type === "circle") (c = [p.x, p.y]), (r = p.r);
    else if (p.type === "slot") (c = [p.x2, p.y2]), (r = p.r);
    else if (p.type === "rect" && p.cr) (c = [p.x + p.w / 2 - p.cr, p.y + p.h / 2 - p.cr]), (r = p.cr);
    if (!c || !(r > 0)) return;
    const text = p.callout === "d" && p.type !== "rect" ? `Ø${fmtDim(2 * r)}` : `R${fmtDim(r)}`;
    const k = Math.SQRT1_2;
    const rim = P([c[0] + r * k, c[1] + r * k]);
    const bend: V2 = [rim[0] + 8 * k, rim[1] + 8 * k];
    const end: V2 = [bend[0] + SHOULDER, bend[1]];
    arrow(out, rim, [-k, -k]);
    line(out, rim, bend);
    line(out, bend, end);
    out.push({ t: "text", p: [end[0] + 1, end[1] - CAPH / 2], h: TEXT_H, s: text, align: "l", layer: LAYER });
    count++;
  });
  return { prims: out, count };
}
