// Drawing dialog: a live preview of the sheet (the same primitives the PDF and DXF writers get, drawn as
// inline SVG) and the controls that shape the sheet. Settings are stored in the part document.
import type { SheetPrim } from "./dxf.ts";
import type { CheckResult, CheckRow, DimInfo, Handle, Sheet } from "./drawing.ts";
import type { DimOverride, DrawingSettings, FinishLay, FinishMark, FlatViewSettings, GdtMark, MarkTarget, SheetView, V2 } from "./model.ts";
import { DATUM_LETTERS, GDT_CHARS, LAYS, nextDatumLetter, pickEdge, roughnessUnit } from "./drawnotes.ts";
import { drawingOf, resetDrawingOf, MAX_SHEETS, nextRevision, SCALES, SHEETS, scaleLabel, TOL_CLASSES, TOL_NOTE_DEFAULT } from "./model.ts";
import { STYLE, textWidth } from "./pdf.ts";
import { h, ICONS, scrollHint } from "./util.ts";
import { FIT_CLASSES } from "./fits.ts";
import { explainButton } from "./explain.ts";
import { THREAD_NAMES } from "./holes.ts";
import { DETAIL_LETTERS } from "./detail.ts";
import { moveAlone, moveAll, ORTHO } from "./drawlayout.ts";
import type { Ortho } from "./drawlayout.ts";
import { addNote, commonNotes, convertNotes, hasNote } from "./drawnotes-catalog.ts";
import type { NoteContext } from "./drawnotes-catalog.ts";

/** A projected view that may be drawn at a scale of its own. */
type BigView = keyof DrawingSettings["viewScales"];

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (v: number): string => String(Math.round(v * 1000) / 1000);

/** Corners of the text box in sheet coordinates (for the click target of a dimension label). */
function textCorners(t: Extract<SheetPrim, { t: "text" }>): [number, number][] {
  const w = textWidth(t.s, t.h);
  const sx = t.align === "c" ? -w / 2 : t.align === "r" ? -w : 0;
  const rot = ((t.rot ?? 0) * Math.PI) / 180;
  const co = Math.cos(rot);
  const si = Math.sin(rot);
  return ([[sx - 0.8, -0.35 * t.h], [sx + w + 0.8, -0.35 * t.h], [sx + w + 0.8, 0.95 * t.h], [sx - 0.8, 0.95 * t.h]] as [number, number][]).map(([u, v]) => [t.p[0] + u * co - v * si, t.p[1] + u * si + v * co]);
}

function base64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * The sheet as an SVG document in millimeters. A transparent box under each view, detail view and note takes the
 * mouse for a drag; the lines of each sit in a group named for it (data-grp); dimension primitives sit in groups of
 * class "dim" with a data-key, drawn above the rest, with wide invisible targets for clicking.
 */
export function sheetToSVG(sheet: Sheet): string {
  const H = sheet.h;
  const X = (x: number) => num(x);
  const Y = (y: number) => num(H - y);
  const plain = new Map<string, string[]>();
  const keyed = new Map<string, { grp: string; els: string[] }>();
  // Pictures (the shaded isometric view) first in the group of their view, under its lines.
  for (const im of sheet.images ?? []) {
    const list = plain.get(im.grp) ?? [];
    list.push(`<image href="data:image/png;base64,${base64(im.shade.png)}" x="${X(im.x0)}" y="${Y(im.y1)}" width="${num(im.x1 - im.x0)}" height="${num(im.y1 - im.y0)}" preserveAspectRatio="none"/>`);
    plain.set(im.grp, list);
  }
  const style = (layer: string) => {
    const st = STYLE[layer] ?? { w: 0.25 };
    return `stroke-width="${st.w}"${st.dash ? ` stroke-dasharray="${st.dash.join(" ")}"` : ""}`;
  };
  for (const p of sheet.prims) {
    const layer = p.layer ?? "VISIBLE";
    const out: string[] = [];
    const hit: string[] = [];
    switch (p.t) {
      case "line":
        out.push(`<line x1="${X(p.a[0])}" y1="${Y(p.a[1])}" x2="${X(p.b[0])}" y2="${Y(p.b[1])}" ${style(layer)}/>`);
        hit.push(`<line x1="${X(p.a[0])}" y1="${Y(p.a[1])}" x2="${X(p.b[0])}" y2="${Y(p.b[1])}" class="hit"/>`);
        break;
      case "poly":
        out.push(`<${p.closed ? "polygon" : "polyline"} points="${p.pts.map((q) => `${X(q[0])},${Y(q[1])}`).join(" ")}" ${style(layer)}/>`);
        break;
      case "circle":
        out.push(`<circle cx="${X(p.c[0])}" cy="${Y(p.c[1])}" r="${num(p.r)}" ${style(layer)}/>`);
        break;
      case "arc": {
        let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
        if (sweep === 0) sweep = 360;
        const pt = (d: number): [number, number] => [p.c[0] + p.r * Math.cos((d * Math.PI) / 180), p.c[1] + p.r * Math.sin((d * Math.PI) / 180)];
        const a = pt(p.a0);
        const b = pt(p.a0 + sweep);
        if (sweep >= 359.999) out.push(`<circle cx="${X(p.c[0])}" cy="${Y(p.c[1])}" r="${num(p.r)}" ${style(layer)}/>`);
        else out.push(`<path d="M${X(a[0])} ${Y(a[1])}A${num(p.r)} ${num(p.r)} 0 ${sweep > 180 ? 1 : 0} 0 ${X(b[0])} ${Y(b[1])}" ${style(layer)}/>`);
        break;
      }
      case "tri":
        out.push(`<polygon points="${p.pts.map((q) => `${X(q[0])},${Y(q[1])}`).join(" ")}" class="fill"/>`);
        break;
      case "text": {
        const anchor = p.align === "c" ? "middle" : p.align === "r" ? "end" : "start";
        const rot = p.rot ? ` transform="rotate(${num(-p.rot)} ${X(p.p[0])} ${Y(p.p[1])})"` : "";
        out.push(`<text x="${X(p.p[0])}" y="${Y(p.p[1])}" font-size="${num(p.h)}" text-anchor="${anchor}"${rot} class="fill">${esc(p.s)}</text>`);
        hit.push(`<polygon points="${textCorners(p).map((q) => `${X(q[0])},${Y(q[1])}`).join(" ")}" class="hit fillhit"/>`);
        break;
      }
    }
    const grp = p.grp ?? "";
    if (p.key) {
      const g = keyed.get(p.key) ?? { grp, els: [] };
      g.els.push(...out, ...hit);
      keyed.set(p.key, g);
    } else {
      const list = plain.get(grp) ?? [];
      list.push(...out);
      plain.set(grp, list);
    }
  }
  const dragOf = new Map((sheet.dims ?? []).map((d) => [d.key, d.drag ?? ""] as const));
  const handles = (sheet.handles ?? []).map(
    (hd) => `<rect class="handle" data-grp="${esc(hd.grp)}" data-drag="${hd.drag}" x="${X(hd.box.x0)}" y="${Y(hd.box.y1)}" width="${num(hd.box.x1 - hd.box.x0)}" height="${num(hd.box.y1 - hd.box.y0)}"/>`,
  );
  const groups = [...plain].map(([grp, els]) => (grp ? `<g data-grp="${esc(grp)}">${els.join("")}</g>` : els.join("")));
  const dims = [...keyed].map(([k, g]) => `<g class="dim" data-key="${esc(k)}"${g.grp ? ` data-grp="${esc(g.grp)}"` : ""}${dragOf.get(k) ? ` data-drag="${dragOf.get(k)}"` : ""}>${g.els.join("")}</g>`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(sheet.w)} ${num(H)}" data-sheet="${sheet.size}" data-scale="${esc(sheet.scaleLabel)}">` +
    `<rect x="0" y="0" width="${num(sheet.w)}" height="${num(H)}" fill="#fff"/>` +
    `<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" font-family="Helvetica, Arial, sans-serif"><g class="handles">${handles.join("")}</g>${groups.join("")}${dims.join("")}</g></svg>`
  );
}

/** An item of the parts list of an assembly drawing, with the part number and description it takes unless set on the drawing. */
export interface DrawingItem {
  /** The id of the part in the assembly. */
  part: string;
  item: number;
  number: string;
  name: string;
  qty: number;
  material: string;
  /** A part that a section leaves whole by default where its center line lies along the plane (hardware, a pin, a shaft). */
  whole?: boolean;
}

/** What the dialog needs from the application. */
export interface DrawingHost {
  settings(): Partial<DrawingSettings> | undefined;
  /** The settings of a new drawing, which Reset drawing goes back to; without it, those of a new part drawing. */
  fresh?(): DrawingSettings;
  save(s: DrawingSettings): void;
  sheet(s: DrawingSettings): Promise<Sheet>;
  pdf(s: DrawingSettings): Promise<ArrayBuffer>;
  dxf(s: DrawingSettings): Promise<string>;
  /** Write a file (a save dialog in the desktop app, a download in the browser); false if canceled. */
  write(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean>;
  baseName(): string;
  toast(msg: string): void;
  /** The names of the materials of the library, for the title block. */
  materials(): string[];
  /** The material of the part, or null. */
  partMaterial(): string | null;
  /** What the drawing does not call out, with a change that would for each; absent where no check is offered. */
  check?(s: DrawingSettings): Promise<CheckResult>;
  /**
   * A drawing of an assembly: the items of its parts list, which can depend on the settings (a sub-assembly on one line
   * or its parts on lines of their own). The dialog then offers the part number and the description of each item, and
   * leaves out what only a part drawing has (the section, detail views, positions, geometric tolerancing and the
   * material of the title block).
   */
  items?(s: DrawingSettings): DrawingItem[];
  /** A drawing of an assembly with sub-assemblies: the dialog offers to list their parts in place of them. */
  subassemblies?: boolean;
  /** The status shown while the first preview is drawn, when that takes long (the views of a large assembly). */
  firstWait?: string;
  /**
   * A drawing of an assembly: the drawings saved with its parts, which Reset drawing can set back with the drawing of
   * the assembly. `count` is the number saved; `reset` sets each back (see resetDrawingOf) and gives the number.
   */
  partDrawings?: { count(): number; reset(): number };
  /** A drawing of an assembly: the made parts drawn on sheets of their own after the assembly, in order. */
  parts?(s: DrawingSettings): { id: string; label: string }[];
  /** The drawing of one of those parts, edited in the same window: its settings, its sheets and its check. */
  partHost?(id: string): DrawingHost;
}

const STD_SCALES = SCALES.map((s) => ({ v: s, label: scaleLabel(s) }));

export interface DrawingDialog {
  close(): void;
  state(): DrawingSettings;
}

let current: DrawingDialog | null = null;
/** The groups of the drawing panel that the user folded, by key; read once, written at each fold. */
const FOLD_KEY = "mill-drawing-folded";
const foldedGroups = new Set<string>(((): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
})());

/** The advanced groups the user opened (they start folded); read once, written at each fold. */
const OPEN_KEY = "mill-drawing-opened";
const openedGroups = new Set<string>(((): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
})());

