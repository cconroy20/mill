// Mill application: state, toolbar, feature tree, inspector, and the modes of the viewport.
import { forget, keep, keysWith, recall, settled } from "./store.ts";
import { AssemblyUI, assemblyFromPart } from "./asmui.ts";
import type { AsmSession, PartLookChange } from "./asmui.ts";
import type { Finish } from "./model.ts";
import { emptyAssembly, isAssemblyText, parseAssembly, readMillAssembly } from "./assembly.ts";
import { ALL_MATERIALS, MAGNETISM_LABEL } from "./materials.ts";
import { catalogNumber } from "./purchased.ts";
import { inertiaTables, principal, scaledTensor } from "./massprops.ts";
import { FINISHES, lookOf } from "./looks.ts";
import { magnetNote, materialGroups } from "./materialmenu.ts";
import { importOutlines, outlineKind } from "./outlines.ts";
import { Kernel } from "./kernel.ts";
import { Viewer, COLORS, MIDDLE_ROLLS_KEY } from "./viewer.ts";
import type { Sel, Section } from "./viewer.ts";
import { chooseDxfToInsert } from "./dxfinsert.ts";
import { askBox } from "./askbox.ts";
import type { AskOptions } from "./askbox.ts";
import { Sketcher } from "./sketcher.ts";
import type { SketchState, SketchTool } from "./sketcher.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "./engine.ts";
import { matchEdges, matchFace } from "./match.ts";
import type { ChamferFeature,
  DrawingSettings,
  EdgeSig,
  ExtrudeFeature,
  FaceSig,
  Feature,
  Frame,
  PartDocument,
  Place,
  PlaneRef,
  Profile,
  SketchDim,
  SketchFeature,
  V2,
  V3 } from "./model.ts";
import {
  add,
  dist,
  dot,
  emptyDocument,
  frameOf,
  newId,
  nextName,
  profileOutline,
  scale,
  sub,
  toLocal,
  toWorld,
  edgeInPlane,
  withFrameX,
  projectEdge,
  placeDir,
  placeFrame,
  placePoint,
  unplaceDir,
  unplacePoint } from "./model.ts";
import { download, setHint, evalLength, evalNumber, exprNames, fmtArea, fmtLen, fmtLenUnit, fmtNum, fmtVolume, getLengthUnit, h, ICONS, revealRow, scrollHint, setLengthUnit } from "./util.ts";
import type { LengthUnit } from "./util.ts";
import { panelHead, segControl } from "./panel.ts";
import { LIGHT_PRESETS, MAX_K, MIN_K, NEUTRAL_K, type LightPreset } from "./lighting.ts";
import { busyCovered, busyKernel } from "./busy.ts";
import { newShapesState } from "./shapesui.ts";
import { groundOf } from "./ground.ts";
import type { RecognizedHole } from "./recognized.ts";
import { refKey } from "./refkey.ts";
import { applyParams, evalParams, hasExprs, nameProblem, paramUses, renameParam } from "./params.ts";
import { addConfig, removeConfig, syncConfig, useConfig } from "./configs.ts";
import { MeasureTool, partSource } from "./measure.ts";
import { toggleSettings, settingsOpen } from "./settings.ts";
import { bindingOf, elsewhere } from "./keymap.ts";
import { docParse, docText, pruneBlobs } from "./doctext.ts";
import { escape, escLayer, escOrder, escSync, watchEsc } from "./escstack.ts";
import { keyRows, openPalette, paletteEntries, matchScore } from "./palette.ts";
import { AnalyzeTool } from "./feui.ts";
import { AsmAnalyzeTool } from "./feasmui.ts";
import { openDrawingDialog } from "./drawingui.ts";
import { openFlatDialog } from "./flatui.ts";
import { canMove, featureBlocks, moveBlock, moveFeature } from "./order.ts";
import type { FeatureBlock } from "./order.ts";
import { TWOD_ID, TWOD_NAME, parseTwoD, serializeTwoD, shapesOf, twodFromDXF, twodToPart } from "./twod.ts";
import { partProblem, patternSources } from "./model.ts";
import { partDrawingMeta } from "./partmeta.ts";
import { setTourPace, startTour, tour, tourAsm, tourPart } from "./tours/index.ts";
import { refreshAssist, setAssistAsk, startAssist, toggleAssist } from "./assistbox.ts";
import { isIges, stepNameOfIges } from "./iges.ts";
import { holesNote, importHoles, isSldprt, largeStepPath, openFile, sldprtToAssembly } from "./opening.ts";
import { closeMenu, exportFile, openExportMenu, openPictureMenu, printPanel, saveMovie, syncExportMenu, togglePrint } from "./exports.ts";
import { datumMenu, lineEdge, pickDatumAt, planesWanted, sheetMenu, showDatumsOf, toolOrient, toolPushPull, toolThread } from "./refgeom.ts";
import { deleteFeature, enterHolePlace, enterPickRefs, exitHolePlace, exitPickRefs, findHoles, foundHoles, holeClick, holeModeActive, holePoint, identifyHolesOnImport, leaveHoleMode, makeHolesEditable, setHoleCursor, startHoles, toolHole } from "./holetools.ts";
import type { HolesMade } from "./holetools.ts";
import { hasOpenChain } from "./thin.ts";
import { defaultDistance, defaultRibThickness, defaultWall, dropFresh, toolDraft, toolEdgeFeature, toolExtrude, toolLoft, toolMirror, toolMove, toolPattern, toolRevolve, toolRib, toolSheet, toolShell, toolSweep } from "./featuretools.ts";
import { enterTwoD, leaveTwoD, makePart, newTwoD, openHatchMenu, openMakePartMenu, renderLayers, syncTwoD, twodActive, twodEdited, twodInView, twodLayers, twodMoveSelection, twodRestored } from "./twodpanel.ts";
import { renderInspector, renderInspectorErrors } from "./inspector.ts";
import { panelRefresh } from "./profilepanel.ts";
import { renderBodies, toolCombine, toolDeleteBodies, toolSplitBody } from "./bodiespanel.ts";
import { renderGizmo, renderOverlay, setupGizmo, setupHandle } from "./overlay.ts";
import { runCommand } from "./commands.ts";
import { EXAMPLES } from "./examples.ts";

/**
 * What a new sketch becomes when finished: an extrude or a cut, a revolve, or (for a profile started from the guide of
 * Loft, Sweep or Sheet) a plain profile, after which that tool runs again.
 */
type Then = "add" | "cut" | "revolve" | "rib" | ProfileFor;
/** A tool that is built from profiles drawn first. */
type ProfileFor = "loft" | "sweep" | "sheet";
const PROFILE_FOR: Record<string, ProfileFor> = { Loft: "loft", Sweep: "sweep", "Sheet metal": "sheet" };
const profileFor = (then: Then | undefined): then is ProfileFor => then === "loft" || then === "sweep" || then === "sheet";

type Mode =
  | { kind: "idle" }
  | { kind: "pickPlane"; then?: Then }
  | { kind: "sketch"; id: string; isNew: boolean; plane: PlaneRef; then?: Then; undo: string[]; redo: string[] }
  /** Picking the references of a feature; with `slot` "flip", the faces of a chamfer whose edges take the other face. */
  | { kind: "pickRefs"; id: string; isNew?: boolean; slot?: "along" | "flip" }
  /** Waiting for a click on a flat face: for the holes of the Hole tool, or (with `then`) for Push/Pull or Orient. */
  | { kind: "holePick"; then?: "pushpull" | "orient" | "thread" }
  | { kind: "holePlace"; id: string }
  /**
   * Waiting for a click for a reference plane or axis: a plane or flat face to start a new plane from ("plane"), an
   * edge for a new axis ("axis"), or a new choice for one slot of the reference feature `id`.
   */
  | { kind: "pickDatum"; slot: "plane" | "axis" | "from" | "about" | "on"; id?: string };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Present when running inside the desktop app (see electron/preload.cjs). */
interface NativeBridge {
  save(opts: { defaultName: string; data: string | ArrayBuffer; filters: { name: string; extensions: string[] }[]; filePath?: string }): Promise<string | null>;
  setTitle(opts: { title: string; filePath?: string; edited?: boolean; unsaved?: string[] }): Promise<void>;
  onCommand(fn: (command: string, arg: any) => void): void;
  claude?(opts: { system: string; prompt: string }): Promise<{ text?: string; error?: string }>;
  /** Stops the Claude request in progress. */
  claudeStop?(): Promise<boolean>;
  /** Calls `fn` with a short line about each tool Claude uses while a request runs. */
  onClaudeStep?(fn: (text: string) => void): void;
  /** The text of a file by its full path, or null if the file cannot be read. */
  read?(path: string): Promise<string | null>;
  /** The part files of a SolidWorks assembly, looked for by name in the folder of the assembly: a path or null for each name. */
  findParts?(asmPath: string, names: string[]): Promise<(string | null)[]>;
  /** The bytes of a SolidWorks part by its full path, or null. */
  readPart?(path: string): Promise<Uint8Array | null>;
  /** The path of a STEP file the user picks, or null. */
  chooseStep?(title: string): Promise<string | null>;
  /** The vendor's page of a part in a window of its own; the STEP file downloaded there, or null if none. */
  vendorPart?(vendor: string, pn: string): Promise<{ path: string; name: string } | { busy: true } | null>;
  /** Saves a copy of an assembly for sharing, with the geometry of the parts in the cache inside: the path and size, or null if canceled. */
  saveShared?(opts: { defaultName: string; text: string; refs: string[] }): Promise<{ path: string; bytes: number } | null>;
  /** Opens a file by path, as File > Open does. */
  openPath?(path: string): void;
  /** The full path of a file the user chose or dropped. */
  pathOf?(file: File): string;
  setUnits?(u: string): void;
  setIdentifyHoles?(on: boolean): void;
  setMiddleRolls?(on: boolean): void;
  /** Tells the Export menu of the menu bar which list applies (part or assembly) and which exports can be made now. */
  setExportState?(st: { assembly: boolean; on: string[]; check: boolean; com: boolean; match: boolean; part: boolean; twod?: boolean }): void;
  /** A line for the log of the launch (kind "note"), or "ready" once the window has finished starting. */
  log?(kind: "note" | "ready", text?: string): void;
  /** Asks a question in a message box of the system: the index of the button pressed. */
  ask?(o: AskOptions): Promise<number>;
  /** Closes the window once the tabs with unsaved changes are saved (Save in the question asked as the window closes). */
  closeSaved?(): void;
}
const native: NativeBridge | undefined = (window as any).millNative;
if (native) document.body.classList.add("native");
if (native && (native as any).platform === "darwin") document.body.classList.add("mac"); // the window buttons sit over the row of tabs
const AUTOSAVE_KEY = "mill.autosave.v1";
/** Set while the file chooser was opened by Add Part of an assembly: the chosen file is added, not opened. */
let addToAssembly = false;
/** The placements whose part the next file chosen replaces (Replace… in the menu of a part), or null. */
let replaceTarget: string[] | null = null;
const LAST_SESSION_KEY = "mill.lastsession.v1";
/** The autosave of each tab put aside has a key of its own (the prefix and the tab id), so a crash loses no tab. */
const TAB_AUTOSAVE = "mill.autosave.tab.";
/** The ids of the tabs, in order, for the autosaves of the tabs put aside. */
const TAB_ORDER_KEY = "mill.autosave.order.v1";
/** The tabs put aside in the last session (a JSON list of documents), for File > Reopen Last Session. */
const LAST_TABS_KEY = "mill.lastsession.tabs.v1";

const state = {
  doc: emptyDocument(),
  undo: [] as string[],
  redo: [] as string[],
  editing: false,
  result: null as BuildResult | null,
  selFeature: null as string | null,
  sel: [] as Sel[],
  mode: { kind: "idle" } as Mode,
  savedView: null as ReturnType<Viewer["getView"]> | null,
  ready: false,
  filePath: null as string | null, // desktop app: where the part was last saved
  savedJson: "" as string, // document as last saved, to show unsaved changes
};

const kernel = new Kernel();
const viewer = new Viewer($("canvas"));
// The shadow on the ground of the Render view, as left in the last session.
if (localStorage.getItem("mill-shadow") === "0") viewer.setGroundShadow(false);
try {
  const light = JSON.parse(localStorage.getItem("mill-light") ?? "null");
  if (light) viewer.setLighting(light.preset, Number(light.turn) || 0, Number(light.kelvin) || NEUTRAL_K, Number(light.ev) || 0);
} catch {
  // A lighting that cannot be read leaves the studio.
}
// The middle button rolls the view or zooms, as chosen in the View menu.
viewer.middleRolls = localStorage.getItem(MIDDLE_ROLLS_KEY) === "1";
const sketcher = new Sketcher(viewer, document.getElementById("ov-sketch") as unknown as SVGElement, {
  onChange: (committed) => {
    const m = state.mode;
    if (m.kind === "sketch" && committed) {
      m.undo.push(JSON.stringify(sketcherSnapshot));
      m.redo = [];
    }
    // Live drag steps keep the snapshot from before the drag, so one undo step undoes the whole drag.
    if (committed || m.kind !== "sketch") sketcherSnapshot = sketcher.state();
    if (committed && twodActive()) {
      syncTwoD();
      autosave();
    }
    syncInspector();
    renderBanner();
  },
  onSelect: () => renderInspector(),
  onCreate: () => {
    renderInspector();
    // Deferred: the browser moves focus to the canvas as part of the same mouse press.
    setTimeout(() => focusField(["text", "w", "d", "len"]), 0);
  },
  onDimClick: (field) => focusField([field === "h" ? "h" : field]),
  onToolChange: () => {
    constrainOpen = false;
    renderBanner();
    renderStatus();
  },
  onNotice: (msg) => toast(msg),
});
sketcher.vars = () => paramVars();
let constrainOpen = false;
let sketcherSnapshot: SketchState = { profiles: [], dims: [] };

// ---------- document edits and history ----------

function features(): Feature[] {
  return state.doc.features;
}
function featureById(id: string | null): Feature | undefined {
  return id ? features().find((f) => f.id === id) : undefined;
}
function indexOf(id: string): number {
  return features().findIndex((f) => f.id === id);
}

function pushUndo(): void {
  if (twodInView()) return; // the history of a 2D design holds states of the profile editor (enterTwoD)
  state.undo.push(docText(state.doc));
  if (state.undo.length > 200) state.undo.shift();
  state.redo = [];
}

/** Change the document. "live" edits (scrubbing, dragging) share one undo step until a "commit". */
function edit(fn: () => void, phase: "live" | "commit" = "commit"): void {
  if (twodInView()) {
    // A 2D design has no features to rebuild: a change here is the name, the units or the sheet.
    fn();
    autosave();
    return;
  }
  if (!state.editing) pushUndo();
  state.editing = phase === "live";
  fn();
  // The configuration in use takes the change.
  syncConfig(state.doc);
  // Numbers behind expressions follow the parameters.
  if (state.doc.params?.length || hasExprs(state.doc)) applyParams(state.doc);
  if (state.mode.kind === "sketch") sketcher.applyVars();
  autosave();
  renderTree();
  renderParams();
  renderConfigRow();
  renderHistoryButtons();
  void rebuild();
}

/** Switch the display unit. Lengths are stored in millimeters either way, so the part does not change. */
function setUnits(u: LengthUnit): void {
  if (state.doc.units !== u) {
    state.doc.units = u;
    autosave();
  }
  setLengthUnit(u);
  native?.setUnits?.(u);
  renderAll();
  renderFileButtons();
  if (state.mode.kind === "sketch") sketcher.render();
  measure.render();
}

function endLiveEdit(): void {
  state.editing = false;
}

function undo(): void {
  if (asm.active) return asm.undo();
  const m = state.mode;
  if (m.kind === "sketch") {
    const prev = m.undo.pop();
    if (prev === undefined) return;
    m.redo.push(JSON.stringify(sketcher.state()));
    sketcher.setState(JSON.parse(prev));
    sketcherSnapshot = JSON.parse(prev);
    sketcher.selected = null;
    sketcher.render();
    renderInspector();
    renderBanner();
    if (twodActive()) twodRestored();
    return;
  }
  if (twodInView()) return;
  const prev = state.undo.pop();
  if (prev === undefined) return;
  state.redo.push(docText(state.doc));
  restore(prev);
}

function redo(): void {
  if (asm.active) return asm.redo();
  const m = state.mode;
  if (m.kind === "sketch") {
    const next = m.redo.pop();
    if (next === undefined) return;
    m.undo.push(JSON.stringify(sketcher.state()));
    sketcher.setState(JSON.parse(next));
    sketcherSnapshot = JSON.parse(next);
    sketcher.selected = null;
    sketcher.render();
    renderInspector();
    renderBanner();
    if (twodActive()) twodRestored();
    return;
  }
  if (twodInView()) return;
  const next = state.redo.pop();
  if (next === undefined) return;
  state.undo.push(docText(state.doc));
  restore(next);
}

function restore(json: string): void {
  state.doc = docParse(json);
  state.editing = false;
  if (state.mode.kind === "pickRefs") state.mode = { kind: "idle" };
  else if (holeModeActive()) leaveHoleMode();
  if (!featureById(state.selFeature)) state.selFeature = null;
  state.sel = [];
  autosave();
  renderAll();
  void rebuild();
}

/** Above this much imported STEP text a document is not copied to storage at every change: the copy alone would stall the app. */
const AUTOSAVE_LIMIT = 60e6;
let autosaveSkipped = false;
function autosave(): void {
  syncTwoD();
  const weight = asm.open ? asm.weight() : features().reduce((n, f) => n + (f.type === "import" ? f.data.length : 0), 0);
  if (weight > AUTOSAVE_LIMIT) {
    if (!autosaveSkipped) toast("This document is too large to be kept automatically between sessions. Save the document to a file", 6000);
    autosaveSkipped = true;
  } else {
    autosaveSkipped = false;
    // A document too large for the quick storage (an imported STEP file inside) is kept in the large one (store.ts).
    keep(AUTOSAVE_KEY, asm.open ? asm.text() : JSON.stringify(state.doc));
  }
  updateTitle();
}

function updateTitle(): void {
  renderTabs();
  if (asm.open) {
    const title = asm.editing ? asm.editTitle() : asm.asm!.name || "Assembly";
    document.title = `${title}${asm.edited && native ? " — edited" : ""} — Mill`;
    void native?.setTitle({ title: `${title} — Mill`, filePath: asm.filePath ?? undefined, edited: asm.edited || tabs.some((t) => t.id !== activeTab && t.edited), unsaved: unsavedNames(asm.edited, title) });
    return;
  }
  // A part of an assembly, open in a tab of its own, counts as changed here: the changes reach a file only with the assembly.
  const edited = linkInView() ? partChanged() : partEdited();
  const name = state.doc.name || "Untitled";
  document.title = `${name}${edited && native ? " — edited" : ""} — Mill`;
  void native?.setTitle({ title: `${name} — Mill`, filePath: state.filePath ?? undefined, edited: edited || tabs.some((t) => t.id !== activeTab && t.edited), unsaved: unsavedNames(edited, name) });
}

/** The names of the tabs with changes that are not saved to a file: the tab in view (given here) and the tabs set aside. The desktop app asks before the window closes. */
function unsavedNames(activeEdited: boolean, activeName: string): string[] {
  return tabs.filter((t) => (t.id === activeTab ? activeEdited : t.edited)).map((t) => (t.id === activeTab ? activeName : t.name));
}

/** Write a file: a save dialog in the desktop app, a download in the browser. Returns false if canceled. */
async function saveAs(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean> {
  if (native) {
    const path = await native.save({ defaultName: name, data, filters: [{ name: kind, extensions: [ext] }] });
    return path !== null;
  }
  download(name, data, mime);
  return true;
}

// ---------- rebuild ----------

/** Store the guide shapes of projected edges as the engine redrew them, so the profile shows where the edges are now. */
function adoptExternals(ext: Record<string, Record<number, Profile>>): boolean {
  let changed = false;
  for (const [id, shapes] of Object.entries(ext)) {
    const f = featureById(id);
    if (!f || f.type !== "sketch") continue;
    for (const [k, shape] of Object.entries(shapes)) {
      if (!f.profiles[Number(k)]?.external) continue;
      f.profiles[Number(k)] = shape;
      changed = true;
    }
  }
  return changed;
}

/**
 * Write the names the engine found into references that were stored without one (files saved before names). Each
 * face and edge reference of each feature is looked at: planes, axes, mirror and pattern references, sweep paths and
 * projected edges as well as fillet edges and picked faces. Returns true if any changed.
 */
function adoptNames(names: Record<string, string>): boolean {
  if (!Object.keys(names).length) return false;
  let changed = false;
  const visit = (o: unknown): void => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) return o.forEach(visit);
    const r = o as Record<string, unknown>;
    const face = Array.isArray(r.c) && Array.isArray(r.n);
    const edge = Array.isArray(r.m) && Array.isArray(r.d) && typeof r.len === "number";
    if (face || edge) {
      const n = r.name ? undefined : names[refKey(r as unknown as FaceSig | EdgeSig)];
      if (n) {
        r.name = n;
        changed = true;
      }
      return;
    }
    for (const v of Object.values(r)) visit(v);
  };
  features().forEach(visit);
  return changed;
}

function viewUpTo(): number | undefined {
  const m = state.mode;
  if (m.kind === "sketch" && !m.isNew) return indexOf(m.id) + 1;
  if (m.kind === "pickRefs") return indexOf(m.id) + (m.slot === "flip" ? 1 : 0);
  if (m.kind === "pickDatum" && m.id) return indexOf(m.id);
  return rollbackUpTo();
}

let rebuildCount = 0;
/** True while the sheet metal part is shown laid flat in the 3D view. */
let flatView = false;
async function showFlatView(): Promise<void> {
  try {
    const flat = await kernel.flatResult();
    if (!flatView) return;
    viewer.setResult(flat);
    viewer.fit();
  } catch (err: any) {
    flatView = false;
    renderToolbar();
    toast(String(err?.message ?? err));
  }
}
function toggleFlatView(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    toast("The part has no sheet metal feature. Make one with the Sheet tool");
    return;
  }
  flatView = !flatView;
  renderToolbar();
  if (flatView) void showFlatView();
  else {
    viewer.setResult(state.result);
    viewer.fit();
  }
}

// The bodies of the last build, to tell when bodies were added or taken away.
let lastPoolKey = "";
let lastPoolSize = 0;

async function rebuild(): Promise<void> {
  if (!state.ready || asm.active || twodInView()) return;
  const doc = state.doc;
  const res = await kernel.rebuild(features(), viewUpTo());
  // A build that ends after a switch to another tab belongs to the part left behind, which builds again when shown.
  if (!res || state.doc !== doc || asm.active || twodInView()) return;
  rebuildCount++;
  if (res.names && adoptNames(res.names)) autosave(); // references saved without a name now carry one
  if (res.externals && adoptExternals(res.externals)) autosave(); // projected edges moved with the part
  showBuilt(res);
}

/**
 * Show a build of the part in view: the solid, its planes and datums, and the panels that depend on the solid.
 * `kept` marks the last build of a tab that comes back into view, shown until the kernel has built the part again:
 * the kernel holds another part meanwhile, so nothing here asks the kernel.
 */
function showBuilt(res: BuildResult, kept = false): void {
  const hadBody = !!state.result?.mesh;
  state.result = res;
  if (hadBody !== !!res.mesh) renderToolbar(); // tools that need a solid switch on or off
  viewer.setPartLook(state.doc.material || state.doc.finish || state.doc.color ? lookOf(state.doc.material?.name, state.doc.finish, state.doc.color) : null);
  if (viewer.quickRender && !asm.active) renderPanel(); // an undo may have changed the look
  viewer.setResult(res, { ghost: state.mode.kind === "sketch" });
  if (flatView && state.mode.kind !== "sketch" && !kept) void showFlatView();
  viewer.placeBasePlanes(res.view ?? []);
  showDatumsOf(res);
  if (!kept) printPanel?.refresh();
  // Keep only selections that still exist; in reference-picking mode re-derive them from the feature.
  if (state.mode.kind === "pickRefs" || state.mode.kind === "holePlace") {
    state.sel = refsToSelection(featureById(state.mode.id));
  } else {
    state.sel = state.sel.filter((s) => (s.kind === "face" ? viewer.faceMeta(s.id) : viewer.edgeMeta(s.id)));
  }
  viewer.setSelection(state.sel);
  if (!kept) {
    measure.onRebuild();
    analyze.onRebuild();
  }
  // An empty part shows its three planes to start a profile on; an assembly never does.
  viewer.showBasePlanes(planesWanted());
  renderTree();
  renderPartInfo();
  // The panel of the picked feature lists the bodies it starts from, which a rebuild can change (parts of one body show none).
  const pool = state.result?.bodiesBefore?.[state.selFeature ?? ""] ?? [];
  const poolKey = `${state.selFeature}${JSON.stringify(pool)}`;
  if (poolKey !== lastPoolKey) {
    const was = lastPoolSize;
    lastPoolKey = poolKey;
    lastPoolSize = pool.length;
    if (pool.length >= 2 || was >= 2) renderInspector();
  }
  renderStatus();
  renderOverlay();
  renderInspectorErrors();
}

function partDiag(): number {
  const b = state.result?.bbox;
  return b ? dist(b.min, b.max) || 1 : 100;
}

/**
 * The place in the chamfer's list of the edge along which the face named `name` was made, or -1. The face is named for
 * the edge (engine.ts, edgeFeature), and a face that split in two carries #0 and #1 after the name.
 */
function chamferEdgeAt(f: ChamferFeature, name: string | undefined): number {
  const prefix = `${f.id}.f:`;
  if (!name?.startsWith(prefix)) return -1;
  const edge = name.slice(prefix.length);
  return f.edges.findIndex((e) => !!e.name && (edge === e.name || edge.startsWith(`${e.name}#`)));
}

