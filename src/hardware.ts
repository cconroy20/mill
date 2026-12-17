// Hardware library: standard screws, nuts, washers and dowel pins as Mill parts made of native features.
// Pure module: no DOM, no kernel.
//
// Every dimension below was copied from the table of the named source, not recalled. Where a source gives a
// range, the comment on the table says which end is used. Threads are not modeled: a screw shank is a plain
// cylinder of the nominal thread diameter, and a nut bore is a plain hole of the same diameter.
import { emptyDocument } from "./model.ts";
import type { Feature, PartDocument, V2, V3 } from "./model.ts";
import { ALL_MATERIALS } from "./materials.ts";

export type HardwareKind = "shcs" | "nut" | "washer" | "pin" | "shcs_in" | "bhcs" | "fhcs" | "bhcs_in" | "fhcs_in";

export interface HardwareFamily {
  kind: HardwareKind;
  label: string;
  /** The standard the part follows. */
  standard: string;
  /** Where the numbers were read. */
  source: string;
  sizes: string[];
  /** Nominal lengths (millimeters) the source lists; a family with no length (nuts, washers) has none, and an empty list means a length is needed but none is suggested. */
  lengths?: number[];
  /** What the model leaves out or assumes. */
  note: string;
  /** Heading of the group the family sits in, in the Type list. */
  group: string;
  /** A shorter name for the Type list, where the label is too wide for the menu; the label still names the parts. */
  menu?: string;
  /** An inch family: the table is in inches and the panel shows the length in inches. Part numbers stay in millimeters. */
  inch?: boolean;
  /** The length the panel offers when it switches to this family from one of the other unit, in millimeters. */
  defaultLength?: number;
}

/** Inches to millimeters, exact by definition. */
const IN = 25.4;

// ISO 4762:2004 (hexagon socket head cap screws), Table 1, sizes M1.6 to M12 (M14 to M36 below). Columns: thread diameter d,
// thread length b (ref.), head diameter dk (max., plain heads), head height k (max.), socket width across
// flats s (nom.), socket depth t (min.).
const SHCS: Record<string, { d: number; b: number; dk: number; k: number; s: number; t: number }> = {
  "M1.6": { d: 1.6, b: 15, dk: 3.0, k: 1.6, s: 1.5, t: 0.7 },
  M2: { d: 2, b: 16, dk: 3.8, k: 2.0, s: 1.5, t: 1 },
  "M2.5": { d: 2.5, b: 17, dk: 4.5, k: 2.5, s: 2, t: 1.1 },
  M3: { d: 3, b: 18, dk: 5.5, k: 3.0, s: 2.5, t: 1.3 },
  M4: { d: 4, b: 20, dk: 7.0, k: 4.0, s: 3, t: 2 },
  M5: { d: 5, b: 22, dk: 8.5, k: 5.0, s: 4, t: 2.5 },
  M6: { d: 6, b: 24, dk: 10.0, k: 6.0, s: 5, t: 3 },
  M8: { d: 8, b: 28, dk: 13.0, k: 8.0, s: 6, t: 4 },
  M10: { d: 10, b: 32, dk: 16.0, k: 10.0, s: 8, t: 5 },
  M12: { d: 12, b: 36, dk: 18.0, k: 12.0, s: 10, t: 6 },
  // M14 and M16 to M36 are not on the page of the 2004 preview; they are read from Table 1 (continued) of ISO
  // 4762:1997, whose M10 and M12 columns agree with the rows above. The standard prints M14 in parentheses, as a
  // size to avoid.
  M14: { d: 14, b: 40, dk: 21.0, k: 14.0, s: 12, t: 7 },
  M16: { d: 16, b: 44, dk: 24.0, k: 16.0, s: 14, t: 8 },
  M20: { d: 20, b: 52, dk: 30.0, k: 20.0, s: 17, t: 10 },
  M24: { d: 24, b: 60, dk: 36.0, k: 24.0, s: 19, t: 12 },
  M30: { d: 30, b: 72, dk: 45.0, k: 30.0, s: 22, t: 15.5 },
  M36: { d: 36, b: 84, dk: 54.0, k: 36.0, s: 27, t: 19 },
};
// ISO 4762:2004, Table 1: the nominal lengths l. The standard makes each thread size in only a part of this list.
const SHCS_LENGTHS = [2.5, 3, 4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200, 220, 240, 260, 280, 300];

