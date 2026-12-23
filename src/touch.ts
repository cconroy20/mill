// Which closed shells of a mesh touch: two shells touch where a triangle of one comes within a distance of a triangle
// of the other. The shells that touch, directly or through others, form one connected piece. Pure module. The
// distances follow Ericson, "Real-Time Collision Detection" (2005): the closest point of a triangle to a point (5.1.5),
// the closest points of two segments (5.1.9), and a segment against a triangle (5.3.6).

import type { Mesh } from "./printcheck.ts";

/** A shell of a mesh: its vertices and its triangles (indices into the whole mesh), as ranges. */
export interface Shell {
  /** The first index of the shell's triangles in `indices`, and how many indices (three per triangle). */
  start: number;
  count: number;
}

type P = [number, number, number];

const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P, b: P): P => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The squared distance from p to the triangle abc. */
function pointTriangle2(p: P, a: P, b: P, c: P): number {
  const q = closestOnTriangle(p, a, b, c);
  return dot(sub(p, q), sub(p, q));
}

/** The point of the triangle abc closest to p. */
function closestOnTriangle(p: P, a: P, b: P, c: P): P {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return (a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return (b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return ([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]);
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return (c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return ([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return ([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]);
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den, w = vc * den;
  return ([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** The squared distance between the segments p1 q1 and p2 q2. */
function segmentSegment2(p1: P, q1: P, p2: P, q2: P): number {
  const [x, y] = closestOnSegments(p1, q1, p2, q2);
  return dot(sub(x, y), sub(x, y));
}

/** The closest points of the segments p1 q1 and p2 q2, on the first and on the second. */
function closestOnSegments(p1: P, q1: P, p2: P, q2: P): [P, P] {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s: number, t: number;
  if (a <= 1e-24 && e <= 1e-24) return [p1, p2];
  if (a <= 1e-24) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-24) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = dot(d1, d2);
      const den = a * e - b * b;
      s = den > 1e-24 ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  return [
    [p1[0] + d1[0] * s, p1[1] + d1[1] * s, p1[2] + d1[2] * s],
    [p2[0] + d2[0] * t, p2[1] + d2[1] * t, p2[2] + d2[2] * t],
  ];
}

/** The closest points of two triangles that do not cross, on the first and on the second, with the squared distance. */
function closestOnTriangles(t1: [P, P, P], t2: [P, P, P]): { a: P; b: P; d2: number } {
  let best = { a: t1[0], b: t2[0], d2: Infinity };
  const consider = (a: P, b: P) => {
    const d2 = dot(sub(a, b), sub(a, b));
    if (d2 < best.d2) best = { a, b, d2 };
  };
  for (const p of t1) consider(p, closestOnTriangle(p, t2[0], t2[1], t2[2]));
  for (const p of t2) consider(closestOnTriangle(p, t1[0], t1[1], t1[2]), p);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const [a, b] = closestOnSegments(t1[i], t1[(i + 1) % 3], t2[j], t2[(j + 1) % 3]);
      consider(a, b);
    }
  return best;
}

/** True if the segment pq crosses the triangle abc. */
function segmentCrosses(p: P, q: P, a: P, b: P, c: P): boolean {
  const ab = sub(b, a), ac = sub(c, a), qp = sub(p, q);
  const n = cross(ab, ac);
  const d = dot(qp, n);
  if (Math.abs(d) < 1e-30) return false;
  const ap = sub(p, a);
  let t = dot(ap, n);
  const e = cross(qp, ap);
  let v = dot(ac, e);
  let w = -dot(ab, e);
  if (d < 0) {
    t = -t;
    v = -v;
    w = -w;
  }
  const dd = Math.abs(d);
  return t >= 0 && t <= dd && v >= 0 && w >= 0 && v + w <= dd;
}

/** A place where one set of shells comes close to another: a point of the first, the closest point of the second, the distance, and the shell of the second (an index into its list) that holds the point. */
export interface Place {
  a: P;
  b: P;
  d: number;
  shell: number;
}

/**
 * The most cubes of the grid that closestPlaces sets up, the most places of triangles in the cubes, and the most points
 * of `from` that the search takes: bounds on the memory and the time of the search.
 */
const PLACE_CELLS = 2_000_000;
const PLACE_ITEMS = 20_000_000;
const PLACE_POINTS = 50_000;

/**
 * The places where the shells `from` come closest to the shells `to`, within `reach`: from points of `from` (the
 * corners of its triangles, and points `spacing` apart across a larger triangle), the closest point of `to`. Only the
 * places within `slack` of the closest are given, closest first; none where nothing of `to` lies within `reach`. The
 * triangles of `to` near `from` stand in a grid of cubes. Each cube knows how many cubes away the nearest triangle
 * lies, so that a point far from `to` is passed over at once, and a point near `to` searches the cubes outward from its
 * own only as far as its closest triangle so far.
 */
export function closestPlaces(m: Mesh, from: Shell[], to: Shell[], reach: number, slack: number, spacing = 1): Place[] {
  const p = m.positions;
  const ix = m.indices;
  // The region: the box of `from`, grown by `reach`.
  const lo: P = [Infinity, Infinity, Infinity];
  const hi: P = [-Infinity, -Infinity, -Infinity];
  let area = 0;
  for (const s of from) {
    const b = shellBox(m, s);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], b.lo[k] - reach);
      hi[k] = Math.max(hi[k], b.hi[k] + reach);
    }
    for (let k = s.start; k < s.start + s.count; k += 3) area += triangleArea(p, 3 * ix[k], 3 * ix[k + 1], 3 * ix[k + 2]);
  }
  if (!isFinite(lo[0])) return [];
  // The triangles of `to` that reach into the region, with the shell of each: counted, then listed.
  const reaches = (k: number) => {
    const a = 3 * ix[k], b = 3 * ix[k + 1], c = 3 * ix[k + 2];
    for (let q = 0; q < 3; q++) if (Math.min(p[a + q], p[b + q], p[c + q]) > hi[q] || Math.max(p[a + q], p[b + q], p[c + q]) < lo[q]) return false;
    return true;
  };
  const near = to.map((s) => {
    const b = shellBox(m, s);
    return !(b.lo[0] > hi[0] || b.hi[0] < lo[0] || b.lo[1] > hi[1] || b.hi[1] < lo[1] || b.lo[2] > hi[2] || b.hi[2] < lo[2]);
  });
  let nt = 0;
  for (const [j, s] of to.entries()) if (near[j]) for (let k = s.start; k < s.start + s.count; k += 3) if (reaches(k)) nt++;
  if (!nt) return [];
  const tris = new Int32Array(nt);
  const triShell = new Int32Array(nt);
  nt = 0;
  for (const [j, s] of to.entries())
    if (near[j])
      for (let k = s.start; k < s.start + s.count; k += 3)
        if (reaches(k)) {
          tris[nt] = k;
          triShell[nt++] = j;
        }
  // The grid: cubes of side h, at most PLACE_CELLS of them, no smaller than `spacing`, and large enough that the
  // triangles stand in no more than PLACE_ITEMS cubes in all (each triangle in the cubes its box reaches).
  const ext = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  let h = Math.max(spacing, reach / 16, Math.cbrt((ext[0] * ext[1] * ext[2]) / PLACE_CELLS));
  let n = [1, 1, 1];
  const cellOf = (v: number, k: number) => Math.min(n[k] - 1, Math.max(0, Math.floor((v - lo[k]) / h)));
  const r = new Int32Array(6);
  const range = (t: number) => {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    for (let k = 0; k < 3; k++) {
      r[2 * k] = cellOf(Math.min(p[a + k], p[b + k], p[c + k]), k);
      r[2 * k + 1] = cellOf(Math.max(p[a + k], p[b + k], p[c + k]), k);
    }
  };
  let total = 0;
  for (;;) {
    n = ext.map((e) => Math.max(1, Math.ceil(e / h)));
    total = 0;
    for (let i = 0; i < tris.length && total <= PLACE_ITEMS; i++) {
      range(tris[i]);
      total += (r[1] - r[0] + 1) * (r[3] - r[2] + 1) * (r[5] - r[4] + 1);
    }
    if (total <= PLACE_ITEMS) break;
    h *= 1.5;
  }
  const cells = n[0] * n[1] * n[2];
  const head = new Int32Array(cells + 1);
  for (let i = 0; i < tris.length; i++) {
    range(tris[i]);
    for (let z = r[4]; z <= r[5]; z++) for (let y = r[2]; y <= r[3]; y++) for (let x = r[0]; x <= r[1]; x++) head[(z * n[1] + y) * n[0] + x + 1]++;
  }
  for (let c = 0; c < cells; c++) head[c + 1] += head[c];
  const fill = head.slice(0, cells);
  const items = new Int32Array(total);
  for (let i = 0; i < tris.length; i++) {
    range(tris[i]);
    for (let z = r[4]; z <= r[5]; z++) for (let y = r[2]; y <= r[3]; y++) for (let x = r[0]; x <= r[1]; x++) items[fill[(z * n[1] + y) * n[0] + x]++] = i;
  }
  // How many cubes away the nearest cube with a triangle lies (the largest step along an axis), from a search outward.
  const away = new Int16Array(cells).fill(-1);
  const queue = new Int32Array(cells);
  let qn = 0;
  for (let c = 0; c < cells; c++)
    if (head[c + 1] > head[c]) {
      away[c] = 0;
      queue[qn++] = c;
    }
  for (let qi = 0; qi < qn; qi++) {
    const c = queue[qi];
    const x = c % n[0], y = Math.floor(c / n[0]) % n[1], z = Math.floor(c / (n[0] * n[1]));
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy, Z = z + dz;
          if (X < 0 || Y < 0 || Z < 0 || X >= n[0] || Y >= n[1] || Z >= n[2]) continue;
          const o = (Z * n[1] + Y) * n[0] + X;
          if (away[o] >= 0) continue;
          away[o] = away[c] + 1;
          queue[qn++] = o;
        }
  }
  // The points of `from`: corners, and points across the larger triangles, approximately PLACE_POINTS of them at most
  // (every corner where the corners are fewer, else corners spread evenly).
  const step = Math.max(spacing, Math.sqrt((2 * area) / PLACE_POINTS));
  const seen = new Uint8Array(p.length / 3);
  let corners = 0;
  for (const s of from)
    for (let k = s.start; k < s.start + s.count; k++)
      if (!seen[ix[k]]) {
        seen[ix[k]] = 1;
        corners++;
      }
  seen.fill(0);
  const every = Math.max(1, Math.ceil(corners / PLACE_POINTS));
  let nth = 0;
  const points: number[] = [];
  for (const s of from)
    for (let k = s.start; k < s.start + s.count; k += 3) {
      const a = 3 * ix[k], b = 3 * ix[k + 1], c = 3 * ix[k + 2];
      for (const v of [ix[k], ix[k + 1], ix[k + 2]])
        if (!seen[v]) {
          seen[v] = 1;
          if (nth++ % every === 0) points.push(p[3 * v], p[3 * v + 1], p[3 * v + 2]);
        }
      // A triangle with an edge longer than `step` is split at the middle of its longest edge, again and again; each
      // middle is a point, and so is the center of each triangle too small to split.
      if (Math.max(dist2(p, a, b), dist2(p, b, c), dist2(p, c, a)) <= step * step) continue;
      const stack: number[][] = [[p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]]];
      while (stack.length) {
        const t = stack.pop()!;
        const e = [0, 1, 2].map((i) => {
          const j = (i + 1) % 3;
          return (t[3 * i] - t[3 * j]) ** 2 + (t[3 * i + 1] - t[3 * j + 1]) ** 2 + (t[3 * i + 2] - t[3 * j + 2]) ** 2;
        });
        const i = e.indexOf(Math.max(...e));
        if (e[i] <= step * step) {
          points.push((t[0] + t[3] + t[6]) / 3, (t[1] + t[4] + t[7]) / 3, (t[2] + t[5] + t[8]) / 3);
          continue;
        }
        const j = (i + 1) % 3, o = (i + 2) % 3;
        const mid = [0, 1, 2].map((k) => (t[3 * i + k] + t[3 * j + k]) / 2);
        points.push(mid[0], mid[1], mid[2]);
        const at = (v: number) => t.slice(3 * v, 3 * v + 3);
        stack.push([...at(i), ...mid, ...at(o)], [...mid, ...at(j), ...at(o)]);
      }
    }
  // Each point's closest triangle, searched outward cube by cube; the search stops at the closest so far over all the
  // points, plus `slack`.
  const stamp = new Int32Array(tris.length).fill(-1);
  const found: Place[] = [];
  let least = Infinity;
  const limit = () => Math.min(reach, least + slack);
  for (let q = 0; q < points.length; q += 3) {
    const pt: P = [points[q], points[q + 1], points[q + 2]];
    const cx = cellOf(pt[0], 0), cy = cellOf(pt[1], 1), cz = cellOf(pt[2], 2);
    const start = away[(cz * n[1] + cy) * n[0] + cx];
    if (start < 0 || (start - 1) * h > limit()) continue;
    let best = limit();
    let bestAt: P | null = null;
    let bestShell = -1;
    for (let r = start; (r - 1) * h <= best; r++) {
      if (r > Math.max(n[0], n[1], n[2])) break;
      for (let z = cz - r; z <= cz + r; z++) {
        if (z < 0 || z >= n[2]) continue;
        for (let y = cy - r; y <= cy + r; y++) {
          if (y < 0 || y >= n[1]) continue;
          const edge = z === cz - r || z === cz + r || y === cy - r || y === cy + r;
          for (let x = cx - r; x <= cx + r; x += edge ? 1 : 2 * r || 1) {
            if (x < 0 || x >= n[0]) continue;
            const c = (z * n[1] + y) * n[0] + x;
            for (let e = head[c]; e < head[c + 1]; e++) {
              const i = items[e];
              if (stamp[i] === q) continue;
              stamp[i] = q;
              const t = tris[i];
              const a = 3 * ix[t], b = 3 * ix[t + 1], cc = 3 * ix[t + 2];
              const on = closestOnTriangle(pt, [p[a], p[a + 1], p[a + 2]], [p[b], p[b + 1], p[b + 2]], [p[cc], p[cc + 1], p[cc + 2]]);
              const d = Math.hypot(on[0] - pt[0], on[1] - pt[1], on[2] - pt[2]);
              if (d <= best) {
                best = d;
                bestAt = on;
                bestShell = triShell[i];
              }
            }
          }
        }
      }
    }
    if (!bestAt) continue;
    least = Math.min(least, best);
    found.push({ a: pt, b: bestAt, d: best, shell: bestShell });
  }
  const cut = Math.min(reach, least + slack);
  return found.filter((f) => f.d <= cut).sort((f, g) => f.d - g.d);
}

function dist2(p: ArrayLike<number>, a: number, b: number): number {
  const x = p[a] - p[b], y = p[a + 1] - p[b + 1], z = p[a + 2] - p[b + 2];
  return x * x + y * y + z * z;
}

function triangleArea(p: ArrayLike<number>, a: number, b: number, c: number): number {
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

/** True if the triangles abc and def come within `r` of each other (or cross). */
export function trianglesNear(t1: [P, P, P], t2: [P, P, P], r: number): boolean {
  const r2 = r * r;
  for (const p of t1) if (pointTriangle2(p, t2[0], t2[1], t2[2]) <= r2) return true;
  for (const p of t2) if (pointTriangle2(p, t1[0], t1[1], t1[2]) <= r2) return true;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) if (segmentSegment2(t1[i], t1[(i + 1) % 3], t2[j], t2[(j + 1) % 3]) <= r2) return true;
  for (let i = 0; i < 3; i++) if (segmentCrosses(t1[i], t1[(i + 1) % 3], t2[0], t2[1], t2[2])) return true;
  for (let j = 0; j < 3; j++) if (segmentCrosses(t2[j], t2[(j + 1) % 3], t1[0], t1[1], t1[2])) return true;
  return false;
}

export interface Box {
  lo: P;
  hi: P;
}

export function shellBox(m: Mesh, s: Shell): Box {
  const lo: P = [Infinity, Infinity, Infinity];
  const hi: P = [-Infinity, -Infinity, -Infinity];
  const p = m.positions;
  for (let k = s.start; k < s.start + s.count; k++) {
    const v = 3 * m.indices[k];
    for (let a = 0; a < 3; a++) {
      if (p[v + a] < lo[a]) lo[a] = p[v + a];
      if (p[v + a] > hi[a]) hi[a] = p[v + a];
    }
  }
  return { lo, hi };
}

const corner = (m: Mesh, i: number): P => [m.positions[3 * i], m.positions[3 * i + 1], m.positions[3 * i + 2]];

/** True if two shells of the mesh come within `r` of each other anywhere. */
export function shellsTouch(m: Mesh, a: Shell, b: Shell, r: number, boxA = shellBox(m, a), boxB = shellBox(m, b)): boolean {
  return nearTriangles(m, a, b, r, boxA, boxB, (t, u) => trianglesNear(t, u, r));
}

/**
 * Where two shells that do not touch come within `r` of each other: for each pair of triangles that close, the closest
 * points, on shell a and on shell b, with the distance.
 */
export function nearPoints(m: Mesh, a: Shell, b: Shell, r: number, boxA = shellBox(m, a), boxB = shellBox(m, b)): { a: P; b: P; d: number }[] {
  const out: { a: P; b: P; d: number }[] = [];
  nearTriangles(m, a, b, r, boxA, boxB, (t, u) => {
    const c = closestOnTriangles(t, u);
    if (c.d2 <= r * r) out.push({ a: c.a, b: c.b, d: Math.sqrt(c.d2) });
    return false;
  });
  return out;
}

/**
 * Each pair of a triangle of shell a and a triangle of shell b whose boxes come within `r`, handed to `visit` until
 * `visit` answers true; the answer is true if `visit` did. The triangles and their boxes are kept in typed arrays, so
 * that a large shell makes little work for the garbage collector and takes little of the memory that scripts share.
 */
function nearTriangles(m: Mesh, a: Shell, b: Shell, r: number, boxA: Box, boxB: Box, visit: (t: [P, P, P], u: [P, P, P]) => boolean): boolean {
  // The region where both shells are, grown by r: only triangles that reach into it can meet.
  const lo: P = [0, 0, 0];
  const hi: P = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    lo[k] = Math.max(boxA.lo[k], boxB.lo[k]) - r;
    hi[k] = Math.min(boxA.hi[k], boxB.hi[k]) + r;
    if (lo[k] > hi[k]) return false;
  }
  const p = m.positions;
  const ix = m.indices;
  /**
   * The triangles of the shell that reach into the region, in order: the index of each triangle's first corner, and the
   * triangle's box grown by r (lo, then hi).
   */
  const near = (s: Shell): { at: Int32Array; box: Float64Array } => {
    const at = new Int32Array(s.count / 3);
    const box = new Float64Array(2 * s.count);
    let n = 0;
    for (let k = s.start; k < s.start + s.count; k += 3) {
      const i0 = 3 * ix[k], i1 = 3 * ix[k + 1], i2 = 3 * ix[k + 2];
      const x0 = Math.min(p[i0], p[i1], p[i2]) - r, x1 = Math.max(p[i0], p[i1], p[i2]) + r;
      const y0 = Math.min(p[i0 + 1], p[i1 + 1], p[i2 + 1]) - r, y1 = Math.max(p[i0 + 1], p[i1 + 1], p[i2 + 1]) + r;
      const z0 = Math.min(p[i0 + 2], p[i1 + 2], p[i2 + 2]) - r, z1 = Math.max(p[i0 + 2], p[i1 + 2], p[i2 + 2]) + r;
      if (x0 > hi[0] || x1 < lo[0] || y0 > hi[1] || y1 < lo[1] || z0 > hi[2] || z1 < lo[2]) continue;
      at[n] = k;
      const o = 6 * n++;
      box[o] = x0;
      box[o + 1] = y0;
      box[o + 2] = z0;
      box[o + 3] = x1;
      box[o + 4] = y1;
      box[o + 5] = z1;
    }
    return { at: at.subarray(0, n), box: box.subarray(0, 6 * n) };
  };
  const tri = (k: number): [P, P, P] => [corner(m, ix[k]), corner(m, ix[k + 1]), corner(m, ix[k + 2])];
  const ta = near(a);
  if (!ta.at.length) return false;
  const tb = near(b);
  const nb = tb.at.length;
  if (!nb) return false;
  // The triangles of b in a grid over the region, approximately as many cells as triangles: each triangle in each cell
  // its box meets, the triangles of a cell in their order (from head[c] up to head[c + 1] in `list`).
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const cell = Math.max(Math.cbrt((size[0] * size[1] * size[2]) / Math.max(nb, 1)), Math.max(...size) / 256, r, 1e-9);
  const dim = size.map((v) => Math.max(1, Math.ceil(v / cell)));
  const at = (v: number, k: number) => Math.min(dim[k] - 1, Math.max(0, Math.floor((v - lo[k]) / cell)));
  const B = tb.box;
  const head = new Int32Array(dim[0] * dim[1] * dim[2] + 1);
  const cellsOf = (j: number, each: (c: number) => void) => {
    const x1 = at(B[6 * j + 3], 0), y1 = at(B[6 * j + 4], 1), z1 = at(B[6 * j + 5], 2);
    for (let x = at(B[6 * j], 0); x <= x1; x++) for (let y = at(B[6 * j + 1], 1); y <= y1; y++) for (let z = at(B[6 * j + 2], 2); z <= z1; z++) each((x * dim[1] + y) * dim[2] + z);
  };
  for (let j = 0; j < nb; j++) cellsOf(j, (c) => head[c + 1]++);
  for (let c = 1; c < head.length; c++) head[c] += head[c - 1];
  const list = new Int32Array(head[head.length - 1]);
  const fill = head.slice(0, head.length - 1);
  for (let j = 0; j < nb; j++) cellsOf(j, (c) => (list[fill[c]++] = j));
  const A = ta.box;
  const seen = new Int32Array(nb).fill(-1);
  for (let i = 0; i < ta.at.length; i++) {
    const tlo0 = A[6 * i], tlo1 = A[6 * i + 1], tlo2 = A[6 * i + 2], thi0 = A[6 * i + 3], thi1 = A[6 * i + 4], thi2 = A[6 * i + 5];
    let t: [P, P, P] | null = null;
    for (let x = at(tlo0, 0); x <= at(thi0, 0); x++)
      for (let y = at(tlo1, 1); y <= at(thi1, 1); y++)
        for (let z = at(tlo2, 2); z <= at(thi2, 2); z++) {
          const c = (x * dim[1] + y) * dim[2] + z;
          for (let q = head[c]; q < head[c + 1]; q++) {
            const j = list[q];
            if (seen[j] === i) continue;
            seen[j] = i;
            if (B[6 * j] > thi0 + r || B[6 * j + 3] < tlo0 - r || B[6 * j + 1] > thi1 + r || B[6 * j + 4] < tlo1 - r || B[6 * j + 2] > thi2 + r || B[6 * j + 5] < tlo2 - r) continue;
            if (visit((t ??= tri(ta.at[i])), tri(tb.at[j]))) return true;
          }
        }
  }
  return false;
}

