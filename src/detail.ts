// Detail views of a drawing: the lines of a view that lie inside a circle, cut out so that they can be drawn again at
// a larger scale. Pure geometry on the sheet primitives; no kernel.
import type { Prim } from "./dxf.ts";
import type { V2 } from "./model.ts";

const DEG = Math.PI / 180;

/** The part of the segment a-b inside the circle, as parameters along it (0 at a, 1 at b); null if none. */
function segInside(a: V2, b: V2, c: V2, r: number): [number, number] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const fx = a[0] - c[0];
  const fy = a[1] - c[1];
  const A = dx * dx + dy * dy;
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - r * r;
  if (A < 1e-18) return C <= 0 ? [0, 1] : null;
  const disc = B * B - 4 * A * C;
  if (disc <= 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-B - sq) / (2 * A));
  const t1 = Math.min(1, (-B + sq) / (2 * A));
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}

const lerp = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/**
 * The directions (degrees, counterclockwise from a0 through sweep) in which a circle of center q and radius rho lies
 * inside the clip circle: "all", "none", or one run of directions.
 */
function circleInside(q: V2, rho: number, c: V2, r: number): "all" | "none" | { a0: number; sweep: number } {
  const d = Math.hypot(c[0] - q[0], c[1] - q[1]);
  if (d + rho <= r) return "all";
  if (d >= r + rho || rho >= d + r) return "none";
  const phi = Math.atan2(c[1] - q[1], c[0] - q[0]);
  const alpha = Math.acos(Math.max(-1, Math.min(1, (rho * rho + d * d - r * r) / (2 * rho * d))));
  return { a0: (phi - alpha) / DEG, sweep: (2 * alpha) / DEG };
}

const norm = (a: number): number => ((a % 360) + 360) % 360;

/** The common directions of two counterclockwise runs of directions, degrees: none, one or two runs. */
function overlap(a0: number, as: number, b0: number, bs: number): { a0: number; sweep: number }[] {
  const out: { a0: number; sweep: number }[] = [];
  // Measure b from the start of a; b may wrap past a full turn and meet a twice.
  const start = norm(b0 - a0);
  for (const off of [start - 360, start]) {
    const lo = Math.max(0, off);
    const hi = Math.min(as, off + bs);
    if (hi - lo > 1e-9) out.push({ a0: a0 + lo, sweep: hi - lo });
  }
  return out;
}

/** The primitives of a view clipped to the circle of center c and radius r, in the same coordinates. */
export function clipToCircle(prims: Prim[], c: V2, r: number): Prim[] {
  const out: Prim[] = [];
  for (const p of prims) {
    const keep = { layer: p.layer };
    switch (p.t) {
      case "line": {
        const t = segInside(p.a, p.b, c, r);
        if (t) out.push({ t: "line", a: lerp(p.a, p.b, t[0]), b: lerp(p.a, p.b, t[1]), ...keep });
        break;
      }
      case "poly": {
        const n = p.pts.length;
        const segs = p.closed ? n : n - 1;
        const runs: V2[][] = [];
        let run: V2[] | null = null;
        let allIn = true;
        for (let i = 0; i < segs; i++) {
          const a = p.pts[i];
          const b = p.pts[(i + 1) % n];
          const t = segInside(a, b, c, r);
          if (!t || t[0] > 1e-9 || t[1] < 1 - 1e-9) allIn = false;
          if (!t) {
            run = null;
            continue;
          }
          const q0 = lerp(a, b, t[0]);
          const q1 = lerp(a, b, t[1]);
          if (run && t[0] <= 1e-9) run.push(q1);
          else {
            run = [q0, q1];
            runs.push(run);
          }
          if (t[1] < 1 - 1e-9) run = null;
        }
        if (allIn && p.closed) {
          out.push({ ...p, pts: [...p.pts] });
          break;
        }
        // A closed outline that leaves and comes back: its last run continues into its first.
        if (p.closed && runs.length > 1) {
          const first = runs[0];
          const last = runs[runs.length - 1];
          const meet = Math.hypot(last[last.length - 1][0] - first[0][0], last[last.length - 1][1] - first[0][1]) < 1e-9;
          if (meet) {
            runs[0] = [...last, ...first.slice(1)];
            runs.pop();
          }
        }
        for (const pts of runs) out.push(pts.length === 2 ? { t: "line", a: pts[0], b: pts[1], ...keep } : { t: "poly", pts, closed: false, ...keep });
        break;
      }
      case "circle": {
        const ins = circleInside(p.c, p.r, c, r);
        if (ins === "all") out.push({ ...p });
        else if (ins !== "none") out.push({ t: "arc", c: p.c, r: p.r, a0: ins.a0, a1: ins.a0 + ins.sweep, ...keep });
        break;
      }
      case "arc": {
        const ins = circleInside(p.c, p.r, c, r);
        if (ins === "none") break;
        let sweep = norm(p.a1 - p.a0);
        if (sweep === 0) sweep = 360;
        if (ins === "all") {
          out.push({ ...p });
          break;
        }
        for (const o of overlap(p.a0, sweep, ins.a0, ins.sweep)) out.push({ t: "arc", c: p.c, r: p.r, a0: o.a0, a1: o.a0 + o.sweep, ...keep });
        break;
      }
    }
  }
  return out;
}

