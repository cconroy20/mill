// The exploded view of an assembly drawing: each part, or each copy of a sub-assembly that stands on one line of the
// parts list, moved out of its place along the way it goes together, as its mates tell, with a trail back to its place.
// Pure module: no DOM, no kernel.
import { placedBox, rotate } from "./assembly.ts";
import type { AsmInstance, Box } from "./assembly.ts";
import type { Mate, MateEnd, MateGeom } from "./mates.ts";
import type { ExplodeItem, ExplodeSettings, V3 } from "./model.ts";

/** What moves as one in the exploded view: a placement, or a copy of a sub-assembly on one line of the parts list. */
export interface ExplodeUnit {
  members: AsmInstance[];
  /** The line of the parts list (the key of the settings set by hand). */
  item: string;
}

export interface Exploded {
  /** How far each placement moves, by placement id; a placement that stays has no entry. */
  off: Map<string, V3>;
  /** For each unit that moves away from the part it is mated to: from its far end at its place to its near end moved. */
  trails: [V3, V3][];
}

/** The gap between a part and the part it moves away from, as a share of the size of the whole assembly. */
const GAP = 0.12;

const AXIS_DIRS: Record<NonNullable<ExplodeItem["dir"]>, V3> = {
  "+x": [1, 0, 0],
  "-x": [-1, 0, 0],
  "+y": [0, 1, 0],
  "-y": [0, -1, 0],
  "+z": [0, 0, 1],
  "-z": [0, 0, -1],
  none: [0, 0, 0],
};

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: V3): V3 => {
  const n = Math.hypot(a[0], a[1], a[2]);
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0];
};

/**
 * The exploded view. The parts held fixed stay (else the largest part). Each other unit moves away from the unit it is
 * mated to nearest the fixed parts: along the center line of a round face (an axis, hinge, slot or screw mate), else
 * along the normal of a flat face, out of the part it is mated to; a unit with no mate moves out from the middle of the
 * assembly (see fromMiddle). It goes as far as its own length that way and a gap, times `spread`, past where the
 * unit it is mated to went. A direction or a distance set by hand in `st.items` takes the place of the one found.
 */
