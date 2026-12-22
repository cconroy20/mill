// The 3D Print panel: which face goes on the print bed, what the printer will have trouble with, the changes that make
// the part print well (printmods.ts), shown on the part as laid on the bed, and the export of the part as changed. The
// checks are in printcheck.ts; the printers and the limits in printers.ts.

import type { BuildResult } from "./engine.ts";
import type { PrintReport } from "./kernel.ts";
import type { Feature, V3 } from "./model.ts";
import type { RecognizedHole } from "./recognize.ts";
import { to3MF, toSTL } from "./meshexport.ts";
import { bedChoices, bedFrame, bedLevel, fitsBed, onBed, overhangArea, wallCheck } from "./printcheck.ts";
import type { BedChoice, WallCheck } from "./printcheck.ts";
import type { PrintBuild } from "./printbuild.ts";
import type { PrintChange, PrintChoices } from "./printmods.ts";
import { DEFAULT_PRINTER, PRINTERS, PRINT_DEFAULTS, savedPrinter } from "./printers.ts";
import { fieldRow, fmtLen, fmtNum, getLengthUnit, h, numberInput, scrollHint } from "./util.ts";
import type { Viewer } from "./viewer.ts";

type FineMesh = { positions: Float32Array; normals: Float32Array; indices: Uint32Array };

export interface PrintHost {
  viewer: Viewer;
  /** The part as built: mesh, faces, volume. Null if there is no solid. */
  result(): BuildResult | null;
  features(): Feature[];
  material(): { name: string; density: number } | undefined;
  holes(): Promise<RecognizedHole[]>;
  /** The part built with the changes for the print: as shown on screen (`preview`), or the fine mesh of the file. */
  printPart(features: Feature[], print: PrintBuild, opts: { preview: true }): Promise<{ result: BuildResult; plan: PrintReport }>;
  printPart(features: Feature[], print: PrintBuild): Promise<{ mesh: FineMesh; plan: PrintReport }>;
  /** Show the part as changed for the print in the view, or the part as designed (null). */
  show(result: BuildResult | null): void;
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
  /** The changes for printing (printmods.ts), each on or off, the chamfer on the bed and the gap of a round fit, mm. */
  teardrop: boolean;
  bedEdges: boolean;
  inserts: boolean;
  chamfer: number;
  /** In an assembly: round fits tighter than `gap` are loosened. */
  fits: boolean;
  gap: number;
}
const KEY = "mill-print";

/** The print settings last used (printer, limits, changes for printing, file type), or the defaults. */
export function loadSettings(): Settings {
  const d: Settings = {
    printer: DEFAULT_PRINTER,
    angle: PRINT_DEFAULTS.supportAngle,
    minWall: PRINT_DEFAULTS.minWall,
    minHole: PRINT_DEFAULTS.minHole,
    clearance: PRINT_DEFAULTS.holeClearance,
    format: "3mf",
    teardrop: true,
    bedEdges: true,
    inserts: true,
    chamfer: PRINT_DEFAULTS.bedChamfer,
    fits: true,
    gap: PRINT_DEFAULTS.fitGap,
  };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    for (const k of ["angle", "minWall", "minHole", "clearance", "chamfer", "gap"] as const) if (typeof s[k] === "number" && isFinite(s[k]) && s[k] >= 0) d[k] = s[k];
    for (const k of ["teardrop", "bedEdges", "inserts", "fits"] as const) if (typeof s[k] === "boolean") d[k] = s[k];
    d.printer = savedPrinter(s.printer, s.v);
    if (s.format === "stl") d.format = "stl";
  } catch {
    // settings that cannot be read fall back to the defaults
  }
  return d;
}

export const saveSettings = (set: Settings): void => localStorage.setItem(KEY, JSON.stringify({ ...set, v: 2 }));

/** The changes the settings ask for. */
export const printChoices = (set: Settings): PrintChoices => ({ teardrop: set.teardrop, bedEdges: set.bedEdges, inserts: set.inserts, chamfer: set.chamfer, angle: set.angle, clearance: set.clearance });

