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
 * `visit` answers true; the answer is true if `visit` did.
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
  const near = (s: Shell): { t: [P, P, P]; lo: P; hi: P }[] => {
    const out: { t: [P, P, P]; lo: P; hi: P }[] = [];
    for (let k = s.start; k < s.start + s.count; k += 3) {
      const t: [P, P, P] = [corner(m, m.indices[k]), corner(m, m.indices[k + 1]), corner(m, m.indices[k + 2])];
      const tlo: P = [Math.min(t[0][0], t[1][0], t[2][0]) - r, Math.min(t[0][1], t[1][1], t[2][1]) - r, Math.min(t[0][2], t[1][2], t[2][2]) - r];
      const thi: P = [Math.max(t[0][0], t[1][0], t[2][0]) + r, Math.max(t[0][1], t[1][1], t[2][1]) + r, Math.max(t[0][2], t[1][2], t[2][2]) + r];
      if (tlo[0] > hi[0] || thi[0] < lo[0] || tlo[1] > hi[1] || thi[1] < lo[1] || tlo[2] > hi[2] || thi[2] < lo[2]) continue;
      out.push({ t, lo: tlo, hi: thi });
    }
    return out;
  };
  const ta = near(a);
  if (!ta.length) return false;
  const tb = near(b);
  if (!tb.length) return false;
  // The triangles of b in a grid over the region, approximately as many cells as triangles, each triangle in each cell its box meets.
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const cell = Math.max(Math.cbrt((size[0] * size[1] * size[2]) / Math.max(tb.length, 1)), Math.max(...size) / 256, r, 1e-9);
  const dim = size.map((v) => Math.max(1, Math.ceil(v / cell)));
  const at = (v: number, k: number) => Math.min(dim[k] - 1, Math.max(0, Math.floor((v - lo[k]) / cell)));
  const grid = new Map<number, number[]>();
  tb.forEach((t, j) => {
    for (let x = at(t.lo[0], 0); x <= at(t.hi[0], 0); x++)
      for (let y = at(t.lo[1], 1); y <= at(t.hi[1], 1); y++)
        for (let z = at(t.lo[2], 2); z <= at(t.hi[2], 2); z++) {
          const key = (x * dim[1] + y) * dim[2] + z;
          const list = grid.get(key);
          if (list) list.push(j);
          else grid.set(key, [j]);
        }
  });
  const seen = new Int32Array(tb.length).fill(-1);
  for (let i = 0; i < ta.length; i++) {
    const t = ta[i];
    for (let x = at(t.lo[0], 0); x <= at(t.hi[0], 0); x++)
      for (let y = at(t.lo[1], 1); y <= at(t.hi[1], 1); y++)
        for (let z = at(t.lo[2], 2); z <= at(t.hi[2], 2); z++) {
          for (const j of grid.get((x * dim[1] + y) * dim[2] + z) ?? []) {
            if (seen[j] === i) continue;
            seen[j] = i;
            const u = tb[j];
            if (u.lo[0] > t.hi[0] + r || u.hi[0] < t.lo[0] - r || u.lo[1] > t.hi[1] + r || u.hi[1] < t.lo[1] - r || u.lo[2] > t.hi[2] + r || u.hi[2] < t.lo[2] - r) continue;
            if (visit(t.t, u.t)) return true;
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
 * of each group.
 */
export function shellGroups(m: Mesh, shells: Shell[], r: number): number[] {
  const boxes = shells.map((s) => shellBox(m, s));
  const up = shells.map((_, i) => i);
  const find = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  // Pairs whose boxes, grown by r, overlap.
  sweep(boxes, r, (i, j) => {
    if (find(i) === find(j)) return;
    if (shellsTouch(m, shells[i], shells[j], r, boxes[i], boxes[j]) || contains(m, shells, boxes, i, j) || contains(m, shells, boxes, j, i)) up[find(i)] = find(j);
  });
  const label = new Map<number, number>();
  return shells.map((_, i) => {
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
  const nt = m.indices.length / 3;
  const out = new Float32Array(nt);
  if (shells.length < 2) return out;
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
  if (near.every((n) => !n.length)) return out;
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
  // A grid of approximately one cell for each triangle, at most 2048 cells on a side.
  const side = Math.min(2048, Math.max(1, Math.ceil(Math.sqrt(nt))));
  const h = Math.max(uhi - ulo, vhi - vlo, 1e-9) / side;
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
  for (let t = 0; t < nt; t++) {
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
    out[t] = hits / (n * n);
  }
  return out;
}
