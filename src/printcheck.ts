// Checks of a part before 3D printing, and the turn that lays the part on the print bed. Pure module: works on
// the triangle mesh and the face list of a built part.

import type { Feature, V3 } from "./model.ts";
import { cross, dot, unit } from "./model.ts";

export interface Mesh {
  positions: Float32Array;
  indices: Uint32Array;
}
export interface FlatFace {
  id: number;
  n: V3;
  c: V3;
  planar: boolean;
  area: number;
}

/** A triangle counts as lying on the bed if its three corners are within this distance (mm) of the bed. */
const ON_BED = 0.02;

/** How far the part reaches along a direction: the largest and smallest of v . d over the vertices. */
function reach(mesh: Mesh, d: V3): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const s = p[i] * d[0] + p[i + 1] * d[1] + p[i + 2] * d[2];
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return [lo, hi];
}

/** The level of the bed along `down` when the part lies with `down` toward the bed: the farthest reach of the part that way. */
export function bedLevel(mesh: Mesh, down: V3): number {
  return reach(mesh, unit(down))[1];
}

/**
 * The area that needs support when the part is printed with `down` toward the bed: surfaces that face downward
 * and lean less than `angle` degrees from the horizontal, other than the surfaces that lie on the bed.
 */
export function overhangArea(mesh: Mesh, down: V3, angle: number): number {
  const d = unit(down);
  const limit = Math.cos((angle * Math.PI) / 180);
  const bed = reach(mesh, d)[1];
  const p = mesh.positions;
  const ix = mesh.indices;
  let area = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twice = Math.hypot(nx, ny, nz);
    if (twice < 1e-12) continue;
    if ((nx * d[0] + ny * d[1] + nz * d[2]) / twice <= limit) continue;
    const sa = p[a] * d[0] + p[a + 1] * d[1] + p[a + 2] * d[2];
    const sb = p[b] * d[0] + p[b + 1] * d[1] + p[b + 2] * d[2];
    const sc = p[c] * d[0] + p[c + 1] * d[1] + p[c + 2] * d[2];
    if (Math.min(sa, sb, sc) >= bed - ON_BED) continue; // on the bed
    area += twice / 2;
  }
  return area;
}

export interface BedChoice {
  /** The direction of the part that points at the bed. */
  down: V3;
  /** A flat face that lies on the bed (absent for "as modeled" when no flat face is at the bottom). */
  face?: number;
  /** The area of the part that touches the bed, the area that needs support, and the height of the print. */
  contact: number;
  overhang: number;
  height: number;
  /** True for the part as modeled (Z up). */
  asModeled: boolean;
}

/**
 * The ways to lay the part on the bed: on each flat face that the part can rest on, and as modeled. The list is in
 * order of merit: least area that needs support first, then the lower print, then the larger contact with the bed.
 */
export function bedChoices(mesh: Mesh, faces: FlatFace[], angle: number): BedChoice[] {
  const out: BedChoice[] = [];
  const seen: V3[] = [];
  const add = (down: V3, face: FlatFace | undefined, asModeled: boolean): void => {
    const d = unit(down);
    if (seen.some((s) => dot(s, d) > 1 - 1e-6)) {
      const same = out.find((o) => dot(o.down, d) > 1 - 1e-6)!;
      if (asModeled) same.asModeled = true;
      return;
    }
    const [lo, hi] = reach(mesh, d);
    // A flat face rests on the bed only if nothing of the part lies beyond the face.
    if (face && dot(face.c, d) < hi - ON_BED) return;
    seen.push(d);
    const contact = faces.filter((f) => f.planar && dot(f.n, d) > 1 - 1e-6 && dot(f.c, d) >= hi - ON_BED).reduce((a, f) => a + f.area, 0);
    out.push({ down: d, face: face?.id, contact, overhang: overhangArea(mesh, d, angle), height: hi - lo, asModeled });
  };
  for (const f of faces) if (f.planar) add(f.n, f, false);
  add([0, 0, -1], undefined, true);
  const total = out.reduce((a, o) => Math.max(a, o.overhang), 1);
  // Areas within a thousandth of the largest count as equal, so that rounding does not decide the order.
  const band = (o: BedChoice) => Math.round((o.overhang / total) * 1000);
  return out.sort((a, b) => band(a) - band(b) || a.height - b.height || b.contact - a.contact);
}

/**
 * The frame of the print bed in the coordinates of the part, for a part laid with `down` toward the bed: the
 * corner of the bed under the part, and the directions of the bed's X, Y and Z. The longer side of the part runs
 * along X, and the part stands in the middle of a bed of the given size.
 */