function refsToSelection(f: Feature | undefined): Sel[] {
  const res = state.result;
  if (!f || !res) return [];
  // The faces of a chamfer made along the edges that take the other face.
  if (f.type === "chamfer" && state.mode.kind === "pickRefs" && state.mode.slot === "flip") {
    const own = new Set(f.flipEdges ?? []);
    return res.faces.filter((q) => own.has(chamferEdgeAt(f, q.name))).map((q) => ({ kind: "face", id: q.id }) as Sel);
  }
  if (f.type === "fillet" || f.type === "chamfer") {
    return matchEdges(res.edges, f.edges.map(shownEdgeSig), partDiag())
      .filter((i) => i >= 0)
      .map((i) => ({ kind: "edge", id: res.edges[i].id }) as Sel);
  }
  if (f.type === "extrude") {
    const i = f.upTo ? matchFace(res.faces, shownFaceSig(f.upTo)) : -1;
    return i >= 0 ? [{ kind: "face", id: res.faces[i].id }] : [];
  }
  if (f.type === "hole" || f.type === "thread") {
    const i = matchFace(res.faces, shownFaceSig(f.face));
    return i >= 0 ? [{ kind: "face", id: res.faces[i].id }] : [];
  }
  if (f.type === "shell" || f.type === "draft") {
    const out: Sel[] = [];
    for (const sig of f.faces) {
      const i = matchFace(res.faces, shownFaceSig(sig));
      if (i >= 0 && !out.some((s) => s.id === res.faces[i].id)) out.push({ kind: "face", id: res.faces[i].id });
    }
    return out;
  }
  return [];
}

// A part rolled back above an Orient is shown where the Orient puts the part (BuildResult.view). A face or edge picked
// on the part is stored moved back, where the features at the rollback are built; a stored reference is moved to
// the part as shown before it is matched there.
const shownMove = (): Place[] => state.result?.view ?? [];
const edgeSig = (e: EdgeMeta): EdgeSig => {
  const v = shownMove();
  return { m: unplacePoint(e.m, v), d: unplaceDir(e.d, v), type: e.type, len: e.len, adj: e.adj?.map((a) => (a.n ? { ...a, n: unplaceDir(a.n, v) } : a)), name: e.name };
};
const faceSig = (f: FaceMeta): FaceSig => {
  const v = shownMove();
  return { c: unplacePoint(f.c, v), n: unplaceDir(f.n, v), name: f.name };
};
const shownEdgeSig = (e: EdgeSig): EdgeSig => {
  const v = shownMove();
  return v.length ? { ...e, m: placePoint(e.m, v), d: placeDir(e.d, v), adj: e.adj?.map((a) => (a.n ? { ...a, n: placeDir(a.n, v) } : a)) } : e;
};
const shownFaceSig = (f: FaceSig): FaceSig => {
  const v = shownMove();
  return v.length ? { ...f, c: placePoint(f.c, v), n: placeDir(f.n, v), ...(f.x ? { x: placeDir(f.x, v) } : {}) } : f;
};
/** The frame of a plane, where the part is shown. (The frames of reference planes in a build are already there.) */
const shownFrameOf = (plane: PlaneRef): Frame => (plane.kind === "datum" ? frameOf(plane, state.result?.frames) : placeFrame(frameOf(plane), shownMove()));

// ---------- toasts, hints ----------

// A kernel that stopped, or a rebuild that failed outright, would otherwise leave the part as it was with no word.
kernel.onTrouble = (msg) => toast(msg, 9000);
// A task of the kernel that takes over a second shows under the view with dots that count up: the app has not stopped.
kernel.onBusy = busyKernel;

let toastTimer = 0;
let toastSeq = 0;
/**
 * A short message at the bottom of the view; an empty message takes the message away. A message of work under way
 * (`working`) ends in dots that count up, and stands in for the task under the view (busy.ts). The function returned
 * takes this message away, unless another message has taken its place: the work calls it when the work ends.
 */
function toast(msg: string, ms = 2600, working = false): () => void {
  const el = $("toast");
  const mine = ++toastSeq;
  const hide = () => {
    clearTimeout(toastTimer);
    el.classList.remove("show", "dots");
    busyCovered(false);
  };
  hide();
  if (!msg) return () => {};
  el.textContent = msg;
  el.classList.add("show");
  el.classList.toggle("dots", working);
  busyCovered(working);
  toastTimer = window.setTimeout(hide, ms);
  return () => {
    if (toastSeq === mine) hide();
  };
}

// ---------- tools ----------

function selectedFaces(): FaceMeta[] {
  return state.sel.filter((s) => s.kind === "face").map((s) => viewer.faceMeta(s.id)!).filter(Boolean);
}
function selectedEdges(): EdgeMeta[] {
  return state.sel.filter((s) => s.kind === "edge").map((s) => viewer.edgeMeta(s.id)!).filter(Boolean);
}

/**
 * What a tool needs before the tool can run, shown in the side panel when the tool is clicked too early (a
 * message that fades after a few seconds is easy to miss and cannot be read twice).
 */
let guide: { icon: string; title: string; lines: string[] } | null = null;
function showGuide(g: { icon: string; title: string; lines: string[] }): void {
  guide = g;
  state.selFeature = null;
  shapesOpen = false;
  renderAll();
}

/** The Shapes panel of the part tools: ready-made shapes that start a new part. */
let shapesOpen = false;
const shapesState = newShapesState();
/** The Shapes panel closes, with nothing drawn again. */
function closeShapes(): void {
  shapesOpen = false;
}
function toggleShapes(on = !shapesOpen): void {
  if (on && state.mode.kind !== "idle") return;
  shapesOpen = on;
  if (on) state.selFeature = null;
  renderAll();
}

function selectFeature(id: string | null): void {
  if (id) shapesOpen = false;
  guide = null;
  state.selFeature = id;
  featureFromFace = false;
  renderTree();
  renderInspector();
  renderOverlay();
}

/** True while the selected feature was chosen by a click on one of its faces in the view (not in the list). */
let featureFromFace = false;

/**
 * The feature that made a face, from the persistent name of the face ("ex1.s0.2" was made by ex1). A face of a
 * pattern copy belongs to the pattern. A face with no name belongs to the import, if the part has exactly one.
 */
function featureOfFace(face: FaceMeta | undefined): Feature | null {
  if (!face) return null;
  const all = features();
  if (!face.name) {
    const imports = all.filter((f) => f.type === "import");
    return imports.length === 1 ? imports[0] : null;
  }
  let owner: Feature | null = null;
  for (const f of all) if (face.name.startsWith(f.id + ".") && (!owner || f.id.length > owner.id.length)) owner = f;
  if (!owner) return null;
  if (/@\d+/.test(face.name)) {
    const id = owner.id;
    const pattern = all.find((f) => f.type === "pattern" && patternSources(f).includes(id));
    if (pattern) return pattern;
  }
  return owner;
}

function addFeature(f: Feature): void {
  edit(() => insertAtBar(f));
  state.sel = [];
  viewer.setSelection([]);
  selectFeature(f.id);
}

function toolSketch(then?: Then): void {
  if (state.mode.kind !== "idle") return;
  const faces = selectedFaces().filter((f) => f.planar);
  if (faces.length === 1) {
    startSketch({ kind: "face", sig: faceSig(faces[0]) }, then);
    return;
  }
  const open = featureById(state.selFeature);
  if (!faces.length && open?.type === "plane" && state.result?.frames[open.id]) {
    startSketch({ kind: "datum", id: open.id }, then);
    return;
  }
  state.mode = { kind: "pickPlane", then };
  state.sel = [];
  viewer.setSelection([]);
  viewer.showBasePlanes(true);
  renderAll();
}

function startSketch(plane: PlaneRef, then?: Then): void {
  const id = newId("sk");
  // A profile on a flat face keeps the direction of its x axis when an edit tilts the face.
  if (plane.kind === "face") plane = { ...plane, sig: withFrameX(plane.sig) };
  state.mode = { kind: "sketch", id, isNew: true, plane, then, undo: [], redo: [] };
  enterSketch(shownFrameOf(plane), []);
}

async function editSketch(id: string): Promise<void> {
  const f = featureById(id);
  if (!f || f.type !== "sketch" || state.mode.kind !== "idle") return;
  state.mode = { kind: "sketch", id, isNew: false, plane: f.plane, undo: [], redo: [] };
  state.selFeature = id;
  await rebuild();
  const frame = state.result?.frames[id] ?? shownFrameOf(f.plane);
  enterSketch(frame, f.profiles, f.dims);
}

function enterSketch(frame: Frame, profiles: Profile[], dims: SketchDim[] = []): void {
  state.savedView = viewer.getView();
  viewer.rightInset = 312; // the sketch inspector (288 px wide) is about to open
  state.sel = [];
  viewer.setSelection([]);
  viewer.setHover(null);
  viewer.showBasePlanes(false);
  viewer.setResult(state.result, { ghost: true });
  const pts: V3[] = [];
  for (const p of profiles) for (const q of profileOutline(p, 8)) pts.push(toWorld(frame, q));
  if (state.result?.bbox) {
    const b = state.result.bbox;
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) pts.push([x, y, z]);
  }
  if (!pts.length) pts.push(toWorld(frame, [-50, -40]), toWorld(frame, [50, 40]));
  viewer.lookAtFrame(frame, pts);
  viewer.setSketchGrid(frame, 10, Math.max(200, partDiag() * 2));
  const snaps: V2[] = [];
  for (const e of state.result?.edges ?? []) {
    if (e.seam) continue;
    snaps.push(toLocal(frame, e.a), toLocal(frame, e.b));
    if (e.type === "LINE") snaps.push(toLocal(frame, e.m));
  }
  // Edges of the part that lie in the plane of the profile can be projected into the profile as guides.
  const guides: Profile[] = [];
  const tol = 1e-6 * Math.max(1, partDiag());
  for (const e of state.result?.edges ?? []) {
    if (e.seam || !edgeInPlane(e, frame, tol)) continue;
    const shape = projectEdge(e, frame);
    if (shape) guides.push({ ...shape, external: edgeSig(e) });
  }
  sketcher.start(frame, profiles, snaps, dims);
  sketcher.setProjectable(guides);
  sketcherSnapshot = sketcher.state();
  renderAll();
}

function finishSketch(save: boolean, stay = false): void {
  const m = state.mode;
  if (m.kind !== "sketch") return;
  // A 2D design is always in the profile editor: Enter and Escape keep their shapes and stay; leaving ends the editor.
  if (m.id === TWOD_ID && twodInView()) {
    if (stay) {
      sketcher.finishPoly();
      syncTwoD();
      autosave();
    } else leaveTwoD();
    return;
  }
  sketcher.finishPoly();
  const profiles: Profile[] = JSON.parse(JSON.stringify(sketcher.profiles));
  const dims: SketchDim[] = JSON.parse(JSON.stringify(sketcher.dims));
  sketcher.stop();
  viewer.setSketchGrid(null);
  state.mode = { kind: "idle" };
  if (state.savedView) viewer.setView(state.savedView);
  if (save && m.isNew && profiles.length && !profiles.some((p) => !p.construction)) {
    // Guides only: keep the sketch, with nothing to extrude yet.
    const sk: SketchFeature = { id: m.id, type: "sketch", name: nextName(features(), "Profile"), plane: m.plane, profiles, ...(dims.length ? { dims } : {}) };
    edit(() => insertAtBar(sk));
    selectFeature(sk.id);
  } else if (save && m.isNew && profiles.length && profileFor(m.then)) {
    // A profile for a loft, a sweep or a sheet is kept unchanged. The tool then runs again. With the profiles complete
    // the tool builds the feature; otherwise the side panel lists the missing profiles.
    const sk: SketchFeature = { id: m.id, type: "sketch", name: nextName(features(), "Profile"), plane: m.plane, profiles, ...(dims.length ? { dims } : {}) };
    edit(() => insertAtBar(sk));
    state.selFeature = null;
    if (m.then === "loft") toolLoft();
    else if (m.then === "sweep") toolSweep();
    else toolSheet();
  } else if (save && m.isNew && profiles.length) {
    const sk: SketchFeature = { id: m.id, type: "sketch", name: nextName(features(), "Profile"), plane: m.plane, profiles, ...(dims.length ? { dims } : {}) };
    const hasBody = !!state.result?.mesh;
    let made: Feature;
    if (m.then === "revolve") {
      made = { id: newId("rv"), type: "revolve", name: nextName(features(), "Revolve"), sketch: sk.id, axis: "y", angle: 360, op: "add" };
    } else if (m.then === "rib" && hasBody) {
      made = { id: newId("rb"), type: "rib", name: nextName(features(), "Rib"), sketch: sk.id, thickness: defaultRibThickness() };
    } else {
      const op = m.then === "cut" ? "cut" : "add";
      made = {
        id: newId("ex"),
        type: "extrude",
        name: nextName(features(), op === "cut" ? "Cut" : "Extrude"),
        sketch: sk.id,
        distance: defaultDistance(profiles),
        op: hasBody ? op : "add",
        // An open profile has no inside to fill: the extrude is a wall.
        ...(hasOpenChain(profiles) ? { thin: defaultWall(profiles) } : {}),
      } as ExtrudeFeature;
    }
    edit(() => insertAtBar(sk, made));
    selectFeature(made.id);
    setTimeout(() => focusField(["distance", "angle"]), 30);
    if (!hasBody) setTimeout(() => viewer.view("iso"), 250);
  } else if (save && !m.isNew) {
    edit(() => {
      const f = featureById(m.id);
      if (f && f.type === "sketch") {
        f.profiles = profiles;
        if (dims.length) f.dims = dims;
        else delete f.dims;
      }
    });
    selectFeature(m.id);
  } else {
    void rebuild();
  }
  renderAll();
}


// ---------- feature order and rollback bar (tree) ----------

/** Rollback bar: the number of features built and shown, or null for all. View state only; not saved. */
let rollback: number | null = null;

/** The bar position clamped to the current feature list; null when the bar is at the end. */
function rollbackUpTo(): number | undefined {
  if (rollback === null) return undefined;
  if (rollback >= features().length) {
    rollback = null;
    return undefined;
  }
  return Math.max(0, rollback);
}

/** Add features at the bar position; the bar then sits below them. */
function insertAtBar(...fs: Feature[]): void {
  const at = rollbackUpTo() ?? features().length;
  features().splice(at, 0, ...fs);
  if (rollback !== null) rollback = at + fs.length;
}

/** The rollback bar above feature n, within an edit that redraws: nothing is drawn or built here. */
function placeRollback(n: number): void {
  rollback = n;
}

function setRollback(n: number | null): void {
  rollback = n === null || n >= features().length ? null : Math.max(0, n);
  renderTree();
  void rebuild();
}

/** Move the feature at index `from` to final index `to` as one undo step. Returns false, with a toast, when refused. */
function moveRow(from: number, to: number): boolean {
  const verdict = canMove(features(), from, to);
  if (!verdict.ok) {
    toast(verdict.reason ?? "That move is not allowed");
    renderTree();
    return false;
  }
  if (from === to) return true;
  edit(() => {
    state.doc.features = moveFeature(features(), from, to);
  });
  return true;
}

/** The lines of the feature list (a feature with its profiles inside): the rows that do not stand inside another. */
const lineRows = (el: HTMLElement): HTMLElement[] => Array.from(el.querySelectorAll<HTMLElement>(".row[data-block]:not(.child)"));

/** Insertion slot (0 to n) for a pointer at clientY: the number of lines whose first row has its middle above the pointer. */
function slotAt(el: HTMLElement, clientY: number): number {
  let slot = 0;
  lineRows(el).forEach((r) => {
    const b = r.getBoundingClientRect();
    if (clientY > b.top + b.height / 2) slot++;
  });
  return slot;
}

/** Top of the insertion slot in tree coordinates: the top of a line, or the foot of the last row. */
function slotTop(el: HTMLElement, slot: number): number {
  const lines = lineRows(el);
  if (lines.length === 0) return 0;
  if (slot < lines.length) return lines[slot].offsetTop;
  const rows = el.querySelectorAll<HTMLElement>(".row[data-block]");
  const last = rows[rows.length - 1];
  return last.offsetTop + last.offsetHeight;
}

/** The place in the feature list where the line at `slot` begins, or null past the last line (the bar at the end). */
const slotStart = (blocks: FeatureBlock[], slot: number): number | null => (slot >= blocks.length ? null : blocks[slot].start);

/** The slot of the bar for a rollback position: the number of lines whose feature is built. */
const slotOfRollback = (blocks: FeatureBlock[], at: number | undefined): number => (at === undefined ? blocks.length : blocks.filter((b) => b.lead < at).length);

/** Run a pointer drag with window listeners, so the drag survives the tree being redrawn. */
function trackDrag(start: PointerEvent, threshold: number, onStart: () => void, onMove: (ev: PointerEvent) => void, onEnd: (ev: PointerEvent, moved: boolean) => void): void {
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - start.clientX, ev.clientY - start.clientY) < threshold) return;
    if (!moved) onStart();
    moved = true;
    onMove(ev);
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    onEnd(ev, moved);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** Adds the rollback bar, the grayed rows, and drag handling to the rows renderTree just made. */
function decorateTree(el: HTMLElement, blocks: FeatureBlock[]): void {
  const at = rollbackUpTo();
  const n = blocks.length;
  const rolledFrom = slotOfRollback(blocks, at);
  const rows = Array.from(el.querySelectorAll<HTMLElement>(".row[data-block]"));
  const mark = (from: number) => rows.forEach((r) => r.classList.toggle("rolled", Number(r.dataset.block) >= from));
  mark(rolledFrom);
  // A line is dragged by its first row; a profile inside a feature moves with the feature.
  for (const r of lineRows(el)) {
    const b = Number(r.dataset.block);
    r.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || state.mode.kind !== "idle" || (ev.target as HTMLElement).closest(".rowbtn, .chev, input")) return;
      startRowDrag(el, blocks, b, ev);
    });
  }
  const bar = h(
    "div",
    {
      class: `rollbar${at !== undefined ? " active" : ""}`,
      title: at !== undefined ? "Drag to change what is built. Double-click to show all." : "Drag up to roll back the part",
      ondblclick: () => setRollback(null),
    },
    h("span", { class: "rbline" }),
    at !== undefined ? h("button", { class: "rbshow", title: "Show all features", onclick: (ev: Event) => { ev.stopPropagation(); setRollback(null); } }, "Show All") : null,
  );
  bar.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 || state.mode.kind !== "idle" || (ev.target as HTMLElement).closest(".rbshow")) return;
    ev.preventDefault();
    trackDrag(
      ev,
      3,
      () => bar.classList.add("dragging"),
      (e) => {
        const slot = slotAt(el, e.clientY);
        const next = slotStart(blocks, slot);
        if (next !== rollback) {
          rollback = next;
          mark(next === null ? n : slot);
          bar.style.top = `${slotTop(el, slot)}px`;
          bar.classList.add("floating");
          void rebuild();
        }
      },
      (_e, moved) => {
        if (moved) renderTree();
      },
    );
  });
  // The bar sits between rows; it takes no layout space, so rows keep their size.
  bar.style.top = `${slotTop(el, rolledFrom)}px`;
  bar.classList.add("floating");
  el.append(bar);
}

/** The features of line `b`: its profiles and the feature itself, as indices into the feature list. */
const membersOf = (blk: FeatureBlock): number[] => [...blk.kids, blk.lead];

/** The feature list after moving line `b` to `slot`, or the reason it may not go there. */
function blockMoveTo(blocks: FeatureBlock[], b: number, slot: number): { ok: boolean; list: Feature[]; reason?: string; same: boolean } {
  // A line dropped where it stands, just above or below itself, does not move.
  if (slot === b || slot === b + 1) return { ok: true, list: features(), same: true };
  const before = slotStart(blocks, slot) ?? features().length;
  const r = moveBlock(features(), membersOf(blocks[b]), before);
  return { ...r, same: r.list === features() };
}

function startRowDrag(el: HTMLElement, blocks: FeatureBlock[], b: number, down: PointerEvent): void {
  const line = h("div", { class: "dropline" });
  let slot = b;
  trackDrag(
    down,
    5,
    () => {
      el.classList.add("reordering");
      el.querySelectorAll(`.row[data-block="${b}"]`).forEach((r) => r.classList.add("dragged"));
      el.append(line);
    },
    (ev) => {
      slot = slotAt(el, ev.clientY);
      line.style.top = `${slotTop(el, slot)}px`;
      line.classList.toggle("refused", !blockMoveTo(blocks, b, slot).ok);
    },
    (_ev, moved) => {
      if (!moved) return;
      // The click that follows a drag must not select the row.
      const stop = (e: Event) => e.stopPropagation();
      window.addEventListener("click", stop, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 0);
      el.classList.remove("reordering");
      line.remove();
      const r = blockMoveTo(blocks, b, slot);
      if (!r.ok) {
        toast(r.reason ?? "That move is not allowed");
        renderTree();
      } else if (r.same) renderTree();
      else edit(() => (state.doc.features = r.list));
    },
  );
}

// ---------- viewport interaction ----------

function wantPick(): { faces?: boolean; edges?: boolean; planes?: boolean; datums?: boolean } {
  const m = state.mode;
  if (m.kind === "pickPlane") return { faces: true, planes: true, datums: true };
  if (m.kind === "pickDatum") return m.slot === "plane" || m.slot === "from" ? { faces: true, planes: true, datums: true } : { edges: true };
  if (m.kind === "holePick" || m.kind === "holePlace") return { faces: true };
  if (m.kind === "pickRefs") {
    const f = featureById(m.id);
    if (m.slot === "along") return { edges: true };
    if (m.slot === "flip") return { faces: true };
    return f?.type === "shell" || f?.type === "draft" || f?.type === "extrude" || f?.type === "thread" ? { faces: true } : { edges: true };
  }
  if (m.kind === "idle") return { faces: true, edges: true, planes: features().length === 0, datums: true };
  return {};
}

/** Picks again under a pointer that has not moved, after the view moved under the pointer (set up with the view). */
let refreshHover: () => void = () => {};

function setupViewportEvents(): void {
  const dom = viewer.dom;
  let down: { x: number; y: number } | null = null;
  // The hover is worked out once a frame, for the last place of the pointer.
  let hoverQueued: PointerEvent | null = null;
  let hoverFrame = 0;
  // The pointer over the view, and whether a button is held: a view that moves under a still pointer (the wheel, a
  // turn of the view that ends, a view button) is picked again under the pointer.
  let lastPointer: PointerEvent | null = null;
  let pressed = false;
  const runHover = (e: PointerEvent): void => {
    if (sketcher.active) return;
    if (asmAnalyze.active) return asmAnalyze.hover(e.clientX, e.clientY);
    if (measure.active) return measure.hover(e.clientX, e.clientY);
    if (asm.active) return asm.hover(e);
    if (analyze.active) return analyze.hover(e.clientX, e.clientY);
    const p = viewer.pick(e.clientX, e.clientY, wantPick());
    const m = state.mode;
    viewer.setDatumHover(p?.kind === "datum" ? p.id : null);
    if (!p || p.kind === "datum") viewer.setHover(null);
    else if (p.kind === "plane") viewer.setHover(null, p.name);
    else if ((m.kind === "pickPlane" || m.kind === "holePick" || m.kind === "pickDatum") && p.kind === "face" && !viewer.faceMeta(p.id)?.planar) viewer.setHover(null);
    else if (m.kind === "pickDatum" && p.kind === "edge" && !lineEdge(viewer.edgeMeta(p.id))) viewer.setHover(null);
    else viewer.setHover({ kind: p.kind, id: p.id });
    dom.style.cursor = p ? "pointer" : "";
  };
  const queueHover = (ev: PointerEvent): void => {
    hoverQueued = ev;
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const e = hoverQueued;
      hoverQueued = null;
      if (e && !viewer.capturing) runHover(e);
    });
  };
  refreshHover = () => {
    if (lastPointer && !pressed && !viewer.capturing) queueHover(lastPointer);
  };

  // Decide before the camera controls see the event whether this press draws or orbits.
  dom.addEventListener(
    "pointerdown",
    (ev) => {
      viewer.controls.enabled = !(sketcher.active && ev.button === 0 && !ev.altKey && (!ev.shiftKey || sketcher.claimsShift));
      down = { x: ev.clientX, y: ev.clientY };
      pressed = true;
      closeMenu();
      if (constrainOpen) {
        constrainOpen = false;
        renderBanner();
      }
      (document.activeElement as HTMLElement | null)?.blur?.();
    },
    true,
  );

  dom.addEventListener("pointermove", (ev) => {
    lastPointer = ev;
    if (sketcher.active || ev.buttons) return;
    if (!asm.active && state.mode.kind === "holePlace") {
      const hf = featureById(state.mode.id);
      setHoleCursor(hf?.type === "hole" ? holePoint(ev, hf) : null);
      renderOverlay();
      return;
    }
    queueHover(ev);
  });
  // Off the view, nothing is under the pointer: a hover waiting for the next frame is dropped too.
  dom.addEventListener("pointerleave", () => {
    lastPointer = null;
    hoverQueued = null;
    if (measure.active) measure.leave();
    else if (asm.active) asm.clearHover();
    else viewer.setHover(null);
  });
  // The menu of the system for a right-click (or Control-click on a Mac) is not shown in the view: the menu of
  // the part opens when the button is let go without a drag (below), so that a drag with Control held pans.
  dom.addEventListener("contextmenu", (ev) => ev.preventDefault());

  dom.addEventListener("pointerup", (ev) => {
    viewer.controls.enabled = true;
    // A right-click or a Control-click that did not drag (a drag pans the view) opens the menu of the placed part
    // under the pointer, and selects nothing.
    const menuClick = ev.button === 2 || (ev.button === 0 && ev.ctrlKey);
    if (menuClick && down && asm.active && !asmAnalyze.active) {
      const still = Math.hypot(ev.clientX - down.x, ev.clientY - down.y) <= 4;
      down = null;
      const id = still ? asm.instanceAt(ev.clientX, ev.clientY) : null;
      if (id) openPartMenu(id, ev.clientX, ev.clientY);
      return;
    }
    if (sketcher.active || !down || ev.button !== 0) return;
    const moved = Math.hypot(ev.clientX - down.x, ev.clientY - down.y);
    down = null;
    if (moved > 4) return;
    handleClick(ev);
  });
  // After a click or a turn of the view, the part now under the pointer is picked (this listener runs after the click).
  const released = (): void => {
    pressed = false;
    refreshHover();
  };
  dom.addEventListener("pointerup", released);
  dom.addEventListener("pointercancel", released);
  // A button let go outside the view (with no capture of the pointer) is let go too.
  window.addEventListener("pointerup", () => (pressed = false));
  dom.addEventListener("dblclick", (ev) => {
    // A double click off the part (or off the parts of an assembly) fits the view, as Space does.
    if (!sketcher.active && !viewer.handleBusy) {
      const onPart = asm.active ? viewer.pickPlaced(ev.clientX, ev.clientY) : viewer.pick(ev.clientX, ev.clientY, { faces: true, edges: true });
      if (!onPart) return void viewer.fit();
    }
    if (asmAnalyze.active) return;
    if (measure.active) return;
    if (asm.active) return asm.doubleClick(ev);
    if (sketcher.active || state.mode.kind !== "idle" || measure.active || analyze.active) return;
    const p = viewer.pick(ev.clientX, ev.clientY, { faces: true });
    if (p && p.kind === "face" && viewer.faceMeta(p.id)?.planar) {
      state.sel = [{ kind: "face", id: p.id }];
      toolSketch();
    }
  });
}

