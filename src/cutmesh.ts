// A piece of a scaled model too large for the bed, cut into slabs that fit, or cut across into flat slabs that need less
// support (support.ts): each closed shell of the piece is cut by a plane, with both halves closed again by a flat cap. The cut edges of a shell form closed loops on the plane; a
// loop that runs counterclockwise about the plane's normal bounds a cap, one that runs clockwise bounds a hole in a cap
// (Earcut, through three.js, fills each cap). Pure module.

import { ShapeUtils, Vector2 } from "three";
import type { ShellMesh } from "./scaledmodel.ts";
import { fitScale } from "./scaledmodel.ts";
import type { V3 } from "./model.ts";

type Shells = ShellMesh["shells"];

/**
 * The least distance in mm between the plane of a cut and a vertex: far above the precision of a coordinate of 4 m
 * stored as a 32-bit float (0.24 µm), and far below the size of the finest detail of a print. A convention of this program.
 */
const NEAR = 1e-3;

/** One half of a mesh as it is built: positions, triangles, shells, and the index of each vertex of the whole mesh in the half. */
class Half {
  positions: number[] = [];
  indices: number[] = [];
  shells: Shells = [];
  private at = new Map<number, number>();
  /** The index in the half of vertex `key` (a vertex of the mesh, or a point on an edge), added at `p` the first time. */
  vertex(key: number, x: number, y: number, z: number): number {
    let i = this.at.get(key);
    if (i === undefined) {
      i = this.positions.length / 3;
      this.positions.push(x, y, z);
      this.at.set(key, i);
    }
    return i;
  }
  mesh(): ShellMesh {
    return { positions: Float32Array.from(this.positions), indices: Uint32Array.from(this.indices), shells: this.shells };
  }
}

/**
 * The mesh cut by the plane x . n = at into the half below (x . n < at) and the half above, each shell closed again where
 * the plane cuts it. `n` is a unit vector. A shell that the plane misses goes whole to its side.
 */
export function cutShells(m: ShellMesh, n: V3, at: number): { below: ShellMesh; above: ShellMesh } {
  const p = m.positions;
  const nv = p.length / 3;
  // No vertex may lie within NEAR of the plane, where a point of the cut would stand on the vertex once stored to the
  // precision of the mesh: the plane moves by a step of 2.5 NEAR until none does.
  const side = new Float64Array(nv);
  for (let tries = 0; tries < 20; tries++) {
    let on = false;
    for (let i = 0; i < nv; i++) {
      side[i] = p[3 * i] * n[0] + p[3 * i + 1] * n[1] + p[3 * i + 2] * n[2] - at;
      if (Math.abs(side[i]) < NEAR) on = true;
    }
    if (!on) break;
    at += 2.5 * NEAR;
  }
  const below = new Half();
  const above = new Half();
  // The point where the plane crosses an edge, by the edge: one key for both triangles of the edge, below zero so that
  // the keys of the points stay apart from the indices of the vertices.
  const edgeKey = (a: number, b: number) => -((a < b ? a * nv + b : b * nv + a) + 1);
  const edgePoint = (h: Half, a: number, b: number) => {
    const t = side[a] / (side[a] - side[b]);
    return h.vertex(edgeKey(a, b), p[3 * a] + t * (p[3 * b] - p[3 * a]), p[3 * a + 1] + t * (p[3 * b + 1] - p[3 * a + 1]), p[3 * a + 2] + t * (p[3 * b + 2] - p[3 * a + 2]));
  };
  const put = (h: Half, a: number) => h.vertex(a, p[3 * a], p[3 * a + 1], p[3 * a + 2]);
  // Two directions across the plane, u x v = n, for the caps.
  const u0: V3 = Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [-n[2], 0, n[0]];
  const ul = Math.hypot(...u0);
  const u: V3 = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
  const v: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  for (const s of m.shells) {
    const b0 = below.indices.length, a0 = above.indices.length;
    // The edges of the cap of the half below, from one point on the plane to the next (the cut edges of the half
    // below, the other way round); the cap of the half above takes the same loops the other way.
    const next = new Map<number, number[]>();
    const link = (from: number, to: number) => {
      const out = next.get(from);
      if (out) out.push(to);
      else next.set(from, [to]);
    };
    for (let k = s.start; k < s.start + s.count; k += 3) {
      let [a, b, c] = [m.indices[k], m.indices[k + 1], m.indices[k + 2]];
      const sa = side[a] > 0, sb = side[b] > 0, sc = side[c] > 0;
      if (sa === sb && sb === sc) {
        const h = sa ? above : below;
        h.indices.push(put(h, a), put(h, b), put(h, c));
        continue;
      }
      // Turned so that `a` lies alone on its side.
      if (sb !== sa && sb !== sc) [a, b, c] = [b, c, a];
      else if (sc !== sa && sc !== sb) [a, b, c] = [c, a, b];
      const lone = side[a] > 0 ? above : below;
      const pair = side[a] > 0 ? below : above;
      lone.indices.push(put(lone, a), edgePoint(lone, a, b), edgePoint(lone, a, c));
      const pab = edgePoint(pair, a, b), pac = edgePoint(pair, a, c);
      pair.indices.push(pab, put(pair, b), put(pair, c), pab, put(pair, c), pac);
      // The cut edge in the half below runs pab -> pac where `a` is below, and pac -> pab where `a` is above.
      const ea = edgeKey(a, b), ec = edgeKey(a, c);
      if (side[a] > 0) link(ea, ec);
      else link(ec, ea);
    }
    capShell(next, below, above, u, v, n);
    if (below.indices.length > b0) below.shells.push({ start: b0, count: below.indices.length - b0, name: s.name });
    if (above.indices.length > a0) above.shells.push({ start: a0, count: above.indices.length - a0, name: s.name });
  }
  return { below: below.mesh(), above: above.mesh() };
}

