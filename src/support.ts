// The support a piece of a scaled model needs on the bed, and the flat slabs that need less. The piece is drawn on a grid
// of columns square to the bed. Each column crosses the surfaces of the shells; the shells are joined as a slicer joins
// them, a column lying inside the piece where the column lies inside any shell (each shell by the even-odd rule, so that
// a shell turned inside out counts the same). Where the piece starts above an empty stretch of a column, at a surface
// flatter than the support angle, the slicer fills the stretch with support down to the piece below or the bed. The
// support of a piece is the volume of those stretches.
//
// A cut across the piece, square to the bed, splits the piece into a slab below and a slab above, each printed as laid.
// The slab above stands on the cut, so a stretch the cut crosses now reaches down only to the cut; a stretch just under
// the cut has nothing left above to hold up. A cut just under a large flat overhang (a ceiling, a lid, a shelf) thus
// removes the support under the overhang. The cuts that leave the least support, with a penalty for each bit printed
// apart (each a joint to glue), come from a dynamic program over the heights where a cut may go. Pure module.

import type { Mesh } from "./printcheck.ts";
import type { ShellMesh } from "./scaledmodel.ts";
import type { V3 } from "./model.ts";

/**
 * The smallest side of a column and the most columns along a side of the piece; a larger piece has wider columns.
 * Conventions of this program: the support is a sum over many columns, so columns of half a millimeter or so measure
 * the volume of a large piece closely.
 */
const MIN_PIXEL = 0.25;
const MAX_SIDE = 600;

/**
 * An empty stretch shorter than this (mm) takes no support: the slicer leaves a gap of approximately a layer above and
 * below the support, so a stretch of two layers has no room for any. A convention of this program.
 */
const MIN_GAP = 0.4;

/**
 * Each bit printed apart counts as this much support (mm³ at the model), since each adds a joint to glue: a cut is made
 * only where the cut removes at least this much support for each bit the cut adds, the space inside a box 37 mm on a
 * side. A convention of this program.
 */
export const SLAB_PENALTY = 50_000;

/**
 * The thinnest slab (mm), and the most slabs of one piece: one cut, so that a model printed as one piece comes in two
 * at most. Conventions of this program.
 */
export const MIN_SLAB = 2;
export const MOST_SLABS = 2;

/**
 * A cut goes this far (mm) under a flat overhang, so that the overhang lies within the first layer of the slab above
 * (0.2 mm on a Bambu printer). The heights of flat overhangs are found in steps of BIN. Conventions of this program.
 */
const UNDER = 0.04;
const BIN = 0.02;

/** The most heights of flat overhangs tried as cuts, and the number of heights spread evenly over the piece. */
const FLAT_TRIES = 24;
const EVEN_TRIES = 24;

/**
 * The empty stretches of a piece laid on the bed that take support, each from `a` up to `b` (heights above the bed); and
 * the stretches of the piece itself in each column, from `lo` up to `hi`, those of column c from `first[c]` up to
 * `first[c + 1]` (columns row by row, `width` to a row). The shells that make stretch k are `owner[i]` for i from
 * `members[k]` up to `members[k + 1]`, each from height `from[i]` up to `to[i]` in the column.
 */
export interface SupportProfile {
  /** The volume of support, mm³. */
  volume: number;
  /** The height of the piece above the bed, mm. */
  height: number;
  a: Float32Array;
  b: Float32Array;
  /** The side of one column, mm. */
  side: number;
  width: number;
  first: Int32Array;
  lo: Float32Array;
  hi: Float32Array;
  members: Int32Array;
  owner: Int32Array;
  from: Float32Array;
  to: Float32Array;
  shells: number;
}

/**
 * The support of the piece laid with `down` toward the bed: the empty stretches under the piece, each below a surface
 * that leans less than `angle` degrees from the horizontal (the overhangs of printcheck.ts), down to the piece or the
 * bed. A mesh with no shells counts as one shell.
 */
