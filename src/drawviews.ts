// More kinds of views for the drawing sheet: sections on any plane (several, with steps), auxiliary views square to an
// inclined face, and breaks that shorten a long part. This module holds the geometry; drawing.ts places the views.
import { R } from "./kernel/index.ts";
import type { Prim } from "./dxf.ts";
import { projectionPrims } from "./dxf.ts";
import type { AuxView, PartBreak, SectionView, V2, V3 } from "./model.ts";
import type { SectionData } from "./drawing.ts";

type Axis3 = "x" | "y" | "z";
const IDX: Record<Axis3, number> = { x: 0, y: 1, z: 2 };

/** The main view that looks along an axis, so that a section normal to the axis can replace it. */
export const VIEW_OF_AXIS: Record<Axis3, "front" | "right" | "top"> = { y: "front", x: "right", z: "top" };
/** The axes along the horizontal (u) and vertical (v) direction of a main view, as indices of the part. */
const HOST_AXES = { front: [0, 2], top: [0, 1], right: [1, 2] } as const;
/** The run of a stepped cutting line: the axis along which the line steps from one plane to the next. */
const RUN: Record<Axis3, Axis3> = { x: "y", y: "x", z: "x" };
/** Seen from the side of the viewer, the cut keeps the half beyond the plane: y above it, x and z below it. */
export const KEEP_ABOVE: Record<Axis3, boolean> = { y: true, x: false, z: false };
/** The direction the section is viewed in, along the axis of the plane (the arrows of the cutting line point this way). */
export const LOOK_SIGN: Record<Axis3, number> = { y: 1, x: -1, z: -1 };

const vec = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

/** The planes of a section in mm: the coordinate of each leg and of each step wall, from the settings and the box. */
export function sectionPlanes(sv: SectionView, lo: V3, hi: V3): { legs: number[]; walls: number[]; limit: number; run: [number, number]; axis: number; runAxis: number } {
  const k = IDX[sv.axis];
  const r = IDX[RUN[sv.axis]];
  const clampOff = (off: number): number => {
    const limit = Math.max(0, (hi[k] - lo[k]) / 2 - Math.max(0.01, 1e-4 * (hi[k] - lo[k])));
    return (lo[k] + hi[k]) / 2 + Math.min(limit, Math.max(-limit, Number.isFinite(off) ? off : 0));
  };
  const limit = Math.max(0, (hi[k] - lo[k]) / 2 - Math.max(0.01, 1e-4 * (hi[k] - lo[k])));
  const rm = (lo[r] + hi[r]) / 2;
  const eps = Math.max(0.01, 1e-4 * (hi[r] - lo[r]));
  const steps = (sv.steps ?? [])
    .filter((q) => Number.isFinite(q.at) && Number.isFinite(q.offset))
    .map((q) => ({ at: rm + q.at, offset: q.offset }))
    .filter((q) => q.at > lo[r] + eps && q.at < hi[r] - eps)
    .sort((a, b) => a.at - b.at);
  return { legs: [clampOff(sv.offset), ...steps.map((q) => clampOff(q.offset))], walls: steps.map((q) => q.at), limit, run: [lo[r], hi[r]], axis: k, runAxis: r };
}

/** Whether the point lies inside the region the polylines enclose (even-odd rule). */
export function insideLoops(loops: V2[][], q: V2): boolean {
  let n = 0;
  for (const pts of loops) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      if (a[0] <= q[0] !== b[0] <= q[0]) {
        const y = a[1] + ((q[0] - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
        if (y > q[1]) n++;
      }
    }
  }
  return n % 2 === 1;
}

/**
 * The part cut by the planes of `sv` and the half that is kept, as lines and the boundary of the cut faces, in the
 * coordinates of the view that looks along the cut (front for y, right for x, top for z). The faces of the steps stand
 * edge-on in that view and are left out, so that the section shows the cut faces of the legs as one. Null when the cut
 * leaves no flat face to hatch.
 */
