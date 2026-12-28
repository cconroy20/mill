// The 2D design in the part tools: the profile editor on the XY plane as a design of its own, its layers panel, its
// exports, and Make Part.
import type { PartDocument, PlaneRef, Profile, SketchFeature } from "./model.ts";
import { emptyDocument, builtShapes } from "./model.ts";
import { evalLength, fmtLen, fmtLenUnit, getLengthUnit, h, ICONS } from "./util.ts";
import { HATCH_DEFAULT, HATCH_MAX_LINES, minHatchSpacing, regionLoops, shapeHatch } from "./twodhatch.ts";
import { emptyTwoD, TWOD_ID, TWOD_NAME, addLayer, layerById, makePartFeatures, moveToLayer, partToTwod, removeLayer, renameLayer, shapesOf, sheetOf, twodSheet, twodSheetToDXF, twodToDXF, twodToPDF, twodToPart, twodToSVG } from "./twod.ts";
import type { Layer, TwoDSheet } from "./model.ts";
import { SCALES, SHEETS, scaleLabel } from "./model.ts";
import { closeMenu } from "./exports.ts";
import type { ExportKind } from "./exports.ts";
import { $, asm, autosave, enterSketch, inNewTab, keepSketchState, partChanged, renderAll, safeName, saveAs, setDocument, shownFrameOf, sketcher, state, toast, viewer } from "./app.ts";

// A 2D design is held as a document with one sketch feature (twod.ts). While the tab is in view the profile editor
// stays open on the XY plane, seen from above: its undo history is the history of the design. The layers live in
// `sketcher.extra` while the editor is open, so that undo restores them with the shapes.

/** The tab in view holds a 2D design. */
export const twodInView = (): boolean => !asm.open && !!state.doc.twod;
/** The profile editor is open on the 2D design in view. */
export const twodActive = (): boolean => twodInView() && state.mode.kind === "sketch" && state.mode.id === TWOD_ID;

interface TwoDLive {
  layers: Layer[];
  current: string;
}
const twodLive = (): TwoDLive => (twodActive() ? (sketcher.extra as TwoDLive) : { layers: state.doc.twod?.layers ?? [], current: state.doc.twod?.current ?? "" });
export const twodLayers = (): Layer[] => twodLive().layers;

/** Copy the shapes and the layers of the editor into the document. */
export function syncTwoD(): void {
  if (!twodActive()) return;
  const f = state.doc.features.find((q) => q.id === TWOD_ID);
  if (!f || f.type !== "sketch") return;
  f.profiles = JSON.parse(JSON.stringify(sketcher.profiles));
  if (sketcher.dims.length) f.dims = JSON.parse(JSON.stringify(sketcher.dims));
  else delete f.dims;
  const live = sketcher.extra as TwoDLive;
  state.doc.twod = { ...state.doc.twod!, layers: JSON.parse(JSON.stringify(live.layers)), current: live.current };
}

/** The editor took back an undo or redo step: the layers came back with the shapes. */
export function twodRestored(): void {
  sketcher.currentLayer = (sketcher.extra as TwoDLive).current;
  syncTwoD();
  autosave();
  renderAll();
}

/** A change to the layers, as one step of undo. */
function twodEdit(fn: (live: TwoDLive) => void): void {
  const m = state.mode;
  if (!twodActive() || m.kind !== "sketch") return;
  sketcher.finishPoly();
  m.undo.push(JSON.stringify(sketcher.state()));
  m.redo = [];
  fn(sketcher.extra as TwoDLive);
  sketcher.currentLayer = (sketcher.extra as TwoDLive).current;
  sketcher.resolve();
  keepSketchState();
  syncTwoD();
  autosave();
  sketcher.render();
  renderAll();
}

/** Put the shape picked in the view on a layer. */
export function twodMoveSelection(id: string): void {
  const i = sketcher.selected;
  if (i === null) return void toast("Pick a shape first");
  twodEdit(() => moveToLayer(sketcher.profiles, [i], id));
}