/** Close both halves of one shell: the loops of `next` (keys of points on the plane) filled, facing +n below and -n above. */
function capShell(next: Map<number, number[]>, below: Half, above: Half, u: V3, v: V3, n: V3): void {
  if (!next.size) return;
  const loops: number[][] = [];
  // A point where the plane crosses an edge of four triangles (where the mesh pinches a thin part to a line) starts two
  // cut edges, and each walk takes one of the two.
  for (const start of next.keys())
    while (next.get(start)!.length) {
      const loop = [start];
      let k = next.get(start)!.pop();
      while (k !== undefined && k !== start) {
        loop.push(k);
        k = next.get(k)?.pop();
      }
      // A loop that does not come back to its start belongs to a shell that is not closed: no cap.
      if (k === start && loop.length >= 3) loops.push(loop);
    }
  // The points of each loop in the plane, from the half below (the same points stand in the half above).
  const flat = loops.map((loop) =>
    loop.map((key) => {
      const i = below.vertex(key, 0, 0, 0);
      const x = below.positions[3 * i], y = below.positions[3 * i + 1], z = below.positions[3 * i + 2];
      return new Vector2(x * u[0] + y * u[1] + z * u[2], x * v[0] + y * v[1] + z * v[2]);
    }),
  );
  const area = flat.map((pts) => ShapeUtils.area(pts));
  const outer = loops.map((_, i) => i).filter((i) => area[i] > 0);
  const holes = new Map<number, number[]>(outer.map((i) => [i, []]));
  for (let i = 0; i < loops.length; i++) {
    if (area[i] >= 0) continue;
    // A hole goes in the smallest cap that holds its first point.
    let home = -1;
    for (const o of outer) if (inside(flat[o], flat[i][0]) && (home < 0 || area[o] < area[home])) home = o;
    if (home >= 0) holes.get(home)!.push(i);
  }
  for (const o of outer) {
    // Earcut drops a point that stands on a neighbor or on the line between the two neighbors, at the end of a loop
    // as in the middle. A loop whose last point stands on the first starts one point later, so that the indices of the
    // holes keep their places. restore() puts the dropped points back.
    const rings = [o, ...holes.get(o)!].map((i) => {
      const at = flat[i];
      return at[at.length - 1].equals(at[0]) ? { keys: [...loops[i].slice(1), loops[i][0]], pts: [...at.slice(1), at[0]] } : { keys: loops[i], pts: at };
    });
    const keys = rings.flatMap((r) => r.keys);
    const pts = rings.flatMap((r) => r.pts);
    // Each triangle counterclockwise in (u, v), facing +n below.
    const tris = ShapeUtils.triangulateShape(rings[0].pts.slice(), rings.slice(1).map((r) => r.pts.slice())).map(([a, b, c]) =>
      (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x) > 0 ? [a, b, c] : [a, c, b],
    );
    restore(tris, rings.map((r) => r.pts.length));
    for (const [a, b, c] of tris) {
      below.indices.push(below.vertex(keys[a], 0, 0, 0), below.vertex(keys[b], 0, 0, 0), below.vertex(keys[c], 0, 0, 0));
      above.indices.push(above.vertex(keys[a], 0, 0, 0), above.vertex(keys[c], 0, 0, 0), above.vertex(keys[b], 0, 0, 0));
    }
  }
}

/**
 * Put back the points of the rings (the outer loop, then the holes, `sizes` points each, indexed one after another) that
 * the triangles leave out. The triangles run counterclockwise, so the edge from p to q of a ring, with the points left
 * out between, is an edge of one triangle (p, q, x); that triangle becomes a fan from x through the points left out.
 * Each point left out lies on the line from p to q, so the fan covers the same area.
 */
