// The 3D Print panel: which face goes on the print bed, what the printer will have trouble with, and the export of
// the part as laid on the bed. The checks are in printcheck.ts; the printers and the limits in printers.ts.

import type { BuildResult } from "./engine.ts";
import type { Feature, V3 } from "./model.ts";
import type { RecognizedHole } from "./recognize.ts";
import type { TriMesh } from "./meshexport.ts";
import { to3MF, toSTL } from "./meshexport.ts";
import { bedChoices, bedFrame, fitsBed, onBed, wallCheck } from "./printcheck.ts";
import type { BedChoice, WallCheck } from "./printcheck.ts";
import { PRINTERS, PRINT_DEFAULTS } from "./printers.ts";
import { evalNumber, fmtLen, fmtNum, getLengthUnit, h } from "./util.ts";
import type { Viewer } from "./viewer.ts";

export interface PrintHost {
  viewer: Viewer;
  /** The part as built: mesh, faces, volume. Null if there is no solid. */
  result(): BuildResult | null;
  features(): Feature[];
  material(): { name: string; density: number } | undefined;
  holes(): Promise<RecognizedHole[]>;
  printMesh(features: Feature[], clearance: number): Promise<TriMesh>;
  write(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean>;
  baseName(): string;
  toast(msg: string, ms?: number): void;
  /** The panel was closed. */
  closed(): void;
}

export interface Settings {
  printer: string;
  angle: number;
  minWall: number;
  minHole: number;
  clearance: number;
  format: "3mf" | "stl";
}
const KEY = "mill-print";

/** The print settings last used (printer, limits, hole clearance, file type), or the defaults. */
export function loadSettings(): Settings {
  const d: Settings = { printer: PRINTERS[0].id, angle: PRINT_DEFAULTS.supportAngle, minWall: PRINT_DEFAULTS.minWall, minHole: PRINT_DEFAULTS.minHole, clearance: PRINT_DEFAULTS.holeClearance, format: "3mf" };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    for (const k of ["angle", "minWall", "minHole", "clearance"] as const) if (typeof s[k] === "number" && isFinite(s[k]) && s[k] >= 0) d[k] = s[k];
    if (PRINTERS.some((p) => p.id === s.printer)) d.printer = s.printer;
    if (s.format === "stl") d.format = "stl";
  } catch {
    // settings that cannot be read fall back to the defaults
  }
  return d;
}

/** A plain name for the way a part is laid: by the side that goes down. */
function sideName(down: V3): string {
  const names: [V3, string][] = [[[0, 0, -1], "Bottom"], [[0, 0, 1], "Top"], [[0, -1, 0], "Front"], [[0, 1, 0], "Back"], [[-1, 0, 0], "Left side"], [[1, 0, 0], "Right side"]];
  const hit = names.find(([d]) => d[0] * down[0] + d[1] * down[1] + d[2] * down[2] > 0.999);
  return hit ? hit[1] : "A slanted face";
}
const area = (mm2: number): string => (mm2 >= 100 ? `${fmtNum(mm2 / 100, mm2 >= 1000 ? 0 : 1)} cm²` : `${fmtNum(mm2, 0)} mm²`);

export interface PrintPanel {
  close(): void;
  /** The part was built again: work the checks out anew. */
  refresh(): void;
}

