// 2D sketch editing on a plane: drawing tools, selection, handles, snapping.
// The sketch is drawn in an SVG overlay on top of the 3D viewport.
import type { Viewer } from "./viewer.ts";
import type { Anchor, AnchorAt, DimKind, Frame, LineRef, Profile, SizeRef, SketchDim, V2 } from "./model.ts";
import { builtShapes, bulgeArc, bulgeMid, bulgeThrough, newId, pathChains, profileArea, profileContains, profileLoops, profileOutline, segmentPoints, toWorld } from "./model.ts";
import { anchorPoint, anchorsOf, dropProfile, hasValue, kindOf, lineEdges, measureDim, profileLine, profilePoint, solveSketch } from "./sketchdims.ts";
import { dimGeometry, isDimension, mirrorAxis, labelDefault, lineEnds, pointerKind, segDistance } from "./dimgeom.ts";
import { evalLength, evalNumber, exprNames, fmtLen, getLengthUnit } from "./util.ts";
import { pruneShapeExprs, setShapeNumber } from "./params.ts";
import { interpolate, isThrough, moveSplineEnds, sampleSpline, splineCurve } from "./spline.ts";
import { ellipseOf, ellipsePath } from "./ellipse.ts";
import { movedProfile } from "./sketchops.ts";
import { shapeHatch } from "./twodhatch.ts";
import { extend, extendTarget, nearestSegment, split, trim, trimPiece, weld } from "./pathops.ts";

export type ConstraintTool = "coincident" | "horizontal" | "vertical" | "parallel" | "perpendicular" | "tangent" | "equal" | "symmetric" | "midpoint" | "collinear" | "concentric" | "fix";
export type SketchTool = "select" | "rect" | "crect" | "circle" | "ellipse" | "slot" | "text" | "poly" | "spline" | "trim" | "extend" | "split" | "project" | "dim" | ConstraintTool;

export const CONSTRAINT_TOOLS: SketchTool[] = ["coincident", "horizontal", "vertical", "parallel", "perpendicular", "tangent", "equal", "symmetric", "midpoint", "collinear", "concentric", "fix"];

/** What the sketcher edits and what undo steps restore. */
export interface SketchState {
  profiles: Profile[];
  dims: SketchDim[];
  /** What the host keeps beside the shapes (the layers of a 2D design), so that undo restores it with them. */
  extra?: unknown;
}

/** How a layer shows its shapes: the color, whether they are drawn, and whether they can be picked. */
export interface LayerLook {
  color: string;
  visible: boolean;
  locked: boolean;
}

interface AnchorSpot {
  anchor: Anchor;
  pt: V2;
}

const DIM_INK = "#52606d";
const SELECT_INK = "#f08c00";
const HOVER_INK = "#1c64f2";
const DRIVEN_INK = "#8a96a3";

/** What the pointer can pick in a sketch: a point, a line of a shape, or the rim of a circle or slot. */
type Pick =
  | { t: "pt"; anchor: Anchor; pt: V2 }
  | { t: "line"; index: number; edge: number; ends: [V2, V2] }
  | { t: "rim"; index: number; end: "center" | "p1" | "p2" }
  | { t: "arc"; index: number; edge: number; pts: V2[] }; // an arc edge of an outline, as a run of points
interface Allow {
  pt?: boolean;
  line?: boolean;
  rim?: boolean;
  arc?: boolean;
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

export const KIND_NAME: Record<DimKind, string> = {
  dx: "Horizontal distance",
  dy: "Vertical distance",
  dist: "Distance",
  pline: "Distance to a line",
  online: "Point on a line",
  angle: "Angle",
  coincident: "Coincident",
  concentric: "Concentric",
  midpoint: "Midpoint",
  collinear: "Collinear",
  horizontal: "Horizontal",
  vertical: "Vertical",
  parallel: "Parallel",
  perpendicular: "Perpendicular",
  tangent: "Tangent",
  cocircular: "One circle",
  equal: "Equal",
  symmetric: "Symmetric",
  fix: "Fixed",
};

/** Glyphs of the constraint badges, centered on the origin of an 18 px box. */
const GLYPH: Partial<Record<DimKind, string>> = {
  coincident: `<circle r="2.8" class="fill"/>`,
  horizontal: `<text y="4" text-anchor="middle">H</text>`,
  vertical: `<text y="4" text-anchor="middle">V</text>`,
  parallel: `<text y="4.4" text-anchor="middle">∥</text>`,
  perpendicular: `<text y="4.2" text-anchor="middle">⊥</text>`,
  equal: `<text y="4.6" text-anchor="middle">=</text>`,
  tangent: `<circle cx="0" cy="-1.6" r="3.5"/><path d="M-6 3.4h12"/>`,
  online: `<path d="M-6 4L6 -4"/><circle cx="0" cy="0" r="2.4" class="fill"/>`,
  symmetric: `<path d="M0 -6.2v12.4" stroke-dasharray="2 1.7"/><path d="M-2 -3.4L-5.6 0L-2 3.4Z"/><path d="M2 -3.4L5.6 0L2 3.4Z"/>`,
  concentric: `<circle r="5.2"/><circle r="2.2"/>`,
  midpoint: `<path d="M-6 4L6 -4"/><path d="M0 -3.4v6.8" stroke-dasharray="1.6 1.4"/><circle r="2.2" class="fill"/>`,
  collinear: `<path d="M-6.2 3.6L-1 0.4M1 -0.4L6.2 -3.6"/><path d="M-6.2 3.6L6.2 -3.6" stroke-dasharray="1 2.2"/>`,
  fix: `<circle cx="0" cy="-2.8" r="2.5" class="fill"/><path d="M-3 0h6M0 0v6.2"/>`,
};

type Draft =
  | { tool: "rect" | "crect"; a: V2; b: V2 }
  | { tool: "circle"; c: V2; p: V2 }
  | { tool: "slot"; p1: V2; p2: V2 | null; p: V2; r?: number }
  /** An ellipse: its center, the end of the first axis (null until clicked), and the point that sets the other radius. */
  | { tool: "ellipse"; c: V2; p1: V2 | null; p: V2 }
  /** bulges[k] bends the segment that leaves pts[k]; arc: the segment being placed is a tangent arc. */
  | { tool: "poly"; pts: V2[]; p: V2; bulges: number[]; arc: boolean; tangent: number[] } // tangent: edges drawn as tangent arcs
  /** A spline through the clicked points; p follows the pointer. */
  | { tool: "spline"; pts: V2[]; p: V2 };

interface Handle {
  at: V2;
  /** A smaller, hollow handle (the middle of a polygon edge). */
  minor?: boolean;
  /** Apply a drag of this handle to the profile. */
  move: (p: Profile, to: V2) => void;
  /** A through point (or interior pole) of the spline segment `seg`: place k of its list. */
  spl?: { seg: number; k: number };
}

export interface SketcherCallbacks {
  onChange: (committed: boolean) => void;
  onSelect: () => void;
  onCreate: (index: number) => void;
  onDimClick: (field: string) => void;
  onToolChange: () => void;
  /** A short message for the user (a refused pick, constraints dropped). */
  onNotice?: (msg: string) => void;
}

/** A length in the display unit, for labels in the sketch. */
export const fmt = (v: number): string => fmtLen(v, 3);
const fmtAngle = (v: number): string => {
  const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(3);
  return s.replace(/\.?0+$/, "") || "0";
};

const GRID_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 500];

export class Sketcher {
  active = false;
  frame!: Frame;
  profiles: Profile[] = [];
  /** Driving dimensions between shapes. Profiles are kept solved: resolve() after every change. */
  dims: SketchDim[] = [];
  /** Dimension id to solver message, for dimensions that cannot be applied or conflict. */
  problems = new Map<string, string>();
  /** Measured value of each dimension by id (driven dimensions included), from the last solve. */
  values: Record<string, number> = {};
  /** Ways the sketch can still move after the last solve; 0 means fully defined. */
  dof = 0;
  /** Dimension highlighted from outside the canvas (the inspector list). */
  hoverDim: string | null = null;
  tool: SketchTool = "rect";
  selected: number | null = null;
  selectedDim: string | null = null;
  snapPoints: V2[] = [];
  /** The host's own record, copied into every state for undo (see SketchState.extra). */
  extra: unknown = null;
  /** For a 2D design: how a layer looks, by the layer id of a shape. A shape of a hidden layer is not drawn or picked; a locked one is drawn but not picked. */
  layerLook: ((id: string | undefined) => LayerLook | null) | null = null;
  /** The layer that new shapes without a layer go to. */
  currentLayer = "";

  private draft: Draft | null = null;
  /** The through point of a spline picked by a click on its handle: Delete removes it. */
  private selSpl: { index: number; seg: number; k: number } | null = null;
  private lineWanted: ((ends: [V2, V2]) => void) | null = null;
  private lineHover: [V2, V2] | null = null;
  private cursor: V2 | null = null;
  private snapMark: V2 | null = null;
  private downPx: V2 | null = null;
  private draftFromDown = false;
  private drag: { kind: "move"; last: V2; moved: boolean } | { kind: "handle"; index: number; moved: boolean } | null = null;
  private listeners: [string, EventListener, EventTarget][] = [];
  /** The picks of the smart dimension and constraint tools so far, and what the pointer is over. */
  private picks: Pick[] = [];
  private hover: Pick | null = null;
  /** The dimension whose value field is open, drawn in place while the user types. */
  private placing: SketchDim | null = null;
  private mouse: V2 | null = null;
  private mouseSk: V2 | null = null;
  private shift = false;
  private labelMoved = false;
  private warnedFixed = false;
  private dimField: HTMLInputElement | null = null;

  constructor(
    private viewer: Viewer,
    private svg: SVGElement,
    private cb: SketcherCallbacks,
  ) {
    this.svg.addEventListener("click", (ev) => {
      const el = (ev.target as Element).closest("[data-field]");
      if (el && this.active) this.cb.onDimClick(el.getAttribute("data-field")!);
      const dm = (ev.target as Element).closest("[data-dim]");
      // The first click selects and redraws the label, so a double click is read from the click count.
      if (dm && this.active && !this.labelMoved) {
        const id = dm.getAttribute("data-dim")!;
        if (ev.detail >= 2) this.editDim(id);
        else this.pickDim(id);
      }
    });
    this.svg.addEventListener("pointerdown", (ev) => this.labelDragStart(ev as PointerEvent));
  }

  /** True when a click with Shift held belongs to the sketch (the camera must not take it). */
  get claimsShift(): boolean {
    return this.tool === "dim";
  }

  start(frame: Frame, profiles: Profile[], snapPoints: V2[], dims: SketchDim[] = []): void {
    this.frame = frame;
    this.profiles = JSON.parse(JSON.stringify(profiles));
    this.dims = JSON.parse(JSON.stringify(dims));
    this.selectedDim = null;
    this.dimReset();
    this.resolve();
    this.snapPoints = snapPoints;
    this.selected = null;
    this.draft = null;
    this.tool = profiles.length ? "select" : "rect";
    this.active = true;
    const dom = this.viewer.dom;
    const on = (name: string, fn: (ev: any) => void, target: EventTarget = dom) => {
      target.addEventListener(name, fn as EventListener);
      this.listeners.push([name, fn as EventListener, target]);
    };
    on("pointerdown", (ev) => this.pointerDown(ev));
    on("pointermove", (ev) => this.pointerMove(ev));
    on("pointerup", (ev) => this.pointerUp(ev));
    on("dblclick", () => this.finishPoly());
    on("pointerleave", () => {
      this.cursor = null;
      this.snapMark = null;
      this.render();
    });
    this.render();
  }

  /** How the layer of a shape looks, or null outside a 2D design. */
  private look(p: Profile): LayerLook | null {
    return this.layerLook ? this.layerLook(p.layer) : null;
  }

  /** A copy of the editable state, for undo. */
  state(): SketchState {
    return JSON.parse(JSON.stringify({ profiles: this.profiles, dims: this.dims, ...(this.extra != null ? { extra: this.extra } : {}) }));
  }

  setState(s: SketchState): void {
    this.profiles = JSON.parse(JSON.stringify(s.profiles));
    this.dims = JSON.parse(JSON.stringify(s.dims ?? []));
    if (s.extra !== undefined) this.extra = JSON.parse(JSON.stringify(s.extra));
    this.selectedDim = null;
    this.dimReset();
    this.resolve();
  }

  /**
   * Apply the dimensions to the profiles in place (so references held by the inspector stay valid)
   * and refresh the list of problems. Call after every change to a shape or a dimension.
   */
  resolve(hold: number[] = []): void {
    this.problems = new Map();
    // A shape without a layer joins the current layer (a trim or a split may have made a new shape).
    if (this.layerLook && this.currentLayer) for (const p of this.profiles) if (!p.layer) p.layer = this.currentLayer;
    const r = solveSketch(this.profiles, this.dims, { hold });
    r.profiles.forEach((q, i) => Object.assign(this.profiles[i], q));
    pruneShapeExprs(this.profiles, this.vars());
    for (const p of r.problems) if (!this.problems.has(p.id)) this.problems.set(p.id, p.message);
    this.values = r.values;
    this.dof = r.dof;
  }

  /** The parameters changed while the sketch is open: write the numbers behind every expression again. */
  applyVars(): void {
    const vars = this.vars();
    for (const d of this.dims) {
      const v = d.expr ? evalNumber(d.expr, vars) : null;
      if (v !== null) d.value = v;
    }
    for (const p of this.profiles) {
      for (const [key, expr] of Object.entries(p.exprs ?? {})) {
        const v = evalNumber(expr, vars);
        if (v !== null) setShapeNumber(p, key, v);
      }
    }
    this.resolve();
    this.render();
  }

  // ---------- dimension list interface (used by the inspector) ----------

