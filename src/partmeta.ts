// The words of a part drawing that come from the part: the name, the material of the title block and the callouts
// of the hole, thread and chamfer features. A part drawing opened from the part tools and the drawing of a part in an
// assembly drawing take them the same way.
import { ALL_MATERIALS } from "./materials.ts";
import { chamferNotes, holeNotes } from "./holes.ts";
import { threadNotes } from "./threads.ts";
import type { ThreadGeom } from "./threads.ts";
import type { DrawingSettings, Feature, Material } from "./model.ts";
import type { PartMeta } from "./drawing.ts";

/**
 * The title block shows the part's own material, another from the library (`s.material`), or none ("none"). The
 * threads as built (`threads`) give the thread callouts their length.
 */
export function partDrawingMeta(name: string, own: Material | undefined, features: Feature[], threads: Record<string, ThreadGeom> | undefined, s?: Partial<DrawingSettings>): PartMeta {
  const pick = s?.material;
  const lib = pick && pick !== "none" ? ALL_MATERIALS.find((m) => m.name === pick) : undefined;
  const material = pick === "none" ? undefined : lib ? { name: lib.name, density: lib.density } : own;
  const t = threadNotes(features, threads);
  return { name, material, holes: [...holeNotes(features), ...t.holes], threads: t.threads, chamfers: chamferNotes(features) };
}
