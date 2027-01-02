// Mill geometry engine: turns a feature list into a solid, a display mesh and metadata.
// Pure module (no DOM); it runs in a web worker in the app and directly in Node for tests.
// The caller must have initialized OpenCASCADE and called replicad's setOC() first.

import { solvedProfiles } from "./sketchdims.ts";
import { refKey } from "./refkey.ts";
import { filletLaws } from "./varfillet.ts";
import { pointInMesh, recognizeHoles } from "./recognize.ts";
import type { RecognizedHole } from "./recognize.ts";
import { K, R } from "./kernel/index.ts";
import { NO_IGES } from "./iges.ts";
import { splineCurve } from "./spline.ts";
import { ellipseSweep, fitEllipse } from "./ellipse.ts";
import { helixCurves, helixGeom, helixStartTangent } from "./helix.ts";
import type { HelixGeom } from "./helix.ts";
import type {
  AdjFace,
  FilletMark,
  AxisRef,
  BodyScope,
  EdgeSig,
  ExtrudeFeature,
  RibFeature,
  FaceSig,
  Feature,
  FilletFeature,
  ChamferFeature,
  Frame,
  HoleFeature,
  LoftFeature,
  PatternFeature,
  PlaneRef,
  Profile,
  PushPullFeature,
  RevolveFeature,
  SheetFeature,
  SketchFeature,
  SweepFeature,
  ThreadFeature,
  V2,
  V3,
} from "./model.ts";
import { meshInertia } from "./massprops.ts";
import type { Tensor6 } from "./massprops.ts";
import { MISSING_GEOMETRY, patternSources, add, builtShapes, projectEdge, sweepSpine, toWorld, bulgeMid, bulgeThrough, cornerRadius, cross, dist, frameOf, norm, orientTurn, placeDir, placeFrame, placePoint, polySegments, profileArea, profileNesting, rotateAbout, scale, sub, turnedFrame, unit, dot } from "./model.ts";
import type { Place } from "./model.ts";
import { resolveEdges as resolveEdgeRefs, resolveFace as resolveFaceRef, resolvePlane } from "./match.ts";
import type { Hit } from "./match.ts";
import { holeToolProfile, isSlot, slotSection, teardropCaps, teardropOutline, threadSpec } from "./holes.ts";
import { across } from "./printmods.ts";
import type { FitCut } from "./printmods.ts";
import { threadGroove } from "./threads.ts";
import type { ThreadGeom } from "./threads.ts";
import { selfCrossing } from "./pathops.ts";
import type { Chain } from "./thin.ts";
import { chainsOf, leftOfChord, sweepPolys, wallPolys, wallRange } from "./thin.ts";
import { flatten, letterDepths, textContours } from "./text.ts";
import type { TextMark } from "./drawcheck.ts";
import type { TextContour } from "./text.ts";
import { edgePrim, primSegments } from "./dxf.ts";
import type { Prim, SheetPrim } from "./dxf.ts";
import { joinLines, sheetSection, shiftPrim } from "./sheetmetal.ts";
import { checkModel } from "./sheetcheck.ts";
import { DEFAULT_RELIEF, addMiterFlange, addCorner, flangeRect, addCut, addJog, addEdgeFlange, addSketchedBend, bendLines, bendPlace, coversStrip, foldsOf, loopsOf, modelFromPlate, modelFromSection, stripRect, stripWedges } from "./sheetmodel.ts";
import type { SBend, SheetModel } from "./sheetmodel.ts";
import type { FlatPattern, SheetInfo } from "./sheetmetal.ts";
import { carryNames, edgeNameList, nameExtrusion, nameRevolution, nameRevolvedFaces, polylineSegs, uniqueNames } from "./naming.ts";
import type { Names, RevSection, Source } from "./naming.ts";

export interface FaceMeta {
  id: number;
  c: V3;
  n: V3;
  planar: boolean;
  type: string;
  area: number;
  /** A round (cylindrical) face: a point on its center line, the direction of the line, and the radius. */
  axis?: { p: V3; d: V3; r: number };
  /** Persistent name (naming.ts). Store it in a reference so the face is found again by provenance. */
  name?: string;
}

export interface EdgeMeta {
  id: number;
  m: V3;
  d: V3;
  type: string;
  len: number;
  a: V3;
  b: V3;
  /** Seam of a closed surface (e.g., the line where a cylinder closes); not a real edge of the part. */
  seam: boolean;
  /** The faces that meet at this edge. */
  adj: AdjFace[];
  /** For a B-spline edge in one plane: the exact curve, in space, running the way the curve does (not necessarily from a to b). */
  bspline?: { degree: number; poles: V3[]; weights?: number[]; knots: number[]; mults: number[] };
  /** For an elliptic edge: the ellipse c + u cos t + v sin t in space (u, v the semi-axis vectors) and the range of t the edge covers. */
  ellipse?: { c: V3; u: V3; v: V3; t0: number; sweep: number };
  /** Persistent name: the two faces that meet here (naming.ts). Absent next to a face of an imported solid. */
  name?: string;
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  faceGroups: { start: number; count: number; faceId: number }[];
  lines: Float32Array;
  edgeGroups: { start: number; count: number; edgeId: number }[];
}

export interface BuildResult {
  mesh: MeshData | null;
  /** With more than one body: each body, by the id of the feature that started it, and the ids of its faces. */
  bodies?: { id: string; faces: number[] }[];
  /** With more than one body at the end or on the way: the ids of the bodies each feature starts from, by feature id. */
  bodiesBefore?: Record<string, string[]>;
  faces: FaceMeta[];
  edges: EdgeMeta[];
  errors: Record<string, string>;
  frames: Record<string, Frame>;
  /** The lines of the reference axes, by feature id. */
  axes: Record<string, Line>;
  /** Where each thread feature runs on the axis of its face, by feature id (src/threads.ts). */
  threads?: Record<string, ThreadGeom>;
  /** For a variable fillet, by feature id: the vertices of its edges and the radius at each, where the part is shown. */
  marks?: Record<string, FilletMark[]>;
  /** For a fillet or chamfer that would take a whole face, by feature id: how much smaller (mm) it was built. */
  short?: Record<string, number>;
  volume: number;
  /** True for a surface body: faces that enclose no volume (a file of surfaces). Volume and mass do not apply. */
  surface?: boolean;
  area: number;
  bbox: { min: V3; max: V3 } | null;
  centerOfMass: V3 | null;
  /** Inertia tensor about the center of mass for a density of one (mm^5; see massprops.ts), where the part is shown. Absent for a part among many. */
  inertia?: Tensor6;
  valid: boolean;
  ms: number;
  rebuiltFrom: number;
  /**
   * For a build rolled back above one or more Orients: how those Orients moved the part when last built. The part,
   * its faces and edges, and the frames and axes are reported moved so; a reference picked on the part is moved back
   * before it is stored.
   */
  view?: Place[];
  /** Names for stored references that had none, by refKey of the reference. */
  names?: Record<string, string>;
  /** Projected edges that moved: the new guide shape, by sketch id and position in the shape list. */
  externals?: Record<string, Record<number, Profile>>;
  /** True for a build read from the geometry cache of the desktop app, with no build in the kernel. */
  cached?: boolean;
}

/** A body of the part: its solid, the names of its faces, and the id of the feature that started it. */
interface Body {
  id: string;
  shape: any;
  names: Names;
}

interface CacheEntry {
  key: string;
  /** The first body of the part (the solid of a part with one body), or null. */
  body: any | null;
  /** Face names of `body`. */
  names: Names;
  /** Every body of the part, the first body first. */
  bodies: Body[];
  /** With more than one body: all of the bodies as one solid, and side by side (a compound), made when first asked for. */
  union?: any;
  shown?: Named;
  tool?: { shape: any; op: "add" | "cut"; names: Names };
  /**
   * For a cut or holes up to next, or an add up to next: the tool through all and the way the cut runs. A copy made by a pattern or a mirror
   * finds the first material at its own place.
   */
  full?: { shape: any; names: Names; dir: V3 };
  /** For an extrude up to a face: the face's surface, extended, that a copy made by a pattern or a mirror ends on too. */
  upToFace?: any;
  frame?: Frame;
  /** For a helix: where it runs in space. */
  helix?: HelixGeom;
  /** For a reference axis: a point on the line and the direction of the line. */
  axis?: Line;
  /** For a thread: where it runs on the axis of its face. */
  thread?: ThreadGeom;
  /** For a sketch with projected edges: its shapes with those edges redrawn from the body. */
  profiles?: Profile[];
  /** For a sheet metal feature: what its flat pattern needs. */
  sheet?: SheetInfo;
  /** The sheet metal model after this feature, carried on by the features that follow. */
  model?: SheetModel;
  /** True once a feature that is not sheet metal has changed the solid since the model was last built. */
  stale?: boolean;
  /** The name of the first feature that made the model stale. */
  staleBy?: string;
  /** For a variable fillet: its vertices and the radius at each. */
  marks?: FilletMark[];
  /** For a fillet or chamfer that would take a whole face: how much smaller (mm) it was built. */
  short?: number;
  /** For an Orient: how the part was moved. The frames and axes of earlier features are reported moved the same way. */
  place?: Place;
  error?: string;
}


/** A line in space: a point on the line and the direction of the line. */
export interface Line {
  p: V3;
  d: V3;
}

/** A solid with the names of its faces. */
/** One copy of a pattern: the motion of the tool bodies and of a point, the way a direction turns, and the mark on the names of its faces. */
interface Placement {
  move: (shape: any) => any;
  turn: (d: V3) => V3;
  point: (p: V3) => V3;
  tag: (name: string) => string;
  circular: boolean;
}

/** An edge of a fillet or chamfer that a pattern repeats (see Engine.edgeOrigins). */
interface EdgeOrigin {
  mid: V3;
  type: string;
  len: number;
  faces: (string | undefined)[];
}

interface Named {
  shape: any;
  names: Names;
}

/** True if the points lie in one plane (to a micrometer for a part a meter across). */
function planar(pts: V3[]): boolean {
  const o = pts[0];
  let n: V3 | null = null;
  const span = Math.max(...pts.map((p) => dist(p, o)), 1e-9);
  for (let i = 1; i < pts.length && !n; i++) {
    for (let j = i + 1; j < pts.length && !n; j++) {
      const c = cross(sub(pts[i], o), sub(pts[j], o));
      if (norm(c) > 1e-9 * span * span) n = unit(c);
    }
  }
  if (!n) return true; // all on a line
  return pts.every((p) => Math.abs(dot(sub(p, o), n!)) < 1e-6 * span);
}

/** How much smaller (mm) a fillet or chamfer is built when, at its full size, it would take a whole face. */
export const FULL_ROUND = 5e-4;

/**
 * Delete the plane, the drawing and the sketch on the plane once the solid is made from them. On WebAssembly they
 * would otherwise wait for the garbage collector, and the collector does not see the kernel memory behind them.
 */
function freeSketch(plane: any, drawing: any, sketch: any): void {
  const parts: any[] = K.native ? [] : sketch?.outerSketch || !sketch?.sketches ? [sketch] : sketch.sketches;
  for (const x of [...parts, plane, drawing?.innerShape]) {
    try {
      x?.delete?.();
    } catch {
      /* already freed */
    }
  }
}

/** The two corners of the box around a shape. The box is deleted at once, because on WebAssembly it would otherwise wait for the garbage collector, and the collector does not see the kernel memory behind it. */
function boundsOf(shape: any): [V3, V3] {
  const box = shape.boundingBox;
  try {
    return box.bounds as [V3, V3];
  } finally {
    box.delete?.();
  }
}

const vec = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

function makePlane(f: Frame): any {
  return new R.Plane(f.o, f.x, f.n);
}

function profileDrawing(p: Profile): any {
  switch (p.type) {
    case "path":
      throw new Error("A path is built loop by loop"); // builtShapes hands over the loops as outlines
    case "rect": {
      if (!(p.w > 0 && p.h > 0)) throw new Error("Rectangle needs a positive width and height");
      const cr = cornerRadius(p);
      let d: any = cr > 1e-9 ? R.drawRoundedRectangle(p.w, p.h, cr) : R.drawRectangle(p.w, p.h);
      if (p.rot) d = d.rotate(p.rot);
      return d.translate(p.x, p.y);
    }
    case "circle":
      if (!(p.r > 0)) throw new Error("Circle needs a positive radius");
      return (p.rot ? R.drawCircle(p.r).rotate(p.rot) : R.drawCircle(p.r)).translate(p.x, p.y);
    case "poly": {
      if (p.pts.length < 3 && !(p.pts.length === 2 && (p.bulge?.some(Boolean) || p.curves?.some(Boolean)))) throw new Error("An outline needs at least three points, or two points and an arc");
      const segs = polySegments(p).filter((sg) => Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) > 1e-9);
      let pen: any = R.draw(segs[0].a);
      segs.forEach((sg, i) => {
        // The last straight piece is left to close(), which draws the closing line.
        if (sg.curve) {
          pen = K.bsplineTo(pen, sg.curve);
          return;
        }
        if (i === segs.length - 1 && !sg.bulge) return;
        pen = sg.bulge ? pen.threePointsArcTo(sg.b, bulgeMid(sg.a, sg.b, sg.bulge)) : pen.lineTo(sg.b);
      });
      return pen.close();
    }
    case "slot": {
      if (!(p.r > 0)) throw new Error("Slot needs a positive radius");
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) return R.drawCircle(p.r).translate(p.x1, p.y1);
      const u = [dx / l, dy / l];
      const v = [-u[1], u[0]];
      const a: [number, number] = [p.x1 - v[0] * p.r, p.y1 - v[1] * p.r];
      const b: [number, number] = [p.x2 - v[0] * p.r, p.y2 - v[1] * p.r];
      const c: [number, number] = [p.x2 + v[0] * p.r, p.y2 + v[1] * p.r];
      const d: [number, number] = [p.x1 + v[0] * p.r, p.y1 + v[1] * p.r];
      return R.draw(a)
        .lineTo(b)
        .threePointsArcTo(c, [p.x2 + u[0] * p.r, p.y2 + u[1] * p.r])
        .lineTo(d)
        .threePointsArcTo(a, [p.x1 - u[0] * p.r, p.y1 - u[1] * p.r])
        .close();
    }
    case "text":
      return textDrawing(p);
  }
}

/**
 * The letters of a text shape as one drawing: in each letter the outer outlines add and the outlines inside them
 * (the counter of an o) cut, and the letters are joined. Each curve of the font is drawn as short arcs of circles,
 * each through three points of the curve: both kernels draw lines and arcs, and so does a milling machine.
 */
function textDrawing(p: Extract<Profile, { type: "text" }>): any {
  if (!(p.size > 0)) throw new Error("Text needs a positive height");
  if (!p.text.trim()) throw new Error("Text needs at least one letter");
  const contour = (c: TextContour): any => {
    let pen: any = R.draw(c.start);
    let at = c.start;
    c.segs.forEach((g, i) => {
      // The last straight piece is left to close(), which draws the closing line.
      if (g.k === "L") {
        if (i < c.segs.length - 1) pen = pen.lineTo(g.p);
        at = g.p;
        return;
      }
      const a = at;
      const point = (t: number): [number, number] => {
        const u = 1 - t;
        return g.k === "Q"
          ? [u * u * a[0] + 2 * u * t * g.c[0] + t * t * g.p[0], u * u * a[1] + 2 * u * t * g.c[1] + t * t * g.p[1]]
          : [u * u * u * a[0] + 3 * u * u * t * g.c1[0] + 3 * u * t * t * g.c2[0] + t * t * t * g.p[0], u * u * u * a[1] + 3 * u * u * t * g.c1[1] + 3 * u * t * t * g.c2[1] + t * t * t * g.p[1]];
      };
      const n = g.k === "Q" ? 2 : 4;
      let from = a;
      for (let k = 1; k <= n; k++) {
        const to = k === n ? g.p : point(k / n);
        const mid = point((k - 0.5) / n);
        // Three points in a line make no arc.
        const chord = Math.hypot(to[0] - from[0], to[1] - from[1]);
        const bow = Math.abs((to[0] - from[0]) * (mid[1] - from[1]) - (to[1] - from[1]) * (mid[0] - from[0])) / (chord || 1);
        if (chord < 1e-9) continue;
        pen = bow < 1e-6 * Math.max(chord, 1e-3) ? pen.lineTo(to) : pen.threePointsArcTo(to, mid);
        from = to;
      }
      at = g.p;
    });
    return pen.close();
  };
  let all: any = null;
  for (const letter of textContours(p)) {
    let d: any = null;
    for (const { contour: c, depth } of letterDepths(letter)) {
      const shape = contour(c);
      d = d === null ? shape : depth % 2 ? d.cut(shape) : d.fuse(shape);
    }
    if (d) all = all === null ? d : all.fuse(d);
  }
  if (!all) throw new Error("Text needs at least one letter");
  return all;
}

/** The polygons whose union is the wall of a thin extrude. */
function thinPolys(f: { thin?: number; thinSide?: "one" | "other" | "mid" }, sk: SketchFeature): Profile[] {
  const t = f.thin ?? 0;
  if (!(t > 0) || !Number.isFinite(t)) throw new Error("The wall thickness must be positive");
  const chains = chainsOf(solvedProfiles(sk));
  if (!chains.length) throw new Error("The profile is empty");
  const [lo, hi] = wallRange(t, f.thinSide);
  return wallPolys(chains, lo, hi);
}

/**
 * The union of the prisms of the shapes. The shapes are fused as solids: a fuse in the plane drops the hole that a ring
 * of shapes encloses.
 */
function fusedPrism(shapes: Profile[], plane: any, distance: number, opts: { extrusionDirection?: V3 } = {}): any {
  let out: any = null;
  for (const p of shapes) {
    const one = profileDrawing(p).sketchOnPlane(plane).extrude(distance, opts);
    out = out === null ? one : out.fuse(one);
  }
  return unify(out);
}

/** Combine the profiles of a sketch into one drawing; nested profiles become holes. */
export function sketchDrawing(all: Profile[]): any {
  const built = builtShapes(all);
  // A path that does not close would silently lose material, so the open ends are an error.
  if (built.problems.length) throw new Error(`The profile has ${built.problems.join(" and ")}. Close or trim the path`);
  const profiles: Profile[] = built.shapes.map((b) => b.profile);
  if (profiles.length === 0) throw new Error(all.length ? "The profile holds construction shapes only, so there is no outline to build" : "The profile is empty");
  // An outline that crosses itself builds a face with the wrong area, or none at all.
  if (profiles.some((p) => p.type === "poly" && selfCrossing(p))) throw new Error("An outline of the profile has edges that cross. Move the points so the edges no longer cross");
  const { depths, touches } = profileNesting(profiles);
  const order = profiles.map((_, i) => i).sort((i, j) => depths[i] - depths[j]);
  let result: any = null;
  for (const i of order) {
    const d = profileDrawing(profiles[i]);
    if (result === null) result = d;
    else if (depths[i] % 2 === 0) result = result.fuse(d);
    else if (!touches[i]) result = result.cut(d);
    else {
      // A hole that touches the outline round it at a point: the cut in the plane can come back unchanged on the
      // WebAssembly kernel, which would leave the hole out of the part with no word.
      const before = drawingArea(result);
      result = result.cut(d);
      if (Math.abs(before - drawingArea(result)) < 1e-6 * profileArea(profiles[i])) {
        throw new Error("The cut failed because a shape touches the surrounding outline at a single point. Move the shape away from the outline, or across the outline");
      }
    }
  }
  return result;
}

/** The area of a flat drawing, summed over its separate faces. */
function drawingArea(d: any): number {
  const s = d.sketchOnPlane(makePlane({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] }));
  let a = 0;
  for (const one of s.sketches ?? [s]) a += R.measureArea(one.face());
  return a;
}

/** Face metadata from face objects; the area is the slow part and is skipped for tool solids. */
function faceMetaOf(faces: any[], withArea: boolean): FaceMeta[] {
  const out: FaceMeta[] = [];
  for (const f of faces) {
    const type = f.geomType as string;
    let n: V3 = [0, 0, 1];
    let c: V3 = [0, 0, 0];
    // A tool solid only needs the center and normal of its flat faces (the caps).
    if (withArea || type === "PLANE") {
      try {
        c = vec(f.center);
        n = unit(K.faceNormal(f));
      } catch {
        /* degenerate face: keep defaults */
      }
    }
    const meta: FaceMeta = { id: f.hashCode, c, n, planar: type === "PLANE", type, area: withArea ? K.faceArea(f) : 0 };
    if (withArea && type === "CYLINDRE") {
      // No axis means the face cannot take an axis mate.
      const ax = K.cylinderAxis(f);
      if (ax) meta.axis = { p: ax.p, d: unit(ax.d), r: ax.r };
    }
    out.push(meta);
  }
  return out;
}

/**
 * The faces and edges of a solid with their metadata, each worked out the first time it is asked for and kept
 * for the life of the solid (an intermediate solid in the cache needs only its faces and hash codes).
 */
class Topo {
  private _faces?: any[];
  private _hashes?: number[];
  private _fmeta?: FaceMeta[];
  private _edges?: any[];
  private _faceOfEdge?: number[][];
  private _emeta?: EdgeMeta[];
  readonly shape: any;
  constructor(shape: any) {
    this.shape = shape;
  }

  /** Delete the faces and edges taken from the solid (the solid itself is the caller's). */
  free(): void {
    for (const x of [...(this._faces ?? []), ...(this._edges ?? [])]) {
      try {
        x.delete?.();
      } catch {
        /* already freed */
      }
    }
    this._faces = this._edges = undefined;
  }

  get faces(): any[] {
    return (this._faces ??= this.shape.faces as any[]);
  }
  get hashes(): number[] {
    return (this._hashes ??= this.faces.map((f) => f.hashCode as number));
  }
  get fmeta(): FaceMeta[] {
    return (this._fmeta ??= faceMetaOf(this.faces, true));
  }
  /** Distinct edges, in the order of edgeMeta. */
  get edges(): any[] {
    if (!this._edges) this.buildEdges();
    return this._edges!;
  }
  /** For each edge, the indices of the faces that contain it. */
  get faceOfEdge(): number[][] {
    if (!this._faceOfEdge) this.buildEdges();
    return this._faceOfEdge!;
  }
  get emeta(): EdgeMeta[] {
    if (this._emeta) return this._emeta;
    const fmeta = this.fmeta;
    const adjOf = (fi: number): AdjFace => {
      const m = fmeta[fi];
      return m.type === "PLANE" ? { t: m.type, n: m.n } : { t: m.type };
    };
    // In a closed solid a real edge borders two faces; a seam (e.g., the line where a cylinder closes on
    // itself) borders only one, and is flagged.
    return (this._emeta = this.edges.map((e, ei) => {
      // Each getter of a WebAssembly edge makes a curve of its own, left for the garbage collector, and over many
      // rebuilds those curves took the most memory of anything the engine leaves: one curve serves them all here.
      const c = K.native ? e : e.curve;
      let a: V3, b: V3, m: V3, d: V3, type: string;
      try {
        a = vec(c.startPoint);
        b = vec(c.endPoint);
        try {
          m = vec(c.pointAt(0.5));
          d = unit(vec(c.tangentAt(0.5)));
        } catch {
          m = scale(add(a, b), 0.5);
          d = unit(sub(b, a));
        }
        type = K.native ? e.geomType : c.curveType;
      } finally {
        if (!K.native) c.delete();
      }
      const adj = this.faceOfEdge[ei].map(adjOf);
      const meta: EdgeMeta = { id: e.hashCode, m, d, type, len: e.length, a, b, seam: adj.length < 2, adj };
      // A B-spline edge that lies in one plane could be projected into a profile: keep its exact curve.
      // A curve the kernel cannot trim to the edge (a knot it refuses) keeps no exact curve: the part still opens.
      if (type === "BSPLINE_CURVE" && !meta.seam) {
        let bs: ReturnType<typeof K.edgeBSpline> = null;
        try {
          bs = K.edgeBSpline(e);
        } catch {
          bs = null;
        }
        if (bs && bs.poles.length <= 400 && planar(bs.poles)) meta.bspline = bs;
      }
      // An elliptic edge: the ellipse is fitted to points along the edge, which both kernels give.
      if (type === "ELLIPSE" && !meta.seam) {
        try {
          const N = 16;
          const pts: V3[] = [a];
          for (let k = 1; k < N; k++) pts.push(vec(e.pointAt(k / N)));
          pts.push(b);
          const el = fitEllipse(pts);
          if (el) meta.ellipse = { ...el, ...ellipseSweep(el, pts) };
        } catch {
          // an edge the kernel cannot sample keeps no exact curve
        }
      }
      return meta;
    }));
  }
  /** Center of one face, for putting faces that share a name in order. */
  centerOf(i: number): V3 {
    return this._fmeta ? this._fmeta[i].c : vec(this.faces[i].center);
  }
  private buildEdges(): void {
    const edges: any[] = [];
    const edgeIndex = new Map<number, number>();
    for (const e of this.shape.edges) {
      const id = e.hashCode;
      if (edgeIndex.has(id)) {
        e.delete?.();
        continue;
      }
      edgeIndex.set(id, edges.length);
      edges.push(e);
    }
    const faceOfEdge: number[][] = edges.map(() => []);
    this.faces.forEach((f, fi) => {
      const own = new Set<number>();
      // Only the hash codes of the edges of a face are needed: the edges themselves go at once.
      for (const e of f.edges) {
        own.add(e.hashCode);
        e.delete?.();
      }
      own.forEach((id) => {
        const ei = edgeIndex.get(id);
        if (ei !== undefined) faceOfEdge[ei].push(fi);
      });
    });
    this._edges = edges;
    this._faceOfEdge = faceOfEdge;
  }
}

const topoCache = new WeakMap<object, Topo>();

/**
 * Delete a solid, and the faces and edges its Topo holds. The kernel objects behind those faces and edges are
 * otherwise freed only when the garbage collector gets to their wrappers, which it does with no regard for the
 * memory of the kernel: over many rebuilds the kernel memory grew by approximately 180 KB a rebuild.
 */
function release(shape: any): void {
  const t = topoCache.get(shape);
  if (t) {
    topoCache.delete(shape);
    t.free();
  }
  shape?.delete?.();
}

