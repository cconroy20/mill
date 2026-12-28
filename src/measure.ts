// Measure tool: the entities a user picks, the numbers derived from them, and the panel and
// annotation that show the numbers. Exact values come from the kernel (measurekernel.ts, in
// the worker); this file holds the types, the vector algebra on the kernel's answers, and the
// interface, and has no dependency on the geometry library.
import type { EdgeMeta } from "./engine.ts";
import type { V3 } from "./model.ts";
import { dist, dot, sub, cross } from "./model.ts";
import { fmtLen, fmtLenUnit, fmtNum, getLengthUnit, h } from "./util.ts";
import { segControl } from "./panel.ts";
import type { Viewer } from "./viewer.ts";

/** A picked entity. In an assembly, `inst` names the placed part; a corner's point is in the coordinates of the assembly. */
/**
 * A face, edge or corner to measure. `like` describes a face or edge in the part's own coordinates, so that a build
 * on another kernel, where the ids differ, finds it again by its shape and place.
 */
export type Ref = ({ kind: "face"; id: number } | { kind: "edge"; id: number } | { kind: "vertex"; p: V3 }) & { inst?: string; like?: RefLike };
export interface RefLike {
  type: string;
  /** The center of a face or the middle of an edge. */
  c: V3;
  /** The area of a face or the length of an edge. */
  size: number;
  n?: V3;
  r?: number;
}

const sameRef = (a: Ref | null, b: Ref | null): boolean =>
  !!a && !!b && a.kind === b.kind && a.inst === b.inst && (a.kind === "vertex" ? b.kind === "vertex" && dist(a.p, b.p) < 1e-9 : a.id === (b as { id: number }).id);

/** What the kernel reports about one entity. */
export interface Geo {
  kind: "face" | "edge" | "vertex";
  type: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "other" | "line" | "circle" | "curve" | "point";
  area?: number;
  length?: number;
  normal?: V3; // flat face, unit
  radius?: number; // cylinder, sphere, circular edge
  axis?: { p: V3; d: V3 }; // cylinder axis, or the axis through the center of a circular edge
  center?: V3; // circular edge, sphere
  dir?: V3; // straight edge, unit
  point?: V3; // vertex
  full?: boolean; // a closed circle, as opposed to an arc
  a?: V3;
  b?: V3;
}

export interface MeasureReply {
  geos: Geo[];
  distance?: number;
  p1?: V3;
  p2?: V3;
}

export interface Row {
  label: string;
  value?: number;
  unit?: "mm" | "mm²" | "°";
  text?: string;
}

export interface Annotation {
  a: V3;
  b: V3;
  label: string;
  dashed?: boolean;
}

export interface Computed {
  title: string;
  rows: Row[];
  lines: Annotation[];
}

const ANGLE_TOL = 0.01; // degrees: "parallel" and "perpendicular" are stated within this
const LEN_TOL = 1e-6;

const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const norm3 = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const deg = (r: number): number => (r * 180) / Math.PI;

export const MINUS = "−";

/** Display text of a row's value: true minus sign, units after the number. */
export function rowText(r: Row): string {
  if (r.text !== undefined) return r.text.replace(/-/g, MINUS);
  // Rows hold millimeters; lengths and areas are shown in the display unit.
  const inch = getLengthUnit() === "in";
  if (r.unit === "mm") return fmtLenUnit(r.value ?? 0, 3).replace("-", MINUS);
  if (r.unit === "mm²" && inch) return `${fmtNum((r.value ?? 0) / 25.4 ** 2, 4)} in²`;
  const v = fmtNum(r.value ?? 0, 3).replace("-", MINUS);
  return r.unit === "°" ? `${v}°` : r.unit ? `${v} ${r.unit}` : v;
}

/** What goes on the clipboard: the bare number with an ASCII minus, so it pastes into a field. */
export function rowCopy(r: Row): string {
  if (r.text !== undefined) return r.text;
  if (r.unit === "mm") return fmtLen(r.value ?? 0, 4);
  return fmtNum(r.unit === "mm²" && getLengthUnit() === "in" ? (r.value ?? 0) / 25.4 ** 2 : r.value ?? 0, 4);
}

/** An axis or edge direction has no sign; show the one whose first nonzero component is positive. */
const canon = (v: V3): V3 => {
  const k = v.findIndex((x) => Math.abs(x) > 1e-9);
  return k >= 0 && v[k] < 0 ? [-v[0] || 0, -v[1] || 0, -v[2] || 0] : v;
};
const triple = (v: V3): string => `(${v.map((x) => fmtNum(x, 3)).join(", ")})`;

const KIND_NAME: Record<string, string> = {
  plane: "Flat face",
  cylinder: "Cylindrical face",
  cone: "Conical face",
  sphere: "Spherical face",
  torus: "Toroidal face",
  other: "Curved face",
  line: "Straight edge",
  circle: "Circular edge",
  curve: "Curved edge",
  point: "Vertex",
};
export const geoName = (g: Geo): string => {
  if (g.type === "circle" && !g.full) return "Circular arc";
  return KIND_NAME[g.type] ?? "Entity";
};