function handleClick(ev: PointerEvent): void {
  if (printPanel) return; // the part is shown as laid on the print bed: the tools of the part wait
  if (asmAnalyze.active) return void asmAnalyze.clickAt(ev.clientX, ev.clientY);
  if (measure.active) {
    void measure.clickAt(ev.clientX, ev.clientY);
    return;
  }
  if (asm.active) return asm.click(ev);
  if (analyze.active) {
    void analyze.clickAt(ev.clientX, ev.clientY);
    return;
  }
  const m = state.mode;
  const p = viewer.pick(ev.clientX, ev.clientY, wantPick());
  if (m.kind === "pickPlane") {
    if (!p) return;
    if (p.kind === "plane") startSketch({ kind: "base", name: p.name }, m.then);
    else if (p.kind === "datum") {
      if (featureById(p.id)?.type === "plane") startSketch({ kind: "datum", id: p.id }, m.then);
    } else if (p.kind === "face") {
      const meta = viewer.faceMeta(p.id);
      if (meta?.planar) startSketch({ kind: "face", sig: faceSig(meta) }, m.then);
      else toast("Pick a flat face or one of the three planes");
    }
    return;
  }
  if (m.kind === "holePick") {
    if (p?.kind !== "face") return;
    const meta = viewer.faceMeta(p.id);
    if (!meta || (m.then === "thread" ? !meta.axis : !meta.planar)) return void toast(m.then === "thread" ? "Click the outside of a shaft or the wall of a bore" : m.then ? "Click a flat face" : "Pick a flat face for the holes");
    if (!m.then) return void startHoles(faceSig(meta));
    // Push/Pull and Orient were started with no face chosen: the face clicked now is the choice.
    state.mode = { kind: "idle" };
    state.sel = [{ kind: "face", id: p.id }];
    viewer.setSelection(state.sel);
    if (m.then === "pushpull") toolPushPull();
    else if (m.then === "thread") toolThread();
    else toolOrient();
    return;
  }
  if (m.kind === "holePlace") {
    holeClick(ev, m.id);
    return;
  }
  if (m.kind === "pickDatum") {
    if (p) pickDatumAt(m, p);
    return;
  }
  if (m.kind === "pickRefs") {
    if (!p || p.kind === "plane" || p.kind === "datum") return;
    const f = featureById(m.id);
    if (!f) return;
    if (m.slot === "flip") {
      // A face of the chamfer turns the edge it was made along: the distance runs along the other face of that edge.
      const k = f.type === "chamfer" && p.kind === "face" ? chamferEdgeAt(f, viewer.faceMeta(p.id)?.name) : -1;
      if (f.type !== "chamfer" || k < 0) return void toast(`Click a face of ${f.name}`);
      edit(() => {
        const own = new Set(f.flipEdges ?? []);
        if (own.has(k)) own.delete(k);
        else own.add(k);
        f.flipEdges = own.size ? [...own].sort((a, b) => a - b) : undefined;
      });
      renderInspector();
      return;
    }
    const i = state.sel.findIndex((s) => s.kind === p.kind && s.id === p.id);
    const next = state.sel.slice();
    if (i >= 0) next.splice(i, 1);
    else next.push({ kind: p.kind, id: p.id });
    if (f.type === "shell" && p.kind === "face" && !viewer.faceMeta(p.id)?.planar) {
      toast("Only flat faces can be opened");
      return;
    }
    if (f.type === "edgeflange" || f.type === "hem") {
      // One straight edge is the edge of the flange; the pick is done at once.
      const meta = p.kind === "edge" ? viewer.edgeMeta(p.id) : null;
      if (!meta || meta.type !== "LINE") {
        toast("Pick a straight edge along the end of a panel");
        return;
      }
      edit(() => (f.edge = edgeSig(meta)));
      exitPickRefs();
      return;
    }
    if (f.type === "thread") {
      // One round face carries the thread; the pick is done at once.
      const meta = p.kind === "face" ? viewer.faceMeta(p.id) : null;
      if (!meta?.axis) {
        toast("Click the outside of a shaft or the wall of a bore");
        return;
      }
      edit(() => (f.face = { ...faceSig(meta), t: meta.type }));
      exitPickRefs();
      return;
    }
    if (f.type === "extrude" && m.slot === "along") {
      // A straight edge gives the direction; the pick is done at once.
      const meta = p.kind === "edge" ? viewer.edgeMeta(p.id) : null;
      if (!meta || meta.type !== "LINE") {
        toast("Pick a straight edge");
        return;
      }
      edit(() => (f.along = [...meta.d] as V3));
      exitPickRefs();
      return;
    }
    if (f.type === "extrude") {
      // One face ends the extrusion; the pick is done at once.
      const meta = p.kind === "face" ? viewer.faceMeta(p.id) : null;
      if (!meta) return;
      edit(() => (f.upTo = { ...faceSig(meta), ...(meta.planar ? {} : { t: meta.type }) }));
      exitPickRefs();
      return;
    }
    if (f.type === "miterflange" && (p.kind !== "edge" || viewer.edgeMeta(p.id)?.type !== "LINE")) {
      toast("Pick straight edges along the ends of a panel");
      return;
    }
    edit(() => {
      if (f.type === "miterflange") f.edges = next.map((s) => edgeSig(viewer.edgeMeta(s.id)!));
      else if (f.type === "fillet" || f.type === "chamfer") {
        // An edge that took the other face keeps that face while the edge stays in the list.
        const res = state.result;
        if (f.type === "chamfer" && f.flipEdges?.length && res) {
          const at = matchEdges(res.edges, f.edges.map(shownEdgeSig), partDiag());
          const turned = new Set(f.flipEdges.filter((i) => at[i] >= 0).map((i) => res.edges[at[i]].id));
          const kept = next.flatMap((s, j) => (s.kind === "edge" && turned.has(s.id) ? [j] : []));
          f.flipEdges = kept.length ? kept : undefined;
        }
        f.edges = next.map((s) => edgeSig(viewer.edgeMeta(s.id)!));
      }
      else if (f.type === "shell" || f.type === "draft") f.faces = next.map((s) => faceSig(viewer.faceMeta(s.id)!));
    });
    state.sel = next;
    viewer.setSelection(next);
    renderInspector();
    return;
  }
  if (m.kind !== "idle") return;
  if (p && p.kind === "plane") {
    startSketch({ kind: "base", name: p.name });
    return;
  }
  // A click on a reference plane opens the plane.
  if (p && p.kind === "datum") {
    state.sel = [];
    viewer.setSelection([]);
    selectFeature(p.id);
    featureFromFace = true;
    return;
  }
  const multi = ev.shiftKey || ev.metaKey || ev.ctrlKey;
  if (!p) {
    if (!multi) state.sel = [];
  } else {
    const s: Sel = { kind: p.kind, id: p.id };
    const i = state.sel.findIndex((q) => q.kind === s.kind && q.id === s.id);
    if (multi) {
      if (i >= 0) state.sel.splice(i, 1);
      else state.sel.push(s);
    } else {
      state.sel = i >= 0 && state.sel.length === 1 ? [] : [s];
    }
  }
  // A plain click on a face also opens the feature that made the face, so its numbers can be edited at once.
  // A click on empty space, or a second click that drops the face, closes a feature opened this way.
  if (!multi) {
    const one = state.sel.length === 1 && state.sel[0].kind === "face" ? featureOfFace(viewer.faceMeta(state.sel[0].id)) : null;
    if (one) {
      if (one.id !== state.selFeature) selectFeature(one.id);
      featureFromFace = true;
    } else if (featureFromFace && !(p && p.kind === "edge")) selectFeature(null);
  }
  viewer.setSelection(state.sel);
  renderStatus();
  renderToolbar();
}

// ---------- rendering: toolbar, banner, tree, inspector, status ----------

/**
 * The tools of the top bar whose labels go first on a narrow window: rank 3 (used least), then rank 2. The labels of
 * the other tools go last, together.
 */
const LABEL_RANK: Record<string, 2 | 3> = {
  Shapes: 3, Datum: 3, Loft: 3, Sweep: 3, Sheet: 3, "Push/Pull": 3, Orient: 3,
  Revolve: 2, Chamfer: 2, Shell: 2, Pattern: 2, Mirror: 2,
  Select: 3, Text: 3, Project: 3, Extend: 3, Split: 3, "Insert DXF": 3,
  "Center rect": 2, Ellipse: 2, Slot: 2, Spline: 2, Trim: 2, Construction: 2, Hatch: 2,
};

function tb(icon: string, label: string, title: string, onClick: () => void, opts: { active?: boolean; primary?: boolean; disabled?: boolean; iconOnly?: boolean } = {}): HTMLButtonElement {
  return h(
    "button",
    {
      class: `tb${opts.active ? " active" : ""}${opts.primary ? " primary" : ""}${opts.iconOnly ? " icon" : ""}`,
      title,
      disabled: opts.disabled,
      onclick: onClick,
      "data-tool": label || title,
      "data-rank": LABEL_RANK[label],
      html: (ICONS[icon] ?? "") + (opts.iconOnly ? "" : `<span>${label}</span>`),
    },
  );
}

function renderToolbar(): void {
  if (asm.active) return;
  const el = $("tools");
  el.innerHTML = "";
  if (twodInView()) return; // the tools of a 2D design are in the bar of the profile editor
  const idle = state.mode.kind === "idle";
  const hasBody = !!state.result?.mesh;
  const sep = () => h("div", { class: "sep" });
  // A part of an assembly, opened for editing: the way back comes first.
  if (asm.editing) el.append(tb("back", "Assembly", "Back to the assembly. The changes to the part are kept, in each place the part is used", () => void asm.finishEdit(), { primary: true, disabled: !idle }), sep());
  // Ready-made shapes start a new part, so the button is not offered while a part of an assembly is open.
  if (!asm.editing) el.append(tb("shapes", "Shapes", "Start a part from a ready-made shape: block, cylinder, sphere, cone, tube, bar sections", () => toggleShapes(), { disabled: !idle, active: shapesOpen }), sep());
  // A tool that cannot be used now says why in its tip. The tool that is asking for a click is lit.
  const m = state.mode;
  const then = m.kind === "pickPlane" || m.kind === "sketch" ? m.then : undefined;
  const picking = m.kind === "pickRefs" ? featureById(m.id)?.type : undefined;
  const t = (icon: string, label: string, tip: string, run: () => void, o: { body?: boolean; active?: boolean } = {}) => {
    const blocked = !idle ? "Not available now: finish or cancel the current step first" : o.body && !hasBody ? "Needs a solid: extrude or revolve a profile first" : "";
    return tb(icon, label, blocked ? `${tip}. ${blocked}` : tip, run, { disabled: !!blocked, active: o.active });
  };
  el.append(
    t("sketch", "Profile", "Draw a profile: a sketch of lines, arcs and circles on a plane or a flat face. Extrude, Revolve and the other tools make solids from profiles (S)", () => toolSketch(), { active: m.kind === "pickPlane" && !then }),
    t("datum", "Datum", "Reference planes, axes and helixes: planes to draw a profile on or mirror across, axes to pattern around, and helixes to sweep a spring or a thread along", () => datumMenu(), { active: m.kind === "pickDatum" || guide?.title === "Helix" }),
    sep(),
    t("extrude", "Extrude", "Extrude a profile. Drag the arrow away from the part to add material, or into the part to cut (E)", () => toolExtrude("add"), { active: then === "add" || then === "cut" }),
    t("revolve", "Revolve", "Revolve a profile around an axis", () => toolRevolve(), { active: then === "revolve" }),
    t("loft", "Loft", "Loft: a solid through two or more profiles on different planes", () => toolLoft(), { active: guide?.title === "Loft" || then === "loft" }),
    t("rib", "Rib", "Rib: a line drawn in a plane through the part, extended to the part, with a thickness. Fills the space between the line and the part, as in the corner between a wall and a floor", () => toolRib(), { body: true, active: then === "rib" }),
    t("sweep", "Sweep", "Sweep: carry the cross-section drawn in one profile along the path drawn in another", () => toolSweep(), { active: guide?.title === "Sweep" || then === "sweep" }),
    t("sheet", "Sheet", "Sheet metal: a sheet bent along lines, flanges on its edges, hems, jogs, corners and the flat pattern", () => sheetMenu(), { active: guide?.title === "Sheet metal" || then === "sheet" || picking === "edgeflange" || picking === "miterflange" || picking === "hem" || flatView }),
    sep(),
    t("fillet", "Fillet", "Round edges: click Fillet, then the edges (F)", () => toolEdgeFeature("fillet"), { body: true, active: picking === "fillet" }),
    t("chamfer", "Chamfer", "Bevel edges: click Chamfer, then the edges", () => toolEdgeFeature("chamfer"), { body: true, active: picking === "chamfer" }),
    t("shell", "Shell", "Hollow the part: click Shell, then the faces to leave open", () => toolShell(), { body: true, active: picking === "shell" }),
    t("hole", "Hole", "Add holes of a standard size: pick a flat face, then click the points (H)", () => toolHole(), { body: true, active: holeModeActive() }),
    t("thread", "Thread", "Thread: click here, then the round face of a shaft or a bore. A cosmetic thread names the thread on the drawing and leaves the solid as it is; a modeled thread cuts the helical groove", () => toolThread(), { body: true, active: m.kind === "holePick" && m.then === "thread" }),
    sep(),
    t("pattern", "Pattern", "Repeat a feature in a line or circle", () => toolPattern(), { body: true }),
    t("mirror", "Mirror", "Mirror the part about a plane", () => toolMirror(), { body: true }),
    t("pushpull", "Push/Pull", "Push/Pull: click here, then a flat face. Drag the arrow to move the face out or in; bevels and rounds around the face move with the face (P)", () => toolPushPull(), { body: true, active: m.kind === "holePick" && m.then === "pushpull" }),
    sep(),
    Object.assign(t("orient", "Orient", "Orient: click here, then a flat face. The face becomes the bottom, on the XY plane, and the part is centered over the origin", () => toolOrient(), { body: true, active: m.kind === "holePick" && m.then === "orient" }), { id: "orientbtn" }),
  );
}

/**
 * Show the tool labels as far as the top bar has room for them. The labels are switched on, the bar is measured,
 * and the labels go again, a few at a time, while the three groups of the bar are wider than the window.
 */
function fitToolbar(): void {
  const bar = $("topbar");
  bar.classList.remove("compact", "snug", "tight", "lean2", "lean3");
  const pills = [...bar.children] as HTMLElement[];
  const style = getComputedStyle(bar);
  const gap = parseFloat(style.columnGap) || 0;
  // The room is the window, not the bar: a bar that has overflowed is itself wider than the window.
  const room = Math.min(bar.clientWidth, document.documentElement.clientWidth);
  const fits = () => pills.reduce((sum, p) => sum + Math.max(p.offsetWidth, p.scrollWidth), 0) + gap * Math.max(0, pills.length - 1) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= room + 0.5;
  // The steps, each tried in turn: labels, labels set closer, labels closer still, the labels of the tools of rank 3
  // gone, those of rank 2 gone too, icons only, icons set closer.
  if (fits()) return;
  bar.classList.add("snug");
  if (fits()) return;
  bar.classList.add("tight");
  if (fits()) return;
  bar.classList.add("lean3");
  if (fits()) return;
  bar.classList.add("lean2");
  if (fits()) return;
  bar.classList.remove("tight", "lean3", "lean2");
  bar.classList.replace("snug", "compact");
  if (fits()) return;
  bar.classList.add("snug");
}
// The bar is fitted again whenever the tools change (part tools, assembly tools) and whenever the window changes size.
new MutationObserver(fitToolbar).observe($("tools"), { childList: true });
new MutationObserver(fitToolbar).observe($("banner"), { childList: true });
new MutationObserver(fitToolbar).observe($("filebtns"), { childList: true });
new ResizeObserver(fitToolbar).observe($("topbar"));
window.addEventListener("resize", fitToolbar);

function renderHistoryButtons(): void {
  if (asm.active) return;
  const el = $("history");
  el.innerHTML = "";
  const m = state.mode;
  const canUndo = m.kind === "sketch" ? m.undo.length > 0 : state.undo.length > 0;
  const canRedo = m.kind === "sketch" ? m.redo.length > 0 : state.redo.length > 0;
  el.append(
    tb("undo", "", "Undo (⌘Z)", undo, { iconOnly: true, disabled: !canUndo }),
    tb("redo", "", "Redo (⇧⌘Z)", redo, { iconOnly: true, disabled: !canRedo }),
  );
}

function renderFileButtons(): void {
  const el = $("filebtns");
  el.innerHTML = "";
  // The desktop app has all of these in its menu bar (File, and View > Units), so the group is not shown there.
  // The page on its own, which the interface tests drive, has no menu bar and keeps the group.
  if (native) {
    el.parentElement!.hidden = true;
    return;
  }
  el.append(
    tb("file", "", "New part, in a new tab", newDocument, { iconOnly: true }),
    Object.assign(tb("assembly", "", asm.open ? "New assembly" : "New assembly: several parts in one scene, starting with the part that is open", () => void newAssembly(), { iconOnly: true }), { id: "newasmbtn" }),
    tb("open", "", "Open… (⌘O)", () => $("fileinput").click(), { iconOnly: true }),
    tb("save", "", "Save (⌘S)", () => void saveDocument(), { iconOnly: true }),
    tb("export", "Export", asm.active ? "Export the assembly: one STEP file, a drawing, or the parts list" : "Export STEP, STL, 3MF, OBJ, GLB, PLY, DXF or a drawing", () => openExportMenu(), {}),
  );
  const seg = segControl<LengthUnit>([["mm", "mm"], ["in", "in"]], getLengthUnit(), (u) => setUnits(u), { class: "unitseg", id: "unitseg", attr: "unit" });
  seg.title = "Units for the lengths shown and typed. The part does not change";
  el.prepend(seg, h("div", { class: "sep" }));
}

/** A constraint with an empty key is reached from the Constrain menu only. */
const CONSTRAINT_KEYS: { tool: SketchTool; icon: string; label: string; key: string }[] = [
  { tool: "coincident", icon: "coincident", label: "Coincident", key: "I" },
  { tool: "horizontal", icon: "horizontal", label: "Horizontal", key: "H" },
  { tool: "vertical", icon: "vertical", label: "Vertical", key: "J" },
  { tool: "parallel", icon: "parallel", label: "Parallel", key: "P" },
  { tool: "perpendicular", icon: "perpendicular", label: "Perpendicular", key: "N" },
  { tool: "tangent", icon: "tangent", label: "Tangent", key: "G" },
  { tool: "equal", icon: "equal", label: "Equal", key: "E" },
  { tool: "symmetric", icon: "symmetric", label: "Symmetric", key: "M" },
  { tool: "midpoint", icon: "midpoint", label: "Midpoint", key: "Z" },
  { tool: "collinear", icon: "collinear", label: "Collinear", key: "" },
  { tool: "concentric", icon: "concentric", label: "Concentric", key: "" },
  { tool: "fix", icon: "fix", label: "Fix", key: "F" },
];

/** One "Constrain" button that opens a small popover of the constraint tools, so the sketch row stays narrow. */
function constrainMenu(): HTMLElement {
  const current = CONSTRAINT_KEYS.find((c) => c.tool === sketcher.tool);
  const button = tb("constrain", "Constrain", "Constraints: coincident, horizontal, vertical, parallel, perpendicular, tangent, equal, symmetric, midpoint, collinear, concentric, fix", () => {
    constrainOpen = !constrainOpen;
    renderBanner();
  }, { active: !!current || constrainOpen });
  const wrap = h("div", { class: "sk-popwrap" }, button);
  if (constrainOpen) {
    const pop = h("div", { class: "sk-pop" });
    for (const c of CONSTRAINT_KEYS) {
      pop.append(tb(c.icon, c.label, c.key ? `${c.label} (${c.key})` : c.label, () => sketcher.setTool(c.tool), { active: sketcher.tool === c.tool, iconOnly: true }));
    }
    wrap.append(pop);
  }
  return wrap;
}

function renderBanner(): void {
  if (asm.active) return;
  const el = $("banner");
  el.innerHTML = "";
  const m = state.mode;
  el.classList.toggle("show", m.kind !== "idle");
  // While a profile is drawn, the drawing tools take the place of the part tools in the top bar (which could
  // not be used then anyway), with their labels. The short prompts of the other steps stay over the view.
  const sketching = m.kind === "sketch";
  document.body.classList.toggle("sketching", sketching);
  if (sketching && el.parentElement !== $("tools").parentElement) $("tools").after(el);
  else if (!sketching && el.parentElement !== $("viewport")) $("gizmo").before(el);
  renderHistoryButtons();
  if (m.kind === "pickPlane") {
    // A tool that was started with no profile says why a plane is asked for.
    const why =
      m.then === "revolve" ? "Revolve starts with a profile: pick a plane or a flat face"
      : m.then === "rib" ? "A rib starts with a line: pick a plane or a flat face that cuts through the part"
      : m.then === "loft" ? "A profile for the loft: pick a plane, a reference plane or a flat face"
      : m.then === "sweep" ? "A profile for the sweep: pick a plane, a reference plane or a flat face"
      : m.then === "sheet" ? "The profile of the sheet: pick a plane or a flat face"
      : m.then ? "Extrude starts with a profile: pick a plane or a flat face" : "Pick a plane or a flat face";
    el.append(h("span", { class: "title" }, why), tb("close", "Cancel", "Cancel (Esc)", cancelMode));
  } else if (m.kind === "sketch") {
    const t = (tool: SketchTool, icon: string, label: string, key: string) =>
      tb(icon, label, `${label} (${key})`, () => sketcher.setTool(tool), { active: sketcher.tool === tool });
    const flat = twodInView();
    el.append(
      h("span", { class: "title" }, flat ? TWOD_NAME : "Profile"),
      t("select", "select", "Select", "V"),
      t("rect", "rect", "Rectangle", "R"),
      t("crect", "crect", "Center rect", "T"),
      t("circle", "circle", "Circle", "C"),
      tb("ellipse", "Ellipse", "Ellipse (Q): click the center, the end of the first axis, then a point that sets the other radius. Built as exact spline pieces", () => sketcher.setTool("ellipse"), { active: sketcher.tool === "ellipse" }),
      t("slot", "slot", "Slot", "O"),
      tb("text", "Text", "Text (W): click to place a line of text, then type the words in the panel", () => sketcher.setTool("text"), { active: sketcher.tool === "text" }),
      tb("poly", "Line", "Line and arc outline (L). Press A while drawing for a tangent arc; click the first point or press Enter to close; Shift+Enter ends the chain open", () => sketcher.setTool("poly"), { active: sketcher.tool === "poly" }),
      tb("spline", "Spline", "Spline (S): click the points the curve passes through; Enter ends it open, a click on the first point closes it. Select the spline to drag its points; Delete removes the picked point", () => sketcher.setTool("spline"), { active: sketcher.tool === "spline" }),
      tb("trim", "Trim", "Trim (K): click the piece of a line or arc to remove, between the nearest crossings. The crossing shapes become one path that shares the new end points", () => sketcher.setTool("trim"), { active: sketcher.tool === "trim" }),
      ...(flat ? [] : [tb("project", "Project", "Project (Y): click an edge of the part that lies in the plane of the profile to bring the edge in as a guide that follows the part. The Dimension and constraint tools also take such an edge directly", () => sketcher.setTool("project"), { active: sketcher.tool === "project" })]),
      tb("extend", "Extend", "Extend (U): click a path segment near the free end to lengthen the segment to the next crossing", () => sketcher.setTool("extend"), { active: sketcher.tool === "extend" }),
      tb("split", "Split", "Split (B): click a line or arc to put a point there. The two parts stay in line", () => sketcher.setTool("split"), { active: sketcher.tool === "split" }),
      tb("file", "Insert DXF", "Insert DXF: choose a DXF file and bring its lines, arcs, circles, polylines, ellipses and splines into the profile at a unit and a scale, with the origin of the file at the origin of the profile. The panel then moves the inserted shapes", () => chooseDxfToInsert()),
      t("dim", "dim", "Dimension", "D"),
      constrainMenu(),
      ...(flat ? [tb("hatch", "Hatch", "Hatch the picked closed shape: lines or crossed lines at a spacing and an angle. The region is the shape less the shapes inside it", () => openHatchMenu())] : []),
      tb("construction", "Construction", "Construction (X): a guide for dimensions and constraints that is not built. With the Select tool, changes the selected shape; with a drawing tool, changes the shapes drawn next. With the Line tool, two clicks make a centerline", () => { sketcher.toggleConstruction(); renderBanner(); renderInspector(); }, { active: sketcher.constructionOn }),
      h("div", { class: "sep" }),
      ...(flat
        ? [tb("extrude", "Make Part", "Make a part in a new tab: the closed shapes of the visible layers, extruded to a thickness. Shapes inside a closed shape become holes", () => openMakePartMenu(), { primary: true })]
        : [
            Object.assign(tb("close", "Cancel", "Leave the profile and discard changes", () => finishSketch(false)), { id: "sketch-cancel" }),
            tb("check", "Finish", "Finish the profile (Enter). An empty profile is not kept", () => finishSketch(true), { primary: true }),
          ]),
    );
  } else if (m.kind === "pickDatum") {
    const ask = m.slot === "plane" ? "Plane: click a plane, a flat face or a reference plane to start from" : m.slot === "from" ? "Click a plane, a flat face or a reference plane" : m.slot === "axis" ? "Axis: click a straight or round edge" : "Click a straight or round edge";
    el.append(h("span", { class: "title" }, ask), tb("close", "Cancel", "Cancel (Esc)", cancelMode));
  } else if (m.kind === "holePick") {
    const ask = m.then === "thread" ? "Thread: click the round face of a shaft or a bore" : m.then === "pushpull" ? "Push/Pull: click the flat face to move" : m.then === "orient" ? "Orient: click the flat face that should be the bottom" : "Pick a flat face for the holes";
    el.append(h("span", { class: "title" }, ask), tb("close", "Cancel", "Cancel (Esc)", () => exitHolePlace(true)));
  } else if (m.kind === "holePlace") {
    const hf = featureById(m.id);
    const n = hf?.type === "hole" ? hf.positions.length : 0;
    el.append(
      h("span", { class: "title" }, `Click the face to place holes, ${n} placed`),
      tb("close", "Cancel", "Cancel (Esc)", () => exitHolePlace(true)),
      tb("check", "Done", "Done (Enter)", () => exitHolePlace(), { primary: true }),
    );
  } else if (m.kind === "pickRefs") {
    const f = featureById(m.id);
    const what = f?.type === "shell" ? "faces to open" : f?.type === "draft" ? "faces to tilt" : f?.type === "thread" ? "the round face of the thread" : f?.type === "extrude" ? (m.slot === "along" ? "the edge to extrude along" : "the face to end on") : "edges";
    const title = m.slot === "flip" ? `Click faces of ${f?.name ?? ""} to run the distance along the other face` : `Click ${what} for ${f?.name ?? ""}`;
    el.append(h("span", { class: "title" }, title), tb("check", "Done", "Done (Enter)", exitPickRefs, { primary: true }));
  }
}

