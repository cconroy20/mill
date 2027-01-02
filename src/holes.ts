// Standard hole data for the Hole tool, and the pure helpers that turn a hole feature into
// a drill profile and drawing callouts. Every number in the tables below was read from the
// source named in that block's `source` string during development; none is typed from memory.
// Sizes without a confirmed source are left out (M2, M2.5, #0 to #3, #5, 9/16 and larger).

import type { HoleFeature, HoleFit, HoleKind, V2, V3 } from "./model.ts";
import { COUNTERBORE, COUNTERSINK, DEPTH } from "./symbols.ts";

export interface HoleSize {
  id: string;
  label: string;
  thread: string; // designation for the drawing callout
  nominal: number; // major diameter, mm
  clearance: Partial<Record<HoleFit, number>>; // mm
  tapDrill: number; // mm
  cboreDia: number; // socket head cap screw counterbore, mm
  cboreDepth: number; // flush with the head: maximum head height, mm
  cskDia: number; // flat countersunk (socket) head, theoretically sharp head diameter, mm
}

export interface HoleStandard {
  id: "iso" | "inch";
  name: string;
  fits: HoleFit[];
  cskAngle: number; // included angle, degrees
  source: Record<"clearance" | "counterbore" | "countersink" | "tap", string>;
  sizes: HoleSize[];
}

const IN = 25.4;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

const ISO_SOURCE = {
  clearance:
    "ISO 273:1979 Fasteners, clearance holes for bolts and screws, Table, fine (H12), medium (H13) and coarse (H14) series; read in the identical Indian Standard IS 1821:1987 (law.resource.org/pub/in/bis/S01/is.1821.1987.pdf)",
  counterbore:
    "Diameters: DIN 974-1 counterbores for ISO 4762 screws as tabulated in the Noramark counterbore chart (noramark.com/resources/charts/counterbore-dimensions), which attributes the diameters to DIN 974-1; the standard was not available. Depths: maximum head height k of ISO 4762:2004 Table 1 (iteh.ai sample copy), flush with the head, no extra clearance",
  countersink:
    "ISO 10642 socket countersunk head screws, theoretically sharp head diameter dk max and 90 degree angle, as reproduced by fasten.it (DIN EN ISO 10642, 02/2020 edition table)",
  tap: "Metric coarse thread tap drills as DIN 336 and ISO 2306 list (M12: 10.2 mm). M3 to M10 agree with the LittleMachineShop.com Metric Tap and Clearance Drill Sizes chart, which gives 10.30 mm for M12, a 75 percent thread",
};

const INCH_SOURCE = {
  clearance:
    "Unbrako Engineering Guide (SPS Technologies), p. 82, Drill and Counterbore Sizes for socket head cap screws (the drill sizes of the ASME B18.3 appendix), close and normal fit decimal columns, sizes #0 to 1. Loose fit is not given there and is not offered",
  counterbore:
    "Diameters: Unbrako Engineering Guide, p. 82, counterbore diameter X. Depths: maximum head height H of the socket head cap screw, Unbrako Engineering Guide p. 6, which equals the nominal diameter; flush with the head",
  countersink:
    "Unbrako Engineering Guide, p. 14, flat head socket screws (ASME B18.3): head diameter A, maximum to the theoretical sharp corner, and the 82 degree head angle",
  tap: "75 percent thread tap drill, UNC and UNF, from the LittleMachineShop.com Tap and Clearance Drill Sizes chart (imperial), the column for aluminum, brass and plastics",
};