export function supportProfile(m: Mesh | ShellMesh, down: V3, angle: number): SupportProfile {
  const p = m.positions;
  const ix = m.indices;
  const nv = p.length / 3;
  const dl = Math.hypot(...down);
  const d: V3 = [down[0] / dl, down[1] / dl, down[2] / dl];
  const t0: V3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u0: V3 = [t0[1] * d[2] - t0[2] * d[1], t0[2] * d[0] - t0[0] * d[2], t0[0] * d[1] - t0[1] * d[0]];
  const ul = Math.hypot(...u0);
  const u: V3 = [u0[0] / ul, u0[1] / ul, u0[2] / ul];
  const v: V3 = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  // Each corner across the bed (pu, pv) and its depth toward the bed; the height above the bed comes from the depth.
  const pu = new Float64Array(nv), pv = new Float64Array(nv), pd = new Float64Array(nv);
  let ulo = Infinity, uhi = -Infinity, vlo = Infinity, vhi = -Infinity, dlo = Infinity, dhi = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = p[3 * i], y = p[3 * i + 1], z = p[3 * i + 2];
    const a = (pu[i] = x * u[0] + y * u[1] + z * u[2]);
    const b = (pv[i] = x * v[0] + y * v[1] + z * v[2]);
    const c = (pd[i] = x * d[0] + y * d[1] + z * d[2]);
    if (a < ulo) ulo = a;
    if (a > uhi) uhi = a;
    if (b < vlo) vlo = b;
    if (b > vhi) vhi = b;
    if (c < dlo) dlo = c;
    if (c > dhi) dhi = c;
  }
  const none = new Float32Array(0);
  const empty = { volume: 0, height: nv ? dhi - dlo : 0, a: none, b: none, side: 1, width: 0, first: new Int32Array(1), lo: none, hi: none, members: new Int32Array(1), owner: new Int32Array(0), from: none, to: none, shells: 0 };
  if (!nv || !ix.length) return empty;
  const px = Math.max(MIN_PIXEL, Math.max(uhi - ulo, vhi - vlo) / MAX_SIDE);
  const W = Math.ceil((uhi - ulo) / px) + 1;
  const H = Math.ceil((vhi - vlo) / px) + 1;
  // The centers of the columns sit off the round fractions of a column, where the edges of square parts often fall.
  const ou = ulo - 0.38196601 * px, ov = vlo - 0.38196601 * px;
  const limit = Math.cos((angle * Math.PI) / 180);
  const shells = "shells" in m ? m.shells : [{ start: 0, count: ix.length }];
  // The crossings of the columns, as found: the column, the height, and the shell (twice, plus one where flat).
  let cap = Math.max(1024, ix.length);
  let col = new Int32Array(cap), hgt = new Float32Array(cap), tag = new Int32Array(cap);
  let n = 0;
  for (let s = 0; s < shells.length; s++) {
    const { start, count } = shells[s];
    for (let t = start; t < start + count; t += 3) {
      const ia = ix[t], ib = ix[t + 1], ic = ix[t + 2];
      const ax = pu[ia], ay = pv[ia], bx = pu[ib], by = pv[ib], cx = pu[ic], cy = pv[ic];
      const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area2 === 0) continue;
      const sg = area2 > 0 ? 1 : -1;
      // Flat: the triangle leans less than `angle` from the horizontal.
      const e1x = p[3 * ib] - p[3 * ia], e1y = p[3 * ib + 1] - p[3 * ia + 1], e1z = p[3 * ib + 2] - p[3 * ia + 2];
      const e2x = p[3 * ic] - p[3 * ia], e2y = p[3 * ic + 1] - p[3 * ia + 1], e2z = p[3 * ic + 2] - p[3 * ia + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const flat = Math.abs(nx * d[0] + ny * d[1] + nz * d[2]) > limit * Math.hypot(nx, ny, nz) ? 1 : 0;
      const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - ou) / px - 0.5));
      const i1 = Math.min(W - 1, Math.floor((Math.max(ax, bx, cx) - ou) / px - 0.5));
      const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - ov) / px - 0.5));
      const j1 = Math.min(H - 1, Math.floor((Math.max(ay, by, cy) - ov) / px - 0.5));
      if (i0 > i1 || j0 > j1) continue;
      // The edge functions, each worked out from the lower-numbered corner of the edge, so that the two triangles of an
      // edge get the same values; a column on an edge goes to the triangle on the positive side of the edge as numbered.
      const e = [
        edgeOf(ia, ib, pu, pv, sg),
        edgeOf(ib, ic, pu, pv, sg),
        edgeOf(ic, ia, pu, pv, sg),
      ];
      const da = pd[ia], db = pd[ib], dc = pd[ic];
      for (let j = j0; j <= j1; j++) {
        const y = ov + (j + 0.5) * px;
        for (let i = i0; i <= i1; i++) {
          const x = ou + (i + 0.5) * px;
          // The weight of each corner is the edge function of the edge across from it.
          const wc = inEdge(e[0], x, y), wa = inEdge(e[1], x, y), wb = inEdge(e[2], x, y);
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const sum = wa + wb + wc;
          if (!(sum > 0)) continue;
          if (n === cap) {
            cap *= 2;
            col = grow(col, cap);
            hgt = grow(hgt, cap);
            tag = grow(tag, cap);
          }
          col[n] = j * W + i;
          hgt[n] = dhi - (wa * da + wb * db + wc * dc) / sum;
          tag[n] = 2 * s + flat;
          n++;
        }
      }
    }
  }
  // The crossings by column (a counting sort), then each column from the bed up.
  const first = new Int32Array(W * H + 1);
  for (let k = 0; k < n; k++) first[col[k] + 1]++;
  for (let c = 0; c < W * H; c++) first[c + 1] += first[c];
  const order = new Int32Array(n);
  const fill = first.slice(0, W * H);
  for (let k = 0; k < n; k++) order[fill[col[k]]++] = k;
  const inside = new Uint8Array(shells.length);
  const ga: number[] = [], gb: number[] = [];
  const solid = new Int32Array(W * H + 1);
  const mlo: number[] = [], mhi: number[] = [];
  const members: number[] = [], owner: number[] = [], from: number[] = [], to: number[] = [];
  const enter = new Float64Array(shells.length);
  let hs = new Float64Array(64), ts = new Int32Array(64);
  let volume = 0;
  for (let c = 0; c < W * H; c++) {
    solid[c] = mlo.length;
    const lo = first[c], cnt = first[c + 1] - lo;
    if (cnt < 2) continue;
    if (cnt > hs.length) {
      hs = new Float64Array(2 * cnt);
      ts = new Int32Array(2 * cnt);
    }
    for (let k = 0; k < cnt; k++) {
      const q = order[lo + k];
      // Insertion by height.
      const h = hgt[q], g = tag[q];
      let at = k;
      while (at > 0 && hs[at - 1] > h) {
        hs[at] = hs[at - 1];
        ts[at] = ts[at - 1];
        at--;
      }
      hs[at] = h;
      ts[at] = g;
    }
    let depth = 0;
    let top = 0;
    for (let k = 0; k < cnt; k++) {
      const s = ts[k] >> 1;
      inside[s] ^= 1;
      if (inside[s]) {
        enter[s] = hs[k];
        if (depth++ > 0) continue;
        if (ts[k] & 1 && hs[k] - top >= MIN_GAP) {
          ga.push(top);
          gb.push(hs[k]);
          volume += hs[k] - top;
        }
        mlo.push(hs[k]);
        members.push(owner.length);
      } else {
        owner.push(s);
        from.push(enter[s]);
        to.push(hs[k]);
        if (--depth === 0) {
          top = hs[k];
          mhi.push(top);
        }
      }
    }
    // A shell left open at the top of the column ends there.
    for (let k = 0; k < cnt; k++) {
      const s = ts[k] >> 1;
      if (!inside[s]) continue;
      inside[s] = 0;
      owner.push(s);
      from.push(enter[s]);
      to.push(hs[cnt - 1]);
    }
    if (mhi.length < mlo.length) mhi.push(hs[cnt - 1]);
  }
  solid[W * H] = mlo.length;
  members.push(owner.length);
  return {
    volume: volume * px * px,
    height: dhi - dlo,
    a: Float32Array.from(ga),
    b: Float32Array.from(gb),
    side: px,
    width: W,
    first: solid,
    lo: Float32Array.from(mlo),
    hi: Float32Array.from(mhi),
    members: Int32Array.from(members),
    owner: Int32Array.from(owner),
    from: Float32Array.from(from),
    to: Float32Array.from(to),
    shells: shells.length,
  };
}

