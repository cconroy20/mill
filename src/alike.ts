// Parts of one shape: parts of an assembly that are copies of one solid, though the file holds them as separate parts
// (a STEP file can carry the same bracket under two names, or a mirrored copy of a screw). An assembly drawing lists
// them on one line of its parts list, with one balloon and one drawing of the part.
//
// Two parts are alike when their meshes agree, within a small tolerance, in the number of faces, the volume, the area
// and the principal moments of inertia, and when neither is the mirror image of the other. The test for a mirror image
// is the sign of the product of the third moments along the three principal axes taken as a right-handed frame: that
// product keeps its sign under any turn of the part and changes it under a reflection. A part with a plane of symmetry
// has one of the third moments near zero and is its own mirror image.
import { meshInertia, principal } from "./massprops.ts";
import type { MeshData } from "./engine.ts";
import type { V3 } from "./model.ts";

export interface ShapeSig {
  faces: number;
  volume: number;
  area: number;
  /** Principal moments about the center of mass, ascending (mm^5). */
  moments: V3;
  /** +1 or -1 for a part that has a handedness, 0 for a part that is its own mirror image or whose axes are not fixed. */
  hand: number;
}

/** Relative tolerance for the volume, area and moments of two parts of one shape, whose meshes can differ slightly. */
const TOL = 5e-4;

/** The shape signature of a closed mesh, or null for a mesh that encloses no volume. */
export function shapeSig(mesh: Pick<MeshData, "positions" | "indices" | "faceGroups">): ShapeSig | null {
  const P = mesh.positions, T = mesh.indices;
  const inert = meshInertia(P, T);
  if (!inert || !(inert.volume > 0)) return null;
  const { moments, axes } = principal(inert.tensor);
  const c = inert.center;
  // A right-handed frame of the principal axes.
  const [a, b] = axes;
  const n: V3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const ax: V3[] = [a, b, n];
  let area = 0, vol = 0;
  const s3 = [0, 0, 0];
  const p = [0, 0, 0], q = [0, 0, 0], r = [0, 0, 0];
  for (let t = 0; t < T.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      p[k] = P[3 * T[t] + k] - c[k];
      q[k] = P[3 * T[t + 1] + k] - c[k];
      r[k] = P[3 * T[t + 2] + k] - c[k];
    }
    const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], e2 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    area += Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
    // The tetrahedron from the center of mass to the triangle: its signed volume and its integral of (u.x)^3, which is
    // the volume times h3(u.p, u.q, u.r) / 20 (h3 the sum of all monomials of degree three).
    const v = (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
    vol += v;
    for (let i = 0; i < 3; i++) {
      const u = ax[i];
      const x = u[0] * p[0] + u[1] * p[1] + u[2] * p[2];
      const y = u[0] * q[0] + u[1] * q[1] + u[2] * q[2];
      const z = u[0] * r[0] + u[1] * r[1] + u[2] * r[2];
      const h3 = x * x * x + y * y * y + z * z * z + x * x * (y + z) + y * y * (x + z) + z * z * (x + y) + x * y * z;
      s3[i] += (v * h3) / 20;
    }
  }
  if (vol < 0) for (let i = 0; i < 3; i++) s3[i] = -s3[i]; // an inside-out mesh
  // The axes are fixed only when the moments differ; each third moment counts only when it stands clear of the error
  // of the mesh. A third moment scales as the volume squared.
  const V2 = inert.volume * inert.volume;
  const apart = Math.min(moments[1] - moments[0], moments[2] - moments[1]) > 1e-3 * moments[2];
  const clear = s3.every((s) => Math.abs(s) > 1e-3 * V2);
  const hand = apart && clear ? Math.sign(s3[0] * s3[1] * s3[2]) : 0;
  return { faces: mesh.faceGroups.length, volume: inert.volume, area, moments, hand };
}

const near = (x: number, y: number) => Math.abs(x - y) <= TOL * Math.max(Math.abs(x), Math.abs(y));

/** True if two signatures are of one shape (see the head of the file). */
export function sameShape(a: ShapeSig, b: ShapeSig): boolean {
  return a.faces === b.faces && a.hand === b.hand && near(a.volume, b.volume) && near(a.area, b.area) && a.moments.every((m, k) => Math.abs(m - b.moments[k]) <= TOL * a.moments[2]);
}

/** A part to sort into shapes: its signature, and a key that parts of one line must share (material, bought or not, part number). */
export interface AlikeItem {
  id: string;
  sig: ShapeSig | null;
  key: string;
  /** Preferred as the part that names the line: a part not marked as a mirrored copy. */
  rank?: number;
}

/**
 * The part that stands for each part, by id: the first of its shape among `items` (the lowest rank, then the first in
 * the order given). A part with no signature stands for itself.
 */
export function alikeParts(items: AlikeItem[]): Map<string, string> {
  const out = new Map<string, string>();
  const order = items.map((it, k) => ({ it, k })).sort((x, y) => (x.it.rank ?? 0) - (y.it.rank ?? 0) || x.k - y.k);
  // Parts with the same key and number of faces are compared with the first part of each shape found so far.
  const buckets = new Map<string, AlikeItem[]>();
  for (const { it } of order) {
    if (!it.sig) {
      out.set(it.id, it.id);
      continue;
    }
    const bk = `${it.key}\u0000${it.sig.faces}`;
    const heads = buckets.get(bk) ?? [];
    const head = heads.find((h) => sameShape(h.sig!, it.sig!));
    if (head) out.set(it.id, head.id);
    else {
      out.set(it.id, it.id);
      heads.push(it);
      buckets.set(bk, heads);
    }
  }
  return out;
}

/** A name that marks a mirrored copy made by another program on export (as "ISO 4014_SCALED_id4019_X-1_Y1_Z1"). */
export const mirroredName = (name: string): boolean => /_SCALED_id\d+_X-?1_Y-?1_Z-?1$/.test(name);