/** True if the point lies inside the closed shell: a ray from the point crosses the shell an odd number of times. */
export function insideShell(m: Mesh, s: Shell, q: P): boolean {
  // A direction off the axes, so that the ray does not run along an edge of a mesh drawn on a grid.
  const d: P = [0.8017837, 0.5345225, 0.2672612];
  let n = 0;
  const p = m.positions;
  for (let k = s.start; k < s.start + s.count; k += 3) {
    const a = 3 * m.indices[k], b = 3 * m.indices[k + 1], c = 3 * m.indices[k + 2];
    const e1: P = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const e2: P = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const h = cross(d, e2);
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-18) continue;
    const f = 1 / det;
    const w: P = [q[0] - p[a], q[1] - p[a + 1], q[2] - p[a + 2]];
    const u = f * dot(w, h);
    if (u < 0 || u > 1) continue;
    const g = cross(w, e1);
    const v = f * dot(d, g);
    if (v < 0 || u + v > 1) continue;
    if (f * dot(e2, g) > 0) n++;
  }
  return n % 2 === 1;
}

/**
 * The pairs of shells (indices into `shells`) closer than `r`, or one inside the other, among the pairs that `want`
 * asks for.
 */
export function touchingPairs(m: Mesh, shells: Shell[], r: number, want: (i: number, j: number) => boolean): [number, number][] {
  const boxes = shells.map((s) => shellBox(m, s));
  const out: [number, number][] = [];
  sweep(boxes, r, (i, j) => {
    if (want(i, j) && (shellsTouch(m, shells[i], shells[j], r, boxes[i], boxes[j]) || contains(m, shells, boxes, i, j) || contains(m, shells, boxes, j, i))) out.push([i, j]);
  });
  return out;
}