interface IsoRow {
  d: number;
  pitch: number;
  fine: number;
  medium: number;
  coarse: number;
  cb: number;
  cbDepth: number;
  tap: number;
  csk: number;
}
// d, pitch, ISO 273 fine / medium / coarse, counterbore dia, counterbore depth (k max), tap drill, ISO 10642 dk
const ISO_ROWS: IsoRow[] = [
  { d: 3, pitch: 0.5, fine: 3.2, medium: 3.4, coarse: 3.6, cb: 6.5, cbDepth: 3, tap: 2.5, csk: 6.72 },
  { d: 4, pitch: 0.7, fine: 4.3, medium: 4.5, coarse: 4.8, cb: 8, cbDepth: 4, tap: 3.3, csk: 8.96 },
  { d: 5, pitch: 0.8, fine: 5.3, medium: 5.5, coarse: 5.8, cb: 10, cbDepth: 5, tap: 4.2, csk: 11.2 },
  { d: 6, pitch: 1, fine: 6.4, medium: 6.6, coarse: 7, cb: 11, cbDepth: 6, tap: 5, csk: 13.44 },
  { d: 8, pitch: 1.25, fine: 8.4, medium: 9, coarse: 10, cb: 15, cbDepth: 8, tap: 6.8, csk: 17.92 },
  { d: 10, pitch: 1.5, fine: 10.5, medium: 11, coarse: 12, cb: 18, cbDepth: 10, tap: 8.5, csk: 22.4 },
  { d: 12, pitch: 1.75, fine: 13, medium: 13.5, coarse: 14.5, cb: 20, cbDepth: 12, tap: 10.2, csk: 26.88 },
];

interface InchRow {
  size: string; // as the size is written: #10, 1/4, 1
  d: number; // nominal, inches
  unc: number | null; // threads per inch; null where the series has no thread of that size
  unf: number;
  close: number; // inches
  normal: number;
  cb: number;
  tapUnc: number | null;
  tapUnf: number;
  csk: number;
}
// Unbrako p. 82 close and normal drills and counterbore X; the 75 percent tap drill of the chart for each thread;
// Unbrako p. 14 flat head A.
const INCH_ROWS: InchRow[] = [
  { size: "#0", d: 0.06, unc: null, unf: 80, close: 0.067, normal: 0.073, cb: 1 / 8, tapUnc: null, tapUnf: 0.0469, csk: 0.138 },
  { size: "#1", d: 0.073, unc: 64, unf: 72, close: 0.081, normal: 0.089, cb: 5 / 32, tapUnc: 0.0595, tapUnf: 0.0595, csk: 0.168 },
  { size: "#2", d: 0.086, unc: 56, unf: 64, close: 0.0937, normal: 0.1065, cb: 3 / 16, tapUnc: 0.07, tapUnf: 0.07, csk: 0.197 },
  { size: "#3", d: 0.099, unc: 48, unf: 56, close: 0.1065, normal: 0.12, cb: 7 / 32, tapUnc: 0.0785, tapUnf: 0.082, csk: 0.226 },
  { size: "#4", d: 0.112, unc: 40, unf: 48, close: 0.125, normal: 0.136, cb: 7 / 32, tapUnc: 0.089, tapUnf: 0.0935, csk: 0.255 },
  { size: "#5", d: 0.125, unc: 40, unf: 44, close: 0.1406, normal: 0.154, cb: 1 / 4, tapUnc: 0.1015, tapUnf: 0.104, csk: 0.281 },
  { size: "#6", d: 0.138, unc: 32, unf: 40, close: 0.154, normal: 0.1695, cb: 9 / 32, tapUnc: 0.1065, tapUnf: 0.113, csk: 0.307 },
  { size: "#8", d: 0.164, unc: 32, unf: 36, close: 0.18, normal: 0.1935, cb: 5 / 16, tapUnc: 0.136, tapUnf: 0.136, csk: 0.359 },
  { size: "#10", d: 0.19, unc: 24, unf: 32, close: 0.2055, normal: 0.221, cb: 3 / 8, tapUnc: 0.1495, tapUnf: 0.159, csk: 0.411 },
  { size: "1/4", d: 0.25, unc: 20, unf: 28, close: 0.2656, normal: 0.2812, cb: 7 / 16, tapUnc: 0.201, tapUnf: 0.213, csk: 0.531 },
  { size: "5/16", d: 0.3125, unc: 18, unf: 24, close: 0.3281, normal: 0.3437, cb: 17 / 32, tapUnc: 0.257, tapUnf: 0.272, csk: 0.656 },
  { size: "3/8", d: 0.375, unc: 16, unf: 24, close: 0.3906, normal: 0.4062, cb: 5 / 8, tapUnc: 0.3125, tapUnf: 0.332, csk: 0.781 },
  { size: "7/16", d: 0.4375, unc: 14, unf: 20, close: 0.4531, normal: 0.4687, cb: 23 / 32, tapUnc: 0.368, tapUnf: 0.3906, csk: 0.844 },
  { size: "1/2", d: 0.5, unc: 13, unf: 20, close: 0.5156, normal: 0.5312, cb: 13 / 16, tapUnc: 0.4219, tapUnf: 0.4531, csk: 0.937 },
  { size: "5/8", d: 0.625, unc: 11, unf: 18, close: 0.6406, normal: 0.6562, cb: 1, tapUnc: 0.5312, tapUnf: 0.5781, csk: 1.188 },
  { size: "3/4", d: 0.75, unc: 10, unf: 16, close: 0.7656, normal: 0.7812, cb: 1 + 3 / 16, tapUnc: 0.6562, tapUnf: 0.6875, csk: 1.438 },
  { size: "7/8", d: 0.875, unc: 9, unf: 14, close: 0.8906, normal: 0.9062, cb: 1 + 3 / 8, tapUnc: 0.7656, tapUnf: 0.8125, csk: 1.688 },
  { size: "1", d: 1, unc: 8, unf: 12, close: 1.0156, normal: 1.0312, cb: 1 + 5 / 8, tapUnc: 0.875, tapUnf: 0.9219, csk: 1.938 },
];