// ISO 4032:1999 (hexagon nuts, style 1), Table 1, preferred threads M1.6 to M12. Columns: width across flats s
// (nom. = max.), thickness m (max.).
const NUT: Record<string, { d: number; s: number; m: number }> = {
  "M1.6": { d: 1.6, s: 3.2, m: 1.3 },
  M2: { d: 2, s: 4.0, m: 1.6 },
  "M2.5": { d: 2.5, s: 5.0, m: 2.0 },
  M3: { d: 3, s: 5.5, m: 2.4 },
  M4: { d: 4, s: 7.0, m: 3.2 },
  M5: { d: 5, s: 8.0, m: 4.7 },
  M6: { d: 6, s: 10.0, m: 5.2 },
  M8: { d: 8, s: 13.0, m: 6.8 },
  M10: { d: 10, s: 16.0, m: 8.4 },
  M12: { d: 12, s: 18.0, m: 10.8 },
  // M16 and M20: ISO 4032:2023, Table 1 (M16, product grade A) and Table 2 (M20, product grade B); the M5 to M12
  // columns of that edition equal the rows above.
  M16: { d: 16, s: 24.0, m: 14.8 },
  M20: { d: 20, s: 30.0, m: 18.0 },
};

// ISO 7089 (plain washers, normal series), as tabulated in the JC Fasteners catalog datasheet B6iD02. Columns:
// inside diameter d1 (min.), outside diameter d2 (max.), thickness h (the middle of the min. to max. range).
const WASHER: Record<string, { d1: number; d2: number; h: number }> = {
  "M1.6": { d1: 1.7, d2: 4, h: 0.3 },
  M2: { d1: 2.2, d2: 5, h: 0.3 },
  "M2.5": { d1: 2.7, d2: 6, h: 0.5 },
  M3: { d1: 3.2, d2: 7, h: 0.5 },
  M4: { d1: 4.3, d2: 9, h: 0.8 },
  M5: { d1: 5.3, d2: 10, h: 1.0 },
  M6: { d1: 6.4, d2: 12, h: 1.6 },
  M8: { d1: 8.4, d2: 16, h: 1.6 },
  M10: { d1: 10.5, d2: 20, h: 2.0 },
  M12: { d1: 13, d2: 24, h: 2.5 },
  M16: { d1: 17, d2: 30, h: 3.0 },
  M20: { d1: 21, d2: 37, h: 3.0 },
};

// ISO 8734:1997 (parallel pins of hardened steel: dowel pins), Table 1. Columns: diameter d (tolerance m6),
// end chamfer c (approximate).
const PIN: Record<string, { d: number; c: number }> = {
  "1": { d: 1, c: 0.2 },
  "1.5": { d: 1.5, c: 0.3 },
  "2": { d: 2, c: 0.35 },
  "2.5": { d: 2.5, c: 0.4 },
  "3": { d: 3, c: 0.5 },
  "4": { d: 4, c: 0.63 },
  "5": { d: 5, c: 0.8 },
  "6": { d: 6, c: 1.2 },
  "8": { d: 8, c: 1.6 },
  "10": { d: 10, c: 2 },
  "12": { d: 12, c: 2.5 },
  "16": { d: 16, c: 3 },
  "20": { d: 20, c: 3.5 },
};
// ISO 8734:1997, Table 1: the nominal lengths on the page of the table that the public preview shows. The table
// continues to longer pins on a page that was not available, so any length may be typed.
const PIN_LENGTHS = [3, 4, 5, 6, 8, 10, 12, 14, 16];

