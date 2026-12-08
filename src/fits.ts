// ISO fit classes (ISO 286): the limits of a size such as 10 H7 or 10 g6. A class is a letter for the position of the
// tolerance zone and a number for its width (the standard tolerance grade, IT). Holes are given in the hole-basis
// system only (H: the lower limit is the size itself); shafts take any of d, e, f, g, h, js, k, m, n, p.
//
// Values are from ISO 286-1:1988 as reproduced in IS 919 (Part 1):1993, the identical Indian adoption: Table 1
// (standard tolerance grades IT5 to IT11) and Table 2 (fundamental deviations of shafts), micrometers, for sizes up
// to 500 mm. Each row covers sizes above the first number and up to and including the second.

/** Upper ends of the size ranges, mm; the first range starts at 0. */
const STEPS = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];

/** Standard tolerance grades IT5 to IT11 for each range, micrometers (Table 1). */
const IT: Record<number, number[]> = {
  5: [4, 5, 6, 8, 9, 11, 13, 15, 18, 20, 23, 25, 27],
  6: [6, 8, 9, 11, 13, 16, 19, 22, 25, 29, 32, 36, 40],
  7: [10, 12, 15, 18, 21, 25, 30, 35, 40, 46, 52, 57, 63],
  8: [14, 18, 22, 27, 33, 39, 46, 54, 63, 72, 81, 89, 97],
  9: [25, 30, 36, 43, 52, 62, 74, 87, 100, 115, 130, 140, 155],
  10: [40, 48, 58, 70, 84, 100, 120, 140, 160, 185, 210, 230, 250],
  11: [60, 75, 90, 110, 130, 160, 190, 220, 250, 290, 320, 360, 400],
};

/** Upper deviation es of shafts d to g, micrometers, for all grades (Table 2). */
const ES: Record<string, number[]> = {
  d: [-20, -30, -40, -50, -65, -80, -100, -120, -145, -170, -190, -210, -230],
  e: [-14, -20, -25, -32, -40, -50, -60, -72, -85, -100, -110, -125, -135],
  f: [-6, -10, -13, -16, -20, -25, -30, -36, -43, -50, -56, -62, -68],
  g: [-2, -4, -5, -6, -7, -9, -10, -12, -14, -15, -17, -18, -20],
};

/** Lower deviation ei of shafts k to p, micrometers (Table 2); k holds for grades IT4 to IT7 and is 0 otherwise. */
const EI: Record<string, number[]> = {
  k: [0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4, 5],
  m: [2, 4, 6, 7, 8, 9, 11, 13, 15, 17, 20, 21, 23],
  n: [4, 8, 10, 12, 15, 17, 20, 23, 27, 31, 34, 37, 40],
  p: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68],
};

/** The classes offered in the drawing dialog: the common hole-basis fits. */
export const FIT_CLASSES = ["H6", "H7", "H8", "H9", "H11", "d9", "e8", "f7", "g6", "h6", "h7", "h9", "h11", "js6", "k6", "m6", "n6", "p6"];

/**
 * The upper and lower deviations of a size in a fit class, mm (upper over lower, as drawn), or a reason the class
 * cannot be given for that size.
 */
export function fitDeviations(size: number, cls: string): { upper: number; lower: number } | string {
  const m = /^(H|d|e|f|g|h|js|k|m|n|p)(\d+)$/.exec(cls.trim());
  if (!m) return `${cls} is not a fit class this program knows (holes H, shafts d to p)`;
  const grade = Number(m[2]);
  if (!IT[grade]) return "Fit classes are given for grades 5 to 11";
  if (!(size > 0) || size > 500) return "Fit classes are given for sizes up to 500 mm";
  const row = STEPS.findIndex((top) => size <= top + 1e-9);
  const it = IT[grade][row];
  const letter = m[1];
  let lo: number;
  let hi: number;
  if (letter === "H") {
    lo = 0;
    hi = it;
  } else if (letter === "h") {
    hi = 0;
    lo = -it;
  } else if (letter === "js") {
    // For js7 to js11 an odd IT value may be rounded to the even number below, so that the deviations are whole
    // micrometers (Table 2, note 2).
    const half = grade >= 7 && it % 2 === 1 ? (it - 1) / 2 : it / 2;
    hi = half;
    lo = -half;
  } else if (ES[letter]) {
    hi = ES[letter][row];
    lo = hi - it;
  } else {
    lo = letter === "k" && (grade < 4 || grade > 7) ? 0 : EI[letter][row];
    hi = lo + it;
  }
  return { upper: hi / 1000, lower: lo / 1000 };
}