export function topoOf(shape: any): Topo {
  let t = topoCache.get(shape);
  if (!t) {
    t = new Topo(shape);
    topoCache.set(shape, t);
    // Much of the engine deletes a solid it is done with by a call of its own. On WebAssembly that call now frees the faces and
    // edges taken from the solid too, which would otherwise wait for the garbage collector.
    if (!K.native && typeof shape.delete === "function") {
      const own = t;
      const del = shape.delete.bind(shape);
      shape.delete = () => {
        own.free();
        del();
      };
    }
  }
  return t;
}

export function faceMeta(shape: any): FaceMeta[] {
  return topoOf(shape).fmeta;
}

/** Edge metadata. */
export function edgeMeta(shape: any): EdgeMeta[] {
  return topoOf(shape).emeta;
}

/** Face and edge metadata with the persistent names filled in. */
function namedTopo(shape: any, names: Names): { topo: Topo; faces: FaceMeta[]; edges: EdgeMeta[] } {
  const topo = topoOf(shape);
  const faceNames = topo.hashes.map((h) => names.get(h));
  const faces = topo.fmeta.map((m, i) => (faceNames[i] === undefined ? m : { ...m, name: faceNames[i] }));
  const en = edgeNameList(topo.faceOfEdge, faceNames, (e) => topo.emeta[e].m);
  const edges = topo.emeta.map((m, i) => (en[i] === undefined || m.seam ? m : { ...m, name: en[i] }));
  return { topo, faces, edges };
}

/**
 * The line an edge stands for: a straight edge runs along itself, and a round edge (a circle or an arc) stands
 * for the center line of its circle. Null for any other edge.
 */
export function edgeLine(e: { type: string; a: V3; b: V3; m: V3; d: V3; len: number }): Line | null {
  if (e.type === "LINE") return { p: e.m, d: unit(e.d) };
  if (e.type !== "CIRCLE") return null;
  const closed = dist(e.a, e.b) < 1e-7 * Math.max(1, e.len);
  if (closed) {
    // The middle of a full circle lies opposite its start.
    const c = scale(add(e.a, e.m), 0.5);
    const n = cross(sub(e.m, c), e.d);
    return norm(n) < 1e-12 ? null : { p: c, d: unit(n) };
  }
  // An arc: the circle through its two ends and its middle.
  const u = sub(e.m, e.a);
  const v = sub(e.b, e.a);
  const w = cross(u, v);
  const ww = dot(w, w);
  if (ww < 1e-18) return null;
  const c = add(e.a, scale(add(scale(cross(w, u), dot(v, v)), scale(cross(v, w), dot(u, u))), 1 / (2 * ww)));
  return { p: c, d: unit(w) };
}

function refError(what: string, hit: Hit, again: string): Error {
  return new Error(
    hit.how === "ambiguous" ? `${what} now matches more than one candidate. ${again}` : `${what} no longer exists. ${again}`,
  );
}

/** Find the planar face of `shape` that a reference names or matches; null if there is none or the choice is not clear. */
export function resolveFace(shape: any, sig: FaceSig, names: Names = new Map()): { face: any; meta: FaceMeta } | null {
  const hit = locateFace(shape, sig, names);
  return hit.how === "name" || hit.how === "signature" ? hit.found! : null;
}

/**
 * Names found for references that were stored without one (parts saved before names existed), by the key of the
 * stored reference. The application writes the names into the document, so the references become robust.
 */
let nameLog: Record<string, string> = {};
/** Projected edges whose guide shape changed in this rebuild, by sketch id and position in the shape list. */
let externalLog: Record<string, Record<number, Profile>> = {};

function locateFace(shape: any, sig: FaceSig, names: Names, plane = false): Hit & { found?: { face: any; meta: FaceMeta } } {
  const { topo, faces } = namedTopo(shape, names);
  const [bmin, bmax] = boundsOf(shape);
  const hit = (plane ? resolvePlane : resolveFaceRef)(faces, sig, dist(bmin, bmax) || 1);
  if (hit.index >= 0 && !sig.name && faces[hit.index].name) nameLog[refKey(sig)] = faces[hit.index].name!;
  return hit.index < 0 ? hit : { ...hit, found: { face: topo.faces[hit.index], meta: topo.fmeta[hit.index] } };
}

/** Find the edges of `shape` that match stored references. Throws if one cannot be found or the choice is not clear. */
export function resolveEdges(shape: any, sigs: EdgeSig[], names: Names = new Map(), adjective = "selected"): any[] {
  const { topo, edges } = namedTopo(shape, names);
  const [bmin, bmax] = boundsOf(shape);
  const hits = resolveEdgeRefs(edges, sigs, dist(bmin, bmax) || 1);
  const bad = hits.find((h) => h.index < 0);
  if (bad) {
    const which = sigs.length > 1 ? `One of the ${adjective} edges` : `The ${adjective} edge`;
    throw refError(which, bad, "Pick the edges again.");
  }
  hits.forEach((h, k) => logEdgeName(sigs[k], edges[h.index]));
  return hits.map((h) => topo.edges[h.index]);
}

/** Notes the name of the edge found for a reference stored without one. */
function logEdgeName(sig: EdgeSig, found: { name?: string } | undefined): void {
  if (!sig.name && found?.name) nameLog[refKey(sig)] = found.name;
}

/**
 * The face of an edge that the distance of an angled chamfer runs along: of the two faces of the edge, the one whose
 * normal at the middle of the edge looks most nearly up (+z, then +y, then +x), or the other face with `flip`.
 */
function distanceFace(body: any, edge: any, flip: boolean): any {
  const topo = topoOf(body);
  const i = topo.edges.findIndex((e) => e.isSame(edge));
  const [a, b] = i < 0 ? [] : topo.faceOfEdge[i];
  if (a === undefined || b === undefined) throw new Error("An edge to chamfer has no face on one side");
  const m = topo.emeta[i].m;
  const na = vec(topo.faces[a].normalAt(m));
  const nb = vec(topo.faces[b].normalAt(m));
  let up = 0;
  for (const k of [2, 1, 0]) {
    if (Math.abs(na[k] - nb[k]) > 1e-6) {
      up = na[k] > nb[k] ? a : b;
      break;
    }
    up = a;
  }
  return topo.faces[flip === (up === a) ? b : a];
}

/**
 * A face on the surface of `face`, extended past its edges by `reach`: a plane without limit, a cylinder without end,
 * a sphere or torus all the way round. Other surfaces (a cone, a spline) keep the stretch the face covers.
 */
function extendedFace(face: any, reach: number): any {
  const surf = K.surface(face);
  const [u0, u1, v0, v1] = K.faceBounds(face);
  const um = (u0 + u1) / 2;
  const vm = (v0 + v1) / 2;
  const TAU = 2 * Math.PI;
  let range: [number, number, number, number] = [u0, u1, v0, v1];
  if (surf.type === "plane") range = [um - reach, um + reach, vm - reach, vm + reach];
  else if (surf.type === "cylinder") range = [0, TAU, vm - reach, vm + reach];
  else if (surf.type === "sphere") range = [0, TAU, -Math.PI / 2, Math.PI / 2];
  else if (surf.type === "torus") range = [0, TAU, 0, TAU];
  else if (surf.type === "cone") range = [0, TAU, v0, v1];
  const out = K.faceOnBounds(face, ...range);
  return out ?? face.clone();
}

/**
 * A copy of the solid with each round fit made looser (printmods.ts): a bore cut out to a larger radius, or a shaft
 * turned down by cutting away a tube, along the length of the face, a hundredth of a millimeter more at each end. With
 * `up`, a bore that lies on its side (its line within the support angle of the horizontal) is cut as a teardrop.
 */
export function loosenFits(solid: any, fits: FitCut[], up?: { dir: V3; limit: number }): any {
  const END = 0.01;
  let out = solid;
  for (const c of fits) {
    const d = unit(c.d);
    const length = c.t1 - c.t0 + 2 * END;
    const plane = new R.Plane(add(c.p, scale(d, c.t0 - END)), across(d), d);
    const rod = (r: number) => R.drawCircle(r).sketchOnPlane(plane).extrude(length);
    let tool: any;
    if (c.shaft !== undefined) {
      const outer = rod(c.shaft + 0.05);
      const inner = rod(c.r);
      tool = outer.cut(inner);
      outer.delete();
      inner.delete();
    } else {
      tool = rod(c.r);
      const side = up ? sub(up.dir, scale(d, dot(up.dir, d))) : null;
      if (up && side && Math.abs(dot(up.dir, d)) < up.limit && norm(side) > 0.1) {
        const u = unit(side);
        const [, ...outline] = teardropOutline(c.r);
        let pen: any = R.draw([0, 0]);
        for (const p of outline) pen = pen.lineTo(p);
        const cap = pen.close().sketchOnPlane(new R.Plane(add(c.p, scale(d, c.t0 - END)), cross(u, d), d)).extrude(length);
        const both = tool.fuse(cap);
        tool.delete();
        cap.delete();
        tool = both;
      }
    }
    const next = out.cut(tool);
    tool.delete();
    if (out !== solid) out.delete();
    out = next;
  }
  return out;
}

/** Merge faces that share a surface (e.g., the two halves of a drawn circle) and their edges. */
function unify(shape: any): any {
  try {
    const out = K.simplify(shape);
    if (out === shape) return out;
    // Merging the two halves of a whole ring (a circle turned a full turn) leaves one face that closes on itself
    // both ways, and the kernel cannot triangulate such a face: the solid would be there but nothing would be
    // drawn. A merged ring face that gives no triangles means the shape is kept as it was.
    let blank = false;
    for (const f of out.faces as any[]) {
      if (!blank && f.geomType === "TORUS") {
        try {
          blank = f.mesh({ tolerance: 1, angularTolerance: 0.8 }).triangles.length === 0;
        } catch {
          blank = true;
        }
      }
      f.delete();
    }
    if (blank) {
      out.delete();
      return shape;
    }
    shape.delete();
    return out;
  } catch {
    return shape;
  }
}

