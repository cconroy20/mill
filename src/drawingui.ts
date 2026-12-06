// Drawing dialog: a live preview of the sheet (the same primitives the PDF and DXF writers get, drawn as
// inline SVG) and the controls that shape the sheet. Settings are stored in the part document.
import type { SheetPrim } from "./dxf.ts";
import type { DimInfo, Sheet } from "./drawing.ts";
import type { DimOverride, DrawingSettings } from "./model.ts";
import { drawingOf, SCALES, SHEETS } from "./model.ts";
import { STYLE, textWidth } from "./pdf.ts";
import { h } from "./util.ts";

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

/**
 * The sheet as an SVG document in millimeters. Dimension primitives sit in groups of class "dim"
 * with a data-key, drawn above the rest, with wide invisible targets for clicking.
 */
export function sheetToSVG(sheet: Sheet): string {
  const H = sheet.h;
  const X = (x: number) => num(x);
  const Y = (y: number) => num(H - y);
  const plain: string[] = [];
  const keyed = new Map<string, string[]>();
  const style = (layer: string) => {
    const st = STYLE[layer] ?? { w: 0.25 };
    return `stroke-width="${st.w}"${st.dash ? ` stroke-dasharray="${st.dash[0]} ${st.dash[1]}"` : ""}`;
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
    if (p.key) {
      const list = keyed.get(p.key) ?? [];
      list.push(...out, ...hit);
      keyed.set(p.key, list);
    } else plain.push(...out);
  }
  const groups = [...keyed].map(([k, els]) => `<g class="dim" data-key="${esc(k)}">${els.join("")}</g>`);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(sheet.w)} ${num(H)}" data-sheet="${sheet.size}" data-scale="${esc(sheet.scaleLabel)}">` +
    `<rect x="0" y="0" width="${num(sheet.w)}" height="${num(H)}" fill="#fff"/>` +
    `<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" font-family="Helvetica, Arial, sans-serif">${plain.join("")}${groups.join("")}</g></svg>`
  );
}