export function sectionProjection(body: any, sv: SectionView): SectionData | null {
  const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
  const pl = sectionPlanes(sv, bmin, bmax);
  const k = pl.axis;
  const r = pl.runAxis;
  const pad = 10 + Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]);
  const above = KEEP_ABOVE[sv.axis];
  // One box for each leg removes the side of its plane that the section does not keep, along the length of the leg.
  const bounds = [bmin[r] - pad, ...pl.walls, bmax[r] + pad];
  const tools: any[] = [];
  const made: any[] = [];
  let half: any = null;
  try {
    pl.legs.forEach((at, i) => {
      const lo: V3 = [bmin[0] - pad, bmin[1] - pad, bmin[2] - pad];
      const hi: V3 = [bmax[0] + pad, bmax[1] + pad, bmax[2] + pad];
      if (above) hi[k] = at;
      else lo[k] = at;
      lo[r] = bounds[i];
      hi[r] = bounds[i + 1];
      tools.push(R.makeBox(lo, hi));
    });
    half = body;
    for (const t of tools) {
      half = half.cut(t);
      made.push(half);
    }
    const sign = above ? -1 : 1;
    const to2 = (q: V3): V2 => (sv.axis === "y" ? [q[0], q[2]] : sv.axis === "x" ? [q[1], q[2]] : [q[0], q[1]]);
    const boundary: V2[][] = [];
    for (const f of half.faces) {
      if (f.geomType !== "PLANE") continue;
      const n = vec(f.normalAt());
      const c = vec(f.center);
      if (Math.abs(n[k] - sign) > 1e-6) continue;
      let leg = 0;
      while (leg < pl.walls.length && c[r] > pl.walls[leg]) leg++;
      if (Math.abs(c[k] - pl.legs[leg]) > 1e-6) continue;
      for (const e of f.edges) {
        const pts: V2[] = [];
        const steps = e.geomType === "LINE" ? 1 : 32;
        for (let i = 0; i <= steps; i++) pts.push(to2(vec(e.pointAt(i / steps))));
        boundary.push(pts);
      }
    }
    if (!boundary.length) return null;
    let prims = projectionPrims(half, sv.axis === "y" ? "front" : sv.axis === "x" ? "left" : "bottom");
    // Step walls: lines along a wall inside the cut faces on both sides of it.
    if (pl.walls.length) {
      const size = Math.max(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]);
      const d = 1e-3 * size;
      const along = (a: V2, b: V2, w: number) => Math.abs(a[0] - w) < 1e-6 * size && Math.abs(b[0] - w) < 1e-6 * size;
      prims = prims.filter((p) => {
        if (p.t !== "line" || p.layer === "HIDDEN") return true;
        const w = pl.walls.find((x) => along(p.a, p.b, x));
        if (w === undefined) return true;
        const m: V2 = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
        return !(insideLoops(boundary, [w - d, m[1]]) && insideLoops(boundary, [w + d, m[1]]));
      });
    }
    return { axis: sv.axis, front: prims, boundary, cut: pl.legs[0], lo: bmin[k], hi: bmax[k], legs: pl.legs, walls: pl.walls };
  } finally {
    try {
      for (const t of tools) t.delete?.();
      for (const m of made) m.delete?.();
    } catch {
      /* memory is reclaimed with the worker */
    }
  }
}

// ---------- auxiliary views ----------

/** A flat face that is not square to any axis, one the dialog offers for an auxiliary view. */
export interface InclinedFace {
  c: V3;
  n: V3;
  /** The tilt of the face from the plane square to the axis nearest its normal, degrees. */
  deg: number;
  area: number;
}

const unit = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

