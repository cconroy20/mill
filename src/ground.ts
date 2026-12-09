// The way an imported part lies on the ground: the flat face it rests on, and the turn about z that lays the long
// side of the part along x. A file from another program keeps that program's idea of up (SolidWorks has y up), so
// a part opened from a file is laid on its ground with an Orient feature, as the Orient tool lays a part by hand.

import type { BuildResult } from "./engine.ts";
import type { FaceSig, V3 } from "./model.ts";
import { cross, dot, orientTurn, rotateAbout, unit } from "./model.ts";
import { resolvePlane } from "./match.ts";

/** Support planes whose areas differ by less than this fraction count as equal; the file's own bottom then wins. */
const TIE = 0.01;
/** Tipping angles (degrees) closer than this count as equal; the larger flat area then wins. */
const TIP_TIE = 1;

/**
 * The tipping angle of a part resting on a plane, in degrees: the angle the part turns through about the nearest edge
 * of the footprint before the center of mass passes over that edge. The footprint is the convex hull of the points
 * of the part in the plane, in coordinates of the plane. Negative when the center of mass lies outside the footprint.
 */
function tipAngle(points: [number, number][], com: [number, number], height: number): number {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  const upper: [number, number][] = [];
  for (const q of points) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (let i = points.length - 1; i >= 0; i--) {
    const q = points[i];
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  if (hull.length < 3) return -90;
  // The hull runs counterclockwise: the inward distance of the center of mass from each edge.
  let edge = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    edge = Math.min(edge, (ex * (com[1] - a[1]) - ey * (com[0] - a[0])) / Math.hypot(ex, ey));
  }
  return (Math.atan2(edge, Math.max(height, 0)) * 180) / Math.PI;
}

/**
 * The Orient that lays a part on the ground, or null when the part already lies with its bottom down (or has no flat
 * face to rest on). The part can rest on any plane of flat faces that has the whole part on one side, and rests on the
 * steadiest: the plane with the largest tipping angle, so a part on feet stands on the feet. Planes of nearly equal
 * steadiness go by the flat area in the plane (faces in one plane count together), then by the plane facing most
 * nearly down in the file. A part with no center of mass (a surface body) goes by area alone. Once the part rests on
 * that face, the longer side of the box around the part is turned along x.
 */
export function groundOf(r: Pick<BuildResult, "mesh" | "faces" | "bbox" | "centerOfMass">): { face: FaceSig; spin: number } | null {
  const pos = r.mesh?.positions;
  if (!pos?.length || !r.bbox) return null;
  const size = Math.hypot(r.bbox.max[0] - r.bbox.min[0], r.bbox.max[1] - r.bbox.min[1], r.bbox.max[2] - r.bbox.min[2]);
  const tol = Math.max(1e-3, 1e-6 * size);
  // The flat faces in a plane that the whole part lies below (on the side away from the normal), grouped by normal:
  // two such faces with the same normal lie in the same plane. The highest point of the part along a normal is
  // found once for each normal.
  const planes: { n: V3; top: number; area: number; faces: number[] }[] = [];
  r.faces.forEach((f, i) => {
    if (!f.planar || !(f.area > 0)) return;
    let p = planes.find((q) => dot(q.n, f.n) > 1 - 1e-9);
    if (!p) {
      let top = -Infinity;
      for (let k = 0; k < pos.length; k += 3) top = Math.max(top, pos[k] * f.n[0] + pos[k + 1] * f.n[1] + pos[k + 2] * f.n[2]);
      p = { n: f.n, top, area: 0, faces: [] };
      planes.push(p);
    }
    if (dot(f.c, f.n) < p.top - tol) return;
    p.area += f.area;
    p.faces.push(i);
  });
  let rests = planes.filter((p) => p.area > 0);
  if (!rests.length) return null;
  const com = r.centerOfMass;
  if (com && rests.length > 1) {
    // The tipping angle on each plane, from the points of the part in the plane.
    const tips = rests.map((p) => {
      const u = unit(cross(p.n, Math.abs(p.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const v = cross(p.n, u);
      const points: [number, number][] = [];
      for (let k = 0; k < pos.length; k += 3) {
        const q: V3 = [pos[k], pos[k + 1], pos[k + 2]];
        if (dot(q, p.n) > p.top - tol) points.push([dot(q, u), dot(q, v)]);
      }
      return tipAngle(points, [dot(com, u), dot(com, v)], p.top - dot(com, p.n));
    });
    const steadiest = Math.max(...tips);
    rests = rests.filter((_, i) => tips[i] >= steadiest - TIP_TIE);
  }
  const most = Math.max(...rests.map((p) => p.area));
  const best = rests.filter((p) => p.area >= most * (1 - TIE)).sort((a, b) => a.n[2] - b.n[2])[0];
  if (best.n[2] < -1 + 1e-9) return null;
  // The Orient names the largest face of the plane that its reference finds again, in that plane.
  const sigOf = (i: number): FaceSig => {
    const { c, n, name } = r.faces[i];
    return { c, n, ...(name ? { name } : {}) };
  };
  const face = best.faces.sort((a, b) => r.faces[b].area - r.faces[a].area).find((i) => best.faces.includes(resolvePlane(r.faces, sigOf(i), size).index));
  if (face === undefined) return null;
  // The part turned onto that face, as the Orient feature turns the part, measured across x and y.
  const { axis, angle } = orientTurn(best.n);
  const [ex, ey, ez] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map((e) => rotateAbout(e, axis, angle));
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let k = 0; k < pos.length; k += 3) {
    const x = pos[k] * ex[0] + pos[k + 1] * ey[0] + pos[k + 2] * ez[0];
    const y = pos[k] * ex[1] + pos[k + 1] * ey[1] + pos[k + 2] * ez[1];
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return { face: sigOf(face), spin: y1 - y0 > (x1 - x0) * 1.001 ? 90 : 0 };
}