/** The numbers that belong to one entity alone. */
export function describeOne(g: Geo): Computed {
  const rows: Row[] = [];
  if (g.kind === "vertex") {
    const p = g.point!;
    rows.push({ label: "X", value: p[0], unit: "mm" }, { label: "Y", value: p[1], unit: "mm" }, { label: "Z", value: p[2], unit: "mm" });
  } else if (g.kind === "face") {
    rows.push({ label: "area", value: g.area, unit: "mm²" });
    if (g.type === "plane") rows.push({ label: "normal", text: triple(g.normal!) });
    if (g.radius !== undefined) {
      rows.push({ label: "radius", value: g.radius, unit: "mm" }, { label: "diameter", value: 2 * g.radius, unit: "mm" });
    }
    if (g.type === "cylinder") rows.push({ label: "axis", text: triple(canon(g.axis!.d)) });
  } else {
    rows.push({ label: "length", value: g.length, unit: "mm" });
    if (g.type === "circle") {
      rows.push({ label: "radius", value: g.radius, unit: "mm" }, { label: "diameter", value: 2 * g.radius!, unit: "mm" });
      rows.push({ label: "center", text: triple(g.center!) });
    }
    if (g.type === "line") rows.push({ label: "direction", text: triple(canon(g.dir!)) });
  }
  return { title: geoName(g), rows, lines: [] };
}

type Center = { pt: V3 } | { pt?: undefined; p: V3; d: V3 };

function centerOf(g: Geo): Center | null {
  if (g.type === "circle" && g.center) return { pt: g.center };
  if (g.type === "sphere" && g.center) return { pt: g.center };
  if (g.type === "cylinder" && g.axis) return { p: g.axis.p, d: g.axis.d };
  return null;
}

const footOnLine = (pt: V3, p: V3, d: V3): V3 => add3(p, mul3(d, dot(sub(pt, p), d)));

/** Closest pair of points between two centers (a point or an axis line). */
function closest(a: Center, b: Center): [V3, V3] {
  if (a.pt && b.pt) return [a.pt, b.pt];
  if (a.pt && !b.pt) return [a.pt, footOnLine(a.pt, b.p, b.d)];
  if (!a.pt && b.pt) return [footOnLine(b.pt, a.p, a.d), b.pt];
  const l1 = a as { p: V3; d: V3 };
  const l2 = b as { p: V3; d: V3 };
  const n = cross(l1.d, l2.d);
  if (norm3(n) < 1e-9) return [l1.p, footOnLine(l1.p, l2.p, l2.d)];
  const w = sub(l2.p, l1.p);
  const nn = dot(n, n);
  const t = dot(cross(w, l2.d), n) / nn;
  const s = dot(cross(w, l1.d), n) / nn;
  return [add3(l1.p, mul3(l1.d, t)), add3(l2.p, mul3(l2.d, s))];
}

const lineDir = (g: Geo): V3 | null => (g.type === "plane" ? g.normal! : g.type === "line" ? g.dir! : null);

/** Angle in degrees between two flat faces, two straight edges, or a face and an edge; else null. */
export function angleBetween(a: Geo, b: Geo): number | null {
  const u = lineDir(a);
  const v = lineDir(b);
  if (!u || !v) return null;
  const c = Math.min(1, Math.abs(dot(u, v)));
  const between = deg(Math.acos(c));
  return a.type !== b.type ? 90 - between : between;
}

/** All the numbers for two picked entities. */
export function describePair(a: Geo, b: Geo, reply: MeasureReply): Computed {
  const rows: Row[] = [];
  const lines: Annotation[] = [];
  const p1 = reply.p1 ?? [0, 0, 0];
  const p2 = reply.p2 ?? [0, 0, 0];
  const minDist = reply.distance ?? dist(p1, p2);
  const mm = (label: string, value: number): Row => ({ label, value, unit: "mm" });
  const ang = angleBetween(a, b);
  const parallelFaces = a.type === "plane" && b.type === "plane" && ang !== null && ang < ANGLE_TOL;

  if (parallelFaces) {
    // The gap between two parallel planes is measured along the normal, so it is exact however the faces overlap.
    const n = a.normal!;
    const s = dot(n, sub(p2, p1));
    const gap = Math.abs(s);
    rows.push(mm("distance", gap));
    if (minDist > gap + LEN_TOL) rows.push(mm("closest distance", minDist));
    const sep = mul3(n, s);
    rows.push(mm("ΔX", sep[0]), mm("ΔY", sep[1]), mm("ΔZ", sep[2]));
    lines.push({ a: p1, b: add3(p1, sep), label: `${fmtLenUnit(gap, 3)}` });
  } else {
    rows.push(mm("minimum distance", minDist));
    const sep = sub(p2, p1);
    rows.push(mm("ΔX", sep[0]), mm("ΔY", sep[1]), mm("ΔZ", sep[2]));
    lines.push({ a: p1, b: p2, label: `${fmtLenUnit(minDist, 3)}` });
  }

  const ca = centerOf(a);
  const cb = centerOf(b);
  if (ca && cb) {
    const [q1, q2] = closest(ca, cb);
    const d = sub(q2, q1);
    rows.push(mm("center distance", norm3(d)), mm("center ΔX", d[0]), mm("center ΔY", d[1]), mm("center ΔZ", d[2]));
    lines.push({ a: q1, b: q2, label: `${fmtLenUnit(norm3(d), 3)}`, dashed: true });
  }

  if (ang !== null) {
    rows.push({ label: "angle", value: ang, unit: "°" });
    const bothSame = a.type === b.type;
    if (bothSame && ang > ANGLE_TOL && ang < 90 - ANGLE_TOL) rows.push({ label: "supplement", value: 180 - ang, unit: "°" });
    if (ang < ANGLE_TOL) rows.push({ label: "relation", text: "parallel" });
    else if (Math.abs(ang - 90) < ANGLE_TOL) rows.push({ label: "relation", text: "perpendicular" });
  }
  return { title: `${geoName(a)} and ${geoName(b).toLowerCase()}`, rows, lines };
}

export function compute(reply: MeasureReply): Computed {
  return reply.geos.length === 2 ? describePair(reply.geos[0], reply.geos[1], reply) : describeOne(reply.geos[0]);
}

