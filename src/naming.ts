// Persistent names for faces and edges.
//
// Every face of the solid gets a name from the feature that made it and its role there:
//   e1.start, e1.end            the caps of an extrusion (or revolve)
//   e1.s0.2                     the side face made by edge 2 of profile 0 of the sketch
//   e1.s0.c1                    the side face made by the corner fillet at vertex 1
//   h1.h0.3                     segment 3 of the drill profile of hole 0 of a hole feature
//   f1.f:<edge name>            the face a fillet or chamfer makes along that edge
//   f1.cap:<edge name>          the flat face where a fillet stops, at the end of a face shorter than its radius
//   sh.in:<face name>           the inner wall of a shell behind that outer face
// A face keeps its name through later features: a boolean, fillet, chamfer or shell reports which
// result faces came from which input faces (Generated, Modified, IsDeleted on the kernel builder).
// An edge is named by the two faces that meet there, "faceA|faceB".
// Faces of an imported solid carry no name; the geometric signature serves for those.
//
// The kernel exposes no history for the prism and the same-domain merge that make a tool solid
// (BRepTools_History is not bound in this build), so the faces of a tool are named right after the
// tool is made, from geometry that is exact inside one rebuild: a cap by its height along the sketch
// normal, a side face by the profile segment that its edge in the sketch plane lies on.

import { K } from "./kernel/index.ts";
import type { History } from "./kernel/index.ts";
import type { Frame, Profile, V2, V3 } from "./model.ts";
import { closestOnSpline } from "./spline.ts";
import type { BSpline } from "./spline.ts";
import { add, bulgeArc, cornerRadius, dot, pathChains, polySegments, scale as scale3, sub } from "./model.ts";

/** Face names of one solid, by the hash code of the face. */
export type Names = Map<number, string>;

export const HASH_MAX = 2147483647;

// ---------- history ----------

export interface Source {
  /** The faces of the input solid (replicad Face objects) and their hash codes. */
  faces: any[];
  hashes: number[];
  names: Names;
  /** Rewrites a name on its way into the result (used for pattern and mirror copies). */
  tag?: (name: string) => string;
}

export interface Candidates {
  /** Result faces by hash code. */
  index: Map<number, number>;
  list: { name: string; rank: number }[][];
  add(hash: number, name: string, rank: number): void;
}

/**
 * Names for the faces of `resultFaces` after `builder` turned the `sources` into the result.
 * A face that is still in the result keeps its name; a face the builder modified passes its name to the
 * faces it became. When several input faces merge into one, the earlier source wins, then the smaller name.
 * `extra` may add names for faces the builder generated.
 */
