// Exports: the export menu, pictures, movies, the 3D Print panel and the files of the part, the assembly and the 2D
// design.
import { openPrintPanel } from "./printui.ts";
import type { PrintHost, PrintPanel } from "./printui.ts";
import type { PrintBuild } from "./printbuild.ts";
import { MOVIE_DEFAULTS, MOVIE_FPS, SWEEP_ENDS, makeMovie } from "./movie.ts";
import type { MovieFile, MovieKind, MovieSettings, SweepFrom, SweepMode } from "./movie.ts";
import type { Section } from "./viewer.ts";
import { solvedProfiles } from "./sketchdims.ts";
import type { Feature, SketchFeature } from "./model.ts";
import { download, h } from "./util.ts";
import { segControl } from "./panel.ts";
import { to3MF, toGLB, toOBJ, toPLY } from "./meshexport.ts";
import { NO_IGES } from "./iges.ts";
import { shapesOf } from "./twod.ts";
import { exportTwoD, twodInView } from "./twodpanel.ts";
import { $, asm, drawingMeta, featureById, features, kernel, native, openDrawing, openFlat, safeName, saveAs, selectFeature, selectedFaces, state, toast, viewer } from "./app.ts";

export function closeMenu(): void {
  $("menu").hidden = true;
  $("menu").dataset.owner = "";
}

export type ExportKind = "print" | "png" | "png-noshadow" | "movie" | "bom" | "bom-tree" | "step" | "iges" | "stl" | "3mf" | "obj" | "glb" | "ply" | "dxf-face" | "dxf-sketch" | "dxf-top" | "dxf-front" | "dxf-right" | "drawing" | "drawing-dxf" | "drawing-pdf" | "flat" | "twod-dxf" | "twod-svg" | "twod-pdf" | "twod-sheet-dxf";

function exportAvailable(kind: ExportKind): boolean {
  if (kind.startsWith("twod-")) return twodInView() && shapesOf(state.doc).profiles.length > 0;
  if (twodInView()) return false;
  const hasBody = !!state.result?.mesh && state.mode.kind === "idle";
  if (kind === "iges") return hasBody && kernel.native; // the WebAssembly build of OpenCASCADE has no IGES classes
  if (kind === "dxf-sketch") return featureById(state.selFeature)?.type === "sketch";
  if (kind === "dxf-face") return hasBody && selectedFaces().some((f) => f.planar);
  if (kind === "flat") return hasBody && features().some((f) => f.type === "sheet" && !f.suppressed && !state.result?.errors[f.id]) && !features().some((f) => (f.type === "edgeflange" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut") && !f.suppressed && state.result?.errors[f.id]);
  return hasBody;
}

/** The width of a picture, as last chosen, in pixels. */
const PICTURE_WIDTH_KEY = "mill-picture-width";
function pictureWidth(): number {
  const n = Number(localStorage.getItem(PICTURE_WIDTH_KEY));
  return Number.isFinite(n) && n >= 100 ? n : 3000;
}

/** The background of a picture, as last chosen: transparent, or a color (kept while the box is on, for the next time). */
const PICTURE_TRANSPARENT_KEY = "mill-picture-transparent";
const PICTURE_COLOR_KEY = "mill-picture-background";
function pictureBackground(): { transparent: boolean; color: string } {
  const color = localStorage.getItem(PICTURE_COLOR_KEY) ?? "";
  return { transparent: localStorage.getItem(PICTURE_TRANSPARENT_KEY) !== "0", color: /^#[0-9a-f]{6}$/i.test(color) ? color : "#ffffff" };
}

/**
 * The panel of a picture, in the middle of the window: the width in pixels, the background (transparent, or a color)
 * and, in the Render view, the shadow on
 * the ground. The width is kept for the next picture; the shadow starts as the shadow box of the Render panel.
 */
export function openPictureMenu(shadow = viewer.groundShadowOn): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const field = h("input", { type: "number", min: "100", step: "100", value: String(pictureWidth()), "data-key": "picture-width" }) as HTMLInputElement;
  const ground = h("input", { type: "checkbox", checked: shadow, "data-key": "picture-shadow" }) as HTMLInputElement;
  const bg = pictureBackground();
  const transparent = h("input", { type: "checkbox", checked: bg.transparent, "data-key": "picture-transparent" }) as HTMLInputElement;
  const color = h("input", { type: "color", value: bg.color, "data-key": "picture-background", title: "The color behind the model" }) as HTMLInputElement;
  // The color is asked for only when the background is not transparent.
  const colorRow = h("label", { class: "picture-row" }, h("span", {}, "Background"), color);
  colorRow.hidden = transparent.checked;
  transparent.addEventListener("change", () => {
    colorRow.hidden = transparent.checked;
    menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  });
  const go = (): void => {
    const width = Math.round(Number(field.value));
    if (!(width >= 100)) return void toast("Give a width of 100 pixels or more");
    localStorage.setItem(PICTURE_WIDTH_KEY, String(width));
    localStorage.setItem(PICTURE_TRANSPARENT_KEY, transparent.checked ? "1" : "0");
    localStorage.setItem(PICTURE_COLOR_KEY, color.value);
    closeMenu();
    void exportPicture(viewer.quickRender ? ground.checked : true, width, transparent.checked ? null : color.value);
  };
  for (const el of [field, ground])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if ((ev as KeyboardEvent).key === "Enter") go();
      else if ((ev as KeyboardEvent).key === "Escape") closeMenu();
    });
  menu.append(
    h(
      "div",
      { class: "picture-menu" },
      h("div", { class: "picture-title" }, "Picture"),
      h("label", { class: "picture-row" }, h("span", {}, "Width"), field, h("span", { class: "unit" }, "px")),
      h("label", { class: "check" }, transparent, "Transparent background"),
      colorRow,
      // The shadow on the ground is drawn in the Render view only.
      viewer.quickRender ? h("label", { class: "check" }, ground, "Ground shadow") : null,
      h("button", { class: "btn primary", "data-key": "picture-save", onclick: go }, "Save…"),
    ),
  );
  menu.hidden = false;
  menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
  menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  field.focus();
  field.select();
}


