// Threads: the designations a Thread feature offers, the callout a thread gets on the drawing, and the profile of the
// groove of a modeled thread. This file has no dependency on a geometry kernel.
import type { ThreadFeature, V2, V3 } from "./model.ts";
import type { HoleNote } from "./holes.ts";
import { THREAD_NAMES, threadSpec } from "./holes.ts";
import { DEPTH } from "./symbols.ts";

// ISO 261:1998 (ISO general purpose metric screw threads, general plan), the coarse series of first choice and the fine
// pitches in common use. Entries are "diameter x pitch" in mm.
const METRIC_COARSE: [number, number][] = [
  [1.6, 0.35], [2, 0.4], [2.5, 0.45], [3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [14, 2], [16, 2],
  [20, 2.5], [24, 3], [30, 3.5], [36, 4], [42, 4.5], [48, 5],
];
const METRIC_FINE: [number, number][] = [
  [1.6, 0.2], [2, 0.25], [2.5, 0.35], [3, 0.35], [4, 0.5], [5, 0.5], [6, 0.75], [8, 0.75], [8, 1], [10, 0.75], [10, 1], [10, 1.25], [12, 1], [12, 1.25], [12, 1.5],
  [14, 1.5], [16, 1.5], [18, 1.5], [20, 1], [20, 1.5], [22, 1.5], [24, 1.5], [24, 2], [27, 2], [30, 1.5], [30, 2], [36, 1.5], [36, 3], [42, 3], [48, 3],
];
const metricName = ([d, p]: [number, number]) => `M${d}x${p}`;

/** A group of designations that the Thread feature offers, in the order of the menu. */
export interface ThreadGroup {
  id: "metric" | "metricfine" | "unc" | "unf";
  label: string;
  names: string[];
}

/** The designations by series. The inch series are the sizes #0 to 1 inch of the tapped holes. */
export const THREAD_GROUPS: ThreadGroup[] = [
  { id: "metric", label: "Metric coarse", names: METRIC_COARSE.map(metricName) },
  { id: "metricfine", label: "Metric fine", names: METRIC_FINE.map(metricName) },
  { id: "unc", label: "UNC", names: THREAD_NAMES.filter((n) => n.endsWith(" UNC")) },
  { id: "unf", label: "UNF", names: THREAD_NAMES.filter((n) => n.endsWith(" UNF")) },
];

/** The classes of fit, tolerance of an external thread first: ISO 965-1 for metric and ASME B1.1 for Unified threads. */
export const THREAD_CLASSES = { metric: { external: ["4g6g", "6g", "6e", "6f", "8g"], internal: ["5H", "6H", "7H", "6G"] }, inch: { external: ["1A", "2A", "3A"], internal: ["1B", "2B", "3B"] } };

export const isInchThread = (name: string): boolean => !/^\s*M/i.test(name);

/** The class a thread takes when none is set: 6g and 6H for metric threads, 2A and 2B for Unified threads. */
export const defaultThreadClass = (name: string, external: boolean): string => (isInchThread(name) ? (external ? "2A" : "2B") : external ? "6g" : "6H");

/** The callout of a thread: "M6X1 - 6G". The class is left out when it is empty. */
export function threadCallout(f: Pick<ThreadFeature, "thread" | "tclass">, external: boolean): string {
  const cls = f.tclass === undefined ? defaultThreadClass(f.thread, external) : f.tclass.trim();
  return `${f.thread.trim().toUpperCase()}${cls ? ` - ${cls.toUpperCase()}` : ""}`;
}

/** What the engine reports of a thread feature, where the part ends up: the thread along the axis of its face. */
export interface ThreadGeom {
  /** Where the thread starts and ends on the axis of the face. */
  p0: V3;
  p1: V3;
  /** Radius of the face, mm. */
  r: number;
  /** True on a shaft, false in a bore. */
  external: boolean;
  /** Length of the face along its axis, mm. */
  span: number;
}

/** The thread for the drawing: its callout lines, and the axis and diameters that the views draw. */
export interface ThreadNote {
  name: string;
  major: number;
  minor: number;
  pitch: number;
  p0: V3;
  p1: V3;
  external: boolean;
  /** The thread runs the whole length of its face, so no line marks its end. */
  full: boolean;
}

const num = (v: number): string => {
  const s = Number(v.toFixed(2)).toString();
  return s === "-0" ? "0" : s;
};

/**
 * The callouts and the drawn threads of the thread features. A callout is a hole note for the diameter of the face, so
 * the end view of the shaft carries it with the other diameter callouts. A feature with a name this program does not
 * read, or an error, adds nothing.
 */
export function threadNotes(features: { type: string; suppressed?: boolean; id?: string }[], geoms: Record<string, ThreadGeom> | undefined): { holes: HoleNote[]; threads: ThreadNote[] } {
  const holes: HoleNote[] = [];
  const threads: ThreadNote[] = [];
  for (const g of features) {
    if (g.type !== "thread" || g.suppressed) continue;
    const f = g as unknown as ThreadFeature;
    const geom = geoms?.[f.id];
    const spec = threadSpec(f.thread);
    if (!geom || !spec) continue;
    const length = Math.hypot(geom.p1[0] - geom.p0[0], geom.p1[1] - geom.p0[1], geom.p1[2] - geom.p0[2]);
    const name = threadCallout(f, geom.external);
    holes.push({ dia: 2 * geom.r, aux: [], lines: [name, geom.external ? `LENGTH ${num(length)}` : `${DEPTH} ${num(length)}`], thread: f.thread.trim(), line: { p: geom.p0, q: geom.p1, external: geom.external } });
    threads.push({ name, major: spec.major, minor: spec.minor, pitch: spec.pitch, p0: geom.p0, p1: geom.p1, external: geom.external, full: length >= geom.span - 1e-6 });
  }
  return { holes, threads };
}

/**
 * The groove of a modeled thread in the plane through the axis, as a closed outline: x is the distance from the axis
 * and y runs along the axis from the middle of the groove. The flanks make the 60 degree form of ISO 68-1 and ASME
 * B1.1: the crest is P/8 wide at the major diameter and the root P/4 wide at the minor diameter of the basic profile, so
 * an external groove is 7P/8 wide at the major diameter and P/4 at the minor, and an internal groove is 3P/4 wide at the
 * minor diameter and P/8 at the major. The groove reaches `over` past the surface of the part, so that the cut leaves
 * no skin. `r` is the radius of the face the thread lies on.
 */
export function threadGroove(major: number, minor: number, pitch: number, r: number, external: boolean, over: number): V2[] {
  const R = major / 2;
  const m = minor / 2;
  const P = pitch;
  const slope = Math.tan(Math.PI / 6);
  // The flanks run straight on past the surface of the part, so that no corner of the groove lies on that surface; the
  // groove then goes straight out. The flank of a groove widens by 2 tan 30 degrees for each unit of radius.
  const step = 0.04 * P;
  if (external) {
    const x = Math.max(R, r) + step;
    const w = P / 8 + (x - m) * slope;
    const out = x + over;
    return [[m, -P / 8], [x, -w], [out, -w], [out, w], [x, w], [m, P / 8]];
  }
  const x = Math.min(m, r) - step;
  const w = (3 * P) / 8 + (m - x) * slope;
  const inn = x - over;
  return [[R, -P / 16], [R, P / 16], [x, w], [inn, w], [inn, -w], [x, -w]];
}

/**
 * The area of the groove that lies in the material, mm2, and the distance of its centroid from the axis, for the volume of
 * the thread. `from` is the smallest radius with material, the radius of a bore that is larger than the minor diameter.
 */
export function threadGrooveArea(major: number, minor: number, pitch: number, external: boolean, from = 0): { area: number; radius: number } {
  const R = major / 2;
  const m = minor / 2;
  const P = pitch;
  // A trapezoid between the minor and major radius: widths w0 at the minor radius and w1 at the major radius.
  const [w0, w1] = external ? [P / 4, (7 * P) / 8] : [(3 * P) / 4, P / 8];
  const a = Math.max(m, from);
  const wa = w0 + ((w1 - w0) * (a - m)) / (R - m);
  const h = R - a;
  const area = ((wa + w1) / 2) * h;
  const cy = (h * (wa + 2 * w1)) / (3 * (wa + w1));
  return { area, radius: a + cy };
}

/** The designation of the standard series nearest in size to a diameter: the coarse metric threads first, then the Unified ones. */
export function nearestThread(diameter: number): string {
  const all = [...THREAD_GROUPS[0].names, ...THREAD_GROUPS[2].names];
  let best = all[0];
  let gap = Infinity;
  for (const n of all) {
    const g = Math.abs((threadSpec(n)?.major ?? Infinity) - diameter);
    if (g < gap - 1e-9) (best = n), (gap = g);
  }
  return best;
}
