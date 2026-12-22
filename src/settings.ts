// The Settings sheet (⌘,): the choices Mill keeps on this computer, in one list, each with its default and a way back to
// it. The other modules read their own keys when they need them; the sheet only writes the keys, and for the choices
// shown elsewhere (a menu check mark, a toolbar button) goes through the command that keeps those in step.
import { h } from "./util.ts";
import { resetLayout, toggleShadow } from "./app.ts";
import { runCommand } from "./commands.ts";
import { IDENTIFY_HOLES_KEY } from "./holetools.ts";
import { MIDDLE_ROLLS_KEY } from "./viewer.ts";

export interface Setting {
  key: string; // the localStorage key
  label: string;
  tip: string;
  group: string;
  kind: "bool" | "number" | "text";
  /** The default, as the module that reads the key uses it; for a number, also the placeholder of its field. */
  def: boolean | number | string;
  unit?: string;
  /** Shown only under "More settings": conventions of the program that a user seldom needs to change. */
  advanced?: boolean;
  /** For a choice shown elsewhere too: applies it, and keeps the key. */
  set?: (v: boolean) => void;
}

/** The kept choices. A key read by its module as "1"/"0"; numbers and text as written; an empty field is the default. */
export const SETTINGS: Setting[] = [
  { key: MIDDLE_ROLLS_KEY, label: "Middle button rolls the view", group: "Viewing", kind: "bool", def: false, tip: "A drag with the middle button turns the view about the line of sight; off, the middle button zooms", set: (v) => runCommand("middle-rolls", v) },
  { key: "mill-shadow", label: "Shadow on the ground in Render", group: "Viewing", kind: "bool", def: true, tip: "The soft shadow under the model in the Render view", set: (v) => toggleShadow(v) },
  { key: IDENTIFY_HOLES_KEY, label: "Identify holes on import", group: "Import", kind: "bool", def: true, tip: "Round holes of an imported STEP or SolidWorks part become holes of the Hole tool", set: (v) => runCommand("identify-holes-import", v) },
  { key: "mill-purchased-prefixes", label: "Purchased part prefixes", group: "Import", kind: "text", def: "", tip: "Names that begin with one of these (separated by spaces or commas) are purchased parts in the next import. Find Purchased in the parts list of an assembly applies them to the parts already placed." },
  { key: "mill-clearance-mm", label: "Clearance check limit", group: "Assembly", kind: "number", def: 1, unit: "mm", tip: "Parts closer than this are listed by Check clearance" },
  { key: "mill-large-step-mb", label: "Read STEP from disk at", group: "Large files", kind: "number", def: 50, unit: "MB", advanced: true, tip: "In the desktop app, a STEP file at least this large is read by the kernel from disk, and the document keeps no geometry of its own" },
  { key: "mill-choose-from", label: "Ask what to leave out from", group: "Large files", kind: "number", def: 20000, unit: "solids", advanced: true, tip: "An import with at least this many solids first asks which components to leave out" },
  { key: "mill-batch-from", label: "Draw copies as batches from", group: "Large files", kind: "number", def: 10000, unit: "parts", advanced: true, tip: "From this many placed parts on, the copies of a part are drawn together, which is faster to draw and slower to pick" },
  { key: "mill-group-triangles", label: "Draw in groups by place from", group: "Large files", kind: "number", def: 300000, unit: "triangles", advanced: true, tip: "A batch with more triangles than this is drawn in groups by place, so that the parts off screen are skipped" },
  { key: "mill-model-helpers", label: "Helpers of the model worker", group: "Large files", kind: "number", def: Math.max(0, Math.min(8, (navigator.hardwareConcurrency || 2) - 2)), advanced: true, tip: "Processes that share the checks of a large model; by default two fewer than the cores of this computer, at most 8. 0 turns the helpers off." },
  { key: "mill-parallel-from", label: "Share checks from", group: "Large files", kind: "number", def: 200000, unit: "triangles", advanced: true, tip: "A mesh with fewer triangles than this is checked by the model worker by itself" },
];