/** An edge function a x + b y + c, signed so that the inside of a triangle of sign `sg` lies on its positive side. */
interface Edge {
  a: number;
  b: number;
  c: number;
  /** Whether a column exactly on the edge belongs to this triangle. */
  on: boolean;
}

function edgeOf(i: number, j: number, pu: Float64Array, pv: Float64Array, sg: number): Edge {
  // Worked out from the lower-numbered corner, the same for both triangles of the edge.
  const [lo, hi, s] = i < j ? [i, j, 1] : [j, i, -1];
  const a = -(pv[hi] - pv[lo]), b = pu[hi] - pu[lo], c = -(a * pu[lo] + b * pv[lo]);
  const k = s * sg;
  return { a: k * a, b: k * b, c: k * c, on: k > 0 };
}

/** The edge function at (x, y): positive inside, -1 outside, zero on the edge only for the triangle that owns the edge. */
function inEdge(e: Edge, x: number, y: number): number {
  const w = e.a * x + e.b * y + e.c;
  return w > 0 || (w === 0 && e.on) ? w : -1;
}

function grow<T extends Int32Array | Float32Array>(a: T, cap: number): T {
  const b = new (a.constructor as { new (n: number): T })(cap);
  b.set(a);
  return b;
}

/**
 * The cuts of a piece into slabs, as heights above the bed from the bottom up; the support that remains; the number of
 * separate bits the slabs make, one for each slab that holds together; and the score of the plan, the support plus the
 * penalty for each bit past those of the piece whole.
 */