  /** Change fields of a dimension or constraint (value, driven, name, ...) and solve again. */
  updateDim(id: string, patch: Partial<SketchDim>, committed = true): void {
    const d = this.dims.find((q) => q.id === id);
    if (!d) return;
    Object.assign(d, patch);
    for (const k of Object.keys(patch) as (keyof SketchDim)[]) if (patch[k] === undefined) delete d[k];
    this.resolve();
    this.cb.onChange(committed);
    this.render();
  }

  addDim(d: SketchDim): void {
    this.dims.push(d);
    this.resolve();
    this.cb.onChange(true);
    this.render();
  }

  removeDim(id: string): void {
    this.dims = this.dims.filter((d) => d.id !== id);
    if (this.selectedDim === id) this.selectedDim = null;
    if (this.hoverDim === id) this.hoverDim = null;
    this.resolve();
    this.cb.onSelect();
    this.cb.onChange(true);
    this.render();
  }

  selectDim(id: string | null): void {
    this.selectedDim = id;
    if (id !== null) this.selected = null;
    this.cb.onSelect();
    this.render();
  }

  setHoverDim(id: string | null): void {
    if (this.hoverDim === id) return;
    this.hoverDim = id;
    this.render();
  }

  stop(): void {
    this.closeField();
    this.active = false;
    for (const [name, fn, target] of this.listeners) target.removeEventListener(name, fn);
    this.listeners = [];
    this.draft = null;
    this.layerLook = null;
    this.extra = null;
    this.svg.innerHTML = "";
  }

  setTool(t: SketchTool): void {
    this.tool = t;
    this.draft = null;
    this.dimReset();
    this.closeField();
    if (t !== "select") this.selected = null;
    if (t !== "select") this.selectedDim = null;
    this.cb.onToolChange();
    this.cb.onSelect();
    this.render();
  }

  /** Escape: abandon the shape being drawn, or fall back to the select tool. Returns false if nothing to cancel. */
  cancel(): boolean {
    if (this.lineWanted) {
      this.wantLine(null);
      return true;
    }
    if (this.dimField || this.picks.length) {
      this.closeField();
      this.dimReset();
      this.render();
      return true;
    }
    if (this.draft) {
      this.draft = null;
      this.render();
      return true;
    }
    if (this.tool !== "select") {
      this.setTool("select");
      return true;
    }
    if (this.selected !== null || this.selectedDim !== null) {
      this.selected = null;
      this.selectedDim = null;
      this.cb.onSelect();
      this.render();
      return true;
    }
    return false;
  }

  deleteSelected(): void {
    if (this.selectedDim !== null) {
      this.dims = this.dims.filter((d) => d.id !== this.selectedDim);
      this.selectedDim = null;
      this.resolve();
      this.cb.onSelect();
      this.cb.onChange(true);
      this.render();
      return;
    }
    if (this.selected === null) return;
    if (this.selSpl && this.selSpl.index === this.selected && this.deleteSplinePoint()) return;
    const r = dropProfile(this.profiles, this.dims, this.selected);
    this.profiles = r.profiles;
    this.dims = r.dims;
    this.resolve();
    this.selected = null;
    this.cb.onSelect();
    this.cb.onChange(true);
    this.render();
  }

  /**
   * Delete removes the picked through point of a spline. When the last one goes, the spline is a straight segment, or
   * (a piece of a closed spline) a curve that still leaves and meets its neighbors smoothly.
   */
  private deleteSplinePoint(): boolean {
    const sp = this.selSpl!;
    this.selSpl = null;
    const p = this.profiles[sp.index];
    const sg = p?.type === "path" ? p.segs.find((o) => o.id === sp.seg) : undefined;
    if (!sg?.spline) return false;
    if (!isThrough(sg.spline)) {
      this.notice("A spline from a file keeps its control points. Delete the whole segment, or draw a new spline");
      this.render();
      return true;
    }
    sg.spline.through.splice(sp.k, 1);
    if (!sg.spline.through.length && !sg.spline.ends) delete sg.spline;
    this.resolve();
    this.cb.onChange(true);
    this.render();
    return true;
  }

  // ---------- geometry helpers ----------

  private px(p: V2): V2 {
    return this.viewer.project(toWorld(this.frame, p));
  }

  private gridStep(): number {
    const ppu = this.viewer.pixelsPerUnit();
    // Round steps in the display unit: fractions of a millimeter or of an inch.
    const k = getLengthUnit() === "in" ? 2.54 : 1;
    return (GRID_STEPS.find((s) => s * k * ppu >= 5) ?? 1000) * k;
  }

  private keyPoints(skip: number | null): V2[] {
    const pts: V2[] = [[0, 0], ...this.snapPoints];
    this.profiles.forEach((p, i) => {
      if (i === skip || this.look(p)?.visible === false) return;
      if (p.type === "circle" || p.type === "text") pts.push([p.x, p.y]);
      else if (p.type === "slot") pts.push([p.x1, p.y1], [p.x2, p.y2]);
      else if (p.type === "rect") pts.push([p.x, p.y], ...profileOutline(p));
      else if (p.type === "path") pts.push(...p.pts.map((q) => [q.x, q.y] as V2));
      else pts.push(...p.pts);
    });
    return pts;
  }