const FEATURE_ICON: Record<Feature["type"], string> = {
  orient: "orient",
  move: "move",
  pushpull: "pushpull",
  import: "file",
  sketch: "sketch",
  extrude: "extrude",
  revolve: "revolve",
  rib: "rib",
  sweep: "sweep",
  helix: "helix",
  sheet: "sheet",
  edgeflange: "edgeflange",
  miterflange: "miterflange",
  sketchbend: "sketchbend",
  corner: "corner",
  hem: "hem",
  jog: "jog",
  sheetcut: "sheetcut",
  loft: "loft",
  fillet: "fillet",
  chamfer: "chamfer",
  shell: "shell",
  draft: "draft",
  hole: "hole",
  pattern: "pattern",
  mirror: "mirror",
  combine: "plus",
  deletebodies: "cut",
  splitbody: "cut",
  plane: "plane",
  axis: "axis",
  thread: "thread",
};

/** Features whose profiles are listed open in the feature list (view state). */
const openLines = new Set<string>();
/** The feature whose name is being typed in its row, and the text so far. */
let renaming: { id: string; draft: string; fresh: boolean } | null = null;
/** The feature last scrolled into view in the list, so that the list follows a pick in the view but not every redraw. */
let revealedFeature: string | null = null;

/** The feature list of an empty part: how a part begins, with a way into each start. */
function startCard(): HTMLElement {
  return h(
    "div",
    { class: "empty startcard" },
    h("p", {}, "No features yet. A part begins with a profile, a flat outline drawn on a plane. Extrude then turns the profile into a solid."),
    h("button", { class: "btn primary", "data-key": "start-profile", title: "Pick a plane, then draw the outline (S)", onclick: () => toolSketch() }, "Draw a Profile"),
    h("button", { class: "btn", "data-key": "start-tour", title: "A short tutorial that makes a small part step by step", onclick: () => startTour("part") }, "Tutorial: Make a Part"),
    h("button", { class: "btn", "data-key": "start-open", title: "Open a Mill, STEP, SolidWorks, DXF or SVG file", onclick: () => $("fileinput").click() }, "Open a File…"),
    ...EXAMPLES.map((e) => h("button", { class: "btn", "data-key": `start-example-${e.file}`, title: e.tip, onclick: () => void openExample(e.file) }, `Example: ${e.name}`)),
    h("p", { class: "note" }, "Press ? for the list of keys."),
  );
}

function renderTree(): void {
  if (asm.active) return;
  if (twodInView()) return renderLayers();
  $("treefind").hidden = true;
  const el = $("tree");
  el.innerHTML = "";
  el.classList.remove("nested", "layers");
  if (features().length === 0) {
    el.append(state.mode.kind === "idle" && !tour ? startCard() : h("div", { class: "empty" }, "No features yet."));
    return;
  }
  const list = features();
  const errors = state.result?.errors ?? {};
  // A profile that a feature is built from is listed inside that feature, folded.
  const blocks = featureBlocks(list);
  const nested = blocks.some((b) => b.kids.length > 0);
  el.classList.toggle("nested", nested);
  const m = state.mode;
  const working = m.kind === "sketch" || m.kind === "pickRefs" ? m.id : null;
  const row = (f: Feature, b: number, opener: { open: boolean; toggle: () => void } | null, kid: boolean): HTMLElement => {
    const icon = f.type === "extrude" && f.op === "cut" ? "cut" : FEATURE_ICON[f.type];
    const err = errors[f.id];
    const typing = renaming?.id === f.id;
    const name = typing ? renameInput(f) : h("span", { class: "name" }, f.name);
    const r = h(
      "div",
      {
        class: `row${kid ? " child" : ""}${opener?.open ? " open" : ""}${f.id === state.selFeature ? " selected" : ""}${f.suppressed ? " suppressed" : ""}${err ? " error" : ""}`,
        // A feature built from a profile lists the profile inside it, folded: the tip says how to reach the profile.
        title: err ?? (opener ? "Double-click to edit the profile of this feature" : ""),
        "data-id": f.id,
        "data-block": String(b),
        onclick: () => {
          if (state.mode.kind === "idle" && !typing) selectFeature(f.id === state.selFeature ? null : f.id);
        },
        ondblclick: () => {
          if (typing) return;
          if (f.type === "sketch") void editSketch(f.id);
          else if (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix") void editSketch(f.sketch);
        },
        oncontextmenu: (ev: MouseEvent) => {
          ev.preventDefault();
          if (state.mode.kind === "idle") openFeatureMenu(f, ev.clientX, ev.clientY);
        },
      },
      // The arrow that opens the profiles of a feature; the other rows keep the room, so that the icons line up.
      nested
        ? h("span", {
            class: `chev${opener ? "" : " none"}`,
            title: opener ? (opener.open ? "Hide the profile" : "Show the profile, the sketch this feature is built from") : "",
            html: opener ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>' : "",
            onclick: opener
              ? (ev: Event) => {
                  ev.stopPropagation();
                  opener.toggle();
                }
              : undefined,
          })
        : null,
      h("span", { html: ICONS[icon].replace("<svg", '<svg class="ficon"') }),
      name,
      err ? h("span", { class: "badge", html: "!" }) : null,
      h("button", {
        class: "rowbtn eye",
        title: f.suppressed ? "Unsuppress" : "Suppress",
        html: ICONS[f.suppressed ? "eyeoff" : "eye"],
        onclick: (ev: Event) => {
          ev.stopPropagation();
          setSuppressed(f, !f.suppressed);
        },
      }),
      h("button", {
        class: "rowbtn",
        title: "Delete",
        html: ICONS.trash,
        onclick: (ev: Event) => {
          ev.stopPropagation();
          deleteFeature(f.id);
        },
      }),
    );
    return r;
  };
  blocks.forEach((blk, b) => {
    const f = list[blk.lead];
    const kids = blk.kids.map((i) => list[i]);
    // A line opens by its arrow, and stays open while one of its profiles is selected, being edited, renamed or in error.
    const open = kids.length > 0 && (openLines.has(f.id) || kids.some((k) => k.id === state.selFeature || k.id === working || k.id === renaming?.id || errors[k.id]));
    const toggle = () => {
      if (open) {
        openLines.delete(f.id);
        if (kids.some((k) => k.id === state.selFeature)) return selectFeature(null);
      } else openLines.add(f.id);
      renderTree();
    };
    el.append(row(f, b, kids.length ? { open, toggle } : null, false));
    if (open) for (const k of kids) el.append(row(k, b, null, true));
  });
  decorateTree(el, blocks);
  const input = el.querySelector<HTMLInputElement>("input.rename");
  if (input && renaming) {
    input.focus();
    if (renaming.fresh) input.select();
    renaming.fresh = false;
  }
  // The list follows a feature picked in the view (or anywhere else) once, and then leaves the scrolling to the user.
  if (state.selFeature !== revealedFeature) {
    revealedFeature = state.selFeature;
    const sel = state.selFeature ? el.querySelector<HTMLElement>(`.row[data-id="${CSS.escape(state.selFeature)}"]`) : null;
    if (sel) revealRow(el, sel);
  }
}

/** Suppress or unsuppress a feature as one undo step. */
function setSuppressed(f: Feature, on: boolean): void {
  edit(() => {
    f.suppressed = on || undefined;
  });
  renderInspector();
}

/** The text field that takes the place of the name in a row while the feature is renamed. */
function renameInput(f: Feature): HTMLInputElement {
  const input = h("input", { class: "rename", value: renaming!.draft, spellcheck: false, "aria-label": "Name of the feature" }) as HTMLInputElement;
  let done = false;
  const finish = (keep: boolean) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    renaming = null;
    if (keep && v && v !== f.name) edit(() => (f.name = v));
    else renderTree();
    renderInspector();
  };
  input.addEventListener("input", () => renaming && (renaming.draft = input.value));
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") finish(true);
    else if (ev.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  for (const type of ["pointerdown", "click", "dblclick"]) input.addEventListener(type, (ev) => ev.stopPropagation());
  return input;
}

/** Type a new name for a feature in its row. */
function renameFeature(id: string): void {
  const f = featureById(id);
  if (!f) return;
  renaming = { id, draft: f.name, fresh: true };
  renderTree();
}

/** The menu of a row of the feature list, at the pointer. */
function openFeatureMenu(f: Feature, x: number, y: number): void {
  const list = features();
  const blocks = featureBlocks(list);
  const i = list.indexOf(f);
  const blk = blocks.find((b) => b.lead === i || b.kids.includes(i));
  const menu = $("menu");
  menu.innerHTML = "";
  const entry = (label: string, run: () => void, key = "") => h("button", { "data-key": key, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  const sketchOf = f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix" ? f.sketch : null;
  const at = rollbackUpTo();
  menu.append(
    f.type === "sketch" ? entry("Edit Profile", () => void editSketch(f.id), "edit-profile") : entry("Edit", () => selectFeature(f.id), "edit"),
    sketchOf ? entry("Edit Profile", () => void editSketch(sketchOf), "edit-profile") : "",
    entry("Rename", () => renameFeature(f.id), "rename"),
    h("hr"),
    // The bar goes above the line of the feature: the feature and the ones after it are not built.
    blk && blk.start !== at ? entry("Roll Back", () => setRollback(blk.start), "rollback") : "",
    at !== undefined ? entry("Show All", () => setRollback(null), "rollforward") : "",
    entry(f.suppressed ? "Unsuppress" : "Suppress", () => setSuppressed(f, !f.suppressed), "suppress"),
    h("hr"),
    entry("Delete", () => deleteFeature(f.id), "delete"),
  );
  menu.hidden = false;
  // The menu opens at the pointer and stays inside the window.
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
}

function renderPartInfo(): void {
  if (asm.active) return;
  if (twodInView()) {
    $("partinfo").innerHTML = "";
    $("bodies").hidden = true;
    return;
  }
  renderBodies();
  const el = $("partinfo");
  const r = state.result;
  if (!r || !r.bbox) {
    el.innerHTML = "";
    return;
  }
  const d = sub(r.bbox.max, r.bbox.min);
  const nErr = Object.keys(r.errors).length;
  el.innerHTML =
    `<div><b>${fmtLen(d[0], 2)} × ${fmtLen(d[1], 2)} × ${fmtLen(d[2], 2)}</b> ${getLengthUnit()}</div>` +
    (r.surface ? `<div title="The file holds surfaces that enclose no volume, so the part has no volume and no mass">Surface body</div>` : `<div>Volume <b>${fmtVolume(r.volume)}</b></div>`) +
    `<div>Surface <b>${fmtArea(r.area)}</b></div>` +
    (nErr ? `<div class="warn">${nErr} feature${nErr > 1 ? "s" : ""} with errors</div>` : "") +
    (!r.valid ? `<div class="warn">Solid failed the validity check</div>` : "");
  el.append(materialRow(r.volume));
  const mp = massPropsRow(r);
  if (mp) el.append(mp);
  el.append(partPropsRow());
}

/** Whether the parts-list disclosure of the part panel is open, kept over the redraws of the panel. */
let partPropsOpen = false;

/**
 * The part number, the description and the vendor that the parts list of an assembly shows, in a disclosure under the
 * material. The part number is the drawing number of the title block as well.
 */
function partPropsRow(): HTMLElement {
  const doc = state.doc;
  const d = h("details", { class: "partprops", "data-key": "partprops", title: "What the parts list of an assembly shows of this part. The part number is the drawing number of the title block as well" }) as HTMLDetailsElement;
  d.open = partPropsOpen;
  d.addEventListener("toggle", () => (partPropsOpen = d.open));
  const field = (key: string, label: string, get: () => string, set: (v: string | undefined) => void, placeholder: string) => {
    const input = h("input", { "data-key": key, value: get(), placeholder, spellcheck: false, "aria-label": label }) as HTMLInputElement;
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") input.blur();
      else if (e.key === "Escape") {
        input.value = get();
        input.blur();
      }
    });
    input.addEventListener("change", () => {
      const v = input.value.trim();
      if (v !== get()) edit(() => set(v || undefined));
    });
    return h("label", {}, h("span", {}, label), input);
  };
  const number = doc.drawing?.number?.trim() || "";
  d.append(
    h("summary", {}, number ? `Part number ${number}` : "Part number and vendor"),
    field("part-number", "Part number", () => state.doc.drawing?.number?.trim() || "", (v) => {
      if (v) state.doc.drawing = { ...state.doc.drawing, number: v };
      else if (state.doc.drawing) delete state.doc.drawing.number;
    }, catalogNumber(doc.name) ?? "None"),
    field("part-description", "Description", () => state.doc.description ?? "", (v) => (state.doc.description = v), doc.name || "The name of the part"),
    field("part-vendor", "Vendor", () => state.doc.vendor ?? "", (v) => (state.doc.vendor = v), "None: made for the assembly"),
  );
  return d;
}

/** Center of mass, inertia tensor about it and principal moments, in a disclosure under the material row (needs a material for the density). */
function massPropsRow(r: NonNullable<typeof state.result>): HTMLElement | null {
  const mat = state.doc.material;
  if (!mat || !r.inertia || !r.centerOfMass || r.surface) return null;
  const { values, unit } = scaledTensor(r.inertia, mat.density, getLengthUnit());
  const p = principal(values);
  const f = (x: number) => x.toPrecision(4);
  const [xx, yy, zz, xy, xz, yz] = values;
  const m3 = (v: V3) => v.map((x) => fmtLen(x, 2)).join(", ");
  const d = h("details", { class: "massprops", "data-key": "massprops", title: `Inertia about the center of mass for the density of the material, in ${unit}. The values come from the mesh shown, to approximately 0.05 percent on round faces` });
  d.innerHTML =
    `<summary>Inertia</summary>` +
    `<div>Center of mass <b>${m3(r.centerOfMass)}</b> ${getLengthUnit()}</div>` +
    inertiaTables(values, unit);
  const copy = h("button", { class: "btn", title: "Copy the center of mass, the tensor and the principal moments to the clipboard" }, "Copy");
  copy.addEventListener("click", () => {
    const text = [`Center of mass (${getLengthUnit()}): ${m3(r.centerOfMass!)}`, `Inertia tensor about the center of mass (${unit}): Ixx ${f(xx)}, Iyy ${f(yy)}, Izz ${f(zz)}, Ixy ${f(xy)}, Ixz ${f(xz)}, Iyz ${f(yz)}`, ...p.moments.map((m, i) => `Principal moment ${i + 1} (${unit}): ${f(m)}, axis ${p.axes[i].map((x) => x.toFixed(4)).join(", ")}`)].join("\n");
    void navigator.clipboard?.writeText(text);
    toast("Copied the mass properties");
  });
  d.append(copy);
  return d;
}

const fmtMass = (g: number) => (g >= 1000 ? `${fmtNum(g / 1000, 3)} kg` : `${fmtNum(g, g < 10 ? 2 : 1)} g`);

function materialRow(volumeMm3: number): HTMLElement {
  const mat = state.doc.material;
  const select = h("select", { class: "matsel", title: "Material (sets the density used for the mass)" });
  select.append(h("option", { value: "" }, "No material"), ...materialGroups((n) => mat?.name === n));
  const known = ALL_MATERIALS.find((m) => m.name === mat?.name);
  select.append(h("option", { value: "custom", selected: !!mat && !known }, mat && !known ? mat.name : "Custom density…"));
  select.addEventListener("change", () => {
    const v = select.value;
    if (v === "") edit(() => (state.doc.material = undefined));
    else if (v === "custom") {
      // A material of its own: the density is typed in the field that then shows under the menu.
      edit(() => (state.doc.material = { name: "Custom", density: mat?.density ?? 2.7 }));
      renderPartInfo();
      (document.querySelector('[data-key="density"]') as HTMLInputElement | null)?.select();
      return;
    } else {
      const rho = ALL_MATERIALS.find((m) => m.name === v)!.density;
      edit(() => (state.doc.material = { name: v, density: rho }));
    }
    renderPartInfo();
  });
  // Properties of the chosen material, one per line: symbol = value unit.
  const prop = (sym: string, value: string, unit: string, title: string) =>
    h("div", { class: "matprop", title }, h("i", {}, sym), h("span", { class: "eq" }, "="), h("b", {}, value), h("span", { class: "u" }, unit));
  const mass = mat ? h("div", { class: "matmass" }, "Mass ", h("b", {}, fmtMass((volumeMm3 / 1000) * mat.density))) : null;
  const props = mat ? h("div", { class: "matprops", title: known ? `Source: ${known.source}` : "" }) : null;
  if (mat && props && !known) {
    // A material that is not in the library: its density is typed here.
    const rho = h("input", { class: "matrho", "data-key": "density", value: fmtNum(mat.density, 3), title: "Density of this material, g/cm³" }) as HTMLInputElement;
    rho.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") rho.blur();
    });
    rho.addEventListener("change", () => {
      const v = evalNumber(rho.value);
      rho.classList.toggle("bad", !(v !== null && v > 0));
      if (v !== null && v > 0) {
        edit(() => (state.doc.material = { ...mat, density: v }));
        renderPartInfo();
      }
    });
    props.append(h("label", { class: "matprop", title: "Density" }, h("i", {}, "ρ"), h("span", { class: "eq" }, "="), rho, h("span", { class: "u" }, "g/cm³")));
  } else if (mat && props) {
    props.append(prop("ρ", fmtNum(mat.density, 3), "g/cm³", "Density"));
    if (known?.modulus) props.append(prop("E", fmtNum(known.modulus, 3), "GPa", known.modulusNote ? `Young's modulus ${known.modulusNote}` : "Young's modulus"));
    if (known?.cte !== undefined) props.append(prop("α", fmtNum(known.cte, 2), "× 10⁻⁶ K⁻¹", "Linear thermal expansion near room temperature"));
    if (known?.conductivity !== undefined) props.append(prop("k", fmtNum(known.conductivity, known.conductivity < 10 ? 2 : known.conductivity < 100 ? 1 : 0), "W m⁻¹ K⁻¹", "Thermal conductivity near room temperature"));
    // Magnetism in words, with the condition that changes the answer (cold work, temperature).
    if (known) props.append(h("div", { class: "matprop matmag", "data-key": "magnetic", title: "Pull of a hand magnet at room temperature" }, h("b", {}, MAGNETISM_LABEL[known.magnetic]), ...(known.magneticNote ? [" ", h("span", { class: "u" }, known.magneticNote)] : [])));
  }
  // The finish changes only how the part is drawn in the Render view.
  const finish = h("select", { class: "matsel", "data-key": "finish", title: "Surface finish, shown in the Render view (the mass and the shape are unchanged)" }) as HTMLSelectElement;
  for (const f of FINISHES) finish.append(h("option", { value: f.id, selected: (state.doc.finish ?? "machined") === f.id, title: f.note }, `${f.label} finish`));
  finish.addEventListener("change", () => {
    const v = finish.value as (typeof FINISHES)[number]["id"];
    edit(() => (state.doc.finish = v === "machined" ? undefined : v));
    if (!viewer.quickRender) toggleQuickRender(true); // a finish shows only in the Render view
  });
  return h("div", { class: "matrow" }, magnetNote(), select, finish, mass, props);
}


function renderStatus(): void {
  if (asm.active) return asm.renderStatus();
  const m = state.mode;
  const hints: Record<Mode["kind"], string> = {
    idle: "",
    pickPlane: "Click a plane or a flat face of the part",
    sketch: sketcher.wantsLine ? "Click a straight line to mirror the shape in · Esc to cancel" : "Click to draw · A while drawing a line for a tangent arc · Alt-drag to orbit · Shift-drag to pan · hold ⌘ to turn snapping off · Enter to finish",
    pickRefs: "Click to add or remove · Enter when done",
    holePick: "Click a flat face of the part",
    holePlace: "Click the face to add holes · hold ⌘ to turn snapping off · Enter when done · Esc to cancel",
    pickDatum: m.kind === "pickDatum" && (m.slot === "plane" || m.slot === "from") ? "Click a plane, a flat face or a reference plane · Esc to cancel" : "Click a straight or round edge · Esc to cancel",
  };
  // Each hint is its own spaced segment.
  if (measure.active && m.kind !== "idle") {
    measure.stop();
    viewer.setSelection(state.sel);
  }
  if (measure.active) hints.idle = measure.hint();
  if (analyze.active && m.kind !== "idle") toggleAnalyze(false);
  if (analyze.active) hints.idle = "Click faces for the role chosen in the panel · Esc to leave";
  setHint(hints[m.kind]);
  $("selinfo").textContent = selectionInfo();
  const r = state.result;
  // The desktop app runs the native kernel; the status line says so, since the two kernels differ in speed and in the size of file they take.
  $("stats").textContent = r ? `${kernel.native ? "native kernel, " : ""}rebuild ${Math.round(r.ms)} ms` : "";
}

function selectionInfo(): string {
  const faces = selectedFaces();
  const edges = selectedEdges();
  const n = faces.length + edges.length;
  if (n === 0 || state.mode.kind !== "idle") return "";
  if (n === 1 && faces.length) {
    const f = faces[0];
    const kind = f.planar ? "Flat face" : f.type === "CYLINDRE" ? "Cylindrical face" : "Face";
    return `${kind}, ${fmtArea(f.area)}`;
  }
  if (n === 1) {
    const e = edges[0];
    if (e.type === "CIRCLE" && dist(e.a, e.b) < 1e-7) return `Circle, ⌀ ${fmtLenUnit(e.len / Math.PI, 3)}`;
    return `${e.type === "LINE" ? "Edge" : "Curved edge"}, ${fmtLenUnit(e.len, 3)}`;
  }
  if (n === 2) {
    if (faces.length === 2 && faces[0].planar && faces[1].planar && Math.abs(dot(faces[0].n, faces[1].n)) > 0.9999) {
      return `Distance between faces ${fmtLenUnit(Math.abs(dot(sub(faces[1].c, faces[0].c), faces[0].n)), 3)}`;
    }
    const pts: V3[] = [...faces.map((f) => f.c), ...edges.map((e) => (e.type === "CIRCLE" && dist(e.a, e.b) < 1e-7 ? circleCenter(e) : e.m))];
    const d = sub(pts[1], pts[0]);
    return `Center distance ${fmtLenUnit(dist(pts[0], pts[1]), 3)} (Δ ${fmtLen(Math.abs(d[0]), 2)}, ${fmtLen(Math.abs(d[1]), 2)}, ${fmtLen(Math.abs(d[2]), 2)})`;
  }
  const total = edges.reduce((s, e) => s + e.len, 0);
  return `${n} selected` + (edges.length === n ? `, total length ${fmtLenUnit(total, 2)}` : "");
}

function circleCenter(e: EdgeMeta): V3 {
  // For a full circle the midpoint (parameter 0.5) is opposite the start point.
  return scale(add(e.a, e.m), 0.5);
}

