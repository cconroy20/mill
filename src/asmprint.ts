// The 3D Print panel of an assembly, which prints the assembly in one of two ways. Printed parts: the printer, the
// changes for printing that each printed part takes (printmods.ts), the round fits between placed parts that the print
// loosens, and the export of the printed parts on plates; the fits are found as the panel opens and marked on the parts,
// and the changes to each part are listed after the export. Scaled model: the assembly made small, in one print piece or
// a piece for each sub-assembly (scaledmodel.ts), with the parts that are too small left out and drawn faint.

import type { Fit, PrintChange } from "./printmods.ts";
import { PRINTERS } from "./printers.ts";
import type { Settings } from "./printui.ts";
import { saveSettings } from "./printui.ts";
import { EDGE_GAP, MODEL_DEFAULTS, bedRoom, fitScale } from "./scaledmodel.ts";
import { scaleBar } from "./scalebar.ts";
import type { ScaleBar } from "./scalebar.ts";
import type { ModelPlan, ModelSettings } from "./scaledmodel.ts";
import { fieldRow, fmtLen, fmtNum, getLengthUnit, h, numberInput } from "./util.ts";

/** The settings of the scaled model, with the way the panel prints the assembly. */
export interface ModelPanel extends ModelSettings {
  mode: "parts" | "model";
}
const MODEL_KEY = "mill-print-model";

/** The settings of the scaled model last used, or the defaults. */
export function loadModelSettings(): ModelPanel {
  const d: ModelPanel = { ...MODEL_DEFAULTS, mode: "parts" };
  try {
    const s = JSON.parse(localStorage.getItem(MODEL_KEY) ?? "{}");
    for (const k of ["ratio", "minSize", "minWall", "outlineSize", "gap", "reach"] as const) if (typeof s[k] === "number" && isFinite(s[k]) && s[k] > 0) d[k] = s[k];
    if (typeof s.barFraction === "number" && s.barFraction > 0 && s.barFraction <= 1) d.barFraction = s.barFraction;
    // Settings saved before the ties existed take the defaults that came with them: one piece, and no slabs.
    const before = typeof s.tie !== "boolean";
    for (const k of ["fit", "thicken", "bought", "outline", "joiners", "fill", "tie", "skin", "slabs", "bar"] as const) if (typeof s[k] === "boolean" && !(before && k === "slabs")) d[k] = s[k];
    if ((s.pieces === "whole" || s.pieces === "groups") && !before) d.pieces = s.pieces;
    if (s.mode === "parts" || s.mode === "model") d.mode = s.mode;
  } catch {
    // settings that cannot be read fall back to the defaults
  }
  return d;
}

export function saveModelSettings(m: ModelPanel): void {
  try {
    localStorage.setItem(MODEL_KEY, JSON.stringify(m));
  } catch {
    // no storage: the settings last for this session only
  }
}

export interface AsmPrintState {
  /** The round fits found, or null while the search is under way. */
  fits: Fit[] | null;
  busy: boolean;
  /** The placements that go on the plates, the distinct parts among them, and the pieces left out. */
  counts: { printed: number; distinct: number; hardware: number; bought: number };
  /** The changes the last export made, by part. */
  made: { part: string; changes: PrintChange[]; skipped: PrintChange[] }[] | null;
  /** The scaled model as the settings make it, while the panel shows the scaled model. */
  plan: ModelPlan | null;
  /** The pieces of the scaled model at the last export, as laid on the bed (size along the bed's X, Y and Z). */
  pieces: { name: string; size: [number, number, number]; fits: boolean; loose: boolean }[] | null;
}

export interface AsmPrintHost {
  /** A setting changed; `refit` when the round fits must be found again. */
  changed(refit: boolean): void;
  export(): void;
  close(): void;
  /** The panel turned to printed parts or to the scaled model, or a setting of the scaled model changed. */
  modelChanged(): void;
  exportModel(): void;
}

/**
 * The scale bar of a model at 1:ratio on a bed `bed` wide: its band at most the share of the bed's width the settings
 * ask for, its plate within the bed less the space kept at its edges. Null where none fits or none is asked for.
 */