  private snap(ev: PointerEvent, skip: number | null = null, alignTo: V2 | null = null): V2 | null {
    const raw = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    this.snapMark = null;
    if (!raw) return null;
    if (ev.metaKey || ev.ctrlKey) return raw;
    const ppu = this.viewer.pixelsPerUnit();
    const reach = 9 / ppu;
    let best: V2 | null = null;
    let bestD = reach;
    for (const k of this.keyPoints(skip)) {
      const d = Math.hypot(k[0] - raw[0], k[1] - raw[1]);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    if (best) {
      this.snapMark = best;
      return [best[0], best[1]];
    }
    const step = this.gridStep();
    const out: V2 = [Math.round(raw[0] / step) * step, Math.round(raw[1] / step) * step];
    // Horizontal / vertical alignment with the previous point of a polygon.
    if (alignTo) {
      if (Math.abs(raw[0] - alignTo[0]) < reach) out[0] = alignTo[0];
      if (Math.abs(raw[1] - alignTo[1]) < reach) out[1] = alignTo[1];
    }
    return out;
  }

  private handles(p: Profile): Handle[] {
    switch (p.type) {
      case "text":
        return []; // moved by dragging the letters; sized in the panel
      case "rect": {
        if (p.rot) return [];
        const corners: V2[] = [
          [p.x - p.w / 2, p.y - p.h / 2],
          [p.x + p.w / 2, p.y - p.h / 2],
          [p.x + p.w / 2, p.y + p.h / 2],
          [p.x - p.w / 2, p.y + p.h / 2],
        ];
        return corners.map((at, i) => ({
          at,
          move: (q: Profile, to: V2) => {
            if (q.type !== "rect") return;
            const opp = corners[(i + 2) % 4];
            q.w = Math.max(Math.abs(to[0] - opp[0]), 1e-3);
            q.h = Math.max(Math.abs(to[1] - opp[1]), 1e-3);
            q.x = (to[0] + opp[0]) / 2;
            q.y = (to[1] + opp[1]) / 2;
          },
        }));
      }
      case "circle":
        return [
          {
            at: [p.x + p.r, p.y],
            move: (q, to) => {
              if (q.type === "circle") q.r = Math.max(Math.hypot(to[0] - q.x, to[1] - q.y), 1e-3);
            },
          },
        ];
      case "slot": {
        const dx = p.x2 - p.x1;
        const dy = p.y2 - p.y1;
        const l = Math.hypot(dx, dy) || 1;
        return [
          {
            at: [p.x1, p.y1],
            move: (q, to) => {
              if (q.type === "slot") [q.x1, q.y1] = to;
            },
          },
          {
            at: [p.x2, p.y2],
            move: (q, to) => {
              if (q.type === "slot") [q.x2, q.y2] = to;
            },
          },
          {
            at: [(p.x1 + p.x2) / 2 - (dy / l) * p.r, (p.y1 + p.y2) / 2 + (dx / l) * p.r],
            move: (q, to) => {
              if (q.type !== "slot") return;
              const ex = q.x2 - q.x1;
              const ey = q.y2 - q.y1;
              const el = Math.hypot(ex, ey) || 1;
              q.r = Math.max(Math.abs(((to[0] - q.x1) * -ey + (to[1] - q.y1) * ex) / el), 1e-3);
            },
          },
        ];
      }
      case "poly": {
        const n = p.pts.length;
        const corners: Handle[] = p.pts.map((at, i) => ({
          at: [at[0], at[1]] as V2,
          move: (q: Profile, to: V2) => {
            if (q.type === "poly") q.pts[i] = [to[0], to[1]];
          },
        }));
        // The middle of each edge bends the edge into an arc; back near the chord the edge is straight again.
        const bends: Handle[] = p.pts.map((a, i) => ({
          at: bulgeMid(a, p.pts[(i + 1) % n], p.bulge?.[i] || 0),
          minor: true,
          move: (q: Profile, to: V2) => {
            if (q.type !== "poly") return;
            const b = bulgeThrough(q.pts[i], q.pts[(i + 1) % n], to);
            const bulge = (q.bulge ?? new Array(n).fill(0)).slice();
            while (bulge.length < n) bulge.push(0);
            bulge[i] = Math.abs(b) < 0.04 ? 0 : Math.max(-8, Math.min(8, round6(b)));
            if (bulge.some(Boolean)) q.bulge = bulge;
            else delete q.bulge;
          },
        }));
        return [...corners, ...bends];
      }
      case "path": {
        const at = new Map(p.pts.map((q) => [q.id, [q.x, q.y] as V2]));
        const points: Handle[] = p.pts.map((pt) => ({
          at: [pt.x, pt.y] as V2,
          move: (q: Profile, to: V2) => {
            const t = q.type === "path" ? q.pts.find((o) => o.id === pt.id) : undefined;
            if (!t || q.type !== "path") return;
            // The exact B-splines that end here follow the point.
            const d: V2 = [to[0] - t.x, to[1] - t.y];
            for (const sg of q.segs) {
              if (!sg.spline || isThrough(sg.spline)) continue;
              if (sg.a === pt.id) sg.spline = moveSplineEnds(sg.spline, d, [0, 0]);
              else if (sg.b === pt.id) sg.spline = moveSplineEnds(sg.spline, [0, 0], d);
            }
            [t.x, t.y] = to;
          },
        }));
        // A spline shows its through points (or, for an exact B-spline, its interior poles) as handles.
        const spline: Handle[] = [];
        for (const sg of p.segs) {
          if (!sg.spline || !at.has(sg.a) || !at.has(sg.b)) continue;
          const list: V2[] = isThrough(sg.spline) ? sg.spline.through : sg.spline.poles.slice(1, -1);
          list.forEach((v, k) => {
            spline.push({
              at: [v[0], v[1]] as V2,
              minor: true,
              spl: { seg: sg.id, k },
              move: (q: Profile, to: V2) => {
                const t = q.type === "path" ? q.segs.find((o) => o.id === sg.id) : undefined;
                if (!t?.spline) return;
                if (isThrough(t.spline)) t.spline.through[k] = [to[0], to[1]];
                else t.spline.poles[k + 1] = [to[0], to[1]];
              },
            });
          });
        }
        const bends: Handle[] = p.segs
          .filter((sg) => at.has(sg.a) && at.has(sg.b) && !sg.spline)
          .map((sg) => ({
            at: bulgeMid(at.get(sg.a)!, at.get(sg.b)!, sg.bulge || 0),
            minor: true,
            move: (q: Profile, to: V2) => {
              if (q.type !== "path") return;
              const t = q.segs.find((o) => o.id === sg.id);
              const a = q.pts.find((o) => o.id === sg.a);
              const b = q.pts.find((o) => o.id === sg.b);
              if (!t || !a || !b) return;
              const v = bulgeThrough([a.x, a.y], [b.x, b.y], to);
              if (Math.abs(v) < 0.04) delete t.bulge;
              else t.bulge = Math.max(-8, Math.min(8, round6(v)));
            },
          }));
        return [...points, ...bends, ...spline];
      }
    }
  }

  private hitProfile(ev: PointerEvent): number | null {
    const rect = this.viewer.dom.getBoundingClientRect();
    const m: V2 = [ev.clientX - rect.left, ev.clientY - rect.top];
    const raw = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    let best: number | null = null;
    let bestArea = Infinity;
    this.profiles.forEach((p, i) => {
      const lk = this.look(p);
      if (lk && (!lk.visible || lk.locked)) return;
      const pts = profileOutline(p).map((q) => this.px(q));
      let near = false;
      // A path is hit on its segments; the run of sample points is not one closed outline.
      if (p.type === "path") near = !!raw && nearestSegment([p], raw, 6 / this.viewer.pixelsPerUnit()) !== null;
      for (let k = 0; p.type !== "path" && k < pts.length; k++) {
        const a = pts[k];
        const b = pts[(k + 1) % pts.length];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((m[0] - a[0]) * dx + (m[1] - a[1]) * dy) / l2));
        if (Math.hypot(m[0] - (a[0] + t * dx), m[1] - (a[1] + t * dy)) < 6) near = true;
      }
      // Text is picked anywhere in the box round the letters, not only on the strokes of the letters.
      const inside = raw ? (p.type === "text" ? profileContains({ type: "poly", pts: profileOutline(p) }, raw) : profileContains(p, raw)) : false;
      const area = profileArea(p);
      if ((near || inside) && area < bestArea) {
        best = i;
        bestArea = area;
      }
    });
    return best;
  }

  // ---------- pointer events ----------

  private pointerDown(ev: PointerEvent): void {
    if (ev.button !== 0 || ev.altKey || (ev.shiftKey && !this.claimsShift)) return; // other buttons and modifiers move the camera
    const rect = this.viewer.dom.getBoundingClientRect();
    this.downPx = [ev.clientX - rect.left, ev.clientY - rect.top];
    this.draftFromDown = false;
    if (this.lineWanted) {
      const hit = this.pickAt(this.downPx, { line: true });
      if (hit?.t === "line") {
        const fn = this.lineWanted;
        this.lineWanted = null;
        this.lineHover = null;
        this.cb.onToolChange();
        fn(hit.ends);
      }
      return;
    }

    if (this.isPickTool()) {
      this.dimClick(ev);
      return;
    }
    if (this.tool === "trim" || this.tool === "extend" || this.tool === "split") {
      this.trimClick(ev);
      return;
    }
    if (this.tool === "project") {
      const k = this.guideAt(this.mousePx(ev));
      if (k < 0) return;
      this.selected = this.adoptGuide(k);
      this.selectedDim = null;
      this.cb.onSelect();
      this.cb.onChange(true);
      this.render();
      return;
    }
    if (this.tool === "select") {
      if (this.selected !== null) {
        const hs = this.handles(this.profiles[this.selected]);
        const hit = hs.findIndex((h) => {
          const q = this.px(h.at);
          return Math.hypot(q[0] - this.downPx![0], q[1] - this.downPx![1]) < 9;
        });
        if (hit >= 0 && this.isFixed(this.selected)) this.fixedNotice();
        else if (hit >= 0) {
          const sp = hs[hit].spl;
          this.selSpl = sp ? { index: this.selected, seg: sp.seg, k: sp.k } : null;
          this.drag = { kind: "handle", index: hit, moved: false };
          this.viewer.dom.setPointerCapture(ev.pointerId);
          return;
        }
      }
      this.selSpl = null;
      const i = this.hitProfile(ev);
      if (i !== this.selected || this.selectedDim !== null) {
        this.selected = i;
        this.selectedDim = null;
        this.cb.onSelect();
      }
      if (i !== null && this.isFixed(i)) this.fixedNotice();
      else if (i !== null) {
        const p = this.snap(ev, i);
        if (p) {
          this.drag = { kind: "move", last: p, moved: false };
          this.viewer.dom.setPointerCapture(ev.pointerId);
        }
      }
      this.render();
      return;
    }

    const align = (this.draft?.tool === "poly" || this.draft?.tool === "spline") ? this.draft.pts[this.draft.pts.length - 1] : null;
    const p = this.snap(ev, null, align);
    if (!p) return;
    if (!this.draft && this.tool === "text") {
      // A click puts a line of text there, a capital about 24 pixels high; the words are typed in the panel.
      const raw = 24 / this.viewer.pixelsPerUnit();
      const mag = 10 ** Math.floor(Math.log10(raw));
      const size = [1, 2, 5, 10].map((k) => k * mag).reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a));
      this.create({ type: "text", x: p[0], y: p[1], text: "Text", size });
      this.render();
      return;
    }
    if (!this.draft) {
      this.draftFromDown = true;
      if (this.tool === "rect" || this.tool === "crect") this.draft = { tool: this.tool, a: p, b: p };
      else if (this.tool === "circle") this.draft = { tool: "circle", c: p, p };
      else if (this.tool === "slot") this.draft = { tool: "slot", p1: p, p2: null, p };
      else if (this.tool === "ellipse") this.draft = { tool: "ellipse", c: p, p1: null, p };
      else if (this.tool === "poly") this.draft = { tool: "poly", pts: [p], p, bulges: [], arc: false, tangent: [] };
      else if (this.tool === "spline") this.draft = { tool: "spline", pts: [p], p };
    } else {
      this.slotRadius(ev);
      this.advance(p);
    }
    this.render();
  }

  private pointerMove(ev: PointerEvent): void {
    if (this.lineWanted) {
      const hit = this.pickAt(this.mousePx(ev), { line: true });
      this.lineHover = hit?.t === "line" ? hit.ends : null;
      this.render();
      return;
    }
    if (this.drag) {
      const sel = this.selected!;
      const p = this.snap(ev, sel);
      if (!p) return;
      const prof = this.profiles[sel];
      if (this.drag.kind === "handle") {
        this.handles(prof)[this.drag.index]?.move(prof, p);
        this.drag.moved = true;
        this.resolve([sel]);
      } else {
        const dx = p[0] - this.drag.last[0];
        const dy = p[1] - this.drag.last[1];
        if (dx || dy) {
          moveProfile(prof, dx, dy);
          this.drag.last = p;
          this.drag.moved = true;
          this.resolve([sel]);
        }
      }
      this.cb.onChange(false);
      this.render();
      return;
    }
    if (this.tool === "trim" || this.tool === "extend" || this.tool === "split") {
      const t = this.trimTarget(ev);
      if (!t) this.trimHover = null;
      else if (this.tool === "trim") this.trimHover = t.piece.pts;
      else if (this.tool === "extend") this.trimHover = extendTarget(this.profiles, t.index, t.seg, t.at)?.pts ?? null;
      else {
        // Split: a short tick across the segment where the new point would go.
        const h = nearestSegment(this.profiles, t.at, 1e9);
        this.trimHover = h ? [t.at, t.at] : null;
      }
      this.render();
      return;
    }
    if (this.isPickTool()) {
      this.mouse = this.mousePx(ev);
      this.mouseSk = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
      this.shift = ev.shiftKey;
      if (!this.dimField) this.hover = this.pickAt(this.mouse, this.allowNow());
      this.render();
      return;
    }
    const align = (this.draft?.tool === "poly" || this.draft?.tool === "spline") ? this.draft.pts[this.draft.pts.length - 1] : null;
    const p = this.snap(ev, null, align);
    this.cursor = p;
    const d = this.draft;
    if (p && d) {
      if ("b" in d) d.b = p;
      else d.p = p;
      this.slotRadius(ev);
    }
    this.render();
  }

  private mousePx(ev: PointerEvent): V2 {
    const rect = this.viewer.dom.getBoundingClientRect();
    return [ev.clientX - rect.left, ev.clientY - rect.top];
  }

  /** A fixed shape stays where it is: a drag of it is refused with a short message. */
  private isFixed(i: number | null): boolean {
    if (i !== null && this.profiles[i]?.external) return true; // a projected edge follows the part
    return i !== null && this.dims.some((d) => kindOf(d) === "fix" && d.a.kind === "profile" && d.a.index === i);
  }

  private fixedNotice(): void {
    if (this.warnedFixed) return;
    this.warnedFixed = true;
    setTimeout(() => (this.warnedFixed = false), 1500);
    const projected = this.selected !== null && !!this.profiles[this.selected]?.external;
    this.notice(projected ? "A projected edge follows the part and cannot be moved in the profile" : "That shape is fixed. A click with the Fix tool frees the shape");
  }

  private pointerUp(ev: PointerEvent): void {
    if (this.drag) {
      const moved = this.drag.moved;
      const handle = this.drag.kind === "handle" ? this.drag.index : -1;
      this.drag = null;
      try {
        this.viewer.dom.releasePointerCapture(ev.pointerId);
      } catch {
        /* capture was not set */
      }
      if (moved && handle >= 0) this.joinDragged(handle);
      if (moved) this.cb.onChange(true);
      this.render();
      return;
    }
    if (!this.draft || !this.draftFromDown || !this.downPx) return;
    // Press-drag-release also completes a step, as well as click-move-click.
    const rect = this.viewer.dom.getBoundingClientRect();
    const moved = Math.hypot(ev.clientX - rect.left - this.downPx[0], ev.clientY - rect.top - this.downPx[1]);
    this.draftFromDown = false;
    if (moved > 6) {
      const align = (this.draft.tool === "poly" || this.draft.tool === "spline") ? this.draft.pts[this.draft.pts.length - 1] : null;
      const p = this.snap(ev, null, align);
      this.slotRadius(ev);
      if (p) this.advance(p);
      this.render();
    }
  }

  /** The width of a slot snaps as a value (to the grid step), not as a cursor position. */
  private slotRadius(ev: PointerEvent): void {
    const d = this.draft;
    if (!d || d.tool !== "slot" || !d.p2) return;
    const raw = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    if (!raw) return;
    const dx = d.p2[0] - d.p1[0];
    const dy = d.p2[1] - d.p1[1];
    const l = Math.hypot(dx, dy) || 1;
    let r = Math.abs(((raw[0] - d.p1[0]) * -dy + (raw[1] - d.p1[1]) * dx) / l);
    if (!(ev.metaKey || ev.ctrlKey)) {
      const step = this.gridStep() / 2;
      r = Math.max(step, Math.round(r / step) * step);
    }
    d.r = r;
    this.snapMark = null;
  }

  /** Advance the shape being drawn with a new clicked point. */
  private advance(p: V2): void {
    const d = this.draft;
    if (!d) return;
    switch (d.tool) {
      case "rect":
      case "crect": {
        d.b = p;
        const prof = draftProfile(d);
        this.draft = null;
        if (prof) this.create(prof);
        break;
      }
      case "circle": {
        d.p = p;
        const prof = draftProfile(d);
        this.draft = null;
        if (prof) this.create(prof);
        break;
      }
      case "ellipse": {
        if (!d.p1) {
          if (Math.hypot(p[0] - d.c[0], p[1] - d.c[1]) > 1e-9) d.p1 = p;
        } else {
          d.p = p;
          const prof = draftProfile(d);
          this.draft = null;
          if (prof) this.create(prof);
        }
        break;
      }
      case "slot": {
        if (!d.p2) {
          if (Math.hypot(p[0] - d.p1[0], p[1] - d.p1[1]) > 1e-9) d.p2 = p;
        } else {
          d.p = p;
          const prof = draftProfile(d);
          this.draft = null;
          if (prof) this.create(prof);
        }
        break;
      }
      case "spline": {
        const first = this.px(d.pts[0]);
        const here = this.px(p);
        if (d.pts.length >= 3 && Math.hypot(first[0] - here[0], first[1] - here[1]) < 10) this.finishSpline(true);
        else {
          const last = d.pts[d.pts.length - 1];
          if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) d.pts.push(p);
        }
        break;
      }
      case "poly": {
        const first = this.px(d.pts[0]);
        const here = this.px(p);
        if (d.pts.length >= 2 && Math.hypot(first[0] - here[0], first[1] - here[1]) < 10) {
          // Closing on the first point: in arc mode the closing edge is the tangent arc.
          if (d.arc) d.tangent.push(d.bulges.length);
          d.bulges.push(d.arc ? draftBulge(d, d.pts[0]) : 0);
          d.arc = false;
          if (d.pts.length >= 3 || d.bulges.some(Boolean)) this.finishPoly(true);
          else d.bulges.pop();
        } else {
          const last = d.pts[d.pts.length - 1];
          if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) {
            if (d.arc) d.tangent.push(d.bulges.length);
            d.bulges.push(d.arc ? draftBulge(d, p) : 0);
            d.pts.push(p);
            d.arc = false;
            // A construction line is one segment: the second click completes the line.
            if (this.constructionMode && d.pts.length === 2 && !d.bulges[0]) this.finishPoly();
          }
        }
        break;
      }
    }
  }

  /** True while a shape is partly drawn. */
  get drawing(): boolean {
    return this.draft !== null;
  }

  finishPoly(closed = false): void {
    const d = this.draft;
    if (d?.tool === "spline") return this.finishSpline(false); // Enter ends a spline open
    if (!d || d.tool !== "poly") return;
    this.draft = null;
    const bulge = d.bulges.slice(0, d.pts.length);
    while (bulge.length < d.pts.length) bulge.push(0); // the closing edge is straight unless the last click set an arc
    void closed;
    if (d.pts.length >= 3 || (d.pts.length === 2 && (bulge.some(Boolean) || this.constructionMode))) {
      // An arc drawn tangent to the line before stays tangent: one constraint per such arc.
      const index = this.profiles.length;
      const n = d.pts.length;
      d.tangent.forEach((k) => {
        const prev = (k - 1 + n) % n;
        if (bulge[k] && !bulge[prev] && prev !== k) this.dims.push(this.newDim("tangent", { la: { index, edge: prev }, lb: { index, edge: k } }));
      });
      this.create(bulge.some(Boolean) ? { type: "poly", pts: d.pts, bulge } : { type: "poly", pts: d.pts });
    }
    this.render();
  }

  /**
   * End the chain being drawn without closing: the lines and arcs become a path. An end placed on a point of an
   * existing path shares that point, so chains drawn in several goes join up (and close a loop when both ends land).
   */
  finishOpen(): void {
    const d = this.draft;
    if (d?.tool === "spline") return this.finishSpline(false);
    if (!d || d.tool !== "poly") return;
    this.draft = null;
    this.commitChain(d.pts, (k) => (d.bulges[k] ? { bulge: d.bulges[k] } : {}));
  }

  /**
   * End a spline: open, from the first point to the last through the ones between; or closed, as two splines that
   * meet at the first point and at the point halfway round (each through its own points). At each join the two share
   * one direction, that of the line from the point before to the point after, so the closed curve has no corner.
   */
  finishSpline(closed = false): void {
    const d = this.draft;
    if (!d || d.tool !== "spline") return;
    this.draft = null;
    const pts = d.pts;
    if (pts.length < 2 || (closed && pts.length < 3)) {
      this.render();
      return;
    }
    if (closed) {
      const n = pts.length;
      const m = Math.floor(n / 2);
      const dirAt = (k: number): V2 => {
        const a = pts[(k + n - 1) % n], b = pts[(k + 1) % n];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      };
      const t0 = dirAt(0), tm = dirAt(m);
      this.commitChain([pts[0], pts[m], pts[0]], (k) => ({ spline: k === 0 ? { through: pts.slice(1, m), ends: [t0, tm] } : { through: pts.slice(m + 1), ends: [tm, t0] } }));
    } else this.commitChain([pts[0], pts[pts.length - 1]], () => ({ spline: { through: pts.slice(1, -1) } }));
  }

  /**
   * A chain of segments through `verts`, added to the path the chain touches (or a new path). `piece(k)` holds what
   * is special about the segment from vertex k to vertex k + 1: a bulge, or a spline.
   */
  private commitChain(verts: V2[], piece: (k: number) => Partial<Extract<Profile, { type: "path" }>["segs"][number]>): void {
    const d = { pts: verts };
    if (d.pts.length < 2) {
      this.render();
      return;
    }
    const same = (q: { x: number; y: number }, v: V2) => Math.hypot(q.x - v[0], q.y - v[1]) < 1e-6;
    const hostOf = (v: V2) => this.profiles.findIndex((p) => p.type === "path" && !p.construction === !this.constructionMode && p.pts.some((q) => same(q, v)));
    const first = d.pts[0];
    const last = d.pts[d.pts.length - 1];
    let hi = hostOf(first);
    if (hi < 0) hi = hostOf(last);
    let host: Extract<Profile, { type: "path" }>;
    if (hi >= 0) host = this.profiles[hi] as Extract<Profile, { type: "path" }>;
    else {
      host = { type: "path", pts: [], segs: [], next: 1 };
      if (this.constructionMode) host.construction = true;
    }
    // A second path touched by the other end is taken into the host, with new ids for its points and segments.
    const other = [hostOf(first), hostOf(last)].find((k) => k >= 0 && k !== hi);
    if (other !== undefined && other >= 0) {
      const o = this.profiles[other] as Extract<Profile, { type: "path" }>;
      const map = new Map<number, number>();
      for (const q of o.pts) {
        map.set(q.id, host.next);
        host.pts.push({ id: host.next++, x: q.x, y: q.y });
      }
      for (const sg of o.segs) host.segs.push({ ...sg, id: host.next++, a: map.get(sg.a)!, b: map.get(sg.b)! });
      const r = dropProfile(this.profiles, this.dims, other);
      this.profiles = r.profiles;
      this.dims = r.dims;
      if (other < hi) hi--;
    }
    const idAt = (v: V2): number => {
      const have = host.pts.find((q) => same(q, v));
      if (have) return have.id;
      host.pts.push({ id: host.next, x: v[0], y: v[1] });
      return host.next++;
    };
    const ids = d.pts.map(idAt);
    for (let k = 0; k + 1 < ids.length; k++) {
      if (ids[k] === ids[k + 1]) continue;
      host.segs.push({ id: host.next++, a: ids[k], b: ids[k + 1], ...piece(k) });
    }
    if (hi >= 0) {
      this.resolve();
      this.selected = hi;
      this.selectedDim = null;
      this.cb.onChange(true);
    } else {
      const mode = this.constructionMode;
      this.constructionMode = false; // the flag is already on the path
      this.create(host);
      this.constructionMode = mode;
    }
    this.render();
  }

  /** While a line is being drawn: make the next segment a tangent arc, or a straight line again. */
  toggleArc(): boolean {
    const d = this.draft;
    if (!d || d.tool !== "poly") return false;
    if (d.pts.length < 2 && !d.arc) {
      this.notice("An arc continues from a line. Place a line first");
      return true;
    }
    d.arc = !d.arc;
    this.render();
    return true;
  }

  /** After a drag: a path point dropped on (or within a few pixels of) another path point becomes one point with that point. */
  private joinDragged(handle: number): void {
    const i = this.selected;
    const p = i !== null ? this.profiles[i] : null;
    if (i === null || !p || p.type !== "path" || handle >= p.pts.length) return; // the handles of a path list its points first
    const q = p.pts[handle];
    const reach = 8 / this.viewer.pixelsPerUnit();
    let twin: { x: number; y: number } | null = null;
    let best = reach;
    this.profiles.forEach((o, k) => {
      if (o.type !== "path" || !o.construction !== !p.construction) return;
      for (const w of o.pts) {
        if (k === i && w.id === q.id) continue;
        const d = Math.hypot(w.x - q.x, w.y - q.y);
        if (d <= best) {
          best = d;
          twin = w;
        }
      }
    });
    if (!twin) return;
    const t: { x: number; y: number } = twin;
    [q.x, q.y] = [t.x, t.y];
    const r = weld({ profiles: this.profiles, dims: this.dims }, i, q.id);
    if (!r) return;
    this.profiles = r.sketch.profiles;
    this.dims = r.sketch.dims;
    this.selected = r.index;
    this.resolve();
    this.cb.onSelect();
  }

  // ---------- projected edges ----------

  /** Edges of the part in the plane of the profile that are not yet in the profile, as guide shapes. */
  private projectable: Profile[] = [];

  setProjectable(guides: Profile[]): void {
    const have = new Set(this.profiles.filter((p) => p.external).map((p) => p.external!.name ?? JSON.stringify(p.external!.m)));
    this.projectable = guides.filter((g) => !have.has(g.external!.name ?? JSON.stringify(g.external!.m)));
    this.render();
  }

  /** The projectable edge under the pointer (pixels), or -1. */
  private guideAt(m: V2): number {
    let best = -1;
    let bd = 7;
    this.projectable.forEach((g, k) => {
      const pts = profileOutline(g, 48).map((q) => this.px(q));
      const closed = g.type === "circle";
      for (let i = 1; i < pts.length + (closed ? 1 : 0); i++) {
        const d = segDistance(m, pts[i - 1], pts[i % pts.length]);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
    });
    return best;
  }

  /** Bring a projectable edge into the profile; returns its position in the shape list. */
  private adoptGuide(k: number): number {
    const [g] = this.projectable.splice(k, 1);
    this.profiles.push(JSON.parse(JSON.stringify(g)));
    this.resolve();
    return this.profiles.length - 1;
  }

  /**
   * A pick for a click: a point, line or rim of the profile, or else of an edge of the part, which is then
   * projected into the profile so that the dimension or constraint has something lasting to refer to.
   */
  private pickOrProject(m: V2, allow: Allow): Pick | null {
    const own = this.pickAt(m, allow);
    if (own || !this.projectable.length) return own;
    // Try the picker on the projectable edges alone, then keep only the edge that was hit.
    const mine = this.profiles;
    this.profiles = this.projectable;
    const hit = this.pickAt(m, allow);
    this.profiles = mine;
    if (!hit) return null;
    const k = hit.t === "pt" ? (hit.anchor.kind === "profile" ? hit.anchor.index : -1) : hit.index;
    if (k < 0) return null; // the origin belongs to the profile, not to an edge
    const index = this.adoptGuide(k);
    this.cb.onChange(true);
    if (hit.t === "pt" && hit.anchor.kind === "profile") return { ...hit, anchor: { ...hit.anchor, index } };
    return { ...hit, index } as Pick;
  }

  // ---------- trim ----------

  /** Points along the piece under the pointer while the Trim tool is active. */
  private trimHover: V2[] | null = null;

  /** The segment under the pointer and the piece of the segment between the nearest crossings. */
  private trimTarget(ev: PointerEvent): { index: number; seg: number; at: V2; piece: NonNullable<ReturnType<typeof trimPiece>> } | null {
    const at = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    if (!at) return null;
    const hit = nearestSegment(this.profiles, at, 7 / this.viewer.pixelsPerUnit());
    if (!hit) return null;
    const piece = trimPiece(this.profiles, hit.index, hit.seg, at);
    return piece ? { index: hit.index, seg: hit.seg, at, piece } : null;
  }

  private trimClick(ev: PointerEvent): void {
    const t = this.trimTarget(ev);
    if (!t) return;
    if (this.isFixed(t.index)) {
      this.fixedNotice();
      return;
    }
    const sk = { profiles: this.profiles, dims: this.dims };
    const r = this.tool === "extend" ? extend(sk, t.index, t.seg, t.at) : this.tool === "split" ? split(sk, t.index, t.seg, t.at) : trim(sk, t.index, t.seg, t.at);
    if (!r) {
      if (this.tool === "extend") this.notice(this.profiles[t.index].type === "path" ? "That segment has no free end, or nothing lies ahead of the end" : "Only a path segment with a free end can be extended");
      return;
    }
    this.profiles = r.sketch.profiles;
    this.dims = r.sketch.dims;
    this.selected = null;
    this.selectedDim = null;
    this.trimHover = null;
    this.resolve();
    if (r.dropped) this.notice(`${r.dropped} dimension${r.dropped === 1 ? "" : "s"} or constraint${r.dropped === 1 ? "" : "s"} no longer applied and ${r.dropped === 1 ? "was" : "were"} removed`);
    this.cb.onSelect();
    this.cb.onChange(true);
    this.render();
  }

  /** A path: each segment as a line or arc; open ends and branch points marked in the select color. */
  private pathGraphics(p: Extract<Profile, { type: "path" }>, sel: boolean, color = "#1c64f2"): string[] {
    const out: string[] = [];
    const at = new Map(p.pts.map((q) => [q.id, [q.x, q.y] as V2]));
    const ink = p.construction ? (sel ? "#f08c00" : "#52606d") : sel ? "#f08c00" : color;
    const dash = p.construction ? ` stroke-dasharray="9 4 2 4"` : "";
    for (const sg of p.segs) {
      const a = at.get(sg.a);
      const b = at.get(sg.b);
      if (!a || !b) continue;
      const along = sg.spline ? sampleSpline(splineCurve(a, b, sg.spline), 12) : segmentPoints(a, b, sg.bulge || 0);
      const d = along.map((q, i) => { const v = this.px(q); return `${i ? "L" : "M"}${v[0].toFixed(1)} ${v[1].toFixed(1)}`; }).join("");
      out.push(`<path d="${d}" fill="none" stroke="${ink}" stroke-width="${sel ? 2.4 : 1.8}"${dash} data-seg="${sg.id}"/>`);
    }
    if (!p.construction) {
      const c = pathChains(p);
      for (const id of [...c.openEnds, ...c.branches]) {
        const q = at.get(id);
        if (!q) continue;
        const v = this.px(q);
        out.push(`<circle cx="${v[0].toFixed(1)}" cy="${v[1].toFixed(1)}" r="5.5" fill="none" stroke="#f08c00" stroke-width="1.8"><title>${c.branches.includes(id) ? "Three or more segments meet here" : "Open end: this chain is not closed"}</title></circle>`);
      }
    }
    return out;
  }

  /** New shapes are construction shapes while this is on. */
  constructionMode = false;

  /** The shape the Construction switch acts on: the selected shape while the Select tool is active. */
  private get constructionTarget(): Profile | null {
    return this.tool === "select" && this.selected !== null ? this.profiles[this.selected] ?? null : null;
  }

  /** With the Select tool and a selected shape: turn that shape into a construction shape or back. Otherwise switch the mode for new shapes. */
  toggleConstruction(): void {
    const p = this.constructionTarget;
    if (p) {
      if (p.construction) delete p.construction;
      else p.construction = true;
      this.cb.onChange(true);
    } else this.constructionMode = !this.constructionMode;
    this.render();
  }

  /** True if the Construction button should show as on. */
  get constructionOn(): boolean {
    const p = this.constructionTarget;
    return p ? !!p.construction : this.constructionMode;
  }

  /**
   * Add shapes made from the selected shape (copies, an offset, a mirror image) as one undo step; the last of them
   * becomes the selected shape.
   */
  addShapes(ps: Profile[]): void {
    if (!ps.length) return;
    this.profiles.push(...ps);
    this.resolve();
    this.tool = "select";
    this.selected = this.profiles.length - 1;
    this.selectedDim = null;
    this.cb.onChange(true);
    this.cb.onSelect();
    this.render();
  }

  /** The shapes of the latest insert of a drawing file: Move acts on these while they are all still in the sketch. */
  private inserted: Profile[] = [];

  /** Add the shapes of a drawing file as one undo step, and remember them as a set that `moveInserted` can move. */
  insertShapes(ps: Profile[]): void {
    this.addShapes(ps);
    this.inserted = ps;
  }

  /** True while the shapes of the latest insert are all in the sketch (an undo or a delete ends that). */
  get hasInserted(): boolean {
    return this.inserted.length > 0 && this.inserted.every((p) => this.profiles.includes(p));
  }

  /** Move the shapes of the latest insert by (dx, dy), as one undo step. Returns false if they are no longer all there. */
  moveInserted(dx: number, dy: number): boolean {
    if (!this.hasInserted) return false;
    for (const p of this.inserted) Object.assign(p, movedProfile(p, dx, dy));
    this.resolve();
    this.cb.onChange(true);
    this.cb.onSelect();
    this.render();
    return true;
  }

  /** True while a click on a straight line is awaited (the line to mirror a shape in). */
  get wantsLine(): boolean {
    return !!this.lineWanted;
  }

  /** Wait for a click on a straight line of the sketch, then call `fn` with its two ends; null stops waiting. */
  wantLine(fn: ((ends: [V2, V2]) => void) | null): void {
    this.lineWanted = fn;
    this.lineHover = null;
    this.cb.onToolChange();
    this.render();
  }

  private create(p: Profile): void {
    if (this.constructionMode) p.construction = true;
    if (this.layerLook && this.currentLayer && !p.layer) p.layer = this.currentLayer;
    this.profiles.push(p);
    this.resolve();
    this.selected = this.profiles.length - 1;
    this.selectedDim = null;
    this.cb.onChange(true);
    this.cb.onSelect();
    this.cb.onCreate(this.selected);
  }

  // ---------- drawing ----------

  render(): void {
    if (!this.active) return;
    const out: string[] = [];
    const path = (pts: V2[], closed = true) =>
      pts.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join("") + (closed ? "Z" : "");

    // The outline of a shape as SVG; the letters of a text shape are many outlines, their counters among them.
    const outline = (p: Profile, closed = true) =>
      profileLoops(p).map((loop) => path(loop.map((q) => this.px(q)), closed)).join("");

    // Filled region: nested profiles punch holes (even-odd rule), as they will in the solid.
    const all = builtShapes(this.profiles.filter((p) => this.look(p)?.visible !== false)).shapes.map((b) => outline(b.profile)).join(" ");
    if (all) out.push(`<path d="${all}" fill="rgba(61,139,253,0.13)" fill-rule="evenodd" stroke="none"/>`);

    // Hatching of closed regions, under the outlines.
    this.profiles.forEach((p, i) => {
      const lk = this.look(p);
      if (!p.hatch || p.construction || (lk && !lk.visible)) return;
      const d = shapeHatch(this.profiles, i)
        .map(([a, b]) => {
          const u = this.px(a);
          const v = this.px(b);
          return `M${u[0].toFixed(1)} ${u[1].toFixed(1)}L${v[0].toFixed(1)} ${v[1].toFixed(1)}`;
        })
        .join("");
      if (d) out.push(`<path d="${d}" fill="none" stroke="${lk ? lk.color : "#1c64f2"}" stroke-width="0.8" stroke-opacity="0.7"/>`);
    });

    this.profiles.forEach((p, i) => {
      const sel = i === this.selected;
      const lk = this.look(p);
      if (lk && !lk.visible) return;
      const ink = lk ? lk.color : "#1c64f2";
      if (p.type === "path") {
        out.push(...this.pathGraphics(p, sel, lk?.color));
        return;
      }
      if (p.type === "text" && sel) out.push(`<path d="${path(profileOutline(p).map((q) => this.px(q)))}" fill="none" stroke="#f08c00" stroke-width="1" stroke-dasharray="4 3"/>`);
      const thin = p.type === "text" ? 0.6 : 1; // the strokes of small letters stay legible
      out.push(
        p.external
          ? `<path d="${outline(p, p.type === "circle")}" fill="none" stroke="${sel ? "#f08c00" : "#7048e8"}" stroke-width="${sel ? 2.2 : 1.6}" stroke-dasharray="4 3"/>`
          : p.construction
          ? `<path d="${outline(p)}" fill="none" stroke="${sel ? "#f08c00" : "#52606d"}" stroke-width="${(sel ? 2 : 1.3) * thin}" stroke-dasharray="9 4 2 4"/>`
          : `<path d="${outline(p)}" fill="none" stroke="${sel ? "#f08c00" : ink}" stroke-width="${(sel ? 2.4 : 1.8) * thin}"${lk?.locked ? ' stroke-opacity="0.6"' : ""}/>`,
      );
    });

    const d = this.draft;
    if (d) {
      const prof = draftProfile(d);
      if (prof) {
        out.push(
          `<path d="${path(profileOutline(prof).map((q) => this.px(q)))}" fill="rgba(61,139,253,0.10)" stroke="#1c64f2" stroke-width="1.8" stroke-dasharray="5 4"/>`,
        );
        out.push(...this.dimLabels(prof, false));
      } else if (d.tool === "slot" || d.tool === "ellipse") {
        out.push(`<path d="${path([this.px(d.tool === "slot" ? d.p1 : d.c), this.px(d.p)], false)}" stroke="#1c64f2" stroke-width="1.8" stroke-dasharray="5 4"/>`);
      } else if (d.tool === "spline") {
        const through = [...d.pts, d.p];
        const curve = through.length >= 2 && Math.hypot(d.p[0] - d.pts[d.pts.length - 1][0], d.p[1] - d.pts[d.pts.length - 1][1]) > 1e-9 ? sampleSpline(interpolate(through), 12) : d.pts;
        out.push(`<path d="${path(curve.map((q) => this.px(q)), false)}" fill="none" stroke="#1c64f2" stroke-width="1.8"/>`);
        for (const q of d.pts) {
          const v = this.px(q);
          out.push(`<circle cx="${v[0].toFixed(1)}" cy="${v[1].toFixed(1)}" r="${q === d.pts[0] ? 5 : 3.2}" fill="#fff" stroke="#1c64f2" stroke-width="1.5"/>`);
        }
      } else if (d.tool === "poly") {
        const open: Profile = { type: "poly", pts: [...d.pts, d.p], bulge: [...d.bulges, d.arc ? draftBulge(d, d.p) : 0, 0] };
        const pts = profileOutline(open).map((q) => this.px(q));
        out.push(`<path d="${path(pts, false)}" fill="none" stroke="#1c64f2" stroke-width="1.8"/>`);
        const f = pts[0];
        out.push(`<circle cx="${f[0]}" cy="${f[1]}" r="5" fill="#fff" stroke="#1c64f2" stroke-width="1.5"/>`);
        const a = d.pts[d.pts.length - 1];
        const len = Math.hypot(d.p[0] - a[0], d.p[1] - a[1]);
        const mid = this.px([(a[0] + d.p[0]) / 2, (a[1] + d.p[1]) / 2]);
        if (len > 0 && !d.arc) out.push(label(mid[0], mid[1] - 14, fmt(len)));
        if (len > 0 && d.arc) {
          const b = draftBulge(d, d.p);
          if (b) out.push(label(mid[0], mid[1] - 14, `R ${fmt(bulgeArc(a, d.p, b).r)}`));
        }
      }
    }

    this.dims.forEach((d, k) => out.push(...this.dimGraphic(d, k)));
    out.push(...this.badgeGraphics());
    if (this.isPickTool() || this.tool === "project") {
      // Edges of the part that can be projected: faint until one is clicked.
      for (const g of this.projectable) {
        out.push(`<path d="${path(profileOutline(g, 48).map((q) => this.px(q)), g.type === "circle")}" fill="none" stroke="#7048e8" stroke-width="${this.tool === "project" ? 2.2 : 1.4}" opacity="${this.tool === "project" ? 0.6 : 0.35}"/>`);
      }
    }
    if (this.isPickTool()) out.push(...this.toolGraphics());
    if (this.lineWanted && this.lineHover) {
      const [a, b] = this.lineHover.map((q) => this.px(q));
      out.push(`<path d="M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}" fill="none" stroke="${HOVER_INK}" stroke-width="4" stroke-linecap="round" opacity="0.9"/>`);
    }
    if ((this.tool === "trim" || this.tool === "extend") && this.trimHover) {
      // The piece a click would remove, in the select color.
      const d = this.trimHover.map((q, i) => { const v = this.px(q); return `${i ? "L" : "M"}${v[0].toFixed(1)} ${v[1].toFixed(1)}`; }).join("");
      out.push(`<path d="${d}" fill="none" stroke="#f08c00" stroke-width="4" stroke-linecap="round" opacity="0.9"/>`);
    }

    if (this.selected !== null && this.profiles[this.selected]) {
      const p = this.profiles[this.selected];
      out.push(...this.dimLabels(p, true));
      for (const h of this.handles(p)) {
        const q = this.px(h.at);
        const on = !!h.spl && !!this.selSpl && this.selSpl.index === this.selected && this.selSpl.seg === h.spl.seg && this.selSpl.k === h.spl.k;
        if (on) out.push(`<circle cx="${q[0]}" cy="${q[1]}" r="4.6" fill="#f08c00" stroke="#f08c00" stroke-width="1.5"/>`);
        else if (h.minor) out.push(`<circle cx="${q[0]}" cy="${q[1]}" r="3.6" fill="#fff" stroke="#f08c00" stroke-width="1.5"/>`);
        else out.push(`<rect x="${q[0] - 4.5}" y="${q[1] - 4.5}" width="9" height="9" rx="2" fill="#fff" stroke="#f08c00" stroke-width="1.8"/>`);
      }
    }

    out.push(...this.statusGraphic());

    if (this.snapMark && this.tool !== "select" && !this.isPickTool()) {
      const q = this.px(this.snapMark);
      out.push(`<circle cx="${q[0]}" cy="${q[1]}" r="6" fill="none" stroke="#f08c00" stroke-width="1.8"/>`);
    }
    if (this.cursor && this.tool !== "select" && !this.isPickTool() && !this.drag) {
      const q = this.px(this.cursor);
      out.push(`<circle cx="${q[0]}" cy="${q[1]}" r="2.5" fill="#1c64f2"/>`);
      if (!this.draft) {
        out.push(
          `<text x="${q[0] + 12}" y="${q[1] + 18}" class="sk-coord">${fmt(this.cursor[0])}, ${fmt(this.cursor[1])}</text>`,
        );
      }
    }
    this.svg.innerHTML = out.join("");
  }


  // ---------- picking: points, lines and rims ----------

  private dimReset(): void {
    this.picks = [];
    this.hover = null;
    this.placing = null;
  }

  private pickDim(id: string): void {
    this.selectedDim = id;
    this.selected = null;
    this.cb.onSelect();
    this.render();
  }

  private notice(msg: string): void {
    this.cb.onNotice?.(msg);
  }

  /** Every point a dimension can hold on to: the origin and every anchor of every shape. */
  private anchorSpots(): AnchorSpot[] {
    const out: AnchorSpot[] = [{ anchor: { kind: "origin" }, pt: [0, 0] }];
    this.profiles.forEach((p, index) => {
      for (const at of anchorsOf(p)) {
        const q = profilePoint(p, at);
        if (q) out.push({ anchor: { kind: "profile", index, at }, pt: q });
      }
    });
    return out;
  }

  /** The anchors worth showing: those within `reach` pixels of the pointer. */
  private nearSpots(m: V2, reach = 60): AnchorSpot[] {
    return this.anchorSpots().filter((s) => {
      const q = this.px(s.pt);
      return Math.hypot(q[0] - m[0], q[1] - m[1]) <= reach;
    });
  }

  /** What the pointer (in pixels) is over: a point first, then a line, then a rim. */
  private pickAt(m: V2, allow: Allow): Pick | null {
    if (allow.pt) {
      let best: AnchorSpot | null = null;
      let bd = 10;
      for (const s of this.anchorSpots()) {
        const q = this.px(s.pt);
        const d = Math.hypot(q[0] - m[0], q[1] - m[1]);
        if (d < bd - 1e-9) {
          bd = d;
          best = s;
        }
      }
      if (best) return { t: "pt", anchor: best.anchor, pt: best.pt };
    }
    if (allow.line) {
      let best: Pick | null = null;
      let bd = 6;
      this.profiles.forEach((p, index) => {
        for (const edge of lineEdges(p)) {
          const ends = profileLine(p, edge);
          if (!ends) continue; // an arc edge is not a line
          const d = segDistance(m, this.px(ends[0]), this.px(ends[1]));
          if (d < bd - 1e-9) {
            bd = d;
            best = { t: "line", index, edge, ends };
          }
        }
      });
      if (best) return best;
    }
    if (allow.rim) {
      const ppu = this.viewer.pixelsPerUnit();
      let best: Pick | null = null;
      let bd = 6;
      this.profiles.forEach((p, index) => {
        if (p.type === "circle") {
          const c = this.px([p.x, p.y]);
          const d = Math.abs(Math.hypot(m[0] - c[0], m[1] - c[1]) - p.r * ppu);
          if (d < bd) {
            bd = d;
            best = { t: "rim", index, end: "center" };
          }
        } else if (p.type === "slot") {
          const a = this.px([p.x1, p.y1]);
          const b = this.px([p.x2, p.y2]);
          const d = Math.abs(segDistance(m, a, b) - p.r * ppu);
          if (d < bd) {
            bd = d;
            const near1 = Math.hypot(m[0] - a[0], m[1] - a[1]) <= Math.hypot(m[0] - b[0], m[1] - b[1]);
            best = { t: "rim", index, end: near1 ? "p1" : "p2" };
          }
        }
      });
      if (best) return best;
    }
    if (allow.arc) {
      let best: Pick | null = null;
      let bd = 6;
      this.profiles.forEach((p, index) => {
        if (p.type === "path") {
          const at = new Map(p.pts.map((q) => [q.id, [q.x, q.y] as V2]));
          for (const sg of p.segs) {
            if (!sg.bulge || !at.has(sg.a) || !at.has(sg.b)) continue;
            const pts = arcPoints(at.get(sg.a)!, at.get(sg.b)!, sg.bulge);
            for (let k = 1; k < pts.length; k++) {
              const d = segDistance(m, this.px(pts[k - 1]), this.px(pts[k]));
              if (d < bd - 1e-9) {
                bd = d;
                best = { t: "arc", index, edge: sg.id, pts };
              }
            }
          }
          return;
        }
        if (p.type !== "poly") return;
        const n = p.pts.length;
        for (let edge = 0; edge < n; edge++) {
          const bg = p.bulge?.[edge];
          if (!bg) continue;
          const pts = arcPoints(p.pts[edge], p.pts[(edge + 1) % n], bg);
          for (let k = 1; k < pts.length; k++) {
            const d = segDistance(m, this.px(pts[k - 1]), this.px(pts[k]));
            if (d < bd - 1e-9) {
              bd = d;
              best = { t: "arc", index, edge, pts };
            }
          }
        }
      });
      if (best) return best;
    }
    return null;
  }

  /** The two end anchors of a line pick. */
  private lineAnchors(index: number, edge: number): [Anchor, Anchor] {
    const p = this.profiles[index];
    const at = (a: AnchorAt): Anchor => ({ kind: "profile", index, at: a });
    if (p.type === "rect") return [at(`c${edge}`), at(`c${(edge + 1) % 4}`)];
    if (p.type === "poly") return [at(`v${edge}`), at(`v${(edge + 1) % p.pts.length}`)];
    if (p.type === "path") {
      const sg = p.segs.find((o) => o.id === edge);
      if (sg) return [at(`v${sg.a}`), at(`v${sg.b}`)];
    }
    return [at("p1"), at("p2")];
  }

  /** The size a line or rim stands for in an equal constraint, or null (polygon edges have none). */
  private sizeOf(h: Pick): SizeRef | null {
    if (h.t === "rim") return { index: h.index, prop: "r" };
    if (h.t !== "line") return null;
    const p = this.profiles[h.index];
    if (p.type === "rect") return { index: h.index, prop: h.edge % 2 === 0 ? "w" : "h" };
    if (p.type === "slot") return { index: h.index, prop: "len" };
    return null;
  }

  private isPickTool(): boolean {
    return this.tool === "dim" || CONSTRAINT_TOOLS.includes(this.tool);
  }

  /** What the current tool can pick at this stage. */
  private allowNow(): Allow {
    const first = this.picks[0];
    switch (this.tool) {
      case "dim":
        if (this.picks.length >= 2 || this.dimField) return {};
        return first ? { pt: true, line: true } : { pt: true, line: true, rim: true };
      case "coincident":
        return !first ? { pt: true, line: true } : first.t === "line" ? { pt: true } : { pt: true, line: true };
      case "symmetric":
        return first ? { pt: true } : { pt: true, line: true };
      case "horizontal":
      case "vertical":
        return first ? { pt: true } : { pt: true, line: true };
      case "parallel":
      case "perpendicular":
      case "collinear":
        return { line: true };
      case "midpoint":
        return first ? (first.t === "pt" ? { line: true, arc: true } : { pt: true }) : { pt: true, line: true, arc: true };
      case "concentric":
        return { rim: true, pt: true, arc: true };
      case "tangent":
        return !first ? { line: true, rim: true, arc: true } : first.t === "line" ? { rim: true, arc: true } : { line: true };
      case "equal":
        return { line: true, rim: true };
      case "fix":
        return { pt: true, line: true, rim: true };
      default:
        return {};
    }
  }

  /** Text next to the pointer that says what to do next. */
  private hintText(): string {
    const n = this.picks.length;
    switch (this.tool) {
      case "dim": {
        if (n === 0) return "Pick a point, a line or a rim";
        if (n === 1) return this.picks[0].t === "line" ? "Pick a point or a line, or click to place the length" : "Pick a second point or a line";
        return "Click to place. Shift for aligned";
      }
      case "coincident":
        return n ? (this.picks[0].t === "line" ? "Pick the point that goes on the line" : "Pick the point that moves, or a line") : "Pick a point, or a line for point on line";
      case "horizontal":
      case "vertical":
        return n ? "Pick the second point" : "Pick a line or two points";
      case "parallel":
      case "perpendicular":
      case "collinear":
        return n ? "Pick the line that moves" : "Pick the first line";
      case "midpoint":
        return n ? (this.picks[0].t === "pt" ? "Pick the line or arc" : "Pick the point that goes to the middle") : "Pick a line or an arc, or the point that goes to the middle";
      case "concentric":
        return n ? "Pick the circle or point that moves" : "Pick a circle, an arc of an outline, a slot end or a point";
      case "tangent":
        return n ? (this.picks[0].t === "arc" ? "Pick the line next to the arc" : this.picks[0].t === "line" ? "Pick a circle, or the arc next to the line" : "Pick the line") : "Pick a line, a circle or an arc edge";
      case "equal":
        return n ? "Pick the shape that follows" : "Pick a circle, slot or rectangle edge";
      case "symmetric":
        return this.picks[0]?.t === "line" ? (n === 1 ? "Pick the first point" : "Pick the second point") : n ? "Pick the second point" : "Pick the first point, or the line of the mirror";
      case "fix":
        return "Click a shape to fix or free the shape";
      default:
        return "";
    }
  }

  // ---------- smart dimension and constraint tools ----------

  private newDim(kind: DimKind, f: Partial<SketchDim>): SketchDim {
    return { id: newId("dm"), kind, a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, ...f };
  }

  /** The dimension the picks and pointer describe right now, or null if they describe none. */
  private draftDim(lengthMode = false): SketchDim | null {
    const p = this.picks[0];
    const q = this.picks[1];
    if (p && !q && p.t === "line" && lengthMode) {
      const [a, b] = this.lineAnchors(p.index, p.edge);
      return this.newDim("dist", { a, b });
    }
    if (!p || !q) return null;
    if (p.t === "pt" && q.t === "pt") {
      let a = p;
      let b = q;
      if (b.anchor.kind === "origin") [a, b] = [b, a]; // the origin can only be the reference
      const kind = pointerKind(this.px(a.pt), this.px(b.pt), this.mouse ?? this.px(a.pt), this.shift);
      return this.newDim(kind, { a: a.anchor, b: b.anchor, axis: kind === "dy" ? "y" : "x" });
    }
    if (p.t === "line" && q.t === "line") return this.newDim("angle", { la: { index: p.index, edge: p.edge }, lb: { index: q.index, edge: q.edge } });
    const ln = p.t === "line" ? p : q;
    const pt = p.t === "pt" ? p : q;
    if (ln.t === "line" && pt.t === "pt") return this.newDim("pline", { la: { index: ln.index, edge: ln.edge }, b: pt.anchor });
    return null;
  }

  /** Why a second pick does not fit the first one in the smart dimension tool, or null if it fits. */
  private dimRefusal(p: Pick, h: Pick): string | null {
    if (h.t === "rim") return "A radius needs a click solely on the rim";
    if (p.t === "pt" && h.t === "pt") {
      if (p.anchor.kind === "origin" && h.anchor.kind === "origin") return "Pick two different points";
      if (p.anchor.kind === "profile" && h.anchor.kind === "profile" && p.anchor.index === h.anchor.index && p.anchor.at === h.anchor.at) return "Pick two different points";
      return null;
    }
    if (p.t === "line" && h.t === "line") return p.index === h.index && p.edge === h.edge ? "Pick a different line" : null;
    const pt = p.t === "pt" ? p : (h as Extract<Pick, { t: "pt" }>);
    return pt.anchor.kind === "origin" ? "A distance to a line needs a point on a shape" : null;
  }

  private dimClick(ev: PointerEvent): void {
    if (this.dimField) return;
    const m = this.mousePx(ev);
    this.mouse = m;
    this.mouseSk = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    this.shift = ev.shiftKey;
    if (this.tool !== "dim") {
      this.constraintClick(ev, m);
      return;
    }
    if (this.picks.length === 2) {
      this.placeDim(false);
      return;
    }
    const h = this.pickOrProject(m, this.allowNow());
    if (this.picks.length === 0) {
      if (!h) {
        // The curve of an ellipse: a radius dimension, from the center to the nearer end of an axis.
        const dim = this.ellipseRadiusDim(m);
        if (dim) this.placeDim(false, dim);
        return;
      }
      if (h.t === "rim") this.radiusField(h, ev.shiftKey);
      else this.picks = [h];
      this.render();
      return;
    }
    const p = this.picks[0];
    if (!h) {
      if (p.t === "line") this.placeDim(true);
      return;
    }
    const why = this.dimRefusal(p, h);
    if (why) {
      this.notice(why);
      return;
    }
    this.picks = [p, h];
    this.render();
  }

  /**
   * The radius dimension of the ellipse whose curve is under the pointer (in pixels): from the center to the end of
   * the axis nearest the pointer, so a click near an end of the long axis dimensions the long radius.
   */
  private ellipseRadiusDim(m: V2): SketchDim | null {
    let best: { index: number; pts: V2[]; d: number } | null = null;
    this.profiles.forEach((p, index) => {
      if (p.type !== "path" || !ellipseOf(p)) return;
      const line = profileOutline(p, 48).map((q) => this.px(q));
      for (let k = 1; k < line.length; k++) {
        const d = segDistance(m, line[k - 1], line[k]);
        if (d < 6 && (!best || d < best.d)) best = { index, pts: p.pts.map((q) => [q.x, q.y] as V2), d };
      }
    });
    if (!best) return null;
    const { index, pts } = best as { index: number; pts: V2[] };
    const p = this.profiles[index] as Extract<Profile, { type: "path" }>;
    let near = 0;
    pts.forEach((q, k) => {
      const here = this.px(q);
      const there = this.px(pts[near]);
      if (Math.hypot(here[0] - m[0], here[1] - m[1]) < Math.hypot(there[0] - m[0], there[1] - m[1])) near = k;
    });
    return this.newDim("dist", { a: { kind: "profile", index, at: "center" }, b: { kind: "profile", index, at: `v${p.pts[near].id}` } });
  }

  /** Open the value field for a dimension at the pointer, which also fixes where its label sits. */
  private placeDim(lengthMode: boolean, given?: SketchDim): void {
    const dim = given ?? this.draftDim(lengthMode);
    const L = this.mouseSk;
    if (!dim || !L) return;
    const def = labelDefault(this.profiles, dim, 1, 0);
    if (!def) return;
    dim.offset = [round6(L[0] - def[0]), round6(L[1] - def[1])];
    const measured = measureDim(this.profiles, dim) ?? 0;
    this.placing = dim;
    this.openField(this.px(L), kindOf(dim) === "angle" ? fmtAngle(measured) : fmt(measured), (value, expr) => {
      dim.value = kindOf(dim) === "dist" || kindOf(dim) === "pline" ? Math.abs(value) : value;
      if (expr) dim.expr = expr;
      this.dimReset();
      this.dims.push(dim);
      this.resolve();
      this.cb.onChange(true);
      this.render();
    }, kindOf(dim) === "angle");
  }

  /** The radius (or diameter) of a circle or slot, edited in place: every shape owns its radius. */
  private radiusField(h: Extract<Pick, { t: "rim" }>, diameter: boolean): void {
    const p = this.profiles[h.index];
    if (p.type !== "circle" && p.type !== "slot") return;
    const at = this.mouse ?? [0, 0];
    this.openField(at, fmt(diameter ? 2 * p.r : p.r), (v) => {
      const r = diameter ? v / 2 : v;
      if (!(r > 0)) {
        this.notice("The size must be above zero");
        this.render();
        return;
      }
      p.r = r;
      this.resolve([h.index]);
      this.cb.onChange(true);
      this.cb.onSelect();
      this.render();
    });
  }

  private constraintClick(ev: PointerEvent, m: V2): void {
    const h = this.tool === "fix" ? this.pickAt(m, this.allowNow()) : this.pickOrProject(m, this.allowNow());
    if (this.tool === "fix") {
      const index = h ? (h.t === "pt" ? (h.anchor.kind === "profile" ? h.anchor.index : null) : h.index) : this.hitProfile(ev);
      if (index === null) return;
      const have = this.dims.find((d) => kindOf(d) === "fix" && d.a.kind === "profile" && d.a.index === index);
      if (have) this.removeDim(have.id);
      else this.addDim(this.newDim("fix", { a: { kind: "profile", index, at: "center" } }));
      return;
    }
    if (!h) return;
    const first = this.picks[0];
    const done = (d: SketchDim) => {
      this.picks = [];
      this.hover = null;
      this.addDim(d);
    };
    const same = (p: Pick, q: Pick) =>
      p.t === "pt" ? q.t === "pt" && p.anchor.kind === q.anchor.kind && (p.anchor.kind === "origin" || (q.anchor.kind === "profile" && p.anchor.index === q.anchor.index && p.anchor.at === q.anchor.at)) : p.t === "line" || p.t === "arc" ? q.t === p.t && p.index === (q as typeof p).index && p.edge === (q as typeof p).edge : q.t === "rim" && p.index === q.index;
    switch (this.tool) {
      case "coincident":
      case "symmetric":
      case "horizontal":
      case "vertical": {
        const tool = this.tool;
        if (tool === "symmetric" && (h.t === "line" || first?.t === "line")) {
          // A line, then two points: the points mirror each other about the line.
          if (!first || this.picks.length === 1) {
            if (first && h.t !== "pt") return;
            this.picks.push(h);
            this.render();
            return;
          }
          const [ln, pa] = this.picks;
          if (ln.t !== "line" || pa.t !== "pt" || h.t !== "pt" || same(pa, h)) return;
          done(this.newDim("symmetric", { a: pa.anchor, b: h.anchor, la: { index: ln.index, edge: ln.edge } }));
          return;
        }
        if (tool === "coincident" && (h.t === "line" || first?.t === "line")) {
          // A point and a line: the point goes on the line.
          if (!first) {
            this.picks = [h];
            this.render();
            return;
          }
          const ln = first.t === "line" ? first : h;
          const pt = first.t === "pt" ? first : h;
          if (ln.t !== "line" || pt.t !== "pt") return;
          if (pt.anchor.kind === "profile" && pt.anchor.index === ln.index) {
            const [e0, e1] = this.lineAnchors(ln.index, ln.edge);
            if ([e0, e1].some((e) => e.kind === "profile" && pt.anchor.kind === "profile" && e.at === pt.anchor.at)) {
              this.notice("That point is an end of the line");
              return;
            }
          }
          done(this.newDim("online", { la: { index: ln.index, edge: ln.edge }, b: pt.anchor }));
          return;
        }
        if (h.t === "line") {
          if (tool !== "horizontal" && tool !== "vertical") return;
          const [a, b] = this.lineAnchors(h.index, h.edge);
          done(this.newDim(tool, { a, b }));
          return;
        }
        if (h.t !== "pt") return;
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        if (first.t !== "pt" || same(first, h)) return;
        let a = first;
        let b = h;
        if (b.anchor.kind === "origin") [a, b] = [b, a];
        if (a.anchor.kind === "origin" && b.anchor.kind === "origin") return;
        if (tool === "symmetric") {
          done(this.newDim("symmetric", { a: a.anchor, b: b.anchor, axis: mirrorAxis(a.pt, b.pt) }));
        } else done(this.newDim(tool, { a: a.anchor, b: b.anchor }));
        return;
      }
      case "midpoint": {
        // A line or an arc and a point, in either order: the point goes to the middle of the line, or halfway along the arc.
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        const ln = first.t === "pt" ? h : first;
        const pt = first.t === "pt" ? first : h;
        if ((ln.t !== "line" && ln.t !== "arc") || pt.t !== "pt") return;
        if (pt.anchor.kind === "profile" && pt.anchor.index === ln.index) {
          const [e0, e1] = this.lineAnchors(ln.index, ln.edge);
          if ([e0, e1].some((e) => e.kind === "profile" && pt.anchor.kind === "profile" && e.at === pt.anchor.at)) {
            this.notice("That point is an end of the line");
            return;
          }
        }
        done(this.newDim("midpoint", { la: { index: ln.index, edge: ln.edge }, b: pt.anchor }));
        return;
      }
      case "concentric": {
        // A circle, an arc of an outline, a slot end or a point, twice: the second shape moves its center onto the center of the first.
        const anchorOf = (q: Pick): Anchor | null => (q.t === "pt" ? q.anchor : q.t === "rim" ? { kind: "profile", index: q.index, at: q.end } : q.t === "arc" ? { kind: "profile", index: q.index, at: `a${q.edge}` } : null);
        const b = anchorOf(h);
        if (!b) return;
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        const a = anchorOf(first);
        if (!a || same(first, h)) return;
        if (a.kind === "profile" && b.kind === "profile" && a.index === b.index && a.at === b.at) return;
        if (b.kind === "origin") {
          if (a.kind === "origin") return;
          done(this.newDim("concentric", { a: b, b: a }));
        } else done(this.newDim("concentric", { a, b }));
        return;
      }
      case "parallel":
      case "perpendicular":
      case "collinear": {
        if (h.t !== "line") return;
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        if (first.t !== "line" || same(first, h)) {
          if (first.t === "line") this.notice("Pick a different line");
          return;
        }
        done(this.newDim(this.tool, { la: { index: first.index, edge: first.edge }, lb: { index: h.index, edge: h.edge } }));
        return;
      }
      case "tangent": {
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        const ln = first.t === "line" ? first : h;
        const arc = first.t === "arc" ? first : h;
        if (ln.t === "line" && arc.t === "arc") {
          // A line and an arc edge of one outline that share a corner: the arc bends until the two are tangent.
          const p = this.profiles[arc.index];
          const n = p.type === "poly" ? p.pts.length : 0;
          const segOf = (id: number) => (p.type === "path" ? p.segs.find((o) => o.id === id) : undefined);
          const [sl, sa] = [segOf(ln.edge), segOf(arc.edge)];
          const next = ln.index === arc.index && (p.type === "path" ? !!sl && !!sa && [sa.a, sa.b].some((id) => id === sl.a || id === sl.b) : arc.edge === (ln.edge + 1) % n || ln.edge === (arc.edge + 1) % n);
          if (!next) {
            this.notice("Pick the line that meets the arc at a corner");
            return;
          }
          const have = this.dims.some((d) => kindOf(d) === "tangent" && d.lb && d.la?.index === ln.index && d.la.edge === ln.edge && d.lb.index === arc.index && d.lb.edge === arc.edge);
          if (have) {
            this.notice("That line and arc are already tangent");
            this.picks = [];
            this.render();
            return;
          }
          done(this.newDim("tangent", { la: { index: ln.index, edge: ln.edge }, lb: { index: arc.index, edge: arc.edge } }));
          return;
        }
        const rim = first.t === "rim" ? first : h;
        if (ln.t !== "line" || rim.t !== "rim") return;
        done(this.newDim("tangent", { la: { index: ln.index, edge: ln.edge }, b: { kind: "profile", index: rim.index, at: rim.end } }));
        return;
      }
      case "equal": {
        const sz = this.sizeOf(h);
        if (!sz) {
          this.notice("Equal needs a circle, a slot or a rectangle edge");
          return;
        }
        if (!first) {
          this.picks = [h];
          this.render();
          return;
        }
        if (same(first, h)) return;
        done(this.newDim("equal", { sa: this.sizeOf(first)!, sb: sz }));
        return;
      }
    }
  }

  // ---------- editing values ----------

  /** Edit the value of an existing dimension. */
  editDim(id: string): void {
    const d = this.dims.find((q) => q.id === id);
    if (!d || d.driven || !hasValue(kindOf(d))) return;
    const L = this.labelPos(d, this.dims.indexOf(d));
    if (!L) return;
    const isAngle = kindOf(d) === "angle";
    this.openField(this.px(L), d.expr ?? (isAngle ? fmtAngle(d.value) : fmt(d.value)), (value, expr) => {
      d.value = kindOf(d) === "dist" || kindOf(d) === "pline" ? Math.abs(value) : value;
      if (expr) d.expr = expr;
      else delete d.expr;
      this.resolve();
      this.cb.onChange(true);
      this.render();
    }, isAngle);
  }

  /** Named values that a typed dimension may use ("2 * t"); set by the application. */
  vars: () => Record<string, number> = () => ({});

  private openField(at: V2, initial: string, ok: (v: number, expr?: string) => void, angle = false): void {
    this.closeField();
    const input = document.createElement("input");
    input.className = "sk-dimfield";
    input.type = "text";
    input.value = initial;
    input.style.left = `${at[0]}px`;
    input.style.top = `${at[1]}px`;
    let done = false;
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        const v = angle ? evalNumber(input.value, this.vars()) : evalLength(input.value, this.vars());
        if (v === null) {
          input.classList.add("bad");
          return;
        }
        done = true;
        this.closeField();
        const typed = input.value.trim().replace(/^=\s*/, "");
        ok(v, exprNames(typed).length ? typed : undefined);
      } else if (ev.key === "Escape") {
        done = true;
        this.closeField();
        this.render();
      }
    });
    input.addEventListener("blur", () => {
      if (!done) {
        this.closeField();
        this.render();
      }
    });
    this.dimField = input;
    this.svg.parentElement!.parentElement!.append(input);
    // Deferred: the browser moves focus to the canvas as part of the same mouse press.
    setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  private closeField(): void {
    const f = this.dimField;
    this.dimField = null;
    this.placing = null;
    f?.remove();
  }

  // ---------- dragging a label ----------

  private labelDragStart(ev: PointerEvent): void {
    if (!this.active || ev.button !== 0 || this.dimField || this.picks.length > 0) return;
    const el = (ev.target as Element).closest("[data-dim]");
    if (!el) return;
    const id = el.getAttribute("data-dim")!;
    const d = this.dims.find((q) => q.id === id);
    if (!d || !isDimension(kindOf(d))) return;
    const k = this.dims.indexOf(d);
    const L0 = this.labelPos(d, k);
    const start: V2 = [ev.clientX, ev.clientY];
    const grab = this.viewer.rayToPlane(ev.clientX, ev.clientY, this.frame);
    if (!L0 || !grab) return;
    let dragging = false;
    const move = (e: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 4) return;
        dragging = true;
        this.pickDim(id);
      }
      const q = this.viewer.rayToPlane(e.clientX, e.clientY, this.frame);
      const def = labelDefault(this.profiles, { ...d, offset: undefined }, 1, 0);
      if (!q || !def) return;
      d.offset = [round6(L0[0] + (q[0] - grab[0]) - def[0]), round6(L0[1] + (q[1] - grab[1]) - def[1])];
      this.cb.onChange(false);
      this.render();
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (dragging) {
        this.labelMoved = true;
        setTimeout(() => (this.labelMoved = false), 0);
        this.cb.onChange(true);
        this.render();
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /** Remove the constraints that refer to the lines and points of one polygon, after its vertices were added or deleted. */
  dropPolygonConstraints(index: number): void {
    const uses = (d: SketchDim) => {
      const a = (x: Anchor) => x.kind === "profile" && x.index === index && /^[vm]\d+$/.test(x.at);
      const l = (r?: { index: number }) => !!r && r.index === index;
      return a(d.a) || a(d.b) || l(d.la) || l(d.lb);
    };
    const n = this.dims.length;
    this.dims = this.dims.filter((d) => !uses(d));
    if (this.dims.length < n) {
      this.notice("Constraints on that polygon were removed");
      this.resolve();
      this.cb.onChange(true);
      this.render();
    }
  }

  // ---------- drawing dimensions ----------

  /** Where the label of a dimension sits: its default position plus the stored offset. */
  private labelPos(d: SketchDim, lane: number): V2 | null {
    const ppu = this.viewer.pixelsPerUnit();
    // With a stored offset the default must not depend on the zoom, or the label would drift as the view changes.
    const def = labelDefault(this.profiles, d, d.offset ? 1 : ppu, d.offset ? 0 : lane);
    if (!def) return null;
    return d.offset ? [def[0] + d.offset[0], def[1] + d.offset[1]] : def;
  }

  private arrowHead(tip: V2, back: V2, ink: string): string {
    const bx = tip[0] + back[0] * 8;
    const by = tip[1] + back[1] * 8;
    return `<path d="M${tip[0].toFixed(1)} ${tip[1].toFixed(1)}L${(bx - back[1] * 3).toFixed(1)} ${(by + back[0] * 3).toFixed(1)}L${(bx + back[1] * 3).toFixed(1)} ${(by - back[0] * 3).toFixed(1)}Z" fill="${ink}"/>`;
  }

  private line(a: V2, b: V2, ink: string, w: number): string {
    return `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${ink}" stroke-width="${w}"/>`;
  }

  private dimInk(d: SketchDim, preview: boolean): { ink: string; hot: boolean; hl: boolean } {
    const hot = this.problems.has(d.id) || d.id === this.selectedDim;
    const hl = !hot && d.id === this.hoverDim;
    const ink = hot ? SELECT_INK : preview || hl ? HOVER_INK : d.driven ? DRIVEN_INK : DIM_INK;
    return { ink, hot, hl };
  }

  /** One dimension: extension lines, a dimension line or arc with arrowheads, and the value in a label. */
  private dimGraphic(d: SketchDim, lane: number, preview = false, at?: V2): string[] {
    const kind = kindOf(d);
    if (!isDimension(kind)) return [];
    const L = at ?? this.labelPos(d, lane);
    if (!L) return [];
    const ppu = this.viewer.pixelsPerUnit();
    const g = dimGeometry(this.profiles, d, L, ppu);
    if (!g) return [];
    const { ink, hot, hl } = this.dimInk(d, preview);
    const w = hot ? 1.8 : 1.2;
    const out: string[] = [];
    for (const [s, e] of g.ext) out.push(this.line(this.px(s), this.px(e), ink, w));
    const lp = this.px(g.label);
    if (g.tips) {
      const tp = this.px(g.tips[0]);
      const tq = this.px(g.tips[1]);
      const len = Math.hypot(tq[0] - tp[0], tq[1] - tp[1]);
      if (len > 0.5) {
        const ux = (tq[0] - tp[0]) / len;
        const uy = (tq[1] - tp[1]) / len;
        const inside = len >= 26;
        // Short dimensions: the line runs through and the heads sit outside the extension lines.
        let s0 = inside ? 0 : -16;
        let s1 = inside ? len : len + 16;
        const tl = (lp[0] - tp[0]) * ux + (lp[1] - tp[1]) * uy;
        s0 = Math.min(s0, tl);
        s1 = Math.max(s1, tl);
        out.push(this.line([tp[0] + ux * s0, tp[1] + uy * s0], [tp[0] + ux * s1, tp[1] + uy * s1], ink, w));
        const s = inside ? 1 : -1;
        out.push(this.arrowHead(tp, [s * ux, s * uy], ink), this.arrowHead(tq, [-s * ux, -s * uy], ink));
      }
    } else if (g.arc) {
      const { c, r, a0, a1 } = g.arc;
      const n = 40;
      const pts: V2[] = [];
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / n;
        pts.push(this.px([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]));
      }
      out.push(`<path d="${pts.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join("")}" fill="none" stroke="${ink}" stroke-width="${w}"/>`);
      const dirAt = (i: number, j: number): V2 => {
        const dx = pts[j][0] - pts[i][0];
        const dy = pts[j][1] - pts[i][1];
        const l = Math.hypot(dx, dy) || 1;
        return [dx / l, dy / l];
      };
      const e0 = dirAt(0, 3);
      const e1 = dirAt(n, n - 3);
      out.push(this.arrowHead(pts[0], e0, ink), this.arrowHead(pts[n], e1, ink));
    }
    const text = this.dimText(d, preview);
    const problem = this.problems.get(d.id);
    const cls = `${hot ? " hot" : ""}${hl ? " hl" : ""}${d.driven ? " driven" : ""}`;
    const lab = label(lp[0], lp[1], text, undefined, preview ? "" : `data-dim="${d.id}"`, cls);
    out.push(problem ? lab.replace(">", `><title>${problem}</title>`) : lab);
    return out;
  }

  private dimText(d: SketchDim, preview: boolean): string {
    const kind = kindOf(d);
    const v = d.driven ? this.values[d.id] : preview ? (measureDim(this.profiles, d) ?? d.value) : d.value;
    const s = kind === "angle" ? `${fmtAngle(v ?? d.value)}°` : fmt(v ?? d.value);
    return d.driven ? `(${s})` : s;
  }

  /** Where a constraint without a value sits: the points (sketch units) its badges attach to. */
  private badgeSpots(d: SketchDim): V2[] {
    const kind = kindOf(d);
    const a = anchorPoint(this.profiles, d.a);
    const b = anchorPoint(this.profiles, d.b);
    const mid = (p: V2, q: V2): V2 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const lineMid = (r?: LineRef): V2[] => {
      const e = lineEnds(this.profiles, r);
      return e ? [mid(e[0], e[1])] : [];
    };
    switch (kind) {
      case "coincident":
      case "concentric":
      case "online":
      case "midpoint":
        return b ? [b] : [];
      case "horizontal":
      case "vertical":
      case "symmetric":
        return a && b ? [mid(a, b)] : [];
      case "parallel":
      case "perpendicular":
      case "collinear":
        return [...lineMid(d.la), ...lineMid(d.lb)];
      case "tangent": {
        if (d.lb) {
          // Line and arc on one outline: the badge sits at the corner where the two meet.
          const p = this.profiles[d.lb.index];
          if (!p || p.type !== "poly") return [];
          const n = p.pts.length;
          const k = d.lb.edge === (d.la!.edge + 1) % n ? d.lb.edge : (d.lb.edge + 1) % n;
          return p.pts[k] ? [[p.pts[k][0], p.pts[k][1]]] : [];
        }
        const e = lineEnds(this.profiles, d.la);
        if (!e || !b) return [];
        const u: V2 = [e[1][0] - e[0][0], e[1][1] - e[0][1]];
        const l2 = u[0] * u[0] + u[1] * u[1] || 1;
        const t = ((b[0] - e[0][0]) * u[0] + (b[1] - e[0][1]) * u[1]) / l2;
        return [[e[0][0] + u[0] * t, e[0][1] + u[1] * t]];
      }
      case "cocircular": {
        const p = d.la ? this.profiles[d.la.index] : undefined;
        const q = p && d.la ? profilePoint(p, `m${d.la.edge}`) : null;
        return q ? [q] : [];
      }
      case "equal":
        return [d.sa, d.sb].flatMap((s) => (s ? this.sizeSpot(s) : []));
      case "fix":
        return a ? [a] : [];
      default:
        return [];
    }
  }

  private sizeSpot(s: SizeRef): V2[] {
    const p = this.profiles[s.index];
    if (!p) return [];
    if (p.type === "circle") return [[p.x + p.r * Math.SQRT1_2, p.y + p.r * Math.SQRT1_2]];
    if (p.type === "slot") {
      if (s.prop === "len") return [[(p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2]];
      return [[p.x2, p.y2 + p.r]];
    }
    if (p.type === "rect") {
      const e = profileLine(p, s.prop === "w" ? 0 : 1);
      return e ? [[(e[0][0] + e[1][0]) / 2, (e[0][1] + e[1][1]) / 2]] : [];
    }
    return [];
  }

  /** Small glyph badges for the constraints that carry no value. */
  private badgeGraphics(): string[] {
    const out: string[] = [];
    const taken = new Map<string, number>();
    for (const d of this.dims) {
      const kind = kindOf(d);
      if (isDimension(kind)) continue;
      const hot = this.problems.has(d.id) || d.id === this.selectedDim;
      const hl = !hot && d.id === this.hoverDim;
      for (const sp of this.badgeSpots(d)) {
        const q = this.px(sp);
        const dx = kind === "coincident" || kind === "concentric" ? 12 : 0;
        const dy = kind === "coincident" || kind === "concentric" ? -12 : -15;
        const key = `${Math.round((q[0] + dx) / 14)},${Math.round((q[1] + dy) / 14)}`;
        const n = taken.get(key) ?? 0;
        taken.set(key, n + 1);
        const x = q[0] + dx + 20 * n;
        const y = q[1] + dy;
        const cls = `${hot ? " hot" : ""}${hl ? " hl" : ""}`;
        const problem = this.problems.get(d.id);
        const tip = `<title>${problem ?? KIND_NAME[kind]}</title>`;
        out.push(
          `<g data-dim="${d.id}" class="sk-dim sk-badge clickable${cls}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})">${tip}<rect x="-9" y="-9" width="18" height="18" rx="4"/>${GLYPH[kind] ?? ""}</g>`,
        );
      }
    }
    return out;
  }

  /** Highlights for what the pointer is over and what has been picked, plus the anchors near the pointer. */
  private toolGraphics(): string[] {
    const out: string[] = [];
    const allow = this.allowNow();
    const outline = (index: number) => profileOutline(this.profiles[index]).map((q) => this.px(q));
    const pathOf = (pts: V2[]) => pts.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join("") + "Z";
    const mark = (h: Pick, ink: string, hover: boolean) => {
      if (h.t === "pt") {
        const q = this.px(h.pt);
        out.push(
          hover
            ? `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="6.5" fill="rgba(37,99,235,0.22)" stroke="${ink}" stroke-width="1.8"/>`
            : `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="5" fill="${ink}" stroke="#fff" stroke-width="1.4"/>`,
        );
      } else if (h.t === "line") {
        const a = this.px(h.ends[0]);
        const b = this.px(h.ends[1]);
        out.push(this.line(a, b, ink, hover ? 3.4 : 3).replace("/>", ` stroke-linecap="round" opacity="${hover ? 0.85 : 1}"/>`));
      } else if (h.t === "arc") {
        const d = h.pts.map((q, i) => { const v = this.px(q); return `${i ? "L" : "M"}${v[0].toFixed(1)} ${v[1].toFixed(1)}`; }).join("");
        out.push(`<path d="${d}" fill="none" stroke="${ink}" stroke-width="3.2" stroke-linecap="round" opacity="${hover ? 0.85 : 1}"/>`);
      } else {
        out.push(`<path d="${pathOf(outline(h.index))}" fill="none" stroke="${ink}" stroke-width="3.2" opacity="${hover ? 0.85 : 1}"/>`);
      }
    };
    if (allow.pt && this.mouse) {
      for (const s of this.nearSpots(this.mouse)) {
        const q = this.px(s.pt);
        out.push(`<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="3" fill="#fff" stroke="${DIM_INK}" stroke-width="1.1"/>`);
      }
    }
    if (this.hover) mark(this.hover, HOVER_INK, true);
    for (const p of this.picks) mark(p, SELECT_INK, false);
    if (this.tool === "dim") {
      if (this.placing) out.push(...this.dimGraphic(this.placing, 0, true, this.placeAt(this.placing)));
      else if (this.picks.length) {
        const lengthMode = this.picks.length === 1 && this.picks[0].t === "line" && !this.hover;
        const dim = this.draftDim(lengthMode);
        if (dim && this.mouseSk) {
          const def = labelDefault(this.profiles, dim, 1, 0);
          // Before the pointer has moved the label rests at the default position.
          out.push(...this.dimGraphic(dim, 0, true, this.picks.length === 2 || lengthMode ? this.mouseSk : (def ?? undefined)));
        }
      }
    }
    if (this.mouse && !this.dimField && !(this.tool === "dim" && this.picks.length === 2)) {
      let hint = this.hintText();
      if (this.hover?.t === "rim" && this.tool === "dim") hint = "Radius. Shift for diameter";
      out.push(`<text x="${this.mouse[0] + 14}" y="${this.mouse[1] + 22}" class="sk-coord">${hint}</text>`);
    }
    return out;
  }

  /** The label position of a dimension that is being placed (stored in its offset). */
  private placeAt(d: SketchDim): V2 | undefined {
    const def = labelDefault(this.profiles, d, 1, 0);
    return def && d.offset ? [def[0] + d.offset[0], def[1] + d.offset[1]] : undefined;
  }

  /** The state of the sketch as one line: how many ways it can still move. */
  get freedomText(): string {
    return this.dof === 0 ? "Fully defined" : `${this.dof} degree${this.dof === 1 ? "" : "s"} of freedom`;
  }

  private statusGraphic(): string[] {
    if (!this.profiles.length) return [];
    const t = this.freedomText;
    const w = t.length * 6.4 + 18;
    return [`<g class="sk-status"><rect x="14" y="62" width="${w.toFixed(1)}" height="20" rx="10"/><text x="${(14 + w / 2).toFixed(1)}" y="76" text-anchor="middle">${t}</text></g>`];
  }

  private dimLabels(p: Profile, clickable: boolean): string[] {
    const out: string[] = [];
    const lab = (at: V2, off: V2, text: string, field: string) => {
      const q = this.px(at);
      out.push(label(q[0] + off[0], q[1] + off[1], text, clickable ? field : undefined));
    };
    switch (p.type) {
      case "rect":
        if (p.rot) break;
        lab([p.x, p.y - p.h / 2], [0, 16], fmt(p.w), "w");
        lab([p.x - p.w / 2, p.y], [-8 - 3.4 * fmt(p.h).length, 0], fmt(p.h), "h");
        break;
      case "circle":
        lab([p.x, p.y], [0, 0], `⌀ ${fmt(2 * p.r)}`, "d");
        break;
      case "slot": {
        const l = Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
        lab([(p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2], [0, 0], `${fmt(l)} × ${fmt(2 * p.r)}`, "len");
        break;
      }
      case "poly":
        p.pts.forEach((a, i) => {
          const b = p.pts[(i + 1) % p.pts.length];
          const qa = this.px(a);
          const qb = this.px(b);
          if (Math.hypot(qa[0] - qb[0], qa[1] - qb[1]) < 38) return;
          const bg = p.bulge?.[i] || 0;
          // The label sits beside the edge, away from the middle of the shape, so the handle at the middle of the edge stays free.
          const at = bulgeMid(a, b, bg);
          const qm = this.px(at);
          const qc = this.px(profilePoint(p, "center")!);
          const l = Math.hypot(qb[0] - qa[0], qb[1] - qa[1]) || 1;
          let nx = -(qb[1] - qa[1]) / l;
          let ny = (qb[0] - qa[0]) / l;
          if (nx * (qm[0] - qc[0]) + ny * (qm[1] - qc[1]) < 0) [nx, ny] = [-nx, -ny];
          const text = bg ? `R ${fmt(bulgeArc(a, b, bg).r)}` : fmt(Math.hypot(b[0] - a[0], b[1] - a[1]));
          lab(at, [nx * (12 + 3.2 * text.length * Math.abs(nx)), ny * 16], text, `p${i}`);
        });
        break;
    }
    return out;
  }
}

function label(x: number, y: number, text: string, field?: string, extra = "", cls = ""): string {
  const w = text.length * 6.6 + 12;
  const attrs = field ? ` data-field="${field}" class="sk-dim clickable"` : extra ? ` ${extra} class="sk-dim clickable${cls}"` : ` class="sk-dim${cls}"`;
  return (
    `<g${attrs}><rect x="${(x - w / 2).toFixed(1)}" y="${(y - 9).toFixed(1)}" width="${w.toFixed(1)}" height="18" rx="4"/>` +
    `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle">${text}</text></g>`
  );
}

/** Bulge of the arc from the last placed point to `to` that leaves tangent to the segment before. */
function draftBulge(d: Extract<Draft, { tool: "poly" }>, to: V2): number {
  const n = d.pts.length;
  if (n < 2) return 0;
  const a = d.pts[n - 2];
  const b = d.pts[n - 1];
  // Direction in which the previous segment arrives: a line keeps its direction, an arc has turned by half its angle past the chord.
  const tangent = Math.atan2(b[1] - a[1], b[0] - a[0]) + 2 * Math.atan(d.bulges[n - 2] || 0);
  const chord = Math.atan2(to[1] - b[1], to[0] - b[0]);
  let alpha = chord - tangent;
  alpha -= 2 * Math.PI * Math.round(alpha / (2 * Math.PI));
  const lim = (170 * Math.PI) / 180;
  alpha = Math.max(-lim, Math.min(lim, alpha));
  return Math.abs(alpha) < 1e-6 ? 0 : round6(Math.tan(alpha / 2));
}

function draftProfile(d: Draft): Profile | null {
  switch (d.tool) {
    case "rect": {
      const w = Math.abs(d.b[0] - d.a[0]);
      const h = Math.abs(d.b[1] - d.a[1]);
      if (w < 1e-9 || h < 1e-9) return null;
      return { type: "rect", x: (d.a[0] + d.b[0]) / 2, y: (d.a[1] + d.b[1]) / 2, w, h };
    }
    case "crect": {
      const w = 2 * Math.abs(d.b[0] - d.a[0]);
      const h = 2 * Math.abs(d.b[1] - d.a[1]);
      if (w < 1e-9 || h < 1e-9) return null;
      return { type: "rect", x: d.a[0], y: d.a[1], w, h };
    }
    case "circle": {
      const r = Math.hypot(d.p[0] - d.c[0], d.p[1] - d.c[1]);
      if (r < 1e-9) return null;
      return { type: "circle", x: d.c[0], y: d.c[1], r };
    }
    case "ellipse": {
      if (!d.p1) return null;
      const dx = d.p1[0] - d.c[0];
      const dy = d.p1[1] - d.c[1];
      const a = Math.hypot(dx, dy);
      // The second radius is the distance of the last point from the line through the center and the first end.
      const b = Math.abs(((d.p[0] - d.c[0]) * -dy + (d.p[1] - d.c[1]) * dx) / (a || 1));
      if (a < 1e-9 || b < 1e-9) return null;
      return ellipsePath({ x: d.c[0], y: d.c[1], a, b, rot: (Math.atan2(dy, dx) * 180) / Math.PI });
    }
    case "slot": {
      if (!d.p2) return null;
      const dx = d.p2[0] - d.p1[0];
      const dy = d.p2[1] - d.p1[1];
      const l = Math.hypot(dx, dy) || 1;
      const r = d.r ?? Math.abs(((d.p[0] - d.p1[0]) * -dy + (d.p[1] - d.p1[1]) * dx) / l);
      if (r < 1e-9) return null;
      return { type: "slot", x1: d.p1[0], y1: d.p1[1], x2: d.p2[0], y2: d.p2[1], r };
    }
    case "poly":
    case "spline":
      return null;
  }
}

export function moveProfile(p: Profile, dx: number, dy: number): void {
  switch (p.type) {
    case "rect":
    case "circle":
    case "text":
      p.x += dx;
      p.y += dy;
      break;
    case "slot":
      p.x1 += dx;
      p.y1 += dy;
      p.x2 += dx;
      p.y2 += dy;
      break;
    case "poly":
      p.pts = p.pts.map((q) => [q[0] + dx, q[1] + dy] as V2);
      break;
  }
}

/** Points along the arc from a to b with the given bulge, both ends included. */
function arcPoints(a: V2, b: V2, bulge: number): V2[] {
  const { c, r, a0, sweep } = bulgeArc(a, b, bulge);
  const n = Math.max(6, Math.ceil(Math.abs(sweep) / 0.12));
  const out: V2[] = [];
  for (let k = 0; k <= n; k++) out.push([c[0] + r * Math.cos(a0 + (sweep * k) / n), c[1] + r * Math.sin(a0 + (sweep * k) / n)]);
  return out;
}
