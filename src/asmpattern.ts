// Patterns of placements and mirrored placements. A pattern (AsmPattern) names a source placement; its copies are
// placements of the assembly like any other, put in place again from the source each time the mates are solved, so
// the copies follow the source when it moves, is mated or is replaced. Pure module: no DOM, no kernel.
import { addInstance, axisQuat, instanceName, matrixOf, mulQuat, normQuat, rotate } from "./assembly.ts";
import type { AsmInstance, AsmPart, AsmPattern, AssemblyDocument, Quat } from "./assembly.ts";
import { newId } from "./model.ts";
import type { Feature, MirrorFeature, V3 } from "./model.ts";

/** The fields of a pattern that the caller chooses. */
export type PatternSpec = Omit<AsmPattern, "id" | "name" | "source">;

/** The most places in one pattern. */
export const PATTERN_MAX = 500;

const unit = (v: V3): V3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clean = (v: V3): V3 => v.map((x) => +x.toFixed(9) + 0) as V3;

type Mat3 = [V3, V3, V3]; // rows

/** The rotation of a quaternion as a matrix of rows. */
function rotationRows(q: Quat): Mat3 {
  const m = matrixOf([0, 0, 0], q); // columns, in the order three.js uses
  return [
    [m[0], m[4], m[8]],
    [m[1], m[5], m[9]],
    [m[2], m[6], m[10]],
  ];
}
const mulMat = (a: Mat3, b: Mat3): Mat3 => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j])) as Mat3;
const mulVec = (a: Mat3, v: V3): V3 => [dot(a[0], v), dot(a[1], v), dot(a[2], v)];

/** A turn, as a unit quaternion, from a matrix of rows with determinant +1. */
function quatFromRows(r: Mat3): Quat {
  const tr = r[0][0] + r[1][1] + r[2][2];
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(r[2][1] - r[1][2]) / s, (r[0][2] - r[2][0]) / s, (r[1][0] - r[0][1]) / s, s / 4];
  } else if (r[0][0] > r[1][1] && r[0][0] > r[2][2]) {
    const s = Math.sqrt(1 + r[0][0] - r[1][1] - r[2][2]) * 2;
    q = [s / 4, (r[0][1] + r[1][0]) / s, (r[0][2] + r[2][0]) / s, (r[2][1] - r[1][2]) / s];
  } else if (r[1][1] > r[2][2]) {
    const s = Math.sqrt(1 + r[1][1] - r[0][0] - r[2][2]) * 2;
    q = [(r[0][1] + r[1][0]) / s, s / 4, (r[1][2] + r[2][1]) / s, (r[0][2] - r[2][0]) / s];
  } else {
    const s = Math.sqrt(1 + r[2][2] - r[0][0] - r[1][1]) * 2;
    q = [(r[0][2] + r[2][0]) / s, (r[1][2] + r[2][1]) / s, s / 4, (r[1][0] - r[0][1]) / s];
  }
  q = normQuat(q);
  return q[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

/**
 * The placement of the mirror image of a placed part, as a turn and a move (a reflection is not a turn, so a
 * placement cannot hold one). The image of the part about the plane is the image of the placed part; the part that
 * is placed is the part reflected about its own coordinate plane `local` (the opposite hand of the part, made by
 * Mirror about YZ, local axis 0 at 0; or the part itself where it is its own mirror image about that plane). The
 * mirror plane through `o` has the normal `n`.
 */
export function mirrorPlacement(pos: V3, quat: Quat, plane: { o: V3; n: V3 }, local: { axis: 0 | 1 | 2; at: number } = { axis: 0, at: 0 }): { pos: V3; quat: Quat } {
  const n = unit(plane.n);
  const Rm: Mat3 = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) - 2 * n[i] * n[j])) as Mat3;
  const mt: V3 = n.map((x) => 2 * dot(n, plane.o) * x) as V3;
  const Ss: Mat3 = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? (i === local.axis ? -1 : 1) : 0))) as Mat3;
  const st: V3 = [0, 1, 2].map((i) => (i === local.axis ? 2 * local.at : 0)) as V3;
  const Rs = rotationRows(quat);
  const L = mulMat(Rm, mulMat(Rs, Ss));
  const inner = mulVec(Rs, st);
  const t = mulVec(Rm, [inner[0] + pos[0], inner[1] + pos[1], inner[2] + pos[2]]);
  return { pos: clean([t[0] + mt[0], t[1] + mt[1], t[2] + mt[2]]), quat: quatFromRows(L) };
}

