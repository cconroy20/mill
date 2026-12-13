// The shapes of a DXF file for a sketch: unit, scale and place. Pure module: text in, profile shapes out.
import type { Profile } from "./model.ts";
import { importOutlines } from "./outlines.ts";
import type { OutlineImport } from "./outlines.ts";
import { movedProfile } from "./sketchops.ts";

/** The units a panel offers for the lengths of the file, with the millimeters in one unit. The first takes the unit the file names. */
export const DXF_LENGTH_UNITS: [string, string, number][] = [
  ["file", "As in the file", 0],
  ["mm", "Millimeters", 1],
  ["cm", "Centimeters", 10],
  ["m", "Meters", 1000],
  ["in", "Inches", 25.4],
  ["ft", "Feet", 304.8],
];

export interface InsertChoice {
  /** Millimeters in one unit of the file; 0 or missing takes the unit the file names (millimeters if it names none). */
  unitMm?: number;
  /** A factor on every length, applied after the unit. */
  scale?: number;
  /** Where the origin of the file goes in the sketch, in millimeters. */
  x?: number;
  y?: number;
}

/**
 * The shapes of a DXF file for a sketch, in millimeters: the lines, arcs, circles, polylines with bulges, ellipses (as
 * exact spline pieces) and splines that the file holds, joined into outlines, scaled and placed.
 */
export function dxfShapes(text: string, c: InsertChoice = {}): OutlineImport {
  const r = importOutlines("dxf", text, { unitMm: c.unitMm || undefined, scale: c.scale, exactEllipses: true });
  const x = c.x ?? 0;
  const y = c.y ?? 0;
  return { ...r, profiles: x || y ? r.profiles.map((p): Profile => movedProfile(p, x, y)) : r.profiles };
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What an insert brought in, in one sentence. */
export function insertSummary(name: string, r: OutlineImport): string {
  const parts = [r.closed ? count(r.closed, "closed outline", "closed outlines") : "", r.open ? count(r.open, "open chain", "open chains") : ""].filter(Boolean).join(" and ");
  const left = Object.entries(r.skipped).map(([what, n]) => `${n} ${what}`).join(", ");
  return `${parts} from ${name}, with lengths in ${r.units}.${left ? ` Left out: ${left}.` : ""}`;
}