/** One hole size per thread, coarse before fine: #10-24 UNC, then #10-32 UNF. */
interface InchThread {
  row: InchRow;
  tpi: number;
  series: "UNC" | "UNF";
  tap: number;
}
const INCH_THREADS: InchThread[] = INCH_ROWS.flatMap((row) => [
  ...(row.unc !== null && row.tapUnc !== null ? [{ row, tpi: row.unc, series: "UNC" as const, tap: row.tapUnc }] : []),
  { row, tpi: row.unf, series: "UNF" as const, tap: row.tapUnf },
]);

export const HOLE_STANDARDS: HoleStandard[] = [
  {
    id: "iso",
    name: "ISO metric",
    fits: ["close", "normal", "loose"],
    cskAngle: 90,
    source: ISO_SOURCE,
    sizes: ISO_ROWS.map((r) => ({
      id: `M${r.d}`,
      label: `M${r.d}`,
      thread: `M${r.d}x${r.pitch}`,
      nominal: r.d,
      clearance: { close: r.fine, normal: r.medium, loose: r.coarse },
      tapDrill: r.tap,
      cboreDia: r.cb,
      cboreDepth: r.cbDepth,
      cskDia: r.csk,
    })),
  },
  {
    id: "inch",
    name: "Inch (Unified)",
    fits: ["close", "normal"],
    cskAngle: 82,
    source: INCH_SOURCE,
    sizes: INCH_THREADS.map(({ row: r, tpi, series, tap }) => ({
      id: `${r.size.replace("#", "")}-${tpi}`,
      label: `${r.size}-${tpi}`,
      thread: `${r.size}-${tpi} ${series}`,
      nominal: r4(r.d * IN),
      clearance: { close: r4(r.close * IN), normal: r4(r.normal * IN) },
      tapDrill: r4(tap * IN),
      cboreDia: r4(r.cb * IN),
      cboreDepth: r4(r.d * IN),
      cskDia: r4(r.csk * IN),
    })),
  },
];

/** A hole for a heat-set threaded insert, which is melted into a printed part with a soldering iron. */
export interface InsertSize {
  id: string;
  label: string;
  nominal: number; // major diameter of the screw thread, mm
  hole: number; // diameter of the hole that takes the insert, mm
  od: number; // outside diameter of the insert, mm
  length: [number, number]; // shortest and longest insert of this thread, mm
  boss: number; // smallest diameter of material around the hole, mm
}

export const INSERT_SOURCE =
  "Albany County Fasteners, Heat-Set Insert Specifications, metric and inch tables: hole diameter, insert outside diameter, insert length and minimum boss diameter (albanycountyfasteners.com/media/64/3d/5a/1764619189/heat-set-insert-specs.pdf). A general chart: the insert of another maker may ask for a slightly different hole";

