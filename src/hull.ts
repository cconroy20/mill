// The convex hull of a set of points in space (the quickhull method): the smallest convex solid that holds the points,
// as a closed triangle mesh with its triangles facing out. Pure module.

/** The hull as a mesh: its corners (a subset of the points) and its triangles, three corner indices each, facing out. */
export interface Hull {
  positions: Float32Array;
  indices: Uint32Array;
}

interface Face {
  v: [number, number, number];
  /** The outward normal (unit) and the offset of the plane: a point p is outside by n . p - d. */
  n: [number, number, number];
  d: number;
  /** The points outside this face that no other face has claimed. */
  out: number[];
  alive: boolean;
}

/**
 * The convex hull of the points (x, y, z in turn), or null if the points do not span a solid (fewer than four, or all
 * on one plane).
 */
export function convexHull(pts: ArrayLike<number>): Hull | null {
  const n = Math.floor(pts.length / 3);
  if (n < 4) return null;
  const P = (i: number, k: number) => pts[3 * i + k];
  let big = 0;
  for (let i = 0; i < 3 * n; i++) big = Math.max(big, Math.abs(pts[i]));
  // Points closer to a face than this count as on it: a millionth of a micrometer per meter of the largest coordinate.
  const eps = Math.max(big, 1) * 1e-9 * 3;

  // The first solid: the two points farthest apart along an axis, the point farthest from their line, and the point
  // farthest from the plane of the three.
  const ext: number[] = [];
  for (let k = 0; k < 3; k++) {
    let lo = 0, hi = 0;
    for (let i = 1; i < n; i++) {
      if (P(i, k) < P(lo, k)) lo = i;
      if (P(i, k) > P(hi, k)) hi = i;
    }
    ext.push(lo, hi);
  }
  let a = ext[0], b = ext[1], best = -1;
  for (let k = 0; k < 3; k++) {
    const i = ext[2 * k], j = ext[2 * k + 1];
    const d = (P(j, 0) - P(i, 0)) ** 2 + (P(j, 1) - P(i, 1)) ** 2 + (P(j, 2) - P(i, 2)) ** 2;
    if (d > best) [a, b, best] = [i, j, d];
  }
  if (!(best > eps * eps)) return null;
  const ab = [P(b, 0) - P(a, 0), P(b, 1) - P(a, 1), P(b, 2) - P(a, 2)];
  let c = -1;
  best = 0;
  for (let i = 0; i < n; i++) {
    const w = [P(i, 0) - P(a, 0), P(i, 1) - P(a, 1), P(i, 2) - P(a, 2)];
    const x = [ab[1] * w[2] - ab[2] * w[1], ab[2] * w[0] - ab[0] * w[2], ab[0] * w[1] - ab[1] * w[0]];
    const d = x[0] * x[0] + x[1] * x[1] + x[2] * x[2];
    if (d > best) [c, best] = [i, d];
  }
  if (c < 0 || !(Math.sqrt(best) / Math.sqrt(ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2) > eps)) return null;
  const plane = (i: number, j: number, k: number): { n: [number, number, number]; d: number } | null => {
    const u = [P(j, 0) - P(i, 0), P(j, 1) - P(i, 1), P(j, 2) - P(i, 2)];
    const v = [P(k, 0) - P(i, 0), P(k, 1) - P(i, 1), P(k, 2) - P(i, 2)];
    const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 0)) return null;
    const nn: [number, number, number] = [nx / l, ny / l, nz / l];
    return { n: nn, d: nn[0] * P(i, 0) + nn[1] * P(i, 1) + nn[2] * P(i, 2) };
  };
  const base = plane(a, b, c)!;
  let dpt = -1;
  best = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(base.n[0] * P(i, 0) + base.n[1] * P(i, 1) + base.n[2] * P(i, 2) - base.d);
    if (d > best) [dpt, best] = [i, d];
  }
  if (dpt < 0 || !(best > eps)) return null;

  const faces: Face[] = [];
  // The face on the other side of each directed edge u -> v: edges are keyed u * n + v.
  const across = new Map<number, number>();
  const dist = (f: Face, i: number) => f.n[0] * P(i, 0) + f.n[1] * P(i, 1) + f.n[2] * P(i, 2) - f.d;
  const addFace = (i: number, j: number, k: number): number | null => {
    const pl = plane(i, j, k);
    if (!pl) return null;
    const id = faces.length;
    faces.push({ v: [i, j, k], n: pl.n, d: pl.d, out: [], alive: true });
    across.set(i * n + j, id);
    across.set(j * n + k, id);
    across.set(k * n + i, id);
    return id;
  };
  // The first four faces, each turned to face away from the fourth corner.
  const tet = [a, b, c, dpt];
  const center = [0, 1, 2].map((k) => (P(a, k) + P(b, k) + P(c, k) + P(dpt, k)) / 4);
  for (const [i, j, k] of [[0, 1, 2], [0, 3, 1], [1, 3, 2], [2, 3, 0]]) {
    let [x, y, z] = [tet[i], tet[j], tet[k]];
    const pl = plane(x, y, z)!;
    if (pl.n[0] * center[0] + pl.n[1] * center[1] + pl.n[2] * center[2] - pl.d > 0) [y, z] = [z, y];
    addFace(x, y, z);
  }
  // Each point outside the solid goes to the first face it lies outside.
  for (let i = 0; i < n; i++) {
    if (i === a || i === b || i === c || i === dpt) continue;
    for (const f of faces) {
      if (dist(f, i) > eps) {
        f.out.push(i);
        break;
      }
    }
  }
  const pending = faces.map((_, k) => k);
  while (pending.length) {
    const fi = pending.pop()!;
    const f = faces[fi];
    if (!f.alive || !f.out.length) continue;
    // The farthest point outside the face becomes a corner of the hull.
    let p = f.out[0];
    let far = dist(f, p);
    for (const i of f.out) {
      const d = dist(f, i);
      if (d > far) [p, far] = [i, d];
    }
    // The faces the point sees, found by walking across edges from the first.
    const seen = new Set<number>([fi]);
    const stack = [fi];
    while (stack.length) {
      const g = faces[stack.pop()!];
      for (let e = 0; e < 3; e++) {
        const h = across.get(g.v[(e + 1) % 3] * n + g.v[e]);
        if (h === undefined || seen.has(h)) continue;
        if (dist(faces[h], p) > eps) {
          seen.add(h);
          stack.push(h);
        }
      }
    }
    // The horizon: the edges of the seen faces whose other face is not seen, in the direction of the seen face.
    const horizon: [number, number][] = [];
    for (const s of seen) {
      const g = faces[s];
      for (let e = 0; e < 3; e++) {
        const u = g.v[e], v = g.v[(e + 1) % 3];
        const h = across.get(v * n + u);
        if (h === undefined || !seen.has(h)) horizon.push([u, v]);
      }
    }
    const orphans: number[] = [];
    for (const s of seen) {
      const g = faces[s];
      g.alive = false;
      for (const i of g.out) if (i !== p) orphans.push(i);
      g.out = [];
      for (let e = 0; e < 3; e++) {
        const key = g.v[e] * n + g.v[(e + 1) % 3];
        if (across.get(key) === s) across.delete(key);
      }
    }
    const made: number[] = [];
    for (const [u, v] of horizon) {
      const id = addFace(u, v, p);
      if (id !== null) made.push(id);
    }
    for (const i of orphans) {
      for (const m of made) {
        if (dist(faces[m], i) > eps) {
          faces[m].out.push(i);
          break;
        }
      }
    }
    pending.push(...made);
  }
  const live = faces.filter((f) => f.alive);
  const index = new Map<number, number>();
  const positions: number[] = [];
  const indices: number[] = [];
  for (const f of live)
    for (const i of f.v) {
      let j = index.get(i);
      if (j === undefined) {
        j = index.size;
        index.set(i, j);
        positions.push(P(i, 0), P(i, 1), P(i, 2));
      }
      indices.push(j);
    }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