/** The convex hull of points, counterclockwise (Andrew's monotone chain). */
export function convexHull(points: V2[]): V2[] {
  const q = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: V2[] = [];
  const upper: V2[] = [];
  for (const p of q) {
    while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = q.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], q[i]) <= 0) upper.pop();
    upper.push(q[i]);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** A convex polygon grown by a rectangle of half sizes mx and my: the hull of the rectangle about each corner. */
export function growConvex(poly: V2[], mx: number, my: number): V2[] {
  return convexHull(poly.flatMap((p): V2[] => [[p[0] - mx, p[1] - my], [p[0] + mx, p[1] - my], [p[0] + mx, p[1] + my], [p[0] - mx, p[1] + my]]));
}

/** A convex polygon grown by a distance d all around, approximately: the hull of each corner moved d in 16 directions. */
export function offsetConvex(poly: V2[], d: number): V2[] {
  const dirs = Array.from({ length: 16 }, (_, k): V2 => [Math.cos((k * Math.PI) / 8), Math.sin((k * Math.PI) / 8)]);
  return convexHull(poly.flatMap((p) => dirs.map((u): V2 => [p[0] + u[0] * d, p[1] + u[1] * d])));
}

/**
 * The move of a convex polygon (counterclockwise) nearest `want` that keeps it inside `area` and clear of each box of
 * `blocks` (touching is clear), or null if there is none. The moves that make the polygon meet a box form a convex
 * polygon of their own (the box grown by the polygon turned about the origin), so the nearest clear move is `want`
 * itself, the nearest point of an edge of one of those polygons or of the area, or a corner where two edges cross.
 */
export function placeConvex(poly: V2[], area: { x0: number; y0: number; x1: number; y1: number }, blocks: { x0: number; y0: number; x1: number; y1: number }[], want: V2): V2 | null {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  const lo: V2 = [area.x0 - Math.min(...xs), area.y0 - Math.min(...ys)];
  const hi: V2 = [area.x1 - Math.max(...xs), area.y1 - Math.max(...ys)];
  if (lo[0] > hi[0] + 1e-9 || lo[1] > hi[1] + 1e-9) return null;
  const banned = blocks.map((b) => convexHull([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].flatMap((c): V2[] => poly.map((p): V2 => [c[0] - p[0], c[1] - p[1]]))));
  const eps = 1e-6 * (1 + Math.abs(hi[0] - lo[0]) + Math.abs(hi[1] - lo[1]));
  const within = (t: V2, q: V2[]) => q.every((a, k) => {
    const b = q[(k + 1) % q.length];
    return (b[0] - a[0]) * (t[1] - a[1]) - (b[1] - a[1]) * (t[0] - a[0]) > eps * Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
  const clear = (t: V2) => t[0] >= lo[0] - eps && t[0] <= hi[0] + eps && t[1] >= lo[1] - eps && t[1] <= hi[1] + eps && !banned.some((q) => within(t, q));
  const edges: [V2, V2][] = [
    [[lo[0], lo[1]], [hi[0], lo[1]]],
    [[hi[0], lo[1]], [hi[0], hi[1]]],
    [[hi[0], hi[1]], [lo[0], hi[1]]],
    [[lo[0], hi[1]], [lo[0], lo[1]]],
    ...banned.flatMap((q) => q.map((a, k): [V2, V2] => [a, q[(k + 1) % q.length]])),
  ];
  const near = (a: V2, b: V2): V2 => {
    const d: V2 = [b[0] - a[0], b[1] - a[1]];
    const L = d[0] * d[0] + d[1] * d[1];
    const t = L ? Math.max(0, Math.min(1, ((want[0] - a[0]) * d[0] + (want[1] - a[1]) * d[1]) / L)) : 0;
    return [a[0] + t * d[0], a[1] + t * d[1]];
  };
  const cands: V2[] = [[Math.min(hi[0], Math.max(lo[0], want[0])), Math.min(hi[1], Math.max(lo[1], want[1]))], ...edges.map(([a, b]) => near(a, b))];
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const [a, b] = edges[i];
      const [c, d] = edges[j];
      const r: V2 = [b[0] - a[0], b[1] - a[1]];
      const s: V2 = [d[0] - c[0], d[1] - c[1]];
      const den = r[0] * s[1] - r[1] * s[0];
      if (Math.abs(den) < 1e-12) continue;
      const u = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
      const v = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
      if (u >= -1e-9 && u <= 1 + 1e-9 && v >= -1e-9 && v <= 1 + 1e-9) cands.push([a[0] + u * r[0], a[1] + u * r[1]]);
    }
  }
  let best: V2 | null = null;
  for (const t of cands) if (clear(t) && (!best || Math.hypot(t[0] - want[0], t[1] - want[1]) < Math.hypot(best[0] - want[0], best[1] - want[1]))) best = t;
  return best;
}

