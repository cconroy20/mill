// Hatching of closed regions of a 2D design. A shape carries `hatch` (a pattern, a spacing and an angle); the region
// is the shape less the shapes inside it, by the even-odd rule, as for an extrusion. Pure module.
import type { Hatch, Profile, V2 } from "./model.ts";
import { builtShapes, profileContains, profileLoops } from "./model.ts";

export const HATCH_DEFAULT: Hatch = { pattern: "lines", spacing: 2, angle: 45 };
/** The most lines in one set of hatch lines. A finer spacing (from a file) is drawn at the spacing that gives this many. */
export const HATCH_MAX_LINES = 2000;

/** The smallest spacing that keeps the hatch of the loops within HATCH_MAX_LINES lines at any angle. */
export function minHatchSpacing(loops: V2[][]): number {
  let lo: V2 = [Infinity, Infinity];
  let hi: V2 = [-Infinity, -Infinity];
  for (const l of loops) for (const q of l) (lo = [Math.min(lo[0], q[0]), Math.min(lo[1], q[1])]), (hi = [Math.max(hi[0], q[0]), Math.max(hi[1], q[1])]);
  return Number.isFinite(lo[0]) ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) / HATCH_MAX_LINES : 0;
}

/** The closed outlines of the region of shape `i`: its own loops and those of the shapes inside it. Empty if the shape is not closed. */
export function regionLoops(profiles: Profile[], i: number): V2[][] {
  const shapes = builtShapes(profiles);
  const own = shapes.shapes.filter((s) => s.index === i);
  if (!own.length || profiles[i].type === "text") return [];
  const loops = own.flatMap((s) => profileLoops(s.profile));
  for (const s of shapes.shapes) {
    if (s.index === i) continue;
    const first = profileLoops(s.profile)[0]?.[0];
    if (first && own.some((o) => profileContains(o.profile, first))) loops.push(...profileLoops(s.profile));
  }
  return loops;
}

/** The lines of one set of parallel hatch lines through the loops: `spacing` apart, at `angle` degrees, drawn where the even-odd rule says inside. */
function parallel(loops: V2[][], spacing: number, angle: number): [V2, V2][] {
  const t = (angle * Math.PI) / 180;
  const d: V2 = [Math.cos(t), Math.sin(t)];
  const n: V2 = [-Math.sin(t), Math.cos(t)];
  // To (u along the lines, v across them).
  const uv = (q: V2): V2 => [q[0] * d[0] + q[1] * d[1], q[0] * n[0] + q[1] * n[1]];
  const rings = loops.map((l) => l.map(uv));
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rings) for (const q of r) (lo = Math.min(lo, q[1])), (hi = Math.max(hi, q[1]));
  const out: [V2, V2][] = [];
  if (!(spacing > 0) || !isFinite(lo)) return out;
  spacing = Math.max(spacing, (hi - lo) / HATCH_MAX_LINES);
  const back = (u: number, v: number): V2 => [u * d[0] + v * n[0], u * d[1] + v * n[1]];
  for (let k = Math.ceil(lo / spacing); k * spacing <= hi; k++) {
    // A hair off the exact line, so that a line through a vertex is counted once.
    const v = k * spacing + 1e-7 * spacing;
    const us: number[] = [];
    for (const r of rings)
      for (let j = 0; j < r.length; j++) {
        const a = r[j];
        const b = r[(j + 1) % r.length];
        if ((a[1] <= v) !== (b[1] <= v)) us.push(a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    us.sort((p, q) => p - q);
    for (let j = 0; j + 1 < us.length; j += 2) if (us[j + 1] - us[j] > 1e-9) out.push([back(us[j], v), back(us[j + 1], v)]);
  }
  return out;
}

/** The hatch lines of a region. */
export function hatchSegments(loops: V2[][], h: Hatch): [V2, V2][] {
  const first = parallel(loops, h.spacing, h.angle);
  return h.pattern === "cross" ? [...first, ...parallel(loops, h.spacing, h.angle + 90)] : first;
}

/** The hatch lines of shape `i`, or none if the shape has no hatch or does not close. */
export function shapeHatch(profiles: Profile[], i: number): [V2, V2][] {
  const h = profiles[i]?.hatch;
  return h ? hatchSegments(regionLoops(profiles, i), h) : [];
}