/** The pairs of boxes that come within r of each other, handed to `visit`: a sweep along X. */
export function sweep(boxes: Box[], r: number, visit: (i: number, j: number) => void): void {
  const order = boxes.map((_, i) => i).filter((i) => isFinite(boxes[i].lo[0])).sort((i, j) => boxes[i].lo[0] - boxes[j].lo[0]);
  for (let x = 0; x < order.length; x++) {
    const i = order[x];
    const bi = boxes[i];
    for (let y = x + 1; y < order.length; y++) {
      const j = order[y];
      const bj = boxes[j];
      if (bj.lo[0] > bi.hi[0] + r) break;
      if (bj.lo[1] > bi.hi[1] + r || bj.hi[1] < bi.lo[1] - r || bj.lo[2] > bi.hi[2] + r || bj.hi[2] < bi.lo[2] - r) continue;
      visit(i, j);
    }
  }
}

/** True if shell q lies inside shell o: inside the box of o, and the first corner of q inside o. */
function contains(m: Mesh, shells: Shell[], boxes: Box[], o: number, q: number): boolean {
  const bo = boxes[o], bq = boxes[q];
  if (bq.lo[0] < bo.lo[0] || bq.hi[0] > bo.hi[0] || bq.lo[1] < bo.lo[1] || bq.hi[1] > bo.hi[1] || bq.lo[2] < bo.lo[2] || bq.hi[2] > bo.hi[2]) return false;
  return insideShell(m, shells[o], corner(m, m.indices[shells[q].start]));
}

