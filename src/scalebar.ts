// The scale bar of a scaled model: a flat bar that prints beside the pieces. A band along the bar is marked off in equal
// parts by raised blocks; letters below the band give the length the band stands for at full size, and the scale. The
// length is a round number (1, 2 or 5 times a power of ten, in meters and millimeters, or in inches and feet), the
// longest whose band at the scale of the model fits in the share of the bed's width asked for. Like a piece of the
// model, the bar is one mesh of closed shells that overlap (the plate, the blocks, the letters), which the slicer
// joins. Pure module.

import { ShapeUtils, Vector2 } from "three";
import { letterDepths, flatten, textBox, textContours } from "./text.ts";
import type { V2, V3 } from "./model.ts";
import { inPolygon } from "./model.ts";
import type { Mesh } from "./printcheck.ts";

/**
 * The sizes of the bar at the model, mm. The plate is 2 mm thick (ten layers of 0.2 mm). The band is 5 mm wide, with
 * blocks and edges raised 1 mm; the edges are 0.8 mm wide (the thinnest wall that prints reliably,
 * PRINT_DEFAULTS.minWall). The letters are 5 mm high (the height of a capital) and raised 0.6 mm (three layers). The
 * margins are 3 mm. The raised shapes reach 0.4 mm down into the plate, so that the slicer joins the shapes to the
 * plate. Conventions of this program.
 */
const PLATE = 2;
const BAND = 5;
const RAISE = 1;
const EDGE = 0.8;
const LETTER = 5;
const INK = 0.6;
const MARGIN = 3;
const SINK = 0.4;
/** The space between the band and the letters below it. */
const SPACE = 2.5;

export interface ScaleBar {
  /** The length the band stands for at full size, mm, and as written on the bar ("1 m", "500 mm", "2 ft"). */
  full: number;
  label: string;
  /** The length of the band at the model, mm, and the number of equal parts it is marked off in. */
  length: number;
  parts: number;
}

/** The round lengths a bar may stand for, shortest first, mm at full size, with the label and the parts of each. */
function roundLengths(unit: "mm" | "in"): { full: number; label: string; parts: number }[] {
  const out: { full: number; label: string; parts: number }[] = [];
  if (unit === "in") {
    for (const v of [1, 2, 5]) out.push({ full: v * 25.4, label: `${v} in`, parts: v === 5 ? 5 : 4 });
    for (let k = 0; k <= 4; k++)
      for (const lead of [1, 2, 5]) {
        const v = lead * 10 ** k;
        // A foot in four parts of 3 inches; two feet in four of 6 inches; five in five.
        out.push({ full: v * 304.8, label: `${v} ft`, parts: lead === 5 ? 5 : 4 });
      }
    return out;
  }
  for (let k = 0; k <= 7; k++)
    for (const lead of [1, 2, 5]) {
      const v = lead * 10 ** k;
      out.push({ full: v, label: v >= 1000 ? `${v / 1000} m` : `${v} mm`, parts: lead === 2 ? 4 : 5 });
    }
  return out;
}

/**
 * The scale bar of a model at `scale` (mm of the model for each mm at full size): the longest round length whose band
 * is no longer than `room` at the model and whose plate fits in `fit` (the width of the bed less its edges). Null where
 * no round length fits.
 */
export function scaleBar(scale: number, room: number, fit: number, unit: "mm" | "in", ratio: string): ScaleBar | null {
  let best: ScaleBar | null = null;
  for (const r of roundLengths(unit)) {
    const length = r.full * scale;
    if (length > room || length + 2 * barPad(r.label) > fit) break;
    best = { ...r, length };
  }
  return best;
}

/** Half the width of a text in the letters of the bar. */
function halfWidth(text: string): number {
  const b = textBox({ text, x: 0, y: 0, size: LETTER });
  return (b[1][0] - b[0][0]) / 2;
}

/** The plate reaches this far past each end of the band: half of the wider label at an end, and a margin. */
function barPad(label: string): number {
  return Math.max(halfWidth("0"), halfWidth(label)) + MARGIN;
}

/**
 * The mesh of the bar, flat on the bed with its corner at the origin, and its size along X, Y and Z. `ratio` is the
 * scale as written ("1:7.5").
 */