/** Open the profile editor on the design in view. */
export function enterTwoD(): void {
  const t = state.doc.twod!;
  const sk = shapesOf(state.doc);
  const plane: PlaneRef = { kind: "base", name: "XY" };
  state.mode = { kind: "sketch", id: TWOD_ID, isNew: false, plane, undo: state.undo, redo: state.redo };
  sketcher.extra = { layers: JSON.parse(JSON.stringify(t.layers)), current: t.current } as TwoDLive;
  sketcher.currentLayer = t.current;
  sketcher.layerLook = (id) => {
    const l = layerById(twodLayers(), id);
    return l ? { color: l.color, visible: l.visible, locked: l.locked } : null;
  };
  document.body.classList.add("twod");
  viewer.controls.enableRotate = false; // the design is flat: the view pans and zooms
  enterSketch(shownFrameOf(plane), sk.profiles, sk.dims);
  keepSketchState();
}

/** Close the profile editor on a 2D design, keeping what was drawn in the document and the history for the tab. */
export function leaveTwoD(): void {
  const m = state.mode;
  if (!twodActive() || m.kind !== "sketch") return;
  sketcher.finishPoly();
  syncTwoD();
  state.undo = m.undo;
  state.redo = m.redo;
  sketcher.stop();
  viewer.setSketchGrid(null);
  state.mode = { kind: "idle" };
  document.body.classList.remove("twod");
  viewer.controls.enableRotate = true;
  viewer.rightInset = 0;
  $("inspector").classList.remove("show");
}

/** A 2D design is edited when it holds shapes that its file does not. */
export function twodEdited(): boolean {
  return shapesOf(state.doc).profiles.length > 0 && partChanged();
}

/** A new, empty 2D design in a tab of its own. */
export function newTwoD(): void {
  const units = getLengthUnit();
  void inNewTab(() => setDocument({ ...twodToPart(emptyTwoD()), units }));
}


/** The layers panel: in the place of the feature list while a 2D design is in view. */
export function renderLayers(): void {
  $("treefind").hidden = true;
  const el = $("tree");
  el.innerHTML = "";
  el.classList.remove("nested");
  el.classList.add("layers");
  const live = twodLive();
  const profiles = twodActive() ? sketcher.profiles : shapesOf(state.doc).profiles;
  for (const l of live.layers) {
    const n = profiles.filter((q) => q.layer === l.id).length;
    const edit = (fn: (x: Layer) => void) => twodEdit((lv) => fn(lv.layers.find((q) => q.id === l.id)!));
    const color = h("input", { type: "color", class: "layercolor", value: l.color, title: "The color of the layer", "aria-label": `Color of ${l.name}`, "data-layer-color": l.id }) as HTMLInputElement;
    color.addEventListener("click", (ev) => ev.stopPropagation());
    color.addEventListener("change", () => edit((x) => (x.color = color.value)));
    const name = h("span", { class: "name", title: "Click to make this the current layer. Double-click to rename" }, l.name);
    name.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      const input = h("input", { class: "rename", value: l.name, spellcheck: false, "data-layer-name": l.id }) as HTMLInputElement;
      let done = false;
      const commit = (keep: boolean) => {
        if (done) return;
        done = true;
        if (keep && input.value.trim() !== l.name) {
          let why: string | null = null;
          twodEdit((lv) => {
            why = renameLayer(lv.layers, l.id, input.value);
          });
          if (why) toast(why);
        } else renderLayers();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") commit(true);
        else if (ev.key === "Escape") commit(false);
      });
      input.addEventListener("blur", () => commit(true));
      name.replaceWith(input);
      input.focus();
      input.select();
    });
    const button = (cls: string, title: string, html: string, run: () => void) =>
      h("button", { class: `rowbtn ${cls}`, title, "aria-label": title, html, onclick: (ev: Event) => { ev.stopPropagation(); run(); } });
    el.append(
      h(
        "div",
        {
          class: `row layer${l.id === live.current ? " selected" : ""}${l.visible ? "" : " suppressed"}${l.locked ? " locked" : ""}`,
          "data-layer": l.id,
          onclick: () => {
            if (l.id !== live.current) twodEdit((lv) => (lv.current = l.id));
          },
        },
        color,
        name,
        h("small", { class: "count", title: "Shapes on the layer" }, String(n)),
        button("eye", l.visible ? "Hide the layer" : "Show the layer", ICONS[l.visible ? "eye" : "eyeoff"], () => edit((x) => (x.visible = !x.visible))),
        button("lock", l.locked ? "Unlock the layer" : "Lock the layer: the shapes of the layer cannot be picked", ICONS[l.locked ? "lock" : "unlock"], () => edit((x) => (x.locked = !x.locked))),
        button("del", "Delete the layer. The shapes move to the layer before that layer", ICONS.trash, () => {
          let why: string | null = null;
          twodEdit((lv) => {
            why = removeLayer(lv.layers, sketcher.profiles, l.id);
            if (!why && lv.current === l.id) lv.current = lv.layers[0].id;
          });
          if (why) toast(why);
        }),
      ),
    );
  }
  el.append(
    h(
      "div",
      { class: "btnrow layerbtns" },
      h("button", { class: "btn", "data-key": "add-layer", title: "Add a layer after the others and make it current", onclick: () => twodEdit((lv) => (lv.current = addLayer(lv.layers).id)) }, "Add Layer"),
      h("button", { class: "btn", "data-key": "move-selection", title: "Move the picked shape to the current layer", onclick: () => twodMoveSelection(live.current) }, "Move Selection"),
    ),
  );
}