// ---------- interface ----------

/**
 * What is measured: the part being edited, or the placed parts of an assembly. The source finds the entity under the
 * pointer, has the kernel measure the picks, and shows which entities are picked and which one is under the pointer.
 */
export interface MeasureSource {
  refAt(cx: number, cy: number): Ref | null;
  measure(refs: Ref[]): Promise<MeasureReply>;
  select(picks: Ref[]): void;
  hover(ref: Ref | null): void;
  /** An edge as a line through space, for a source that draws picked and hovered edges in the overlay. */
  edgePath?(ref: Ref): V3[] | null;
  /** The point under the pointer for an end of a ruler: a corner within a few pixels, or the point of the surface. */
  pointAt(cx: number, cy: number): V3 | null;
  /** The flat face under the pointer for a grid: the point under the pointer, the normal, and the corners of its triangles. */
  planeAt(cx: number, cy: number): { o: V3; n: V3; pts: V3[] } | null;
}

/**
 * Aids laid in the view that stay until cleared: a ruler between two points, marked off in the length unit, and a
 * grid on the plane of a flat face, its lines `step` apart through the point clicked. The grid spans the face (in the
 * axes u and v of the plane, from lo to hi) with a step to spare on each side.
 */
export type Aid =
  | { kind: "ruler"; a: V3; b: V3 }
  | { kind: "grid"; o: V3; u: V3; v: V3; step: number; lo: [number, number]; hi: [number, number]; pts: V3[] };

export type MeasureMode = "measure" | "ruler" | "grid";

/** A round step for marks at least `least` millimeters apart: 1, 2 or 5 times a power of ten of the length unit. */
export function niceStep(least: number): number {
  const u = getLengthUnit() === "in" ? 25.4 : 1;
  const x = Math.max(least / u, 1e-9);
  const p = 10 ** Math.floor(Math.log10(x));
  const m = [1, 2, 5, 10].find((k) => k * p >= x * (1 - 1e-9))!;
  return m * p * u;
}

/** In-plane axes of a grid: u along X where the plane allows (else along the line of the plane and XY), v = n x u. */
export function planeAxes(n: V3): { u: V3; v: V3 } {
  const pref: V3 = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  let u = cross(pref, n);
  const l = norm3(u);
  u = mul3(u, 1 / l);
  return { u, v: cross(n, u) };
}

/** The extent of a grid on a face: the corners of the face in the axes of the plane, out to whole steps and one more. */
export function gridSpan(o: V3, u: V3, v: V3, pts: V3[], step: number): { lo: [number, number]; hi: [number, number] } {
  let lu = 0, hu = 0, lv = 0, hv = 0;
  for (const p of pts) {
    const d = sub(p, o);
    const a = dot(d, u);
    const b = dot(d, v);
    lu = Math.min(lu, a); hu = Math.max(hu, a); lv = Math.min(lv, b); hv = Math.max(hv, b);
  }
  const lo: [number, number] = [(Math.floor(lu / step - 1e-9) - 1) * step, (Math.floor(lv / step - 1e-9) - 1) * step];
  const hi: [number, number] = [(Math.ceil(hu / step + 1e-9) + 1) * step, (Math.ceil(hv / step + 1e-9) + 1) * step];
  return { lo, hi };
}

/** The most lines a grid draws in each direction: a finer step is coarsened to keep within it. */
const GRID_LINES = 120;

export interface MeasureDeps {
  viewer: Viewer;
  host: HTMLElement; // the viewport: panel and overlay are children
  /** The source in use now: the part, or the assembly while one is open. */
  source: () => MeasureSource;
  onChange: () => void; // mode switched on or off, for the toolbar and status line
}

/** The part being edited as a measure source: faces and edges of its solid, and the corners where edges end. */
export function partSource(viewer: Viewer, kernel: { measure(refs: Ref[]): Promise<MeasureReply> }, edges: () => EdgeMeta[]): MeasureSource {
  /** The vertex (edge endpoint) within a few pixels of the pointer, if it is not hidden behind the part. */
  const vertexAt = (cx: number, cy: number): V3 | null => {
    const v = viewer;
    const r = v.dom.getBoundingClientRect();
    const cands: { p: V3; d: number }[] = [];
    for (const e of edges()) {
      if (e.seam) continue;
      for (const p of [e.a, e.b]) {
        const s = v.project(p);
        const d = Math.hypot(r.left + s[0] - cx, r.top + s[1] - cy);
        if (d <= VERTEX_PX) cands.push({ p, d });
      }
    }
    cands.sort((a, b) => a.d - b.d);
    const toCam = v.viewDirection();
    const tol = 4 / v.pixelsPerUnit();
    for (const c of cands) {
      if (v.isClipped(c.p)) continue;
      const s = v.project(c.p);
      const hit = v.pick(r.left + s[0], r.top + s[1], { faces: true });
      if (hit && hit.kind === "face" && dot(sub(c.p, hit.point), toCam) < -tol) continue;
      return c.p;
    }
    return null;
  };
  return {
    refAt(cx, cy) {
      const vp = vertexAt(cx, cy);
      if (vp) return { kind: "vertex", p: vp };
      const p = viewer.pick(cx, cy, { faces: true, edges: true });
      if (p && (p.kind === "face" || p.kind === "edge")) return { kind: p.kind, id: p.id };
      return null;
    },
    pointAt(cx, cy) {
      return vertexAt(cx, cy) ?? viewer.surfaceAt(cx, cy);
    },
    planeAt(cx, cy) {
      const p = viewer.pick(cx, cy, { faces: true });
      const f = p?.kind === "face" ? viewer.faceMeta(p.id) : undefined;
      if (!p || p.kind !== "face" || !f?.planar) return null;
      return { o: p.point, n: f.n, pts: viewer.facePoints(p.id) };
    },
    // Each face or edge also goes with its description, by which the kernel finds it if its build has other ids.
    measure: (refs) =>
      kernel.measure(
        refs.map((r) => {
          if (r.kind === "face") {
            const f = viewer.faceMeta(r.id);
            return f ? { ...r, like: { type: f.type, c: f.c, size: f.area, n: f.n, r: f.axis?.r } } : r;
          }
          if (r.kind === "edge") {
            const e = viewer.edgeMeta(r.id);
            return e ? { ...r, like: { type: e.type, c: e.m, size: e.len } } : r;
          }
          return r;
        }),
      ),
    select: (picks) => viewer.setSelection(picks.flatMap((r) => (r.kind === "vertex" ? [] : [{ kind: r.kind, id: r.id }]))),
    hover: (ref) => viewer.setHover(ref && ref.kind !== "vertex" ? { kind: ref.kind, id: ref.id } : null),
  };
}