export function carryNames(
  history: History,
  sources: Source[],
  result: { hashes: number[] },
  extra?: (cand: Candidates) => void,
): Names {
  const cand: Candidates = {
    index: new Map(),
    list: result.hashes.map(() => []),
    add(hash, name, rank) {
      const i = this.index.get(hash);
      if (i !== undefined) this.list[i].push({ name, rank });
    },
  };
  result.hashes.forEach((h, i) => cand.index.set(h, i));
  sources.forEach((src, rank) => {
    src.faces.forEach((f, k) => {
      const raw = src.names.get(src.hashes[k]);
      if (raw === undefined) return;
      const name = src.tag ? src.tag(raw) : raw;
      if (cand.index.has(src.hashes[k])) {
        cand.add(src.hashes[k], name, rank);
        return;
      }
      if (history.isDeleted(f)) return;
      for (const h of history.modified(f)) cand.add(h, name, rank);
    });
  });
  extra?.(cand);
  const names: Names = new Map();
  result.hashes.forEach((h, i) => {
    const c = cand.list[i];
    if (!c.length) return;
    c.sort((a, b) => a.rank - b.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    names.set(h, c[0].name);
  });
  return names;
}

/** Give faces that share a name the suffixes #0, #1, ... in order of position, so that every name is unique. */
export function uniqueNames(names: Names, hashes: number[], center: (i: number) => V3): void {
  const groups = new Map<string, number[]>();
  hashes.forEach((h, i) => {
    const n = names.get(h);
    if (n === undefined) return;
    const g = groups.get(n);
    if (g) g.push(i);
    else groups.set(n, [i]);
  });
  for (const [name, idx] of groups) {
    if (idx.length < 2) continue;
    const keyed = idx.map((i) => ({ i, c: center(i) }));
    keyed.sort((a, b) => cmp3(a.c, b.c));
    keyed.forEach((k, j) => names.set(hashes[k.i], `${name}#${j}`));
  }
}

/** Order two points by position, treating differences below a micrometer as ties. */
export function cmp3(a: V3, b: V3): number {
  for (let k = 0; k < 3; k++) {
    const d = a[k] - b[k];
    if (Math.abs(d) > 1e-6) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The part of a name before a #index suffix. */
export function baseName(name: string): string {
  const i = name.lastIndexOf("#");
  return i < 0 ? name : name.slice(0, i);
}

/**
 * Names for the edges of a solid: the two face names at the edge, joined with "|" in sorted order.
 * Edges that share the same pair get #0, #1, ... in order of position. An edge next to an unnamed face
 * gets no name. `faceOfEdge[e]` lists the faces at edge e; seams and edges of more than two faces get none.
 */
export function edgeNameList(faceOfEdge: number[][], faceNames: (string | undefined)[], mid: (e: number) => V3): (string | undefined)[] {
  const out: (string | undefined)[] = faceOfEdge.map(() => undefined);
  const groups = new Map<string, number[]>();
  faceOfEdge.forEach((fs, e) => {
    if (fs.length !== 2) return;
    const a = faceNames[fs[0]];
    const b = faceNames[fs[1]];
    if (a === undefined || b === undefined) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const g = groups.get(key);
    if (g) g.push(e);
    else groups.set(key, [e]);
  });
  for (const [key, list] of groups) {
    if (list.length === 1) {
      out[list[0]] = key;
      continue;
    }
    list.sort((x, y) => cmp3(mid(x), mid(y)));
    list.forEach((e, j) => (out[e] = `${key}#${j}`));
  }
  return out;
}

// ---------- profile segments ----------

interface Seg2 {
  name: string;
  line?: { a: V2; b: V2 };
  arc?: { c: V2; r: number; a0: number; sweep: number };
  circle?: { c: V2; r: number };
  curve?: BSpline;
}

const TAU = Math.PI * 2;

function distLine(q: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(q[0] - (a[0] + t * dx), q[1] - (a[1] + t * dy));
}

function distSeg(q: V2, s: Seg2): number {
  if (s.line) return distLine(q, s.line.a, s.line.b);
  if (s.circle) return Math.abs(Math.hypot(q[0] - s.circle.c[0], q[1] - s.circle.c[1]) - s.circle.r);
  if (s.curve) return closestOnSpline(s.curve, q).dist;
  const { c, r, a0, sweep } = s.arc!;
  let t = (Math.atan2(q[1] - c[1], q[0] - c[0]) - a0) * (sweep < 0 ? -1 : 1);
  t = ((t % TAU) + TAU) % TAU;
  if (t <= Math.abs(sweep)) return Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r);
  const p0: V2 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
  const p1: V2 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
  return Math.min(Math.hypot(q[0] - p0[0], q[1] - p0[1]), Math.hypot(q[0] - p1[0], q[1] - p1[1]));
}

function pathSegs(prefix: string, p: Extract<Profile, { type: "poly" }>): Seg2[] {
  const out: Seg2[] = [];
  for (const sg of polySegments(p)) {
    if (Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) <= 1e-9) continue;
    const name = `${prefix}.${sg.edge >= 0 ? sg.edge : `c${sg.corner}`}`;
    if (sg.curve) out.push({ name, curve: sg.curve });
    else if (!sg.bulge) out.push({ name, line: { a: sg.a, b: sg.b } });
    else out.push({ name, arc: bulgeArc(sg.a, sg.b, sg.bulge) });
  }
  return out;
}

/** The lines and arcs of every profile of a sketch, each with the name of the side face it makes. */
export function profileSegs(profiles: Profile[]): Seg2[] {
  const out: Seg2[] = [];
  profiles.forEach((p, i) => {
    if (p.construction) return; // not built, so no face comes from this shape
    const prefix = `s${i}`;
    switch (p.type) {
      case "circle":
        out.push({ name: `${prefix}.0`, circle: { c: [p.x, p.y], r: p.r } });
        break;
      case "poly":
        out.push(...pathSegs(prefix, p));
        break;
      case "path":
        // A face from a path segment is named by the id of the segment, which a trim or a split never changes.
        for (const loop of pathChains(p).loops) {
          for (const sg of pathSegs(prefix, loop.poly)) {
            const edge = Number(sg.name.slice(prefix.length + 1));
            out.push({ ...sg, name: `${prefix}.g${loop.segIds[edge]}` });
          }
        }
        break;
      case "rect": {
        const cr = cornerRadius(p);
        const rad = ((p.rot ?? 0) * Math.PI) / 180;
        const cs = Math.cos(rad);
        const sn = Math.sin(rad);
        const pts = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as V2[]).map(([sx, sy]) => {
          const x = (sx * p.w) / 2;
          const y = (sy * p.h) / 2;
          return [p.x + x * cs - y * sn, p.y + x * sn + y * cs] as V2;
        });
        out.push(...pathSegs(prefix, { type: "poly", pts, fillet: cr > 1e-9 ? [cr, cr, cr, cr] : undefined }));
        break;
      }
      case "slot": {
        const dx = p.x2 - p.x1;
        const dy = p.y2 - p.y1;
        const l = Math.hypot(dx, dy);
        if (l < 1e-9) {
          out.push({ name: `${prefix}.0`, circle: { c: [p.x1, p.y1], r: p.r } });
          break;
        }
        const u: V2 = [dx / l, dy / l];
        const v: V2 = [-u[1], u[0]];
        const a: V2 = [p.x1 - v[0] * p.r, p.y1 - v[1] * p.r];
        const b: V2 = [p.x2 - v[0] * p.r, p.y2 - v[1] * p.r];
        const c: V2 = [p.x2 + v[0] * p.r, p.y2 + v[1] * p.r];
        const d: V2 = [p.x1 + v[0] * p.r, p.y1 + v[1] * p.r];
        const ang = Math.atan2(u[1], u[0]);
        out.push({ name: `${prefix}.0`, line: { a, b } });
        out.push({ name: `${prefix}.1`, arc: { c: [p.x2, p.y2], r: p.r, a0: ang - Math.PI / 2, sweep: Math.PI } });
        out.push({ name: `${prefix}.2`, line: { a: c, b: d } });
        out.push({ name: `${prefix}.3`, arc: { c: [p.x1, p.y1], r: p.r, a0: ang + Math.PI / 2, sweep: Math.PI } });
        break;
      }
    }
  });
  return out;
}