/** The places of a pattern, without the source and the places skipped. A place is [k, j]. */
export function slotsOf(p: AsmPattern): [number, number][] {
  const out: [number, number][] = [];
  const count = Math.max(1, Math.round(p.count));
  if (p.kind === "mirror") out.push([1, 0]);
  else if (p.kind === "circle") for (let k = 1; k < count; k++) out.push([k, 0]);
  else {
    const c2 = p.dir2 ? Math.max(1, Math.round(p.count2 ?? 1)) : 1;
    for (let j = 0; j < c2; j++) for (let k = 0; k < count; k++) if (k || j) out.push([k, j]);
  }
  const skip = new Set((p.skip ?? []).map((s) => `${s[0]},${s[1]}`));
  return out.filter((s) => !skip.has(`${s[0]},${s[1]}`));
}

/** True when the pattern can be made: its numbers are in range and its directions are not zero. */
export function patternValid(p: PatternSpec): boolean {
  const count = Math.round(p.count);
  const places = count * (p.dir2 ? Math.round(p.count2 ?? 1) : 1);
  const live = (v: V3 | undefined) => !v || Math.hypot(v[0], v[1], v[2]) > 1e-12;
  if (!live(p.dir) || !live(p.dir2)) return false;
  if (p.kind === "mirror") return !!p.plane && live(p.plane.n);
  return count >= 2 - (p.dir2 ? 1 : 0) && count >= 1 && places >= 2 && places <= PATTERN_MAX;
}

/** The placement of one place of a pattern, from the placement of the source. */
export function slotPlacement(p: AsmPattern, src: { pos: V3; quat: Quat }, slot: [number, number], local?: { axis: 0 | 1 | 2; at: number }): { pos: V3; quat: Quat } {
  const [k, j] = slot;
  if (p.kind === "mirror") return mirrorPlacement(src.pos, src.quat, p.plane!, local);
  if (p.kind === "line") {
    const a = unit(p.dir);
    const b = p.dir2 ? unit(p.dir2) : ([0, 0, 0] as V3);
    return { pos: clean([0, 1, 2].map((i) => src.pos[i] + a[i] * p.spacing * k + b[i] * (p.spacing2 ?? 0) * j) as V3), quat: [...src.quat] as Quat };
  }
  const count = Math.max(1, Math.round(p.count));
  const angle = p.angle ?? 360;
  const full = Math.abs(Math.abs(angle) - 360) < 1e-9;
  const q = axisQuat(unit(p.dir), (full ? angle / count : angle / Math.max(1, count - 1)) * k);
  const c = p.through ?? [0, 0, 0];
  const d = rotate(q, [src.pos[0] - c[0], src.pos[1] - c[1], src.pos[2] - c[2]]);
  const quat = normQuat(mulQuat(q, src.quat));
  return { pos: clean([c[0] + d[0], c[1] + d[1], c[2] + d[2]]), quat: quat[3] < 0 ? [-quat[0], -quat[1], -quat[2], -quat[3]] : quat };
}

// ---------- the opposite hand of a part ----------

const MIRROR_ID = "mirror-hand";
const stamps = new WeakMap<object, string>();

/** A short stamp of a feature list: it changes when the list does. Cached for a list, as a list is replaced and never changed in place. */
export function featuresStamp(features: Feature[]): string {
  let s = stamps.get(features);
  if (s === undefined) {
    const text = JSON.stringify(features);
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    s = `${text.length}:${(h >>> 0).toString(16)}`;
    stamps.set(features, s);
  }
  return s;
}