export function explode(units: ExplodeUnit[], boxOf: (inst: AsmInstance) => Box | null, mates: Mate[], geomOf: (end: MateEnd, kind: Mate["kind"]) => MateGeom | null, st: ExplodeSettings = {}): Exploded {
  const out: Exploded = { off: new Map(), trails: [] };
  if (units.length < 2) return out;
  const unitOf = new Map<string, number>();
  units.forEach((u, k) => u.members.forEach((i) => unitOf.set(i.id, k)));
  const instOf = new Map(units.flatMap((u) => u.members.map((i) => [i.id, i] as const)));
  // The box of each unit, and of the whole.
  const boxes = units.map((u) => {
    let b: Box | null = null;
    for (const i of u.members) {
      const own = boxOf(i);
      if (!own) continue;
      const p = placedBox(own, i);
      b = b ? { min: b.min.map((v, k) => Math.min(v, p.min[k])) as V3, max: b.max.map((v, k) => Math.max(v, p.max[k])) as V3 } : p;
    }
    return b ?? { min: u.members[0].pos, max: u.members[0].pos };
  });
  const center = (b: Box): V3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const all: Box = { min: [0, 1, 2].map((k) => Math.min(...boxes.map((b) => b.min[k]))) as V3, max: [0, 1, 2].map((k) => Math.max(...boxes.map((b) => b.max[k]))) as V3 };
  const diag = Math.hypot(all.max[0] - all.min[0], all.max[1] - all.min[1], all.max[2] - all.min[2]) || 1;
  const mid = center(all);
  const spread = Number.isFinite(st.spread) && st.spread! > 0 ? st.spread! : 1;

  // The mates between units, both ways.
  const links: { other: number; mate: Mate; mine: "a" | "b" }[][] = units.map(() => []);
  for (const m of mates) {
    const ua = unitOf.get(m.a.inst);
    const ub = unitOf.get(m.b.inst);
    if (ua === undefined || ub === undefined || ua === ub) continue;
    links[ua].push({ other: ub, mate: m, mine: "a" });
    links[ub].push({ other: ua, mate: m, mine: "b" });
  }
  // From the fixed units out along the mates: each unit after the unit it is mated to.
  let ground = units.flatMap((u, k) => (u.members.some((i) => i.fixed) ? [k] : []));
  if (!ground.length) {
    const vol = (b: Box) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
    ground = [boxes.reduce((best, b, k) => (vol(b) > vol(boxes[best]) ? k : best), 0)];
  }
  const parent = new Map<number, number>();
  const order: number[] = [...ground];
  const seen = new Set(ground);
  for (let q = 0; q < order.length; q++) {
    for (const l of links[order[q]]) {
      if (seen.has(l.other)) continue;
      seen.add(l.other);
      parent.set(l.other, order[q]);
      order.push(l.other);
    }
  }
  for (let k = 0; k < units.length; k++) if (!seen.has(k)) order.push(k);

  /** A world direction of the face of a mate end, in the placement of its part. */
  const world = (end: MateEnd, kind: Mate["kind"]): MateGeom | null => {
    const g = geomOf(end, kind);
    const inst = instOf.get(end.inst);
    if (!g || !inst) return null;
    return g.kind === "plane" ? { kind: "plane", p: add(rotate(inst.quat, g.p), inst.pos), n: unit(rotate(inst.quat, g.n)) } : { ...g, p: add(rotate(inst.quat, g.p), inst.pos), d: unit(rotate(inst.quat, g.d)) };
  };
  /** The way unit k moves out of unit p, from the mates between them; null when none tells. */
  const fromMates = (k: number, p: number): V3 | null => {
    const between = links[k].filter((l) => l.other === p);
    const away = sub(center(boxes[k]), center(boxes[p]));
    const flat = between.flatMap((l) => {
      if (l.mate.kind !== "flat" && l.mate.kind !== "slider" && l.mate.kind !== "tangent") return [];
      const g = world(l.mine === "a" ? l.mate.b : l.mate.a, l.mate.kind);
      return g?.kind === "plane" ? [g.n] : [];
    });
    for (const l of between) {
      if (!["axis", "hinge", "slot", "screw"].includes(l.mate.kind)) continue;
      const g = world(l.mine === "a" ? l.mate.b : l.mate.a, l.mate.kind);
      if (g?.kind !== "axis") continue;
      const s = dot(g.d, away);
      const sign = Math.abs(s) > 1e-6 * diag ? Math.sign(s) : flat.length ? Math.sign(dot(g.d, flat[0])) || 1 : 1;
      return [g.d[0] * sign, g.d[1] * sign, g.d[2] * sign];
    }
    // The normal of the face of the part it is mated to points out of that part, toward this one.
    if (flat.length) return flat[0];
    return null;
  };
  /**
   * For a unit with no mate: along its center line where its box shows one (the length of a screw or a pin, the
   * thickness of a plate or a washer: the side of the box whose length stands apart from the other two), else along
   * the axis nearest the way from the middle of the assembly to the unit; out from the middle.
   */
  const fromMiddle = (k: number): V3 => {
    const v = sub(center(boxes[k]), mid);
    const e = [0, 1, 2].map((q) => boxes[k].max[q] - boxes[k].min[q]);
    const pairs: [number, number][] = [[Math.abs(e[0] - e[1]), 2], [Math.abs(e[0] - e[2]), 1], [Math.abs(e[1] - e[2]), 0]];
    pairs.sort((p, q) => p[0] - q[0]);
    const odd = pairs[0][0] < 0.3 * pairs[1][0] ? pairs[0][1] : -1;
    const a = odd >= 0 ? odd : [0, 1, 2].reduce((best, q) => (Math.abs(v[q]) > Math.abs(v[best]) ? q : best), 2);
    const d: V3 = [0, 0, 0];
    d[a] = v[a] < 0 ? -1 : 1;
    return d;
  };

  const offOf = new Map<number, V3>();
  const groundSet = new Set(ground);
  for (const k of order) {
    const p = parent.get(k);
    const base = p === undefined ? ([0, 0, 0] as V3) : (offOf.get(p) ?? [0, 0, 0]);
    if (groundSet.has(k)) {
      offOf.set(k, [0, 0, 0]);
      continue;
    }
    const set = st.items?.[units[k].item];
    const d = set?.dir ? AXIS_DIRS[set.dir] : ((p !== undefined ? fromMates(k, p) : null) ?? fromMiddle(k));
    const b = boxes[k];
    const along = Math.abs(d[0]) * (b.max[0] - b.min[0]) + Math.abs(d[1]) * (b.max[1] - b.min[1]) + Math.abs(d[2]) * (b.max[2] - b.min[2]);
    const dist = set?.dist !== undefined && Number.isFinite(set.dist) ? set.dist : spread * (along + GAP * diag);
    const off = add(base, d, dist);
    offOf.set(k, off);
    if (dist > along + 1e-6 && Math.hypot(d[0], d[1], d[2]) > 0) {
      const c = center(b);
      out.trails.push([add(add(c, base), d, along / 2), add(add(c, off), d, -along / 2)]);
    }
  }
  units.forEach((u, k) => {
    const o = offOf.get(k)!;
    if (Math.hypot(o[0], o[1], o[2]) > 1e-9) for (const i of u.members) out.off.set(i.id, o);
  });
  return out;
}