const ins = (id: string, label: string, nominal: number, hole: number, od: number, l0: number, l1: number, boss: number, k = 1): InsertSize => ({ id, label, nominal: r4(nominal * k), hole: r4(hole * k), od: r4(od * k), length: [r4(l0 * k), r4(l1 * k)], boss: r4(boss * k) });
export const INSERTS: Record<"iso" | "inch", InsertSize[]> = {
  iso: [
    ins("M2", "M2", 2, 3.2, 3.5, 3, 5, 5.0),
    ins("M2.5", "M2.5", 2.5, 3.7, 4.0, 3.5, 6, 5.5),
    ins("M3", "M3", 3, 4.0, 4.6, 4, 6, 6.5),
    ins("M4", "M4", 4, 5.3, 6.0, 5, 8, 8.5),
    ins("M5", "M5", 5, 6.4, 7.1, 6, 10, 10.0),
    ins("M6", "M6", 6, 7.6, 8.4, 8, 12, 11.5),
    ins("M8", "M8", 8, 10.2, 11.1, 10, 16, 15.0),
  ],
  // The inch table is in inches: every number is turned into millimeters here.
  inch: [
    ins("2-56", "#2-56", 0.086, 0.107, 0.125, 0.125, 0.187, 0.187, IN),
    ins("4-40", "#4-40", 0.112, 0.129, 0.175, 0.187, 0.25, 0.25, IN),
    ins("6-32", "#6-32", 0.138, 0.166, 0.218, 0.25, 0.312, 0.312, IN),
    ins("8-32", "#8-32", 0.164, 0.196, 0.25, 0.25, 0.375, 0.375, IN),
    ins("10-24", "#10-24", 0.19, 0.213, 0.281, 0.312, 0.437, 0.406, IN),
    ins("10-32", "#10-32", 0.19, 0.213, 0.281, 0.312, 0.437, 0.406, IN),
    ins("1/4-20", "1/4-20", 0.25, 0.323, 0.375, 0.375, 0.5, 0.531, IN),
  ],
};
export const insertOf = (std: string, id: string): InsertSize => {
  const list = INSERTS[std === "inch" ? "inch" : "iso"];
  return list.find((z) => z.id === id) ?? list.find((z) => z.id === "M3" || z.id === "4-40")!;
};

export const standardOf = (id: string): HoleStandard => HOLE_STANDARDS.find((s) => s.id === id) ?? HOLE_STANDARDS[0];
export const sizeOf = (std: string, id: string): HoleSize => {
  const s = standardOf(std);
  return s.sizes.find((z) => z.id === id) ?? s.sizes[0];
};

/** The 118 degree drill point of a blind hole: its length for a given radius. */
export const drillPointLength = (r: number): number => r / Math.tan((59 * Math.PI) / 180);

export type HoleNumbers = Pick<HoleFeature, "diameter" | "throughAll" | "depth" | "cboreDia" | "cboreDepth" | "cskDia" | "cskAngle" | "threadDepth" | "thread">;

/** The numbers a standard size gives for a kind and fit; every one of them can be edited afterwards. */
export function holeNumbers(kind: HoleKind, standard: string, size: string, fit: HoleFit, prev?: Pick<HoleFeature, "throughAll" | "depth">): HoleNumbers {
  if (kind === "insert") {
    // A blind hole as deep as the longest insert of the thread. The depth can be edited for a shorter insert.
    const z = insertOf(standard, size);
    return { diameter: z.hole, throughAll: false, depth: z.length[1], thread: `${z.label} HEAT-SET INSERT` };
  }
  const st = standardOf(standard);
  const z = sizeOf(standard, size);
  const useFit: HoleFit = st.fits.includes(fit) ? fit : "normal";
  const out: HoleNumbers = {
    diameter: kind === "tapped" ? z.tapDrill : (z.clearance[useFit] ?? z.clearance.normal!),
    throughAll: prev?.throughAll ?? kind !== "tapped",
    depth: prev?.depth ?? r4(2.5 * z.nominal),
  };
  if (kind === "tapped") {
    // Default depths are a convention of this program, not a standard: thread 2 D deep, drill 0.5 D deeper.
    out.throughAll = false;
    out.depth = r4(2.5 * z.nominal);
    out.threadDepth = r4(2 * z.nominal);
    out.thread = z.thread;
  }
  if (kind === "counterbore") {
    out.cboreDia = z.cboreDia;
    out.cboreDepth = z.cboreDepth;
  }
  if (kind === "countersink") {
    out.cskDia = z.cskDia;
    out.cskAngle = st.cskAngle;
  }
  return out;
}

