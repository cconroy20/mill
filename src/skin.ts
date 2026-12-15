// The skin of a piece of a scaled model: the parts that can be seen from outside the piece, and the fewest hidden parts
// that hold the seen parts together. A part is seen where the part lies in front in an image of the piece taken from
// far away, from one of many directions round the piece. Each image is a depth buffer drawn on the CPU. A triangle
// facing the viewer fills the pixels whose centers lie inside the triangle; the nearest triangle keeps the pixel. A part
// counts as seen only at a pixel where the part also keeps the four pixels beside, so that a crack between two parts
// narrower than approximately two pixels does not show the parts behind. The hidden parts that join seen parts lie
// along the paths of least volume through the hidden parts (the shortest-path heuristic for a Steiner tree: Takahashi
// and Matsuyama, "An approximate solution for the Steiner problem in graphs", Math. Japonica 24, 1980). Pure module:
// works on a mesh of separate closed shells.

import type { Mesh } from "./printcheck.ts";
import type { Shell } from "./touch.ts";
import type { V3 } from "./model.ts";

/**
 * The directions from which a piece is seen: the 26 of the faces, edges and corners of a cube, which look along the
 * axes of the assembly where most parts lie square, then points spread evenly over the sphere (a Fibonacci lattice).
 * 64 in all, approximately 25 degrees apart. A convention of this program.
 */
export const SKIN_VIEWS: V3[] = skinViews(64);

/**
 * The side of a pixel at the model, mm: half a printed line (0.42 mm, PRINT_DEFAULTS.lineWidth), so that a crack the
 * slicer leaves narrower than a line or so does not count as an opening. A convention of this program.
 */
export const SKIN_PIXEL = 0.2;

/** The most pixels along a side of an image; a larger piece is seen with larger pixels. A convention of this program. */
const MAX_SIDE = 2048;

function skinViews(n: number): V3[] {
  const out: V3[] = [];
  for (const x of [-1, 0, 1])
    for (const y of [-1, 0, 1])
      for (const z of [-1, 0, 1]) {
        if (!x && !y && !z) continue;
        const l = Math.hypot(x, y, z);
        out.push([x / l, y / l, z / l]);
      }
  const m = n - out.length;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < m; i++) {
    const z = 1 - (2 * i + 1) / m;
    const r = Math.sqrt(1 - z * z);
    out.push([r * Math.cos(golden * i), r * Math.sin(golden * i), z]);
  }
  return out;
}