/** True if the settings ask for any change to the part. */
export const anyChange = (set: Settings): boolean => set.teardrop || set.bedEdges || set.inserts || set.clearance > 0;

/** What the worker needs to build a part for the print, laid with `down` toward the bed. */
export const printBuildOf = (mesh: { positions: Float32Array; indices: Uint32Array }, down: V3, set: Settings): PrintBuild => ({ down, level: bedLevel(mesh, down), choices: printChoices(set), unit: getLengthUnit() === "in" ? "in" : "mm" });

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
  scrollHint(el);
  let choices: BedChoice[] = [];
  let chosen = 0; // index into choices
  let walls: WallCheck | null = null;
  let holes: RecognizedHole[] | null = null;
  let busy = false;
  let open = true;
  let run = 0;
  // The part as changed for the print, with the area that needs support; the build under way; why the build failed.
  let printed: { result: BuildResult; plan: PrintReport; overhang: number } | null = null;
  let building = false;
  let failed: string | null = null;
  let ask = 0;

  const save = () => saveSettings(set);
  const printer = () => PRINTERS.find((p) => p.id === set.printer)!;
  /** The part in view: as changed for the print once that build is in, else as designed. */
  const shown = (): BuildResult | null => printed?.result ?? host.result();

  /** The wall check, on the part in view. The check takes a moment on a large part: the panel shows first, then the result. */
  const measureWalls = (): void => {
    const mine = run;
    walls = null;
    setTimeout(() => {
      if (mine !== run || !open) return;
      const now = shown();
      if (!now?.mesh) return;
      walls = wallCheck(now.mesh, set.minWall);
      render();
    }, 30);
  };

  /** The slow checks (walls, holes), worked out once for a build of the part. */
  const measure = (): void => {
    const r = host.result();
    const mine = ++run;
    walls = null;
    holes = null;
    if (!r?.mesh) return;
    measureWalls();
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

  /**
   * Build the part with the changes for the print, for the way the part lies, and show that build in place of the part
   * as designed. With no change asked for, the part as designed stays in view.
   */
  const prepare = (): void => {
    const r = host.result();
    const c = choices[chosen];
    const mine = ++ask;
    const had = !!printed;
    printed = null;
    failed = null;
    building = false;
    if (!r?.mesh || !c || !anyChange(set)) {
      if (had) {
        host.show(null);
        measureWalls();
      }
      return;
    }
    building = true;
    host.printPart(host.features(), printBuildOf(r.mesh, c.down, set), { preview: true }).then(
      (out) => {
        if (mine !== ask || !open) return;
        building = false;
        printed = { result: out.result, plan: out.plan, overhang: out.result.mesh ? overhangArea(out.result.mesh, c.down, set.angle) : c.overhang };
        host.show(out.result);
        measureWalls();
        render();
      },
      (err: any) => {
        if (mine !== ask || !open) return;
        building = false;
        failed = String(err?.message ?? err);
        if (had) host.show(null);
        render();
      },
    );
  };

  const preview = (): void => {
    const r = shown();
    const c = choices[chosen];
    if (!r?.mesh || !c) return host.viewer.setPrintPreview(null);
    const bed = printer().bed;
    const frame = bedFrame(r.mesh, c.down, [bed[0], bed[1]]);
    host.viewer.setPrintPreview({ down: c.down, angle: set.angle, thinFaces: walls ? walls.faces : [], bed: { o: frame.o, x: frame.x, y: frame.y, z: frame.z, size: [bed[0], bed[1]] } });
  };

  const number = (key: keyof Pick<Settings, "angle" | "minWall" | "minHole" | "clearance" | "chamfer">, label: string, unit: string, title: string, max: number): HTMLElement => {
    const input = numberInput(set[key], (v) => {
      set[key] = v;
      save();
      if (key === "angle") choose();
      if (key === "minWall") measureWalls();
      if (key === "angle" || key === "clearance" || key === "chamfer") prepare();
      render();
    }, { key: `print-${key}`, ok: (v) => v >= 0 && v <= max });
    return fieldRow(label, input, unit, title);
  };

  const exportNow = async (): Promise<void> => {
    const r = host.result();
    const c = choices[chosen];
    if (!r?.mesh || !c || busy) return;
    busy = true;
    render();
    try {
      const { mesh: fine, plan } = await host.printPart(host.features(), printBuildOf(r.mesh, c.down, set));
      const bed = printer().bed;
      const laid = onBed(fine, bedFrame(fine, c.down, [bed[0], bed[1]]));
      const base = host.baseName();
      const data = set.format === "3mf" ? to3MF(laid, base) : toSTL(laid, base);
      const ok = await host.write(`${base}.${set.format}`, data, set.format === "3mf" ? "model/3mf" : "model/stl", set.format.toUpperCase(), set.format);
      const made = plan.changes.filter((x) => x.group !== "clearance").length;
      const extra = [made ? `${made} change${made === 1 ? "" : "s"} for printing` : "", set.clearance ? `holes ${fmtNum(set.clearance, 3)} mm larger` : ""].filter(Boolean).join(", ");
      if (ok) host.toast(`Saved ${base}.${set.format} for the ${printer().name}: ${fmtNum(fine.indices.length / 3, 0)} triangles, laid with the ${sideName(c.down).toLowerCase()} on the bed${extra ? `, ${extra}` : ""}`, 6000);
    } catch (err: any) {
      host.toast(String(err?.message ?? err), 6000);
    } finally {
      busy = false;
      if (open) render();
    }
  };

  /** The changes of one kind made to the part in view, and the places left as drawn, under the box that turns them on. */
  const changeList = (group: PrintChange["group"], none: string): HTMLElement | null => {
    if (!printed && !building) return null;
    const list = h("div", { class: "printchanges", "data-key": `print-changes-${group}` });
    if (building) list.append(h("div", { class: "printchange" }, h("span", { class: "dots" }, "Building")));
    else {
      const done = printed!.plan.changes.filter((c) => c.group === group);
      const left = printed!.plan.skipped.filter((c) => c.group === group);
      for (const c of done) list.append(h("div", { class: "printchange" }, c.text));
      for (const c of left) list.append(h("div", { class: "printchange left" }, c.text));
      if (!done.length && !left.length) list.append(h("div", { class: "printchange" }, none));
    }
    return list;
  };

  const toggle = (key: "teardrop" | "bedEdges" | "inserts", label: string, title: string): HTMLElement => {
    const box = h("input", { type: "checkbox", checked: set[key], "data-key": `print-${key}` }) as HTMLInputElement;
    box.addEventListener("change", () => {
      set[key] = box.checked;
      save();
      prepare();
      render();
    });
    return h("label", { class: "check", title }, box, label);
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
      prepare();
      render();
    });
    el.append(h("div", { class: "field stack" }, h("label", {}, "On the bed"), way));
    if (chosen !== 0) el.append(h("div", { class: "note" }, `The ${sideName(choices[0].down).toLowerCase()} on the bed needs the least support.`));

    // The report, on the part in view.
    const report = h("div", { class: "printreport" });
    const line = (key: string, ok: boolean, text: string) => report.append(h("div", { class: `printline${ok ? "" : " warn"}`, "data-key": `print-${key}` }, h("span", { class: "printmark" }, ok ? "✓" : "!"), h("span", {}, text)));
    const mesh = shown()!.mesh!;
    const frame = bedFrame(mesh, c.down, [p.bed[0], p.bed[1]]);
    const size = `${fmtLen(frame.size[0], 2)} × ${fmtLen(frame.size[1], 2)} × ${fmtLen(frame.size[2], 2)} ${getLengthUnit()}`;
    const fits = fitsBed(frame.size, p.bed);
    line("size", fits, fits ? `Size on the bed ${size}: inside the ${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]} mm of the ${p.name}` : `Size on the bed ${size}: too large for the ${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]} mm of the ${p.name}`);
    if (p.note && fits) report.append(h("div", { class: "note" }, `${p.note}.`));
    const hang = printed ? printed.overhang : c.overhang;
    const designed = printed && Math.abs(printed.overhang - c.overhang) >= 0.5 ? `; ${c.overhang < 0.5 ? "none" : area(c.overhang)} as designed` : "";
    line("support", hang < 0.5, hang < 0.5 ? `No surface needs support${designed}` : `${area(hang)} of surface needs support (orange): surfaces that face the bed and lean less than ${fmtNum(set.angle, 1)}° from the horizontal${designed}`);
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

    // The changes for printing: each on or off, with what each did to this part.
    el.append(h("h4", {}, "Changes for printing"));
    el.append(h("div", { class: "note" }, "The file holds the part with these changes, as the view shows the part. The part as designed stays as drawn."));
    if (failed) el.append(h("div", { class: "printline warn", "data-key": "print-failed" }, h("span", { class: "printmark" }, "!"), h("span", {}, failed)));
    const add = (...xs: (HTMLElement | null)[]) => el.append(...xs.filter((x): x is HTMLElement => !!x));
    add(toggle("teardrop", "Teardrop holes", "A hole that lies on its side takes a 45° peak at the top, cut off level with the top of the hole, so the top prints without support. Holes for inserts stay round"), set.teardrop ? changeList("teardrop", "No hole of the Hole tool lies on its side") : null);
    add(toggle("bedEdges", "Chamfers on the bed", "A fillet on the bed becomes a 45° chamfer, which prints without support. The steep edges on the bed take a small chamfer, which takes up the spread of the first layers"));
    if (set.bedEdges) add(number("chamfer", "Chamfer", "mm", "The chamfer on the steep edges that stand on the bed. Zero leaves those edges sharp", 5), changeList("bed", "No edge on the bed to change"));
    add(toggle("inserts", "Heat-set inserts", "A tapped hole becomes a hole for a heat-set insert of the same thread, which a soldering iron melts into the print"), set.inserts ? changeList("insert", "No tapped hole of the Hole tool") : null);
    add(number("clearance", "Hole clearance", "mm", "Added to the diameter of each hole made with the Hole tool. Printed holes come out smaller than drawn", 5), set.clearance ? changeList("clearance", "No hole of the Hole tool") : null);

    // Limits and export.
    // The limits are folded until the user opens them; an open fold stays open.
    const LIMITS_KEY = "mill-fold-print-limits";
    const limits = h("details", { class: "printlimits", "data-key": "print-limits" }, h("summary", {}, "Limits")) as HTMLDetailsElement;
    try {
      limits.open = localStorage.getItem(LIMITS_KEY) === "1";
    } catch {
      // No storage: the fold starts closed.
    }
    limits.addEventListener("toggle", () => {
      try {
        localStorage.setItem(LIMITS_KEY, limits.open ? "1" : "0");
      } catch {
        // The choice lasts until the window closes.
      }
    });
    limits.append(
      number("angle", "Support below", "°", "Bambu Studio adds support under a surface that leans less than this from the horizontal (30° unless changed there)", 89),
      number("minWall", "Thinnest wall", "mm", "Walls thinner than this are marked. 0.8 mm is two printed lines of the 0.4 mm nozzle", 100),
      number("minHole", "Smallest hole", "mm", "Round holes below this diameter are counted. Small holes tend to close up in the print", 100),
    );
    el.append(limits);
    const seg = h("div", { class: "seg", id: "printformat" });
    for (const [v, label] of [["3mf", "3MF"], ["stl", "STL"]] as ["3mf" | "stl", string][]) seg.append(h("button", { class: set.format === v ? "on" : "", "data-v": v, onclick: () => { set.format = v; save(); render(); } }, label));
    el.append(h("div", { class: "field", title: "3MF records that the lengths are millimeters; STL holds bare numbers" }, h("label", {}, "File"), seg));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "print-export", disabled: busy, onclick: () => void exportNow() }, busy ? h("span", { class: "dots" }, "Preparing") : "Export")));
    preview();
  }

  function close(): void {
    if (!open) return;
    open = false;
    run++;
    ask++;
    el.remove();
    if (printed) host.show(null);
    printed = null;
    host.viewer.setPrintPreview(null);
    host.closed();
  }

  choose();
  measure();
  prepare();
  render();
  return {
    close,
    refresh: () => {
      choose();
      measure();
      prepare();
      render();
    },
  };
}