// ASME B18.3 inch socket head cap screws, as tabulated in the Unbrako Engineering Guide (SPS Technologies), p. 6,
// "Socket Head Cap Screws, 1960 Series, Dimensions" (Dimensions: ANSI/ASME B18.3). Values are inches, exactly as
// printed; the model multiplies by 25.4. Columns: nominal size, threads per inch UNRC and UNRF (null where the
// series has no such thread), head diameter A (max.), body diameter D (max.), head height H (max.), hex socket size
// J (nom.), key engagement T (min.). Sizes #0 to 1 1/2; the 1-14 UNS special thread is left out. A coarse and a
// fine thread of one size share the head and body.
type InchRow = [size: string, unc: number | null, unf: number, A: number, D: number, H: number, J: number, T: number];
const SHCS_IN_ROWS: InchRow[] = [
  ["#0", null, 80, 0.096, 0.06, 0.06, 0.05, 0.025],
  ["#1", 64, 72, 0.118, 0.073, 0.073, 0.062, 0.031],
  ["#2", 56, 64, 0.14, 0.086, 0.086, 0.078, 0.038],
  ["#3", 48, 56, 0.161, 0.099, 0.099, 0.078, 0.044],
  ["#4", 40, 48, 0.183, 0.112, 0.112, 0.094, 0.051],
  ["#5", 40, 44, 0.205, 0.125, 0.125, 0.094, 0.057],
  ["#6", 32, 40, 0.226, 0.138, 0.138, 0.109, 0.064],
  ["#8", 32, 36, 0.27, 0.164, 0.164, 0.141, 0.077],
  ["#10", 24, 32, 0.312, 0.19, 0.19, 0.156, 0.09],
  ["1/4", 20, 28, 0.375, 0.25, 0.25, 0.188, 0.12],
  ["5/16", 18, 24, 0.469, 0.3125, 0.312, 0.25, 0.151],
  ["3/8", 16, 24, 0.562, 0.375, 0.375, 0.312, 0.182],
  ["7/16", 14, 20, 0.656, 0.4375, 0.437, 0.375, 0.213],
  ["1/2", 13, 20, 0.75, 0.5, 0.5, 0.375, 0.245],
  ["9/16", 12, 18, 0.843, 0.5625, 0.562, 0.438, 0.265],
  ["5/8", 11, 18, 0.938, 0.625, 0.625, 0.5, 0.307],
  ["3/4", 10, 16, 1.125, 0.75, 0.75, 0.625, 0.37],
  ["7/8", 9, 14, 1.312, 0.875, 0.875, 0.75, 0.432],
  ["1", 8, 12, 1.5, 1.0, 1.0, 0.75, 0.495],
  ["1 1/8", 7, 12, 1.688, 1.125, 1.125, 0.875, 0.557],
  ["1 1/4", 7, 12, 1.875, 1.25, 1.25, 0.875, 0.62],
  ["1 3/8", 6, 12, 2.062, 1.375, 1.375, 1.0, 0.682],
  ["1 1/2", 6, 12, 2.25, 1.5, 1.5, 1.0, 0.745],
];
interface InchScrew { tpi: number; A: number; D: number; H: number; J: number; T: number }
/** One entry per thread, coarse before fine: "#10-24", "#10-32". */
const byThread = (rows: InchRow[]): Record<string, InchScrew> =>
  Object.fromEntries(
    rows.flatMap(([size, unc, unf, A, D, H, J, T]) =>
      [unc, unf].filter((tpi): tpi is number => tpi !== null).map((tpi) => [`${size}-${tpi}`, { tpi, A, D, H, J, T }] as [string, InchScrew]),
    ),
  );
const SHCS_IN = byThread(SHCS_IN_ROWS);
// Standard lengths (inches) of inch socket head cap screws #0 to 1 in, from the length increments of the Stanley
// Engineered Fastening Camcar Socket Screw Technical Manual, p. 14: 1/8 to 1/4 by 1/16, 1/4 to 1 by 1/8, 1 to 3 1/2
// by 1/4, 3 1/2 to 7 by 1/2, 7 to 10 by 1. Not every size is made in every length; any length may be typed.
const steps = (from: number, to: number, by: number): number[] => Array.from({ length: Math.round((to - from) / by) }, (_, i) => from + i * by);
const SHCS_IN_LENGTHS = [...steps(0.125, 0.25, 0.0625), ...steps(0.25, 1, 0.125), ...steps(1, 3.5, 0.25), ...steps(3.5, 7, 0.5), ...steps(7, 10, 1), 10].map((l) => +(l * IN).toFixed(4));

// ASME B18.3 inch button head socket cap screws, Unbrako Engineering Guide p. 15, "Button Head Cap Screws,
// Dimensions". Columns as for the cap screws: head diameter A (max.), body diameter D (max.), head height H (max.),
// hex socket size J, socket depth T (min.). Sizes #0 to 5/8.
const BHCS_IN_ROWS: InchRow[] = [
  ["#0", null, 80, 0.114, 0.06, 0.032, 0.035, 0.02],
  ["#1", 64, 72, 0.139, 0.073, 0.039, 0.05, 0.028],
  ["#2", 56, 64, 0.164, 0.086, 0.046, 0.05, 0.028],
  ["#3", 48, 56, 0.188, 0.099, 0.052, 0.0625, 0.035],
  ["#4", 40, 48, 0.213, 0.112, 0.059, 0.0625, 0.035],
  ["#5", 40, 44, 0.238, 0.125, 0.066, 0.0781, 0.044],
  ["#6", 32, 40, 0.262, 0.138, 0.073, 0.0781, 0.044],
  ["#8", 32, 36, 0.312, 0.164, 0.087, 0.0937, 0.052],
  ["#10", 24, 32, 0.361, 0.19, 0.101, 0.125, 0.07],
  ["1/4", 20, 28, 0.437, 0.25, 0.132, 0.1562, 0.087],
  ["5/16", 18, 24, 0.547, 0.3125, 0.166, 0.1875, 0.105],
  ["3/8", 16, 24, 0.656, 0.375, 0.199, 0.2187, 0.122],
  ["1/2", 13, 20, 0.875, 0.5, 0.265, 0.3125, 0.175],
  ["5/8", 11, 18, 1.0, 0.625, 0.331, 0.375, 0.21],
];
const BHCS_IN = byThread(BHCS_IN_ROWS);
// Stanley Camcar Socket Screw Technical Manual, p. 24, button head length increments: 1/8 to 1/4 by 1/16, 1/4 to 1
// by 1/8, 1 to 2 by 1/4.
const BHCS_IN_LENGTHS = [...steps(0.125, 0.25, 0.0625), ...steps(0.25, 1, 0.125), ...steps(1, 2, 0.25), 2].map((l) => +(l * IN).toFixed(4));

