// ASME Y14.5 symbols in callout text (counterbore, countersink, depth; position, flatness, perpendicularity, profile of a
// surface and maximum material condition), drawn as lines on the sheet: the
// standard PDF fonts have no glyphs for them. Sizes are in units of the text height (em), with the proportions of
// the ASME Y14.5 symbols, where c is the cap height: counterbore an open box 2c wide and c tall, countersink a 90 degree V
// of the same size, depth a stem of height c under a bar of width c, with an open arrowhead 0.75c wide and 0.6c tall.

const C = 0.718; // cap height of Helvetica, em
const SIDE = 0.1; // space on each side of a symbol, em

/** A circle as a closed polyline of 24 sides. */
const ring = (cx: number, cy: number, r: number): [number, number][] =>
  Array.from({ length: 25 }, (_, i) => [cx + r * Math.cos((i * Math.PI) / 12), cy + r * Math.sin((i * Math.PI) / 12)] as [number, number]);
/** Half a circle over its diameter, as a closed polyline. */
const dome = (cx: number, cy: number, r: number): [number, number][] => [
  ...Array.from({ length: 13 }, (_, i) => [cx + r * Math.cos((i * Math.PI) / 12), cy + r * Math.sin((i * Math.PI) / 12)] as [number, number]),
  [cx + r, cy],
];

/** An arrow from the lower left (x0, 0) to the upper right, 1.2c across, with an open head. */
const arrow = (x0: number): [number, number][][] => {
  const tx = x0 + 1.2 * C;
  const ty = 0.95 * C;
  return [[[x0, 0.05 * C], [tx, ty]], [[tx - 0.5 * C, ty], [tx, ty], [tx, ty - 0.5 * C]]];
};

/** Strokes of a symbol as polylines, (x along the baseline from the start of its advance, y up), em. */
const GLYPHS: Record<string, { adv: number; lines: [number, number][][] }> = {
  // Counterbore and spotface
  "⌴": { adv: 2 * C + 2 * SIDE, lines: [[[SIDE, C], [SIDE, 0], [SIDE + 2 * C, 0], [SIDE + 2 * C, C]]] },
  // Countersink
  "⌵": { adv: 2 * C + 2 * SIDE, lines: [[[SIDE, C], [SIDE + C, 0], [SIDE + 2 * C, C]]] },
  // Depth
  "↧": {
    adv: C + 2 * SIDE,
    lines: [
      [[SIDE, C], [SIDE + C, C]],
      [[SIDE + C / 2, C], [SIDE + C / 2, 0]],
      [[SIDE + C / 2 - 0.375 * C, 0.6 * C], [SIDE + C / 2, 0], [SIDE + C / 2 + 0.375 * C, 0.6 * C]],
    ],
  },
  // Geometric characteristics and modifiers (ASME Y14.5), about the middle of the capitals.
  // Position: a circle 1.5c across with a cross 2c long.
  "⌖": {
    adv: 2 * C + 2 * SIDE,
    lines: [ring(SIDE + C, C / 2, 0.75 * C), [[SIDE, C / 2], [SIDE + 2 * C, C / 2]], [[SIDE + C, -C / 2], [SIDE + C, 1.5 * C]]],
  },
  // Maximum material condition: a circle 1.5c across with an M.
  "Ⓜ": {
    adv: 1.5 * C + 2 * SIDE,
    lines: [
      ring(SIDE + 0.75 * C, C / 2, 0.75 * C),
      [[SIDE + 0.4 * C, 0.15 * C], [SIDE + 0.4 * C, 0.85 * C], [SIDE + 0.75 * C, 0.4 * C], [SIDE + 1.1 * C, 0.85 * C], [SIDE + 1.1 * C, 0.15 * C]],
    ],
  },
  // Flatness: a parallelogram.
  "⏥": {
    adv: 2 * C + 2 * SIDE,
    lines: [[[SIDE, 0.2 * C], [SIDE + 1.5 * C, 0.2 * C], [SIDE + 2 * C, 0.8 * C], [SIDE + 0.5 * C, 0.8 * C], [SIDE, 0.2 * C]]],
  },
  // Perpendicularity: a stem on a base.
  "⟂": {
    adv: 1.5 * C + 2 * SIDE,
    lines: [[[SIDE, 0], [SIDE + 1.5 * C, 0]], [[SIDE + 0.75 * C, 0], [SIDE + 0.75 * C, 1.1 * C]]],
  },
  // Parallelism: two slanted parallel lines.
  "\u2225": {
    adv: 1.5 * C + 2 * SIDE,
    lines: [[[SIDE + 0.1 * C, 0], [SIDE + 0.7 * C, C]], [[SIDE + 0.8 * C, 0], [SIDE + 1.4 * C, C]]],
  },
  // Circular runout: an arrow rising to the right; total runout: two of them.
  "\u2197": { adv: 1.5 * C + 2 * SIDE, lines: arrow(SIDE + 0.1 * C) },
  "\u21d7": { adv: 1.9 * C + 2 * SIDE, lines: [...arrow(SIDE + 0.1 * C), ...arrow(SIDE + 0.5 * C)] },
  // Least material condition: a circle 1.5c across with an L.
  "\u24c1": {
    adv: 1.5 * C + 2 * SIDE,
    lines: [ring(SIDE + 0.75 * C, C / 2, 0.75 * C), [[SIDE + 0.5 * C, 0.85 * C], [SIDE + 0.5 * C, 0.15 * C], [SIDE + 1.0 * C, 0.15 * C]]],
  },
  // Profile of a surface: a half circle closed by its diameter.
  "⌓": { adv: 1.8 * C + 2 * SIDE, lines: [dome(SIDE + 0.9 * C, 0.05 * C, 0.9 * C)] },
};

/** Advance width of a symbol in em, or undefined for a character that is not one. */
export const symbolAdvance = (ch: string): number | undefined => GLYPHS[ch]?.adv;

/** The strokes of a symbol, em, or undefined for a character that is not one. */
export const symbolStrokes = (ch: string): [number, number][][] | undefined => GLYPHS[ch]?.lines;

export const COUNTERBORE = "⌴";
export const COUNTERSINK = "⌵";
export const DEPTH = "↧";
export const POSITION = "⌖";
export const MMC = "Ⓜ";
export const FLATNESS = "⏥";
export const PERPENDICULAR = "⟂";
export const PROFILE = "⌓";
export const PARALLELISM = "\u2225";
export const RUNOUT = "\u2197";
export const TOTAL_RUNOUT = "\u21d7";
export const LMC = "\u24c1";