/** What the dialog needs from the application. */
export interface DrawingHost {
  settings(): Partial<DrawingSettings> | undefined;
  save(s: DrawingSettings): void;
  sheet(s: DrawingSettings): Promise<Sheet>;
  pdf(s: DrawingSettings): Promise<ArrayBuffer>;
  dxf(s: DrawingSettings): Promise<string>;
  /** Write a file (a save dialog in the desktop app, a download in the browser); false if canceled. */
  write(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean>;
  baseName(): string;
  toast(msg: string): void;
}

const STD_SCALES = SCALES.map((s) => ({ v: s, label: s >= 1 ? `${s}:1` : `1:${Math.round(1 / s)}` }));

export interface DrawingDialog {
  close(): void;
  state(): DrawingSettings;
}

let current: DrawingDialog | null = null;

export function openDrawingDialog(host: DrawingHost): DrawingDialog {
  current?.close();
  const st: DrawingSettings = drawingOf(JSON.parse(JSON.stringify(host.settings() ?? {})));
  let sheet: Sheet | null = null;
  let selected: string | null = null;
  let seq = 0;
  let timer = 0;

  const persist = () => host.save(JSON.parse(JSON.stringify(st)));
  const preview = h("div", { id: "drawprev", class: "ddlg-prev" });
  const status = h("div", { id: "drawstatus", class: "ddlg-status" });
  const selBox = h("div", { id: "drawsel", class: "ddlg-group" });
  const hiddenBox = h("div", { id: "drawhidden", class: "ddlg-group" });
  const secNote = h("div", { id: "drawsecnote", class: "note" });

  const refresh = (delay = 90) => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const mine = ++seq;
      status.textContent = "Updating the preview";
      try {
        const sh = await host.sheet(JSON.parse(JSON.stringify(st)));
        if (mine !== seq) return;
        sheet = sh;
        preview.innerHTML = sheetToSVG(sh);
        const warn = sh.fits ? "" : " The views do not fit this sheet at this scale.";
        status.textContent = `Sheet ${sh.size}, scale ${sh.scaleLabel}.${warn}`;
        status.classList.toggle("warn", !sh.fits);
        const sc = sh.section;
        secNote.textContent = !st.section
          ? ""
          : !sc
            ? `The ${st.sectionAxis === "y" ? "front" : "right"} view must be shown for the section.`
            : `The plane stays within ${Number(sc.limit.toFixed(2))} mm of the middle${Math.abs(sc.offset - st.sectionOffset) > 1e-9 ? `; the drawing uses ${Number(sc.offset.toFixed(2))} mm` : ""}.`;
        markSelected();
        renderSelected(false);
        renderHidden();
      } catch (err: any) {
        if (mine !== seq) return;
        sheet = null;
        preview.innerHTML = `<div class="ddlg-empty">${esc(String(err?.message ?? err))}</div>`;
        status.textContent = "";
      }
    }, delay);
  };
  const change = (fn: () => void) => {
    fn();
    persist();
    refresh();
  };

  // ----- preview selection -----
  const markSelected = () => {
    preview.querySelectorAll(".dim").forEach((el) => el.classList.toggle("sel", (el as HTMLElement).dataset.key === selected));
  };
  preview.addEventListener("click", (ev) => {
    const g = (ev.target as Element).closest?.(".dim") as HTMLElement | null;
    selected = g ? (g.dataset.key ?? null) : null;
    markSelected();
    renderSelected();
  });

  // ----- control builders -----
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
  const toggle = (id: string, label: string, get: () => boolean, set: (v: boolean) => void) => {
    const el = h("label", { class: "check" }, h("input", { id, type: "checkbox", checked: get(), onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), label);
    return el;
  };

  // ----- selected dimension -----
  const overrideOf = (key: string): DimOverride => (st.overrides[key] ??= {});
  const tidy = (key: string) => {
    const o = st.overrides[key];
    if (o && !o.hidden && !o.tol && !o.prefix && !o.suffix) delete st.overrides[key];
  };
  const numOf = (v: string): number | null => {
    const n = Number(v.replace(/^\+/, ""));
    return v.trim() !== "" && Number.isFinite(n) ? n : null;
  };
  let renderedSig = "";
  function renderSelected(force = true) {
    const info = sheet?.dims.find((d) => d.key === selected);
    const sig = `${selected}|${info ? 1 : 0}`;
    if (!force && sig === renderedSig) {
      const t = selBox.querySelector("#drawseltext");
      if (t && info) t.textContent = info.text;
      return;
    }
    renderedSig = sig;
    selBox.replaceChildren(h("h4", {}, "Selected dimension"));
    if (!selected || !info) {
      selBox.append(h("div", { class: "note" }, "Click a dimension in the preview to select the dimension."));
      return;
    }
    const key = selected;
    const o = st.overrides[key] ?? {};
    selBox.append(h("div", { class: "ddlg-sel" }, h("b", { id: "drawseltext" }, info.text), h("span", {}, info.desc)));
    const tolBox = h("div", { class: "ddlg-tol" });
    const paintTol = () => {
      const t = st.overrides[key]?.tol;
      tolBox.replaceChildren();
      if (t && "sym" in t) {
        tolBox.append(row("Plus or minus (mm)", text("dd-sym", String(t.sym), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { sym: Math.abs(n) })); }, "short")));
      } else if (t) {
        tolBox.append(
          row("Upper limit (mm)", text("dd-upper", String(t.upper), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { upper: n, lower: (overrideOf(key).tol as any)?.lower ?? 0 })); }, "short")),
          row("Lower limit (mm)", text("dd-lower", String(t.lower), (v) => { const n = numOf(v); if (n !== null) change(() => (overrideOf(key).tol = { upper: (overrideOf(key).tol as any)?.upper ?? 0, lower: n })); }, "short")),
        );
      }
    };
    selBox.append(
      h("button", { type: "button", class: "btn", id: "dd-hide", onclick: () => { change(() => (overrideOf(key).hidden = true)); selected = null; renderSelected(); } }, "Hide dimension"),
      row("Tolerance", seg([{ v: "none", label: "None" }, { v: "sym", label: "±" }, { v: "lim", label: "Limits" }], () => tolKind2(key), (v) => {
        change(() => {
          const ov = overrideOf(key);
          if (v === "none") delete ov.tol;
          else if (v === "sym") ov.tol = { sym: 0.1 };
          else ov.tol = { upper: 0.1, lower: -0.1 };
          tidy(key);
        });
        paintTol();
      }, "dd-tolkind")),
      tolBox,
      row("Prefix", text("dd-prefix", o.prefix ?? "", (v) => change(() => { if (v) overrideOf(key).prefix = v; else delete overrideOf(key).prefix; tidy(key); }), "wide")),
      row("Suffix", text("dd-suffix", o.suffix ?? "", (v) => change(() => { if (v) overrideOf(key).suffix = v; else delete overrideOf(key).suffix; tidy(key); }), "wide")),
      h("button", { type: "button", class: "btn", id: "dd-reset", onclick: () => { change(() => delete st.overrides[key]); renderSelected(); } }, "Reset dimension"),
    );
    paintTol();
  }
  const tolKind2 = (key: string): string => {
    const t = st.overrides[key]?.tol;
    return t ? ("sym" in t ? "sym" : "lim") : "none";
  };

  function renderHidden() {
    hiddenBox.replaceChildren(h("h4", {}, "Hidden dimensions"));
    const list: DimInfo[] = sheet?.hiddenDims ?? [];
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

  // ----- controls -----
  const side = h("aside", { class: "ddlg-side" });
  const build = () => {
    side.replaceChildren(
      h("h4", {}, "Sheet"),
      row("Sheet size", select("dd-sheet", [{ v: "auto", label: "Auto (smallest ANSI)" }, ...SHEETS.map((s) => ({ v: s.size, label: s.label }))], st.sheet, (v) => change(() => (st.sheet = v as DrawingSettings["sheet"])))),
      row("Scale", select("dd-scale", [{ v: "auto", label: "Auto" }, ...STD_SCALES.map((s) => ({ v: String(s.v), label: s.label }))], String(st.scale), (v) => change(() => (st.scale = v === "auto" ? "auto" : Number(v))))),
      h("h4", {}, "Views"),
      h("div", { class: "ddlg-checks" },
        toggle("dd-front", "Front", () => st.views.front, (v) => change(() => (st.views.front = v))),
        toggle("dd-top", "Top", () => st.views.top, (v) => change(() => (st.views.top = v))),
        toggle("dd-right", "Right", () => st.views.right, (v) => change(() => (st.views.right = v))),
        toggle("dd-iso", "Isometric", () => st.views.iso, (v) => change(() => (st.views.iso = v))),
      ),
      toggle("dd-section", "Section A-A", () => st.section, (v) => change(() => (st.section = v))),
      row("Section replaces", seg([{ v: "y", label: "Front view" }, { v: "x", label: "Right view" }], () => st.sectionAxis, (v) => change(() => (st.sectionAxis = v as DrawingSettings["sectionAxis"])), "dd-secaxis")),
      row("Offset from middle (mm)", text("dd-secoff", String(st.sectionOffset), (v) => { const n = numOf(v); if (n !== null) change(() => (st.sectionOffset = n)); }, "short")),
      secNote,
      h("h4", {}, "Dimensions"),
      row("Positions", seg([{ v: "baseline", label: "Baseline" }, { v: "ordinate", label: "Ordinate" }], () => st.dimStyle, (v) => change(() => (st.dimStyle = v as DrawingSettings["dimStyle"])), "dd-style")),
      row("Decimal places", select("dd-decimals", [0, 1, 2, 3, 4].map((n) => ({ v: String(n), label: String(n) })), String(st.decimals), (v) => change(() => (st.decimals = Number(v))))),
      row("Units", seg([{ v: "mm", label: "mm" }, { v: "inch", label: "inch [mm]" }], () => st.units, (v) => change(() => (st.units = v as DrawingSettings["units"])), "dd-units")),
      selBox,
      hiddenBox,
      h("h4", {}, "Title block"),
      row("General tolerance", text("dd-tol", st.tolerance, (v) => change(() => (st.tolerance = v)), "wide")),
      row("Drawn by", text("dd-by", st.drawnBy, (v) => change(() => (st.drawnBy = v)), "wide")),
      row("Drawing number", text("dd-num", st.number, (v) => change(() => (st.number = v)), "wide")),
      row("Revision", text("dd-rev", st.revision, (v) => change(() => (st.revision = v)), "short")),
    );
    renderSelected();
    renderHidden();
  };
  build();

  // ----- dialog frame -----
  const save = async (kind: "pdf" | "dxf") => {
    try {
      const s = JSON.parse(JSON.stringify(st));
      const ok =
        kind === "pdf"
          ? await host.write(`${host.baseName()}-drawing.pdf`, await host.pdf(s), "application/pdf", "PDF", "pdf")
          : await host.write(`${host.baseName()}-drawing.dxf`, await host.dxf(s), "image/vnd.dxf", "DXF", "dxf");
      if (ok) host.toast(`Exported the drawing as ${kind.toUpperCase()}`);
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
    }
  };
  const overlay = h("div", { id: "drawdlg", class: "ddlg-dim" },
    h("div", { class: "ddlg", role: "dialog", "aria-label": "Drawing" },
      h("header", {}, h("h3", {}, "Drawing"), status),
      h("div", { class: "ddlg-body" }, preview, side),
      h("footer", {},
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
    if (ev.key === "Escape") close();
  };
  window.addEventListener("keydown", onKey, true);
  overlay.addEventListener("mousedown", (ev) => {
    if (ev.target === overlay) close();
  });
  const close = () => {
    clearTimeout(timer);
    seq++;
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
