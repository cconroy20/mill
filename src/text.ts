// Text in a sketch: one line of letters in the font of the program (Inter Medium), set by the height of the capital
// letters and centered on a point. The letters are closed outlines of lines and curves; an outline inside another
// (the counter of an o) is a hole. Pure module: no DOM, no kernel.
import { FONT, GLYPHS, KERN } from "./fontdata.ts";
import type { V2 } from "./model.ts";

/** What a text shape needs: the words, the center of the line, the height of a capital letter, the turn in degrees. */
export interface TextSpec {
  text: string;
  x: number;
  y: number;
  size: number;
  rot?: number;
}

/** A segment of an outline: a line, or a quadratic or cubic curve, each ending at p. */
export type TextSeg = { k: "L"; p: V2 } | { k: "Q"; c: V2; p: V2 } | { k: "C"; c1: V2; c2: V2; p: V2 };

/** One closed outline of a letter: where it starts, and its segments (the last ends where it started). */
export interface TextContour {
  start: V2;
  segs: TextSeg[];
}

/** The characters of a text that the font does not hold: each is drawn as a question mark. */
export function missingChars(text: string): string[] {
  return [...new Set([...text].filter((ch) => !GLYPHS[ch]))];
}

/** The outlines of a glyph in font units, y up. */
function glyphContours(d: string): TextContour[] {
  const out: TextContour[] = [];
  const re = /([MLQCZ])([^MLQCZ]*)/g;
  let m: RegExpExecArray | null;
  let cur: TextContour | null = null;
  while ((m = re.exec(d))) {
    const v = m[2].trim() ? m[2].trim().split(/[\s,]+/).map(Number) : [];
    const pt = (k: number): V2 => [v[k], v[k + 1]];
    switch (m[1]) {
      case "M":
        cur = { start: pt(0), segs: [] };
        out.push(cur);
        break;
      case "L":
        cur!.segs.push({ k: "L", p: pt(0) });
        break;
      case "Q":
        cur!.segs.push({ k: "Q", c: pt(0), p: pt(2) });
        break;
      case "C":
        cur!.segs.push({ k: "C", c1: pt(0), c2: pt(2), p: pt(4) });
        break;
      case "Z": {
        // A contour that ends short of its start is closed by a line.
        const last = cur!.segs.length ? cur!.segs[cur!.segs.length - 1].p : cur!.start;
        if (Math.hypot(last[0] - cur!.start[0], last[1] - cur!.start[1]) > 1e-9) cur!.segs.push({ k: "L", p: cur!.start });
        break;
      }
    }
  }
  return out.filter((c) => c.segs.length > 0);
}

interface Layout {
  contours: TextContour[][];
  /** The ink from left to right and from bottom to top, in font units (the line, for spaces alone). */
  x0: number;
  x1: number;
  lo: number;
  hi: number;
}

const cache = new Map<string, Layout>();

/** The outlines of each letter of a line of text in font units, laid out from x = 0 along the baseline, and the ink. */
function layout(text: string): Layout {
  const hit = cache.get(text);
  if (hit) return hit;
  const contours: TextContour[][] = [];
  let x = 0;
  const chars = [...text];
  chars.forEach((ch, k) => {
    const g = GLYPHS[ch] ?? GLYPHS["?"];
    const shift = (q: V2): V2 => [q[0] + x, q[1]];
    contours.push(
      glyphContours(g[1]).map((c) => ({
        start: shift(c.start),
        segs: c.segs.map((s) => (s.k === "L" ? { k: "L", p: shift(s.p) } : s.k === "Q" ? { k: "Q", c: shift(s.c), p: shift(s.p) } : { k: "C", c1: shift(s.c1), c2: shift(s.c2), p: shift(s.p) })),
      })),
    );
    x += g[0] + (k + 1 < chars.length ? KERN[ch + chars[k + 1]] ?? 0 : 0);
  });
  let x0 = Infinity;
  let x1 = -Infinity;
  let lo = Infinity;
  let hi = -Infinity;
  for (const letter of contours) for (const c of letter) for (const q of flatten(c, 4)) {
    x0 = Math.min(x0, q[0]);
    x1 = Math.max(x1, q[0]);
    lo = Math.min(lo, q[1]);
    hi = Math.max(hi, q[1]);
  }
  const out: Layout = isFinite(x0) ? { contours, x0, x1, lo, hi } : { contours, x0: 0, x1: Math.max(x, 1), lo: 0, hi: FONT.capHeight };
  if (cache.size > 200) cache.clear();
  cache.set(text, out);
  return out;
}