/** The layer of the picked shape, as a field of the shape. */
export function layerField(i: number, p: Profile): HTMLElement {
  const sel = h("select", { "data-key": "layer", title: "The layer of the shape" }) as HTMLSelectElement;
  for (const l of twodLayers()) sel.append(h("option", { value: l.id, selected: l.id === p.layer }, l.name));
  sel.addEventListener("change", () => twodEdit(() => moveToLayer(sketcher.profiles, [i], sel.value)));
  return h("div", { class: "field" }, h("label", {}, "Layer"), sel);
}

/** The callout of a round shape on the sheet: none, a diameter or a radius. */
export function calloutField(i: number, p: Profile): HTMLElement {
  const sel = h("select", { "data-key": "callout", title: "A leader with the size, on the sheet" }) as HTMLSelectElement;
  for (const [v, label] of [["", "None"], ["d", "Diameter"], ["r", "Radius"]]) if (v !== "d" || p.type !== "rect") sel.append(h("option", { value: v, selected: (p.callout ?? "") === v }, label));
  sel.addEventListener("change", () =>
    twodEdit(() => {
      const q = sketcher.profiles[i];
      if (sel.value) q.callout = sel.value as "d" | "r";
      else delete q.callout;
    }),
  );
  return h("div", { class: "field" }, h("label", {}, "Callout"), sel);
}

