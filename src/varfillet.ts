// Variable-radius fillets: from the radii at points of the chosen edges to the radius law along each contour that the
// kernel rounds. The kernel is asked for its contours (chains of tangent edges) first; this turns the points into one
// list of (relative position, radius) pairs for each contour that has a radius of its own somewhere.
import type { FilletMark, FilletPoint, V3 } from "./model.ts";

/** A chain of tangent edges that a fillet rounds as one, as the kernel reports it. */
export interface FilletContour {
  closed: boolean;
  /** The edges of the chain, with startPoint, endPoint and pointAt. */
  edges: any[];
  /** The vertices of the chain with the position 0..1 along it, measured by length. */
  nodes: { at: V3; u: number }[];
}

const dist = (a: V3, b: V3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const at3 = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

/** Points inside an interval between two radii, as fractions of it: more where the curve bends. */
const STEPS = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1];
const smoothstep = (t: number): number => t * t * (3 - 2 * t);

/**
 * The radius law of each contour: a flat list [u0, r0, u1, r1, ...] for a contour with a radius of its own, or null for
 * a contour at the radius of the fillet. A point that is not `along` an edge goes to the nearest vertex of the contours
 * (all contours that meet at it); one `along` goes to the nearest place on an edge. A vertex without a point has the
 * fillet radius. `shrink` is taken off every radius (a fillet as wide as a face is built a little smaller).
 */
export function filletLaws(contours: FilletContour[], points: FilletPoint[], radius: number, smooth: boolean, diag: number, shrink = 0): { laws: (number[] | null)[]; marks: FilletMark[] } {
  const same = 1e-5 + 1e-6 * diag;
  const set: Map<number, number>[] = contours.map(() => new Map());
  const extra: { u: number; r: number; at: V3 }[][] = contours.map(() => []);
  // Where the edges of each contour lie in the 0..1 of the contour.
  const spans = contours.map((c) =>
    c.edges.map((e) => {
      const a = at3(e.startPoint);
      const b = at3(e.endPoint);
      const nearest = (p: V3): number => c.nodes.reduce((best, n) => (dist(n.at, p) < dist(best.at, p) ? n : best), c.nodes[0]).u;
      const ua = nearest(a);
      let ub = nearest(b);
      if (ub <= ua + 1e-9) ub = 1; // the last edge of a closed contour ends where it began
      return { ua, ub };
    }),
  );
  for (const p of points) {
    if (!(p.radius > 0)) throw new Error("A vertex radius must be positive");
    if (!p.along) {
      let best = Infinity;
      for (const c of contours) for (const n of c.nodes) best = Math.min(best, dist(n.at, p.at));
      if (!Number.isFinite(best)) continue;
      contours.forEach((c, i) =>
        c.nodes.forEach((n, k) => {
          if (dist(n.at, p.at) <= best + same) set[i].set(k, p.radius);
        }),
      );
    } else {
      let best = { d: Infinity, i: -1, u: 0, at: p.at };
      contours.forEach((c, i) =>
        c.edges.forEach((e, j) => {
          const N = 24;
          const q: V3[] = [];
          for (let s = 0; s <= N; s++) q.push(at3(e.pointAt(s / N)));
          for (let s = 0; s < N; s++) {
            const d = [0, 1, 2].map((k) => q[s + 1][k] - q[s][k]);
            const L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
            const t = Math.max(0, Math.min(1, ((p.at[0] - q[s][0]) * d[0] + (p.at[1] - q[s][1]) * d[1] + (p.at[2] - q[s][2]) * d[2]) / L2));
            const x: V3 = [q[s][0] + t * d[0], q[s][1] + t * d[1], q[s][2] + t * d[2]];
            const dd = dist(x, p.at);
            if (dd < best.d) best = { d: dd, i, at: x, u: spans[i][j].ua + (spans[i][j].ub - spans[i][j].ua) * ((s + t) / N) };
          }
        }),
      );
      if (best.i >= 0) extra[best.i].push({ u: best.u, r: p.radius, at: best.at });
    }
  }
  // The marks: each distinct vertex of the contours with the radius there, and the points along an edge.
  const marks: FilletMark[] = [];
  contours.forEach((c, i) =>
    c.nodes.forEach((n, k) => {
      if (!marks.some((m) => !m.along && dist(m.at, n.at) <= same)) marks.push({ at: n.at, radius: set[i].get(k) ?? radius });
      else if (set[i].has(k)) marks.find((m) => !m.along && dist(m.at, n.at) <= same)!.radius = set[i].get(k)!;
    }),
  );
  extra.forEach((list, i) => {
    for (const q of list) {
      marks.push({ at: q.at, radius: q.r, along: true });
    }
  });
  const laws = contours.map((c, i) => {
    if (!set[i].size && !extra[i].length) return null;
    const list = c.nodes.map((n, k) => ({ u: n.u, r: set[i].get(k) ?? radius })).concat(extra[i].map((q) => ({ u: q.u, r: q.r })));
    list.sort((a, b) => a.u - b.u);
    // The law must cover the whole contour. A closed one starts and ends at the same vertex.
    if (list[0].u > 1e-9) list.unshift({ u: 0, r: c.closed ? list[list.length - 1].r : list[0].r });
    if (list[list.length - 1].u < 1 - 1e-9) list.push({ u: 1, r: c.closed ? list[0].r : list[list.length - 1].r });
    const pts = list.filter((q, k) => k === 0 || q.u > list[k - 1].u + 1e-9);
    const flat: number[] = [];
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      for (const t of k === 0 ? STEPS : STEPS.slice(1)) {
        const w = smooth ? smoothstep(t) : t;
        flat.push(a.u + (b.u - a.u) * t, a.r + (b.r - a.r) * w - shrink);
      }
    }
    return flat;
  });
  return { laws, marks };
}
