// Hole recognition: find round holes in a solid from its geometry alone, for parts that arrive without a feature
// list (a STEP import). A hole is a full cylindrical face whose inside is empty; coaxial cylinders that meet end to
// end are one hole with a counterbore, and a coaxial cone at the open end is a countersink.
import { K } from "./kernel/index.ts";
import type { V3 } from "./model.ts";
import type { RecognizedHole } from "./recognized.ts";
import { dot, sub } from "./model.ts";
export type { RecognizedHole } from "./recognized.ts";
export { groupHoles } from "./recognized.ts";

interface Bore {
  p: V3; // a point on the axis
  d: V3; // unit axis, in a canonical direction
  r: number;
  t0: number; // extent along the axis, as distances from p
  t1: number;
  turn: number; // angle covered, radians
  hollow: boolean; // the wall faces the axis, as in a hole; the wall of a shaft faces away
  faces: number[];
}

const vec = (v: any): V3 => (Array.isArray(v) ? [v[0], v[1], v[2]] : [v.x, v.y, v.z]);

const along = (p: V3, d: V3, t: number): V3 => [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];

/** A direction with a fixed sign, so that two faces on one axis give the same vector. */
function canon(d: V3): V3 {
  const s = Math.abs(d[2]) > 1e-9 ? Math.sign(d[2]) : Math.abs(d[1]) > 1e-9 ? Math.sign(d[1]) : Math.sign(d[0]);
  return [d[0] * s, d[1] * s, d[2] * s];
}

/**
 * `inside` says whether a point lies in the material of the solid. The kernel build has no point classifier, so the
 * caller answers from the triangle mesh (see pointInMesh); every probe sits on a hole axis, well away from any wall.
 * `nameOf` gives the persistent name of a face by its hash code.
 */
