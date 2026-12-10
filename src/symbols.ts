// ASME Y14.5 dimensioning symbols in callout text (counterbore, countersink, depth), drawn as lines on the sheet: the
// standard PDF fonts have no glyphs for them. Sizes are in units of the text height (em), with the proportions of
// the ASME Y14.5 symbols, where c is the cap height: counterbore an open box 2c wide and c tall, countersink a 90 degree V
// of the same size, depth a stem of height c under a bar of width c, with an open arrowhead 0.75c wide and 0.6c tall.

const C = 0.718; // cap height of Helvetica, em
const SIDE = 0.1; // space on each side of a symbol, em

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
};

/** Advance width of a symbol in em, or undefined for a character that is not one. */
export const symbolAdvance = (ch: string): number | undefined => GLYPHS[ch]?.adv;

/** The strokes of a symbol, em, or undefined for a character that is not one. */
export const symbolStrokes = (ch: string): [number, number][][] | undefined => GLYPHS[ch]?.lines;

export const COUNTERBORE = "⌴";
export const COUNTERSINK = "⌵";
export const DEPTH = "↧";