/** Remove the numbers that do not belong to a kind, so a feature carries no stale values. */
export function applyHoleNumbers(f: HoleFeature, n: HoleNumbers): void {
  f.diameter = n.diameter;
  f.throughAll = n.throughAll;
  f.depth = n.depth;
  for (const k of ["cboreDia", "cboreDepth", "cskDia", "cskAngle", "threadDepth", "thread"] as const) {
    if (n[k] === undefined) delete f[k];
    else (f as any)[k] = n[k];
  }
  delete f.custom;
}

/** A new hole feature body filled from a standard size. */
export function defaultHole(kind: HoleKind, standard: string, size: string, fit: HoleFit): Omit<HoleFeature, "id" | "name" | "face" | "positions" | "type"> {
  const base: any = { kind, standard, size, fit };
  const f = base as HoleFeature;
  applyHoleNumbers(f, holeNumbers(kind, standard, size, fit));
  return base;
}

// The tool starts this far outside the face so the cut is clean. A hole on a plane starts on the plane, as a cut does:
// material on the far side of the plane stays.
const OVERSHOOT = 1;

/** True for a hole feature whose positions are the centers of slots. */
export const isSlot = (f: HoleFeature): boolean => (f.slotLength ?? 0) > 0;

/**
 * The cross-section of the tool of a slot, square to the slot: the half profile of the round hole and its mirror image
 * across the center line, as a closed polygon in (across, height). Null for a round hole.
 */
export function slotSection(f: HoleFeature, through: number): V2[] | null {
  if (!isSlot(f)) return null;
  const half = holeToolProfile(f, through);
  return [...half, ...half.slice(1, -1).reverse().map(([x, y]): V2 => [-x, y])];
}

/**
 * Half cross-section of the drill tool as a closed polygon in (radius, height) with height measured
 * outward from the face (the hole runs to negative height). `through` is the depth to use for through holes.
 */
export function holeToolProfile(f: HoleFeature, through: number): V2[] {
  const r = f.diameter / 2;
  if (!(r > 0)) throw new Error("Diameter must be positive");
  const d = f.throughAll ? through : f.depth;
  if (!(d > 0)) throw new Error("Depth must be positive");
  const over = f.fromPlane ? 0 : OVERSHOOT;
  const pts: V2[] = [[0, over]];
  if (f.kind === "counterbore") {
    const R = (f.cboreDia ?? 0) / 2;
    const cd = f.cboreDepth ?? 0;
    if (!(R > r)) throw new Error("The counterbore must be wider than the hole");
    if (!(cd > 0)) throw new Error("Counterbore depth must be positive");
    if (!f.throughAll && !(cd < d)) throw new Error("The counterbore is deeper than the hole");
    pts.push([R, over], [R, -cd], [r, -cd]);
  } else if (f.kind === "countersink") {
    const R = (f.cskDia ?? 0) / 2;
    const half = (((f.cskAngle ?? 0) / 2) * Math.PI) / 180;
    if (!(R > r)) throw new Error("The countersink must be wider than the hole");
    if (!(half > 0.01 && half < Math.PI / 2 - 0.01)) throw new Error("Countersink angle must be between 1 and 179 degrees");
    const depth = (R - r) / Math.tan(half);
    if (!f.throughAll && !(depth < d)) throw new Error("The countersink is deeper than the hole");
    pts.push([R + over * Math.tan(half), over], [r, -depth]);
  } else {
    pts.push([r, over]);
  }
  pts.push([r, -d]);
  // A hole for an insert is printed, not drilled: the bottom is flat, as is the bottom of a flat-bottom hole and of a slot.
  if (!f.throughAll && f.kind !== "insert" && !f.flatBottom && !isSlot(f)) pts.push([0, -d - drillPointLength(r)]);
  else pts.push([0, -d]);
  return pts;
}

/**
 * The caps that make the round bores of a hole into teardrops for a 3D print: for the bore, and for the counterbore if
 * there is one, the part of the teardrop outside the circle. The outline lies square to the center line, x across the
 * hole and y up the print; the flanks leave the circle at 45 degrees and are cut off level with the top of the circle.
 * The outline also holds the center, so the cap and the bore overlap. Each cap runs along the center line from `top`
 * down to `bottom`, heights measured outward from the face as in holeToolProfile.
 */