export interface SlabPlan {
  at: number[];
  volume: number;
  bits: number;
  score: number;
}

/**
 * The cuts across the piece of `profile` that leave the least support plus `penalty` for each bit printed apart, with
 * each slab at least `thinnest` thick and at most `most` slabs. A slab can fall apart into bits, where a cut runs
 * through posts or struts that hold the slab to the rest; the bits of a slab are counted from the cells of a coarse grid
 * across the bed that the slab covers, so that bits that overlap as seen from above count as one. The cuts are tried
 * just under the flat overhangs that hold up the most support, and at heights spread evenly over the piece.
 */
export function slabCuts(profile: SupportProfile, penalty = SLAB_PENALTY, thinnest = MIN_SLAB, most = MOST_SLABS): SlabPlan {
  const { a, b, height, side } = profile;
  const area = side * side;
  const none = { at: [], volume: profile.volume, bits: 1, score: profile.volume };
  if (profile.volume < penalty || height < 2 * thinnest) return none;
  // The heights to try: under the flat overhangs that hold up the most support, and spread evenly.
  const held = new Map<number, number>();
  for (let g = 0; g < b.length; g++) {
    const k = Math.floor(b[g] / BIN);
    held.set(k, (held.get(k) ?? 0) + (b[g] - a[g]));
  }
  const tries: number[] = [...held]
    .filter(([, v]) => v * area >= penalty / 4)
    .sort((x, y) => y[1] - x[1])
    .slice(0, FLAT_TRIES)
    .map(([k]) => k * BIN - UNDER);
  for (let k = 1; k < EVEN_TRIES; k++) tries.push((k * height) / EVEN_TRIES);
  const cuts = [...new Set(tries.filter((c) => c >= thinnest && c <= height - thinnest).map((c) => Math.round(c * 1e4) / 1e4))].sort((x, y) => x - y);
  if (!cuts.length) return none;
  // Level 0 is the bed and level K + 1 the top; levels 1..K are the cuts. Band t lies between levels t and t + 1.
  const K = cuts.length;
  const level = [0, ...cuts, Infinity];
  const above = (h: number) => {
    // The first level above h.
    let lo = 1, hi = K + 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (level[mid] > h) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  const next = Int32Array.from(b, above);
  // cost[i][j]: the support of the slab from level i up to level j, the stretches with tops between the two, each
  // reaching down to the piece or to level i.
  const cost: Float64Array[] = [];
  for (let i = 0; i <= K; i++) {
    const add = new Float64Array(K + 2);
    const ci = level[i];
    for (let g = 0; g < b.length; g++) if (b[g] > ci) add[next[g]] += b[g] - Math.max(a[g], ci);
    for (let j = i + 2; j <= K + 1; j++) add[j] += add[j - 1];
    cost.push(add.map((x) => x * area));
  }
  // The bits of a slab: first as counted from above, a lower bound (bits that overlap as seen from above count as one);
  // then, for the slabs of a plan, as they are. The plan is made again until the bits of its slabs are all counted as
  // they are: the plan then beats the others at their lower bounds.
  const fromAbove = slabBits(profile, level);
  const known = new Map<number, number>();
  const bits = (i: number, j: number) => known.get(i * 1024 + j) ?? fromAbove(i, j);
  const count = (i: number, j: number) => {
    const key = i * 1024 + j;
    let n = known.get(key);
    if (n === undefined) known.set(key, (n = slabParts(profile, level[i], level[j])));
    return n;
  };
  const whole = count(0, K + 1);
  const cuts1 = Math.min(most - 1, K);
  /** The slabs (from level, to level) that leave the least support plus penalty, with the bits as known. */
  const solve = (): [number, number][] => {
    // best[k][j]: the least support plus penalty below level j with k cuts, the last at level j.
    const best: Float64Array[] = [];
    const from: Int32Array[] = [];
    for (let k = 0; k <= cuts1; k++) {
      best.push(new Float64Array(K + 1).fill(Infinity));
      from.push(new Int32Array(K + 1).fill(-1));
    }
    best[0][0] = 0;
    for (let k = 1; k <= cuts1; k++)
      for (let j = 1; j <= K; j++)
        for (let i = 0; i < j; i++) {
          if (!isFinite(best[k - 1][i]) || level[j] - level[i] < thinnest) continue;
          const v = best[k - 1][i] + cost[i][j] + penalty * bits(i, j);
          if (v < best[k][j]) {
            best[k][j] = v;
            from[k][j] = i;
          }
        }
    // The piece whole scores its support; each bit past those of the whole piece adds the penalty.
    let pick = { k: 0, j: 0, score: cost[0][K + 1] };
    for (let k = 1; k <= cuts1; k++)
      for (let j = 1; j <= K; j++) {
        if (!isFinite(best[k][j]) || height - level[j] < thinnest) continue;
        const score = best[k][j] + cost[j][K + 1] + penalty * (bits(j, K + 1) - whole);
        if (score < pick.score) pick = { k, j, score };
      }
    const slabs: [number, number][] = [[pick.j, K + 1]];
    for (let k = pick.k, j = pick.j; k > 0; j = from[k][j], k--) slabs.unshift([from[k][j], j]);
    return slabs;
  };
  let slabs: [number, number][] = [[0, K + 1]];
  for (let round = 0; round < RECOUNTS; round++) {
    slabs = solve();
    let changed = false;
    for (const [i, j] of slabs) if (!known.has(i * 1024 + j) && count(i, j) !== fromAbove(i, j)) changed = true;
    if (!changed) break;
  }
  if (slabs.length < 2) return none;
  const volume = slabs.reduce((v, [i, j]) => v + cost[i][j], 0);
  const n = slabs.reduce((v, [i, j]) => v + count(i, j), 0);
  const score = volume + penalty * (n - whole);
  if (score >= cost[0][K + 1]) return none;
  return { at: slabs.slice(1).map(([i]) => level[i]), volume, bits: n, score };
}

/** The most times a plan is made again with the bits of its slabs counted as they are. A convention of this program. */
const RECOUNTS = 12;

/**
 * Columns whose stretches of the piece come this close (mm) count as joined, as shells closer than FUSE_GAP
 * (scaledmodel.ts) join; and a bit counts only with at least SPECK columns, so that a joint thinner than a column,
 * missed between two columns, does not count as two bits.
 */
const JOIN = 0.1;
const SPECK = 3;

/**
 * The number of separate bits of the piece between heights `lo` and `hi`: the stretches of the columns within the slab,
 * joined where the stretches of neighboring columns (at a side or a corner) overlap in height, and joined through the
 * shells that make them. Each shell counts as one within the slab, so that a wall thinner than a column, which the
 * columns may miss, does not split the shell; the columns find where shells meet.
 */
export function slabParts(profile: SupportProfile, lo: number, hi: number): number {
  const { width, first, lo: slo, hi: shi, members, owner, from, to } = profile;
  const rows = width ? (first.length - 1) / width : 0;
  const n = slo.length;
  // The stretches, then the shells.
  const parent = new Int32Array(n + profile.shells).fill(-1);
  const size = new Int32Array(n + profile.shells);
  const bottom = (k: number) => Math.max(slo[k], lo);
  const top = (k: number) => Math.min(shi[k], hi);
  for (let k = 0; k < n; k++)
    if (top(k) > bottom(k)) {
      parent[k] = k;
      size[k] = 1;
    }
  const find = (k: number) => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k]];
    return k;
  };
  const join = (a: number, b: number) => {
    a = find(a);
    b = find(b);
    if (a === b) return;
    if (size[a] < size[b]) [a, b] = [b, a];
    parent[b] = a;
    size[a] += size[b];
  };
  // The stretches of two columns, each in order of height, walked side by side.
  const meet = (c: number, d: number) => {
    let i = first[c], j = first[d];
    const ie = first[c + 1], je = first[d + 1];
    while (i < ie && j < je) {
      if (parent[i] < 0) {
        i++;
        continue;
      }
      if (parent[j] < 0) {
        j++;
        continue;
      }
      if (bottom(i) <= top(j) + JOIN && bottom(j) <= top(i) + JOIN) join(i, j);
      if (top(i) < top(j)) i++;
      else j++;
    }
  };
  for (let k = 0; k < n; k++) {
    if (parent[k] < 0) continue;
    for (let i = members[k]; i < members[k + 1]; i++) {
      if (!(to[i] > lo && from[i] < hi)) continue;
      const s = n + owner[i];
      if (parent[s] < 0) parent[s] = s;
      join(k, s);
    }
  }
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < width; x++) {
      const c = y * width + x;
      if (first[c] === first[c + 1]) continue;
      for (let k = first[c] + 1; k < first[c + 1]; k++) if (parent[k] >= 0 && parent[k - 1] >= 0 && bottom(k) <= top(k - 1) + JOIN) join(k - 1, k);
      if (x + 1 < width) meet(c, c + 1);
      if (y + 1 < rows) {
        meet(c, c + width);
        if (x > 0) meet(c, c + width - 1);
        if (x + 1 < width) meet(c, c + width + 1);
      }
    }
  let parts = 0;
  for (let k = 0; k < n; k++) if (parent[k] === k && size[k] >= SPECK) parts++;
  return parts;
}

