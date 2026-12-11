// Matching stored references to the faces and edges of a rebuilt solid.
// Shared by the engine (to resolve references) and the interface (to highlight them).
//
// A reference is a persistent name (see naming.ts) plus a geometric signature.
//   1. If the name exists on the solid, that face or edge is the answer.
//   2. If the name is gone because a face split or merged (the name before any #index is still there),
//      choose among those faces or edges by signature.
//   3. Otherwise choose by signature, and only if the choice is clear:
//        - a reference that had a name and lost it must match nearly in place (STRICT of the part size);
//        - a reference saved before names existed may have moved up to the old generous limit;
//        - the best candidate must be clearly closer than the second best (AMBIGUITY_RATIO, AMBIGUITY_MARGIN).
//      A tie or near tie is reported as ambiguous, never resolved by luck.
import type { AdjFace, EdgeSig, FaceSig, V3 } from "./model.ts";
import { dist, dot, sub, unit } from "./model.ts";
import { baseName } from "./naming.ts";

/** The second best candidate must cost at least this multiple of the best plus the margin. */
export const AMBIGUITY_RATIO = 2;
/** Margin of the ambiguity test, as a fraction of the part size. */
export const AMBIGUITY_MARGIN = 0.02;
/** How far a reference whose name is gone may move and still match by signature, as a fraction of the part size. */
export const STRICT = 0.05;

export interface FaceLike {
  c: V3;
  n: V3;
  planar: boolean;
  name?: string;
  area?: number;
  /** Surface type (FaceMeta.type), when the faces carry it. */
  type?: string;
  axis?: { p: V3; d: V3; r: number };
}

export interface EdgeLike {
  m: V3;
  d: V3;
  type: string;
  len: number;
  seam: boolean;
  adj?: AdjFace[];
  name?: string;
}

/** How a reference was resolved. "missing" and "ambiguous" have no index. */
export interface Hit {
  index: number;
  how: "name" | "signature" | "missing" | "ambiguous";
}

const MISSING: Hit = { index: -1, how: "missing" };
const AMBIGUOUS: Hit = { index: -1, how: "ambiguous" };

/** Size of the part as far as its faces tell. */
function faceScale(faces: FaceLike[]): number {
  let lo: V3 = [Infinity, Infinity, Infinity];
  let hi: V3 = [-Infinity, -Infinity, -Infinity];
  let area = 0;
  for (const f of faces) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], f.c[k]);
      hi[k] = Math.max(hi[k], f.c[k]);
    }
    area = Math.max(area, f.area ?? 0);
  }
  const spread = faces.length ? dist(lo, hi) : 0;
  return Math.max(spread, 2 * Math.sqrt(area), 1e-6);
}

/** Choose the best of ranked candidates (ascending cost) if it is within the limit and clearly the best. */
function decide(ranked: { i: number; c: number }[], limit: number, diag: number): Hit {
  if (!ranked.length || ranked[0].c > limit) return MISSING;
  // A match that is exact (the reference was made from this very edge or face, as one of a pattern's copies is) is clear
  // however many alike lie close by: the next one must lie well away from it.
  if (ranked.length > 1 && ranked[0].c <= 1e-6 * diag && ranked[1].c > 1e-4 * diag) return { index: ranked[0].i, how: "signature" };
  if (ranked.length > 1 && ranked[1].c < AMBIGUITY_RATIO * ranked[0].c + AMBIGUITY_MARGIN * diag) return AMBIGUOUS;
  return { index: ranked[0].i, how: "signature" };
}

function faceRank(faces: FaceLike[], sig: FaceSig, among: number[]): { i: number; c: number }[] {
  const n = unit(sig.n);
  const out: { i: number; c: number }[] = [];
  const curved = !!sig.t && sig.t !== "PLANE";
  for (const i of among) {
    const m = faces[i];
    // A face that is not flat (an end face of an extrusion up to a face): the same kind of surface, nearest by center.
    if (curved) {
      if (m.planar || m.type !== sig.t) continue;
      out.push({ i, c: dist(m.c, sig.c) });
      continue;
    }
    if (!m.planar || dot(m.n, n) < 0.999) continue;
    // Weight the offset of the plane more heavily than a shift within the plane.
    const off = Math.abs(dot(sub(m.c, sig.c), m.n));
    out.push({ i, c: 10 * off + dist(m.c, sig.c) });
  }
  return out.sort((a, b) => a.c - b.c);
}

/** Resolve a face reference. `diag` is the size of the part (taken from the faces if omitted). */
export function resolveFace(faces: FaceLike[], sig: FaceSig, diag?: number): Hit {
  const D = diag ?? faceScale(faces);
  const all = faces.map((_, i) => i);
  if (sig.name !== undefined) {
    const i = faces.findIndex((f) => (f.planar || (sig.t && sig.t !== "PLANE")) && f.name === sig.name);
    if (i >= 0) return { index: i, how: "name" };
    const base = baseName(sig.name);
    const same = all.filter((k) => faces[k].name !== undefined && baseName(faces[k].name!) === base);
    if (same.length) {
      const h = decide(faceRank(faces, sig, same), 3 * D, D);
      if (h.how !== "missing") return h;
    }
  }
  return decide(faceRank(faces, sig, all), sig.name !== undefined ? STRICT * D : 3 * D, D);
}

/**
 * Resolve a reference that stands for the plane of a face (the bottom of an Orient). Faces in one plane are not told
 * apart, since any of them gives the same plane: concentric faces of one plane, for one, have the same center.
 */