// ----- inspector -----

const fieldRefs = new Map<string, { input: HTMLInputElement; get: () => number; sync?: () => void }>();

function focusField(keys: string[]): void {
  for (const k of keys) {
    const r = fieldRefs.get(k);
    if (r) {
      r.input.focus();
      r.input.select();
      return;
    }
  }
}

/** Refresh the values shown in the inspector without rebuilding it (keeps focus while dragging). */
function syncInspector(): void {
  fieldRefs.forEach((r) => {
    if (r.sync) r.sync();
    else if (document.activeElement !== r.input) r.input.value = fmtNum(r.get(), 4);
  });
  panelRefresh?.();
}

/** Where a number field keeps the expression behind its value. */
interface ExprSlot {
  get: () => string | undefined;
  write: (v: number, expr: string | undefined, phase: "live" | "commit") => void;
}

/** Values of the document's parameters, for expressions typed into number fields. */
const paramVars = (): Record<string, number> => (state.doc.params?.length ? evalParams(state.doc.params).values : {});

function dropExpr(obj: { exprs?: Record<string, string> }, key: string): void {
  if (!obj.exprs) return;
  delete obj.exprs[key];
  if (!Object.keys(obj.exprs).length) delete obj.exprs;
}

// ---------- parameters panel ----------

/** The Parameters panel is a panel of its own, opened from View > Parameters; the choice is kept between sessions. */
let paramsShown = localStorage.getItem("mill-params") === "1";
let paramPaint: (() => void)[] = [];
let paramCount = -1;

function toggleParams(on = !paramsShown): void {
  paramsShown = on;
  localStorage.setItem("mill-params", on ? "1" : "0");
  paramCount = -1;
  renderParams();
}

function renderParams(): void {
  const el = $("params");
  el.hidden = !paramsShown || (asm.active && !asm.editing) || twodInView();
  if (el.hidden || asm.active && !asm.editing) return;
  const list = state.doc.params ?? [];
  const idle = state.mode.kind === "idle";
  el.classList.toggle("off", !idle);
  // While a field of the panel has the focus, only the derived text is refreshed, so typing is not interrupted.
  if (el.contains(document.activeElement) && paramCount === list.length && paramPaint.length) {
    paramPaint.forEach((p) => p());
    return;
  }
  paramCount = list.length;
  paramPaint = [];
  el.innerHTML = "";
  const add = h("button", { class: "pm-add", title: "Add a parameter", html: ICONS.plus });
  add.addEventListener("click", (ev) => {
    ev.stopPropagation();
    let n = 1;
    while (list.some((p) => p.name.toLowerCase() === `p${n}`)) n++;
    edit(() => (state.doc.params = [...list, { name: `p${n}`, expr: "10" }]));
    setTimeout(() => {
      const inp = [...$("params").querySelectorAll<HTMLInputElement>(".pm-name")].pop();
      inp?.focus();
      inp?.select();
    }, 20);
  });
  const head = h("div", { class: "pm-head", title: "A parameter is a named number, such as t = 6. A number field of a feature can hold the name in place of a number (t, or 2 * t + 1). Change the value here and the features that use the name follow" },
    h("span", { class: "pm-title" }, "Parameters"),
    h("span", { class: "pm-count" }, list.length ? String(list.length) : ""),
    add,
    h("button", { class: "pm-close", "data-key": "params-close", title: "Close (View > Parameters opens the panel again)", "aria-label": "Close", onclick: () => toggleParams(false) }, "✕"),
  );
  el.append(head);
  if (!list.length) {
    el.append(h("div", { class: "pm-note" }, "A parameter is a named number, such as t = 6. Type the name in a number field of a feature, in place of a number. A change of the value here then changes each feature that uses the name. Click + to add one."));
    el.append(...configSection());
    return;
  }
  const body = h("div", { class: "pm-body" });
  list.forEach((p, i) => {
    const uses = paramUses(state.doc, p.name);
    const where = uses ? `used in ${uses} place${uses === 1 ? "" : "s"} of this part` : "not used yet: type the name in a number field of a feature";
    const name = h("input", { class: "pm-name", type: "text", value: p.name, spellcheck: false, "data-key": `pn${i}`, title: `Name (${where})` });
    const expr = h("input", { class: "pm-expr", type: "text", value: p.expr, spellcheck: false, "data-key": `pe${i}`, title: `Value or expression: a change here changes the features that use ${p.name} (${where})` });
    const val = h("span", { class: "pm-val" });
    const err = h("div", { class: "pm-err" });
    const paint = () => {
      const r = evalParams(state.doc.params ?? []);
      const q = state.doc.params?.[i];
      if (!q) return;
      const v = r.values[q.name.toLowerCase()];
      const plain = evalNumber(q.expr) !== null && exprNames(q.expr).length === 0 && /^[\s\d.+-]*$/.test(q.expr);
      val.textContent = r.errors[i] || v === undefined || plain ? "" : `= ${fmtNum(v, 4)}${getLengthUnit() === "in" ? " mm" : ""}`;
      err.textContent = r.errors[i] ?? "";
      err.style.display = r.errors[i] ? "" : "none";
    };
    paint();
    paramPaint.push(paint);
    const stop = (ev: KeyboardEvent, inp: HTMLInputElement, reset: () => string) => {
      ev.stopPropagation();
      if (ev.key === "Enter") inp.blur();
      else if (ev.key === "Escape") {
        inp.value = reset();
        inp.blur();
      }
    };
    name.addEventListener("keydown", (ev) => stop(ev, name, () => p.name));
    expr.addEventListener("keydown", (ev) => stop(ev, expr, () => p.expr));
    name.addEventListener("focus", () => name.select());
    expr.addEventListener("focus", () => expr.select());
    name.addEventListener("blur", () => {
      const next = name.value.trim();
      if (next === p.name) return;
      const prob = nameProblem(next, list.filter((_, k) => k !== i).map((q) => q.name));
      if (prob) {
        toast(prob);
        name.value = p.name;
        return;
      }
      edit(() => {
        renameParam(state.doc, p.name, next);
        p.name = next;
      });
      renderInspector();
    });
    expr.addEventListener("blur", () => {
      const next = expr.value.trim();
      if (next === p.expr) return;
      if (!next) {
        expr.value = p.expr;
        return;
      }
      edit(() => (p.expr = next));
      renderInspector();
    });
    const del = h("button", { class: "pm-del", title: "Delete this parameter", html: ICONS.close });
    del.addEventListener("click", () => {
      const uses = paramUses(state.doc, p.name);
      if (uses) {
        toast(`${p.name} is used in ${uses} place${uses === 1 ? "" : "s"}. Remove those uses first`);
        return;
      }
      edit(() => (state.doc.params = list.filter((_, k) => k !== i)));
      if (!state.doc.params?.length) delete state.doc.params;
      paramCount = -1;
      renderParams();
    });
    body.append(h("div", { class: "pm-row" }, name, h("span", { class: "pm-eq" }, "="), expr, val, del), err);
  });
  el.append(body);
  el.append(...configSection());
}

/**
 * The configurations of the part, under the parameters: a click on a name puts the configuration in use, the name
 * can be typed over, and + adds a copy of the values in use.
 */
function configSection(): HTMLElement[] {
  const doc = state.doc;
  const list = doc.configs ?? [];
  const add = h("button", { class: "pm-cfgadd", "data-key": "config-add", title: "Add a configuration: a copy of the parameter values and suppressed features in use", html: ICONS.plus });
  add.addEventListener("click", (ev) => {
    ev.stopPropagation();
    edit(() => addConfig(state.doc));
    paramCount = -1;
    renderParams();
  });
  const head = h("div", { class: "pm-head pm-sub", title: "A configuration keeps a set of parameter values and suppressed features under a name, such as Short and Long. Changes go to the configuration in use" },
    h("span", { class: "pm-title" }, "Configurations"),
    h("span", { class: "pm-count" }, list.length ? String(list.length) : ""),
    add,
  );
  if (!list.length) return [head];
  const body = h("div", { class: "pm-body" });
  list.forEach((c, i) => {
    const on = c.id === doc.config;
    const pick = h("button", { class: `pm-pick${on ? " on" : ""}`, "data-key": `cfg${i}`, title: on ? "In use" : `Use ${c.name}` });
    pick.addEventListener("click", () => {
      if (on) return;
      edit(() => useConfig(state.doc, c.id));
      paramCount = -1;
      renderAll();
    });
    const name = h("input", { class: "pm-cfgname", type: "text", value: c.name, spellcheck: false, "data-key": `cfgname${i}` });
    name.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") name.blur();
      else if (ev.key === "Escape") {
        name.value = c.name;
        name.blur();
      }
    });
    name.addEventListener("blur", () => {
      const next = name.value.trim();
      if (!next || next === c.name) return void (name.value = c.name);
      if (list.some((q) => q !== c && q.name.toLowerCase() === next.toLowerCase())) {
        toast(`There is already a configuration named ${next}`);
        name.value = c.name;
        return;
      }
      edit(() => (c.name = next));
    });
    const del = h("button", { class: "pm-del", title: "Delete this configuration", html: ICONS.close });
    del.addEventListener("click", () => {
      edit(() => removeConfig(state.doc, c.id));
      paramCount = -1;
      renderAll();
    });
    body.append(h("div", { class: "pm-row" }, pick, name, del));
  });
  return [head, body];
}

/** Under the name of the part: the configuration in use, as a list to switch from. Shown only for a part with configurations. */
function renderConfigRow(): void {
  const el = $("configrow");
  const list = state.doc.configs ?? [];
  el.hidden = !list.length || (asm.active && !asm.editing) || twodInView();
  if (el.hidden) return;
  if (el.contains(document.activeElement)) return;
  const select = h("select", { "data-key": "config", title: "The configuration in use. View > Parameters adds, renames and deletes configurations" }) as HTMLSelectElement;
  for (const c of list) select.append(h("option", { value: c.id, selected: c.id === state.doc.config }, c.name));
  select.addEventListener("change", () => {
    edit(() => useConfig(state.doc, select.value));
    paramCount = -1;
    renderAll();
    select.blur();
  });
  el.replaceChildren(select);
}

// ---------- shortcut sheet ----------

/** The keys that work in the workspace on screen: the part tools, a profile being drawn, or an assembly. */
function shortcutList(): { title: string; rows: [string, string][]; note?: string }[] {
  const view: [string, string][] = [["Space", "Fit the view"], ["Double-click off the part", "Fit the view"], ["0 1 2 3", "Isometric, front, top, right view"], ["Drag", "Orbit"], ["Shift + drag", "Pan"], ["Scroll", "Zoom"]];
  const file: [string, string][] = [["⌘Z  ⇧⌘Z", "Undo, redo"], ["⌘S  ⇧⌘S", "Save, save as"], ["⌘O", "Open"], ["?", "This sheet"]];
  // The keys of the tools come from the table of the command palette (palette.ts); the rows of the mouse are added here.
  const keyed = keyRows();
  const rowsOf = (g: string) => keyed.find((k) => k.group === g)?.rows ?? [];
  const inspect: [string, string][] = rowsOf("Inspect");
  const palette: [string, string] = ["⌘K", "Find any command, view or setting by name"];
  const settingsRow: [string, string] = ["⌘,", "Settings"];
  if (asm.active) {
    return [
      { title: "Assembly", rows: [["Click", "Select a placed part"], ["Double-click  Enter", "Edit the part"], ...rowsOf("Assembly"), ["Delete", "Delete the selected part or mate"], ["Esc", "Drop the selection, or leave the tool"]] },
      { title: "Inspect", rows: inspect },
      { title: "View", rows: view },
      { title: "File", rows: [palette, settingsRow, ...file] },
    ];
  }
  if (state.mode.kind === "sketch") {
    return [
      { title: "Drawing a profile", rows: [["V", "Select"], ["L", "Line (A switches the next piece to an arc)"], ["S", "Spline through points"], ["R  T", "Rectangle from a corner, from the center"], ["C", "Circle"], ["Q", "Ellipse"], ["O", "Slot"], ["W", "Text"], ["D", "Dimension"], ["K  U  B", "Trim, extend, split"], ["Y", "Project an edge of the part"], ["X", "Make the selected line a construction line, or a solid line again"], ["Enter", "Close the outline; then finish the profile"], ["Shift + Enter", "End a chain of lines open (a path)"], ["Delete", "Delete the selected shape"], ["Esc", "Stop the tool; then finish the profile"]] },
      { title: "Constraints", rows: CONSTRAINT_KEYS.map((c) => [c.key || "Menu", c.label] as [string, string]) },
      { title: "View", rows: view },
    ];
  }
  return [
    { title: "Part", rows: [...rowsOf("Part"), ["Click a face", "Edit the feature that made the face"], ["Double-click a face", "Draw a profile on the face"], ["Shift + click", "Add to the selection"], ["Delete", "Delete the feature selected in the list"], ["Esc", "Drop the selection"]], note: "The other tools start from the toolbar, or from ⌘K by name. While a profile is drawn, ? lists the keys for drawing." },
    { title: "Inspect", rows: inspect },
    { title: "View", rows: view },
    { title: "File", rows: [palette, settingsRow, ...file] },
  ];
}

/**
 * The keys of the tools that look at the model, the same in a part and an assembly: M Measure, X Section, N Analyze,
 * Shift+R Render. Returns true if the key was one of them.
 */
/** The keys of the Inspect tools, the same in a part and an assembly (keymap.ts). */
function inspectKey(ev: KeyboardEvent): boolean {
  const b = bindingOf(ev);
  const run: Record<string, () => void> = { Section: () => toggleSection(), Analyze: () => toggleAnalyze(), Render: () => toggleQuickRender() };
  const f = b && run[(asm.active ? b.asm : b.part) ?? ""];
  if (!f) return false;
  ev.preventDefault();
  f();
  return true;
}

/** A key bound only in the other mode (a part or an assembly) says what it does there. */
function keyElsewhere(ev: KeyboardEvent): boolean {
  const b = bindingOf(ev);
  const line = b && elsewhere(b, asm.active);
  if (!line) return false;
  toast(line);
  return true;
}

function toggleHelp(on?: boolean): void {
  const old = document.getElementById("help");
  const show = on ?? !old;
  old?.remove();
  if (!show) return;
  const panel = h("div", { id: "help", class: "glass" });
  panel.append(h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => toggleHelp(false) }, "✕"));
  for (const group of shortcutList()) {
    const col = h("div", { class: "helpcol" }, h("h4", {}, group.title));
    for (const [keys, what] of group.rows) col.append(h("div", { class: "helprow" }, h("kbd", {}, keys), h("span", {}, what)));
    if (group.note) col.append(h("div", { class: "helpnote", "data-key": "help-note" }, group.note));
    panel.append(col);
  }
  // The last column ends with the ways into the tutorials and the examples (in the desktop app, also Window > Quick
  // Tutorial, Window > Make a Part and File > Open Example).
  panel.lastElementChild!.append(
    h("button", { class: "btn help-tour", "data-key": "help-tour", onclick: () => startTour() }, "Quick Tutorial"),
    h("button", { class: "btn help-tour", "data-key": "help-parttour", onclick: () => startTour("part") }, "Make a Part"),
    ...EXAMPLES.map((e) => h("button", { class: "btn help-tour", "data-key": `help-example-${e.file}`, title: e.tip, onclick: () => (toggleHelp(false), void openExample(e.file)) }, `Example: ${e.name}`)),
  );
  $("viewport").append(panel);
}

// ---------- measure tool ----------

const partMeasure = partSource(viewer, kernel, () => state.result?.edges ?? []);
const measure = new MeasureTool({
  viewer,
  host: $("viewport"),
  source: () => (asm.active ? asm.measureSource : partMeasure),
  onChange: () => {
    document.getElementById("measurebtn")?.classList.toggle("on", measure.active);
    renderStatus();
  },
});

function toggleMeasure(on = !measure.active): void {
  if (on && (asm.active ? !asm.asm?.instances.length : state.mode.kind !== "idle" || !state.result?.mesh)) return;
  if (on && analyze.active) analyze.stop();
  if (on) measure.start();
  else measure.stop();
  // In an assembly, no part stays selected (and the handle goes) while the tool measures.
  if (on && asm.active) asm.clearForMeasure();
  else if (asm.active) asm.render();
  else viewer.setSelection(state.sel);
}

// ---------- analysis by finite elements ----------

const analyze = new AnalyzeTool({
  viewer,
  host: $("viewport"),
  kernel,
  saveMovie,
  baseName: safeName,
  material: () => state.doc.material ?? null,
  solid: () => (state.result ? { volume: state.result.volume, area: state.result.area, bbox: state.result.bbox } : null),
  onChange: () => {
    document.getElementById("analyzebtn")?.classList.toggle("on", analyze.active);
    renderStatus();
  },
});

/** Whether the Analyze tool studies the assembly (not a part shown alone or edited inside the assembly). */
const studyingAssembly = (): boolean => asm.active && !asm.editing;

function toggleAnalyze(on = !(studyingAssembly() ? asmAnalyze : analyze).active): void {
  if (studyingAssembly() || asmAnalyze.active) {
    if (on && studyingAssembly() && asm.asm?.instances.length) {
      asm.setTool("move");
      asm.select(null);
      asmAnalyze.start();
    } else asmAnalyze.stop();
    return;
  }
  if (on && (state.mode.kind !== "idle" || !state.result?.mesh || state.result.surface)) return;
  if (on && measure.active) measure.stop();
  if (on) {
    state.sel = [];
    viewer.setSelection([]);
    analyze.start();
  } else analyze.stop();
}

// ---------- section view ----------

let section: Section | null = null;

/** Range of the part along an axis, padded slightly so the plane can clear both ends. */
function sectionRange(axis: Section["axis"]): [number, number] {
  const b = asm.active ? asm.box() : state.result?.bbox;
  const i = "xyz".indexOf(axis);
  return b ? [b.min[i], b.max[i]] : [-50, 50];
}

/** The quick render: a view for looking at the finished model. The model and the tools are unchanged. */
function toggleQuickRender(on = !viewer.quickRender): void {
  viewer.setQuickRender(on);
  $("renderbtn").classList.toggle("on", on);
  if (asm.active) asm.renderViewChanged();
  renderPanel();
}

/** The lighting of the Render view, kept for the next session. */
const LIGHT_KEY = "mill-light";
function setLighting(preset: LightPreset, turn?: number, kelvin?: number, ev?: number): void {
  viewer.setLighting(preset, turn, kelvin, ev);
  localStorage.setItem(LIGHT_KEY, JSON.stringify(viewer.lighting));
}

/**
 * The look of the part, or of the parts selected in an assembly, in the Render panel: the material, the finish and a
 * color. Each is saved with the part (the part file, or the part inside the assembly), like the menus of the part.
 */
function appearanceRows(): HTMLElement[] {
  type Target = { label: string; docs: PartDocument[]; apply: (c: PartLookChange) => void };
  let target: Target | null = null;
  if (asm.active) {
    const t = asm.lookTarget();
    if (t) target = { label: t.label, docs: t.parts.map((p) => p.doc), apply: (c) => asm.setPartsLook(t.parts.map((p) => p.id), c) };
  } else if (!twodInView()) {
    target = {
      label: state.doc.name,
      docs: [state.doc],
      apply: (c) => {
        edit(() => {
          if (c.material !== undefined) state.doc.material = c.material ?? undefined;
          if (c.finish !== undefined) state.doc.finish = c.finish === "machined" ? undefined : c.finish;
          if (c.color !== undefined) state.doc.color = c.color ?? undefined;
        });
        renderPartInfo();
        renderPanel();
      },
    };
  }
  const head = h("h4", {}, "Appearance");
  if (!target) return [head, h("div", { class: "rp-note" }, asm.active ? "Select a part or a sub-assembly to set its material, finish and color." : "")];
  const { docs, apply } = target;
  // A value the parts share, or "mixed" when they differ.
  const shared = <T,>(f: (d: PartDocument) => T): T | "mixed" => (docs.every((d) => f(d) === f(docs[0])) ? f(docs[0]) : "mixed");
  const matName = shared((d) => d.material?.name ?? "");
  const finish = shared((d) => d.finish ?? "machined");
  const color = shared((d) => d.color ?? "");

  const mat = h("select", { class: "matsel", "data-key": "render-material", title: "The material of the part: its look here, and its density for the mass" }) as HTMLSelectElement;
  if (matName === "mixed") mat.append(h("option", { value: "mixed", selected: true, disabled: true }, "Mixed materials"));
  mat.append(h("option", { value: "", selected: matName === "" }, "No material"), ...materialGroups((n) => matName === n));
  if (matName && matName !== "mixed" && !ALL_MATERIALS.some((m) => m.name === matName)) mat.append(h("option", { value: matName, selected: true }, matName));
  mat.addEventListener("change", () => {
    const v = mat.value;
    const known = ALL_MATERIALS.find((m) => m.name === v);
    if (v === "") apply({ material: null });
    else if (known) apply({ material: { name: v, density: known.density } });
  });

  const fin = h("select", { class: "matsel", "data-key": "render-finish", title: "The surface finish: how the part is drawn here (the mass and the shape are unchanged)" }) as HTMLSelectElement;
  if (finish === "mixed") fin.append(h("option", { value: "mixed", selected: true, disabled: true }, "Mixed finishes"));
  for (const f of FINISHES) fin.append(h("option", { value: f.id, selected: finish === f.id, title: f.note }, `${f.label} finish`));
  fin.addEventListener("change", () => apply({ finish: fin.value as Finish }));

  // The color: the color of the material and finish until one is chosen.
  const d0 = docs[0];
  const own = color !== "" && color !== "mixed";
  const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
  const shown = own ? color : hex(lookOf(d0.material?.name, d0.finish).color);
  const pick = h("input", { type: "color", value: shown, "data-key": "render-color", title: "The color of the part here: an anodized or painted color" }) as HTMLInputElement;
  // While the color is chosen, a single part shows it at once; the change is saved when the chooser closes.
  pick.addEventListener("input", () => { if (!asm.active) viewer.setPartLook(lookOf(d0.material?.name, d0.finish, pick.value)); });
  pick.addEventListener("change", () => apply({ color: pick.value }));
  const reset = h("button", { class: "rp-link", type: "button", "data-key": "render-color-reset", title: "Go back to the color of the material and finish", onclick: () => apply({ color: null }) }, "Material color");
  reset.hidden = color === "";
  const colorNote = h("span", { class: "rp-muted" }, color === "mixed" ? "mixed" : own ? "" : "from material");

  return [
    head,
    h("div", { class: "rp-target", title: target.label }, target.label),
    mat,
    fin,
    h("div", { class: "rp-row" }, h("span", {}, "Color"), pick, colorNote, reset),
  ];
}

/** The Render panel at the right of the view while Render is on: the lighting, its turn and color temperature, the
 *  exposure, the shadow on the ground and a picture of the view. */
function renderPanel(): void {
  let panel = document.getElementById("renderpanel");
  if (!viewer.quickRender) return void panel?.remove();
  if (!panel) {
    panel = h("div", { id: "renderpanel", class: "glass" });
    $("viewport").append(panel);
  }
  const el = panel;
  const { preset, turn, kelvin, ev } = viewer.lighting;
  const stops = (v: number): string => (v === 0 ? "0" : `${v > 0 ? "+" : "\u2212"}${Math.abs(v).toFixed(1)}`);
  const evIn = h("input", { type: "range", min: "-2", max: "2", step: "0.1", value: String(ev), "data-key": "light-ev", title: "The exposure in stops: each stop doubles or halves the light. Double-click for 0." }) as HTMLInputElement;
  const evOut = h("span", { class: "rp-value" }, stops(ev));
  evIn.addEventListener("input", () => {
    setLighting(viewer.lighting.preset, undefined, undefined, Number(evIn.value));
    evOut.textContent = stops(viewer.lighting.ev);
  });
  evIn.addEventListener("dblclick", () => { setLighting(viewer.lighting.preset, undefined, undefined, 0); renderPanel(); });
  const turnIn = h("input", { type: "range", min: "-180", max: "180", step: "5", value: String(turn), "data-key": "light-turn", title: "Turn the light about the part, to move a highlight or the shadow. Double-click for 0°." }) as HTMLInputElement;
  const turnOut = h("span", { class: "rp-value" }, `${turn}°`);
  turnIn.addEventListener("input", () => {
    setLighting(viewer.lighting.preset, Number(turnIn.value));
    turnOut.textContent = `${viewer.lighting.turn}°`;
  });
  turnIn.addEventListener("dblclick", () => { setLighting(viewer.lighting.preset, 0); renderPanel(); });
  const warmIn = h("input", { type: "range", min: String(MIN_K), max: String(MAX_K), step: "100", value: String(kelvin), "data-key": "light-kelvin", title: "The color temperature of the light: warm to the left, cool to the right. Double-click for neutral." }) as HTMLInputElement;
  const warmOut = h("span", { class: "rp-value" }, `${kelvin} K`);
  warmIn.addEventListener("input", () => {
    setLighting(viewer.lighting.preset, undefined, Number(warmIn.value));
    warmOut.textContent = `${viewer.lighting.kelvin} K`;
  });
  warmIn.addEventListener("dblclick", () => { setLighting(viewer.lighting.preset, undefined, NEUTRAL_K); renderPanel(); });
  const shadow = h("input", { type: "checkbox", id: "shadowbtn", checked: viewer.groundShadowOn, title: "The shadow on the ground. A picture of the view follows the choice" }) as HTMLInputElement;
  shadow.addEventListener("change", () => toggleShadow(shadow.checked));
  el.replaceChildren();
  panelHead(el, { title: "Render", close: () => toggleQuickRender(false), closeTitle: "Leave the Render view (Shift+R)" });
  el.append(...appearanceRows());
  el.append(
    h("h4", {}, "Lighting"),
    segControl(LIGHT_PRESETS.map((p) => [p.id, p.label, p.note] as const), preset, (p) => { setLighting(p); renderPanel(); }, { class: "rows", key: "light-preset" }),
    h("div", { class: "rp-note" }, LIGHT_PRESETS.find((p) => p.id === preset)?.note ?? ""),
    h("label", { class: "rp-row" }, h("span", {}, "Turn"), turnIn, turnOut),
    h("label", { class: "rp-row rp-color" }, h("span", {}, "Color"), warmIn, warmOut),
    h("label", { class: "rp-row" }, h("span", {}, "Exposure"), evIn, evOut),
    h("h4", {}, "Ground"),
    h("label", { class: "check" }, shadow, "Shadow on the ground"),
    h("h4", {}, "Picture"),
    h("button", { class: "btn", type: "button", "data-key": "render-picture", title: "Save the view as a PNG picture", onclick: () => openPictureMenu() }, "Save Picture…"),
  );
}