const inclinedCache = new WeakMap<object, InclinedFace[]>();
/** The flat faces of the solid that are sloped to all three axes or to two of them, one entry for each plane, largest first. */
export function inclinedFaces(body: any): InclinedFace[] {
  if (!body || typeof body !== "object") return [];
  const kept = inclinedCache.get(body);
  if (kept) return kept;
  const out: InclinedFace[] = [];
  try {
    const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
    const tol = 1e-5 * Math.max(1, Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]));
    for (const f of body.faces as any[]) {
      if (f.geomType !== "PLANE") continue;
      const n = unit(vec(f.normalAt()));
      // Square to an axis: the normal lies along one.
      if (n.some((q) => Math.abs(q) > 1 - 1e-6)) continue;
      const c = vec(f.center);
      let area = 0;
      try {
        area = R.measureArea(f);
      } catch {
        area = 0;
      }
      const same = out.find((q) => Math.abs(dot(q.n, n) - 1) < 1e-6 && Math.abs(dot(q.c, n) - dot(c, n)) < tol);
      if (same) {
        same.area += area;
        continue;
      }
      const near = Math.min(...n.map((q) => Math.acos(Math.min(1, Math.abs(q))) * (180 / Math.PI)));
      // The angle of the normal from the axis nearest it: the face is tilted this far from the plane square to that axis.
      out.push({ c, n, deg: Math.round(near * 100) / 100 || 0, area });
    }
  } catch {
    return [];
  }
  out.sort((a, b) => b.area - a.area);
  inclinedCache.set(body, out);
  return out;
}

/** An auxiliary view: the part seen along the normal of a face, placed from the view in which the face stands edge-on. */
export interface AuxData {
  /** Visible lines in the coordinates of the view: u along `h`, v along `v` (3D unit vectors). */
  prims: Prim[];
  h: V3;
  v: V3;
  n: V3;
  /** The main view that carries the view arrow and the view in projection, and the way the view stands from it on the sheet. */
  parent: "front" | "top" | "right";
  stand: "up" | "down" | "left" | "right";
  /** The sheet direction (in the axes of the parent) from the part toward the viewer of the face. */
  toward: V2;
  /** The face in the coordinates of the view: its box. */
  face: { u0: number; u1: number; v0: number; v1: number } | null;
}

/** The axes of a main view on its sheet and its line of sight (unit vectors of the part). */
const PARENT_AXES: Record<"front" | "top" | "right", { r: V3; u: V3; look: V3 }> = {
  front: { r: [1, 0, 0], u: [0, 0, 1], look: [0, 1, 0] },
  top: { r: [1, 0, 0], u: [0, 1, 0], look: [0, 0, 1] },
  right: { r: [0, 1, 0], u: [0, 0, 1], look: [1, 0, 0] },
};
export const PARENT_UV = PARENT_AXES;

/** The picture axes and the placement of the auxiliary view of a face with normal `n0`. */
export function auxFrame(n0: V3): Pick<AuxData, "h" | "v" | "n" | "parent" | "stand" | "toward"> {
  const n = unit(n0);
  // The parent sees the face most nearly edge-on: its line of sight is the most nearly square to the normal.
  const names = ["front", "top", "right"] as const;
  const parent = names.reduce((b, q) => (Math.abs(dot(n, PARENT_AXES[q].look)) < Math.abs(dot(n, PARENT_AXES[b].look)) - 1e-9 ? q : b), names[0]);
  const pa = PARENT_AXES[parent];
  const ns: V2 = [dot(n, pa.r), dot(n, pa.u)];
  let h: V3;
  let stand: AuxData["stand"];
  if (Math.abs(ns[1]) >= Math.abs(ns[0])) {
    // Stands above or below: the horizontal axis runs along the trace of the face, to the right on the sheet.
    h = [pa.r[0] * -ns[1] + pa.u[0] * ns[0], pa.r[1] * -ns[1] + pa.u[1] * ns[0], pa.r[2] * -ns[1] + pa.u[2] * ns[0]];
    if (dot(h, pa.r) < 0) h = scale3(h, -1);
    stand = ns[1] >= 0 ? "up" : "down";
  } else {
    // Stands to a side: the horizontal axis runs along the line of sight of the parent, as in a right or left view.
    h = pa.look;
    if (dot(cross(n, h), pa.u) < 0) h = scale3(h, -1);
    stand = ns[0] >= 0 ? "right" : "left";
  }
  h = unit(sub3(h, scale3(n, dot(h, n))));
  return { h, v: cross(n, h), n, parent, stand, toward: unit([ns[0], ns[1], 0]).slice(0, 2) as V2 };
}

