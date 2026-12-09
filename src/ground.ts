// The way an imported part lies on the ground: the flat face it rests on, and the turn about z that lays the long
// side of the part along x. A file from another program keeps that program's idea of up (SolidWorks has y up), so
// a part opened from a file is laid on its ground with an Orient feature, as the Orient tool lays a part by hand.

import type { BuildResult } from "./engine.ts";
import type { FaceSig, V3 } from "./model.ts";
import { dot, orientTurn, rotateAbout } from "./model.ts";
import { resolvePlane } from "./match.ts";

/** Support planes whose areas differ by less than this fraction count as equal; the file's own bottom then wins. */
const TIE = 0.01;

/**
 * The Orient that lays a part on the ground, or null when the part already lies with its bottom down (or has no flat
 * face to rest on). The part rests on the largest flat area of a plane that has the whole part on one side; faces in
 * that plane count together. Among planes of equal area, the one facing most nearly down in the file is taken. Once
 * the part rests on that face, the longer side of the box around the part is turned along x.
 */
export function groundOf(r: Pick<BuildResult, "mesh" | "faces" | "bbox">): { face: FaceSig; spin: number } | null {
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
  const most = Math.max(0, ...planes.map((p) => p.area));
  if (!most) return null;
  const best = planes.filter((p) => p.area >= most * (1 - TIE)).sort((a, b) => a.n[2] - b.n[2])[0];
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