// ASME B18.3 inch flat countersunk head socket cap screws, Unbrako Engineering Guide p. 14, "Flat Head Socket
// Screws, Dimensions". Columns: head diameter A (max., to the theoretical sharp corner), body diameter D (max.),
// head height H (reference), hex socket size J (nom.), socket depth T (min.). The head angle is 82 degrees, and the
// table agrees: H = (A - D) / 2 / tan 41 degrees. Sizes #0 to 1.
const FHCS_IN_ROWS: InchRow[] = [
  ["#0", null, 80, 0.138, 0.06, 0.044, 0.035, 0.025],
  ["#1", 64, 72, 0.168, 0.073, 0.054, 0.05, 0.031],
  ["#2", 56, 64, 0.197, 0.086, 0.064, 0.05, 0.038],
  ["#3", 48, 56, 0.226, 0.099, 0.073, 0.0625, 0.044],
  ["#4", 40, 48, 0.255, 0.112, 0.083, 0.0625, 0.055],
  ["#5", 40, 44, 0.281, 0.125, 0.09, 0.0781, 0.061],
  ["#6", 32, 40, 0.307, 0.138, 0.097, 0.0781, 0.066],
  ["#8", 32, 36, 0.359, 0.164, 0.112, 0.0937, 0.076],
  ["#10", 24, 32, 0.411, 0.19, 0.127, 0.125, 0.087],
  ["1/4", 20, 28, 0.531, 0.25, 0.161, 0.1562, 0.111],
  ["5/16", 18, 24, 0.656, 0.3125, 0.198, 0.1875, 0.135],
  ["3/8", 16, 24, 0.781, 0.375, 0.234, 0.2187, 0.159],
  ["7/16", 14, 20, 0.844, 0.4375, 0.234, 0.25, 0.159],
  ["1/2", 13, 20, 0.937, 0.5, 0.251, 0.3125, 0.172],
  ["5/8", 11, 18, 1.188, 0.625, 0.324, 0.375, 0.22],
  ["3/4", 10, 16, 1.438, 0.75, 0.396, 0.5, 0.22],
  ["7/8", 9, 14, 1.688, 0.875, 0.468, 0.5625, 0.248],
  ["1", 8, 12, 1.938, 1.0, 0.54, 0.625, 0.297],
];
const FHCS_IN = byThread(FHCS_IN_ROWS);

/**
 * The numbers of a button or countersunk head, metric or inch, in millimeters: thread or body diameter d, head
 * diameter dk, head height k, socket across flats s, socket depth t.
 */
function headOf(kind: HardwareKind, size: string): { d: number; dk: number; k: number; s: number; t: number } {
  if (kind === "bhcs") return BHCS[size];
  if (kind === "fhcs") return FHCS[size];
  const r = (kind === "bhcs_in" ? BHCS_IN : FHCS_IN)[size];
  return { d: r.D * IN, dk: r.A * IN, k: r.H * IN, s: r.J * IN, t: r.T * IN };
}
const isButton = (kind: HardwareKind): boolean => kind === "bhcs" || kind === "bhcs_in";
const isFlat = (kind: HardwareKind): boolean => kind === "fhcs" || kind === "fhcs_in";

// ISO 7380-1:2022 (hexagon socket button head screws), Table 1, sizes M3 to M16. Columns: thread diameter d (ds,
// max.), head diameter dk (max.), head height k (max.), socket width across flats s (nom.), socket depth t (min.).
const BHCS: Record<string, { d: number; dk: number; k: number; s: number; t: number }> = {
  M3: { d: 3, dk: 5.7, k: 1.65, s: 2, t: 1.04 },
  M4: { d: 4, dk: 7.6, k: 2.2, s: 2.5, t: 1.3 },
  M5: { d: 5, dk: 9.5, k: 2.75, s: 3, t: 1.56 },
  M6: { d: 6, dk: 10.5, k: 3.3, s: 4, t: 2.08 },
  M8: { d: 8, dk: 14, k: 4.4, s: 5, t: 2.6 },
  M10: { d: 10, dk: 17.5, k: 5.5, s: 6, t: 3.12 },
  M12: { d: 12, dk: 21, k: 6.6, s: 8, t: 4.16 },
  M16: { d: 16, dk: 28, k: 8.8, s: 10, t: 5.2 },
};
// ISO 7380:1997, Table 1: the nominal lengths l that the public preview lists for these sizes.
const BHCS_LENGTHS = [6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50];