/** Save a file the user names: the path it went to, "" for a download in the browser, or null if canceled. */
async function savePath(name: string, data: ArrayBuffer, mime: string, kind: string, ext: string): Promise<string | null> {
  if (native) return native.save({ defaultName: name, data, filters: [{ name: kind, extensions: [ext] }] });
  download(name, data, mime);
  return "";
}

/** A folder for a message: the home folder as ~. */
const shortFolder = (path: string): string => path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, "~") || "/";

async function exportPicture(shadow = true, width = pictureWidth(), background: string | null = null): Promise<void> {
  try {
    const blob = await viewer.picture(width, shadow, background);
    if (!blob) return void toast(viewer.blind ? "A picture needs 3D graphics, which this computer could not start" : "The view is empty. There is no picture to save");
    const base = asm.open ? (asm.asm!.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly" : safeName();
    const path = await savePath(`${base}.png`, await blob.arrayBuffer(), "image/png", "PNG", "png");
    if (path === null) return;
    const file = path ? path.split(/[\\/]/).pop()! : `${base}.png`;
    const folder = path ? shortFolder(path.slice(0, path.length - file.length - 1)) : "Downloads";
    toast(`${file} saved at ${folder}`, 4200);
  } catch (err: any) {
    toast(String(err?.message ?? err), 4200);
  }
}


const MOVIE_KEY = "mill-movie";
function movieSettings(): MovieSettings {
  try {
    const { kind, axis, seconds, from, sweep, background, explode } = JSON.parse(localStorage.getItem(MOVIE_KEY) ?? "{}");
    return {
      ...MOVIE_DEFAULTS,
      ...((kind === "orbit" || kind === "explode" || kind === "section") && { kind }),
      ...(explode > 0 && explode <= 1 && { explode }),
      ...(axis && { axis }),
      ...(seconds && { seconds }),
      ...((from === "high" || from === "low") && { from }),
      ...((sweep === "remove" || sweep === "reveal") && { sweep }),
      ...(/^#[0-9a-f]{6}$/i.test(background ?? "") && { background }),
    };
  } catch {
    return { ...MOVIE_DEFAULTS };
  }
}

/**
 * The panel of a movie, in the middle of the window: an orbit, in an assembly an orbit with the parts drawn apart and
 * back together (with how far apart), or a section (with its axis); the length in seconds and, in the Render view,
 * the shadow on the ground. A movie is 4K MP4 (makeMovie). The choices are kept for the
 * next movie.
 */
function openMovieMenu(): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const set = movieSettings();
  set.shadow = viewer.groundShadowOn;
  if (set.kind === "explode" && !asm.active) set.kind = "orbit"; // the parts of an assembly only
  const apart = h("input", { type: "range", min: "10", max: "100", step: "5", value: String(Math.round(set.explode * 100)), "data-key": "movie-explode", title: "How far apart the parts are drawn halfway round, as on the Explode slider" }) as HTMLInputElement;
  apart.addEventListener("input", () => (set.explode = Number(apart.value) / 100));
  const seg = <T extends string>(key: string, choices: [T, string][], value: () => T, choose: (v: T) => void): HTMLElement =>
    segControl(choices, value(), (v) => (choose(v), draw()), { class: "movie-seg", key });
  const seconds = h("input", { type: "number", min: "1", max: "120", step: "1", value: String(set.seconds), "data-key": "movie-seconds" }) as HTMLInputElement;
  const ground = h("input", { type: "checkbox", checked: set.shadow, "data-key": "movie-shadow" }) as HTMLInputElement;
  const background = h("input", { type: "color", value: set.background, "data-key": "movie-background", title: "The color behind the model" }) as HTMLInputElement;
  const go = (): void => {
    set.background = background.value;
    set.seconds = Number(seconds.value);
    set.shadow = viewer.quickRender ? ground.checked : true;
    if (!(set.seconds > 0 && set.seconds <= 120)) return void toast("Give a length of 1 to 120 seconds");
    localStorage.setItem(MOVIE_KEY, JSON.stringify({ kind: set.kind, axis: set.axis, from: set.from, sweep: set.sweep, background: set.background, seconds: set.seconds, explode: set.explode }));
    closeMenu();
    void exportMovie(set);
  };
  for (const el of [seconds, ground])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if ((ev as KeyboardEvent).key === "Enter") go();
      else if ((ev as KeyboardEvent).key === "Escape") closeMenu();
    });
  const body = h("div", { class: "picture-menu movie-menu" });
  const draw = (): void => {
    body.innerHTML = "";
    const rows: (HTMLElement | null)[] = [
      h("div", { class: "picture-title" }, "Movie"),
      seg<MovieKind>("movie-kind", asm.active ? [["orbit", "Orbit"], ["explode", "Orbit + Explode"], ["section", "Section"]] : [["orbit", "Orbit"], ["section", "Section"]], () => set.kind, (v) => (set.kind = v)),
      // How far apart the parts go, halfway round.
      set.kind === "explode" ? h("label", { class: "picture-row" }, h("span", {}, "Explode"), apart) : null,
      set.kind === "section" ? h("div", { class: "picture-row" }, h("span", {}, "Axis"), seg<Section["axis"]>("movie-axis", [["x", "X"], ["y", "Y"], ["z", "Z"]], () => set.axis, (v) => (set.axis = v))) : null,
      // The end of the axis where the section starts, named as the views name the sides of the model.
      set.kind === "section" ? h("div", { class: "picture-row" }, h("span", {}, "Start"), seg<SweepFrom>("movie-from", SWEEP_ENDS[set.axis], () => set.from, (v) => (set.from = v))) : null,
      // The plane removes the model (whole at first) or reveals the model (whole at the end).
      set.kind === "section" ? h("div", { class: "picture-row" }, h("span", {}, "Sweep"), seg<SweepMode>("movie-sweep", [["remove", "Remove"], ["reveal", "Reveal"]], () => set.sweep, (v) => (set.sweep = v))) : null,
      h("label", { class: "picture-row" }, h("span", {}, "Length"), seconds, h("span", { class: "unit" }, "s")),
      h("label", { class: "picture-row" }, h("span", {}, "Background"), background),
      // The shadow on the ground is drawn in the Render view only.
      viewer.quickRender ? h("label", { class: "check" }, ground, "Ground shadow") : null,
      h("button", { class: "btn primary", "data-key": "movie-save", onclick: go }, "Save…"),
    ];
    body.append(...rows.filter((r): r is HTMLElement => !!r));
    // In the middle of the window, again when a row comes or goes.
    menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
    menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  };
  menu.append(body);
  menu.hidden = false;
  draw();
  seconds.focus();
  seconds.select();
}

