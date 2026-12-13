// A DXF file inserted into the sketch that is open: its lines, arcs, circles, polylines with bulges, ellipses and
// splines become shapes of the sketch, at a chosen unit and scale, with the origin of the file at the origin of the
// sketch (or at a position the panel gives). The inserted shapes can be moved as a set from the panel afterward.
import { DXF_LENGTH_UNITS, dxfShapes, insertSummary } from "./dxfshapes.ts";
import type { InsertChoice } from "./dxfshapes.ts";
import { evalLength, getLengthUnit, h } from "./util.ts";
import { closeMenu } from "./exports.ts";
import { $, sketcher, toast } from "./app.ts";

/** Ask for a DXF file, then open the panel of the insert. */
export function chooseDxfToInsert(): void {
  const input = h("input", { type: "file", accept: ".dxf,.DXF", style: "display:none", "data-key": "dxf-insert-file" }) as HTMLInputElement;
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    void file.text().then((text) => openInsertDxfMenu(file.name, text), (err) => toast(String(err?.message ?? err), 4000));
  });
  input.addEventListener("cancel", () => input.remove());
  document.body.append(input);
  input.click();
}

/** The panel of Insert DXF: unit, scale and position; Insert adds the shapes, and then Move puts them somewhere else. */
export function openInsertDxfMenu(name: string, text: string): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const unit = h("select", { "data-key": "dxf-unit", title: "The unit of the lengths in the file" }, ...DXF_LENGTH_UNITS.map(([v, label]) => h("option", { value: v }, label))) as HTMLSelectElement;
  const field = (key: string, value: string, title: string) => h("input", { type: "text", value, "data-key": key, title, spellcheck: false }) as HTMLInputElement;
  const scale = field("dxf-scale", "1", "A factor on every length after the unit");
  const px = field("dxf-x", "0", "Where the origin of the file goes: the x coordinate in the sketch");
  const py = field("dxf-y", "0", "Where the origin of the file goes: the y coordinate in the sketch");
  const note = h("div", { class: "picture-row", "data-key": "dxf-note" });
  const row = (label: string, el: HTMLElement, tail = "") => h("label", { class: "picture-row" }, h("span", {}, label), el, h("span", { class: "unit" }, tail));
  let placed: { x: number; y: number } | null = null;
  const button = h("button", { class: "btn primary", "data-key": "dxf-insert" }, "Insert") as HTMLButtonElement;
  const paint = (): void => {
    const moved = placed !== null && sketcher.hasInserted;
    if (!moved) placed = null;
    button.textContent = moved ? "Move" : "Insert";
    unit.disabled = scale.disabled = moved;
  };
  const choice = (): InsertChoice | string => {
    const f = Number(scale.value);
    const x = evalLength(px.value);
    const y = evalLength(py.value);
    if (!(f > 0) || !Number.isFinite(f)) return "Give a scale above zero";
    if (x === null || y === null) return "Give the position as two lengths";
    return { unitMm: DXF_LENGTH_UNITS.find((u) => u[0] === unit.value)![2], scale: f, x, y };
  };
  const go = (): void => {
    const c = choice();
    if (typeof c === "string") return void toast(c);
    if (placed && sketcher.hasInserted) {
      if (sketcher.moveInserted(c.x! - placed.x, c.y! - placed.y)) placed = { x: c.x!, y: c.y! };
      paint();
      return;
    }
    try {
      const r = dxfShapes(text, c);
      if (!r.profiles.length) return void toast(`No lines, arcs or circles were found in ${name}`, 4000);
      sketcher.insertShapes(r.profiles);
      placed = { x: c.x!, y: c.y! };
      note.textContent = `Inserted ${insertSummary(name, r)}`;
      paint();
    } catch (err: any) {
      toast(String(err?.message ?? err), 4000);
    }
  };
  button.addEventListener("click", go);
  for (const el of [scale, px, py])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") go();
      else if (ev.key === "Escape") closeMenu();
    });
  note.textContent = `${name}. The origin of the file goes to the position below; Move then puts the inserted shapes somewhere else.`;
  menu.append(
    h(
      "div",
      { class: "picture-menu" },
      h("div", { class: "picture-title" }, "Insert DXF"),
      note,
      row("Units", unit),
      row("Scale", scale),
      row("Position X", px, getLengthUnit()),
      row("Position Y", py, getLengthUnit()),
      h("div", { class: "btnrow" }, button, h("button", { class: "btn", "data-key": "dxf-done", onclick: closeMenu }, "Done")),
    ),
  );
  menu.hidden = false;
  menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  scale.focus();
  scale.select();
}