const derivedFrom = new WeakMap<object, string>();

function oppositeFeatures(src: AsmPart): Feature[] {
  const features = JSON.parse(JSON.stringify(src.doc.features)) as Feature[];
  const mirror: MirrorFeature = { id: MIRROR_ID, type: "mirror", name: "Opposite hand", plane: "YZ", replace: true };
  features.push(mirror);
  derivedFrom.set(features, featuresStamp(src.doc.features));
  return features;
}

/** The part that is the opposite hand of a part: made on the first call (a copy of the part with its mirror image in place of it), found on later calls. */
export function oppositePart(asm: AssemblyDocument, partId: string): AsmPart | null {
  const src = asm.parts.find((p) => p.id === partId);
  if (!src) return null;
  const found = asm.parts.find((p) => p.mirrorOf === partId);
  if (found) return found;
  const names = new Set(asm.parts.map((p) => p.name));
  const base = `${src.name} (opposite hand)`;
  let name = base;
  for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
  const doc = { ...JSON.parse(JSON.stringify({ ...src.doc, features: [] })), name, features: oppositeFeatures(src) };
  const part: AsmPart = { id: newId("pt"), name, doc, mirrorOf: partId };
  if (src.purchased !== undefined) part.purchased = src.purchased;
  if (src.hardware !== undefined) part.hardware = src.hardware;
  asm.parts.push(part);
  return part;
}

/** Make again the parts that are the opposite hand of a part whose features changed. Returns the ids of the parts made again. */
export function syncOppositeParts(asm: AssemblyDocument): string[] {
  const out: string[] = [];
  for (const p of asm.parts) {
    if (!p.mirrorOf) continue;
    const src = asm.parts.find((q) => q.id === p.mirrorOf);
    if (!src) continue;
    const stamp = featuresStamp(src.doc.features);
    let known = derivedFrom.get(p.doc.features);
    if (known === undefined) {
      // Read from a file: compare the features once.
      const own = JSON.stringify(p.doc.features.slice(0, -1));
      known = own === JSON.stringify(src.doc.features) ? stamp : "";
      derivedFrom.set(p.doc.features, known);
    }
    if (known === stamp) continue;
    p.doc = { ...p.doc, features: oppositeFeatures(src) };
    out.push(p.id);
  }
  return out;
}

// ---------- patterns ----------

/** True when the stored symmetry of a mirror still holds: the part has not changed since it was found. */
function symmetryHolds(asm: AssemblyDocument, p: AsmPattern, partId: string): boolean {
  const part = asm.parts.find((q) => q.id === partId);
  return !!(p.symmetric && part && p.symmetric.stamp === featuresStamp(part.doc.features));
}

const same = (a: V3, b: V3): boolean => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9 && Math.abs(a[2] - b[2]) < 1e-9;
const sameTurn = (a: Quat, b: Quat): boolean => [0, 1, 2, 3].every((i) => Math.abs(a[i] - b[i]) < 1e-9) || [0, 1, 2, 3].every((i) => Math.abs(a[i] + b[i]) < 1e-9);

/**
 * Put the copies of every pattern where their source puts them: copies are added and taken away to match the count,
 * and each takes the part, the color and the sub-assembly of the source. Returns the ids of the placements that moved
 * and whether placements or parts were added or taken away (the caller builds and shows the assembly again).
 */