/**
 * The connected groups of shells: shells closer than `r` are joined, directly or through others, and so is a shell
 * that lies inside another. The answer gives the group of each shell, numbered from 0 in the order of the first shell
 * of each group. `slack`, where given, adds to r for each shell of a pair: the tolerance of a mesh that stands off its solid.
 */
export function shellGroups(m: Mesh, shells: Shell[], r: number, slack?: ArrayLike<number>): number[] {
  const boxes = shells.map((s) => shellBox(m, s));
  const up = shells.map((_, i) => i);
  let most = 0;
  if (slack) for (let i = 0; i < slack.length; i++) most = Math.max(most, slack[i]);
  return groupsOf(up, joinPairs(m, shells, boxes, r, nearPairs(boxes, r + 2 * most), up, slack));
}

/** The pairs of shells whose boxes, grown by r, overlap (i, j in turn), in the order of the sweep: the pairs shellGroups tests. */
export function nearPairs(boxes: Box[], r: number): Int32Array {
  const out: number[] = [];
  sweep(boxes, r, (i, j) => out.push(i, j));
  return Int32Array.from(out);
}

/**
 * Of the pairs (i, j in turn), those whose shells come closer than r or lie one inside the other, as pairs again. `up`
 * holds the groups joined so far (a forest: each shell points to another of its group, a root to itself) and takes
 * each pair found; a pair already in one group is not tested. The pairs may be shared among several workers, each with
 * a forest of its own: the groups the pairs make come out the same (groupsOf). `slack`, where given, adds to r for
 * each shell of a pair (shellGroups).
 */