/** The part seen along the normal of the face of `av`, its visible lines in the picture coordinates, and the face box. */
export function auxProjection(body: any, av: AuxView): AuxData | null {
  const fr = auxFrame(av.n);
  if (!Number.isFinite(fr.h[0]) || Math.hypot(...av.n) < 1e-9) return null;
  const cam = new R.ProjectionCamera([0, 0, 0], fr.n, fr.h);
  let prims: Prim[];
  try {
    prims = projectionPrims(body, cam).filter((p) => p.layer !== "HIDDEN");
  } finally {
    cam.delete?.();
  }
  // The box of the faces in the plane of the face picked, in picture coordinates.
  let face: AuxData["face"] = null;
  try {
    const d = dot(av.c, fr.n);
    const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
    const tol = 1e-5 * Math.max(1, Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]));
    for (const f of body.faces as any[]) {
      if (f.geomType !== "PLANE") continue;
      const n = unit(vec(f.normalAt()));
      if (Math.abs(dot(n, fr.n) - 1) > 1e-6 || Math.abs(dot(vec(f.center), fr.n) - d) > tol) continue;
      for (const e of f.edges) {
        const steps = e.geomType === "LINE" ? 1 : 24;
        for (let i = 0; i <= steps; i++) {
          const q = vec(e.pointAt(i / steps));
          const u = dot(q, fr.h);
          const v = dot(q, fr.v);
          face = face ? { u0: Math.min(face.u0, u), u1: Math.max(face.u1, u), v0: Math.min(face.v0, v), v1: Math.max(face.v1, v) } : { u0: u, u1: u, v0: v, v1: v };
        }
      }
    }
  } catch {
    face = null;
  }
  return { prims, ...fr, face };
}

// ---------- breaks ----------

/** A break in the coordinates of a view: the stretch [z0, z1] left out and the gap g that stands in its place. */
export interface BreakMap {
  z0: number;
  z1: number;
  g: number;
}

/** The breaks that apply to a view whose axes are given (axis index and sign along u and v). */
export function breakMaps(breaks: readonly PartBreak[], m: { u: [number, number]; v: [number, number] }, lo: V3, hi: V3): { u?: BreakMap; v?: BreakMap } {
  const out: { u?: BreakMap; v?: BreakMap } = {};
  for (const b of breaks) {
    const k = IDX[b.axis];
    const L = hi[k] - lo[k];
    const from = Math.max(lo[k], Math.min(b.from, b.to));
    const to = Math.min(hi[k], Math.max(b.from, b.to));
    const g = 0.04 * L;
    if (!(L > 0) || to - from < 2 * g) continue;
    for (const d of ["u", "v"] as const) {
      const [axis, sg] = m[d];
      if (axis !== k || out[d]) continue;
      out[d] = sg > 0 ? { z0: from, z1: to, g } : { z0: -to, z1: -from, g };
    }
  }
  return out;
}

/** Where a coordinate goes when the stretch of the break is left out: the far side moves up to the gap. */
export const squeeze = (q: number, b?: BreakMap): number => (!b ? q : q <= b.z0 ? q : q >= b.z1 ? q - (b.z1 - b.z0) + b.g : b.z0 + ((q - b.z0) / (b.z1 - b.z0)) * b.g);

