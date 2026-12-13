// Mates: rules that hold placed parts of an assembly together. A flat mate puts two flat faces in one plane
// (touching, or a set distance apart); an axis mate puts two round faces (holes, pins) on one center line. A gear
// mate links the turns of two parts about their own center lines, at a set ratio. A slot mate holds a pin in a slot:
// the center line of the pin runs between the round ends of the slot, free to slide from one end to the other. Flat
// and angle mates may take a range in place of one value, so that a slide or a hinge stops at its ends.
// The solver moves the parts that are not fixed, as little as possible, until every mate is met.
// A hinge holds two round faces on one center line and at one place along the line, so that one turn is left. A
// slider holds two flat faces together and a second pair of faces together, so that one slide is left. A screw ties
// the turn of one part to the slide of another along the same center line, by the pitch (mm for one turn); a rack
// mate ties the turn of a pinion to the slide of a rack, by the pitch (mm of rack for one turn of the pinion).
// Pure module: no DOM, no kernel.
import { matrixOf, applyMat, mulQuat, normQuat, rotate } from "./assembly.ts";
import type { AsmInstance, Quat } from "./assembly.ts";
import type { V3 } from "./model.ts";
import { add, cross, dot, scale as mul, sub } from "./model.ts";

/** A face of a part, as a mate remembers it: the persistent name if there is one, and where the face was. */
export interface MateFace {
  name?: string;
  type: string;
  c: V3;
  n: V3;
}

export interface MateEnd {
  inst: string;
  face: MateFace;
}

export interface Mate {
  id: string;
  name: string;
  /**
   * flat: two flat faces in one plane. parallel: two flat faces parallel, at any distance. angle: two flat faces
   * at a set angle. axis: two round faces on one center line. tangent: a round face resting on a flat face.
   * gear: when one part turns about the center line of its round face, the other part turns about the center line
   * of its own round face, by the ratio. A gear mate does not move the center lines: other mates hold the parts.
   * slot: a round face (a pin) in a slot, between the two round ends of the slot.
   * hinge: two round faces on one center line, with the centers of the two faces at one place along the line (or
   * `offset` apart): the parts may turn about the line and do nothing else.
   * slider: two flat faces together (as a flat mate) and a second pair of flat faces together (`second`): the parts
   * may slide along the line where the two pairs of faces meet and do nothing else.
   * screw: when part a turns about the center line of its round face, part b slides along the center line of its own
   * round face by the pitch. Like a gear mate, a screw mate does not move the center lines: other mates hold the parts.
   * rack: a round face (a pinion, part a) and a flat face (the toothed side of a rack, part b): when the pinion turns,
   * the rack slides across the pinion, in the plane of the face, by the pitch for each turn.
   */
  kind: "flat" | "parallel" | "angle" | "axis" | "tangent" | "gear" | "slot" | "hinge" | "slider" | "screw" | "rack";
  a: MateEnd;
  b: MateEnd;
  /**
   * Flat mates: the gap between the two faces, measured along the outward normal of face b. Tangent mates: the
   * gap between the round face and the flat face. Axis mates: the distance between the two center lines, which
   * then run parallel instead of as one line.
   */
  offset?: number;
  /**
   * Flat and parallel mates: the faces look the same way (flush) instead of facing each other. An axis mate holds
   * either way round. Gear mates: the two parts turn the same way (a belt, a chain, a ring gear) instead of the
   * opposite way, as two gears in mesh do.
   */
  flip?: boolean;
  /** Angle mates: the angle between the two faces, in degrees (0 = the faces lie flat on each other, 90 = square). */
  angle?: number;
  /**
   * Flat mates: the gap may be anything from min to max (mm), in place of the one distance `offset`. Angle mates: the
   * angle may be anything from min to max (degrees), in place of `angle`. Hinge mates: part a may turn from min to max
   * (degrees, -180 to 180) about the center line of face b, counted from `ref`. Slider mates: part a may slide from min
   * to max (mm) along the line where the faces meet, counted from where the middles of the first pair of faces line
   * up. Both must be set for the range to hold.
   */
  min?: number;
  max?: number;
  /** Slot mates: the other round end of the slot, a face of the part on side `side` (the face of that side is one end). */
  slot?: { side: "a" | "b"; face: MateFace };
  /** Slider mates: the second pair of faces, a face of part a and a face of part b. */
  second?: { a: MateFace; b: MateFace };
  /**
   * Screw and rack mates: how far part b slides for one turn of part a (mm), positive when part b moves the right-handed
   * way along the center line (screw) or the way that the rim of the pinion moves (rack). `flip` reverses the direction.
   * A rack mate with no pitch takes the pitch circle of the pinion: the circumference of the round face.
   */
  pitch?: number;
  /** Gear mates: the turns of part b for one turn of part a (the radius of a over the radius of b, for gears in mesh). */
  ratio?: number;
  /**
   * Gear mates: the orientations of the two parts when the mate was made, from which the turns are counted. Hinge
   * mates with a range: the orientations from which the turn is counted.
   */
  ref?: { a: Quat; b: Quat; /** screw and rack: where part b stood along its line at the start (mm) */ t?: number };
  /** Gear mates: how far each part has turned since then, in degrees, counted past a whole turn. Screw and rack mates:
   * how far part a has turned since then, in degrees, and how far part b has slid, in mm. */
  turn?: [number, number];
}

/** What a mate needs from a face, in the coordinates of its part. */
export type MateGeom = { kind: "plane"; p: V3; n: V3 } | { kind: "axis"; p: V3; d: V3; r?: number };

export interface SolveResult {
  /** Mates that are not met, with the reason. */
  errors: Record<string, string>;
  /** Instances whose placement changed. */
  moved: string[];
  passes: number;
}


interface Pose {
  pos: V3;
  quat: Quat;
}

/** A small turn given as a rotation vector (axis times angle in radians). */
function turnQuat(w: V3): Quat {
  const t = Math.hypot(w[0], w[1], w[2]);
  if (t < 1e-14) return [w[0] / 2, w[1] / 2, w[2] / 2, 1];
  const s = Math.sin(t / 2) / t;
  return [w[0] * s, w[1] * s, w[2] * s, Math.cos(t / 2)];
}

/** The range of a flat, angle, hinge or slider mate, low end first, or null when the mate holds one value. */
export function rangeOf(m: Mate): [number, number] | null {
  if (m.min === undefined || m.max === undefined || (m.kind !== "flat" && m.kind !== "angle" && m.kind !== "hinge" && m.kind !== "slider")) return null;
  return m.min <= m.max ? [m.min, m.max] : [m.max, m.min];
}

/** How far `v` lies outside the range from lo to hi: 0 inside. */
const outside = (v: number, lo: number, hi: number): number => (v < lo ? v - lo : v > hi ? v - hi : 0);