export function bedFrame(mesh: Mesh, down: V3, bed: [number, number]): { o: V3; x: V3; y: V3; z: V3; size: V3 } {
  const z = unit([-down[0], -down[1], -down[2]]);
  // Any direction square to z, kept steady for the usual cases: the world X axis, or Y if z runs along X. With z near
  // the world Z, the world X axis less its part along z: the axis as it stands is not square to a tilted z.
  let x = unit(cross(Math.abs(z[0]) > 0.9 ? [0, 1, 0] : [0, 0, 1], z));
  if (Math.abs(z[2]) > 0.9) x = unit([1 - z[0] * z[0], -z[0] * z[1], -z[0] * z[2]]);
  let y = cross(z, x);
  let [x0, x1] = reach(mesh, x);
  let [y0, y1] = reach(mesh, y);
  if (y1 - y0 > (x1 - x0) * 1.001) {
    // Turn a quarter about z: the long side along X.
    [x, y] = [y, [-x[0], -x[1], -x[2]] as V3];
    [x0, x1] = reach(mesh, x);
    [y0, y1] = reach(mesh, y);
  }
  const z0 = reach(mesh, z)[0];
  const size: V3 = [x1 - x0, y1 - y0, reach(mesh, z)[1] - z0];
  const cx = (x0 + x1) / 2 - bed[0] / 2;
  const cy = (y0 + y1) / 2 - bed[1] / 2;
  const o: V3 = [x[0] * cx + y[0] * cy + z[0] * z0, x[1] * cx + y[1] * cy + z[1] * z0, x[2] * cx + y[2] * cy + z[2] * z0];
  return { o, x, y, z, size };
}

/** The mesh in the coordinates of the print bed (see bedFrame). */
export function onBed<M extends Mesh>(mesh: M, frame: { o: V3; x: V3; y: V3; z: V3 }): M {
  const p = mesh.positions;
  const q = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const v: V3 = [p[i] - frame.o[0], p[i + 1] - frame.o[1], p[i + 2] - frame.o[2]];
    q[i] = dot(v, frame.x);
    q[i + 1] = dot(v, frame.y);
    q[i + 2] = dot(v, frame.z);
  }
  const out: any = { ...mesh, positions: q };
  const n = (mesh as any).normals as Float32Array | undefined;
  if (n) {
    const m = new Float32Array(n.length);
    for (let i = 0; i < n.length; i += 3) {
      const v: V3 = [n[i], n[i + 1], n[i + 2]];
      m[i] = dot(v, frame.x);
      m[i + 1] = dot(v, frame.y);
      m[i + 2] = dot(v, frame.z);
    }
    out.normals = m;
  }
  return out as M;
}

/** True if a part of the given size (as laid on the bed, long side along X) is inside the build volume, turned a quarter if need be. */
export function fitsBed(size: V3, bed: [number, number, number]): boolean {
  const e = 1e-6;
  return size[2] <= bed[2] + e && ((size[0] <= bed[0] + e && size[1] <= bed[1] + e) || (size[0] <= bed[1] + e && size[1] <= bed[0] + e));
}

export interface WallCheck {
  /** The thinnest wall found, in mm (Infinity if no wall was measured). */
  thinnest: number;
  /** The faces with a wall thinner than the limit behind them. */
  faces: number[];
  /** How many places were measured. */
  samples: number;
}

/**
 * Wall thickness: from the middle of a triangle, straight into the material, to the first surface met. A sample of
 * the triangles is measured (every k-th), enough to find thin walls without a long wait on a large part.
 */
