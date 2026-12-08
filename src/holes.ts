// Standard hole data for the Hole tool, and the pure helpers that turn a hole feature into
// a drill profile and drawing callouts. Every number in the tables below was read from the
// source named in that block's `source` string during development; none is typed from memory.
// Sizes without a confirmed source are left out (M2, M2.5, #0 to #3, #5, 9/16 and larger).

import type { HoleFeature, HoleFit, HoleKind, V2 } from "./model.ts";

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
  tap: "Metric coarse thread, 75 percent thread tap drill, from the LittleMachineShop.com Metric Tap and Clearance Drill Sizes chart (M12 is 10.30 mm there; the 10.2 mm of ISO 2306 was not confirmed)",
};

const INCH_SOURCE = {
  clearance:
    "ASME B18.3 Appendix, Drill and Counterbore Sizes for Socket Head Cap Screws, close and normal fit columns, as reproduced at engineersedge.com (drill_and_counterbore_sizes_14163.htm). Loose fit is not given there and is not offered. ASME B18.2.8 was not available",
  counterbore:
    "Diameters: ASME B18.3 Appendix counterbore diameter B (engineersedge.com copy). Depths: maximum head height of the socket head cap screw, equal to the nominal diameter, from the Noramark counterbore chart; flush with the head",
  countersink:
    "ASME B18.3 Table 2A socket flat countersunk head cap screws, dk max theoretically sharp (fasten.it reproduction); the head has an included angle of approximately 82 degrees",
  tap: "UNC coarse thread, 75 percent thread tap drill, from the LittleMachineShop.com Tap and Clearance Drill Sizes chart (imperial)",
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
  { d: 12, pitch: 1.75, fine: 13, medium: 13.5, coarse: 14.5, cb: 20, cbDepth: 12, tap: 10.3, csk: 26.88 },
];