export function openDrawingDialog(root: DrawingHost): DrawingDialog {
  current?.close();
  // The drawing edited: that of the window, or that of a part of an assembly picked in the menu over the preview
  // (DrawingHost.partHost). The PDF and the DXF are always the whole drawing of the window.
  let host = root;
  let partId: string | null = null;
  // A drawing never saved takes the defaults of a new one, which choose the views the part needs.
  const saved = host.settings();
  let st: DrawingSettings = drawingOf(saved ? JSON.parse(JSON.stringify(saved)) : undefined);
  /** The settings of the drawing of the window, kept while the drawing of a part is edited. */
  const rootSt = st;
  // The sheet shown in the preview, and the first sheet, which carries what belongs to the whole drawing.
  let sheet: Sheet | null = null;
  let whole: Sheet | null = null;
  let pageNo = 0;
  const sheetList = (): Sheet[] => (whole ? [whole, ...(whole.more ?? [])] : []);
  const allDims = (): DimInfo[] => sheetList().flatMap((q) => q.dims);
  let selected: string | null = null;
  // A detail view waiting for a click on a view: its index, or the length of the list for a new one.
  let placing: number | null = null;
  let moreSeen = "";
  // An annotation waiting for a click on an edge or a dimension (drawnotes.ts).
  let marking: "finish" | "datum" | "frame" | "flag" | null = null;
  let seq = 0;
  let timer = 0;
  let drawnOnce = false;

  const persist = () => host.save(JSON.parse(JSON.stringify(st)));
  const preview = h("div", { id: "drawprev", class: "ddlg-prev" });
  // Zoom of the preview: 1 shows the whole sheet; the center is a point of the sheet in SVG units (y down).
  const zoom = { k: 1, cx: 0, cy: 0 };
  // Editing the layout: the views, detail views and notes move and resize; the dimensions stay as they are.
  let layout = false;
  const zoomBtn = (id: string, label: string, title: string, fn: () => void) => h("button", { type: "button", class: "btn", id, title, "aria-label": title, onclick: fn }, label);
  const layoutBtn = h("button", {
    type: "button",
    class: "btn",
    id: "dd-layout",
    "aria-pressed": "false",
    title: "Move each view separately, or all the projected views together with Shift held. Drag a corner to resize a view",
    onclick: () => setLayout(!layout),
  }, "Edit layout");
  const zoomBar = h("div", { class: "ddlg-zoom" },
    layoutBtn,
    zoomBtn("dd-zoomin", "+", "Zoom in", () => zoomBy(1.5)),
    zoomBtn("dd-zoomout", "\u2212", "Zoom out", () => zoomBy(1 / 1.5)),
    zoomBtn("dd-zoomfit", "Fit", "Show the whole sheet", () => zoomTo(1)),
  );
  // Tabs for the sheets of a drawing with more than one, a menu of the drawings of the parts of an assembly, and
  // arrows that step through the sheets of the window in the order of the PDF.
  const pageBar = h("div", { class: "seg", id: "dd-pages", hidden: true });
  const partMenu = h("select", { id: "dd-partpage", title: "The drawing of the assembly, or the drawing of a made part. The part drawings follow the assembly in the PDF", hidden: true }) as HTMLSelectElement;
  partMenu.addEventListener("change", () => switchTo(partMenu.value || null));
  const stepBtn = (id: string, d: 1 | -1, title: string) =>
    h("button", { type: "button", class: "btn icon", id, title, "aria-label": title, html: ICONS[d < 0 ? "prev" : "next"], onclick: () => stepPage(d) }) as HTMLButtonElement;
  const prevBtn = stepBtn("dd-pageprev", -1, "Previous sheet (Page Up)");
  const nextBtn = stepBtn("dd-pagenext", 1, "Next sheet (Page Down)");
  const stepBar = h("div", { class: "ddlg-step", hidden: true }, prevBtn, nextBtn);
  const prevWrap = h("div", { class: "ddlg-prevwrap" }, preview, h("div", { class: "ddlg-pages" }, stepBar, partMenu, pageBar), zoomBar);
  const status = h("div", { id: "drawstatus", class: "ddlg-status" });
  const selBox = h("div", { id: "drawsel", class: "ddlg-group" });
  const hiddenBox = h("div", { id: "drawhidden", class: "ddlg-group" });
  // The result of the last check; while one shows, every change runs the check again.
  const checkBox = h("div", { id: "drawcheck", class: "ddlg-group ddlg-check", hidden: true });
  let checked: CheckResult | null = null;
  let checkSeq = 0;
  let checkTimer = 0;
  const secNote = h("div", { id: "drawsecnote", class: "note" });
  /** The scale menus of the projected views: filled after each layout, as they depend on the views enlarged. */
  const vscaleBox = h("div", { id: "drawvscales" });

  const refresh = (delay = 90) => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const mine = ++seq;
      // The dots count up while the sheet is laid out; the next word in the status line takes their place.
      status.replaceChildren(h("span", { class: "dots" }, drawnOnce ? "Updating the preview" : (host.firstWait ?? "Updating the preview")));
      try {
        const sh = await host.sheet(JSON.parse(JSON.stringify(st)));
        if (mine !== seq) return;
        drawnOnce = true;
        whole = sh;
        pageNo = Math.min(pageNo, sheetList().length - 1);
        sheet = sheetList()[pageNo];
        // The views and sections chosen for a new drawing become the drawing's own: the boxes and the list show them.
        if (st.autoViews && sh.views) {
          st.autoViews = false;
          const was = JSON.stringify([st.views, st.sections]);
          Object.assign(st.views, sh.views);
          if (sh.sections) st.sections = sh.sections.map((q) => ({ ...q }));
          if (JSON.stringify([st.views, st.sections]) !== was) build();
        }
        syncScale();
        syncSheets();
        fillViewScales();
        showPage(pageNo);
        // The inclined faces and the box of the part, known after a layout, fill the lists of the added views.
        const moreSig = JSON.stringify([sh.extras?.faces, sh.extras?.box, !!sh.flat, sh.flat?.error ?? ""]);
        if (moreSig !== moreSeen) {
          moreSeen = moreSig;
          build();
        }
        syncMoreNotes();
        // The flags name the dimensions they stand beside, known once the sheet is laid out.
        fillFlags();
        const sc = sh.section;
        secNote.textContent = !st.section
          ? ""
          : !sc
            ? `The ${st.sectionAxis === "y" ? "front" : st.sectionAxis === "x" ? "right" : "top"} view must be shown for the section.`
            : `The plane stays within ${Number(sc.limit.toFixed(2))} mm of the middle${Math.abs(sc.offset - st.sectionOffset) > 1e-9 ? `; the drawing uses ${Number(sc.offset.toFixed(2))} mm` : ""}.`;
        renderSelected(false);
        renderHidden();
      } catch (err: any) {
        if (mine !== seq) return;
        sheet = null;
        whole = null;
        pageBar.hidden = true;
        preview.innerHTML = `<div class="ddlg-empty">${esc(String(err?.message ?? err))}</div>`;
        status.textContent = "";
      }
    }, delay);
  };
  const change = (fn: () => void) => {
    fn();
    persist();
    refresh();
    if (checked) runCheck(400);
    const reset = side.querySelector("#dd-resetpos") as HTMLButtonElement | null;
    if (reset) reset.disabled = !moved();
    // A resize of the projected views sets the scale of the sheet: the menu and the slider follow.
    syncScale();
  };

  /** Sheet B, scale 1:1; with more than one sheet, the one shown. */
  const statusText = (): string => {
    if (!whole || !sheet) return "";
    const warn = whole.fits ? "" : " The views do not fit this sheet at this scale.";
    const n = sheetList().length;
    return n > 1 ? `Sheet ${pageNo + 1} of ${n}, size ${sheet.size}, scale ${sheet.scaleLabel}.${warn}` : `Sheet ${sheet.size}, scale ${sheet.scaleLabel}.${warn}`;
  };
  /** Show sheet k of the drawing as last laid out. */
  function showPage(k: number) {
    const list = sheetList();
    if (!list.length) return;
    pageNo = Math.max(0, Math.min(k, list.length - 1));
    sheet = list[pageNo];
    preview.innerHTML = sheetToSVG(sheet);
    applyZoom();
    (preview as HTMLElement & { sheet?: Sheet }).sheet = sheet; // for the tests, which aim clicks at the views
    status.textContent = placing !== null ? placeHint() : statusText();
    status.classList.toggle("warn", !whole!.fits);
    fillPages();
    markSelected();
    markNote();
  }
  /** The tabs of the sheets of the drawing, and the menu of the drawings of an assembly, with the one shown marked. */
  function fillPages() {
    const list = sheetList();
    const parts = root.parts?.(rootSt) ?? [];
    pageBar.hidden = list.length < 2;
    pageBar.replaceChildren(...list.map((_, i) => h("button", { type: "button", "data-v": String(i + 1), class: i === pageNo ? "on" : "", onclick: () => showPage(i) }, `Sheet ${i + 1}`)));
    partMenu.hidden = !parts.length;
    partMenu.replaceChildren(h("option", { value: "" }, "Assembly"), ...parts.map((p) => h("option", { value: p.id }, p.label)));
    partMenu.value = partId ?? "";
    const ids = drawingIds();
    const at = ids.indexOf(partId);
    stepBar.hidden = ids.length < 2 && list.length < 2;
    prevBtn.disabled = at <= 0 && pageNo <= 0;
    nextBtn.disabled = at >= ids.length - 1 && pageNo >= list.length - 1;
  }
  /** The drawings of the window in the order of the PDF: the assembly, then each made part (null is the window's own). */
  function drawingIds(): (string | null)[] {
    return [null, ...(root.parts?.(rootSt) ?? []).map((p) => p.id)];
  }
  /** The next sheet (d = 1) or the one before (d = -1): past the last sheet of a drawing, the next drawing begins. */
  function stepPage(d: 1 | -1) {
    const n = sheetList().length;
    if (n && pageNo + d >= 0 && pageNo + d < n) {
      showPage(pageNo + d);
      return;
    }
    const ids = drawingIds();
    const k = ids.indexOf(partId) + d;
    // Back into a drawing, its last sheet shows once it is laid out.
    if (k >= 0 && k < ids.length) switchTo(ids[k], d < 0 ? MAX_SHEETS - 1 : 0);
  }
  /**
   * Edit the drawing of the part `id` of an assembly in this window, or with null the drawing of the assembly again.
   * The panel, the preview and the check then belong to that drawing; each keeps its settings as they were left.
   * `page` is the sheet shown first, kept within the sheets of the drawing once it is laid out.
   */
  function switchTo(id: string | null, page = 0) {
    if (id === partId) return;
    const next = id ? root.partHost?.(id) : root;
    if (!next) return;
    if (placing !== null) startPlacing(null);
    if (marking !== null) startMarking(null);
    if (layout) setLayout(false);
    closeCheck();
    host = next;
    partId = id;
    const saved = id ? next.settings() : undefined;
    st = id ? drawingOf(saved ? JSON.parse(JSON.stringify(saved)) : undefined) : rootSt;
    asmItems = !!host.items;
    sheet = whole = null;
    pageNo = page;
    selected = null;
    noteSel = null;
    moreSeen = "";
    drawnOnce = false;
    zoom.k = 1;
    checkBtn.hidden = !host.check;
    preview.innerHTML = "";
    fillPages();
    build();
    refresh(0);
  }

  // ----- preview selection -----
  const markSelected = () => {
    preview.querySelectorAll(".dim").forEach((el) => el.classList.toggle("sel", (el as HTMLElement).dataset.key === selected));
  };
  const placeHint = () => `Click a view to place detail ${DETAIL_LETTERS[placing ?? 0] ?? ""}`;
  const startPlacing = (i: number | null) => {
    placing = i;
    preview.classList.toggle("placing", i !== null);
    status.classList.remove("warn");
    if (i !== null) status.textContent = placeHint();
    else refresh(0);
  };
  /** A round radius for a new detail: about a sixth of the smaller side of the view. */
  const niceRadius = (v: number) => {
    const p = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 2.5, 5, 10].map((k) => k * p).reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  };
  const placeAt = (ev: MouseEvent): boolean => {
    const svg = preview.querySelector("svg");
    const ctm = svg?.getScreenCTM();
    if (!sheet || !svg || !ctm) return false;
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
    const x = pt.x;
    const y = sheet.h - pt.y;
    const f = sheet.frames.find((q) => x >= q.box.x0 - 2 && x <= q.box.x1 + 2 && y >= q.box.y0 - 2 && y <= q.box.y1 + 2);
    if (!f) {
      status.textContent = `${placeHint()}: the click was outside the views`;
      return true;
    }
    const c: [number, number] = [(x - f.x) / sheet.scale + f.u0, (y - f.y) / sheet.scale + f.v0];
    const i = placing!;
    change(() => {
      if (i < st.details.length) st.details[i] = { ...st.details[i], view: f.name, c };
      else st.details.push({ view: f.name, c, r: niceRadius(Math.min(f.box.x1 - f.box.x0, f.box.y1 - f.box.y0) / sheet!.scale / 6), k: 2 });
    });
    placing = null;
    preview.classList.remove("placing");
    build();
    return true;
  };
  /** The annotation placed by a click on an edge, an extension line or the text of a dimension. */
  const markAt = (ev: MouseEvent): boolean => {
    const ctm = svgEl()?.getScreenCTM();
    if (!sheet || !ctm) return false;
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(ctm.inverse());
    const hit = (ev.target as Element).closest?.(".dim") as HTMLElement | null;
    const kind = marking!;
    // A flag also goes beside a balloon, taken by its circle as well as its number.
    const onText = !!hit?.dataset.key && ((ev.target as Element).tagName.toLowerCase() === "polygon" || (kind === "flag" && hit.dataset.key.startsWith("balloon:")));
    const target: MarkTarget | null = onText ? { dim: hit!.dataset.key } : pickEdge(sheet, pt.x, sheet.h - pt.y, Math.max(1.5, 6 / ctm.a));
    if (!target) {
      status.textContent = kind === "flag" && asmItems ? "Click a balloon, the text of a dimension or an edge of a view" : "Click an edge of a view, an extension line or the text of a dimension";
      return true;
    }
    if (kind === "flag") {
      change(() => st.flags.push({ target, note: Math.max(1, noteLines().length) }));
      startMarking(null);
      build();
      return true;
    }
    change(() => {
      if (kind === "finish") st.finishes.push({ target, ra: "3.2", removal: "required", lay: "", allowance: "" });
      else if (kind === "datum") st.gdtMarks.push({ target, kind: "datum", letter: nextDatumLetter([...allDims().map((d) => d.key.startsWith("datum:") ? d.key.slice(6) : ""), ...st.gdtMarks.filter((m) => m.kind === "datum").map((m) => m.letter)]), char: "flatness", tol: 0, dia: false, mod: "", refs: [] });
      else st.gdtMarks.push({ target, kind: "frame", letter: "", char: "position", tol: st.gdtPosition, dia: true, mod: "M", refs: st.gdtMarks.filter((m) => m.kind === "datum").slice(0, 3).map((m) => ({ letter: m.letter, mod: "" as const })) });
    });
    startMarking(null);
    build();
    return true;
  };
  const startMarking = (k: typeof marking) => {
    marking = k;
    preview.classList.toggle("placing", k !== null);
    if (k !== null) {
      if (placing !== null) startPlacing(null);
      status.classList.remove("warn");
      status.textContent = k === "flag"
        ? `Click ${asmItems ? "a balloon, a dimension or an edge of a view" : "an edge, an extension line or a dimension"} to place the flag of note ${Math.max(1, noteLines().length)}`
        : `Click an edge, an extension line or a dimension to place the ${k === "finish" ? "surface finish symbol" : k === "datum" ? "datum feature symbol" : "feature control frame"}`;
    } else status.textContent = statusText();
  };
  preview.addEventListener("click", (ev) => {
    if (dragged) {
      dragged = false;
      return;
    }
    if (placing !== null && placeAt(ev)) return;
    if (marking !== null && markAt(ev)) return;
    const g = (ev.target as Element).closest?.(".dim") as HTMLElement | null;
    selected = g ? (g.dataset.key ?? null) : null;
    markSelected();
    renderSelected();
    // A click on a note picks its text in the side panel.
    const hd = (ev.target as Element).closest?.(".handle") as HTMLElement | null;
    const n = !g && hd?.dataset.grp?.startsWith("note:") ? Number(hd.dataset.grp.slice(5)) : null;
    noteSel = n;
    markNote();
    if (n !== null) {
      const area = side.querySelector(`#dd-note${n}`) as HTMLTextAreaElement | null;
      area?.scrollIntoView({ block: "nearest" });
      area?.focus();
    }
    // A click on a flag picks its line in the side panel.
    const f = !g && hd?.dataset.grp?.startsWith("flag:") ? side.querySelector(`#dd-flag${hd.dataset.grp.slice(5)}`) as HTMLSelectElement | null : null;
    if (f) {
      f.scrollIntoView({ block: "nearest" });
      f.focus();
    }
  });

  // ----- dragging, zoom and pan -----
  let dragged = false;
  let noteSel: number | null = null;
  const markNote = () => {
    preview.querySelectorAll('[data-grp^="note:"]').forEach((el) => el.classList.toggle("sel", (el as HTMLElement).dataset.grp === `note:${noteSel}`));
  };
  const svgEl = () => preview.querySelector("svg") as SVGSVGElement | null;
  const applyZoom = () => {
    const svg = svgEl();
    if (!svg || !sheet) return;
    if (zoom.k <= 1) Object.assign(zoom, { k: 1, cx: sheet.w / 2, cy: sheet.h / 2 });
    const w = sheet.w / zoom.k;
    const hh = sheet.h / zoom.k;
    svg.setAttribute("viewBox", `${num(zoom.cx - w / 2)} ${num(zoom.cy - hh / 2)} ${num(w)} ${num(hh)}`);
    preview.classList.toggle("zoomed", zoom.k > 1);
    drawGrips();
  };
  /** In layout editing, a grip at each corner of the views and detail views, about 8 pixels across on screen. */
  const drawGrips = () => {
    const svg = svgEl();
    svg?.querySelector(".grips")?.remove();
    const ctm = svg?.getScreenCTM();
    if (!svg || !sheet || !layout || !ctm || !ctm.a) return;
    const g = (8 / ctm.a);
    const H = sheet.h;
    const rects = sheet.handles
      .filter((hd) => hd.scale)
      .flatMap((hd) =>
        [0, 1, 2, 3].map((i) => {
          const x = i & 1 ? hd.box.x1 : hd.box.x0;
          const y = i & 2 ? hd.box.y1 : hd.box.y0;
          return `<rect class="grip" data-for="${esc(hd.grp)}" data-corner="${i}" x="${num(x - g / 2)}" y="${num(H - y - g / 2)}" width="${num(g)}" height="${num(g)}"/>`;
        }),
      );
    svg.insertAdjacentHTML("beforeend", `<g class="grips">${rects.join("")}</g>`);
  };
  const setLayout = (on: boolean) => {
    layout = on;
    if (on && placing !== null) startPlacing(null);
    preview.classList.toggle("layout", on);
    layoutBtn.classList.toggle("on", on);
    layoutBtn.setAttribute("aria-pressed", String(on));
    if (on && selected) {
      selected = null;
      markSelected();
      renderSelected();
    }
    drawGrips();
  };
  /** The point of the sheet (SVG units, y down) under a point of the screen. */
  const svgPoint = (x: number, y: number): DOMPoint | null => {
    const ctm = svgEl()?.getScreenCTM();
    return ctm ? new DOMPoint(x, y).matrixTransform(ctm.inverse()) : null;
  };
  /** Zoom to k, keeping the point of the sheet under the screen point (x, y) where it is (the middle by default). */
  const zoomTo = (k: number, x?: number, y?: number) => {
    const svg = svgEl();
    if (!svg || !sheet) return;
    const r = svg.getBoundingClientRect();
    const sx = x ?? r.left + r.width / 2;
    const sy = y ?? r.top + r.height / 2;
    const before = svgPoint(sx, sy);
    zoom.k = Math.max(1, Math.min(24, k));
    applyZoom();
    const after = svgPoint(sx, sy);
    if (before && after && zoom.k > 1) {
      zoom.cx += before.x - after.x;
      zoom.cy += before.y - after.y;
      applyZoom();
    }
  };
  const zoomBy = (f: number, x?: number, y?: number) => zoomTo(zoom.k * f, x, y);
  preview.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    zoomBy(Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)), ev.clientX, ev.clientY);
  }, { passive: false });

  /**
   * What a press on the preview would drag: a dimension, a view, a detail view or a note (with `all`, every projected
   * view), the corner of a view to resize it, or the sheet (pan).
   */
  type Grab =
    | { kind: "dim"; info: DimInfo; els: Element[] }
    | { kind: "grp"; hd: Handle; all: boolean; els: Element[] }
    | { kind: "size"; hd: Handle; corner: V2; center: V2; pivot: V2; s0: number; s: number; els: Element[] }
    | { kind: "pan"; cx: number; cy: number };
  let grab: { what: Grab; x: number; y: number; d: V2; id: number } | null = null;
  const handleOf = (grp: string) => sheet?.handles.find((q) => q.grp === grp);
  preview.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || placing !== null || marking !== null || !sheet) return;
    const t = ev.target as Element;
    const grip = layout ? (t.closest?.(".grip") as SVGElement | null) : null;
    // Dimensions move only outside layout editing, views and detail views only in it; notes move in both.
    const g = layout ? null : (t.closest?.(".dim") as HTMLElement | null);
    let hd = t.closest?.(".handle") as HTMLElement | null;
    if (hd && !layout && isBlock(hd.dataset.grp ?? "")) hd = null;
    let what: Grab | null = null;
    const info = g ? sheet.dims.find((d) => d.key === g.dataset.key) : undefined;
    const groupEls = (grps: string[]) => grps.flatMap((q) => [...preview.querySelectorAll(`[data-grp="${q}"]`)]);
    if (grip?.dataset.for) {
      const handle = handleOf(grip.dataset.for);
      if (handle?.scale) {
        const i = Number(grip.dataset.corner);
        const corner: V2 = [i & 1 ? handle.box.x1 : handle.box.x0, i & 2 ? handle.box.y1 : handle.box.y0];
        // The projected views grow and shrink together, about the middle of the group they form.
        const group = orthoOf(handle.grp) ? ORTHO.map((k) => handleOf(`view:${k}`)).filter((q): q is Handle => !!q) : [handle];
        const box = { x0: Math.min(...group.map((q) => q.box.x0)), y0: Math.min(...group.map((q) => q.box.y0)), x1: Math.max(...group.map((q) => q.box.x1)), y1: Math.max(...group.map((q) => q.box.y1)) };
        const pivot: V2 = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2];
        what = { kind: "size", hd: handle, corner, center: centerOf(handle), pivot, s0: handle.scale, s: handle.scale, els: groupEls(group.map((q) => q.grp)) };
      }
    } else if (g && info?.drag) what = { kind: "dim", info, els: [g] };
    else if (!g && hd?.dataset.grp) {
      const handle = handleOf(hd.dataset.grp);
      const all = ev.shiftKey && orthoOf(hd.dataset.grp) !== null;
      if (handle) what = { kind: "grp", hd: handle, all, els: groupEls(all ? ORTHO.map((k) => `view:${k}`) : [hd.dataset.grp]) };
    } else if (!g && zoom.k > 1) what = { kind: "pan", cx: zoom.cx, cy: zoom.cy };
    if (!what) return;
    grab = { what, x: ev.clientX, y: ev.clientY, d: [0, 0], id: ev.pointerId };
  });
  preview.addEventListener("pointermove", (ev) => {
    if (!grab || ev.pointerId !== grab.id) return;
    const ctm = svgEl()?.getScreenCTM();
    if (!ctm) return;
    const dxs = ev.clientX - grab.x;
    const dys = ev.clientY - grab.y;
    if (!dragged && Math.hypot(dxs, dys) < 4) return;
    if (!dragged) {
      dragged = true;
      preview.setPointerCapture(ev.pointerId);
      preview.classList.add("dragging");
    }
    // Screen pixels to sheet millimeters (the sheet's y runs up).
    let dx = dxs / ctm.a;
    let dy = -dys / ctm.d;
    const w = grab.what;
    if (w.kind === "pan") {
      zoom.cx = w.cx - dx;
      zoom.cy = w.cy + dy;
      applyZoom();
      return;
    }
    if (w.kind === "size") {
      const pt = svgPoint(ev.clientX, ev.clientY);
      if (!pt || !sheet) return;
      const r0 = Math.hypot(w.corner[0] - w.center[0], w.corner[1] - w.center[1]);
      const r = Math.hypot(pt.x - w.center[0], sheet.h - pt.y - w.center[1]);
      w.s = sizeStep(w.hd.grp, (w.s0 * r) / Math.max(r0, 1e-9));
      const k = w.s / w.s0;
      const cx = w.pivot[0];
      const cy = sheet.h - w.pivot[1];
      for (const el of w.els) el.setAttribute("transform", `translate(${num(cx)} ${num(cy)}) scale(${k}) translate(${num(-cx)} ${num(-cy)})`);
      status.classList.remove("warn");
      status.textContent = sizeText(w.hd.grp, w.s);
      return;
    }
    const drag = w.kind === "dim" ? w.info.drag : w.hd.drag;
    if (drag === "x") dy = 0;
    if (drag === "y") dx = 0;
    // A projected view dragged alone falls into line with the views it is projected from.
    const view = w.kind === "grp" && !w.all ? orthoOf(w.hd.grp) : null;
    if (view) [dx, dy] = snapView(view, dx, dy, 6 / ctm.a);
    grab.d = [dx, dy];
    for (const el of w.els) el.setAttribute("transform", `translate(${num(dx)} ${num(-dy)})`);
  });
  const endDrag = (ev: PointerEvent) => {
    if (!grab || ev.pointerId !== grab.id) return;
    const { what, d } = grab;
    grab = null;
    preview.classList.remove("dragging");
    if (!dragged) return;
    if (what.kind === "size") {
      if (what.s !== what.s0) commitSize(what);
      else refresh(0);
    } else if (what.kind !== "pan" && Math.hypot(d[0], d[1]) > 1e-6) commitMove(what, d);
    // The click that ends a drag is not a selection; a pan that ends on the sheet sends no click.
    setTimeout(() => (dragged = false), 0);
  };
  preview.addEventListener("pointerup", endDrag);
  preview.addEventListener("pointercancel", endDrag);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const plus = (a: V2 | undefined, d: V2): V2 => [r1((a?.[0] ?? 0) + d[0]), r1((a?.[1] ?? 0) + d[1])];
  const centerOf = (hd: Handle): V2 => [(hd.box.x0 + hd.box.x1) / 2, (hd.box.y0 + hd.box.y1) / 2];
  function commitMove(what: Exclude<Grab, { kind: "pan" } | { kind: "size" }>, d: V2) {
    change(() => {
      if (what.kind === "dim") {
        const { info } = what;
        const o = overrideOf(info.key);
        if (info.drag === "xy") o.at = plus(info.anchor, d);
        else o.offset = r1((o.offset ?? 0) + (info.out ?? 1) * (info.drag === "x" ? d[0] : d[1]));
        return;
      }
      const g = what.hd.grp;
      const view = orthoOf(g);
      if (view) {
        // Placed by the sheet, the isometric view, detail views and notes would follow the projected views; they
        // keep where they stand now.
        for (const hd of sheet?.handles ?? []) {
          const q = hd.grp;
          if (q === "view:iso") {
            st.moves.iso ??= plus(centerOf(hd), [0, 0]);
            if (hd.scale) st.scales.iso ??= hd.scale;
          }
          else if (q.startsWith("detail:") && st.details[Number(q.slice(7))]) st.details[Number(q.slice(7))].at ??= plus(centerOf(hd), [0, 0]);
          else if (q.startsWith("gdet:")) overrideOf(q).at ??= plus(centerOf(hd), [0, 0]);
          else if (q.startsWith("xs:") && st.sections[Number(q.slice(3))]) st.sections[Number(q.slice(3))].at ??= plus(centerOf(hd), [0, 0]);
          else if (q.startsWith("xa:") && st.auxViews[Number(q.slice(3))]) st.auxViews[Number(q.slice(3))].at ??= plus(centerOf(hd), [0, 0]);
          else if (q === "flat" && !st.flat?.at) st.flat = { ...st.flat, at: plus(centerOf(hd), [0, 0]) };
          else if (q.startsWith("note:") && st.notes[Number(q.slice(5))]) st.notes[Number(q.slice(5))].at ??= plus([hd.box.x0, hd.box.y1], [0, 0]);
          else if (q === "holetable" && st.holeTable) st.holeTable.at ??= plus([hd.box.x0, hd.box.y1], [0, 0]);
        }
        const carry = st.views.front && st.views.right;
        // A view carries only the views on its own sheet, and an enlarged view stands apart from the others; all the
        // views means those of the sheet shown.
        const apart = (a: Ortho, b: Ortho) => sheetOfView(a) !== sheetOfView(b) || bigScale(a) !== null || bigScale(b) !== null;
        const here = ORTHO.filter((k) => sheet?.handles.some((q) => q.grp === `view:${k}`));
        st.moves = what.all ? moveAll(st.moves, d, carry, apart, here) : moveAlone(st.moves, view, d, carry, apart);
      } else if (g === "view:iso") {
        // Sized by the sheet, the view would take the size of the corner it came from.
        st.moves.iso = plus(centerOf(what.hd), d);
        if (what.hd.scale) st.scales.iso ??= what.hd.scale;
      }
      else if (g.startsWith("detail:")) {
        const i = Number(g.slice(7));
        if (st.details[i]) st.details[i].at = plus(centerOf(what.hd), d);
      } else if (g.startsWith("finish:") || g.startsWith("gdtm:") || g.startsWith("flag:")) {
        const m = (g.startsWith("finish:") ? st.finishes : g.startsWith("flag:") ? st.flags : st.gdtMarks)[Number(g.slice(g.indexOf(":") + 1))];
        if (m) m.off = plus(m.off, d);
      } else if (g === "holetable") {
        if (st.holeTable) st.holeTable.at = plus([what.hd.box.x0, what.hd.box.y1], d);
      } else if (g.startsWith("gdet:")) overrideOf(g).at = plus(centerOf(what.hd), d);
      else if (g.startsWith("xs:") && st.sections[Number(g.slice(3))]) st.sections[Number(g.slice(3))].at = plus(centerOf(what.hd), d);
      else if (g.startsWith("xa:") && st.auxViews[Number(g.slice(3))]) st.auxViews[Number(g.slice(3))].at = plus(centerOf(what.hd), d);
      else if (g === "flat") st.flat = { ...st.flat, at: plus(centerOf(what.hd), d) };
      else if (g.startsWith("note:")) {
        const i = Number(g.slice(5));
        if (st.notes[i]) st.notes[i].at = plus([what.hd.box.x0, what.hd.box.y1], d);
      }
    });
  }

  /** A view or detail view (one added by hand, or one of a set of grooves): moved and resized only while the layout is edited. */
  const isBlock = (grp: string) => grp.startsWith("view:") || grp.startsWith("detail:") || grp.startsWith("gdet:") || grp.startsWith("xs:") || grp.startsWith("xa:") || grp === "flat";
  const orthoOf = (grp: string): Ortho | null => {
    const k = grp.startsWith("view:") ? (grp.slice(5) as Ortho) : null;
    return k && ORTHO.includes(k) ? k : null;
  };
  /**
   * Snap a drag of a projected view (dx, dy, paper mm) into line with the views drawn at its scale that it is
   * projected from: the top, front and bottom views in one column, the front, right, left and back views in one row.
   */
  const snapView = (name: Ortho, dx: number, dy: number, tol: number): V2 => {
    const f = sheet?.frames.find((q) => q.name === name);
    if (!sheet || !f) return [dx, dy];
    const others = sheet.frames.filter((q) => q.name !== name && Math.abs(q.s - f.s) < 1e-9);
    const plan = (n: string) => n === "top" || n === "bottom";
    const column = others.filter((q) => (plan(name) && q.name === "front") || (name === "front" && plan(q.name)));
    const row = plan(name) ? [] : others.filter((q) => !plan(q.name));
    const near = (cands: number[], v: number) => cands.reduce<number | null>((b, c) => (Math.abs(c - v) < tol && (b === null || Math.abs(c - v) < Math.abs(b - v)) ? c : b), null);
    const x = near(column.map((q) => q.x), f.x + dx);
    const y = near(row.map((q) => q.y), f.y + dy);
    return [x === null ? dx : x - f.x, y === null ? dy : y - f.y];
  };
  const DETAIL_K = [2, 3, 4, 5, 10];
  // The steps of a resize of the projected views: the standard scales.
  const VIEW_STEPS = SCALES;
  /**
   * The scale a resize settles on: a standard scale for a projected view, a listed enlargement for a detail view
   * (as a scale of the paper), any scale to three figures for the isometric view.
   */
  const sizeStep = (grp: string, raw: number): number => {
    if (grp === "view:iso") return Number(Math.min(20, Math.max(0.01, raw)).toPrecision(3));
    const s = sheet?.scale ?? 1;
    const list = grp.startsWith("detail:") ? DETAIL_K.map((k) => k * s) : VIEW_STEPS;
    return list.reduce((b, c) => (Math.abs(Math.log(c / raw)) < Math.abs(Math.log(b / raw)) ? c : b));
  };
  const ratio = (v: number) => (v >= 1 ? `${Number(v.toFixed(2))}:1` : `1:${Number((1 / v).toFixed(2))}`);
  const sizeText = (grp: string, v: number): string => {
    if (grp === "view:iso") return `Isometric view ${ratio(v)}`;
    if (grp.startsWith("detail:")) return `Detail ${DETAIL_LETTERS[Number(grp.slice(7))] ?? ""} ${ratio(v)}, ${Math.round(v / (sheet?.scale ?? 1))} times`;
    if (grp === "flat") return `Flat pattern ${scaleLabel(v)}`;
    const view = orthoOf(grp);
    if (view && ownScale(view)) return v > (sheet?.scale ?? 1) * (1 + 1e-9) ? `${VIEW_NAMES.find(([q]) => q === view)?.[1] ?? ""} view ${scaleLabel(v)}` : "Back in projection, at the sheet scale";
    return `Projected views ${scaleLabel(v)}`;
  };
  function commitSize(w: Extract<Grab, { kind: "size" }>) {
    const g = w.hd.grp;
    change(() => {
      // An enlarged view resized keeps a scale of its own, or goes back into projection at the sheet scale. Another
      // projected view resized resizes them all: the scale of the sheet changes.
      const view = orthoOf(g);
      if (view && ownScale(view)) {
        st.viewScales[view as BigView] = w.s > (sheet?.scale ?? 1) * (1 + 1e-9) ? w.s : 0;
        if (w.s <= (sheet?.scale ?? 1) * (1 + 1e-9)) delete st.moves[view];
      } else if (view) {
        st.scale = w.s;
        for (const k of ORTHO) delete st.scales[k];
      } else if (g === "view:iso") {
        st.scales.iso = w.s;
        st.moves.iso ??= plus(w.center, [0, 0]);
      } else if (g === "flat") {
        st.flat = { ...st.flat, scale: w.s, at: st.flat?.at ?? plus(w.center, [0, 0]) };
      } else if (g.startsWith("detail:")) {
        const d = st.details[Number(g.slice(7))];
        if (d) {
          d.k = Math.round(w.s / (sheet?.scale ?? 1));
          d.at ??= plus(w.center, [0, 0]);
        }
      }
    });
    if (g.startsWith("detail:")) build();
  }

  // ----- the scale slider -----
  const LOG_MAX = Math.log10(20);
  /** A scale from the slider, to three figures in the ratio it prints as (1:1.73, 2.45:1), within 1:20 to 20:1. */
  const fineScale = (s: number): number => {
    const c = Math.min(20, Math.max(1 / 20, s));
    // Within 1.5% of a standard scale, the slider takes the standard one.
    const std = SCALES.find((q) => Math.abs(Math.log(q / c)) < 0.015);
    if (std) return std;
    return c >= 1 ? Number(c.toPrecision(3)) : 1 / Number((1 / c).toPrecision(3));
  };
  const isStd = (s: number) => SCALES.some((q) => Math.abs(q / s - 1) < 1e-9);
  /** Auto, the standard scales, and the scale of the sheet when it lies between two of them. */
  const scaleOptions = () => {
    const opts = STD_SCALES.map((q) => ({ v: String(q.v), label: q.label }));
    if (typeof st.scale === "number" && !isStd(st.scale)) {
      const s = st.scale;
      const at = STD_SCALES.findIndex((q) => q.v < s);
      opts.splice(at < 0 ? opts.length : at, 0, { v: String(s), label: scaleLabel(s) });
    }
    return [{ v: "auto", label: "Auto" }, ...opts];
  };
  /** The Scale menu and the slider show the scale of the sheet; under Auto the slider sits at the scale it took. */
  function syncScale() {
    const menu = side.querySelector("#dd-scale") as HTMLSelectElement | null;
    if (menu) {
      const opts = scaleOptions();
      if (menu.options.length !== opts.length || opts.some((o, i) => menu.options[i].value !== o.v)) menu.replaceChildren(...opts.map((o) => h("option", { value: o.v }, o.label)));
      menu.value = String(st.scale);
    }
    const slider = side.querySelector("#dd-scaleslider") as HTMLInputElement | null;
    const s = typeof st.scale === "number" ? st.scale : sheet?.scale;
    if (slider && s && document.activeElement !== slider) slider.value = String(Math.log10(s));
  }
  /** While the slider moves, the projected views grow and shrink on the sheet about the middle of their group. */
  const slideTo = (s: number) => {
    if (!sheet) return;
    const group = ORTHO.map((k) => handleOf(`view:${k}`)).filter((q): q is Handle => !!q);
    if (!group.length) return;
    const x0 = Math.min(...group.map((q) => q.box.x0));
    const x1 = Math.max(...group.map((q) => q.box.x1));
    const y0 = Math.min(...group.map((q) => q.box.y0));
    const y1 = Math.max(...group.map((q) => q.box.y1));
    const cx = (x0 + x1) / 2;
    const cy = sheet.h - (y0 + y1) / 2;
    const k = s / sheet.scale;
    for (const el of group.flatMap((q) => [...preview.querySelectorAll(`[data-grp="${q.grp}"]`)])) el.setAttribute("transform", `translate(${num(cx)} ${num(cy)}) scale(${k}) translate(${num(-cx)} ${num(-cy)})`);
    status.classList.remove("warn");
    status.textContent = sizeText("view:front", s);
  };
  const scaleSlider = () => {
    const el = h("input", {
      id: "dd-scaleslider",
      type: "range",
      min: String(-LOG_MAX),
      max: String(LOG_MAX),
      step: "0.004",
      title: "Any scale from 1:20 to 20:1 for the projected views",
      oninput: () => slideTo(fineScale(10 ** Number(el.value))),
      onchange: () => {
        const s = fineScale(10 ** Number(el.value));
        change(() => {
          st.scale = s;
          for (const k of ORTHO) delete st.scales[k];
        });
      },
    }) as HTMLInputElement;
    const s = typeof st.scale === "number" ? st.scale : sheet?.scale;
    if (s) el.value = String(Math.log10(s));
    return el;
  };

  // ----- control builders -----
  /**
   * A group of the panel under a heading that folds it away. The groups folded are kept between drawings (all start
   * open).
   */
  const fold = (key: string, title: string, ...kids: (Node | string | null | undefined)[]) => {
    const el = h("details", { class: "ddlg-fold", "data-fold": key }, h("summary", {}, title), ...kids.filter((k): k is Node | string => k != null)) as HTMLDetailsElement;
    el.open = !foldedGroups.has(key);
    el.addEventListener("toggle", () => {
      if (el.open) foldedGroups.delete(key);
      else foldedGroups.add(key);
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify([...foldedGroups]));
      } catch {
        // A browser that keeps no storage forgets the folds when the window closes.
      }
    });
    return el;
  };
  /** An advanced group inside a group: folded until the user opens it, and then kept open. */
  const advanced = (key: string, title: string, ...kids: (Node | string | null | undefined)[]) => {
    const el = h("details", { class: "ddlg-fold ddlg-adv", "data-fold": key }, h("summary", {}, title), ...kids.filter((k): k is Node | string => k != null)) as HTMLDetailsElement;
    el.open = openedGroups.has(key);
    el.addEventListener("toggle", () => {
      if (el.open) openedGroups.add(key);
      else openedGroups.delete(key);
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify([...openedGroups]));
      } catch {
        // A browser that keeps no storage forgets the folds when the window closes.
      }
    });
    return el;
  };
  /** A heading within a group. */
  const sub = (title: string, note?: string) => [h("h5", {}, title), ...(note ? [h("div", { class: "note explain" }, note)] : [])];
  const seg = <T extends string | number | boolean>(options: { v: T; label: string }[], get: () => T, set: (v: T) => void, id?: string) => {
    const box = h("div", { class: "seg", id });
    const paint = () => [...box.children].forEach((b, i) => b.classList.toggle("on", options[i].v === get()));
    options.forEach((o) => box.append(h("button", { type: "button", "data-v": String(o.v), onclick: () => { set(o.v); paint(); } }, o.label)));
    paint();
    return box;
  };
  const row = (label: string, ...ctl: (Node | string)[]) => h("div", { class: "ddlg-row" }, h("label", {}, label), ...ctl);
  const select = (id: string, options: { v: string; label: string }[], value: string, set: (v: string) => void) => {
    const el = h("select", { id, onchange: () => set(el.value) }, ...options.map((o) => h("option", { value: o.v, selected: o.v === value }, o.label)));
    return el;
  };
  const text = (id: string, value: string, set: (v: string) => void, cls = "") => {
    const el = h("input", { id, type: "text", class: cls, value, spellcheck: false, oninput: () => set(el.value) });
    return el;
  };
  /** A text box that grows with its lines, from `rows` lines up to twelve; `label` names the box for a screen reader. */
  const area = (id: string, value: string, set: (v: string) => void, rows = 3, label?: string, placeholder?: string) => {
    const el = h("textarea", { id, rows, spellcheck: false, placeholder, "aria-label": label, oninput: () => { fit(); set(el.value); } }) as HTMLTextAreaElement;
    const fit = () => {
      el.rows = Math.min(12, Math.max(rows, el.value.split("\n").length));
      // A long line wraps: the box grows until the text fits, once the box is shown.
      while (el.rows < 12 && el.clientHeight && el.scrollHeight > el.clientHeight) el.rows++;
    };
    el.value = value;
    fit();
    requestAnimationFrame(fit);
    return el;
  };
  const moved = () => Object.keys(st.moves).length > 0 || Object.keys(st.scales).length > 0 || Object.keys(st.viewScales).length > 0 || st.details.some((d) => d.at) || st.sections.some((q) => q.at) || st.auxViews.some((q) => q.at) || st.notes.some((n) => n.at) || !!st.holeTable?.at || st.finishes.some((m) => m.off) || st.gdtMarks.some((m) => m.off) || st.flags.some((m) => m.off) || Object.values(st.overrides).some((o) => o.offset || o.at);
  const resetPositions = () => {
    change(() => {
      st.moves = {};
      st.scales = {};
      st.viewScales = {};
      for (const d of st.details) delete d.at;
      for (const q of [...st.sections, ...st.auxViews]) delete q.at;
      for (const n of st.notes) delete n.at;
      if (st.holeTable) delete st.holeTable.at;
      for (const m of [...st.finishes, ...st.gdtMarks, ...st.flags]) delete m.off;
      for (const key of Object.keys(st.overrides)) {
        delete st.overrides[key].offset;
        delete st.overrides[key].at;
        tidy(key);
      }
    });
    build();
  };
  /** Put the settings `next` in place of those of `into`, keeping the object (the dialog holds it). */
  const replaceSettings = (into: DrawingSettings, next: DrawingSettings) => {
    for (const k of Object.keys(into)) delete (into as any)[k];
    Object.assign(into, next);
  };
  /**
   * Reset drawing: every setting goes back to that of a new drawing, after a warning that asks to confirm. The title
   * block keeps the name of the drafter, the part number, the revisions and the units. With `all`, the drawing of the
   * assembly and the drawings saved with its parts, whichever of them is shown.
   */
  const resetDrawing = (all = false) => {
    change(() => {
      if (all && root.partDrawings) {
        root.partDrawings.reset();
        if (host !== root) {
          replaceSettings(rootSt, resetDrawingOf(root.fresh?.() ?? drawingOf(), rootSt));
          root.save(JSON.parse(JSON.stringify(rootSt)));
          const saved = host.settings();
          replaceSettings(st, drawingOf(saved ? JSON.parse(JSON.stringify(saved)) : undefined));
          return;
        }
      }
      replaceSettings(st, resetDrawingOf(host.fresh?.() ?? drawingOf(), st));
    });
    selected = null;
    noteSel = null;
    build();
  };
  /** The warning shown in place of the Reset drawing button until the reset is confirmed or canceled. */
  const askReset = (btn: HTMLElement) => {
    const nParts = root.partDrawings?.count() ?? 0;
    const ask = h("div", { class: "ddlg-confirm", id: "dd-resetask", role: "alertdialog", "aria-label": "Reset the drawing" },
      h("div", { class: "ddlg-confirm-msg" },
        h("span", { class: "ddlg-confirm-icon", html: ICONS.warn }),
        h("span", {},
          h("b", {}, "Are you sure? "),
          "The settings of this drawing go back to those of a new drawing. The drafter, part number, revisions and units are kept.",
          nParts ? ` Reset all does the same to the assembly drawing and to ${nParts === 1 ? "the one part drawing" : `all ${nParts} part drawings`}, which each part also shows in the drawing window of the part.` : "",
        ),
      ),
      h("div", { class: "ddlg-btns" },
        h("button", { type: "button", class: "btn", id: "dd-resetno", onclick: () => { ask.remove(); btn.hidden = false; btn.focus(); } }, "Cancel"),
        h("button", { type: "button", class: "btn danger", id: "dd-resetyes", onclick: () => resetDrawing() }, host === root ? "Reset drawing" : "Reset this part"),
        nParts ? h("button", { type: "button", class: "btn danger", id: "dd-resetallyes", title: "Reset the drawing of the assembly and the drawings saved with the parts", onclick: () => resetDrawing(true) }, "Reset all") : null,
      ),
    );
    btn.hidden = true;
    btn.parentElement!.after(ask);
    (ask.querySelector("#dd-resetno") as HTMLButtonElement).focus();
  };
  const toggle = (id: string, label: string, get: () => boolean, set: (v: boolean) => void) => {
    const el = h("label", { class: "check" }, h("input", { id, type: "checkbox", checked: get(), onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label);
    return el;
  };
  /** A view turned on or off by hand: the drawing's views are chosen. */
  const viewToggle = (id: string, label: string, k: keyof DrawingSettings["views"]) =>
    toggle(id, label, () => st.views[k], (v) => change(() => {
      st.autoViews = false;
      st.views[k] = v;
    }));

  // ----- selected dimension -----
  const overrideOf = (key: string): DimOverride => (st.overrides[key] ??= {});
  const tidy = (key: string) => {
    const o = st.overrides[key];
    if (o && !o.hidden && !o.tol && !o.fit && !o.thread && !o.prefix && !o.suffix && !o.offset && !o.at && !o.radius && o.dp === undefined) delete st.overrides[key];
  };
  const numOf = (v: string): number | null => {
    const n = Number(v.replace(/^\+/, ""));
    return v.trim() !== "" && Number.isFinite(n) ? n : null;
  };
  let renderedSig = "";
  function renderSelected(force = true) {
    const info = allDims().find((d) => d.key === selected);
    const sig = `${selected}|${info ? 1 : 0}`;
    if (!force && sig === renderedSig) {
      const t = selBox.querySelector("#drawseltext");
      if (t && info) t.textContent = info.text;
      return;
    }
    renderedSig = sig;
    selBox.replaceChildren(h("h5", {}, "Selected dimension"));
    if (!selected || !info) {
      selBox.append(h("div", { class: "note" }, "None"));
      return;
    }
    const key = selected;
    const o = st.overrides[key] ?? {};
    selBox.append(h("div", { class: "ddlg-sel" }, h("b", { id: "drawseltext" }, info.text), h("span", {}, info.desc)));
    // A datum feature symbol has no value of its own: its tolerances are those of the sheet (Geometric tolerancing).
    // The detail of a set of grooves has none either; hidden, its angles go back to the view.
    if (key.startsWith("datum:") || key.startsWith("gdet:") || key.startsWith("balloon:")) {
      selBox.append(
        h("button", { type: "button", class: "btn", id: "dd-hide", onclick: () => { change(() => (overrideOf(key).hidden = true)); selected = null; renderSelected(); } }, "Hide"),
        h("button", { type: "button", class: "btn", id: "dd-reset", onclick: () => { change(() => delete st.overrides[key]); renderSelected(); } }, "Reset"),
      );
      return;
    }
    const tolBox = h("div", { class: "ddlg-tol" });
    const paintTol = () => {
      const t = st.overrides[key]?.tol;
      const fit = st.overrides[key]?.fit;
      tolBox.replaceChildren();
      if (fit) {
        tolBox.append(row("Class", select("dd-fit", FIT_CLASSES.map((c) => ({ v: c, label: c })), fit, (v) => change(() => (overrideOf(key).fit = v)))));
      } else if (t && "sym" in t) {
        tolBox.append(row("Plus or minus (mm)", text("dd-sym", String(t.sym), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { sym: Math.abs(n) })); }, "short")));
      } else if (t) {
        tolBox.append(
          row("Upper limit (mm)", text("dd-upper", String(t.upper), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { upper: n, lower: (overrideOf(key).tol as any)?.lower ?? 0 })); }, "short")),
          row("Lower limit (mm)", text("dd-lower", String(t.lower), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { upper: (overrideOf(key).tol as any)?.upper ?? 0, lower: n })); }, "short")),
        );
      }
    };
    selBox.append(
      h("button", { type: "button", class: "btn", id: "dd-hide", onclick: () => { change(() => (overrideOf(key).hidden = true)); selected = null; renderSelected(); } }, "Hide"),
      row("Tolerance", seg([{ v: "none", label: "None" }, { v: "sym", label: "±" }, { v: "lim", label: "Limits" }, { v: "fit", label: "Fit" }], () => tolKind2(key), (v) => {
        change(() => {
          const ov = overrideOf(key);
          delete ov.fit;
          if (v === "none") delete ov.tol;
          else if (v === "sym") ov.tol = { sym: 0.1 };
          else if (v === "lim") ov.tol = { upper: 0.1, lower: -0.1 };
          else {
            delete ov.tol;
            ov.fit = "H7";
          }
          tidy(key);
        });
        paintTol();
      }, "dd-tolkind")),
      tolBox,
      row("Decimal places", select("dd-dimdp", [{ v: "", label: "Sheet" }, ...decimalOptions()], o.dp === undefined ? "" : String(o.dp), (v) => change(() => { if (v === "") delete overrideOf(key).dp; else overrideOf(key).dp = Number(v); tidy(key); }))),
      ...(key.startsWith("bc:") ? [row("Given as", seg([{ v: "dia", label: "Diameter" }, { v: "rad", label: "Radius" }], () => (st.overrides[key]?.radius ? "rad" : "dia"), (v) => { change(() => { if (v === "rad") overrideOf(key).radius = true; else delete overrideOf(key).radius; tidy(key); }); }, "dd-bcradius"))] : []),
      ...(key.startsWith("dia:") ? [row("Thread", threadField(key, o.thread ?? ""))] : []),
      row("Prefix", text("dd-prefix", o.prefix ?? "", (v) => change(() => { if (v) overrideOf(key).prefix = v; else delete overrideOf(key).prefix; tidy(key); }), "wide")),
      row("Suffix", text("dd-suffix", o.suffix ?? "", (v) => change(() => { if (v) overrideOf(key).suffix = v; else delete overrideOf(key).suffix; tidy(key); }), "wide")),
      h("button", { type: "button", class: "btn", id: "dd-reset", onclick: () => { change(() => delete st.overrides[key]); renderSelected(); } }, "Reset"),
    );
    paintTol();
  }
  const tolKind2 = (key: string): string => {
    if (st.overrides[key]?.fit) return "fit";
    const t = st.overrides[key]?.tol;
    return t ? ("sym" in t ? "sym" : "lim") : "none";
  };
  // A thread for a diameter callout: typed, or picked from the tapped sizes of the hole standards.
  const threadField = (key: string, value: string) => {
    const el = text("dd-thread", value, (v) => change(() => { if (v.trim()) overrideOf(key).thread = v; else delete overrideOf(key).thread; tidy(key); }), "wide");
    el.setAttribute("list", "dd-threads");
    return h("span", {}, el, h("datalist", { id: "dd-threads" }, ...THREAD_NAMES.map((n) => h("option", { value: n }))));
  };

  function renderHidden() {
    hiddenBox.replaceChildren(h("h5", {}, "Hidden dimensions"));
    const list: DimInfo[] = whole?.hiddenDims ?? [];
    if (!list.length) {
      hiddenBox.append(h("div", { class: "note" }, "No dimensions are hidden."));
      return;
    }
    for (const d of list) {
      hiddenBox.append(
        h("div", { class: "ddlg-hid", "data-key": d.key }, h("span", {}, `${d.text}, ${d.desc}`), h("button", { type: "button", class: "btn", onclick: () => {
          change(() => { delete overrideOf(d.key).hidden; tidy(d.key); });
          selected = d.key;
        } }, "Show")),
      );
    }
  }

  // ----- check -----
  const checkBtn = h("button", { type: "button", class: "btn", id: "dd-check", title: "Find the features of the part that the drawing does not call out", onclick: () => { runCheck(0); side.scrollTop = 0; } }, "Check");
  checkBtn.hidden = !host.check;
  const runCheck = (delay: number) => {
    if (!host.check) return;
    clearTimeout(checkTimer);
    checkTimer = window.setTimeout(async () => {
      const mine = ++checkSeq;
      checkBtn.disabled = true;
      try {
        const r = await host.check!(JSON.parse(JSON.stringify(st)));
        if (mine !== checkSeq) return;
        checked = r;
        renderCheck();
      } catch (err: any) {
        if (mine !== checkSeq) return;
        checked = null;
        checkBox.hidden = false;
        checkBox.replaceChildren(h("h4", {}, "Check"), h("div", { class: "ddlg-checkres warn" }, String(err?.message ?? err)));
      } finally {
        if (mine === checkSeq) checkBtn.disabled = false;
      }
    }, delay);
  };
  const applyFix = (row: CheckRow) => {
    const f = row.fix!;
    if (f.addSheet) return addSheet();
    change(() => {
      if (f.show) {
        delete overrideOf(f.show).hidden;
        tidy(f.show);
      }
      if (f.views) {
        st.autoViews = false;
        Object.assign(st.views, f.views);
      }
      if (f.section) {
        st.section = true;
        st.sectionAxis = f.section;
      }
      if (f.detail) st.details.push(f.detail);
      if (f.addSection) st.sections.push({ ...f.addSection });
      if (f.sheet) {
        st.scale = sheet?.scale ?? st.scale;
        st.sheet = f.sheet;
      }
    });
    if (f.views || f.section || f.sheet || f.addSection) build();
  };
  const renderCheck = () => {
    const r = checked;
    checkBox.hidden = !r;
    if (!r) {
      checkBox.replaceChildren();
      return;
    }
    const n = r.rows.length;
    checkBox.replaceChildren(
      h("h4", {}, "Check"),
      h("div", { id: "dd-checkres", class: n ? "ddlg-checkres warn" : "ddlg-checkres" }, n ? `${n} ${n === 1 ? "item" : "items"} not called out` : "Each feature is called out"),
      ...r.rows.map((q) => h("div", { class: "ddlg-hid", "data-check": q.id }, h("span", {}, q.text, q.hint ? h("small", { class: "check-hint" }, q.hint) : null), q.fix ? h("button", { type: "button", class: "btn", onclick: () => applyFix(q) }, q.fix.label) : null)),
      ...(r.notChecked ? [h("div", { class: "note", title: "Faces sloped to all three axes, the faces of a profile sloped many ways, and curved faces other than holes, bosses and rounded edges" }, `${r.notChecked} ${r.notChecked === 1 ? "face" : "faces"} not checked`)] : []),
      h("div", { class: "ddlg-btns" }, h("button", { type: "button", class: "btn", id: "dd-checkdone", onclick: () => closeCheck() }, "Done")),
    );
  };
  const closeCheck = () => {
    checkSeq++;
    clearTimeout(checkTimer);
    checked = null;
    checkBtn.disabled = false;
    renderCheck();
  };

  // ----- controls -----
  const side = h("aside", { class: "ddlg-side" });
  // The explanations in the panel show only while the "i" button in the header is on.
  const explainBtn = explainButton("drawing", side);
  scrollHint(side);
  /** The part's own material first (or None), then None when the part has one, then the library. */
  const materialOptions = () => {
    const own = host.partMaterial();
    return [{ v: "", label: own ?? "None" }, ...(own ? [{ v: "none", label: "None" }] : []), ...host.materials().filter((m) => m !== own).map((m) => ({ v: m, label: m }))];
  };
  /** A class of decimals as the tolerance block names it: X.XX in millimeters, .XX in inches. */
  const classLabel = (d: number) => (st.units === "inch" ? "" : "X") + (d ? "." + "X".repeat(d) : "");
  /** The choices of decimals: the classes of the tolerance block with their tolerances, or 0 to 4. */
  const decimalOptions = () =>
    st.tolStyle === "block"
      ? TOL_CLASSES[st.units].map((d, i) => {
          const t = st.tolBlock[st.units][i];
          return { v: String(d), label: t > 0 ? `${classLabel(d)} \u00b1${t.toFixed(Math.max(d, (String(t).split(".")[1] ?? "").length))}` : classLabel(d) };
        })
      : [0, 1, 2, 3, 4].map((n) => ({ v: String(n), label: String(n) }));
  const UNIT_NOTES = { mm: "ALL DIMENSIONS ARE IN MILLIMETERS.", inch: "ALL DIMENSIONS ARE IN INCHES." };
  const setUnits = (u: DrawingSettings["units"]) =>
    change(() => {
      const was = st.units;
      const ctxWas = noteContext();
      st.units = u;
      // The default class follows the units, and so does the note that names them.
      if (st.tolStyle === "block" && !TOL_CLASSES[u].includes(st.decimals)) st.decimals = u === "inch" ? 3 : 1;
      st.generalNotes = st.generalNotes
        .split("\n")
        .map((t) => (t.trim().toUpperCase() === UNIT_NOTES[was] ? UNIT_NOTES[u] : t))
        .join("\n");
      // A common note from the menu follows the units too.
      st.generalNotes = convertNotes(st.generalNotes, ctxWas, noteContext());
      // The general tolerance follows the units while it is the default: ±0.1 mm becomes ±.005 in.
      if (st.tolerance.trim().toUpperCase() === TOL_NOTE_DEFAULT[was].toUpperCase()) st.tolerance = TOL_NOTE_DEFAULT[u];
    });
  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  /** The part number, revision, material and units that the menu of common notes fills in. */
  const noteContext = (): NoteContext => ({
    units: st.units,
    partNumber: st.number,
    revision: st.revision || st.revisions[st.revisions.length - 1]?.rev || "",
    material: asmItems ? "" : st.material === "none" ? "" : st.material || host.partMaterial() || "",
  });
  /** The menu of common notes: a choice adds the note to the general notes, and a note already there is disabled. */
  const noteMenu = () => {
    const ctx = noteContext();
    const el = h("select", { id: "dd-notemenu", title: "Adds a common note to the general notes; the note can be edited afterward", onchange: () => {
      const text = el.value;
      if (!text) return;
      change(() => (st.generalNotes = addNote(st.generalNotes, text)));
      build();
    } },
    h("option", { value: "" }, "Add a common note..."),
    ...commonNotes(ctx).map((g) => h("optgroup", { label: g.group },
      ...g.notes.map((n) => h("option", { value: n.text, "data-note-id": n.id, disabled: hasNote(st.generalNotes, n.text) }, n.label)))));
    return el as HTMLSelectElement;
  };
  /** Disables the choices of the menu whose note is already in the general notes (after the text was typed). */
  const refreshNoteMenu = () => {
    for (const o of side.querySelectorAll<HTMLOptionElement>("#dd-notemenu option[data-note-id]")) o.disabled = hasNote(st.generalNotes, o.value);
  };
  const nextRev = () => nextRevision(st.revisions[st.revisions.length - 1]?.rev ?? "");
  /** The tolerances of geometric tolerancing, shown in the drawing's units and kept in millimeters; an empty field is 0. */
  const gdtRows = () => {
    const inch = st.units === "inch";
    const u = inch ? "in" : "mm";
    const show = (mm: number) => (mm > 0 ? num(inch ? mm / 25.4 : mm) : "");
    const field = (id: string, label: string, get: () => number, set: (mm: number) => void, zero: boolean) =>
      row(`${label} (${u})`, text(id, show(get()), (v) => {
        const n = v.trim() === "" && zero ? 0 : numOf(v);
        if (n !== null && (n > 0 || (zero && n === 0))) change(() => set(inch ? n * 25.4 : n));
      }, "short"));
    return [
      field("dd-gdtpos", "Hole position \u00d8", () => st.gdtPosition, (mm) => (st.gdtPosition = mm), false),
      field("dd-gdtform", "Datum flatness, squareness", () => st.gdtForm, (mm) => (st.gdtForm = mm), true),
      field("dd-gdtprof", "Profile of all surfaces", () => st.gdtProfile, (mm) => (st.gdtProfile = mm), true),
    ];
  };
  // ----- sheets -----
  /** The sheet a view stands on as last laid out, from 1, or 0 when it is not drawn. */
  const sheetOfView = (v: SheetView): number => sheetList().findIndex((q) => q.handles.some((hd) => hd.grp === `view:${v}`)) + 1;
  const VIEW_NAMES: [SheetView, string][] = [["front", "Front"], ["top", "Top"], ["right", "Right"], ["left", "Left"], ["back", "Back"], ["bottom", "Bottom"], ["iso", "Isometric"]];
  const sheetChoices = () => Array.from({ length: st.sheetCount }, (_, i) => ({ v: String(i + 1), label: `Sheet ${i + 1}` }));
  // ----- the scale of each view -----
  /** The scale of a projected view drawn apart at a scale of its own, as last laid out; null in projection. */
  const bigScale = (v: Ortho): number | null => {
    for (const q of sheetList()) {
      const f = q.frames.find((fr) => fr.name === v);
      if (f) return Math.abs(f.s / q.scale - 1) > 1e-9 ? f.s : null;
    }
    return null;
  };
  /** A view with a scale of its own: enlarged by the layout, or given a scale by hand. */
  const ownScale = (v: Ortho): boolean => v !== "front" && (bigScale(v) !== null || (st.viewScales[v as BigView] ?? 0) > 0);
  /**
   * The sheet and the scale of each view, in one table under the view boxes. The Sheet column shows on a drawing of
   * more than one sheet; the Scale column, once a projected view is enlarged or given a scale, has a menu for each
   * projected view but the front and the section: Auto, the sheet scale (in projection), or a larger standard scale.
   */
  let vscaleSig = "";
  function fillViewScales() {
    const sec = st.section ? (st.sectionAxis === "y" ? "front" : st.sectionAxis === "x" ? "right" : "top") : null;
    const scaled = VIEW_NAMES.filter(([v]) => v !== "front" && v !== "iso" && v !== sec && st.views[v]) as [BigView, string][];
    const s = sheet?.scale ?? 1;
    const showScale = scaled.some(([v]) => bigScale(v) !== null || st.viewScales[v] !== undefined);
    const showSheet = st.sheetCount > 1;
    const larger = SCALES.filter((q) => q > s * (1 + 1e-9)).reverse();
    const scaleMenu = (v: BigView) => {
      const big = bigScale(v);
      const cur = st.viewScales[v];
      const opts = [{ v: "auto", label: `Auto (${scaleLabel(big ?? s)})` }, { v: "0", label: `Sheet (${scaleLabel(s)})` }, ...larger.map((q) => ({ v: String(q), label: scaleLabel(q) }))];
      if (cur !== undefined && !opts.some((o) => o.v === String(cur))) opts.push({ v: String(cur), label: scaleLabel(cur) });
      return { opts, value: cur === undefined ? "auto" : String(cur) };
    };
    const rows = VIEW_NAMES.filter(([v]) => st.views[v])
      .map(([v, name]) => ({
        v,
        name,
        sheet: showSheet ? String(st.onSheet[v] ?? "auto") : null,
        scale: showScale && scaled.some(([q]) => q === v) ? scaleMenu(v as BigView) : null,
      }))
      .filter((r) => r.sheet !== null || r.scale !== null);
    const sig = JSON.stringify([rows, st.sheetCount]);
    if (sig === vscaleSig) return;
    vscaleSig = sig;
    vscaleBox.classList.toggle("two", showSheet && showScale);
    vscaleBox.replaceChildren(
      ...(rows.length ? [h("span", {}), ...(showSheet ? [h("span", { class: "ddlg-vhead" }, "Sheet")] : []), ...(showScale ? [h("span", { class: "ddlg-vhead" }, "Scale")] : [])] : []),
      ...rows.flatMap((r) => [
        h("label", {}, r.name),
        ...(showSheet ? [select(`dd-on-${r.v}`, [{ v: "auto", label: autoLabel(r.v) }, ...sheetChoices()], r.sheet!, (to) => putOnSheet(r.v, to))] : []),
        ...(showScale
          ? [r.scale
              ? select(`dd-vscale-${r.v}`, r.scale.opts, r.scale.value, (to) => change(() => {
                  const b = r.v as BigView;
                  if (to === "auto") delete st.viewScales[b];
                  else st.viewScales[b] = Number(to);
                  // Into or out of projection, a view moved by hand starts again where the layout puts it.
                  delete st.moves[b];
                }))
              : h("span", {})]
          : []),
      ]),
    );
  }
  /** "Auto" names the sheet the layout put the view on. */
  const autoLabel = (v: SheetView) => (sheetOfView(v) ? `Auto (sheet ${sheetOfView(v)})` : "Auto");
  /** After a layout, the Auto entries of the view menus name the sheets the views went on. */
  function syncSheets() {
    for (const [v] of VIEW_NAMES) {
      const menu = side.querySelector(`#dd-on-${v}`) as HTMLSelectElement | null;
      if (menu?.options[0]) menu.options[0].textContent = autoLabel(v);
    }
  }
  const addSheet = () => {
    if (st.sheetCount >= MAX_SHEETS) return;
    change(() => (st.sheetCount = Math.min(MAX_SHEETS, Math.max(1, st.sheetCount) + 1)));
    // The preview shows the new sheet once it is laid out.
    pageNo = st.sheetCount - 1;
    build();
  };
  /** Remove the last sheet: what was put on it goes back where the layout puts it. */
  const removeSheet = () => {
    if (st.sheetCount <= 1) return;
    change(() => {
      st.sheetCount = Math.max(1, st.sheetCount - 1);
      for (const [v] of VIEW_NAMES) if ((st.onSheet[v] ?? 0) > st.sheetCount) delete st.onSheet[v];
      for (const q of [...st.details, ...st.sections, ...st.auxViews, ...st.notes]) {
        if ((q.sheet ?? 0) <= st.sheetCount) continue;
        delete q.sheet;
        delete q.at;
      }
    });
    pageNo = Math.min(pageNo, st.sheetCount - 1);
    build();
  };
  /** Put a view on a sheet, or let the layout choose ("auto"); the view goes where the arrangement of the sheet puts it. */
  const putOnSheet = (v: SheetView, to: string) => {
    change(() => {
      if (to === "auto") delete st.onSheet[v];
      else st.onSheet[v] = Number(to);
      delete st.moves[v];
    });
    // The preview follows the view to its sheet.
    if (to !== "auto") pageNo = Number(to) - 1;
  };
  /** The part number, the description or the quantity of an item set on the drawing; empty takes the item's own. */
  const setItem = (part: string, k: "number" | "name" | "qty", v: string) =>
    change(() => {
      const all = (st.items ??= {});
      const e = (all[part] ??= {});
      if (v.trim()) e[k] = v;
      else delete e[k];
      if (!Object.keys(e).length) delete all[part];
      if (!Object.keys(all).length) delete st.items;
    });
  const itemField = (id: string, value: string, placeholder: string, set: (v: string) => void) => {
    const el = text(id, value, set, "wide") as HTMLInputElement;
    el.placeholder = placeholder;
    return el;
  };
  let asmItems = !!host.items;
  /** The flat pattern view of a sheet metal part: on or off, its sheet and its scale; or why the part has none. */
  const flatRows = () => {
    const f = whole?.flat;
    if (!f) return [];
    if (f.error) return [h("div", { class: "note", id: "dd-flatnote" }, `No flat pattern: ${f.error}.`)];
    const setFlat = (edit: (q: FlatViewSettings) => void) => change(() => {
      const q: FlatViewSettings = { ...st.flat };
      edit(q);
      if (Object.keys(q).length) st.flat = q;
      else delete st.flat;
    });
    return [
      toggle("dd-flat", "Flat pattern", () => !st.flat?.hidden, (v) => {
        setFlat((q) => {
          if (v) delete q.hidden;
          else q.hidden = true;
        });
        build();
      }),
      ...(st.flat?.hidden
        ? []
        : [
            row("Flat pattern scale", select("dd-flatscale", [{ v: "", label: "Automatic" }, ...SCALES.map((q) => ({ v: String(q), label: scaleLabel(q) }))], st.flat?.scale ? String(SCALES.find((q) => Math.abs(q - st.flat!.scale!) < 1e-9) ?? st.flat.scale) : "", (v) => setFlat((q) => {
              if (v) q.scale = Number(v);
              else delete q.scale;
            }))),
            ...(st.sheetCount > 1
              ? [row("Flat pattern sheet", select("dd-flatsheet", [{ v: "", label: "With the front view" }, ...sheetChoices()], String(st.flat?.sheet ?? ""), (v) => setFlat((q) => {
                  if (v) q.sheet = Number(v);
                  else delete q.sheet;
                  delete q.at;
                })))]
              : []),
          ]),
    ];
  };
  /** The exploded isometric view of an assembly drawing: on or off, and the spacing. */
  const explodeRows = () => [
    toggle("dd-explode", "Isometric view exploded along the mates", () => !!st.explode, (v) => {
      change(() => {
        if (!v) return void delete st.explode;
        st.explode = {};
        st.autoViews = false;
        st.views.iso = true;
      });
      build();
    }),
    ...(st.explode
      ? [row("Spacing (times the automatic)", text("dd-spread", String(st.explode.spread ?? 1), (v) => {
          const n = numOf(v);
          if (n === null || n <= 0) return;
          change(() => {
            if (Math.abs(n - 1) < 1e-9) delete st.explode!.spread;
            else st.explode!.spread = n;
          });
        }, "short"))]
      : []),
  ];
  const EXPLODE_DIRS = [
    { v: "", label: "Along the mates" },
    { v: "+x", label: "+X" },
    { v: "-x", label: "\u2212X" },
    { v: "+y", label: "+Y" },
    { v: "-y", label: "\u2212Y" },
    { v: "+z", label: "+Z" },
    { v: "-z", label: "\u2212Z" },
    { v: "none", label: "Stays with the mate" },
  ];
  /** Set by hand how an item moves in the exploded view; undefined goes back to the automatic. */
  const setExplode = (key: string, f: "dir" | "dist", v: string | number | undefined) => {
    const ex = st.explode;
    if (!ex) return;
    const items = { ...ex.items };
    const cur: Record<string, unknown> = { ...items[key] };
    if (v === undefined) delete cur[f];
    else cur[f] = v;
    if (Object.keys(cur).length) items[key] = cur as NonNullable<typeof ex.items>[string];
    else delete items[key];
    if (Object.keys(items).length) ex.items = items;
    else delete ex.items;
  };
  /**
   * The parts list of an assembly drawing: a sub-assembly on one line or its parts on lines of their own, then the part
   * number and the description of each item.
   */
  /** The drawings of the made parts of an assembly, which follow the sheets of the assembly unless left out. */
  const partDrawings = () => {
    const n = host.parts?.({ ...st, partSheets: true }).length ?? 0;
    return [
      toggle("dd-partsheets", "A drawing of each made part", () => st.partSheets !== false, (v) => {
        change(() => {
          if (v) delete st.partSheets;
          else st.partSheets = false;
        });
        build();
      }),
      h("div", { class: "note", id: "dd-partnote" },
        n
          ? `${n} made part${n === 1 ? "" : "s"}, on separate sheets after the assembly. Bought parts are left out. Pick a part in the menu over the preview to edit the drawing of the part.`
          : "The assembly has no made parts to draw. Bought parts are left out."),
    ];
  };
  const partsList = () =>
    !host.items
      ? []
      : [
          ...(host.subassemblies
            ? [toggle("dd-subparts", "Parts of sub-assemblies on lines of their own", () => !!st.subassembliesAsParts, (v) => {
                change(() => {
                  if (v) st.subassembliesAsParts = true;
                  else delete st.subassembliesAsParts;
                });
                build();
              })]
            : []),
          ...(host.items(st).some((it) => it.material.trim())
            ? [toggle("dd-matnotes", "Materials in the general notes", () => !!st.materialNotes, (v) => change(() => {
                if (v) st.materialNotes = true;
                else delete st.materialNotes;
              }))]
            : []),
          ...host.items(st).map((it, i) =>
            h("div", { class: "ddlg-detail", "data-item": String(it.item) },
              row(`Item ${it.item}${it.qty > 1 ? ` (${it.qty}X)` : ""}`, h("span", { class: "note" }, it.name)),
              row("Part number", itemField(`dd-itemnum${i}`, st.items?.[it.part]?.number ?? "", it.number || "None", (v) => setItem(it.part, "number", v))),
              row("Description", itemField(`dd-itemdesc${i}`, st.items?.[it.part]?.name ?? "", it.name, (v) => setItem(it.part, "name", v))),
              row("Quantity", Object.assign(itemField(`dd-itemqty${i}`, st.items?.[it.part]?.qty ?? "", String(it.qty), (v) => setItem(it.part, "qty", v)), { title: "The count placed, or AR (as required)" })),
              ...(st.sections.length && !it.part.startsWith("group:")
                ? [toggle(`dd-itemwhole${i}`, "Left whole in sections", () => st.whole?.[it.part] ?? !!it.whole, (v) => change(() => {
                    const w = { ...st.whole };
                    if (v === !!it.whole) delete w[it.part];
                    else w[it.part] = v;
                    if (Object.keys(w).length) st.whole = w;
                    else delete st.whole;
                  }))]
                : []),
              ...(st.explode
                ? [
                    row("Exploded", select(`dd-itemexdir${i}`, EXPLODE_DIRS, st.explode.items?.[it.part]?.dir ?? "", (v) => change(() => setExplode(it.part, "dir", v || undefined)))),
                    row("Distance (mm)", itemField(`dd-itemexd${i}`, st.explode.items?.[it.part]?.dist !== undefined ? String(st.explode.items[it.part].dist) : "", "Automatic", (v) => {
                      const n = numOf(v);
                      if (v.trim() === "" || n !== null) change(() => setExplode(it.part, "dist", n ?? undefined));
                    })),
                  ]
                : []),
              toggle(`dd-itemsheet${i}`, "Drawn again, larger, on a separate sheet", () => (st.itemSheets ?? []).includes(it.part), (v) => change(() => {
                const on = new Set(st.itemSheets ?? []);
                if (v) on.add(it.part);
                else on.delete(it.part);
                // In the order of the parts list.
                const keys = host.items!(st).map((q) => q.part).filter((k) => on.has(k));
                if (keys.length) st.itemSheets = keys;
                else delete st.itemSheets;
              })),
            ),
          ),
        ];
  /** The section and the detail views of a part drawing. */
  const partViews = () => [
    toggle("dd-section", "Section A-A in place of a view", () => st.section, (v) => { change(() => (st.section = v)); build(); }),
    ...(st.section
      ? [
          row("Section replaces", seg([{ v: "y", label: "Front" }, { v: "x", label: "Right" }, { v: "z", label: "Top" }], () => st.sectionAxis, (v) => change(() => (st.sectionAxis = v as DrawingSettings["sectionAxis"])), "dd-secaxis")),
          row("Offset from middle (mm)", text("dd-secoff", String(st.sectionOffset), (v) => { const n = numOf(v); if (n !== null) change(() => (st.sectionOffset = n)); }, "short")),
        ]
      : []),
    secNote,
    ...sub("Detail views"),
    ...st.details.map((d, i) =>
      h("div", { class: "ddlg-detail", "data-detail": String(i) },
        row(`Detail ${DETAIL_LETTERS[i] ?? "?"} radius (mm)`, text(`dd-detr${i}`, String(d.r), (v) => { const n = numOf(v); if (n !== null && n > 0) change(() => (st.details[i].r = n)); }, "short")),
        row("Enlarged", select(`dd-detk${i}`, [2, 3, 4, 5, 10].map((k) => ({ v: String(k), label: `${k} times` })), String(d.k), (v) => change(() => (st.details[i].k = Number(v))))),
        ...(st.sheetCount > 1
          ? [row("Sheet", select(`dd-dets${i}`, [{ v: "", label: "With the view" }, ...sheetChoices()], String(d.sheet ?? ""), (v) => change(() => {
              if (v) st.details[i].sheet = Number(v);
              else delete st.details[i].sheet;
              delete st.details[i].at;
            })))]
          : []),
        h("div", { class: "ddlg-btns" },
          h("button", { type: "button", class: "btn", id: `dd-detmove${i}`, onclick: () => startPlacing(i) }, "Move"),
          h("button", { type: "button", class: "btn", id: `dd-detdel${i}`, onclick: () => { change(() => st.details.splice(i, 1)); build(); } }, "Delete"),
        ),
      ),
    ),
    h("button", { type: "button", class: "btn", id: "dd-detadd", onclick: () => startPlacing(st.details.length) }, "Add detail view"),
  ];


  // ----- sections, auxiliary views and breaks (src/drawviews.ts) -----
  const AXES3 = [{ v: "x", label: "X" }, { v: "y", label: "Y" }, { v: "z", label: "Z" }];
  const FOR_VIEW = { x: "right", y: "front", z: "top" } as const;
  /** What a section or auxiliary view came to on the sheet, written under its controls after each layout. */
  const syncMoreNotes = () => {
    const ex = whole?.extras;
    st.sections.forEach((q, i) => {
      const el = side.querySelector(`#dd-sx-note${i}`);
      const info = ex?.sections[i];
      if (!el) return;
      const said = !info
        ? ""
        : !info.shown
          ? `Not drawn: ${q.replaces ? `the ${FOR_VIEW[q.axis]} view must be shown` : `a view that shows the plane edge-on must be shown${q.steps?.length ? " (the top view, or the front view for z)" : ""}`}.`
          : `${q.replaces ? "Replaces the " + FOR_VIEW[q.axis] + " view; " : ""}${info.letter ? `lettered ${info.letter}; ` : ""}the plane stays within ${Number(info.limit.toFixed(2))} mm of the middle${Math.abs(info.offset - q.offset) > 1e-9 ? `; the drawing uses ${Number(info.offset.toFixed(2))} mm` : ""}.`;
      el.textContent = said.charAt(0).toUpperCase() + said.slice(1);
    });
    st.auxViews.forEach((_, i) => {
      const el = side.querySelector(`#dd-aux-note${i}`);
      const info = ex?.aux[i];
      if (el) el.textContent = !info ? "" : info.shown ? `Lettered ${info.letter}.` : "Not drawn: the view that shows the face edge-on must be shown.";
    });
  };
  const sheetPick = (id: string, q: { sheet?: number; at?: V2 }) =>
    st.sheetCount > 1
      ? [row("Sheet", select(id, [{ v: "", label: "With the view" }, ...sheetChoices()], String(q.sheet ?? ""), (v) => change(() => {
          if (v) q.sheet = Number(v);
          else delete q.sheet;
          delete q.at;
        })))]
      : [];
  const faceText = (k: number, f: { c: number[]; deg: number; area: number }) => `Face ${k + 1}: tilted ${fmtN(f.deg)}\u00b0, ${fmtN(f.area)} mm\u00b2, near ${f.c.map((v) => fmtN(v)).join(", ")}`;
  const fmtN = (v: number) => String(Number(v.toFixed(2)));
  /**
   * The sections added to the list. On an assembly drawing, a new section replaces the front view, its cutting line in
   * the top view; the two views are turned on for it.
   */
  const sectionRows = (asm = false) => [
    ...(asm ? [h("div", { class: "note explain" }, "Each part is cut and hatched separately. Hardware, pins and shafts along the plane are left whole.")] : sub("Other sections", "On a plane normal to X, Y or Z, each with a separate cutting line")),
    ...st.sections.map((q, i) =>
      h("div", { class: "ddlg-detail", "data-section": String(i) },
        row(`Section ${i + 1}: plane normal to`, seg(AXES3, () => q.axis as string, (v) => { change(() => { q.axis = v as "x" | "y" | "z"; delete q.at; }); }, `dd-sx-axis${i}`)),
        row("Offset from middle (mm)", text(`dd-sx-off${i}`, String(q.offset), (v) => { const n = numOf(v); if (n !== null) change(() => (q.offset = n)); }, "short")),
        toggle(`dd-sx-rep${i}`, "Replaces the view that looks into the cut", () => !!q.replaces, (v) => { change(() => { if (v) q.replaces = true; else delete q.replaces; delete q.at; }); }),
        ...(q.steps ?? []).flatMap((t, j) => [
          row(`Step ${j + 1} at (mm)`, text(`dd-sx-stat${i}-${j}`, String(t.at), (v) => { const n = numOf(v); if (n !== null) change(() => (t.at = n)); }, "short")),
          row("then offset (mm)", text(`dd-sx-stoff${i}-${j}`, String(t.offset), (v) => { const n = numOf(v); if (n !== null) change(() => (t.offset = n)); }, "short")),
        ]),
        ...sheetPick(`dd-sx-sheet${i}`, q),
        h("div", { class: "ddlg-btns" },
          h("button", { type: "button", class: "btn", id: `dd-sx-step${i}`, title: "The cutting line steps to another plane along the line: an offset section", onclick: () => { change(() => { (q.steps ??= []).push({ at: 0, offset: q.steps?.length ? q.steps[q.steps.length - 1].offset : q.offset }); }); build(); } }, "Add step"),
          h("button", { type: "button", class: "btn", id: `dd-sx-unstep${i}`, disabled: !q.steps?.length, onclick: () => { change(() => { q.steps!.pop(); if (!q.steps!.length) delete q.steps; }); build(); } }, "Remove step"),
          h("button", { type: "button", class: "btn", id: `dd-sx-del${i}`, onclick: () => { change(() => st.sections.splice(i, 1)); build(); } }, "Delete"),
        ),
        h("div", { id: `dd-sx-note${i}`, class: "note" }),
      ),
    ),
    h("button", { type: "button", class: "btn", id: "dd-sx-add", onclick: () => {
      change(() => {
        if (!asm) return void st.sections.push({ axis: "x", offset: 0 });
        st.autoViews = false;
        st.views.front = true;
        st.views.top = true;
        st.sections.push({ axis: "y", offset: 0, replaces: true });
      });
      build();
    } }, "Add section"),
  ];
  const moreViews = () => {
    const faces = whole?.extras?.faces ?? [];
    const box = whole?.extras?.box;
    const same = (a: number[], b: number[]) => a.every((v, k) => Math.abs(v - b[k]) < 1e-6);
    return [
      ...sectionRows(),
      ...(faces.length || st.auxViews.length ? sub("Auxiliary views", "Square to an inclined flat face") : []),
      ...st.auxViews.map((a, i) =>
        h("div", { class: "ddlg-detail", "data-aux": String(i) },
          row(`View ${i + 1}`, select(`dd-aux-face${i}`, [...(faces.some((f) => same(f.n, a.n) && same(f.c, a.c)) ? [] : [{ v: "-1", label: "Face picked earlier" }]), ...faces.map((f, k) => ({ v: String(k), label: faceText(k, f) }))], String(faces.findIndex((f) => same(f.n, a.n) && same(f.c, a.c))), (v) => {
            const f = faces[Number(v)];
            if (f) change(() => { a.c = [...f.c] as typeof a.c; a.n = [...f.n] as typeof a.n; delete a.at; });
          })),
          ...sheetPick(`dd-aux-sheet${i}`, a),
          h("div", { class: "ddlg-btns" }, h("button", { type: "button", class: "btn", id: `dd-aux-del${i}`, onclick: () => { change(() => st.auxViews.splice(i, 1)); build(); } }, "Delete")),
          h("div", { id: `dd-aux-note${i}`, class: "note" }),
        ),
      ),
      faces.length
        ? row("Add auxiliary view", select("dd-aux-add", [{ v: "", label: "Choose a face" }, ...faces.map((f, k) => ({ v: String(k), label: faceText(k, f) }))], "", (v) => {
            const f = faces[Number(v)];
            if (!f) return;
            change(() => st.auxViews.push({ c: [...f.c] as [number, number, number], n: [...f.n] as [number, number, number] }));
            build();
          }))
        : null,
      ...sub("Breaks", "A break shortens a long part. Dimensions across a break keep the true length."),
      ...st.breaks.map((b, i) =>
        h("div", { class: "ddlg-detail", "data-break": String(i) },
          row("Break along", seg(AXES3, () => b.axis as string, (v) => { change(() => (b.axis = v as "x" | "y" | "z")); }, `dd-br-axis${i}`)),
          row("Leave out from (mm)", text(`dd-br-from${i}`, String(b.from), (v) => { const n = numOf(v); if (n !== null) change(() => (b.from = n)); }, "short")),
          row("to (mm)", text(`dd-br-to${i}`, String(b.to), (v) => { const n = numOf(v); if (n !== null) change(() => (b.to = n)); }, "short")),
          h("div", { class: "ddlg-btns" }, h("button", { type: "button", class: "btn", id: `dd-br-del${i}`, onclick: () => { change(() => st.breaks.splice(i, 1)); build(); } }, "Delete")),
        ),
      ),
      h("button", { type: "button", class: "btn", id: "dd-br-add", title: "Leaves out the middle third of the longest side of the part", disabled: !box || st.breaks.length >= 3, onclick: () => {
        if (!box) return;
        const used = new Set(st.breaks.map((q) => q.axis));
        const order = [0, 1, 2].sort((p, q) => box.hi[q] - box.lo[q] - (box.hi[p] - box.lo[p])).filter((k) => !used.has(["x", "y", "z"][k] as "x"));
        const k = order[0];
        if (k === undefined) return;
        const L = box.hi[k] - box.lo[k];
        change(() => st.breaks.push({ axis: (["x", "y", "z"] as const)[k], from: Number((box.lo[k] + L / 3).toFixed(1)), to: Number((box.lo[k] + (2 * L) / 3).toFixed(1)) }));
        build();
      } }, "Add break"),
    ];
  };

  // ----- flag notes -----
  /** The general notes as the sheet numbers them: the lines that hold text. */
  const noteLines = (t = st.generalNotes) => t.split("\n").map((q) => q.trim()).filter(Boolean);
  /**
   * A flag follows its note when the general notes change: to the same text at a new number, or, where the text
   * itself changed, it keeps its number.
   */
  const remapFlags = (was: string, now: string) => {
    const a = noteLines(was);
    const b = noteLines(now);
    for (const f of st.flags) {
      const t = a[f.note - 1];
      if (t === undefined || b[f.note - 1] === t) continue;
      let best = -1;
      b.forEach((q, j) => {
        if (q === t && (best < 0 || Math.abs(j - f.note + 1) < Math.abs(best - f.note + 1))) best = j;
      });
      if (best >= 0) f.note = best + 1;
    }
  };
  const flagBox = h("div", { id: "drawflags" });
  /** What a flag stands beside, in a few words; a flag whose dimension or view the sheet no longer shows is not drawn. */
  const flagPlace = (t: MarkTarget, i: number): string => {
    if (whole && !sheetList().some((q) => q.handles.some((hd) => hd.grp === `flag:${i}`))) return "Not drawn";
    if (t.dim?.startsWith("balloon:")) return `Balloon ${t.dim.slice(8)}`;
    if (t.dim !== undefined) return allDims().find((q) => q.key === t.dim)?.text ?? "Dimension";
    return `${VIEW_NAMES.find(([v]) => v === t.view)?.[1] ?? "A"} view`;
  };
  /** A line for each flag: where it stands, the menu of the general notes, and a delete button. */
  let flagSig = "";
  function fillFlags() {
    const lines = noteLines();
    const clip = (q: string) => (q.length > 40 ? `${q.slice(0, 39)}\u2026` : q);
    // Drawn again only when something shown changed, so a menu in use keeps its focus.
    const places = st.flags.map((f, i) => flagPlace(f.target, i));
    const sig = JSON.stringify([lines, st.flags.map((f) => f.note), places]);
    if (sig === flagSig && flagBox.isConnected) return;
    flagSig = sig;
    flagBox.replaceChildren(
      ...st.flags.map((f, i) =>
        h("div", { class: "ddlg-flagrow", "data-flag": String(i) },
          h("span", { class: "ddlg-flagat", title: places[i] === "Not drawn" ? "The dimension, balloon or view of the flag is no longer on the sheet" : places[i] }, places[i]),
          select(`dd-flag${i}`, [
            ...lines.map((q, j) => ({ v: String(j + 1), label: clip(`${j + 1}. ${q}`) })),
            ...(f.note > lines.length ? [{ v: String(f.note), label: `${f.note}. (no such note)` }] : []),
          ], String(f.note), (v) => change(() => (st.flags[i].note = Number(v)))),
          h("button", { type: "button", class: "btn icon", id: `dd-flagdel${i}`, title: "Delete the flag", "aria-label": `Delete flag ${i + 1}`, html: ICONS.trash, onclick: () => { change(() => st.flags.splice(i, 1)); fillFlags(); } }),
        ),
      ),
    );
  }

  // ----- annotations placed by hand: surface finish, datums, frames and the hole table -----
  const MODS = [{ v: "", label: "None" }, { v: "M", label: "Maximum (M)" }, { v: "L", label: "Least (L)" }];
  const delBtn = (id: string, fn: () => void) => h("div", { class: "ddlg-btns" }, h("button", { type: "button", class: "btn", id, onclick: () => { change(fn); build(); } }, "Delete"));
  const finishRows = (m: FinishMark, i: number) => {
    const u = roughnessUnit(st);
    return h("div", { class: "ddlg-detail", "data-finish": String(i) },
      row(`Finish Ra (${u})`, text(`dd-fin${i}ra`, m.ra, (v) => change(() => (m.ra = v)), "short")),
      row("Material removal", select(`dd-fin${i}rm`, [{ v: "required", label: "Required" }, { v: "any", label: "Either" }, { v: "prohibited", label: "Prohibited" }], m.removal, (v) => change(() => (m.removal = v as FinishMark["removal"])))),
      row("Lay", select(`dd-fin${i}lay`, LAYS.map((q) => ({ v: q.v, label: q.label })), m.lay, (v) => change(() => (m.lay = v as FinishLay)))),
      row(`Allowance (${st.units === "inch" ? "in" : "mm"})`, text(`dd-fin${i}al`, m.allowance, (v) => change(() => (m.allowance = v)), "short")),
      toggle(`dd-fin${i}flip`, "Other side of the edge", () => !!m.flip, (v) => change(() => (m.flip = v || undefined))),
      delBtn(`dd-findel${i}`, () => st.finishes.splice(i, 1)),
    );
  };
  const gdtRowsOf = (m: GdtMark, i: number) => {
    const letters = (id: string, v: string, set: (q: string) => void, none = false) => select(id, [...(none ? [{ v: "", label: "None" }] : []), ...DATUM_LETTERS.map((l) => ({ v: l, label: l }))], v, set);
    const inch = st.units === "inch";
    if (m.kind === "datum") {
      return h("div", { class: "ddlg-detail", "data-gdtm": String(i) },
        row("Datum", letters(`dd-gm${i}letter`, m.letter, (v) => change(() => (m.letter = v)))),
        toggle(`dd-gm${i}flip`, "Other side of the edge", () => !!m.flip, (v) => change(() => (m.flip = v || undefined))),
        delBtn(`dd-gmdel${i}`, () => st.gdtMarks.splice(i, 1)),
      );
    }
    return h("div", { class: "ddlg-detail", "data-gdtm": String(i) },
      row("Characteristic", select(`dd-gm${i}char`, GDT_CHARS.map((q) => ({ v: q.v, label: q.label })), m.char, (v) => change(() => (m.char = v as GdtMark["char"])))),
      row(`Tolerance (${inch ? "in" : "mm"})`, text(`dd-gm${i}tol`, m.tol > 0 ? num(inch ? m.tol / 25.4 : m.tol) : "", (v) => {
        const n = v.trim() === "" ? 0 : numOf(v);
        if (n !== null && n >= 0) change(() => (m.tol = inch ? n * 25.4 : n));
      }, "short")),
      toggle(`dd-gm${i}dia`, "Diameter zone", () => m.dia, (v) => change(() => (m.dia = v))),
      row("Material condition", select(`dd-gm${i}mod`, MODS, m.mod, (v) => change(() => (m.mod = v as GdtMark["mod"])))),
      ...[0, 1, 2].map((k) => row(`Datum ${k + 1}`,
        letters(`dd-gm${i}ref${k}`, m.refs[k]?.letter ?? "", (v) => change(() => {
          if (v) m.refs[k] = { letter: v, mod: m.refs[k]?.mod ?? "" };
          else m.refs.splice(k);
        }), true),
        select(`dd-gm${i}rmod${k}`, MODS, m.refs[k]?.mod ?? "", (v) => change(() => { if (m.refs[k]) m.refs[k].mod = v as "" | "M" | "L"; })),
      )),
      toggle(`dd-gm${i}flip`, "Other side of the edge", () => !!m.flip, (v) => change(() => (m.flip = v || undefined))),
      delBtn(`dd-gmdel${i}`, () => st.gdtMarks.splice(i, 1)),
    );
  };
  const annotationRows = () => {
    const addBtn = (id: string, label: string, title: string, k: "finish" | "datum" | "frame") => h("button", { type: "button", class: "btn", id, title, onclick: () => startMarking(marking === k ? null : k) }, label);
    const views = (["front", "top", "right", "left", "back", "bottom"] as const).filter((v) => st.views[v]);
    const ht = st.holeTable;
    return [
      row(`All surfaces Ra (${roughnessUnit(st)})`, text("dd-finishgen", st.finishGeneral, (v) => change(() => (st.finishGeneral = v)), "short")),
      ...st.finishes.map(finishRows),
      ...st.gdtMarks.map(gdtRowsOf),
      h("div", { class: "ddlg-btns" },
        addBtn("dd-finishadd", "Add finish", "A surface finish symbol: click an edge, an extension line or a dimension; drag the symbol to a new position", "finish"),
        addBtn("dd-datumadd", "Add datum", "Click an edge or the text of a dimension to attach a datum feature symbol", "datum"),
        addBtn("dd-frameadd", "Add frame", "Click an edge or the text of a dimension to attach a feature control frame", "frame"),
      ),
      toggle("dd-holetable", "Hole table in place of the hole callouts and positions", () => !!ht, (v) => {
        change(() => {
          if (v) st.holeTable = { view: views.includes("top") ? "top" : (views[0] ?? "top"), origin: "corner" };
          else delete st.holeTable;
        });
        build();
      }),
      ...(ht
        ? [
            row("Table of the holes in", select("dd-htview", views.map((v) => ({ v, label: VIEW_NAMES.find(([q]) => q === v)?.[1] ?? v })), ht.view, (v) => change(() => { st.holeTable!.view = v as NonNullable<DrawingSettings["holeTable"]>["view"]; delete st.holeTable!.at; }))),
            row("X and Y from", select("dd-htorigin", [{ v: "corner", label: "Low corner of the part" }, { v: "center", label: "Center of the part" }, { v: "first", label: "First hole" }], ht.origin, (v) => change(() => (st.holeTable!.origin = v as NonNullable<DrawingSettings["holeTable"]>["origin"]))),),
          ]
        : []),
    ];
  };

  const build = () => {
    fillViewScales();
    side.replaceChildren(
      checkBox,
      fold("sheet", "Sheet",
        row("Sheet size", select("dd-sheet", [{ v: "auto", label: "Auto (smallest ANSI)" }, ...SHEETS.map((s) => ({ v: s.size, label: s.label }))], st.sheet, (v) => change(() => (st.sheet = v as DrawingSettings["sheet"])))),
        row("Scale", select("dd-scale", scaleOptions(), String(st.scale), (v) => change(() => (st.scale = v === "auto" ? "auto" : Number(v))))),
        h("div", { class: "ddlg-row ddlg-slider" }, scaleSlider()),
        toggle("dd-zones", "Zones around the border", () => st.zones, (v) => change(() => (st.zones = v))),
        h("div", { class: "ddlg-btns" },
          h("button", { type: "button", class: "btn", id: "dd-sheetadd", title: "Add a sheet: the views spread over the sheets at the largest scale they allow", disabled: st.sheetCount >= MAX_SHEETS, onclick: addSheet }, "Add sheet"),
          h("button", { type: "button", class: "btn", id: "dd-sheetdel", title: "Remove the last sheet and put the views back on the other sheets", disabled: st.sheetCount <= 1, onclick: removeSheet }, "Remove sheet"),
          h("button", { type: "button", class: "btn", id: "dd-resetpos", title: "Return the views, dimensions and notes moved or resized by hand to the layout of the sheet, at the sheet scale", disabled: !moved(), onclick: resetPositions }, "Reset layout"),
          h("button", { type: "button", class: "btn", id: "dd-resetall", title: "Set the whole drawing back to a new drawing: views, sheet, scale, notes and all changes made by hand", onclick: (e: Event) => askReset(e.currentTarget as HTMLElement) }, "Reset drawing"),
        ),
      ),
      fold("views", "Views",
        h("div", { class: "ddlg-checks views" },
          viewToggle("dd-front", "Front", "front"),
          viewToggle("dd-top", "Top", "top"),
          viewToggle("dd-right", "Right", "right"),
          viewToggle("dd-left", "Left", "left"),
          viewToggle("dd-back", "Back", "back"),
          viewToggle("dd-bottom", "Bottom", "bottom"),
          viewToggle("dd-iso", "Isometric", "iso"),
        ),
        ...(asmItems ? explodeRows() : flatRows()),
        ...(asmItems ? [] : [h("div", { class: "ddlg-btns" },
          h("button", { type: "button", class: "btn", id: "dd-chooseviews", title: "Draw the fewest views that show what the drawing must give, with a section through a blind hole whose depth no view shows", onclick: () => change(() => (st.autoViews = true)) }, "Choose views"),
        )]),
        vscaleBox,
      ),
      ...(asmItems ? [fold("more", "Sections", ...sectionRows(true))] : [fold("more", "Sections, details and breaks", ...partViews(), ...moreViews())]),
      ...(asmItems ? [fold("parts", "Parts list", ...partsList())] : []),
      ...(host.parts ? [fold("partdwg", "Part drawings", ...partDrawings())] : []),
      fold("dims", "Dimensions",
        ...(asmItems ? [] : [row("Positions", seg([{ v: "baseline", label: "Baseline" }, { v: "ordinate", label: "Ordinate" }], () => st.dimStyle, (v) => change(() => (st.dimStyle = v as DrawingSettings["dimStyle"])), "dd-style"))]),
        row("Tolerances", seg([{ v: "block", label: "By decimals" }, { v: "note", label: "One note" }], () => st.tolStyle, (v) => { change(() => (st.tolStyle = v as DrawingSettings["tolStyle"])); build(); }, "dd-tolstyle")),
        row("Decimal places", select("dd-decimals", decimalOptions(), String(st.decimals), (v) => change(() => (st.decimals = Number(v))))),
        row("Units", seg([{ v: "mm", label: "mm" }, { v: "inch", label: "inch" }], () => st.units, (v) => { setUnits(v as DrawingSettings["units"]); build(); }, "dd-units")),
        ...(asmItems ? [] : [advanced("gdt", "Geometric tolerancing", toggle("dd-gdt", "Datums, frames, basic positions", () => st.gdt, (v) => { change(() => (st.gdt = v)); build(); }), ...(st.gdt ? gdtRows() : []))]),
        selBox,
        hiddenBox,
      ),
      fold("notes", "Notes",
        h("div", { class: "ddlg-subhead" }, h("h5", {}, "General notes"), noteMenu()),
        h("div", { class: "note explain" }, "One per line, numbered on the sheet."),
        h("div", { class: "ddlg-note" },
          area("dd-gnotes", st.generalNotes, (v) => {
            change(() => {
              remapFlags(st.generalNotes, v);
              st.generalNotes = v;
            });
            refreshNoteMenu();
            fillFlags();
          }, 3, "General notes"),
        ),
        h("div", { class: "ddlg-subhead" },
          h("h5", {}, "Flag notes"),
          h("button", { type: "button", class: "btn", id: "dd-flagadd", title: "A triangle with the number of a general note: click a dimension, a balloon or an edge to place the flag; drag the flag to a new position", onclick: () => startMarking(marking === "flag" ? null : "flag") }, "Add flag"),
        ),
        h("div", { class: "note explain" }, "A numbered triangle beside a feature, keyed to a general note."),
        flagBox,
        h("div", { class: "ddlg-subhead" },
          h("h5", {}, "Notes placed on the sheet"),
          h("button", { type: "button", class: "btn", id: "dd-noteadd", title: "A note goes in free space near the lower left corner; drag the note anywhere", onclick: () => {
            // A new note goes on the sheet shown.
            change(() => st.notes.push({ text: "", ...(pageNo > 0 ? { sheet: pageNo + 1 } : {}) }));
            build();
            (side.querySelector(`#dd-note${st.notes.length - 1}`) as HTMLTextAreaElement | null)?.focus();
          } }, "Add note"),
        ),
        h("div", { class: "note explain" }, "Text apart from the numbered list. Drag a note on the sheet to move the note."),
        ...st.notes.map((n, i) =>
          h("div", { class: "ddlg-note ddlg-noterow", "data-note": String(i) },
            area(`dd-note${i}`, n.text, (v) => change(() => (st.notes[i].text = v)), 1, `Note ${i + 1}`, "Text of the note"),
            ...(st.sheetCount > 1
              ? [select(`dd-notes${i}`, sheetChoices(), String(n.sheet ?? 1), (v) => change(() => {
                  if (v === "1") delete st.notes[i].sheet;
                  else st.notes[i].sheet = Number(v);
                  delete st.notes[i].at;
                }))]
              : []),
            h("button", { type: "button", class: "btn icon", id: `dd-notedel${i}`, title: "Delete the note", "aria-label": `Delete note ${i + 1}`, html: ICONS.trash, onclick: () => { change(() => st.notes.splice(i, 1)); noteSel = null; build(); } }),
          ),
        ),
      ),
      ...(asmItems ? [] : [fold("annot", "Annotations", ...annotationRows())]),
      fold("title", "Title block",
        ...(asmItems ? [] : [row("Material", select("dd-material", materialOptions(), st.material, (v) => change(() => (st.material = v))))]),
        row("Quantity", text("dd-qty", st.quantity, (v) => change(() => (st.quantity = v)), "short")),
        row("Drawn by", text("dd-by", st.drawnBy, (v) => change(() => (st.drawnBy = v)), "wide")),
        row("Drawing number", text("dd-num", st.number, (v) => change(() => (st.number = v)), "wide")),
        row("Revision", text("dd-rev", st.revision, (v) => change(() => (st.revision = v)), "short")),
        advanced("tolblock", "General tolerances", ...(st.tolStyle === "block"
          ? [
              ...sub(`Tolerance block (${st.units === "inch" ? "in" : "mm"})`),
              h("div", { class: "ddlg-tolgrid" },
                ...TOL_CLASSES[st.units].map((d, i) =>
                  row(`${classLabel(d)} \u00b1`, text(`dd-tolc${i}`, st.tolBlock[st.units][i] > 0 ? String(st.tolBlock[st.units][i]) : "", (v) => {
                    const n = v.trim() === "" ? 0 : numOf(v);
                    if (n !== null && n >= 0) change(() => (st.tolBlock[st.units][i] = n));
                  }, "short")),
                ),
                row("Angles \u00b1 (\u00b0)", text("dd-tolang", st.tolAngle > 0 ? String(st.tolAngle) : "", (v) => {
                  const n = v.trim() === "" ? 0 : numOf(v);
                  if (n !== null && n >= 0) change(() => (st.tolAngle = n));
                }, "short")),
              ),
            ]
          : [row("General tolerance", text("dd-tol", st.tolerance, (v) => change(() => (st.tolerance = v)), "wide"))])),
      ),
      fold("revisions", "Revisions",
        ...st.revisions.map((r, i) =>
          h("div", { class: "ddlg-detail", "data-rev": String(i) },
            row("Rev", text(`dd-revr${i}`, r.rev, (v) => change(() => {
              // The revision of the title block follows the latest line of the block.
              if (i === st.revisions.length - 1 && st.revision === st.revisions[i].rev) {
                st.revision = v;
                const f = side.querySelector("#dd-rev") as HTMLInputElement | null;
                if (f) f.value = v;
              }
              st.revisions[i].rev = v;
            }), "short")),
            row("Description", text(`dd-revd${i}`, r.description, (v) => change(() => (st.revisions[i].description = v)), "wide")),
            row("Date", text(`dd-revt${i}`, r.date, (v) => change(() => (st.revisions[i].date = v)), "wide")),
            row("Approved", text(`dd-reva${i}`, r.approved, (v) => change(() => (st.revisions[i].approved = v)), "wide")),
            h("div", { class: "ddlg-btns" }, h("button", { type: "button", class: "btn", id: `dd-revdel${i}`, onclick: () => { change(() => st.revisions.splice(i, 1)); build(); } }, "Delete")),
          ),
        ),
        h("button", { type: "button", class: "btn", id: "dd-revadd", title: "A line of the revision block in the upper right corner", onclick: () => {
          change(() => {
            st.revisions.push({ rev: nextRev(), description: "", date: today(), approved: "" });
            st.revision = st.revisions[st.revisions.length - 1].rev;
          });
          build();
          (side.querySelector(`#dd-revd${st.revisions.length - 1}`) as HTMLInputElement | null)?.focus();
        } }, "Add revision"),
      ),
    );
    renderSelected();
    renderHidden();
    syncMoreNotes();
    fillFlags();
  };
  build();

  // ----- dialog frame -----
  // The whole drawing of the window: an assembly with the drawings of its parts, whichever is shown.
  const save = async (kind: "pdf" | "dxf") => {
    try {
      const s = JSON.parse(JSON.stringify(rootSt));
      const ok =
        kind === "pdf"
          ? await root.write(`${root.baseName()}-drawing.pdf`, await root.pdf(s), "application/pdf", "PDF", "pdf")
          : await root.write(`${root.baseName()}-drawing.dxf`, await root.dxf(s), "image/vnd.dxf", "DXF", "dxf");
      if (ok) root.toast(`Exported the drawing as ${kind.toUpperCase()}`);
    } catch (err: any) {
      root.toast(String(err?.message ?? err));
    }
  };
  const overlay = h("div", { id: "drawdlg", class: "ddlg-dim" },
    h("div", { class: "ddlg", role: "dialog", "aria-label": "Drawing" },
      h("header", {}, h("h3", {}, "Drawing"), status, explainBtn),
      h("div", { class: "ddlg-body" }, prevWrap, side),
      h("footer", {},
        checkBtn,
        h("button", { type: "button", class: "btn primary", id: "dd-pdfbtn", onclick: () => void save("pdf") }, "Save PDF"),
        h("button", { type: "button", class: "btn", id: "dd-dxfbtn", onclick: () => void save("dxf") }, "Save DXF"),
        h("span", { class: "grow" }),
        h("button", { type: "button", class: "btn", id: "dd-close", onclick: () => close() }, "Close"),
      ),
    ),
  );
  // The dialog owns the keyboard: tool shortcuts of the application stay out.
  const onKey = (ev: KeyboardEvent) => {
    ev.stopPropagation();
    // Page Up and Page Down step through the sheets, outside a field that takes the keys.
    const inField = (ev.target as Element | null)?.closest?.("input, textarea, select");
    if ((ev.key === "PageUp" || ev.key === "PageDown") && !inField && !stepBar.hidden) {
      ev.preventDefault();
      const b = ev.key === "PageUp" ? prevBtn : nextBtn;
      if (!b.disabled) stepPage(ev.key === "PageUp" ? -1 : 1);
      return;
    }
    // Escape steps back one level: a note being placed, then the Check pane, then the dialog.
    if (ev.key === "Escape" && marking !== null) startMarking(null);
    else if (ev.key === "Escape" && placing !== null) startPlacing(null);
    else if (ev.key === "Escape" && !checkBox.hidden) closeCheck();
    else if (ev.key === "Escape") close();
  };
  window.addEventListener("keydown", onKey, true);
  overlay.addEventListener("mousedown", (ev) => {
    if (ev.target === overlay) close();
  });
  const close = () => {
    clearTimeout(timer);
    clearTimeout(checkTimer);
    seq++;
    checkSeq++;
    window.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (current === dlg) current = null;
  };
  const dlg: DrawingDialog = { close, state: () => st };
  current = dlg;
  document.body.append(overlay);
  refresh(0);
  return dlg;
}