export function evalPatterns(asm: AssemblyDocument): { moved: string[]; structural: boolean } {
  const moved: string[] = [];
  let structural = false;
  if (!asm.patterns?.length) return { moved, structural };
  const byId = new Map(asm.instances.map((i) => [i.id, i]));
  const copies = new Map<string, Map<string, AsmInstance>>();
  for (const i of asm.instances) {
    if (!i.pattern) continue;
    let m = copies.get(i.pattern.id);
    if (!m) copies.set(i.pattern.id, (m = new Map()));
    m.set(`${i.pattern.slot[0]},${i.pattern.slot[1]}`, i);
  }
  const drop = new Set<string>();
  const partsMade = asm.parts.length;
  for (const p of asm.patterns) {
    const src = byId.get(p.source);
    if (!src) continue;
    const have = copies.get(p.id) ?? new Map<string, AsmInstance>();
    // A circle about the center line of a round face follows the part of the face.
    const home = p.axisOf && byId.get(p.axisOf.inst);
    if (p.axisOf && home) {
      const m = matrixOf(home.pos, home.quat);
      const o = [0, 1, 2].map((i) => m[i] * p.axisOf!.p[0] + m[4 + i] * p.axisOf!.p[1] + m[8 + i] * p.axisOf!.p[2] + m[12 + i]) as V3;
      const d = rotate(home.quat, p.axisOf.d);
      if (!same(p.through ?? [0, 0, 0], clean(o)) || !same(p.dir, clean(d))) {
        p.through = clean(o);
        p.dir = clean(d);
      }
    }
    const want = slotsOf(p);
    const keys = new Set(want.map((s) => `${s[0]},${s[1]}`));
    for (const [key, inst] of have) if (!keys.has(key)) drop.add(inst.id);
    // The part of the copies: that of the source, or for a mirror of a handed part its opposite hand.
    let partId = src.part;
    let local: { axis: 0 | 1 | 2; at: number } | undefined;
    if (p.kind === "mirror") {
      if (symmetryHolds(asm, p, src.part)) local = p.symmetric;
      else partId = oppositePart(asm, src.part)?.id ?? src.part;
    }
    for (const slot of want) {
      const key = `${slot[0]},${slot[1]}`;
      let inst = have.get(key);
      if (!inst) {
        inst = addInstance(asm, partId);
        delete inst.fixed;
        inst.pattern = { id: p.id, slot };
        structural = true;
        have.set(key, inst);
        byId.set(inst.id, inst);
      } else if (inst.part !== partId) {
        inst.part = partId;
        const part = asm.parts.find((q) => q.id === partId)!;
        inst.name = "";
        inst.name = instanceName(asm, part);
        structural = true;
      }
      inst.color = src.color;
      if (src.color === undefined) delete inst.color;
      if (src.group !== undefined) inst.group = src.group;
      else delete inst.group;
      for (const f of ["hidden", "faint"] as const) {
        if (src[f]) (inst as any)[f] = true;
        else delete inst[f];
      }
      const at = slotPlacement(p, src, slot, local);
      if (!same(inst.pos, at.pos) || !sameTurn(inst.quat, at.quat)) {
        inst.pos = at.pos;
        inst.quat = at.quat;
        moved.push(inst.id);
      }
    }
  }
  if (drop.size) {
    asm.instances = asm.instances.filter((i) => !drop.has(i.id));
    if (asm.mates) asm.mates = asm.mates.filter((m) => !drop.has(m.a.inst) && !drop.has(m.b.inst));
    structural = true;
  }
  if (structural || asm.parts.length !== partsMade) {
    const used = new Set(asm.instances.map((i) => i.part));
    asm.parts = asm.parts.filter((q) => used.has(q.id));
    structural = true;
  }
  return { moved: moved.filter((id) => !drop.has(id)), structural };
}

/** Add a pattern that follows the placement `srcId`, with its copies. Null when the numbers are out of range. */
export function addPattern(asm: AssemblyDocument, srcId: string, spec: PatternSpec): AsmPattern | null {
  const src = asm.instances.find((i) => i.id === srcId);
  if (!src || !patternValid(spec)) return null;
  const kind = { line: "Linear Pattern", circle: "Circular Pattern", mirror: "Mirror" }[spec.kind];
  const names = new Set((asm.patterns ?? []).map((q) => q.name));
  let name = kind;
  for (let n = 2; names.has(name); n++) name = `${kind} ${n}`;
  const p: AsmPattern = { ...JSON.parse(JSON.stringify(spec)), id: newId("pat"), name, source: srcId };
  (asm.patterns ??= []).push(p);
  evalPatterns(asm);
  return p;
}