/**
 * The outlines of the letters of a text shape in sketch coordinates, one list per letter. The ink of the line is
 * centered along its length on (x, y), and the middle of the capital letters lies on y, before the turn.
 */
export function textContours(p: TextSpec): TextContour[][] {
  const { contours, x0, x1 } = layout(p.text);
  const mid = (x0 + x1) / 2;
  const s = p.size / FONT.capHeight;
  const t = ((p.rot ?? 0) * Math.PI) / 180;
  const cs = Math.cos(t);
  const sn = Math.sin(t);
  const f = (q: V2): V2 => {
    const u = (q[0] - mid) * s;
    const v = (q[1] - FONT.capHeight / 2) * s;
    return [p.x + u * cs - v * sn, p.y + u * sn + v * cs];
  };
  return contours.map((letter) =>
    letter.map((c) => ({
      start: f(c.start),
      segs: c.segs.map((g) => (g.k === "L" ? { k: "L", p: f(g.p) } : g.k === "Q" ? { k: "Q", c: f(g.c), p: f(g.p) } : { k: "C", c1: f(g.c1), c2: f(g.c2), p: f(g.p) })),
    })),
  );
}

/** A contour as a closed run of points, the curves cut into `steps` pieces each (the first point is not repeated). */
export function flatten(c: TextContour, steps = 6): V2[] {
  const pts: V2[] = [c.start];
  let at = c.start;
  for (const g of c.segs) {
    if (g.k === "L") pts.push(g.p);
    else
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        pts.push(
          g.k === "Q"
            ? [u * u * at[0] + 2 * u * t * g.c[0] + t * t * g.p[0], u * u * at[1] + 2 * u * t * g.c[1] + t * t * g.p[1]]
            : [
                u * u * u * at[0] + 3 * u * u * t * g.c1[0] + 3 * u * t * t * g.c2[0] + t * t * t * g.p[0],
                u * u * u * at[1] + 3 * u * u * t * g.c1[1] + 3 * u * t * t * g.c2[1] + t * t * t * g.p[1],
              ],
        );
      }
    at = g.p;
  }
  pts.pop(); // the last point is the start again
  return pts;
}

/** Whether the point q lies inside the closed run of points. */
function inside(pts: V2[], q: V2): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a[1] > q[1] !== b[1] > q[1] && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/**
 * The outlines of a letter with how deep each lies inside the others: 0 for an outer outline, 1 for a hole in it,
 * 2 for an island in a hole. Built in that order, the outlines of even depth add and those of odd depth cut.
 */
export function letterDepths(letter: TextContour[]): { contour: TextContour; depth: number }[] {
  const flat = letter.map((c) => flatten(c));
  return letter
    .map((contour, i) => ({ contour, depth: flat.filter((other, j) => j !== i && inside(other, flat[i][0])).length }))
    .sort((a, b) => a.depth - b.depth);
}

/** The four corners of the box round the ink of the letters, counterclockwise, in sketch coordinates. */
export function textBox(p: TextSpec): V2[] {
  const { x0, x1, lo, hi } = layout(p.text);
  const mid = (x0 + x1) / 2;
  const s = p.size / FONT.capHeight;
  const t = ((p.rot ?? 0) * Math.PI) / 180;
  const cs = Math.cos(t);
  const sn = Math.sin(t);
  return ([[x0, lo], [x1, lo], [x1, hi], [x0, hi]] as V2[]).map((q) => {
    const u = (q[0] - mid) * s;
    const v = (q[1] - FONT.capHeight / 2) * s;
    return [p.x + u * cs - v * sn, p.y + u * sn + v * cs] as V2;
  });
}