/** The volume inside one shell (negative where its triangles face in). */
function shellVolume(m: Mesh, s: Shell): number {
  const p = m.positions;
  const ix = m.indices;
  // About the first corner, for precision far from the origin.
  const o = 3 * ix[s.start];
  const ox = p[o], oy = p[o + 1], oz = p[o + 2];
  let v = 0;
  for (let t = s.start; t < s.start + s.count; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
    const bx = p[b] - ox, by = p[b + 1] - oy, bz = p[b + 2] - oz;
    const cx = p[c] - ox, cy = p[c + 1] - oy, cz = p[c + 2] - oz;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}

/** The volume of each shell, in its sign. */
export function shellVolumes(m: Mesh, shells: Shell[]): Float64Array {
  return Float64Array.from(shells, (s) => (s.count ? shellVolume(m, s) : 0));
}

/**
 * How much of each shell is seen from the views `from` up to `to` of SKIN_VIEWS: the number of pixels, summed over the
 * views, where the shell lies in front at the pixel and at the four pixels beside. A shell with no such pixel is hidden
 * from those views. `px` is the side of a pixel. Several workers may share the views, each counting a range; the counts
 * add.
 */
export function seenShells(m: Mesh, shells: Shell[], from = 0, to = SKIN_VIEWS.length, px = SKIN_PIXEL): Float64Array {
  const out = new Float64Array(shells.length);
  const p = m.positions;
  const ix = m.indices;
  const nv = p.length / 3;
  if (!shells.length || !nv) return out;
  // Which way each shell faces: a shell whose triangles face in is drawn from its other side.
  const vol = shellVolumes(m, shells);
  const shellOf = new Int32Array(ix.length / 3).fill(-1);
  shells.forEach((s, k) => shellOf.fill(k, s.start / 3, (s.start + s.count) / 3));
  const pu = new Float32Array(nv);
  const pv = new Float32Array(nv);
  const pz = new Float32Array(nv);
  let depth = new Float32Array(0);
  let owner = new Int32Array(0);
  for (let view = from; view < to; view++) {
    const d = SKIN_VIEWS[view];
    // Two directions across the view, u x v = d, so that a triangle facing the viewer runs counterclockwise in (u, v).
    const t: V3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u0: V3 = [t[1] * d[2] - t[2] * d[1], t[2] * d[0] - t[0] * d[2], t[0] * d[1] - t[1] * d[0]];
    const ul = Math.hypot(...u0);
    const u: V3 = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
    const v: V3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity;
    for (let i = 0; i < nv; i++) {
      const x = p[3 * i], y = p[3 * i + 1], z = p[3 * i + 2];
      const a = x * u[0] + y * u[1] + z * u[2];
      const b = x * v[0] + y * v[1] + z * v[2];
      pu[i] = a;
      pv[i] = b;
      pz[i] = x * d[0] + y * d[1] + z * d[2];
      if (a < ulo) ulo = a;
      if (a > uhi) uhi = a;
      if (b < vlo) vlo = b;
      if (b > vhi) vhi = b;
    }
    // The pixel, and the image with a pixel to spare at each side. In pixel units the center of pixel (i, j) is (i, j).
    const step = Math.max(px, (uhi - ulo) / (MAX_SIDE - 3), (vhi - vlo) / (MAX_SIDE - 3));
    const W = Math.ceil((uhi - ulo) / step) + 3;
    const H = Math.ceil((vhi - vlo) / step) + 3;
    const ou = ulo - 1.5 * step;
    const ov = vlo - 1.5 * step;
    if (depth.length < W * H) {
      depth = new Float32Array(W * H);
      owner = new Int32Array(W * H);
    }
    depth.fill(-Infinity, 0, W * H);
    owner.fill(-1, 0, W * H);
    for (let tri = 0; tri < shellOf.length; tri++) {
      const s = shellOf[tri];
      if (s < 0) continue;
      let a = ix[3 * tri], b = ix[3 * tri + 1], c = ix[3 * tri + 2];
      let ax = (pu[a] - ou) / step - 0.5, ay = (pv[a] - ov) / step - 0.5;
      let bx = (pu[b] - ou) / step - 0.5, by = (pv[b] - ov) / step - 0.5;
      let cx = (pu[c] - ou) / step - 0.5, cy = (pv[c] - ov) / step - 0.5;
      let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      // Only the triangles that face the viewer: counterclockwise for a shell that faces out, clockwise for one that
      // faces in (turned round to run counterclockwise), either way for a shell with no volume.
      const face = vol[s] > 0 ? 1 : vol[s] < 0 ? -1 : 0;
      if (face > 0 ? !(area > 0) : face < 0 ? !(area < 0) : !(area !== 0)) continue;
      if (area < 0) {
        [b, c] = [c, b];
        [bx, by, cx, cy] = [cx, cy, bx, by];
        area = -area;
      }
      const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
      const i1 = Math.min(W - 1, Math.floor(Math.max(ax, bx, cx)));
      const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      const j1 = Math.min(H - 1, Math.floor(Math.max(ay, by, cy)));
      if (i0 > i1 || j0 > j1) continue;
      const za = pz[a], zb = pz[b], zc = pz[c];
      // The edge functions at pixel (i0, j0) and their steps along a row and a column: wa for the edge across from a,
      // and so on. A pixel is covered where all three are zero or more.
      const inv = 1 / area;
      for (let j = j0; j <= j1; j++) {
        let wa = (cx - bx) * (j - by) - (cy - by) * (i0 - bx);
        let wb = (ax - cx) * (j - cy) - (ay - cy) * (i0 - cx);
        let wc = (bx - ax) * (j - ay) - (by - ay) * (i0 - ax);
        const da = -(cy - by), db = -(ay - cy), dc = -(by - ay);
        let k = j * W + i0;
        for (let i = i0; i <= i1; i++, k++, wa += da, wb += db, wc += dc) {
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const z = (wa * za + wb * zb + wc * zc) * inv;
          if (z > depth[k]) {
            depth[k] = z;
            owner[k] = s;
          }
        }
      }
    }
    // The pixels where a shell lies in front and lies in front beside as well.
    for (let j = 1; j < H - 1; j++)
      for (let i = 1, k = j * W + 1; i < W - 1; i++, k++) {
        const s = owner[k];
        if (s >= 0 && owner[k - 1] === s && owner[k + 1] === s && owner[k - W] === s && owner[k + W] === s) out[s]++;
      }
  }
  return out;
}

/**
 * The hidden shells to keep, and the solid of each shell kept. `hidden` marks the shells that are not seen. `group`
 * gives the solid of each seen shell, found among the seen shells only (-1 for a hidden shell). `pairs` holds the pairs
 * of shells that touch (i, j in turn) with at least one hidden; `weight` holds the volume of each shell. Seen solids
 * that hidden shells joined stay joined. Starting from the largest seen solid of each set that the hidden shells join,
 * the nearest seen solid not yet joined is joined by the path of least volume through hidden shells, until the set is
 * joined. The other hidden shells go. The solids of the shells kept are numbered from 0 in the order of the first shell
 * of each solid; a shell that goes has -1.
 */
export function keepHidden(hidden: Uint8Array, group: Int32Array, pairs: ArrayLike<number>, weight: ArrayLike<number>): { keep: Uint8Array; solids: Int32Array } {
  const n = hidden.length;
  const G = group.reduce((a, g) => Math.max(a, g + 1), 0);
  // Nodes: the seen solids 0..G-1, then each shell as G + i (only the hidden ones take part).
  const N = G + n;
  const node = (i: number) => (hidden[i] ? G + i : group[i]);
  const deg = new Int32Array(N + 1);
  for (let k = 0; k < pairs.length; k += 2) {
    const a = node(pairs[k]), b = node(pairs[k + 1]);
    if (a === b || a < 0 || b < 0) continue;
    deg[a + 1]++;
    deg[b + 1]++;
  }
  for (let k = 0; k < N; k++) deg[k + 1] += deg[k];
  const adj = new Int32Array(deg[N]);
  const fill = deg.slice(0, N);
  for (let k = 0; k < pairs.length; k += 2) {
    const a = node(pairs[k]), b = node(pairs[k + 1]);
    if (a === b || a < 0 || b < 0) continue;
    adj[fill[a]++] = b;
    adj[fill[b]++] = a;
  }
  // The weight of a node on a path: the volume of a hidden shell plus a small constant, so that of two paths of equal
  // volume the path with fewer parts is taken; zero for a seen solid.
  const cost = new Float64Array(N);
  const size = new Float64Array(G);
  let total = 0;
  for (let i = 0; i < n; i++) total += Math.abs(weight[i]);
  const each = (total || 1) * 1e-9;
  for (let i = 0; i < n; i++) {
    if (hidden[i]) cost[G + i] = Math.abs(weight[i]) + each;
    else if (group[i] >= 0) size[group[i]] += Math.abs(weight[i]);
  }
  const inTree = new Uint8Array(N);
  const comp = new Int32Array(N).fill(-1);
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const heap = new MinHeap();
  for (let g0 = 0; g0 < G; g0++) {
    if (comp[g0] >= 0) continue;
    // The nodes joined to this solid, and the solids among them.
    const members: number[] = [g0];
    comp[g0] = g0;
    for (let q = 0; q < members.length; q++)
      for (let e = deg[members[q]]; e < deg[members[q] + 1]; e++) {
        const b = adj[e];
        if (comp[b] < 0) {
          comp[b] = g0;
          members.push(b);
        }
      }
    const solids = members.filter((x) => x < G);
    if (solids.length < 2) continue;
    const start = solids.reduce((a, x) => (size[x] > size[a] ? x : a));
    inTree[start] = 1;
    let left = solids.length - 1;
    while (left > 0) {
      // The cheapest path from the tree to a solid not yet in it.
      const touched: number[] = [];
      for (const x of members)
        if (inTree[x]) {
          dist[x] = 0;
          touched.push(x);
          heap.push(0, x);
        }
      let goal = -1;
      while (heap.size) {
        const [dx, x] = heap.pop();
        if (dx > dist[x]) continue;
        if (x < G && !inTree[x]) {
          goal = x;
          break;
        }
        for (let e = deg[x]; e < deg[x + 1]; e++) {
          const b = adj[e];
          const db = dx + cost[b];
          if (db < dist[b]) {
            if (dist[b] === Infinity) touched.push(b);
            dist[b] = db;
            prev[b] = x;
            heap.push(db, b);
          }
        }
      }
      heap.clear();
      if (goal < 0) break;
      for (let x = goal; x >= 0 && !inTree[x]; x = prev[x]) inTree[x] = 1;
      left--;
      for (const x of touched) {
        dist[x] = Infinity;
        prev[x] = -1;
      }
    }
  }
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (hidden[i] && inTree[G + i]) keep[i] = 1;
  // The solids of the shells kept: the seen solids, joined through the hidden shells kept.
  const up = Array.from({ length: N }, (_, k) => k);
  const find = (k: number): number => {
    while (up[k] !== k) k = up[k] = up[up[k]];
    return k;
  };
  for (let x = G; x < N; x++)
    if (inTree[x])
      for (let e = deg[x]; e < deg[x + 1]; e++) if (adj[e] < G || inTree[adj[e]]) up[find(adj[e])] = find(x);
  const solids = new Int32Array(n).fill(-1);
  const label = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (hidden[i] && !keep[i]) continue;
    const r = find(node(i));
    if (!label.has(r)) label.set(r, label.size);
    solids[i] = label.get(r)!;
  }
  return { keep, solids };
}

/** A heap of numbered nodes by distance, the nearest on top. */
class MinHeap {
  private d: number[] = [];
  private x: number[] = [];
  get size(): number {
    return this.d.length;
  }
  clear(): void {
    this.d.length = 0;
    this.x.length = 0;
  }
  push(d: number, x: number): void {
    const D = this.d, X = this.x;
    let i = D.length;
    D.push(d);
    X.push(x);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (D[up] <= d) break;
      D[i] = D[up];
      X[i] = X[up];
      i = up;
    }
    D[i] = d;
    X[i] = x;
  }
  pop(): [number, number] {
    const D = this.d, X = this.x;
    const top: [number, number] = [D[0], X[0]];
    const d = D.pop()!, x = X.pop()!;
    const n = D.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && D[c + 1] < D[c]) c++;
        if (D[c] >= d) break;
        D[i] = D[c];
        X[i] = X[c];
        i = c;
      }
      D[i] = d;
      X[i] = x;
    }
    return top;
  }
}