const SVGNS = "http://www.w3.org/2000/svg";

/** A ruler or grid drawn in the view: its elements stand, and update sets their coordinates for the view. */
type AidItem = { live?: boolean; ruler?: { a: V3; b: V3; live?: boolean }; update: (v: Viewer) => void };

function mkEl(tag: string, attrs: Record<string, string | number>, parent: Element): SVGElement {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, val] of Object.entries(attrs)) el.setAttribute(k, String(val));
  parent.append(el);
  return el;
}

function setA(el: Element, attrs: Record<string, number>): void {
  for (const k in attrs) el.setAttribute(k, String(attrs[k]));
}
const VERTEX_PX = 7;

export class MeasureTool {
  active = false;
  picks: Ref[] = [];
  computed: Computed | null = null;
  error = "";
  private hoverRef: Ref | null = null;
  mode: MeasureMode = "measure";
  aids: Aid[] = [];
  /** The first end of the ruler being laid, and the point under the pointer that the second end would take. */
  private rulerStart: V3 | null = null;
  private rulerTip: V3 | null = null;
  /** The face the last grid was laid on. */
  private gridFace: Ref | null = null;
  private svg: SVGSVGElement;
  private aidsG?: SVGGElement;
  private dynG?: SVGGElement;
  private aidItems: AidItem[] = [];
  private aidsKey = "";
  private stamp = "";
  private panel: HTMLElement | null = null;
  private seq = 0;

  private d: MeasureDeps;
  private insetBefore = 0;

  constructor(deps: MeasureDeps) {
    this.d = deps;
    this.svg = document.createElementNS(SVGNS, "svg") as SVGSVGElement;
    this.svg.id = "measure-overlay";
    deps.host.append(this.svg);
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    // The panel docks on the right: views fitted while it is open keep the model clear of the panel.
    this.insetBefore = this.d.viewer.rightInset;
    if (!this.insetBefore) this.d.viewer.rightInset = 286;
    this.render();
    this.d.onChange();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (!this.insetBefore) this.d.viewer.rightInset = 0;
    this.rulerStart = this.rulerTip = null;
    this.clear();
    this.render();
    this.d.onChange();
  }

  toggle(): void {
    if (this.active) this.stop();
    else this.start();
  }

  clear(): void {
    this.picks = [];
    this.computed = null;
    this.error = "";
    this.seq++;
    this.hoverRef = null;
    const src = this.d.source();
    src.select([]);
    src.hover(null);
    this.render();
  }

  /** The solid was rebuilt: face and edge ids may have changed, so the picks are dropped. */
  onRebuild(): void {
    if (this.active && this.picks.length) this.clear();
  }

  refAt(cx: number, cy: number): Ref | null {
    return this.d.source().refAt(cx, cy);
  }

  hover(cx: number, cy: number): void {
    if (this.mode === "ruler") {
      const ref = this.refAt(cx, cy);
      this.rulerTip = this.d.source().pointAt(cx, cy);
      this.setHover(ref?.kind === "vertex" ? ref : null);
      this.d.viewer.dom.style.cursor = this.rulerTip ? "crosshair" : "";
      this.drawOverlay(false);
      return;
    }
    if (this.mode === "grid") {
      const ref = this.refAt(cx, cy);
      const flat = ref?.kind === "face" && !!this.d.source().planeAt(cx, cy);
      // The face just given a grid is not tinted, so the grid on it reads clearly.
      this.setHover(flat && !sameRef(ref, this.gridFace) ? ref : null);
      this.d.viewer.dom.style.cursor = flat ? "pointer" : "";
      this.drawOverlay(false);
      return;
    }
    const ref = this.refAt(cx, cy);
    if (!sameRef(ref, this.hoverRef) || !ref) {
      this.hoverRef = ref;
      this.d.source().hover(ref);
    }
    this.d.viewer.dom.style.cursor = ref ? "pointer" : "";
    this.drawOverlay(false);
  }

  private setHover(ref: Ref | null): void {
    if (sameRef(ref, this.hoverRef) || (!ref && !this.hoverRef)) return;
    this.hoverRef = ref;
    this.d.source().hover(ref);
  }

  /** Measure between picks, lay rulers, or lay grids on flat faces. Rulers and grids stay when the mode changes. */
  setMode(mode: MeasureMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.rulerStart = this.rulerTip = null;
    this.clear();
    this.d.onChange();
  }

  /** Take away every ruler and grid. */
  clearAids(): void {
    this.aids = [];
    this.rulerStart = null;
    this.render();
  }

  /** Take away one ruler or grid. */
  removeAid(index: number): void {
    this.aids.splice(index, 1);
    this.render();
  }

