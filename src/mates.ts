// Mates: rules that hold placed parts of an assembly together. A flat mate puts two flat faces in one plane
// (touching, or a set distance apart); an axis mate puts two round faces (holes, pins) on one center line.
// The solver moves the parts that are not fixed, as little as possible, until every mate is met.
// Pure module: no DOM, no kernel.
import { matrixOf, applyMat, mulQuat, normQuat, rotate } from "./assembly.ts";
import type { AsmInstance, Quat } from "./assembly.ts";
import type { V3 } from "./model.ts";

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
   */
  kind: "flat" | "parallel" | "angle" | "axis" | "tangent";
  a: MateEnd;
  b: MateEnd;
  /**
   * Flat mates: the gap between the two faces, measured along the outward normal of face b. Tangent mates: the
   * gap between the round face and the flat face. Axis mates: the distance between the two center lines, which
   * then run parallel instead of as one line.
   */
  offset?: number;
  /** Flat and parallel mates: the faces look the same way (flush) instead of facing each other. An axis mate holds either way round. */
  flip?: boolean;
  /** Angle mates: the angle between the two faces, in degrees (0 = the faces lie flat on each other, 90 = square). */
  angle?: number;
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

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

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

/**
 * How far a mate is from being met, as a list of lengths (mm). Direction errors are multiplied by `scale` (the
 * size of the assembly), so that a tilt counts about as much as the gap that the tilt opens at the far end.
 */