// ISO 10642:1997 (hexagon socket countersunk head screws), Table 1, preferred sizes M3 to M20 (the non-preferred
// M14 is left out). Columns: thread diameter d (ds, max.), theoretical head diameter dk (max.), head height k
// (max.), socket width across flats s (nom.), socket depth t (min.). The 90 degree cone runs from dk down to d over
// the height k, as the table's numbers agree: k = (dk - d) / 2.
const FHCS: Record<string, { d: number; dk: number; k: number; s: number; t: number }> = {
  M3: { d: 3, dk: 6.72, k: 1.86, s: 2, t: 1.1 },
  M4: { d: 4, dk: 8.96, k: 2.48, s: 2.5, t: 1.5 },
  M5: { d: 5, dk: 11.2, k: 3.1, s: 3, t: 1.9 },
  M6: { d: 6, dk: 13.44, k: 3.72, s: 4, t: 2.2 },
  M8: { d: 8, dk: 17.92, k: 4.96, s: 5, t: 3 },
  M10: { d: 10, dk: 22.4, k: 6.2, s: 6, t: 3.6 },
  M12: { d: 12, dk: 26.88, k: 7.44, s: 8, t: 4.3 },
  M16: { d: 16, dk: 33.6, k: 8.8, s: 10, t: 4.8 },
  M20: { d: 20, dk: 40.32, k: 10.16, s: 12, t: 5.6 },
};
// The lengths table of the preview is not legible, so no length list is offered; any length may be typed.

export const HARDWARE: HardwareFamily[] = [
  {
    kind: "shcs",
    label: "Socket head cap screw",
    menu: "Socket head cap",
    standard: "ISO 4762",
    group: "Metric screws",
    source: "ISO 4762:2004, Table 1 (M14 and M16 to M36: ISO 4762:1997, Table 1, continued)",
    sizes: Object.keys(SHCS),
    lengths: SHCS_LENGTHS,
    note: "Head at the largest plain-head size. The thread is not modeled: the shank is a cylinder of the thread diameter.",
  },
  {
    kind: "shcs_in",
    label: "Inch socket head cap screw",
    menu: "Inch socket head cap",
    standard: "ASME B18.3",
    group: "Inch screws",
    source: "Unbrako Engineering Guide, p. 6, socket head cap screws, 1960 series (ASME B18.3), sizes #0 to 1 1/2 in UNC and UNF (lengths: Stanley Engineered Fastening, Camcar Socket Screw Technical Manual, p. 14)",
    sizes: Object.keys(SHCS_IN),
    lengths: SHCS_IN_LENGTHS,
    inch: true,
    defaultLength: 1 * IN,
    note: "Maximum head diameter and height, maximum body diameter, minimum socket depth. Lengths are in inches. The thread is not modeled: the shank is a cylinder of the body diameter.",
  },
  {
    kind: "nut",
    label: "Hex nut",
    standard: "ISO 4032",
    group: "Nuts, washers and pins",
    source: "ISO 4032:1999, Table 1 (M16 and M20: ISO 4032:2023, Tables 1 and 2)",
    sizes: Object.keys(NUT),
    note: "Largest width across flats and thickness. No chamfers. The thread is not modeled: the bore is the thread diameter.",
  },
  {
    kind: "washer",
    label: "Plain washer",
    standard: "ISO 7089",
    group: "Nuts, washers and pins",
    source: "JC Fasteners datasheet B6iD02 (ISO 7089, normal series)",
    sizes: Object.keys(WASHER),
    note: "Smallest inside diameter, largest outside diameter, middle thickness.",
  },
  {
    kind: "pin",
    label: "Dowel pin",
    standard: "ISO 8734",
    group: "Nuts, washers and pins",
    source: "ISO 8734:1997, Table 1",
    sizes: Object.keys(PIN),
    lengths: PIN_LENGTHS,
    note: "Nominal diameter (the m6 tolerance is not applied), chamfered at both ends. The listed lengths stop at 16 mm; longer pins may be typed.",
  },
  {
    kind: "bhcs",
    label: "Button head socket screw",
    menu: "Button head",
    standard: "ISO 7380-1",
    group: "Metric screws",
    source: "ISO 7380-1:2022, Table 1 (lengths: ISO 7380:1997, Table 1)",
    sizes: Object.keys(BHCS),
    lengths: BHCS_LENGTHS,
    note: "Maximum head diameter and height. The dome is one circular arc from the rim to the top. The socket depth is measured down from the top of the dome. The head sits on z = 0. The length is measured from there. The thread is not modeled.",
  },
  {
    kind: "fhcs",
    label: "Countersunk socket screw",
    menu: "Countersunk",
    standard: "ISO 10642",
    group: "Metric screws",
    source: "ISO 10642:1997, Table 1 (preferred sizes M3 to M20)",
    sizes: Object.keys(FHCS),
    lengths: [],
    note: "Theoretical maximum head diameter with a 90 degree cone. The top face of the head is z = 0. The length is measured from the top. Any length may be typed. The thread is not modeled.",
  },
  {
    kind: "bhcs_in",
    label: "Inch button head socket screw",
    menu: "Inch button head",
    standard: "ASME B18.3",
    group: "Inch screws",
    source: "Unbrako Engineering Guide, p. 15, button head cap screws (ASME B18.3), sizes #0 to 5/8 in UNC and UNF (lengths: Stanley Engineered Fastening, Camcar Socket Screw Technical Manual, p. 24)",
    sizes: Object.keys(BHCS_IN),
    lengths: BHCS_IN_LENGTHS,
    inch: true,
    defaultLength: 0.5 * IN,
    note: "Maximum head diameter and height. The dome is one circular arc from the rim to the top. The head sits on z = 0. The length is measured from there, in inches. The thread is not modeled.",
  },
  {
    kind: "fhcs_in",
    label: "Inch flat head socket screw",
    menu: "Inch flat head",
    standard: "ASME B18.3",
    group: "Inch screws",
    source: "Unbrako Engineering Guide, p. 14, flat head socket screws (ASME B18.3), sizes #0 to 1 in UNC and UNF",
    sizes: Object.keys(FHCS_IN),
    lengths: [],
    inch: true,
    defaultLength: 0.5 * IN,
    note: "Head diameter to the theoretical sharp corner with an 82 degree cone. The top face of the head is z = 0. The length is measured from the top, in inches. Any length may be typed. The thread is not modeled.",
  },
];

