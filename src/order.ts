// Feature ordering rules: which moves keep every feature after the features it is built from.
// This file has no dependencies so that the UI and the tests share it.

/** The part of a feature that ordering depends on. */
export interface OrderFeature {
  id: string;
  name: string;
  type: string;
  sketch?: string;
  source?: string;
  sources?: string[];
  path?: string;
  sketches?: string[];
}

/**
 * Ids of the features that a feature is built from: profiles, source features, and the reference planes and axes
 * it stands on. Face and edge references are matched by geometry, not by id, so they are not listed.
 */
export function dependencies(f: OrderFeature): string[] {
  const out = datumRefs(f);
  if ((f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "helix") && f.sketch) out.unshift(f.sketch);
  else if (f.type === "sweep") out.unshift(...[f.sketch, f.path].filter((v): v is string => !!v));
  else if (f.type === "loft") out.unshift(...(f.sketches ?? []));
  else if ((f.type === "pattern" || f.type === "mirror") && f.source) out.unshift(...(f.type === "pattern" && f.sources?.length ? f.sources : [f.source]), ...(f.type === "pattern" && f.sketch ? [f.sketch] : []));
  return out;
}

/** The reference planes and axes a feature names: a profile on a plane, a mirror or a pattern about one, and so on. */
function datumRefs(f: OrderFeature): string[] {
  const g = f as unknown as Record<string, any>;
  const out: string[] = [];
  const ref = (r: any) => {
    if (r && r.kind === "datum" && typeof r.id === "string" && !out.includes(r.id)) out.push(r.id);
  };
  // The fields that hold a plane or an axis (model.ts): a profile's plane, a draft's neutral plane, a split's plane,
  // the plane and axis a reference plane is made from, the planes a reference axis lies in.
  for (const k of ["plane", "neutral", "at", "from", "about"]) ref(g[k]);
  if (g.on?.kind === "planes") {
    ref(g.on.a);
    ref(g.on.b);
  }
  // A pattern, a mirror or a move along a reference plane or axis.
  if (typeof g.datum === "string" && !out.includes(g.datum)) out.push(g.datum);
  if (typeof g.datum2 === "string" && !out.includes(g.datum2)) out.push(g.datum2);
  return out;
}

/** The list after moving the feature at index `from` so that it ends at index `to`. Does not check dependencies. */
export function moveFeature<T>(features: T[], from: number, to: number): T[] {
  const out = features.slice();
  const [f] = out.splice(from, 1);
  out.splice(to, 0, f);
  return out;
}

/** Whether the feature at `from` may end at index `to` without leaving a feature before something it depends on. */
export function canMove(features: OrderFeature[], from: number, to: number): { ok: boolean; reason?: string } {
  const n = features.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n) {
    return { ok: false, reason: "That position is outside the feature list" };
  }
  if (from === to) return { ok: true };
  const moved = features[from];
  const next = moveFeature(features, from, to);
  const pos = new Map(next.map((f, i) => [f.id, i]));
  // The moved feature must stay after what it is built from.
  for (const d of dependencies(moved)) {
    const at = pos.get(d);
    if (at !== undefined && at > to) {
      const name = features.find((f) => f.id === d)?.name ?? "its source";
      return { ok: false, reason: `${moved.name} is built from ${name} and must stay after ${name}` };
    }
  }
  // Features built from the moved feature must stay after the moved feature.
  for (const f of next) {
    if (f.id === moved.id || !dependencies(f).includes(moved.id)) continue;
    if (pos.get(f.id)! < to) return { ok: false, reason: `${f.name} is built from ${moved.name} and must stay after ${moved.name}` };
  }
  return { ok: true };
}

// ---------- the feature list: profiles inside the features built from them ----------

/**
 * One line of the feature list: a feature, with the profiles it is built from listed inside it, folded. Indices
 * into the feature list. `start` is where the line begins in the list: the first of the profiles that stand
 * directly before the feature, or the feature itself.
 */
export interface FeatureBlock {
  lead: number;
  kids: number[];
  start: number;
}

/**
 * The lines of the feature list. A profile that a later feature is built from (an extrude, a revolve, a sweep, a
 * loft) is listed inside the first such feature; a profile that no feature uses yet has a line of its own.
 */
export function featureBlocks(features: OrderFeature[]): FeatureBlock[] {
  const at = new Map(features.map((f, i) => [f.id, i]));
  const owner = new Map<number, number>();
  features.forEach((f, j) => {
    for (const d of dependencies(f)) {
      const i = at.get(d);
      if (i !== undefined && i < j && features[i].type === "sketch" && !owner.has(i)) owner.set(i, j);
    }
  });
  const blocks: FeatureBlock[] = [];
  features.forEach((_f, j) => {
    if (owner.has(j)) return;
    const kids: number[] = [];
    owner.forEach((lead, i) => {
      if (lead === j) kids.push(i);
    });
    kids.sort((a, b) => a - b);
    let start = j;
    while (start > 0 && owner.get(start - 1) === j) start--;
    blocks.push({ lead: j, kids, start });
  });
  return blocks;
}

/**
 * The list after moving the features at `members` (a line of the feature list: a feature and its profiles) so that
 * they stand together, in their order, just before the feature at index `before` (or at the end when `before` is the
 * length of the list). Refused, with the list unchanged, when a feature would stand before something it is built from.
 */
export function moveBlock<T extends OrderFeature>(features: T[], members: number[], before: number): { ok: boolean; list: T[]; reason?: string } {
  const moving = new Set(members);
  if (moving.has(before)) return { ok: true, list: features };
  const target = before < features.length ? features[before] : null;
  const rest = features.filter((_f, i) => !moving.has(i));
  const at = target ? rest.indexOf(target) : rest.length;
  const moved = members
    .slice()
    .sort((a, b) => a - b)
    .map((i) => features[i]);
  const list = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  const pos = new Map(list.map((f, i) => [f.id, i]));
  const name = (id: string) => features.find((f) => f.id === id)?.name ?? "its source";
  for (const f of list) {
    for (const d of dependencies(f)) {
      const p = pos.get(d);
      if (p !== undefined && p > pos.get(f.id)!) return { ok: false, list: features, reason: `${f.name} is built from ${name(d)} and must stay after ${name(d)}` };
    }
  }
  return { ok: true, list };
}