/** Make the movie and save the file (saveMovie). */
async function exportMovie(set: MovieSettings): Promise<void> {
  const base = asm.open ? (asm.asm!.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly" : safeName();
  const name = `${base}-${set.kind === "orbit" ? "orbit" : set.kind === "explode" ? "orbit-explode" : `section-${set.axis}`}`;
  await saveMovie(name, Math.max(2, Math.round(set.seconds * MOVIE_FPS)), (hooks, width) =>
    makeMovie(viewer, set, {
      ...hooks,
      ...(set.kind === "explode" && asm.active && { explode: { set: (v: number) => asm.setExplode(v), was: asm.explode } }),
      ...(asm.active && { pivot: asm.middle() }),
    }, width),
  );
}

/**
 * Make a movie and save the file as `name` with the extension of the file made. While the frames are drawn a box
 * covers the window (the view must not move) with the progress and a Stop button. `make` draws the frames, at the
 * width given (the tests make small movies: mill-movie-width in localStorage; else 4K). Resolves to the path saved
 * ("" in the browser), or null if no file was saved.
 */
export async function saveMovie(name: string, frames: number, make: (hooks: { progress(done: number, total: number): void; stopped(): boolean }, width?: number) => Promise<MovieFile | null>): Promise<string | null> {
  if (viewer.blind) return void toast("A movie needs 3D graphics, which this computer could not start"), null;
  let stop = false;
  const bar = h("i", {});
  const note = h("span", { "data-key": "movie-progress" }, `Frame 0 of ${frames}`);
  const block = h("div", { id: "movieblock" }, h("div", { class: "movie-box glass" }, note, h("div", { class: "movie-bar" }, bar), h("button", { class: "btn", "data-key": "movie-stop", onclick: () => (stop = true) }, "Stop")));
  document.body.append(block);
  try {
    const testWidth = Number(localStorage.getItem("mill-movie-width")) || undefined;
    const file = await make({
      progress: (done, total) => {
        note.textContent = `Frame ${done} of ${total}`;
        bar.style.width = `${(100 * done) / total}%`;
      },
      stopped: () => stop,
    }, testWidth);
    block.remove();
    if (!file) return toast("The movie was stopped", 2400), null;
    const full = `${name}.${file.ext}`;
    const path = await savePath(full, file.data, file.mime, file.ext.toUpperCase(), file.ext);
    if (path === null) return null;
    const saved = path ? path.split(/[\\/]/).pop()! : full;
    toast(`${saved} saved at ${path ? shortFolder(path.slice(0, path.length - saved.length - 1)) : "Downloads"}`, 4200);
    return path;
  } catch (err: any) {
    block.remove();
    toast(String(err?.message ?? err), 5000);
    return null;
  }
}

/** The 3D Print panel, while open. */
export let printPanel: PrintPanel | null = null;

/** Open or close the 3D Print panel: the checks before printing and the export of the part as laid on the bed. */
export function togglePrint(on = !printPanel): void {
  if (!on) return void printPanel?.close();
  if (printPanel) return;
  if (asm.active) return void toast("The 3D Print panel works on one part. Open a part of the assembly in a separate tab, then choose Export > For 3D Printing", 5200);
  if (state.mode.kind !== "idle") return void toast("Finish or cancel the current step first");
  if (!state.result?.mesh) return void toast("There is no solid to print yet");
  selectFeature(null);
  state.sel = [];
  viewer.setSelection([]);
  printPanel = openPrintPanel({
    viewer,
    result: () => (asm.open || state.mode.kind === "sketch" ? null : state.result),
    features,
    material: () => state.doc.material,
    holes: () => kernel.recognizeHoles(),
    printPart: ((list: Feature[], print: PrintBuild, opts?: { preview: true }) => kernel.printPart(list, print, opts as any)) as PrintHost["printPart"],
    show: (r) => {
      // The part as changed for the print stands in for the part in view while the panel is open.
      viewer.setResult(r ?? state.result, { ghost: state.mode.kind === "sketch" });
    },
    write: saveAs,
    baseName: safeName,
    toast,
    closed: () => {
      printPanel = null;
    },
  });
}

export async function exportFile(kind: ExportKind): Promise<void> {
  if (kind.startsWith("twod-")) return exportTwoD(kind);
  if (kind === "png") return openPictureMenu();
  if (kind === "movie") return openMovieMenu();
  if (kind === "png-noshadow") return openPictureMenu(false);
  if (kind === "print" && asm.active) return asm.openPrint();
  if (kind === "print") return togglePrint(true);
  if (asm.active) {
    if (kind === "step") return asm.exportSTEP();
    if (kind === "iges") return kernel.native ? asm.exportIGES() : void toast(NO_IGES, 6000);
    if (kind === "glb" || kind === "stl" || kind === "3mf" || kind === "obj") return asm.exportMesh(kind);
    if (kind === "bom") return asm.exportBom();
    if (kind === "bom-tree") return asm.exportBomTree();
    if (kind === "drawing") return asm.openDrawing();
    if (kind === "drawing-pdf") return asm.exportDrawing("pdf");
    if (kind === "drawing-dxf") return asm.exportDrawing("dxf");
    return void toast("A whole assembly exports as STEP, IGES, STL, 3MF, OBJ, GLB or a drawing. For other formats, open a part of the assembly and export the part", 4200);
  }
  if (kind === "bom" || kind === "bom-tree") return void toast("A parts list belongs to an assembly. Start one with File > New Assembly", 4200);
  try {
    if (!exportAvailable(kind)) {
      const why: Record<string, string> = {
        "dxf-face": "Select a flat face first",
        "dxf-sketch": "Select a profile in the feature list first",
        flat: "The part has no sheet metal feature. Make one with the Sheet tool",
      };
      toast(why[kind] ?? "There is no solid to export yet");
      return;
    }
    const base = safeName();
    let ok = false;
    let what = "";
    if (kind === "step") {
      ok = await saveAs(`${base}.step`, await kernel.exportSTEP(), "model/step", "STEP", "step");
      what = `${base}.step`;
    } else if (kind === "iges") {
      ok = await saveAs(`${base}.igs`, await kernel.exportIGES(), "model/iges", "IGES", "igs");
      what = `${base}.igs`;
    } else if (kind === "stl") {
      ok = await saveAs(`${base}.stl`, await kernel.exportSTL(), "model/stl", "STL", "stl");
      what = `${base}.stl`;
    } else if (kind === "3mf" || kind === "obj" || kind === "glb" || kind === "ply") {
      const mesh = state.result!.mesh!;
      const data = kind === "3mf" ? to3MF(mesh, base) : kind === "obj" ? toOBJ(mesh, base) : kind === "glb" ? toGLB(mesh, base) : toPLY(mesh);
      const mime = { "3mf": "model/3mf", obj: "model/obj", glb: "model/gltf-binary", ply: "application/octet-stream" }[kind];
      ok = await saveAs(`${base}.${kind}`, data, mime, kind.toUpperCase(), kind);
      what = `${base}.${kind}`;
    } else if (kind === "dxf-face") {
      const id = state.sel.find((s) => s.kind === "face" && viewer.faceMeta(s.id)?.planar)!.id;
      ok = await saveAs(`${base}-face.dxf`, await kernel.dxfFace(id), "image/vnd.dxf", "DXF", "dxf");
      what = "the face outline as DXF";
    } else if (kind === "dxf-sketch") {
      const sf = featureById(state.selFeature) as SketchFeature;
      ok = await saveAs(`${base}-${sf.name.replace(/\s+/g, "_")}.dxf`, await kernel.dxfSketch(solvedProfiles(sf)), "image/vnd.dxf", "DXF", "dxf");
      what = "the profile as DXF";
    } else if (kind === "drawing") {
      openDrawing();
      return;
    } else if (kind === "flat") {
      openFlat();
      return;
    } else if (kind === "drawing-dxf" || kind === "drawing-pdf") {
      // Direct export with the drawing choices stored in the part.
      const meta = drawingMeta();
      if (kind === "drawing-dxf") ok = await saveAs(`${base}-drawing.dxf`, await kernel.drawingDXF(meta, state.doc.drawing), "image/vnd.dxf", "DXF", "dxf");
      else ok = await saveAs(`${base}-drawing.pdf`, await kernel.drawingPDF(meta, state.doc.drawing), "application/pdf", "PDF", "pdf");
      what = `the drawing as ${kind === "drawing-dxf" ? "DXF" : "PDF"}`;
    } else {
      const v = kind.slice(4);
      ok = await saveAs(`${base}-${v}.dxf`, await kernel.dxfProjection(v), "image/vnd.dxf", "DXF", "dxf");
      what = `the ${v} view as DXF`;
    }
    if (ok) toast(`Exported ${what}`);
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  }
}



export function openExportMenu(): void {
  const menu = $("menu");
  if (!menu.hidden) {
    closeMenu();
    return;
  }
  menu.innerHTML = "";
  if (asm.active) {
    // An assembly exports as a whole: solids, a drawing of the parts as placed, or the parts list.
    const entry = (label: string, note: string, run: () => void) => h("button", { title: note, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
    const drawing = entry("Drawing", "Views, parts list and balloons, as PDF or DXF", () => void asm.openDrawing());
    drawing.classList.add("lead");
    menu.append(
      drawing,
      h("hr"),
      entry("For 3D Printing", "Printed parts on plates, changed for printing", () => asm.openPrint()),
      entry("Picture", "The view, on a clear or colored background", () => openPictureMenu()),
      entry("Movie", "An orbit, or a section sweeping across", () => openMovieMenu()),
      h("hr"),
      entry("STEP", "Each part as a named solid", () => void asm.exportSTEP()),
      ...(kernel.native ? [entry("IGES", "Each part as a solid in place", () => void asm.exportIGES())] : []),
      entry("STL", "Mesh of the parts in their places, for 3D printing", () => void asm.exportMesh("stl")),
      entry("3MF", "Each part once, placed as in the assembly, in millimeters", () => void asm.exportMesh("3mf")),
      entry("OBJ", "One object for each placed part, for graphics programs", () => void asm.exportMesh("obj")),
      entry("GLB", "Colored mesh, for the web and slides", () => void asm.exportMesh("glb")),
      h("hr"),
      entry("Parts list", "Count, material and mass of each part", () => void asm.exportBom()),
      entry("Parts list by sub-assembly", "The list indented by sub-assembly, with the total of each part", () => void asm.exportBomTree()),
    );
    placeExportMenu();
    return;
  }
  if (twodInView()) {
    const entry = (label: string, note: string, kind: ExportKind) =>
      h("button", { title: note, disabled: !exportAvailable(kind), onclick: () => { closeMenu(); void exportFile(kind); } }, h("span", {}, label));
    menu.append(
      entry("DXF", "Each layer as a DXF layer, in millimeters", "twod-dxf"),
      entry("SVG", "Each layer as a group in the layer color, in millimeters", "twod-svg"),
      entry("PDF", "A sheet at a chosen scale, with a title block, the dimensions and the hatching", "twod-pdf"),
      entry("Sheet DXF", "The same sheet as DXF, in millimeters of paper", "twod-sheet-dxf"),
    );
    placeExportMenu();
    return;
  }
  const face = selectedFaces().find((f) => f.planar);
  const sf = featureById(state.selFeature);
  const item = (label: string, note: string, kind: ExportKind) =>
    h("button", {
      title: note,
      disabled: !exportAvailable(kind),
      onclick: () => {
        closeMenu();
        void exportFile(kind);
      },
    }, h("span", {}, label));
  // The drawing comes first and stands out: it is the export most parts are made for. The DXF exports follow as one group.
  const drawing = item("Drawing", "Views and dimensions, as PDF or DXF", "drawing");
  drawing.classList.add("lead");
  menu.append(
    drawing,
    h("hr"),
    item("For 3D Printing", "Checks, bed face and changes for printing", "print"),
    item("Picture", "The view, on a clear or colored background", "png"),
    item("Movie", "An orbit, or a section sweeping across", "movie"),
    h("hr"),
    item("STEP", "Solid, for CAD and machine shops", "step"),
    ...(kernel.native ? [item("IGES", "Solid, for older CAD programs", "iges")] : []),
    item("STL", "Mesh, for 3D printing", "stl"),
    item("3MF", "Mesh with units, for 3D printing", "3mf"),
    item("OBJ", "Mesh, for graphics programs", "obj"),
    item("GLB", "glTF mesh, for the web and viewers", "glb"),
    item("PLY", "Mesh with normals", "ply"),
    h("hr"),
    item("DXF of selected face", face ? "Outline with holes" : "Select a flat face first", "dxf-face"),
    item("DXF of selected profile", sf?.type === "sketch" ? sf.name : "Select a profile first", "dxf-sketch"),
    item("DXF top view", "With hidden lines", "dxf-top"),
    item("DXF front view", "With hidden lines", "dxf-front"),
    item("DXF right view", "With hidden lines", "dxf-right"),
    item("DXF flat pattern", "Sheet metal laid flat", "flat"),
  );
  placeExportMenu();
}

// The exports of a part and of an assembly, as the Export menu of the desktop app lists them (electron/main.cjs).
const PART_EXPORTS: ExportKind[] = ["drawing", "print", "png", "movie", "step", "iges", "stl", "3mf", "obj", "glb", "ply", "dxf-face", "dxf-sketch", "dxf-top", "dxf-front", "dxf-right", "flat"];
const ASSEMBLY_EXPORTS: ExportKind[] = ["drawing", "print", "png", "movie", "step", "iges", "stl", "3mf", "obj", "glb", "bom", "bom-tree"];
const TWOD_EXPORTS: ExportKind[] = ["twod-dxf", "twod-svg", "twod-pdf", "twod-sheet-dxf"];
let sentExportState = "";
/**
 * Tells the Export menu of the desktop app which list applies and which exports can be made now. The check runs a few
 * times a second and sends only a change: a selection, a finished build or a switch between part and assembly can
 * each change the list, from many places in the code.
 */
export function syncExportMenu(): void {
  const st = asm.active
    ? { assembly: true, on: ASSEMBLY_EXPORTS.filter((k) => k !== "iges" || kernel.native), check: asm.asm!.instances.length > 1, com: asm.showCom, match: asm.asm!.instances.length > 1 && !!asm.selected, part: false }
    : twodInView()
    ? { assembly: false, on: TWOD_EXPORTS.filter(exportAvailable), check: false, com: false, match: false, part: false, twod: true }
    : { assembly: false, on: PART_EXPORTS.filter(exportAvailable), check: false, com: false, match: false, part: !!state.result?.mesh };
  const key = JSON.stringify(st);
  if (key === sentExportState) return;
  sentExportState = key;
  native?.setExportState?.(st);
}

/** The export list of the page in a browser hangs from the Export button; with no button in view, the list opens in the middle. */
function placeExportMenu(): void {
  const menu = $("menu");
  const btn = document.querySelector('[data-tool="Export"]') as HTMLElement | null;
  const r = btn && btn.offsetParent ? btn.getBoundingClientRect() : null;
  menu.hidden = false;
  if (r) {
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
  } else {
    menu.style.top = `${Math.max(8, (window.innerHeight - menu.offsetHeight) / 2)}px`;
    menu.style.left = `${Math.max(8, (window.innerWidth - menu.offsetWidth) / 2)}px`;
  }
}