export function recognizeHoles(body: any, inside: (q: V3) => boolean, nameOf?: (hash: number) => string | undefined): RecognizedHole[] {
  const [lo, hi] = body.boundingBox.bounds as [V3, V3];
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const tol = 1e-6 * size;
  // Every cylindrical face, and every conical face, with its axis and extent.
  const bores: Bore[] = [];
  const cones: { p: V3; d: V3; t0: number; t1: number; r0: number; r1: number; half: number; face: number }[] = [];
  for (const f of body.faces as any[]) {
    const s = K.surfaceRange(f);
    try {
      if (s.type === "other") continue;
      const { u0, u1, v0, v1 } = s;
      const turn = Math.abs(u1 - u0);
      if (s.type === "cylinder") {
        const { d: d0, p: p0, r } = s.cylinder!;
        const d = canon(d0);
        const sgn = dot(d, d0) > 0 ? 1 : -1;
        const ends = [v0 * sgn, v1 * sgn].sort((a, b) => a - b);
        const q = s.value((u0 + u1) / 2, (v0 + v1) / 2);
        const w = sub(q, p0);
        const t = dot(w, d);
        const hollow = dot(vec(f.normalAt(q)), [w[0] - d[0] * t, w[1] - d[1] * t, w[2] - d[2] * t]) < 0;
        bores.push({ p: p0, d, r, t0: ends[0], t1: ends[1], turn, hollow, faces: [f.hashCode] });
      } else {
        // The axis and radii of a cone come from points on the face: three points on the ring at each end give
        // the center and radius of that ring.
        const ring = (v: number) => circle3(s.value(u0, v), s.value((u0 + u1) / 2, v), s.value(u0 + (u1 - u0) * 0.999, v));
        const a = ring(v0);
        const b = ring(v1);
        if (!a || !b) continue;
        const len = Math.hypot(b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2]);
        if (len < tol) continue;
        const d = canon([(b.c[0] - a.c[0]) / len, (b.c[1] - a.c[1]) / len, (b.c[2] - a.c[2]) / len]);
        const e = [{ t: dot(sub(a.c, a.c), d), r: a.r }, { t: dot(sub(b.c, a.c), d), r: b.r }].sort((x, y) => x.t - y.t);
        cones.push({ p: a.c, d, t0: e[0].t, t1: e[1].t, r0: e[0].r, r1: e[1].r, half: Math.atan2(Math.abs(b.r - a.r), len), face: f.hashCode });
      }
    } finally {
      s.dispose();
    }
  }

  // Faces on one axis with one radius that touch or overlap along the axis are one bore (a drawn circle is two halves).
  const sameAxis = (a: { p: V3; d: V3 }, b: { p: V3; d: V3 }): number | null => {
    if (Math.abs(dot(a.d, b.d)) < 1 - 1e-9) return null;
    const w = sub(b.p, a.p);
    const t = dot(w, a.d);
    const off = Math.hypot(w[0] - a.d[0] * t, w[1] - a.d[1] * t, w[2] - a.d[2] * t);
    return off < 1e-5 * size ? t : null; // distance along a's axis from a.p to b.p
  };
  const merged: Bore[] = [];
  for (const b of bores) {
    let host: Bore | null = null;
    let shift = 0;
    for (const m of merged) {
      const t = sameAxis(m, b);
      if (t === null || m.hollow !== b.hollow || Math.abs(m.r - b.r) > 1e-6 * size) continue;
      if (b.t0 + t > m.t1 + tol || b.t1 + t < m.t0 - tol) continue;
      host = m;
      shift = t;
      break;
    }
    if (!host) merged.push({ ...b, faces: [...b.faces] });
    else {
      // Faces side by side around the axis add their angles; faces end to end extend the bore.
      const sideBySide = Math.abs(b.t0 + shift - host.t0) < tol && Math.abs(b.t1 + shift - host.t1) < tol;
      host.turn = sideBySide ? host.turn + b.turn : Math.max(host.turn, b.turn);
      host.t0 = Math.min(host.t0, b.t0 + shift);
      host.t1 = Math.max(host.t1, b.t1 + shift);
      host.faces.push(...b.faces);
    }
  }

  // A hole is a full turn with nothing inside; a boss or a pin is a full turn with material inside. The outside of a
  // shaft with a bore along it also has nothing on the axis: the side its wall faces tells it from a hole.
  const holes = merged.filter((b) => b.hollow && b.turn > 2 * Math.PI - 1e-3 && b.t1 - b.t0 > tol && !inside(along(b.p, b.d, (b.t0 + b.t1) / 2)));

  /** What lies beyond an end of a bore: open (air), a flat bottom, or a cone and then a bottom. */
  const endOf = (b: Bore, t: number, sign: number): "open" | "flat" | "point" => {
    const step = Math.max(b.r * 0.02, 10 * tol);
    if (inside(along(b.p, b.d, t + sign * step))) return "flat";
    // A drill point is at most about one radius deep; past that with air still ahead, the end is open.
    for (let k = 1; k <= 12; k++) if (inside(along(b.p, b.d, t + sign * b.r * 0.12 * k))) return "point";
    return "open";
  };

  // Coaxial bores that meet end to end, wide then narrow from the entry, are one hole with a counterbore.
  const used = new Set<Bore>();
  const out: RecognizedHole[] = [];
  const order = holes.slice().sort((a, b) => a.r - b.r);
  for (const b of order) {
    if (used.has(b)) continue;
    used.add(b);
    const e0 = endOf(b, b.t0, -1);
    const e1 = endOf(b, b.t1, +1);
    let wide: { bore: Bore; atLow: boolean } | null = null;
    for (const w of order) {
      if (used.has(w) || w.r <= b.r + 1e-6 * size) continue;
      const t = sameAxis(b, w);
      if (t === null) continue;
      if (Math.abs(w.t1 + t - b.t0) < 1e-5 * size) wide = { bore: w, atLow: true };
      else if (Math.abs(w.t0 + t - b.t1) < 1e-5 * size) wide = { bore: w, atLow: false };
      if (wide) break;
    }
    // The entry is the end with the counterbore, else an open end; the hole runs from the entry into the part.
    let entryLow: boolean;
    if (wide) entryLow = wide.atLow;
    else if (e0 === "open" && e1 !== "open") entryLow = true;
    else if (e1 === "open" && e0 !== "open") entryLow = false;
    else entryLow = false; // through (or closed at both ends): take the high end as the entry
    const farEnd = entryLow ? e1 : e0;
    const dir: V3 = entryLow ? b.d : [-b.d[0], -b.d[1], -b.d[2]];
    const hole: RecognizedHole = {
      at: along(b.p, b.d, entryLow ? b.t0 : b.t1),
      dir,
      diameter: 2 * b.r,
      depth: b.t1 - b.t0,
      through: farEnd === "open",
      faces: [...b.faces],
    };
    const name = b.faces.map((h) => nameOf?.(h)).find((n) => n !== undefined);
    if (name !== undefined) hole.name = name;
    if (farEnd === "point") hole.point = true;
    if (wide) {
      used.add(wide.bore);
      const w = wide.bore;
      const shift = sameAxis(b, w)!;
      hole.cbore = { diameter: 2 * w.r, depth: w.t1 - w.t0 };
      hole.at = along(b.p, b.d, wide.atLow ? w.t0 + shift : w.t1 + shift);
      hole.faces.push(...w.faces);
    }
    // A cone on the axis that opens outward from the entry of the bore is a countersink.
    for (const c of cones) {
      const t = sameAxis(b, c);
      if (t === null || hole.cbore) continue;
      const entryT = entryLow ? b.t0 : b.t1;
      const touchesLow = Math.abs(c.t1 + t - entryT) < 1e-5 * size && entryLow;
      const touchesHigh = Math.abs(c.t0 + t - entryT) < 1e-5 * size && !entryLow;
      if (!touchesLow && !touchesHigh) continue;
      const big = Math.max(c.r0, c.r1);
      if (big <= b.r * (1 + 1e-6)) continue; // a cone that narrows is a drill point, not a countersink
      hole.csink = { diameter: 2 * big, angle: (2 * c.half * 180) / Math.PI };
      hole.at = along(b.p, b.d, touchesLow ? c.t0 + t : c.t1 + t);
      hole.faces.push(c.face);
    }
    out.push(hole);
  }
  return out;
}