export function joinPairs(m: Mesh, shells: Shell[], boxes: Box[], r: number, pairs: ArrayLike<number>, up: number[], slack?: ArrayLike<number>): Int32Array {
  const find = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  const out: number[] = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const i = pairs[k], j = pairs[k + 1];
    if (find(i) === find(j)) continue;
    const rij = slack ? r + slack[i] + slack[j] : r;
    if (shellsTouch(m, shells[i], shells[j], rij, boxes[i], boxes[j]) || contains(m, shells, boxes, i, j) || contains(m, shells, boxes, j, i)) {
      up[find(i)] = find(j);
      out.push(i, j);
    }
  }
  return Int32Array.from(out);
}

/**
 * Of the pairs (i, j in turn), every pair whose shells come closer than r or lie one inside the other, as pairs again.
 * Unlike joinPairs, a pair is tested even where other pairs join its two shells already. The pairs may be shared among
 * several workers: the pairs found add.
 */
export function touchPairs(m: Mesh, shells: Shell[], boxes: Box[], r: number, pairs: ArrayLike<number>): Int32Array {
  const out: number[] = [];
  for (let k = 0; k < pairs.length; k += 2) {
    const i = pairs[k], j = pairs[k + 1];
    if (shellsTouch(m, shells[i], shells[j], r, boxes[i], boxes[j]) || contains(m, shells, boxes, i, j) || contains(m, shells, boxes, j, i)) out.push(i, j);
  }
  return Int32Array.from(out);
}