function residual(m: Mate, ga: MateGeom, gb: MateGeom, pa: Pose, pb: Pose, scale: number): number[] {
  const world = (pose: Pose, p: V3) => applyMat(matrixOf(pose.pos, pose.quat), p);
  if ((m.kind === "flat" || m.kind === "parallel") && ga.kind === "plane" && gb.kind === "plane") {
    const na = rotate(pa.quat, ga.n);
    const nb = rotate(pb.quat, gb.n);
    const want = m.flip ? nb : mul(nb, -1);
    if (m.kind === "parallel") return mul(sub(na, want), scale);
    const gap = dot(sub(world(pa, ga.p), world(pb, gb.p)), nb) - (m.offset ?? 0);
    return [...mul(sub(na, want), scale), gap];
  }
  if (m.kind === "angle" && ga.kind === "plane" && gb.kind === "plane") {
    // Faces that lie on each other have opposite normals, so the angle between the faces is measured from there.
    const na = rotate(pa.quat, ga.n);
    const nb = rotate(pb.quat, gb.n);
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
  return [];
}

/** Solve A x = b for a small dense symmetric system by elimination with pivoting. Returns null if singular. */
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
 * Move the free instances so that the mates are met. `geomOf` gives the face of a mate end in the coordinates of
 * its part, or null if the face no longer exists. Fixed instances stay; if a group of mated parts has no fixed
 * instance, the `b` side of its first mate stays, so that the part picked first is the one that moves.
 * The instances are changed in place.
 */
export function solveMates(instances: AsmInstance[], mates: Mate[], geomOf: (end: MateEnd, kind: Mate["kind"]) => MateGeom | null, scale = 50): SolveResult {
  const errors: Record<string, string> = {};
  const byId = new Map(instances.map((i) => [i.id, i]));
  const live: { m: Mate; ga: MateGeom; gb: MateGeom }[] = [];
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
    const fits = m.kind === "axis" ? ga.kind === "axis" && gb.kind === "axis" : m.kind === "tangent" ? ga.kind !== gb.kind : ga.kind === "plane" && gb.kind === "plane";
    if (!fits) {
      errors[m.id] = "The faces of this mate are no longer the right kind (flat or round) for the mate";
      continue;
    }
    live.push({ m, ga, gb });
  }
  if (!live.length) return { errors, moved: [], passes: 0 };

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
  const pose = new Map<string, Pose>([...group.keys()].map((id) => [id, { pos: [...byId.get(id)!.pos] as V3, quat: [...byId.get(id)!.quat] as Quat }]));
  const start = new Map([...pose].map(([id, p]) => [id, { pos: [...p.pos] as V3, quat: [...p.quat] as Quat }]));

  const all = (): number[] => live.flatMap(({ m, ga, gb }) => residual(m, ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!, scale));
  const norm2 = (r: number[]) => r.reduce((s, v) => s + v * v, 0);
  // Unknowns: for each free instance a shift (mm) and a turn about its own origin, the turn scaled to a length.
  const nu = free.length * 6;
  const step = (id: string, d: number[], from: Pose): Pose => ({
    pos: add(from.pos, [d[0], d[1], d[2]]),
    quat: normQuat(mulQuat(turnQuat([d[3] / scale, d[4] / scale, d[5] / scale]), from.quat)),
  });
  // A flat mate that is more than a quarter turn off is first turned the short way to the right side. From
  // exactly the wrong way round, small steps cannot tell which way to turn.
  const world0 = (pz: Pose, p: V3) => applyMat(matrixOf(pz.pos, pz.quat), p);
  for (const { m, ga, gb } of live) {
    if ((m.kind !== "flat" && m.kind !== "parallel") || ga.kind !== "plane" || gb.kind !== "plane") continue;
    const moveA = !still.has(m.a.inst);
    if (!moveA && still.has(m.b.inst)) continue;
    const [gm, gs, pm, ps] = moveA ? [ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!] : [gb, ga, pose.get(m.b.inst)!, pose.get(m.a.inst)!];
    const nm = rotate(pm.quat, gm.n);
    const ns = rotate(ps.quat, gs.n);
    const want = m.flip ? ns : mul(ns, -1);
    const c = dot(nm, want);
    if (c > 0) continue;
    let axis = cross(nm, want);
    if (Math.hypot(...axis) < 1e-6) axis = cross(nm, Math.abs(nm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    const len = Math.hypot(...axis);
    const q = turnQuat(mul(axis, Math.acos(Math.max(-1, Math.min(1, c))) / len));
    const pivot = world0(pm, gm.p);
    pm.pos = add(pivot, rotate(q, sub(pm.pos, pivot)));
    pm.quat = normQuat(mulQuat(q, pm.quat));
  }

  // An angle mate that starts from faces lying flat on each other (or back to back) gives small steps no
  // direction either: the mover is first turned to the wanted angle about a line in the face.
  for (const { m, ga, gb } of live) {
    if (m.kind !== "angle" || ga.kind !== "plane" || gb.kind !== "plane") continue;
    const moveA = !still.has(m.a.inst);
    if (!moveA && still.has(m.b.inst)) continue;
    const [gm, gs, pm, ps] = moveA ? [ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!] : [gb, ga, pose.get(m.b.inst)!, pose.get(m.a.inst)!];
    const nm = rotate(pm.quat, gm.n);
    const ns = rotate(ps.quat, gs.n);
    const now = Math.acos(Math.max(-1, Math.min(1, -dot(nm, ns))));
    const want = ((((m.angle ?? 0) % 360) + 360) % 360) * (Math.PI / 180);
    const target = want > Math.PI ? 2 * Math.PI - want : want;
    if (Math.sin(now) > 0.05 || Math.abs(now - target) < 1e-9) continue; // already tilted: the small steps find the way
    const axis = cross(nm, Math.abs(nm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    const q = turnQuat(mul(axis, (target - now) / Math.hypot(...axis)));
    const pivot = world0(pm, gm.p);
    pm.pos = add(pivot, rotate(q, sub(pm.pos, pivot)));
    pm.quat = normQuat(mulQuat(q, pm.quat));
  }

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

  let r = all();
  let cost = norm2(r);
  let lambda = 1e-6;
  let passes = 0;
  const tol = 1e-20 * scale * scale;
  for (; passes < 120 && free.length && cost > tol; passes++) {
    // Jacobian by small steps in each unknown.
    const h = 1e-5 * scale;
    const J: number[][] = r.map(() => new Array<number>(nu).fill(0));
    free.forEach((id, k) => {
      const base = pose.get(id)!;
      for (let c = 0; c < 6; c++) {
        const d = [0, 0, 0, 0, 0, 0];
        d[c] = h;
        pose.set(id, step(id, d, base));
        const rp = all();
        d[c] = -h;
        pose.set(id, step(id, d, base));
        const rm = all();
        for (let i = 0; i < r.length; i++) J[i][k * 6 + c] = (rp[i] - rm[i]) / (2 * h);
      }
      pose.set(id, base);
    });
    const JtJ: number[][] = Array.from({ length: nu }, () => new Array<number>(nu).fill(0));
    const Jtr = new Array<number>(nu).fill(0);
    for (let i = 0; i < r.length; i++) {
      for (let a = 0; a < nu; a++) {
        if (J[i][a] === 0) continue;
        Jtr[a] += J[i][a] * r[i];
        for (let b = 0; b < nu; b++) JtJ[a][b] += J[i][a] * J[i][b];
      }
    }
    let better = false;
    for (let tries = 0; tries < 12 && !better; tries++) {
      const A = JtJ.map((row, a) => row.map((v, b) => (a === b ? v + lambda * (1 + v) : v)));
      const d = solveLinear(A, Jtr.map((v) => -v));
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

  // Report the mates that are still off, and write the new placements.
  const close = 1e-6 * scale;
  for (const { m, ga, gb } of live) {
    const rm = residual(m, ga, gb, pose.get(m.a.inst)!, pose.get(m.b.inst)!, scale);
    if (rm.some((v) => Math.abs(v) > close)) errors[m.id] = still.has(m.a.inst) && still.has(m.b.inst) ? "Both parts of this mate are fixed in place" : "This mate cannot be met together with the other mates";
  }
  const moved: string[] = [];
  for (const id of free) {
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