/** The panel of Hatch: the pattern, the spacing and the angle for the picked closed shape. */
export function openHatchMenu(): void {
  const i = sketcher.selected;
  const p = i === null ? null : sketcher.profiles[i];
  if (i === null || !p) return void toast("Pick a closed shape first");
  if (!shapeHatch([{ ...p, hatch: HATCH_DEFAULT }], 0).length) return void toast("Hatch needs a closed shape. Close the outline first");
  const menu = $("menu");
  menu.innerHTML = "";
  const cur = p.hatch ?? HATCH_DEFAULT;
  const pattern = h("select", { "data-key": "hatch-pattern", title: "Lines, or two sets of crossing lines" }, ...[["lines", "Lines"], ["cross", "Cross"], ["none", "None"]].map(([v, l]) => h("option", { value: v, selected: v === (p.hatch ? cur.pattern : "lines") }, l))) as HTMLSelectElement;
  const spacing = h("input", { type: "text", value: fmtLen(cur.spacing), "data-key": "hatch-spacing", title: "The distance between lines" }) as HTMLInputElement;
  const angle = h("input", { type: "text", value: String(cur.angle), "data-key": "hatch-angle", title: "The direction of the lines, from the x axis" }) as HTMLInputElement;
  const go = (): void => {
    const s = evalLength(spacing.value);
    const a = Number(angle.value);
    if (pattern.value !== "none" && (s === null || !(s > 0))) return void toast("Give a spacing greater than zero");
    const least = minHatchSpacing(regionLoops(sketcher.profiles, i));
    if (pattern.value !== "none" && s! < least) return void toast(`That spacing gives more than ${HATCH_MAX_LINES.toLocaleString("en-US")} lines across this shape. Give ${fmtLen(least)} ${getLengthUnit()} or more`, 5000);
    if (!Number.isFinite(a)) return void toast("Give an angle in degrees");
    closeMenu();
    twodEdit(() => {
      const q = sketcher.profiles[i];
      if (pattern.value === "none") delete q.hatch;
      else q.hatch = { pattern: pattern.value as "lines" | "cross", spacing: s!, angle: a };
    });
  };
  for (const el of [spacing, angle])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") go();
      else if (ev.key === "Escape") closeMenu();
    });
  const row = (label: string, el: HTMLElement, unit = "") => h("label", { class: "picture-row" }, h("span", {}, label), el, h("span", { class: "unit" }, unit));
  menu.append(
    h("div", { class: "picture-menu" }, h("div", { class: "picture-title" }, "Hatch"), row("Pattern", pattern), row("Spacing", spacing, getLengthUnit()), row("Angle", angle, "°"), h("button", { class: "btn primary", "data-key": "hatch-apply", onclick: go }, "Apply")),
  );
  menu.hidden = false;
  menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  spacing.focus();
  spacing.select();
}

export async function exportTwoD(kind: ExportKind): Promise<void> {
  if (!twodInView()) return void toast(`Open a ${TWOD_NAME} first`);
  syncTwoD();
  if (!shapesOf(state.doc).profiles.length) return void toast("Draw a shape first: the design is empty");
  const d = partToTwod(state.doc);
  const base = safeName();
  try {
    if (kind === "twod-pdf") return openTwoDPdfMenu();
    const ok =
      kind === "twod-dxf"
        ? await saveAs(`${base}.dxf`, twodToDXF(d), "image/vnd.dxf", "DXF", "dxf")
        : kind === "twod-sheet-dxf"
        ? await saveAs(`${base}-sheet.dxf`, twodSheetToDXF(d), "image/vnd.dxf", "DXF", "dxf")
        : await saveAs(`${base}.svg`, twodToSVG(d), "image/svg+xml", "SVG", "svg");
    if (ok) toast(`Exported ${base}${kind === "twod-sheet-dxf" ? "-sheet.dxf" : kind === "twod-dxf" ? ".dxf" : ".svg"}`);
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  }
}