/** True if q lies inside a closed triangle mesh: a ray from q crosses the surface an odd number of times. */
export function pointInMesh(positions: Float32Array, indices: Uint32Array, q: V3): boolean {
  // A direction that is not parallel to any face of an ordinary part.
  const d: V3 = [0.5377, 0.2713, 0.7984];
  let hits = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2];
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-14) continue;
    const tx = q[0] - positions[a], ty = q[1] - positions[a + 1], tz = q[2] - positions[a + 2];
    const u = (tx * px + ty * py + tz * pz) / det;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
    if (v < 0 || u + v > 1) continue;
    if ((e2x * qx + e2y * qy + e2z * qz) / det > 1e-9) hits++;
  }
  return hits % 2 === 1;
}

/** Center and radius of the circle through three points in space, or null if the points are in line. */
export function circle3(a: V3, b: V3, c: V3): { c: V3; r: number } | null {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const n: V3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const n2 = dot(n, n);
  if (n2 < 1e-24) return null;
  const cr = (u: V3, v: V3): V3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const t1 = cr(n, ab);
  const t2 = cr(ac, n);
  const k1 = dot(ac, ac) / (2 * n2);
  const k2 = dot(ab, ab) / (2 * n2);
  const o: V3 = [t1[0] * k1 + t2[0] * k2, t1[1] * k1 + t2[1] * k2, t1[2] * k1 + t2[2] * k2];
  return { c: [a[0] + o[0], a[1] + o[1], a[2] + o[2]], r: Math.hypot(o[0], o[1], o[2]) };
}
