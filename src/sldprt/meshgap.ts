// Distances from points to a triangle mesh, and the volume a mesh encloses. The check of a part with a sweep along a
// helix (helixCheck in features.ts) measures with these: the faces of the stored solid in the STEP translation can carry
// a flawed trim (a thread-runout cone measured 0.2 mm from points that lie on it), so its exact measures wobble, while
// its triangle mesh is sound.

export type TriMesh = { positions: ArrayLike<number>; indices: ArrayLike<number> };

/** The closest point of the triangle (a, b, c) to p, as the squared distance (Ericson, Real-Time Collision Detection). */
export function pointTriangleDist2(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (qx: number, qy: number, qz: number) => (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
  if (d1 <= 0 && d2 <= 0) return at(ax, ay, az);
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(bx, by, bz);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return at(ax + v * abx, ay + v * aby, az + v * abz);
  }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(cx, cy, cz);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at(ax + w * acx, ay + w * acy, az + w * acz);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz));
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return at(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/** A bounding-volume tree over the triangles of a mesh, for the nearest distance from a point. */
export class MeshTree {
  private readonly pos: ArrayLike<number>;
  private readonly idx: Uint32Array;
  private readonly order: Uint32Array;
  // Per node: the box (six numbers), and the children (or, for a leaf, the range of `order` as first and -count).
  private box: number[] = [];
  private lo: number[] = [];
  private hi: number[] = [];

  constructor(mesh: TriMesh) {
    this.pos = mesh.positions;
    this.idx = Uint32Array.from(mesh.indices as ArrayLike<number>);
    const n = this.idx.length / 3;
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    if (n) this.build(0, n);
  }

  private tri(t: number, k: number, axis: number): number {
    return this.pos[3 * this.idx[3 * t + k] + axis];
  }

  private build(start: number, end: number): number {
    const node = this.lo.length;
    this.lo.push(0);
    this.hi.push(0);
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = start; i < end; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) {
      const v = this.tri(this.order[i], k, a);
      if (v < b[a]) b[a] = v;
      if (v > b[3 + a]) b[3 + a] = v;
    }
    this.box.push(...b);
    if (end - start <= 4) {
      this.lo[node] = start;
      this.hi[node] = -(end - start);
      return node;
    }
    const axis = b[3] - b[0] >= b[4] - b[1] && b[3] - b[0] >= b[5] - b[2] ? 0 : b[4] - b[1] >= b[5] - b[2] ? 1 : 2;
    const mid = (start + end) >> 1;
    const key = (t: number) => this.tri(t, 0, axis) + this.tri(t, 1, axis) + this.tri(t, 2, axis);
    const sub = Array.from(this.order.subarray(start, end)).sort((p, q) => key(p) - key(q));
    this.order.set(sub, start);
    this.lo[node] = this.build(start, mid);
    this.hi[node] = this.build(mid, end);
    return node;
  }

  /** The distance from a point to the nearest triangle (Infinity for an empty mesh). */
  distance(px: number, py: number, pz: number): number {
    let best = Infinity;
    if (!this.lo.length) return best;
    const boxD2 = (node: number) => {
      const o = 6 * node;
      const dx = Math.max(this.box[o] - px, 0, px - this.box[o + 3]);
      const dy = Math.max(this.box[o + 1] - py, 0, py - this.box[o + 4]);
      const dz = Math.max(this.box[o + 2] - pz, 0, pz - this.box[o + 5]);
      return dx * dx + dy * dy + dz * dz;
    };
    const stack = [0];
    while (stack.length) {
      const node = stack.pop()!;
      if (boxD2(node) >= best) continue;
      if (this.hi[node] <= 0) {
        for (let i = this.lo[node]; i < this.lo[node] - this.hi[node]; i++) {
          const t = this.order[i];
          const d = pointTriangleDist2(px, py, pz, this.tri(t, 0, 0), this.tri(t, 0, 1), this.tri(t, 0, 2), this.tri(t, 1, 0), this.tri(t, 1, 1), this.tri(t, 1, 2), this.tri(t, 2, 0), this.tri(t, 2, 1), this.tri(t, 2, 2));
          if (d < best) best = d;
        }
        continue;
      }
      const l = this.lo[node], r = this.hi[node];
      // The nearer child is visited first (pushed last).
      if (boxD2(l) <= boxD2(r)) stack.push(r, l);
      else stack.push(l, r);
    }
    return Math.sqrt(best);
  }
}

/** The volume a closed mesh encloses, with the triangles turned outward (the absolute value of the signed sum). */
export function meshVolume(mesh: TriMesh): number {
  const p = mesh.positions, ix = mesh.indices;
  let v = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(v) / 6;
}