/** Change the numbers of a pattern and put its copies in place. Returns false when a number is out of range (nothing changes). */
export function updatePattern(asm: AssemblyDocument, id: string, patch: Partial<PatternSpec>): boolean {
  const p = asm.patterns?.find((q) => q.id === id);
  if (!p) return false;
  const next = { ...p, ...patch };
  if (!patternValid(next)) return false;
  Object.assign(p, patch);
  // A grid dropped to one direction leaves no second row; the places skipped no longer exist for a smaller count.
  if (!p.dir2) {
    delete p.count2;
    delete p.spacing2;
  }
  evalPatterns(asm);
  return true;
}

/** The pattern a placement is a copy of, or follows as source. */
export function patternsOf(asm: AssemblyDocument, instId: string): { source: AsmPattern[]; copyOf?: AsmPattern } {
  const inst = asm.instances.find((i) => i.id === instId);
  return { source: (asm.patterns ?? []).filter((p) => p.source === instId), copyOf: inst?.pattern ? asm.patterns?.find((p) => p.id === inst.pattern!.id) : undefined };
}

/** Make a copy an independent placement: it keeps its place and leaves the pattern, which no longer makes it. */
export function dissolveCopy(asm: AssemblyDocument, instId: string): boolean {
  const inst = asm.instances.find((i) => i.id === instId);
  const p = inst?.pattern && asm.patterns?.find((q) => q.id === inst.pattern!.id);
  if (!inst || !p) return false;
  (p.skip ??= []).push([...inst.pattern!.slot]);
  delete inst.pattern;
  return true;
}

/** Remove a pattern. With `keep` the copies stay as independent placements; otherwise the copies go too. */
export function removePattern(asm: AssemblyDocument, id: string, keep: boolean): void {
  const gone = new Set(asm.instances.filter((i) => i.pattern?.id === id).map((i) => i.id));
  if (keep) for (const i of asm.instances) if (gone.has(i.id)) delete i.pattern;
  asm.patterns = (asm.patterns ?? []).filter((p) => p.id !== id);
  if (!asm.patterns.length) delete asm.patterns;
  if (!keep && gone.size) {
    asm.instances = asm.instances.filter((i) => !gone.has(i.id));
    if (asm.mates) asm.mates = asm.mates.filter((m) => !gone.has(m.a.inst) && !gone.has(m.b.inst));
    const used = new Set(asm.instances.map((i) => i.part));
    asm.parts = asm.parts.filter((q) => used.has(q.id));
  }
}

// ---------- symmetry of a part ----------

/**
 * The coordinate plane of a part about which the part is its own mirror image, found from the vertices of its mesh:
 * an axis (0 for x) and the coordinate of the plane (the middle of the box of the part), or null for a handed part.
 * A symmetric part is placed again, in a turned place, as the mirror image of a placement; a handed part needs its
 * opposite hand. A symmetric part whose mesh is not symmetric is taken as handed, which is safe: its opposite hand is
 * the same shape.
 */
export function meshSymmetry(positions: ArrayLike<number>): { axis: 0 | 1 | 2; at: number } | null {
  const n = Math.floor(positions.length / 3);
  if (n < 4 || n > 400000) return null;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], positions[3 * i + k]);
    hi[k] = Math.max(hi[k], positions[3 * i + k]);
  }
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  if (!(diag > 0)) return null;
  const tol = 2e-5 * diag;
  const cell = 4 * tol;
  const key = (x: number, y: number, z: number): string => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = key(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  const has = (x: number, y: number, z: number): boolean => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const i of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
        if (Math.abs(positions[3 * i] - x) <= tol && Math.abs(positions[3 * i + 1] - y) <= tol && Math.abs(positions[3 * i + 2] - z) <= tol) return true;
      }
    }
    return false;
  };
  for (const axis of [0, 1, 2] as const) {
    const at = (lo[axis] + hi[axis]) / 2;
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const p = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
      p[axis] = 2 * at - p[axis];
      ok = has(p[0], p[1], p[2]);
    }
    if (ok) return { axis, at: +at.toFixed(9) };
  }
  return null;
}
