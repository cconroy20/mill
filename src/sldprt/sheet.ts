// Sheet metal in a SolidWorks part: the reading of the settings, the profile chain of a base flange and the bend
// radius of the folded solid. The features that use these are in features.ts (sheetFlange, sheetBend).
import type { SolidFace } from "./faces.ts";
import type { SwFeature, SwSketch, V2 } from "./tree.ts";

/** The settings of a sheet metal part, in millimeters. */
export interface SheetSettings {
  thickness: number;
  /** The default bend radius. */
  radius: number;
  kFactor: number;
}

const isSettings = (f: SwFeature): boolean => f.record.cls === "moTemplateSheetMetal_c" || f.record.cls === "moSheetMetal_c";

/**
 * The sheet metal settings of the tree: the radius (D1) and K-factor (D2) of the first settings record, and the
 * thickness (D7) of the first record that has one (the first record of a part carries the thickness as a bare number
 * with no name). Null when the tree holds no settings or no thickness.
 */
export function sheetSettings(features: SwFeature[]): SheetSettings | null {
  const recs = features.filter(isSettings);
  const first = recs[0];
  const withT = recs.find((f) => f.params.D7 > 0);
  if (!first || !withT) return null;
  const { D1, D2 } = first.params;
  if (!(D1 >= 0) || !(D2 >= 0 && D2 <= 1)) return null;
  return { thickness: withT.params.D7 * 1000, radius: D1 * 1000, kFactor: D2 };
}

/**
 * The inner radius of the bends in the folded solid (faces in millimeters): a cylinder of radius r with another of radius r + thickness about
 * the same axis is one bend. Returns the radii found, smallest first (empty for a sheet with no bend).
 */
export function bendRadii(faces: Pick<SolidFace, "type" | "p" | "a" | "r">[], thickness: number): number[] {
  const cyl = faces.filter((g) => g.type === "CYLINDER" && g.p && g.a && g.r !== undefined).map((g) => ({ p: g.p!, a: g.a!, r: g.r! }));
  const out = new Set<number>();
  const tol = 1e-4 * (1 + thickness);
  for (const inner of cyl)
    for (const outer of cyl) {
      if (Math.abs(outer.r - inner.r - thickness) > tol) continue;
      const along = inner.a[0] * outer.a[0] + inner.a[1] * outer.a[1] + inner.a[2] * outer.a[2];
      if (Math.abs(Math.abs(along) - 1) > 1e-6) continue;
      // The axes coincide when the vector between the two points has no part across the axis.
      const d = [outer.p[0] - inner.p[0], outer.p[1] - inner.p[1], outer.p[2] - inner.p[2]];
      const s = d[0] * inner.a[0] + d[1] * inner.a[1] + d[2] * inner.a[2];
      if (Math.hypot(d[0] - s * inner.a[0], d[1] - s * inner.a[1], d[2] - s * inner.a[2]) > tol) continue;
      out.add(Math.round(inner.r * 1e6) / 1e6);
    }
  return [...out].sort((x, y) => x - y);
}

/**
 * The chain of the lines of a sketch from one end to the other: the point indices in order from the end with the lower index, and whether the chain is
 * closed. Null when the sketch holds anything but one chain of lines (an arc, a branch, two chains).
 */
export function chainOf(sk: SwSketch): { points: number[]; closed: boolean } | null {
  const segs = sk.segments.filter((g) => !g.construction);
  if (!segs.length || segs.some((g) => g.kind !== "line")) return null;
  // Points at one place count as one point.
  const at = (i: number): V2 | null => sk.points[i] ?? null;
  const key = (i: number): number => {
    const p = at(i);
    if (!p) return -1;
    for (let j = 0; j < i; j++) {
      const q = at(j);
      if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6 * (1 + Math.hypot(p[0], p[1]))) return j;
    }
    return i;
  };
  const ends = segs.map((g) => [key(g.a), key(g.b)] as [number, number]);
  if (ends.some(([a, b]) => a < 0 || b < 0 || a === b)) return null;
  const deg = new Map<number, number>();
  for (const [a, b] of ends) for (const v of [a, b]) deg.set(v, (deg.get(v) ?? 0) + 1);
  if ([...deg.values()].some((d) => d > 2)) return null;
  const loose = [...deg].filter(([, d]) => d === 1).map(([v]) => v);
  if (loose.length !== 0 && loose.length !== 2) return null;
  const closed = loose.length === 0;
  let cur = closed ? ends[0][0] : Math.min(...loose);
  const left = new Set(ends.keys());
  const points = [cur];
  while (left.size) {
    const k = [...left].find((i) => ends[i][0] === cur || ends[i][1] === cur);
    if (k === undefined) return null;
    left.delete(k);
    cur = ends[k][0] === cur ? ends[k][1] : ends[k][0];
    points.push(cur);
  }
  return { points, closed };
}

/**
 * Where the profile plane of a sheet lies along its normal for each way that the sheet can extend from it: toward the
 * normal, against it, and half each way (SolidWorks: the direction, the reversed direction and mid-plane). `sign` is +1
 * when the profile normal of Mill points along the normal of the sketch, else -1; the shifts are along the sketch normal.
 */
export function planeShifts(extent: number, sign: 1 | -1): { label: string; shift: number }[] {
  return [
    { label: "from the sketch plane", shift: 0 },
    { label: "against the sketch normal", shift: -sign * extent },
    { label: "mid-plane", shift: (-sign * extent) / 2 },
  ];
}