/** The segments of a closed polyline given as points (the drill profile of a hole), named by index. */
export function polylineSegs(pts: V2[]): Seg2[] {
  const out: Seg2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-9) continue;
    out.push({ name: `${i}`, line: { a, b } });
  }
  return out;
}

// ---------- naming a tool solid ----------

/** A plane that contains the profile of a tool, and the segments of that profile. */
export interface Section {
  frame: Frame;
  segs: Seg2[];
  /** Added in front of the segment name. */
  prefix: string;
}

interface FaceInfo {
  planar: boolean;
  c: V3;
  n: V3;
}

const pointOn = (e: any, t: number): V3 => {
  const p = e.pointAt(t);
  const out: V3 = [p.x, p.y, p.z];
  p.delete?.();
  return out;
};

/**
 * Runs `use` with one curve for each edge of a face, and then deletes the curves and the edges. Each getter of a
 * WebAssembly edge makes a curve of its own, and objects left to the garbage collector hold kernel memory that it
 * does not see.
 */
function withEdgeCurves<T>(face: any, use: (edges: { c: any }[]) => T): T {
  const edges: any[] = face.edges;
  const list = edges.map((e) => ({ c: K.native ? e : e.curve }));
  try {
    return use(list);
  } finally {
    if (!K.native) for (const x of list) x.c.delete?.();
    for (const e of edges) e.delete?.();
  }
}

/** Points on the edges of a face: three per edge (a quarter, a half and three quarters along). */
function edgePoints(face: any): V3[][] {
  return withEdgeCurves(face, (edges) => edges.map(({ c }) => [0.25, 0.5, 0.75].map((t) => pointOn(c, t))));
}

/**
 * Name the side faces of a tool solid. A side face has an edge that lies in the plane of the profile; that edge
 * lies on one segment of the profile, and the segment names the face. `names` gets one entry per face named.
 */
