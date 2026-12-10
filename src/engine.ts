// Mill geometry engine: turns a feature list into a solid, a display mesh and metadata.
// Pure module (no DOM); it runs in a web worker in the app and directly in Node for tests.
// The caller must have initialized OpenCASCADE and called replicad's setOC() first.

import { solvedProfiles } from "./sketchdims.ts";
import { refKey } from "./refkey.ts";
import { filletLaws } from "./varfillet.ts";
import { pointInMesh, recognizeHoles } from "./recognize.ts";
import type { RecognizedHole } from "./recognize.ts";
import { K, R } from "./kernel/index.ts";
import { splineCurve } from "./spline.ts";
import type {
  AdjFace,
  FilletMark,
  AxisRef,
  EdgeSig,
  ExtrudeFeature,
  FaceSig,
  Feature,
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
  V2,
  V3,
} from "./model.ts";
import { MISSING_GEOMETRY, add, builtShapes, projectEdge, sweepSpine, toWorld, bulgeMid, cornerRadius, cross, dist, frameOf, norm, orientTurn, placeDir, placeFrame, placePoint, polySegments, profileDepths, rotateAbout, scale, sub, turnedFrame, unit } from "./model.ts";
import type { Place } from "./model.ts";
import { resolveEdges as resolveEdgeRefs, resolveFace as resolveFaceRef, resolvePlane } from "./match.ts";
import type { Hit } from "./match.ts";
import { holeToolProfile } from "./holes.ts";
import { letterDepths, textContours } from "./text.ts";
import type { TextContour } from "./text.ts";
import { flatPattern, sheetSection } from "./sheetmetal.ts";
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
  faces: FaceMeta[];
  edges: EdgeMeta[];
  errors: Record<string, string>;
  frames: Record<string, Frame>;
  /** The lines of the reference axes, by feature id. */
  axes: Record<string, Line>;
  /** For a variable fillet, by feature id: the vertices of its edges and the radius at each, where the part is shown. */
  marks?: Record<string, FilletMark[]>;
  volume: number;
  /** True for a surface body: faces that enclose no volume (a file of surfaces). Volume and mass do not apply. */
  surface?: boolean;
  area: number;
  bbox: { min: V3; max: V3 } | null;
  centerOfMass: V3 | null;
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

