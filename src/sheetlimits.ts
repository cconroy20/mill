// The shop limits of the sheet metal check, from Protolabs' published design guidelines.
//
// Source A: https://www.protolabs.com/resources/design-for-sheet-metal-fabrication-toolkit/ (accessed 2026-12-11). The
// sections "Minimum Flange Lengths" and "Placing Features Near Bends" give one table: the minimum flange length, and the
// minimum distance from a feature (a hole or a cut) to a bend, are both k x thickness + bend radius, with k from the
// thickness and the material class:
//
//   thickness (in)   aluminum, copper   CRS, galvanized   stainless steel
//   .024 - .050           3.0               3.5               3.5
//   .060 - .090           2.5               2.75              2.75
//   .100 - .134           2.5               2.5               2.5
//   .160 and over         3.0               3.5               4.0
//
// Source B: https://www.protolabs.com/services/sheet-metal-fabrication/design-guidelines/ (accessed 2026-12-11).
// "Holes and slots should be a minimum of material thickness in diameter." A hole is at least 0.062 in (1.574 mm) from
// the material edge for a material 0.036 in (0.914 mm) thick or thinner, and at least 0.125 in (3.175 mm) for a thicker one.
//
// The sources do not say where a distance to a bend is measured from. The check measures from the bend tangent line, the
// edge of the bend strip in the flat, where the flat part starts.

export type MaterialClass = "aluminum" | "steel" | "stainless";

const ROWS: { from: number; to: number; k: Record<MaterialClass, number> }[] = [
  { from: 0.024, to: 0.05, k: { aluminum: 3.0, steel: 3.5, stainless: 3.5 } },
  { from: 0.06, to: 0.09, k: { aluminum: 2.5, steel: 2.75, stainless: 2.75 } },
  { from: 0.1, to: 0.134, k: { aluminum: 2.5, steel: 2.5, stainless: 2.5 } },
  { from: 0.16, to: Infinity, k: { aluminum: 3.0, steel: 3.5, stainless: 4.0 } },
];

/** The class of a material name: aluminum and copper alloys, carbon and galvanized steels, stainless steels. Others: undefined. */
export function materialClass(name?: string): MaterialClass | undefined {
  if (!name) return undefined;
  if (/stainless/i.test(name)) return "stainless";
  if (/alumin|copper|brass|bronze/i.test(name)) return "aluminum";
  if (/^steel\b|galvani/i.test(name)) return "steel";
  return undefined;
}

/**
 * The factor k for a thickness (mm) and a material. Below the first row, the first row; above the last, the last. A
 * thickness between two rows takes the larger k of the two neighbors. A material outside the classes, or none, takes the
 * largest k in the row (the rows between: of both neighbors).
 */
export function kFactor(t: number, name?: string): number {
  const inch = t / 25.4;
  const cls = materialClass(name);
  const pick = (r: (typeof ROWS)[number]): number => (cls ? r.k[cls] : Math.max(...Object.values(r.k)));
  if (inch <= ROWS[0].to) return pick(ROWS[0]);
  for (let i = 0; i < ROWS.length; i++) {
    if (inch >= ROWS[i].from && inch <= ROWS[i].to) return pick(ROWS[i]);
    const next = ROWS[i + 1];
    if (next && inch > ROWS[i].to && inch < next.from) return Math.max(pick(ROWS[i]), pick(next));
  }
  return pick(ROWS[ROWS.length - 1]);
}

/** The shortest flange, and the least distance from a hole to a bend: k t + r (mm). */
export function protolabsReach(t: number, r: number, name?: string): number {
  return kFactor(t, name) * t + r;
}

/** The least distance (mm) from a hole to the edge of the sheet. */
export function protolabsEdge(t: number): number {
  return t <= 0.914 ? 1.574 : 3.175;
}