/** The slot of a slot mate in world space: the center line of the first end, the way along the slot, its length. */
function slotFrame(m: Mate, ga: AxisGeom, gb: AxisGeom, gc: AxisGeom, pa: Pose, pb: Pose) {
  const world = (pose: Pose, p: V3) => applyMat(matrixOf(pose.pos, pose.quat), p);
  const [gs, ps, gp, pp] = m.slot!.side === "b" ? [gb, pb, ga, pa] : [ga, pa, gb, pb];
  const d = rotate(ps.quat, gs.d);
  const p1 = world(ps, gs.p);
  const span = sub(world(ps, gc.p), p1);
  const across = sub(span, mul(d, dot(span, d)));
  const len = Math.hypot(...across);
  const u = len > 1e-9 ? mul(across, 1 / len) : ([0, 0, 0] as V3);
  // A pin narrower than the slot has play at each end.
  const play = Math.max(0, (gs.r ?? 0) - (gp.r ?? 0));
  return { d, p1, u, len, play, pin: world(pp, gp.p), pinDir: rotate(pp.quat, gp.d) };
}

/**
 * The value that a range of a mate bounds: the gap of a flat mate (mm), the angle of an angle mate (degrees), the turn
 * of a hinge mate since `ref` (degrees), the slide of a slider mate (mm). Null for other mates, and for a hinge with
 * no `ref`.
 */
function valueNow(m: Mate, ga: MateGeom, gb: MateGeom, pa: Pose, pb: Pose, gc?: MateGeom, gd?: MateGeom): number | null {
  const world = (pose: Pose, p: V3) => applyMat(matrixOf(pose.pos, pose.quat), p);
  if (m.kind === "flat" && ga.kind === "plane" && gb.kind === "plane") return dot(sub(world(pa, ga.p), world(pb, gb.p)), rotate(pb.quat, gb.n));
  if (m.kind === "angle" && ga.kind === "plane" && gb.kind === "plane") {
    const c = -dot(rotate(pa.quat, ga.n), rotate(pb.quat, gb.n));
    return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
  }
  if (m.kind === "hinge" && m.ref && gb.kind === "axis") {
    // The turn of part a seen from part b, about the center line of face b in the coordinates of part b.
    const inv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
    const len = Math.hypot(...gb.d);
    return twistOf(mulQuat(inv(pb.quat), pa.quat), mulQuat(inv(m.ref.b), m.ref.a), mul(gb.d, 1 / len));
  }
  if (m.kind === "slider" && ga.kind === "plane" && gb.kind === "plane" && gd?.kind === "plane") {
    const along = cross(rotate(pb.quat, gb.n), rotate(pb.quat, gd.n));
    const len = Math.hypot(...along);
    return len < 1e-9 ? 0 : dot(sub(world(pa, ga.p), world(pb, gb.p)), along) / len;
  }
  return null;
}

/**
 * The value that a mate with a range holds (see valueNow), and the ends of the range; for a slot mate, the place of
 * the pin along the slot (mm from the center of the first end) and the ends of the slot. Null for others.
 */
function rangeValue(m: Mate, ga: MateGeom, gb: MateGeom, pa: Pose, pb: Pose, gc?: MateGeom, gd?: MateGeom): { now: number; lo: number; hi: number } | null {
  if (m.kind === "slot" && m.slot && gc?.kind === "axis" && ga.kind === "axis" && gb.kind === "axis") {
    const f = slotFrame(m, ga, gb, gc, pa, pb);
    return { now: dot(sub(f.pin, f.p1), f.u), lo: -f.play, hi: f.len + f.play };
  }
  const range = rangeOf(m);
  const now = range ? valueNow(m, ga, gb, pa, pb, gc, gd) : null;
  return range && now !== null ? { now, lo: range[0], hi: range[1] } : null;
}

/**
 * The value that a range of the mate bounds, for the parts where they stand (see valueNow): what the panel of a mate
 * shows beside its limits. Null for a mate that takes no range, or one whose faces are gone.
 */
export function mateValue(m: Mate, instances: AsmInstance[], geomOf: (end: MateEnd, kind: Mate["kind"]) => MateGeom | null): number | null {
  const a = instances.find((i) => i.id === m.a.inst);
  const b = instances.find((i) => i.id === m.b.inst);
  const ga = geomOf(m.a, m.kind);
  const gb = geomOf(m.b, m.kind);
  if (!a || !b || !ga || !gb) return null;
  const gd = m.kind === "slider" && m.second ? geomOf({ inst: m.b.inst, face: m.second.b }, m.kind) ?? undefined : undefined;
  return valueNow(m, ga, gb, { pos: a.pos, quat: a.quat }, { pos: b.pos, quat: b.quat }, undefined, gd);
}

/**
 * How far a mate is from being met, as a list of lengths (mm). Direction errors are multiplied by `scale` (the
 * size of the assembly), so that a tilt counts about as much as the gap that the tilt opens at the far end. A mate
 * with a range is met anywhere inside the range; `at` holds it at one value instead (an end that the solver has
 * pulled the part to).
 */