export function openPrintPanel(host: PrintHost): PrintPanel {
  const set = loadSettings();
  const el = h("div", { id: "printpanel", class: "glass" });
  document.getElementById("viewport")!.append(el);
  let choices: BedChoice[] = [];
  let chosen = 0; // index into choices
  let walls: WallCheck | null = null;
  let holes: RecognizedHole[] | null = null;
  let busy = false;
  let open = true;
  let run = 0;

  const save = () => localStorage.setItem(KEY, JSON.stringify(set));
  const printer = () => PRINTERS.find((p) => p.id === set.printer)!;

  /** The slow checks (walls, holes), worked out once for a build of the part. */
  const measure = (): void => {
    const r = host.result();
    const mine = ++run;
    walls = null;
    holes = null;
    if (!r?.mesh) return;
    // The wall check takes a moment on a large part: the panel shows first, then the result.
    setTimeout(() => {
      if (mine !== run || !open) return;
      const now = host.result();
      if (!now?.mesh) return;
      walls = wallCheck(now.mesh, set.minWall);
      render();
    }, 30);
    void host.holes().then((found) => {
      if (mine !== run || !open) return;
      holes = found;
      render();
    }).catch(() => {
      if (mine === run) holes = [];
    });
  };

  const choose = (): void => {
    const r = host.result();
    const keep = choices[chosen]?.down;
    choices = r?.mesh ? bedChoices(r.mesh, r.faces, set.angle) : [];
    // The same way down stays chosen through a change of settings or of the part, if that way still exists.
    const again = keep ? choices.findIndex((c) => c.down[0] * keep[0] + c.down[1] * keep[1] + c.down[2] * keep[2] > 0.999) : -1;
    chosen = again >= 0 ? again : 0;
  };

  const preview = (): void => {
    const r = host.result();
    const c = choices[chosen];
    if (!r?.mesh || !c) return host.viewer.setPrintPreview(null);
    const bed = printer().bed;
    const frame = bedFrame(r.mesh, c.down, [bed[0], bed[1]]);
    host.viewer.setPrintPreview({ down: c.down, angle: set.angle, thinFaces: walls ? walls.faces : [], bed: { o: frame.o, x: frame.x, y: frame.y, z: frame.z, size: [bed[0], bed[1]] } });
  };

  const number = (key: keyof Pick<Settings, "angle" | "minWall" | "minHole" | "clearance">, label: string, unit: string, title: string, max: number): HTMLElement => {
    const input = h("input", { type: "text", value: fmtNum(set[key], 3), spellcheck: false, "data-key": `print-${key}` }) as HTMLInputElement;
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") input.blur();
    });
    input.addEventListener("change", () => {
      const v = evalNumber(input.value);
      if (v === null || !isFinite(v) || v < 0 || v > max) return void input.classList.add("bad");
      set[key] = v;
      save();
      if (key === "angle") choose();
      if (key === "minWall") measure();
      render();
    });
    return h("div", { class: "field", title }, h("label", {}, label), input, h("span", { class: "unit" }, unit));
  };

  const exportNow = async (): Promise<void> => {
    const r = host.result();
    const c = choices[chosen];
    if (!r?.mesh || !c || busy) return;
    busy = true;
    render();
    try {
      const fine = await host.printMesh(host.features(), set.clearance);
      const bed = printer().bed;
      const laid = onBed(fine, bedFrame(fine, c.down, [bed[0], bed[1]]));
      const base = host.baseName();
      const data = set.format === "3mf" ? to3MF(laid, base) : toSTL(laid, base);
      const ok = await host.write(`${base}.${set.format}`, data, set.format === "3mf" ? "model/3mf" : "model/stl", set.format.toUpperCase(), set.format);
      if (ok) host.toast(`Saved ${base}.${set.format} for the ${printer().name}: ${fmtNum(fine.indices.length / 3, 0)} triangles, laid with the ${sideName(c.down).toLowerCase()} on the bed${set.clearance ? `, holes ${fmtNum(set.clearance, 3)} mm larger` : ""}`, 6000);
    } catch (err: any) {
      host.toast(String(err?.message ?? err), 6000);
    } finally {
      busy = false;
      if (open) render();
    }
  };

  function render(): void {
    if (!open) return;
    el.innerHTML = "";
    el.append(h("h3", {}, h("span", {}, "3D Print")), h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => close() }, "✕"));
    const r = host.result();
    if (!r?.mesh) {
      el.append(h("div", { class: "note" }, "There is no solid to print yet."));
      host.viewer.setPrintPreview(null);
      return;
    }
    const p = printer();
    // Printer.
    const pick = h("select", { "data-key": "print-printer", title: "The printer sets the size of the bed" }) as HTMLSelectElement;
    for (const q of PRINTERS) pick.append(h("option", { value: q.id, selected: q.id === set.printer }, q.name));
    pick.addEventListener("change", () => {
      set.printer = pick.value;
      save();
      render();
    });
    el.append(h("div", { class: "field" }, h("label", {}, "Printer"), pick));
    // The face on the bed.
    const c = choices[chosen];
    const way = h("select", { "data-key": "print-bed", title: "The side of the part that lies on the bed. The first choice needs the least support" }) as HTMLSelectElement;
    choices.forEach((q, k) => way.append(h("option", { value: String(k), selected: k === chosen }, `${sideName(q.down)}${q.asModeled ? " (as modeled)" : ""}: ${q.overhang < 0.5 ? "no support" : `support ${area(q.overhang)}`}`)));
    way.addEventListener("change", () => {
      chosen = Number(way.value);
      render();
    });
    el.append(h("div", { class: "field stack" }, h("label", {}, "On the bed"), way));
    if (chosen !== 0) el.append(h("div", { class: "note" }, `The ${sideName(choices[0].down).toLowerCase()} on the bed needs the least support.`));

    // The report.
    const report = h("div", { class: "printreport" });
    const line = (key: string, ok: boolean, text: string) => report.append(h("div", { class: `printline${ok ? "" : " warn"}`, "data-key": `print-${key}` }, h("span", { class: "printmark" }, ok ? "✓" : "!"), h("span", {}, text)));
    const mesh = r.mesh;
    const frame = bedFrame(mesh, c.down, [p.bed[0], p.bed[1]]);
    const size = `${fmtLen(frame.size[0], 2)} × ${fmtLen(frame.size[1], 2)} × ${fmtLen(frame.size[2], 2)} ${getLengthUnit()}`;
    const fits = fitsBed(frame.size, p.bed);
    line("size", fits, fits ? `Size on the bed ${size}: inside the ${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]} mm of the ${p.name}` : `Size on the bed ${size}: too large for the ${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]} mm of the ${p.name}`);
    if (p.note && fits) report.append(h("div", { class: "note" }, `${p.note}.`));
    line("support", c.overhang < 0.5, c.overhang < 0.5 ? "No surface needs support" : `${area(c.overhang)} of surface needs support (orange): surfaces that face the bed and lean less than ${fmtNum(set.angle, 1)}° from the horizontal`);
    if (!walls) report.append(h("div", { class: "printline", "data-key": "print-walls" }, h("span", { class: "printmark" }, "…"), h("span", {}, "Measuring the walls")));
    else if (!isFinite(walls.thinnest)) line("walls", true, "No wall was found to measure");
    else line("walls", walls.thinnest >= set.minWall, walls.thinnest >= set.minWall ? `Thinnest wall ${fmtLen(walls.thinnest, 2)} ${getLengthUnit()}` : `Thinnest wall ${fmtLen(walls.thinnest, 2)} ${getLengthUnit()}, below the limit of ${fmtLen(set.minWall, 2)} ${getLengthUnit()} (blue)`);
    if (holes) {
      const small = holes.filter((q) => q.diameter < set.minHole - 1e-9);
      if (!holes.length) line("holes", true, "No round holes");
      else if (!small.length) line("holes", true, `${holes.length} round hole${holes.length === 1 ? "" : "s"}, the smallest ⌀${fmtLen(Math.min(...holes.map((q) => q.diameter)), 2)} ${getLengthUnit()}`);
      else line("holes", false, `${small.length} hole${small.length === 1 ? "" : "s"} below ⌀${fmtLen(set.minHole, 2)} ${getLengthUnit()} (the smallest ⌀${fmtLen(Math.min(...small.map((q) => q.diameter)), 2)}): such holes tend to close up in the print`);
    }
    const mat = host.material();
    const cm3 = r.volume / 1000;
    report.append(h("div", { class: "printline", "data-key": "print-mass" }, h("span", { class: "printmark" }, ""), h("span", {}, mat ? `Volume ${fmtNum(cm3, 2)} cm³: at most ${fmtNum(cm3 * mat.density, cm3 * mat.density < 10 ? 2 : 1)} g of ${mat.name}, if printed solid` : `Volume ${fmtNum(cm3, 2)} cm³. Choose a material for the part to see the mass`)));
    el.append(report);

    // Limits and export.
    el.append(h("h4", {}, "Limits"));
    el.append(
      number("angle", "Support below", "°", "Bambu Studio adds support under a surface that leans less than this from the horizontal (30° unless changed there)", 89),
      number("minWall", "Thinnest wall", "mm", "Walls thinner than this are marked. 0.8 mm is two printed lines of the 0.4 mm nozzle", 100),
      number("minHole", "Smallest hole", "mm", "Round holes below this diameter are counted. Small holes tend to close up in the print", 100),
      number("clearance", "Hole clearance", "mm", "Added to the diameter of each hole made with the Hole tool, in the exported file only. Printed holes come out smaller than drawn", 5),
    );
    const seg = h("div", { class: "seg", id: "printformat" });
    for (const [v, label] of [["3mf", "3MF"], ["stl", "STL"]] as ["3mf" | "stl", string][]) seg.append(h("button", { class: set.format === v ? "on" : "", "data-v": v, onclick: () => { set.format = v; save(); render(); } }, label));
    el.append(h("div", { class: "field", title: "3MF records that the lengths are millimeters; STL holds bare numbers" }, h("label", {}, "File"), seg));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "print-export", disabled: busy, onclick: () => void exportNow() }, busy ? "Preparing the file" : "Export for Printing")));
    el.append(h("div", { class: "note" }, "The file holds the part as laid on the bed, with a fine mesh on curved faces. Supports, infill and layers are set in the slicer."));
    preview();
  }

  function close(): void {
    if (!open) return;
    open = false;
    run++;
    el.remove();
    host.viewer.setPrintPreview(null);
    host.closed();
  }

  choose();
  measure();
  render();
  return {
    close,
    refresh: () => {
      choose();
      measure();
      render();
    },
  };
}