/** The lines of a view with the stretch of a break left out along u (k = 0) or v (k = 1), the far side moved up. */
export function breakPrims(prims: Prim[], k: 0 | 1, b: BreakMap): Prim[] {
  const out: Prim[] = [];
  const mv = (q: V2, d: number): V2 => (k === 0 ? [q[0] - d, q[1]] : [q[0], q[1] - d]);
  const shiftBy = b.z1 - b.z0 - b.g;
  // The pieces of segment a-b that lie outside the stretch, the far piece moved.
  const clip = (a: V2, c: V2): [V2, V2][] => {
    const pa = a[k];
    const pc = c[k];
    const lo = Math.min(pa, pc);
    const hi = Math.max(pa, pc);
    if (lo >= b.z1 - 1e-9) return [[mv(a, shiftBy), mv(c, shiftBy)]];
    if (hi <= b.z0 + 1e-9) return [[a, c]];
    if (lo > b.z0 && hi < b.z1) return [];
    const at = (z: number): V2 => {
      const t = (z - pa) / (pc - pa);
      return [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
    };
    const pieces: [V2, V2][] = [];
    const [first, last] = pa <= pc ? [a, c] : [c, a];
    if (lo < b.z0) pieces.push([first, at(b.z0)]);
    if (hi > b.z1) pieces.push([mv(at(b.z1), shiftBy), mv(last, shiftBy)]);
    return pieces;
  };
  for (const p of prims) {
    if (p.t === "line") {
      for (const [a, c] of clip(p.a, p.b)) out.push({ ...p, a, b: c });
    } else if (p.t === "poly") {
      // Pieces that meet end to end stay one polyline.
      let run: V2[] = [];
      const flush = () => {
        if (run.length > 1) out.push({ ...p, pts: run, closed: false });
        run = [];
      };
      const seq = p.closed ? [...p.pts, p.pts[0]] : p.pts;
      for (let i = 0; i + 1 < seq.length; i++) {
        for (const [a, c] of clip(seq[i], seq[i + 1])) {
          const last = run[run.length - 1];
          if (!last || Math.hypot(last[0] - a[0], last[1] - a[1]) > 1e-9) {
            flush();
            run.push(a);
          }
          run.push(c);
        }
      }
      flush();
    } else {
      // A circle or an arc keeps its whole shape on the side of the stretch where its center stands.
      const z = p.c[k];
      if (z > b.z0 && z < b.z1) continue;
      out.push(z >= b.z1 ? { ...p, c: mv(p.c, shiftBy) } : p);
    }
  }
  return out;
}

/**
 * A break line across a view at the paper coordinate `at` along the break, from `lo` to `hi` across it: straight, with a
 * short zigzag in the middle. `vertical` runs the line up the sheet (a break along u).
 */
export function breakLine(at: number, lo: number, hi: number, vertical: boolean): V2[] {
  const m = (lo + hi) / 2;
  const w = 1.6;
  const L = Math.min(5, (hi - lo) / 4);
  const P = (across: number, along: number): V2 => (vertical ? [at + along, across] : [across, at + along]);
  return [P(lo, 0), P(m - L, 0), P(m - L / 2, w), P(m, -w), P(m + L / 2, w), P(m + L, 0), P(hi, 0)];
}

// ---------- cutting lines ----------

/** The phantom dashes of a cutting line along a polyline: a long dash, two short dashes, with gaps between. */
export function phantomDashes(pts: V2[]): [V2, V2][] {
  const out: [V2, V2][] = [];
  const pattern: [number, boolean][] = [[6.35, true], [1.27, false], [1.27, true], [1.27, false], [1.27, true], [1.27, false]];
  let k = 0;
  let left = pattern[0][0];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    let s = 0;
    while (s < len - 1e-9) {
      const e = Math.min(len, s + left);
      if (pattern[k][1]) out.push([[a[0] + ((b[0] - a[0]) * s) / len, a[1] + ((b[1] - a[1]) * s) / len], [a[0] + ((b[0] - a[0]) * e) / len, a[1] + ((b[1] - a[1]) * e) / len]]);
      left -= e - s;
      s = e;
      if (left <= 1e-9) {
        k = (k + 1) % pattern.length;
        left = pattern[k][0];
      }
    }
  }
  return out;
}