export function wallCheck(mesh: Mesh & { faceGroups?: { start: number; count: number; faceId: number }[] }, minWall: number, budget = 6e7): WallCheck {
  const p = mesh.positions;
  const ix = mesh.indices;
  const tris = ix.length / 3;
  if (!tris) return { thinnest: Infinity, faces: [], samples: 0 };
  const step = Math.max(1, Math.ceil((tris * tris) / budget));
  // The face of each triangle.
  // Face ids of the native kernel are larger than 32 bits: kept as plain numbers.
  const faceOf = new Float64Array(tris).fill(-1);
  for (const g of mesh.faceGroups ?? []) for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) faceOf[t] = g.faceId;
  let thinnest = Infinity;
  const thin = new Set<number>();
  let samples = 0;
  for (let s = 0; s < tris; s += step) {
    const a = 3 * ix[3 * s], b = 3 * ix[3 * s + 1], c = 3 * ix[3 * s + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-10) continue;
    nx /= l; ny /= l; nz /= l;
    // The ray starts just inside the surface and runs against the outward normal.
    const ox = (p[a] + p[b] + p[c]) / 3 - nx * 1e-4;
    const oy = (p[a + 1] + p[b + 1] + p[c + 1]) / 3 - ny * 1e-4;
    const oz = (p[a + 2] + p[b + 2] + p[c + 2]) / 3 - nz * 1e-4;
    const dx = -nx, dy = -ny, dz = -nz;
    let near = Infinity;
    for (let t = 0; t < tris; t++) {
      if (t === s) continue;
      const i = 3 * ix[3 * t], j = 3 * ix[3 * t + 1], k = 3 * ix[3 * t + 2];
      // Moller-Trumbore.
      const e1x = p[j] - p[i], e1y = p[j + 1] - p[i + 1], e1z = p[j + 2] - p[i + 2];
      const e2x = p[k] - p[i], e2y = p[k + 1] - p[i + 1], e2z = p[k + 2] - p[i + 2];
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (det > -1e-12 && det < 1e-12) continue;
      const inv = 1 / det;
      const sx = ox - p[i], sy = oy - p[i + 1], sz = oz - p[i + 2];
      const u = (sx * hx + sy * hy + sz * hz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (dist > 1e-6 && dist < near) near = dist;
    }
    if (!isFinite(near)) continue;
    samples++;
    if (near < thinnest) thinnest = near;
    if (near < minWall && faceOf[s] >= 0) thin.add(faceOf[s]);
  }
  return { thinnest, faces: [...thin], samples };
}

/** The feature list with each hole of the Hole tool made larger by `clearance` (mm, on the diameter). Other features are untouched. */
export function withHoleClearance(features: Feature[], clearance: number): Feature[] {
  if (!clearance) return features;
  return features.map((f) => {
    if (f.type !== "hole") return f;
    const g = { ...f, diameter: f.diameter + clearance };
    if (f.cboreDia !== undefined) g.cboreDia = f.cboreDia + clearance;
    if (f.cskDia !== undefined) g.cskDia = f.cskDia + clearance;
    // The numbers no longer follow the standard size, and no expression may write the old numbers back.
    g.custom = true;
    if (g.exprs) {
      const { diameter: _d, cboreDia: _c, cskDia: _k, ...rest } = g.exprs;
      g.exprs = rest;
    }
    return g;
  });
}

export interface Placed {
  /** The plate (0 for the first), the corner of the piece on that plate, and whether the piece was turned a quarter to fit. */
  plate: number;
  x: number;
  y: number;
  turned: boolean;
  /** True if the piece is larger than the bed either way round. */
  tooLarge: boolean;
}

/**
 * Lay rectangular pieces on plates of the size of the bed, in rows, with a gap between pieces and to the edge.
 * The pieces are placed tallest first; the answer is in the order the pieces were given. A piece larger than the
 * bed gets a plate of its own.
 */
export function packPlates(sizes: [number, number][], bed: [number, number], gap = 6): Placed[] {
  const out: Placed[] = sizes.map(() => ({ plate: 0, x: 0, y: 0, turned: false, tooLarge: false }));
  const fit = (w: number, d: number) => w <= bed[0] - 2 * gap + 1e-9 && d <= bed[1] - 2 * gap + 1e-9;
  // Each piece with its long side along X if that fits, else turned.
  const items = sizes.map(([w, d], k) => {
    const turned = !fit(w, d) && fit(d, w);
    return { k, w: turned ? d : w, d: turned ? w : d, turned, tooLarge: !fit(w, d) && !fit(d, w) };
  });
  const order = [...items].sort((a, b) => b.d - a.d || b.w - a.w);
  let plate = 0;
  let x = gap;
  let y = gap;
  let row = 0; // the depth of the row being filled
  let used = false;
  for (const it of order) {
    if (it.tooLarge) continue;
    if (x + it.w > bed[0] - gap + 1e-9) {
      x = gap;
      y += row + gap;
      row = 0;
    }
    if (y + it.d > bed[1] - gap + 1e-9) {
      plate++;
      x = gap;
      y = gap;
      row = 0;
    }
    out[it.k] = { plate, x, y, turned: it.turned, tooLarge: false };
    x += it.w + gap;
    row = Math.max(row, it.d);
    used = true;
  }
  // Oversize pieces follow, one to a plate.
  for (const it of items) if (it.tooLarge) out[it.k] = { plate: (used ? plate + 1 : 0) + items.filter((q) => q.tooLarge && q.k < it.k).length, x: gap, y: gap, turned: false, tooLarge: true };
  return out;
}
