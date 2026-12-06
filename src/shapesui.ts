// The Shapes panel: a list of ready-made shapes to choose from, the sizes of the chosen shape, and a button that
// makes the part. Used by the part tools (the shape becomes a new part) and by an assembly (the shape is added).
import { SHAPES, shapeDefaults, shapeDoc, shapeKind, shapeProblem } from "./shapes.ts";
import type { PartDocument } from "./model.ts";
import { evalLength, fmtLen, getLengthUnit, h, ICONS } from "./util.ts";

export interface ShapesState {
  /** The chosen shape. */
  id: string;
  /** Sizes typed so far, in millimeters, kept for each shape. */
  sizes: Record<string, Record<string, number>>;
}

export const newShapesState = (): ShapesState => ({ id: "block", sizes: {} });

/**
 * Fill the panel. `make` receives the part document of the chosen shape; `button` is the label of the button
 * that makes the part ("New Part", "Add to Assembly"); `render` draws the panel again after a choice.
 */
export function renderShapesPanel(el: HTMLElement, st: ShapesState, opts: { button: string; note: string; make: (doc: PartDocument) => void; close: () => void; render: () => void }): void {
  const kind = shapeKind(st.id) ?? SHAPES[0];
  const sizes = (st.sizes[kind.id] ??= shapeDefaults(kind));
  el.append(h("h3", { html: ICONS.shapes }, h("span", {}, "Shapes")));
  el.append(h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: opts.close }, "✕"));
  const select = h("select", { "data-key": "shape-kind" }) as HTMLSelectElement;
  for (const group of ["Solids", "Bar sections"] as const) {
    const og = h("optgroup", { label: group });
    for (const s of SHAPES.filter((q) => q.group === group)) og.append(h("option", { value: s.id }, s.label));
    select.append(og);
  }
  select.value = kind.id;
  select.addEventListener("change", () => {
    st.id = select.value;
    opts.render();
  });
  el.append(h("div", { class: "field" }, h("label", {}, "Shape"), select));
  const problemBox = h("div", { class: "error-box", "data-key": "shape-problem" });
  const makeBtn = h("button", { class: "btn primary", "data-key": "shape-make" }, opts.button) as HTMLButtonElement;
  const check = () => {
    const problem = shapeProblem(kind, sizes);
    problemBox.textContent = problem ?? "";
    problemBox.style.display = problem ? "" : "none";
    makeBtn.disabled = !!problem;
  };
  const make = () => {
    if (shapeProblem(kind, sizes)) return;
    opts.make(shapeDoc(kind.id, sizes, getLengthUnit()));
  };
  for (const f of kind.fields) {
    const input = h("input", { type: "text", value: fmtLen(sizes[f.key], 4), spellcheck: false, "data-key": `shape-${f.key}` }) as HTMLInputElement;
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") {
        input.blur();
        make();
      } else if (ev.key === "Escape") opts.close();
    });
    input.addEventListener("change", () => {
      const v = evalLength(input.value);
      const bad = v === null || !isFinite(v) || v < 0;
      input.classList.toggle("bad", bad);
      if (!bad) sizes[f.key] = v;
      check();
    });
    el.append(h("div", { class: "field" }, h("label", {}, f.label), input, h("span", { class: "unit" }, getLengthUnit())));
  }
  el.append(problemBox);
  el.append(h("div", { class: "note" }, kind.parametric ? "Each size becomes a named parameter of the part and can be changed later (View > Parameters)." : `${kind.group === "Bar sections" ? "The length becomes a parameter. The section" : "The outline"} is a profile of the part: edit the profile to change the shape later.`));
  makeBtn.addEventListener("click", make);
  el.append(h("div", { class: "btnrow" }, makeBtn));
  if (opts.note) el.append(h("div", { class: "note" }, opts.note));
  check();
}