/** What the paper position of a view maps for the cutting line. */
export interface HostMap {
  tu: (u: number) => number;
  tv: (v: number) => number;
  pb: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * The cutting line of a section on a host view that shows the plane edge-on, in sheet coordinates, and the direction
 * the arrows at its ends point. A section with steps needs the host that shows both the axis of the plane and the run
 * of the line (the top view for x and y, the front view for z). Null where the host does not show it.
 */
export function cutLine(sec: Pick<SectionData, "axis" | "legs" | "walls" | "cut">, host: "front" | "top" | "right", map: HostMap, over: number): { pts: V2[]; dir: V2 } | null {
  const [ua, va] = HOST_AXES[host];
  const k = IDX[sec.axis];
  if (ua !== k && va !== k) return null;
  const legs = sec.legs ?? [sec.cut];
  const walls = sec.walls ?? [];
  // The coordinate of the host that the run goes along, and the one the plane is on.
  const planeIsU = ua === k;
  const T = (plane: number, run: number): V2 => (planeIsU ? [map.tu(plane), map.tv(run)] : [map.tu(run), map.tv(plane)]);
  const runLo = (planeIsU ? map.pb.y0 : map.pb.x0) - over;
  const runHi = (planeIsU ? map.pb.y1 : map.pb.x1) + over;
  const pts: V2[] = [];
  if (walls.length) {
    if (ua !== IDX[RUN[sec.axis]] && va !== IDX[RUN[sec.axis]]) return null;
    const alongHost = (p: V2): number => (planeIsU ? p[1] : p[0]);
    const mapRun = (run: number): number => alongHost(T(0, run));
    const first = T(legs[0], 0);
    pts.push(planeIsU ? [first[0], runLo] : [runLo, first[1]]);
    walls.forEach((w, i) => {
      const a = T(legs[i], 0);
      const b = T(legs[i + 1], 0);
      const x = mapRun(w);
      pts.push(planeIsU ? [a[0], x] : [x, a[1]], planeIsU ? [b[0], x] : [x, b[1]]);
    });
    const last = T(legs[legs.length - 1], 0);
    pts.push(planeIsU ? [last[0], runHi] : [runHi, last[1]]);
  } else {
    const a = T(legs[0], 0);
    pts.push(planeIsU ? [a[0], runLo] : [runLo, a[1]], planeIsU ? [a[0], runHi] : [runHi, a[1]]);
  }
  // The arrows point the way the section is viewed: along the sign of the axis of the plane, as it runs on the host.
  const s = LOOK_SIGN[sec.axis];
  return { pts, dir: planeIsU ? [s, 0] : [0, s] };
}

/** Arrow at the end of a cutting line: the shaft and the head, and the center of the letter beyond it. */
export function cutArrow(end: V2, dir: V2, letterW: number, letterH: number): { shaft: [V2, V2]; head: [V2, V2, V2]; letter: V2 } {
  const base: V2 = [end[0] + dir[0] * 6, end[1] + dir[1] * 6];
  const tip: V2 = [end[0] + dir[0] * 10.6, end[1] + dir[1] * 10.6];
  const n: V2 = [-dir[1] * 0.7, dir[0] * 0.7];
  const ext = Math.abs(dir[0]) > 0.5 ? letterW / 2 + 0.5 : letterH / 2;
  return { shaft: [end, base], head: [tip, [base[0] - n[0], base[1] - n[1]], [base[0] + n[0], base[1] + n[1]]], letter: [end[0] + dir[0] * (12 + ext), end[1] + dir[1] * (12 + ext)] };
}