export const hardwareFamily = (kind: HardwareKind): HardwareFamily => HARDWARE.find((f) => f.kind === kind)!;

/** The material hardware starts with: its density comes from the material library. The part can be given another. */
const STEEL = "Steel 4140";

const fmt = (v: number): string => String(+v.toFixed(3));

/** The name of a piece of hardware, as the standards write a designation. */
export function hardwareName(kind: HardwareKind, size: string, length?: number): string {
  const f = hardwareFamily(kind);
  if (f.inch) return `${f.label} ${f.standard} ${size} x ${fmt((length ?? 0) / IN)}`;
  if (f.lengths || kind === "fhcs") return `${f.label} ${f.standard} ${size} x ${fmt(length ?? 0)}`;
  return `${f.label} ${f.standard} ${size}`;
}

/** A regular hexagon about the origin with the given width across flats, counterclockwise, two flats parallel to X. */
function hexagon(s: number): V2[] {
  const R = s / Math.sqrt(3);
  return [0, 1, 2, 3, 4, 5].map((k) => [+(R * Math.cos((k * Math.PI) / 3)).toFixed(6), +(R * Math.sin((k * Math.PI) / 3)).toFixed(6)] as V2);
}

/**
 * A standard part as a Mill part document. The axis of the part is Z. A screw has the bearing face of the head
 * at z = 0 with the shank below (a countersunk screw has the top face of the head at z = 0 instead, so that its
 * length is measured from the top); a nut, a washer and a pin sit on z = 0 and rise.
 */