/**
 * The cells of the coarse grid for counting bits: at least this many columns on a side, and at most CELLS cells along
 * a side. Conventions of this program.
 */
const CELL_COLUMNS = 2;
const CELLS = 200;

/**
 * The number of bits of the slab from level i up to level j, as a function (memoized): the groups of cells the slab
 * covers, cells that touch at a side or a corner joining. Each cell holds the bands of levels where the piece lies in the
 * cell (two words of 32 bits for 64 bands).
 */
function slabBits(profile: SupportProfile, level: number[]): (i: number, j: number) => number {
  const { width, first, lo, hi } = profile;
  const rows = width ? (first.length - 1) / width : 0;
  const step = Math.max(CELL_COLUMNS, Math.ceil(Math.max(width, rows) / CELLS));
  const cw = Math.ceil(width / step), ch = Math.ceil(rows / step);
  const lowBands = new Uint32Array(cw * ch), highBands = new Uint32Array(cw * ch);
  const bands = level.length - 1;
  const bandOf = (h: number) => {
    let l = 0, r = bands - 1;
    while (l < r) {
      const mid = (l + r + 1) >> 1;
      if (level[mid] <= h) l = mid;
      else r = mid - 1;
    }
    return l;
  };
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < width; x++) {
      const c = y * width + x;
      const cell = Math.floor(y / step) * cw + Math.floor(x / step);
      for (let k = first[c]; k < first[c + 1]; k++) {
        const t0 = bandOf(lo[k]), t1 = Math.min(bandOf(hi[k]), 63);
        for (let t = t0; t <= t1; t++) {
          if (t < 32) lowBands[cell] |= 1 << t;
          else highBands[cell] |= 1 << (t - 32);
        }
      }
    }
  const seen = new Int32Array(cw * ch);
  const queue = new Int32Array(cw * ch);
  let mark = 0;
  const memo = new Map<number, number>();
  return (i: number, j: number) => {
    const key = i * 1024 + j;
    const got = memo.get(key);
    if (got !== undefined) return got;
    // The bands from i up to j - 1, as two masks.
    const maskOf = (from: number, to: number) => {
      let m = 0;
      for (let t = Math.max(from, 0); t < Math.min(to, 32); t++) m |= 1 << t;
      return m >>> 0;
    };
    const ml = maskOf(i, j), mh = maskOf(i - 32, j - 32);
    const on = (cell: number) => (lowBands[cell] & ml) !== 0 || (highBands[cell] & mh) !== 0;
    mark++;
    let groups = 0;
    for (let s = 0; s < cw * ch; s++) {
      if (seen[s] === mark || !on(s)) continue;
      groups++;
      let head = 0, tail = 0;
      queue[tail++] = s;
      seen[s] = mark;
      while (head < tail) {
        const q = queue[head++];
        const qx = q % cw, qy = (q - qx) / cw;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const nx = qx + dx, ny = qy + dy;
            if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
            const r = ny * cw + nx;
            if (seen[r] !== mark && on(r)) {
              seen[r] = mark;
              queue[tail++] = r;
            }
          }
      }
    }
    memo.set(key, groups);
    return groups;
  };
}
