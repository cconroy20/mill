// Feature ordering rules: which moves keep every feature after the features it is built from.
// This file has no dependencies so that the UI and the tests share it.

/** The part of a feature that ordering depends on. */
export interface OrderFeature {
  id: string;
  name: string;
  type: string;
  sketch?: string;
  source?: string;
  path?: string;
  sketches?: string[];
}

/** Ids of the features that a feature is built from. Face and edge references are matched by geometry, not by id, so they are not listed. */
export function dependencies(f: OrderFeature): string[] {
  if ((f.type === "extrude" || f.type === "revolve") && f.sketch) return [f.sketch];
  if (f.type === "sweep") return [f.sketch, f.path].filter((v): v is string => !!v);
  if (f.type === "loft") return (f.sketches ?? []).slice();
  if (f.type === "pattern" && f.source) return [f.source];
  return [];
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