export function teardropCaps(f: HoleFeature, through: number): { outline: V2[]; top: number; bottom: number }[] {
  const over = f.fromPlane ? 0 : OVERSHOOT;
  const caps = [{ outline: teardropOutline(f.diameter / 2), top: over, bottom: -(f.throughAll ? through : f.depth) }];
  if (f.kind === "counterbore" && (f.cboreDia ?? 0) > f.diameter && (f.cboreDepth ?? 0) > 0) caps.push({ outline: teardropOutline(f.cboreDia! / 2), top: over, bottom: -f.cboreDepth! });
  return caps;
}

/**
 * The cap of a teardrop on a circle of radius r about the origin, the peak toward +y: the center, the two points where
 * the 45 degree flanks leave the circle, and the two ends of the flat top, level with the top of the circle.
 */
export function teardropOutline(r: number): V2[] {
  const k = Math.SQRT1_2;
  const t = Math.SQRT2 - 1; // where a flank meets the top, for a radius of one
  return [[0, 0], [r * k, r * k], [r * t, r], [-r * t, r], [-r * k, r * k]];
}

/**
 * The area a teardrop adds to a circle of radius r: the trapezoid between the chord through the two tangent points, the
 * flanks and the top, less the segment of the circle above that chord (a quarter of the circle).
 */
export const teardropExtraArea = (r: number): number => r * r * (2 * Math.SQRT2 - 2.5) - (r * r * (Math.PI / 2 - 1)) / 2;

/**
 * Volume of the material one hole removes, closed form (tests and sanity checks).
 * The tool beyond the face is not counted.
 */
export function holeVolume(f: HoleFeature, through: number): number {
  const r = f.diameter / 2;
  const d = f.throughAll ? through : f.depth;
  let v = Math.PI * r * r * d;
  if (!f.throughAll && f.kind !== "insert" && !f.flatBottom && !isSlot(f)) v += (Math.PI * r * r * drillPointLength(r)) / 3;
  if (f.kind === "counterbore") {
    const R = (f.cboreDia ?? 0) / 2;
    v += Math.PI * (R * R - r * r) * (f.cboreDepth ?? 0);
  } else if (f.kind === "countersink") {
    const R = (f.cskDia ?? 0) / 2;
    const h = (R - r) / Math.tan((((f.cskAngle ?? 90) / 2) * Math.PI) / 180);
    // frustum of height h between radius R and r, less the cylinder of radius r already counted
    v += (Math.PI * h * (R * R + R * r + r * r)) / 3 - Math.PI * r * r * h;
  }
  if (isSlot(f)) {
    // The straight part between the two ends: the cross-section of the bore, the counterbore or the countersink.
    let area = 2 * r * d;
    if (f.kind === "counterbore") area += 2 * ((f.cboreDia ?? 0) / 2 - r) * (f.cboreDepth ?? 0);
    else if (f.kind === "countersink") {
      const w = (f.cskDia ?? 0) / 2 - r;
      area += (w * w) / Math.tan((((f.cskAngle ?? 90) / 2) * Math.PI) / 180);
    }
    v += area * f.slotLength!;
  }
  return v;
}

// ---------- drawing callouts ----------

export interface HoleNote {
  /** Diameter of the circle that carries the callout (the bore), mm. */
  dia: number;
  /** Diameters of the counterbore or countersink circle, which do not get a callout of their own. */
  aux: number[];
  /** Lines of text without the leading count. */
  lines: string[];
  /** The thread of a tapped hole, as named in the callout. */
  thread?: string;
  /** The axis of the holes (0 x, 1 y, 2 z): set when holes of one drill size along different axes take different
   * callouts, as a tapped hole of one depth across a part and of another down into it. Then only a view that looks
   * along this axis gives a circle of that size this callout. */
  look?: 0 | 1 | 2;
  /** The Hole feature that drills the holes: the names of their walls begin with its id. */
  feature?: string;
  /** The holes are slots, drawn with no whole circle, so no circle takes the callout. */
  slot?: boolean;
  /** For a thread feature: two points on the axis of the thread, and whether the thread is on a shaft. */
  line?: { p: V3; q: V3; external: boolean };
}