/** The keys of the panel sizes and folds, which "Reset panel sizes" clears. */
const LAYOUT_KEYS = ["mill-left-width", "mill-inspector-width", "mill-left-fold", "mill-assist-size", "mill-drawing-folded"];

const boolOf = (s: Setting): boolean => {
  const v = localStorage.getItem(s.key);
  return v === null ? (s.def as boolean) : v === "1";
};

/** Every setting back to its default, and the panels back to their sizes. */
export function resetAll(): void {
  for (const s of SETTINGS) {
    if (s.kind === "bool" && s.set) s.set(s.def as boolean);
    localStorage.removeItem(s.key);
  }
  resetPanels();
}

function resetPanels(): void {
  for (const k of LAYOUT_KEYS) localStorage.removeItem(k);
  resetLayout();
}

export const settingsOpen = (): boolean => !!document.getElementById("settings");

/** The Settings sheet, opened or closed (toggled without an argument). */
export function toggleSettings(on?: boolean): void {
  const old = document.getElementById("settings");
  const show = on ?? !old;
  old?.remove();
  if (!show) return;
  const panel = h("div", { id: "settings", class: "glass", role: "dialog", "aria-label": "Settings" });
  const draw = () => {
    panel.replaceChildren(
      h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => toggleSettings(false) }, "✕"),
      h("div", { class: "insp-title" }, "Settings"),
    );
    const group = (name: string, items: Setting[], into: HTMLElement) => {
      into.append(h("h4", {}, name));
      for (const s of items) into.append(row(s));
    };
    const row = (s: Setting): HTMLElement => {
      if (s.kind === "bool") {
        const box = h("input", { type: "checkbox", "data-key": s.key, checked: boolOf(s) }) as HTMLInputElement;
        box.addEventListener("change", () => {
          if (s.set) s.set(box.checked);
          else localStorage.setItem(s.key, box.checked ? "1" : "0");
        });
        return h("label", { class: "setrow", title: s.tip }, box, h("span", {}, s.label));
      }
      const v = localStorage.getItem(s.key) ?? "";
      const field = h("input", {
        type: s.kind === "number" ? "number" : "text", "data-key": s.key, value: v, placeholder: s.kind === "number" ? String(s.def) : "e.g. MCM 91251A",
        min: s.kind === "number" ? "0" : undefined, step: "any", class: s.kind === "text" ? "setwide" : "",
      }) as HTMLInputElement;
      field.addEventListener("change", () => {
        const t = field.value.trim();
        if (!t || (s.kind === "number" && !(Number(t) >= 0))) localStorage.removeItem(s.key);
        else localStorage.setItem(s.key, t);
        field.value = localStorage.getItem(s.key) ?? "";
      });
      return h("label", { class: `setrow ${s.kind}`, title: s.tip }, h("span", {}, s.label), h("span", { class: "setval" }, field, s.kind === "text" ? "" : h("span", { class: "setunit" }, s.unit ?? "")));
    };
    const byGroup = (adv: boolean) => {
      const m = new Map<string, Setting[]>();
      for (const s of SETTINGS.filter((x) => !!x.advanced === adv)) m.set(s.group, [...(m.get(s.group) ?? []), s]);
      return m;
    };
    for (const [name, items] of byGroup(false)) group(name, items, panel);
    panel.append(
      h("h4", {}, "Layout"),
      h("div", { class: "setrow" }, h("button", { class: "btn", "data-key": "reset-panels", title: "The parts list and the inspector back to their widths, and folded groups open", onclick: () => resetPanels() }, "Reset panel sizes")),
    );
    const more = h("details", { class: "setmore" }, h("summary", {}, "More settings"), h("div", { class: "helpnote" }, "Limits for large models. An empty field keeps the default shown."));
    for (const [name, items] of byGroup(true)) group(name, items, more);
    panel.append(more, h("div", { class: "setfoot" }, h("button", { class: "btn", "data-key": "reset-settings", title: "Every setting and panel size back to its default", onclick: () => { resetAll(); draw(); } }, "Reset all")));
  };
  draw();
  document.getElementById("viewport")!.append(panel);
  (panel.querySelector("input") as HTMLElement | null)?.focus();
}