function residual(m: Mate, ga: MateGeom, gb: MateGeom, pa: Pose, pb: Pose, scale: number, gc?: MateGeom, at?: number, gd?: MateGeom): number[] {
  const world = (pose: Pose, p: V3) => applyMat(matrixOf(pose.pos, pose.quat), p);
  const rv = rangeValue(m, ga, gb, pa, pb, gc, gd);
  const off = rv ? (at !== undefined ? rv.now - at : outside(rv.now, rv.lo, rv.hi)) : 0;
  if ((m.kind === "flat" || m.kind === "parallel") && ga.kind === "plane" && gb.kind === "plane") {
    const na = rotate(pa.quat, ga.n);
    const nb = rotate(pb.quat, gb.n);
    const want = m.flip ? nb : mul(nb, -1);
    if (m.kind === "parallel") return mul(sub(na, want), scale);
    const gap = rv ? off : dot(sub(world(pa, ga.p), world(pb, gb.p)), nb) - (m.offset ?? 0);
    return [...mul(sub(na, want), scale), gap];
  }
  if (m.kind === "angle" && ga.kind === "plane" && gb.kind === "plane") {
    // Faces that lie on each other have opposite normals, so the angle between the faces is measured from there.
    const na = rotate(pa.quat, ga.n);
    const nb = rotate(pb.quat, gb.n);
    if (rv) return [((off * Math.PI) / 180) * scale];
    const deg = (((m.angle ?? 0) % 360) + 360) % 360;
    // At 0 and 180 degrees the cosine is flat, so those two are solved as parallel faces.
    if (Math.abs(deg) < 1e-9 || Math.abs(deg - 360) < 1e-9) return mul(add(na, nb), scale);
    if (Math.abs(deg - 180) < 1e-9) return mul(sub(na, nb), scale);
    return [(-dot(na, nb) - Math.cos((deg * Math.PI) / 180)) * scale];
  }
  if (m.kind === "tangent" && ga.kind !== gb.kind) {
    // A round face rests on a flat face: its center line runs along the face, one radius above the face.
    const [gp, pp, gx, px] = ga.kind === "plane" ? [ga, pa, gb as Extract<MateGeom, { kind: "axis" }>, pb] : [gb as Extract<MateGeom, { kind: "plane" }>, pb, ga as Extract<MateGeom, { kind: "axis" }>, pa];
    const n = rotate(pp.quat, gp.n);
    const d = rotate(px.quat, gx.d);
    const height = dot(sub(world(px, gx.p), world(pp, gp.p)), n) - (gx.r ?? 0) - (m.offset ?? 0);
    return [dot(d, n) * scale, height];
  }
  if (m.kind === "axis" && ga.kind === "axis" && gb.kind === "axis") {
    const da = rotate(pa.quat, ga.d);
    const db = rotate(pb.quat, gb.d);
    const off = sub(world(pa, ga.p), world(pb, gb.p));
    const across = sub(off, mul(db, dot(off, db))); // the part of the offset that is not along the axis
    // The two lines are parallel when their cross product vanishes; which way round the part sits is left free.
    // With a center distance the lines stay parallel, the set distance apart; the direction between them is free.
    if (m.offset) return [...mul(cross(da, db), scale), Math.hypot(across[0], across[1], across[2]) - Math.abs(m.offset)];
    return [...mul(cross(da, db), scale), ...across];
  }
  if (m.kind === "hinge" && ga.kind === "axis" && gb.kind === "axis") {
    // One line, and the same place along the line.
    const da = rotate(pa.quat, ga.d);
    const db = rotate(pb.quat, gb.d);
    const apart = sub(world(pa, ga.p), world(pb, gb.p));
    const along = dot(apart, db);
    const across = sub(apart, mul(db, along));
    // With a range, the turn about the line stays inside it.
    return [...mul(cross(da, db), scale), ...across, along - (m.offset ?? 0), ...(rv ? [((off * Math.PI) / 180) * scale] : [])];
  }
  if (m.kind === "slider" && ga.kind === "plane" && gb.kind === "plane" && gc?.kind === "plane" && gd?.kind === "plane") {
    // Two pairs of faces together: the first pair as a flat mate, the second pair in one plane as well.
    const first = residual({ ...m, kind: "flat", min: undefined, max: undefined }, ga, gb, pa, pb, scale);
    const nc = rotate(pa.quat, gc.n);
    const nd = rotate(pb.quat, gd.n);
    const want = m.flip ? nd : mul(nd, -1);
    // With a range, the slide along the line stays inside it.
    return [...first, ...mul(sub(nc, want), scale), dot(sub(world(pa, gc.p), world(pb, gd.p)), nd), ...(rv ? [off] : [])];
  }
  if (m.kind === "slot" && m.slot && gc?.kind === "axis" && ga.kind === "axis" && gb.kind === "axis") {
    // The slot runs from the center line of one round end to that of the other; the pin keeps its center line
    // parallel to those lines, in the plane through them, between the two ends.
    const f = slotFrame(m, ga, gb, gc, pa, pb);
    if (f.len < 1e-9) return [];
    return [...mul(cross(f.pinDir, f.d), scale), dot(sub(f.pin, f.p1), cross(f.d, f.u)), off];
  }
  return [];
}

/**
 * The other round end of a slot, given one end: a face of the same part with the same radius and a parallel center
 * line, whose curve is a part of a circle that opens toward the first (the center of the curved face lies off its
 * center line, away from the other end). A full hole or pin is no end of a slot. Returns the nearest such face.
 */
export function slotEnd<F extends { c: V3; axis?: { p: V3; d: V3; r: number } }>(faces: F[], f: F): F | null {
  const ax = f.axis;
  if (!ax || ax.r <= 0) return null;
  // Where the center of the curved face sits off the center line: 2r/pi for half a circle, 0 for a whole circle.
  const lean = (g: F): V3 => {
    const w = sub(g.c, g.axis!.p);
    return sub(w, mul(g.axis!.d, dot(w, g.axis!.d)));
  };
  const own = lean(f);
  if (Math.hypot(...own) < 0.2 * ax.r) return null;
  let best: F | null = null;
  let bestD = Infinity;
  for (const g of faces) {
    if (g === f || !g.axis || Math.abs(g.axis.r - ax.r) > 1e-6 * Math.max(1, ax.r)) continue;
    if (Math.abs(dot(g.axis.d, ax.d)) < 1 - 1e-9) continue;
    const span = sub(g.axis.p, ax.p);
    const across = sub(span, mul(ax.d, dot(span, ax.d)));
    const dist = Math.hypot(...across);
    if (dist < 1e-6) continue;
    const theirs = lean(g);
    // Each end bulges away from the other.
    if (dot(own, across) > -0.2 * ax.r * dist || dot(theirs, across) < 0.2 * ax.r * dist) continue;
    if (dist < bestD) {
      bestD = dist;
      best = g;
    }
  }
  return best;
}

type AxisGeom = Extract<MateGeom, { kind: "axis" }>;

/** How far a part has turned about the line `d` (world direction) since the orientation `ref`: degrees, -180 to 180. */
function twistOf(q: Quat, ref: Quat, d: V3): number {
  const r = mulQuat(q, [-ref[0], -ref[1], -ref[2], ref[3]]);
  let t = 2 * Math.atan2(r[0] * d[0] + r[1] * d[1] + r[2] * d[2], r[3]);
  if (t > Math.PI) t -= 2 * Math.PI;
  if (t <= -Math.PI) t += 2 * Math.PI;
  return (t * 180) / Math.PI;
}

/** The angle `deg` plus the whole turns that bring it nearest to `to`. */
const nearTurn = (deg: number, to: number): number => deg + 360 * Math.round((to - deg) / 360);

/** Solve A x = b for a small dense symmetric system by elimination with pivoting. Returns null if singular. */
/** The full symmetric matrix of a lower envelope (see solveEnvelope). */
function dense(rows: Float64Array[], first: number[]): number[][] {
  const n = rows.length;
  const A = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  rows.forEach((row, i) => row.forEach((v, k) => {
    A[i][first[i] + k] = v;
    A[first[i] + k][i] = v;
  }));
  return A;
}

function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-300) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = M[r][n];
    for (let k = r + 1; k < n; k++) v -= M[r][k] * x[k];
    x[r] = v / M[r][r];
  }
  return x;
}

/**
 * An order of the parts that keeps mated parts near each other (reverse Cuthill-McKee), so that the system of a
 * chain or a tree of parts is a band about the diagonal. `links` lists the parts each part is mated to.
 */