interface CacheEntry {
  key: string;
  body: any | null;
  /** Face names of `body`. */
  names: Names;
  tool?: { shape: any; op: "add" | "cut"; names: Names };
  /**
   * For a cut or holes up to next, or an add up to next: the tool through all and the way the cut runs. A copy made by a pattern or a mirror
   * finds the first material at its own place.
   */
  full?: { shape: any; names: Names; dir: V3 };
  /** For an extrude up to a face: the face's surface, extended, that a copy made by a pattern or a mirror ends on too. */
  upToFace?: any;
  frame?: Frame;
  /** For a reference axis: a point on the line and the direction of the line. */
  axis?: Line;
  /** For a sketch with projected edges: its shapes with those edges redrawn from the body. */
  profiles?: Profile[];
  /** For a sheet metal feature: what its flat pattern needs. */
  sheet?: SheetInfo;
  /** For a variable fillet: its vertices and the radius at each. */
  marks?: FilletMark[];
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

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** How much smaller (mm) a fillet or chamfer is built when, at its full size, it would take a whole face. */
export const FULL_ROUND = 5e-4;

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

/** Combine the profiles of a sketch into one drawing; nested profiles become holes. */
export function sketchDrawing(all: Profile[]): any {
  const built = builtShapes(all);
  // A path that does not close would silently lose material, so the open ends are an error.
  if (built.problems.length) throw new Error(`The profile has ${built.problems.join(" and ")}. Close or trim the path`);
  const profiles: Profile[] = built.shapes.map((b) => b.profile);
  if (profiles.length === 0) throw new Error(all.length ? "The profile holds construction shapes only, so there is no outline to build" : "The profile is empty");
  const depths = profileDepths(profiles);
  const order = profiles.map((_, i) => i).sort((i, j) => depths[i] - depths[j]);
  let result: any = null;
  for (const i of order) {
    const d = profileDrawing(profiles[i]);
    if (result === null) result = d;
    else if (depths[i] % 2 === 0) result = result.fuse(d);
    else result = result.cut(d);
  }
  return result;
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
        n = unit(vec(f.normalAt()));
      } catch {
        /* degenerate face: keep defaults */
      }
    }
    const meta: FaceMeta = { id: f.hashCode, c, n, planar: type === "PLANE", type, area: withArea ? R.measureArea(f) : 0 };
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
      const a = vec(e.startPoint);
      const b = vec(e.endPoint);
      let m: V3;
      let d: V3;
      try {
        m = vec(e.pointAt(0.5));
        d = unit(vec(e.tangentAt(0.5)));
      } catch {
        m = scale(add(a, b), 0.5);
        d = unit(sub(b, a));
      }
      const adj = this.faceOfEdge[ei].map(adjOf);
      const meta: EdgeMeta = { id: e.hashCode, m, d, type: e.geomType, len: e.length, a, b, seam: adj.length < 2, adj };
      // A B-spline edge that lies in one plane could be projected into a profile: keep its exact curve.
      // A curve the kernel cannot trim to the edge (a knot it refuses) keeps no exact curve: the part still opens.
      if (e.geomType === "BSPLINE_CURVE" && !meta.seam) {
        let bs: ReturnType<typeof K.edgeBSpline> = null;
        try {
          bs = K.edgeBSpline(e);
        } catch {
          bs = null;
        }
        if (bs && bs.poles.length <= 400 && planar(bs.poles)) meta.bspline = bs;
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
      if (edgeIndex.has(id)) continue;
      edgeIndex.set(id, edges.length);
      edges.push(e);
    }
    const faceOfEdge: number[][] = edges.map(() => []);
    this.faces.forEach((f, fi) => {
      const own = new Set<number>();
      for (const e of f.edges) own.add(e.hashCode);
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

export function topoOf(shape: any): Topo {
  let t = topoCache.get(shape);
  if (!t) {
    t = new Topo(shape);
    topoCache.set(shape, t);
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
  const [bmin, bmax] = shape.boundingBox.bounds as [V3, V3];
  const hit = (plane ? resolvePlane : resolveFaceRef)(faces, sig, dist(bmin, bmax) || 1);
  if (hit.index >= 0 && !sig.name && faces[hit.index].name) nameLog[refKey(sig)] = faces[hit.index].name!;
  return hit.index < 0 ? hit : { ...hit, found: { face: topo.faces[hit.index], meta: topo.fmeta[hit.index] } };
}

/** Find the edges of `shape` that match stored references. Throws if one cannot be found or the choice is not clear. */
export function resolveEdges(shape: any, sigs: EdgeSig[], names: Names = new Map(), adjective = "selected"): any[] {
  const { topo, edges } = namedTopo(shape, names);
  const [bmin, bmax] = shape.boundingBox.bounds as [V3, V3];
  const hits = resolveEdgeRefs(edges, sigs, dist(bmin, bmax) || 1);
  const bad = hits.find((h) => h.index < 0);
  if (bad) {
    const which = sigs.length > 1 ? `One of the ${adjective} edges` : `The ${adjective} edge`;
    throw refError(which, bad, "Pick the edges again.");
  }
  hits.forEach((h, k) => {
    if (!sigs[k].name && edges[h.index].name) nameLog[refKey(sigs[k])] = edges[h.index].name!;
  });
  return hits.map((h) => topo.edges[h.index]);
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

/** Merge faces that share a surface (e.g., the two halves of a drawn circle) and their edges. */
function unify(shape: any): any {
  try {
    const out = shape.simplify();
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
  const { shape, history } = K.boolean(a.shape, b.shape, op);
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

export class Engine {
  private cache: CacheEntry[] = [];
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

  /** The current solid (after the last rebuild), or null. */
  get body(): any | null {
    return this.cache.length ? this.cache[this.cache.length - 1].body : null;
  }

  /**
   * What the last feature built cut or added, with the tool through all for holes or a cut up to next; null if it has
   * no tool. The shapes belong to the engine and last until the next rebuild changes that feature.
   */
  get lastTool(): { shape: any; full?: any } | null {
    const e = this.cache[this.cache.length - 1];
    return e?.tool ? { shape: e.tool.shape, full: e.full?.shape } : null;
  }

  /** The body as the last build reported the part: the faces and edges of the result (by id) are its faces and edges. */
  get shownBody(): any | null {
    return this.moved ?? this.body;
  }

  private invalidateFrom(i: number): void {
    const keep = new Set<any>();
    for (let k = 0; k < i; k++) {
      if (this.cache[k].body) keep.add(this.cache[k].body);
      if (this.cache[k].tool) keep.add(this.cache[k].tool!.shape);
      if (this.cache[k].full) keep.add(this.cache[k].full!.shape);
      if (this.cache[k].upToFace) keep.add(this.cache[k].upToFace);
    }
    const dead = new Set<any>();
    for (let k = i; k < this.cache.length; k++) {
      const e = this.cache[k];
      if (e.body && !keep.has(e.body)) dead.add(e.body);
      if (e.tool && !keep.has(e.tool.shape)) dead.add(e.tool.shape);
      if (e.full && !keep.has(e.full.shape)) dead.add(e.full.shape);
      if (e.upToFace && !keep.has(e.upToFace)) dead.add(e.upToFace);
    }
    dead.forEach((s) => {
      try {
        s.delete();
      } catch {
        /* already freed */
      }
    });
    this.cache.length = i;
  }

  private bodyDiag(body: any | null): number {
    if (!body) return 100;
    const [a, b] = body.boundingBox.bounds as [V3, V3];
    return dist(a, b) || 100;
  }

  /** The prism of a sketch, with the numbers that name its faces. */
  private buildSketchSolid(f: ExtrudeFeature, sk: SketchFeature, frame: Frame, body: any | null, reach?: number): { shape: any; origin: V3; height: number } {
    const sign = (f.op === "cut" ? -1 : 1) * (f.flip ? -1 : 1);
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
    if (symmetric) origin = add(frame.o, scale(frame.n, (-sign * d) / 2));
    else if (f.distance2 !== undefined) {
      // Two blind depths: d on the side of the extrusion, distance2 on the other side. The prism starts distance2 behind the plane.
      if (f.upToFace || f.throughAll || f.upToNext) throw new Error("A second depth needs a blind first depth. Set End to Distance");
      if (!(f.distance2 > 0)) throw new Error("The second distance must be positive");
      origin = add(frame.o, scale(frame.n, -sign * f.distance2));
      total = d + f.distance2;
    }
    const plane = makePlane({ ...frame, o: origin });
    const drawing = sketchDrawing(solvedProfiles(sk));
    const sketch = drawing.sketchOnPlane(plane);
    return { shape: unify(sketch.extrude(sign * total)), origin, height: sign * total };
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
      const [p, q] = solid.boundingBox.bounds as [V3, V3];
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
  private growTo(tool: any, body: any, dir: V3): any | null {
    const topo = topoOf(tool);
    const starts = topo.faces.filter((_: any, i: number) => topo.fmeta[i].type === "PLANE" && dot(topo.fmeta[i].n, dir) < -(1 - 1e-9));
    if (!starts.length) return null;
    const along = (solid: any): number => {
      const [p, q] = solid.boundingBox.bounds as [V3, V3];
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
    const [t0, t1] = tool.boundingBox.bounds as [V3, V3];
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

  private buildRevolveSolid(f: RevolveFeature, sk: SketchFeature, frame: Frame): any {
    const angle = Math.max(-360, Math.min(360, f.angle));
    if (Math.abs(angle) < 1e-6) throw new Error("Angle must not be zero");
    const drawing = sketchDrawing(solvedProfiles(sk));
    const sketch = drawing.sketchOnPlane(makePlane(frame));
    const axis = f.axis === "x" ? frame.x : frame.y;
    // The axis moved across itself by the offset, within the plane of the profile.
    const across = f.axis === "x" ? frame.y : frame.x;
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

  /** The solid swept by the closed shapes of one sketch along the path drawn in another. */
  private buildSweepSolid(f: SweepFeature, section: { sk: SketchFeature; frame: Frame }, path: { sk: SketchFeature; frame: Frame }): any {
    if (f.sketch === f.path) throw new Error("The cross-section and the path of a sweep must be two different profiles");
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
    const wire: any = R.assembleWire(edges);
    // The cross-section as flat faces (a shape drawn inside another is a hole in that face).
    const drawn: any = sketchDrawing(solvedProfiles(section.sk)).sketchOnPlane(makePlane(section.frame));
    const sketches: any[] = Array.isArray(drawn?.sketches) ? drawn.sketches : [drawn];
    let out: any = null;
    try {
      for (const sk of sketches) {
        const face: any = sk.face();
        try {
          const piece: any = K.pipe(wire, face);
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
  private buildSheet(f: SheetFeature, sk: SketchFeature, frame: Frame): { shape: any; height: number; profiles: Profile[]; info: SheetInfo } {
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
      return { shape, height: f.width, profiles: [outline], info: { frame, s, t: f.thickness, r: f.radius, section: sec } };
    }
    const shape = unify(sketchDrawing(profiles).sketchOnPlane(makePlane(frame)).extrude(s * f.thickness));
    return { shape, height: s * f.thickness, profiles, info: { frame, s, t: f.thickness, r: f.radius, section: null } };
  }

  /** The drill tool for every position of a hole feature, as one solid, and the frame the holes sit in. */
  private buildHoleTool(f: HoleFeature, body: any, names: Names): { shape: any; frame: Frame; pts: V2[] } {
    let sig: FaceSig = f.face;
    if (!f.fromPlane) {
      const hit = locateFace(body, f.face, names).found;
      if (!hit) throw refError("The face for the holes", locateFace(body, f.face, names), "Pick the face again.");
      sig = { c: hit.meta.c, n: hit.meta.n };
    }
    const frame = frameOf({ kind: "face", sig });
    const pts = holeToolProfile(f, this.bodyDiag(body) + 1);
    let tool: any = null;
    for (const [u, v] of f.positions) {
      const center = add(frame.o, add(scale(frame.x, u), scale(frame.y, v)));
      // Local plane: x along the face x axis, y along the outward normal, so (radius, height) maps straight in.
      const plane = new R.Plane(center, frame.x, scale(frame.y, -1));
      let pen: any = R.draw(pts[0]);
      for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
      const one = pen.close().sketchOnPlane(plane).revolve(frame.n, { origin: center, angle: 360 });
      if (!tool) tool = one;
      else {
        const next = tool.fuse(one);
        tool.delete();
        one.delete();
        tool = next;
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
    const body: any | null = prev?.body ?? null;
    const names: Names = prev?.names ?? new Map();
    const entry: CacheEntry = { key: "", body, names };
    const named = (): Named | null => (body ? { shape: body, names } : null);
    const take = (n: Named): void => {
      entry.body = n.shape;
      entry.names = n.names;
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
      const hit = locateFace(body, ref.sig, names, true);
      if (!hit.found) throw refError(what, hit, "Pick the face again.");
      return frameOf({ kind: "face", sig: { c: hit.found.meta.c, n: hit.found.meta.n } });
    };
    const axisLine = (ref: AxisRef, what: string): Line => {
      if (ref.kind === "base") return { p: [0, 0, 0], d: ref.name === "x" ? [1, 0, 0] : ref.name === "y" ? [0, 1, 0] : [0, 0, 1] };
      if (ref.kind === "datum") return datum(ref.id, "axis").axis!;
      if (!body) throw new Error(`${what} no longer exists. Pick the edge again.`);
      const { edges } = namedTopo(body, names);
      const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
      const [hit] = resolveEdgeRefs(edges, [ref.sig], dist(bmin, bmax) || 1);
      if (hit.index < 0) throw refError(what, hit, "Pick the edge again.");
      const line = edgeLine(edges[hit.index]);
      if (!line) throw new Error(`${what} is not straight or round. Pick another edge.`);
      return line;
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

    switch (f.type) {
      case "import": {
        const got = this.imports.get(hashText(f.data));
        if (!got) throw new Error("The imported file has not been read yet");
        if (got.error || !got.shape) throw new Error(got.error ?? "The imported file could not be read");
        // Faces of an imported solid carry no names; references to them use the geometric signature.
        const tool: Named = { shape: got.shape.clone(), names: new Map() };
        entry.tool = { ...tool, op: "add" };
        take(applyOp(named(), tool, "add"));
        if (!got.surface) checkSolid(entry.body, "The import");
        break;
      }
      case "sketch": {
        if (f.plane.kind === "base") {
          entry.frame = frameOf(f.plane);
        } else if (f.plane.kind === "datum") {
          entry.frame = datum(f.plane.id, "plane").frame;
        } else {
          if (!body) throw new Error("The profile face no longer exists. Pick the face again.");
          const hit = locateFace(body, f.plane.sig, names);
          if (!hit.found) throw refError("The profile face", hit, "Pick the face again.");
          entry.frame = frameOf({ kind: "face", sig: { c: hit.found.meta.c, n: hit.found.meta.n } });
        }
        // Projected edges: find each edge on the body as built so far and redraw its guide shape.
        if (f.profiles.some((p) => p.external)) {
          if (!body) throw new Error("A projected edge no longer exists, because the profile now comes before any body. Edit the profile and delete the projected edges");
          const { edges } = namedTopo(body, names);
          const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
          const which = f.profiles.map((p, k) => (p.external ? k : -1)).filter((k) => k >= 0);
          const hits = resolveEdgeRefs(edges, which.map((k) => f.profiles[k].external!), dist(bmin, bmax) || 1);
          const next = f.profiles.slice();
          const changed: Record<number, Profile> = {};
          hits.forEach((h, n) => {
            const k = which[n];
            if (h.index < 0) throw refError(which.length > 1 ? "One of the projected edges" : "The projected edge", h, "Edit the profile, delete that edge and project the edge again.");
            const e = edges[h.index];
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
          const hit = locateFace(body, f.upTo, names);
          if (!hit.found) throw refError("The face the extrusion ends on", hit, "Pick the face again.");
          target = hit.found.face;
          const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
          reach = 4 * (dist(bmin, bmax) + dist(frame.o, hit.found.meta.c)) + 10;
        }
        if (f.op === "add" && f.upToNext && !f.upToFace && body) {
          const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
          reach = 4 * (dist(bmin, bmax) + dist(frame.o, scale(add(bmin, bmax), 0.5))) + 10;
        }
        const made = this.buildSketchSolid(f, sk, frame, body, reach);
        const profiles = solvedProfiles(sk);
        const nameIt = (shape: any): Names =>
          this.nameTool(shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, f.id, frame, made.origin, made.height, profiles, size));
        let endNames: Names | null = null;
        if (target) {
          const ext = extendedFace(target, reach);
          const dir = scale(frame.n, Math.sign(made.height));
          const bounded = this.boundTool(made.shape, ext, dir);
          if (!bounded) {
            ext.delete?.();
            throw new Error("The profile does not reach the face. Pick a face in the direction of the extrusion, or flip the direction");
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
          const dir = scale(frame.n, Math.sign(made.height));
          const grown = this.growTo(made.shape, body, dir);
          if (!grown) throw new Error("The profile does not reach the part. Move the profile toward the part, or flip the direction");
          entry.full = { shape: made.shape, names: nameIt(made.shape), dir };
          made.shape = grown;
        }
        if (f.op === "cut" && f.throughAll && f.upToNext && body) {
          const dir = scale(frame.n, Math.sign(made.height));
          const first = this.firstRun(made.shape, body, dir);
          if (first) {
            entry.full = { shape: made.shape, names: nameIt(made.shape), dir };
            made.shape = first;
          }
        }
        const toolNames = nameIt(made.shape);
        if (endNames) for (const [h, n] of endNames) toolNames.set(h, n);
        const tool: Named = { shape: made.shape, names: toolNames };
        entry.tool = { ...tool, op: f.op };
        take(applyOp(named(), tool, f.op));
        checkSolid(entry.body, f.op === "cut" ? "The cut" : "The extrusion");
        break;
      }
      case "revolve": {
        const { sk, frame } = findSketch(f.sketch);
        const shape = this.buildRevolveSolid(f, sk, frame);
        const profiles = solvedProfiles(sk);
        const axis = f.axis === "x" ? frame.x : frame.y;
        const toolNames = this.nameTool(shape, (faces, hashes, info, size) => nameRevolution(faces, hashes, info, f.id, frame, axis, profiles, size, f.offset ?? 0));
        const tool: Named = { shape, names: toolNames };
        entry.tool = { ...tool, op: f.op };
        take(applyOp(named(), tool, f.op));
        checkSolid(entry.body, "The revolve");
        break;
      }
      case "loft": {
        const shape = this.buildLoftSolid(f, f.sketches.map((id) => findSketch(id)));
        // The faces carry the id of the feature, so that a click on one of them opens the loft.
        const tool: Named = { shape, names: new Map(topoOf(shape).hashes.map((hsh, k) => [hsh, `${f.id}.skin${k}`])) };
        entry.tool = { ...tool, op: f.op };
        take(applyOp(named(), tool, f.op));
        checkSolid(entry.body, "The loft");
        break;
      }
      case "sweep": {
        const shape = this.buildSweepSolid(f, findSketch(f.sketch), findSketch(f.path));
        // The faces carry the id of the feature, so that a click on one of them opens the sweep.
        const tool: Named = { shape, names: new Map(topoOf(shape).hashes.map((hsh, k) => [hsh, `${f.id}.skin${k}`])) };
        entry.tool = { ...tool, op: f.op };
        take(applyOp(named(), tool, f.op));
        checkSolid(entry.body, "The sweep");
        break;
      }
      case "sheet": {
        const { sk, frame } = findSketch(f.sketch);
        const made = this.buildSheet(f, sk, frame);
        const toolNames = this.nameTool(made.shape, (faces, hashes, info, size) => nameExtrusion(faces, hashes, info, f.id, frame, frame.o, made.height, made.profiles, size));
        const tool: Named = { shape: made.shape, names: toolNames };
        entry.tool = { ...tool, op: "add" };
        take(applyOp(named(), tool, "add"));
        checkSolid(entry.body, "The sheet");
        entry.sheet = made.info;
        break;
      }
      case "fillet":
      case "chamfer": {
        if (!body) throw new Error(f.type === "fillet" ? "Nothing to fillet" : "Nothing to chamfer");
        const size = f.type === "fillet" ? f.radius : f.distance;
        if (!(size > 0)) throw new Error(f.type === "fillet" ? "Radius must be positive" : "Distance must be positive");
        const adjective = f.type === "fillet" ? "filleted" : "chamfered";
        const targets = resolveEdges(body, f.edges, names, adjective);
        if (!targets.length) throw new Error("Select at least one edge");
        const noun = f.type === "fillet" ? "The fillet" : "The chamfer";
        // A chamfer at an angle: the face of each edge that the distance runs along, and the angle in radians.
        let along: { faces: any[]; angle: number } | undefined;
        if (f.type === "chamfer" && f.angle !== undefined && Math.abs(f.angle - 45) > 1e-9) {
          if (!(f.angle > 0 && f.angle < 90)) throw new Error("The angle must be between 0 and 90 degrees");
          along = { faces: targets.map((t) => distanceFace(body, t, !!f.flip)), angle: (f.angle * Math.PI) / 180 };
        }
        // A variable radius: the radius law of each contour that has a radius of its own somewhere.
        let lawsFor: ((shrink: number) => (number[] | null)[]) | undefined;
        if (f.type === "fillet" && f.variable) {
          const vary = f.variable;
          const plan = K.filletPlan(body, targets);
          const diag = this.bodyDiag(body);
          const make = (shrink: number) => filletLaws(plan, vary.points, f.radius, vary.transition !== "straight", diag, shrink);
          entry.marks = make(0).marks;
          lawsFor = (shrink) => make(shrink).laws;
        }
        let made: Named;
        try {
          made = this.edgeFeature(f.id, f.type, size, { shape: body, names }, targets, along, lawsFor?.(0));
        } catch (err) {
          // A blend as wide as a face next to the edge takes the whole face, which the kernel cannot do: a size
          // smaller by 0.5 um leaves a strip of that face too narrow to see. The strip must stay well above the
          // 0.1 um to which the kernel fits blend surfaces, or later booleans on the part go wrong without an error.
          try {
            const less = Math.min(FULL_ROUND, 0.05 * size);
            made = this.edgeFeature(f.id, f.type, size - less, { shape: body, names }, targets, along, lawsFor?.(less));
          } catch {
            // The kernel gives no reason here; an edge blend nearly always fails because the size does not fit.
            throw err instanceof Error && !/WebAssembly/.test(String(err)) ? err : new Error(`${noun} could not be built. The ${f.type === "fillet" ? "radius" : "distance"} is probably too large for the edges or the faces next to the edges`);
          }
        }
        // A size that does not fit can also come back as a broken solid that spills outside the body.
        const [a0, a1] = body.boundingBox.bounds as [V3, V3];
        const [b0, b1] = made.shape.boundingBox.bounds as [V3, V3];
        const slack = 1e-6 * (this.bodyDiag(body) + 1);
        if ([0, 1, 2].some((k) => b0[k] < a0[k] - slack || b1[k] > a1[k] + slack)) throw new Error(`${noun} is too large for the edges or the faces next to the edges`);
        take(made);
        checkSolid(entry.body, noun);
        break;
      }
      case "shell": {
        if (!body) throw new Error("Nothing to shell");
        if (!(f.thickness > 0)) throw new Error("Thickness must be positive");
        const open = f.faces.map((s) => {
          const hit = locateFace(body, s, names);
          if (!hit.found) throw refError("A face to open", hit, "Pick the faces again.");
          return hit.found.face;
        });
        if (!open.length) throw new Error("Select at least one face to open");
        take(this.shellFeature(f.id, f.thickness, { shape: body, names }, open));
        checkSolid(entry.body, "The shell");
        break;
      }
      case "draft": {
        if (!body) throw new Error("Nothing to draft");
        if (!(f.angle > 0 && f.angle < 90)) throw new Error("The angle must be between 0 and 90 degrees");
        const faces = f.faces.map((s) => {
          const hit = locateFace(body, s, names);
          if (!hit.found) throw refError("A face to draft", hit, "Pick the faces again.");
          return hit.found.face;
        });
        if (!faces.length) throw new Error("Select the faces to draft");
        const plane = planeFrame(f.neutral, "The neutral plane");
        take(this.draftFeature({ shape: body, names }, faces, f.flip ? scale(plane.n, -1) : plane.n, (f.angle * Math.PI) / 180, plane));
        checkSolid(entry.body, "The draft");
        break;
      }
      case "hole": {
        if (!body) throw new Error("Nothing to drill");
        if (!f.positions.length) break; // no holes placed yet: the part is unchanged
        const made = this.buildHoleTool(f, body, names);
        let full: { shape: any; dir: V3 } | null = null;
        if (f.throughAll && f.upToNext) {
          // The holes run into the part, against the outward normal of the face.
          const dir = scale(made.frame.n, -1);
          const first = this.firstRun(made.shape, body, dir);
          if (first) {
            full = { shape: made.shape, dir };
            made.shape = first;
          }
        }
        const sections: RevSection[] = f.positions.map(([u, v], j) => ({
          frame: {
            o: add(made.frame.o, add(scale(made.frame.x, u), scale(made.frame.y, v))),
            x: made.frame.x,
            y: made.frame.n,
            n: scale(made.frame.y, -1),
          },
          segs: polylineSegs(made.pts),
          prefix: `h${j}.`,
          axis2: [0, 1],
        }));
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
        take(applyOp(named(), tool, "cut"));
        checkSolid(entry.body, "The hole");
        break;
      }
      case "pattern": {
        take(this.buildPattern(f, features, index, named(), f.datum ? datum(f.datum, "axis").axis! : null));
        checkSolid(entry.body, "The pattern");
        break;
      }
      case "orient": {
        if (!body) throw new Error("Nothing to orient");
        const byIndex = namesByIndex(body, names);
        let shape: any = body.clone();
        // The point of the face that must end on the XY plane, carried through the same turns as the body.
        let anchor: V3 | null = null;
        const turns: Place["turns"] = [];
        if (f.face) {
          // Any face in the plane of the bottom will do.
          const hit = locateFace(body, f.face, names, true);
          if (!hit.found) throw refError("The face chosen as the bottom", hit, "Delete this feature and choose the face again.");
          const { axis, angle } = orientTurn(hit.found.meta.n, f.up);
          anchor = hit.found.meta.c;
          if (angle > 1e-9) {
            const turned = shape.rotate(angle, [0, 0, 0], axis);
            shape = turned;
            anchor = rotateAbout(anchor, axis, angle);
            turns.push({ axis, angle });
          }
        }
        if (f.spin) {
          shape = shape.rotate(f.spin, [0, 0, 0], [0, 0, 1]);
          if (anchor) anchor = rotateAbout(anchor, [0, 0, 1], f.spin);
          turns.push({ axis: [0, 0, 1], angle: f.spin });
        }
        const [lo, hi] = shape.boundingBox.bounds as [V3, V3];
        const shift: V3 = [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, anchor ? -anchor[2] : -lo[2]];
        shape = shape.translate(...shift);
        take({ shape, names: namesFromIndex(shape, byIndex) });
        entry.place = { turns, shift };
        this.placed.set(f.id, entry.place);
        checkSolid(entry.body, "The orientation");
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
        const byIndex = namesByIndex(body, names);
        if (!f.copy) {
          const shape = moved(body.clone());
          take({ shape, names: namesFromIndex(shape, byIndex) });
          entry.place = place;
          this.placed.set(f.id, place);
          checkSolid(entry.body, "The move");
          break;
        }
        const count = f.count ?? 1;
        if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error("The number of copies must be a whole number from 1 to 100");
        let acc: Named = { shape: body, names };
        let cur: any = body.clone();
        for (let k = 1; k <= count; k++) {
          cur = moved(cur);
          const copy = cur.clone();
          const next = boolean(acc, { shape: copy, names: namesFromIndex(copy, byIndex, (n) => `${n}~c${k}`) }, "add");
          copy.delete();
          if (acc.shape !== body) acc.shape.delete();
          acc = next;
        }
        cur.delete();
        take(acc);
        checkSolid(entry.body, "The copy");
        break;
      }
      case "pushpull": {
        if (!body) throw new Error("Nothing to push or pull");
        if (Math.abs(f.distance) < 1e-9) break; // no distance yet: the part is unchanged
        take(this.pushPull(f, { shape: body, names }));
        checkSolid(entry.body, "The push/pull");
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
          const copy = this.copyTool(j, (shape) => shape.mirror(makePlane(plane), plane.o), flipN, body, (n) => `${n}~m`);
          const next = applyOp(named(), copy, src.op);
          // The copy stays as the tool of this mirror, so a later mirror can copy the mirror (a mirror of a mirror).
          entry.tool = { ...copy, op: src.op };
          take(next);
          checkSolid(entry.body, "The mirror");
          break;
        }
        const byIndex = namesByIndex(body, names);
        const copy = body.clone().mirror(makePlane(plane), plane.o);
        const mirrored: Named = { shape: copy, names: namesFromIndex(copy, byIndex, (n) => `${n}~m`) };
        take(boolean({ shape: body, names }, mirrored, "add"));
        copy.delete();
        checkSolid(entry.body, "The mirror");
        break;
      }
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
  private shellFeature(id: string, thickness: number, body: Named, open: any[]): Named {
    const topo = topoOf(body.shape);
    const before = R.measureVolume(body.shape);
    // The kernel can hand back the body unchanged when the offset fails (chamfered corners, thin regions),
    // so each join type is tried and the result must hold less material than the body.
    for (const join of ["arc", "intersection"] as const) {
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
  private copyTool(j: number, move: (shape: any) => any, turn: (d: V3) => V3, body: any | null, tag: (n: string) => string): Named {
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
    const [a0, a1] = copy.boundingBox.bounds as [V3, V3];
    const [b0, b1] = here.boundingBox.bounds as [V3, V3];
    const box = [0, 1, 2].every((i) => Math.abs(a0[i] - b0[i]) <= tol && Math.abs(a1[i] - b1[i]) <= tol);
    if (box && Math.abs(R.measureVolume(here) - v) <= 1e-7 * (1 + Math.abs(v))) {
      here.delete();
      return moved;
    }
    copy.delete();
    return { shape: here, names: new Map() };
  }

  private buildPattern(f: PatternFeature, features: Feature[], index: number, body: Named | null, line: Line | null): Named {
    const j = features.findIndex((g) => g.id === f.source);
    if (j < 0 || j >= index) throw new Error("The patterned feature is missing");
    const src = this.cache[j]?.tool;
    if (!src) throw new Error("The patterned feature has no geometry");
    const count = Math.round(f.count);
    if (!(count >= 2)) throw new Error("Count must be at least 2");
    if (count > 200) throw new Error("Count is limited to 200");
    const ax: V3 = line ? unit(line.d) : f.axis === "x" ? [1, 0, 0] : f.axis === "y" ? [0, 1, 0] : [0, 0, 1];
    const center: V3 = line ? line.p : [0, 0, 0];
    let out = body;
    for (let k = 1; k < count; k++) {
      // Evenly spaced over the total angle; a full circle does not repeat the first copy.
      const round = Math.abs(Math.abs(f.spacing) - 360) < 1e-9;
      const angle = f.kind === "linear" ? 0 : (round ? f.spacing / count : f.spacing / (count - 1)) * k;
      const t = scale(ax, f.spacing * k);
      const move = (shape: any): any => (f.kind === "linear" ? shape.translate(t[0], t[1], t[2]) : shape.rotate(angle, center, ax));
      const turn = (d: V3): V3 => (f.kind === "linear" ? d : rotateAbout(d, ax, angle));
      const copy = this.copyTool(j, move, turn, out?.shape ?? null, (n) => `${n}@${k}`);
      const next = applyOp(out, copy, src.op);
      copy.shape.delete();
      if (out && out !== body) out.shape.delete();
      out = next;
    }
    return out!;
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
      let entry: CacheEntry = { key: keys[i], body, names };
      if (!f.suppressed) {
        try {
          entry = this.buildOne(f, list, i, prev);
          entry.key = keys[i];
        } catch (err: any) {
          entry = { key: keys[i], body, names, error: cleanError(err) };
        }
      }
      this.cache.push(entry);
    }

    const errors: Record<string, string> = {};
    const frames: Record<string, Frame> = {};
    const axes: Record<string, Line> = {};
    const marks: Record<string, FilletMark[]> = {};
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
    list.forEach((f, i) => {
      const e = this.cache[i];
      const moves = later[i];
      if (e.error) errors[f.id] = e.error;
      if (e.frame) frames[f.id] = placeFrame(e.frame, moves);
      if (e.marks) marks[f.id] = e.marks.map((m) => ({ ...m, at: placePoint(m.at, moves) }));
      if (e.axis) axes[f.id] = moves.length ? { p: placePoint(e.axis.p, moves), d: placeDir(e.axis.d, moves) } : e.axis;
    });

    // The body as shown: moved by the Orients above the rollback, if any.
    this.moved?.delete?.();
    this.moved = null;
    let body = this.body;
    let names = this.cache[this.cache.length - 1]?.names ?? new Map<number, string>();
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
      mesh: null,
      faces: [],
      edges: [],
      errors,
      frames,
      marks,
      axes,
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
      const importOnly = features.length > 0 && features.every((g) => g.type === "import");
      const [bmin, bmax] = ((importOnly && body.quickBox) || body.boundingBox).bounds as [V3, V3];
      result.bbox = { min: [...bmin] as V3, max: [...bmax] as V3 };
      const named = namedTopo(body, names);
      // A surface body (an imported file of surfaces) encloses nothing: the volume is none, whatever the kernel sums up.
      const surface = importOnly && features.every((g) => g.type === "import" && this.imports.get(hashText(g.data))?.surface);
      if (surface) result.surface = true;
      result.volume = surface ? 0 : R.measureVolume(body);
      // The area of the solid is the sum of the areas of its faces, which the face list already holds.
      result.area = named.faces.reduce((sum, f) => sum + f.area, 0);
      try {
        const props = R.measureShapeVolumeProperties(body);
        result.centerOfMass = props.centerOfMass;
        props.delete?.();
      } catch {
        result.centerOfMass = null;
      }
      result.valid = isValidShape(body);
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
      }
    }
    result.ms = performance.now() - t0;
    return result;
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
    const later = list.slice(at[0] + 1).find((g) => !g.suppressed && (g.type === "orient" || g.type === "mirror" || g.type === "move"));
    if (later) throw new Error(`The flat pattern cannot follow ${later.name}, which moves, turns or mirrors the part after the bends`);
    return flatPattern(this.body, e.sheet);
  }

  /** Round holes found in the current body from its geometry (see recognize.ts). */
  recognizeHoles(): RecognizedHole[] {
    const body = this.shownBody;
    if (!body) return [];
    const mesh = tessellate(body, this.bodyDiag(body));
    return recognizeHoles(body, (q) => pointInMesh(mesh.positions, mesh.indices, q));
  }

  exportSTEP(): Blob {
    if (!this.shownBody) throw new Error("Nothing to export");
    return this.shownBody.blobSTEP();
  }

  /**
   * The mesh for a 3D print: finer on curved faces than the mesh on screen (flat faces are exact either way).
   * The facets stay within 0.01 mm of the true surface and turn by at most 0.05 rad from one to the next.
   */
  printMesh(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
    if (!this.shownBody) throw new Error("There is no solid to print");
    const m = this.shownBody.mesh({ tolerance: 0.01, angularTolerance: 0.05 });
    return { positions: new Float32Array(m.vertices), normals: new Float32Array(m.normals), indices: new Uint32Array(m.triangles) };
  }

  exportSTL(): Blob {
    if (!this.shownBody) throw new Error("Nothing to export");
    const diag = this.bodyDiag(this.shownBody);
    return this.shownBody.blobSTL({ binary: true, tolerance: diag * 2e-4, angularTolerance: 0.1 });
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