export function hardwareDoc(kind: HardwareKind, size: string, length?: number): PartDocument {
  const family = hardwareFamily(kind);
  if (!family.sizes.includes(size)) throw new Error(`${family.label}: there is no size ${size}`);
  const needsLength = kind !== "nut" && kind !== "washer";
  if (needsLength && !(typeof length === "number" && isFinite(length) && length > 0)) throw new Error(`${family.label}: enter a length`);
  const doc = emptyDocument(hardwareName(kind, size, length));
  const steel = ALL_MATERIALS.find((m) => m.name === STEEL);
  if (steel) doc.material = { name: steel.name, density: steel.density };
  // Half outlines are drawn on the XZ plane (x across, y up the axis) and turned about the vertical axis.
  const turned = (pts: V2[]): Feature[] => [
    { id: "hw_sk1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "poly", pts }] },
    { id: "hw_rv1", type: "revolve", name: "Revolve 1", sketch: "hw_sk1", axis: "y", angle: 360, op: "add" },
  ];
  const hexSocket = (id: string, s: number, depth: number, top: number): Feature[] => [
    { id: `hw_sk${id}`, type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY", offset: top }, profiles: [{ type: "poly", pts: hexagon(s) }] },
    { id: `hw_ex${id}`, type: "extrude", name: "Socket", sketch: `hw_sk${id}`, distance: depth, op: "cut" },
  ];
  if (kind === "shcs_in") {
    const t = SHCS_IN[size];
    const L = length!;
    const [d, dk, k, s, depth] = [t.D, t.A, t.H, t.J, t.T].map((v) => v * IN);
    doc.features = [...turned([[0, -L], [d / 2, -L], [d / 2, 0], [dk / 2, 0], [dk / 2, k], [0, k]]), ...hexSocket("2", s, depth, k)];
  } else if (isButton(kind)) {
    const t = headOf(kind, size);
    const L = length!;
    // A dome: one circular arc from the rim of the bearing face to the top of the head on the axis.
    const R = t.dk / 2;
    const rho = (R * R + t.k * t.k) / (2 * t.k);
    const bulge = Math.tan(Math.atan2(R, rho - t.k) / 4);
    doc.features = [
      { id: "hw_sk1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "poly", pts: [[0, -L], [t.d / 2, -L], [t.d / 2, 0], [R, 0], [0, t.k]], bulge: [0, 0, 0, bulge, 0] }] },
      { id: "hw_rv1", type: "revolve", name: "Revolve 1", sketch: "hw_sk1", axis: "y", angle: 360, op: "add" },
      ...hexSocket("2", t.s, t.t, t.k),
    ];
  } else if (isFlat(kind)) {
    const t = headOf(kind, size);
    const L = length!;
    // A length at or below the head height leaves only a cone cut off at the bottom.
    const outline: V2[] = L > t.k ? [[0, -L], [t.d / 2, -L], [t.d / 2, -t.k], [t.dk / 2, 0], [0, 0]] : [[0, -L], [t.dk / 2 - L, -L], [t.dk / 2, 0], [0, 0]];
    doc.features = [...turned(outline), ...hexSocket("2", t.s, Math.min(t.t, L), 0)];
  } else if (kind === "shcs") {
    const t = SHCS[size];
    const L = length!;
    doc.features = [
      ...turned([[0, -L], [t.d / 2, -L], [t.d / 2, 0], [t.dk / 2, 0], [t.dk / 2, t.k], [0, t.k]]),
      { id: "hw_sk2", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY", offset: t.k }, profiles: [{ type: "poly", pts: hexagon(t.s) }] },
      { id: "hw_ex2", type: "extrude", name: "Socket", sketch: "hw_sk2", distance: t.t, op: "cut" },
    ];
  } else if (kind === "nut") {
    const t = NUT[size];
    doc.features = [
      { id: "hw_sk1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "poly", pts: hexagon(t.s) }] },
      { id: "hw_ex1", type: "extrude", name: "Extrude 1", sketch: "hw_sk1", distance: t.m, op: "add" },
      { id: "hw_sk2", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY", offset: t.m }, profiles: [{ type: "circle", x: 0, y: 0, r: t.d / 2 }] },
      { id: "hw_ex2", type: "extrude", name: "Bore", sketch: "hw_sk2", distance: t.m, op: "cut", throughAll: true },
    ];
  } else if (kind === "washer") {
    const t = WASHER[size];
    doc.features = turned([[t.d1 / 2, 0], [t.d2 / 2, 0], [t.d2 / 2, t.h], [t.d1 / 2, t.h]]);
  } else {
    const t = PIN[size];
    const L = length!;
    const r = t.d / 2;
    // A short pin keeps a land between the chamfers.
    const c = Math.min(t.c, 0.25 * L, 0.5 * r);
    doc.features = turned([[0, 0], [r - c, 0], [r, c], [r, L - c], [r - c, L], [0, L]]);
  }
  return doc;
}

/** Numbers of one size for display: the main dimensions with their labels, in millimeters (inch families too). */
export function hardwareDims(kind: HardwareKind, size: string): [string, number][] {
  if (kind === "shcs_in") {
    const t = SHCS_IN[size];
    return t ? [["Head diameter", t.A * IN], ["Head height", t.H * IN], ["Socket across flats", t.J * IN], ["Body diameter", t.D * IN]].map(([l, v]) => [l, +(v as number).toFixed(4)] as [string, number]) : [];
  }
  if (isButton(kind) || isFlat(kind)) {
    if (!hardwareFamily(kind).sizes.includes(size)) return [];
    const t = headOf(kind, size);
    return [["Head diameter", t.dk], ["Head height", t.k], ["Socket across flats", t.s], ["Socket depth", t.t]].map(([l, v]) => [l, +(v as number).toFixed(4)] as [string, number]);
  }
  if (kind === "shcs") {
    const t = SHCS[size];
    return t ? [["Head diameter", t.dk], ["Head height", t.k], ["Socket across flats", t.s], ["Thread length", t.b]] : [];
  }
  if (kind === "nut") {
    const t = NUT[size];
    return t ? [["Across flats", t.s], ["Thickness", t.m]] : [];
  }
  if (kind === "washer") {
    const t = WASHER[size];
    return t ? [["Inside diameter", t.d1], ["Outside diameter", t.d2], ["Thickness", t.h]] : [];
  }
  const t = PIN[size];
  return t ? [["Diameter", t.d], ["End chamfer", t.c]] : [];
}

/**
 * How a piece of hardware sits in a hole, in the coordinates of the part: the flat face that meets the part
 * (a point on the face and its outward normal), whether that face ends up level with the face of the part
 * (a pin, flush) or lying on the face (a head, a washer, a nut), the diameter that cannot pass a narrower bore,
 * and the radius of the round face that is lined up with the hole.
 */
export function hardwareSeat(kind: HardwareKind, size: string, length?: number): { plane: { p: V3; n: V3 }; flush: boolean; head: number; round: number } {
  if (kind === "shcs") return { plane: { p: [0, 0, 0], n: [0, 0, -1] }, flush: false, head: SHCS[size].dk, round: SHCS[size].d / 2 };
  if (kind === "shcs_in") return { plane: { p: [0, 0, 0], n: [0, 0, -1] }, flush: false, head: SHCS_IN[size].A * IN, round: (SHCS_IN[size].D * IN) / 2 };
  if (isButton(kind)) return { plane: { p: [0, 0, 0], n: [0, 0, -1] }, flush: false, head: headOf(kind, size).dk, round: headOf(kind, size).d / 2 };
  // A countersunk screw ends level with the face around the hole, as a pin does: its top face is at z = 0.
  if (isFlat(kind)) return { plane: { p: [0, 0, 0], n: [0, 0, 1] }, flush: true, head: headOf(kind, size).dk, round: headOf(kind, size).d / 2 };
  if (kind === "nut") return { plane: { p: [0, 0, 0], n: [0, 0, -1] }, flush: false, head: (NUT[size].s * 2) / Math.sqrt(3), round: NUT[size].d / 2 };
  if (kind === "washer") return { plane: { p: [0, 0, 0], n: [0, 0, -1] }, flush: false, head: WASHER[size].d2, round: WASHER[size].d1 / 2 };
  // A pin stops level with the mouth of the bore that the pin fills: a bore up to a tenth of a millimeter over.
  return { plane: { p: [0, 0, length ?? 0], n: [0, 0, 1] }, flush: true, head: PIN[size].d + 0.1, round: PIN[size].d / 2 };
}

/** The diameter that goes through the hole: the thread of a screw, a nut or a washer, or the pin. */
export function hardwareDiameter(kind: HardwareKind, size: string): number {
  if (kind === "shcs_in") return SHCS_IN[size].D * IN;
  if (isButton(kind) || isFlat(kind)) return headOf(kind, size).d;
  return kind === "shcs" ? SHCS[size].d : kind === "nut" ? NUT[size].d : kind === "pin" ? PIN[size].d : NUT[size]?.d ?? WASHER[size].d1;
}

/**
 * The size of a family for a bore of the given diameter: the largest thread that passes through the bore, or
 * the pin of the nearest diameter that is not larger than the bore. Null if every size is too large.
 */
export function sizeForBore(kind: HardwareKind, bore: number): string | null {
  const sizes = hardwareFamily(kind).sizes.filter((z) => hardwareDiameter(kind, z) <= bore + 0.011);
  return sizes.length ? sizes.reduce((a, b) => (hardwareDiameter(kind, b) > hardwareDiameter(kind, a) ? b : a)) : null;
}

/** A short word for each family, for narrow lists: "Cap screw M4 x 12" in place of the full designation. */
const SHORT: Record<HardwareKind, string> = { shcs: "Cap screw", shcs_in: "Cap screw", bhcs: "Button screw", bhcs_in: "Button screw", fhcs: "Flat screw", fhcs_in: "Flat screw", nut: "Nut", washer: "Washer", pin: "Pin" };

/**
 * The short name of a hardware part for a narrow list, or null if the part did not come from the library (or was
 * renamed). `source` is the standard the part was added with.
 */
export function hardwareShortName(name: string, source: string | undefined): string | null {
  const family = libraryFamily(name, source);
  return family ? `${SHORT[family.kind]} ${name.slice(family.label.length + family.standard.length + 2)}` : null;
}

/** The size of a hardware part from the library ("M4 x 10", "1/4-20 x 0.75"), or null as for hardwareShortName. */
export function hardwareSize(name: string, source: string | undefined): string | null {
  const family = libraryFamily(name, source);
  return family ? name.slice(family.label.length + family.standard.length + 2) : null;
}

/** The family of a hardware part added from the library under its own name, or undefined. */
function libraryFamily(name: string, source: string | undefined): HardwareFamily | undefined {
  return HARDWARE.find((f) => f.standard === source && name.startsWith(`${f.label} ${f.standard} `));
}