/** A face name without the #n marks that tell apart faces of one name. */
function plain(name: string): string {
  return name.replace(/#\d+/g, "");
}

/** Names of a solid's faces by position in its face list, so that a copy of the solid can inherit them. */
function namesByIndex(shape: any, names: Names): (string | undefined)[] {
  return topoOf(shape).hashes.map((h) => names.get(h));
}

/** Names for a copy of a solid made by clone or a rigid motion, which keeps the order of the faces. */
function namesFromIndex(copy: any, byIndex: (string | undefined)[], tag?: (name: string) => string): Names {
  const out: Names = new Map();
  const hashes = topoOf(copy).hashes;
  if (hashes.length !== byIndex.length) return out;
  hashes.forEach((h, i) => {
    const n = byIndex[i];
    if (n !== undefined) out.set(h, tag ? tag(n) : n);
  });
  return out;
}

/** Fuse or cut two solids; faces keep their names through the operation. The inputs are not consumed. */
function boolean(a: Named, b: Named, op: "add" | "cut"): Named {
  // The plain boolean first. Solids that touch tangentially (a cone ending on the root of a thread) can defeat it; the
  // same boolean with a fuzzy value of 1e-4 mm, far inside any tolerance of a part, then combines them.
  let done: { shape: any; history: any };
  try {
    done = K.boolean(a.shape, b.shape, op);
  } catch (err) {
    if (!/could not be combined/.test(String((err as Error)?.message ?? err))) throw err;
    done = K.boolean(a.shape, b.shape, op, 1e-4);
  }
  const { shape, history } = done;
  try {
    if (!R.isShape3D(shape)) throw new Error(op === "add" ? "Could not fuse as a 3d shape" : "Could not cut as a 3d shape");
    const ta = topoOf(a.shape);
    const tb = topoOf(b.shape);
    const sources: Source[] = [
      { faces: ta.faces, hashes: ta.hashes, names: a.names },
      { faces: tb.faces, hashes: tb.hashes, names: b.names },
    ];
    return { shape, names: finishNames(carryNames(history, sources, topoOf(shape)), shape) };
  } finally {
    history.dispose();
  }
}

/** Make the names of a freshly built solid unique (a face that split in two gets #0 and #1). */
function finishNames(names: Names, shape: any): Names {
  const topo = topoOf(shape);
  uniqueNames(names, topo.hashes, (i) => topo.centerOf(i));
  return names;
}

/** True if the boxes around two shapes overlap or come within `tol`. */
function boxesMeet(a: any, b: any, tol: number): boolean {
  const [a0, a1] = boundsOf(a);
  const [b0, b1] = boundsOf(b);
  return [0, 1, 2].every((k) => a0[k] <= b1[k] + tol && b0[k] <= a1[k] + tol);
}

/** The solids of a shape (the shape itself when it is one). */
function solidsOf(shape: any): any[] {
  return [...R.iterTopo(shape.wrapped, "solid")].map((c: any) => K.castOwned(c));
}

/** The number of solids in a shape. The solids are deleted at once: on WebAssembly they would wait for the garbage collector. */
function solidCount(shape: any): number {
  const list = solidsOf(shape);
  list.forEach((x) => x.delete?.());
  return list.length;
}

/**
 * True if two solids touch or overlap. The distance is measured solid to solid, because only from a solid does the
 * kernel count a point inside as at no distance; from a compound it measures to the faces.
 */
function meets(a: any, b: any, tol: number): boolean {
  if (!boxesMeet(a, b, tol)) return false;
  const as = solidsOf(a);
  const bs = solidsOf(b);
  try {
    for (const sa of as) for (const sb of bs) if (boxesMeet(sa, sb, tol) && (K.distance(sa, sb)?.distance ?? Infinity) <= tol) return true;
    return false;
  } finally {
    for (const x of [...as, ...bs]) x.delete?.();
  }
}

/** The bodies side by side in one shape (a compound), with the names of the faces of all. */
function compoundOf(bodies: Body[]): Named {
  if (bodies.length === 1) return { shape: bodies[0].shape, names: bodies[0].names };
  const names: Names = new Map();
  for (const b of bodies) for (const [h, n] of b.names) names.set(h, n);
  // In WebAssembly the compound takes copies, because replicad frees the shapes that it puts in a compound (a copy
  // there shares the faces of the body, so the faces keep their names). A native copy has faces of its own.
  return { shape: R.makeCompound(bodies.map((b) => (K.native ? b.shape : b.shape.clone()))), names };
}

/** The bodies fused into one solid (the body itself when there is one). */
function unionOf(bodies: Body[]): any {
  let out: any = bodies[0].shape;
  for (const b of bodies.slice(1)) {
    const { shape, history } = K.boolean(out, b.shape, "add");
    history.dispose();
    if (out !== bodies[0].shape) out.delete?.();
    out = shape;
  }
  return out;
}

function applyOp(body: Named | null, tool: Named, op: "add" | "cut"): Named {
  if (!body) {
    if (op === "cut") throw new Error("There is no solid to cut");
    const shape = tool.shape.clone();
    return { shape, names: namesFromIndex(shape, namesByIndex(tool.shape, tool.names)) };
  }
  return boolean(body, tool, op);
}

function checkSolid(shape: any, what: string): void {
  if (!shape) throw new Error(`${what} produced no geometry`);
  let v = 0;
  try {
    v = R.measureVolume(shape);
  } catch {
    throw new Error(`${what} produced an invalid solid`);
  }
  if (!(v > 1e-9)) throw new Error(`${what} left no material`);
}

/** Reads a solid from the geometry cache by name (set by the desktop app), or throws an error that begins with MISSING_GEOMETRY. */
let refLoader: ((ref: string) => any) | null = null;
export function setRefLoader(load: ((ref: string) => any) | null): void {
  refLoader = load;
}
/** The solid of the geometry cache by name, read with the loader the desktop app sets. */
export function readRef(ref: string): any {
  if (!refLoader) throw new Error(MISSING_GEOMETRY);
  return refLoader(ref);
}

function hashText(text: string): string {
  // FNV-1a over the characters; enough to tell two imported files apart.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

/** Cache key of a feature. Imported files are keyed by a hash, not by their full text. */
function featureKey(f: Feature): string {
  if (f.type === "import") return JSON.stringify({ ...f, data: hashText(f.data) });
  return JSON.stringify(f);
}

/** The ends of the first straight line of a profile list: the first segment of a path, or the first edge of an outline. */
function firstLine(profiles: Profile[]): [V2, V2] | null {
  for (const p of profiles) {
    if (p.construction) continue;
    if (p.type === "path") {
      const sg = p.segs.find((q) => !q.bulge && !q.spline);
      const a = sg && p.pts.find((q) => q.id === sg.a);
      const b = sg && p.pts.find((q) => q.id === sg.b);
      if (a && b) return [[a.x, a.y], [b.x, b.y]];
    } else if (p.type === "poly" && p.pts.length >= 2 && !p.bulge?.[0]) return [p.pts[0], p.pts[1]];
  }
  return null;
}

export class Engine {
  private cache: CacheEntry[] = [];
  /** Shapes made along the way in a build (unions and compounds of bodies), freed when the build ends. */
  private temps: any[] = [];
  /** How each Orient moved the part when last built, by feature id: a build rolled back above the Orient keeps the move. */
  private placed = new Map<string, Place>();
  /** The body of the last build moved by the Orients above the rollback, while there are any (see BuildResult.view). */
  private moved: any = null;
  /** The feature list of the last build. */
  private built: Feature[] = [];
  /** Solids read from STEP files, by content hash. Reading is asynchronous, so it happens in prepare(). */
  private imports = new Map<string, { shape?: any; error?: string; surface?: boolean }>();

  /** Read any imported STEP files that have not been read yet. Call before rebuild(). */
  async prepare(features: Feature[]): Promise<void> {
    // (A solid that the kernel already holds from splitting an assembly file is not read a second time.)
    const wanted = new Set<string>();
    for (const f of features) {
      if (f.type !== "import") continue;
      const key = hashText(f.data);
      wanted.add(key);
      if (this.imports.has(key)) continue;
      try {
        let shape: any = sharedImports.get(key);
        if (!shape && f.format === "ref") {
          if (!refLoader) throw new Error(MISSING_GEOMETRY);
          shape = refLoader(f.data);
        } else if (!shape && f.format === "brep") shape = R.deserializeShape(f.data);
        else if (!shape) {
          if (!f.data.trimStart().startsWith("ISO-10303-21")) throw new Error("This is not a STEP file");
          shape = await R.importSTEP(new Blob([f.data]));
        }
        // A file of surfaces only (faces that belong to no solid) is kept for display: a surface body.
        let surface = true;
        for (const _solid of R.iterTopo(shape.wrapped, "solid")) {
          void _solid;
          surface = false;
          break;
        }
        if (surface && !(shape.faces?.length > 0)) throw new Error("The STEP file contains no solid and no surface");
        this.imports.set(key, { shape, surface });
      } catch (err: any) {
        this.imports.set(key, { error: cleanError(err) });
      }
    }
    // Forget files that are no longer in the document.
    for (const [key, entry] of this.imports) {
      if (wanted.has(key)) continue;
      this.imports.delete(key);
      void entry;
    }
  }

  /** The current solid (after the last rebuild), or null. With more than one body, the bodies joined into one solid. */
  get body(): any | null {
    const e = this.cache[this.cache.length - 1];
    if (!e?.body) return null;
    if (e.bodies.length < 2) return e.body;
    return (e.union ??= unionOf(e.bodies));
  }

  /** The bodies of the last build, by the id of the feature that started each. */
  get bodyList(): { id: string; shape: any }[] {
    return (this.cache[this.cache.length - 1]?.bodies ?? []).map((b) => ({ id: b.id, shape: b.shape }));
  }

  /**
   * What the last feature built cut or added, with the tool through all for holes or a cut up to next; null if it has
   * no tool. The shapes belong to the engine and last until the next rebuild changes that feature.
   */
  get lastTool(): { shape: any; full?: any } | null {
    const e = this.cache[this.cache.length - 1];
    return e?.tool ? { shape: e.tool.shape, full: e.full?.shape } : null;
  }

  /** The text shapes extruded into or onto the part as last built, where the part ends up (for a drawing: drawcheck.ts TextMark). */
  get texts(): TextMark[] {
    return this.textList;
  }
  private textList: TextMark[] = [];

  /** The body as the last build reported the part: the faces and edges of the result (by id) are its faces and edges. */
  get shownBody(): any | null {
    return this.moved ?? this.whole?.shape ?? null;
  }

  private invalidateFrom(i: number): void {
    const keep = new Set<any>();
    for (let k = 0; k < i; k++) {
      if (this.cache[k].body) keep.add(this.cache[k].body);
      for (const b of this.cache[k].bodies) keep.add(b.shape);
      if (this.cache[k].tool) keep.add(this.cache[k].tool!.shape);
      if (this.cache[k].full) keep.add(this.cache[k].full!.shape);
      if (this.cache[k].upToFace) keep.add(this.cache[k].upToFace);
    }
    const dead = new Set<any>();
    for (let k = i; k < this.cache.length; k++) {
      const e = this.cache[k];
      this.dropWhole(e);
      if (e.body && !keep.has(e.body)) dead.add(e.body);
      for (const b of e.bodies) if (!keep.has(b.shape)) dead.add(b.shape);
      if (e.tool && !keep.has(e.tool.shape)) dead.add(e.tool.shape);
      if (e.full && !keep.has(e.full.shape)) dead.add(e.full.shape);
      if (e.upToFace && !keep.has(e.upToFace)) dead.add(e.upToFace);
    }
    dead.forEach((s) => {
      try {
        release(s);
      } catch {
        /* already freed */
      }
    });
    this.cache.length = i;
  }

  /** Free the union and the compound of the bodies of an entry. */
  private dropWhole(e: CacheEntry): void {
    for (const s of [e.union, e.shown?.shape]) {
      try {
        if (s) release(s);
      } catch {
        /* already freed */
      }
    }
    e.union = undefined;
    e.shown = undefined;
  }

  /** The bodies of the last build side by side, with the names of their faces: the part as shown. */
  private get whole(): Named | null {
    const e = this.cache[this.cache.length - 1];
    if (!e?.body) return null;
    if (e.bodies.length < 2) return { shape: e.body, names: e.names };
    return (e.shown ??= compoundOf(e.bodies));
  }

  private bodyDiag(body: any | null): number {
    if (!body) return 100;
    const [a, b] = boundsOf(body);
    return dist(a, b) || 100;
  }

  /**
   * The cut tool of a cut that removes the outside of its profile: a slab over the same depth as `prism`, wider than the
   * part and the prism on every side, less the prism. The prism is freed.
   */
  private outsideOfPrism(prism: any, frame: Frame, plane: any, distance: number, dir: V3 | undefined, body: any | null): any {
    const [pa, pb] = boundsOf(prism);
    const [ba, bb] = body ? boundsOf(body) : [pa, pb];
    const lo: V3 = [Math.min(pa[0], ba[0]), Math.min(pa[1], ba[1]), Math.min(pa[2], ba[2])];
    const hi: V3 = [Math.max(pb[0], bb[0]), Math.max(pb[1], bb[1]), Math.max(pb[2], bb[2])];
    // A margin keeps the walls of the slab clear of the part.
    const m = 0.1 * dist(lo, hi) + 1;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
      const q = sub([x, y, z], frame.o);
      const a = dot(q, frame.x);
      const b = dot(q, frame.y);
      x0 = Math.min(x0, a);
      x1 = Math.max(x1, a);
      y0 = Math.min(y0, b);
      y1 = Math.max(y1, b);
    }
    const corners: V2[] = [[x0 - m, y0 - m], [x1 + m, y0 - m], [x1 + m, y1 + m], [x0 - m, y1 + m]];
    const drawing = profileDrawing({ type: "poly", pts: corners });
    const face = drawing.sketchOnPlane(plane);
    let slab: any;
    try {
      slab = unify(K.extrude(face, distance, dir));
    } finally {
      freeSketch(null, drawing, face);
    }
    try {
      const { shape, history } = K.boolean(slab, prism, "cut");
      history.dispose();
      if (!R.isShape3D(shape)) throw new Error("The profile does not leave a shape to cut away outside it");
      return shape;
    } finally {
      slab.delete?.();
      prism.delete?.();
    }
  }

  /** The prism of a sketch, with the numbers that name its faces. */
  private buildSketchSolid(f: ExtrudeFeature, sk: SketchFeature, frame: Frame, body: any | null, reach?: number): { shape: any; origin: V3; height: number; dir: V3 } {
    const sign = (f.op === "cut" ? -1 : 1) * (f.flip ? -1 : 1);
    // The line the extrusion runs along: the normal of the profile plane, or a direction of its own, taken on the side
    // the normal points to (Flip direction then picks the side, as for an extrusion along the normal).
    let u: V3 = frame.n;
    if (f.along) {
      const len = Math.hypot(...f.along);
      const a = len > 0 ? scale(f.along, 1 / len) : frame.n;
      if (Math.abs(dot(a, frame.n)) < 1e-6) throw new Error("The direction lies in the plane of the profile. Pick an edge that leaves the plane");
      u = dot(a, frame.n) < 0 ? scale(a, -1) : a;
    }
    let d = f.distance;
    let origin = frame.o;
    // Up to next runs one way only, from the profile plane.
    const symmetric = f.symmetric && !(f.op === "cut" && f.throughAll && f.upToNext) && !reach;
    if (reach) d = reach;
    else if (f.op === "cut" && f.throughAll) {
      const diag = this.bodyDiag(body);
      if (symmetric) {
        d = 2 * diag + 2;
      } else {
        d = diag + 1;
      }
    }
    if (!(d > 0)) throw new Error("Distance must be positive");
    let total = d;
    if (f.distance2 !== undefined && f.symmetric) throw new Error("Symmetric and a second depth exclude each other. Turn one off");
    if (symmetric) origin = add(frame.o, scale(u, (-sign * d) / 2));
    else if (f.distance2 !== undefined) {
      // Two blind depths: d on the side of the extrusion, distance2 on the other side. The prism starts distance2 behind the plane.
      if (f.upToFace || f.throughAll || f.upToNext) throw new Error("A second depth needs a blind first depth. Set End to Distance");
      if (!(f.distance2 > 0)) throw new Error("The second distance must be positive");
      // Up to next the other way: the prism runs past the far side of the part, and is cut back where it meets the part.
      const d2 = this.grows2(f) && body ? this.bodyDiag(body) * 2 + dist(frame.o, scale(add(...boundsOf(body)), 0.5)) + 10 : f.distance2;
      origin = add(frame.o, scale(u, -sign * d2));
      total = d + d2;
    }
    const plane = makePlane({ ...frame, o: origin });
    const thin = f.thin !== undefined ? thinPolys(f, sk) : null;
    const drawing = thin ? null : sketchDrawing(solvedProfiles(sk));
    const sketch = drawing ? drawing.sketchOnPlane(plane) : null;
    let shape: any;
    if (thin && f.taper) throw new Error("A taper does not combine with a thin wall. Turn one off");
    if (thin) shape = fusedPrism(thin, plane, sign * total, f.along ? { extrusionDirection: u } : {});
    else if (f.taper) {
      // A cut of the outside of its profile can be drafted through all: the kept region leans over the length of the cut.
      const through = f.op === "cut" && !!f.outside && !!f.throughAll && !f.upToNext;
      if (f.along || f.symmetric || f.distance2 !== undefined || (f.throughAll && !through) || f.upToNext || f.upToFace || reach) throw new Error("A taper needs a blind End, one direction and the direction of the profile normal");
      if (!(Math.abs(f.taper) < 90)) throw new Error("The taper must be between -90 and 90 degrees");
      const parts: any[] = Array.isArray((sketch as any).sketches) ? (sketch as any).sketches : [sketch];
      const step: V3 = scale(frame.n, sign * total);
      let out: any = null;
      for (const part of parts) {
        const face: any = part.face();
        const piece = K.taper(face, step, (f.taper * Math.PI) / 180);
        out = out ? out.fuse(piece) : piece;
      }
      shape = unify(out);
    } else shape = unify(K.extrude(sketch, sign * total, f.along ? u : undefined));
    if (f.outside && f.op === "cut" && !thin) shape = this.outsideOfPrism(shape, frame, plane, sign * total, f.along ? u : undefined, body);
    freeSketch(plane, drawing, sketch);
    // The height is measured along the normal: the end cap lies that far from the start.
    return { shape, origin, height: sign * total * dot(u, frame.n), dir: scale(u, sign) };
  }

  /**
   * The part of `tool` (a prism running in the direction `dir`, well past a face) between its start and the surface
   * `ext` (a face on that surface, extended), with the hashes of the faces that lie on the surface. The prism is split
   * by the surface and the piece that touches the start is kept: the first stretch, when the surface is crossed twice.
   * Null when the surface does not cut the prism, or cuts only some of its pieces.
   */
  private boundTool(tool: any, ext: any, dir: V3): { shape: any; end: number[] } | null {
    const split = K.split(tool, ext);
    try {
      const topo = topoOf(tool);
      // The start caps: one for each separate piece of the profile.
      const starts = topo.faces.filter((_: any, i: number) => topo.fmeta[i].type === "PLANE" && dot(topo.fmeta[i].n, dir) < -(1 - 1e-9));
      if (!starts.length) return null;
      const onSurface = new Set<number>([...split.history.modified(ext), ...split.history.generated(ext)]);
      const keep: any[] = [];
      for (const cell of R.iterTopo(split.shape.wrapped, "solid")) {
        const solid: any = R.cast(cell);
        const reach = 1e-6 * (1 + this.bodyDiag(tool));
        if (!starts.some((o: any) => (K.distance(solid, o)?.distance ?? Infinity) <= reach)) continue;
        keep.push(solid);
      }
      if (!keep.length) return null;
      const end: number[] = [];
      for (const solid of keep) {
        const mine = topoOf(solid).hashes.filter((h) => onSurface.has(h));
        if (!mine.length) return null; // this piece of the profile never meets the surface
        end.push(...mine);
      }
      return { shape: keep.length === 1 ? keep[0] : R.makeCompound(keep), end };
    } finally {
      split.history.dispose();
    }
  }

  /**
   * A cut tool that runs through all, cut back to the first material the tool meets along `dir`: the pieces of the
   * part inside the tool that begin before the nearest piece ends. Null when no piece lies beyond those, so that the
   * tool through all makes the same cut.
   */
  private firstRun(tool: any, body: any, dir: V3): any | null {
    const a = tool.clone();
    const b = body.clone();
    let inside: any;
    try {
      inside = a.intersect(b);
    } finally {
      for (const s of [a, b]) {
        try {
          s.delete?.();
        } catch {
          /* already freed */
        }
      }
    }
    const pieces: { solid: any; lo: number; hi: number }[] = [];
    for (const cell of R.iterTopo(inside.wrapped, "solid")) {
      const solid: any = R.cast(cell);
      const [p, q] = boundsOf(solid);
      // The reach of the piece along the cut, from the corners of the box around the piece.
      let lo = Infinity;
      let hi = -Infinity;
      for (const x of [p[0], q[0]]) for (const y of [p[1], q[1]]) for (const z of [p[2], q[2]]) {
        const t = dot([x, y, z], dir);
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
      pieces.push({ solid, lo, hi });
    }
    const tol = 1e-6 * this.bodyDiag(body);
    if (pieces.length < 2) {
      inside.delete?.();
      return null;
    }
    // The nearest piece sets the end; pieces that begin before that end belong to the same run of material
    // (the bosses under two circles of one profile, or a wall of uneven thickness).
    const near = pieces.reduce((m, x) => (x.lo < m.lo ? x : m));
    const keep = pieces.filter((x) => x.lo < near.hi - tol);
    if (keep.length === pieces.length) {
      inside.delete?.();
      return null;
    }
    const out = keep.length === 1 ? keep[0].solid.clone() : R.makeCompound(keep.map((x) => x.solid.clone()));
    inside.delete?.();
    return out;
  }

  /**
   * An add up to next: the part of `tool` (a prism running along `dir`, long enough to pass the body) that lies
   * between its start and the first faces of `body` it meets. These are the pieces of the prism outside the body that
   * touch a start cap of the profile. Null when the profile starts inside the body, or when a piece runs on without
   * ever meeting the body.
   */
  /** An add whose second direction runs up to the part. */
  private grows2(f: ExtrudeFeature): boolean {
    return f.op === "add" && f.distance2 !== undefined && !!f.upToNext2 && !f.upToFace && !f.throughAll && !f.upToNext;
  }

  private growTo(tool: any, body: any, dir: V3): any | null {
    const topo = topoOf(tool);
    const starts = topo.faces.filter((_: any, i: number) => topo.fmeta[i].type === "PLANE" && dot(topo.fmeta[i].n, dir) < -(1 - 1e-9));
    if (!starts.length) return null;
    const along = (solid: any): number => {
      const [p, q] = boundsOf(solid);
      let hi = -Infinity;
      for (const x of [p[0], q[0]]) for (const y of [p[1], q[1]]) for (const z of [p[2], q[2]]) hi = Math.max(hi, dot([x, y, z], dir));
      return hi;
    };
    const a = tool.clone();
    const b = body.clone();
    let outside: any;
    try {
      outside = a.cut(b);
    } finally {
      for (const s of [a, b]) {
        try {
          s.delete?.();
        } catch {
          /* already freed */
        }
      }
    }
    const reach = 1e-6 * (1 + this.bodyDiag(tool));
    const toolHi = along(tool);
    const [t0, t1] = boundsOf(tool);
    const span = dist(t0, t1);
    const keep: any[] = [];
    let runs = false;
    for (const cell of R.iterTopo(outside.wrapped, "solid")) {
      const solid: any = R.cast(cell);
      if (!starts.some((o: any) => (K.distance(solid, o)?.distance ?? Infinity) <= reach)) continue;
      // A piece that still reaches the far end of the prism never met the body.
      if (along(solid) > toolHi - 1e-3 * span) runs = true;
      keep.push(solid);
    }
    outside.delete?.();
    if (runs || !keep.length) return null;
    return keep.length === 1 ? keep[0] : R.makeCompound(keep);
  }

  /**
   * The solid of a rib: for each chain of the profile, the region between the chain (extended along its ends) and the
   * part, in the plane of the profile, given a thickness square to the plane. The chain is carried toward the part as
   * a strip that runs well past the part, and the strip is cut by the part: the piece next to the chain that the part
   * closes in on all sides is the rib. A strip whose piece runs out into open space, toward the edge of the strip,
   * does not meet the part on that side.
   */
  private buildRib(f: RibFeature, sk: SketchFeature, frame: Frame, body: any): any {
    const t = f.thickness;
    if (!(t > 0) || !Number.isFinite(t)) throw new Error("The thickness must be positive");
    const chains = chainsOf(solvedProfiles(sk));
    if (chains.some((c) => c.closed)) throw new Error("A rib is made from an open line or chain. Draw the rib as a line, or make the closed shapes of the profile construction shapes");
    if (!chains.length) throw new Error("A rib needs an open line or chain in the profile");
    const [bmin, bmax] = boundsOf(body);
    const diag = dist(bmin, bmax) || 1;
    const reach = 4 * (diag + dist(frame.o, scale(add(bmin, bmax), 0.5))) + 10;
    const local = (q: V3): V2 => [dot(sub(q, frame.o), frame.x), dot(sub(q, frame.o), frame.y)];
    const box = (b: [V3, V3]): [V2, V2] => {
      const lo: V2 = [Infinity, Infinity];
      const hi: V2 = [-Infinity, -Infinity];
      for (const x of [b[0][0], b[1][0]]) for (const y of [b[0][1], b[1][1]]) for (const z of [b[0][2], b[1][2]]) {
        const q = local([x, y, z]);
        for (let k = 0; k < 2; k++) {
          lo[k] = Math.min(lo[k], q[k]);
          hi[k] = Math.max(hi[k], q[k]);
        }
      }
      return [lo, hi];
    };
    const [blo, bhi] = box([bmin, bmax]);
    const margin = 0.05 * diag + 1;
    const side = f.side ?? "mid";
    const origin = side === "mid" ? add(frame.o, scale(frame.n, -t / 2)) : frame.o;
    const plane = makePlane({ ...frame, o: origin });
    const prism = (polys: Profile[]): any => fusedPrism(polys, plane, side === "other" ? -t : t);
    const tol = 1e-6 * (1 + diag);
    const free = (s: any): void => {
      try {
        s.delete?.();
      } catch {
        /* already freed */
      }
    };
    /** The pieces of the rib on one side of a chain, or null when the part does not close the strip in on that side. */
    const grow = (chain: Chain, dir: V2): any[] | null => {
      const tool = prism(sweepPolys(chain, dir, reach, reach));
      const tag = prism(sweepPolys(chain, dir, 1e-3 * (1 + diag), 0));
      const b = body.clone();
      let outside: any;
      try {
        outside = tool.cut(b);
      } finally {
        free(tool);
        free(b);
      }
      const keep: any[] = [];
      let runs = false;
      for (const cell of R.iterTopo(outside.wrapped, "solid")) {
        const solid: any = R.cast(cell);
        if ((K.distance(solid, tag)?.distance ?? Infinity) > tol) continue;
        const [lo, hi] = box(boundsOf(solid));
        if (lo[0] < blo[0] - margin || lo[1] < blo[1] - margin || hi[0] > bhi[0] + margin || hi[1] > bhi[1] + margin) runs = true;
        keep.push(solid);
      }
      free(tag);
      free(outside);
      return runs || !keep.length ? null : keep;
    };
    const out: any[] = [];
    for (const chain of chains) {
      const left = leftOfChord(chain);
      if (!left) throw new Error("The two ends of the chain meet. A rib needs a chain with two ends");
      const sides: V2[] = f.direction === "left" ? [left] : f.direction === "right" ? [[-left[0], -left[1]]] : [left, [-left[0], -left[1]]];
      let best: any[] | null = null;
      let bestVolume = Infinity;
      for (const dir of sides) {
        const got = grow(chain, dir);
        if (!got) continue;
        const v = got.reduce((sum, solid) => sum + R.measureVolume(solid), 0);
        if (v < bestVolume) {
          best = got;
          bestVolume = v;
        }
      }
      if (!best) {
        throw new Error(
          f.direction
            ? "The rib does not meet the part on the side picked. Flip the direction, or extend the line toward the part"
            : "The rib does not meet the part: from neither side of the line does the part close in the region between the line and the part. Draw the line across a corner of the part, or between two faces of the part",
        );
      }
      out.push(...best);
    }
    return out.length === 1 ? out[0] : R.makeCompound(out);
  }

  /** The direction of a revolve's axis and the direction its offset runs in: the sketch axis, turned by `tilt` about the profile normal. */
  private revolveAxis(f: RevolveFeature, frame: Frame): { axis: V3; across: V3 } {
    let axis = f.axis === "x" ? frame.x : frame.y;
    let across = f.axis === "x" ? frame.y : frame.x;
    if (f.tilt) {
      const t = (f.tilt * Math.PI) / 180;
      const turn = (v: V3): V3 => add(scale(v, Math.cos(t)), scale(cross(frame.n, v), Math.sin(t)));
      axis = turn(axis);
      across = turn(across);
    }
    return { axis, across };
  }

  private buildRevolveSolid(f: RevolveFeature, sk: SketchFeature, frame: Frame): any {
    const angle = Math.max(-360, Math.min(360, f.angle));
    if (Math.abs(angle) < 1e-6) throw new Error("Angle must not be zero");
    const drawing = sketchDrawing(solvedProfiles(sk));
    const sketch = drawing.sketchOnPlane(makePlane(frame));
    const { axis, across } = this.revolveAxis(f, frame);
    // The axis moved across itself by the offset, within the plane of the profile.
    const origin: V3 = f.offset ? add(frame.o, scale(across, f.offset)) : frame.o;
    return unify(sketch.revolve(axis, { origin, angle }));
  }

  /** The solid stretched through one closed shape in each of two or more sketches. */
  private buildLoftSolid(f: LoftFeature, sections: { sk: SketchFeature; frame: Frame }[]): any {
    if (sections.length < 2) throw new Error("A loft needs at least two profiles");
    if (new Set(f.sketches).size !== f.sketches.length) throw new Error("A loft cannot use one profile twice");
    const wires: any[] = [];
    try {
      for (const { sk, frame } of sections) {
        const shapes = builtShapes(solvedProfiles(sk)).shapes;
        if (shapes.length !== 1) throw new Error(`${sk.name} must hold exactly one closed shape to be part of a loft (found ${shapes.length})`);
        const drawn: any = sketchDrawing(solvedProfiles(sk)).sketchOnPlane(makePlane(frame));
        const one: any = Array.isArray(drawn?.sketches) ? drawn.sketches[0] : drawn;
        wires.push(one.wire.clone());
      }
      let shape: any;
      try {
        shape = R.loft(wires, { ruled: !!f.ruled });
      } catch {
        throw new Error("The loft could not be built. Put the profiles on different planes, in the order in which the solid passes through the planes");
      }
      let v = 0;
      try {
        v = R.measureVolume(shape);
      } catch {
        v = 0;
      }
      if (!R.isShape3D(shape) || !(Math.abs(v) > 1e-9)) throw new Error("The loft has no volume. Put the profiles on different planes, in the order in which the solid passes through the planes");
      return shape;
    } finally {
      for (const w of wires) w.delete?.();
    }
  }

  /** The path of a sweep drawn in a profile, as a wire in space. */
  private pathWire(path: { sk: SketchFeature; frame: Frame }): any {
    const spine = sweepSpine(solvedProfiles(path.sk));
    if (typeof spine === "string") throw new Error(spine);
    // The path as a wire in space.
    const n = spine.pts.length;
    const edges: any[] = [];
    const count = spine.closed ? n : n - 1;
    for (let k = 0; k < count; k++) {
      const a = spine.pts[k];
      const b = spine.pts[(k + 1) % n];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) continue;
      const A = toWorld(path.frame, a);
      const B = toWorld(path.frame, b);
      const bulge = spine.bulge[k] || 0;
      const cv = spine.curves?.[k];
      if (cv) {
        const bs = splineCurve(a, b, cv);
        edges.push(K.bsplineEdge(bs, bs.poles.map((q) => toWorld(path.frame, q))));
        continue;
      }
      edges.push(bulge ? R.makeThreePointArc(A, toWorld(path.frame, bulgeMid(a, b, bulge)), B) : R.makeLine(A, B));
    }
    if (!edges.length) throw new Error("The path of the sweep has no length");
    return R.assembleWire(edges);
  }

  /** A helix as a wire in space: one smooth curve for each of its sections. */
  private helixWire(g: HelixGeom): any {
    const edges = helixCurves(g).map((c) => K.bsplineEdge({ degree: c.degree, poles: [], knots: c.knots, mults: c.mults }, c.poles));
    return R.assembleWire(edges);
  }

  /**
   * Where a thread runs on its round face, and for a modeled thread the groove to cut. The thread starts at the end of
   * the face that lies farthest along the axis (taken to point the way its largest part does), or at the other end with
   * `fromEnd`, and runs inward. The groove starts one pitch outside the face, so that the cut leaves no stub there.
   */
  private buildThread(f: ThreadFeature, shape: any, index: number, spec: { major: number; minor: number; pitch: number }): { geom: ThreadGeom; shape: any | null } {
    const topo = topoOf(shape);
    const face = topo.faces[index];
    const meta = topo.fmeta[index];
    const ax = meta.axis;
    if (!ax) throw new Error("The face of a thread must be a cylinder. Pick the outside of a shaft or the wall of a bore");
    if (!Number.isFinite(f.length) || f.length < 0) throw new Error("The thread length must be a number, 0 or more");
    const range = K.surfaceRange(face);
    let v0 = 0;
    let v1 = 0;
    let mid: V3 = [0, 0, 0];
    try {
      if (range.type !== "cylinder") throw new Error("The face of a thread must be a cylinder. Pick the outside of a shaft or the wall of a bore");
      v0 = range.v0;
      v1 = range.v1;
      mid = range.value((range.u0 + range.u1) / 2, (v0 + v1) / 2);
    } finally {
      range.dispose();
    }
    const d0 = unit(ax.d);
    const big = [0, 1, 2].reduce((b, i) => (Math.abs(d0[i]) > Math.abs(d0[b]) ? i : b), 0);
    const up: V3 = d0[big] >= 0 ? d0 : scale(d0, -1);
    const at = (v: number): V3 => add(ax.p, scale(d0, v));
    const [lo, hi] = dot(up, d0) > 0 ? [at(v0), at(v1)] : [at(v1), at(v0)];
    const span = norm(sub(hi, lo));
    if (!(span > 1e-6)) throw new Error("The round face of the thread has no length");
    // On a shaft the outward normal of the face points away from the axis, in a bore toward it.
    const radial = sub(mid, add(ax.p, scale(d0, dot(sub(mid, ax.p), d0))));
    const external = dot(unit(vec(face.normalAt(mid))), radial) > 0;
    // An end of the face is closed when the thread cannot start outside it: on a shaft, a face next to the end stands out
    // past the radius of the face (a shoulder); in a bore, none does (the bottom of a blind bore).
    const closedAt = (v: number): boolean => {
      const edgesOf = (fi: number) => topo.emeta.flatMap((e, ei) => (topo.faceOfEdge[ei].includes(fi) ? [e] : []));
      const reach = (e: EdgeMeta) => norm(sub(sub(e.m, ax.p), scale(d0, dot(sub(e.m, ax.p), d0))));
      const tol = 1e-4 * (1 + Math.abs(v1 - v0));
      let stands = false;
      for (const e of edgesOf(index)) {
        if (e.seam || Math.abs(dot(sub(e.m, ax.p), d0) - v) > tol) continue;
        for (const fi of topo.faceOfEdge[topo.emeta.indexOf(e)]) {
          if (fi !== index && edgesOf(fi).some((g) => reach(g) > ax.r + 1e-6 * (1 + ax.r))) stands = true;
        }
      }
      return external ? stands : !stands;
    };
    const closedLo = closedAt(dot(up, d0) > 0 ? v0 : v1);
    const closedHi = closedAt(dot(up, d0) > 0 ? v1 : v0);
    // The thread starts at the free end of the face; with both ends alike, at the end farthest along the axis.
    const startLo = closedHi !== closedLo ? closedHi : false;
    const fromLo = f.fromEnd ? !startLo : startLo;
    const from = fromLo ? lo : hi;
    const into: V3 = fromLo ? up : scale(up, -1);
    const closedStart = fromLo ? closedLo : closedHi;
    const length = f.length > 0 ? Math.min(f.length, span) : span;
    const diameter = 2 * ax.r;
    if (Math.abs(spec.major - diameter) > 0.25 * spec.major) throw new Error(`The thread ${f.thread} is ${Number(spec.major.toFixed(2))} mm across. The face is ${Number(diameter.toFixed(2))} mm across. Pick a thread of the size of the face`);
    const geom: ThreadGeom = { p0: from, p1: add(from, scale(into, length)), r: ax.r, external, span };
    if (!f.modeled) return { geom, shape: null };

    const P = spec.pitch;
    if (!(length >= P)) throw new Error(`The thread is shorter than the pitch of ${Number(P.toFixed(3))} mm. Make the thread longer`);
    const poly = threadGroove(spec.major, spec.minor, P, ax.r, external, Math.max(0.2 * P, 0.05));
    // The helix turns about the axis from a start one pitch outside the face, so that the cut leaves no stub. Where the
    // start end is closed (a shoulder, the bottom of a blind bore) it starts inside the face instead, the whole groove
    // clear of the end, which the groove would notch. The groove ends flush with the length.
    const half = Math.max(...poly.map((q) => Math.abs(q[1]))) + 0.01 * P;
    const lead = closedStart ? -half : P;
    const start = sub(from, scale(into, lead));
    const side = Math.abs(into[0]) < 0.9 ? ([1, 0, 0] as V3) : ([0, 1, 0] as V3);
    const u = unit(cross(into, side));
    const rise = length + lead - half;
    if (!(rise > 0.05 * P)) throw new Error(`The thread is too short to start clear of the shoulder. Make the thread longer than ${Number((2 * half).toFixed(3))} mm`);
    const g: HelixGeom = { c: start, a: into, u, w: cross(into, u), r0: (spec.major + spec.minor) / 4, sgn: f.leftHand ? -1 : 1, k: 0, sections: [{ pitch: P, turns: rise / P }] };
    const wire: any = this.helixWire(g);
    const frame: Frame = { o: start, x: u, y: into, n: cross(u, into) };
    let out: any = null;
    try {
      const drawn: any = sketchDrawing([{ type: "poly", pts: poly }]).sketchOnPlane(makePlane(frame));
      const sec: any = drawn.face();
      try {
        out = K.pipeShell(wire, sec, into, false);
      } finally {
        sec.delete?.();
      }
      if (!R.isShape3D(out)) throw new Error("The groove of the thread did not make a solid");
    } catch (err) {
      throw err instanceof Error && !/WebAssembly|BindingError|Geometry kernel error/.test(String(err)) ? err : new Error("The groove of the thread could not be built. Try a longer thread, or a cosmetic thread");
    } finally {
      wire.delete?.();
    }
    return { geom, shape: unify(out) };
  }

  /**
   * A face square to the start of a helix of several pitches, swept along it one section at a time. The kernel's sweep
   * along the whole chain keeps the face square to the first pitch past a change of pitch, which thins the wire by half
   * a percent. Each section here takes the face where the sweep would have it: turned about the radius at the start
   * of the helix to stand square to the section, then carried along the helix to where the section begins. Where the
   * pitch changes, the wire turns about a diameter of the face and leaves a wedge open on one side, which a prism of
   * half the profile fills, as the stored wire of a spring with closed ends is filled. The first face stays in the plane
   * of the profile, as drawn, so the wedge between that plane and the face square to the helix is added on one side
   * and cut away on the other.
   */
  private sweepSections(g: HelixGeom, flat: any, profiles: Profile[], frame: Frame): any {
    const normal = frame.n;
    const start0 = add(g.c, scale(g.u, g.r0));
    const deg = (x: number): number => (x * 180) / Math.PI;
    // The angle about the radius at the start (right-handed) that turns the plane of the profile square to a helix.
    const squareTo = (T: V3): number => Math.atan2(dot(cross(normal, T), g.u), dot(normal, T));
    const base = squareTo(helixStartTangent(g));
    const bounds = flat.boundingBox.bounds as V3[];
    const size = norm(sub(bounds[1], bounds[0]));
    // The profile as large as `grow` times: a wedge is made a half percent small where it is filled in and a half percent
    // large where it is cut away, since the kernel's booleans fail where the wall of the wedge lies on the wall of the wire.
    let grow = 1;
    const sized = (p: Profile): Profile => {
      if (p.type === "circle") return { ...p, r: p.r * grow };
      if (p.type !== "poly") return p;
      const mx = p.pts.reduce((t, q) => t + q[0], 0) / p.pts.length, my = p.pts.reduce((t, q) => t + q[1], 0) / p.pts.length;
      return { ...p, pts: p.pts.map((q) => [mx + (q[0] - mx) * grow, my + (q[1] - my) * grow] as V2) };
    };
    // The half of the profile that lies on one side of the radius at the start (`side` +1 toward `normal x radius`), run
    // along `dir` as a prism a little past the wedge that a turn of `angle` opens, at `scaled` times the profile. Only a
    // half is used, as the wedge lies on one side of the radius that the face turns about.
    const wedge = (side: number, dir: V3, angle: number, scaled: number): any => {
      const h = cross(normal, g.u);
      const at2 = (q: V3): [number, number] => [dot(sub(q, frame.o), frame.x), dot(sub(q, frame.o), frame.y)];
      // A wedge that is cut away reaches a little past the radius, so that no edge of the cut lies on the crease of the face.
      const lap = scaled > 1 ? 0.01 * size : 0;
      const q0 = at2(start0);
      const d2: [number, number] = [dot(g.u, frame.x), dot(g.u, frame.y)];
      const h2: [number, number] = [dot(h, frame.x), dot(h, frame.y)];
      const p0: [number, number] = [q0[0] - side * lap * h2[0], q0[1] - side * lap * h2[1]];
      const L = 1000;
      const corner = (a: number, b: number): [number, number] => [p0[0] + a * L * d2[0] - b * side * L * h2[0], p0[1] + a * L * d2[1] - b * side * L * h2[1]];
      const gone = sketchDrawing([{ type: "poly", pts: [corner(-1, 0), corner(1, 0), corner(1, 1), corner(-1, 1)] }]);
      grow = scaled;
      const half = sketchDrawing(profiles.map(sized)).cut(gone).sketchOnPlane(makePlane(frame));
      return half.extrude(1.1 * size * Math.abs(Math.tan(angle)) + 1e-4, { extrusionDirection: dir });
    };
    let out: any = null;
    let z0 = 0;
    let ang = 0;
    let before = base;
    for (const sec of g.sections) {
      const square = squareTo(helixStartTangent({ ...g, sections: [sec] }));
      const spun = (((g.sgn * ang) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      // A shape made on the first section, carried along the helix to this one.
      const carry = (shape: any): any => {
        const turned = spun > 1e-9 && 2 * Math.PI - spun > 1e-9 ? shape.rotate(deg(spun), g.c, g.a) : shape;
        return z0 !== 0 ? turned.translate(...scale(g.a, z0)) : turned;
      };
      const face = carry(Math.abs(square - base) > 1e-9 ? flat.clone().rotate(deg(square - base), start0, g.u) : flat.clone());
      const u = add(scale(g.u, Math.cos(g.sgn * ang)), scale(g.w, Math.sin(g.sgn * ang)));
      const part: HelixGeom = { ...g, c: add(g.c, scale(g.a, z0)), u, w: cross(g.a, u), sections: [sec] };
      const wire: any = this.helixWire(part);
      let piece: any;
      try {
        piece = K.pipeShell(wire, face, g.a, true);
      } finally {
        if (!K.native) wire.delete?.();
      }
      // The first section starts in the plane of the profile, as drawn: the wedge between that plane and the face square
      // to the helix is added on one side and cut away on the other.
      if (!out && Math.abs(base) > 1e-9) {
        const T0 = helixStartTangent(g);
        piece = piece.fuse(wedge(Math.sign(base), T0, base, 0.995));
        piece = piece.cut(wedge(-Math.sign(base), scale(T0, -1), base, 1.005));
      }
      const fill = out && Math.abs(before - square) > 1e-9 ? carry(wedge(-Math.sign(before - square), scale(normal, -1), before - square, 0.995).rotate(deg(square), start0, g.u)) : null;
      out = out ? out.fuse(piece) : piece;
      if (fill) out = out.fuse(fill);
      before = square;
      z0 += sec.pitch * sec.turns;
      ang += sec.turns * 2 * Math.PI;
    }
    return out;
  }

  /**
   * True if a face swept along a helix of one pitch reaches farther along the axis than one pitch, so that the sweep
   * runs into itself from one turn to the next (a thread whose flanks are wider than its pitch). The kernel's booleans
   * with such a solid fail or return nothing.
   */
  private overlaps(g: HelixGeom, flat: any): boolean {
    if (g.sections.length !== 1) return false;
    const [lo, hi] = flat.boundingBox.bounds as V3[];
    const along = [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => dot([[lo, hi][i][0], [lo, hi][j][1], [lo, hi][k][2]], g.a))));
    return Math.max(...along) - Math.min(...along) > g.sections[0].pitch * (1 + 1e-6) && g.sections[0].turns > 1;
  }

  /**
   * A face swept along a helix of one pitch, made a turn at a time and joined, for a face that reaches past the pitch
   * (see overlaps): each turn runs clear of the next, and the join removes the overlap. A turn starts one pitch farther
   * along the axis (and `k` times that far from it), where the face is moved to.
   */
  private sweepTurns(g: HelixGeom, flat: any): any {
    const sec = g.sections[0];
    const parts: any[] = [];
    for (let i = 0; i < sec.turns - 1e-9; i++) {
      const turns = Math.min(1, sec.turns - i);
      const z0 = i * sec.pitch;
      const part: HelixGeom = { ...g, c: add(g.c, scale(g.a, z0)), r0: g.r0 + g.k * z0, sections: [{ pitch: sec.pitch, turns }] };
      const face = flat.clone().translate(...add(scale(g.a, z0), scale(g.u, g.k * z0)));
      const wire: any = this.helixWire(part);
      try {
        parts.push(K.pipeShell(wire, face, g.a, false));
      } finally {
        if (!K.native) wire.delete?.();
        face.delete?.();
      }
    }
    this.turnParts = parts;
    return R.makeCompound(parts);
  }

  /** The turns of the last sweep that overlaps itself (see sweepTurns), cut or joined one at a time. */
  private turnParts: any[] | null = null;

  /** The solid swept by the closed shapes of one sketch along the path drawn in another, or along a helix. */
  private buildSweepSolid(f: SweepFeature, section: { sk: SketchFeature; frame: Frame }, path: { sk: SketchFeature; frame: Frame } | HelixGeom): any {
    if (f.sketch === f.path) throw new Error("The cross-section and the path of a sweep must be two different profiles");
    const helix = "sk" in path ? null : path;
    const wire: any = helix ? this.helixWire(helix) : this.pathWire(path as { sk: SketchFeature; frame: Frame });
    // The cross-section as flat faces (a shape drawn inside another is a hole in that face).
    const drawn: any = sketchDrawing(solvedProfiles(section.sk)).sketchOnPlane(makePlane(section.frame));
    const sketches: any[] = Array.isArray(drawn?.sketches) ? drawn.sketches : [drawn];
    let out: any = null;
    try {
      for (const sk of sketches) {
        const face: any = sk.face();
        try {
          let flat: any = face;
          if (helix && f.square) {
            // Turn the face about its middle until it is square to the helix, so that the Frenet frame keeps it square.
            const T = helixStartTangent(helix);
            const ax = cross(section.frame.n, T);
            const sin = norm(ax);
            const angle = (Math.atan2(sin, dot(section.frame.n, T)) * 180) / Math.PI;
            if (sin > 1e-9 && Math.abs(angle) > 1e-9) flat = face.rotate(angle, vec(face.center), scale(ax, 1 / sin));
          }
          const piece: any = helix ? (f.square && !helix.k && helix.sections.length > 1 ? this.sweepSections(helix, flat, solvedProfiles(section.sk), section.frame) : this.overlaps(helix, flat) && !f.square ? this.sweepTurns(helix, flat) : K.pipeShell(wire, flat, helix.a, !!f.square)) : K.pipe(wire, face);
          if (!R.isShape3D(piece)) throw new Error("The sweep did not make a solid");
          if (!out) out = piece;
          else {
            const joined = out.fuse(piece);
            out = joined;
          }
        } finally {
          face.delete?.();
        }
      }
    } catch (err) {
      throw err instanceof Error && !/WebAssembly|BindingError|Geometry kernel error/.test(String(err)) ? err : new Error("The sweep could not be built. Draw the cross-section where the path starts, on a plane that the path leaves squarely. Keep bends in the path wider than the cross-section");
    } finally {
      wire.delete?.();
    }
    if (!out) throw new Error("The cross-section profile of the sweep has no closed shape");
    let v = 0;
    try {
      v = R.measureVolume(out);
    } catch {
      v = 0;
    }
    if (!(Math.abs(v) > 1e-9)) throw new Error("The sweep has no volume. Draw the cross-section on a plane that the path leaves squarely. A cross-section in the plane of the path sweeps no volume");
    return unify(out);
  }

  /**
   * A sheet metal feature: a bent sheet from an open chain of lines, or a flat plate from a closed shape. The faces are
   * named as for an extrusion of the cross-section (or of the plate outline).
   */
  private buildSheet(f: SheetFeature, sk: SketchFeature, frame: Frame): { shape: any; height: number; profiles: Profile[]; info: SheetInfo; model: SheetModel } {
    if (!(f.thickness > 0)) throw new Error("Thickness must be positive");
    const profiles = solvedProfiles(sk);
    const spine = sweepSpine(profiles);
    const s = f.flip ? -1 : 1;
    if (typeof spine !== "string" && !spine.closed) {
      if (spine.curves || spine.bulge.some((b) => Math.abs(b) > 1e-12)) throw new Error("Draw the profile of a sheet with lines only. Each corner becomes a bend");
      if (!(f.width > 0)) throw new Error("Width must be positive");
      const sec = sheetSection(spine.pts, f.thickness, f.radius, f.kFactor, !!f.flip);
      if (typeof sec === "string") throw new Error(sec);
      const outline = sec.outline as Profile;
      const shape = unify(sketchDrawing([outline]).sketchOnPlane(makePlane(frame)).extrude(f.width));
      const set = { t: f.thickness, r: f.radius, k: f.kFactor, relief: f.relief ?? DEFAULT_RELIEF(f.thickness) };
      return { shape, height: f.width, profiles: [outline], info: { frame, s, t: f.thickness, r: f.radius, section: sec }, model: modelFromSection(sec, frame, s, f.width, f.id, set) };
    }
    const shape = unify(sketchDrawing(profiles).sketchOnPlane(makePlane(frame)).extrude(s * f.thickness));
    const set = { t: f.thickness, r: f.radius, k: f.kFactor, relief: f.relief ?? DEFAULT_RELIEF(f.thickness) };
    return { shape, height: s * f.thickness, profiles, info: { frame, s, t: f.thickness, r: f.radius, section: null }, model: modelFromPlate(profiles, frame, s, f.id, set) };
  }

  /** The drill tool for every position of a hole feature, as one solid, and the frame the holes sit in. */
  private buildHoleTool(f: HoleFeature, body: any, names: Names): { shape: any; frame: Frame; pts: V2[] } {
    let sig: FaceSig = f.face;
    if (!f.fromPlane) {
      const hit = locateFace(body, f.face, names).found;
      if (!hit) throw refError("The face for the holes", locateFace(body, f.face, names), "Pick the face again.");
      sig = { c: hit.meta.c, n: hit.meta.n, x: f.face.x };
    }
    const frame = frameOf({ kind: "face", sig });
    const through = this.bodyDiag(body) + 1;
    const pts = holeToolProfile(f, through);
    const caps = f.teardrop && !isSlot(f) ? teardropCaps(f, through) : [];
    const section = slotSection(f, through);
    // The peak of a teardrop points up the print, square to the center line of the holes.
    let up: V3 | null = null;
    if (f.teardrop) {
      const across = sub(f.teardrop, scale(frame.n, dot(f.teardrop, frame.n)));
      if (norm(across) > 0.1) up = unit(across);
    }
    let tool: any = null;
    const join = (one: any): void => {
      if (!tool) tool = one;
      else {
        const next = tool.fuse(one);
        tool.delete();
        one.delete();
        tool = next;
      }
    };
    // A slot lies along this direction of the face; its positions are the middles.
    const along = f.slotAngle ?? 0;
    const dir = add(scale(frame.x, Math.cos((along * Math.PI) / 180)), scale(frame.y, Math.sin((along * Math.PI) / 180)));
    for (const [u, v] of f.positions) {
      const middle = add(frame.o, add(scale(frame.x, u), scale(frame.y, v)));
      const half = section ? (f.slotLength ?? 0) / 2 : 0;
      for (const sign of section ? [-1, 1] : [0]) {
        const center = add(middle, scale(dir, sign * half));
        // Local plane: x along the face x axis, y along the outward normal, so (radius, height) maps straight in.
        const plane = new R.Plane(center, frame.x, scale(frame.y, -1));
        let pen: any = R.draw(pts[0]);
        for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
        join(pen.close().sketchOnPlane(plane).revolve(frame.n, { origin: center, angle: 360 }));
      }
      if (section) {
        // The straight part: the cross-section drawn square to the slot, with x across it and y along the outward normal.
        const start = add(middle, scale(dir, -half));
        const plane = new R.Plane(start, cross(frame.n, dir), dir);
        let pen: any = R.draw(section[0]);
        for (let i = 1; i < section.length; i++) pen = pen.lineTo(section[i]);
        join(pen.close().sketchOnPlane(plane).extrude(2 * half));
      }
      const center = middle;
      if (!up) continue;
      // Each cap is a prism on the center line: drawn square to the line, with x across the hole and y up the print,
      // at the outer end of the bore, and pushed into the part.
      for (const cap of caps) {
        const capPlane = new R.Plane(add(center, scale(frame.n, cap.top)), cross(up, frame.n), frame.n);
        let p: any = R.draw(cap.outline[0]);
        for (let i = 1; i < cap.outline.length; i++) p = p.lineTo(cap.outline[i]);
        join(p.close().sketchOnPlane(capPlane).extrude(-(cap.top - cap.bottom)));
      }
    }
    return { shape: unify(tool), frame, pts };
  }

  /** Name the faces of a tool made by an extrude, revolve or hole. */
  private nameTool(shape: any, name: (faces: any[], hashes: number[], info: FaceMeta[], scale: number) => Names): Names {
    const topo = topoOf(shape);
    const info = faceMetaOf(topo.faces, false);
    const names = name(topo.faces, topo.hashes, info, this.bodyDiag(shape));
    uniqueNames(names, topo.hashes, (i) => topo.centerOf(i));
    return names;
  }

  private buildOne(f: Feature, features: Feature[], index: number, prev: CacheEntry | null): CacheEntry {
    let bodies: Body[] = prev?.bodies ?? [];
    // The body the feature works on: `body`, `names`, `named` and `take` refer to it. The first body unless the
    // feature picks faces or edges of another.
    let slot = 0;
    let body: any | null = bodies[0]?.shape ?? null;
    let names: Names = bodies[0]?.names ?? new Map();
    const entry: CacheEntry = { key: "", body, names, bodies };
    const named = (): Named | null => (body ? { shape: body, names } : null);
    // Solids made by this feature: one that a later step of the same feature replaces is freed at once.
    const before = new Set(bodies.map((b) => b.shape));
    const made = new Set<any>();
    let whole: Named | null = null;
    const setBodies = (list: Body[]): void => {
      const kept = new Set(list.map((b) => b.shape));
      for (const b of bodies)
        if (made.has(b.shape) && !kept.has(b.shape)) {
          made.delete(b.shape);
          b.shape.delete?.();
        }
      for (const b of list) if (!before.has(b.shape)) made.add(b.shape);
      bodies = list;
      entry.bodies = list;
      entry.body = list[0]?.shape ?? null;
      entry.names = list[0]?.names ?? new Map();
      if (slot >= list.length) slot = 0;
      body = list[slot]?.shape ?? null;
      names = list[slot]?.names ?? new Map();
      whole = null;
    };
    const take = (n: Named): void => {
      const list = bodies.slice();
      if (list[slot]) list[slot] = { ...list[slot], shape: n.shape, names: n.names };
      else list.push({ id: f.id, shape: n.shape, names: n.names });
      setBodies(list);
    };
    const focus = (k: number): void => {
      slot = k;
      body = bodies[k]?.shape ?? null;
      names = bodies[k]?.names ?? new Map();
    };
    const temp = <T>(shape: T): T => {
      this.temps.push(shape);
      return shape;
    };
    /** All of the bodies side by side, for finding faces and edges on any of them. */
    const all = (): Named | null => {
      if (bodies.length <= 1) return bodies.length ? { shape: bodies[0].shape, names: bodies[0].names } : null;
      if (!whole) {
        whole = compoundOf(bodies);
        temp(whole.shape);
      }
      return whole;
    };
    /** The bodies a feature works on, as one solid: where a tool through all or up to next meets material. */
    const material = (scope?: string[]): any | null => {
      const list = scope ? bodies.filter((b) => scope.includes(b.id)) : bodies;
      if (!list.length) return null;
      if (list.length === 1) return list[0].shape;
      return temp(unionOf(list));
    };
    // A reference is found among the faces or edges of all the bodies at once, as on a part of one body (the match
    // is the best of the whole part, and a match on two bodies alike is ambiguous); then the body that holds the face
    // or the edge found is the body the feature works on.
    const holder = (hash: number, kind: "faces" | "edges"): number =>
      bodies.findIndex((b) => (kind === "faces" ? topoOf(b.shape).hashes : topoOf(b.shape).edges.map((e: any) => e.hashCode as number)).includes(hash));
    /** A face of the part, and the body that holds it (-1 when the face is not found). */
    const faceOn = (sig: FaceSig, plane = false): { k: number; hit: ReturnType<typeof locateFace> } => {
      const part = all();
      if (!part) return { k: -1, hit: { index: -1, how: "missing" } };
      const hit = locateFace(part.shape, sig, part.names, plane);
      if (!hit.found) return { k: -1, hit };
      return { k: bodies.length > 1 ? holder(topoOf(part.shape).hashes[hit.index], "faces") : 0, hit };
    };
    /** The body that holds an edge of the part (-1 when the edge is not found). */
    const edgeOn = (ref: EdgeSig): number => {
      const part = all();
      if (!part) return -1;
      const { topo, edges } = namedTopo(part.shape, part.names);
      const [bmin, bmax] = boundsOf(part.shape);
      const [hit] = resolveEdgeRefs(edges, [ref], dist(bmin, bmax) || 1);
      if (hit.index < 0) return -1;
      logEdgeName(ref, edges[hit.index]);
      return holder(topo.edges[hit.index].hashCode, "edges");
    };
    /** The references sorted by the body that holds each. One found on no body goes with the first, which reports it. */
    const byBody = <R>(refs: R[], which: (r: R) => number): Map<number, R[]> => {
      const out = new Map<number, R[]>();
      if (bodies.length <= 1) {
        out.set(0, refs);
        return out;
      }
      for (const r of refs) {
        const k = Math.max(0, which(r));
        out.set(k, [...(out.get(k) ?? []), r]);
      }
      return out;
    };
    const exists = (ids: string[] | undefined, what: string): void => {
      for (const id of ids ?? []) if (!bodies.some((b) => b.id === id)) throw new Error(`${what} works on a body that is no longer there. Pick the bodies again`);
    };
    /**
     * A tool applied to the bodies. A cut takes material from each body of its scope (every body without one); a body
     * cut away whole is gone. An add starts the first body, or a body of its own with `newBody`, or joins the bodies of
     * its scope, or else every body it touches (and starts a body of its own when it touches none); joined bodies
     * become one, in the place and with the name of the first.
     */
    const applyTool = (tool: Named, op: "add" | "cut", scope: BodyScope, what: string, check = true): void => {
      exists(scope.bodies, what);
      const tol = 1e-6 * (1 + this.bodyDiag(tool.shape));
      if (op === "cut") {
        if (!bodies.length) throw new Error("There is no solid to cut");
        if (bodies.length === 1 && !scope.bodies) {
          focus(0);
          take(boolean(named()!, tool, "cut"));
          if (check) checkSolid(body, what);
          return;
        }
        const out: Body[] = [];
        for (const b of bodies) {
          if ((scope.bodies && !scope.bodies.includes(b.id)) || !boxesMeet(b.shape, tool.shape, tol)) {
            out.push(b);
            continue;
          }
          const r = boolean(b, tool, "cut");
          let v = 0;
          try {
            v = R.measureVolume(r.shape);
          } catch {
            throw new Error(`${what} produced an invalid solid`);
          }
          if (v > 1e-9) out.push({ ...b, shape: r.shape, names: r.names });
          else r.shape.delete?.();
        }
        if (!out.length) throw new Error(`${what} left no material`);
        setBodies(out);
        return;
      }
      // An add of several separate solids (a revolve of profiles apart) makes a body of each solid that touches no body.
      const parts = solidsOf(tool.shape);
      if (parts.length < 2) parts.forEach((x) => x.delete?.());
      if (parts.length > 1) {
        try {
          for (const part of parts) {
            const own = new Set(topoOf(part).hashes);
            const names: Names = new Map([...tool.names].filter(([h]) => own.has(h)));
            applyTool({ shape: part, names }, "add", scope, what, check);
          }
        } finally {
          // Each part is joined or copied into a body, so none is kept.
          parts.forEach((x) => x.delete?.());
        }
        return;
      }
      if (!bodies.length) {
        focus(0);
        take(applyOp(null, tool, "add"));
        if (check) checkSolid(body, what);
        return;
      }
      if (bodies.length === 1 && !scope.newBody && !scope.bodies) {
        // With one body the fuse that joins the tool also tells whether the tool touches the body: joined, the two
        // make fewer separate solids than they had apart.
        focus(0);
        const r = boolean(named()!, tool, "add");
        if (solidCount(r.shape) < solidCount(body) + solidCount(tool.shape)) {
          take(r);
          if (check) checkSolid(body, what);
          return;
        }
        r.shape.delete?.();
      }
      // (With one body and no scope, the fuse above has shown that the tool does not touch the body.)
      const join = scope.newBody || (bodies.length === 1 && !scope.bodies) ? [] : bodies.flatMap((b, k) => ((scope.bodies ? scope.bodies.includes(b.id) : meets(b.shape, tool.shape, tol)) ? [k] : []));
      if (!join.length) {
        const shape = tool.shape.clone();
        let id = f.id;
        for (let n = 2; bodies.some((b) => b.id === id); n++) id = `${f.id}:${n}`;
        const fresh: Body = { id, shape, names: namesFromIndex(shape, namesByIndex(tool.shape, tool.names)) };
        if (check) checkSolid(shape, what);
        setBodies([...bodies, fresh]);
        focus(bodies.length - 1);
        return;
      }
      let acc: Named = boolean(bodies[join[0]], tool, "add");
      for (const k of join.slice(1)) {
        const next = boolean(acc, bodies[k], "add");
        acc.shape.delete?.();
        acc = next;
      }
      if (check) checkSolid(acc.shape, what);
      setBodies(bodies.flatMap((b, k) => (k === join[0] ? [{ ...b, shape: acc.shape, names: acc.names }] : join.includes(k) ? [] : [b])));
      focus(join[0]);
    };
    /** The scope of the bodies of a feature that adds or cuts (none for other kinds). */
    const scopeOf = (g: Feature): BodyScope => {
      const s = g as BodyScope;
      return { newBody: s.newBody, bodies: s.bodies };
    };
    // A reference plane or axis made by an earlier feature, moved with the part by each Orient since.
    const datum = (id: string, kind: "plane" | "axis"): { frame?: Frame; axis?: Line } => {
      const j = features.findIndex((g) => g.id === id);
      const what = kind === "plane" ? "The reference plane" : "The reference axis";
      if (j < 0 || j >= index || features[j].type !== kind) throw new Error(`${what} is missing`);
      const e = this.cache[j];
      if (features[j].suppressed) throw new Error(`${what} is suppressed`);
      if (!e || e.error || !(kind === "plane" ? e.frame : e.axis)) throw new Error(`${what} has an error`);
      const moves: Place[] = [];
      for (let k = j + 1; k < index; k++) if (this.cache[k]?.place && !features[k].suppressed && !this.cache[k].error) moves.push(this.cache[k].place!);
      if (!moves.length) return e;
      return {
        frame: e.frame && placeFrame(e.frame, moves),
        axis: e.axis && { p: placePoint(e.axis.p, moves), d: placeDir(e.axis.d, moves) },
      };
    };
    const planeFrame = (ref: PlaneRef, what: string): Frame => {
      if (ref.kind === "base") return frameOf(ref);
      if (ref.kind === "datum") return datum(ref.id, "plane").frame!;
      if (!body) throw new Error(`${what} no longer exists. Pick the face again.`);
      // Only the plane of the face matters here, so faces that share the plane are not told apart.
      const { hit } = faceOn(ref.sig, true);
      if (!hit.found) throw refError(what, hit, "Pick the face again.");
      return frameOf({ kind: "face", sig: { c: hit.found.meta.c, n: hit.found.meta.n, x: ref.sig.x } });
    };
    const axisLine = (ref: AxisRef, what: string): Line => {
      if (ref.kind === "base") return { p: [0, 0, 0], d: ref.name === "x" ? [1, 0, 0] : ref.name === "y" ? [0, 1, 0] : [0, 0, 1] };
      if (ref.kind === "datum") return datum(ref.id, "axis").axis!;
      if (!body) throw new Error(`${what} no longer exists. Pick the edge again.`);
      const part = all()!;
      const { edges } = namedTopo(part.shape, part.names);
      const [bmin, bmax] = boundsOf(part.shape);
      const [hit] = resolveEdgeRefs(edges, [ref.sig], dist(bmin, bmax) || 1);
      if (hit.index < 0) throw refError(what, hit, "Pick the edge again.");
      logEdgeName(ref.sig, edges[hit.index]);
      const line = edgeLine(edges[hit.index]);
      if (!line) throw new Error(`${what} is not straight or round. Pick another edge.`);
      return line;
    };
    const sheetPrev = (what: string): SheetModel => {
      if (!prev?.model) throw new Error(`${what} needs a base flange before it. Add a Sheet first`);
      if (prev.stale) throw new Error(`${what} follows a feature that changed the solid after the sheet metal features. Move it up above that feature`);
      return prev.model;
    };
    const findSketch = (id: string): { sk: SketchFeature; frame: Frame } => {
      const j = features.findIndex((g) => g.id === id);
      if (j < 0 || j >= index) throw new Error("The profile for this feature is missing");
      const stored = features[j] as SketchFeature;
      const frame = this.cache[j]?.frame;
      if (!frame) throw new Error(this.cache[j]?.error ?? "The profile plane could not be found");
      // With projected edges, the shapes are the stored ones with the edges redrawn from the body.
      const fresh = this.cache[j]?.profiles;
      const sk = fresh ? { ...stored, profiles: fresh } : stored;
      return { sk, frame };
    };

    try {
      switch (f.type) {
        case "import": {
          const got = this.imports.get(hashText(f.data));
          if (!got) throw new Error("The imported file has not been read yet");
          if (got.error || !got.shape) throw new Error(got.error ?? "The imported file could not be read");
          // Faces of an imported solid carry no names; references to them use the geometric signature.
          const tool: Named = { shape: got.shape.clone(), names: new Map() };
          entry.tool = { ...tool, op: "add" };
          applyTool(tool, "add", f, "The import", !got.surface);
          break;
        }
        case "sketch": {
          if (f.plane.kind === "base") {
            entry.frame = frameOf(f.plane);
          } else if (f.plane.kind === "datum") {
            entry.frame = datum(f.plane.id, "plane").frame;
          } else {
            if (!body) throw new Error("The profile face no longer exists. Pick the face again.");
            const { hit } = faceOn(f.plane.sig);
            if (!hit.found) throw refError("The profile face", hit, "Pick the face again.");
            entry.frame = frameOf({ kind: "face", sig: { c: hit.found.meta.c, n: hit.found.meta.n, x: f.plane.sig.x } });
          }
          // Projected edges: find each edge on the body as built so far and redraw its guide shape.
          if (f.profiles.some((p) => p.external)) {
            if (!body) throw new Error("A projected edge no longer exists, because the profile now comes before any body. Edit the profile and delete the projected edges");
            const part = all()!;
            const { edges } = namedTopo(part.shape, part.names);
            const [bmin, bmax] = boundsOf(part.shape);
            const which = f.profiles.map((p, k) => (p.external ? k : -1)).filter((k) => k >= 0);
            const hits = resolveEdgeRefs(edges, which.map((k) => f.profiles[k].external!), dist(bmin, bmax) || 1);
            const next = f.profiles.slice();
            const changed: Record<number, Profile> = {};
            hits.forEach((h, n) => {
              const k = which[n];
              if (h.index < 0) throw refError(which.length > 1 ? "One of the projected edges" : "The projected edge", h, "Edit the profile, delete that edge and project the edge again.");
              const e = edges[h.index];
              logEdgeName(f.profiles[k].external!, e);
              const shape = projectEdge(e, entry.frame!);
              if (!shape) throw new Error("A projected edge is no longer a line, an arc, a circle or a spline");
              const old = f.profiles[k];
              const fresh = { ...shape, external: { m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name ?? old.external!.name } } as Profile;
              next[k] = fresh;
              if (JSON.stringify(fresh) !== JSON.stringify(old)) changed[k] = fresh;
            });
            entry.profiles = next;
            if (Object.keys(changed).length) externalLog[f.id] = changed;
          }
          break;
        }
        case "extrude": {
          const { sk, frame } = findSketch(f.sketch);
          let reach = 0;
          let target: any = null;
          if (f.upToFace) {
            if (!body) throw new Error("There is no face to end on");
            if (!f.upTo) throw new Error("Pick the face the extrusion ends on");
            const { hit } = faceOn(f.upTo);
            if (!hit.found) throw refError("The face the extrusion ends on", hit, "Pick the face again.");
            target = hit.found.face;
            const [bmin, bmax] = boundsOf(all()!.shape);
            reach = 4 * (dist(bmin, bmax) + dist(frame.o, hit.found.meta.c)) + 10;
          }
          if (f.op === "add" && f.upToNext && !f.upToFace && body) {
            const [bmin, bmax] = boundsOf(all()!.shape);
            reach = 4 * (dist(bmin, bmax) + dist(frame.o, scale(add(bmin, bmax), 0.5))) + 10;
          }
          const made = this.buildSketchSolid(f, sk, frame, all()?.shape ?? null, reach);
          // The faces of a thin wall lie along the edges of the polygons of the wall.
          const profiles = f.thin !== undefined ? thinPolys(f, sk) : solvedProfiles(sk);
          const nameIt = (shape: any): Names =>
            this.nameTool(shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, f.id, frame, made.origin, made.height, profiles, size));
          let endNames: Names | null = null;
          if (target) {
            let ext = extendedFace(target, reach);
            const dir = made.dir;
            let bounded = this.boundTool(made.shape, ext, dir);
            if (!bounded) {
              ext.delete?.();
              throw new Error("The profile does not reach the face. Pick a face in the direction of the extrusion, or flip the direction");
            }
            if (f.offset) {
              // The side of the surface that holds the profile: at the point where the extrusion first meets the surface
              // (the point of the plain end nearest the profile), the normal of the surface points either back toward
              // the profile or on along the extrusion. A positive offset moves the end toward the profile. On the
              // WebAssembly kernel R.makeCompound frees the input shapes; the compounds hold copies.
              const topo = topoOf(made.shape);
              const caps = R.makeCompound(topo.faces.filter((_: any, i: number) => topo.fmeta[i].type === "PLANE" && dot(topo.fmeta[i].n, dir) < -(1 - 1e-9)).map((x: any) => x.clone()));
              const plain = topoOf(bounded.shape);
              const ends = R.makeCompound(plain.faces.filter((_: any, i: number) => bounded!.end.includes(plain.hashes[i])).map((x: any) => x.clone()));
              const meet = K.distance(caps, ends);
              ends.delete?.();
              const n = meet ? vec(ext.normalAt(meet.b)) : null;
              const moved = n ? K.offsetFace(ext, dot(n, dir) < 0 ? f.offset : -f.offset) : null;
              ext.delete?.();
              bounded.shape.delete?.();
              // When the moved surface touches or crosses the profile (a profile on a plane that touches a round face),
              // no end lies short of the face: the extrusion would run on to the far side of that surface.
              const crossed = moved && f.offset > 0 && (K.distance(caps, moved)?.distance ?? 0) <= 1e-7 * (1 + this.bodyDiag(made.shape));
              caps.delete?.();
              if (!moved) throw new Error("The face could not be offset by this distance. Try a smaller offset");
              ext = moved;
              if (crossed) {
                ext.delete?.();
                throw new Error("The profile lies closer to the face than the offset. Make the offset smaller, or flip the direction");
              }
              bounded = this.boundTool(made.shape, ext, dir);
              if (!bounded) {
                ext.delete?.();
                throw new Error("The profile does not reach the offset face. Make the offset smaller, or flip the direction");
              }
            }
            entry.full = { shape: made.shape, names: nameIt(made.shape), dir };
            entry.upToFace = ext;
            made.shape = bounded.shape;
            endNames = new Map();
            const hashes = topoOf(bounded.shape).hashes;
            for (const h of bounded.end) if (hashes.includes(h)) endNames.set(h, `${f.id}.end`);
          }
          if (f.op === "add" && f.upToNext && !f.upToFace) {
            if (!body) throw new Error("There is no part for the extrusion to grow to");
            const dir = made.dir;
            const grown = this.growTo(made.shape, material(f.bodies) ?? body, dir);
            if (!grown) throw new Error("The profile does not reach the part. Move the profile toward the part, or flip the direction");
            entry.full = { shape: made.shape, names: nameIt(made.shape), dir };
            made.shape = grown;
          }
          if (this.grows2(f)) {
            if (!body) throw new Error("There is no part for the second direction to grow to");
            const grows = scale(made.dir, -1);
            const grown = this.growTo(made.shape, material(f.bodies) ?? body, grows);
            if (!grown) throw new Error("The second direction does not reach the part. Move the profile toward the part, or set the End to Distance");
            // A copy made by a pattern or a mirror grows the same way at its own place.
            entry.full = { shape: made.shape, names: nameIt(made.shape), dir: grows };
            made.shape = grown;
          }
          if (f.op === "cut" && f.throughAll && f.upToNext && body) {
            const dir = made.dir;
            const first = this.firstRun(made.shape, material(f.bodies) ?? body, dir);
            if (first) {
              entry.full = { shape: made.shape, names: nameIt(made.shape), dir };
              made.shape = first;
            }
          }
          const toolNames = nameIt(made.shape);
          if (endNames) for (const [h, n] of endNames) toolNames.set(h, n);
          const tool: Named = { shape: made.shape, names: toolNames };
          entry.tool = { ...tool, op: f.op };
          applyTool(tool, f.op, f, f.op === "cut" ? "The cut" : "The extrusion");
          break;
        }
        case "revolve": {
          const { sk, frame } = findSketch(f.sketch);
          const shape = this.buildRevolveSolid(f, sk, frame);
          const profiles = solvedProfiles(sk);
          const { axis, across } = this.revolveAxis(f, frame);
          const toolNames = this.nameTool(shape, (faces, hashes, info, size) => nameRevolution(faces, hashes, info, f.id, frame, axis, profiles, size, scale(across, f.offset ?? 0)));
          const tool: Named = { shape, names: toolNames };
          entry.tool = { ...tool, op: f.op };
          applyTool(tool, f.op, f, "The revolve");
          break;
        }
        case "rib": {
          const { sk, frame } = findSketch(f.sketch);
          const target = material(f.bodies) ?? body;
          if (!target) throw new Error("There is no part for the rib to meet");
          const shape = this.buildRib(f, sk, frame, target);
          // The faces carry the id of the feature, so that a click on one of them opens the rib.
          const tool: Named = { shape, names: new Map(topoOf(shape).hashes.map((hsh, k) => [hsh, `${f.id}.rib${k}`])) };
          applyTool(tool, "add", f, "The rib");
          break;
        }
        case "loft": {
          const shape = this.buildLoftSolid(f, f.sketches.map((id) => findSketch(id)));
          // The faces carry the id of the feature, so that a click on one of them opens the loft.
          const tool: Named = { shape, names: new Map(topoOf(shape).hashes.map((hsh, k) => [hsh, `${f.id}.skin${k}`])) };
          entry.tool = { ...tool, op: f.op };
          applyTool(tool, f.op, f, "The loft");
          break;
        }
        case "helix": {
          const { sk, frame } = findSketch(f.sketch);
          const g = helixGeom(f, frame, solvedProfiles(sk));
          if (typeof g === "string") throw new Error(g);
          entry.helix = g;
          break;
        }
        case "sweep": {
          const pj = features.findIndex((g) => g.id === f.path);
          if (pj < 0 || pj >= index) throw new Error("The path for this feature is missing");
          let path: { sk: SketchFeature; frame: Frame } | HelixGeom;
          if (features[pj].type === "helix") {
            const hx = this.cache[pj]?.helix;
            if (!hx) throw new Error(this.cache[pj]?.error ?? "The helix could not be made");
            path = hx;
          } else path = findSketch(f.path);
          this.turnParts = null;
          const shape = this.buildSweepSolid(f, findSketch(f.sketch), path);
          // The faces carry the id of the feature, so that a click on one of them opens the sweep.
          const tool: Named = { shape, names: new Map(topoOf(shape).hashes.map((hsh, k) => [hsh, `${f.id}.skin${k}`])) };
          entry.tool = { ...tool, op: f.op };
          // A sweep that runs into itself from turn to turn is cut or joined a turn at a time.
          const turns = this.turnParts as any[] | null;
          this.turnParts = null;
          if (turns) {
            for (const part of turns) applyTool({ shape: part, names: new Map(topoOf(part).hashes.map((hsh, k) => [hsh, `${f.id}.skin${k}`])) }, f.op, f, "The sweep");
          } else applyTool(tool, f.op, f, "The sweep");
          break;
        }
        case "sheet": {
          const { sk, frame } = findSketch(f.sketch);
          const made = this.buildSheet(f, sk, frame);
          const toolNames = this.nameTool(made.shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, f.id, frame, frame.o, made.height, made.profiles, size));
          const tool: Named = { shape: made.shape, names: toolNames };
          entry.tool = { ...tool, op: "add" };
          applyTool(tool, "add", f, "The sheet");
          entry.sheet = made.info;
          entry.model = made.model;
          break;
        }
        case "edgeflange": {
          const model = sheetPrev("The edge flange");
          if (!body) throw new Error("There is no solid to put a flange on");
          const [edge] = resolveEdges(body, [f.edge], names, "flange");
          const topo = topoOf(body);
          const em = topo.emeta[topo.edges.findIndex((e) => e.isSame(edge))];
          if (!em || em.type !== "LINE") throw new Error("The edge for the flange is not straight. Pick a straight edge along the end of a panel");
          const next = addEdgeFlange(model, f.id, { a: em.a, b: em.b }, { angle: f.angle, length: f.length, position: f.position, flip: f.flip, start: f.start, end: f.end });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "sketchbend": {
          const model = sheetPrev("The sketched bend");
          const { sk, frame } = findSketch(f.sketch);
          const line = firstLine(solvedProfiles(sk));
          if (!line) throw new Error("The profile holds no line. Draw one line across the panel");
          const next = addSketchedBend(model, f.id, { a: toWorld(frame, line[0]), b: toWorld(frame, line[1]) }, { angle: f.angle, side: f.side });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "miterflange": {
          const model = sheetPrev("The miter flange");
          if (!body) throw new Error("There is no solid to put a flange on");
          const edges = resolveEdges(body, f.edges, names, "flange");
          const topo = topoOf(body);
          const picks = edges.map((edge) => {
            const em = topo.emeta[topo.edges.findIndex((q) => q.isSame(edge))];
            if (!em || em.type !== "LINE") throw new Error("An edge of the miter flange is not straight. Pick straight edges along the ends of a panel");
            return { a: em.a, b: em.b };
          });
          const next = addMiterFlange(model, f.id, picks, { angle: f.angle, length: f.length, position: f.position, flip: f.flip });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "hem": {
          const model = sheetPrev("The hem");
          if (!body) throw new Error("There is no solid to put a hem on");
          const [edge] = resolveEdges(body, [f.edge], names, "hem");
          const topo = topoOf(body);
          const em = topo.emeta[topo.edges.findIndex((e) => e.isSame(edge))];
          if (!em || em.type !== "LINE") throw new Error("The edge for the hem is not straight. Pick a straight edge along the end of a panel");
          // An open hem leaves `gap` between the flange and the panel: the bend is half that wide inside. A closed hem keeps a tenth of a thickness.
          const radius = f.kind === "open" ? Math.max(f.gap / 2, 0.05 * model.set.t) : 0.1 * model.set.t;
          const next = addEdgeFlange(model, f.id, { a: em.a, b: em.b }, { angle: 180, length: f.length, position: "bend", flip: f.flip, start: f.start, end: f.end, radius, hem: true });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "jog": {
          const model = sheetPrev("The jog");
          const { sk, frame } = findSketch(f.sketch);
          const line = firstLine(solvedProfiles(sk));
          if (!line) throw new Error("The profile holds no line. Draw one line across the panel");
          const next = addJog(model, f.id, { a: toWorld(frame, line[0]), b: toWorld(frame, line[1]) }, { angle: f.angle, side: f.side, offset: f.offset });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "corner": {
          const model = sheetPrev("The corner");
          const next = addCorner(model, f.a, f.b, { relief: f.relief, size: f.size, close: f.close, gap: f.gap });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "sheetcut": {
          const model = sheetPrev("The sheet cut");
          const { sk, frame } = findSketch(f.sketch);
          const next = addCut(model, { frame, profiles: solvedProfiles(sk) });
          take(this.buildSheetSolid(next, f.id));
          entry.model = next;
          break;
        }
        case "fillet":
        case "chamfer": {
          if (!body) throw new Error(f.type === "fillet" ? "Nothing to fillet" : "Nothing to chamfer");
          const size = f.type === "fillet" ? f.radius : f.distance;
          if (!(size > 0)) throw new Error(f.type === "fillet" ? "Radius must be positive" : "Distance must be positive");
          const adjective = f.type === "fillet" ? "filleted" : "chamfered";
          if (!f.edges.length) throw new Error("Select at least one edge");
          // Each body blends the edges it holds (by their places in the feature's list).
          const groups = byBody(f.edges.map((_, i) => i), (i) => edgeOn(f.edges[i]));
          const marks: FilletMark[] = [];
          for (const [k, at] of groups) {
            focus(k);
            const targets = resolveEdges(body, at.map((i) => f.edges[i]), names, adjective);
            if (!targets.length) throw new Error("Select at least one edge");
            const noun = f.type === "fillet" ? "The fillet" : "The chamfer";
            const blended = this.blendEdges(f, { shape: body, names }, targets, at);
            if (blended.short !== undefined) entry.short = blended.short;
            marks.push(...blended.marks);
            const made = blended.made;
            take(made);
            checkSolid(body, noun);
          }
          if (f.type === "fillet" && f.variable) entry.marks = marks;
          break;
        }
        case "shell": {
          if (!body) throw new Error("Nothing to shell");
          if (!(f.thickness > 0)) throw new Error("Thickness must be positive");
          if (f.faces.length) focus(Math.max(0, faceOn(f.faces[0]).k));
          const open = f.faces.map((s) => {
            const hit = locateFace(body, s, names);
            if (!hit.found) throw refError("A face to open", hit, "Pick the faces again.");
            return hit.found.face;
          });
          if (!open.length) throw new Error("Select at least one face to open");
          take(this.shellFeature(f.id, f.thickness, { shape: body, names }, open, f.join));
          checkSolid(body, "The shell");
          break;
        }
        case "draft": {
          if (!body) throw new Error("Nothing to draft");
          if (!(f.angle > 0 && f.angle < 90)) throw new Error("The angle must be between 0 and 90 degrees");
          if (!f.faces.length) throw new Error("Select the faces to draft");
          const plane = planeFrame(f.neutral, "The neutral plane");
          // Each body drafts the faces it holds.
          const groups = byBody(f.faces, (s) => faceOn(s).k);
          for (const [k, sigs] of groups) {
            focus(k);
            const faces = sigs.map((s) => {
              const hit = locateFace(body, s, names);
              if (!hit.found) throw refError("A face to draft", hit, "Pick the faces again.");
              return hit.found.face;
            });
            take(this.draftFeature({ shape: body, names }, faces, f.flip ? scale(plane.n, -1) : plane.n, (f.angle * Math.PI) / 180, plane));
            checkSolid(body, "The draft");
          }
          break;
        }
        case "hole": {
          if (!body) throw new Error("Nothing to drill");
          if (!f.positions.length) break; // no holes placed yet: the part is unchanged
          const part = all()!;
          const made = this.buildHoleTool(f, part.shape, part.names);
          let full: { shape: any; dir: V3 } | null = null;
          if (f.throughAll && f.upToNext) {
            // The holes run into the part, against the outward normal of the face.
            const dir = scale(made.frame.n, -1);
            const first = this.firstRun(made.shape, material(f.bodies) ?? body, dir);
            if (first) {
              full = { shape: made.shape, dir };
              made.shape = first;
            }
          }
          // A slot has a section at each end: the first end carries the names h0., h1. and so on, the second h0e.
          const slot = isSlot(f);
          const slotDir = add(scale(made.frame.x, Math.cos(((f.slotAngle ?? 0) * Math.PI) / 180)), scale(made.frame.y, Math.sin(((f.slotAngle ?? 0) * Math.PI) / 180)));
          const sections: RevSection[] = f.positions.flatMap(([u, v], j) =>
            (slot ? [-1, 1] : [0]).map((end) => ({
              frame: {
                o: add(add(made.frame.o, add(scale(made.frame.x, u), scale(made.frame.y, v))), scale(slotDir, (end * (f.slotLength ?? 0)) / 2)),
                x: made.frame.x,
                y: made.frame.n,
                n: scale(made.frame.y, -1),
              },
              segs: polylineSegs(made.pts),
              prefix: end > 0 ? `h${j}e.` : `h${j}.`,
              axis2: [0, 1] as [number, number],
            })),
          );
          const nameIt = (shape: any): Names =>
            this.nameTool(shape, (faces, hashes, info, size) => {
              const out: Names = new Map();
              nameRevolvedFaces(faces, hashes, info, () => false, sections, size, out, f.id);
              return out;
            });
          const toolNames = nameIt(made.shape);
          const tool: Named = { shape: made.shape, names: toolNames };
          if (full) entry.full = { shape: full.shape, names: nameIt(full.shape), dir: full.dir };
          entry.tool = { ...tool, op: "cut" };
          entry.frame = made.frame; // the plane of the hole positions, for the marks drawn on the part
          applyTool(tool, "cut", f, "The hole");
          break;
        }
        case "pattern": {
          const parts = this.patternParts(f, features, index);
          const line2 = f.kind === "linear" && f.datum2 && (f.count2 ?? 1) >= 2 ? datum(f.datum2, "axis").axis! : null;
          const places = this.patternPlacements(f, features, index, f.kind !== "sketch" && f.datum ? datum(f.datum, "axis").axis! : null, line2, parts.filter((p) => !p.blend).map((p) => this.cache[p.j].tool!.shape));
          // A face belongs to the repeated geometry if a repeated feature made it; a copy names it with its own mark.
          const ownNames = new Set(parts.filter((p) => !p.blend).flatMap((p) => [...this.cache[p.j].tool!.names.values()].map(plain)));
          const owned = (n: string): boolean => ownNames.has(plain(n)) || parts.some((p) => n.startsWith(`${features[p.j].id}.`));
          const origins = new Map(parts.filter((p) => p.blend).map((p) => [p.j, this.edgeOrigins(features[p.j] as FilletFeature | ChamferFeature, p.j)]));
          for (const place of places) {
            for (const part of parts) {
              const g = features[part.j];
              if (part.blend) {
                // The edges of this copy that match the edges of the fillet: the same faces, at the moved place.
                const found = origins.get(part.j)!.map((o) => this.copyEdge(o, bodies, place, owned, g.name));
                const groups = new Map<number, { targets: any[]; at: number[] }>();
                found.forEach((e, i) => {
                  const grp = groups.get(e.k) ?? { targets: [], at: [] };
                  grp.targets.push(e.edge);
                  grp.at.push(i);
                  groups.set(e.k, grp);
                });
                for (const [k, { targets, at }] of groups) {
                  focus(k);
                  take(this.blendEdges(g as FilletFeature | ChamferFeature, { shape: body, names }, targets, at).made);
                  checkSolid(body, "The pattern");
                }
                continue;
              }
              // A copy is not a new body: it joins the bodies it touches, and starts a body only where it touches none. The
              // source may name bodies that later features joined into one: the copies then work on whichever of them are
              // still there.
              const own = scopeOf(g);
              const live = own.bodies?.filter((id) => bodies.some((b) => b.id === id));
              const scope: BodyScope = live?.length === own.bodies?.length && live?.length ? { bodies: live } : {};
              const copy = this.copyTool(part.j, place.move, place.turn, () => material(scope.bodies), place.tag);
              applyTool(copy, this.cache[part.j].tool!.op, scope, "The pattern", false);
              copy.shape.delete();
            }
          }
          checkSolid(body, "The pattern");
          break;
        }
        case "orient": {
          if (!body) throw new Error("Nothing to orient");
          // The point of the face that must end on the XY plane, carried through the same turns as the part.
          let anchor: V3 | null = null;
          const turns: Place["turns"] = [];
          if (f.face) {
            // Any face in the plane of the bottom will do.
            const { hit } = faceOn(f.face, true);
            if (!hit.found) throw refError("The face chosen as the bottom", hit, "Delete this feature and choose the face again.");
            const { axis, angle } = orientTurn(hit.found.meta.n, f.up);
            anchor = hit.found.meta.c;
            if (angle > 1e-9) {
              anchor = rotateAbout(anchor, axis, angle);
              turns.push({ axis, angle });
            }
          }
          if (f.spin) {
            if (anchor) anchor = rotateAbout(anchor, [0, 0, 1], f.spin);
            turns.push({ axis: [0, 0, 1], angle: f.spin });
          }
          const turned = bodies.map((b) => {
            let shape: any = b.shape.clone();
            for (const t of turns) shape = shape.rotate(t.angle, [0, 0, 0], t.axis);
            return shape;
          });
          const lo: V3 = [Infinity, Infinity, Infinity];
          const hi: V3 = [-Infinity, -Infinity, -Infinity];
          for (const shape of turned) {
            const [a, b] = boundsOf(shape);
            for (let k = 0; k < 3; k++) {
              lo[k] = Math.min(lo[k], a[k]);
              hi[k] = Math.max(hi[k], b[k]);
            }
          }
          const shift: V3 = [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, anchor ? -anchor[2] : -lo[2]];
          setBodies(
            bodies.map((b, k) => {
              const shape = turned[k].translate(...shift);
              return { ...b, shape, names: namesFromIndex(shape, namesByIndex(b.shape, b.names)) };
            }),
          );
          entry.place = { turns, shift };
          this.placed.set(f.id, entry.place);
          checkSolid(body, "The orientation");
          break;
        }
        case "move": {
          if (!body) throw new Error("Nothing to move");
          const nums = [f.dx, f.dy, f.dz, f.angle];
          if (!nums.every(Number.isFinite)) throw new Error("The shift and the angle must be numbers");
          let line: { axis: V3; at: V3 };
          if (f.datum) {
            const a = datum(f.datum, "axis").axis!;
            line = { axis: a.d, at: a.p };
          } else {
            const axis: V3 = Array.isArray(f.axis) ? f.axis : f.axis === "x" ? [1, 0, 0] : f.axis === "y" ? [0, 1, 0] : [0, 0, 1];
            if (!(norm(axis) > 1e-12)) throw new Error("The axis of the turn has no direction");
            line = { axis: unit(axis), at: f.at ?? [0, 0, 0] };
          }
          // A turn about a line through `at` is a turn about the origin and a shift of at - R at.
          const shift = add(sub(line.at, f.angle ? rotateAbout(line.at, line.axis, f.angle) : line.at), [f.dx, f.dy, f.dz]);
          const place: Place = { turns: f.angle ? [{ axis: line.axis, angle: f.angle }] : [], shift };
          if (!f.angle && norm(shift) < 1e-12) break; // nothing to move yet: the part is unchanged
          const moved = (shape: any) => {
            let out = shape;
            if (f.angle) out = out.rotate(f.angle, [0, 0, 0], line.axis);
            return out.translate(...shift);
          };
          if (!f.copy) {
            setBodies(
              bodies.map((b) => {
                const shape = moved(b.shape.clone());
                return { ...b, shape, names: namesFromIndex(shape, namesByIndex(b.shape, b.names)) };
              }),
            );
            entry.place = place;
            this.placed.set(f.id, place);
            checkSolid(body, "The move");
            break;
          }
          const count = f.count ?? 1;
          if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error("The number of copies must be a whole number from 1 to 100");
          // Each body joins its own copies.
          setBodies(
            bodies.map((b) => {
              const byIndex = namesByIndex(b.shape, b.names);
              let acc: Named = { shape: b.shape, names: b.names };
              let cur: any = b.shape.clone();
              for (let k = 1; k <= count; k++) {
                cur = moved(cur);
                const copy = cur.clone();
                const next = boolean(acc, { shape: copy, names: namesFromIndex(copy, byIndex, (n) => `${n}~c${k}`) }, "add");
                copy.delete();
                if (acc.shape !== b.shape) acc.shape.delete();
                acc = next;
              }
              cur.delete();
              return { ...b, shape: acc.shape, names: acc.names };
            }),
          );
          checkSolid(body, "The copy");
          break;
        }
        case "pushpull": {
          if (!body) throw new Error("Nothing to push or pull");
          if (Math.abs(f.distance) < 1e-9) break; // no distance yet: the part is unchanged
          focus(Math.max(0, faceOn(f.face).k));
          take(this.pushPull(f, { shape: body, names }));
          checkSolid(body, "The push/pull");
          break;
        }
        case "thread": {
          if (!body) throw new Error("There is no solid to put a thread on");
          const spec = threadSpec(f.thread);
          if (!spec) throw new Error(`"${f.thread}" is not a thread Mill knows. Pick a designation from the list, such as M6x1 or 1/4-20 UNC`);
          const { k, hit } = faceOn(f.face);
          if (!hit.found) throw refError("The round face of the thread", hit, "Pick the face again.");
          focus(Math.max(0, k));
          const made = this.buildThread(f, all()!.shape, hit.index, spec);
          entry.thread = made.geom;
          if (made.shape) {
            // The faces carry the id of the feature, so that a click on one of them opens the thread.
            const tool: Named = { shape: made.shape, names: new Map(topoOf(made.shape).hashes.map((hsh, j) => [hsh, `${f.id}.skin${j}`])) };
            entry.tool = { ...tool, op: "cut" };
            applyTool(tool, "cut", {}, "The thread");
          }
          break;
        }
        case "plane": {
          const base = planeFrame(f.from, "The face of the plane");
          const line = f.about ? axisLine(f.about, "The edge to turn about") : null;
          if (!Number.isFinite(f.angle) || !Number.isFinite(f.offset)) throw new Error("The angle and the offset must be numbers");
          entry.frame = turnedFrame(base, line, f.angle, f.offset);
          break;
        }
        case "axis": {
          if (f.on.kind === "edge") {
            entry.axis = axisLine(f.on, "The edge of the axis");
          } else {
            const a = planeFrame(f.on.a, "The first face");
            const b = planeFrame(f.on.b, "The second face");
            const along = cross(a.n, b.n);
            if (norm(along) < 1e-6) throw new Error("The two planes are parallel and do not cross");
            // The point of the line nearest the origin of the first plane.
            const d = unit(along);
            const c = dot(a.n, b.n);
            const ha = dot(a.n, a.o);
            const hb = dot(b.n, b.o);
            const p0 = scale(add(scale(a.n, ha - hb * c), scale(b.n, hb - ha * c)), 1 / (1 - c * c));
            entry.axis = { p: add(p0, scale(d, dot(sub(a.o, p0), d))), d };
          }
          break;
        }
        case "mirror": {
          if (!body) throw new Error("Nothing to mirror");
          const plane = f.datum ? datum(f.datum, "plane").frame! : frameOf({ kind: "base", name: f.plane });
          if (f.source) {
            // One feature alone: its tool, mirrored, does to the part what the tool itself did.
            const j = features.findIndex((g) => g.id === f.source);
            if (j < 0 || j >= index) throw new Error("The mirrored feature is missing");
            const src = this.cache[j]?.tool;
            if (!src) throw new Error("The mirrored feature has no geometry");
            const flipN = (d: V3): V3 => sub(d, scale(plane.n, 2 * dot(d, plane.n)));
            const scope = scopeOf(features[j]);
            const copy = this.copyTool(j, (shape) => shape.mirror(makePlane(plane), plane.o), flipN, () => material(scope.bodies), (n) => `${n}~m`);
            // The copy stays as the tool of this mirror, so a later mirror can copy the mirror (a mirror of a mirror).
            entry.tool = { ...copy, op: src.op };
            applyTool(copy, src.op, scope, "The mirror");
            break;
          }
          const image = (b: Body): Named => {
            const copy = b.shape.clone().mirror(makePlane(plane), plane.o);
            return { shape: copy, names: namesFromIndex(copy, namesByIndex(b.shape, b.names), (n) => `${n}~m`) };
          };
          if (f.bodies) {
            // Whole bodies: each image is a body of its own.
            exists(f.bodies, "The mirror");
            if (!f.bodies.length) throw new Error("Pick the bodies to mirror");
            const images = f.bodies.map((id) => ({ id: `${f.id}:${id}`, ...image(bodies.find((b) => b.id === id)!) }));
            setBodies([...bodies, ...images]);
            break;
          }
          if (f.replace) {
            // The opposite hand: each body is replaced by its own image.
            setBodies(bodies.map((b) => ({ ...b, ...image(b) })));
            checkSolid(body, "The mirror");
            break;
          }
          // The whole part: each body joins its own image.
          setBodies(
            bodies.map((b) => {
              const mirrored = image(b);
              const joined = boolean(b, mirrored, "add");
              mirrored.shape.delete();
              return { ...b, shape: joined.shape, names: joined.names };
            }),
          );
          checkSolid(body, "The mirror");
          break;
        }
        case "combine": {
          exists([f.target, ...f.tools], "The combine");
          if (!f.tools.length) throw new Error("Pick the bodies to combine");
          if (f.tools.includes(f.target)) throw new Error("The target of a combine cannot also be one of the tools");
          const t = bodies.findIndex((b) => b.id === f.target);
          let acc: Named = bodies[t];
          for (const id of f.tools) {
            const b = bodies.find((x) => x.id === id)!;
            let next: Named;
            if (f.op === "common") {
              // What the two share, as the target less what the target holds outside the tool: the faces keep their names.
              const outside = boolean(acc, b, "cut");
              next = boolean(acc, outside, "cut");
              outside.shape.delete?.();
            } else next = boolean(acc, b, f.op);
            if (acc !== bodies[t]) acc.shape.delete?.();
            acc = next;
          }
          focus(t);
          take(acc);
          setBodies(bodies.filter((b) => !f.tools.includes(b.id)));
          focus(bodies.findIndex((b) => b.id === f.target));
          checkSolid(body, "The combine");
          break;
        }
        case "splitbody": {
          const id = f.body ?? bodies[0]?.id;
          const k = bodies.findIndex((b) => b.id === id);
          if (k < 0) throw new Error(id === undefined ? "Nothing to split" : "The split works on a body that is no longer there. Pick the body again");
          focus(k);
          const [bmin, bmax] = boundsOf(body);
          let tool: any;
          let o: V3;
          let n: V3;
          const curved = f.at.kind === "face" && !!f.at.sig.t && f.at.sig.t !== "PLANE";
          if (curved) {
            const { hit } = faceOn((f.at as { sig: FaceSig }).sig);
            if (!hit.found) throw refError("The face to split by", hit, "Pick the face again.");
            o = hit.found.meta.c;
            n = unit(hit.found.meta.n);
            tool = extendedFace(hit.found.face, 4 * (dist(bmin, bmax) + dist(o, scale(add(bmin, bmax), 0.5))) + 10);
          } else {
            const frame = planeFrame(f.at, "The plane to split by");
            o = frame.o;
            n = unit(frame.n);
            const L = 4 * (dist(bmin, bmax) + dist(o, scale(add(bmin, bmax), 0.5))) + 10;
            tool = sketchDrawing([{ type: "rect", x: 0, y: 0, w: L, h: L } as Profile]).sketchOnPlane(makePlane(frame)).face();
          }
          const split = K.split(body, tool);
          this.temps.push(tool);
          try {
            this.temps.push(split.shape);
            const pieces: any[] = [...R.iterTopo(split.shape.wrapped, "solid")].map((c: any) => R.cast(c));
            if (pieces.length < 2) throw new Error("The tool does not cut the body in two");
            // The names of the faces of the whole split; the cut faces are those made from the tool.
            const src = topoOf(body);
            const result = topoOf(split.shape);
            const carried = carryNames(split.history, [{ faces: src.faces, hashes: src.hashes, names }], result);
            const made = new Set<number>([...split.history.modified(tool), ...split.history.generated(tool)]);
            const side = (s: any): number => {
              const [a, b] = boundsOf(s);
              return dot(sub(scale(add(a, b), 0.5), o), n);
            };
            pieces.sort((a, b) => side(b) - side(a));
            const out: Body[] = pieces.map((piece, j) => {
              const topo = topoOf(piece);
              const nm: Names = new Map();
              topo.hashes.forEach((h) => {
                const c = carried.get(h);
                if (made.has(h)) nm.set(h, `${f.id}.cut${Math.min(j, 1)}`);
                else if (c !== undefined) nm.set(h, c);
              });
              // The two pieces share the faces of the cut: each piece is copied, so that no face is held by two bodies.
              const shape = K.copy(piece);
              return { id: j === 0 ? id! : j === 1 ? f.id : `${f.id}:${j}`, shape, names: finishNames(namesFromIndex(shape, namesByIndex(piece, nm)), shape) };
            });
            setBodies([...bodies.slice(0, k), ...out, ...bodies.slice(k + 1)]);
            focus(k);
            checkSolid(body, "The split");
          } finally {
            split.history.dispose();
          }
          break;
        }
        case "deletebodies": {
          exists(f.bodies, "The delete");
          if (!f.bodies.length) throw new Error("Pick the bodies to delete");
          const gone = bodies.filter((b) => (f.keep ? !f.bodies.includes(b.id) : f.bodies.includes(b.id)));
          if (gone.length === bodies.length) throw new Error("A part keeps at least one body");
          setBodies(bodies.filter((b) => !gone.includes(b)));
          break;
        }
      }
    } finally {
      // The unions and compounds made to find faces and material.
      for (const s of this.temps.splice(0)) s.delete?.();
    }
    return entry;
  }

  /**
   * The faces that move with a pushed or pulled face: the face itself and, spreading out from the face through
   * shared corners, every face that leans toward the same side (bevels, rounds, countersinks). A wall that
   * stands square to the face stops the spread.
   */
  private facesFacing(topo: Topo, start: number, n: V3, size: number): number[] {
    const key = (p: V3): string => p.map((v) => Math.round(v / (1e-6 * size))).join(",");
    const atCorner = new Map<string, Set<number>>();
    const corners: string[][] = topo.faces.map(() => []);
    topo.emeta.forEach((e, ei) => {
      for (const p of [e.a, e.b]) {
        const k = key(p);
        let set = atCorner.get(k);
        if (!set) atCorner.set(k, (set = new Set()));
        for (const fi of topo.faceOfEdge[ei]) {
          set.add(fi);
          corners[fi].push(k);
        }
      }
    });
    const leans = (fi: number): boolean => {
      const m = topo.fmeta[fi];
      if (m.planar) return dot(m.n, n) > 1e-3;
      // A curved face: its normal is sampled at the middle of each of its edges.
      const g = topo.faces[fi];
      let lo = Infinity;
      let hi = -Infinity;
      topo.faceOfEdge.forEach((fs, ei) => {
        if (!fs.includes(fi)) return;
        try {
          const c = dot(unit(vec(g.normalAt(topo.emeta[ei].m))), n);
          lo = Math.min(lo, c);
          hi = Math.max(hi, c);
        } catch {
          lo = -1;
        }
      });
      return lo > -1e-3 && hi > 1e-3;
    };
    const seen = new Set<number>([start]);
    const out = [start];
    for (let q = 0; q < out.length; q++) {
      for (const k of corners[out[q]]) {
        for (const fi of atCorner.get(k)!) {
          if (seen.has(fi)) continue;
          seen.add(fi);
          if (leans(fi)) out.push(fi);
        }
      }
    }
    return out;
  }

  /** Move a flat face along its normal by sweeping the face, and the faces that move with it, through the distance. */
  private pushPull(f: PushPullFeature, body: Named): Named {
    const hit = locateFace(body.shape, f.face, body.names);
    if (!hit.found) throw refError("The face to push or pull", hit, "Delete this feature and choose the face again.");
    if (!hit.found.meta.planar) throw new Error("Push/Pull needs a flat face");
    const n = unit(hit.found.meta.n);
    const topo = topoOf(body.shape);
    const start = topo.faces.findIndex((g) => g.isSame(hit.found!.face));
    if (start < 0) throw new Error("The face to push or pull could not be found");
    const size = this.bodyDiag(body.shape) || 1;
    const moved = f.alone ? [start] : this.facesFacing(topo, start, n, size);
    const step = scale(n, f.distance);
    const op = f.distance > 0 ? "add" : "cut";
    let tool = this.sweptTool(topo, body.names, moved, step, size);
    if (f.alone && f.extend && f.distance > 0) tool = this.carryOn(tool, topo, start, n, size);
    const before = R.measureVolume(body.shape);
    let out: Named;
    try {
      out = boolean(body, tool, op);
    } catch {
      throw new Error("The face could not be moved by this distance");
    } finally {
      tool.shape.delete();
    }
    const after = R.measureVolume(out.shape);
    const tiny = 1e-9 * (before + 1);
    if (op === "add" ? after < before + tiny : after > before - tiny) throw new Error("The face could not be moved: the part did not change");
    return out;
  }

  /**
   * The swept tool of a face pushed out, kept inside the planes of the flat faces next to it that lean toward the push
   * (a ramp beside a pocket floor): they carry on in their own planes, so the part ends at their extension and not at
   * a wall square to the face.
   */
  private carryOn(tool: Named, topo: Topo, start: number, n: V3, size: number): Named {
    let out = tool;
    const seen = new Set<number>();
    topo.faceOfEdge.forEach((fs) => {
      if (!fs.includes(start)) return;
      for (const wi of fs) {
        if (wi === start || seen.has(wi)) continue;
        seen.add(wi);
        const m = topo.fmeta[wi];
        if (!m.planar || dot(unit(m.n), n) < 1e-3) continue;
        const N = unit(m.n);
        const x = unit(Math.abs(N[2]) < 0.9 ? cross(N, [0, 0, 1]) : cross(N, [1, 0, 0]));
        const L = 8 * size;
        const o = sub(m.c, add(scale(x, L / 2), scale(unit(cross(N, x)), L / 2)));
        const slab = unify(sketchDrawing([{ type: "rect", x: L / 2, y: L / 2, w: L, h: L } as Profile]).sketchOnPlane(makePlane({ o, x, y: unit(cross(N, x)), n: N })).extrude(L));
        const next = boolean(out, { shape: slab, names: new Map() }, "cut");
        slab.delete?.();
        if (out !== tool) out.shape.delete();
        out = next;
      }
    });
    if (out !== tool) tool.shape.delete();
    return out;
  }

  /**
   * The solid swept by a set of faces of a body moving through `step`. The far end of the sweep of each face is
   * that face in its new place and keeps the name.
   */
  private sweptTool(topo: Topo, bodyNames: Names, moved: number[], step: V3, size: number): Named {
    const named = (shape: any): Named => {
      const names: Names = new Map();
      const t = topoOf(shape);
      for (const fi of moved) {
        const name = bodyNames.get(topo.hashes[fi]);
        if (name === undefined) continue;
        const end = add(topo.fmeta[fi].c, step);
        let best = -1;
        let bestD = 1e-6 * size;
        t.faces.forEach((_g, k) => {
          const d = dist(t.centerOf(k), end);
          if (d < bestD) {
            bestD = d;
            best = k;
          }
        });
        if (best >= 0) names.set(t.hashes[best], name);
      }
      return { shape, names };
    };
    const sweep = (shape: any): any => K.prism(shape, step);
    const finish = (shape: any): Named => named(this.onWalls(shape, topo, moved, step, size));
    if (moved.length === 1) return finish(sweep(topo.faces[moved[0]]));
    // Faces that share an edge give blocks that share a wall. Sweeping all the faces at once makes each shared
    // wall one face, used by two blocks; the faces used once are the skin of the whole swept solid.
    try {
      const cells = sweep(R.makeCompound(moved.map((fi) => topo.faces[fi].clone())));
      // Count the blocks that use each face: a wall between two blocks is used twice.
      const uses = new Map<number, number>();
      const all = cells.faces as any[];
      for (const cell of R.iterTopo(cells.wrapped, "solid")) {
        for (const g of (R.cast(cell) as any).faces as any[]) uses.set(g.hashCode, (uses.get(g.hashCode) ?? 0) + 1);
      }
      const solid: any = R.makeSolid(all.filter((g) => uses.get(g.hashCode) === 1));
      let want = 0;
      for (const fi of moved) want += norm(step) * topo.fmeta[fi].area;
      const got = R.measureVolume(solid);
      // A face sweeps at most its area times the travel, so the total is a bound from above.
      if (isValidShape(solid) && got > 0 && got < want * (1 + 1e-6) + 1e-12) return finish(solid);
    } catch {
      /* fall through to the slow way */
    }
    // The slow way: one block per face, joined one at a time.
    let tool: Named | null = null;
    for (const fi of moved) {
      const block = named(sweep(topo.faces[fi]));
      if (!tool) tool = block;
      else {
        const joined: Named = boolean(tool, block, "add");
        tool.shape.delete();
        block.shape.delete();
        tool = joined;
      }
    }
    return finish(tool!.shape);
  }

  /**
   * The swept solid with each side wall that carries on a wall of the body rebuilt on the surface of that wall, so
   * the boolean merges the two into one face. Planes and cylinders merge on their own; a wall swept from a spline
   * (a surface of linear extrusion along the travel) would keep a seam line where the old wall ends.
   */
  private onWalls(tool: any, topo: Topo, moved: number[], step: V3, size: number): any {
    const along = unit(step);
    const tol = 1e-6 * size;
    // The walls of the body next to the moved faces that are swept along the travel, with the edge each shares.
    const walls: { face: any; at: any }[] = [];
    const isMoved = new Set(moved);
    topo.faceOfEdge.forEach((fs, ei) => {
      if (fs.length !== 2 || isMoved.has(fs[0]) === isMoved.has(fs[1])) return;
      const wi = isMoved.has(fs[0]) ? fs[1] : fs[0];
      if (topo.fmeta[wi].type !== "EXTRUSION_SURFACE") return;
      const d = K.surface(topo.faces[wi]).extrusion;
      if (d && Math.abs(dot(d, along)) > 1 - 1e-9) walls.push({ face: topo.faces[wi], at: K.vertex(topo.emeta[ei].m) });
    });
    if (!walls.length) return tool;
    const done = () => walls.forEach((w) => w.at.delete?.());
    const faces = (tool.faces as any[]).map((g) => {
      if (g.geomType !== "EXTRUSION_SURFACE") return g.clone();
      // The side wall swept from the shared edge holds the middle of that edge.
      const wall = walls.find((w) => (K.distance(w.at, g)?.distance ?? Infinity) < tol);
      return (wall && K.faceOnSurface(g, wall.face)) || g.clone();
    });
    done();
    try {
      const rebuilt: any = R.makeSolid(faces);
      const before = R.measureVolume(tool);
      if (isValidShape(rebuilt) && Math.abs(R.measureVolume(rebuilt) - before) <= 1e-6 * before) {
        tool.delete();
        return rebuilt;
      }
      rebuilt.delete?.();
    } catch {
      /* keep the swept solid as it was */
    }
    return tool;
  }

  /**
   * The fillet or chamfer `f` on the edges `targets` of `body`, which are the edges at the places `at` in the feature's
   * list. `short` is the amount by which the size was cut to keep a strip of a face next to the edge; `marks` are the
   * radii of a variable fillet at its vertices.
   */
  private blendEdges(f: FilletFeature | ChamferFeature, body: Named, targets: any[], at: number[]): { made: Named; short?: number; marks: FilletMark[] } {
    const size = f.type === "fillet" ? f.radius : f.distance;
    const noun = f.type === "fillet" ? "The fillet" : "The chamfer";
    const marks: FilletMark[] = [];
    let short: number | undefined;
    // A chamfer at an angle: the face of each edge that the distance runs along, and the angle in radians.
    let along: { faces: any[]; angle: number } | undefined;
    if (f.type === "chamfer" && f.angle !== undefined && Math.abs(f.angle - 45) > 1e-9) {
      if (!(f.angle > 0 && f.angle < 90)) throw new Error("The angle must be between 0 and 90 degrees");
      const own = new Set(f.flipEdges ?? []);
      along = { faces: targets.map((t, i) => distanceFace(body.shape, t, !!f.flip !== own.has(at[i]))), angle: (f.angle * Math.PI) / 180 };
    }
    // A variable radius: the radius law of each contour that has a radius of its own somewhere.
    let lawsFor: ((shrink: number) => (number[] | null)[]) | undefined;
    if (f.type === "fillet" && f.variable) {
      const vary = f.variable;
      const plan = K.filletPlan(body.shape, targets);
      const diag = this.bodyDiag(body.shape);
      const make = (shrink: number) => filletLaws(plan, vary.points, f.radius, vary.transition !== "straight", diag, shrink);
      marks.push(...make(0).marks);
      lawsFor = (shrink) => make(shrink).laws;
    }
    let made: Named;
    try {
      made = this.edgeFeature(f.id, f.type, size, body, targets, along, lawsFor?.(0));
    } catch (err) {
      // A blend as wide as a face next to the edge takes the whole face, which the kernel cannot do: a size
      // smaller by 0.5 um leaves a strip of that face too narrow to see. The strip must stay well above the
      // 0.1 um to which the kernel fits blend surfaces, or later booleans on the part go wrong without an error.
      try {
        const less = Math.min(FULL_ROUND, 0.05 * size);
        made = this.edgeFeature(f.id, f.type, size - less, body, targets, along, lawsFor?.(less));
        short = less;
      } catch {
        // A fillet of straight inside corners that runs past a narrow face: each corner is filled instead.
        let filled: Named | null = null;
        if (f.type === "fillet" && !f.variable) {
          try {
            filled = this.cornerFill(f.id, size, body, targets);
          } catch {
            // Not a corner that a fill can make: the kernel's failure stands.
            filled = null;
          }
        }
        if (filled) made = filled;
        // The kernel gives no reason here; an edge blend nearly always fails because the size does not fit.
        else throw err instanceof Error && !/WebAssembly/.test(String(err)) ? err : new Error(`${noun} could not be built. The ${f.type === "fillet" ? "radius" : "distance"} is probably too large for the edges or the faces next to the edges`);
      }
    }
    // A size that does not fit can also come back as a broken solid that spills outside the body.
    const [a0, a1] = boundsOf(body.shape);
    const [b0, b1] = boundsOf(made.shape);
    const slack = 1e-6 * (this.bodyDiag(body.shape) + 1);
    if ([0, 1, 2].some((k) => b0[k] < a0[k] - slack || b1[k] > a1[k] + slack)) throw new Error(`${noun} is too large for the edges or the faces next to the edges`);
    return { made, short, marks };
  }

  /** Fillet or chamfer the given edges. The faces made along the edges are named after the edges. */
  private edgeFeature(id: string, type: "fillet" | "chamfer", size: number, body: Named, targets: any[], along?: { faces: any[]; angle: number }, laws?: (number[] | null)[]): Named {
    const topo = topoOf(body.shape);
    const { edges } = namedTopo(body.shape, body.names);
    const nameOf = (t: any): string | undefined => {
      const i = topo.edges.indexOf(t); // the targets are the edge objects of this topology
      return i < 0 ? undefined : edges[i].name;
    };
    const { shape, history } = K.edgeFeature(type, body.shape, targets, size, along, laws);
    try {
      if (!R.isShape3D(shape)) throw new Error(`Could not ${type} as a 3d shape`);
      const names = carryNames(history, [{ faces: topo.faces, hashes: topo.hashes, names: body.names }], topoOf(shape), (cand) => {
        for (const t of targets) {
          const en = nameOf(t);
          if (en === undefined) continue;
          for (const h of history.generated(t)) cand.add(h, `${id}.f:${en}`, 0);
        }
      });
      return { shape, names: finishNames(names, shape) };
    } finally {
      history.dispose();
    }
  }

  /**
   * A fillet of straight inside corners between flat faces, made by filling each corner: the region between the two
   * faces and the arc of the radius, swept along the edge. Where a face next to the edge is narrower than the fillet,
   * the fill stops where the face ends (SolidWorks keeps the fillet surface and trims it there). For the fillets the
   * kernel cannot build because a face is too narrow; throws for any other edge.
   */
  private cornerFill(id: string, radius: number, body: Named, targets: any[]): Named {
    const topo = topoOf(body.shape);
    const { edges } = namedTopo(body.shape, body.names);
    const fills: { shape: any; name?: string; c: V3; d: V3; a: V3; caps: { n: V3; o: V3 }[] }[] = [];
    for (const t of targets) {
      const ei = topo.edges.indexOf(t);
      if (ei < 0) throw new Error("edge not found");
      const em = topo.emeta[ei];
      const fs = topo.faceOfEdge[ei];
      if (em.type !== "LINE" || fs.length !== 2 || fs.some((fi) => topo.fmeta[fi].type !== "PLANE")) throw new Error("not a straight edge between flat faces");
      const [a, b] = [em.a, em.b];
      const u = unit(sub(b, a));
      const [m1, m2] = fs.map((fi) => topo.fmeta[fi]);
      const n1 = m1.n, n2 = m2.n;
      // The direction across each face away from the edge: the side on which a point just off the edge lies on the face.
      const onFace = (fi: number, p: V3) => {
        const v = K.vertex(p);
        try {
          return (K.distance(v, topo.faces[fi])?.distance ?? Infinity) < 1e-7 * (1 + radius);
        } finally {
          v.delete?.();
        }
      };
      const step = Math.min(1e-3, radius / 100);
      const across = (n: V3, fi: number): V3 => {
        const t = unit(cross(u, n));
        if (onFace(fi, add(em.m, scale(t, step)))) return t;
        if (onFace(fi, add(em.m, scale(t, -step)))) return scale(t, -1);
        throw new Error("no face beside the edge");
      };
      const t1 = across(n1, fs[0]);
      const t2 = across(n2, fs[1]);
      // An inside corner: each face rises from the outer side of the other.
      if (!(dot(t2, n1) > 1e-6 && dot(t1, n2) > 1e-6)) throw new Error("not an inside corner");
      const k = 1 + dot(n1, n2);
      if (k < 1e-6) throw new Error("faces back to back");
      const c = add(a, scale(add(n1, n2), radius / k));
      const p1 = sub(c, scale(n1, radius)), p2 = sub(c, scale(n2, radius));
      const x = t1, y = unit(cross(u, x));
      const frame = { o: a, x, y, n: u };
      const loc = (p: V3): [number, number] => [dot(sub(p, a), x), dot(sub(p, a), y)];
      const q1 = loc(p1), q2 = loc(p2), qc = loc(c);
      // The arc bulges toward the corner: its middle is the point of the circle nearest the edge.
      const toward = unit(sub(a, c));
      const mid = loc(add(c, scale(toward, radius)));
      void qc;
      const profile = { type: "path", pts: [{ id: 0, x: 0, y: 0 }, { id: 1, x: q1[0], y: q1[1] }, { id: 2, x: q2[0], y: q2[1] }], segs: [{ id: 0, a: 0, b: 1 }, { id: 1, a: 1, b: 2, bulge: bulgeThrough(q1, q2, mid) }, { id: 2, a: 2, b: 0 }] } as unknown as Profile;
      const len = dist(a, b);
      let fill: any = sketchDrawing([profile]).sketchOnPlane(makePlane(frame)).extrude(len);
      const caps: { n: V3; o: V3 }[] = [];
      // A face narrower than the fillet: the fill stops where the face ends.
      for (const [t, fi, reach] of [[t1, fs[0], dot(sub(p1, a), t1)], [t2, fs[1], dot(sub(p2, a), t2)]] as [V3, number, number][]) {
        if (onFace(fi, add(em.m, scale(t, reach)))) continue;
        // Where the face ends, by halving the span between a point on the face and one past its end.
        let lo = step, hi = reach;
        for (let j = 0; j < 40 && hi - lo > 1e-9 * (1 + radius); j++) {
          const s = (lo + hi) / 2;
          if (onFace(fi, add(em.m, scale(t, s)))) lo = s;
          else hi = s;
        }
        const h = (lo + hi) / 2;
        const L = 4 * (len + radius);
        const w = unit(cross(t, u));
        const cut = sketchDrawing([{ type: "rect", x: 0, y: 0, w: L, h: L } as Profile]).sketchOnPlane(makePlane({ o: add(add(a, scale(u, len / 2)), scale(t, h)), x: u, y: w, n: t })).extrude(2 * radius + 1);
        fill = K.boolean(fill, cut, "cut").shape;
        caps.push({ n: t, o: add(a, scale(t, h)) });
      }
      fills.push({ shape: fill, name: edges[ei].name, c, d: u, a, caps });
    }
    let shape = body.shape;
    let names = body.names;
    for (const f of fills) {
      const t0 = topoOf(shape);
      const { shape: next, history } = K.boolean(shape, f.shape, "add");
      try {
        if (!R.isShape3D(next)) throw new Error("The fill did not give a solid");
        const t1 = topoOf(next);
        names = carryNames(history, [{ faces: t0.faces, hashes: t0.hashes, names }], t1, (cand) => {
          if (!f.name) return;
          // The round face of the fill: on the circle of the radius about the line of centers.
          t1.fmeta.forEach((m, i) => {
            if (!m.axis || Math.abs(m.axis.r - radius) > 1e-6 * (1 + radius)) return;
            const off = sub(m.axis.p, f.c);
            if (norm(cross(m.axis.d, f.d)) < 1e-6 && norm(sub(off, scale(f.d, dot(off, f.d)))) < 1e-6 * (1 + radius)) cand.add(t1.hashes[i], `${id}.f:${f.name}`, 0);
          });
          // The flat face where the fill stops, at the end of a face shorter than the radius. A face of the solid on
          // the same plane keeps its own name, which ranks first.
          for (const cap of f.caps)
            t1.fmeta.forEach((m, i) => {
              if (m.type !== "PLANE" || dot(m.n, cap.n) < 1 - 1e-9) return;
              const p = t1.centerOf(i);
              const off = sub(p, f.a);
              if (Math.abs(dot(sub(p, cap.o), cap.n)) > 1e-7 * (1 + radius) || norm(sub(off, scale(f.d, dot(off, f.d)))) > 2 * radius) return;
              cand.add(t1.hashes[i], `${id}.cap:${f.name}`, 2);
            });
        });
        names = finishNames(names, next);
        shape = next;
      } finally {
        history.dispose();
      }
    }
    return { shape, names };
  }

  /** Tilt faces of the solid; a tilted face keeps its name. */
  private draftFeature(body: Named, faces: any[], pull: V3, angle: number, plane: Frame): Named {
    const topo = topoOf(body.shape);
    const { shape, history } = K.draft(body.shape, faces, pull, angle, plane);
    try {
      if (!R.isShape3D(shape)) throw new Error("The draft did not give a solid");
      // The kernel reports a tilted face as generated from the face, not modified.
      const names = carryNames(history, [{ faces: topo.faces, hashes: topo.hashes, names: body.names }], topoOf(shape), (cand) => {
        topo.faces.forEach((f, k) => {
          const n = body.names.get(topo.hashes[k]);
          if (n !== undefined) for (const h of history.generated(f)) cand.add(h, n, 0);
        });
      });
      return { shape, names: finishNames(names, shape) };
    } finally {
      history.dispose();
    }
  }

  /** Hollow the solid, opening the given faces. Inner walls are named after the outer faces they sit behind. */
  private shellFeature(id: string, thickness: number, body: Named, open: any[], first: "arc" | "intersection" = "arc"): Named {
    const topo = topoOf(body.shape);
    const before = R.measureVolume(body.shape);
    // The kernel can hand back the body unchanged when the offset fails (chamfered corners, thin regions),
    // so each join type is tried and the result must hold less material than the body.
    for (const join of first === "intersection" ? (["intersection", "arc"] as const) : (["arc", "intersection"] as const)) {
      let made: ReturnType<typeof K.thicken> | null = null;
      try {
        made = K.thicken(body.shape, open, thickness, join);
        const { shape, history } = made;
        if (!R.isShape3D(shape)) continue;
        const after = R.measureVolume(shape);
        if (!(after > 0) || after > before * (1 - 1e-6)) continue;
        const names = carryNames(history, [{ faces: topo.faces, hashes: topo.hashes, names: body.names }], topoOf(shape), (cand) => {
          topo.faces.forEach((f, k) => {
            const n = body.names.get(topo.hashes[k]);
            if (n === undefined || open.some((o) => o.isSame(f))) return;
            for (const h of history.generated(f)) cand.add(h, `${id}.in:${n}`, 0);
          });
        });
        return { shape, names: finishNames(names, shape) };
      } catch {
        // try the next join type
      } finally {
        made?.history.dispose();
      }
    }
    throw new Error("The shell could not be made at this wall thickness. Try a thinner wall, or shell the body before the fillets and chamfers");
  }

  /**
   * The tool of feature j, copied by `move` (which takes a clone and returns the moved shape), with names marked by
   * `tag`. An extrude up to a face ends each copy on the same face. A cut up to next finds the first material at the place of the copy: the moved tool where the material
   * there matches the original's, the tool through all where nothing lies beyond, and otherwise the first run found
   * anew, whose walls then carry no names.
   */
  private copyTool(j: number, move: (shape: any) => any, turn: (d: V3) => V3, part: () => any | null, tag: (n: string) => string): Named {
    const src = this.cache[j].tool!;
    const copy = move(src.shape.clone());
    const moved: Named = { shape: copy, names: namesFromIndex(copy, namesByIndex(src.shape, src.names), tag) };
    const full = this.cache[j].full;
    const upTo = this.cache[j].upToFace;
    if (full && upTo) {
      // Each copy ends on the same face as the original. A copy that never reaches that face (the face moved with
      // the copies, as the face of a patterned boss does) keeps the moved tool of the original.
      const through = move(full.shape.clone());
      const here = this.boundTool(through, upTo, turn(full.dir));
      through.delete();
      if (!here) return moved;
      copy.delete();
      // The faces of the copy are the faces of the original where the two are alike face for face.
      const a = topoOf(src.shape);
      const b = topoOf(here.shape);
      const alike = a.faces.length === b.faces.length && a.fmeta.every((m, i) => m.type === b.fmeta[i].type && Math.abs(m.area - b.fmeta[i].area) <= 1e-6 * (1 + m.area));
      return { shape: here.shape, names: alike ? namesFromIndex(here.shape, namesByIndex(src.shape, src.names), tag) : new Map() };
    }
    const body = full ? part() : null;
    if (!full || !body) return moved;
    if (src.op === "add") {
      // An add up to next grows at the place of the copy; a copy that meets nothing there is the moved tool.
      const through = move(full.shape.clone());
      const grown = this.growTo(through, body, turn(full.dir));
      through.delete();
      if (!grown) return moved;
      copy.delete();
      const a = topoOf(src.shape);
      const b = topoOf(grown);
      // The walls are as long as the part makes them, so the faces are alike in kind and count, not in area.
      const alike = a.faces.length === b.faces.length && a.fmeta.every((m, i) => m.type === b.fmeta[i].type);
      return { shape: grown, names: alike ? namesFromIndex(grown, namesByIndex(src.shape, src.names), tag) : new Map() };
    }
    const through = move(full.shape.clone());
    const here = this.firstRun(through, body, turn(full.dir));
    if (!here) {
      copy.delete();
      return { shape: through, names: namesFromIndex(through, namesByIndex(full.shape, full.names), tag) };
    }
    through.delete();
    // The same material: the same volume in the same box.
    const v = R.measureVolume(copy);
    const tol = 1e-7 * (1 + this.bodyDiag(body));
    const [a0, a1] = boundsOf(copy);
    const [b0, b1] = boundsOf(here);
    const box = [0, 1, 2].every((i) => Math.abs(a0[i] - b0[i]) <= tol && Math.abs(a1[i] - b1[i]) <= tol);
    if (box && Math.abs(R.measureVolume(here) - v) <= 1e-7 * (1 + Math.abs(v))) {
      here.delete();
      return moved;
    }
    copy.delete();
    return { shape: here, names: new Map() };
  }

  /**
   * The places of the copies of a pattern, as motions of the tool bodies. A linear pattern with a second direction is a
   * grid: the copy in row k2 of column k is named @k.k2 (@k in the first row, as in a pattern of one row). `tools` are
   * the shapes the pattern repeats; a pattern to a sketch measures the middle of the original on them.
   */
  private patternPlacements(f: PatternFeature, features: Feature[], index: number, line: Line | null, line2: Line | null, tools: any[]): Placement[] {
    if (f.kind === "sketch") return this.sketchPlacements(f, features, index, tools);
    const count = Math.round(f.count);
    if (!(count >= 2)) throw new Error("Count must be at least 2");
    const rows = f.kind === "linear" ? Math.max(1, Math.round(f.count2 ?? 1)) : 1;
    if (!Number.isFinite(rows)) throw new Error("The count of the second direction must be a number");
    if (count * rows > 200) throw new Error(rows > 1 ? "A grid is limited to 200 copies" : "Count is limited to 200");
    const axisOf = (a: "x" | "y" | "z" | undefined, l: Line | null): V3 => (l ? unit(l.d) : a === "x" ? [1, 0, 0] : a === "y" ? [0, 1, 0] : [0, 0, 1]);
    const ax = axisOf(f.axis, line);
    const ax2 = axisOf(f.axis2 ?? "y", line2);
    if (rows > 1 && Math.hypot(...cross(ax, ax2)) < 1e-9) throw new Error("The two directions of the grid are parallel");
    if (rows > 1 && !Number.isFinite(f.spacing2 ?? 0)) throw new Error("The spacing of the second direction must be a number");
    const center: V3 = line ? line.p : [0, 0, 0];
    const out: Placement[] = [];
    for (let k2 = 0; k2 < rows; k2++) {
      for (let k = 0; k < count; k++) {
        if (k === 0 && k2 === 0) continue;
        // Evenly spaced over the total angle; a full circle does not repeat the first copy.
        const round = Math.abs(Math.abs(f.spacing) - 360) < 1e-9;
        const angle = f.kind === "linear" ? 0 : (round ? f.spacing / count : f.spacing / (count - 1)) * k;
        const t = add(scale(ax, f.spacing * k), scale(ax2, (f.spacing2 ?? 0) * k2));
        out.push({
          move: (shape) => (f.kind === "linear" ? shape.translate(t[0], t[1], t[2]) : shape.rotate(angle, center, ax)),
          turn: (d) => (f.kind === "linear" ? d : rotateAbout(d, ax, angle)),
          point: (p) => (f.kind === "linear" ? add(p, t) : add(center, rotateAbout(sub(p, center), ax, angle))),
          tag: (n) => (k2 ? `${n}@${k}.${k2}` : `${n}@${k}`),
          circular: f.kind === "circular",
        });
      }
    }
    return out;
  }

  /** The places of a pattern to the centers of the circles of a sketch (see PatternFeature.sketch). */
  private sketchPlacements(f: PatternFeature, features: Feature[], index: number, tools: any[]): Placement[] {
    const k = features.findIndex((g) => g.id === f.sketch);
    const sk = k >= 0 && k < index ? features[k] : null;
    if (!sk || sk.type !== "sketch") throw new Error("Choose the sketch whose circles place the copies");
    const frame = this.cache[k]?.frame;
    if (!frame) throw new Error("The sketch that places the copies has no plane");
    const centers = sk.profiles.flatMap((p) => (p.type === "circle" ? [add(frame.o, add(scale(frame.x, p.x), scale(frame.y, p.y)))] : []));
    if (!centers.length) throw new Error("The sketch that places the copies has no circles: a copy goes to the center of each circle");
    if (centers.length > 200) throw new Error("Count is limited to 200");
    let lo: V3 = [Infinity, Infinity, Infinity];
    let hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const shape of tools) {
      const [a, b] = boundsOf(shape);
      lo = [0, 1, 2].map((i) => Math.min(lo[i], a[i])) as V3;
      hi = [0, 1, 2].map((i) => Math.max(hi[i], b[i])) as V3;
    }
    const middle = scale(add(lo, hi), 0.5);
    const out: Placement[] = [];
    centers.forEach((c, n) => {
      // The move from the middle of the original to the center, in the plane of the sketch.
      const d = sub(c, middle);
      const t = sub(d, scale(frame.n, dot(d, frame.n)));
      if (Math.hypot(...t) < 1e-3) return; // the original stands there
      out.push({ move: (shape) => shape.translate(t[0], t[1], t[2]), turn: (v) => v, point: (p) => add(p, t), tag: (name) => `${name}@${n + 1}`, circular: false });
    });
    return out;
  }

  /**
   * The edges of the fillet or chamfer `f` (feature j) on the part as it stood before the fillet: the middle of each and
   * the names of the two faces that meet there (undefined for a face with no name).
   */
  private edgeOrigins(f: FilletFeature | ChamferFeature, j: number): EdgeOrigin[] {
    const before = j > 0 ? this.cache[j - 1]?.bodies : [];
    if (!before?.length) throw new Error(`${f.name} has no part to round`);
    const part = compoundOf(before);
    if (before.length > 1) this.temps.push(part.shape);
    const found = resolveEdges(part.shape, f.edges, part.names, f.type === "fillet" ? "filleted" : "chamfered");
    const { topo, faces } = namedTopo(part.shape, part.names);
    return found.map((e) => {
      const i = topo.edges.indexOf(e);
      return { mid: topo.emeta[i].m, type: topo.emeta[i].type, len: topo.emeta[i].len, faces: topo.faceOfEdge[i].map((fi) => faces[fi].name) };
    });
  }

  /**
   * The edge of the part that corresponds, in one copy of a pattern, to the edge `o` of the original: of the edges between
   * the faces that the copy names as the original's faces (or, for faces without names, of the edges alike in kind and
   * length), the one nearest to where the motion of the copy takes the middle of the original edge.
   */
  private copyEdge(o: EdgeOrigin, bodies: Body[], place: Placement, owned: (n: string) => boolean, what: string): { k: number; edge: any } {
    const mid = place.point(o.mid);
    const want = o.faces.map((n) => (n === undefined ? undefined : plain(owned(n) ? place.tag(n) : n)));
    const byName = want.length === 2 && want.every((n) => n !== undefined);
    let best: { k: number; edge: any; d: number } | null = null;
    bodies.forEach((b, k) => {
      const { topo, faces } = namedTopo(b.shape, b.names);
      const tol = 1e-4 * (1 + this.bodyDiag(b.shape));
      topo.emeta.forEach((m, i) => {
        if (m.seam) return;
        const d = dist(m.m, mid);
        if (byName) {
          const have = topo.faceOfEdge[i].map((fi) => faces[fi].name);
          if (have.length !== 2 || have.some((n) => n === undefined)) return;
          const [a, c] = have.map((n) => plain(n!));
          if (!((a === want[0] && c === want[1]) || (a === want[1] && c === want[0]))) return;
        } else if (m.type !== o.type || Math.abs(m.len - o.len) > 1e-6 * (1 + o.len) || d > tol) return;
        if (!best || d < best.d) best = { k, edge: topo.edges[i], d };
      });
    });
    if (!best) throw new Error(`The pattern could not round a copy: ${what} has an edge that is not on the geometry the pattern repeats, or that a copy does not have`);
    return best;
  }

  /**
   * What a pattern repeats, in the order of the feature list: the features with a tool body (extrudes, revolves,
   * holes) and the fillets and chamfers on the edges of that geometry. Throws for a source that cannot be repeated.
   */
  private patternParts(f: PatternFeature, features: Feature[], index: number): { j: number; blend: boolean }[] {
    const js = patternSources(f).map((id) => features.findIndex((g) => g.id === id));
    if (js.some((j) => j < 0 || j >= index)) throw new Error("The patterned feature is missing");
    const parts = [...new Set(js)].sort((a, b) => a - b).map((j) => {
      const g = features[j];
      if (g.suppressed) throw new Error(`The pattern repeats ${g.name}, which is suppressed`);
      if (this.cache[j]?.error) throw new Error(`The pattern repeats ${g.name}, which has an error`);
      if (g.type === "fillet" || g.type === "chamfer") {
        if (g.type === "fillet" && g.variable) throw new Error(`${g.name} has a variable radius, which a pattern cannot repeat. Use one radius, or pattern the geometry and round the copies by hand`);
        if (g.type === "chamfer" && g.angle !== undefined && Math.abs(g.angle - 45) > 1e-9 && f.kind === "circular") throw new Error(`${g.name} is a chamfer at an angle, which a circular pattern cannot repeat: the face along which the distance runs differs from copy to copy`);
        return { j, blend: true };
      }
      if (!this.cache[j]?.tool) throw new Error(`The pattern cannot repeat ${g.name}. Choose extrudes, revolves, holes, fillets or chamfers`);
      return { j, blend: false };
    });
    if (!parts.some((p) => !p.blend)) throw new Error("A pattern of fillets or chamfers must also hold the feature that makes their edges, such as the extrude of the boss they round");
    return parts;
  }

  /** Rebuild the part. Features unchanged since the last call are reused from the cache. */
  rebuild(features: Feature[], opts: { mesh?: boolean; upTo?: number; maxTriangles?: number } = {}): BuildResult {
    const t0 = performance.now();
    nameLog = {};
    externalLog = {};
    const list = opts.upTo === undefined ? features : features.slice(0, opts.upTo);
    this.built = list;
    const keys = list.map(featureKey);
    let first = 0;
    while (first < list.length && first < this.cache.length && this.cache[first].key === keys[first]) first++;
    this.invalidateFrom(first);

    for (let i = first; i < list.length; i++) {
      const f = list[i];
      const prev = i > 0 ? this.cache[i - 1] : null;
      const body = prev?.body ?? null;
      const names = prev?.names ?? new Map<number, string>();
      const bodies = prev?.bodies ?? [];
      let entry: CacheEntry = { key: keys[i], body, names, bodies };
      if (!f.suppressed) {
        try {
          entry = this.buildOne(f, list, i, prev);
          entry.key = keys[i];
        } catch (err: any) {
          entry = { key: keys[i], body, names, bodies, error: cleanError(err) };
        }
      }
      // The sheet metal model goes on through the features after it. A cut or a hole square to a panel is a cut in the
      // model too (checked against the solid); any other feature that changes the part makes the model stale, and the
      // flat pattern then refuses.
      if (prev?.model && !entry.model) {
        entry.model = prev.model;
        entry.stale = prev.stale;
        entry.staleBy = prev.staleBy;
        if (!prev.stale && !f.suppressed && !entry.error && !["sketch", "plane", "axis"].includes(f.type)) {
          let next: SheetModel | null = null;
          try {
            next = this.convertCut(f, list, i, prev, entry);
          } catch {
            next = null;
          }
          if (next) entry.model = next;
          else {
            entry.stale = true;
            entry.staleBy = f.name;
          }
        }
      }
      this.cache.push(entry);
    }
    // Only the last entry keeps the bodies joined and side by side.
    for (const e of this.cache.slice(0, -1)) this.dropWhole(e);

    const errors: Record<string, string> = {};
    const frames: Record<string, Frame> = {};
    const axes: Record<string, Line> = {};
    const marks: Record<string, FilletMark[]> = {};
    const short: Record<string, number> = {};
    const threads: Record<string, ThreadGeom> = {};
    // Frames and axes are reported where the part ends up: moved with the part by each Orient later in the list.
    // Rolled back above an Orient, the part stays where that Orient put the part when last built.
    const view: Place[] = [];
    for (const g of features.slice(list.length)) if ((g.type === "orient" || (g.type === "move" && !g.copy)) && !g.suppressed && this.placed.has(g.id)) view.push(this.placed.get(g.id)!);
    const later: Place[][] = [];
    for (let i = list.length - 1, after: Place[] = view; i >= 0; i--) {
      later[i] = after;
      const e = this.cache[i];
      if (e.place && !list[i].suppressed && !e.error) after = [e.place, ...after];
    }
    this.textList = [];
    list.forEach((f, i) => {
      const e = this.cache[i];
      const moves = later[i];
      if (e.error) errors[f.id] = e.error;
      if (e.frame) frames[f.id] = placeFrame(e.frame, moves);
      if (f.type === "extrude" && !f.suppressed && !e.error && e.tool) {
        const mark = this.textMark(f, list, e.tool.shape, moves);
        if (mark) this.textList.push(mark);
      }
      if (e.marks) marks[f.id] = e.marks.map((m) => ({ ...m, at: placePoint(m.at, moves) }));
      if (e.short && !e.error) short[f.id] = e.short;
      if (e.thread && !f.suppressed && !e.error) threads[f.id] = moves.length ? { ...e.thread, p0: placePoint(e.thread.p0, moves), p1: placePoint(e.thread.p1, moves) } : e.thread;
      if (e.axis) axes[f.id] = moves.length ? { p: placePoint(e.axis.p, moves), d: placeDir(e.axis.d, moves) } : e.axis;
    });

    const result0: Partial<BuildResult> = {};
    // The body as shown: moved by the Orients above the rollback, if any.
    this.moved?.delete?.();
    this.moved = null;
    const whole = this.whole;
    let body = whole?.shape ?? null;
    let names = whole?.names ?? new Map<number, string>();
    const last = this.cache[this.cache.length - 1];
    const many = !!last && last.bodies.length > 1;
    if (this.cache.some((e) => e.bodies.length > 1)) result0.bodiesBefore = Object.fromEntries(list.map((f, i) => [f.id, i > 0 ? this.cache[i - 1].bodies.map((b) => b.id) : []]));
    if (many) {
      // The faces of each body, by their place in the faces of the part (moving the part keeps the order).
      const at = new Map(topoOf(body).hashes.map((h, i) => [h, i]));
      result0.bodies = last.bodies.map((b) => ({ id: b.id, faces: topoOf(b.shape).hashes.flatMap((h) => (at.has(h) ? [at.get(h)!] : [])) }));
    }
    if (body && view.length) {
      const byIndex = namesByIndex(body, names);
      let shown: any = body.clone();
      for (const pl of view) {
        for (const t of pl.turns) shown = shown.rotate(t.angle, [0, 0, 0], t.axis);
        shown = shown.translate(...pl.shift);
      }
      this.moved = body = shown;
      names = namesFromIndex(shown, byIndex);
    }
    const result: BuildResult = {
      ...result0,
      mesh: null,
      faces: [],
      edges: [],
      errors,
      frames,
      marks,
      ...(Object.keys(short).length ? { short } : {}),
      axes,
      ...(Object.keys(threads).length ? { threads } : {}),
      volume: 0,
      area: 0,
      bbox: null,
      centerOfMass: null,
      valid: true,
      ms: 0,
      rebuiltFrom: first,
    };
    if (view.length) result.view = view;
    if (Object.keys(nameLog).length) result.names = nameLog;
    if (Object.keys(externalLog).length) result.externals = externalLog;
    if (body) {
      // A part that is only an imported solid (one of many in an assembly) takes the quick box of the native
      // kernel: the exact box of free-form faces costs more than everything else in the build.
      // A part from another program's file stays an imported solid with the Orient that lays the solid on the ground.
      const importOnly = features.some((g) => g.type === "import") && features.every((g) => g.type === "import" || g.type === "orient");
      const [bmin, bmax] = importOnly && body.quickBox ? (body.quickBox.bounds as [V3, V3]) : boundsOf(body);
      result.bbox = { min: [...bmin] as V3, max: [...bmax] as V3 };
      const named = namedTopo(body, names);
      // A surface body (an imported file of surfaces) encloses nothing: the volume is none, whatever the kernel sums up.
      const surface = importOnly && features.every((g) => g.type !== "import" || this.imports.get(hashText(g.data))?.surface);
      if (surface) result.surface = true;
      // With more than one body, the mass and the check are of the bodies joined (where two overlap, they count once).
      const solid = many ? this.body : body;
      result.volume = surface ? 0 : R.measureVolume(solid);
      // The area of the solid is the sum of the areas of its faces, which the face list already holds.
      result.area = named.faces.reduce((sum, f) => sum + f.area, 0);
      try {
        const props = R.measureShapeVolumeProperties(solid);
        result.centerOfMass = many && view.length ? placePoint(props.centerOfMass, view) : props.centerOfMass;
        props.delete?.();
      } catch {
        result.centerOfMass = null;
      }
      const placer = many && view.length ? (p: V3) => placePoint(p, view) : undefined;
      result.valid = isValidShape(solid);
      result.faces = named.faces;
      result.edges = named.edges;
      if (opts.mesh !== false) {
        const diag = dist(bmin, bmax);
        if (!opts.maxTriangles) result.mesh = tessellate(body, diag);
        else {
          // With a limit (a part among many in an assembly) the coarsest mesh comes first, because a mesh that
          // is thrown away costs as much as one that is kept: a screw with a modeled thread takes ten seconds
          // at each setting and stays over the limit at all of them. The count of the coarse mesh then says
          // whether a finer one will fit, and at most one finer mesh is made.
          result.mesh = tessellate(body, diag, 5);
          const n = result.mesh.indices.length / 3;
          const finer = n * 4 <= opts.maxTriangles ? 1 : n * 2 <= opts.maxTriangles ? 2.5 : 0;
          if (finer) {
            const mesh = tessellate(body, diag, finer);
            if (mesh.indices.length / 3 <= opts.maxTriangles) result.mesh = mesh;
          }
        }
        // The inertia comes from the mesh shown, scaled to the exact volume: a second, finer mesh made each rebuild
        // several times slower (the thruster of Make a Part: 9 s to 2 min). On curved faces the mesh shown gives the
        // principal moments to approximately 1e-4 (5e-4 on the thruster), and a part among many, with its coarser
        // mesh, to a few tenths of a percent.
        if (!surface) result.inertia = inertiaOfMesh(result.mesh, result.volume, placer);
        // The quick box bounds the control points of free-form faces, which can lie far outside the part (three
        // times the width of a turned part from a SolidWorks file). The points of the mesh lie on the faces: their
        // box, kept inside the quick box, is the box of the part to within the tolerance of the mesh, and exact
        // where the extremes lie on flat faces.
        if (importOnly && result.mesh) result.bbox = meshBox(result.mesh.positions, { min: [...bmin] as V3, max: [...bmax] as V3 });
      }
    }
    result.ms = performance.now() - t0;
    return result;
  }

  /**
   * The folded solid of a sheet metal model: each panel a prism of its shapes less its clips and the cuts, each bend a
   * cylindrical segment, the pieces joined. With `flat` the panels and the strips lie unfolded, in the flat of the model.
   */
  buildSheetSolid(model: SheetModel, id: string, flat = false, tally?: number[]): Named {
    const { t } = model.set;
    const folds = foldsOf(model);
    const FLAT: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
    const tol = 1e-6;
    const owned: any[] = [];
    const named = (shape: any, pid: string, F: Frame, profiles: Profile[]): Named => ({ shape, names: this.nameTool(shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, pid, F, F.o, -t, profiles, size)) });
    const none = (shape: any): Named => ({ shape, names: new Map() });
    const sub = (a: Named, tool: Named): Named => {
      if (!boxesMeet(a.shape, tool.shape, tol)) {
        tool.shape.delete?.();
        return a;
      }
      const r = boolean(a, tool, "cut");
      a.shape.delete?.();
      tool.shape.delete?.();
      return r;
    };
    const join0 = (a: Named | null, b: Named): Named => {
      if (!a) return b;
      const r = boolean(a, b, "add");
      a.shape.delete?.();
      b.shape.delete?.();
      return r;
    };
    /** Pieces of the sheet, joined; the tally keeps the volume of each. */
    const join = (a: Named | null, b: Named): Named => {
      if (tally) tally.push(R.measureVolume(b.shape));
      return join0(a, b);
    };
    /** A region of the flat, as a prism through the thickness of the panel. */
    const regionTool = (shapes: Profile[], F: Frame): Named => none(sketchDrawing(shapes).sketchOnPlane(makePlane({ ...F, o: add(F.o, F.n) })).extrude(-(t + 2)));
    /** The staircase of wedges that a region takes out of a strip, as one solid. */
    const wedgeTool = (b: SBend, shapes: Profile[], F: Frame): Named | null => {
      const loops = loopsOf(shapes);
      const bp = bendPlace(model.set, b, F);
      const step = Math.max(b.len / 60, (b.len * (3 * Math.PI) / 180) / b.angle);
      const sec: Frame = { o: [0, 0, 0], x: bp.m3, y: bp.n3, n: cross(bp.m3, bp.n3) };
      let acc: Named | null = null;
      for (const w of stripWedges(b, loops, step)) {
        const a0 = (w.z0 / b.len) * b.angle * bp.sigma;
        const a1 = (w.z1 / b.len) * b.angle * bp.sigma;
        const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 6)));
        const far = ((b.r ?? model.set.r) + t + 1) / Math.cos(Math.abs(a1 - a0) / n / 2);
        const c: V2 = [0, bp.sigma * bp.rA];
        const pts: V2[] = [c];
        for (let k = 0; k <= n; k++) {
          const ang = a0 + ((a1 - a0) * k) / n;
          // The direction from the center to side A at the start of the bend is (0, -sigma), turned by ang.
          const u: V2 = [Math.sin(ang) * bp.sigma, -Math.cos(ang) * bp.sigma];
          pts.push([c[0] + far * u[0], c[1] + far * u[1]]);
        }
        for (const [sa, sb] of w.spans) {
          const F2: Frame = { ...sec, o: bp.at(sb) };
          let pen: any = R.draw(pts[0]);
          for (let k = 1; k < pts.length; k++) pen = pen.lineTo(pts[k]);
          acc = join0(acc, none(pen.close().sketchOnPlane(makePlane(F2)).extrude(sb - sa)));
        }
      }
      return acc;
    };
    // The half-space beyond the plane of a miter, vertical to the parent panel, as a big prism.
    let big = 100;
    for (const pn of model.panels) for (const lp of loopsOf(pn.shapes)) for (const q of lp) big = Math.max(big, 4 * Math.hypot(q[0], q[1]));
    for (const b of model.bends) big += 4 * (b.len + (b.flange?.wall ?? 0));
    const miterTool = (b: SBend, me: { c: V2; nu: V2 }): Named => {
      const Fp = folds.get(b.parent)!;
      const pv: V2 = [-me.nu[1], me.nu[0]];
      const pt = (u: number, v: number): V2 => [me.c[0] + pv[0] * u + me.nu[0] * v, me.c[1] + pv[1] * u + me.nu[1] * v];
      const region: Profile = { type: "poly", pts: [pt(-big, 0), pt(big, 0), pt(big, big), pt(-big, big)] };
      return none(sketchDrawing([region]).sketchOnPlane(makePlane({ ...Fp, o: add(Fp.o, scale(Fp.n, big)) })).extrude(-2 * big));
    };
    let acc: Named | null = null;
    // Panels.
    for (const pn of model.panels) {
      const F = flat ? FLAT : folds.get(pn.id);
      if (!F) throw new Error("A panel of the sheet is not joined to the others");
      // The wall of a mitered flange is cut at the planes of its miters in the folded solid, and at the seam of its neutral surface in the flat.
      const mb = flat ? undefined : model.bends.find((q) => q.child === pn.id && q.miter?.length);
      const shapes = mb ? [flangeRect(mb)] : pn.shapes;
      let piece = named(unify(sketchDrawing(shapes).sketchOnPlane(makePlane(F)).extrude(-t)), pn.id, F, shapes);
      if (mb) for (const me of mb.miter!) piece = sub(piece, miterTool(mb, me));
      // A clip left empty is a relief that a closed corner filled in.
      for (const c of pn.clips) if (c.length) piece = sub(piece, regionTool(c, F));
      for (const c of model.cuts) piece = sub(piece, regionTool(c, F));
      acc = join(acc, piece);
    }
    // Bends.
    for (const b of model.bends) {
      const F = flat ? FLAT : folds.get(b.parent)!;
      const masked = !!b.mask && !coversStrip(b, b.mask.shapes, b.mask.clips) && (flat || !b.miter?.length);
      let strip: Named;
      if (flat) {
        const rect = [stripRect(b)];
        strip = none(unify(sketchDrawing(rect).sketchOnPlane(makePlane(FLAT)).extrude(-t)));
      } else {
        const bp = bendPlace(model.set, b, F);
        const sg = bp.sigma;
        const C: V2 = [0, sg * bp.rA];
        const phi = sg * b.angle;
        const turn = (v: V2): V2 => [C[0] + (v[0] - C[0]) * Math.cos(phi) - (v[1] - C[1]) * Math.sin(phi), C[1] + (v[0] - C[0]) * Math.sin(phi) + (v[1] - C[1]) * Math.cos(phi)];
        const A0: V2 = [0, 0];
        const B0: V2 = [0, -t];
        const bu = sg * Math.tan(b.angle / 4);
        const outline: Profile = { type: "poly", pts: [A0, turn(A0), turn(B0), B0], bulge: [bu, 0, -bu, 0] };
        const sec: Frame = { o: bp.at(b.s1), x: bp.m3, y: bp.n3, n: cross(bp.m3, bp.n3) };
        const shape = unify(sketchDrawing([outline]).sketchOnPlane(makePlane(sec)).extrude(b.s1 - b.s0));
        strip = { shape, names: this.nameTool(shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, b.id, sec, sec.o, b.s1 - b.s0, [outline], size)) };
      }
      if (!flat && b.miter) for (const me of b.miter) strip = sub(strip, miterTool(b, me));
      const cutWith = (shapes: Profile[]): void => {
        if (flat) {
          strip = sub(strip, regionTool(shapes, FLAT));
          return;
        }
        const w = wedgeTool(b, shapes, F);
        if (w) strip = sub(strip, w);
      };
      if (masked && b.mask) {
        if (flat) {
          const keep = regionTool(b.mask.shapes, FLAT);
          const outside = sub({ shape: strip.shape.clone(), names: strip.names }, keep);
          strip = sub(strip, outside);
        } else {
          const w = wedgeTool(b, b.mask.shapes, F);
          if (w) {
            const outside = sub({ shape: strip.shape.clone(), names: strip.names }, w);
            strip = sub(strip, outside);
          }
        }
        for (const c of b.mask.clips) cutWith(c);
      }
      for (const c of model.cuts) cutWith(c);
      acc = join(acc, strip);
    }
    void owned;
    if (!acc) throw new Error("The sheet has no panel");
    acc.shape = unify(acc.shape);
    return acc;
  }

  /**
   * A hole or an extrude cut made after the sheet metal features, as a cut of the model, when it goes through a panel square
   * to the panel. The cut is accepted only if the model with the cut has the volume of the solid the feature made.
   */
  private convertCut(f: Feature, list: Feature[], index: number, prev: CacheEntry, entry: CacheEntry): SheetModel | null {
    const model = prev.model!;
    if (!prev.body || !entry.body || entry.bodies.length !== 1 || prev.bodies.length !== 1) return null;
    let frame: Frame;
    let profiles: Profile[];
    if (f.type === "extrude" && f.op === "cut" && !f.along && !f.upTo && !f.upToNext) {
      const j = list.findIndex((g) => g.id === f.sketch);
      const stored = list[j] as SketchFeature;
      const fr = j >= 0 && j < index ? this.cache[j]?.frame : undefined;
      if (!fr) return null;
      frame = fr;
      profiles = solvedProfiles(this.cache[j].profiles ? { ...stored, profiles: this.cache[j].profiles! } : stored);
    } else if (f.type === "hole" && f.positions.length && !isSlot(f) && (f.throughAll || f.depth >= model.set.t)) {
      let sig: FaceSig = f.face;
      if (!f.fromPlane) {
        const hit = locateFace(prev.body, f.face, prev.names).found;
        if (!hit) return null;
        sig = { c: hit.meta.c, n: hit.meta.n, x: f.face.x };
      }
      frame = frameOf({ kind: "face", sig });
      // A counterbore or a countersink is cut through at its through diameter: the flat has the hole as it goes through.
      profiles = f.positions.map(([u, v]) => ({ type: "circle", x: u, y: v, r: f.diameter / 2 }) as Profile);
    } else return null;
    const next = addCut(model, { frame, profiles });
    // A counterbore or a countersink takes more than the through hole: the solid may be lighter by that much, per hole.
    let extra = 0;
    if (f.type === "hole") {
      const t = model.set.t;
      const d = f.diameter;
      if (f.kind === "counterbore" && f.cboreDia && f.cboreDepth) extra = (Math.PI / 4) * Math.max(0, f.cboreDia ** 2 - d * d) * Math.min(f.cboreDepth, t);
      else if (f.kind === "countersink" && f.cskDia) extra = (Math.PI / 4) * Math.max(0, f.cskDia ** 2 - d * d) * t;
      extra *= f.positions.length;
    }
    const solid = this.buildSheetSolid(next, f.id);
    try {
      const a = R.measureVolume(solid.shape);
      const b = R.measureVolume(entry.body);
      const tol = 1e-4 * b + 1e-9;
      return a - b >= -tol && a - b <= extra + tol ? next : null;
    } finally {
      solid.shape.delete?.();
    }
  }

  /** Throws if features after the sheet metal features changed the part in a way the flat pattern cannot follow. */
  private flatRefusal(): void {
    const last = this.cache[this.cache.length - 1];
    if (last?.stale) throw new Error(`The flat pattern cannot follow ${last.staleBy}, which changes the sheet in a way the flat pattern cannot show. Make the cut with Sheet Cut, with a Hole or with an Extrude Cut square to a panel, or suppress ${last.staleBy}`);
  }

  /** The flat pattern of a sheet metal model: the outline of the flat sheet, the bend lines and the bend notes. */
  flatPatternOf(model: SheetModel): FlatPattern {
    const solid = this.buildSheetSolid(model, "flat", true);
    const pieces: { hash: number; prim: Prim }[] = [];
    const FLAT: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
    for (const face of solid.shape.faces as any[]) {
      if (face.geomType !== "PLANE") continue;
      const nrm = vec(face.normalAt());
      const c = vec(face.center);
      if (nrm[2] < 1 - 1e-6 || Math.abs(c[2]) > 1e-6) continue;
      for (const e of face.edges as any[]) pieces.push({ hash: e.hashCode, prim: edgePrim(e, FLAT) });
    }
    solid.shape.delete?.();
    const count = new Map<number, number>();
    for (const q of pieces) count.set(q.hash, (count.get(q.hash) ?? 0) + 1);
    const outline = joinLines(pieces.filter((q) => count.get(q.hash) === 1).map((q) => ({ ...q.prim, layer: "OUTLINE" })));
    if (!outline.length) throw new Error("The flat pattern found no face of the sheet");
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const q of outline) {
      for (const [a, b] of primSegments(q as Prim)) {
        x0 = Math.min(x0, a[0], b[0]);
        x1 = Math.max(x1, a[0], b[0]);
        y0 = Math.min(y0, a[1], b[1]);
        y1 = Math.max(y1, a[1], b[1]);
      }
    }
    const marks: SheetPrim[] = [];
    const bends: FlatPattern["bends"] = [];
    const labels: { n: number; at: V2 }[] = [];
    const rnd = (v: number): number => Math.round(v * 100) / 100;
    const lines = bendLines(model);
    model.bends.forEach((mb, bi) => {
      const own = lines.filter((q) => q.bend === bi);
      if (!own.length) return;
      const degs = Math.round(((mb.angle * 180) / Math.PI) * 10) / 10;
      bends.push({ angle: degs, up: mb.up, r: mb.r ?? model.set.r });
      const first = own[0];
      labels.push({ n: bends.length, at: [(first.a[0] + first.b[0]) / 2 - x0, (first.a[1] + first.b[1]) / 2 - y0] });
      for (const b of own) marks.push({ t: "line", a: b.a, b: b.b, layer: "BEND" });
      // The note goes on the longest stretch of the bend line.
      const lenOf = (q: { a: V2; b: V2 }) => Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]);
      const b = own.reduce((x, y) => (lenOf(y) > lenOf(x) ? y : x));
      const hh = lenOf(b);
      const th = Math.max(0.5, Math.min(2.5, 0.07 * hh));
      const mid: V2 = [(b.a[0] + b.b[0]) / 2, (b.a[1] + b.b[1]) / 2];
      const rot = (Math.atan2(b.b[1] - b.a[1], b.b[0] - b.a[0]) * 180) / Math.PI;
      const nx = -(b.b[1] - b.a[1]) / (hh || 1);
      const ny = (b.b[0] - b.a[0]) / (hh || 1);
      marks.push({ t: "text", p: [mid[0] + 0.4 * th * nx, mid[1] + 0.4 * th * ny], h: th, s: `${mb.up ? "UP" : "DOWN"} ${degs}° R${rnd(mb.r ?? model.set.r)}`, rot, align: "c", layer: "NOTES" });
    });
    return { prims: [...outline, ...marks].map((q) => shiftPrim(q, -x0, -y0)), w: x1 - x0, h: y1 - y0, bends, labels, thickness: model.set.t };
  }

  /**
   * The sheet metal check: the limits set on the sheet, the parts of the flat that overlap, and flanges that fold into
   * the part. Returns the messages.
   */
  sheetCheck(material?: string): string[] {
    const last = this.cache[this.cache.length - 1];
    if (!last?.model) throw new Error("The part has no sheet metal feature");
    this.flatRefusal();
    const base = this.built.find((g) => g.type === "sheet" && !g.suppressed);
    const limits = base?.type === "sheet" ? (base.limits ?? {}) : {};
    const name = (id: string): string => this.built.find((g) => g.id === id.split("#")[0])?.name ?? id;
    const out = checkModel(last.model, limits, name, material).map((q) => q.text);
    // A flange that folds into the part: the folded pieces together weigh more than the solid they make.
    const tally: number[] = [];
    const solid = this.buildSheetSolid(last.model, "check", false, tally);
    try {
      const whole = R.measureVolume(solid.shape);
      const sum = tally.reduce((a, b) => a + b, 0);
      if (sum - whole > 1e-4 * whole + 1e-6) out.push("A flange folds into the part: the folded pieces overlap by " + String(Math.round((sum - whole) * 100) / 100) + " mm³");
    } finally {
      solid.shape.delete?.();
    }
    return out;
  }

  /** The flat pattern from the sheet metal model of the part (all of the features, including those the old reading cannot see). */
  flatPatternModel(): FlatPattern {
    const last = this.cache[this.cache.length - 1];
    if (!last?.model) throw new Error("The part has no sheet metal feature");
    this.flatRefusal();
    return this.flatPatternOf(last.model);
  }

  /** The sheet metal part laid flat as a solid (side A up, the flat sheet in the XY plane), as a result the view can show. */
  flatResult(): BuildResult {
    const last = this.cache[this.cache.length - 1];
    if (!last?.model) throw new Error("The part has no sheet metal feature");
    this.flatRefusal();
    const solid = this.buildSheetSolid(last.model, "flat", true);
    try {
      const shape = solid.shape;
      const [bmin, bmax] = boundsOf(shape);
      const named = namedTopo(shape, solid.names);
      return {
        mesh: tessellate(shape, dist(bmin, bmax)),
        faces: named.faces,
        edges: named.edges,
        errors: {},
        frames: {},
        axes: {},
        volume: R.measureVolume(shape),
        area: named.faces.reduce((sum, f) => sum + f.area, 0),
        bbox: { min: [...bmin] as V3, max: [...bmax] as V3 },
        centerOfMass: null,
        valid: true,
        ms: 0,
        rebuiltFrom: 0,
      };
    } finally {
      // The view keeps the mesh, which holds copies of the numbers.
      solid.shape.delete?.();
    }
  }

  /**
   * The flat pattern of the one sheet metal feature of the part, from the solid as built, with the holes and cuts made
   * after the bends.
   */
  flatPattern(): FlatPattern {
    const list = this.built;
    const at = list.flatMap((f, i) => (f.type === "sheet" && !f.suppressed ? [i] : []));
    if (!at.length) throw new Error("The part has no sheet metal feature");
    if (at.length > 1) throw new Error("The part has more than one sheet metal feature. A flat pattern needs exactly one");
    const e = this.cache[at[0]];
    if (!e?.sheet) throw new Error(e?.error ?? "The sheet metal feature has an error");
    return this.flatPatternModel();
  }

  /**
   * The text of an extrude whose profile holds text: the words, the box round each letter from the profile plane to
   * the far end of the extrusion, and where the part ends up after the Orients that follow (`moves`). Null when the
   * profile holds no text.
   */
  private textMark(f: ExtrudeFeature, list: Feature[], tool: any, moves: Place[]): TextMark | null {
    const j = list.findIndex((g) => g.id === f.sketch);
    const frame = j >= 0 ? this.cache[j]?.frame : undefined;
    if (!frame) return null;
    const sk = list[j] as SketchFeature;
    const texts = (this.cache[j].profiles ?? sk.profiles).filter((p): p is Extract<Profile, { type: "text" }> => p.type === "text");
    if (!texts.length) return null;
    // The reach of the extrusion along the normal of the profile plane, from the box of what it cut or added.
    let t0 = Infinity;
    let t1 = -Infinity;
    try {
      const [lo, hi] = boundsOf(tool);
      for (const x of [lo[0], hi[0]])
        for (const y of [lo[1], hi[1]])
          for (const z of [lo[2], hi[2]]) {
            const t = (x - frame.o[0]) * frame.n[0] + (y - frame.o[1]) * frame.n[1] + (z - frame.o[2]) * frame.n[2];
            t0 = Math.min(t0, t);
            t1 = Math.max(t1, t);
          }
    } catch {
      return null;
    }
    if (!(t1 > t0)) return null;
    const boxes: TextMark["boxes"] = [];
    for (const p of texts) {
      const r = ((p.rot ?? 0) * Math.PI) / 180;
      // Along the line of text and across the line, in the profile plane.
      const u: V2 = [Math.cos(r), Math.sin(r)];
      const w: V2 = [-Math.sin(r), Math.cos(r)];
      for (const letter of textContours(p)) {
        const pts = letter.flatMap((c) => flatten(c, 8));
        if (!pts.length) continue;
        const su = pts.map((q) => q[0] * u[0] + q[1] * u[1]);
        const sw = pts.map((q) => q[0] * w[0] + q[1] * w[1]);
        const [u0, u1, w0, w1] = [Math.min(...su), Math.max(...su), Math.min(...sw), Math.max(...sw)];
        const corner = add(toWorld(frame, [u0 * u[0] + w0 * w[0], u0 * u[1] + w0 * w[1]]), scale(frame.n, t0));
        const along = scale(add(scale(frame.x, u[0]), scale(frame.y, u[1])), u1 - u0);
        const across = scale(add(scale(frame.x, w[0]), scale(frame.y, w[1])), w1 - w0);
        boxes.push({ o: placePoint(corner, moves), e: [placeDir(along, moves), placeDir(across, moves), placeDir(scale(frame.n, t1 - t0), moves)] });
      }
    }
    const depth = f.throughAll ? null : f.upToFace || f.upToNext ? Math.round((t1 - t0) * 1e4) / 1e4 : f.distance + (f.distance2 ?? 0);
    return { id: f.id, text: texts.map((p) => p.text).join(" "), size: texts[0].size, depth, op: f.op, n: placeDir(frame.n, moves), boxes };
  }

  /** Round holes found in the current body from its geometry (see recognize.ts). */
  recognizeHoles(): RecognizedHole[] {
    const body = this.shownBody;
    if (!body) return [];
    const mesh = tessellate(body, this.bodyDiag(body));
    const names = this.namesOn(body);
    return recognizeHoles(body, (q) => pointInMesh(mesh.positions, mesh.indices, q), (h) => names.get(h));
  }

  /** The names of the faces of the part as shown, or of a moved copy of the part: a motion keeps the order of the faces. */
  namesOn(body: any): Names {
    const w = this.whole;
    if (!w) return new Map();
    return body === w.shape ? w.names : namesFromIndex(body, namesByIndex(w.shape, w.names));
  }

  exportSTEP(): Blob {
    if (!this.shownBody) throw new Error("Nothing to export");
    return this.shownBody.blobSTEP();
  }

  /** The solid as an IGES file (native kernel only). */
  exportIGES(): Blob {
    if (!this.shownBody) throw new Error("Nothing to export");
    if (typeof R.exportIGES !== "function") throw new Error(NO_IGES);
    return R.exportIGES([{ shape: this.shownBody }]);
  }

  /**
   * The mesh for a 3D print: finer on curved faces than the mesh on screen (flat faces are exact either way).
   * The facets stay within 0.01 mm of the true surface and turn by at most 0.05 rad from one to the next.
   */
  printMesh(fits: FitCut[] = [], up?: { dir: V3; limit: number }): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
    const built = this.moved ?? this.body;
    if (!built) throw new Error("There is no solid to print");
    const solid = fits.length ? loosenFits(built, fits, up) : built;
    try {
      const m = solid.mesh({ tolerance: 0.01, angularTolerance: 0.05 });
      return { positions: new Float32Array(m.vertices), normals: new Float32Array(m.normals), indices: new Uint32Array(m.triangles) };
    } finally {
      if (solid !== built) solid.delete?.();
    }
  }

  /** The volume of the solid as built, with the fits loosened (tests). */
  printVolume(fits: FitCut[] = [], up?: { dir: V3; limit: number }): number {
    const built = this.moved ?? this.body;
    if (!built) return 0;
    const solid = fits.length ? loosenFits(built, fits, up) : built;
    const v = R.measureVolume(solid);
    if (solid !== built) solid.delete?.();
    return v;
  }

  exportSTL(): Blob {
    const solid = this.moved ?? this.body;
    if (!solid) throw new Error("Nothing to export");
    const diag = this.bodyDiag(solid);
    return solid.blobSTL({ binary: true, tolerance: diag * 2e-4, angularTolerance: 0.1 });
  }

  dispose(): void {
    this.moved?.delete?.();
    this.moved = null;
    this.invalidateFrom(0);
  }
}