export function scaleBarMesh(bar: ScaleBar, ratio: string): { mesh: Mesh; size: V3 } {
  const P: number[] = [];
  const I: number[] = [];
  const L = bar.length;
  const pad = barPad(bar.label);
  // The scale goes between the labels at the ends where it clears them by a margin, else on a line of its own below.
  const apart = L / 2 >= halfWidth(ratio) + Math.max(halfWidth("0"), halfWidth(bar.label)) + MARGIN;
  const depth = MARGIN + (apart ? 0 : LETTER + SPACE) + LETTER + SPACE + BAND + MARGIN;
  // The plate, then the band along the top edge: its edges, its ends, and every other part filled.
  box([-pad, 0, 0], [L + pad, depth, PLATE], P, I);
  const y0 = depth - MARGIN - BAND;
  const y1 = depth - MARGIN;
  const z0 = PLATE - SINK;
  const z1 = PLATE + RAISE;
  box([0, y0, z0], [L, y0 + EDGE, z1], P, I);
  box([0, y1 - EDGE, z0], [L, y1, z1], P, I);
  box([0, y0, z0], [EDGE, y1, z1], P, I);
  box([L - EDGE, y0, z0], [L, y1, z1], P, I);
  for (let k = 0; k < bar.parts; k += 2) box([(k * L) / bar.parts, y0, z0], [((k + 1) * L) / bar.parts, y1, z1], P, I);
  // The labels below the band: 0 at the start, the length at the end, the scale in the middle.
  const y = y0 - SPACE - LETTER / 2;
  for (const [text, x, at] of [["0", 0, y], [bar.label, L, y], [ratio, L / 2, apart ? y : MARGIN + LETTER / 2]] as [string, number, number][]) letters(text, x, at, PLATE - SINK, PLATE + INK, P, I);
  // The corner at the origin.
  for (let i = 0; i < P.length; i += 3) P[i] += pad;
  return { mesh: { positions: Float32Array.from(P), indices: Uint32Array.from(I) }, size: [L + 2 * pad, depth, PLATE + RAISE] };
}

/** A box from lo to hi, its triangles facing out, its corners shared. */
function box(lo: V3, hi: V3, P: number[], I: number[]): void {
  const base = P.length / 3;
  for (let i = 0; i < 8; i++) P.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
  for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) I.push(base + a, base + b, base + c, base + a, base + c, base + d);
}

/** The signed area of a closed run of points: positive counterclockwise. */
function area(pts: V2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/**
 * A closed run of points less the points that lie on a neighbor or on the line between the two neighbors. The
 * triangulation would drop such a point, leaving the walls of a letter there without a cap.
 */
function clean(pts: V2[], tol: number): V2[] {
  let out = pts.slice();
  for (let changed = true; changed && out.length > 3; ) {
    changed = false;
    const next: V2[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = next.length ? next[next.length - 1] : out[out.length - 1];
      const p = out[i];
      const b = out[(i + 1) % out.length];
      const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (Math.hypot(p[0] - a[0], p[1] - a[1]) < tol || Math.abs(cross) <= tol * Math.max(len, tol)) {
        changed = true;
        continue;
      }
      next.push(p);
    }
    out = next;
  }
  return out;
}

/** The letters of a text, centered on (x, y) along the line, raised from z0 to z1: one closed prism for each outline and its holes. */
function letters(text: string, x: number, y: number, z0: number, z1: number, P: number[], I: number[]): void {
  for (const letter of textContours({ text, x, y, size: LETTER })) {
    const rings = letterDepths(letter).map(({ contour, depth }) => ({ pts: clean(flatten(contour, 8), 1e-4), depth }));
    for (const outer of rings) {
      if (outer.depth % 2 || outer.pts.length < 3) continue;
      const holes = rings.filter((r) => r.depth === outer.depth + 1 && r.pts.length >= 3 && inPolygon(outer.pts, r.pts[0]));
      prism([outer.pts, ...holes.map((h) => h.pts)], z0, z1, P, I);
    }
  }
}

/** A prism from z0 to z1 over an outline (the first ring) with holes (the others). */
function prism(rings: V2[][], z0: number, z1: number, P: number[], I: number[]): void {
  // The outline counterclockwise, the holes clockwise: the walls then face out of the solid.
  const runs = rings.map((r, k) => ((area(r) > 0) === (k === 0) ? r : r.slice().reverse()));
  const pts = runs.flat();
  const n = pts.length;
  const base = P.length / 3;
  for (const z of [z0, z1]) for (const p of pts) P.push(p[0], p[1], z);
  const tris = ShapeUtils.triangulateShape(runs[0].map((p) => new Vector2(p[0], p[1])), runs.slice(1).map((r) => r.map((p) => new Vector2(p[0], p[1]))));
  for (let [a, b, c] of tris) {
    if ((pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]) < 0) [b, c] = [c, b];
    I.push(base + n + a, base + n + b, base + n + c);
    I.push(base + a, base + c, base + b);
  }
  let at = 0;
  for (const r of runs) {
    for (let k = 0; k < r.length; k++) {
      const a = base + at + k, b = base + at + ((k + 1) % r.length);
      I.push(a, b, b + n, a, b + n, a + n);
    }
    at += r.length;
  }
}