interface InchRow {
  id: string;
  label: string;
  d: number; // nominal, inches
  tpi: number;
  close: number; // inches
  normal: number;
  cb: number;
  tap: number;
  csk: number;
}
// ASME B18.3 Appendix close / normal drills and counterbore B; tap drill from the tap chart; Table 2A dk.
const INCH_ROWS: InchRow[] = [
  { id: "4-40", label: "#4-40", d: 0.112, tpi: 40, close: 0.125, normal: 0.136, cb: 7 / 32, tap: 0.089, csk: 0.255 },
  { id: "6-32", label: "#6-32", d: 0.138, tpi: 32, close: 0.154, normal: 0.17, cb: 9 / 32, tap: 0.1065, csk: 0.307 },
  { id: "8-32", label: "#8-32", d: 0.164, tpi: 32, close: 0.18, normal: 0.194, cb: 5 / 16, tap: 0.136, csk: 0.359 },
  { id: "10-24", label: "#10-24", d: 0.19, tpi: 24, close: 0.206, normal: 0.221, cb: 3 / 8, tap: 0.1495, csk: 0.411 },
  { id: "1/4-20", label: "1/4-20", d: 0.25, tpi: 20, close: 0.266, normal: 0.281, cb: 7 / 16, tap: 0.201, csk: 0.531 },
  { id: "5/16-18", label: "5/16-18", d: 0.3125, tpi: 18, close: 0.328, normal: 0.344, cb: 17 / 32, tap: 0.257, csk: 0.656 },
  { id: "3/8-16", label: "3/8-16", d: 0.375, tpi: 16, close: 0.391, normal: 0.406, cb: 5 / 8, tap: 0.3125, csk: 0.781 },
  { id: "7/16-14", label: "7/16-14", d: 0.4375, tpi: 14, close: 0.453, normal: 0.469, cb: 23 / 32, tap: 0.368, csk: 0.844 },
  { id: "1/2-13", label: "1/2-13", d: 0.5, tpi: 13, close: 0.516, normal: 0.531, cb: 13 / 16, tap: 0.4219, csk: 0.938 },
];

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
    name: "Inch (UNC)",
    fits: ["close", "normal"],
    cskAngle: 82,
    source: INCH_SOURCE,
    sizes: INCH_ROWS.map((r) => ({
      id: r.id,
      label: r.label,
      thread: `${r.label} UNC`,
      nominal: r4(r.d * IN),
      clearance: { close: r4(r.close * IN), normal: r4(r.normal * IN) },
      tapDrill: r4(r.tap * IN),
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

const OVERSHOOT = 1; // the tool starts this far outside the face so the cut is clean

/**
 * Half cross-section of the drill tool as a closed polygon in (radius, height) with height measured
 * outward from the face (the hole runs to negative height). `through` is the depth to use for through holes.
 */
export function holeToolProfile(f: HoleFeature, through: number): V2[] {
  const r = f.diameter / 2;
  if (!(r > 0)) throw new Error("Diameter must be positive");
  const d = f.throughAll ? through : f.depth;
  if (!(d > 0)) throw new Error("Depth must be positive");
  const pts: V2[] = [[0, OVERSHOOT]];
  if (f.kind === "counterbore") {
    const R = (f.cboreDia ?? 0) / 2;
    const cd = f.cboreDepth ?? 0;
    if (!(R > r)) throw new Error("The counterbore must be wider than the hole");
    if (!(cd > 0)) throw new Error("Counterbore depth must be positive");
    if (!f.throughAll && !(cd < d)) throw new Error("The counterbore is deeper than the hole");
    pts.push([R, OVERSHOOT], [R, -cd], [r, -cd]);
  } else if (f.kind === "countersink") {
    const R = (f.cskDia ?? 0) / 2;
    const half = (((f.cskAngle ?? 0) / 2) * Math.PI) / 180;
    if (!(R > r)) throw new Error("The countersink must be wider than the hole");
    if (!(half > 0.01 && half < Math.PI / 2 - 0.01)) throw new Error("Countersink angle must be between 1 and 179 degrees");
    const depth = (R - r) / Math.tan(half);
    if (!f.throughAll && !(depth < d)) throw new Error("The countersink is deeper than the hole");
    pts.push([R + OVERSHOOT * Math.tan(half), OVERSHOOT], [r, -depth]);
  } else {
    pts.push([r, OVERSHOOT]);
  }
  pts.push([r, -d]);
  // A hole for an insert is printed, not drilled: the bottom is flat.
  if (!f.throughAll && f.kind !== "insert") pts.push([0, -d - drillPointLength(r)]);
  else pts.push([0, -d]);
  return pts;
}

/**
 * Volume of the material one hole removes, closed form (tests and sanity checks).
 * The tool beyond the face is not counted.
 */
export function holeVolume(f: HoleFeature, through: number): number {
  const r = f.diameter / 2;
  const d = f.throughAll ? through : f.depth;
  let v = Math.PI * r * r * d;
  if (!f.throughAll && f.kind !== "insert") v += (Math.PI * r * r * drillPointLength(r)) / 3;
  if (f.kind === "counterbore") {
    const R = (f.cboreDia ?? 0) / 2;
    v += Math.PI * (R * R - r * r) * (f.cboreDepth ?? 0);
  } else if (f.kind === "countersink") {
    const R = (f.cskDia ?? 0) / 2;
    const h = (R - r) / Math.tan((((f.cskAngle ?? 90) / 2) * Math.PI) / 180);
    // frustum of height h between radius R and r, less the cylinder of radius r already counted
    v += (Math.PI * h * (R * R + R * r + r * r)) / 3 - Math.PI * r * r * h;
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
}

const num = (v: number): string => {
  const s = Number(v.toFixed(2)).toString();
  return s === "-0" ? "0" : s;
};

/** Callout lines of one hole feature in standard drawing form. */
export function holeCallout(f: HoleFeature): string[] {
  const dia = `Ø${num(f.diameter)}`;
  const depth = f.throughAll ? "THRU" : `X ${num(f.depth)} DEEP`;
  const lines: string[] = [];
  if (f.kind === "tapped") {
    const thread = f.thread ?? `Ø${num(f.diameter)}`;
    const td = f.threadDepth ?? f.depth;
    lines.push(f.throughAll ? `${thread} THRU` : `${thread} X ${num(td)} DEEP`);
    if (!f.throughAll) lines.push(`${dia} DRILL X ${num(f.depth)} DEEP`);
    return lines;
  }
  lines.push(`${dia} ${depth}`);
  if (f.kind === "insert") lines.push(`FOR ${f.thread ?? "HEAT-SET INSERT"}`);
  if (f.kind === "counterbore") lines.push(`CBORE Ø${num(f.cboreDia ?? 0)} X ${num(f.cboreDepth ?? 0)} DEEP`);
  if (f.kind === "countersink") lines.push(`CSK Ø${num(f.cskDia ?? 0)} X ${num(f.cskAngle ?? 0)} DEG`);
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
    const row = INCH_ROWS.find((r) => r.label === u[1] || r.id === u[1]);
    const frac = /^(\d+)\/(\d+)$/.exec(u[1]);
    const inches = row ? row.d : frac ? Number(frac[1]) / Number(frac[2]) : null;
    return inches ? minor(inches * IN, IN / Number(u[2])) : null;
  }
  return null;
}

/** The threads a callout can name: the tapped sizes of the hole standards. */
export const THREAD_NAMES: string[] = [...ISO_ROWS.map((r) => `M${r.d}x${r.pitch}`), ...INCH_ROWS.map((r) => `${r.label} UNC`)];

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
    out.push({ dia: f.diameter, aux, lines: holeCallout(f), ...(f.kind === "tapped" && f.thread ? { thread: f.thread } : {}) });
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