export function modelBar(ratio: number, bed: number, mset: ModelSettings): ScaleBar | null {
  return mset.bar ? scaleBar(1 / ratio, mset.barFraction * bed, bed - 2 * EDGE_GAP, getLengthUnit(), `1:${fmtNum(ratio, 2)}`) : null;
}

/** The most fits listed by name; the rest are counted. */
const LISTED = 24;

export function renderAsmPrint(el: HTMLElement, st: AsmPrintState, set: Settings, mset: ModelPanel, host: AsmPrintHost): void {
  el.classList.add("show");
  el.append(h("h3", {}, h("span", {}, "3D Print")), h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => host.close() }, "✕"));
  const modes = h("div", { class: "seg", "data-key": "aprint-mode" });
  for (const [m, label, title] of [
    ["parts", "Printed parts", "The parts that are made, each at full size on the plates, changed for printing"],
    ["model", "Scaled model", "The whole assembly made small, as a model to look at"],
  ] as const) {
    modes.append(h("button", { class: mset.mode === m ? "on" : "", "data-key": `aprint-mode-${m}`, title, onclick: () => {
      if (mset.mode === m) return;
      mset.mode = m;
      saveModelSettings(mset);
      host.modelChanged();
    } }, label));
  }
  el.append(h("div", { class: "field" }, modes));
  if (mset.mode === "model") return renderModel(el, st, set, mset, host);
  const { printed, distinct, hardware, bought } = st.counts;
  const left = [hardware ? `${hardware} piece${hardware === 1 ? "" : "s"} of hardware` : "", bought ? `${bought} bought part${bought === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
  el.append(h("div", { class: "note", "data-key": "aprint-count" }, `${printed} printed part${printed === 1 ? "" : "s"} (${distinct} distinct) go on plates, each laid on the face that needs the least support.${left ? ` Left out: ${left}.` : ""}`));
  const save = (refit = false) => {
    saveSettings(set);
    host.changed(refit);
  };
  const pick = h("select", { "data-key": "aprint-printer", title: "The printer sets the size of the plates" }) as HTMLSelectElement;
  for (const q of PRINTERS) pick.append(h("option", { value: q.id, selected: q.id === set.printer }, q.name));
  pick.addEventListener("change", () => {
    set.printer = pick.value;
    save();
  });
  el.append(h("div", { class: "field" }, h("label", {}, "Printer"), pick));

  const toggle = (key: "teardrop" | "bedEdges" | "inserts" | "fits", label: string, title: string): HTMLElement => {
    const box = h("input", { type: "checkbox", checked: set[key], "data-key": `aprint-${key}` }) as HTMLInputElement;
    box.addEventListener("change", () => {
      set[key] = box.checked;
      save(key === "fits");
    });
    return h("label", { class: "check", title }, box, label);
  };
  const number = (key: "chamfer" | "clearance" | "gap", label: string, title: string): HTMLElement =>
    fieldRow(label, numberInput(set[key], (v) => {
      set[key] = v;
      save(key === "gap");
    }, { key: `aprint-${key}`, ok: (v) => v >= 0 && v <= 5 }), "mm", title);

  el.append(h("h4", {}, "Changes for printing"));
  el.append(toggle("teardrop", "Teardrop holes", "A hole that lies on its side takes a 45° peak at the top, so the top prints without support"));
  el.append(toggle("bedEdges", "Chamfers on the bed", "A fillet on the bed becomes a 45° chamfer; the steep edges on the bed take a small chamfer"));
  if (set.bedEdges) el.append(number("chamfer", "Chamfer", "The chamfer on the steep edges that stand on the bed"));
  el.append(toggle("inserts", "Heat-set inserts", "A tapped hole becomes a hole for a heat-set insert of the same thread"));
  el.append(number("clearance", "Hole clearance", "Added to the diameter of each hole made with the Hole tool"));

  el.append(h("h4", {}, "Round fits"));
  el.append(toggle("fits", "Looser round fits", "Where a shaft sits in a hole of another part and the gap is smaller than asked for, the printed hole is cut larger (or, in a bought part, the printed shaft is turned down). Screws, nuts and pins from the library are left alone"));
  if (set.fits) {
    el.append(number("gap", "Gap", "The gap between the shaft and the hole, on the radius"));
    const list = h("div", { class: "printchanges", "data-key": "aprint-fitlist" });
    const unit = getLengthUnit();
    const dia = (r: number) => `⌀${fmtLen(2 * r, 3)}`;
    if (!st.fits) list.append(h("div", { class: "printchange" }, h("span", { class: "dots" }, "Looking for round fits between the placed parts")));
    for (const f of (st.fits ?? []).slice(0, LISTED)) {
      const what = f.side === "bore" ? `hole of ${f.bore.name} ${dia(f.bore.r)} → ${dia(f.cut.r)} ${unit}` : `${f.shaft.name} ${dia(f.shaft.r)} → ${dia(f.cut.r)} ${unit}`;
      list.append(h("div", { class: "printchange" }, `${f.shaft.name} in ${f.bore.name}: ${what}`));
    }
    if (st.fits && st.fits.length > LISTED) list.append(h("div", { class: "printchange" }, `and ${st.fits.length - LISTED} more`));
    if (st.fits && !st.fits.length) list.append(h("div", { class: "printchange" }, "No round fit is tighter than the gap"));
    el.append(list);
  }

  if (st.made) {
    el.append(h("h4", {}, "Made at the last export"));
    const list = h("div", { class: "printchanges", "data-key": "aprint-made" });
    for (const m of st.made) {
      for (const c of m.changes) list.append(h("div", { class: "printchange" }, `${m.part}, ${c.text}`));
      for (const c of m.skipped) list.append(h("div", { class: "printchange left" }, `${m.part}, ${c.text}`));
    }
    if (!st.made.some((m) => m.changes.length || m.skipped.length)) list.append(h("div", { class: "printchange" }, "No part needed a change"));
    el.append(list);
  }
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "aprint-export", disabled: st.busy, onclick: () => host.export() }, "Export")));
}

/** The scaled model: the scale, what goes in, the pieces, and the export. */
function renderModel(el: HTMLElement, st: AsmPrintState, set: Settings, mset: ModelPanel, host: AsmPrintHost): void {
  const plan = st.plan;
  const save = () => {
    saveModelSettings(mset);
    host.modelChanged();
  };
  const pick = h("select", { "data-key": "aprint-printer", title: "The printer sets the size of the bed, which the model must fit" }) as HTMLSelectElement;
  for (const q of PRINTERS) pick.append(h("option", { value: q.id, selected: q.id === set.printer }, q.name));
  pick.addEventListener("change", () => {
    set.printer = pick.value;
    saveSettings(set);
    host.modelChanged();
  });
  el.append(h("div", { class: "field" }, h("label", {}, "Printer"), pick));
  const check = (key: "fit" | "thicken" | "bought" | "outline" | "joiners" | "fill" | "tie" | "skin" | "slabs" | "bar", label: string, title: string): HTMLElement => {
    const box = h("input", { type: "checkbox", checked: mset[key], "data-key": `aprint-${key}` }) as HTMLInputElement;
    box.addEventListener("change", () => {
      mset[key] = box.checked;
      save();
    });
    return h("label", { class: "check", title }, box, label);
  };
  const number = (key: "ratio" | "minSize" | "minWall" | "outlineSize" | "gap" | "reach" | "barFraction", label: string, unit: string, title: string, ok: (v: number) => boolean): HTMLElement =>
    fieldRow(label, numberInput(mset[key], (v) => {
      mset[key] = v;
      save();
    }, { key: `aprint-${key}`, ok }), unit, title);

  el.append(h("h4", {}, "Scale"));
  el.append(check("fit", "Fit the bed", "The largest scale at which each piece fits the bed of the printer, rounded to two figures"));
  if (!mset.fit) el.append(number("ratio", "Scale 1 :", "", "The model is this many times smaller than the assembly", (v) => v >= 1 && v <= 100000));
  el.append(check("bar", "Scale bar", "A flat bar prints with the pieces, marked off in equal parts, with the length the bar stands for and the scale"));
  if (mset.bar) {
    el.append(number("barFraction", "Bar length", "of the bed", "The longest the band of the bar may be, as a share of the width of the bed; the bar stands for the longest round length that fits", (v) => v > 0 && v <= 1));
    const bar = plan?.pieces.length ? modelBar(plan.ratio, PRINTERS.find((p) => p.id === set.printer)!.bed[0], mset) : null;
    if (bar) el.append(h("div", { class: "note", "data-key": "aprint-barnote" }, `The bar stands for ${bar.label} and is ${fmtNum(bar.length, 0)} mm long at 1:${fmtNum(plan!.ratio, 2)}.`));
    else if (plan?.pieces.length) el.append(h("div", { class: "note", "data-key": "aprint-barnote" }, "No round length fits in that share of the bed."));
  }
  if (plan) {
    const n = plan.pieces.reduce((a, p) => a + p.items.length, 0);
    const size = plan.size.map((v) => fmtNum(v, 0)).join(" × ");
    const pieces = plan.pieces.length === 1 ? "one piece" : `${plan.pieces.length} pieces`;
    const { small, hardware, bought, unbuilt } = plan.left;
    const left = [
      small ? `${count(small)} part${small === 1 ? "" : "s"} shorter than ${fmtNum(mset.minSize, 2)} mm` : "",
      hardware ? `${count(hardware)} piece${hardware === 1 ? "" : "s"} of hardware` : "",
      bought ? `${count(bought)} bought part${bought === 1 ? "" : "s"}` : "",
      unbuilt ? `${count(unbuilt)} part${unbuilt === 1 ? "" : "s"} with no solid` : "",
    ].filter(Boolean);
    const thick = plan.thickened ? ` ${count(plan.thickened)} thin part${plan.thickened === 1 ? " is" : "s are"} thickened to ${fmtNum(mset.minWall, 2)} mm.` : "";
    const outlined = plan.outlined ? ` ${count(plan.outlined)} small sub-assembl${plan.outlined === 1 ? "y prints" : "ies print"} as solid outline${plan.outlined === 1 ? "" : "s"}, in place of ${count(plan.outlinedParts)} parts.` : "";
    const what = [n ? `${count(n)} part${n === 1 ? "" : "s"}` : "", plan.outlined ? `${count(plan.outlined)} outline${plan.outlined === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
    el.append(
      h("div", { class: "note", "data-key": "aprint-model" }, plan.pieces.length
        ? `At 1:${fmtNum(plan.ratio, 2)} the model measures ${size} mm, in ${pieces}, with ${what}.${left.length ? ` Left out: ${joinAnd(left)}.` : ""}${thick}${outlined}`
        : `At 1:${fmtNum(plan.ratio, 2)} no part is large enough to print.${left.length ? ` Left out: ${joinAnd(left)}.` : ""}`),
    );
  } else el.append(h("div", { class: "note", "data-key": "aprint-planning" }, h("span", { class: "dots" }, "Planning the scaled model")));

  el.append(h("h4", {}, "Parts"));
  el.append(number("minSize", "Smallest part", "mm", "The model leaves out the parts shorter than this at its scale", (v) => v > 0 && v <= 100));
  el.append(check("thicken", "Thicken thin parts", "A part thinner than the wall at the scale of the model is stretched to that thickness, across its thin direction"));
  if (mset.thicken) el.append(number("minWall", "Wall", "mm", "The thinnest wall that prints well", (v) => v > 0 && v <= 10));
  el.append(check("bought", "Bought parts", "Bought parts other than hardware, such as a motor or a rail, stay in the model. Screws, nuts and other hardware stay only where they join parts"));
  el.append(check("outline", "Outline small sub-assemblies", "A sub-assembly narrower than this at the scale of the model prints as one solid, the convex hull of its parts, if the hull is compact"));
  el.append(check("skin", "Skin only", "The parts that cannot be seen from outside their piece are left out, other than those that hold the seen parts together. The pieces look the same and print in less time"));
  if (mset.outline) el.append(number("outlineSize", "Narrower than", "mm", "The width at the scale of the model below which a sub-assembly prints as its outline", (v) => v > 0 && v <= 1000));

  el.append(h("h4", {}, "Pieces"));
  const pieces = h("select", { "data-key": "aprint-pieces", title: "The model as one print, or as a print for each sub-assembly at the top of the tree" }) as HTMLSelectElement;
  for (const [v, label] of [["whole", "One piece"], ["groups", "By sub-assembly"]] as const) pieces.append(h("option", { value: v, selected: mset.pieces === v }, label));
  pieces.addEventListener("change", () => {
    mset.pieces = pieces.value as ModelPanel["pieces"];
    save();
  });
  el.append(h("div", { class: "field" }, h("label", {}, "Print"), pieces));
  el.append(check("joiners", "Keep parts that join others", "Hardware, and parts too small for the model, stay where they join parts that would otherwise print apart"));
  el.append(check("fill", "Fill narrow gaps", "Small bars join parts that would otherwise print apart, where the gap between the parts is narrower than the width below at the scale of the model"));
  if (mset.fill) el.append(number("gap", "Narrower than", "mm", "The widest gap at the scale of the model that the bars cross", (v) => v > 0 && v <= 5));
  el.append(check("tie", "Tie loose parts", "A part that would still print apart is tied to the nearest part by rods, so that the piece prints whole"));
  if (mset.tie) el.append(number("reach", "Closer than", "mm", "The longest rod at the scale of the model", (v) => v > 0 && v <= 200));
  el.append(check("slabs", "Flat slabs", "A piece that needs much support is cut across into two flat slabs, to be glued together after printing. The cut goes where the cut removes the most support, often just under a ceiling, a lid or a ring"));
  if (plan?.pieces.length) {
    const list = h("div", { class: "printchanges", "data-key": "aprint-piecelist" });
    const room = bedRoom(PRINTERS.find((p) => p.id === set.printer)!.bed, mset);
    let over = 0;
    for (const p of plan.pieces) {
      const e = [0, 1, 2].map((k) => p.hi[k] - p.lo[k]) as [number, number, number];
      const large = fitScale([e], room) < plan.scale * (1 - 1e-9);
      const size = e.map((v) => fmtNum(v * plan.scale, 0)).join(" × ");
      const what = [p.items.length ? `${p.items.length} part${p.items.length === 1 ? "" : "s"}` : "", p.outlines.length ? `${p.outlines.length} outline${p.outlines.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
      if (large) over++;
      list.append(h("div", { class: `printchange${large ? " left" : ""}` }, `${p.name}: ${size} mm, ${what}${large ? ", larger than the bed" : ""}`));
    }
    el.append(list);
    if (over) el.append(h("div", { class: "note", "data-key": "aprint-sections" }, "A piece larger than the bed is cut into sections that fit, each closed by a flat face at the cut."));
  }
  if (st.pieces) {
    el.append(h("h4", {}, "Made at the last export"));
    const list = h("div", { class: "printchanges", "data-key": "aprint-madepieces" });
    const line = (p: { name: string; size: number[]; fits: boolean }) =>
      h("div", { class: `printchange${p.fits ? "" : " left"}` }, `${p.name}: ${p.size.map((v) => fmtNum(v, 0)).join(" × ")} mm on the bed${p.fits ? "" : ", still larger than the bed"}`);
    // Each piece, then its loose pieces: listed one by one up to LOOSE_LINES, else in one line with the largest.
    for (let k = 0; k < st.pieces.length; ) {
      const main = st.pieces[k++];
      list.append(line(main));
      const loose: typeof st.pieces = [];
      while (k < st.pieces.length && st.pieces[k].loose) loose.push(st.pieces[k++]);
      if (loose.length <= LOOSE_LINES) for (const p of loose) list.append(line(p));
      else {
        const big = loose.reduce((a, p) => (p.size[0] * p.size[1] * p.size[2] > a.size[0] * a.size[1] * a.size[2] ? p : a));
        const over = loose.filter((p) => !p.fits).length;
        list.append(h("div", { class: `printchange${over ? " left" : ""}` }, `${main.name}: ${loose.length} loose pieces, the largest ${big.size.map((v) => fmtNum(v, 0)).join(" × ")} mm${over ? `, ${over} still larger than the bed` : ""}`));
      }
    }
    el.append(list);
  }
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "aprint-export", disabled: st.busy || !plan?.pieces.length, onclick: () => host.exportModel() }, "Export")));
}

/** A count with commas between the thousands: 523,826. */
const count = (k: number): string => k.toLocaleString("en-US");

/** The most loose pieces of one piece listed line by line under "Made at the last export". A convention of this program. */
const LOOSE_LINES = 3;

/** "a", "a and b", "a, b and c". */
function joinAnd(list: string[]): string {
  return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}
