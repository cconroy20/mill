// Flat pattern dialog: the sheet metal part laid flat, drawn as the DXF file holds it (outline, bend lines and bend
// notes), with the size of the flat sheet.
import type { Sheet } from "./drawing.ts";
import type { SheetPrim } from "./dxf.ts";
import type { V2 } from "./model.ts";
import type { FlatPattern } from "./sheetmetal.ts";
import type { FlatSheet } from "./flatdrawing.ts";
import { writePDF } from "./pdf.ts";
import { writeDXF } from "./dxf.ts";
import { sheetToSVG } from "./drawingui.ts";
import { h } from "./util.ts";

/** What the dialog needs from the application. */
export interface FlatHost {
  pattern(): Promise<FlatPattern>;
  dxf(): Promise<string>;
  /** The flat pattern on a drawing sheet, with its table of bends. */
  drawing(): Promise<FlatSheet>;
  /** Write a file (a save dialog in the desktop app, a download in the browser); false if canceled. */
  write(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean>;
  baseName(): string;
  toast(msg: string): void;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mm = (v: number): string => String(Math.round(v * 100) / 100);

function shifted(p: SheetPrim, d: number): SheetPrim {
  const m = (q: V2): V2 => [q[0] + d, q[1] + d];
  switch (p.t) {
    case "line":
      return { ...p, a: m(p.a), b: m(p.b) };
    case "circle":
    case "arc":
      return { ...p, c: m(p.c) };
    case "poly":
      return { ...p, pts: p.pts.map(m) };
    case "text":
      return { ...p, p: m(p.p) };
    case "tri":
      return { ...p, pts: p.pts.map(m) as [V2, V2, V2] };
  }
}

/** Open the dialog; returns the function that closes it. */
export function openFlatDialog(host: FlatHost): () => void {
  document.getElementById("flatdlg")?.remove();
  const preview = h("div", { id: "flatprev", class: "ddlg-prev" }, h("div", { class: "ddlg-empty" }, "Laying the sheet flat"));
  const status = h("div", { id: "flatstatus", class: "ddlg-status" });
  const save = h("button", { type: "button", class: "btn primary", id: "flat-dxf", disabled: true }, "Save DXF") as HTMLButtonElement;
  save.addEventListener("click", async () => {
    try {
      if (await host.write(`${host.baseName()}-flat.dxf`, await host.dxf(), "image/vnd.dxf", "DXF", "dxf")) host.toast("Exported the flat pattern as DXF");
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
    }
  });
  const drawing = (kind: "pdf" | "dxf") => async () => {
    try {
      const sheet = await host.drawing();
      const ok = kind === "pdf"
        ? await host.write(`${host.baseName()}-flat.pdf`, writePDF(sheet.prims, sheet.w, sheet.h, `${host.baseName()} flat pattern`).buffer as ArrayBuffer, "application/pdf", "PDF", "pdf")
        : await host.write(`${host.baseName()}-flat-drawing.dxf`, writeDXF(sheet.prims), "image/vnd.dxf", "DXF", "dxf");
      if (ok) host.toast(`Saved the flat pattern drawing as ${kind.toUpperCase()}`);
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
    }
  };
  const savePdf = h("button", { type: "button", class: "btn", id: "flat-pdf", disabled: true, title: "The flat pattern on a drawing sheet, with a table of the bends" }, "Save Drawing PDF") as HTMLButtonElement;
  savePdf.addEventListener("click", drawing("pdf"));
  const saveDrawingDxf = h("button", { type: "button", class: "btn", id: "flat-drawing-dxf", disabled: true, title: "The flat pattern on a drawing sheet, with a table of the bends, as a DXF file" }, "Save Drawing DXF") as HTMLButtonElement;
  saveDrawingDxf.addEventListener("click", drawing("dxf"));
  const overlay = h("div", { id: "flatdlg", class: "ddlg-dim" },
    h("div", { class: "ddlg", role: "dialog", "aria-label": "Flat Pattern" },
      h("header", {}, h("h3", {}, "Flat Pattern"), status),
      h("div", { class: "ddlg-body one" }, preview),
      h("footer", {}, save, savePdf, saveDrawingDxf, h("span", { class: "grow" }), h("button", { type: "button", class: "btn", id: "flat-close", onclick: () => close() }, "Close")),
    ),
  );
  const onKey = (ev: KeyboardEvent) => {
    ev.stopPropagation();
    if (ev.key === "Escape") close();
  };
  window.addEventListener("keydown", onKey, true);
  overlay.addEventListener("mousedown", (ev) => {
    if (ev.target === overlay) close();
  });
  let open = true;
  const close = () => {
    open = false;
    window.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };
  document.body.append(overlay);
  host
    .pattern()
    .then((fp) => {
      if (!open) return;
      const margin = Math.max(4, 0.05 * Math.max(fp.w, fp.h));
      const sheet = { size: "flat", w: fp.w + 2 * margin, h: fp.h + 2 * margin, scale: 1, scaleLabel: "1:1", prims: fp.prims.map((p) => shifted(p, margin)), dims: [], hiddenDims: [], fits: true, frames: [] } as unknown as Sheet;
      // Line widths and dashes are set for a printed sheet; they follow the size of the pattern here, so that a small
      // part and a large one look alike on screen.
      const k = Math.max(sheet.w, sheet.h) / 280;
      preview.innerHTML = sheetToSVG(sheet)
        .replace(/stroke-width="([\d.]+)"/g, (_m, w) => `stroke-width="${+(Number(w) * k).toFixed(4)}"`)
        .replace(/stroke-dasharray="([\d.]+) ([\d.]+)"/g, (_m, a, b) => `stroke-dasharray="${+(Number(a) * k).toFixed(4)} ${+(Number(b) * k).toFixed(4)}"`);
      const n = fp.bends.length;
      status.textContent = `${mm(fp.w)} × ${mm(fp.h)} mm, ${n === 0 ? "no bends" : n === 1 ? "1 bend" : `${n} bends`}`;
      save.disabled = false;
      savePdf.disabled = false;
      saveDrawingDxf.disabled = false;
    })
    .catch((err: any) => {
      if (!open) return;
      preview.innerHTML = `<div class="ddlg-empty">${esc(String(err?.message ?? err))}</div>`;
    });
  return close;
}