/** The shadow on the ground in the Render view, on or off. The choice is kept for the next session. */
function toggleShadow(on = !viewer.groundShadowOn): void {
  viewer.setGroundShadow(on);
  localStorage.setItem("mill-shadow", on ? "1" : "0");
  const box = document.getElementById("shadowbtn") as HTMLInputElement | null;
  if (box) box.checked = on;
}

function toggleSection(on = !section): void {
  if (on && !(asm.active ? asm.box() : state.result?.mesh)) return;
  if (on) {
    const [lo, hi] = sectionRange("x");
    // A cut kept from a part may lie outside an assembly, or the other way round: then start in the middle.
    if (section && (section.offset < sectionRange(section.axis)[0] || section.offset > sectionRange(section.axis)[1])) section = null;
    section = section ?? { axis: "x", offset: (lo + hi) / 2, flip: false };
  } else section = null;
  viewer.setSection(section);
  renderSectionPanel();
}

function setSection(change: Partial<Section>): void {
  if (!section) return;
  if (change.axis && change.axis !== section.axis) {
    const [lo, hi] = sectionRange(change.axis);
    change.offset = (lo + hi) / 2;
  }
  section = { ...section, ...change };
  viewer.setSection(section);
  renderSectionPanel();
}

function renderSectionPanel(): void {
  $("sectionbtn").classList.toggle("on", !!section);
  let panel = document.getElementById("sectionpanel");
  if (!section) {
    panel?.remove();
    return;
  }
  if (!panel) {
    panel = h("div", { id: "sectionpanel" });
    $("viewport").append(panel);
  }
  // Above the view buttons, starting at the Section button: the row never covers the buttons.
  const vp = $("viewport").getBoundingClientRect();
  const vb = $("viewbtns").getBoundingClientRect();
  panel.style.left = `${Math.max(12, $("sectionbtn").getBoundingClientRect().left - vp.left - 6)}px`;
  panel.style.bottom = `${vp.bottom - vb.top + 6}px`;
  const sec = section;
  const [lo, hi] = sectionRange(sec.axis);
  const step = Math.max((hi - lo) / 400, 1e-3);
  // While the slider is dragged only the number is refreshed, so the drag is not interrupted.
  if (panel.dataset.axis === sec.axis && document.activeElement?.id === "sectionslider") {
    (document.getElementById("sectionvalue") as HTMLInputElement).value = fmtLen(sec.offset, 2);
    return;
  }
  panel.dataset.axis = sec.axis;
  const slider = h("input", { id: "sectionslider", type: "range", min: String(lo), max: String(hi), step: String(step), value: String(sec.offset) });
  slider.addEventListener("input", () => setSection({ offset: Number(slider.value) }));
  const value = h("input", { id: "sectionvalue", type: "text", value: fmtLen(sec.offset, 2), title: "Position of the cutting plane" });
  value.addEventListener("change", () => {
    const v = evalLength(value.value);
    if (v !== null && Number.isFinite(v)) setSection({ offset: v });
    else value.value = fmtLen(sec.offset, 2);
  });
  value.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") value.blur();
  });
  const axes = segControl((["x", "y", "z"] as const).map((a) => [a, a.toUpperCase(), `Cut normal to ${a.toUpperCase()}`] as const), sec.axis, (a) => setSection({ axis: a }));
  panel.replaceChildren(
    axes,
    slider,
    value,
    h("span", { class: "unit" }, getLengthUnit()),
    h("button", { title: "Show the other side of the cut", onclick: () => setSection({ flip: !sec.flip }) }, "Flip"),
    h("button", { title: "Close the section view", onclick: () => toggleSection(false) }, "✕"),
  );
}

// ---------- files ----------

// ---------- tabs ----------
// Several parts and assemblies can be open at once, one in view. The workspace in view lives in `state` (a part)
// or in `asm` (an assembly), as before; a tab that is not in view keeps its document, its file and its undo
// history in its record, and gets them back when the tab is clicked.

/** A part put aside while another tab is in view. */
interface PartSession {
  doc: PartDocument;
  undo: string[];
  redo: string[];
  filePath: string | null;
  savedJson: string;
  view: ReturnType<Viewer["getView"]>;
  /** The last build of the part, shown at once when the tab comes back (none if the list was rolled back). */
  result?: BuildResult | null;
}
interface Tab {
  id: string;
  kind: "part" | "assembly";
  name: string;
  /** Changes that are not in a file (as of the moment the tab was put aside). */
  edited: boolean;
  part?: PartSession;
  asm?: AsmSession;
  /** A part tab that shows a part of an assembly in another tab: changes made here go back to that assembly. */
  link?: { tab: string; part: string };
  /** An assembly tab: part documents changed in linked part tabs, taken in when the assembly comes back into view. */
  pending?: Map<string, PartDocument>;
}
const tabs: Tab[] = [{ id: newId("tab"), kind: "part", name: "Untitled", edited: false }];
let activeTab = tabs[0].id;
/** A switch of tabs is under way: a second click waits for the first. */
let switching: Promise<void> = Promise.resolve();

/** The link of the tab in view to an assembly in another tab, if the tab shows a part of that assembly. */
const linkInView = (): Tab["link"] => tabs.find((q) => q.id === activeTab)?.link;
/**
 * True if the part in view holds work that a file does not: something was changed here since the part was opened,
 * saved or made. A part of an assembly, open in a tab of its own, keeps its changes in the assembly.
 */
const partEdited = (): boolean => (twodInView() ? twodEdited() : !linkInView() && features().length > 0 && partChanged());
/** True if the part in view differs from the part as opened, made or last saved. */
const partChanged = (): boolean => docText(state.doc) !== state.savedJson;
/** A part opened from a file that is not a part file (STEP, SolidWorks) becomes the measure of later changes once the holes are found and the part is laid on the ground. */
function importSettled(): void {
  state.savedJson = docText(state.doc);
  updateTitle();
}

/** Hand the part in view to the assembly the part belongs to (a linked tab that is being left or closed). */
function sendLinked(t: Tab): void {
  if (!t.link) return;
  const owner = tabs.find((q) => q.id === t.link!.tab);
  if (!owner?.asm?.asm.parts.some((p) => p.id === t.link!.part)) return void delete t.link; // the assembly is closed, or the part is gone from the assembly
  (owner.pending ??= new Map()).set(t.link.part, docParse<PartDocument>(docText(state.doc)));
}

/** Open a part of the assembly in view in a tab of its own. Changes made there come back to the assembly. */
function openPartTab(partId: string): Promise<void> {
  switching = switching.then(async () => {
    if (!asm.open) return;
    await settleInView();
    const owner = activeTab;
    const have = tabs.find((t) => t.link?.tab === owner && t.link.part === partId);
    const part = asm.asm?.parts.find((p) => p.id === partId);
    if (!part) return;
    const home = asm.asm!.name || "Assembly";
    stashInView();
    if (have) return showTab(have);
    const doc = JSON.parse(JSON.stringify(part.doc)) as PartDocument;
    const t: Tab = { id: newId("tab"), kind: "part", name: part.name, edited: false, link: { tab: owner, part: partId } };
    tabs.splice(tabs.findIndex((q) => q.id === owner) + 1, 0, t);
    activeTab = t.id;
    Object.assign(state, { doc: emptyDocument(), undo: [], redo: [], filePath: null, savedJson: "", sel: [], selFeature: null, mode: { kind: "idle" } });
    setDocument(doc, { session: { undo: [], redo: [], savedJson: docText(doc), view: null } });
    renderTabs();
    toast(`${part.name} is open in a new tab. Changes made here go back to ${home}`, 4200);
  });
  return switching;
}

