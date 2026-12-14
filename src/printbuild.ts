// The build of a part for a 3D print: the feature list changed as printmods.ts plans, built on an engine of its own, so
// that the part on screen keeps its build. A change that stops the part from building is left out, with the reason,
// and the part is built again without it.

import type { BuildResult, Engine } from "./engine.ts";
import type { Feature, V3 } from "./model.ts";
import { bedEdges, changeAt, lengthText, planFeatures, withBedChamfer } from "./printmods.ts";
import type { PrintChange, PrintChoices, PrintPlan } from "./printmods.ts";

export interface PrintBuild {
  /** The way the part lies: the direction of the part toward the bed, and the level of the bed along it. */
  down: V3;
  level: number;
  choices: PrintChoices;
  /** The unit of the lengths in the words of the changes. */
  unit?: "mm" | "in";
}

export interface PrintBuilt {
  result: BuildResult;
  plan: PrintPlan;
}

/** The first feature of the list that did not build, if any. */
const firstError = (features: Feature[], errors: Record<string, string>): string | null => features.find((f) => errors[f.id] !== undefined)?.id ?? null;

/**
 * Build the part for the print on `eng`. The result has the display mesh with `mesh`. Throws when the part does not
 * build even with every change left out.
 */
export async function buildForPrint(eng: Engine, features: Feature[], o: PrintBuild, opts: { mesh?: boolean } = {}): Promise<PrintBuilt> {
  const drop = new Map<string, string>();
  const len = lengthText(o.unit);
  for (;;) {
    let plan = planFeatures(features, o.down, o.level, o.choices, drop, len);
    await eng.prepare(plan.features);
    let built = eng.rebuild(plan.features, { mesh: false });
    let failed = firstError(plan.features, built.errors);
    if (!failed && o.choices.bedEdges && o.choices.chamfer > 0 && !drop.has("bed")) {
      // The edges on the bed are found on the part as changed so far, and the chamfer is built last.
      const next = withBedChamfer(plan, bedEdges(built.faces, built.edges, o.down, o.level), o.choices.chamfer, len);
      if (next !== plan) {
        plan = next;
        built = eng.rebuild(plan.features, { mesh: false });
        failed = firstError(plan.features, built.errors);
      }
    }
    if (!failed) {
      if (drop.has("bed")) plan.skipped.push({ key: "bed", group: "bed", text: `Steep edges: no chamfer, since ${drop.get("bed")}` });
      const result = opts.mesh ? eng.rebuild(plan.features, { mesh: true }) : built;
      return { result, plan };
    }
    const key = changeAt(plan, failed);
    const error = built.errors[failed];
    if (!key || drop.has(key)) throw new Error(`The part could not be built for printing: ${error}`);
    drop.set(key, `the part does not build with the change (${error.replace(/\.$/, "")})`);
  }
}

/** The changes and the places left as drawn, by the choice that makes them. */
export function changesBy(plan: PrintPlan, group: PrintChange["group"]): { done: string[]; left: string[] } {
  return { done: plan.changes.filter((c) => c.group === group).map((c) => c.text), left: plan.skipped.filter((c) => c.group === group).map((c) => c.text) };
}