export function resolvePlane(faces: FaceLike[], sig: FaceSig, diag?: number): Hit {
  const hit = resolveFace(faces, sig, diag);
  if (hit.how !== "ambiguous") return hit;
  const D = diag ?? faceScale(faces);
  const ranked = faceRank(faces, sig, faces.map((_, i) => i));
  const first = faces[ranked[0].i];
  const close = ranked.filter((r) => r.c < AMBIGUITY_RATIO * ranked[0].c + AMBIGUITY_MARGIN * D);
  const flat = close.every((r) => dot(faces[r.i].n, first.n) > 1 - 1e-9 && Math.abs(dot(sub(faces[r.i].c, first.c), first.n)) <= 1e-6 * D);
  return flat ? { index: ranked[0].i, how: "signature" } : hit;
}

/** Index of the planar face that matches the signature, or -1 when there is none or the choice is not clear. */
export function matchFace(faces: FaceLike[], sig: FaceSig, diag?: number): number {
  return resolveFace(faces, sig, diag).index;
}

/** True if two sets of adjacent faces describe the same kind of edge (same surface types, same flat-face normals). */
export function adjCompatible(a: AdjFace[] | undefined, b: AdjFace[] | undefined): boolean {
  if (!a || !b) return true; // older documents carry no adjacency
  if (a.length !== b.length) return false;
  const same = (p: AdjFace, q: AdjFace) => p.t === q.t && (!p.n || !q.n || dot(p.n, q.n) > 0.99);
  if (a.length === 1) return same(a[0], b[0]);
  if (a.length === 2) return (same(a[0], b[0]) && same(a[1], b[1])) || (same(a[0], b[1]) && same(a[1], b[0]));
  return true;
}

function edgeCost(m: EdgeLike, sig: EdgeSig): number {
  if (m.seam || m.type !== sig.type) return Infinity;
  if (sig.type === "LINE" && Math.abs(dot(m.d, sig.d)) < 0.99) return Infinity;
  if (!adjCompatible(m.adj, sig.adj)) return Infinity;
  return dist(m.m, sig.m) + 0.25 * Math.abs(m.len - sig.len);
}

function edgeRank(edges: EdgeLike[], sig: EdgeSig, among: number[], diag: number, strict: boolean): { i: number; c: number }[] {
  const out: { i: number; c: number }[] = [];
  for (const i of among) {
    const m = edges[i];
    const c = edgeCost(m, sig);
    // With adjacency known the kind of edge is certain, so position may move freely with the part.
    let limit = sig.adj && m.adj ? 2 * diag : 0.5 * diag;
    if (strict) limit = Math.min(limit, STRICT * diag);
    if (c <= limit) out.push({ i, c });
  }
  return out.sort((a, b) => a.c - b.c);
}

/**
 * Resolve a set of edge references, one edge per reference. `diag` is the size of the part.
 * Names are used first. The rest are matched by signature; when two references want the same edge the cheaper
 * match keeps it and the other is reported missing, so two references never land on one edge.
 */
export function resolveEdges(edges: EdgeLike[], sigs: EdgeSig[], diag: number): Hit[] {
  const out: Hit[] = sigs.map(() => MISSING);
  const used = new Set<number>();
  const byName = new Map<string, number>();
  edges.forEach((e, i) => {
    if (!e.seam && e.name !== undefined && !byName.has(e.name)) byName.set(e.name, i);
  });
  sigs.forEach((s, k) => {
    if (s.name === undefined) return;
    const i = byName.get(s.name);
    if (i !== undefined && !used.has(i)) {
      out[k] = { index: i, how: "name" };
      used.add(i);
    }
  });
  const free = edges.map((_, i) => i).filter((i) => !used.has(i));
  const wanted: { k: number; hit: Hit; cost: number }[] = [];
  sigs.forEach((s, k) => {
    if (out[k].how === "name") return;
    let hit: Hit = MISSING;
    let cost = Infinity;
    if (s.name !== undefined) {
      const base = baseName(s.name);
      const same = free.filter((i) => edges[i].name !== undefined && baseName(edges[i].name!) === base);
      if (same.length) {
        const ranked = edgeRank(edges, s, same, diag, false);
        hit = decide(ranked, Infinity, diag);
        if (hit.how === "signature") cost = ranked[0].c;
      }
    }
    if (hit.how === "missing") {
      const ranked = edgeRank(edges, s, free, diag, s.name !== undefined);
      hit = decide(ranked, Infinity, diag);
      if (hit.how === "signature") cost = ranked[0].c;
    }
    wanted.push({ k, hit, cost });
  });
  wanted.sort((a, b) => a.cost - b.cost);
  for (const w of wanted) {
    if (w.hit.how !== "signature") {
      out[w.k] = w.hit;
      continue;
    }
    if (used.has(w.hit.index)) continue; // a cheaper reference has this edge: stays missing
    used.add(w.hit.index);
    out[w.k] = w.hit;
  }
  return out;
}

/** Index of the edge matched by each signature, or -1 where none fits or the choice is not clear. */
export function matchEdges(edges: EdgeLike[], sigs: EdgeSig[], diag: number): number[] {
  return resolveEdges(edges, sigs, diag).map((h) => h.index);
}

/** Index of the edge that matches one signature, or -1. `diag` is the size of the part. */
export function matchEdge(edges: EdgeLike[], sig: EdgeSig, diag: number): number {
  return matchEdges(edges, [sig], diag)[0];
}