/** The menu of a placed part (right-click on the part or on its line in the list). */
function openPartMenu(instId: string, x: number, y: number): void {
  const inst = asm.asm?.instances.find((i) => i.id === instId);
  if (!asm.active || !inst) return;
  // A right-click on one of several selected rows keeps the selection, for Make Sub-assembly.
  const together = asm.inSelection({ part: instId }) && asm.selectedRowCount > 1;
  if (!inst.hidden && !together) asm.select(instId);
  const placements = asm.asm!.instances.filter((i) => i.part === inst.part).map((i) => i.id);
  const menu = $("menu");
  menu.innerHTML = "";
  const entry = (label: string, run: () => void) => h("button", { onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  if (together) {
    menu.append(entry("Make Sub-assembly", () => asm.makeSubassembly()), ...faintEntries(entry), othersEntry(entry));
    placeMenu(menu, x, y);
    return;
  }
  menu.append(
    entry("Open", () => void openPartTab(inst.part)),
    entry("Edit", () => void asm.editPart(instId)),
    ...(asm.asm!.instances.length > 1 ? [entry("Match Holes", () => void asm.matchHolesFor(instId))] : []),
    entry("Replace…", () => replacePlacements([instId])),
    ...(placements.length > 1 ? [entry("Replace All…", () => replacePlacements(placements))] : []),
    h("hr"),
    inst.hidden ? entry("Show", () => asm.setHidden(instId, false)) : entry("Hide", () => asm.setHidden(instId, true)),
    ...(inst.hidden ? [] : faintEntries(entry)),
    asm.shownAlone([instId]) ? entry("Show All", () => asm.showAll()) : entry("Hide Others", () => { asm.select(instId); asm.isolateSelected(); }),
    h("hr"),
    entry("Make Sub-assembly", () => asm.makeSubassembly([{ part: instId }])),
    h("hr"),
    entry("Delete", () => { asm.select(instId); asm.deleteSelected(); }),
  );
  placeMenu(menu, x, y);
}
/** Faint (or Show, when the selection is faint already) and Faint Others, for the rows selected. */
function faintEntries(entry: (label: string, run: () => void) => HTMLElement): HTMLElement[] {
  return [entry(asm.selectionFaint ? "Show" : "Faint", () => asm.toggleFaintSelection()), entry("Faint Others", () => asm.faintOthers())];
}
/** Hide Others for the rows selected, or Show All once they are the only parts in view. */
function othersEntry(entry: (label: string, run: () => void) => HTMLElement): HTMLElement {
  return asm.selectionShownAlone ? entry("Show All", () => asm.showAll()) : entry("Hide Others", () => asm.isolateSelected());
}
/** The menu of the parts list itself: Show All brings every faint part back. */
function openListMenu(x: number, y: number): void {
  if (!asm.active) return;
  const menu = $("menu");
  menu.innerHTML = "";
  menu.append(h("button", { onclick: () => { closeMenu(); asm.showAllFaint(); } }, h("span", {}, "Show All")));
  placeMenu(menu, x, y);
}
/** Open the menu at the pointer, inside the window. */
function placeMenu(menu: HTMLElement, x: number, y: number): void {
  menu.hidden = false;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
}
/** The menu of a sub-assembly (right-click on its line in the list). */
function openGroupMenu(groupId: string, x: number, y: number): void {
  if (!asm.active || !asm.asm?.groups?.some((g) => g.id === groupId)) return;
  const together = asm.inSelection({ group: groupId }) && asm.selectedRowCount > 1;
  if (!together) asm.selectGroup(groupId);
  const menu = $("menu");
  menu.innerHTML = "";
  const entry = (label: string, run: () => void) => h("button", { onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  // A hidden sub-assembly has no Faint entries, as for a hidden part: its one Show unhides it.
  const hidden = !together && asm.membersOf(groupId).every((i) => i.hidden);
  menu.append(entry("Make Sub-assembly", () => asm.makeSubassembly()), ...(hidden ? [] : faintEntries(entry)));
  if (together) menu.append(othersEntry(entry));
  else {
    menu.append(
      entry("Dissolve", () => asm.dissolveSubassembly(groupId)),
      h("hr"),
      entry(hidden ? "Show" : "Hide", () => asm.setGroupHidden(groupId, !hidden)),
      othersEntry(entry),
      h("hr"),
      entry("Drawing…", () => void asm.openDrawing(groupId)),
      h("hr"),
      entry("Delete", () => asm.deleteGroup(groupId)),
    );
  }
  placeMenu(menu, x, y);
}
/** The menu of a line that stands for many placements of one part ("Insert × 49"): each entry acts on all of them. */
function openPlacementsMenu(ids: string[], x: number, y: number): void {
  const want = new Set(ids);
  const members = asm.asm?.instances.filter((i) => want.has(i.id)) ?? [];
  if (!asm.active || !members.length) return;
  const menu = $("menu");
  menu.innerHTML = "";
  const entry = (label: string, run: () => void) => h("button", { onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  const hidden = members.every((i) => i.hidden);
  const faint = members.every((i) => i.faint);
  menu.append(
    entry(hidden ? "Show" : "Hide", () => asm.setPlacedHidden(members, !hidden)),
    // As for a hidden part, hidden placements have no Faint entries: Show unhides them.
    ...(hidden ? [] : [entry(faint ? "Show" : "Faint", () => asm.setPlacedFaint(members, !faint)), entry("Faint Others", () => asm.faintOthers(members))]),
    asm.shownAlone(ids) ? entry("Show All", () => asm.showAll()) : entry("Hide Others", () => asm.isolate(members)),
  );
  placeMenu(menu, x, y);
}
/** Replace… in the menu of a part: the next file chosen takes the place of the part of these placements. */
function replacePlacements(ids: string[]): void {
  replaceTarget = ids;
  $("fileinput").click();
}

/** A part tab that holds nothing yet: a new document goes into such a tab, not beside it. */
/** The part that ships with the app, as opened at launch: the tab counts as empty until the part is changed. */
let startDoc: PartDocument | null = null;
const untouched = (): boolean => !asm.open && !state.filePath && state.undo.length === 0 && state.redo.length === 0;
const untouchedStart = (): boolean => untouched() && startDoc !== null && state.doc === startDoc;
const blankInView = (): boolean => untouched() && (features().length === 0 || state.doc === startDoc);

/** Leave any tool that is half way through, and close a part that is being edited inside an assembly. */
async function settleInView(): Promise<void> {
  printPanel?.close();
  if (state.mode.kind === "sketch") finishSketch(true);
  else if (state.mode.kind !== "idle") cancelMode();
  if (measure.active) toggleMeasure(false);
  measure.clearAids(); // rulers and grids belong to the view of one tab
  if (analyze.active) toggleAnalyze(false);
  if (asmAnalyze.active) asmAnalyze.stop();
  shapesOpen = false;
  if (asm.editing) await asm.finishEdit();
}

/** Write the workspace in view into its tab record. An assembly is put aside by this; a part stays in `state`. */
function stashInView(): void {
  const t = tabs.find((q) => q.id === activeTab)!;
  keepTab(t);
  if (asm.open) {
    t.kind = "assembly";
    t.name = asm.asm!.name || "Assembly";
    t.edited = asm.edited && asm.asm!.instances.length > 0;
    t.asm = asm.suspend() ?? undefined;
    t.part = undefined;
  } else {
    t.kind = "part";
    t.name = state.doc.name || "Untitled";
    t.edited = partEdited();
    sendLinked(t);
    t.part = { doc: state.doc, undo: state.undo, redo: state.redo, filePath: state.filePath, savedJson: state.savedJson, view: viewer.getView(), result: rollback === null ? state.result : null };
    t.asm = undefined;
  }
}

/**
 * Keep the document in view, as its tab is put aside, under a key of its own: the autosave holds only the tab in view.
 * A part of an assembly that is unchanged is left out (the assembly holds the part), and so is a document too large to keep.
 */
function keepTab(t: Tab): void {
  const key = TAB_AUTOSAVE + t.id;
  syncTwoD();
  const weight = asm.open ? asm.weight() : features().reduce((n, f) => n + (f.type === "import" ? f.data.length : 0), 0);
  if (weight > AUTOSAVE_LIMIT || (!asm.open && t.link && !partChanged())) forget(key);
  else keep(key, asm.open ? asm.text() : JSON.stringify(state.doc));
  keep(TAB_ORDER_KEY, JSON.stringify(tabs.map((q) => q.id)));
}

/** Bring a tab into view from its record. Its document is the autosave again. */
async function showTab(t: Tab): Promise<void> {
  activeTab = t.id;
  forget(TAB_AUTOSAVE + t.id);
  if (t.kind === "assembly" && t.asm) {
    const s = t.asm;
    t.asm = undefined;
    // The part tools stand empty behind an assembly.
    Object.assign(state, { doc: emptyDocument(), undo: [], redo: [], filePath: null, savedJson: "", sel: [], selFeature: null, mode: { kind: "idle" }, result: null });
    await asm.resume(s);
    setLengthUnit(s.asm.units);
    renderFileButtons();
    // Parts that were changed in tabs of their own: one undo step in the assembly.
    const pending = t.pending;
    t.pending = undefined;
    if (pending?.size) {
      const names = await asm.adoptParts([...pending].map(([part, doc]) => ({ part, doc })));
      if (names.length) toast(`${names.length === 1 ? names[0] : `${names.length} parts`} updated from ${names.length === 1 ? "the part tab" : "the part tabs"}`, 3200);
    }
  } else {
    const p: Omit<PartSession, "view"> & { view: PartSession["view"] | null } = t.part ?? { doc: { ...emptyDocument(), units: getLengthUnit() }, undo: [], redo: [], filePath: null, savedJson: "", view: null };
    t.part = undefined;
    if (t.link) {
      // A part of an assembly: if the assembly changed the part since this tab was left, the tab follows the assembly.
      const owner = tabs.find((q) => q.id === t.link!.tab);
      const theirs = owner?.asm?.asm.parts.find((q) => q.id === t.link!.part);
      if (!theirs) {
        delete t.link;
        toast(`${p.doc.name || "The part"} is no longer in the assembly. The part is now a part of its own`, 4200);
      } else if (!owner!.pending?.has(t.link.part) && JSON.stringify({ ...p.doc, name: theirs.name }) !== JSON.stringify(theirs.doc)) {
        p.doc = JSON.parse(JSON.stringify(theirs.doc)) as PartDocument;
        p.undo = [];
        p.redo = [];
        p.savedJson = docText(p.doc);
        p.result = null;
        toast(`${theirs.name} was changed in the assembly. This tab shows the part as the assembly has the part now`, 4200);
      }
    }
    setDocument(p.doc, { filePath: p.filePath, session: { undo: p.undo, redo: p.redo, savedJson: p.savedJson, view: p.view, result: p.result } });
  }
  renderTabs();
}

/** Click on a tab. */
function switchTab(id: string): Promise<void> {
  switching = switching.then(async () => {
    const t = tabs.find((q) => q.id === id);
    if (!t || id === activeTab) return;
    await settleInView();
    stashInView();
    await showTab(t);
  });
  return switching;
}

/**
 * Make room for a new document: a new tab, or the tab in view if that tab is an empty part. `fill` then loads
 * the document into the workspace (setDocument, or the start of an assembly).
 */
function inNewTab(fill: () => void | Promise<void>): Promise<void> {
  switching = switching.then(async () => {
    await settleInView();
    if (!blankInView()) {
      stashInView();
      const t: Tab = { id: newId("tab"), kind: "part", name: "Untitled", edited: false };
      tabs.splice(tabs.findIndex((q) => q.id === activeTab) + 1, 0, t);
      activeTab = t.id;
      Object.assign(state, { doc: emptyDocument(), undo: [], redo: [], filePath: null, savedJson: "", sel: [], selFeature: null, mode: { kind: "idle" } });
    }
    await fill();
    renderTabs();
  });
  return switching;
}

/** The question asked before changes that are not saved to a file are lost: Save, Discard or Cancel. */
async function askUnsaved(detail: string): Promise<"save" | "discard" | "cancel"> {
  const o: AskOptions = { message: "There are unsaved changes.", detail, buttons: ["Save", "Discard", "Cancel"], defaultId: 0, cancelId: 2 };
  const k = native?.ask ? await native.ask(o) : await askBox(o);
  return k === 0 ? "save" : k === 1 ? "discard" : "cancel";
}

/**
 * Close a tab. A tab with changes that are not saved asks first: Save writes the file and closes the tab, Discard
 * closes the tab, and Cancel keeps the tab. A tab set aside comes into view to be saved. The last tab leaves an empty part.
 */
function closeTab(id: string = activeTab): Promise<void> {
  switching = switching.then(async () => {
    const k = tabs.findIndex((q) => q.id === id);
    if (k < 0) return;
    let inView = id === activeTab;
    if (inView) await settleInView();
    const edited = inView ? (asm.open ? asm.edited && asm.asm!.instances.length > 0 : partEdited()) : tabs[k].edited;
    const name = inView ? (asm.open ? asm.asm!.name || "Assembly" : state.doc.name || "Untitled") : tabs[k].name;
    if (edited) {
      const answer = await askUnsaved(`${name} has changes that are not saved to a file.`);
      if (answer === "cancel") return;
      if (answer === "save") {
        if (!inView) {
          await settleInView();
          stashInView();
          await showTab(tabs[k]);
          inView = true;
        }
        if (!(await saveDocument())) return;
      }
    }
    // A part of an assembly goes back to the assembly. Part tabs of an assembly that closes become parts of their own.
    if (inView && !asm.open) sendLinked(tabs[k]);
    const freed = tabs.filter((q) => q.link?.tab === id);
    for (const q of freed) {
      delete q.link;
      q.edited = true;
    }
    if (freed.length) toast(`${freed.length === 1 ? `${freed[0].name} is` : `${freed.length} parts are`} no longer tied to the assembly`, 4200);
    // An assembly closed while put aside: the kernel lets go of its parts.
    if (!inView && tabs[k].asm) void kernel.forgetParts(tabs[k].asm!.asm.parts.map((p) => p.id));
    forget(TAB_AUTOSAVE + id);
    tabs.splice(k, 1);
    keep(TAB_ORDER_KEY, JSON.stringify(tabs.map((q) => q.id)));
    // The large strings that only the closed tab's undo steps held are let go.
    pruneBlobs([state.undo, state.redo, [state.savedJson], ...tabs.map((q) => (q.part ? [...q.part.undo, ...q.part.redo, q.part.savedJson] : []))].flat());
    if (!inView) return renderTabs();
    asm.close();
    if (!tabs.length) tabs.push({ id: newId("tab"), kind: "part", name: "Untitled", edited: false });
    await showTab(tabs[Math.min(k, tabs.length - 1)]);
  });
  return switching;
}

/**
 * Save each tab with changes that are not saved, one after another, then close the window: Save in the question the
 * desktop app asks as the window closes. A changed part of an assembly is saved with the assembly, which comes into
 * view for that. A save that is canceled leaves the window open.
 */
async function saveAllAndClose(): Promise<void> {
  await switching;
  const saved = new Set<string>();
  for (let n = 0; n < 4 * tabs.length + 4; n++) {
    await settleInView();
    const link = asm.open ? undefined : linkInView();
    const edited = asm.open ? asm.edited && asm.asm!.instances.length > 0 : link ? partChanged() : partEdited();
    if (edited && link) {
      await switchTab(link.tab);
      continue;
    }
    if (edited && !saved.has(activeTab)) {
      if (!(await saveDocument())) return;
      saved.add(activeTab);
      continue;
    }
    const next = tabs.find((t) => t.id !== activeTab && t.edited && !saved.has(t.id));
    if (!next) return native?.closeSaved?.();
    await switchTab(next.id);
  }
}

/** The parts open in other tabs, for Add Part of an assembly. */
function partsInOtherTabs(): { name: string; doc: PartDocument }[] {
  return tabs.filter((t) => t.id !== activeTab && t.kind === "part" && t.part && t.part.doc.features.length > 0).map((t) => ({ name: t.name, doc: t.part!.doc }));
}

function renderTabs(): void {
  const el = $("tabs");
  el.innerHTML = "";
  for (const t of tabs) {
    const inView = t.id === activeTab;
    const kind = inView ? (asm.open ? "assembly" : "part") : t.kind;
    const flat = inView ? twodInView() : !!t.part?.doc.twod;
    const name = inView ? (asm.open ? asm.asm!.name || "Assembly" : state.doc.name || "Untitled") : t.name;
    const edited = inView ? (asm.open ? asm.edited && asm.asm!.instances.length > 0 : partEdited()) : t.edited;
    el.append(
      h(
        "div",
        {
          class: `tab${inView ? " active" : ""}${t.link ? " linked" : ""}`,
          "data-tab": t.id,
          title: t.link ? `Part of the assembly ${tabs.find((q) => q.id === t.link!.tab)?.name ?? ""}: ${name}. Changes made in this tab go back to the assembly` : `${kind === "assembly" ? "Assembly" : flat ? TWOD_NAME : "Part"}: ${name}${edited ? " (changes not saved)" : ""}`,
          onclick: () => void switchTab(t.id),
        },
        h("span", { class: "tabicon", html: ICONS[kind === "assembly" ? "assembly" : flat ? "sketch" : "file"] }),
        h("span", { class: "tabname" }, name),
        edited ? h("span", { class: "tabdot", title: "Changes not saved" }) : null,
        h("button", { class: "tabclose", title: "Close this tab", "aria-label": `Close ${name}`, onclick: (ev: Event) => { ev.stopPropagation(); void closeTab(t.id); } }, "✕"),
      ),
    );
  }
  el.append(h("button", { class: "tabadd", title: "New part in a new tab", "aria-label": "New part", onclick: () => newDocument() }, "+"));
  // The tab bar knows the kind of the tab in view for the interface tests.
  el.dataset.kind = twodInView() ? "twod" : asm.open ? "assembly" : "part";
  // The Claude box, if open, follows the tab in view: each tab has a conversation of its own.
  if (!$("assist").hidden) refreshAssist();
}

function setDocument(doc: PartDocument, opts: { fit?: boolean; filePath?: string | null; inAssembly?: boolean; view?: PartSession["view"]; session?: { undo: string[]; redo: string[]; savedJson: string; view: PartSession["view"] | null; result?: BuildResult | null } } = {}): void {
  if (!opts.inAssembly) asm.close(); // a part opened by itself replaces an open assembly
  if (twodActive()) leaveTwoD();
  state.doc = doc;
  state.filePath = opts.filePath ?? null;
  state.undo = opts.session?.undo ?? [];
  state.redo = opts.session?.redo ?? [];
  state.sel = [];
  state.selFeature = null;
  rollback = null;
  state.mode = { kind: "idle" };
  if ((doc.units as string) !== "in") doc.units = "mm";
  setLengthUnit(doc.units);
  native?.setUnits?.(doc.units);
  renderFileButtons();
  $<HTMLInputElement>("docname").value = doc.name;
  // The document as it comes in is the measure of later changes. A tab brought back into view keeps its own.
  const opened = (): void => void (state.savedJson = opts.session ? opts.session.savedJson : docText(state.doc));
  if (doc.twod) {
    // A 2D design has no solid to build: the profile editor opens at once, on the shapes of the design.
    state.result = null;
    viewer.setResult(null);
    enterTwoD();
    syncTwoD();
    opened();
    autosave();
    docBuilt = Promise.resolve();
    return;
  }
  opened();
  autosave();
  // The part shown before goes from the view at once. A tab that comes back shows its last build until the kernel
  // has built the part again; any other part shows once built.
  const kept = opts.session?.result?.mesh ? opts.session.result : null;
  if (!opts.inAssembly) {
    state.result = kept;
    if (!kept) viewer.setResult(null);
  }
  renderAll();
  const view = opts.view ?? opts.session?.view;
  if (kept) {
    showBuilt(kept, true);
    if (view) viewer.setView(view, false);
  }
  docBuilt = rebuild().then(() => {
    if (kept) return;
    if (view) viewer.setView(view, false);
    else if (opts.fit !== false) viewer.view("iso", false);
  });
}

/** The first build of the document last set by setDocument. */
let docBuilt: Promise<void> = Promise.resolve();

/** Start an assembly. The part that is open, if it has features, becomes the first part of the assembly. */
function newAssembly(): Promise<void> {
  // The assembly opens in its own tab. A part in view, if the part has features, becomes the first part (a copy);
  // the untouched start part counts as empty.
  const first = asm.open || untouchedStart() ? emptyDocument() : (docParse<PartDocument>(docText(state.doc)));
  // As a new part does, the new assembly counts as unchanged until the first edit.
  return inNewTab(() => asm.start(assemblyFromPart(first), { saved: true })).then(() => void toast(first.features.length ? `New assembly with ${first.name}. Add Part brings in more parts` : "New assembly. Add Part brings in a part file", 4200));
}

/** A new, empty part in its own tab. */
function newDocument(): void {
  const units = getLengthUnit(); // a new part keeps the unit in use
  void inNewTab(() => setDocument({ ...emptyDocument(), units }));
}

/** Save the part or assembly in view. Returns false if nothing was written (the save dialog was canceled). */
async function saveDocument(forceDialog = false): Promise<boolean> {
  if (asm.open) return asm.save(forceDialog);
  // A part of an assembly is kept by the assembly. Save As still writes the part to a file of its own.
  const link = linkInView();
  if (link && !forceDialog) {
    toast(`This part belongs to ${tabs.find((q) => q.id === link.tab)?.name ?? "an assembly"} and is saved with that assembly. Save As writes a separate part file`, 5200);
    return false;
  }
  syncTwoD();
  const text = twodInView() ? serializeTwoD(state.doc) : JSON.stringify(state.doc, null, 2);
  if (native) {
    const path = await native.save({
      defaultName: `${safeName()}.mill`,
      data: text,
      filters: [{ name: twodInView() ? `Mill ${TWOD_NAME}` : "Mill part", extensions: ["mill"] }],
      filePath: forceDialog ? undefined : (state.filePath ?? undefined),
    });
    if (!path) return false;
    state.filePath = path;
    state.savedJson = docText(state.doc);
    updateTitle();
    toast(`Saved ${path.split(/[\\/]/).pop()}`);
    return true;
  }
  download(`${safeName()}.mill`, text, "application/json");
  state.savedJson = docText(state.doc);
  updateTitle();
  toast(`Saved ${safeName()}.mill`);
  return true;
}

function safeName(): string {
  return (state.doc.name || "part").replace(/[^\w\-. ]+/g, "_").trim() || "part";
}

export function parseDocument(text: string): PartDocument {
  const doc = JSON.parse(text);
  if (doc?.format === "mill-2d") return twodToPart(parseTwoD(text));
  const bad = partProblem(doc);
  if (bad) throw new Error(bad);
  return doc as PartDocument;
}

/** Bring the outlines of a DXF or SVG file in as one profile on the XY plane: into the part in view, or into a new part if there is none. */
function importDrawing(name: string, kind: "dxf" | "svg", text: string): void {
  const r = importOutlines(kind, text);
  if (!r.profiles.length) throw new Error(`No lines, arcs or circles were found in ${name}`);
  const base = name.replace(/\.[^.]+$/, "");
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts = [r.closed ? count(r.closed, "closed outline", "closed outlines") : "", r.open ? count(r.open, "open chain", "open chains") : ""].filter(Boolean).join(" and ");
  const left = Object.entries(r.skipped).map(([what, n]) => `${n} ${what}`).join(", ");
  const say = `Imported ${parts} from ${name}, with lengths in ${r.units}.${left ? ` Left out: ${left}.` : ""}${r.closed ? " Extrude makes the profile a solid" : " Close the open chains to make a solid"}`;
  const profile = (list: Feature[]): Feature => ({ id: newId("sk"), type: "sketch", name: nextName(list, "Profile"), plane: { kind: "base", name: "XY" }, profiles: r.profiles });
  if (!asm.open && state.mode.kind === "idle" && features().length > 0 && !untouchedStart()) {
    addFeature(profile(features()));
    setTimeout(() => viewer.fit(), 400);
    toast(say, 7000);
  } else void inNewTab(() => setDocument({ ...emptyDocument(base), units: getLengthUnit(), features: [profile([])] })).then(() => {
    state.selFeature = features()[0]?.id ?? null;
    renderAll();
    viewer.view("top");
    toast(say, 7000);
  });
}

/** Open a DXF file as a 2D design in a tab of its own, with the layers of the file. */
function openDxfAsTwoD(name: string, text: string): void {
  try {
    const r = twodFromDXF(text, name.replace(/\.[^.]+$/, ""));
    if (!r.doc.profiles.length) throw new Error(`No lines, arcs or circles were found in ${name}`);
    const doc = twodToPart(r.doc);
    const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const parts = [r.closed ? count(r.closed, "closed outline", "closed outlines") : "", r.open ? count(r.open, "open chain", "open chains") : ""].filter(Boolean).join(" and ");
    const left = Object.entries(r.skipped).map(([what, n]) => `${n} ${what}`).join(", ");
    void inNewTab(() => setDocument(doc)).then(() => toast(`Opened ${parts} on ${count(r.doc.layers.length, "layer", "layers")} from ${name}, with lengths in ${r.units}.${left ? ` Left out: ${left}.` : ""}`, 7000));
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  }
}

/** True if a STEP file holds more than one solid, or places a solid more than once (looked up in the text, without the kernel). */
function stepHasManySolids(text: string): boolean {
  const twice = (word: string) => {
    const first = text.indexOf(word);
    return first >= 0 && text.indexOf(word, first + word.length) >= 0;
  };
  return twice("MANIFOLD_SOLID_BREP") || twice("BREP_WITH_VOIDS") || twice("NEXT_ASSEMBLY_USAGE_OCCURRENCE");
}

/** Open a part file, or bring in a STEP file as the base solid (or as an added body if a part is open). `note`
 *  follows "Imported <name>" in the message. */
function openText(name: string, text: string, filePath: string | null = null, note = ""): void {
  // An IGES file is turned into STEP text by the native kernel, and opens as a STEP file does.
  if (isIges(name, text)) {
    void kernel.igesToSTEP(text).then((step) => openText(stepNameOfIges(name), step, null, `${note} from IGES`), (err: any) => toast(String(err?.message ?? err), 6000));
    return;
  }
  try {
    // A file opens in its own tab; the tab in view is used only if that tab is an empty part.
    if (isAssemblyText(text)) {
      const { doc, notes } = readMillAssembly(text);
      void inNewTab(() => asm.start(doc, { filePath })).then(() => notes.length && toast(`${notes.join(". ")}.`, 9000));
      return;
    }
    // A flat drawing (DXF or SVG) comes in as the shapes of one profile, ready to extrude.
    const drawing = outlineKind(name, text.slice(0, 4000));
    if (drawing === "dxf" && twodInView()) return openDxfAsTwoD(name, text);
    if (drawing) return importDrawing(name, drawing, text);
    if (/\.(step|stp)$/i.test(name) || text.trimStart().startsWith("ISO-10303-21")) {
      if (!kernel.native && text.length > 30e6) throw new Error("This STEP file is too large for the built-in kernel (limit 30 MB). The desktop app with the native kernel has no limit");
      const base = name.replace(/\.[^.]+$/, "");
      // A STEP file with several solids is an assembly from another program: the file opens as an assembly, one part per solid, each in its place.
      if (stepHasManySolids(text)) {
        void inNewTab(() => asm.start(emptyAssembly(base))).then(() => asm.addFile(name, text, filePath ?? undefined));
        return;
      }
      const imp: Feature = { id: newId("im"), type: "import", name: `Import ${base}`, format: "step", data: text };
      // A STEP file joins the part in view (as an imported solid); from an assembly, onto an empty part or onto the
      // untouched start part, the file is a part of its own.
      if (!asm.open && state.mode.kind === "idle" && features().length > 0 && !untouchedStart()) {
        addFeature(imp);
        setTimeout(() => viewer.fit(), 400);
        toast(`Imported ${name}${note}`, note ? 7000 : undefined);
      } else {
        let holes: HolesMade = { cuts: [], solid: 0, left: 0 };
        void inNewTab(async () => {
          setDocument({ ...emptyDocument(base), features: [imp] });
          if (identifyHolesOnImport()) holes = await importHoles();
          await layOnGround();
          importSettled();
        }).then(() => toast(`Imported ${name}${note}${holesNote(holes)}`, note ? 7000 : undefined));
      }
      return;
    }
    const doc = parseDocument(text);
    void inNewTab(() => setDocument(doc, { filePath })).then(() => toast(`Opened ${name}`));
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  }
}

/**
 * Lay a part just opened from another program's file on the ground: an Orient feature at the end of the list turns
 * the part onto its largest resting face, the long side along X (ground.ts). The Orient belongs to the opened
 * document, not to an undo step; a part that already rests on its bottom gets none.
 */
async function layOnGround(): Promise<void> {
  await docBuilt;
  const r = state.result;
  if (!r?.mesh || Object.keys(r.errors).length) return;
  const g = groundOf(r);
  if (!g) return;
  const f: Feature = { id: newId("or"), type: "orient", name: nextName(features(), "Orient"), face: g.face, spin: g.spin };
  features().push(f);
  await rebuild();
  if (state.result?.errors[f.id]) {
    features().splice(features().indexOf(f), 1);
    await rebuild();
  }
  autosave();
  renderTree();
  viewer.view("iso", false);
}

// ---------- parts by vendor part number ----------

/** The page of a part at each vendor (the desktop shell has the same list, electron/vendors.cjs). */
const VENDOR_PAGES: Record<string, { name: string; page: (pn: string) => string }> = {
  mcmaster: { name: "McMaster-Carr", page: (pn) => `https://www.mcmaster.com/${encodeURIComponent(pn)}/` },
  thorlabs: { name: "Thorlabs", page: (pn) => `https://www.thorlabs.com/thorproduct.cfm?partnumber=${encodeURIComponent(pn)}` },
};
const VENDOR_KEY = "mill.vendor";

/** The form under Add Part > By part number: the vendor and the part number. */
function partNumberMenu(): void {
  const menu = $("menu");
  menu.innerHTML = "";
  const vendor = h("select", { "data-key": "vendor" }, ...Object.entries(VENDOR_PAGES).map(([k, v]) => h("option", { value: k }, v.name))) as HTMLSelectElement;
  vendor.value = VENDOR_PAGES[localStorage.getItem(VENDOR_KEY) ?? ""] ? localStorage.getItem(VENDOR_KEY)! : "mcmaster";
  const field = h("input", { type: "text", spellcheck: false, "data-key": "part-number", placeholder: "91290A115" }) as HTMLInputElement;
  const go = () => {
    const pn = field.value.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._\-/]{0,39}$/.test(pn)) return void field.classList.add("bad");
    localStorage.setItem(VENDOR_KEY, vendor.value);
    closeMenu();
    void vendorPart(vendor.value, pn);
  };
  field.addEventListener("input", () => field.classList.remove("bad"));
  for (const el of [field, vendor])
    el.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if ((ev as KeyboardEvent).key === "Enter") go();
      else if ((ev as KeyboardEvent).key === "Escape") closeMenu();
    });
  menu.append(
    h(
      "div",
      { class: "picture-menu" },
      h("div", { class: "picture-title" }, "Part by number"),
      h("label", { class: "picture-row" }, h("span", {}, "Vendor"), vendor),
      h("label", { class: "picture-row" }, h("span", {}, "Part number"), field),
      h("button", { class: "btn primary", "data-key": "vendor-open", onclick: go }, "Open"),
    ),
  );
  const r0 = (document.querySelector('#tools [data-tool="Add Part"]') as HTMLElement | null)?.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${r0 ? r0.bottom + 6 : 80}px`;
  menu.style.left = `${Math.max(8, Math.min(r0?.left ?? 80, window.innerWidth - menu.offsetWidth - 8))}px`;
  field.focus();
}

/**
 * A part by vendor part number. The desktop app opens the vendor's page in a window of its own and adds the STEP
 * file the user downloads there to the assembly. The browser opens the page in a new tab; the file is then added
 * with Add Part > From a file.
 */
async function vendorPart(vendor: string, pn: string): Promise<void> {
  const v = VENDOR_PAGES[vendor];
  if (!v) return;
  if (!native?.vendorPart) {
    window.open(v.page(pn), "_blank", "noopener");
    return void toast(`Download the STEP file from the ${v.name} page, then add the file with Add Part > From a file`, 7000);
  }
  toast(`Download the STEP file in the ${v.name} window`, 6000);
  const got = await native.vendorPart(vendor, pn);
  if (!got) return;
  if ("busy" in got) return void toast("A vendor window is open already", 4000);
  const text = await native.read?.(got.path);
  if (!text) return void toast(`Could not read ${got.name}`, 5000);
  if (asm.active) await asm.addFile(got.name, text, got.path, { vendor: v.name, number: pn });
  else openText(got.name, text, got.path);
}

// ---------- drawing dialog ----------

/** What the title block shows of the part: the material may be another from the library, or none, for the drawing. */
function drawingMeta(s: Partial<DrawingSettings> | undefined = state.doc.drawing) {
  return partDrawingMeta(state.doc.name || "Untitled", state.doc.material, features(), state.result?.threads, s);
}

function openDrawing(): void {
  // The first change in the window is one step of undo, so the part counts as changed and asks to be saved.
  let stepped = false;
  openDrawingDialog({
    settings: () => state.doc.drawing,
    save: (s) => {
      if (JSON.stringify(s) === JSON.stringify(state.doc.drawing)) return;
      if (!stepped) {
        pushUndo();
        stepped = true;
      }
      state.doc.drawing = s;
      autosave();
    },
    sheet: (s) => kernel.drawingSheet(drawingMeta(s), s),
    pdf: (s) => kernel.drawingPDF(drawingMeta(s), s),
    dxf: (s) => kernel.drawingDXF(drawingMeta(s), s),
    write: saveAs,
    baseName: safeName,
    toast: (m) => toast(m),
    materials: () => ALL_MATERIALS.map((m) => m.name),
    partMaterial: () => state.doc.material?.name ?? null,
    check: (s) => kernel.drawingCheck(drawingMeta(s), s),
  });
}

function openFlat(): void {
  openFlatDialog({ pattern: () => kernel.flatPattern(), dxf: () => kernel.flatDXF(), write: saveAs, baseName: safeName, toast: (m) => toast(m) });
}

// ---------- keyboard ----------

function cancelMode(): void {
  const m = state.mode;
  if (m.kind === "pickPlane" || m.kind === "pickDatum") {
    state.mode = { kind: "idle" };
    viewer.showBasePlanes(planesWanted());
    renderAll();
    if (m.kind === "pickDatum" && m.id) void rebuild();
  } else if (m.kind === "pickRefs") {
    exitPickRefs();
  } else if (holeModeActive() || state.mode.kind === "holePick") {
    exitHolePlace(true);
  }
}

/** What Esc can close, as layers of the one Esc stack; Esc closes the one opened last. Listed from the lowest: of
 * layers that open together, the one listed later closes first. */
function setupEscape(): void {
  const part = (f: () => boolean) => () => !asm.active && f();
  for (const l of asm.escLayers()) escLayer(l);
  escLayer({
    id: "part-selection",
    under: ["guide", "shapes", "print"],
    open: part(() => state.mode.kind === "idle" && (state.sel.length > 0 || !!state.selFeature)),
    close: () => {
      if (dropFresh()) return;
      if (state.sel.length) {
        state.sel = [];
        viewer.setSelection([]);
        renderStatus();
      } else selectFeature(null);
    },
  });
  escLayer({
    id: "part-mode",
    open: part(() => state.mode.kind !== "idle"),
    close: () => {
      if (state.mode.kind === "sketch") {
        constrainOpen = false;
        if (!sketcher.cancel()) finishSketch(true, true);
        renderBanner();
      } else cancelMode();
    },
  });
  escLayer({ id: "guide", open: part(() => !!guide), close: () => { guide = null; renderInspector(); } });
  escLayer({ id: "shapes", open: part(() => shapesOpen), close: () => toggleShapes(false) });
  escLayer({ id: "print", open: part(() => !!printPanel), close: () => printPanel?.close() });
  escLayer({ id: "section", open: () => !!section, close: () => toggleSection(false) });
  // Render is a way of drawing the model, not a panel: Esc leaves it on, and the Render button or Shift+R turns it off.
  escLayer({ id: "analyze", open: () => (asm.active ? asmAnalyze.active : analyze.active), close: () => toggleAnalyze(false) });
  escLayer({ id: "measure", open: () => measure.active, close: () => void (measure.escape() || toggleMeasure(false)) });
  escLayer({ id: "tour", open: () => !!tour, close: () => tour?.close() });
  escLayer({ id: "menu", open: () => !$("menu").hidden, close: () => closeMenu() });
  escLayer({ id: "help", open: () => !!document.getElementById("help"), close: () => toggleHelp(false) });
  escLayer({ id: "settings", open: settingsOpen, close: () => toggleSettings(false) });
  watchEsc();
}

function setupKeyboard(): void {
  setupEscape();
  window.addEventListener("keydown", (ev) => {
    const t = ev.target as HTMLElement;
    // A check box holds no text: keys pressed after a click on one are shortcuts, not typing. A text field keeps its own
    // undo and redo. A menu in focus takes letters and arrows to choose an entry; Esc still closes the panel.
    const field = !!t && ((t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox") || t.tagName === "TEXTAREA" || t.isContentEditable);
    const typing = field || (t?.tagName === "SELECT" && ev.key !== "Escape");
    const mod = ev.metaKey || ev.ctrlKey;
    const key = ev.key.toLowerCase();
    if (mod && (key === "z" || key === "y")) {
      if (field) return;
      ev.preventDefault();
      if (key === "y" || ev.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && key === "s") {
      ev.preventDefault();
      void saveDocument(ev.shiftKey);
      return;
    }
    if (mod && key === "o") {
      ev.preventDefault();
      $("fileinput").click();
      return;
    }
    // ⌘K: the command palette, from anywhere, even a field.
    if (mod && key === "k" && !ev.shiftKey && !ev.altKey) {
      ev.preventDefault();
      openPalette(true);
      return;
    }
    // ⌘, : the Settings sheet; Esc closes the sheet even from one of its fields.
    if (mod && key === "," && !ev.shiftKey && !ev.altKey) {
      ev.preventDefault();
      toggleSettings();
      return;
    }
    if (ev.key === "Escape" && settingsOpen()) return void toggleSettings(false);
    // Ctrl+Tab and Ctrl+Shift+Tab go through the tabs.
    if (ev.ctrlKey && ev.key === "Tab") {
      ev.preventDefault();
      runCommand(ev.shiftKey ? "previous-tab" : "next-tab", undefined);
      return;
    }
    if (typing || mod) return;
    if (ev.key === "?") return void toggleHelp();
    // Esc closes the panel, tool or mode opened last (escstack.ts), in a part and in an assembly alike.
    if (ev.key === "Escape") return void escape();
    if (asm.active) {
      if (keyElsewhere(ev) || inspectKey(ev)) return;
      if (key === "0") viewer.view("iso");
      else if (key === "1") viewer.view("front");
      else if (key === "2") viewer.view("top");
      else if (key === "3") viewer.view("right");
      else if (!asmAnalyze.active) asm.key(ev);
      return;
    }
    const m = state.mode;
    if (m.kind === "sketch") {
      const tools: Record<string, SketchTool> = { v: "select", r: "rect", t: "crect", c: "circle", q: "ellipse", o: "slot", w: "text", l: "poly", s: "spline", k: "trim", u: "extend", b: "split", y: "project", d: "dim" };
      for (const c of CONSTRAINT_KEYS) if (c.key) tools[c.key.toLowerCase()] = c.tool;
      // While a line is being drawn, A makes the next segment a tangent arc.
      if (key === "a" && sketcher.toggleArc()) return;
      if (key === "x") {
        sketcher.toggleConstruction();
        renderBanner();
        renderInspector();
        return;
      }
      if (tools[key]) sketcher.setTool(tools[key]);
      else if (ev.key === "Enter") {
        // Enter first completes a polygon in progress; a second Enter finishes the sketch.
        if (sketcher.drawing) {
          // Enter closes the outline; Shift+Enter ends the chain open, as a path.
          if (ev.shiftKey) sketcher.finishOpen();
          else sketcher.finishPoly();
          sketcher.cancel();
          sketcher.setTool("poly");
        } else finishSketch(true, true);
      } else if (ev.key === "Delete" || ev.key === "Backspace") sketcher.deleteSelected();
      return;
    }
    if (m.kind === "pickRefs" && ev.key === "Enter") {
      exitPickRefs();
      return;
    }
    if (m.kind === "holePlace" && ev.key === "Enter") {
      exitHolePlace();
      return;
    }
    // The keys of the tools wait while a step is open (a pick, a hole being placed): the status line says so.
    const bound = bindingOf(ev);
    if (m.kind !== "idle" && bound?.part) return void toast("Finish or cancel the current step first (Enter or Esc)");
    if (keyElsewhere(ev) || inspectKey(ev)) return;
    const partTools: Record<string, () => void> = {
      Profile: () => toolSketch(),
      Extrude: () => toolExtrude("add"),
      "Extrude as a cut": () => toolExtrude("cut"),
      Fillet: () => toolEdgeFeature("fillet"),
      Hole: () => toolHole(),
      "Push/Pull": () => toolPushPull(),
      "Move/Copy bodies": () => toolMove(),
    };
    if (bound?.part === "Measure" && m.kind === "idle") toggleMeasure();
    else if (ev.key === " ") {
      ev.preventDefault();
      viewer.fit();
    } else if (key === "0") viewer.view("iso");
    else if (key === "1") viewer.view("front");
    else if (key === "2") viewer.view("top");
    else if (key === "3") viewer.view("right");
    else if (m.kind === "idle") {
      const tool = bound?.part ? partTools[bound.part] : undefined;
      if (tool) {
        if (measure.active) toggleMeasure(false);
        if (analyze.active) toggleAnalyze(false);
        tool();
      }
      else if ((ev.key === "Delete" || ev.key === "Backspace") && state.selFeature && !featureFromFace) deleteFeature(state.selFeature); // a feature opened by a click on a face is deleted from its panel
    }
  });
}

// ---------- start ----------

function renderAll(): void {
  renderFileButtons();
  // Reference planes and axes: hidden in an assembly and while a profile is drawn; the one that is open is lit.
  viewer.showDatums(!asm.active && state.mode.kind !== "sketch");
  const open = featureById(state.selFeature);
  viewer.setDatumLit(open && (open.type === "plane" || open.type === "axis") ? open.id : null);
  document.getElementById("measurebtn")?.classList.toggle("on", measure.active);
  if (!studyingAssembly() && asmAnalyze.active) asmAnalyze.stop();
  document.getElementById("analyzebtn")?.classList.toggle("on", (studyingAssembly() ? asmAnalyze : analyze).active);
  if (asm.active) return asm.render();
  document.querySelector("#left .panel-title")!.textContent = twodInView() ? "Layers" : "Features";
  renderHistoryButtons();
  renderToolbar();
  renderBanner();
  renderTree();
  paramCount = -1;
  renderParams();
  renderConfigRow();
  renderInspector();
  renderPartInfo();
  renderStatus();
  renderOverlay();
}

const LEFT_FOLD_KEY = "mill-left-fold";
/** Folds the left panel (the feature list) to a narrow strip, or opens it again; the choice is kept for the next session. */
function foldLeft(on: boolean): void {
  $("app").classList.toggle("leftfolded", on);
  const b = $("leftfold");
  b.title = on ? "Show the feature list" : "Hide the feature list";
  b.setAttribute("aria-label", b.title);
  localStorage.setItem(LEFT_FOLD_KEY, on ? "1" : "0");
}

const LEFT_WIDTH_KEY = "mill-left-width";
/** The width of the left panel, in pixels, kept within reach of the view; null for the width it starts at. */
function setLeftWidth(px: number | null): void {
  const app = $("app");
  if (px === null) app.style.removeProperty("--leftw");
  else app.style.setProperty("--leftw", `${Math.round(Math.min(Math.max(px, 180), Math.max(180, window.innerWidth * 0.6)))}px`);
}

/** A drag on the right edge of the left panel makes it wider or narrower; the width is kept for the next session. */
function setupLeftGrip(): void {
  const g = $("leftgrip");
  const saved = Number(localStorage.getItem(LEFT_WIDTH_KEY));
  if (saved > 0) setLeftWidth(saved);
  g.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    g.setPointerCapture(ev.pointerId);
    // The panel sits 10 px in from the left of its column (#left's margin): the column ends at the pointer.
    const x0 = ev.clientX - $("left").getBoundingClientRect().right;
    $("app").classList.add("leftsizing");
    const move = (e: PointerEvent) => setLeftWidth(e.clientX - x0);
    const up = () => {
      g.removeEventListener("pointermove", move);
      g.removeEventListener("pointerup", up);
      g.removeEventListener("pointercancel", up);
      $("app").classList.remove("leftsizing");
      const w = parseFloat($("app").style.getPropertyValue("--leftw"));
      if (w) localStorage.setItem(LEFT_WIDTH_KEY, String(w));
    };
    g.addEventListener("pointermove", move);
    g.addEventListener("pointerup", up);
    g.addEventListener("pointercancel", up);
  });
  g.addEventListener("dblclick", () => {
    localStorage.removeItem(LEFT_WIDTH_KEY);
    setLeftWidth(null);
  });
}

const INSPECTOR_WIDTH_KEY = "mill-inspector-width";
const INSPECTOR_WIDTH = 248;
/** The width of the inspector, in pixels, between 200 px and half the view; null for the width it starts at. */
function setInspectorWidth(px: number | null): void {
  const app = $("app");
  const w = px === null ? INSPECTOR_WIDTH : Math.round(Math.min(Math.max(px, 200), Math.max(200, $("viewport").clientWidth * 0.5)));
  if (px === null) app.style.removeProperty("--inspw");
  else app.style.setProperty("--inspw", `${w}px`);
  viewer.rightExtra = w - INSPECTOR_WIDTH;
}

/**
 * A drag on the left edge of the inspector makes it wider or narrower; the width is kept for the next session. The
 * grip is a sibling of the panel, laid over its left edge whenever the panel is shown or changes size.
 */
/** The parts list and the inspector back to their widths, and the parts list unfolded (Settings > Reset panel sizes). */
export function resetLayout(): void {
  foldLeft(false);
  setLeftWidth(null);
  setInspectorWidth(null);
}

function setupInspectorGrip(): void {
  const g = $("inspgrip");
  const insp = $("inspector");
  const saved = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY));
  if (saved > 0) setInspectorWidth(saved);
  const place = () => {
    const shown = insp.offsetParent !== null && insp.offsetWidth > 0;
    g.hidden = !shown;
    if (!shown) return;
    g.style.left = `${insp.offsetLeft - 3}px`;
    g.style.top = `${insp.offsetTop + 14}px`;
    g.style.height = `${Math.max(0, insp.offsetHeight - 28)}px`;
  };
  new ResizeObserver(place).observe(insp);
  new MutationObserver(place).observe(insp, { attributes: true, attributeFilter: ["class", "style"] });
  g.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    g.setPointerCapture(ev.pointerId);
    const right = insp.getBoundingClientRect().right;
    // The sketch inspector is drawn 40 px wider than the width kept (style.css); the drag moves the edge it shows.
    const extra = insp.offsetWidth - parseFloat(getComputedStyle($("app")).getPropertyValue("--inspw") || String(INSPECTOR_WIDTH));
    $("app").classList.add("inspsizing");
    const move = (e: PointerEvent) => {
      setInspectorWidth(right - e.clientX - extra);
      place();
    };
    const up = () => {
      g.removeEventListener("pointermove", move);
      g.removeEventListener("pointerup", up);
      g.removeEventListener("pointercancel", up);
      $("app").classList.remove("inspsizing");
      const w = parseFloat($("app").style.getPropertyValue("--inspw"));
      if (w) localStorage.setItem(INSPECTOR_WIDTH_KEY, String(w));
    };
    g.addEventListener("pointermove", move);
    g.addEventListener("pointerup", up);
    g.addEventListener("pointercancel", up);
  });
  g.addEventListener("dblclick", () => {
    localStorage.removeItem(INSPECTOR_WIDTH_KEY);
    setInspectorWidth(null);
    place();
  });
}

async function main(): Promise<void> {
  startAssist();
  scrollHint($("inspector"));
  setupViewportEvents();
  setupHandle();
  setupGizmo();
  setupKeyboard();
  renderFileButtons();
  viewer.onCameraChange = () => {
    renderGizmo();
    measure.redraw();
    if (sketcher.active) sketcher.render();
    renderOverlay();
    refreshHover();
  };
  $("leftfold").addEventListener("click", () => foldLeft(!$("app").classList.contains("leftfolded")));
  if (localStorage.getItem(LEFT_FOLD_KEY) === "1") foldLeft(true);
  setupLeftGrip();
  setupInspectorGrip();
  $<HTMLInputElement>("docname").addEventListener("change", (ev) => {
    const v = (ev.target as HTMLInputElement).value.trim() || "Untitled";
    if (asm.active) return asm.rename(v);
    edit(() => (state.doc.name = v));
  });
  $<HTMLInputElement>("docname").addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") (ev.target as HTMLInputElement).blur();
  });
  $<HTMLInputElement>("fileinput").addEventListener("change", (ev) => {
    const input = ev.target as HTMLInputElement;
    // A SolidWorks assembly can be chosen together with its part files (in a browser, where Mill cannot look beside it).
    const chosen = [...(input.files ?? [])];
    const sldasm = chosen.find((f) => /\.sldasm$/i.test(f.name));
    if (sldasm) {
      addToAssembly = false;
      replaceTarget = null;
      void openFile(sldasm, chosen.filter((f) => f !== sldasm));
      input.value = "";
      return;
    }
    const file = input.files?.[0];
    const add = addToAssembly && asm.active;
    const replace = asm.active ? replaceTarget : null;
    addToAssembly = false;
    replaceTarget = null;
    const big = file ? largeStepPath(file) : null;
    if (file && isSldprt(file.name) && (replace || add)) void sldprtToAssembly(file, replace);
    else if (file && replace) void file.text().then((text) => asm.replaceFile(replace, file.name, text, native?.pathOf?.(file) || undefined));
    else if (file && add && big) void asm.addStepFile(file.name, big, file.size);
    else if (file && add) void file.text().then((text) => asm.addFile(file.name, text, native?.pathOf?.(file) || undefined));
    else if (file) void openFile(file);
    input.value = "";
  });
  // A file window closed with no file chosen: the next file opened is opened, not added or put in place of a part.
  $<HTMLInputElement>("fileinput").addEventListener("cancel", () => {
    addToAssembly = false;
    replaceTarget = null;
  });
  window.addEventListener("pointerdown", (ev) => {
    const el = ev.target as HTMLElement;
    // The buttons that open a list close the list themselves, on a second press.
    if (!el.closest("#menu") && !el.closest('[data-tool="Export"], [data-tool="Datum"], #colorsbtn')) closeMenu();
  });
  // Drop a .mill file anywhere to open it.
  window.addEventListener("dragover", (ev) => ev.preventDefault());
  window.addEventListener("drop", (ev) => {
    ev.preventDefault();
    const dropped = [...(ev.dataTransfer?.files ?? [])];
    // A SolidWorks assembly dropped with its part files opens with them.
    const sldasm = dropped.find((f) => /\.sldasm$/i.test(f.name));
    if (sldasm) return void openFile(sldasm, dropped.filter((f) => f !== sldasm));
    const file = ev.dataTransfer?.files?.[0];
    // A SolidWorks drawing is not read: openFile says so, also over an assembly.
    if (file && /\.slddrw$/i.test(file.name)) return void openFile(file);
    // A part or STEP file dropped on an assembly is added to the assembly; an assembly file is opened.
    const big = file ? largeStepPath(file) : null;
    if (file && /\.millasm$/i.test(file.name)) void openFile(file);
    else if (file && asm.active && /\.(csv|txt)$/i.test(file.name)) void file.text().then((text) => asm.importPartsList(file.name, text));
    else if (file && asm.active && isSldprt(file.name)) void sldprtToAssembly(file, null);
    else if (file && asm.active && big) void asm.addStepFile(file.name, big, file.size);
    else if (file && asm.active) void file.text().then((text) => (isAssemblyText(text) ? openText(file.name, text) : void asm.addFile(file.name, text, native?.pathOf?.(file) || undefined)));
    else if (file) void openFile(file);
  });

  const testStart = new URLSearchParams(location.search).has("empty");
  let lastSaved: string | null = null;
  native?.onCommand(runCommand);
  if (native?.setExportState) setInterval(syncExportMenu, 250);
  try {
    const saved = await recall(AUTOSAVE_KEY);
    if (saved && testStart) {
      state.doc = parseDocument(saved); // tests carry a part across a reload
    } else if (saved) {
      // Every launch opens an empty part. The part from the last session is kept aside (File > Reopen Last Session).
      lastSaved = saved;
    }
  } catch {
    state.doc = emptyDocument();
  }
  $<HTMLInputElement>("docname").value = state.doc.name;
  if ((state.doc.units as string) !== "in") state.doc.units = "mm";
  state.savedJson = docText(state.doc);
  setLengthUnit(state.doc.units);
  native?.setUnits?.(state.doc.units);
  native?.setIdentifyHoles?.(identifyHolesOnImport());
  native?.setMiddleRolls?.(viewer.middleRolls);
  renderFileButtons();
  renderTabs();
  viewer.view("iso", false);
  renderAll();
  renderGizmo();

  await kernel.init();
  native?.log?.("note", kernel.native ? "kernel: native" : `kernel: WebAssembly${kernel.nativeProblem ? ` (the native kernel did not load: ${kernel.nativeProblem})` : ""}`);
  if (native?.log) {
    let gpu = "WebGL";
    try {
      const gl = viewer.renderer.getContext();
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      gpu = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    } catch {
      /* the name of the graphics stays unknown */
    }
    native.log("note", viewer.blind ? "3D graphics: WebGL did not start, so the view is empty" : `3D graphics: ${gpu}`);
  }
  // Every launch starts with an empty part. The part of the last session is kept aside if it holds work (File > Reopen
  // Last Session). (Tests ask for the old part after a reload with ?empty in the address.)
  if (!testStart) await keepLastSession(lastSaved);
  state.ready = true;
  $("loading").classList.add("done");
  if (state.doc.twod) {
    // A 2D design carried across a reload (tests): the profile editor opens on it.
    state.result = null;
    enterTwoD();
  } else {
    await rebuild();
    viewer.view("iso", false);
  }
  renderAll();
  if (state.result?.mesh) viewer.fit();
  native?.log?.("ready");
}

/**
 * Keeps the documents of the last session that hold work, for File > Reopen Last Session: the tab that was in view
 * (the autosave) and the tabs put aside. The autosaves of the tabs put aside are then let go.
 */
async function keepLastSession(saved: string | null): Promise<void> {
  const order: string[] = (() => {
    try {
      return JSON.parse(localStorage.getItem(TAB_ORDER_KEY) ?? "[]");
    } catch {
      return [];
    }
  })();
  const rank = (key: string) => (order.indexOf(key.slice(TAB_AUTOSAVE.length)) + order.length + 1) % (order.length + 1);
  const keys = keysWith(TAB_AUTOSAVE).sort((a, b) => rank(a) - rank(b));
  const aside = (await Promise.all(keys.map((k) => recall(k)))).filter((t): t is string => t !== null);
  const sample = await fetch("default-part.mill").then((r) => (r.ok ? r.text() : "")).catch(() => "");
  const work = (text: string): boolean => {
    try {
      if (isAssemblyText(text)) return parseAssembly(text).instances.length > 0;
      const was = parseDocument(text);
      if (!was.features.length || (was.twod && !shapesOf(was).profiles.length)) return false;
      // The sample plate as an earlier version of Mill opened it at launch, unchanged, is not work to keep.
      return !sample || JSON.stringify(was.features) !== JSON.stringify(parseDocument(sample).features);
    } catch {
      return false; // an unreadable document is not worth keeping
    }
  };
  const kept = [...aside, ...(saved !== null ? [saved] : [])].filter(work);
  if (kept.length) {
    keep(LAST_SESSION_KEY, kept[kept.length - 1]);
    if (kept.length > 1) keep(LAST_TABS_KEY, JSON.stringify(kept.slice(0, -1)));
    else forget(LAST_TABS_KEY);
  }
  for (const k of keys) forget(k);
  forget(TAB_ORDER_KEY);
}

/** File > Reopen Last Session: the documents of the last session, each in a tab, with the tab that was in view last. */
async function reopenLastSession(): Promise<void> {
  const saved = await recall(LAST_SESSION_KEY);
  if (!saved) return void toast("There is no part from an earlier session");
  let more: string[] = [];
  try {
    more = JSON.parse((await recall(LAST_TABS_KEY)) ?? "[]");
  } catch {
    /* the tabs put aside are lost; the tab in view still opens */
  }
  let failed = "";
  for (const text of [...more, saved]) {
    try {
      if (isAssemblyText(text)) {
        const { doc, notes } = readMillAssembly(text);
        await inNewTab(() => asm.start(doc, { saved: false }));
        if (notes.length) failed = `${notes.join(". ")}.`;
      } else {
        const doc = parseDocument(text);
        await inNewTab(() => {
          setDocument(doc, { fit: true });
          state.savedJson = ""; // the work of the last session is in no file
          updateTitle();
        });
      }
    } catch (err: any) {
      failed = String(err?.message ?? err);
    }
  }
  if (failed) toast(failed, 4000);
}

/**
 * Open an example that ships with the app (public/examples, src/examples.ts) in a tab of its own. The example has no
 * file, so Save asks where to put the copy and the example itself is never written over.
 */
async function openExample(file: string): Promise<void> {
  const ex = EXAMPLES.find((e) => e.file === file);
  if (!ex) return;
  if (state.mode.kind === "sketch") finishSketch(false);
  try {
    const r = await fetch(`examples/${ex.file}`);
    if (!r.ok) throw new Error(`The example ${ex.label} is missing from the app`);
    const text = await r.text();
    // An example assembly opens as unchanged, as the example part does: closing it untouched asks nothing.
    if (isAssemblyText(text)) await inNewTab(() => asm.start(readMillAssembly(text).doc, { filePath: null, saved: true }));
    else openText(ex.file, text, null);
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  }
}

/** Open the part that ships with the app (public/default-part.mill). */
async function loadDefaultPart(announce = true, before?: (text: string) => void): Promise<void> {
  try {
    const r = await fetch("default-part.mill");
    if (!r.ok) throw new Error("The default part is missing from the app");
    const text = await r.text();
    before?.(text); // while the part of the last session is still in storage
    setDocument(parseDocument(text), { fit: true });
    startDoc = state.doc;
  } catch (err: any) {
    if (announce) toast(String(err?.message ?? err), 4000);
  }
}

const asm = new AssemblyUI({
  viewer,
  kernel,
  measuring: () => measure.active,
  toggleMeasure: () => toggleMeasure(),
  measureHint: () => measure.hint(),
  toast,
  tb,
  currentPart: () => state.doc,
  loadPart: (doc, view) => setDocument(doc, { inAssembly: true, view }),
  openPartTab: (partId) => void openPartTab(partId),
  partMenu: openPartMenu,
  groupMenu: openGroupMenu,
  placementsMenu: openPlacementsMenu,
  listMenu: openListMenu,
  settlePart: () => {
    if (state.mode.kind === "sketch") finishSketch(true);
    else if (state.mode.kind !== "idle") cancelMode();
  },
  refresh: () => renderAll(),
  changed: () => autosave(),
  inspected: () => renderPanel(),
  saveAs,
  readFile: native?.read ? (path) => native.read!(path) : undefined,
  writeFile: native?.read ? async (path, text) => (await native.save({ defaultName: path, data: text, filters: [], filePath: path })) !== null : undefined,
  chooseStep: native?.chooseStep ? (title) => native.chooseStep!(title) : undefined,
  writeShared: native?.saveShared ? (defaultName, text, refs) => native.saveShared!({ defaultName, text, refs }) : undefined,
  chooseFiles: () => {
    const fromFile = () => {
      addToAssembly = true;
      $("fileinput").click();
    };
    // Parts that are open in other tabs can be added directly; a copy goes into the assembly.
    const open = partsInOtherTabs();
    const menu = $("menu");
    menu.innerHTML = "";
    const entry = (label: string, note: string, run: () => void) => h("button", { title: note, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
    menu.append(
      entry("From a file…", "A Mill part or a STEP file", fromFile),
      entry("By part number…", "A McMaster-Carr or Thorlabs part: the vendor's page opens, and the STEP file downloaded there is added", () => setTimeout(partNumberMenu, 0)),
    );
    if (open.length) menu.append(h("hr"));
    for (const p of open) menu.append(entry(p.name, "A part open in a tab", () => void asm.addDocument(JSON.parse(JSON.stringify(p.doc)) as PartDocument, `${p.name} (tab)`).then(() => toast(`Added ${p.name}`))));
    const r0 = (document.querySelector('#tools [data-tool="Add Part"]') as HTMLElement).getBoundingClientRect();
    menu.hidden = false;
    menu.style.top = `${r0.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(r0.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  },
  write: async (defaultName, text, filePath, kind) => {
    if (native) return native.save({ defaultName, data: text, filters: [{ name: kind?.name ?? "Mill assembly", extensions: [kind?.ext ?? "millasm"] }], filePath: filePath ?? undefined });
    download(defaultName, text, "application/json");
    return "";
  },
});

// The analysis of an assembly by finite elements (feasmui.ts).
const asmAnalyze = new AsmAnalyzeTool({
  viewer,
  host: $("viewport"),
  kernel,
  asm: asm.studyHooks(),
  saveMovie,
  baseName: () => (asm.asm?.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly",
  onChange: () => {
    document.getElementById("analyzebtn")?.classList.toggle("on", asmAnalyze.active);
  },
});

// Hooks for automated tests and debugging from the console.
(window as any).mill = {
  asm,
  drawingMeta: () => drawingMeta(),
  tabs: {
    list: () => tabs.map((t) => ({ id: t.id, kind: t.id === activeTab ? (asm.open ? "assembly" : "part") : t.kind, name: t.id === activeTab ? (asm.open ? asm.asm!.name : state.doc.name) : t.name, active: t.id === activeTab })),
    show: switchTab,
    close: closeTab,
    openPart: openPartTab,
    partMenu: openPartMenu,
    links: () => tabs.map((t) => (t.link ? { tab: t.id, part: t.link.part, owner: t.link.tab } : null)),
    settled: () => switching,
  },
  store: { settled },
  edit,
  holes: { find: findHoles, found: () => foundHoles, makeEditable: makeHolesEditable, fill: (hs: RecognizedHole[]) => makeHolesEditable(hs, true) },
  assist: { toggle: toggleAssist, setAsk: setAssistAsk },
  state,
  viewer,
  kernel,
  sketcher,
  COLORS,
  rebuild,
  rebuildCount: () => rebuildCount,
  setDocument,
  runCommand,
  exportFile,
  drawing: { open: openDrawing },
  twod: { newDesign: newTwoD, active: twodActive, layers: twodLayers, sync: syncTwoD, makePart, openDxf: openDxfAsTwoD, moveSelection: twodMoveSelection },
  tour: { start: startTour, jump: (i: number) => tour?.jump(i), index: () => tour?.index ?? null, tabs: () => ({ part: tourPart, assembly: tourAsm }), pace: (f: number) => setTourPace(f) },
  section: { toggle: toggleSection, set: setSection, get: () => section },
  quickRender: { toggle: toggleQuickRender, on: () => viewer.quickRender, shadow: toggleShadow },
  print: { toggle: togglePrint, open: () => !!printPanel },
  params: { toggle: toggleParams, shown: () => paramsShown },
  palette: { open: openPalette, entries: paletteEntries, score: matchScore },
  settings: { open: toggleSettings },
  esc: { order: escOrder, sync: escSync },
  measure: {
    toggle: toggleMeasure,
    active: () => measure.active,
    pick: (ref: Parameters<MeasureTool["pick"]>[0]) => measure.pick(ref),
    pickAt: (x: number, y: number) => measure.clickAt(x, y),
    refAt: (x: number, y: number) => measure.refAt(x, y),
    clear: () => measure.clear(),
    result: () => measure.result(),
    aids: () => measure.aids,
    mode: () => measure.mode,
  },
  analyze: {
    toggle: toggleAnalyze,
    active: () => analyze.active,
    face: (id: number, role: Parameters<AnalyzeTool["toggleFace"]>[1]) => analyze.toggleFace(id, role),
    set: (o: Parameters<AnalyzeTool["set"]>[0]) => analyze.set(o),
    solve: () => analyze.solve(),
    edit: () => analyze.edit(),
    state: () => analyze.state(),
    movie: (o?: { modes?: number; seconds?: number }) => analyze.movie(o),
    // The analysis of the assembly in view.
    asm: {
      active: () => asmAnalyze.active,
      parts: () => asmAnalyze.partRoles(),
      face: (inst: string, faceId: number, role: Parameters<AsmAnalyzeTool["toggleFace"]>[1]) => {
        const face = asm.studyHooks().face(inst, faceId);
        if (!face) throw new Error(`no face ${faceId} on ${inst}`);
        asmAnalyze.faceOn(inst, face, role);
      },
      set: (o: Parameters<AsmAnalyzeTool["set"]>[0]) => asmAnalyze.set(o),
      solve: () => asmAnalyze.solve(),
      edit: () => asmAnalyze.edit(),
      state: () => asmAnalyze.state(),
      movie: (o?: { modes?: number; seconds?: number }) => asmAnalyze.movie(o),
    },
  },
  order: { move: moveRow, rollback: () => rollbackUpTo() ?? null, setRollback: setRollback },
  actions: { toolSketch, startSketch, finishSketch, toolExtrude, toolEdgeFeature, toolShell, toolDraft, toolMove, runCommand, toolHole, enterHolePlace, toolPattern, toolMirror, toolCombine, toolDeleteBodies, toolSplitBody, toolRevolve, toolRib, editSketch, selectFeature, deleteFeature, undo, redo, enterPickRefs, exitPickRefs },
};

void main();

// ---------- for the modules split from app.ts ----------

/** Keep the shapes on screen as the state of the profile, for the Undo of the profile. */
function keepSketchState(): void {
  sketcherSnapshot = sketcher.state();
}

/** Close the guide card of a tool. */
function clearGuide(): void {
  guide = null;
}

/** Mark the selected feature as made from a face of the part (the status line then says so). */
function setFeatureFromFace(on: boolean): void {
  featureFromFace = on;
}

export {
  $,
  FEATURE_ICON,
  PROFILE_FOR,
  activeTab,
  addFeature,
  asm,
  autosave,
  cancelMode,
  clearGuide,
  closeShapes,
  closeTab,
  saveAllAndClose,
  docBuilt,
  drawingMeta,
  dropExpr,
  edgeSig,
  edit,
  editSketch,
  endLiveEdit,
  enterSketch,
  faceSig,
  featureById,
  featureOfFace,
  features,
  fieldRefs,
  finishSketch,
  flatView,
  focusField,
  foldLeft,
  guide,
  importSettled,
  inNewTab,
  indexOf,
  insertAtBar,
  keepSketchState,
  kernel,
  layOnGround,
  loadDefaultPart,
  openExample,
  measure,
  analyze,
  native,
  newAssembly,
  newDocument,
  openDrawing,
  openDxfAsTwoD,
  openFlat,
  openText,
  paramVars,
  paramsShown,
  partChanged,
  partDiag,
  placeRollback,
  pushUndo,
  rebuild,
  redo,
  refsToSelection,
  renderAll,
  renderBanner,
  renderHistoryButtons,
  renderPartInfo,
  renderStatus,
  renderTree,
  reopenLastSession,
  restore,
  rollback,
  safeName,
  saveAs,
  saveDocument,
  section,
  sectionRange,
  selectFeature,
  selectedEdges,
  selectedFaces,
  setDocument,
  setFeatureFromFace,
  setRollback,
  setSection,
  setUnits,
  shapesOpen,
  shapesState,
  showGuide,
  shownFaceSig,
  shownFrameOf,
  shownMove,
  sketcher,
  sketcherSnapshot,
  startSketch,
  state,
  switchTab,
  syncInspector,
  tabs,
  toast,
  toggleFlatView,
  toggleHelp,
  toggleMeasure,
  toggleAnalyze,
  toggleParams,
  toggleQuickRender,
  toggleSection,
  toggleShadow,
  toggleShapes,
  toolSketch,
  undo,
  viewer,
};
export type { ExprSlot, Mode, Then };