function bandOrder(links: number[][]): number[] {
  const n = links.length;
  const seen = new Array<boolean>(n).fill(false);
  const out: number[] = [];
  const byDegree = [...Array(n).keys()].sort((a, b) => links[a].length - links[b].length);
  for (const start of byDegree) {
    if (seen[start]) continue;
    seen[start] = true;
    const queue = [start];
    for (let q = 0; q < queue.length; q++) {
      const v = queue[q];
      out.push(v);
      for (const w of [...links[v]].sort((a, b) => links[a].length - links[b].length)) {
        if (seen[w]) continue;
        seen[w] = true;
        queue.push(w);
      }
    }
  }
  return out.reverse();
}

/**
 * Solve A x = b for a symmetric positive definite A held as its lower envelope: row i holds the entries from column
 * first[i] to the diagonal. Cholesky fills in nothing left of the first entry of a row, so the factor takes the same
 * rows, and in the band order of the parts the work grows with the number of parts and the square of the width of
 * the band. Null if a pivot is not positive.
 */
function solveEnvelope(rows: Float64Array[], first: number[], b: number[]): number[] | null {
  const n = b.length;
  const L = rows.map((row) => row.slice());
  for (let i = 0; i < n; i++) {
    const fi = first[i];
    const Li = L[i];
    for (let j = fi; j <= i; j++) {
      const fj = first[j];
      const Lj = L[j];
      let v = Li[j - fi];
      for (let k = Math.max(fi, fj); k < j; k++) v -= Li[k - fi] * Lj[k - fj];
      if (j < i) Li[j - fi] = v / Lj[j - fj];
      else {
        if (!(v > 0)) return null;
        Li[i - fi] = Math.sqrt(v);
      }
    }
  }
  // L y = b, then L^T x = y, both in place.
  const x = b.slice();
  for (let i = 0; i < n; i++) {
    const fi = first[i];
    for (let k = fi; k < i; k++) x[i] -= L[i][k - fi] * x[k];
    x[i] /= L[i][i - fi];
  }
  for (let i = n - 1; i >= 0; i--) {
    const fi = first[i];
    x[i] /= L[i][i - fi];
    for (let k = fi; k < i; k++) x[k] -= L[i][k - fi] * x[i];
  }
  return x;
}

/** A group with more free parts than this is placed part by part before the solve of the group as a whole. */
const CHAIN = 40;

/**
 * Move the free instances so that the mates are met. `geomOf` gives the face of a mate end in the coordinates of
 * its part, or null if the face no longer exists. Fixed instances stay; if a group of mated parts has no fixed
 * instance, the `b` side of its first mate stays, so that the part picked first is the one that moves.
 * `driver` is the part that was just moved by hand: in a gear mate, that part leads and the other part follows.
 * The instances are changed in place, and so are the turns that gear mates keep.
 */