  /** Lay a ruler from a to b. */
  addRuler(a: V3, b: V3): void {
    if (dist(a, b) < LEN_TOL) return;
    this.aids.push({ kind: "ruler", a, b });
    this.render();
  }

  /** Lay a grid on a flat face: through the point o, normal n, spanning the points pts; step in millimeters, or chosen. */
  addGrid(o: V3, n: V3, pts: V3[], step?: number): void {
    const { u, v } = planeAxes(n);
    // The size of the face across its larger direction sets a spacing of about a twelfth of it.
    const along = (w: V3) => (pts.length ? pts : [o]).map((p) => dot(p, w));
    const size = Math.max(...[u, v].map((w) => Math.max(...along(w)) - Math.min(...along(w))));
    this.aids.push({ kind: "grid", o, u, v, step: 1, lo: [0, 0], hi: [0, 0], pts: pts.length ? pts : [o] });
    this.setGridStep(step ?? niceStep(size / 12));
  }

  /** The step of a grid (the last one laid, if no index is given), in millimeters; made coarser if the grid would have too many lines. */
  setGridStep(step: number, index?: number): void {
    const g = index === undefined ? [...this.aids].reverse().find((x) => x.kind === "grid") : this.aids[index];
    if (!g || g.kind !== "grid" || !(step > 0)) return;
    let s = step;
    for (let k = 0; k < 40; k++) {
      const span = gridSpan(g.o, g.u, g.v, g.pts, s);
      if ((span.hi[0] - span.lo[0]) / s <= GRID_LINES && (span.hi[1] - span.lo[1]) / s <= GRID_LINES) {
        Object.assign(g, { step: s }, span);
        break;
      }
      s *= 2;
    }
    this.render();
  }

  /** The words of the status line for the mode. */
  hint(): string {
    if (this.mode === "ruler")
      return this.rulerStart ? "Ruler: click where the ruler ends · Esc to drop this ruler" : "Ruler: click where a ruler starts, on a corner or a surface · Esc to leave";
    if (this.mode === "grid") return "Grid: click a flat face to lay a grid on it · Esc to leave";
    return this.picks.length === 1
      ? "Click a second face, edge or corner to measure between the two · Esc to leave"
      : "Click a face, an edge or a corner · click a second to measure between the two · click again to start over · Esc to leave";
  }

  /** Esc: drop the ruler being laid, if there is one. Returns true if that used the key. */
  escape(): boolean {
    if (this.mode !== "ruler" || !this.rulerStart) return false;
    this.rulerStart = null;
    this.render();
    this.d.onChange();
    return true;
  }

  /** The pointer left the view: nothing is under it. */
  leave(): void {
    this.rulerTip = null;
    if (this.hoverRef) {
      this.hoverRef = null;
      this.d.source().hover(null);
    }
    this.drawOverlay();
  }

  async clickAt(cx: number, cy: number): Promise<void> {
    if (this.mode === "ruler") {
      const p = this.d.source().pointAt(cx, cy);
      if (!p) return;
      if (!this.rulerStart) this.rulerStart = p;
      else {
        this.addRuler(this.rulerStart, p);
        this.rulerStart = null;
      }
      this.render();
      this.d.onChange();
      return;
    }
    if (this.mode === "grid") {
      const src = this.d.source();
      const f = src.planeAt(cx, cy);
      if (!f) return;
      // A corner of the face near the pointer is the origin of the grid, so lines run through it.
      const ref = src.refAt(cx, cy);
      const o = ref?.kind === "vertex" && Math.abs(dot(sub(ref.p, f.o), f.n)) < 1e-6 ? ref.p : f.o;
      this.gridFace = src.refAt(cx, cy);
      this.setHover(null);
      this.addGrid(o, f.n, f.pts);
      return;
    }
    const ref = this.refAt(cx, cy);
    if (!ref) {
      if (this.picks.length) this.clear();
      return;
    }
    await this.pick(ref);
  }

  /** Add a pick. A third pick starts over with the new entity. */
  async pick(ref: Ref): Promise<void> {
    if (!this.active) this.start();
    if (this.picks.length >= 2) this.picks = [];
    this.picks.push(ref);
    this.computed = null;
    this.error = "";
    const my = ++this.seq;
    this.highlight();
    this.render();
    try {
      const reply = await this.d.source().measure(this.picks);
      if (my !== this.seq) return;
      this.computed = compute(reply);
    } catch (err: any) {
      if (my !== this.seq) return;
      this.error = String(err?.message ?? err);
    }
    this.render();
  }

  private highlight(): void {
    this.d.source().select(this.picks);
  }

  /** What the tests read: the picks, the rows as displayed, and the annotation. */
  result(): { picks: Ref[]; title: string; rows: { label: string; text: string; copy: string }[]; lines: Annotation[]; error: string } {
    const c = this.computed;
    return {
      picks: this.picks.slice(),
      title: c?.title ?? "",
      rows: (c?.rows ?? []).map((r) => ({ label: r.label, text: rowText(r), copy: rowCopy(r) })),
      lines: c?.lines ?? [],
      error: this.error,
    };
  }

  // ---------- drawing ----------

  render(): void {
    this.renderPanel();
    this.drawOverlay();
  }

  /** The camera moved: draw again, unless the view is the one last drawn. */
  redraw(): void {
    if (!this.active && !this.aids.length) return;
    if (this.camStamp() === this.stamp) return;
    this.drawOverlay();
  }