/**
 * Solids already read from STEP text, by the hash of the text (native kernel only, where a solid is not freed
 * by hand). Splitting an assembly file reads every solid once; the parts made from the pieces find their solid
 * here and are not read again from their text.
 */
const sharedImports = new Map<string, any>();
export function shareImport(text: string, shape: any): void {
  if (K.native) sharedImports.set(hashText(text), shape);
}
export function forgetSharedImports(): void {
  sharedImports.clear();
}

export function isValidShape(shape: any): boolean {
  try {
    return K.isValid(shape);
  } catch {
    return true; // checker unavailable in this build
  }
}

/** Inertia tensor about the center of mass for a density of one, from a mesh, scaled by the exact volume over the mesh volume. */
function inertiaOfMesh(mesh: MeshData, volume: number, place?: (p: V3) => V3): Tensor6 | undefined {
  const r = meshInertia(mesh.positions, mesh.indices, place);
  if (!r) return undefined;
  const k = volume > 0 && Math.abs(volume / r.volume - 1) < 0.05 ? volume / r.volume : 1;
  return r.tensor.map((x) => x * k) as Tensor6;
}

/** The box of the points of a mesh, kept inside `outer`; `outer` itself when the mesh has no points. */
export function meshBox(positions: ArrayLike<number>, outer: { min: V3; max: V3 }): { min: V3; max: V3 } {
  if (positions.length < 3) return outer;
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  for (let k = 0; k < 3; k++) {
    min[k] = Math.max(min[k], outer.min[k]);
    max[k] = Math.min(max[k], outer.max[k]);
  }
  return { min, max };
}

export function tessellate(shape: any, diag: number, coarse = 1): MeshData {
  // `coarse` above 1 gives a lighter mesh (for a detailed part shown small among many in an assembly).
  const tolerance = Math.max(diag * 2e-4, 1e-4) * coarse;
  const opts = { tolerance, angularTolerance: Math.min(0.1 * coarse, 0.6) };
  const m = shape.mesh(opts);
  const e = shape.meshEdges(opts);
  return {
    positions: new Float32Array(m.vertices),
    normals: new Float32Array(m.normals),
    indices: new Uint32Array(m.triangles),
    faceGroups: m.faceGroups,
    lines: new Float32Array(e.lines),
    edgeGroups: e.edgeGroups,
  };
}

function cleanError(err: any): string {
  if (typeof err === "number") {
    const msg = K.failureMessage(err);
    return msg ? `Geometry kernel error: ${msg}` : "The geometry kernel could not build this feature";
  }
  const msg = String(err?.message ?? err);
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
}

export { cross, norm };
