// The option groups of a material menu, and the All / Magnetic / Nonmagnetic switch that filters the groups.
// One filter serves the material menus of the part panel and of the assembly, and holds for the session.
import { h } from "./util.ts";
import { MATERIAL_LIBRARY, passesMagnetFilter } from "./materials.ts";
import type { MagnetFilter } from "./materials.ts";

let filter: MagnetFilter = "all";

/**
 * The categories of the library as option groups, with the materials that pass the filter. `selected` marks the
 * present material, which stays in the menu when the filter leaves the material out. A category with nothing
 * to list is left out.
 */
export function materialGroups(selected: (name: string) => boolean): HTMLOptGroupElement[] {
  const groups: HTMLOptGroupElement[] = [];
  for (const cat of MATERIAL_LIBRARY) {
    const shown = cat.materials.filter((m) => passesMagnetFilter(m, filter) || selected(m.name));
    if (shown.length) groups.push(h("optgroup", { label: cat.category }, ...shown.map((m) => h("option", { value: m.name, selected: selected(m.name), title: m.menu ? m.name : undefined }, m.menu ?? m.name))));
  }
  return groups;
}

const CHOICES: [MagnetFilter, string, string][] = [
  ["all", "All", "List all the materials of the library"],
  ["magnetic", "Magnetic", "List the magnetic and slightly magnetic materials"],
  ["nonmagnetic", "Nonmagnetic", "List the nonmagnetic materials"],
];

/** The switch over a material menu. `changed` runs after a click and draws the menu again. */
export function magnetSwitch(changed: () => void): HTMLElement {
  const seg = h("div", { class: "seg magseg", "data-key": "magnet-filter" });
  for (const [f, text, title] of CHOICES) {
    seg.append(h("button", { class: filter === f ? "on" : "", "data-filter": f, title, onclick: () => { filter = f; changed(); } }, text));
  }
  return seg;
}