export function nameSideFaces(
  faces: any[],
  hashes: number[],
  skip: (i: number) => boolean,
  sections: Section[],
  scale: number,
  names: Names,
  featureId: string,
): void {
  const tolPlane = 1e-6 * (1 + scale);
  const tolCurve = 1e-4 * (1 + scale);
  faces.forEach((face, i) => {
    if (skip(i)) return;
    // One point per edge first; the other two only for edges that could lie in a profile plane.
    withEdgeCurves(face, (list) => {
      const edges: { e: any; mid: V3 }[] = list.map(({ c }) => ({ e: c, mid: pointOn(c, 0.5) }));
      for (const sec of sections) {
        const { o, x, y, n } = sec.frame;
        let best: string | undefined;
        for (const { e, mid } of edges) {
          if (Math.abs(dot(sub(mid, o), n)) >= tolPlane) continue;
          const pts = [pointOn(e, 0.25), mid, pointOn(e, 0.75)];
          if (!pts.every((p) => Math.abs(dot(sub(p, o), n)) < tolPlane)) continue;
          const q = pts.map((p) => [dot(sub(p, o), x), dot(sub(p, o), y)] as V2);
          let pick: Seg2 | undefined;
          let pickCost = Infinity;
          for (const s of sec.segs) {
            const ds = q.map((pt) => distSeg(pt, s));
            if (Math.max(...ds) > tolCurve) continue;
            const cost = ds[0] + ds[1] + ds[2];
            if (cost < pickCost - 1e-12 || (Math.abs(cost - pickCost) <= 1e-12 && pick && s.name < pick.name)) {
              pick = s;
              pickCost = cost;
            }
          }
          // An edge that runs along several segments in a row (the two halves of a drawn circle, merged into one face) lies
          // on no one segment: each sample point then lies on a segment of its own, and the first name stands.
          if (!pick) {
            const each = q.map((pt) => sec.segs.filter((s) => distSeg(pt, s) <= tolCurve));
            if (each.every((l) => l.length) && new Set(each.flat()).size > 1) pick = each.flat().reduce((a, b) => (b.name < a.name ? b : a));
          }
          if (pick && (best === undefined || pick.name < best)) best = pick.name;
        }
        if (best !== undefined) {
          names.set(hashes[i], `${featureId}.${sec.prefix}${best}`);
          break;
        }
      }
    });
  });
}

/**
 * Names for the faces of an extruded tool: the start cap in the sketch plane, the end cap at `height` along the
 * normal, and the sides from the profile segments. `origin` is where the extrusion starts.
 */
export function nameExtrusion(
  faces: any[],
  hashes: number[],
  info: FaceInfo[],
  featureId: string,
  frame: Frame,
  origin: V3,
  height: number,
  profiles: Profile[],
  scale: number,
): Names {
  const names: Names = new Map();
  const tol = 1e-6 * (1 + scale);
  const cap = new Set<number>();
  info.forEach((f, i) => {
    if (!f.planar || Math.abs(dot(f.n, frame.n)) < 1 - 1e-9) return;
    const h = dot(sub(f.c, origin), frame.n);
    if (Math.abs(h) < tol) names.set(hashes[i], `${featureId}.start`);
    else if (Math.abs(h - height) < tol) names.set(hashes[i], `${featureId}.end`);
    else return;
    cap.add(i);
  });
  // A wall is named from its edge in the start plane, or, where a later step cut the start away (a second direction
  // grown to the part), from its edge in the plane of the end cap.
  const segs = profileSegs(profiles);
  const end = add(origin, scale3(frame.n, height));
  nameSideFaces(faces, hashes, (i) => cap.has(i), [{ frame: { ...frame, o: origin }, segs, prefix: "" }, { frame: { ...frame, o: end }, segs, prefix: "" }], scale, names, featureId);
  return names;
}

/** A profile plane and the axis the profile turns about (a line through the plane origin). */
export interface RevSection extends Section {
  /** Unit direction of the axis in the sketch coordinates of the plane: (1, 0) or (0, 1). */
  axis2: V2;
  /** The axis lies this far from the origin of the frame, across itself (sketch coordinates): added to each traced point. */
  shift?: V2;
}

type SurfaceClass = "plane" | "cylinder" | "cone" | "round";

function segClass(s: Seg2, axis2: V2): SurfaceClass {
  if (!s.line) return "round";
  const dx = s.line.b[0] - s.line.a[0];
  const dy = s.line.b[1] - s.line.a[1];
  const l = Math.hypot(dx, dy) || 1;
  const along = Math.abs((dx * axis2[0] + dy * axis2[1]) / l);
  return along > 1 - 1e-9 ? "cylinder" : along < 1e-9 ? "plane" : "cone";
}