/**
 * The group of each shell from the pairs that join shells (i, j in turn), numbered from 0 in the order of the first
 * shell of each group. `up` is a forest of the shells (joinPairs), here joined by the pairs as well.
 */
export function groupsOf(up: number[], pairs: ArrayLike<number>): number[] {
  const find = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  for (let k = 0; k < pairs.length; k += 2) up[find(pairs[k])] = find(pairs[k + 1]);
  const label = new Map<number, number>();
  return up.map((_, i) => {
    const root = find(i);
    if (!label.has(root)) label.set(root, label.size);
    return label.get(root)!;
  });
}

/**
 * How much of each triangle a slicer would find inside the joined solid, from 0 to 1: the share of points `gap` out from
 * the triangle that lie inside another shell, so that the triangle lies inside that shell there or faces the shell across
 * a crack narrower than `gap`. A triangle is sampled at its middle, or at points `spacing` apart if larger. The test casts
 * a ray from each point along one direction and counts the crossings with each shell near the point; the triangles
 * stand in a grid across the ray, so that a ray meets only the triangles of its cell.
 */
export function buriedFaces(m: Mesh, shells: Shell[], gap: number, spacing = 1): Float32Array {
  const out = new Float32Array(m.indices.length / 3);
  buriedRange(m, shells, gap, spacing)?.(0, out.length, out);
  return out;
}

