// The option groups of a material menu, filtered by magnetism: all materials, the magnetic ones or the nonmagnetic
// ones. View > Material List of the desktop app sets the filter. One filter serves the material menus of the part
// panel and of the assembly, and holds for the session.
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

/** Set the filter (View > Material List). The caller draws the menus again. */
export function setMagnetFilter(f: string): MagnetFilter {
  filter = f === "magnetic" || f === "nonmagnetic" ? f : "all";
  return filter;
}

/** A line over a material menu while the filter leaves materials out, which names the filter and where to change it. */
export function magnetNote(): HTMLElement | null {
  if (filter === "all") return null;
  return h("div", { class: "note matfilter", "data-key": "magnet-filter" }, `${filter === "magnetic" ? "Magnetic" : "Nonmagnetic"} materials only (View > Material List)`);
}