export function solveMates(instances: AsmInstance[], mates: Mate[], geomOf: (end: MateEnd, kind: Mate["kind"]) => MateGeom | null, scale = 50, driver?: string): SolveResult {
  const errors: Record<string, string> = {};
  const byId = new Map(instances.map((i) => [i.id, i]));
  const live: { m: Mate; ga: MateGeom; gb: MateGeom; gc?: MateGeom; gd?: MateGeom; at?: number }[] = [];
  const gears: { m: Mate; ga: AxisGeom; gb: AxisGeom }[] = [];
  const links: { m: Mate; ga: AxisGeom; gb: MateGeom }[] = [];
  for (const m of mates) {
    if (!byId.has(m.a.inst) || !byId.has(m.b.inst)) {
      errors[m.id] = "A part of this mate is no longer in the assembly";
      continue;
    }
    const ga = geomOf(m.a, m.kind);
    const gb = geomOf(m.b, m.kind);
    if (!ga || !gb) {
      errors[m.id] = "A face of this mate no longer exists. Delete the mate and make the mate again";
      continue;
    }
    const round = m.kind === "axis" || m.kind === "gear" || m.kind === "slot" || m.kind === "hinge" || m.kind === "screw";
    const fits = m.kind === "rack" ? ga.kind === "axis" && gb.kind === "plane" : round ? ga.kind === "axis" && gb.kind === "axis" : m.kind === "tangent" ? ga.kind !== gb.kind : ga.kind === "plane" && gb.kind === "plane";
    if (!fits) {
      errors[m.id] =
        m.kind === "gear" || m.kind === "screw" || m.kind === "hinge"
          ? `The faces of a ${m.kind} mate must be round faces`
          : m.kind === "rack"
          ? "A rack mate needs a round face on the pinion and a flat face on the rack"
          : "The faces of this mate are no longer the right kind (flat or round) for the mate";
      continue;
    }
    let gc: MateGeom | undefined;
    let gd: MateGeom | undefined;
    if (m.kind === "slider") {
      const c = m.second && geomOf({ inst: m.a.inst, face: m.second.a }, m.kind);
      const d = m.second && geomOf({ inst: m.b.inst, face: m.second.b }, m.kind);
      if (!c || !d || c.kind !== "plane" || d.kind !== "plane") {
        errors[m.id] = "The second pair of faces of this slider no longer exists. Delete the mate and make the mate again";
        continue;
      }
      gc = c;
      gd = d;
    }
    if (m.kind === "slot") {
      const other = m.slot && geomOf({ inst: m.slot.side === "a" ? m.a.inst : m.b.inst, face: m.slot.face }, m.kind);
      if (!other || other.kind !== "axis") {
        errors[m.id] = "The other end of the slot no longer exists. Delete the mate and make the mate again";
        continue;
      }
      gc = other;
    }
    if (m.kind === "gear") gears.push({ m, ga: ga as AxisGeom, gb: gb as AxisGeom });
    else if (m.kind === "screw" || m.kind === "rack") links.push({ m, ga: ga as AxisGeom, gb });
    else live.push({ m, ga, gb, gc, gd });
  }
  if (!live.length && !gears.length && !links.length) return { errors, moved: [], passes: 0 };

  // Which instances may move. Groups of mated parts with nothing fixed keep the b side of their first mate still.
  const group = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (group.get(r) !== undefined && group.get(r) !== r) r = group.get(r)!;
    return r;
  };
  for (const { m } of live) {
    for (const id of [m.a.inst, m.b.inst]) if (!group.has(id)) group.set(id, id);
    group.set(find(m.a.inst), find(m.b.inst));
  }
  const hasFixed = new Set<string>();
  for (const id of group.keys()) if (byId.get(id)!.fixed) hasFixed.add(find(id));
  const still = new Set<string>(instances.filter((i) => i.fixed).map((i) => i.id));
  for (const { m } of live) {
    const g = find(m.a.inst);
    if (hasFixed.has(g)) continue;
    hasFixed.add(g);
    still.add(m.b.inst);
  }
  const free = [...group.keys()].filter((id) => !still.has(id));
  const ids = new Set([...group.keys(), ...gears.flatMap(({ m }) => [m.a.inst, m.b.inst]), ...links.flatMap(({ m }) => [m.a.inst, m.b.inst])]);
  const pose = new Map<string, Pose>([...ids].map((id) => [id, { pos: [...byId.get(id)!.pos] as V3, quat: [...byId.get(id)!.quat] as Quat }]));
  const start = new Map([...pose].map(([id, p]) => [id, { pos: [...p.pos] as V3, quat: [...p.quat] as Quat }]));

  // Mates left out of the solve because they conflict with the others (see below).
  const left = new Set<(typeof live)[number]>();
  const residualOf = (e: (typeof live)[number]): number[] => (left.has(e) ? [] : residual(e.m, e.ga, e.gb, pose.get(e.m.a.inst)!, pose.get(e.m.b.inst)!, scale, e.gc, e.at, e.gd));
  const residuals = (mates: typeof live): number[] => mates.flatMap(residualOf);
  const valueOf = (e: (typeof live)[number]) => rangeValue(e.m, e.ga, e.gb, pose.get(e.m.a.inst)!, pose.get(e.m.b.inst)!, e.gc, e.gd);
  const norm2 = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  const step = (id: string, d: number[], from: Pose): Pose => ({
    pos: add(from.pos, [d[0], d[1], d[2]]),
    quat: normQuat(mulQuat(turnQuat([d[3] / scale, d[4] / scale, d[5] / scale]), from.quat)),
  });
  // A flat mate that is more than a quarter turn off is first turned the short way to the right side. From
  // exactly the wrong way round, small steps cannot tell which way to turn.
  const world0 = (pz: Pose, p: V3) => applyMat(matrixOf(pz.pos, pz.quat), p);
  const turnFlat = ({ m, ga, gb }: (typeof live)[number], mover?: string) => {
    if ((m.kind !== "flat" && m.kind !== "parallel" && m.kind !== "slider") || ga.kind !== "plane" || gb.kind !== "plane") return;
    const moveA = mover === undefined ? !still.has(m.a.inst) : m.a.inst === mover;
    if (mover === undefined ? !moveA && still.has(m.b.inst) : m.a.inst !== mover && m.b.inst !== mover) return;
    const [gm, gs, pm, ps] = moveA ? [ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!] : [gb, ga, pose.get(m.b.inst)!, pose.get(m.a.inst)!];
    const nm = rotate(pm.quat, gm.n);
    const ns = rotate(ps.quat, gs.n);
    const want = m.flip ? ns : mul(ns, -1);
    const c = dot(nm, want);
    if (c > 0) return;
    let axis = cross(nm, want);
    if (Math.hypot(...axis) < 1e-6) axis = cross(nm, Math.abs(nm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    const len = Math.hypot(...axis);
    const q = turnQuat(mul(axis, Math.acos(Math.max(-1, Math.min(1, c))) / len));
    const pivot = world0(pm, gm.p);
    pm.pos = add(pivot, rotate(q, sub(pm.pos, pivot)));
    pm.quat = normQuat(mulQuat(q, pm.quat));
  };
  for (const e of live) turnFlat(e);

  // An angle mate that starts from faces lying flat on each other (or back to back) gives small steps no
  // direction either: the mover is first turned to the wanted angle about a line in the face.
  const turnAngle = ({ m, ga, gb }: (typeof live)[number], mover?: string) => {
    if (m.kind !== "angle" || ga.kind !== "plane" || gb.kind !== "plane") return;
    const moveA = mover === undefined ? !still.has(m.a.inst) : m.a.inst === mover;
    if (mover === undefined ? !moveA && still.has(m.b.inst) : m.a.inst !== mover && m.b.inst !== mover) return;
    const [gm, gs, pm, ps] = moveA ? [ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!] : [gb, ga, pose.get(m.b.inst)!, pose.get(m.a.inst)!];
    const nm = rotate(pm.quat, gm.n);
    const ns = rotate(ps.quat, gs.n);
    const now = Math.acos(Math.max(-1, Math.min(1, -dot(nm, ns))));
    const want = ((((m.angle ?? 0) % 360) + 360) % 360) * (Math.PI / 180);
    const range = rangeOf(m);
    const deg = (now * 180) / Math.PI;
    // With a range, the nearest angle in the range.
    const target = range ? ((deg - outside(deg, range[0], range[1])) * Math.PI) / 180 : want > Math.PI ? 2 * Math.PI - want : want;
    if (Math.sin(now) > 0.05 || Math.abs(now - target) < 1e-9) return; // already tilted: the small steps find the way
    const axis = cross(nm, Math.abs(nm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    const q = turnQuat(mul(axis, (target - now) / Math.hypot(...axis)));
    const pivot = world0(pm, gm.p);
    pm.pos = add(pivot, rotate(q, sub(pm.pos, pivot)));
    pm.quat = normQuat(mulQuat(q, pm.quat));
  };
  for (const e of live) turnAngle(e);

  // Two center lines that are to stand a distance apart, but start as one line, give small steps no direction:
  // the mover is first shifted sideways by the distance.
  for (const { m, ga, gb } of live) {
    if (m.kind !== "axis" || !m.offset || ga.kind !== "axis" || gb.kind !== "axis") continue;
    const moveA = !still.has(m.a.inst);
    if (!moveA && still.has(m.b.inst)) continue;
    const [gm, gs, pm, ps] = moveA ? [ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!] : [gb, ga, pose.get(m.b.inst)!, pose.get(m.a.inst)!];
    const ds = rotate(ps.quat, gs.d);
    const off = sub(world0(pm, gm.p), world0(ps, gs.p));
    const across = sub(off, mul(ds, dot(off, ds)));
    if (Math.hypot(...across) > 1e-6 * scale) continue;
    const side = cross(ds, Math.abs(ds[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    pm.pos = add(pm.pos, mul(side, Math.abs(m.offset) / Math.hypot(...side)));
  }

  // Parts mated to each other form groups that share no mate, and each group is solved alone: one system for all
  // the parts would grow with the cube of their number.
  const matesOf = new Map<string, typeof live>();
  for (const e of live) {
    const g = find(e.m.a.inst);
    const list = matesOf.get(g);
    if (list) list.push(e);
    else matesOf.set(g, [e]);
  }
  const relax = (free: string[]): number => {
    const byGroup = new Map<string, string[]>();
    for (const id of free) {
      const g = find(id);
      const list = byGroup.get(g);
      if (list) list.push(id);
      else byGroup.set(g, [id]);
    }
    let passes = 0;
    for (const [g, ids] of byGroup) passes = Math.max(passes, relaxGroup(ids, matesOf.get(g) ?? []));
    return passes;
  };

  /** Damped least squares over the instances in `free`, for the mates of their group; returns the number of passes. */
  const relaxGroup = (unordered: string[], mates: typeof live): number => {
    // The parts in band order: the unknowns of mated parts sit near each other in the system.
    const at = new Map(unordered.map((id, k) => [id, k]));
    const links: number[][] = unordered.map(() => []);
    for (const e of mates) {
      const a = at.get(e.m.a.inst);
      const b = at.get(e.m.b.inst);
      if (a === undefined || b === undefined || a === b || links[a].includes(b)) continue;
      links[a].push(b);
      links[b].push(a);
    }
    const order = bandOrder(links);
    const free = order.map((k) => unordered[k]);
    const posOf = new Array<number>(order.length);
    order.forEach((k, p) => (posOf[k] = p));
    // A long chain of parts, all started far from their places, converges in a number of passes that grows with its
    // length: each pass fixes the parts only a little, because their errors add up along the chain. Placing the
    // parts one at a time, from the parts held still outward, each against the parts already placed, gives the
    // passes below a start that is close.
    if (free.length > CHAIN) {
      const placed = new Set<string>();
      for (const e of mates) for (const id of [e.m.a.inst, e.m.b.inst]) if (!at.has(id)) placed.add(id);
      const todo = new Set(free);
      const touching = new Map<string, typeof live>(free.map((id) => [id, []]));
      for (const e of mates) {
        touching.get(e.m.a.inst)?.push(e);
        if (e.m.b.inst !== e.m.a.inst) touching.get(e.m.b.inst)?.push(e);
      }
      const queue = free.filter((id) => touching.get(id)!.some((e) => placed.has(e.m.a.inst) || placed.has(e.m.b.inst)));
      queue.forEach((id) => todo.delete(id));
      for (let q = 0; q < queue.length || todo.size; q++) {
        // A part that no placed part reaches (the group had no part held still) starts a new chain.
        const id = q < queue.length ? queue[q] : [...todo][0];
        if (q >= queue.length) {
          todo.delete(id);
          queue.push(id);
        }
        const against = touching.get(id)!.filter((e) => {
          const other = e.m.a.inst === id ? e.m.b.inst : e.m.a.inst;
          return other !== id && placed.has(other);
        });
        if (against.length) {
          for (const e of against) {
            turnFlat(e, id);
            turnAngle(e, id);
          }
          relaxGroup([id], against);
        }
        placed.add(id);
        for (const e of touching.get(id)!) {
          const other = e.m.a.inst === id ? e.m.b.inst : e.m.a.inst;
          if (todo.delete(other)) queue.push(other);
        }
      }
    }
    const all = () => residuals(mates);
    // Unknowns: for each free instance a shift (mm) and a turn about its own origin, the turn scaled to a length.
    const nu = free.length * 6;
    // The envelope of the system: the first unknown that each unknown shares a mate with.
    const first: number[] = [];
    free.forEach((_, p) => {
      const lo = Math.min(p, ...links[order[p]].map((k) => posOf[k]));
      for (let c = 0; c < 6; c++) first.push(lo * 6);
    });
    let r = all();
    let cost = norm2(r);
    let lambda = 1e-6;
    let passes = 0;
    const tol = 1e-20 * scale * scale;
    // A step of one part changes only the residuals of the mates of that part: the rows of each mate, and the mates
    // of each part, so that the Jacobian takes one pass over the mates and not one for each unknown.
    const mine = new Map<string, number[]>(free.map((id) => [id, []]));
    mates.forEach((e, j) => {
      mine.get(e.m.a.inst)?.push(j);
      if (e.m.b.inst !== e.m.a.inst) mine.get(e.m.b.inst)?.push(j);
    });
    for (; passes < 120 && free.length && cost > tol; passes++) {
      const firstRow: number[] = [];
      let rows = 0;
      for (const e of mates) {
        firstRow.push(rows);
        rows += residualOf(e).length;
      }
      // Jacobian by small steps in each unknown, kept as the nonzero entries of each row: a row has at most the 12
      // unknowns of the two parts of its mate.
      const h = 1e-5 * scale;
      const Jcol: number[][] = r.map(() => []);
      const Jval: number[][] = r.map(() => []);
      free.forEach((id, k) => {
        const base = pose.get(id)!;
        const js = mine.get(id)!;
        for (let c = 0; c < 6; c++) {
          const d = [0, 0, 0, 0, 0, 0];
          d[c] = h;
          pose.set(id, step(id, d, base));
          const rp = js.map((j) => residualOf(mates[j]));
          d[c] = -h;
          pose.set(id, step(id, d, base));
          const rm = js.map((j) => residualOf(mates[j]));
          js.forEach((j, q) => {
            for (let i = 0; i < rp[q].length; i++) {
              const v = (rp[q][i] - rm[q][i]) / (2 * h);
              if (v === 0) continue;
              Jcol[firstRow[j] + i].push(k * 6 + c);
              Jval[firstRow[j] + i].push(v);
            }
          });
        }
        pose.set(id, base);
      });
      // J^T J over its lower envelope, and J^T r.
      const JtJ = first.map((f, a) => new Float64Array(a - f + 1));
      const Jtr = new Array<number>(nu).fill(0);
      for (let i = 0; i < r.length; i++) {
        const cols = Jcol[i];
        const vals = Jval[i];
        for (let p = 0; p < cols.length; p++) {
          const a = cols[p];
          Jtr[a] += vals[p] * r[i];
          const row = JtJ[a];
          for (let q = 0; q < cols.length; q++) if (cols[q] <= a) row[cols[q] - first[a]] += vals[p] * vals[q];
        }
      }
      let better = false;
      for (let tries = 0; tries < 12 && !better; tries++) {
        const A = JtJ.map((row, a) => {
          const out = row.slice();
          out[a - first[a]] += lambda * (1 + out[a - first[a]]);
          return out;
        });
        const d = solveEnvelope(A, first, Jtr.map((v) => -v)) ?? solveLinear(dense(A, first), Jtr.map((v) => -v));
        if (!d) {
          lambda *= 10;
          continue;
        }
        const saved = free.map((id) => pose.get(id)!);
        free.forEach((id, k) => pose.set(id, step(id, d.slice(k * 6, k * 6 + 6), saved[k])));
        const rn = all();
        const cn = norm2(rn);
        if (cn < cost) {
          r = rn;
          cost = cn;
          lambda = Math.max(lambda / 10, 1e-14);
          better = true;
        } else {
          free.forEach((id, k) => pose.set(id, saved[k]));
          lambda *= 10;
        }
      }
      if (!better) break;
    }
    return passes;
  };
  // A mate with a range is met anywhere inside, so the solver stops as soon as a part comes inside, a hair short of
  // the end. A part that started outside its range and ends at an end is held at that end and solved again.
  const outsideAtStart = new Set(live.filter((e) => {
    const v = valueOf(e);
    return v && (v.now < v.lo || v.now > v.hi);
  }));
  let passes = relax(free);
  let pinned = false;
  for (const e of outsideAtStart) {
    const v = valueOf(e)!;
    const tol = 1e-3 * Math.max(1, Math.abs(v.hi - v.lo));
    const end = Math.abs(v.now - v.lo) < tol ? v.lo : Math.abs(v.now - v.hi) < tol ? v.hi : undefined;
    if (end !== undefined && end !== v.now) {
      e.at = end;
      pinned = true;
    }
  }
  if (pinned) passes += relax(free);

  // Mates in conflict pull the parts to a compromise that meets none of the mates, and the assembly would keep that
  // compromise. The newest mate not met is left out until the rest can be met. The parts then meet the others; the
  // mates left out are the ones reported. A mate between two parts held still is reported and changes nothing.
  const close = 1e-6 * scale;
  const unmet = ({ m, ga, gb, gc, gd }: (typeof live)[number]) => residual(m, ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!, scale, gc, undefined, gd).some((v) => Math.abs(v) > close);
  for (let tries = 0; tries < 8; tries++) {
    const failing = live.filter((e) => !left.has(e) && !(still.has(e.m.a.inst) && still.has(e.m.b.inst)) && unmet(e));
    if (!failing.length) break;
    left.add(failing[failing.length - 1]);
    passes += relax(free);
  }

  // Gear mates: the turn of one part about its center line sets the turn of the other. The part moved by hand
  // leads; in a train of gears that nothing has moved, a fixed part leads, or else the first part of the first mate.
  const turned = new Set<string>();
  if (gears.length) {
    for (const { m } of gears) {
      // A gear mate counts the turns from the orientations of the parts when the mate was made.
      if (!m.ref) {
        m.ref = { a: [...pose.get(m.a.inst)!.quat] as Quat, b: [...pose.get(m.b.inst)!.quat] as Quat };
        m.turn = [0, 0];
      }
      m.turn ??= [0, 0];
    }
    const settled = new Set<string>();
    if (driver && ids.has(driver) && gears.some(({ m }) => m.a.inst === driver || m.b.inst === driver)) settled.add(driver);
    const todo = [...gears];
    while (todo.length) {
      let k = todo.findIndex(({ m }) => settled.has(m.a.inst) || settled.has(m.b.inst));
      if (k < 0) {
        const held = todo.findIndex(({ m }) => byId.get(m.a.inst)!.fixed || byId.get(m.b.inst)!.fixed);
        k = Math.max(held, 0);
        const { m } = todo[k];
        settled.add(byId.get(m.b.inst)!.fixed && !byId.get(m.a.inst)!.fixed ? m.b.inst : m.a.inst);
      }
      const { m, ga, gb } = todo.splice(k, 1)[0];
      const fromA = settled.has(m.a.inst);
      const [lead, follow, gl, gf, il, iF] = fromA ? [m.a.inst, m.b.inst, ga, gb, 0, 1] : [m.b.inst, m.a.inst, gb, ga, 1, 0];
      const pl = pose.get(lead)!;
      const pf = pose.get(follow)!;
      const dl = rotate(pl.quat, gl.d);
      const df = rotate(pf.quat, gf.d);
      const refs = [m.ref!.a, m.ref!.b];
      const tl = nearTurn(twistOf(pl.quat, refs[il], dl), m.turn![il]);
      const tf = nearTurn(twistOf(pf.quat, refs[iF], df), m.turn![iF]);
      // Two gears in mesh turn opposite ways about center lines that point the same way.
      const c = dot(dl, df);
      const same = Math.abs(c) < 1e-6 ? 1 : Math.sign(c);
      const ratio = m.ratio && m.ratio > 0 ? m.ratio : 1;
      const k2 = (m.flip ? 1 : -1) * same * ratio; // degrees that b turns about its line for each degree of a
      const want = fromA ? k2 * tl : tl / k2;
      const off = ((((want - tf) % 360) + 540) % 360) - 180;
      m.turn![il] = tl;
      if (settled.has(follow) || byId.get(follow)!.fixed) {
        if (Math.abs(off) > 1e-6) errors[m.id] = settled.has(follow) ? "This gear mate cannot be met together with the other gear mates" : "The part that this gear mate turns is fixed in place";
        m.turn![iF] = Math.abs(off) > 1e-6 ? tf : want;
        settled.add(follow);
        continue;
      }
      if (Math.abs(off) > 1e-9) {
        // The follower turns about its own center line, which stays where it is.
        const p = applyMat(matrixOf(pf.pos, pf.quat), gf.p);
        const q = turnQuat(mul(df, (off * Math.PI) / 180));
        pose.set(follow, { pos: add(p, rotate(q, sub(pf.pos, p))), quat: normQuat(mulQuat(q, pf.quat)) });
        turned.add(follow);
      }
      m.turn![iF] = want;
      settled.add(follow);
    }
  }

  // Screw and rack mates: the turn of part a and the slide of part b are tied by the pitch. The part moved by hand
  // leads; otherwise part a does, unless only part b can move.
  for (const { m, ga, gb } of links) {
    const pa = pose.get(m.a.inst)!;
    const pb = pose.get(m.b.inst)!;
    const da = rotate(pa.quat, ga.d);
    const wa = applyMat(matrixOf(pa.pos, pa.quat), ga.p);
    const wb = applyMat(matrixOf(pb.pos, pb.quat), gb.p);
    let u: V3 = da;
    if (gb.kind === "plane") {
      // The rack slides the way that the rim of the pinion moves where the two meet.
      const nb = rotate(pb.quat, gb.n);
      const side = dot(sub(wa, wb), nb) >= 0 ? 1 : -1;
      const c = cross(nb, da);
      const len = Math.hypot(...c);
      if (len < 1e-9) {
        errors[m.id] = "The flat face of a rack mate must be parallel to the center line of the pinion";
        continue;
      }
      u = mul(c, side / len);
    }
    const rel = (q: Quat, r: Quat) => mulQuat(q, [-r[0], -r[1], -r[2], r[3]]);
    const relNow = rel(pa.quat, pb.quat);
    if (!m.ref) m.ref = { a: [...pa.quat] as Quat, b: [...pb.quat] as Quat };
    m.ref.t ??= dot(sub(wb, wa), u);
    m.turn ??= [0, 0];
    const relRef = rel(m.ref.a, m.ref.b);
    const k = ((m.flip ? -1 : 1) * (m.pitch ?? 2 * Math.PI * (ga.r ?? 0))) / 360; // mm of slide for each degree of turn
    const slide = dot(sub(wb, wa), u) - m.ref.t;
    const turnNow = nearTurn(twistOf(relNow, relRef, da), m.turn[0]);
    const fixedA = byId.get(m.a.inst)!.fixed;
    const fixedB = byId.get(m.b.inst)!.fixed;
    const leadB = driver === m.b.inst || (driver !== m.a.inst && fixedB && !fixedA);
    if (Math.abs(k) < 1e-12) {
      errors[m.id] = "The pitch of this mate must not be zero";
      continue;
    }
    if (!leadB) {
      const want = k * turnNow;
      const off = want - slide;
      m.turn = [turnNow, want];
      if (Math.abs(off) > 1e-9) {
        if (fixedB) {
          errors[m.id] = "The part that this mate slides is fixed in place";
          m.turn[1] = slide;
        } else {
          pose.set(m.b.inst, { pos: add(pb.pos, mul(u, off)), quat: pb.quat });
          turned.add(m.b.inst);
        }
      }
    } else {
      const want = slide / k;
      const off = want - turnNow;
      m.turn = [want, slide];
      if (Math.abs(off) > 1e-9) {
        if (fixedA) {
          errors[m.id] = "The part that this mate turns is fixed in place";
          m.turn[0] = turnNow;
        } else {
          const q = turnQuat(mul(da, (off * Math.PI) / 180));
          pose.set(m.a.inst, { pos: add(wa, rotate(q, sub(pa.pos, wa))), quat: normQuat(mulQuat(q, pa.quat)) });
          turned.add(m.a.inst);
        }
      }
    }
  }

  // Parts mated to a gear that turned (or to a screw or a rack that slid) go round with it: the coupled parts hold
  // still while the rest settles again.
  if (turned.size) {
    const held = new Set([...still, ...gears.flatMap(({ m }) => [m.a.inst, m.b.inst]), ...links.flatMap(({ m }) => [m.a.inst, m.b.inst])]);
    passes += relax([...group.keys()].filter((id) => !held.has(id)));
  }

  // Report the mates that are still off (with the ranges in full), and write the new placements.
  for (const e of live) {
    const { m } = e;
    if (unmet(e)) errors[m.id] = still.has(m.a.inst) && still.has(m.b.inst) ? "Both parts of this mate are fixed in place" : "This mate cannot be met together with the other mates";
  }
  const moved: string[] = [];
  for (const id of ids) {
    if (byId.get(id)!.fixed) continue;
    const p = pose.get(id)!;
    const s = start.get(id)!;
    if (p.pos.some((v, k) => Math.abs(v - s.pos[k]) > 1e-9) || p.quat.some((v, k) => Math.abs(v - s.quat[k]) > 1e-12)) {
      const inst = byId.get(id)!;
      inst.pos = p.pos.map((v) => +v.toFixed(9)) as V3;
      inst.quat = p.quat;
      moved.push(id);
    }
  }
  return { errors, moved, passes };
}

/** Find the face a mate remembers among the faces of the part as built now. */
export function findMateFace<F extends { name?: string; type: string; c: V3; n: V3 }>(faces: F[], want: MateFace): F | null {
  if (want.name) {
    const named = faces.find((f) => f.name === want.name);
    if (named) return named;
  }
  let best: F | null = null;
  let bestD = Infinity;
  for (const f of faces) {
    if (f.type !== want.type) continue;
    if (f.type === "PLANE" && dot(f.n, want.n) < 0.999) continue;
    const d = Math.hypot(f.c[0] - want.c[0], f.c[1] - want.c[1], f.c[2] - want.c[2]);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  // A face with a name that has gone is gone; a face without a name (imported solid) is found by position.
  return want.name ? null : best;
}

// ---------- measuring between placed faces ----------

export interface FaceMeasure {
  /** What the two faces are to each other, in plain words. */
  relation: string;
  /** The distance that goes with the relation, in mm; absent when the faces cross. */
  distance?: number;
  /** The angle between the faces or lines, in degrees (0 to 90). */
  angle: number;
}

/**
 * Distance and angle between two faces in their places: two flat faces, two center lines of round faces, or one
 * of each. `a` and `b` are the faces in part coordinates and `pa`, `pb` the placements of their parts.
 */
export function measureFaces(ga: MateGeom, gb: MateGeom, pa: { pos: V3; quat: Quat }, pb: { pos: V3; quat: Quat }): FaceMeasure {
  const world = (pz: { pos: V3; quat: Quat }, p: V3) => applyMat(matrixOf(pz.pos, pz.quat), p);
  const deg = (c: number) => (Math.acos(Math.max(-1, Math.min(1, Math.abs(c)))) * 180) / Math.PI;
  const tiny = 1e-9;
  if (ga.kind === "plane" && gb.kind === "plane") {
    const na = rotate(pa.quat, ga.n);
    const nb = rotate(pb.quat, gb.n);
    const angle = deg(dot(na, nb));
    if (Math.hypot(...cross(na, nb)) < 1e-7) return { relation: "Parallel faces", distance: Math.abs(dot(sub(world(pa, ga.p), world(pb, gb.p)), nb)), angle: 0 };
    return { relation: "Faces at an angle", angle };
  }
  if (ga.kind === "axis" && gb.kind === "axis") {
    const da = rotate(pa.quat, ga.d);
    const db = rotate(pb.quat, gb.d);
    const off = sub(world(pa, ga.p), world(pb, gb.p));
    const c = cross(da, db);
    const len = Math.hypot(...c);
    if (len < 1e-7) {
      const across = sub(off, mul(db, dot(off, db)));
      const d = Math.hypot(...across);
      return { relation: d < 1e-7 ? "Center lines on one line" : "Parallel center lines", distance: d < tiny ? 0 : d, angle: 0 };
    }
    return { relation: "Center lines at an angle, closest approach", distance: Math.abs(dot(off, c)) / len, angle: deg(dot(da, db)) };
  }
  const [gp, pp, gx, px] = ga.kind === "plane" ? [ga, pa, gb as Extract<MateGeom, { kind: "axis" }>, pb] : [gb as Extract<MateGeom, { kind: "plane" }>, pb, ga as Extract<MateGeom, { kind: "axis" }>, pa];
  const n = rotate(pp.quat, gp.n);
  const d = rotate(px.quat, gx.d);
  const tilt = 90 - deg(dot(d, n)); // 0 when the line runs along the face
  if (Math.abs(dot(d, n)) < 1e-7) return { relation: "Center line along the face", distance: Math.abs(dot(sub(world(px, gx.p), world(pp, gp.p)), n)), angle: 0 };
  return { relation: Math.abs(Math.abs(dot(d, n)) - 1) < 1e-7 ? "Center line square to the face" : "Center line crosses the face", angle: tilt };
}