/**
 * The work of buriedFaces made ready for a mesh: a function that finds the share of each triangle t from `from` up to
 * `to` and puts the share in out[t - from], so that the triangles may be shared among several workers.
 * Null where no triangle can be buried (fewer than two shells, or no shell near another).
 */
/** The most places of triangles in the cells of the grid of buriedRange: a bound on its memory (approximately 200 MB). */
const BURIED_ITEMS = 50_000_000;

export function buriedRange(m: Mesh, shells: Shell[], gap: number, spacing = 1): ((from: number, to: number, out: Float32Array) => void) | null {
  const nt = m.indices.length / 3;
  if (shells.length < 2) return null;
  const p = m.positions;
  const ix = m.indices;
  const boxes = shells.map((s) => shellBox(m, s));
  const shellOf = new Int32Array(nt).fill(-1);
  shells.forEach((s, i) => shellOf.fill(i, s.start / 3, (s.start + s.count) / 3));
  // The shells whose boxes come within `gap` of each shell's box.
  const near: number[][] = shells.map(() => []);
  const order = shells.map((_, i) => i).filter((i) => isFinite(boxes[i].lo[0])).sort((i, j) => boxes[i].lo[0] - boxes[j].lo[0]);
  for (let x = 0; x < order.length; x++) {
    const bi = boxes[order[x]];
    for (let y = x + 1; y < order.length; y++) {
      const bj = boxes[order[y]];
      if (bj.lo[0] > bi.hi[0] + gap) break;
      if (bj.lo[1] > bi.hi[1] + gap || bj.hi[1] < bi.lo[1] - gap || bj.lo[2] > bi.hi[2] + gap || bj.hi[2] < bi.lo[2] - gap) continue;
      near[order[x]].push(order[y]);
      near[order[y]].push(order[x]);
    }
  }
  if (near.every((n) => !n.length)) return null;
  // The direction of the rays, off the axes, and two directions across the rays.
  const d: P = [0.8017837, 0.5345225, 0.2672612];
  const u0 = cross(d, [0, 0, 1]);
  const ul = Math.hypot(...u0);
  const u: P = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
  const v = cross(d, u);
  const nv = p.length / 3;
  const pu = new Float64Array(nv);
  const pv = new Float64Array(nv);
  let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity;
  for (let i = 0; i < nv; i++) {
    pu[i] = p[3 * i] * u[0] + p[3 * i + 1] * u[1] + p[3 * i + 2] * u[2];
    pv[i] = p[3 * i] * v[0] + p[3 * i + 1] * v[1] + p[3 * i + 2] * v[2];
    if (pu[i] < ulo) ulo = pu[i];
    if (pu[i] > uhi) uhi = pu[i];
    if (pv[i] < vlo) vlo = pv[i];
    if (pv[i] > vhi) vhi = pv[i];
  }
  // A grid of approximately one cell for each triangle, at most 2048 cells on a side, and coarser where the triangles
  // would stand in more than BURIED_ITEMS cells in all (each triangle in the cells its box reaches across the rays).
  let side = Math.min(2048, Math.max(1, Math.ceil(Math.sqrt(nt))));
  const span = Math.max(uhi - ulo, vhi - vlo, 1e-9);
  const most = Math.max(BURIED_ITEMS, 4 * nt);
  for (;;) {
    const g = span / side;
    let total = 0;
    for (let t = 0; t < nt && total <= most; t++) {
      const a = ix[3 * t], b = ix[3 * t + 1], c = ix[3 * t + 2];
      const w = Math.floor((Math.max(pu[a], pu[b], pu[c]) - ulo) / g) - Math.floor((Math.min(pu[a], pu[b], pu[c]) - ulo) / g) + 1;
      const l = Math.floor((Math.max(pv[a], pv[b], pv[c]) - vlo) / g) - Math.floor((Math.min(pv[a], pv[b], pv[c]) - vlo) / g) + 1;
      total += w * l;
    }
    if (total <= most || side === 1) break;
    side = Math.max(1, Math.floor(side * Math.min(0.9, Math.sqrt(most / total))));
  }
  const h = span / side;
  const gu = Math.floor((uhi - ulo) / h) + 1;
  const gv = Math.floor((vhi - vlo) / h) + 1;
  const cellRange = (t: number): [number, number, number, number] => {
    const a = ix[3 * t], b = ix[3 * t + 1], c = ix[3 * t + 2];
    return [
      Math.floor((Math.min(pu[a], pu[b], pu[c]) - ulo) / h),
      Math.floor((Math.max(pu[a], pu[b], pu[c]) - ulo) / h),
      Math.floor((Math.min(pv[a], pv[b], pv[c]) - vlo) / h),
      Math.floor((Math.max(pv[a], pv[b], pv[c]) - vlo) / h),
    ];
  };
  const head = new Int32Array(gu * gv + 1);
  for (let t = 0; t < nt; t++) {
    const [i0, i1, j0, j1] = cellRange(t);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) head[j * gu + i + 1]++;
  }
  for (let k = 0; k < gu * gv; k++) head[k + 1] += head[k];
  const fill = head.slice(0, gu * gv);
  const items = new Int32Array(head[gu * gv]);
  for (let t = 0; t < nt; t++) {
    const [i0, i1, j0, j1] = cellRange(t);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) items[fill[j * gu + i]++] = t;
  }
  // For each point, the shells whose boxes hold the point (marked with the point's stamp) and their crossings.
  const mark = new Int32Array(shells.length).fill(-1);
  const crossings = new Int32Array(shells.length);
  const held: number[] = [];
  let stamp = 0;
  /** True if the point lies inside one of the shells near shell `s`, other than `s` itself. */
  const inside = (qx: number, qy: number, qz: number, s: number): boolean => {
    stamp++;
    held.length = 0;
    for (const o of near[s]) {
      const bo = boxes[o];
      if (qx < bo.lo[0] || qx > bo.hi[0] || qy < bo.lo[1] || qy > bo.hi[1] || qz < bo.lo[2] || qz > bo.hi[2]) continue;
      mark[o] = stamp;
      crossings[o] = 0;
      held.push(o);
    }
    if (!held.length) return false;
    const ci = Math.floor((qx * u[0] + qy * u[1] + qz * u[2] - ulo) / h);
    const cj = Math.floor((qx * v[0] + qy * v[1] + qz * v[2] - vlo) / h);
    if (ci < 0 || cj < 0 || ci >= gu || cj >= gv) return false;
    const cell = cj * gu + ci;
    for (let k = head[cell]; k < head[cell + 1]; k++) {
      const t2 = items[k];
      const o = shellOf[t2];
      if (o < 0 || mark[o] !== stamp) continue;
      const a = 3 * ix[3 * t2], b = 3 * ix[3 * t2 + 1], c = 3 * ix[3 * t2 + 2];
      // The ray against the triangle (Moller and Trumbore 1997).
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const hx = d[1] * e2z - d[2] * e2y, hy = d[2] * e2x - d[0] * e2z, hz = d[0] * e2y - d[1] * e2x;
      const det = e1x * hx + e1y * hy + e1z * hz;
      if (Math.abs(det) < 1e-18) continue;
      const f = 1 / det;
      const wx = qx - p[a], wy = qy - p[a + 1], wz = qz - p[a + 2];
      const uu = f * (wx * hx + wy * hy + wz * hz);
      if (uu < 0 || uu > 1) continue;
      const gx = wy * e1z - wz * e1y, gy = wz * e1x - wx * e1z, gz = wx * e1y - wy * e1x;
      const vv = f * (d[0] * gx + d[1] * gy + d[2] * gz);
      if (vv < 0 || uu + vv > 1) continue;
      if (f * (e2x * gx + e2y * gy + e2z * gz) > 0) crossings[o]++;
    }
    for (const o of held) if (crossings[o] % 2 === 1) return true;
    return false;
  };
  return (from, to, out) => {
    for (let t = from; t < to; t++) {
      const s = shellOf[t];
      if (s < 0 || !near[s].length) continue;
      const a = 3 * ix[3 * t], b = 3 * ix[3 * t + 1], c = 3 * ix[3 * t + 2];
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (!(nl > 0)) continue;
      const ox = p[a] + (gap * nx) / nl, oy = p[a + 1] + (gap * ny) / nl, oz = p[a + 2] + (gap * nz) / nl;
      // The points: the middles of the n x n smaller triangles of equal area that split the triangle.
      const longest = Math.max(Math.hypot(e1x, e1y, e1z), Math.hypot(e2x, e2y, e2z), Math.hypot(e2x - e1x, e2y - e1y, e2z - e1z));
      const n = Math.min(8, Math.max(1, Math.ceil(longest / spacing)));
      let hits = 0;
      for (let i = 0; i < n; i++)
        for (let j = 0; i + j < n; j++)
          for (const [bi, bj] of i + j < n - 1 ? [[i + 1 / 3, j + 1 / 3], [i + 2 / 3, j + 2 / 3]] : [[i + 1 / 3, j + 1 / 3]]) {
            const su = bi / n, sv = bj / n;
            if (inside(ox + su * e1x + sv * e2x, oy + su * e1y + sv * e2y, oz + su * e1z + sv * e2z, s)) hits++;
          }
      out[t - from] = hits / (n * n);
    }
  };
}