function restore(tris: number[][], sizes: number[]): void {
  const used = new Set(tris.flat());
  const edge = new Map<string, number>();
  const note = (t: number) => {
    const [a, b, c] = tris[t];
    edge.set(`${a},${b}`, t);
    edge.set(`${b},${c}`, t);
    edge.set(`${c},${a}`, t);
  };
  tris.forEach((_, t) => note(t));
  let base = 0;
  for (const n of sizes) {
    const first = Array.from({ length: n }, (_, k) => k).find((k) => used.has(base + k));
    if (first !== undefined)
      for (let k = 0; k < n; ) {
        const p = base + ((first + k) % n);
        const run: number[] = [];
        let j = k + 1;
        while (j < n && !used.has(base + ((first + j) % n))) run.push(base + ((first + j++) % n));
        const q = base + ((first + j) % n);
        k = j;
        if (!run.length) continue;
        const t = edge.get(`${p},${q}`);
        if (t === undefined) continue;
        const [a, b, c] = tris[t];
        const x = a !== p && a !== q ? a : b !== p && b !== q ? b : c;
        const chain = [p, ...run, q];
        tris[t] = [chain[0], chain[1], x];
        note(t);
        for (let i = 1; i + 1 < chain.length; i++) note(tris.push([chain[i], chain[i + 1], x]) - 1);
      }
    base += n;
  }
}

/** True if the point lies inside the polygon (even-odd rule). */
function inside(poly: Vector2[], q: Vector2): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > q.y !== b.y > q.y && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
  }
  return odd;
}

/** The box of a mesh along the axes. */
function box(m: ShellMesh): { lo: V3; hi: V3 } {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], m.positions[i + k]);
      hi[k] = Math.max(hi[k], m.positions[i + k]);
    }
  return { lo, hi };
}

/** The most slabs along one axis, and the most rounds of cutting. Conventions of this program. */
const MOST_SLABS = 8;
const ROUNDS = 3;

/**
 * How to cut a box of `size` so that each slab fits the room on the bed (any face down): the axis and the number of
 * equal slabs, the fewest that fit; or, where no single axis does, the axis that fits worst, in as many slabs as its
 * length takes. Null for a box that fits.
 */
export function cutPlan(size: V3, room: V3): { axis: 0 | 1 | 2; n: number } | null {
  if (fitScale([size], room) >= 1) return null;
  let best: { axis: 0 | 1 | 2; n: number } | null = null;
  for (const axis of [0, 1, 2] as const)
    for (let n = 2; n <= MOST_SLABS && (!best || n < best.n); n++) {
      const s: V3 = [...size];
      s[axis] /= n;
      if (fitScale([s], room) >= 1) {
        if (!best || n < best.n || (n === best.n && size[axis] > size[best.axis])) best = { axis, n };
        break;
      }
    }
  if (best) return best;
  const axis = [0, 1, 2].reduce((a, k) => (size[k] > size[a] ? k : a), 0) as 0 | 1 | 2;
  return { axis, n: Math.min(MOST_SLABS, Math.ceil(size[axis] / Math.max(...room))) };
}

/** The piece cut into slabs that each fit the room on the bed, in order along the cuts; a piece that fits comes back whole. */
export function cutToFit(m: ShellMesh, room: V3, round = 0): ShellMesh[] {
  const { lo, hi } = box(m);
  const size: V3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const plan = round < ROUNDS ? cutPlan(size, room) : null;
  if (!plan) return [m];
  const n: V3 = [0, 0, 0];
  n[plan.axis] = 1;
  const out: ShellMesh[] = [];
  let rest = m;
  for (let k = 1; k < plan.n; k++) {
    const { below, above } = cutShells(rest, n, lo[plan.axis] + (k * size[plan.axis]) / plan.n);
    if (below.indices.length) out.push(...cutToFit(below, room, round + 1));
    rest = above;
  }
  if (rest.indices.length) out.push(...cutToFit(rest, room, round + 1));
  return out;
}

/**
 * The piece cut across into flat slabs at `heights` above the bed (from the bottom up), with `down` toward the bed: the
 * slabs from the bed up, each closed by flat faces at the cuts. A slab the cuts leave empty is left out.
 */
export function cutAcross(m: ShellMesh, down: V3, heights: number[]): ShellMesh[] {
  const l = Math.hypot(...down);
  const d: V3 = [down[0] / l, down[1] / l, down[2] / l];
  let bed = -Infinity;
  for (let i = 0; i < m.positions.length; i += 3) bed = Math.max(bed, m.positions[i] * d[0] + m.positions[i + 1] * d[1] + m.positions[i + 2] * d[2]);
  const out: ShellMesh[] = [];
  let rest = m;
  for (const h of heights) {
    // The half toward the bed is the slab below the cut.
    const { below, above } = cutShells(rest, d, bed - h);
    if (above.indices.length) out.push(above);
    rest = below;
  }
  if (rest.indices.length) out.push(rest);
  return out;
}