/** The panel of the PDF of a 2D design: the sheet, the scale and the words of the title block. */
function openTwoDPdfMenu(): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const st = sheetOf(state.doc.twod!);
  const input = (key: string, value: string, wide = false) => h("input", { type: "text", value, "data-key": key, spellcheck: false, style: wide ? "width:140px;text-align:left" : "" }) as HTMLInputElement;
  const size = h("select", { "data-key": "pdf-size", title: "The sheet" }, ...SHEETS.map((x) => h("option", { value: x.size, selected: x.size === st.size }, x.label))) as HTMLSelectElement;
  const scale = h("select", { "data-key": "pdf-scale", title: "Paper size over design size. Fit takes the largest standard scale that fits" }, h("option", { value: "0", selected: st.scale === 0 }, "Fit"), ...SCALES.map((x) => h("option", { value: String(x), selected: Math.abs(x - st.scale) < 1e-9 }, scaleLabel(x)))) as HTMLSelectElement;
  const drawnBy = input("pdf-drawn", st.drawnBy, true);
  const number = input("pdf-number", st.number, true);
  const revision = input("pdf-revision", st.revision, true);
  const note = h("div", { class: "picture-row", "data-key": "pdf-note" });
  const dimsBox = h("input", { type: "checkbox", checked: st.dimensions, "data-key": "pdf-dims" }) as HTMLInputElement;
  const choice = (): TwoDSheet => ({ size: size.value as TwoDSheet["size"], scale: Number(scale.value), drawnBy: drawnBy.value, number: number.value, revision: revision.value, dimensions: dimsBox.checked });
  const paint = () => {
    const d = partToTwod(state.doc);
    d.sheet = choice();
    const r = twodSheet(d);
    note.textContent = r.fits ? `Drawn at ${r.scaleLabel}` : `Does not fit at ${r.scaleLabel}: choose a larger sheet or a smaller scale`;
  };
  for (const el of [size, scale, drawnBy, number, revision, dimsBox]) el.addEventListener("change", paint);
  const go = (): void => {
    const d = partToTwod(state.doc);
    d.sheet = choice();
    state.doc.twod = { ...state.doc.twod!, sheet: d.sheet };
    autosave();
    const { pdf, sheet } = twodToPDF(d);
    closeMenu();
    void saveAs(`${safeName()}.pdf`, pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer, "application/pdf", "PDF", "pdf").then((ok) => {
      if (ok) toast(`Exported ${safeName()}.pdf at ${sheet.scaleLabel} on ${sheet.size}`);
    });
  };
  for (const el of [drawnBy, number, revision])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if ((ev as KeyboardEvent).key === "Enter") go();
      else if ((ev as KeyboardEvent).key === "Escape") closeMenu();
    });
  const row = (label: string, el: HTMLElement) => h("label", { class: "picture-row" }, h("span", {}, label), el);
  menu.append(
    h(
      "div",
      { class: "picture-menu" },
      h("div", { class: "picture-title" }, "PDF"),
      row("Sheet", size),
      row("Scale", scale),
      row("Drawn by", drawnBy),
      row("Drawing number", number),
      row("Revision", revision),
      h("label", { class: "check", title: "Draw the dimensions and callouts of the design on the sheet" }, dimsBox, "Dimensions"),
      note,
      h("button", { class: "btn primary", "data-key": "pdf-save", onclick: go }, "Save…"),
    ),
  );
  paint();
  menu.hidden = false;
  menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
}

const THICKNESS_KEY = "mill-twod-thickness";

/** The panel of Make Part: the thickness of the plate. */
export function openMakePartMenu(): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const last = Number(localStorage.getItem(THICKNESS_KEY));
  const field = h("input", { type: "text", value: fmtLen(last > 0 ? last : 3), "data-key": "thickness", title: "How thick the part is" }) as HTMLInputElement;
  const go = (): void => {
    const t = evalLength(field.value);
    if (t === null || !(t > 0)) return void toast("Give a thickness greater than zero");
    localStorage.setItem(THICKNESS_KEY, String(t));
    closeMenu();
    makePart(t);
  };
  field.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") go();
    else if (ev.key === "Escape") closeMenu();
  });
  menu.append(
    h(
      "div",
      { class: "picture-menu" },
      h("div", { class: "picture-title" }, "Make Part"),
      h("label", { class: "picture-row" }, h("span", {}, "Thickness"), field, h("span", { class: "unit" }, getLengthUnit())),
      h("button", { class: "btn primary", "data-key": "make-part", onclick: go }, "Make Part"),
    ),
  );
  menu.hidden = false;
  menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  field.focus();
  field.select();
}

/** A part in a new tab: the closed shapes of the visible layers extruded `thickness` mm, the shapes inside them cut out. */
export function makePart(thickness: number): void {
  if (!twodInView()) return void toast(`Open a ${TWOD_NAME} first`);
  syncTwoD();
  const d = partToTwod(state.doc);
  const feats = makePartFeatures(d, thickness);
  const sk = feats[0] as SketchFeature;
  const closed = builtShapes(sk.profiles.filter((q) => !q.construction)).shapes.length;
  if (!closed) return void toast("No closed shape on a visible layer. Close the outlines or show the layer first");
  const doc: PartDocument = { ...emptyDocument(d.name), units: d.units, features: feats };
  void inNewTab(() => setDocument(doc)).then(() => toast(`Made ${doc.name}: ${closed} closed ${closed === 1 ? "shape" : "shapes"}, ${fmtLenUnit(thickness)} thick`, 4200));
}