  /** What fixes where a point lands on the screen. */
  private camStamp(): string {
    const v = this.d.viewer;
    const c = v.camera;
    return `${c.position.toArray()}|${c.quaternion.toArray()}|${c.zoom}|${c.left},${c.right},${c.top},${c.bottom}|${v.dom.clientWidth}x${v.dom.clientHeight}`;
  }

  private renderPanel(): void {
    if (!this.active) {
      this.panel?.remove();
      this.panel = null;
      return;
    }
    if (!this.panel) {
      this.panel = h("div", { id: "measurepanel" });
      this.d.host.append(this.panel);
    }
    const head = h("div", { class: "mhead" }, h("span", { class: "mtitle" }, "Measure"), h("button", { title: "Leave measure mode (Esc)", onclick: () => this.stop() }, "✕"));
    const LABEL: Record<MeasureMode, [string, string]> = {
      measure: ["Measure", "Measure between two faces, edges or corners"],
      ruler: ["Ruler", "Lay a ruler between two points, kept until cleared"],
      grid: ["Grid", "Lay a grid on a flat face, kept until cleared"],
    };
    const seg = segControl((["measure", "ruler", "grid"] as MeasureMode[]).map((m) => [m, ...LABEL[m]] as const), this.mode, (m) => this.setMode(m), { class: "mmode", attr: "mode" });
    const body: HTMLElement[] = [seg];
    if (this.mode === "measure") {
      if (this.error) body.push(h("div", { class: "mnote" }, this.error));
      else if (!this.picks.length) body.push(h("div", { class: "mnote" }, "Click a face, an edge or a corner."));
      else if (!this.computed) body.push(h("div", { class: "mnote" }, "Measuring"));
      else {
        // What was picked, then the rows that carry a number: a zero ΔX, ΔY or ΔZ is left out, and the relation
        // (parallel, perpendicular) joins the angle on one line.
        body.push(h("div", { class: "msub" }, this.computed.title));
        const relation = this.computed.rows.find((r) => r.label === "relation");
        const shown = this.computed.rows.filter((r) => r !== relation && !(r.label.startsWith("Δ") && Math.abs(r.value ?? 0) < LEN_TOL));
        for (const r of shown) {
          const val = h("button", { class: "mval", title: "Copy the value", "data-label": r.label }, rowText(r) + (r.label === "angle" && relation ? `, ${relation.text}` : ""));
          val.addEventListener("click", () => {
            void navigator.clipboard?.writeText(rowCopy(r)).catch(() => {});
            val.classList.add("copied");
            window.setTimeout(() => val.classList.remove("copied"), 700);
          });
          body.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, `${r.label} =`), val));
        }
        if (this.picks.length === 1) body.push(h("div", { class: "mnote" }, "Click a second face, edge or corner to measure between the two."));
      }
    } else if (this.mode === "ruler") {
      body.push(h("div", { class: "mnote" }, this.rulerStart ? "Click where the ruler ends." : "Click where a ruler starts. A corner near the pointer is taken exactly."));
    } else {
      body.push(h("div", { class: "mnote" }, "Click a flat face. The lines of the grid run through the point clicked, or through a corner near the pointer."));
    }
    // The rulers and grids in the view, each with its length or spacing and a button that takes it away.
    if (this.aids.length) {
      const inch = getLengthUnit() === "in";
      const list = h("div", { class: "maids" });
      this.aids.forEach((aid, i) => {
        const remove = h("button", { class: "maidx", title: `Remove this ${aid.kind}`, "aria-label": `Remove this ${aid.kind}`, onclick: () => this.removeAid(i) }, "✕");
        if (aid.kind === "ruler") {
          const len = dist(aid.a, aid.b);
          const val = h("button", { class: "mval", title: "Copy the value", "data-label": "length" }, fmtLenUnit(len, 3));
          val.addEventListener("click", () => void navigator.clipboard?.writeText(String(+(inch ? len / 25.4 : len).toFixed(4))).catch(() => {}));
          list.append(h("div", { class: "mrow", "data-aid": i }, h("span", { class: "mlab" }, "Ruler"), h("span", { class: "maidv" }, val, remove)));
        } else {
          const input = h("input", { class: "mstep", type: "text", "data-key": "grid-step", value: fmtNum(inch ? aid.step / 25.4 : aid.step, 4), title: "The spacing of the lines of the grid" }) as HTMLInputElement;
          input.addEventListener("change", () => {
            const x = parseFloat(input.value);
            if (x > 0) this.setGridStep(inch ? x * 25.4 : x, i);
          });
          input.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") input.blur();
          });
          list.append(h("div", { class: "mrow", "data-aid": i }, h("span", { class: "mlab" }, "Grid"), h("span", { class: "maidv" }, input, ` ${inch ? "in" : "mm"}`, remove)));
        }
      });
      body.push(list);
      if (this.aids.length > 1) body.push(h("button", { class: "mclear", "data-key": "clear-aids", onclick: () => this.clearAids() }, "Clear all"));
    }
    this.panel.replaceChildren(head, ...body);
  }

  /** The key of what the aids are, apart from where they fall on the screen: when it changes, their elements are made again. */
  private aidKey(): string {
    const parts: string[] = [getLengthUnit()];
    for (const x of this.aids) parts.push(x.kind === "grid" ? `g${x.o}|${x.u}|${x.v}|${x.step}|${x.lo}|${x.hi}` : `r${x.a}|${x.b}`);
    if (this.liveRuler()) parts.push("live");
    return parts.join(";");
  }

  /** The ruler being laid, from its start to the point under the pointer. */
  private liveRuler(): { a: V3; b: V3 } | null {
    if (this.active && this.mode === "ruler" && this.rulerStart && this.rulerTip && dist(this.rulerStart, this.rulerTip) >= LEN_TOL) return { a: this.rulerStart, b: this.rulerTip };
    return null;
  }

  /** Rulers and grids: their elements are made once, and on a change of view only their coordinates are set. all = false moves only the ruler being laid. */
  private syncAids(all: boolean): void {
    const v = this.d.viewer;
    const inch = getLengthUnit() === "in";
    const numText = (mm: number) => fmtNum(inch ? mm / 25.4 : mm, 4);
    const key = this.aidKey();
    const rebuilt = key !== this.aidsKey;
    if (rebuilt) {
      this.aidsKey = key;
      this.aidsG!.replaceChildren();
      this.aidItems = [];
      const live = this.liveRuler();
      // Grids under rulers.
      for (const g of this.aids) if (g.kind === "grid") this.aidItems.push(this.buildGrid(g, numText));
      const rulers: { a: V3; b: V3; live?: boolean }[] = this.aids.filter((x): x is Extract<Aid, { kind: "ruler" }> => x.kind === "ruler");
      for (const r of rulers) if (dist(r.a, r.b) >= LEN_TOL) this.aidItems.push(this.buildRuler(r, numText));
      if (live) this.aidItems.push(this.buildRuler({ ...live, live: true }, numText));
    }
    const live = this.liveRuler();
    for (const it of this.aidItems) {
      if (it.live && live) {
        it.ruler!.a = live.a;
        it.ruler!.b = live.b;
      }
      if (rebuilt || all || it.live) it.update(v);
    }
  }

  private buildGrid(g: Extract<Aid, { kind: "grid" }>, numText: (mm: number) => string): AidItem {
    const grp = mkEl("g", { class: "mgrid" }, this.aidsG!);
    const nu = Math.round((g.hi[0] - g.lo[0]) / g.step);
    const nv = Math.round((g.hi[1] - g.lo[1]) / g.step);
    type Mark = { el: SVGElement; label?: SVGElement; dir: 0 | 1; at: number; lab: boolean };
    const marks: Mark[] = [];
    const cls = (k: number) => (k === 0 ? "gaxis" : k % 5 === 0 ? "gmajor" : "gminor");
    const text = (label: string, c: string, anchor: string): SVGElement => {
      const t = mkEl("text", { class: c, "text-anchor": anchor }, grp);
      t.textContent = label.replace(/-/g, MINUS);
      return t;
    };
    for (let i = 0; i <= nu; i++) {
      const a = g.lo[0] + i * g.step;
      const k = Math.round(a / g.step);
      const el = mkEl("line", { class: cls(k) }, grp);
      const lab = k % 5 === 0 && i > 0 && i < nu;
      marks.push({ el, label: lab ? text(numText(a), "glabel", "middle") : undefined, dir: 0, at: a, lab });
    }
    for (let j = 0; j <= nv; j++) {
      const b = g.lo[1] + j * g.step;
      const k = Math.round(b / g.step);
      const el = mkEl("line", { class: cls(k) }, grp);
      const lab = k % 5 === 0 && j > 0 && j < nv;
      marks.push({ el, label: lab ? text(numText(b), "glabel", "end") : undefined, dir: 1, at: b, lab });
    }
    const stepLabel = text(`${fmtLenUnit(g.step, 4)} grid`, "glabel gstep", "start");
    return {
      update: (v) => {
        const at = (a: number, b: number) => v.project(add3(g.o, add3(mul3(g.u, a), mul3(g.v, b))));
        for (const m of marks) {
          const p = m.dir === 0 ? at(m.at, g.lo[1]) : at(g.lo[0], m.at);
          const q = m.dir === 0 ? at(m.at, g.hi[1]) : at(g.hi[0], m.at);
          setA(m.el, { x1: p[0], y1: p[1], x2: q[0], y2: q[1] });
          if (m.label) setA(m.label, m.dir === 0 ? { x: p[0], y: p[1] + 13 } : { x: p[0] - 5, y: p[1] + 4 });
        }
        const c = at(g.hi[0], g.hi[1]);
        setA(stepLabel, { x: c[0] + 4, y: c[1] - 6 });
      },
    };
  }

  /** A ruler: the line, marks across it at a round step at least 6 pixels apart, and the length at the middle. */
  private buildRuler(r: { a: V3; b: V3; live?: boolean }, numText: (mm: number) => string): AidItem {
    const grp = mkEl("g", { class: r.live ? "mruler live" : "mruler" }, this.aidsG!);
    const rline = mkEl("line", { class: "rline" }, grp);
    const ticks: SVGElement[] = [];
    const labels: SVGElement[] = [];
    const tickG = mkEl("g", {}, grp);
    const ends = [0, 1].map(() => mkEl("circle", { r: 3.5, class: "rend" }, grp));
    const rect = mkEl("rect", { height: 20, rx: 6, class: "rchip" }, grp);
    const mtext = mkEl("text", { class: "mtext", "text-anchor": "middle" }, grp);
    let shown = "";
    // The marks and their labels are kept in pools that grow and shrink as the number needed changes with the view.
    const fit = (pool: SVGElement[], n: number, tag: string, c: string): void => {
      while (pool.length < n) pool.push(mkEl(tag, { class: c, ...(tag === "text" ? { "text-anchor": "middle" } : {}) }, tickG));
      while (pool.length > n) pool.pop()!.remove();
    };
    const item: AidItem = {
      live: r.live,
      ruler: r,
      update: (v) => {
        const L = dist(r.a, r.b);
        const a = v.project(r.a);
        const b = v.project(r.b);
        const sx = b[0] - a[0];
        const sy = b[1] - a[1];
        const px = Math.hypot(sx, sy);
        setA(rline, { x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
        let nt = 0;
        const lab: { x: number; y: number; t: string }[] = [];
        const tk: number[][] = [];
        if (px > 1) {
          // The marks stand on the side of the line away from the top of the screen, so the labels read upright.
          let nx = -sy / px;
          let ny = sx / px;
          if (ny < 0) {
            nx = -nx;
            ny = -ny;
          }
          const step = niceStep((6 * L) / px);
          const n = Math.floor(L / step + 1e-9);
          const labelEvery = (10 * step * px) / L >= 46 ? 10 : (50 * step * px) / L >= 46 ? 50 : 0;
          for (let k = 0; k <= n; k++) {
            const t = (k * step) / L;
            const x = a[0] + sx * t;
            const y = a[1] + sy * t;
            const len = k % 10 === 0 ? 10 : k % 5 === 0 ? 7 : 4;
            tk.push([x, y, x + nx * len, y + ny * len]);
            if (labelEvery && k % labelEvery === 0 && k > 0 && (L - k * step) * (px / L) > 30) lab.push({ x: x + nx * 19, y: y + ny * 19 + 4, t: numText(k * step) });
          }
          nt = tk.length;
        }
        fit(ticks, nt, "line", "rtick");
        fit(labels, lab.length, "text", "rlabel");
        tk.forEach((c, i) => setA(ticks[i], { x1: c[0], y1: c[1], x2: c[2], y2: c[3] }));
        lab.forEach((l, i) => {
          setA(labels[i], { x: l.x, y: l.y });
          const t = l.t.replace(/-/g, MINUS);
          if (labels[i].textContent !== t) labels[i].textContent = t;
        });
        setA(ends[0], { cx: a[0], cy: a[1] });
        setA(ends[1], { cx: b[0], cy: b[1] });
        const label = fmtLenUnit(L, 3);
        const mx = (a[0] + b[0]) / 2;
        const my = (a[1] + b[1]) / 2 - 16;
        const w = label.length * 6.6 + 12;
        setA(rect, { x: mx - w / 2, y: my - 10, width: w });
        setA(mtext, { x: mx, y: my + 4 });
        if (label !== shown) {
          shown = label;
          mtext.textContent = label.replace(/-/g, MINUS);
        }
      },
    };
    return item;
  }

  /** all = false: the pointer moved, not the view, so the rulers and grids that stand still are left alone. */
  private drawOverlay(all = true): void {
    const svg = this.svg;
    if (!this.active && !this.aids.length) {
      svg.replaceChildren();
      this.aidsG = this.dynG = undefined;
      this.aidsKey = "";
      this.aidItems = [];
      return;
    }
    if (!this.aidsG || !this.dynG) {
      svg.replaceChildren();
      this.aidsG = mkEl("g", { class: "maids" }, svg) as SVGGElement;
      this.dynG = mkEl("g", { class: "mdyn" }, svg) as SVGGElement;
      this.aidsKey = "";
    }
    this.dynG.replaceChildren();
    if (all) this.stamp = this.camStamp();
    const v = this.d.viewer;
    const dynG = this.dynG;
    const mk = (tag: string, attrs: Record<string, string | number>, parent: Element = dynG): SVGElement => mkEl(tag, attrs, parent);
    const dot = (p: V3, cls: string) => {
      const s = v.project(p);
      mk("circle", { cx: s[0], cy: s[1], r: 5, class: cls });
    };
    this.syncAids(all);

    if (!this.active) return;
    if (this.mode === "ruler" && this.rulerStart) dot(this.rulerStart, "mdot pick");
    if (this.mode === "ruler" && this.rulerTip && !this.rulerStart) dot(this.rulerTip, "mdot hover");
    if (this.mode !== "measure") {
      if (this.hoverRef?.kind === "vertex") dot(this.hoverRef.p, "mdot hover");
      return;
    }
    // Edges are drawn here by a source that cannot show them in the view itself (the assembly).
    const src = this.d.source();
    if (src.edgePath) {
      const path = (r: Ref, cls: string) => {
        const pts = r.kind === "edge" ? src.edgePath!(r) : null;
        if (pts?.length) mk("polyline", { points: pts.map((p) => v.project(p).join(",")).join(" "), class: cls });
      };
      for (const r of this.picks) path(r, "medge pick");
      if (this.hoverRef && !this.picks.some((r) => sameRef(r, this.hoverRef))) path(this.hoverRef, "medge hover");
    }
    if (this.hoverRef?.kind === "vertex") dot(this.hoverRef.p, "mdot hover");
    for (const r of this.picks) if (r.kind === "vertex") dot(r.p, "mdot pick");
    // Every line first, then the labels, so no line crosses a label.
    for (const l of this.computed?.lines ?? []) {
      const a = v.project(l.a);
      const b = v.project(l.b);
      mk("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: l.dashed ? "mline dashed" : "mline" });
      for (const s of [a, b]) mk("circle", { cx: s[0], cy: s[1], r: 3.5, class: l.dashed ? "mend dashed" : "mend" });
    }
    for (const l of this.computed?.lines ?? []) {
      const a = v.project(l.a);
      const b = v.project(l.b);
      const mx = (a[0] + b[0]) / 2;
      // The center-to-center label sits below the line so it never covers the closest-point label.
      const my = (a[1] + b[1]) / 2 + (l.dashed ? 24 : 0);
      const w = l.label.length * 6.6 + 12;
      mk("rect", { x: mx - w / 2, y: my - 10, width: w, height: 20, rx: 6, class: l.dashed ? "mchip dashed" : "mchip" });
      const t = mk("text", { x: mx, y: my + 4, class: "mtext", "text-anchor": "middle" });
      t.textContent = l.label.replace(/-/g, MINUS);
    }
  }
}