/** The name of the wall of a hole as the feature first made it, without the marks of copies (@1) and of split faces (#0). */
const firstName = (name: string): string => name.replace(/[@#][\d.]+/g, "");

/** The Hole feature that drilled a hole, from the name of its wall ("h1.h0.3" is made by h1); null for another wall. */
const drilledBy = (name: string | undefined): string | null => /^([^.]+)\.h\d+\.\d+/.exec(name ?? "")?.[1] ?? null;

/** What a callout needs to know of a hole found in the solid (RoundFeature of drawcheck.ts). */
interface Bored {
  kind: "hole" | "boss";
  axis: 0 | 1 | 2;
  c: V3;
  r: number;
  name?: string;
}

/**
 * The note of a circle of a view: its place in `notes`, or -1 for a circle that no hole or thread feature makes. `key`
 * writes a diameter as the drawing does. `hole` is the hole of the solid that the circle shows, `holes` all holes of
 * the solid, and `rings` the diameters of the circles round the same center.
 *
 * The name of the wall tells which feature drilled the hole, also for a copy in a pattern or mirror. A diameter that
 * matches is not enough: a plain hole may have the size of a tap drill. The diameter decides only for a solid
 * with no such names, and then the counterbore or countersink circle tells two features of one drill size apart.
 */
export function noteAt(notes: HoleNote[], key: (d: number) => string, dia: string, look: 0 | 1 | 2, hole: Bored | undefined, holes: Bored[], rings: Set<string>): number {
  const by = drilledBy(hole?.name);
  const own = by === null ? -1 : notes.findIndex((n) => n.feature === by && key(n.dia) === dia);
  if (own >= 0) return own;
  const named = new Set(holes.map((h) => drilledBy(h.name)));
  let best = -1;
  let bestScore = -Infinity;
  notes.forEach((n, i) => {
    if (key(n.dia) !== dia || n.slot) return;
    if (n.look !== undefined && n.look !== look) return;
    // The holes of this feature are known by name, and this is not one of them.
    if (n.feature !== undefined && named.has(n.feature)) return;
    if (n.line && hole) {
      if (n.line.external) return;
      // A thread names the hole it lies in, and the copies of that hole.
      const { p, q } = n.line;
      const across = ([0, 1, 2] as const).filter((k) => k !== hole.axis);
      const inThread = holes.filter((h) => h.axis === hole.axis && key(2 * h.r) === dia && across.every((k) => Math.abs(h.c[k] - p[k]) < 1e-3 && Math.abs(h.c[k] - q[k]) < 1e-3));
      if (inThread.length && !inThread.some((h) => h === hole || (h.name !== undefined && hole.name !== undefined && firstName(h.name) === firstName(hole.name)))) return;
    }
    const met = n.aux.filter((a) => rings.has(key(a))).length;
    const score = met === n.aux.length ? 10 + met : met - n.aux.length;
    if (score > bestScore) (best = i), (bestScore = score);
  });
  return best;
}

const num = (v: number): string => {
  const s = Number(v.toFixed(2)).toString();
  return s === "-0" ? "0" : s;
};

/**
 * Callout lines of one hole feature in the form of ASME Y14.5, in capitals: Ø5 ↧ 10 for a blind hole, M6X1 ↧ 12 over
 * the tap drill for a tapped hole, ⌴ Ø8 ↧ 4 for a counterbore and ⌵ Ø8.96 X 90° for a countersink. The symbols are
 * those of symbols.ts, drawn as lines on the sheet.
 */
export function holeCallout(f: HoleFeature): string[] {
  const dia = `Ø${num(f.diameter)}`;
  const depth = f.throughAll ? "THRU" : `${DEPTH} ${num(f.depth)}${f.flatBottom && f.kind !== "insert" ? " FLAT BTM" : ""}`;
  const lines: string[] = [];
  if (f.kind === "tapped") {
    const thread = (f.thread ?? `Ø${num(f.diameter)}`).toUpperCase();
    const td = f.threadDepth ?? f.depth;
    lines.push(f.throughAll ? `${thread} THRU` : `${thread} ${DEPTH} ${num(td)}`);
    if (!f.throughAll) lines.push(`${dia} ${DEPTH} ${num(f.depth)}${f.flatBottom ? " FLAT BTM" : ""}`);
    return lines;
  }
  lines.push(isSlot(f) ? `${num(f.diameter)} X ${num(f.diameter + f.slotLength!)} SLOT ${depth}` : `${dia} ${depth}`);
  if (f.kind === "insert") lines.push(`FOR ${(f.thread ?? "HEAT-SET INSERT").toUpperCase()}`);
  if (f.kind === "counterbore") lines.push(`${COUNTERBORE} Ø${num(f.cboreDia ?? 0)} ${DEPTH} ${num(f.cboreDepth ?? 0)}`);
  if (f.kind === "countersink") lines.push(`${COUNTERSINK} Ø${num(f.cskDia ?? 0)} X ${num(f.cskAngle ?? 0)}°`);
  return lines;
}

/**
 * The major and minor diameters and the pitch of a thread named as a callout names it (M6x1, M6, 1/4-20 UNC), mm;
 * null for a name this program does not read. The minor diameter is the basic one of the ISO and Unified profile:
 * the major less twice 5/8 of the height of the fundamental triangle, H = (sqrt 3 / 2) P.
 */
export function threadSpec(name: string): { major: number; minor: number; pitch: number } | null {
  const t = name.trim();
  const minor = (major: number, pitch: number) => ({ major, pitch, minor: major - 2 * (5 / 8) * (Math.sqrt(3) / 2) * pitch });
  const m = /^M(\d+(?:\.\d+)?)(?:\s*[xX\u00d7]\s*(\d+(?:\.\d+)?))?/.exec(t);
  if (m) {
    const d = Number(m[1]);
    const pitch = m[2] ? Number(m[2]) : ISO_ROWS.find((r) => r.d === d)?.pitch;
    return pitch ? minor(d, pitch) : null;
  }
  const u = /^(#?\d+(?:\/\d+)?)-(\d+)/.exec(t);
  if (u) {
    // "1-8" is the 1 in size and "1-64" the #1: the threads per inch tell the two apart.
    const tpi = Number(u[2]);
    const named = INCH_ROWS.filter((r) => r.size === u[1] || r.size === `#${u[1]}`);
    const row = named.find((r) => r.unc === tpi || r.unf === tpi) ?? named[0];
    const frac = /^(\d+)\/(\d+)$/.exec(u[1]);
    const inches = row ? row.d : frac ? Number(frac[1]) / Number(frac[2]) : null;
    return inches ? minor(inches * IN, IN / Number(u[2])) : null;
  }
  return null;
}

/** The threads a callout can name: the tapped sizes of the hole standards. */
export const THREAD_NAMES: string[] = [...ISO_ROWS.map((r) => `M${r.d}x${r.pitch}`), ...INCH_THREADS.map((t) => `${t.row.size}-${t.tpi} ${t.series}`)];

/** One note per hole feature, for the drawing sheet. */
export function holeNotes(features: { type: string; suppressed?: boolean }[]): HoleNote[] {
  const out: HoleNote[] = [];
  for (const g of features) {
    if (g.type !== "hole" || g.suppressed) continue;
    const f = g as HoleFeature;
    if (!f.positions.length) continue;
    const aux: number[] = [];
    if (f.kind === "counterbore" && f.cboreDia) aux.push(f.cboreDia);
    if (f.kind === "countersink" && f.cskDia) aux.push(f.cskDia);
    out.push({ dia: f.diameter, aux, lines: holeCallout(f), ...(f.kind === "tapped" && f.thread ? { thread: f.thread } : {}), ...(f.id ? { feature: f.id } : {}), ...(isSlot(f) ? { slot: true } : {}) });
  }
  return out;
}

// ---------- chamfer callouts ----------

export interface ChamferNote {
  distance: number;
  count: number;
}

/** One note per distinct chamfer distance of the chamfer features (suppressed features are left out). */
export function chamferNotes(features: { type: string; suppressed?: boolean }[]): ChamferNote[] {
  const by = new Map<string, ChamferNote>();
  for (const g of features) {
    if (g.type !== "chamfer" || g.suppressed) continue;
    const f = g as unknown as { distance: number; edges: unknown[] };
    if (!(f.distance > 0)) continue;
    const k = String(Math.round(f.distance * 100) / 100);
    const e = by.get(k) ?? { distance: f.distance, count: 0 };
    e.count += Math.max(1, f.edges?.length ?? 1);
    by.set(k, e);
  }
  return [...by.values()];
}