/** Letters of detail views: A is the section; I, O and Q are left out, as they read as numbers. */
export const DETAIL_LETTERS = "BCDEFGHJKLMNPRSTUVWXYZ";

/**
 * Free space on a sheet, to place a box clear of everything drawn so far: the sheet in square cells, a cell marked
 * when a line or a text crosses it, and running sums for counting the marked cells of any box at once.
 */
export class FreeSpace {
  private cell: number;
  private cols: number;
  private rows: number;
  private grid: Uint8Array;
  private sums: Int32Array | null = null;

  constructor(w: number, h: number, cell = 1.5) {
    this.cell = cell;
    this.cols = Math.ceil(w / cell);
    this.rows = Math.ceil(h / cell);
    this.grid = new Uint8Array(this.cols * this.rows);
  }

  private mark(i: number, j: number): void {
    if (i >= 0 && j >= 0 && i < this.cols && j < this.rows) this.grid[j * this.cols + i] = 1;
    this.sums = null;
  }

  /** Mark the cells a segment passes through. */
  segment(a: V2, b: V2): void {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (this.cell / 2)));
    for (let k = 0; k <= n; k++) {
      const q = lerp(a, b, k / n);
      this.mark(Math.floor(q[0] / this.cell), Math.floor(q[1] / this.cell));
    }
  }

  /** Mark every cell of a box. */
  box(x0: number, y0: number, x1: number, y1: number): void {
    for (let j = Math.floor(y0 / this.cell); j <= Math.floor(y1 / this.cell); j++) for (let i = Math.floor(x0 / this.cell); i <= Math.floor(x1 / this.cell); i++) this.mark(i, j);
  }

  /** Mark the cells of a convex polygon, given counterclockwise: each cell that it covers in part. */
  polygon(pts: V2[]): void {
    if (pts.length < 3) return;
    for (let k = 0; k < pts.length; k++) this.segment(pts[k], pts[(k + 1) % pts.length]);
    const inside = (q: V2) => pts.every((a, k) => {
      const b = pts[(k + 1) % pts.length];
      return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) >= 0;
    });
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    for (let j = Math.floor(Math.min(...ys) / this.cell); j <= Math.floor(Math.max(...ys) / this.cell); j++) {
      for (let i = Math.floor(Math.min(...xs) / this.cell); i <= Math.floor(Math.max(...xs) / this.cell); i++) if (inside([(i + 0.5) * this.cell, (j + 0.5) * this.cell])) this.mark(i, j);
    }
  }

  private table(): Int32Array {
    if (this.sums) return this.sums;
    const W = this.cols + 1;
    const s = new Int32Array(W * (this.rows + 1));
    for (let j = 0; j < this.rows; j++) for (let i = 0; i < this.cols; i++) s[(j + 1) * W + i + 1] = this.grid[j * this.cols + i] + s[j * W + i + 1] + s[(j + 1) * W + i] - s[j * W + i];
    this.sums = s;
    return s;
  }

  /** The number of marked cells in the box of w by h whose lower left cell is (i, j). */
  private count(i: number, j: number, wc: number, hc: number): number {
    const s = this.table();
    const W = this.cols + 1;
    return s[(j + hc) * W + i + wc] - s[j * W + i + wc] - s[(j + hc) * W + i] + s[j * W + i];
  }

  /**
   * The lower left corner of a w by h box inside `area`, clear of every mark if one can be, and among those the one
   * the cost function likes best; else the one that covers the fewest marks. `clear` says which.
   */
  find(w: number, h: number, area: { x0: number; y0: number; x1: number; y1: number }, cost: (x: number, y: number) => number): { x: number; y: number; clear: boolean } | null {
    const wc = Math.ceil(w / this.cell);
    const hc = Math.ceil(h / this.cell);
    const i0 = Math.ceil(area.x0 / this.cell);
    const j0 = Math.ceil(area.y0 / this.cell);
    const i1 = Math.floor(area.x1 / this.cell) - wc;
    const j1 = Math.floor(area.y1 / this.cell) - hc;
    let best: { x: number; y: number; n: number; cost: number } | null = null;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const n = this.count(i, j, wc, hc);
        if (best && n > best.n) continue;
        const x = i * this.cell;
        const y = j * this.cell;
        const k = cost(x, y);
        if (!best || n < best.n || k < best.cost) best = { x, y, n, cost: k };
      }
    }
    return best ? { x: best.x, y: best.y, clear: best.n === 0 } : null;
  }
}