function faceClass(type: string): SurfaceClass {
  return type === "PLANE" ? "plane" : type === "CYLINDRE" ? "cylinder" : type === "CONE" ? "cone" : "round";
}

/**
 * Name the faces of a solid of revolution. Every point of a face, turned about the axis into the profile plane,
 * lies on the profile segment that made the face; the kind of surface (plane, cylinder, cone, other) must agree
 * with the kind of segment (across the axis, along it, oblique, curved), which separates a face from the
 * segments that meet it at a corner.
 */
export function nameRevolvedFaces(
  faces: any[],
  hashes: number[],
  info: { type: string }[],
  skip: (i: number) => boolean,
  sections: RevSection[],
  scale: number,
  names: Names,
  featureId: string,
): void {
  const tolCurve = 1e-4 * (1 + scale);
  faces.forEach((face, i) => {
    if (skip(i)) return;
    const cls = faceClass((info[i] as any).type);
    const pts = edgePoints(face).flat();
    for (const sec of sections) {
      const { x, y } = sec.frame;
      const sh = sec.shift ?? [0, 0];
      // The origin of the axis: the frame origin moved across the axis.
      const o: V3 = [sec.frame.o[0] + x[0] * sh[0] + y[0] * sh[1], sec.frame.o[1] + x[1] * sh[0] + y[1] * sh[1], sec.frame.o[2] + x[2] * sh[0] + y[2] * sh[1]];
      const ax = sec.axis2;
      const axis3: V3 = [x[0] * ax[0] + y[0] * ax[1], x[1] * ax[0] + y[1] * ax[1], x[2] * ax[0] + y[2] * ax[1]];
      const perp2: V2 = [-ax[1], ax[0]];
      const tr = pts.map((p) => {
        const d = sub(p, o);
        const t = dot(d, axis3);
        const rho = Math.hypot(d[0] - t * axis3[0], d[1] - t * axis3[1], d[2] - t * axis3[2]);
        return { t, rho };
      });
      let pick: Seg2 | undefined;
      let pickCost = Infinity;
      for (const s of sec.segs) {
        if (segClass(s, ax) !== cls) continue;
        let cost = Infinity;
        for (const sign of [1, -1]) {
          let worst = 0;
          let sum = 0;
          for (const { t, rho } of tr) {
            const q: V2 = [t * ax[0] + sign * rho * perp2[0] + (sec.shift?.[0] ?? 0), t * ax[1] + sign * rho * perp2[1] + (sec.shift?.[1] ?? 0)];
            const dd = distSeg(q, s);
            worst = Math.max(worst, dd);
            sum += dd;
          }
          if (worst <= tolCurve) cost = Math.min(cost, sum);
        }
        if (cost < pickCost - 1e-12 || (Math.abs(cost - pickCost) <= 1e-12 && pick && s.name < pick.name)) {
          pick = s;
          pickCost = cost;
        }
      }
      if (pick) {
        names.set(hashes[i], `${featureId}.${sec.prefix}${pick.name}`);
        break;
      }
    }
  });
}

/** Names for the faces of a revolved tool: the caps of a partial revolve and the sides. */
export function nameRevolution(
  faces: any[],
  hashes: number[],
  info: { planar: boolean; c: V3; n: V3; type: string }[],
  featureId: string,
  frame: Frame,
  axis: V3,
  profiles: Profile[],
  scale: number,
  shift3: V3 = [0, 0, 0],
): Names {
  const names: Names = new Map();
  const tol = 1e-6 * (1 + scale);
  const cap = new Set<number>();
  info.forEach((f, i) => {
    if (!f.planar || Math.abs(dot(f.n, axis)) > 1e-6) return; // a disc across the axis is a side face
    const inSketch = Math.abs(dot(f.n, frame.n)) > 1 - 1e-9 && Math.abs(dot(sub(f.c, frame.o), frame.n)) < tol;
    names.set(hashes[i], `${featureId}.${inSketch ? "start" : "end"}`);
    cap.add(i);
  });
  // The axis and its shift as seen in the sketch's own coordinates (the axis may lie at a slant to the sketch axes).
  const axis2: V2 = [dot(axis, frame.x), dot(axis, frame.y)];
  const shift: V2 = [dot(shift3, frame.x), dot(shift3, frame.y)];
  nameRevolvedFaces(faces, hashes, info, (i) => cap.has(i), [{ frame, segs: profileSegs(profiles), prefix: "", axis2, shift }], scale, names, featureId);
  return names;
}
