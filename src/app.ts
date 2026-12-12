// Mill application: state, toolbar, feature tree, inspector, and the modes of the viewport.
import { forget, keep, keysWith, recall, settled } from "./store.ts";
import { AssemblyUI, HARDWARE_SET, assemblyFromPart, stepPart } from "./asmui.ts";
import type { AsmSession } from "./asmui.ts";
import { bulkPlacer, emptyAssembly, isAssemblyText, parseAssembly, partOf, readMillAssembly } from "./assembly.ts";
import { fileKey, partFiles, placements, readAssembly } from "./sldprt/assembly.ts";
import type { SwComponent } from "./sldprt/assembly.ts";
import type { AsmInstance } from "./assembly.ts";
import { hardwareFamily, sizeForBore } from "./hardware.ts";
import type { HardwareKind } from "./hardware.ts";
import { ALL_MATERIALS, MAGNETISM_LABEL } from "./materials.ts";
import { inertiaTables, principal, scaledTensor } from "./massprops.ts";
import { assemblySystemPrompt, parseAsmReply } from "./asmassist.ts";
import { FINISHES, lookOf } from "./looks.ts";
import { magnetSwitch, materialGroups } from "./materialmenu.ts";
import { importOutlines, outlineKind } from "./outlines.ts";
import { openPrintPanel } from "./printui.ts";
import type { PrintPanel } from "./printui.ts";
import { Kernel } from "./kernel.ts";
import { Viewer, COLORS } from "./viewer.ts";
import { MOVIE_DEFAULTS, MOVIE_FPS, SWEEP_ENDS, makeMovie } from "./movie.ts";
import { helixGeom, helixPolyline } from "./helix.ts";
import type { MovieKind, MovieSettings, SweepFrom, SweepMode } from "./movie.ts";
import type { Sel, Section } from "./viewer.ts";
import { Sketcher, fmt } from "./sketcher.ts";
import { mirrorProfile, offsetProfile, patternProfiles } from "./sketchops.ts";
import type { SketchState, SketchTool } from "./sketcher.ts";
import { hasValue, kindOf, solvedProfiles } from "./sketchdims.ts";
import { dimText, kindLabel, shapeName } from "./dimtext.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "./engine.ts";
import { matchEdges, matchFace } from "./match.ts";
import type {
  AxisRef,
  BasePlane,
  DrawingSettings,
  EdgeSig,
  ExtrudeFeature,
  FaceSig,
  FilletMark,
  FilletPoint,
  Feature,
  Frame,
  HelixFeature,
  HoleFeature,
  HoleFit,
  HoleKind,
  PartDocument,
  Place,
  PlaneFeature,
  PlaneRef,
  Profile,
  SketchDim,
  SketchFeature,
  V2,
  V3,
} from "./model.ts";
import {
  add,
  cross,
  dist,
  dot,
  emptyDocument,
  frameOf,
  newId,
  nextName,
  profileArea,
  profileDepths,
  profileLoops,
  profileOutline,
  scale,
  sub,
  toLocal,
  toWorld,
  bulgeArc,
  pathChains,
  builtShapes,
  sweepSpine,
  edgeInPlane,
  faceFrame,
  withFrameX,
  baseFrame,
  projectEdge,
  placeDir,
  placeFrame,
  placePoint,
  unplaceDir,
  unplacePoint,
} from "./model.ts";
import { download, evalLength, evalNumber, exprNames, fmtArea, fmtLen, fmtLenUnit, fmtNum, fmtVolume, getLengthUnit, h, ICONS, revealRow, scrollHint, setLengthUnit } from "./util.ts";
import type { LengthUnit } from "./util.ts";
import { newShapesState, renderShapesPanel } from "./shapesui.ts";
import { earlierText, fileData, firstSentence, partBrief, runAssist } from "./assist.ts";
import type { Turn } from "./assist.ts";
import { groupHoles } from "./recognized.ts";
import { identifyHoles as cutsToHoles, standardSize as holeSize } from "./cutholes.ts";
import { groundOf } from "./ground.ts";
import type { RecognizedHole } from "./recognized.ts";
import { refKey } from "./refkey.ts";
import { to3MF, toGLB, toOBJ, toPLY } from "./meshexport.ts";
import { applyParams, evalParams, hasExprs, nameProblem, paramUses, renameParam, SHAPE_KEYS } from "./params.ts";
import { addConfig, removeConfig, syncConfig, useConfig } from "./configs.ts";
import { MeasureTool } from "./measure.ts";
import type { Ref as MeasureRef } from "./measure.ts";
import { openDrawingDialog } from "./drawingui.ts";
import { openFlatDialog } from "./flatui.ts";
import { openTour } from "./tutorial.ts";
import type { ShowKit, Tour, TourStep } from "./tutorial.ts";
import { canMove, featureBlocks, moveBlock, moveFeature } from "./order.ts";
import type { FeatureBlock } from "./order.ts";
import { HATCH_DEFAULT, HATCH_MAX_LINES, minHatchSpacing, regionLoops, shapeHatch } from "./twodhatch.ts";
import { LAYER_COLORS, emptyTwoD, TWOD_ID, TWOD_NAME, addLayer, layerById, makePartFeatures, moveToLayer, parseTwoD, partToTwod, removeLayer, renameLayer, serializeTwoD, shapesOf, sheetOf, twodFromDXF, twodSheet, twodSheetToDXF, twodToDXF, twodToPDF, twodToPart, twodToSVG } from "./twod.ts";
import type { Layer, TwoDSheet } from "./model.ts";
import { partProblem, SCALES, SHEETS, scaleLabel } from "./model.ts";
import { applyHoleNumbers, chamferNotes, defaultHole, HOLE_STANDARDS, holeNotes, holeNumbers, INSERT_SOURCE, INSERTS, insertOf, sizeOf, standardOf } from "./holes.ts";

/**
 * What a new sketch becomes when finished: an extrude or a cut, a revolve, or (for a profile started from the guide of
 * Loft, Sweep or Sheet) a plain profile, after which that tool runs again.
 */
type Then = "add" | "cut" | "revolve" | ProfileFor;
/** A tool that is built from profiles drawn first. */
type ProfileFor = "loft" | "sweep" | "sheet";
const PROFILE_FOR: Record<string, ProfileFor> = { Loft: "loft", Sweep: "sweep", "Sheet metal": "sheet" };
const profileFor = (then: Then | undefined): then is ProfileFor => then === "loft" || then === "sweep" || then === "sheet";

type Mode =
  | { kind: "idle" }
  | { kind: "pickPlane"; then?: Then }
  | { kind: "sketch"; id: string; isNew: boolean; plane: PlaneRef; then?: Then; undo: string[]; redo: string[] }
  | { kind: "pickRefs"; id: string; isNew?: boolean; slot?: "along" }
  /** Waiting for a click on a flat face: for the holes of the Hole tool, or (with `then`) for Push/Pull or Orient. */
  | { kind: "holePick"; then?: "pushpull" | "orient" }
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
  /** Tells the Export menu of the menu bar which list applies (part or assembly) and which exports can be made now. */
  setExportState?(st: { assembly: boolean; on: string[]; check: boolean; com: boolean; match: boolean; part: boolean; twod?: boolean }): void;
  /** A line for the log of the launch (kind "note"), or "ready" once the window has finished starting. */
  log?(kind: "note" | "ready", text?: string): void;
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
  state.undo.push(JSON.stringify(state.doc));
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
  state.redo.push(JSON.stringify(state.doc));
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
  state.undo.push(JSON.stringify(state.doc));
  restore(next);
}

function restore(json: string): void {
  state.doc = JSON.parse(json);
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
  if (m.kind === "pickRefs") return indexOf(m.id);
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
async function rebuild(): Promise<void> {
  if (!state.ready || asm.active || twodInView()) return;
  const doc = state.doc;
  const res = await kernel.rebuild(features(), viewUpTo());
  // A build that ends after a switch to another tab belongs to the part left behind, which builds again when shown.
  if (!res || state.doc !== doc || asm.active || twodInView()) return;
  rebuildCount++;
  const hadBody = !!state.result?.mesh;
  state.result = res;
  if (hadBody !== !!res.mesh) renderToolbar(); // tools that need a solid switch on or off
  if (res.names && adoptNames(res.names)) autosave(); // references saved without a name now carry one
  if (res.externals && adoptExternals(res.externals)) autosave(); // projected edges moved with the part
  viewer.setPartLook(state.doc.material || state.doc.finish ? lookOf(state.doc.material?.name, state.doc.finish) : null);
  viewer.setResult(res, { ghost: state.mode.kind === "sketch" });
  if (flatView && state.mode.kind !== "sketch") void showFlatView();
  viewer.placeBasePlanes(res.view ?? []);
  showDatumsOf(res);
  printPanel?.refresh();
  // Keep only selections that still exist; in reference-picking mode re-derive them from the feature.
  if (state.mode.kind === "pickRefs" || state.mode.kind === "holePlace") {
    state.sel = refsToSelection(featureById(state.mode.id));
  } else {
    state.sel = state.sel.filter((s) => (s.kind === "face" ? viewer.faceMeta(s.id) : viewer.edgeMeta(s.id)));
  }
  viewer.setSelection(state.sel);
  measure.onRebuild();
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

function refsToSelection(f: Feature | undefined): Sel[] {
  const res = state.result;
  if (!f || !res) return [];
  if (f.type === "fillet" || f.type === "chamfer") {
    return matchEdges(res.edges, f.edges.map(shownEdgeSig), partDiag())
      .filter((i) => i >= 0)
      .map((i) => ({ kind: "edge", id: res.edges[i].id }) as Sel);
  }
  if (f.type === "extrude") {
    const i = f.upTo ? matchFace(res.faces, shownFaceSig(f.upTo)) : -1;
    return i >= 0 ? [{ kind: "face", id: res.faces[i].id }] : [];
  }
  if (f.type === "hole") {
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

let toastTimer = 0;
/** A short message at the bottom of the view; an empty message takes the message away. */
function toast(msg: string, ms = 2600): void {
  const el = $("toast");
  if (!msg) {
    clearTimeout(toastTimer);
    return void el.classList.remove("show");
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), ms);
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
    const pattern = all.find((f) => f.type === "pattern" && f.source === id);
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
    } else {
      const op = m.then === "cut" ? "cut" : "add";
      made = {
        id: newId("ex"),
        type: "extrude",
        name: nextName(features(), op === "cut" ? "Cut" : "Extrude"),
        sketch: sk.id,
        distance: defaultDistance(profiles),
        op: hasBody ? op : "add",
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


// ---------- 2D designs ----------
// A 2D design is held as a document with one sketch feature (twod.ts). While the tab is in view the profile editor
// stays open on the XY plane, seen from above: its undo history is the history of the design. The layers live in
// `sketcher.extra` while the editor is open, so that undo restores them with the shapes.

/** The tab in view holds a 2D design. */
const twodInView = (): boolean => !asm.open && !!state.doc.twod;
/** The profile editor is open on the 2D design in view. */
const twodActive = (): boolean => twodInView() && state.mode.kind === "sketch" && state.mode.id === TWOD_ID;

interface TwoDLive {
  layers: Layer[];
  current: string;
}
const twodLive = (): TwoDLive => (twodActive() ? (sketcher.extra as TwoDLive) : { layers: state.doc.twod?.layers ?? [], current: state.doc.twod?.current ?? "" });
const twodLayers = (): Layer[] => twodLive().layers;

/** Copy the shapes and the layers of the editor into the document. */
function syncTwoD(): void {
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
function twodRestored(): void {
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
  sketcherSnapshot = sketcher.state();
  syncTwoD();
  autosave();
  sketcher.render();
  renderAll();
}

/** Put the shape picked in the view on a layer. */
function twodMoveSelection(id: string): void {
  const i = sketcher.selected;
  if (i === null) return void toast("Pick a shape first");
  twodEdit(() => moveToLayer(sketcher.profiles, [i], id));
}

/** Open the profile editor on the design in view. */
function enterTwoD(): void {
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
  sketcherSnapshot = sketcher.state();
}

/** Close the profile editor on a 2D design, keeping what was drawn in the document and the history for the tab. */
function leaveTwoD(): void {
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
function twodEdited(): boolean {
  return shapesOf(state.doc).profiles.length > 0 && partChanged();
}

/** A new, empty 2D design in a tab of its own. */
function newTwoD(): void {
  const units = getLengthUnit();
  void inNewTab(() => setDocument({ ...twodToPart(emptyTwoD()), units }));
}

function defaultDistance(profiles: Profile[]): number {
  const a = Math.max(...profiles.filter((p) => !p.construction).map(profileArea), 1);
  const size = Math.sqrt(a);
  const nice = [1, 2, 5, 10, 20, 25, 50, 100];
  const target = size / 3;
  return nice.reduce((best, v) => (Math.abs(v - target) < Math.abs(best - target) ? v : best), 10);
}

function unusedSketch(): SketchFeature | undefined {
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  return [...features()].reverse().find((f) => f.type === "sketch" && !used.has(f.id)) as SketchFeature | undefined;
}

/** Loft: a solid through the unused profiles that hold one closed shape each, in the order they were drawn. */
function toolLoft(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  const free = features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id) && builtShapes(solvedProfiles(f)).shapes.length === 1);
  if (free.length < 2) {
    showGuide({
      icon: "loft",
      title: "Loft",
      lines: [
        "A loft is one solid through two or more profiles that lie on different planes.",
        free.length === 1 ? `This part has one profile a loft can use (${free[0].name}). One more is needed.` : "This part has no profile a loft can use yet.",
        "1. Click Profile and draw the first profile: one closed shape.",
        "2. Click Profile again and draw the next profile on another plane, such as a reference plane or a face. The loft is built when two profiles are ready.",
      ],
    });
    return;
  }
  addFeature({ id: newId("lf"), type: "loft", name: nextName(features(), "Loft"), sketches: free.map((sk) => sk.id), op: "add" });
}

/**
 * Sweep: carry the closed shapes of one profile along the path drawn in another. The path is the selected
 * profile or helix, or else the newest profile with an open chain of lines and arcs, or else a helix that nothing
 * sweeps along; the cross-section is the newest other profile with a closed shape.
 */
function toolSweep(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  const free = features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id)).reverse();
  const spineOf = (sk: SketchFeature) => sweepSpine(solvedProfiles(sk));
  const sf = featureById(state.selFeature);
  // A helix that nothing sweeps along yet is the path.
  const helixPath = sf?.type === "helix" ? sf : features().filter((f): f is HelixFeature => f.type === "helix" && !features().some((g) => g.type === "sweep" && g.path === f.id)).reverse()[0];
  let path: { id: string; name: string } | undefined = sf?.type === "helix" ? sf : sf?.type === "sketch" && typeof spineOf(sf) !== "string" ? sf : free.find((sk) => { const sp = spineOf(sk); return typeof sp !== "string" && !sp.closed; });
  // With no open chain anywhere, the older of two closed profiles is taken as the path (a circle makes a ring).
  if (!path && helixPath && free.length >= 1) path = helixPath;
  if (!path && free.length >= 2) path = [...free].reverse().find((sk) => typeof spineOf(sk) !== "string");
  const section = free.find((sk) => sk.id !== path?.id && builtShapes(solvedProfiles(sk)).shapes.length > 0);
  if (!path || !section) {
    showGuide({
      icon: "sweep",
      title: "Sweep",
      lines: [
        "A sweep carries a cross-section along a path.",
        path ? `The path is there (${path.name}). The cross-section is needed next.` : section ? "A cross-section is there. The path is needed next." : "This part has no path and no cross-section yet.",
        "1. Click Profile and draw the path: lines and arcs, ended with Shift+Enter, or one circle for a ring.",
        "2. Click Profile again and draw the cross-section where the path starts, on a plane that the path leaves squarely. The sweep is built when both are ready.",
      ],
    });
    return;
  }
  addFeature({ id: newId("sw"), type: "sweep", name: nextName(features(), "Sweep"), sketch: section.id, path: path.id, op: "add" });
}

/**
 * Helix: the path of a sweep, turning about the center of a circle. The circle is in the selected profile, or else
 * in the newest unused profile that holds one.
 */
function toolHelix(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  const circleOf = (sk: SketchFeature) => sk.profiles.find((p): p is Extract<Profile, { type: "circle" }> => p.type === "circle" && !p.external);
  const sf = featureById(state.selFeature);
  const sk = sf?.type === "sketch" && circleOf(sf) ? sf : features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id) && !!circleOf(f)).reverse()[0];
  if (!sk) {
    showGuide({
      icon: "helix",
      title: "Helix",
      lines: [
        "A helix is the path of a sweep for a spring or a thread. It turns about the center of a circle.",
        "1. Click Profile and draw one circle, on the plane the helix starts from.",
        "2. Click Datum > Helix. Then draw the cross-section where the helix starts and click Sweep.",
      ],
    });
    return;
  }
  const r = circleOf(sk)!.r;
  addFeature({ id: newId("hx"), type: "helix", name: nextName(features(), "Helix"), sketch: sk.id, pitch: Math.max(0.1, +(r / 2).toPrecision(2)), turns: 5 });
}

/**
 * Sheet metal: a sheet bent along an open chain of lines, or a flat plate from a closed shape. The profile is the
 * selected one, or else the newest unused profile with an open chain, or else the newest with a closed shape.
 */
function toolSheet(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  const free = features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id)).reverse();
  const chainOf = (sk: SketchFeature) => {
    const sp = sweepSpine(solvedProfiles(sk));
    return typeof sp !== "string" && !sp.closed ? sp.pts : null;
  };
  const sf = featureById(state.selFeature);
  const sk = sf?.type === "sketch" ? sf : (free.find((g) => chainOf(g)) ?? free.find((g) => builtShapes(solvedProfiles(g)).shapes.length > 0));
  if (!sk) {
    showGuide({
      icon: "sheet",
      title: "Sheet metal",
      lines: [
        "A sheet metal part is bent along a chain of lines, or cut flat from a closed shape.",
        "1. Click Profile and draw the profile: lines ended with Shift+Enter for a bent sheet, or a closed shape for a flat plate. The sheet is built when the profile is finished.",
      ],
    });
    return;
  }
  // The width of a bent sheet starts near half the size of the chain.
  const pts = chainOf(sk) ?? [];
  const size = pts.length ? Math.max(...[0, 1].map((k) => Math.max(...pts.map((q) => q[k])) - Math.min(...pts.map((q) => q[k])))) : 40;
  const width = [5, 10, 20, 25, 30, 40, 50, 100, 200, 500].reduce((best, v) => (Math.abs(v - size / 2) < Math.abs(best - size / 2) ? v : best), 20);
  addFeature({ id: newId("sm"), type: "sheet", name: nextName(features(), "Sheet"), sketch: sk.id, thickness: 2, radius: 2, width, kFactor: 0.44 });
  setTimeout(() => focusField(["thickness"]), 30);
}

/** A profile for a sketched bend or a sheet cut: the selected one, or the newest one not used yet that holds `wanted`. */
function sheetProfile(wanted: (sk: SketchFeature) => boolean): SketchFeature | undefined {
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "loft" ? f.sketches : [])));
  const sf = featureById(state.selFeature);
  if (sf?.type === "sketch" && wanted(sf)) return sf;
  return features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id) && wanted(f)).reverse()[0];
}

function toolEdgeFlange(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Edge Flange", lines: ["An edge flange needs a sheet metal part.", "1. Click Sheet and make the base flange.", "2. Click Edge Flange, then a straight outer edge of the sheet."] });
    return;
  }
  const picked = selectedEdges().filter((e) => e.type === "LINE");
  const f: Feature = { id: newId("ef"), type: "edgeflange", name: nextName(features(), "Edge Flange"), edge: picked.length ? edgeSig(picked[0]) : { m: [0, 0, 0], d: [1, 0, 0], type: "LINE", len: 0 }, angle: 90, length: 20, position: "inside" };
  addFeature(f);
  if (!picked.length) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["angle"]), 30);
}

function toolMiterFlange(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Miter Flange", lines: ["A miter flange needs a sheet metal part.", "1. Click Sheet and make the base flange.", "2. Click Miter Flange, then the straight outer edges in order, each meeting the next at a corner."] });
    return;
  }
  const picked = selectedEdges().filter((e) => e.type === "LINE");
  const f: Feature = { id: newId("mf"), type: "miterflange", name: nextName(features(), "Miter Flange"), edges: picked.map((e) => edgeSig(e)), angle: 90, length: 20, position: "inside" };
  addFeature(f);
  if (picked.length < 2) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["angle"]), 30);
}

function toolSketchBend(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Sketched Bend", lines: ["A sketched bend needs a sheet metal part.", "1. Click Sheet and make the base flange."] });
    return;
  }
  const sk = sheetProfile((g) => solvedProfiles(g).some((p) => !p.construction && (p.type === "path" ? p.segs.length > 0 : p.type === "poly")));
  if (!sk) {
    showGuide({ icon: "sheet", title: "Sketched Bend", lines: ["A sketched bend is a line across a flat panel.", "1. Click Profile, pick a flat face of the sheet and draw one line across it.", "2. Click Sketched Bend."] });
    return;
  }
  addFeature({ id: newId("sb"), type: "sketchbend", name: nextName(features(), "Sketched Bend"), sketch: sk.id, angle: 90, side: 1 });
  setTimeout(() => focusField(["angle"]), 30);
}

function toolHem(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Hem", lines: ["A hem needs a sheet metal part.", "1. Click Sheet and make the base flange.", "2. Click Hem, then a straight outer edge of the sheet."] });
    return;
  }
  const picked = selectedEdges().filter((e) => e.type === "LINE");
  const f: Feature = { id: newId("hm"), type: "hem", name: nextName(features(), "Hem"), edge: picked.length ? edgeSig(picked[0]) : { m: [0, 0, 0], d: [1, 0, 0], type: "LINE", len: 0 }, kind: "closed", length: 8, gap: 1 };
  addFeature(f);
  if (!picked.length) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["length"]), 30);
}

function toolJog(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Jog", lines: ["A jog needs a sheet metal part.", "1. Click Sheet and make the base flange."] });
    return;
  }
  const sk = sheetProfile((g) => solvedProfiles(g).some((p) => !p.construction && (p.type === "path" ? p.segs.length > 0 : p.type === "poly")));
  if (!sk) {
    showGuide({ icon: "sheet", title: "Jog", lines: ["A jog is made along a line across a flat panel.", "1. Click Profile, pick a flat face of the sheet and draw one line across it.", "2. Click Jog."] });
    return;
  }
  addFeature({ id: newId("jg"), type: "jog", name: nextName(features(), "Jog"), sketch: sk.id, angle: 90, side: 1, offset: 10 });
  setTimeout(() => focusField(["offset"]), 30);
}

function toolCorner(): void {
  if (state.mode.kind !== "idle") return;
  const flanges = features().filter((f) => f.type === "edgeflange" && !f.suppressed);
  if (flanges.length < 2) {
    showGuide({ icon: "sheet", title: "Corner", lines: ["A corner joins two edge flanges that meet at a corner of the sheet.", "1. Click Edge Flange and make the first flange.", "2. Make the second flange on the next edge, as far as the corner.", "3. Click Corner."] });
    return;
  }
  const sel = featureById(state.selFeature);
  const a = sel?.type === "edgeflange" ? sel : flanges[flanges.length - 2];
  const b = flanges.filter((f) => f.id !== a.id).reverse()[0];
  addFeature({ id: newId("co"), type: "corner", name: nextName(features(), "Corner"), a: a.id, b: b.id, relief: "rect", close: "gap", gap: 0 });
  setTimeout(() => focusField(["gap"]), 30);
}

function toolSheetCut(): void {
  if (state.mode.kind !== "idle") return;
  if (!features().some((f) => f.type === "sheet" && !f.suppressed)) {
    showGuide({ icon: "sheet", title: "Sheet Cut", lines: ["A sheet cut needs a sheet metal part.", "1. Click Sheet and make the base flange."] });
    return;
  }
  const sk = sheetProfile((g) => builtShapes(solvedProfiles(g)).shapes.length > 0);
  if (!sk) {
    showGuide({ icon: "sheet", title: "Sheet Cut", lines: ["A sheet cut takes the closed shapes of a profile drawn on a flat face of the sheet.", "1. Click Profile, pick a flat face of the sheet and draw the shapes.", "2. Click Sheet Cut."] });
    return;
  }
  addFeature({ id: newId("sc"), type: "sheetcut", name: nextName(features(), "Sheet Cut"), sketch: sk.id });
}

function toolExtrude(op: "add" | "cut"): void {
  if (state.mode.kind !== "idle") return;
  const sf = featureById(state.selFeature);
  const sk = sf?.type === "sketch" ? sf : unusedSketch();
  if (sk) {
    addFeature({
      id: newId("ex"),
      type: "extrude",
      name: nextName(features(), op === "cut" ? "Cut" : "Extrude"),
      sketch: sk.id,
      distance: defaultDistance(sk.profiles),
      op: state.result?.mesh ? op : "add",
    });
    setTimeout(() => focusField(["distance"]), 30);
    return;
  }
  toolSketch(op);
}

function toolRevolve(): void {
  if (state.mode.kind !== "idle") return;
  const sf = featureById(state.selFeature);
  const sk = sf?.type === "sketch" ? sf : unusedSketch();
  if (!sk) {
    // No sketch yet: draw one, and revolve it when the sketch is finished.
    toolSketch("revolve");
    return;
  }
  addFeature({ id: newId("rv"), type: "revolve", name: nextName(features(), "Revolve"), sketch: sk.id, axis: "y", angle: 360, op: "add" });
}

function toolEdgeFeature(type: "fillet" | "chamfer"): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const edges = selectedEdges();
  const shortest = Math.min(...(state.result.edges.filter((e) => !e.seam).map((e) => e.len) ?? [10]), partDiag());
  const size = Math.max(0.5, Math.min(Math.round(shortest / 5), 5)) || 1;
  const base = { id: newId(type === "fillet" ? "fl" : "ch"), name: nextName(features(), type === "fillet" ? "Fillet" : "Chamfer"), edges: edges.map(edgeSig) };
  const f: Feature = type === "fillet" ? { ...base, type: "fillet", radius: size } : { ...base, type: "chamfer", distance: size };
  addFeature(f);
  if (!edges.length) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["radius", "distance"]), 30);
}

function toolShell(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const faces = selectedFaces().filter((f) => f.planar);
  const f: Feature = { id: newId("sh"), type: "shell", name: nextName(features(), "Shell"), thickness: 2, faces: faces.map(faceSig) };
  addFeature(f);
  if (!faces.length) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["thickness"]), 30);
}

function toolDraft(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const faces = selectedFaces();
  const f: Feature = { id: newId("dr"), type: "draft", name: nextName(features(), "Draft"), faces: faces.map(faceSig), neutral: { kind: "base", name: "XY" }, angle: 2 };
  addFeature(f);
  if (!faces.length) enterPickRefs(f.id, true);
  else setTimeout(() => focusField(["angle"]), 30);
}

function toolMove(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const f: Feature = { id: newId("mv"), type: "move", name: nextName(features(), "Move/Copy"), dx: 0, dy: 0, dz: 0, angle: 0, axis: "z" };
  addFresh(f);
  setTimeout(() => focusField(["dx"]), 30);
}

/**
 * A feature that a tool of one click (Pattern, Mirror, Move/Copy) has just made. Escape before any other change takes
 * the feature back, as Escape leaves the tools that ask for a pick with nothing added.
 */
let fresh: { id: string; depth: number } | null = null;
function addFresh(f: Feature): void {
  addFeature(f);
  fresh = { id: f.id, depth: state.undo.length };
}
/** Escape on a feature just made by a tool of one click: the feature is taken back. Returns false if there is none. */
function dropFresh(): boolean {
  const f = fresh && state.selFeature === fresh.id && state.undo.length === fresh.depth ? featureById(fresh.id) : null;
  fresh = null;
  if (!f) return false;
  undo();
  toast(`${f.name} was not kept`, 2400);
  return true;
}

function toolPattern(): void {
  if (state.mode.kind !== "idle") return;
  const sf = featureById(state.selFeature);
  const src =
    sf && (sf.type === "extrude" || sf.type === "revolve" || sf.type === "sweep" || sf.type === "loft" || sf.type === "hole")
      ? sf
      : [...features()].reverse().find((f) => f.type === "extrude" || f.type === "revolve" || f.type === "sweep" || f.type === "loft" || f.type === "hole");
  if (!src) {
    toast("Select an extrude, cut or hole to pattern");
    return;
  }
  addFresh({ id: newId("pt"), type: "pattern", name: nextName(features(), "Pattern"), source: src.id, kind: "linear", axis: "x", count: 3, spacing: 20 });
}

function toolMirror(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  addFresh({ id: newId("mr"), type: "mirror", name: nextName(features(), "Mirror"), plane: "YZ" });
}

// ---------- reference planes and axes ----------

/** Whether the three base planes are shown: to start a profile or a reference plane on, and in an empty part. */
function planesWanted(): boolean {
  const m = state.mode;
  return m.kind === "pickPlane" || (m.kind === "pickDatum" && (m.slot === "plane" || m.slot === "from")) || (features().length === 0 && m.kind === "idle" && !asm.active);
}

/** A straight or round edge: the edges that stand for a line. */
const lineEdge = (e: EdgeMeta | null | undefined): boolean => !!e && (e.type === "LINE" || e.type === "CIRCLE");

/** The reference planes and axes of a build, drawn in the view. */
function showDatumsOf(res: BuildResult | null): void {
  const list = features()
    .filter((f) => f.type === "plane" || f.type === "axis")
    .map((f) => ({ id: f.id, frame: f.type === "plane" ? res?.frames[f.id] : undefined, line: f.type === "axis" ? res?.axes?.[f.id] : undefined }))
    .filter((d) => d.frame || d.line);
  viewer.setDatums(list, res?.bbox ?? null);
}

/** The reference planes or axes that come before a feature in the list. */
function datumsBefore(f: Feature, type: "plane" | "axis"): Feature[] {
  const list = features();
  return list.slice(0, list.indexOf(f)).filter((g) => g.type === type);
}

/** Whether a feature is built on one of the reference planes or axes in `ids`. */
function usesDatum(f: Feature, ids: Set<string>): boolean {
  const plane = (r: PlaneRef | undefined) => r?.kind === "datum" && ids.has(r.id);
  const axis = (r: AxisRef | undefined) => r?.kind === "datum" && ids.has(r.id);
  if (f.type === "sketch") return plane(f.plane);
  if (f.type === "mirror" || f.type === "pattern" || f.type === "move") return !!f.datum && ids.has(f.datum);
  if (f.type === "plane") return plane(f.from) || axis(f.about);
  if (f.type === "axis") return f.on.kind === "planes" && (plane(f.on.a) || plane(f.on.b));
  return false;
}

/** The name of a plane for a panel. */
function refName(r: PlaneRef): string {
  if (r.kind === "base") return `${r.name} plane`;
  if (r.kind === "datum") return featureById(r.id)?.name ?? "a missing plane";
  return "a face";
}

/** The Datum menu, under the Datum button: a new reference plane or axis. */
function sheetMenu(): void {
  const menu = $("menu");
  if (!menu.hidden && menu.dataset.owner === "sheet") return closeMenu();
  menu.innerHTML = "";
  menu.dataset.owner = "sheet";
  const entry = (label: string, tip: string, run: () => void) => h("button", { title: tip, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  menu.append(
    entry("Sheet", "Bend a sheet along a chain of lines, or make a flat plate from a closed shape. Export > Flat Pattern lays the sheet flat", toolSheet),
    entry("Edge Flange", "A flange on a straight outer edge of the sheet. Click the tool, then the edge", toolEdgeFlange),
    entry("Miter Flange", "Flanges along a chain of edges, with a miter at each corner. Click the tool, then the edges in order", toolMiterFlange),
    entry("Sketched Bend", "Bend the sheet along a line of a profile drawn on a flat face", toolSketchBend),
    entry("Hem", "Fold the edge of the sheet back flat against the panel. Click the tool, then the edge", toolHem),
    entry("Jog", "Two opposite bends along a line of a profile on a flat face, which move the sheet beyond the line up or down", toolJog),
    entry("Corner", "Where two edge flanges meet at a corner: shorten them so that their bends do not overlap, and cut a relief in the panel", toolCorner),
    entry("Sheet Cut", "Cut or drill the sheet square to its face with the shapes of a profile; the cut shows in the flat pattern", toolSheetCut),
    entry(flatView ? "Show Folded" : "Show Flat", "Show the sheet metal part laid flat in the 3D view, or folded again", toggleFlatView),
  );
  const btn = document.querySelector('[data-tool="Sheet"]') as HTMLElement | null;
  const r = btn?.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${(r?.bottom ?? 60) + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(r?.left ?? 8, window.innerWidth - menu.offsetWidth - 8))}px`;
}

function datumMenu(): void {
  const menu = $("menu");
  if (!menu.hidden && menu.dataset.owner === "datum") return closeMenu();
  menu.innerHTML = "";
  menu.dataset.owner = "datum";
  const entry = (label: string, tip: string, run: () => void) => h("button", { title: tip, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  menu.append(
    entry("Plane", "A plane offset from a plane or a flat face, or turned about an edge of the face", toolPlane),
    entry("Axis", "A line along a straight edge, through the center of a round edge, or where two flat faces cross", toolAxis),
    entry("Helix", "A spring or thread path that turns about the center of a circle. Sweep a cross-section along it", toolHelix),
  );
  const btn = document.querySelector('[data-tool="Datum"]') as HTMLElement | null;
  const r = btn?.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${(r?.bottom ?? 60) + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(r?.left ?? 8, window.innerWidth - menu.offsetWidth - 8))}px`;
}

/** A new reference plane: from the selected flat face (turned about a selected edge), or from a plane clicked next. */
function toolPlane(): void {
  if (state.mode.kind !== "idle") return;
  const faces = selectedFaces().filter((f) => f.planar);
  const edges = selectedEdges().filter(lineEdge);
  const open = featureById(state.selFeature);
  const from: PlaneRef | null =
    faces.length === 1 ? { kind: "face", sig: faceSig(faces[0]) } : !faces.length && open?.type === "plane" ? { kind: "datum", id: open.id } : null;
  if (!from) return enterPickDatum("plane");
  addPlane(from, edges.length === 1 ? { kind: "edge", sig: edgeSig(edges[0]) } : undefined);
}

function addPlane(from: PlaneRef, about?: AxisRef): void {
  const f: PlaneFeature = { id: newId("pl"), type: "plane", name: nextName(features(), "Plane"), from, angle: about ? 45 : 0, offset: about ? 0 : 10 };
  if (about) f.about = about;
  addFeature(f);
  setTimeout(() => focusField([about ? "angle" : "offset"]), 30);
}

/** A new reference axis: on the selected edge, where two selected flat faces cross, or on an edge clicked next. */
function toolAxis(): void {
  if (state.mode.kind !== "idle") return;
  const faces = selectedFaces().filter((f) => f.planar);
  const edges = selectedEdges().filter(lineEdge);
  if (edges.length === 1 && !faces.length) return addAxis({ kind: "edge", sig: edgeSig(edges[0]) });
  if (faces.length === 2 && !edges.length) return addAxis({ kind: "planes", a: { kind: "face", sig: faceSig(faces[0]) }, b: { kind: "face", sig: faceSig(faces[1]) } });
  enterPickDatum("axis");
}

function addAxis(on: Extract<Feature, { type: "axis" }>["on"]): void {
  addFeature({ id: newId("ax"), type: "axis", name: nextName(features(), "Axis"), on });
}

/** Wait for a click on a plane, a face or an edge, for a new reference feature or for one slot of feature `id`. */
function enterPickDatum(slot: "plane" | "axis" | "from" | "about" | "on", id?: string): void {
  if (state.mode.kind !== "idle") return;
  state.mode = { kind: "pickDatum", slot, id };
  state.sel = [];
  viewer.setSelection([]);
  if (!id) state.selFeature = null;
  viewer.showBasePlanes(planesWanted());
  renderAll();
  if (id) void rebuild(); // the part as it stands before the feature, to pick on
}

/** The click of a pickDatum mode. */
function pickDatumAt(m: Extract<Mode, { kind: "pickDatum" }>, p: NonNullable<ReturnType<typeof viewer.pick>>): void {
  let plane: PlaneRef | null = null;
  let edge: EdgeSig | null = null;
  if (m.slot === "plane" || m.slot === "from") {
    if (p.kind === "plane") plane = { kind: "base", name: p.name };
    else if (p.kind === "datum" && featureById(p.id)?.type === "plane" && p.id !== m.id) plane = { kind: "datum", id: p.id };
    else if (p.kind === "face") {
      const meta = viewer.faceMeta(p.id);
      if (!meta?.planar && featureById(m.id ?? "")?.type !== "splitbody") return void toast("Pick a flat face, a plane or a reference plane");
      plane = { kind: "face", sig: faceSig(meta!) };
    }
    if (!plane) return;
  } else {
    const meta = p.kind === "edge" ? viewer.edgeMeta(p.id) : null;
    if (!meta || !lineEdge(meta)) return void toast("Pick a straight or round edge");
    edge = edgeSig(meta);
  }
  state.mode = { kind: "idle" };
  viewer.showBasePlanes(planesWanted());
  if (!m.id) {
    if (plane) addPlane(plane);
    else addAxis({ kind: "edge", sig: edge! });
    renderAll();
    return;
  }
  const f = featureById(m.id);
  edit(() => {
    if (f?.type === "plane" && plane) f.from = plane;
    else if (f?.type === "plane" && edge) {
      f.about = { kind: "edge", sig: edge };
      if (!f.angle) f.angle = 45;
    } else if (f?.type === "axis" && edge) f.on = { kind: "edge", sig: edge };
    else if (f?.type === "draft" && plane) f.neutral = plane;
    else if (f?.type === "splitbody" && plane) f.at = plane;
  });
  renderAll();
  void rebuild();
}

/** The button beside a slot of a reference feature that waits for a click in the view; Cancel while waiting. */
function pickButton(id: string, slot: "from" | "about" | "on", tip: string): HTMLElement {
  const m = state.mode;
  const waiting = m.kind === "pickDatum" && m.id === id && m.slot === slot;
  return h("button", { class: "btn pick", title: waiting ? "Stop waiting for a click" : tip, onclick: () => (waiting ? cancelMode() : enterPickDatum(slot, id)) }, waiting ? "Cancel" : "Pick");
}

/** The panel of a reference plane. */
function planeInspector(el: HTMLElement, f: PlaneFeature, set: (obj: any, key: string) => (v: number, phase: "live" | "commit") => void): void {
  // From: the three base planes, the reference planes before this one, or a face (picked in the view).
  const from = h("select", { "data-key": "plane-from" });
  const fromKey = (r: PlaneRef) => (r.kind === "base" ? r.name : r.kind === "datum" ? r.id : "face");
  const fromOpts: [string, string][] = [["XY", "XY plane"], ["XZ", "XZ plane"], ["YZ", "YZ plane"], ...datumsBefore(f, "plane").map((g): [string, string] => [g.id, g.name])];
  if (f.from.kind === "face") fromOpts.push(["face", "Face"]);
  for (const [v, t] of fromOpts) from.append(h("option", { value: v, selected: fromKey(f.from) === v }, t));
  from.addEventListener("change", () => {
    const v = from.value;
    edit(() => (f.from = v === "XY" || v === "XZ" || v === "YZ" ? { kind: "base", name: v } : { kind: "datum", id: v }));
    renderInspector();
  });
  el.append(h("div", { class: "field" }, h("label", {}, "From"), from, pickButton(f.id, "from", "Pick a plane, a flat face or a reference plane in the view")));
  // Turn about: none, the X, Y or Z axis, the reference axes before this plane, or an edge (picked in the view).
  const about = h("select", { "data-key": "plane-about" });
  const aboutKey = (r: AxisRef | undefined) => (!r ? "" : r.kind === "base" ? r.name : r.kind === "datum" ? r.id : "edge");
  const aboutOpts: [string, string][] = [["", "None"], ["x", "X axis"], ["y", "Y axis"], ["z", "Z axis"], ...datumsBefore(f, "axis").map((g): [string, string] => [g.id, g.name])];
  if (f.about?.kind === "edge") aboutOpts.push(["edge", "Edge"]);
  for (const [v, t] of aboutOpts) about.append(h("option", { value: v, selected: aboutKey(f.about) === v }, t));
  about.addEventListener("change", () => {
    const v = about.value;
    edit(() => {
      if (!v) {
        delete f.about;
        f.angle = 0;
      } else {
        f.about = v === "x" || v === "y" || v === "z" ? { kind: "base", name: v } : { kind: "datum", id: v };
        if (!f.angle) f.angle = 45;
      }
    });
    renderInspector();
  });
  el.append(h("div", { class: "field" }, h("label", { title: "The line the plane passes through and turns about" }, "Turn about"), about, pickButton(f.id, "about", "Pick an edge in the view")));
  if (f.about) el.append(numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -360, max: 360, step: 15, slider: [-180, 180] }));
  el.append(numField("offset", "Offset", () => f.offset, set(f, "offset"), { slider: signedSlider(f.offset, 1) }));
}

/** Lay the part on the selected flat face. The long side of the part is turned along X. */
function toolOrient(): void {
  if (state.mode.kind !== "idle") return;
  const res = state.result;
  if (!res?.mesh || !res.bbox) {
    toast("There is no solid yet");
    return;
  }
  const face = selectedFaces().find((f) => f.planar);
  if (!face) {
    state.mode = { kind: "holePick", then: "orient" };
    state.sel = [];
    viewer.setSelection([]);
    renderAll();
    return;
  }
  const f: Feature = { id: newId("or"), type: "orient", name: nextName(features(), "Orient"), face: faceSig(face), spin: 0 };
  addFeature(f);
  // Once the part lies flat, turn the longer side along X (one more build, same undo step).
  void rebuild().then(() => {
    const b = state.result?.bbox;
    const g = featureById(f.id);
    if (!b || !g || g.type !== "orient" || state.result?.errors[f.id]) return;
    if (b.max[1] - b.min[1] > (b.max[0] - b.min[0]) * 1.001) {
      g.spin = 90;
      autosave();
      void rebuild().then(() => viewer.fit());
      renderInspector();
    } else viewer.fit();
  });
}

/** Push or pull the selected flat face. The feature starts at zero distance; the arrow or the field sets the distance. */
function toolPushPull(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const faces = selectedFaces().filter((f) => f.planar);
  if (faces.length !== 1) {
    // No face chosen yet: ask for one, in the same way the Hole tool does.
    state.mode = { kind: "holePick", then: "pushpull" };
    state.sel = [];
    viewer.setSelection([]);
    renderAll();
    return;
  }
  addFeature({ id: newId("pp"), type: "pushpull", name: nextName(features(), "Push/Pull"), face: faceSig(faces[0]), distance: 0 });
  toast("Drag the arrow, or type a distance. Outward adds material, inward removes material", 5200);
}

// ---------- holes found in an imported solid ----------

let foundHoles: { doc: string; groups: { key: string; holes: RecognizedHole[] }[] } | null = null;
let findingHoles = false;

/** Text for one group: "4 × ⌀6 through", "2 × ⌀5.5 through, counterbore ⌀10 × 5.4". */
function holeGroupText(hs: RecognizedHole[]): string {
  const h0 = hs[0];
  let t = `${hs.length} × ⌀${fmtLen(h0.diameter, 3)} ${h0.through ? "through" : `× ${fmtLen(h0.depth, 2)} deep`}`;
  if (h0.cbore) t += `, counterbore ⌀${fmtLen(h0.cbore.diameter, 3)} × ${fmtLen(h0.cbore.depth, 2)}`;
  if (h0.csink) t += `, countersink ⌀${fmtLen(h0.csink.diameter, 2)} at ${fmtNum(h0.csink.angle, 0)}°`;
  return t;
}

async function findHoles(): Promise<void> {
  if (findingHoles || state.mode.kind !== "idle") return;
  findingHoles = true;
  renderInspector();
  try {
    await rebuild(); // the kernel must hold the part as shown
    const all = await kernel.recognizeHoles();
    // Holes made by a feature of this part are already editable: their faces carry the name of the feature.
    const named = new Set((state.result?.faces ?? []).filter((q) => q.name).map((q) => q.id));
    const holes = all.filter((w) => !w.faces.some((id) => named.has(id)));
    foundHoles = { doc: JSON.stringify(features()), groups: groupHoles(holes) };
  } catch (err: any) {
    toast(String(err?.message ?? err), 4000);
  } finally {
    findingHoles = false;
    renderInspector();
  }
}

function foundHolesSection(el: HTMLElement): void {
  const fresh = foundHoles && foundHoles.doc === JSON.stringify(features()) ? foundHoles : null;
  el.append(h("div", { class: "hole-head" }, "Holes in the solid"));
  if (!fresh) {
    el.append(
      h("div", { class: "btnrow" }, h("button", { class: "btn", id: "findholes", disabled: findingHoles, onclick: () => void findHoles() }, findingHoles ? "Finding…" : "Find Holes")),
    );
    return;
  }
  if (!fresh.groups.length) {
    el.append(h("div", { class: "note" }, "No round holes were found."));
    return;
  }
  const total = fresh.groups.reduce((n, g) => n + g.holes.length, 0);
  el.append(h("div", { class: "note" }, `${total} hole${total === 1 ? "" : "s"} in ${fresh.groups.length} size${fresh.groups.length === 1 ? "" : "s"}.`));
  fresh.groups.forEach((g, k) => {
    const ids = new Set(g.holes.flatMap((q) => q.faces));
    const show = (on: boolean) => {
      state.sel = on ? (state.result?.faces ?? []).filter((q) => ids.has(q.id)).map((q) => ({ kind: "face" as const, id: q.id })) : [];
      viewer.setSelection(state.sel);
    };
    el.append(
      h("div", { class: "found-hole", "data-group": String(k), onmouseenter: () => show(true), onmouseleave: () => show(false) },
        h("span", {}, holeGroupText(g.holes)),
        h("button", { class: "btn", title: "Fill these holes and drill the same holes again as a Hole feature whose sizes can be changed", onclick: () => void makeHolesEditable(g.holes) }, "Make Editable"),
        h("button", { class: "btn", "data-act": "fill", title: "Remove these holes. The holes are filled with material", onclick: () => void makeHolesEditable(g.holes, true) }, "Fill")),
    );
  });
}

/**
 * Replace recognized holes by a Hole feature: a plug (a profile of circles on the entry face, extruded into the
 * part) fills them, then a Hole feature drills the same sizes at the same places. The volume must come out the
 * same; if not, the change is undone.
 */
async function makeHolesEditable(holes: RecognizedHole[], fillOnly = false, quiet = false): Promise<boolean> {
  const tell = (text: string, ms?: number): void => void (quiet || toast(text, ms));
  const res = state.result;
  if (!res?.bbox || state.mode.kind !== "idle") return false;
  const h0 = holes[0];
  const diag = partDiag();
  const tol = 1e-5 * diag;
  // The flat face the holes start on: its outward normal looks back along the hole.
  const entry = res.faces
    .filter((q) => q.planar && dot(q.n, h0.dir) < -0.9999 && holes.every((w) => Math.abs(dot(sub(w.at, q.c), q.n)) < tol))
    .sort((a, b) => b.area - a.area)[0];
  if (!entry) {
    tell("These holes do not start on one flat face and cannot be made editable yet", 4500);
    return false;
  }
  const sig = withFrameX(faceSig(entry));
  const frame = faceFrame(sig);
  // The holes were found in the part as shown; the feature list holds them where the features before an Orient are built.
  const positions = holes.map((w) => toLocal(frame, unplacePoint(w.at, shownMove())));
  const rMax = Math.max(h0.diameter, h0.cbore?.diameter ?? 0, h0.csink?.diameter ?? 0) / 2;
  const cskDepth = h0.csink ? (h0.csink.diameter - h0.diameter) / 2 / Math.tan((h0.csink.angle * Math.PI) / 360) : 0;
  const total = h0.depth + (h0.cbore?.depth ?? 0) + cskDepth;
  // A blind hole may end in a drill point; the plug runs on into solid material, where the plug changes nothing. A
  // blind hole with a flat bottom comes back with a flat bottom.
  const flat = !h0.through && !h0.point;
  const plugDepth = h0.through || flat ? total : total + h0.diameter * 0.35;
  const before = res.volume;
  const plugSketch: SketchFeature = { id: newId("sk"), type: "sketch", name: nextName(features(), "Profile"), plane: { kind: "face", sig }, profiles: positions.map((q) => ({ type: "circle", x: q[0], y: q[1], r: rMax })) };
  const plug: Feature = { id: newId("ex"), type: "extrude", name: "Fill holes", sketch: plugSketch.id, distance: plugDepth, op: "add", flip: true };
  const std = HOLE_STANDARDS[0];
  const size = std.sizes.reduce((best, z) => (Math.abs(z.nominal - h0.diameter) < Math.abs(best.nominal - h0.diameter) ? z : best));
  const kind: HoleKind = h0.cbore ? "counterbore" : h0.csink ? "countersink" : "simple";
  const hole: HoleFeature = {
    ...defaultHole(kind, "iso", size.id, "normal"),
    id: newId("ho"), type: "hole", name: nextName(features(), "Hole"), face: sig, positions,
    diameter: h0.diameter, throughAll: h0.through, depth: h0.cbore ? h0.depth + h0.cbore.depth : h0.csink ? total : h0.depth, custom: true,
    ...(flat ? { flatBottom: true } : {}),
    ...(h0.cbore ? { cboreDia: h0.cbore.diameter, cboreDepth: h0.cbore.depth } : {}),
    ...(h0.csink ? { cskDia: h0.csink.diameter, cskAngle: h0.csink.angle } : {}),
  } as HoleFeature;
  if (fillOnly) {
    // Remove the holes: the plug alone, and the part must gain material.
    edit(() => insertAtBar(plugSketch, plug));
    await rebuild();
    const filled = state.result;
    const bad = filled ? [plugSketch.id, plug.id].map((id) => filled.errors[id]).filter(Boolean) : ["no result"];
    if (bad.length || !filled || !(filled.volume > before + 1e-9)) {
      undo();
      tell(bad[0] ?? "The holes could not be filled, so nothing was changed", 5000);
      return false;
    }
    foundHoles = null;
    selectFeature(plug.id);
    tell(`${holes.length} hole${holes.length === 1 ? "" : "s"} filled`);
    return true;
  }
  const drill = async (blind: boolean): Promise<string | null> => {
    edit(() => insertAtBar(plugSketch, plug, hole));
    await rebuild();
    const after = state.result;
    const errs = after ? [plugSketch.id, plug.id, hole.id].map((id) => after.errors[id]).filter(Boolean) : ["no result"];
    const same = after && Math.abs(after.volume - before) <= 2e-4 * Math.max(before, 1) + h0.diameter ** 3 * 0.2 * (blind ? holes.length : 0);
    if (!errs.length && same) return null;
    undo();
    return errs[0] ?? "The drilled holes did not match the holes in the solid, so nothing was changed";
  };
  let failed = await drill(!h0.through && !flat);
  if (failed && h0.through) {
    // A through hole in a wall with more material farther along the same line: Through All would drill on into
    // that material, so the hole stops at the far side of the wall instead (its drill point lies in the air beyond).
    hole.throughAll = false;
    hole.depth = h0.depth;
    failed = await drill(true);
  }
  if (failed) {
    tell(failed, 5000);
    return false;
  }
  foundHoles = null;
  if (!quiet) selectFeature(hole.id);
  tell(`${holes.length} hole${holes.length === 1 ? " is" : "s are"} now a Hole feature`);
  return true;
}

/**
 * Make a cut of circles into Hole features, which take screw sizes, threads, counterbores and countersinks. The holes
 * start on the flat face the profile lies on, run the way the cut runs, as deep as the cut or through all, and take
 * the place of the cut in the list (one Hole for each diameter). The profile goes too, unless another feature uses
 * the profile. A diameter that is the clearance hole of a standard screw takes that size and fit; otherwise the hole
 * keeps the diameter and takes the screw size nearest to the diameter.
 */
async function identifyAsHole(f: ExtrudeFeature): Promise<void> {
  if (state.mode.kind !== "idle" || f.op !== "cut") return;
  const sk = featureById(f.sketch);
  if (sk?.type !== "sketch") return;
  const shapes = sk.profiles.filter((p) => !p.construction);
  if (!shapes.length || shapes.some((p) => p.type !== "circle")) return toast("Only a cut of circles can become a hole. This profile holds other shapes", 5000);
  if (f.symmetric) return toast("A hole runs one way from a face. This cut runs both ways from the profile", 5000);
  const k = indexOf(f.id);
  const users = features().filter((g) => g.id !== f.id && JSON.stringify(g).includes(`"${f.id}"`));
  // The part as built just before the cut, as shown.
  const r = await kernel.rebuild(features(), k);
  void rebuild(); // back to the view as it was
  if (!r?.mesh) return toast("The part could not be built up to this cut. Try again", 4000);
  const frame = r.frames[sk.id];
  if (!frame) return toast("The profile of this cut has an error", 4000);
  const n: V3 = f.flip ? scale(frame.n, -1) : frame.n; // the outward normal of the face the holes start on
  const tol = 1e-5 * Math.max(1, dist(r.bbox!.min, r.bbox!.max));
  const pos = r.mesh.positions;
  const idx = r.mesh.indices;
  const onFace = (faceId: number, p: V3): boolean => {
    const g = r.mesh!.faceGroups.find((q) => q.faceId === faceId);
    if (!g) return false;
    const at = (i: number): V3 => [pos[3 * idx[i]], pos[3 * idx[i] + 1], pos[3 * idx[i] + 2]];
    for (let t = g.start; t < g.start + g.count; t += 3) {
      const [a, b, c] = [at(t), at(t + 1), at(t + 2)];
      // Inside the triangle when the three sub-areas, signed along the normal, are all positive.
      const side = (u: V3, v: V3) => dot(cross(sub(v, u), sub(p, u)), n);
      const area = dot(cross(sub(b, a), sub(c, a)), n);
      const e = -1e-9 * Math.abs(area) - tol * tol;
      if (Math.sign(area) * side(a, b) >= e && Math.sign(area) * side(b, c) >= e && Math.sign(area) * side(c, a) >= e) return true;
    }
    return false;
  };
  const groups = new Map<string, { face: FaceMeta; r: number; at: V3[] }>();
  for (const c of shapes as { x: number; y: number; r: number }[]) {
    const at = toWorld(frame, [c.x, c.y]);
    const face = r.faces.find((q) => q.planar && dot(q.n, n) > 0.9999 && Math.abs(dot(sub(at, q.c), q.n)) < tol && onFace(q.id, at));
    if (!face) return toast("The cut does not start on a flat face of the part, so the cut cannot become a hole", 5000);
    const key = `${face.id}:${c.r.toFixed(6)}`;
    const g = groups.get(key) ?? { face, r: c.r, at: [] };
    g.at.push(at);
    groups.set(key, g);
  }
  if (groups.size > 1 && users.some((g) => g.type === "pattern")) return toast("A pattern repeats this cut, and the cut holds more than one diameter. Make the circles one size first", 5000);
  // Faces and points of the part as shown, moved back to where the features before the cut are built.
  const v = r.view ?? [];
  // Snap away the rounding noise of the turn back, and -0.
  const tidy = (x: number): number => Math.round(x * 1e9) / 1e9 || 0;
  const tidy3 = (p: V3): V3 => [tidy(p[0]), tidy(p[1]), tidy(p[2])];
  const holes: HoleFeature[] = [];
  const named: Feature[] = [...features()];
  for (const g of groups.values()) {
    const sig: FaceSig = withFrameX({ c: tidy3(unplacePoint(g.face.c, v)), n: tidy3(unplaceDir(g.face.n, v)), ...(g.face.name ? { name: g.face.name } : {}) });
    const hf = faceFrame(sig);
    const d = 2 * g.r;
    const std = standardSize(d);
    const hole = {
      ...defaultHole("simple", std.standard, std.size, std.fit),
      id: newId("ho"),
      type: "hole",
      name: nextName(named, "Hole"),
      face: sig,
      positions: g.at.map((p) => toLocal(hf, unplacePoint(p, v)).map(tidy) as V2),
      diameter: d,
      throughAll: !!f.throughAll,
      ...(f.throughAll && f.upToNext ? { upToNext: true } : {}),
      depth: f.distance,
      ...(f.throughAll ? {} : { flatBottom: true }),
      ...(std.exact ? {} : { custom: true }),
    } as HoleFeature;
    holes.push(hole);
    named.push(hole);
  }
  const before = state.result?.volume ?? 0;
  const bar = rollback !== null ? features()[rollback]?.id : undefined;
  const dropSketch = !features().some((g) => g.id !== f.id && g.id !== sk.id && JSON.stringify(g).includes(`"${sk.id}"`));
  edit(() => {
    const list = features();
    list.splice(indexOf(f.id), 1, ...holes);
    if (dropSketch) list.splice(indexOf(sk.id), 1);
    for (const g of list) if (g.type === "pattern" && g.source === f.id) g.source = holes[0].id;
    if (bar !== undefined) rollback = bar === f.id ? indexOf(holes[0].id) : indexOf(bar);
  });
  await rebuild();
  const after = state.result;
  const errs = after ? holes.map((h) => after.errors[h.id]).filter(Boolean) : ["no result"];
  // A blind hole keeps the flat bottom of the cut, so the part keeps its volume.
  if (errs.length || !after || Math.abs(after.volume - before) > 1e-6 * Math.max(before, 1)) {
    undo();
    return toast(errs[0] ?? "The holes did not match the cut, so the cut stays a cut", 5000);
  }
  selectFeature(holes[0].id);
  toast(holes.length === 1 ? `${f.name} is now ${holes[0].name}` : `${f.name} is now ${holes.map((h) => h.name).join(", ")}`);
}

const IDENTIFY_HOLES_KEY = "mill-identify-holes";
/** File > Identify Holes on Import: on unless turned off. */
const identifyHolesOnImport = (): boolean => localStorage.getItem(IDENTIFY_HOLES_KEY) !== "0";

/**
 * Make the cuts of circles in the part into Hole features where the part comes out the same, face for face
 * (cutholes.ts), and the round holes of an imported solid into Hole features (each group of equal holes filled and
 * drilled again, as Make Editable does). Tools > Identify Holes runs it, and so does a part opened from a SolidWorks
 * or STEP file with File > Identify Holes on Import checked. The whole pass is one step of Undo. Returns the names
 * of the cuts that became holes and the number of holes of the solid that became Hole features.
 */
/**
 * On opening a file, the round holes of a solid of more faces than this, or the groups left after this many
 * milliseconds, stay as they are: each group rebuilds the part twice, which takes minutes on a large solid. Tools >
 * Identify Holes converts them all.
 */
const OPENING_HOLE_FACES = 150;
const OPENING_HOLE_MS = 8000;

/** What a pass of Identify Holes changed: the cuts that became holes, and the holes of the solid made Hole features or left. */
type HolesMade = { cuts: string[]; solid: number; left: number };

async function identifyHoles(quiet = false, opening = false): Promise<HolesMade> {
  const none = { cuts: [], solid: 0, left: 0 };
  const say = (text: string, ms = 5000): void => void (quiet || toast(text, ms));
  if (asm.active || state.mode.kind !== "idle") return none;
  if (rollback !== null) return say("Drag the rollback bar to the end of the list first"), none;
  const before = state.result;
  if (!before?.mesh || Object.keys(before.errors).length) return say("Holes are identified in a part that builds without errors"), none;
  const list = features();
  const names = new Map(list.map((g) => [g.id, g.name]));
  if (!quiet) toast("Identifying holes…", 600000);
  const base = state.undo.length;
  let out: Awaited<ReturnType<typeof cutsToHoles>> | null = null;
  let failed = "";
  try {
    out = await holePass(list, before);
  } catch (err: any) {
    failed = `Holes could not be identified: ${err?.message ?? err}`;
  }
  if (out?.made.length) {
    const next = out.list;
    edit(() => features().splice(0, list.length, ...next));
  }
  await rebuild();
  const cuts = (out?.made ?? []).map((m) => names.get(m.cut) ?? m.cut);
  // The round holes of an imported solid, one group of equal holes at a time.
  let solid = 0;
  let left = 0;
  const now = state.result;
  if (features().some((g) => g.type === "import" && !g.suppressed) && now?.mesh && !Object.keys(now.errors).length) {
    try {
      const named = new Set(now.faces.filter((q) => q.name).map((q) => q.id));
      const groups = groupHoles((await kernel.recognizeHoles()).filter((w) => !w.faces.some((id) => named.has(id))));
      const t0 = performance.now();
      const large = opening && now.faces.length > OPENING_HOLE_FACES;
      for (const g of groups) {
        if (large || (opening && performance.now() - t0 > OPENING_HOLE_MS)) left += g.holes.length;
        else if (await makeHolesEditable(g.holes, false, true)) solid += g.holes.length;
      }
    } catch (err: any) {
      failed ||= `Holes could not be identified: ${err?.message ?? err}`;
    }
  }
  // One step of Undo takes back the whole pass.
  if (state.undo.length > base + 1) {
    state.undo.splice(base + 1);
    renderHistoryButtons();
  }
  const parts: string[] = [];
  if (cuts.length) parts.push(`${someNames(cuts)} ${cuts.length === 1 ? "is now a hole" : "are now holes"}`);
  if (solid) parts.push(`${solid} ${solid === 1 ? "hole of the solid is now a Hole feature" : "holes of the solid are now Hole features"}`);
  say(parts.length ? parts.join(". ") : failed || "No cut of circles or round hole could become a Hole feature");
  return { cuts, solid, left };
}

/**
 * The hole pass of cutholes.ts on a list of features that builds as `before`: the part in view, or a part of an
 * assembly as the assembly opens.
 */
async function holePass(list: Feature[], before: BuildResult): Promise<Awaited<ReturnType<typeof cutsToHoles>>> {
  // The frame of a profile on a reference plane comes from a build. Frames are reported where the part ends up, so
  // a build stopped at the first Orient or Move gives them where the features are built, with the moves to undo.
  const stop = list.findIndex((g) => !g.suppressed && (g.type === "orient" || (g.type === "move" && !g.copy)));
  const onDatum = list.some((g) => g.type === "sketch" && g.plane.kind === "datum");
  const early = stop < 0 || !onDatum ? before : await kernel.rebuild(list, stop);
  const view = early?.view ?? [];
  const built = (sk: SketchFeature): Frame | null => {
    if (sk.plane.kind === "face") return faceFrame(sk.plane.sig);
    if (sk.plane.kind === "base") return baseFrame(sk.plane.name, sk.plane.offset ?? 0);
    const fr = early?.frames[sk.id];
    if (!fr || (stop >= 0 && list.findIndex((g) => g.id === sk.id) >= stop)) return null;
    return { o: unplacePoint(fr.o, view), x: unplaceDir(fr.x, view), y: unplaceDir(fr.y, view), n: unplaceDir(fr.n, view) };
  };
  return cutsToHoles(list, before, built, (l) => kernel.rebuild(l), getLengthUnit() === "in");
}

/** File > Identify Holes on Import for a part of an assembly: the cuts of the part that became holes. */
async function partHoles(doc: PartDocument): Promise<number> {
  try {
    const before = await kernel.rebuild(doc.features);
    if (!before?.mesh || Object.keys(before.errors).length) return 0;
    const out = await holePass(doc.features, before);
    if (out.made.length) doc.features = out.list;
    return out.made.length;
  } catch {
    return 0;
  }
}

/** The screw size of a round hole, inch sizes first where lengths show in inches. */
const standardSize = (d: number) => holeSize(d, getLengthUnit() === "in");

// ---------- Hole tool ----------

const HOLE_GRID_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 500];
let holeCursor: V2 | null = null;

const holeModeActive = (): boolean => (state.mode.kind === "holePick" && !state.mode.then) || state.mode.kind === "holePlace";

/** Pick a face (or use the selected flat face), then click points on it. */
function toolHole(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const sf = featureById(state.selFeature);
  if (sf?.type === "hole") {
    enterHolePlace(sf.id);
    return;
  }
  const faces = selectedFaces().filter((f) => f.planar);
  if (faces.length === 1) {
    startHoles(faceSig(faces[0]));
    return;
  }
  state.mode = { kind: "holePick" };
  state.sel = [];
  viewer.setSelection([]);
  renderAll();
}

function startHoles(face: FaceSig): void {
  face = withFrameX(face);
  const prev = [...features()].reverse().find((g): g is HoleFeature => g.type === "hole");
  const f: HoleFeature = {
    id: newId("ho"),
    type: "hole",
    name: nextName(features(), "Hole"),
    face,
    positions: [],
    ...defaultHole(prev?.kind ?? "simple", prev?.standard ?? "iso", prev?.size ?? "M4", prev?.fit ?? "normal"),
  };
  state.mode = { kind: "idle" };
  addFeature(f);
  enterHolePlace(f.id);
}

function enterHolePlace(id: string): void {
  const f = featureById(id);
  if (f?.type !== "hole") return;
  state.mode = { kind: "holePlace", id };
  state.selFeature = id;
  holeCursor = null;
  const frame = holeFrameOf(f);
  viewer.setSketchGrid(frame, 10, Math.max(200, partDiag() * 2));
  state.sel = refsToSelection(f);
  viewer.setSelection(state.sel);
  viewer.setHover(null);
  renderAll();
}

function leaveHoleMode(): void {
  state.mode = { kind: "idle" };
  holeCursor = null;
  viewer.setSketchGrid(null);
  state.sel = [];
  viewer.setSelection([]);
}

/** Done (keeps the feature) or cancel (drops a feature with no holes). */
function exitHolePlace(drop = false): void {
  const m = state.mode;
  if (m.kind === "holePick") {
    state.mode = { kind: "idle" };
    renderAll();
    return;
  }
  if (m.kind !== "holePlace") return;
  const f = featureById(m.id);
  leaveHoleMode();
  if (drop && f?.type === "hole" && !f.positions.length) deleteFeature(f.id);
  renderAll();
  void rebuild();
}

/** The face frame of a hole feature, from the face that the signature matches now. */
function holeFrameOf(f: HoleFeature): Frame {
  // The plane the holes were made on, as built (moved with the part by any later Orient).
  const built = state.result?.frames[f.id];
  if (built) return built;
  const faces = state.result?.faces ?? [];
  const i = matchFace(faces, shownFaceSig(f.face));
  const sig = i >= 0 ? faceSig(faces[i]) : f.face;
  return placeFrame(frameOf({ kind: "face", sig: { c: sig.c, n: sig.n, x: f.face.x } }), shownMove());
}

/** A cursor position on the face plane, snapped to edge points, circle centers, holes and the grid. */
function holeSnap(raw: V2, frame: Frame, f: HoleFeature, free: boolean): V2 {
  if (free) return raw;
  const ppu = viewer.pixelsPerUnit();
  const reach = 9 / ppu;
  const onPlane = (p: V3) => Math.abs(dot(sub(p, frame.o), frame.n)) < 1e-4;
  const pts: V2[] = [[0, 0], ...f.positions];
  for (const e of state.result?.edges ?? []) {
    if (e.seam || !onPlane(e.a) || !onPlane(e.b)) continue;
    if (e.type === "CIRCLE" && dist(e.a, e.b) < 1e-7) pts.push(toLocal(frame, scale(add(e.a, e.m), 0.5)));
    else {
      pts.push(toLocal(frame, e.a), toLocal(frame, e.b));
      if (e.type === "LINE") pts.push(toLocal(frame, e.m));
    }
  }
  let best: V2 | null = null;
  let bestD = reach;
  for (const q of pts) {
    const d = Math.hypot(q[0] - raw[0], q[1] - raw[1]);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  if (best) return [best[0], best[1]];
  const step = HOLE_GRID_STEPS.find((s) => s * ppu >= 5) ?? 1000;
  return [Math.round(raw[0] / step) * step, Math.round(raw[1] / step) * step];
}

/** The snapped point under a mouse event, or null when the pointer is not over the hole face. */
function holePoint(ev: { clientX: number; clientY: number; metaKey: boolean; ctrlKey: boolean }, f: HoleFeature): V2 | null {
  const frame = holeFrameOf(f);
  const p = viewer.pick(ev.clientX, ev.clientY, { faces: true });
  if (!p || p.kind !== "face") return null;
  const meta = viewer.faceMeta(p.id);
  if (!meta?.planar || dot(meta.n, frame.n) < 0.999 || Math.abs(dot(sub(meta.c, frame.o), frame.n)) > 1e-3) return null;
  const raw = viewer.rayToPlane(ev.clientX, ev.clientY, frame);
  return raw ? holeSnap(raw, frame, f, ev.metaKey || ev.ctrlKey) : null;
}

function holeClick(ev: PointerEvent, id: string): void {
  const f = featureById(id);
  if (f?.type !== "hole") return;
  const at = holePoint(ev, f);
  if (!at) {
    toast("Click on the highlighted face");
    return;
  }
  if (f.positions.some((q) => Math.hypot(q[0] - at[0], q[1] - at[1]) < 1e-6)) return;
  edit(() => f.positions.push(at));
  renderInspector();
  renderBanner();
}

/** Crosses and rings for the holes of a feature, plus the preview under the cursor. */
function holeMarks(f: HoleFeature, cursor: V2 | null): string {
  const frame = holeFrameOf(f);
  const ring = (c: V2, r: number, cls: string) => {
    const pts = profileOutline({ type: "circle", x: c[0], y: c[1], r }, 40).map((q, i) => {
      const s = viewer.project(toWorld(frame, q));
      return `${i ? "L" : "M"}${s[0].toFixed(1)} ${s[1].toFixed(1)}`;
    });
    return `<path class="${cls}" d="${pts.join("")}Z"/>`;
  };
  const cross = (c: V2, cls: string) => {
    const a = viewer.project(toWorld(frame, c));
    return `<path class="${cls}" d="M${a[0] - 5} ${a[1]}H${a[0] + 5}M${a[0]} ${a[1] - 5}V${a[1] + 5}"/>`;
  };
  const outer = f.kind === "counterbore" ? f.cboreDia : f.kind === "countersink" ? f.cskDia : undefined;
  let out = "";
  for (const c of f.positions) out += ring(c, f.diameter / 2, "hole-ring") + (outer ? ring(c, outer / 2, "hole-ring thin") : "") + cross(c, "hole-cross");
  if (cursor) out += ring(cursor, (outer ?? f.diameter) / 2, "hole-ring ghost") + cross(cursor, "hole-cross ghost");
  return out;
}

function holeInspector(el: HTMLElement, f: HoleFeature, m: Mode): void {
  const std = standardOf(f.standard);
  const size = sizeOf(f.standard, f.size);
  /** Change a choice, then refill every number from the standard size. */
  const refill = (patch: Partial<HoleFeature>, reset = false) => {
    edit(() => {
      const wasTapped = f.kind === "tapped";
      const wasInsert = f.kind === "insert";
      const wasSize = f.size;
      Object.assign(f, patch);
      // The size list differs between the standards and between screws and inserts: keep the nearest thread.
      const nominal = (wasInsert ? insertOf(std.id, wasSize) : size).nominal;
      const nearest = <T extends { id: string; nominal: number }>(list: T[]): string => (list.find((z) => z.id === f.size && !patch.standard) ?? list.reduce((best, z) => (Math.abs(z.nominal - nominal) < Math.abs(best.nominal - nominal) ? z : best))).id;
      if (!patch.size && (patch.standard || patch.kind)) f.size = f.kind === "insert" ? nearest(INSERTS[f.standard === "inch" ? "inch" : "iso"]) : nearest(standardOf(f.standard).sizes);
      const keep = !reset && !wasTapped && !wasInsert && f.kind !== "tapped" && f.kind !== "insert" && !patch.size && !patch.standard ? { throughAll: f.throughAll, depth: f.depth } : undefined;
      applyHoleNumbers(f, holeNumbers(f.kind, f.standard, f.size, f.fit, keep));
      // The numbers follow the standard again, so the expressions behind the numbers go (a kept depth keeps its own).
      for (const k of ["diameter", "depth", "cboreDia", "cboreDepth", "cskDia", "cskAngle", "threadDepth"]) if (!(keep && k === "depth")) dropExpr(f, k);
    });
    renderInspector();
  };
  const num = (key: "diameter" | "depth" | "cboreDia" | "cboreDepth" | "cskDia" | "cskAngle" | "threadDepth", label: string, opts: { unit?: string; max?: number; step?: number } = {}) =>
    numField(key, label, () => (f[key] as number) ?? 0, (v, phase) => {
      const first = !f.custom;
      edit(() => { (f as any)[key] = v; f.custom = true; dropExpr(f, key); }, phase);
      if (first && phase === "commit") renderInspector(); // show the custom note and the reset button
    }, {
      min: 0.001,
      ...opts,
      expr: {
        get: () => f.exprs?.[key],
        write: (v, expr, phase) => {
          const first = !f.custom;
          edit(() => {
            (f as any)[key] = v;
            f.custom = true;
            if (expr) (f.exprs ??= {})[key] = expr;
            else dropExpr(f, key);
          }, phase);
          if (first && phase === "commit") renderInspector();
        },
      },
    });

  el.append(h("div", { class: "note" }, `${f.positions.length} hole${f.positions.length === 1 ? "" : "s"} on a flat face.`));
  el.append(
    h("div", { class: "hole-kind" },
      segField<HoleKind>("Kind", [["simple", "Simple"], ["counterbore", "Cbore"], ["countersink", "Csink"], ["tapped", "Tapped"], ["insert", "Insert"]], () => f.kind, (v) => refill({ kind: v }))),
  );
  el.append(segField("Standard", HOLE_STANDARDS.map((s) => [s.id, s.id === "iso" ? "ISO" : "Inch"] as [string, string]), () => f.standard, (v) => refill({ standard: v as HoleFeature["standard"] })));
  const select = h("select", { class: "matsel", title: "Standard screw size" });
  const insert = f.kind === "insert" ? insertOf(f.standard, f.size) : null;
  for (const z of insert ? INSERTS[std.id] : std.sizes) select.append(h("option", { value: z.id, selected: z.id === f.size }, z.label));
  select.addEventListener("change", () => refill({ size: select.value }));
  el.append(h("div", { class: "field" }, h("label", {}, "Size"), select));
  if (f.kind !== "tapped" && f.kind !== "insert") {
    const labels: Record<HoleFit, string> = { close: "Close", normal: "Normal", loose: "Loose" };
    el.append(segField<HoleFit>("Fit", std.fits.map((x) => [x, labels[x]] as [HoleFit, string]), () => (std.fits.includes(f.fit) ? f.fit : "normal"), (v) => refill({ fit: v })));
  }
  el.append(
    h("div", { class: "note hole-std", title: insert ? INSERT_SOURCE : "" }, f.custom ? "Edited numbers: these no longer follow the standard size." : insert ? `Hole for a heat-set insert ${insert.label}, from a general chart for such inserts.` : `Numbers follow ${std.name} ${size.label}.`),
  );
  if (f.custom) el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => refill({}, true) }, "Reset")));
  el.append(num("diameter", f.kind === "tapped" ? "Tap drill" : "Diameter"));
  el.append(endField("Depth", f));
  if (!f.throughAll) el.append(num("depth", f.kind === "tapped" ? "Drill depth" : "Depth"));
  if (!f.throughAll && f.kind !== "insert") {
    const flat = checkField("Flat bottom", () => !!f.flatBottom, (v) => edit(() => (f.flatBottom = v || undefined)));
    flat.title = "End the hole in a flat bottom, as an end mill cuts it, in place of a 118° drill point";
    el.append(flat);
  }
  if (f.kind === "counterbore") el.append(num("cboreDia", "Cbore diameter"), num("cboreDepth", "Cbore depth"));
  if (f.kind === "countersink") el.append(num("cskDia", "Csink diameter"), num("cskAngle", "Csink angle", { unit: "°", max: 179, step: 5 }));
  if (insert) el.append(h("div", { class: "note" }, `Inserts of this thread are ${fmtLen(insert.length[0], 2)} to ${fmtLen(insert.length[1], 2)} ${getLengthUnit()} long, with a boss of ${fmtLen(insert.boss, 2)} ${getLengthUnit()} or more.`));
  if (f.kind === "tapped") {
    if (!f.throughAll) el.append(num("threadDepth", "Thread depth"));
    el.append(h("div", { class: "note" }, `Thread ${f.thread ?? ""}.`));
  }

  // Positions, in the face frame (origin at the projection of the world origin onto the face).
  el.append(h("div", { class: "hole-head" }, "Positions"));
  f.positions.forEach((q, i) => {
    const xy = (axis: 0 | 1, label: string) =>
      numField(`hp${i}${label}`, label, () => f.positions[i][axis], (v, phase) => edit(() => (f.positions[i] = axis === 0 ? [v, f.positions[i][1]] : [f.positions[i][0], v]), phase), { unit: "", length: true, min: -1e6, max: 1e6 });
    el.append(
      h("div", { class: "hole-xy" }, h("span", { class: "hole-n" }, String(i + 1)), xy(0, "X"), xy(1, "Y"),
        h("button", { class: "hole-del", title: "Delete this hole", "aria-label": `Delete hole ${i + 1}`, onclick: () => { edit(() => f.positions.splice(i, 1)); renderInspector(); } }, "✕")),
    );
  });
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => { edit(() => { const last = f.positions[f.positions.length - 1]; f.positions.push(last ? [last[0] + 10, last[1]] : [0, 0]); }); renderInspector(); } }, "Add"),
      m.kind === "holePlace"
        ? h("button", { class: "btn primary", onclick: () => exitHolePlace() }, "Done")
        : h("button", { class: "btn", onclick: () => enterHolePlace(f.id) }, "Place")),
  );
}

function enterPickRefs(id: string, isNew = false, slot?: "along"): void {
  state.mode = { kind: "pickRefs", id, isNew, ...(slot ? { slot } : {}) };
  state.selFeature = id;
  renderAll();
  void rebuild();
}

function exitPickRefs(): void {
  if (state.mode.kind !== "pickRefs") return;
  const { id, isNew } = state.mode;
  state.mode = { kind: "idle" };
  state.sel = [];
  viewer.setSelection([]);
  // A new fillet or chamfer that was given no edges is not kept: an empty one would only show as an error.
  const f = features().find((q) => q.id === id);
  if (isNew && f && (f.type === "edgeflange" || f.type === "hem") && !f.edge.len) {
    deleteFeature(id);
    toast(`${f.name} was not kept: no edge was chosen`, 3200);
    return;
  }
  if (isNew && f && f.type === "miterflange" && f.edges.length < 2) {
    deleteFeature(id);
    toast(`${f.name} was not kept: it needs two or more edges`, 3200);
    return;
  }
  if (isNew && f && (f.type === "fillet" || f.type === "chamfer") && !f.edges.length) {
    deleteFeature(id);
    toast(`${f.name} was not kept: no edges were chosen`, 3200);
    return;
  }
  if (isNew && f && (f.type === "shell" || f.type === "draft") && !f.faces.length) {
    deleteFeature(id);
    toast(`${f.name} was not kept: no faces were chosen`, 3200);
    return;
  }
  renderAll();
  void rebuild();
}

function deleteFeature(id: string): void {
  const doomed = new Set([id]);
  // Features built from a deleted feature go with it.
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of features()) {
      if (doomed.has(f.id)) continue;
      const dep = ((f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut") && doomed.has(f.sketch)) || (f.type === "helix" && doomed.has(f.sketch)) || (f.type === "sweep" && (doomed.has(f.sketch) || doomed.has(f.path))) || (f.type === "loft" && f.sketches.some((id) => doomed.has(id)));
      const dep2 = ((f.type === "pattern" || f.type === "mirror") && !!f.source && doomed.has(f.source)) || usesDatum(f, doomed);
      if (dep || dep2) {
        doomed.add(f.id);
        grew = true;
      }
    }
  }
  if (state.mode.kind === "pickRefs") state.mode = { kind: "idle" };
  else if (holeModeActive()) leaveHoleMode();
  edit(() => {
    state.doc.features = features().filter((g) => !doomed.has(g.id));
  });
  if (state.selFeature && doomed.has(state.selFeature)) selectFeature(null);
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
    return f?.type === "shell" || f?.type === "draft" || f?.type === "extrude" ? { faces: true } : { edges: true };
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
    if (asm.active) return asm.hover(e);
    if (measure.active) return measure.hover(e.clientX, e.clientY);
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
      holeCursor = hf?.type === "hole" ? holePoint(ev, hf) : null;
      renderOverlay();
      return;
    }
    queueHover(ev);
  });
  // Off the view, nothing is under the pointer: a hover waiting for the next frame is dropped too.
  dom.addEventListener("pointerleave", () => {
    lastPointer = null;
    hoverQueued = null;
    if (asm.active) asm.clearHover();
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
    if (menuClick && down && asm.active) {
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
    if (asm.active) return asm.doubleClick(ev);
    if (sketcher.active || state.mode.kind !== "idle" || measure.active) return;
    const p = viewer.pick(ev.clientX, ev.clientY, { faces: true });
    if (p && p.kind === "face" && viewer.faceMeta(p.id)?.planar) {
      state.sel = [{ kind: "face", id: p.id }];
      toolSketch();
    }
  });
}

function handleClick(ev: PointerEvent): void {
  if (printPanel) return; // the part is shown as laid on the print bed: the tools of the part wait
  if (asm.active) return asm.click(ev);
  if (measure.active) {
    void measure.clickAt(ev.clientX, ev.clientY);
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
    if (!meta?.planar) return void toast(m.then ? "Click a flat face" : "Pick a flat face for the holes");
    if (!m.then) return void startHoles(faceSig(meta));
    // Push/Pull and Orient were started with no face chosen: the face clicked now is the choice.
    state.mode = { kind: "idle" };
    state.sel = [{ kind: "face", id: p.id }];
    viewer.setSelection(state.sel);
    if (m.then === "pushpull") toolPushPull();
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
      else if (f.type === "fillet" || f.type === "chamfer") f.edges = next.map((s) => edgeSig(viewer.edgeMeta(s.id)!));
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

// ---------- overlay: sketch ghosts and the extrude handle ----------

function sketchCenter(sk: SketchFeature): V2 {
  const profs: Profile[] = builtShapes(solvedProfiles(sk)).shapes.map((b) => b.profile); // paths as their loops
  const depths = profileDepths(profs);
  let best = 0;
  profs.forEach((p, i) => {
    if (depths[i] === 0 && profileArea(p) > profileArea(profs[best])) best = i;
  });
  const pts = profileOutline(profs[best] ?? { type: "circle", x: 0, y: 0, r: 1 }, 16);
  const c: V2 = [0, 0];
  for (const q of pts) {
    c[0] += q[0] / pts.length;
    c[1] += q[1] / pts.length;
  }
  return c;
}

let handleDrag: { pointerId: number } | null = null;

/** The vertex of a variable fillet that is picked in the view, where the fillet is built, for the radius field. */
let markSel: { fid: string; at: V3; along?: boolean } | null = null;
const markOf = (mk: FilletMark): V3 => unplacePoint(mk.at, shownMove());

function renderOverlay(): void {
  if (asm.active) return asm.drawOverlay();
  const stat = document.getElementById("ov-static")!;
  const hand = document.getElementById("ov-handle")!;
  const planesShown = planesWanted();
  if (planesShown) {
    // Name the three base planes at their upper corners.
    const labels: [string, V3][] = [
      ["Top (XY)", [-38, 38, 0]],
      ["Front (XZ)", [-38, 0, 38]],
      ["Right (YZ)", [0, 38, 38]],
    ];
    stat.innerHTML = labels
      .map(([t, p]) => {
        const q = viewer.project(p);
        return `<text class="plane-label" x="${q[0].toFixed(1)}" y="${q[1].toFixed(1)}" text-anchor="middle">${t}</text>`;
      })
      .join("");
    hand.innerHTML = "";
    return;
  }
  if (state.mode.kind === "holePlace" && state.result) {
    const hf = featureById(state.mode.id);
    stat.innerHTML = hf?.type === "hole" ? holeMarks(hf, holeCursor) : "";
    hand.innerHTML = "";
    return;
  }
  if (state.mode.kind !== "idle" || !state.result) {
    stat.innerHTML = "";
    hand.innerHTML = "";
    return;
  }
  const f = featureById(state.selFeature);
  const res = state.result;
  let out = "";
  const sk = f?.type === "sketch" ? f : f && (f.type === "extrude" || f.type === "revolve" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix") ? (featureById(f.sketch) as SketchFeature | undefined) : f?.type === "loft" ? (featureById(f.sketches[0]) as SketchFeature | undefined) : undefined;
  const frame = sk ? res.frames[sk.id] : undefined;
  if (sk && frame) {
    const d = builtShapes(solvedProfiles(sk))
      .shapes.flatMap((b) => profileLoops(b.profile))
      .map((loop) => loop.map((q, i) => { const s = viewer.project(toWorld(frame, q)); return `${i ? "L" : "M"}${s[0].toFixed(1)} ${s[1].toFixed(1)}`; }).join("") + "Z")
      .join(" ");
    out += `<path class="ghost-sketch" fill-rule="evenodd" d="${d}"/>`;
  }
  // A helix is drawn as a curve, the way a path profile is.
  const hx = f?.type === "helix" ? f : f?.type === "sweep" ? featureById(f.path) : undefined;
  if (hx?.type === "helix") {
    const hs = featureById(hx.sketch);
    const hf = hs?.type === "sketch" ? res.frames[hs.id] : undefined;
    const g = hs?.type === "sketch" && hf && !res.errors[hx.id] ? helixGeom(hx, hf, solvedProfiles(hs)) : null;
    if (g && typeof g !== "string") {
      const d = helixPolyline(g, 24).map((q, i) => { const s2 = viewer.project(q); return `${i ? "L" : "M"}${s2[0].toFixed(1)} ${s2[1].toFixed(1)}`; }).join("");
      out += `<path class="ghost-sketch" d="${d}"/>`;
    }
  }
  if (f?.type === "hole" && !res.errors[f.id]) out += holeMarks(f, null);
  stat.innerHTML = out;

  // Drag handle for the extrusion distance.
  let hs = "";
  if (f && f.type === "extrude" && sk && frame && !(f.op === "cut" && f.throughAll) && !(f.op === "add" && f.upToNext) && !res.errors[sk.id]) {
    // One axis for both operations: positive depth adds material, negative depth cuts.
    const dir = f.flip ? -1 : 1;
    const side = f.op === "cut" ? -1 : 1;
    const base = toWorld(frame, sketchCenter(sk));
    const reach = f.symmetric ? f.distance / 2 : f.distance;
    // An extrusion along a direction of its own runs along that line, on the side the normal points to.
    let axis: V3 = frame.n;
    if (f.along && Math.hypot(...f.along) > 0) {
      const a0 = scale(f.along, 1 / Math.hypot(...f.along));
      axis = dot(a0, frame.n) < 0 ? scale(a0, -1) : a0;
    }
    const tip = add(base, scale(axis, dir * side * reach));
    const a = viewer.project(base);
    const b = viewer.project(tip);
    const unit1 = viewer.project(add(base, scale(axis, dir)));
    const pxPerMm = Math.hypot(unit1[0] - a[0], unit1[1] - a[1]);
    if (pxPerMm > 0.15 * viewer.pixelsPerUnit()) {
      const ux = (unit1[0] - a[0]) / pxPerMm;
      const uy = (unit1[1] - a[1]) / pxPerMm;
      const ox = ux * side;
      const oy = uy * side;
      const k: V2 = [b[0] + ox * 30, b[1] + oy * 30];
      const col = "#f08c00";
      hs += `<line x1="${b[0]}" y1="${b[1]}" x2="${k[0] - ox * 15}" y2="${k[1] - oy * 15}" stroke="${col}" stroke-width="2.2"/>`;
      hs += `<circle cx="${b[0]}" cy="${b[1]}" r="3" fill="${col}"/>`;
      const ang = (Math.atan2(uy, ux) * 180) / Math.PI;
      const arrow = "M-15 0 L-6 -7 L-6 -2.5 L6 -2.5 L6 -7 L15 0 L6 7 L6 2.5 L-6 2.5 L-6 7 Z";
      hs += `<g class="grab" id="extrude-knob" transform="translate(${k[0]} ${k[1]}) rotate(${ang})"><title>Drag away from the part to add material, into the part to cut</title><circle r="18" fill="transparent"/><path d="${arrow}" fill="${col}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></g>`;
      const label = (f.op === "cut" ? "Cut " : "") + fmtLen(f.distance, 2);
      const lw = Math.max(52, label.length * 7.5 + 14);
      hs += `<g class="sk-dim" transform="translate(${k[0] + ox * 36} ${k[1] + oy * 36})"><rect x="${-lw / 2}" y="-10" width="${lw}" height="20" rx="5"/><text x="0" y="4" text-anchor="middle">${label}</text></g>`;
      hand.dataset.ux = String(ux);
      hand.dataset.uy = String(uy);
      hand.dataset.ppm = String(pxPerMm);
    }
  }
  // The vertices of a variable fillet, each with its radius; a click picks the vertex.
  if (f && f.type === "fillet" && f.variable) {
    (res.marks?.[f.id] ?? []).forEach((mk, i) => {
      const q = viewer.project(mk.at);
      const label = fmtLen(mk.radius, 2);
      const lw = Math.max(40, label.length * 7.5 + 12);
      const on = markSel?.fid === f.id && markOf(mk).every((c, k) => Math.abs(c - markSel!.at[k]) < 1e-6);
      hs += `<g class="clickable fmark${on ? " hot" : ""}" data-i="${i}"><title>Click to set the radius at this vertex</title><circle cx="${q[0]}" cy="${q[1]}" r="9" fill="transparent"/><circle cx="${q[0]}" cy="${q[1]}" r="4.5" fill="${on ? "#f08c00" : "#fff"}" stroke="#f08c00" stroke-width="2"/><g class="sk-dim" transform="translate(${q[0] + 12 + lw / 2} ${q[1] - 12})"><rect x="${-lw / 2}" y="-10" width="${lw}" height="20" rx="5"/><text x="0" y="4" text-anchor="middle">${label}</text></g></g>`;
    });
  }
  // Drag handle for a pushed or pulled face: the arrow sits on the face in its new place.
  if (f && f.type === "pushpull") {
    const n = f.face.n;
    const tip = add(f.face.c, scale(n, f.distance));
    const b = viewer.project(tip);
    const unit1 = viewer.project(add(tip, n));
    const pxPerMm = Math.hypot(unit1[0] - b[0], unit1[1] - b[1]);
    if (pxPerMm > 0.15 * viewer.pixelsPerUnit()) {
      const ux = (unit1[0] - b[0]) / pxPerMm;
      const uy = (unit1[1] - b[1]) / pxPerMm;
      const k: V2 = [b[0] + ux * 30, b[1] + uy * 30];
      const col = "#f08c00";
      hs += `<line x1="${b[0]}" y1="${b[1]}" x2="${k[0] - ux * 15}" y2="${k[1] - uy * 15}" stroke="${col}" stroke-width="2.2"/>`;
      hs += `<circle cx="${b[0]}" cy="${b[1]}" r="3" fill="${col}"/>`;
      const ang = (Math.atan2(uy, ux) * 180) / Math.PI;
      const arrow = "M-15 0 L-6 -7 L-6 -2.5 L6 -2.5 L6 -7 L15 0 L6 7 L6 2.5 L-6 2.5 L-6 7 Z";
      hs += `<g class="grab" id="pushpull-knob" transform="translate(${k[0]} ${k[1]}) rotate(${ang})"><title>Drag away from the part to add material, into the part to remove material</title><circle r="18" fill="transparent"/><path d="${arrow}" fill="${col}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></g>`;
      const label = (f.distance > 0 ? "+" : "") + fmtLen(f.distance, 2);
      const lw = Math.max(52, label.length * 7.5 + 14);
      hs += `<g class="sk-dim" transform="translate(${k[0] + ux * 36} ${k[1] + uy * 36})"><rect x="${-lw / 2}" y="-10" width="${lw}" height="20" rx="5"/><text x="0" y="4" text-anchor="middle">${label}</text></g>`;
      hand.dataset.ux = String(ux);
      hand.dataset.uy = String(uy);
      hand.dataset.ppm = String(pxPerMm);
    }
  }
  hand.innerHTML = hs;
}

function setupHandle(): void {
  const hand = document.getElementById("ov-handle")!;
  hand.addEventListener("pointerdown", (ev) => {
    const g = (ev.target as Element).closest(".fmark");
    const f = featureById(state.selFeature);
    const mk = g && f?.type === "fillet" ? state.result?.marks?.[f.id]?.[Number((g as HTMLElement).dataset.i)] : undefined;
    if (!f || !mk) return;
    ev.stopPropagation();
    markSel = { fid: f.id, at: markOf(mk), ...(mk.along ? { along: true } : {}) };
    renderInspector();
    renderOverlay();
  });
  let start: { x: number; y: number; d: number } | null = null;
  hand.addEventListener("pointerdown", (ev) => {
    const knob = (ev.target as Element).closest("#extrude-knob, #pushpull-knob");
    const f = featureById(state.selFeature);
    if (!knob || !f || (f.type !== "extrude" && f.type !== "pushpull")) return;
    ev.preventDefault();
    ev.stopPropagation();
    start = { x: ev.clientX, y: ev.clientY, d: f.type === "pushpull" ? f.distance : (f.op === "cut" ? -1 : 1) * f.distance };
    handleDrag = { pointerId: ev.pointerId };
    (hand as any).setPointerCapture(ev.pointerId);
  });
  hand.addEventListener("pointermove", (ev) => {
    if (!start || !handleDrag) return;
    const f = featureById(state.selFeature);
    if (!f || (f.type !== "extrude" && f.type !== "pushpull")) return;
    const ux = parseFloat(hand.dataset.ux ?? "0");
    const uy = parseFloat(hand.dataset.uy ?? "0");
    const ppm = parseFloat(hand.dataset.ppm ?? "1");
    const along = ((ev.clientX - start.x) * ux + (ev.clientY - start.y) * uy) / ppm;
    if (f.type === "pushpull") {
      // Signed distance: positive adds material, negative removes. Snapped to the zoom level; Alt moves freely.
      let d = start.d + along;
      const step = ev.altKey ? 0 : ppm > 40 ? 0.1 : ppm > 8 ? 0.5 : ppm > 2 ? 1 : 5;
      if (step) d = Math.round(d / step) * step;
      if (d !== f.distance) {
        edit(() => {
          f.distance = d;
          dropExpr(f, "distance");
        }, "live");
        syncInspector();
        renderOverlay();
      }
      return;
    }
    const factor = f.symmetric ? 2 : 1;
    // Signed depth: positive adds material, negative cuts. A cut needs an earlier feature that made a body.
    let d = start.d + along * factor;
    // Snap to a step that suits the zoom level; hold Alt for free motion.
    const step = ev.altKey ? 0 : ppm > 40 ? 0.1 : ppm > 8 ? 0.5 : ppm > 2 ? 1 : 5;
    if (step) d = Math.round(d / step) * step;
    const least = step || 0.01;
    const idx = features().indexOf(f);
    const canCut = features().slice(0, idx).some((g) => g.type !== "sketch");
    if (!canCut) d = Math.max(least, d);
    else if (Math.abs(d) < least) d = (f.op === "cut" ? -1 : 1) * least;
    const op = d < 0 ? "cut" : "add";
    const dist = Math.abs(d);
    if (dist !== f.distance || op !== f.op) {
      const flipped = op !== f.op;
      edit(() => {
        if (op !== f.op) {
          // Keep an untouched default name in step with the operation.
          const m = /^(Extrude|Cut) \d+$/.exec(f.name);
          f.op = op;
          if (op === "add") f.throughAll = f.upToNext = undefined;
          if (m) {
            f.name = "";
            f.name = nextName(features(), op === "cut" ? "Cut" : "Extrude");
          }
        }
        f.distance = dist;
        dropExpr(f, "distance");
      }, "live");
      // A change of operation changes the fields shown, so the inspector and the tree are drawn again.
      if (flipped) renderAll();
      else syncInspector();
      renderOverlay();
    }
  });
  const end = (ev: PointerEvent) => {
    if (!handleDrag) return;
    handleDrag = null;
    start = null;
    try {
      (hand as any).releasePointerCapture(ev.pointerId);
    } catch {
      /* not captured */
    }
    endLiveEdit();
  };
  hand.addEventListener("pointerup", end);
  hand.addEventListener("pointercancel", end);
}

// ---------- rendering: toolbar, banner, tree, inspector, status ----------

function tb(icon: string, label: string, title: string, onClick: () => void, opts: { active?: boolean; primary?: boolean; disabled?: boolean; iconOnly?: boolean } = {}): HTMLButtonElement {
  return h(
    "button",
    {
      class: `tb${opts.active ? " active" : ""}${opts.primary ? " primary" : ""}${opts.iconOnly ? " icon" : ""}`,
      title,
      disabled: opts.disabled,
      onclick: onClick,
      "data-tool": label || title,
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
    t("sketch", "Profile", "Draw a profile on a plane or flat face (S)", () => toolSketch(), { active: m.kind === "pickPlane" && !then }),
    t("datum", "Datum", "Reference planes, axes and helixes: planes to draw a profile on or mirror across, axes to pattern around, and helixes to sweep a spring or a thread along", () => datumMenu(), { active: m.kind === "pickDatum" || guide?.title === "Helix" }),
    sep(),
    t("extrude", "Extrude", "Extrude a profile. Drag the arrow away from the part to add material, or into the part to cut (E)", () => toolExtrude("add"), { active: then === "add" || then === "cut" }),
    t("revolve", "Revolve", "Revolve a profile around an axis", () => toolRevolve(), { active: then === "revolve" }),
    t("loft", "Loft", "Loft: a solid through two or more profiles on different planes", () => toolLoft(), { active: guide?.title === "Loft" || then === "loft" }),
    t("sweep", "Sweep", "Sweep: carry the cross-section drawn in one profile along the path drawn in another", () => toolSweep(), { active: guide?.title === "Sweep" || then === "sweep" }),
    t("sheet", "Sheet", "Sheet metal: a sheet bent along lines, flanges on its edges, hems, jogs, corners and the flat pattern", () => sheetMenu(), { active: guide?.title === "Sheet metal" || then === "sheet" || picking === "edgeflange" || picking === "miterflange" || picking === "hem" || flatView }),
    sep(),
    t("fillet", "Fillet", "Round edges: click Fillet, then the edges (F)", () => toolEdgeFeature("fillet"), { body: true, active: picking === "fillet" }),
    t("chamfer", "Chamfer", "Bevel edges: click Chamfer, then the edges", () => toolEdgeFeature("chamfer"), { body: true, active: picking === "chamfer" }),
    t("shell", "Shell", "Hollow the part: click Shell, then the faces to leave open", () => toolShell(), { body: true, active: picking === "shell" }),
    t("hole", "Hole", "Add holes of a standard size: pick a flat face, then click the points (H)", () => toolHole(), { body: true, active: holeModeActive() }),
    sep(),
    t("pattern", "Pattern", "Repeat a feature in a line or circle", () => toolPattern(), { body: true }),
    t("mirror", "Mirror", "Mirror the part about a plane", () => toolMirror(), { body: true }),
    t("pushpull", "Push/Pull", "Push/Pull: click here, then a flat face. Drag the arrow to move the face out or in; bevels and rounds around the face move with the face (P)", () => toolPushPull(), { body: true, active: m.kind === "holePick" && m.then === "pushpull" }),
    sep(),
    Object.assign(t("orient", "Orient", "Orient: click here, then a flat face. The face becomes the bottom, on the XY plane, and the part is centered over the origin", () => toolOrient(), { body: true, active: m.kind === "holePick" && m.then === "orient" }), { id: "orientbtn" }),
  );
}

/**
 * Show the tool labels only when the top bar has room for them. The labels are switched on, the bar is measured,
 * and the labels go again when the three groups of the bar are wider than the window.
 */
function fitToolbar(): void {
  const bar = $("topbar");
  bar.classList.remove("compact", "snug", "tight");
  const pills = [...bar.children] as HTMLElement[];
  const style = getComputedStyle(bar);
  const gap = parseFloat(style.columnGap) || 0;
  // The room is the window, not the bar: a bar that has overflowed is itself wider than the window.
  const room = Math.min(bar.clientWidth, document.documentElement.clientWidth);
  const fits = () => pills.reduce((sum, p) => sum + Math.max(p.offsetWidth, p.scrollWidth), 0) + gap * Math.max(0, pills.length - 1) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= room + 0.5;
  // Five steps, each tried in turn: labels, labels set closer, labels closer still, icons only, icons set closer.
  if (fits()) return;
  bar.classList.add("snug");
  if (fits()) return;
  bar.classList.add("tight");
  if (fits()) return;
  bar.classList.remove("tight");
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
  const seg = h("div", { class: "seg unitseg", id: "unitseg", title: "Units for the lengths shown and typed. The part does not change" });
  for (const u of ["mm", "in"] as LengthUnit[]) seg.append(h("button", { class: getLengthUnit() === u ? "on" : "", "data-unit": u, onclick: () => setUnits(u) }, u));
  el.prepend(seg, h("div", { class: "sep" }));
}

const CONSTRAINT_KEYS: { tool: SketchTool; icon: string; label: string; key: string }[] = [
  { tool: "coincident", icon: "coincident", label: "Coincident", key: "I" },
  { tool: "horizontal", icon: "horizontal", label: "Horizontal", key: "H" },
  { tool: "vertical", icon: "vertical", label: "Vertical", key: "J" },
  { tool: "parallel", icon: "parallel", label: "Parallel", key: "P" },
  { tool: "perpendicular", icon: "perpendicular", label: "Perpendicular", key: "N" },
  { tool: "tangent", icon: "tangent", label: "Tangent", key: "G" },
  { tool: "equal", icon: "equal", label: "Equal", key: "E" },
  { tool: "symmetric", icon: "symmetric", label: "Symmetric", key: "M" },
  { tool: "fix", icon: "fix", label: "Fix", key: "F" },
];

/** One "Constrain" button that opens a small popover of the constraint tools, so the sketch row stays narrow. */
function constrainMenu(): HTMLElement {
  const current = CONSTRAINT_KEYS.find((c) => c.tool === sketcher.tool);
  const button = tb("constrain", "Constrain", "Constraints: coincident, horizontal, vertical, parallel, perpendicular, tangent, equal, symmetric, fix", () => {
    constrainOpen = !constrainOpen;
    renderBanner();
  }, { active: !!current || constrainOpen });
  const wrap = h("div", { class: "sk-popwrap" }, button);
  if (constrainOpen) {
    const pop = h("div", { class: "sk-pop" });
    for (const c of CONSTRAINT_KEYS) {
      pop.append(tb(c.icon, c.label, `${c.label} (${c.key})`, () => sketcher.setTool(c.tool), { active: sketcher.tool === c.tool, iconOnly: true }));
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
      t("slot", "slot", "Slot", "O"),
      tb("text", "Text", "Text (W): click to place a line of text, then type the words in the panel", () => sketcher.setTool("text"), { active: sketcher.tool === "text" }),
      tb("poly", "Line", "Line and arc outline (L). Press A while drawing for a tangent arc; click the first point or press Enter to close; Shift+Enter ends the chain open", () => sketcher.setTool("poly"), { active: sketcher.tool === "poly" }),
      tb("spline", "Spline", "Spline (S): click the points the curve passes through; Enter ends it open, a click on the first point closes it. Select the spline to drag its points; Delete removes the picked point", () => sketcher.setTool("spline"), { active: sketcher.tool === "spline" }),
      tb("trim", "Trim", "Trim (K): click the piece of a line or arc to remove, between the nearest crossings. The crossing shapes become one path that shares the new end points", () => sketcher.setTool("trim"), { active: sketcher.tool === "trim" }),
      ...(flat ? [] : [tb("project", "Project", "Project (Y): click an edge of the part that lies in the plane of the profile to bring the edge in as a guide that follows the part. The Dimension and constraint tools also take such an edge directly", () => sketcher.setTool("project"), { active: sketcher.tool === "project" })]),
      tb("extend", "Extend", "Extend (U): click a path segment near the free end to lengthen the segment to the next crossing", () => sketcher.setTool("extend"), { active: sketcher.tool === "extend" }),
      tb("split", "Split", "Split (B): click a line or arc to put a point there. The two parts stay in line", () => sketcher.setTool("split"), { active: sketcher.tool === "split" }),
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
    const ask = m.then === "pushpull" ? "Push/Pull: click the flat face to move" : m.then === "orient" ? "Orient: click the flat face that should be the bottom" : "Pick a flat face for the holes";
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
    const what = f?.type === "shell" ? "faces to open" : f?.type === "draft" ? "faces to tilt" : f?.type === "extrude" ? (m.slot === "along" ? "the edge to extrude along" : "the face to end on") : "edges";
    el.append(h("span", { class: "title" }, `Click ${what} for ${f?.name ?? ""}`), tb("check", "Done", "Done (Enter)", exitPickRefs, { primary: true }));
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
        title: err ?? "",
        "data-id": f.id,
        "data-block": String(b),
        onclick: () => {
          if (state.mode.kind === "idle" && !typing) selectFeature(f.id === state.selFeature ? null : f.id);
        },
        ondblclick: () => {
          if (typing) return;
          if (f.type === "sketch") void editSketch(f.id);
          else if (f.type === "extrude" || f.type === "revolve" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix") void editSketch(f.sketch);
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
            title: opener ? (opener.open ? "Hide the profile" : "Show the profile") : "",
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
  const sketchOf = f.type === "extrude" || f.type === "revolve" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix" ? f.sketch : null;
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
  const d = h("details", { class: "massprops", "data-key": "massprops", title: `Inertia about the center of mass for the density of the material, in ${unit}` });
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
    if (known?.modulus) props.append(prop("E", fmtNum(known.modulus, 3), "GPa", "Young's modulus"));
    if (known?.cte !== undefined) props.append(prop("α", fmtNum(known.cte, 2), "× 10⁻⁶ K⁻¹", "Linear thermal expansion near room temperature"));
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
  return h("div", { class: "matrow" }, magnetSwitch(renderPartInfo), select, finish, mass, props);
}


function renderStatus(): void {
  if (asm.active) return;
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
  if (measure.active) hints.idle = "Click a face, an edge or a corner · click a second to measure between the two · click again to start over · Esc to leave";
  $("hint").replaceChildren(...hints[m.kind].split(" · ").filter(Boolean).map((t) => h("span", {}, t)));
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

function numField(
  key: string,
  label: string,
  get: () => number,
  set: (v: number, phase: "live" | "commit") => void,
  opts: { unit?: string; min?: number; max?: number; integer?: boolean; step?: number; expr?: ExprSlot; length?: boolean; slider?: [number, number] } = {},
): HTMLElement {
  // A length field shows and reads the display unit; the stored number stays in millimeters.
  const isLen = opts.length ?? (opts.unit ?? "mm") === "mm";
  const unit = opts.unit ?? getLengthUnit();
  const show = (v: number) => (isLen ? fmtLen(v, 4) : fmtNum(v, 4));
  const read = (text: string) => (isLen ? evalLength(text, paramVars()) : evalNumber(text, paramVars()));
  const stepSize = (opts.step ?? 1) * (isLen && getLengthUnit() === "in" ? 2.54 : 1); // 0.1 in per step in inches
  const input = h("input", { type: "text", value: show(get()), spellcheck: false, "data-key": key });
  // A field with an expression slot keeps what was typed ("2 * t") next to the number.
  const ex: ExprSlot | undefined = opts.expr ?? (set as { expr?: ExprSlot }).expr;
  const paintExpr = () => {
    const e = ex?.get();
    input.classList.toggle("has-expr", !!e);
    input.classList.toggle("bad-expr", !!e && evalNumber(e, paramVars()) === null);
    input.title = e ? (evalNumber(e, paramVars()) === null ? `= ${e} cannot be evaluated; the last value is kept` : `= ${e}`) : "";
  };
  paintExpr();
  const clamp = (v: number) => {
    if (opts.integer) v = Math.round(v);
    if (opts.min !== undefined) v = Math.max(opts.min, v);
    if (opts.max !== undefined) v = Math.min(opts.max, v);
    return v;
  };
  // True once the text was typed in since the field last showed its own value.
  let dirty = false;
  input.addEventListener("input", () => (dirty = true));
  const commit = () => {
    if (!dirty) {
      // Nothing was typed: leave the number and the expression as they are.
      input.classList.remove("bad");
      input.value = show(get());
      endLiveEdit();
      return true;
    }
    const v = read(input.value);
    if (v === null) {
      input.classList.add("bad");
      return false;
    }
    input.classList.remove("bad");
    const c = clamp(v);
    if (ex) {
      const typed = input.value.trim().replace(/^=\s*/, "");
      const expr = exprNames(typed).length ? typed : undefined;
      if (Math.abs(c - get()) > 1e-12 || expr !== ex.get()) ex.write(c, expr, "commit");
      else endLiveEdit();
    } else if (Math.abs(c - get()) > 1e-12) set(c, "commit");
    else endLiveEdit();
    dirty = false;
    input.value = show(get());
    paintExpr();
    return true;
  };
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") {
      if (commit()) input.blur();
    } else if (ev.key === "Escape") {
      dirty = false;
      input.value = show(get());
      input.classList.remove("bad");
      input.blur();
    } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
      ev.preventDefault();
      const base = read(input.value) ?? get();
      const step = stepSize * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1);
      const v = clamp(base + (ev.key === "ArrowUp" ? step : -step));
      set(v, "live");
      dirty = false;
      input.value = show(v);
    }
  });
  input.addEventListener("blur", () => {
    if (!commit()) {
      input.value = show(get());
      input.classList.remove("bad");
    }
    endLiveEdit();
  });
  input.addEventListener("focus", () => {
    const e = ex?.get();
    if (e) input.value = e;
    input.select();
  });

  // Drag the label sideways to scrub the value.
  const lab = h("label", { class: "scrub", title: "Drag to change" }, label);
  let scrub: { x: number; v: number } | null = null;
  lab.addEventListener("pointerdown", (ev) => {
    scrub = { x: ev.clientX, v: get() };
    lab.setPointerCapture(ev.pointerId);
  });
  lab.addEventListener("pointermove", (ev) => {
    if (!scrub) return;
    const step = stepSize * (ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1);
    const v = clamp(scrub.v + Math.round((ev.clientX - scrub.x) / 4) * step * (opts.integer ? 1 : 0.5));
    if (Math.abs(v - get()) > 1e-12) {
      set(v, "live");
      input.value = show(v);
    }
  });
  const stop = () => {
    if (scrub) {
      scrub = null;
      endLiveEdit();
    }
  };
  lab.addEventListener("pointerup", stop);
  lab.addEventListener("pointercancel", stop);

  // A slider under the field, for the fields that have a sensible range: drag for a live preview, let go to keep
  // the value. A value typed beyond the range still holds; the slider then stands at its end.
  let slider: HTMLInputElement | null = null;
  if (opts.slider) {
    const [lo, hi] = opts.slider;
    const span = hi - lo;
    // About 200 stops, on round numbers.
    const raw = span / 200;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const sstep = opts.integer ? 1 : [1, 2, 5, 10].map((m) => m * mag).find((m) => m >= raw) ?? raw;
    slider = h("input", { type: "range", class: "slide", min: String(lo), max: String(hi), step: String(sstep), value: String(get()), "data-key": `${key}-slider`, tabindex: "-1", "aria-label": label }) as HTMLInputElement;
    const sl = slider;
    // The part of the track up to the knob is filled.
    const fill = () => sl.style.setProperty("--p", `${Math.max(0, Math.min(100, ((Number(sl.value) - lo) / (span || 1)) * 100))}%`);
    // A number that comes from an expression (a parameter) is changed where the parameter is, not by a drag here.
    const lock = () => {
      const e = ex?.get();
      sl.disabled = !!e;
      sl.title = e ? `This number comes from the expression "${e}". Change the parameter, or type a number in the field to replace the expression` : "Drag to change, with a live preview";
    };
    fill();
    lock();
    sl.addEventListener("input", () => {
      const v = clamp(Number(sl.value));
      if (Math.abs(v - get()) > 1e-12) set(v, "live");
      dirty = false;
      input.classList.remove("bad");
      input.value = show(v);
      fill();
    });
    const done = () => {
      endLiveEdit();
      paintExpr();
      sl.blur(); // the keys (undo, Esc, the tool letters) go back to the app
    };
    sl.addEventListener("change", done);
  }
  const sync = () => {
    if (document.activeElement !== input) input.value = show(get());
    if (slider && document.activeElement !== slider) {
      slider.value = String(get());
      slider.style.setProperty("--p", `${Math.max(0, Math.min(100, ((get() - opts.slider![0]) / (opts.slider![1] - opts.slider![0] || 1)) * 100))}%`);
      const e = ex?.get();
      slider.disabled = !!e;
    }
  };
  fieldRefs.set(key, { input, get, sync });
  const row = h("div", { class: "field" }, lab, input, h("span", { class: "unit" }, unit));
  return slider ? h("div", { class: "fieldslide" }, row, slider) : row;
}

/** A round number at or above `v` (1, 2 or 5 times a power of ten), for the end of a slider. */
function niceCeil(v: number): number {
  const mag = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)));
  return [1, 2, 5, 10].map((m) => m * mag).find((m) => m >= v - 1e-12) ?? v;
}
/** The range of a slider for a length: from `lo` (0 by default) to a round number that covers the value and the size of the part. */
function lengthSlider(value: number, share = 1, lo = 0): [number, number] {
  return [lo, niceCeil(Math.max(Math.abs(value) * 2, partDiag() * share, 1))];
}
/** A slider that goes both ways from zero. */
function signedSlider(value: number, share = 0.5): [number, number] {
  const hi = niceCeil(Math.max(Math.abs(value) * 2, partDiag() * share, 1));
  return [-hi, hi];
}

function segField<T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void): HTMLElement {
  const seg = h("div", { class: "seg" });
  for (const [val, text] of options) {
    seg.append(
      h("button", {
        class: get() === val ? "on" : "",
        onclick: () => {
          set(val);
          renderInspector();
        },
      }, text),
    );
  }
  return h("div", { class: "field" }, h("label", {}, label), seg);
}

/** Where an extrude or a hole ends: at its distance or depth, through all, where a cut first comes out of the part, or on a picked face. */
function endField(blind: string, f: { throughAll?: boolean; upToNext?: boolean; upToFace?: boolean }, only?: "extrude-add" | "extrude-cut"): HTMLElement {
  type End = "blind" | "all" | "next" | "face";
  const options: [End, string][] = [["blind", blind]];
  if (only !== "extrude-add") options.push(["all", "Through all"]);
  options.push(["next", "Up to next"]);
  if (only) options.push(["face", "Up to face"]);
  const field = segField<End>(
    "End",
    options,
    () => (f.upToFace ? "face" : only === "extrude-add" ? (f.upToNext ? "next" : "blind") : f.throughAll ? (f.upToNext ? "next" : "all") : "blind"),
    (v) =>
      edit(() => {
        // A hole keeps throughAll as a plain true or false; a cut leaves the flag out when off.
        const off = "depth" in f ? false : undefined;
        f.throughAll = v === "blind" || v === "face" || only === "extrude-add" ? off : true;
        f.upToNext = v === "next" || undefined;
        f.upToFace = v === "face" || undefined;
        // A second depth goes with a blind end only.
        if (v !== "blind" && !("depth" in f)) (f as { distance2?: number; upToNext2?: boolean }).distance2 = (f as { upToNext2?: boolean }).upToNext2 = undefined;
      }),
  );
  field.title = "Up to next: for a cut, through the first material in the way, stopping where the cut comes out; for an add, from the profile until the extrusion meets the part. Up to face: to the surface of a face you pick, carried on past its edges";
  // Three or four choices are too wide for one row of the panel.
  if (options.length > 2) {
    field.classList.add("stack");
    field.querySelector(".seg")?.classList.add("rows");
  }
  return field;
}

function checkField(label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement {
  const input = h("input", { type: "checkbox", checked: get() });
  input.addEventListener("change", () => {
    set(input.checked);
    renderInspector();
  });
  return h("label", { class: "check" }, input, label);
}

function renderInspectorErrors(): void {
  const box = document.getElementById("insp-error");
  if (!box) return;
  const err = state.selFeature ? state.result?.errors[state.selFeature] : undefined;
  box.textContent = err ?? "";
  box.style.display = err ? "" : "none";
}

function renderInspector(): void {
  if (asm.active) return;
  renderInspectorBody();
  viewer.rightInset = $("inspector").classList.contains("show") ? (state.mode.kind === "sketch" ? 312 : 272) : 0;
}

/** The value of Picked bodies in the Mirror menu (no feature id holds a space). */
const MIRROR_BODIES = " bodies";

function renderInspectorBody(): void {
  const el = $("inspector");
  // Keep the field that has the focus alive when only values changed.
  el.innerHTML = "";
  fieldRefs.clear();
  const m = state.mode;
  if (m.kind === "sketch") {
    el.classList.add("show");
    renderSketchInspector(el);
    return;
  }
  if (m.kind !== "idle" || state.selFeature || shapesOpen) guide = null;
  if (guide) {
    const g = guide;
    el.classList.add("show");
    el.append(h("h3", { html: ICONS[g.icon] ?? "" }, h("span", {}, g.title)));
    el.append(h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => { guide = null; renderInspector(); } }, "✕"));
    g.lines.forEach((line, i) => el.append(h("div", { class: i === 1 ? "note guide-now" : "note", "data-key": i === 1 ? "guide-now" : undefined }, line)));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "guide-profile", onclick: () => { guide = null; toolSketch(PROFILE_FOR[g.title]); } }, "Profile")));
    return;
  }
  if (shapesOpen && m.kind === "idle") {
    el.classList.add("show");
    renderShapesPanel(el, shapesState, {
      button: "New Part",
      note: "",
      make: (doc) => {
        shapesOpen = false;
        void inNewTab(() => setDocument(doc)).then(() => toast(`New part: ${doc.name}`));
      },
      close: () => toggleShapes(false),
      render: renderInspector,
    });
    return;
  }
  const f = featureById(state.selFeature);
  if (!f || m.kind === "pickPlane" || m.kind === "holePick") {
    el.classList.remove("show");
    return;
  }
  el.classList.add("show");
  const icon = f.type === "extrude" && f.op === "cut" ? "cut" : FEATURE_ICON[f.type];
  const nameInput = h("input", { type: "text", class: "wide", value: f.name, spellcheck: false });
  nameInput.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") nameInput.blur();
  });
  nameInput.addEventListener("change", () => {
    const v = nameInput.value.trim();
    if (v && v !== f.name) edit(() => (f.name = v));
  });
  el.append(h("h3", { html: ICONS[icon] }, h("span", {}, typeLabel(f))));
  el.append(h("button", { class: "insp-close", title: "Close (Esc)", "aria-label": "Close", onclick: () => selectFeature(null) }, "✕"));
  el.append(h("div", { class: "field" }, h("label", {}, "Name"), nameInput));
  el.append(h("div", { class: "error-box", id: "insp-error", style: "display:none" }));

  // Setting a number by hand drops the expression behind the field; typing a parameter name stores one.
  const set = <K extends string>(obj: any, key: K) => {
    const write = (v: number, expr: string | undefined, phase: "live" | "commit") =>
      edit(() => {
        obj[key] = v;
        if (expr) (obj.exprs ??= {})[key] = expr;
        else dropExpr(obj, key);
      }, phase);
    const fn = (v: number, phase: "live" | "commit") => write(v, undefined, phase);
    (fn as { expr?: ExprSlot }).expr = { get: () => obj.exprs?.[key], write };
    return fn;
  };

  switch (f.type) {
    case "import": {
      el.append(h("div", { class: "note" }, `Solid read from a STEP file (${fmtNum(f.data.length / 1024, 0)} kB).`));
      foundHolesSection(el);
      break;
    }
    case "sketch": {
      const where = f.plane.kind === "base" ? `${f.plane.name} plane` : f.plane.kind === "datum" ? (featureById(f.plane.id)?.name ?? "a missing plane") : "a face of the part";
      el.append(h("div", { class: "note" }, `${f.profiles.length} shape${f.profiles.length === 1 ? "" : "s"} on ${where}.`));
      if (f.plane.kind === "base") {
        // The profile can sit on a plane parallel to its base plane (for lofts, sweeps and features started in mid-air).
        const plane = f.plane;
        el.append(numField("planeoffset", "Plane offset", () => plane.offset ?? 0, (v, phase) => edit(() => (plane.offset = v || undefined), phase), { slider: signedSlider(plane.offset ?? 0, 1) }));
      }
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", onclick: () => void editSketch(f.id) }, "Edit Profile")));
      break;
    }
    case "extrude": {
      el.append(
        segField("Operation", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) =>
          edit(() => {
            f.op = v;
            if (v === "add") f.throughAll = f.upToNext = undefined;
            else {
              if (!f.throughAll) f.upToNext = undefined;
              f.upToNext2 = undefined;
            }
          }),
        ),
      );
      el.append(endField("Distance", f, f.op === "cut" ? "extrude-cut" : "extrude-add"));
      if (f.upToFace) {
        el.append(
          h("div", { class: "field", "data-key": "upto-face" }, h("label", {}, "Face"),
            h("button", { class: "btn" + (m.kind === "pickRefs" && !m.slot ? " primary" : ""), onclick: () => (m.kind === "pickRefs" ? exitPickRefs() : enterPickRefs(f.id)) }, m.kind === "pickRefs" && !m.slot ? "Done" : f.upTo ? "Change" : "Pick")),
        );
      } else if (!(f.op === "cut" && f.throughAll) && !(f.op === "add" && f.upToNext)) el.append(numField("distance", "Distance", () => f.distance, set(f, "distance"), { min: 0.001, slider: lengthSlider(f.distance) }));
      const blind = !f.upToFace && !f.throughAll && !(f.op === "add" && f.upToNext);
      if (!f.upToFace && !(f.op === "cut" && f.throughAll && f.upToNext) && !(f.op === "add" && f.upToNext)) {
        const sym = checkField("Symmetric about the profile plane", () => !!f.symmetric, (v) =>
          edit(() => {
            f.symmetric = v || undefined;
            if (v) f.distance2 = f.taper = undefined;
          }),
        );
        el.append(sym);
      }
      if (blind) {
        const dir2 = checkField("Direction 2", () => f.distance2 !== undefined, (v) =>
          edit(() => {
            f.distance2 = v ? f.distance : undefined;
            if (v) f.symmetric = f.taper = undefined;
            else f.upToNext2 = undefined;
            dropExpr(f, "distance2");
          }),
        );
        dir2.title = "Also extrude to the other side of the profile plane, to a second distance of its own. The first distance runs the way the arrow points";
        el.append(dir2);
        if (f.distance2 !== undefined && f.op === "add") {
          const end2 = segField("End 2", [["blind", "Distance"], ["next", "Up to next"]], () => (f.upToNext2 ? "next" : "blind"), (v) => edit(() => (f.upToNext2 = v === "next" || undefined)));
          end2.title = "Up to next: from the profile until the extrusion meets the part";
          el.append(end2);
        }
        if (f.distance2 !== undefined && !(f.op === "add" && f.upToNext2)) el.append(numField("distance2", "Distance 2", () => f.distance2 ?? 0, set(f, "distance2"), { min: 0.001, slider: lengthSlider(f.distance2) }));
      }
      if (blind && f.distance2 === undefined && !f.symmetric && !f.along) {
        const taper = numField("taper", "Taper", () => f.taper ?? 0, (v, phase) => edit(() => (f.taper = v ? v : undefined), phase), { unit: "°", min: -89, max: 89, step: 1, slider: [-15, 15] });
        taper.title = "The angle by which the walls lean inward toward the far end (0: straight walls). A negative angle leans the walls outward";
        el.append(taper);
      }
      const dirField = segField("Direction", [["normal", "Normal"], ["edge", "Edge"]], () => (f.along || (m.kind === "pickRefs" && m.slot === "along") ? "edge" : "normal"), (v) => {
        if (v === "normal") {
          if (m.kind === "pickRefs") exitPickRefs();
          edit(() => (f.along = undefined));
        } else enterPickRefs(f.id, false, "along");
      });
      dirField.title = "Normal: square to the profile plane. Edge: along a straight edge you pick";
      el.append(dirField);
      if (f.along) {
        el.append(
          h("div", { class: "field", "data-key": "along-edge" }, h("label", {}, "Edge"),
            h("button", { class: "btn" + (m.kind === "pickRefs" && m.slot === "along" ? " primary" : ""), onclick: () => (m.kind === "pickRefs" ? exitPickRefs() : enterPickRefs(f.id, false, "along")) }, m.kind === "pickRefs" && m.slot === "along" ? "Done" : "Change")),
        );
      }
      el.append(checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined))));
      el.append(
        h(
          "div",
          { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          f.op === "cut" ? h("button", { class: "btn", id: "identifyhole", title: "Make this cut of circles a Hole feature, with screw sizes, threads, counterbores and countersinks", onclick: () => void identifyAsHole(f) }, "Identify as Hole") : null,
        ),
      );
      break;
    }
    case "revolve": {
      el.append(segField("Axis", [["x", "Profile X"], ["y", "Profile Y"]], () => f.axis, (v) => edit(() => (f.axis = v))));
      const axisOffset = numField("axisOffset", "Axis offset", () => f.offset ?? 0, (v, phase) => edit(() => (f.offset = v || undefined), phase), { min: -1e6, max: 1e6 });
      axisOffset.title = "Move the axis across itself, within the plane of the profile: along profile Y for the X axis, along profile X for the Y axis";
      el.append(axisOffset);
      el.append(numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -360, max: 360, step: 5, slider: [f.angle < 0 ? -360 : 0, 360] }));
      el.append(segField("Operation", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) => edit(() => (f.op = v))));
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile")));
      break;
    }
    case "loft": {
      const names = f.sketches.map((id) => featureById(id)?.name ?? "a missing profile");
      el.append(h("div", { class: "note" }, `Through ${names.join(", then ")}.`));
      el.append(segField("Result", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) => edit(() => (f.op = v))));
      el.append(checkField("Straight sides between the profiles", () => !!f.ruled, (v) => edit(() => (f.ruled = v || undefined))));
      if (f.sketches.length > 2) {
        el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", title: "Pass through the profiles in the opposite order", onclick: () => { edit(() => f.sketches.reverse()); renderInspector(); } }, "Reverse")));
      }
      break;
    }
    case "sweep": {
      const before = features().slice(0, features().indexOf(f)).filter((g): g is SketchFeature | HelixFeature => g.type === "sketch" || g.type === "helix");
      const pick = (key: "sketch" | "path", label: string) => {
        const select = h("select", { "data-key": `sweep-${key}` });
        for (const sk of key === "path" ? before : before.filter((g) => g.type === "sketch")) select.append(h("option", { value: sk.id, selected: f[key] === sk.id }, sk.name));
        select.addEventListener("change", () => {
          edit(() => (f[key] = select.value));
          renderInspector();
        });
        return h("div", { class: "field" }, h("label", {}, label), select);
      };
      el.append(pick("sketch", "Cross-section"), pick("path", "Path"));
      el.append(segField("Result", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) => edit(() => (f.op = v))));
      if (featureById(f.path)?.type === "helix") {
        const square = checkField("Square to path", () => !!f.square, (v) => edit(() => (f.square = v || undefined)));
        square.title = "Turn the cross-section square to the helix where it starts and keep it square, so that a round wire is a true tube. Off: the cross-section keeps its place relative to the axis of the helix, as a thread does";
        el.append(square);
      }
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          h("button", { class: "btn", onclick: () => { const pf = featureById(f.path); void editSketch(pf?.type === "helix" ? pf.sketch : f.path); } }, "Edit Path")),
      );
      break;
    }
    case "helix": {
      const circles = features().slice(0, features().indexOf(f)).filter((g): g is SketchFeature => g.type === "sketch" && g.profiles.some((p) => p.type === "circle" && !p.external));
      const select = h("select", { "data-key": "helix-sketch" });
      for (const sk of circles) select.append(h("option", { value: sk.id, selected: f.sketch === sk.id }, sk.name));
      select.addEventListener("change", () => {
        edit(() => (f.sketch = select.value));
        renderInspector();
      });
      const profile = h("div", { class: "field", title: "The profile that holds the circle: its radius sets the radius of the helix, its center and the normal of its plane set the axis, and the helix starts on the circle" }, h("label", {}, "Profile"), select);
      const pitch = numField("pitch", "Pitch", () => f.pitch, set(f, "pitch"), { min: 0.001, step: 0.5, slider: lengthSlider(f.pitch, 0.15) });
      pitch.title = "The rise of the helix in one full turn";
      const turns = numField("turns", "Turns", () => f.turns, set(f, "turns"), { unit: "", min: 0.01, step: 0.5, slider: [0, Math.max(10, Math.ceil(f.turns * 2))] });
      turns.title = "The number of turns, which need not be whole";
      const start = numField("start", "Start angle", () => f.start ?? 0, (v, phase) => edit(() => (f.start = v ? v : undefined), phase), { unit: "°", min: -360, max: 360, step: 15, slider: [0, 360] });
      start.title = "Where the helix starts on the circle, counterclockwise from the x axis of the profile";
      const cw = checkField("Clockwise", () => !!f.clockwise, (v) => edit(() => (f.clockwise = v || undefined)));
      cw.title = "Turn clockwise, as seen looking back along the rise from its end (a left-hand helix). Otherwise the helix turns counterclockwise (right-hand)";
      const rev = checkField("Reverse", () => !!f.reverse, (v) => edit(() => (f.reverse = v || undefined)));
      rev.title = "Rise against the normal of the plane of the profile";
      const taper = numField("taper", "Taper", () => f.taper ?? 0, (v, phase) => edit(() => (f.taper = v ? v : undefined), phase), { unit: "°", min: -89, max: 89, step: 1, slider: [-15, 15] });
      taper.title = "The angle by which the radius grows along the rise (0: a cylinder). A negative angle makes the radius shrink";
      el.append(profile, pitch, turns, start, cw, rev, taper);
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile")));
      break;
    }
    case "sheet": {
      const sk = featureById(f.sketch);
      const sp = sk?.type === "sketch" ? sweepSpine(solvedProfiles(sk)) : null;
      const bent = !sp || (typeof sp !== "string" && !sp.closed);
      el.append(numField("thickness", "Thickness", () => f.thickness, set(f, "thickness"), { min: 0.01, step: 0.1, slider: lengthSlider(f.thickness, 0.15) }));
      if (bent) {
        el.append(numField("radius", "Bend radius", () => f.radius, set(f, "radius"), { min: 0, step: 0.5, slider: lengthSlider(Math.max(f.radius, 1), 0.15) }));
        el.append(numField("width", "Width", () => f.width, set(f, "width"), { min: 0.01, slider: lengthSlider(f.width) }));
        el.append(numField("kFactor", "K-factor", () => f.kFactor, set(f, "kFactor"), { unit: "", min: 0, max: 1, step: 0.01, slider: [0, 1] }));
      }
      el.append(checkField(bent ? "Flip side" : "Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined))));
      // The relief that edge flanges cut where they are narrower than their edge.
      const relief = () => f.relief ?? { kind: "rect" as const, width: f.thickness, depth: f.thickness };
      const kind = segField<"rect" | "round">("Relief", [["rect", "Rectangular"], ["round", "Round"]], () => relief().kind, (v) => edit(() => (f.relief = { ...relief(), kind: v })));
      kind.title = "The shape of the relief cut beside an edge flange that is narrower than its edge, so that the sheet does not tear at the end of the bend";
      el.append(kind);
      const rw = numField("reliefWidth", "Relief width", () => relief().width, (v, phase) => edit(() => (f.relief = { ...relief(), width: v }), phase), { min: 0.01, step: 0.1, slider: lengthSlider(f.thickness, 0.15) });
      rw.title = "How wide the relief is, measured along the bend, beside the flange";
      el.append(rw);
      const rd = numField("reliefDepth", "Relief depth", () => relief().depth, (v, phase) => edit(() => (f.relief = { ...relief(), depth: v }), phase), { min: 0, step: 0.1, slider: lengthSlider(f.thickness, 0.15) });
      rd.title = "How far the relief reaches back from the bend line into the panel";
      el.append(rd);
      // The limits of the shop. Zero uses the published value (Protolabs, see sheetlimits.ts).
      type LimitKey = "minFlange" | "holeToBend" | "minHole" | "holeToEdge";
      const limit = (key: LimitKey, label: string, tip: string) => {
        const fld = numField(key, label, () => f.limits?.[key] ?? 0, (v, phase) => edit(() => {
          const l = { ...f.limits, [key]: v > 0 ? v : undefined };
          f.limits = l.minFlange || l.holeToBend || l.minHole || l.holeToEdge ? l : undefined;
        }, phase), { min: 0, step: 0.5, slider: [0, 20] });
        fld.title = tip + ". Zero uses the Protolabs value (published design guidelines, read 2026-12-11)";
        return fld;
      };
      el.append(limit("minFlange", "Shortest flange", "The shortest straight flange the shop bends: k times the thickness plus the bend radius, with k from the thickness and the material"));
      el.append(limit("holeToBend", "Hole to bend", "The least distance from the edge of a hole to a bend, measured from the bend tangent line, the edge of the bend where the flat part starts: k times the thickness plus the bend radius"));
      el.append(limit("minHole", "Smallest hole", "The narrowest hole: the thickness of the sheet"));
      el.append(limit("holeToEdge", "Hole to edge", "The least distance from the edge of a hole to the edge of the sheet: 1.574 mm for a sheet up to 0.914 mm thick, 3.175 mm for a thicker one"));
      const checked = h("div", { class: "note", id: "sheet-check" });
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          h("button", { class: "btn", "data-key": "flat-pattern", onclick: () => openFlat() }, "Flat Pattern"),
          h("button", { class: "btn", "data-key": "sheet-check", title: "Check the sheet: the limits above, parts that overlap in the flat, and flanges that fold into the part", onclick: async () => {
            try {
              const issues = await kernel.sheetCheck(state.doc.material?.name);
              checked.textContent = issues.length ? issues.join(". ") + "." : "The sheet passes the check.";
            } catch (err: any) {
              checked.textContent = String(err?.message ?? err);
            }
          } }, "Check")),
        checked,
      );
      break;
    }
    case "edgeflange": {
      const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: 1, max: 179, step: 5, slider: [5, 175] });
      angle.title = "How far the flange turns from the plane of the panel";
      el.append(angle);
      const length = numField("length", "Length", () => f.length, set(f, "length"), { min: 0.01, slider: lengthSlider(f.length) });
      length.title = "From the outer virtual sharp of the bend, where the outer faces of the panel and the flange would meet, to the free end of the flange";
      el.append(length);
      const pos = segField<"inside" | "outside" | "bend">("Position", [["inside", "Material inside"], ["outside", "Material outside"], ["bend", "Bend outside"]], () => f.position, (v) => edit(() => (f.position = v)));
      pos.title = "Material inside: the outer face of the flange is flush with the end of the panel. Material outside: the inner face is. Bend outside: the bend starts at the end of the panel";
      el.append(pos);
      const start = numField("start", "Start inset", () => f.start ?? 0, (v, phase) => edit(() => (f.start = v || undefined), phase), { min: 0, slider: lengthSlider(Math.max(f.edge.len / 4, 1)) });
      start.title = "How far the flange stops short of the first end of the edge. A relief is cut where the flange is narrower than the edge";
      el.append(start);
      const end = numField("end", "End inset", () => f.end ?? 0, (v, phase) => edit(() => (f.end = v || undefined), phase), { min: 0, slider: lengthSlider(Math.max(f.edge.len / 4, 1)) });
      end.title = "How far the flange stops short of the second end of the edge";
      el.append(end);
      const flip = checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
      flip.title = "Turn the flange toward the other face of the sheet. At first it turns toward the face the edge was picked on";
      el.append(flip);
      el.append(
        h("div", { class: "btnrow" },
          m.kind === "pickRefs" ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done") : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change Edge"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "miterflange": {
      const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: 1, max: 179, step: 5, slider: [5, 175] });
      angle.title = "How far the flanges turn from the plane of the panel";
      el.append(angle);
      const length = numField("length", "Length", () => f.length, set(f, "length"), { min: 0.01, slider: lengthSlider(f.length) });
      length.title = "From the outer virtual sharp of the bend, where the outer faces of the panel and a flange would meet, to the free end of the flange";
      el.append(length);
      const pos = segField<"inside" | "outside" | "bend">("Position", [["inside", "Material inside"], ["outside", "Material outside"], ["bend", "Bend outside"]], () => f.position, (v) => edit(() => (f.position = v)));
      pos.title = "Material inside: the outer face of the flange is flush with the end of the panel. Material outside: the inner face is. Bend outside: the bend starts at the end of the panel";
      el.append(pos);
      const flip = checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
      flip.title = "Turn the flanges toward the other face of the sheet. At first they turn toward the face the edges were picked on";
      el.append(flip);
      el.append(
        h("div", { class: "btnrow" },
          m.kind === "pickRefs" ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done") : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change Edges"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "hem": {
      const kind = segField<"closed" | "open">("Hem", [["closed", "Closed"], ["open", "Open"]], () => f.kind, (v) => { edit(() => (f.kind = v)); renderInspector(); });
      kind.title = "Closed: the flange lies against the panel. Open: the flange leaves a gap";
      el.append(kind);
      const length = numField("length", "Length", () => f.length, set(f, "length"), { min: 0.01, slider: lengthSlider(f.length) });
      length.title = "The straight length of the flange past the bend";
      el.append(length);
      if (f.kind === "open") {
        const gap = numField("gap", "Gap", () => f.gap, set(f, "gap"), { min: 0.01, step: 0.1, slider: lengthSlider(f.gap) });
        gap.title = "The room between the flange and the panel. The inner radius of the bend is half of it";
        el.append(gap);
      }
      const flip = checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
      flip.title = "Fold the edge toward the other face of the sheet";
      el.append(flip);
      el.append(
        h("div", { class: "btnrow" },
          m.kind === "pickRefs" ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done") : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change Edge"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "jog": {
      const offset = numField("offset", "Offset", () => f.offset, set(f, "offset"), { min: 0.01, slider: lengthSlider(f.offset) });
      offset.title = "How far the two flat parts are apart, along the normal of the panel";
      el.append(offset);
      const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -179, max: 179, step: 5, slider: [-175, 175] });
      angle.title = "The angle of both bends. A positive angle moves the part beyond the line toward the face the normal of the panel points out of, a negative angle away from it";
      el.append(angle);
      const side = segField<"1" | "-1">("Moving side", [["1", "Left"], ["-1", "Right"]], () => (f.side > 0 ? "1" : "-1"), (v) => edit(() => (f.side = v === "1" ? 1 : -1)));
      side.title = "The part that moves: left or right of the line, going from its first end to its second, seen from the face the normal points out of";
      el.append(side);
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "sketchbend": {
      const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -179, max: 179, step: 5, slider: [-175, 175] });
      angle.title = "How far the moving part turns. A positive angle turns it toward the face the normal of the panel points out of, a negative angle away from it";
      el.append(angle);
      const side = segField<"1" | "-1">("Moving side", [["1", "Left"], ["-1", "Right"]], () => (f.side > 0 ? "1" : "-1"), (v) => edit(() => (f.side = v === "1" ? 1 : -1)));
      side.title = "The part of the panel that moves: left or right of the line, going from its first end to its second, seen from the face the normal points out of";
      el.append(side);
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "corner": {
      const flanges = features().slice(0, features().indexOf(f)).filter((g) => g.type === "edgeflange");
      const pickFlange = (key: "a" | "b", label: string) => {
        const select = h("select", { "data-key": `corner-${key}` });
        for (const g of flanges) select.append(h("option", { value: g.id, selected: f[key] === g.id }, g.name));
        select.addEventListener("change", () => { edit(() => (f[key] = select.value)); renderInspector(); });
        return h("div", { class: "field" }, h("label", {}, label), select);
      };
      el.append(pickFlange("a", "First flange"), pickFlange("b", "Second flange"));
      const relief = segField<"rect" | "round" | "tear">("Relief", [["rect", "Square"], ["round", "Round"], ["tear", "Tear"]], () => f.relief, (v) => { edit(() => (f.relief = v)); renderInspector(); });
      relief.title = "The relief cut in the panel at the corner. A tear cuts nothing: the two bends part with no material taken";
      el.append(relief);
      if (f.relief !== "tear") {
        const size = numField("size", "Relief size", () => f.size ?? 0, (v, phase) => edit(() => (f.size = v || undefined), phase), { min: 0, step: 0.1, slider: [0, 10] });
        size.title = "The side of the square or the diameter of the circle. Zero takes the relief width of the sheet";
        el.append(size);
      }
      const close = segField<"gap" | "overlap">("Close", [["gap", "Gap"], ["overlap", "Overlap"]], () => f.close, (v) => edit(() => (f.close = v)));
      close.title = "Gap: both flanges stop short of the corner. Overlap: the first flange runs to the corner and the second stops short of it";
      el.append(close);
      const gap = numField("gap", "Gap", () => f.gap, set(f, "gap"), { min: 0, step: 0.1, slider: [0, 5] });
      gap.title = "The clearance between the bend zones of the two flanges at the corner";
      el.append(gap);
      break;
    }
    case "sheetcut": {
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
          h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
      );
      break;
    }
    case "fillet":
    case "chamfer": {
      if (f.type === "fillet") el.append(numField("radius", "Radius", () => f.radius, set(f, "radius"), { min: 0.001, step: 0.5, slider: lengthSlider(f.radius, 0.15) }));
      else el.append(numField("distance", "Distance", () => f.distance, set(f, "distance"), { min: 0.001, step: 0.5, slider: lengthSlider(f.distance, 0.15) }));
      if (f.type === "chamfer") {
        const angled = () => f.angle !== undefined && Math.abs(f.angle - 45) > 1e-9;
        const angle = numField("angle", "Angle", () => f.angle ?? 45, (v, phase) => {
          const had = angled();
          edit(() => (f.angle = Math.abs(v - 45) < 1e-9 ? undefined : v), phase);
          // Flip side shows only for an angle other than 45 degrees.
          if (phase === "commit" && had !== angled()) renderInspector();
        }, { unit: "°", min: 1, max: 89, step: 5, slider: [5, 85] });
        angle.title = "The angle between the chamfer and the face that the distance runs along. At 45° the two distances are equal";
        el.append(angle);
        if (angled()) {
          const flip = checkField("Flip side", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
          flip.title = "Run the distance along the other face of each edge. At first the distance runs along the face that looks most nearly up";
          el.append(flip);
        }
      }
      if (f.type === "fillet") {
        const kind = segField<"constant" | "variable">(
          "Radii",
          [["constant", "Constant"], ["variable", "Variable"]],
          () => (f.variable ? "variable" : "constant"),
          (v) => {
            edit(() => (f.variable = v === "variable" ? f.variable ?? { transition: "smooth", points: [] } : undefined));
            markSel = null;
          },
        );
        kind.title = "Variable: give the vertices of the edges radii of their own. The radius above holds where a vertex has none";
        el.append(kind);
        if (f.variable) {
          const vary = f.variable;
          const transition = segField<"smooth" | "straight">("Transition", [["smooth", "Smooth"], ["straight", "Straight"]], () => vary.transition, (v) => edit(() => (vary.transition = v)));
          transition.title = "How the radius changes between two vertices: smoothly, with no change of slope at the vertices, or in a straight line";
          el.append(transition);
          if (markSel && markSel.fid === f.id) {
            const mark = markSel;
            const near = (q: FilletPoint) => Math.hypot(q.at[0] - mark.at[0], q.at[1] - mark.at[1], q.at[2] - mark.at[2]) < 1e-6;
            const field = numField("vertex-radius", "Vertex radius", () => vary.points.find(near)?.radius ?? f.radius, (v, phase) =>
              edit(() => {
                const own = vary.points.find(near);
                if (own) own.radius = v;
                else vary.points.push({ at: mark.at, radius: v, ...(mark.along ? { along: true } : {}) });
              }, phase),
            { min: 0.001, step: 0.5, slider: lengthSlider(f.radius, 0.15) });
            field.title = "The radius at the vertex picked in the view";
            el.append(field);
          }
        }
      }
      el.append(h("div", { class: "note" }, `${f.edges.length} edge${f.edges.length === 1 ? "" : "s"} selected.`));
      el.append(
        h(
          "div",
          { class: "btnrow" },
          m.kind === "pickRefs"
            ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done")
            : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change"),
        ),
      );
      break;
    }
    case "draft": {
      const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: 0.1, max: 89, step: 1, slider: [0.5, 15] });
      angle.title = "The tilt of each face away from the pull direction";
      el.append(angle);
      // Neutral plane: the base planes, the reference planes before the draft, or a flat face picked in the view.
      const neutral = h("select", { "data-key": "draft-neutral" });
      const key = (r: PlaneRef) => (r.kind === "base" ? r.name : r.kind === "datum" ? r.id : "face");
      const opts: [string, string][] = [["XY", "XY plane"], ["XZ", "XZ plane"], ["YZ", "YZ plane"], ...datumsBefore(f, "plane").map((g): [string, string] => [g.id, g.name])];
      if (f.neutral.kind === "face") opts.push(["face", "Face"]);
      for (const [v, t] of opts) neutral.append(h("option", { value: v, selected: key(f.neutral) === v }, t));
      neutral.addEventListener("change", () => {
        const v = neutral.value;
        edit(() => (f.neutral = v === "XY" || v === "XZ" || v === "YZ" ? { kind: "base", name: v } : { kind: "datum", id: v }));
        renderInspector();
      });
      const plane = h("div", { class: "field" }, h("label", {}, "Neutral plane"), neutral, pickButton(f.id, "from", "Pick a plane, a flat face or a reference plane in the view"));
      plane.title = "The faces keep their place where they meet this plane, and the part narrows along its normal";
      el.append(plane);
      const flip = checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
      flip.title = "Narrow the part toward the other side of the neutral plane";
      el.append(flip);
      el.append(h("div", { class: "note" }, `${f.faces.length} face${f.faces.length === 1 ? "" : "s"} tilted.`));
      el.append(
        h(
          "div",
          { class: "btnrow" },
          m.kind === "pickRefs"
            ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done")
            : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change"),
        ),
      );
      break;
    }
    case "move": {
      for (const [k, label] of [["dx", "Shift x"], ["dy", "Shift y"], ["dz", "Shift z"]] as const) el.append(numField(k, label, () => f[k], set(f, k), { slider: signedSlider(f[k], 1) }));
      const turn = numField("angle", "Turn", () => f.angle, set(f, "angle"), { unit: "°", min: -360, max: 360, step: 15, slider: [-180, 180] });
      turn.title = "Turn the part about the axis before the shift (right-hand rule)";
      el.append(turn);
      const axes = datumsBefore(f, "axis");
      const opts: [string, string][] = [["x", "X"], ["y", "Y"], ["z", "Z"], ...axes.map((g): [string, string] => [g.id, g.name])];
      if (Array.isArray(f.axis) && !f.datum) opts.push(["other", "Other"]);
      const about = segField<string>("About", opts, () => f.datum ?? (Array.isArray(f.axis) ? "other" : f.axis), (v) =>
        edit(() => {
          if (v === "x" || v === "y" || v === "z") {
            f.axis = v;
            delete f.datum;
            delete f.at;
          } else if (v !== "other") f.datum = v;
        }),
      );
      about.title = "The axis of the turn: a world axis through the origin, or a reference axis";
      el.append(about);
      if (f.at && !f.datum) el.append(h("div", { class: "note" }, `The axis runs through (${f.at.map((v) => fmtLen(v, 3)).join(", ")}).`));
      const copy = checkField("Copy", () => !!f.copy, (v) => {
        edit(() => {
          f.copy = v || undefined;
          if (v) f.count ??= 1;
        });
        renderInspector();
      });
      copy.title = "Keep the part where it is and add moved copies, each moved once more than the one before";
      el.append(copy);
      if (f.copy) el.append(numField("count", "Copies", () => f.count ?? 1, set(f, "count"), { unit: "", min: 1, max: 100, integer: true, slider: [1, Math.max(6, niceCeil(f.count ?? 1))] }));
      break;
    }
    case "shell": {
      el.append(numField("thickness", "Wall thickness", () => f.thickness, set(f, "thickness"), { min: 0.001, step: 0.5, slider: lengthSlider(f.thickness, 0.1) }));
      el.append(h("div", { class: "note" }, `${f.faces.length} face${f.faces.length === 1 ? "" : "s"} opened.`));
      el.append(
        h(
          "div",
          { class: "btnrow" },
          m.kind === "pickRefs"
            ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done")
            : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change"),
        ),
      );
      break;
    }
    case "hole": {
      holeInspector(el, f, m);
      break;
    }
    case "pattern": {
      const src = featureById(f.source);
      el.append(h("div", { class: "note" }, `Repeats ${src?.name ?? "a missing feature"}.`));
      el.append(
        segField("Type", [["linear", "Linear"], ["circular", "Circular"]], () => f.kind, (v) =>
          edit(() => {
            f.kind = v;
            f.spacing = v === "circular" ? 360 : 20;
            if (v === "circular") f.axis = "z";
          }),
        ),
      );
      const axes = datumsBefore(f, "axis");
      el.append(
        segField<string>(f.kind === "linear" ? "Direction" : "Around", [["x", "X"], ["y", "Y"], ["z", "Z"], ...axes.map((g): [string, string] => [g.id, g.name])], () => f.datum ?? f.axis, (v) =>
          edit(() => {
            if (v === "x" || v === "y" || v === "z") {
              f.axis = v;
              delete f.datum;
            } else f.datum = v;
          }),
        ),
      );
      el.append(numField("count", "Count", () => f.count, set(f, "count"), { unit: "", min: 2, max: 200, integer: true, slider: [2, Math.max(12, niceCeil(f.count))] }));
      if (f.kind === "linear") el.append(numField("spacing", "Spacing", () => f.spacing, set(f, "spacing"), { slider: signedSlider(f.spacing, 1) }));
      else el.append(numField("spacing", "Total angle", () => f.spacing, set(f, "spacing"), { unit: "°", min: -360, max: 360, step: 15, slider: [f.spacing < 0 ? -360 : 0, 360] }));
      break;
    }
    case "orient": {
      el.append(numField("spin", "Turn about Z", () => f.spin, set(f, "spin"), { unit: "°", min: -360, max: 360, step: 90, slider: [-180, 180] }));
      el.append(
        h("div", { class: "btnrow" },
          h("button", { class: "btn", onclick: () => { edit(() => (f.spin = ((f.spin + 90 + 180) % 360) - 180)); renderInspector(); } }, "Turn 90°"),
          h("button", { class: "btn", title: "Turn the part over: the chosen face goes to the top, or back to the bottom", onclick: () => { edit(() => (f.up = f.up ? undefined : true)); renderInspector(); } }, "Flip")),
      );
      break;
    }
    case "pushpull": {
      el.append(numField("distance", "Distance", () => f.distance, set(f, "distance"), { slider: signedSlider(f.distance, 0.5) }));
      el.append(checkField("Bevels and rounds move with the face", () => !f.alone, (v) => edit(() => (f.alone = v ? undefined : true))));
      break;
    }
    case "mirror": {
      const planes = datumsBefore(f, "plane");
      // One menu for what the mirror copies: the whole part, picked bodies (with two or more bodies), or a single
      // feature (an extrude, revolve, loft, sweep or hole made before the mirror).
      const pool = bodiesBefore(f.id);
      const sources = features().slice(0, features().indexOf(f)).filter((g) => g.type === "extrude" || g.type === "revolve" || g.type === "loft" || g.type === "sweep" || g.type === "hole");
      const what = h("select", { "data-key": "mirror-source", title: "Mirror the whole part, picked bodies or a single feature. The copy lies on the other side of the plane" });
      what.append(h("option", { value: "", selected: !f.source && !f.bodies }, "The whole part"));
      if (pool.length >= 2 || f.bodies) what.append(h("option", { value: MIRROR_BODIES, selected: !f.source && !!f.bodies }, "Picked bodies"));
      for (const g of sources) what.append(h("option", { value: g.id, selected: f.source === g.id }, g.name));
      if (f.source && !sources.some((g) => g.id === f.source)) what.append(h("option", { value: f.source, selected: true }, "A missing feature"));
      what.addEventListener("change", () => {
        edit(() => {
          if (what.value === MIRROR_BODIES) {
            delete f.source;
            f.bodies = f.bodies ?? (pool.length ? [pool[0]] : []);
          } else if (what.value) {
            f.source = what.value;
            delete f.bodies;
          } else {
            delete f.source;
            delete f.bodies;
          }
        });
        renderInspector();
      });
      el.append(h("div", { class: "field" }, h("label", {}, "Mirror"), what));
      el.append(
        segField<string>("About", [["YZ", "YZ"], ["XZ", "XZ"], ["XY", "XY"], ...planes.map((g): [string, string] => [g.id, g.name])], () => f.datum ?? f.plane, (v) =>
          edit(() => {
            if (v === "YZ" || v === "XZ" || v === "XY") {
              f.plane = v;
              delete f.datum;
            } else f.datum = v;
          }),
        ),
      );
      if (!f.source && f.bodies) el.append(bodyChecks("Bodies", pool, () => f.bodies ?? [], (ids) => edit(() => (f.bodies = ids)), 1));
      break;
    }
    case "combine": {
      const pool = bodiesBefore(f.id);
      const target = h("select", { "data-key": "combine-target" });
      for (const id of pool) target.append(h("option", { value: id, selected: f.target === id }, bodyName(id)));
      target.addEventListener("change", () => {
        edit(() => {
          f.target = target.value;
          f.tools = f.tools.filter((id) => id !== f.target);
        });
        renderInspector();
      });
      const op = segField("Operation", [["add", "Add"], ["cut", "Subtract"], ["common", "Common"]], () => f.op, (v) => edit(() => (f.op = v)));
      op.classList.add("stack");
      el.append(op);
      el.append(h("div", { class: "field" }, h("label", {}, "Target"), target));
      el.append(bodyChecks("Tools", pool.filter((id) => id !== f.target), () => f.tools, (ids) => edit(() => (f.tools = ids)), 1));
      break;
    }
    case "splitbody": {
      const pool = bodiesBefore(f.id);
      const body = h("select", { "data-key": "split-body" });
      for (const id of pool) body.append(h("option", { value: id, selected: (f.body ?? pool[0]) === id }, bodyName(id)));
      body.addEventListener("change", () => edit(() => (f.body = body.value)));
      el.append(h("div", { class: "field" }, h("label", {}, "Body"), body));
      const by = h("select", { "data-key": "split-by" });
      const key = (r: PlaneRef) => (r.kind === "base" ? r.name : r.kind === "datum" ? r.id : "face");
      const opts: [string, string][] = [["XY", "XY plane"], ["XZ", "XZ plane"], ["YZ", "YZ plane"], ...datumsBefore(f, "plane").map((g): [string, string] => [g.id, g.name])];
      if (f.at.kind === "face") opts.push(["face", "Face"]);
      for (const [v, t] of opts) by.append(h("option", { value: v, selected: key(f.at) === v }, t));
      by.addEventListener("change", () => {
        const v = by.value;
        edit(() => (f.at = v === "XY" || v === "XZ" || v === "YZ" ? { kind: "base", name: v } : { kind: "datum", id: v }));
        renderInspector();
      });
      el.append(h("div", { class: "field" }, h("label", {}, "Split by"), by, pickButton(f.id, "from", "Pick a plane, a face or a reference plane in the view")));
      break;
    }
    case "deletebodies": {
      const pool = bodiesBefore(f.id);
      el.append(segField("Mode", [["delete", "Delete"], ["keep", "Keep"]], () => (f.keep ? "keep" : "delete"), (v) => edit(() => (f.keep = v === "keep" || undefined))));
      el.append(bodyChecks("Bodies", pool, () => f.bodies, (ids) => edit(() => (f.bodies = ids)), 1));
      break;
    }
    case "plane": {
      planeInspector(el, f, set);
      break;
    }
    case "axis": {
      const on = f.on.kind === "edge" ? "An edge" : `Where ${refName(f.on.a)} and ${refName(f.on.b)} cross`;
      el.append(h("div", { class: "field" }, h("label", {}, "On"), h("span", { class: "refname" }, on), pickButton(f.id, "on", "Pick an edge for the axis")));
      break;
    }
  }
  bodyFields(el, f);
  el.append(
    h(
      "div",
      { class: "btnrow" },
      h("button", { class: "btn danger", onclick: () => deleteFeature(f.id) }, "Delete"),
      h("button", {
        class: "btn",
        onclick: () => {
          edit(() => (f.suppressed = !f.suppressed || undefined));
          renderInspector();
        },
      }, f.suppressed ? "Unsuppress" : "Suppress"),
    ),
  );
  renderInspectorErrors();
}

// ---------- bodies ----------

/** The ids of the bodies a feature starts from. */
function bodiesBefore(featureId: string): string[] {
  return state.result?.bodiesBefore?.[featureId] ?? [];
}

/** The name of a body: the one it was given, or Body 1, Body 2, ... in the order the bodies first appear. */
function bodyName(id: string): string {
  const given = state.doc.bodyNames?.[id];
  if (given) return given;
  const seen: string[] = [];
  const see = (ids: string[]) => ids.forEach((b) => seen.includes(b) || seen.push(b));
  for (const f of features()) see(state.result?.bodiesBefore?.[f.id] ?? []);
  see((state.result?.bodies ?? []).map((b) => b.id));
  return `Body ${Math.max(0, seen.indexOf(id)) + 1}`;
}

/** A list of bodies to tick; at least `min` stay ticked. */
function bodyChecks(label: string, pool: string[], get: () => string[], set: (ids: string[]) => void, min: number): HTMLElement {
  const box = h("div", { class: "field stack" }, h("label", {}, label));
  const list = h("div", { class: "bodychecks" });
  for (const id of pool) {
    list.append(
      checkField(bodyName(id), () => get().includes(id), (on) => {
        const next = pool.filter((b) => (b === id ? on : get().includes(b)));
        if (next.length >= min) set(next);
      }),
    );
  }
  box.append(list);
  return box;
}

/** On an add, New body; on a cut or a hole, which bodies it works on (with more than one body). */
function bodyFields(el: HTMLElement, f: Feature): void {
  if (f.type !== "extrude" && f.type !== "revolve" && f.type !== "sweep" && f.type !== "loft" && f.type !== "sheet" && f.type !== "import" && f.type !== "hole") return;
  const pool = bodiesBefore(f.id);
  const cut = f.type === "hole" || (f.type !== "sheet" && f.type !== "import" && f.op === "cut");
  if (cut) {
    if (pool.length < 2) return;
    el.append(bodyChecks("Bodies", pool, () => f.bodies ?? pool, (ids) => edit(() => (f.bodies = ids.length === pool.length ? undefined : ids)), 1));
    return;
  }
  // The first solid of a part has no body to stand apart from.
  const k = features().indexOf(f);
  const solidBefore = features().slice(0, k).some((g) => ["extrude", "revolve", "sweep", "loft", "sheet", "import"].includes(g.type) && (g as { op?: string }).op !== "cut");
  if (!solidBefore) return;
  const box = checkField("New body", () => !!f.newBody, (v) => edit(() => (f.newBody = v || undefined)));
  box.title = "Keep the result as a body of its own, apart from the bodies it meets. Without it, the result joins every body it touches";
  el.append(box);
}

let lastPoolKey = "";
let lastPoolSize = 0;
let hoverBody: string | null = null;
let pickedBody: string | null = null;
let renamingBody: { id: string; draft: string } | null = null;

/** The list of bodies in the left panel, for a part of two bodies or more. */
function renderBodies(): void {
  const el = $("bodies");
  const list = state.result?.bodies;
  if (asm.active || !list || list.length < 2) {
    el.hidden = true;
    el.innerHTML = "";
    pickedBody = hoverBody = null;
    viewer.setBodyHighlight([]);
    return;
  }
  if (pickedBody && !list.some((b) => b.id === pickedBody)) pickedBody = null;
  el.hidden = false;
  el.innerHTML = "";
  el.append(h("div", { class: "panel-title" }, h("span", {}, "Bodies"), h("span", { class: "count" }, String(list.length))));
  const shine = () => {
    const id = hoverBody ?? pickedBody;
    viewer.setBodyHighlight((list.find((b) => b.id === id)?.faces ?? []).map((i) => state.result!.faces[i].id));
  };
  const box = h("div", { class: "bodylist" });
  for (const b of list) {
    const typing = renamingBody?.id === b.id;
    let name: HTMLElement;
    if (typing) {
      const input = h("input", { class: "rename", value: renamingBody!.draft, spellcheck: false, "aria-label": "Name of the body" }) as HTMLInputElement;
      let done = false;
      const finish = (keep: boolean) => {
        if (done) return;
        done = true;
        const v = input.value.trim();
        renamingBody = null;
        if (keep && v && v !== bodyName(b.id)) edit(() => ((state.doc.bodyNames ??= {})[b.id] = v));
        else renderBodies();
      };
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") finish(true);
        else if (ev.key === "Escape") finish(false);
      });
      input.addEventListener("blur", () => finish(true));
      for (const type of ["pointerdown", "click", "dblclick"]) input.addEventListener(type, (ev) => ev.stopPropagation());
      name = input;
    } else name = h("span", { class: "name" }, bodyName(b.id));
    box.append(
      h(
        "div",
        {
          class: `row${b.id === pickedBody ? " selected" : ""}`,
          "data-body": b.id,
          onpointerenter: () => { hoverBody = b.id; shine(); },
          onpointerleave: () => { hoverBody = null; shine(); },
          onclick: () => { if (!typing) { pickedBody = pickedBody === b.id ? null : b.id; renderBodies(); } },
          ondblclick: () => { if (!typing) { renamingBody = { id: b.id, draft: bodyName(b.id) }; renderBodies(); } },
        },
        h("span", { html: ICONS.extrude.replace("<svg", '<svg class="ficon"') }),
        name,
      ),
    );
  }
  el.append(box);
  const input = el.querySelector<HTMLInputElement>("input.rename");
  if (input) {
    input.focus();
    input.select();
  }
  shine();
}

/** Combine: bodies added together, cut away, or kept where they overlap (Tools menu). */
function toolCombine(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  if (ids.length < 2) {
    toast("The part has one body");
    return;
  }
  addFeature({ id: newId("cb"), type: "combine", name: nextName(features(), "Combine"), op: "add", target: ids[0], tools: [ids[1]] });
}

/** Split Body: a body cut in two by a plane (Tools menu); the plane or a face is changed in the panel. */
function toolSplitBody(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  addFeature({ id: newId("sp"), type: "splitbody", name: nextName(features(), "Split Body"), ...(ids.length ? { body: ids[0] } : {}), at: { kind: "base", name: "XY" } });
}

/** Delete Bodies: bodies removed from the part, or every body but the picked ones (Tools menu). */
function toolDeleteBodies(): void {
  if (state.mode.kind !== "idle") return;
  const ids = (state.result?.bodies ?? []).map((b) => b.id);
  if (ids.length < 2) {
    toast("The part has one body");
    return;
  }
  addFeature({ id: newId("db"), type: "deletebodies", name: nextName(features(), "Delete Bodies"), bodies: [ids[ids.length - 1]] });
}

function typeLabel(f: Feature): string {
  if (f.type === "extrude") return f.op === "cut" ? "Cut" : "Extrude";
  if (f.type === "pushpull") return "Push/Pull";
  if (f.type === "deletebodies") return "Delete Bodies";
  if (f.type === "splitbody") return "Split Body";
  return f.type === "sketch" ? "Profile" : f.type[0].toUpperCase() + f.type.slice(1);
}

function profileLabel(p: Profile): [string, string] {
  switch (p.type) {
    case "rect":
      return ["Rectangle", `${fmt(p.w)} × ${fmt(p.h)}`];
    case "circle":
      return ["Circle", `⌀ ${fmt(2 * p.r)}`];
    case "slot":
      return ["Slot", `${fmt(Math.hypot(p.x2 - p.x1, p.y2 - p.y1))} × ${fmt(2 * p.r)}`];
    case "poly":
      return ["Polygon", `${p.pts.length} points`];
    case "text":
      return ["Text", p.text.length > 16 ? `${p.text.slice(0, 15)}…` : p.text];
    case "path": {
      const c = pathChains(p);
      const open = c.openEnds.length + c.branches.length;
      // An open path shows the open ends in place of the count of segments: the row has room for one of the two.
      return ["Path", open ? `${c.openEnds.length} open end${c.openEnds.length === 1 ? "" : "s"}` : `${p.segs.length} segments`];
    }
  }
}

function renderSketchInspector(el: HTMLElement): void {
  const profs = sketcher.profiles;
  const sel = sketcher.selected;
  const refresh: (() => void)[] = [];
  const sketchId = state.mode.kind === "sketch" ? state.mode.id : "";
  if (sketchId !== dpSketch) {
    dpSketch = sketchId;
    dpScroll = 0;
    dpRevealed = "";
  }
  el.append(h("h3", { html: ICONS.sketch }, h("span", {}, "Profile")));

  // ----- status line -----
  const status = h("div", { class: "dp-status", id: "dp-status" });
  const paintStatus = () => {
    const dof = sketcher.dof;
    const n = sketcher.problems.size;
    const main = !profs.length ? "No shapes yet" : dof === 0 ? "Fully defined" : `${dof} degree${dof === 1 ? "" : "s"} of freedom`;
    status.replaceChildren(h("span", { class: dof === 0 && profs.length ? "ok" : "" }, main));
    if (n) status.append(h("span", { class: "dp-prob" }, `${n} problem${n === 1 ? "" : "s"}`));
  };
  refresh.push(paintStatus);
  paintStatus();
  el.append(status);

  // ----- collapsible sections -----
  const section = (key: string, title: string, count: number, ...body: (Node | null)[]) => {
    const wrap = h("div", { class: `dp-sec${dpOpen[key] === false ? " shut" : ""}`, "data-sec": key });
    const head = h(
      "button",
      {
        class: "dp-head",
        type: "button",
        onclick: () => {
          dpOpen[key] = dpOpen[key] === false;
          wrap.classList.toggle("shut", dpOpen[key] === false);
        },
      },
      h("span", { class: "dp-chev", html: DP_ICON.chev }),
      h("span", {}, title),
      h("small", {}, String(count)),
    );
    wrap.append(head, h("div", { class: "dp-body" }, ...body));
    return wrap;
  };
  const reveal = (key: string, row: HTMLElement) => {
    if (dpRevealed === key) return;
    dpRevealed = key;
    setTimeout(() => row.scrollIntoView({ block: "nearest" }), 0);
  };

  // ----- editing helpers -----
  /** A change to a shape's own numbers: solve so constrained neighbors follow, with one undo step per edit. */
  const changed = (phase: "live" | "commit", hold: number) => {
    const m = state.mode;
    if (m.kind === "sketch" && !sketchLive) {
      m.undo.push(JSON.stringify(sketcherSnapshot));
      m.redo = [];
    }
    sketchLive = phase === "live";
    sketcher.resolve([hold]);
    syncInspector();
    sketcherSnapshot = sketcher.state();
    sketcher.render();
    renderBanner();
    if (twodActive() && phase === "commit") {
      syncTwoD();
      autosave();
    }
  };
  /** A change to a dimension's value, same undo rule. */
  const dimChange = (id: string, patch: Partial<SketchDim>, phase: "live" | "commit") => {
    const m = state.mode;
    if (m.kind === "sketch" && !sketchLive) {
      m.undo.push(JSON.stringify(sketcherSnapshot));
      m.redo = [];
    }
    sketchLive = phase === "live";
    sketcher.updateDim(id, patch, false);
    sketcherSnapshot = sketcher.state();
    syncInspector();
    if (twodActive() && phase === "commit") {
      syncTwoD();
      autosave();
    }
  };
  /** Wrap a number field so that leaving it ends the undo group. */
  const endGroup = (f: HTMLElement) => {
    f.addEventListener("focusout", () => (sketchLive = false));
    f.addEventListener("pointerup", () => (sketchLive = false), true);
    return f;
  };
  const fixOf = (i: number) => sketcher.dims.find((d) => kindOf(d) === "fix" && d.a.kind === "profile" && d.a.index === i);
  const toggleFix = (i: number) => {
    sketchLive = false;
    const ex = fixOf(i);
    if (ex) {
      sketcher.removeDim(ex.id);
      return;
    }
    sketcher.addDim({ id: newId("dm"), kind: "fix", a: { kind: "profile", index: i, at: "center" }, b: { kind: "origin" }, axis: "x", value: 0 });
    renderInspector();
  };
  const selectShape = (i: number) => {
    sketcher.tool = "select";
    sketcher.selected = sketcher.selected === i ? null : i;
    sketcher.selectedDim = null;
    sketcher.render();
    renderInspector();
    renderBanner();
  };
  const miniBtn = (cls: string, title: string, label: string | null, html: string | null, fn: () => void) =>
    h("button", {
      class: `dp-mini ${cls}`,
      type: "button",
      title,
      html: html ?? undefined,
      onclick: (ev: Event) => {
        ev.stopPropagation();
        fn();
      },
    }, label);

  // ----- shapes -----
  /** Offset, Mirror and Pattern under the fields of the selected shape: each adds new shapes made from this one. */
  const copyTools = (p: Profile): HTMLElement => {
    const wrap = h("div", { class: "dp-copy" });
    const open = (k: typeof copyOpen) => {
      copyOpen = copyOpen === k ? null : k;
      if (sketcher.wantsLine) sketcher.wantLine(null);
      renderInspector();
      renderStatus();
    };
    const tab = (k: NonNullable<typeof copyOpen>, label: string, title: string) => miniBtn(`dp-cp${copyOpen === k ? " on" : ""}`, title, label, null, () => open(k));
    wrap.append(h("div", { class: "dp-cprow" }, tab("offset", "Offset", "A copy larger or smaller all round"), tab("mirror", "Mirror", "A mirror image in a line"), tab("pattern", "Pattern", "Copies in a row or around a center")));
    const add = (made: Profile[] | string) => {
      if (typeof made === "string") return void toast(made, 4200);
      sketchLive = false;
      for (const q of made) if (p.layer && !q.layer) q.layer = p.layer;
      sketcher.addShapes(made);
      renderInspector();
      renderStatus();
    };
    const go = (label: string, key: string, fn: () => void) => h("button", { class: "btn dp-go", type: "button", "data-key": key, onclick: fn }, label);
    const field = (key: string, label: string, get: () => number, set: (v: number) => void, opts: Parameters<typeof numField>[4] = {}) => numField(key, label, get, (v) => set(v), opts);
    if (copyOpen === "offset") {
      const dist = field("cp-dist", "Distance", () => copyIn.dist, (v) => (copyIn.dist = v));
      dist.title = "Larger all round for a positive distance, smaller for a negative one";
      wrap.append(dist, go("Add Offset", "cp-offset", () => {
        const r = offsetProfile(p, copyIn.dist);
        add(typeof r === "string" ? r : [r]);
      }));
    } else if (copyOpen === "mirror") {
      const about = (a: V2, b: V2) => add([mirrorProfile(p, a, b)]);
      wrap.append(h("div", { class: "dp-cprow" },
        go("X Axis", "cp-mx", () => about([0, 0], [1, 0])),
        go("Y Axis", "cp-my", () => about([0, 0], [0, 1])),
        go("Line…", "cp-mline", () => {
          sketcher.wantLine((ends) => about(ends[0], ends[1]));
          renderStatus();
        }),
      ));
    } else if (copyOpen === "pattern") {
      const seg = h("div", { class: "seg dp-cpseg" });
      for (const [circ, label] of [[false, "Linear"], [true, "Circular"]] as [boolean, string][]) {
        seg.append(h("button", { type: "button", class: copyIn.circular === circ ? "on" : "", "data-key": circ ? "cp-circ" : "cp-lin", onclick: () => {
          copyIn.circular = circ;
          renderInspector();
        } }, label));
      }
      wrap.append(seg, field("cp-count", "Count", () => copyIn.count, (v) => (copyIn.count = Math.max(2, Math.round(v))), { unit: "", integer: true, min: 2 }));
      if (copyIn.circular) {
        wrap.append(
          field("cp-cx", "Center X", () => copyIn.cx, (v) => (copyIn.cx = v)),
          field("cp-cy", "Center Y", () => copyIn.cy, (v) => (copyIn.cy = v)),
          field("cp-angle", "Angle", () => copyIn.angle, (v) => (copyIn.angle = v), { unit: "°", step: 15 }),
        );
      } else {
        wrap.append(
          field("cp-dx", "Step X", () => copyIn.dx, (v) => (copyIn.dx = v)),
          field("cp-dy", "Step Y", () => copyIn.dy, (v) => (copyIn.dy = v)),
        );
      }
      wrap.append(go("Add Pattern", "cp-pattern", () => add(patternProfiles(p, copyIn.circular
        ? { kind: "circular", count: copyIn.count, center: [copyIn.cx, copyIn.cy], angle: copyIn.angle }
        : { kind: "linear", count: copyIn.count, dx: copyIn.dx, dy: copyIn.dy }))));
    }
    return wrap;
  };
  const shapeFields = (i: number, p: Profile): HTMLElement => {
    const F = (key: string, label: string, get: () => number, setv: (v: number) => void, opts: any = {}) => {
      const write = (v: number, phase: "live" | "commit") => {
        if (Math.abs(v - get()) < 1e-9 * Math.max(1, Math.abs(v))) return false; // rounding noise from derived fields
        setv(v);
        return true;
      };
      // A field the shape stores can keep a parameter expression; a hand-typed number drops the expression.
      const expr: ExprSlot | undefined = SHAPE_KEYS[p.type].includes(key)
        ? {
            get: () => p.exprs?.[key],
            write: (v, e, phase) => {
              const moved = write(v, phase);
              if (e) (p.exprs ??= {})[key] = e;
              else if (p.exprs) {
                delete p.exprs[key];
                if (!Object.keys(p.exprs).length) delete p.exprs;
              }
              if (moved || e !== undefined || phase === "commit") changed(phase, i);
            },
          }
        : undefined;
      return endGroup(
        numField(key, label, get, (v, phase) => {
          if (!write(v, phase)) return;
          if (p.exprs) delete p.exprs[key];
          changed(phase, i);
        }, { ...opts, expr }),
      );
    };
    const box = h("div", { class: "dp-fields" });
    if (twodActive()) box.append(layerField(i, p));
    if (twodActive() && (p.type === "circle" || p.type === "slot" || (p.type === "rect" && p.cr))) box.append(calloutField(i, p));
    if (p.type === "rect") {
      box.append(
        F("x", "Center X", () => p.x, (v) => (p.x = v)),
        F("y", "Center Y", () => p.y, (v) => (p.y = v)),
        F("w", "Width", () => p.w, (v) => (p.w = v), { min: 0.001 }),
        F("h", "Height", () => p.h, (v) => (p.h = v), { min: 0.001 }),
        F("rot", "Rotation", () => p.rot ?? 0, (v) => (p.rot = v || undefined), { unit: "°", step: 5 }),
        F("cr", "Corner radius", () => p.cr ?? 0, (v) => (p.cr = v > 0 ? Math.min(v, Math.min(p.w, p.h) / 2) : undefined), { min: 0, step: 0.5 }),
      );
    } else if (p.type === "circle") {
      box.append(
        F("x", "Center X", () => p.x, (v) => (p.x = v)),
        F("y", "Center Y", () => p.y, (v) => (p.y = v)),
        F("r", "Radius", () => p.r, (v) => (p.r = v), { min: 0.0005 }),
        F("d", "Diameter", () => 2 * p.r, (v) => (p.r = v / 2), { min: 0.001 }),
      );
    } else if (p.type === "slot") {
      const len = () => Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
      const ang = () => (Math.atan2(p.y2 - p.y1, p.x2 - p.x1) * 180) / Math.PI;
      const setPolar = (L: number, a: number) => {
        p.x2 = p.x1 + L * Math.cos((a * Math.PI) / 180);
        p.y2 = p.y1 + L * Math.sin((a * Math.PI) / 180);
      };
      box.append(
        F("x1", "X1", () => p.x1, (v) => (p.x1 = v)),
        F("y1", "Y1", () => p.y1, (v) => (p.y1 = v)),
        F("x2", "X2", () => p.x2, (v) => (p.x2 = v)),
        F("y2", "Y2", () => p.y2, (v) => (p.y2 = v)),
        F("r", "Radius", () => p.r, (v) => (p.r = v), { min: 0.0005 }),
        F("len", "Length", len, (v) => setPolar(v, ang()), { min: 0 }),
        F("ang", "Angle", ang, (v) => setPolar(len(), v), { unit: "°", step: 5 }),
      );
    } else if (p.type === "text") {
      const words = h("input", { type: "text", value: p.text, spellcheck: false, "data-key": "text" }) as HTMLInputElement;
      words.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") words.blur();
      });
      words.addEventListener("change", () => {
        const t = words.value;
        if (!t.trim()) {
          words.value = p.text;
          return;
        }
        if (t === p.text) return;
        sketchLive = false;
        p.text = t;
        changed("commit", i);
        renderInspector();
      });
      fieldRefs.set("text", { input: words, get: () => 0, sync: () => {} });
      box.append(
        h("div", { class: "field dp-text" }, h("label", {}, "Text"), words),
        F("size", "Height", () => p.size, (v) => (p.size = v), { min: 0.01, step: 0.5 }),
        F("x", "Center X", () => p.x, (v) => (p.x = v)),
        F("y", "Center Y", () => p.y, (v) => (p.y = v)),
        F("rot", "Rotation", () => p.rot ?? 0, (v) => (p.rot = v || undefined), { unit: "°", step: 5 }),
      );
    } else if (p.type === "path") {
      // Points and segments are looked up by id on every read: solving replaces the objects.
      const pt = (id: number) => p.pts.find((o) => o.id === id)!;
      const sgOf = (id: number) => p.segs.find((o) => o.id === id)!;
      p.pts.map((o) => o.id).forEach((id) => {
        box.append(
          h(
            "div",
            { class: "dp-xy" },
            h("span", { class: "dp-vn", title: `Point ${id}` }, String(id)),
            F(`p${id}`, "X", () => pt(id)?.x ?? 0, (v) => pt(id) && (pt(id).x = v)),
            F(`q${id}`, "Y", () => pt(id)?.y ?? 0, (v) => pt(id) && (pt(id).y = v)),
          ),
        );
      });
      p.segs.map((o) => o.id).forEach((id) => {
        const ends = () => [pt(sgOf(id).a), pt(sgOf(id).b)];
        const chord = () => Math.hypot(ends()[1].x - ends()[0].x, ends()[1].y - ends()[0].y);
        if (sgOf(id).spline) return; // a spline is shaped by its points, dragged in the view
        if (!sgOf(id).bulge) {
          // The length of a line: the second end moves along the line.
          box.append(F(`sl${id}`, `Line ${id} length`, chord, (v) => {
            const [a, b] = ends();
            const l = chord() || 1;
            b.x = a.x + ((b.x - a.x) * v) / l;
            b.y = a.y + ((b.y - a.y) * v) / l;
          }, { min: 0.001 }));
        } else {
          box.append(F(`sr${id}`, `Arc ${id} radius`, () => bulgeArc([ends()[0].x, ends()[0].y], [ends()[1].x, ends()[1].y], sgOf(id).bulge!).r, (v) => {
            const sg = sgOf(id);
            const half = chord() / 2;
            const r = Math.max(v, half);
            // As for an outline: the arc keeps its side; a large arc (more than a half circle) stays large.
            const big = Math.abs(sg.bulge!) > 1;
            const sag = big ? r + Math.sqrt(Math.max(0, r * r - half * half)) : r - Math.sqrt(Math.max(0, r * r - half * half));
            sg.bulge = Math.sign(sg.bulge!) * (sag / half);
          }, { min: 0.001 }));
        }
      });
    } else {
      p.pts.forEach((_, k) => {
        box.append(
          h(
            "div",
            { class: "dp-xy" },
            h("span", { class: "dp-vn" }, String(k + 1)),
            F(`p${k}`, "X", () => p.pts[k][0], (v) => (p.pts[k] = [v, p.pts[k][1]])),
            F(`q${k}`, "Y", () => p.pts[k][1], (v) => (p.pts[k] = [p.pts[k][0], v])),
          ),
        );
      });
      // Corner fillets: one radius for every corner, then one per corner.
      const n = p.pts.length;
      const setFillet = (k: number, v: number) => {
        const f = (p.fillet ?? []).slice();
        while (f.length < n) f.push(0);
        f[k] = Math.max(0, v);
        if (f.some(Boolean)) p.fillet = f;
        else delete p.fillet;
      };
      const straight = (k: number) => !(p.bulge?.[k] || p.bulge?.[(k - 1 + n) % n]);
      const common = () => {
        const f = p.pts.map((_, k) => (straight(k) ? p.fillet?.[k] || 0 : null)).filter((v) => v !== null) as number[];
        return f.length && f.every((v) => v === f[0]) ? f[0] : 0;
      };
      box.append(F("fall", "Fillet all corners", common, (v) => p.pts.forEach((_, k) => setFillet(k, v)), { min: 0, step: 0.5 }));
      p.pts.forEach((_, k) => {
        if (straight(k)) box.append(F(`f${k}`, `Fillet at ${k + 1}`, () => p.fillet?.[k] || 0, (v) => setFillet(k, v), { min: 0, step: 0.5 }));
      });
      // Arc edges: the radius sets how far the edge bends between its two ends.
      p.pts.forEach((a, k) => {
        if (!p.bulge?.[k]) return;
        const b = () => p.pts[(k + 1) % n];
        box.append(
          F(`ar${k}`, `Arc radius ${k + 1} to ${((k + 1) % n) + 1}`, () => bulgeArc(p.pts[k], b(), p.bulge![k]).r, (v) => {
            const half = Math.hypot(b()[0] - p.pts[k][0], b()[1] - p.pts[k][1]) / 2;
            const r = Math.max(v, half);
            // Keep the arc on its side and no more than a half circle: sagitta = r - sqrt(r^2 - half^2).
            const sag = r - Math.sqrt(Math.max(0, r * r - half * half));
            p.bulge![k] = Math.sign(p.bulge![k]) * (sag / half);
          }, { min: 0.001 }),
        );
      });
    }
    box.append(copyTools(p));
    return box;
  };

  const shapeRows: Node[] = [];
  profs.forEach((p, i) => {
    const on = i === sel;
    const sum = h("small", {});
    refresh.push(() => (sum.textContent = profileLabel(p)[1]));
    sum.textContent = profileLabel(p)[1];
    const fixed = !!fixOf(i);
    const row = h(
      "div",
      { class: `dp-row dp-shape${on ? " on" : ""}`, "data-shape": String(i), onclick: () => selectShape(i) },
      h("span", { class: "dp-ic", html: ICONS[p.type] }),
      h("span", { class: "dp-name", title: p.external ? "Projected edge: follows the part and cannot be moved here" : p.construction ? "Construction shape: a guide that is not built" : "" }, p.external ? `Projected edge ${i + 1}` : p.construction ? (p.type === "poly" && p.pts.length === 2 ? `Centerline ${i + 1}` : `${shapeName(profs, i)}, guide`) : shapeName(profs, i)),
      sum,
      miniBtn(`dp-fix${fixed ? " on" : ""}`, fixed ? "Fixed in place: click to release" : "Fix this shape in place", "Fix", null, () => toggleFix(i)),
      miniBtn("dp-del", "Delete shape", null, ICONS.trash, () => {
        sketchLive = false;
        sketcher.selected = i;
        sketcher.selectedDim = null;
        sketcher.deleteSelected();
      }),
    );
    shapeRows.push(row);
    if (on) {
      shapeRows.push(shapeFields(i, p));
      reveal(`s:${i}`, row);
    }
  });

  // ----- dimensions and constraints -----
  const problemOf = (id: string) => sketcher.problems.get(id) ?? "";
  const dimShell = (d: SketchDim, main: HTMLElement[]) => {
    const msg = h("div", { class: "dp-msg" });
    const row = h(
      "div",
      {
        class: `dp-item${d.id === sketcher.selectedDim ? " on" : ""}`,
        "data-dim": d.id,
        onclick: (ev: Event) => {
          if ((ev.target as Element).closest("input,button")) return;
          sketchLive = false;
          sketcher.selectDim(d.id);
        },
        onmouseenter: () => sketcher.setHoverDim(d.id),
        onmouseleave: () => sketcher.setHoverDim(null),
      },
      ...main,
      msg,
    );
    const paint = () => {
      const t = problemOf(d.id);
      row.classList.toggle("bad", !!t);
      msg.textContent = t;
    };
    refresh.push(paint);
    paint();
    if (d.id === sketcher.selectedDim) reveal(`d:${d.id}`, row);
    return row;
  };
  const delBtn = (d: SketchDim, what: string) =>
    miniBtn("dp-del", `Delete ${what}`, null, ICONS.trash, () => {
      sketchLive = false;
      sketcher.removeDim(d.id);
    });

  const dimRows: Node[] = [];
  const conRows: Node[] = [];
  let nDims = 0;
  let nCons = 0;
  for (const d of sketcher.dims) {
    const k = kindOf(d);
    const desc = dimText(profs, d);
    if (!hasValue(k)) {
      nCons++;
      conRows.push(
        dimShell(d, [
          h("div", { class: "dp-line" }, h("span", { class: "dp-kind" }, kindLabel(k)), h("span", { class: "dp-desc", title: desc }, desc), delBtn(d, "constraint")),
        ]),
      );
      continue;
    }
    nDims++;
    const name = h("input", { type: "text", class: `dp-namein${d.name ? "" : " auto"}`, value: d.name ?? desc, spellcheck: false, title: desc, "data-dimname": d.id });
    name.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") name.blur();
      else if (ev.key === "Escape") {
        name.value = d.name ?? desc;
        name.blur();
      }
    });
    name.addEventListener("focus", () => name.select());
    name.addEventListener("change", () => {
      const t = name.value.trim();
      const next = t === "" || t === desc ? undefined : t;
      if (next !== d.name) {
        sketchLive = false;
        sketcher.updateDim(d.id, { name: next });
      }
      name.value = d.name ?? desc;
      name.classList.toggle("auto", !d.name);
    });
    const unit = k === "angle" ? "°" : getLengthUnit();
    let field: HTMLElement;
    if (d.driven) {
      const inp = h("input", { type: "text", class: "driven", readOnly: true, tabIndex: -1, "data-key": `dim:${d.id}` });
      const paint = () => (inp.value = `(${(k === "angle" ? fmtNum : fmtLen)(sketcher.values[d.id] ?? d.value, 4)})`);
      refresh.push(paint);
      paint();
      field = h("div", { class: "field dp-val" }, h("label", {}, kindLabel(k)), inp, h("span", { class: "unit" }, unit));
    } else {
      field = endGroup(numField(`dim:${d.id}`, kindLabel(k), () => d.value, (v, phase) => dimChange(d.id, { value: v, expr: undefined }, phase), {
        unit,
        length: k !== "angle",
        step: k === "angle" ? 5 : 1,
        expr: { get: () => d.expr, write: (v, expr, phase) => dimChange(d.id, { value: v, expr }, phase) },
      }));
      field.classList.add("dp-val");
    }
    field.append(
      miniBtn(`dp-drv${d.driven ? " on" : ""}`, d.driven ? "Driven: measured only. Click to make this a driving dimension" : "Make this a driven (measured only) dimension", "Driven", null, () => {
        sketchLive = false;
        const measured = sketcher.values[d.id];
        if (d.driven) sketcher.updateDim(d.id, { driven: undefined, ...(Number.isFinite(measured) ? { value: measured } : {}) });
        else sketcher.updateDim(d.id, { driven: true });
        renderInspector();
      }),
    );
    dimRows.push(dimShell(d, [h("div", { class: "dp-line" }, h("span", { class: "dp-ic", html: DP_ICON[k] ?? "" }), name, delBtn(d, "dimension")), field]));
  }
  if (!nDims) dimRows.push(h("div", { class: "note" }, "None"));
  if (!nCons) conRows.push(h("div", { class: "note" }, "None"));

  el.append(section("shapes", "Shapes", profs.length, ...shapeRows), section("dims", "Dimensions", nDims, ...dimRows), section("cons", "Constraints", nCons, ...conRows));

  // ----- add -----
  if (sel !== null && profs[sel]) {
    const i = sel;
    const onOrigin = sketcher.dims.some((d) => kindOf(d) === "coincident" && d.a.kind === "origin" && d.b.kind === "profile" && d.b.index === i && d.b.at === "center");
    const center = miniBtn("dp-wide", "Constrain the center of this shape to the origin", "Center on origin", null, () => {
      sketchLive = false;
      sketcher.addDim({ id: newId("dm"), kind: "coincident", a: { kind: "origin" }, b: { kind: "profile", index: i, at: "center" }, axis: "x", value: 0 });
      renderInspector();
    });
    if (onOrigin) (center as HTMLButtonElement).disabled = true;
    const fixed = !!fixOf(i);
    el.append(h("div", { class: "dp-add" }, h("span", {}, "Add"), center, miniBtn(`dp-wide${fixed ? " on" : ""}`, "Fix this shape in place", fixed ? "Unfix" : "Fix", null, () => toggleFix(i))));
  }

  el.scrollTop = dpScroll;
  el.onscroll = () => (dpScroll = el.scrollTop);
  // Dimensions added or removed from the canvas tools change the lists: rebuild when the structure differs.
  const sig = () => `${sketcher.profiles.length}|${sketcher.dims.map((d) => `${d.id}${d.driven ? "d" : ""}${d.name ?? ""}`).join(",")}`;
  const built = sig();
  const builtProfs = sketcher.profiles;
  panelRefresh = () => {
    if (sketcher.profiles !== builtProfs || sig() !== built) {
      if (!el.contains(document.activeElement)) renderInspector();
      return;
    }
    refresh.forEach((f) => f());
  };
}

// ===== dimension panel: state and small helpers (sketch inspector) =====
let sketchLive = false;
/** Open state of the collapsible sections, kept for the session. */
const dpOpen: Record<string, boolean> = {};
let dpSketch = "";
let dpScroll = 0;
let dpRevealed = "";
/** The copy form open under the selected shape of a sketch, and the numbers in it, kept for the session. */
let copyOpen: "offset" | "mirror" | "pattern" | null = null;
const copyIn = { dist: 1, count: 3, dx: 10, dy: 0, cx: 0, cy: 0, angle: 360, circular: false };
/** Refreshes the live parts of the panel (status, measured values, problems) without rebuilding it. */
let panelRefresh: (() => void) | null = null;
const DP_SVG = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const DP_ICON: Record<string, string> = {
  chev: DP_SVG('<path d="M9 6l6 6-6 6"/>'),
  dx: DP_SVG('<path d="M4 7v10M20 7v10M4 12h16M8 9l-4 3 4 3M16 9l4 3-4 3"/>'),
  dy: DP_SVG('<path d="M7 4h10M7 20h10M12 4v16M9 8l3-4 3 4M9 16l3 4 3-4"/>'),
  dist: DP_SVG('<g transform="rotate(-38 12 12)"><path d="M3 7v10M21 7v10M3 12h18M7 9.5L3 12l4 2.5M17 9.5L21 12l-4 2.5"/></g>'),
  pline: DP_SVG('<path d="M3 19h18"/><path d="M12 5v14M9 8.5L12 5l3 3.5"/><circle cx="12" cy="5" r="1.3" fill="currentColor"/>'),
  angle: DP_SVG('<path d="M4 19h16M4 19L16 6"/><path d="M13 19a9 9 0 0 0-2.6-6.2"/>'),
};

// ----- orientation gizmo and view buttons -----

function renderGizmo(): void {
  const ax = viewer.screenAxes();
  const L = 30;
  const items: { name: string; v: V2; depth: number; color: string }[] = [
    { name: "X", v: ax.x, depth: ax.depth[0], color: "#e8590c" },
    { name: "Y", v: ax.y, depth: ax.depth[1], color: "#1c7ed6" },
    { name: "Z", v: ax.z, depth: ax.depth[2], color: "#7048e8" },
  ];
  items.sort((a, b) => a.depth - b.depth);
  let s = `<svg viewBox="-42 -42 84 84"><circle r="40" fill="rgba(255,255,255,0.55)" stroke="#dde2e9"/>`;
  for (const it of items) {
    const x = it.v[0] * L;
    const y = it.v[1] * L;
    const op = it.depth < -0.05 ? 0.45 : 1;
    s += `<line x1="0" y1="0" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${it.color}" stroke-width="2.2" stroke-linecap="round" opacity="${op}"/>`;
    s += `<g data-axis="${it.name}" style="cursor:pointer" opacity="${op}"><circle cx="${(x * 1.2).toFixed(1)}" cy="${(y * 1.2).toFixed(1)}" r="8" fill="${it.color}"/><text x="${(x * 1.2).toFixed(1)}" y="${(y * 1.2 + 3.8).toFixed(1)}" text-anchor="middle" fill="#fff">${it.name}</text></g>`;
  }
  s += `</svg>`;
  $("gizmo").innerHTML = s;
}

function setupGizmo(): void {
  $("gizmo").addEventListener("click", (ev) => {
    const g = (ev.target as Element).closest("[data-axis]");
    if (!g) return;
    const a = g.getAttribute("data-axis");
    const flip = (ev as MouseEvent).shiftKey;
    if (a === "X") viewer.view(flip ? "left" : "right");
    if (a === "Y") viewer.view(flip ? "front" : "back");
    if (a === "Z") viewer.view(flip ? "bottom" : "top");
  });
  const vb = $("viewbtns");
  const mk = (label: string, title: string, fn: () => void) => h("button", { title, onclick: fn }, label);
  vb.append(
    mk("Fit", "Fit the part in view (Space)", () => viewer.fit()),
    mk("Iso", "Isometric view (0)", () => viewer.view("iso")),
    mk("Front", "Front view (1)", () => viewer.view("front")),
    mk("Top", "Top view (2)", () => viewer.view("top")),
    mk("Right", "Right view (3)", () => viewer.view("right")),
    h("span", { class: "vsep" }),
    // Measure, Section and Render look at the model and change nothing.
    h("button", { id: "measurebtn", title: "Measure distances, sizes and angles (M)", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); if (asm.active) asm.toggleMeasure(); else toggleMeasure(); } }, "Measure"),
    h("button", { id: "sectionbtn", title: "Cut the view with a plane to see inside (the part is unchanged)", onclick: () => toggleSection() }, "Section"),
    h("button", { id: "renderbtn", title: "Quick render: the finished model with no edge lines, each part in the look of the chosen material, over a soft shadow", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleQuickRender(); } }, "Render"),
    // Shown with the Render view only: the shadow on the ground, on or off. A picture of the view follows the choice.
    h("button", { id: "shadowbtn", class: viewer.groundShadowOn ? "on" : "", hidden: !viewer.quickRender, title: "The shadow on the ground in the Render view, on or off. A picture of the view follows the choice", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleShadow(); } }, "Shadow"),
  );
  // Claude stands apart, at the bottom right of the view, where the box of Claude opens.
  $("assistwrap").replaceChildren(h("button", { id: "assistbtn", title: "Ask Claude to make or change the part from a description", onclick: () => toggleAssist() }, "Claude"));
  // The sheet of keys opens from the top right corner of the window.
  if (!document.getElementById("helpbtn")) $("app").append(h("button", { id: "helpbtn", title: "Keyboard shortcuts (?)", onclick: () => toggleHelp() }, "?"));
}

// ---------- shortcut sheet ----------

/** The keys that work in the workspace on screen: the part tools, a profile being drawn, or an assembly. */
function shortcutList(): { title: string; rows: [string, string][]; note?: string }[] {
  const view: [string, string][] = [["Space", "Fit the view"], ["0 1 2 3", "Isometric, front, top, right view"], ["Drag", "Orbit"], ["Shift + drag", "Pan"], ["Scroll", "Zoom"]];
  const file: [string, string][] = [["⌘Z  ⇧⌘Z", "Undo, redo"], ["⌘S  ⇧⌘S", "Save, save as"], ["⌘O", "Open"], ["?", "This sheet"]];
  if (asm.active) {
    return [
      { title: "Assembly", rows: [["Click", "Select a placed part"], ["Double-click  Enter", "Edit the part"], ["G", "Move handle"], ["R", "Turn handle"], ["A", "Mate two faces"], ["M", "Measure between two faces"], ["K", "Check for overlaps"], ["D", "One more of the selected part"], ["I", "Show the selected part by itself, or all parts again"], ["Delete", "Delete the selected part or mate"], ["Esc", "Drop the selection, or leave the tool"]] },
      { title: "View", rows: view },
      { title: "File", rows: file },
    ];
  }
  if (state.mode.kind === "sketch") {
    return [
      { title: "Drawing a profile", rows: [["V", "Select"], ["L", "Line (A switches the next piece to an arc)"], ["S", "Spline through points"], ["R  T", "Rectangle from a corner, from the center"], ["C", "Circle"], ["O", "Slot"], ["W", "Text"], ["D", "Dimension"], ["K  U  B", "Trim, extend, split"], ["Y", "Project an edge of the part"], ["X", "Make the selected line a construction line, or a solid line again"], ["Enter", "Close the outline; then finish the profile"], ["Shift + Enter", "End a chain of lines open (a path)"], ["Delete", "Delete the selected shape"], ["Esc", "Stop the tool; then finish the profile"]] },
      { title: "Constraints", rows: CONSTRAINT_KEYS.map((c) => [c.key, c.label] as [string, string]) },
      { title: "View", rows: view },
    ];
  }
  return [
    { title: "Part", rows: [["S", "Profile"], ["E", "Extrude"], ["C", "Extrude as a cut"], ["F", "Fillet the selected edges"], ["H", "Hole"], ["P", "Push/Pull the selected face"], ["M", "Measure"], ["Click a face", "Edit the feature that made the face"], ["Double-click a face", "Draw a profile on the face"], ["Shift + click", "Add to the selection"], ["Delete", "Delete the feature selected in the list"], ["Esc", "Drop the selection"]], note: "The other tools, Revolve, Chamfer, Shell, Pattern and Mirror among them, start from the toolbar. While a profile is drawn, ? lists the keys for drawing." },
    { title: "View", rows: view },
    { title: "File", rows: file },
  ];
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
  // The last column ends with the ways into the tutorials (in the desktop app, also Window > Quick Tutorial and
  // Window > Make a Part).
  panel.lastElementChild!.append(
    h("button", { class: "btn help-tour", "data-key": "help-tour", onclick: () => startTour() }, "Quick Tutorial"),
    h("button", { class: "btn help-tour", "data-key": "help-parttour", onclick: () => startTour("part") }, "Make a Part"),
  );
  $("viewport").append(panel);
}

// ---------- Tutorials: the Quick Tutorial, and Make a Part ----------

/** The tutorial in progress, and the tabs of its part and of its assembly. */
let tour: Tour | null = null;
let tourPart = "";
let tourAsm = "";
/** The waits of the shows are multiplied by this (tests run the shows faster). */
let tourPace = 1;

/** What Show Me starts a step over from: the part, the assembly and the assembly tab as the card found them. */
interface TourSaved {
  part: string | null;
  asm: string | null;
  asmTab: string;
}

/** Where the part, and the profile open now, lie on screen: for the card of Make a Part to keep clear of. */
function partOnScreen(): DOMRect[] {
  const pts: V3[] = [];
  const b = state.result?.bbox;
  if (b && state.result?.mesh) for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) pts.push([x, y, z]);
  if (state.mode.kind === "sketch") for (const p of sketcher.profiles) for (const q of profileOutline(p, 8)) pts.push(toWorld(sketcher.frame, q));
  if (!pts.length) return [];
  const c = $("canvas").getBoundingClientRect();
  const xy = pts.map((p) => viewer.project(p));
  const xs = xy.map((q) => c.left + q[0]);
  const ys = xy.map((q) => c.top + q[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  return [new DOMRect(x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0)];
}

/** The two tutorials: the Quick Tutorial, and Make a Part. */
type TourKind = "quick" | "part";

/**
 * Window > Quick Tutorial, or Window > Make a Part: a new part in a new tab, with the card at the first step.
 * The Quick Tutorial goes on into an assembly; Make a Part stays in the part.
 */
function startTour(kind: TourKind = "quick"): void {
  tour?.close();
  toggleHelp(false);
  // The tutorials point at the feature list.
  foldLeft(false);
  const part = kind === "part";
  void inNewTab(() => setDocument({ ...emptyDocument(), name: part ? "Thruster" : "Plate", units: "mm" })).then(() => {
    tourPart = activeTab;
    tourAsm = "";
    tour = openTour({
      name: part ? "Make a Part" : "Quick Tutorial",
      steps: part ? partSteps() : tourSteps(),
      ...(part ? { dwell: 2600, avoid: partOnScreen } : {}),
      away: (s) => {
        const want = s.tab === "part" ? tourPart : s.tab === "assembly" ? tourAsm : "";
        if (!want || want === activeTab) return null;
        const t = tabs.find((q) => q.id === want);
        if (!t) {
          tour?.close();
          toast("The tutorial ended: the tab of the tutorial was closed", 4200);
          return null;
        }
        return t.name;
      },
      goTo: (s) => switchTab(s.tab === "assembly" ? tourAsm : tourPart),
      pace: () => tourPace,
      save: (s): TourSaved => ({
        part: s.tab === "part" && activeTab === tourPart ? JSON.stringify(state.doc) : null,
        asm: s.tab === "assembly" && activeTab === tourAsm ? asm.keepPoint() : null,
        asmTab: tourAsm,
      }),
      rewind: async (s, saved) => {
        const was = saved as TourSaved | undefined;
        if (!was) return;
        tourQuiet();
        // A step before the assembly starts over without the assembly: the tab of the assembly closes (after the
        // question of the app, if the assembly holds changes) and the assembly step makes a new one.
        if (!was.asmTab && tourAsm) {
          const old = tourAsm;
          tourAsm = "";
          if (s.tab === "any" && activeTab === old) await switchTab(tourPart);
          await closeTab(old);
        }
        if (was.part !== null && activeTab === tourPart && JSON.stringify(state.doc) !== was.part) {
          pushUndo();
          restore(was.part);
          await tourBuilt();
        }
        if (was.asm !== null && activeTab === tourAsm) await asm.rewindTo(was.asm);
      },
      toast: (m) => toast(m, 4200),
      closing: part
        ? {
            title: "The end of the tutorial",
            text: "The thruster stays open in the tab. ⌘S saves the part with the history of features. Export > STEP writes the solid for a machine shop. Export > For 3D Printing prepares the part for a printer. Window > Help, or the ? key, lists the keys of the tools.",
          }
        : {
            title: "The end of the tutorial",
            text: "The plate and the assembly stay open in their tabs, for more tries. Window > Help, or the ? key, lists the keys of the tools.",
          },
      onClose: () => {
        tour = null;
        renderTree(); // the start card of an empty part comes back
      },
    });
    renderTree(); // the start card stands aside while the tutorial runs
  });
}

/** Leave whatever the user was in the middle of, so that Show Me starts from a quiet app. */
function tourQuiet(): void {
  closeMenu();
  if (asm.active) {
    if (asm.tool !== "move") asm.setTool("move");
    return;
  }
  if (state.mode.kind === "sketch") finishSketch(false);
  else if (state.mode.kind !== "idle") cancelMode();
  if (measure.active) toggleMeasure(false);
  if (guide) {
    guide = null;
    renderInspector();
  }
  if (rollback !== null) setRollback(null);
  state.sel = [];
  viewer.setSelection([]);
}

/** The geometry is built for the features as they are now. */
async function tourBuilt(): Promise<void> {
  await rebuild();
}

/** Ring a control, and give the eye time to find the ring. */
async function tourPoint(kit: ShowKit, el: Element | null, ms = 1100): Promise<void> {
  kit.point(el);
  await kit.pause(ms);
}

/**
 * Move something smoothly over the given time: `frame` is called with the fraction done, eased at both ends. Done at
 * once when Next does the step.
 */
async function tourGlide(kit: ShowKit, ms: number, frame: (t: number) => void | Promise<void>, frames = Math.round(ms / 40)): Promise<void> {
  if (kit.quick) return void (await frame(1));
  const n = Math.max(2, frames);
  for (let k = 1; k <= n; k++) {
    await frame(0.5 - 0.5 * Math.cos((Math.PI * k) / n));
    if (k < n) await kit.pause(ms / n);
  }
}

/** Change the distance of an extrude in whole millimeters, the part built at each, as one undo step. */
async function tourDrive(kit: ShowKit, ex: ExtrudeFeature, to: number): Promise<void> {
  const from = ex.distance;
  const n = kit.quick ? 1 : Math.max(1, Math.min(12, Math.round(Math.abs(to - from))));
  for (let k = 1; k <= n; k++) {
    const v = k === n ? to : Math.round(from + ((to - from) * k) / n);
    edit(() => (ex.distance = v), k === n ? "commit" : "live");
    renderInspector();
    await tourBuilt();
    if (k < n) await kit.pause(170);
  }
}

/** The flat face on top of the part, the largest at the greatest height. */
function tourTop(faces: FaceMeta[] = state.result?.faces ?? []): FaceMeta {
  const up = faces.filter((f) => f.planar && f.n[2] > 0.999);
  const z = Math.max(...up.map((f) => f.c[2]));
  const top = up.filter((f) => f.c[2] > z - 1e-6).sort((a, b) => b.area - a.area)[0];
  if (!top) throw new Error("The part has no flat face on top. Go back to the first step");
  return top;
}

/** A point on top of the part, a fraction of the width left (-) or right (+) of the middle. */
function tourSpot(across: number): V3 {
  const b = state.result?.bbox;
  if (!b) throw new Error("The part has no solid yet. Go back to the first step");
  return [(b.min[0] + b.max[0]) / 2 + across * (b.max[0] - b.min[0]), (b.min[1] + b.max[1]) / 2, b.max[2]];
}

const tourExtrude = (): ExtrudeFeature | undefined => features().find((f): f is ExtrudeFeature => f.type === "extrude" && f.op === "add");
const tourCut = (doc: PartDocument = state.doc): ExtrudeFeature | undefined => doc.features.find((f): f is ExtrudeFeature => f.type === "extrude" && f.op === "cut");
const tourHole = (doc: PartDocument = state.doc): HoleFeature | undefined => doc.features.find((f): f is HoleFeature => f.type === "hole");
/** A control of the tool bar, by its label. */
const tourTool = (label: string): Element | null => document.querySelector(`#tools [data-tool="${label}"]`);
/** A button of the banner above the view (the tools of a profile, Finish, Done), by its label. */
const tourBanner = (label: string): Element | null => document.querySelector(`#banner [data-tool="${label}"]`);
/** The first shape of a kind drawn in the profile open now (guides left out). */
const tourShape = <K extends "rect" | "circle">(type: K): Extract<Profile, { type: K }> | undefined =>
  sketcher.profiles.find((p): p is Extract<Profile, { type: K }> => p.type === type && !p.construction);
const tourField = (key: string): Element | null => document.querySelector(`#inspector input[data-key="${key}"]`);
/** The Distance field, while the given feature is open in the panel. */
const tourDistance = (f: Feature | undefined): Element | null => (f && state.selFeature === f.id && state.mode.kind === "idle" ? tourField("distance") : null);
/** A button of a segmented choice in the panel, by its words. */
const tourSeg = (words: string): Element | null => [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === words) ?? null;
/** A row of the feature list. */
const tourRow = (f: Feature | undefined): Element | null => (f ? document.querySelector(`#left .row[data-id="${f.id}"]`) : null);

/** The plate of the tutorial in its assembly: the first placement. */
function tourPlate(): { inst: AsmInstance; doc: PartDocument; faces: FaceMeta[] } {
  const a = asm.asm;
  const inst = a?.instances[0];
  const part = a && inst ? partOf(a, inst) : undefined;
  if (!a || !inst || !part) throw new Error("The assembly of the tutorial has no plate. Go back a step");
  return { inst, doc: part.doc, faces: asm.facesOf(inst.id) };
}

/** The round faces of a part that stand upright (holes and cuts drilled from the top), made by the given feature. */
const tourBores = (faces: FaceMeta[], featureId?: string): FaceMeta[] =>
  faces.filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999 && (!featureId || f.name?.split(".")[0] === featureId));

/** The placements of an assembly made from a piece of the hardware library. */
function tourPieces(kind: HardwareKind): AsmInstance[] {
  const a = asm.asm;
  const standard = hardwareFamily(kind).standard;
  return a ? a.instances.filter((i) => partOf(a, i)?.source === standard) : [];
}
const tourMated = (inst: AsmInstance): boolean => (asm.asm?.mates ?? []).some((m) => m.a.inst === inst.id || m.b.inst === inst.id);

/** The angle between two directions, in degrees. */
const tourAngle = (a: V3, b: V3): number => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

/** A direction turned about an axis through the given angle, in radians. */
function tourTurn(v: V3, axis: V3, angle: number): V3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
  const x: V3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
  return [0, 1, 2].map((k) => v[k] * c + x[k] * s + axis[k] * d * (1 - c)) as V3;
}

function tourSteps(): TourStep[] {
  let thickStart = 0;
  let changeStart = 0;
  let viewStart = viewer.getView();
  let turned = false;
  let zoomed = false;
  let sectionStart: number | null = null;
  let sectionMoved = false;
  const measured = new Set<string>();
  let sawDrawing = false;
  let sawExplode = false;
  const desktop = !!native;
  return [
    {
      title: "Draw a profile",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourExtrude(),
      text() {
        const m = state.mode;
        if (this.done()) return "Mill made a solid from the profile at once. The next step sets the thickness of the extrude.";
        if (m.kind === "pickPlane") return "Click the plane named Top (XY) to draw on that plane.";
        if (m.kind === "sketch") {
          const rect = tourShape("rect");
          if (!rect) return "Press T, or click Center rect, and drag outward from the middle of the grid to draw a rectangle.";
          return rect.w === 80 && rect.h === 50 ? "Click Finish to finish the profile." : "Type 80 in Width and 50 in Height in the panel at the right, then click Finish.";
        }
        return "A part starts from a profile, a flat outline. Click Profile.";
      },
      target() {
        const m = state.mode;
        if (m.kind === "sketch") {
          const rect = tourShape("rect");
          if (!rect) return tourBanner("Center rect");
          return rect.w !== 80 ? tourField("w") : rect.h !== 50 ? tourField("h") : tourBanner("Finish");
        }
        return m.kind === "idle" && !this.done() ? tourTool("Profile") : null;
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Profile"));
        toolSketch();
        kit.point(null);
        await kit.pause(1400);
        startSketch({ kind: "base", name: "XY" });
        await kit.pause(1600);
        await tourPoint(kit, tourBanner("Center rect"));
        sketcher.setTool("crect");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await tourGlide(kit, 1800, (t) => {
          sketcher.setState({ profiles: [{ type: "rect", x: 0, y: 0, w: 80 * t, h: 50 * t }], dims: [] });
          sketcher.render();
        });
        sketcherSnapshot = sketcher.state();
        renderBanner();
        renderInspector();
        await kit.pause(600);
        await tourPoint(kit, tourField("w"), 1300);
        await tourPoint(kit, tourField("h"), 1300);
        await tourPoint(kit, tourBanner("Finish"), 1300);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(800);
      },
    },
    {
      title: "Set the thickness",
      tab: "part",
      enter: () => (thickStart = tourExtrude()?.distance ?? 0),
      done: () => !!tourExtrude() && tourExtrude()!.distance !== thickStart,
      text() {
        const ex = tourExtrude();
        if (this.done()) return "The plate has the new thickness. Any number in the panel can change again later.";
        if (ex && state.selFeature !== ex.id) return `Click ${ex.name} in the list at the left.`;
        return "Type 10 in Distance and press Enter, or drag the arrow in the view.";
      },
      target() {
        const ex = tourExtrude();
        if (!ex || this.done()) return null;
        return state.selFeature === ex.id ? tourDistance(ex) : tourRow(ex);
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude yet. Go back a step");
        await tourPoint(kit, tourRow(ex));
        selectFeature(ex.id);
        await kit.pause(700);
        await tourPoint(kit, tourDistance(ex), 1200);
        await tourDrive(kit, ex, ex.distance === 10 ? 12 : 10);
        await kit.pause(800);
      },
    },
    {
      title: "Turn the view",
      tab: "part",
      enter: () => {
        viewStart = viewer.getView();
        turned = false;
      },
      done: () => (turned ||= tourAngle(viewer.getView().dir, viewStart.dir) > 20),
      text() {
        if (this.done()) return "Space fits the part to the view again. The keys 0 to 3 give the standard views.";
        return "Drag in the view to turn the part.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        const v = viewer.getView();
        await kit.pause(500);
        await tourGlide(kit, 6000, (t) => viewer.setView({ ...v, dir: tourTurn(v.dir, v.up, 2 * Math.PI * t) }, false));
        turned = true;
        await kit.pause(500);
      },
    },
    {
      title: "Zoom in and out",
      tab: "part",
      enter: () => {
        viewStart = viewer.getView();
        zoomed = false;
      },
      done: () => (zoomed ||= Math.abs(Math.log(viewer.getView().zoom / viewStart.zoom)) > 0.15),
      text() {
        if (this.done()) return "The zoom follows the pointer, so that the part under the pointer stays in view.";
        return "Scroll in the view to zoom in and out.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        const v = viewer.getView();
        await kit.pause(500);
        await tourGlide(kit, 2200, (t) => viewer.setView({ ...v, zoom: v.zoom * (1 + 0.9 * t) }, false));
        zoomed = true;
        await kit.pause(1200);
        await tourGlide(kit, 2200, (t) => viewer.setView({ ...v, zoom: v.zoom * (1.9 - 0.9 * t) }, false));
        await kit.pause(500);
      },
    },
    {
      title: "Cut through the plate",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourCut()?.throughAll,
      text() {
        const m = state.mode;
        const cut = tourCut();
        if (this.done()) return "The cut goes through the plate. An arrow dragged into the part also cuts.";
        if (m.kind === "pickPlane") return "Click the top face of the plate to draw on that face.";
        if (m.kind === "sketch") {
          const circle = tourShape("circle");
          if (!circle) return "Press C, or click Circle, and drag from a point left of the middle to draw a circle.";
          return circle.r === 5 ? "Click Finish to finish the profile." : "Type 10 in Diameter in the panel at the right, then click Finish.";
        }
        if (cut) return state.selFeature === cut.id ? "Choose Through all in the panel, so that the cut goes through the plate." : `Click ${cut.name} in the list at the left, then choose Through all in the panel.`;
        return "Press C to start a cut, then click the top face of the plate to draw on that face.";
      },
      target() {
        const m = state.mode;
        const cut = tourCut();
        if (this.done()) return null;
        if (m.kind === "sketch") {
          const circle = tourShape("circle");
          return circle && circle.r !== 5 ? tourField("d") : tourBanner(circle ? "Finish" : "Circle");
        }
        if (cut && m.kind === "idle") {
          if (state.selFeature !== cut.id) return tourRow(cut);
          return [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === "Through all") ?? null;
        }
        return null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        kit.say("The C key starts a cut, which needs a profile on a plane or a flat face.");
        await kit.pause(1600);
        toolExtrude("cut");
        await kit.pause(1400);
        kit.say("A click on the top face of the plate starts a profile on that face.");
        await kit.pause(1400);
        const plane: PlaneRef = { kind: "face", sig: faceSig(top) };
        startSketch(plane, "cut");
        kit.say("");
        await kit.pause(1600);
        const b = state.result!.bbox!;
        const r = Math.min(5, 0.12 * Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]));
        const [x, y] = toLocal(frameOf(plane, state.result?.frames), tourSpot(-0.25));
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await tourGlide(kit, 1500, (t) => {
          sketcher.setState({ profiles: [{ type: "circle", x, y, r: r * t }], dims: [] });
          sketcher.render();
        });
        sketcherSnapshot = sketcher.state();
        renderBanner();
        renderInspector();
        await kit.pause(600);
        await tourPoint(kit, tourField("d"), 1300);
        await tourPoint(kit, tourBanner("Finish"), 1300);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        const cut = tourCut();
        if (!cut) throw new Error("The cut was not made");
        await kit.pause(1200);
        selectFeature(cut.id);
        await kit.pause(600);
        await tourPoint(kit, [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === "Through all") ?? null, 1300);
        edit(() => (cut.throughAll = true));
        renderInspector();
        await tourBuilt();
        await kit.pause(900);
      },
    },
    {
      title: "Add a counterbored hole",
      tab: "part",
      done: () => state.mode.kind === "idle" && !!tourHole()?.positions.length,
      text() {
        const m = state.mode;
        if (this.done()) return "The hole keeps a standard size. The panel changes the size, the kind and the fit at any time.";
        if (m.kind === "holePick") return "Click the top face of the plate.";
        if (m.kind === "holePlace") {
          const f = featureById(m.id);
          if (f?.type === "hole" && f.positions.length) return "Click Done, or press Enter. More clicks on the face place more holes of the same kind.";
          return f?.type === "hole" && f.kind !== "counterbore" ? "Click Cbore in the panel for a counterbored hole, then click the face right of the middle to place the hole." : "Click the face right of the middle to place the hole.";
        }
        return "Click Hole, then click the top face of the plate.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (m.kind === "holePlace") {
          const f = featureById(m.id);
          if (f?.type === "hole" && f.positions.length) return tourBanner("Done");
          return f?.type === "hole" && f.kind !== "counterbore" ? tourSeg("Cbore") : null;
        }
        return m.kind === "idle" ? tourTool("Hole") : null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        await tourPoint(kit, tourTool("Hole"));
        toolHole();
        kit.point(null);
        await kit.pause(1400);
        startHoles(faceSig(top));
        const m = state.mode;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type !== "hole") throw new Error("The hole was not started");
        await kit.pause(1000);
        await tourPoint(kit, tourSeg("Cbore"), 1300);
        edit(() => Object.assign(f, defaultHole("counterbore", "iso", "M6", "normal")));
        renderInspector();
        kit.point(null);
        await kit.pause(1300);
        const at = toLocal(holeFrameOf(f), tourSpot(0.25));
        edit(() => f.positions.push([at[0], at[1]]));
        renderInspector();
        renderBanner();
        await kit.pause(1400);
        await tourPoint(kit, tourBanner("Done"), 1300);
        exitHolePlace();
        kit.point(null);
        await tourBuilt();
        await kit.pause(800);
      },
    },
    {
      title: "Round the top edges",
      tab: "part",
      done: () => state.mode.kind === "idle" && features().some((f) => f.type === "fillet" && f.edges.length > 0),
      text() {
        const m = state.mode;
        if (this.done()) return "Radius, in the panel, sets the size of the round.";
        if (m.kind === "pickRefs") {
          const f = featureById(m.id);
          return f?.type === "fillet" && f.edges.length ? "Click Done, or press Enter, when the edges are chosen." : "Click the four edges round the top face.";
        }
        return "Click Fillet, then click the four edges round the top face.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (m.kind === "pickRefs") {
          const f = featureById(m.id);
          return f?.type === "fillet" && f.edges.length ? tourBanner("Done") : null;
        }
        return m.kind === "idle" ? tourTool("Fillet") : null;
      },
      async show(kit) {
        tourQuiet();
        const top = tourTop();
        const z = top.c[2];
        const edges = (state.result?.edges ?? []).filter((e) => e.type === "LINE" && !e.seam && Math.abs(e.a[2] - z) < 1e-6 && Math.abs(e.b[2] - z) < 1e-6);
        if (!edges.length) throw new Error("The top face has no straight edges to round");
        kit.say("The four top edges are picked in the view first. Fillet then rounds the picked edges.");
        for (let k = 1; k <= edges.length; k++) {
          state.sel = edges.slice(0, k).map((e) => ({ kind: "edge" as const, id: e.id }));
          viewer.setSelection(state.sel);
          renderStatus();
          await kit.pause(700);
        }
        await kit.pause(600);
        kit.say("");
        await tourPoint(kit, tourTool("Fillet"), 1300);
        toolEdgeFeature("fillet");
        kit.point(null);
        const f = featureById(state.selFeature);
        if (f?.type === "fillet") edit(() => (f.radius = 2));
        renderInspector();
        await tourBuilt();
        await kit.pause(1000);
      },
    },
    {
      title: "Change a feature",
      tab: "part",
      enter: () => (changeStart = tourExtrude()?.distance ?? 0),
      done: () => !!tourExtrude() && tourExtrude()!.distance !== changeStart,
      text() {
        const ex = tourExtrude();
        if (this.done()) return `The features after ${ex?.name ?? "the extrude"} were built again on the new plate.`;
        if (ex && state.selFeature === ex.id) return "Type 15 in Distance and press Enter. The cut, the hole and the round follow the thicker plate.";
        return `Click a side face of the plate. Mill opens ${ex?.name ?? "the extrude"}, the feature that made the face.`;
      },
      target() {
        return this.done() ? null : tourDistance(tourExtrude());
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude. Go back to the first step");
        const side = (state.result?.faces ?? []).filter((f) => f.planar && f.n[1] < -0.999 && featureOfFace(f)?.id === ex.id).sort((a, b) => b.area - a.area)[0];
        kit.say("A click on a side face of the plate opens the feature that made the face.");
        await kit.pause(1200);
        if (side) {
          state.sel = [{ kind: "face", id: side.id }];
          viewer.setSelection(state.sel);
        }
        selectFeature(ex.id);
        featureFromFace = !!side;
        renderStatus();
        await kit.pause(1400);
        kit.say("");
        await tourPoint(kit, tourDistance(ex), 1200);
        await tourDrive(kit, ex, ex.distance === 15 ? 16 : 15);
        kit.point(null);
        await kit.pause(800);
      },
    },
    {
      title: "Name a value",
      tab: "part",
      done: () => !!state.doc.params?.length && !!tourExtrude()?.exprs?.distance,
      text() {
        const ex = tourExtrude();
        if (this.done()) return "A new value of t, in the Parameters panel, changes the plate.";
        if (!paramsShown) return "Choose View > Parameters. The panel holds named values, which any number of the part can use.";
        if (!state.doc.params?.length) return "Click + in the Parameters panel. Name the new parameter t and set the value to 12.";
        const name = state.doc.params[0].name;
        return ex && state.selFeature === ex.id ? `Type ${name} in Distance and press Enter. The plate takes the thickness from ${name}.` : `Click a side face of the plate, then type ${name} in Distance.`;
      },
      target() {
        if (this.done() || !paramsShown) return null;
        if (!state.doc.params?.length) return document.querySelector("#params .pm-add");
        return tourDistance(tourExtrude());
      },
      async show(kit) {
        tourQuiet();
        const ex = tourExtrude();
        if (!ex) throw new Error("The part has no extrude. Go back to the first step");
        kit.say("View > Parameters opens the panel of named values.");
        await kit.pause(1400);
        toggleParams(true);
        await kit.pause(1200);
        kit.say("");
        await tourPoint(kit, document.querySelector("#params .pm-add"), 1300);
        edit(() => (state.doc.params = [{ name: "t", expr: "12" }]));
        kit.point(null);
        await kit.pause(1400);
        selectFeature(ex.id);
        await kit.pause(700);
        await tourPoint(kit, tourDistance(ex), 1300);
        edit(() => {
          (ex.exprs ??= {}).distance = "t";
        });
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await kit.pause(900);
      },
    },
    {
      title: "Look inside",
      tab: "part",
      enter: () => {
        sectionStart = null;
        sectionMoved = false;
      },
      done() {
        if (section && sectionStart === null) sectionStart = section.offset;
        if (section && sectionStart !== null && Math.abs(section.offset - sectionStart) > 1e-6) sectionMoved = true;
        return sectionMoved;
      },
      text() {
        if (this.done()) return "The cut opens the view of the part, and the part does not change. Click Section again to close the cut.";
        if (section) return "Drag the slider in the Section panel to move the cut.";
        return "Click Section to cut the view open.";
      },
      target() {
        if (this.done()) return null;
        return section ? document.querySelector('#sectionpanel input[type="range"]') : $("sectionbtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) {
          toggleSection(false);
          await kit.pause(500);
        }
        await tourPoint(kit, $("sectionbtn"), 1300);
        toggleSection(true);
        if (!section) throw new Error("The part has no solid to cut open. Go back to the first step");
        sectionStart = section.offset;
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('#sectionpanel input[type="range"]'), 1200);
        const [lo, hi] = sectionRange(section.axis);
        const from = section.offset;
        const far = lo + 0.15 * (hi - lo);
        await tourGlide(kit, 3500, (t) => setSection({ offset: from + (far - from) * t }));
        await kit.pause(800);
        const back = lo + 0.62 * (hi - lo);
        await tourGlide(kit, 3000, (t) => setSection({ offset: far + (back - far) * t }));
        sectionMoved = true;
        kit.point(null);
        await kit.pause(800);
      },
    },
    {
      title: "Measure",
      tab: "part",
      enter: () => measured.clear(),
      done() {
        // Two measurements: three different faces, edges or corners measured (one pair, then one more).
        const r = measure.active ? measure.result() : null;
        if (r?.rows.length) for (const p of r.picks) measured.add(JSON.stringify(p));
        return measured.size >= 3;
      },
      text() {
        if (this.done()) return "A click on one edge gives the length of the edge, and two faces at an angle give the angle. Esc closes Measure.";
        if (!measure.active) return "Click Measure, or press M.";
        if (!measured.size) return "Click the top face, then the bottom face. Mill gives the distance between the two faces.";
        return "Now click the round wall of a hole. The click starts a new measurement, which gives the diameter of the hole.";
      },
      target() {
        if (this.done()) return null;
        return measure.active ? null : $("measurebtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) toggleSection(false);
        await tourPoint(kit, $("measurebtn"), 1300);
        toggleMeasure(true);
        kit.point(null);
        await kit.pause(800);
        const faces = state.result?.faces ?? [];
        const edges = state.result?.edges ?? [];
        const top = tourTop(faces);
        const bottom = faces.filter((f) => f.planar && f.n[2] < -0.999).sort((a, b) => a.c[2] - b.c[2] || b.area - a.area)[0];
        const side = faces.filter((f) => f.planar && f.n[1] < -0.999).sort((a, b) => b.area - a.area)[0];
        const cutWall = tourBores(faces, tourCut()?.id).sort((a, b) => b.area - a.area)[0];
        const bore = tourBores(faces, tourHole()?.id).sort((a, b) => a.axis!.r - b.axis!.r)[0];
        const zLow = state.result?.bbox?.min[2] ?? 0;
        const len = (e: (typeof edges)[number]) => Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1], e.a[2] - e.b[2]);
        const edge = edges.filter((e) => e.type === "LINE" && !e.seam && Math.abs(e.a[2] - zLow) < 1e-6 && Math.abs(e.b[2] - zLow) < 1e-6).sort((a, b) => len(b) - len(a))[0];
        // Each example: what the card says, then the picks, a short wait between the picks, and time to read the panel.
        const examples: [string, MeasureRef[]][] = [];
        if (bottom) examples.push(["Two faces give the distance between the faces, here the top and the bottom of the plate.", [{ kind: "face", id: top.id }, { kind: "face", id: bottom.id }]]);
        if (cutWall) examples.push(["One click on the round wall of a hole gives the diameter of the hole.", [{ kind: "face", id: cutWall.id }]]);
        if (edge) examples.push(["One click on an edge gives the length of the edge.", [{ kind: "edge", id: edge.id }]]);
        if (cutWall && bore) examples.push(["The round walls of two holes give the distance between the centers of the holes.", [{ kind: "face", id: cutWall.id }, { kind: "face", id: bore.id }]]);
        if (side) examples.push(["Two faces at an angle give the angle between the faces.", [{ kind: "face", id: top.id }, { kind: "face", id: side.id }]]);
        for (const [words, picks] of examples) {
          measure.clear();
          kit.say(words);
          await kit.pause(1200);
          for (const [k, ref] of picks.entries()) {
            if (k) await kit.pause(1000);
            await measure.pick(ref);
          }
          kit.point(document.getElementById("measurepanel"));
          for (const p of picks) measured.add(JSON.stringify(p));
          await kit.pause(2800);
          kit.point(null);
        }
        kit.say("");
      },
    },
    {
      title: "Choose a material",
      tab: "part",
      done: () => !!state.doc.material,
      text() {
        if (this.done()) return "Mill gives the mass of the part from the density of the material.";
        return "Choose a material in the menu at the bottom of the left panel, such as Aluminum 6061-T6.";
      },
      target() {
        return this.done() ? null : document.querySelector(".matrow select.matsel:not([data-key])");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, document.querySelector(".matrow select.matsel:not([data-key])"), 1300);
        edit(() => (state.doc.material = { name: "Aluminum 6061-T6", density: ALL_MATERIALS.find((m) => m.name === "Aluminum 6061-T6")?.density ?? 2.7 }));
        renderPartInfo();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Render the part",
      tab: "part",
      done: () => viewer.quickRender,
      text() {
        if (this.done()) return "The finish menu, under the material, changes the look of the part. Click Render again for the working view.";
        return "Click Render to see the part in the look of the material.";
      },
      target() {
        return this.done() ? null : $("renderbtn");
      },
      async show(kit) {
        tourQuiet();
        if (viewer.quickRender) {
          toggleQuickRender(false);
          await kit.pause(600);
        }
        await tourPoint(kit, $("renderbtn"), 1300);
        toggleQuickRender(true);
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Make a drawing",
      tab: "part",
      enter: () => (sawDrawing = false),
      done: () => sawDrawing && !document.getElementById("drawdlg"),
      text() {
        const open = !!document.getElementById("drawdlg");
        if (open) sawDrawing = true;
        if (this.done()) return "The drawing keeps the choices made in the dialog for the next time.";
        if (open) return "Save PDF writes the sheet for the shop. Click Close to continue.";
        return desktop
          ? "Choose Export > Drawing. Mill lays out views of the part on a sheet, with dimensions."
          : "Click Export, then Drawing. Mill lays out views of the part on a sheet, with dimensions.";
      },
      target() {
        if (this.done()) return null;
        if (document.getElementById("drawdlg")) return $("dd-close");
        return desktop || !$("menu").hidden ? null : document.querySelector('#filebtns [data-tool="Export"]');
      },
      async show(kit) {
        tourQuiet();
        document.getElementById("dd-close")?.click();
        if (!kit.quick) {
          kit.say("Export > Drawing lays out views of the part on a sheet, with dimensions.");
          await kit.pause(1600);
        }
        openDrawing();
        sawDrawing = true;
        await kit.pause(1200);
        // Show Me leaves the drawing open to look at; Next closes the drawing again and goes on.
        if (kit.quick) $("dd-close").click();
      },
    },
    {
      title: "Start an assembly",
      tab: "any",
      done: () => !!tourAsm && tabs.some((t) => t.id === tourAsm),
      text() {
        if (!tourAsm && asm.open && activeTab !== tourPart) tourAsm = activeTab;
        if (this.done()) return "The first part of an assembly is fixed. The parts added later are placed against the first.";
        return desktop
          ? "Choose File > New Assembly. The assembly opens in a new tab, with the plate as the first part."
          : "Click New Assembly, at the top of the window. The assembly opens in a new tab, with the plate as the first part.";
      },
      target() {
        return this.done() || desktop ? null : document.getElementById("newasmbtn");
      },
      async show(kit) {
        if (activeTab !== tourPart) await switchTab(tourPart);
        tourQuiet();
        if (section) toggleSection(false);
        if (desktop) {
          kit.say("File > New Assembly starts an assembly in a new tab, with the part in view as the first part.");
          await kit.pause(1800);
        } else await tourPoint(kit, document.getElementById("newasmbtn"), 1300);
        await newAssembly();
        tourAsm = activeTab;
        await kit.pause(1000);
      },
    },
    {
      title: "Add a screw",
      tab: "assembly",
      done: () => tourPieces("shcs").some(tourMated),
      text() {
        if (this.done()) return "Two mates hold the screw: one center line and one flat face under the head.";
        if (asm.tool === "insert") return "Click the round wall of the counterbored hole. The screw goes into the hole and is mated there.";
        if (!asm.showHardware) return "Click Hardware. The library holds screws, nuts, washers and dowel pins in standard sizes.";
        if (asm.hardwareKind !== "shcs") return "Set Type to the ISO 4762 socket head cap screw in the Hardware panel.";
        return "With Size from the hole checked, Insert picks the screw that fits the hole. Click Insert.";
      },
      target() {
        if (this.done() || asm.tool === "insert") return null;
        if (!asm.showHardware) return tourTool("Hardware");
        return document.querySelector(asm.hardwareKind !== "shcs" ? '[data-key="hw-kind"]' : '[data-key="hw-insert"]');
      },
      async show(kit) {
        tourQuiet();
        if (!asm.showHardware) {
          await tourPoint(kit, tourTool("Hardware"), 1300);
          asm.toggleHardware();
          kit.point(null);
          await kit.pause(1000);
        }
        await tourPoint(kit, document.querySelector('[data-key="hw-kind"]'), 1300);
        asm.chooseHardware({ kind: "shcs", fromHole: true, everyHole: false, washer: false });
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('[data-key="hw-insert"]'), 1300);
        asm.setTool("insert");
        kit.point(null);
        kit.say("A click on the round wall of the counterbored hole puts the screw in the hole.");
        await kit.pause(1800);
        const plate = tourPlate();
        const hole = tourHole(plate.doc);
        const bores = tourBores(plate.faces, hole?.id);
        const bore = (bores.length ? bores : tourBores(plate.faces)).sort((a, b) => a.axis!.r - b.axis!.r)[0];
        if (!bore) throw new Error("The plate has no hole for the screw. Go back to the hole step");
        await asm.insertHardware(plate.inst.id, bore, [0, 0, 1]);
        await kit.pause(1200);
        asm.setTool("move");
        kit.say("");
      },
    },
    {
      title: "Add a dowel pin",
      tab: "assembly",
      done: () => tourPieces("pin").length > 0,
      text() {
        if (this.done()) return "A part added this way is free to move until a mate holds the part.";
        if (!asm.showHardware) return "Click Hardware to open the panel again.";
        if (asm.hardwareKind !== "pin") return "Set Type to Dowel pin in the Hardware panel.";
        return "Click Add. The pin is placed beside the assembly.";
      },
      target() {
        if (this.done()) return null;
        if (!asm.showHardware) return tourTool("Hardware");
        return document.querySelector(asm.hardwareKind !== "pin" ? '[data-key="hw-kind"]' : '[data-key="hw-add"]');
      },
      async show(kit) {
        tourQuiet();
        const plate = tourPlate();
        const bore = tourBores(plate.faces, tourCut(plate.doc)?.id).sort((a, b) => b.axis!.r - a.axis!.r)[0];
        if (!bore) throw new Error("The plate has no cut hole for the pin. Go back to the cut step");
        if (!asm.showHardware) {
          await tourPoint(kit, tourTool("Hardware"), 1300);
          asm.toggleHardware();
          kit.point(null);
          await kit.pause(1000);
        }
        await tourPoint(kit, document.querySelector('[data-key="hw-kind"]'), 1300);
        asm.chooseHardware({ kind: "pin", size: sizeForBore("pin", 2 * bore.axis!.r) ?? "6", length: 30 });
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('[data-key="hw-add"]'), 1300);
        await asm.addHardware();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Mate the pin",
      tab: "assembly",
      done: () => tourPieces("pin").some(tourMated),
      text() {
        if (this.done()) return "The Mate tool brings two flat faces face to face in the same way.";
        if (asm.tool === "mate") return "Click the round side of the pin, then the round wall of the large hole. The two faces take one center line.";
        return "Click Mate, or press A.";
      },
      target() {
        return this.done() || asm.tool === "mate" ? null : tourTool("Mate");
      },
      async show(kit) {
        tourQuiet();
        const plate = tourPlate();
        const bore = tourBores(plate.faces, tourCut(plate.doc)?.id).sort((a, b) => b.axis!.r - a.axis!.r)[0];
        if (!bore) throw new Error("The plate has no cut hole for the pin. Go back to the cut step");
        const pin = tourPieces("pin")[0];
        if (!pin) throw new Error("The assembly has no pin. Go back a step");
        const round = asm.facesOf(pin.id).filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999).sort((a, b) => b.area - a.area)[0];
        if (!round) throw new Error("The pin has no round face to mate");
        await tourPoint(kit, tourTool("Mate"), 1300);
        asm.setTool("mate");
        kit.point(null);
        kit.say("Mate takes two clicks, on the round side of the pin and on the round wall of the large hole.");
        await kit.pause(2200);
        const err = asm.addMate(pin.id, round, plate.inst.id, bore);
        if (err) throw new Error(err);
        await kit.pause(1400);
        asm.setTool("move");
        kit.say("");
      },
    },
    {
      title: "Explode the assembly",
      tab: "assembly",
      enter: () => (sawExplode = false),
      done: () => (sawExplode ||= asm.explode > 0),
      text() {
        if (this.done()) return "The exploded view leaves the assembly as it is. The slider at 0 puts the parts back together.";
        return "Drag the Explode slider to draw the parts apart.";
      },
      target() {
        return this.done() ? null : document.getElementById("explode");
      },
      async show(kit) {
        tourQuiet();
        const slide = (from: number, to: number) => (t: number) => {
          const v = from + (to - from) * t;
          asm.setExplode(v);
          const input = document.getElementById("explode") as HTMLInputElement | null;
          if (input) input.value = String(Math.round(v * 100));
        };
        if (asm.explode > 0) {
          await tourGlide(kit, 800, slide(asm.explode, 0));
          await kit.pause(500);
        }
        await tourPoint(kit, document.getElementById("explode"), 1300);
        await tourGlide(kit, 3000, slide(0, 0.7));
        sawExplode = true;
        await kit.pause(1800);
        await tourGlide(kit, 2500, slide(0.7, 0));
        kit.point(null);
        await kit.pause(600);
      },
    },
    {
      title: "Check for overlaps",
      tab: "assembly",
      done: () => asm.overlapsFound !== null,
      text() {
        const found = asm.overlapsFound?.filter((o) => !o.failed);
        if (found) {
          const more = " The Tools menu also checks the clearance between parts and the alignment of holes.";
          if (!found.length) return `No two parts share volume.${more}`;
          return `${found.length === 1 ? "One pair of parts shares" : `${found.length} pairs of parts share`} volume.${more}`;
        }
        return desktop ? "Press K, or choose Tools > Check Overlaps, to look for parts that share volume." : "Press K to look for parts that share volume.";
      },
      target: () => null,
      async show(kit) {
        tourQuiet();
        asm.forgetChecks();
        kit.say(desktop ? "The K key, or Tools > Check Overlaps, looks for parts that share volume." : "The K key looks for parts that share volume.");
        await kit.pause(1800);
        await asm.checkOverlaps();
        kit.say("");
        await kit.pause(800);
      },
    },
    {
      title: "Ask Claude",
      tab: "assembly",
      done: () => !$("assist").hidden,
      text() {
        if (!this.done()) return "Click Claude to ask for a change in words. Claude makes the change in one step, which Undo reverses.";
        return native?.claude
          ? "Type a request, such as “give the plate a black anodized finish”, and click Send."
          : "The Claude box works in the desktop app, through the Claude Code sign-in on the computer.";
      },
      target() {
        return this.done() ? (native?.claude ? document.getElementById("assist-input") : null) : $("assistbtn");
      },
      async show(kit) {
        tourQuiet();
        if (!$("assist").hidden) {
          toggleAssist(false);
          await kit.pause(500);
        }
        await tourPoint(kit, $("assistbtn"), 1300);
        toggleAssist(true);
        kit.point(null);
        const input = document.getElementById("assist-input") as HTMLTextAreaElement | null;
        if (input && native?.claude && !input.value) input.value = "Give the plate a black anodized finish";
        await kit.pause(800);
      },
    },
  ];
}

// ---------- Make a Part: a small rocket thruster ----------

/**
 * The plan of the thruster, in millimeters. The outline is half the section, on Front (XZ): the exit of the nozzle
 * and the lip as two lines, the bell as a spline, the throat and the chamber as four lines back to the origin.
 */
const PT_EXIT: V2[] = [[0, 0], [35, 0], [35, 10]];
const PT_BELL: V2[] = [[35, 10], [30, 35], [21, 60], [15, 80]];
const PT_CHAMBER: V2[] = [[15, 80], [30, 105], [30, 145], [0, 145], [0, 0]];
/** The path of a feed line on Right (YZ): up from the flange, over the rim, down the side and in to the manifold. */
const PT_TUBE: V2[] = [[40, 155], [40, 165], [70, 165], [70, 25], [55, 10], [40, 10]];
/** The bulge of each segment of the path: a half circle over the rim, a quarter circle at the foot. */
const PT_TUBE_BULGE = [0, -1, 0, -Math.tan(Math.PI / 8), 0];
/** Where the name goes on the flange: 37 mm from the axis, between two bolts, turned to run along the flange. */
const PT_NAME = { text: "MILL-1", size: 5, x: 32, y: -18.5, rot: 60 };

/** The thruster seen from the side, for the first card, drawn from the plan (no script in scripts/ makes the drawing). */
const PT_PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-80 -192 160 198" fill="#e8edf5" stroke="#1d3366" stroke-width="1.1" stroke-linejoin="round" role="img" aria-label="The thruster, seen from the side">' +
  ["M 40 -155 L 40 -165 A 15 15 0 0 1 70 -165 L 70 -25 A 15 15 0 0 1 55 -10 L 40 -10", "M -40 -155 L -40 -165 A 15 15 0 0 0 -70 -165 L -70 -25 A 15 15 0 0 0 -55 -10 L -40 -10"]
    .map((d) => `<path d="${d}" fill="none" stroke-width="8"/><path d="${d}" fill="none" stroke="#e8edf5" stroke-width="5.8"/>`)
    .join("") +
  '<path d="M -35 0 L 35 0 L 35 -10 C 33.3 -18.3 32.3 -26.7 30 -35 C 27.7 -43.3 23.5 -52.5 21 -60 C 18.5 -67.5 17 -73.3 15 -80 L 30 -105 L 30 -145 L -30 -145 L -30 -105 L -15 -80 C -17 -73.3 -18.5 -67.5 -21 -60 C -23.5 -52.5 -27.7 -43.3 -30 -35 C -32.3 -26.7 -33.3 -18.3 -35 -10 L -35 0 Z"/>' +
  '<path d="M -49 -155 L 49 -155 L 50 -154 L 50 -141 L 34 -141 Q 30 -141 30 -137 L -30 -137 Q -30 -141 -34 -141 L -50 -141 L -50 -154 Z"/>' +
  '<path d="M -24 -155 C -23 -165 -19 -175 -18 -185 L 18 -185 C 19 -175 23 -165 24 -155 Z"/>' +
  '<path d="M -40 -16 L 40 -16 A 6 6 0 0 1 40 -4 L -40 -4 A 6 6 0 0 1 -40 -16 Z"/></svg>';

type PtPath = Extract<Profile, { type: "path" }>;
type PtSeg = PtPath["segs"][number];

/** The outline as drawn after the first, the second or the third piece. The ids follow the order of drawing. */
function ptOutline(pieces: 1 | 2 | 3): PtPath {
  const pts = [{ id: 1, x: 0, y: 0 }, { id: 2, x: 35, y: 0 }, { id: 3, x: 35, y: 10 }];
  const segs: PtSeg[] = [{ id: 4, a: 1, b: 2 }, { id: 5, a: 2, b: 3 }];
  if (pieces >= 2) {
    pts.push({ id: 6, x: 15, y: 80 });
    segs.push({ id: 7, a: 3, b: 6, spline: { through: PT_BELL.slice(1, -1) } });
  }
  if (pieces >= 3) {
    pts.push({ id: 8, x: 30, y: 105 }, { id: 9, x: 30, y: 145 }, { id: 10, x: 0, y: 145 });
    segs.push({ id: 11, a: 6, b: 8 }, { id: 12, a: 8, b: 9 }, { id: 13, a: 9, b: 10 }, { id: 14, a: 10, b: 1 });
  }
  return { type: "path", pts, segs, next: pieces === 1 ? 6 : pieces === 2 ? 8 : 15 };
}

/** An open chain through the given points, one segment from each point to the next. */
function ptChain(verts: V2[], piece: (k: number) => Partial<PtSeg> = () => ({})): PtPath {
  const n = verts.length;
  return {
    type: "path",
    pts: verts.map(([x, y], k) => ({ id: k + 1, x, y })),
    segs: verts.slice(1).map((_, k) => ({ id: n + k + 1, a: k + 1, b: k + 2, ...piece(k) })),
    next: 2 * n,
  };
}

const ptNear = (a: number, b: number, tol = 0.05): boolean => Math.abs(a - b) <= tol;
const ptAt = (p: PtPath, v: V2): number | undefined => p.pts.find((q) => ptNear(q.x, v[0]) && ptNear(q.y, v[1]))?.id;
/** The path drawn in the profile open now. */
const ptPath = (): PtPath | undefined => sketcher.profiles.find((p): p is PtPath => p.type === "path" && !p.construction);
/** The shapes of a kind drawn in the profile open now. */
const ptShapes = <K extends Profile["type"]>(type: K): Extract<Profile, { type: K }>[] =>
  sketcher.profiles.filter((p): p is Extract<Profile, { type: K }> => p.type === type && !p.construction);

/** The profile open now, when the profile was started for `then` on the given plane: a base plane, a face or a reference plane. */
function ptSketching(on: BasePlane | "face" | "datum", then?: Then): boolean {
  const m = state.mode;
  if (m.kind !== "sketch" || !m.isNew || m.then !== then) return false;
  return on === "face" || on === "datum" ? m.plane.kind === on : m.plane.kind === "base" && m.plane.name === on;
}

/** How many pieces of the outline the open profile holds, as the plan divides the outline (0 to 3). */
function ptPieces(): number {
  const p = ptPath();
  if (!p || !PT_EXIT.every((v) => ptAt(p, v))) return 0;
  const a = ptAt(p, PT_BELL[0]);
  const b = ptAt(p, PT_BELL[3]);
  const bell = p.segs.some((s) => s.spline && ((s.a === a && s.b === b) || (s.a === b && s.b === a)));
  if (!bell) return 1;
  const c = pathChains(p);
  return PT_CHAMBER.every((v) => ptAt(p, v)) && !c.openEnds.length && c.loops.length > 0 ? 3 : 2;
}

/** The features of the thruster, by kind. */
const ptAll = <T extends Feature["type"]>(type: T): Extract<Feature, { type: T }>[] => features().filter((f): f is Extract<Feature, { type: T }> => f.type === type);
const ptFlange = (): ExtrudeFeature | undefined => ptAll("extrude").find((f) => f.op === "add");
const ptHole = (kind: HoleKind): HoleFeature | undefined => ptAll("hole").find((f) => f.kind === kind);
const ptName = (): ExtrudeFeature | undefined =>
  ptAll("extrude").find((f) => f.op === "cut" && ((featureById(f.sketch) as SketchFeature | undefined)?.profiles ?? []).some((p) => p.type === "text"));
/** The profiles that no feature uses yet. */
function ptFree(): SketchFeature[] {
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  return ptAll("sketch").filter((f) => !used.has(f.id));
}
/** The value of the parameter t, or null with no such parameter. */
function ptT(): number | null {
  const i = (state.doc.params ?? []).findIndex((p) => p.name.toLowerCase() === "t");
  if (i < 0) return null;
  return evalParams(state.doc.params ?? []).values.t ?? null;
}

/** The faces and edges of the thruster that the steps use. */
const ptFaces = (): FaceMeta[] => state.result?.faces ?? [];
const ptEdges = (): EdgeMeta[] => state.result?.edges ?? [];
/** The exit of the nozzle: the lowest flat face that looks down. */
const ptExit = (): FaceMeta | undefined => ptFaces().filter((f) => f.planar && f.n[2] < -0.999).sort((a, b) => a.c[2] - b.c[2] || b.area - a.area)[0];
/** The largest flat face that looks up: the top of the chamber, and then the top of the flange. */
const ptDeck = (): FaceMeta | undefined => ptFaces().filter((f) => f.planar && f.n[2] > 0.999).sort((a, b) => b.area - a.area)[0];
/** The underside of the flange: the largest flat face high on the part that looks down. */
const ptUnder = (): FaceMeta | undefined => ptFaces().filter((f) => f.planar && f.n[2] < -0.999 && f.c[2] > 100).sort((a, b) => b.area - a.area)[0];
/** The round edges at height z, from the inside out. */
const ptRings = (z: number): EdgeMeta[] =>
  ptEdges().filter((e) => e.type === "CIRCLE" && !e.seam && Math.abs(e.m[2] - z) < 1e-3).sort((a, b) => Math.hypot(a.m[0], a.m[1]) - Math.hypot(b.m[0], b.m[1]));
/** The round edge where the underside of the flange meets the chamber (one edge, or the halves of one). */
function ptJoint(): EdgeMeta[] {
  const u = ptUnder();
  const rings = u ? ptRings(u.c[2]) : [];
  const r = rings.length ? Math.hypot(rings[0].m[0], rings[0].m[1]) : 0;
  return rings.filter((e) => Math.abs(Math.hypot(e.m[0], e.m[1]) - r) < 1e-3);
}
/** The outer edge of the top of the flange. */
function ptRim(): EdgeMeta[] {
  const d = ptDeck();
  const rings = d ? ptRings(d.c[2]) : [];
  const r = rings.length ? Math.hypot(rings[rings.length - 1].m[0], rings[rings.length - 1].m[1]) : 0;
  return rings.filter((e) => Math.abs(Math.hypot(e.m[0], e.m[1]) - r) < 1e-3);
}
/** The outer round edge at the throat, and the outer round side of the lip, for Measure. */
const ptThroat = (): EdgeMeta | undefined =>
  ptEdges().filter((e) => e.type === "CIRCLE" && Math.abs(e.m[2] - PT_BELL[3][1]) < 1).sort((a, b) => Math.hypot(b.m[0], b.m[1]) - Math.hypot(a.m[0], a.m[1]))[0];
const ptLip = (): FaceMeta | undefined =>
  ptFaces().filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999 && f.c[2] < PT_EXIT[2][1] + 2 && f.axis.r > 30 && f.axis.r < 38).sort((a, b) => b.axis!.r - a.axis!.r)[0];

/** Frame the profile open now on the given box of the plane, once for each profile. */
let ptFramed = "";
function ptFrame(lo: V2, hi: V2): void {
  const m = state.mode;
  if (m.kind !== "sketch" || ptFramed === m.id) return;
  ptFramed = m.id;
  const f = sketcher.frame;
  viewer.lookAtFrame(f, [lo, hi, [lo[0], hi[1]], [hi[0], lo[1]]].map((q) => toWorld(f, q as V2)));
}
/** The outline is framed left of the middle of the view, so that the card can stand beside the outline. */
const ptFrameOutline = (): void => ptFrame([-20, -15], [150, 160]);

/** Show the given shapes in the open profile. */
function ptDraw(profiles: Profile[]): void {
  sketcher.setState({ profiles, dims: [] });
  sketcher.render();
}
/** Keep the shapes on screen as the state of the profile, for the Undo of the profile. The panel lists the shapes. */
function ptKeep(): void {
  sketcherSnapshot = sketcher.state();
  renderBanner();
  renderInspector();
  renderStatus();
}

/** Draw a chain of segments one at a time beside the shapes kept. A line grows from the first end; an arc appears whole. */
async function ptDrawChain(kit: ShowKit, keep: Profile[], verts: V2[], piece: (k: number) => Partial<PtSeg> = () => ({}), ms = 650): Promise<void> {
  for (let k = 0; k + 1 < verts.length; k++) {
    const p = piece(k);
    const [a, b] = [verts[k], verts[k + 1]];
    const frame = (t: number) => ptDraw([...keep, ptChain([...verts.slice(0, k + 1), [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]], (j) => (j < k ? piece(j) : p))]);
    if (p.bulge) {
      frame(1);
      await kit.pause(ms);
    } else await tourGlide(kit, ms, frame);
  }
}

/** Grow a shape from nothing to full size. */
const ptGrow = (kit: ShowKit, keep: Profile[], shape: (t: number) => Profile, ms = 1300): Promise<void> => tourGlide(kit, ms, (t) => ptDraw([...keep, shape(t)]));

/** Turn the view to look at the part from below (the exit, the underside of the flange) or from above again. */
async function ptLook(kit: ShowKit, below: boolean): Promise<void> {
  const v = viewer.getView();
  const dir: V3 = [1, -1.25, below ? -0.9 : 0.9];
  const n = Math.hypot(...dir);
  viewer.setView({ ...v, dir: dir.map((x) => x / n) as V3, up: [0, 0, 1] }, !kit.quick);
  await kit.pause(1000);
}

/** The open profile of the outline, holding the pieces before the given one: opened again when a step starts over. */
async function ptOutlineOpen(kit: ShowKit, piece: 1 | 2 | 3 | 4): Promise<void> {
  if (!ptSketching("XZ", "revolve")) {
    tourQuiet();
    toolSketch("revolve");
    startSketch({ kind: "base", name: "XZ" }, "revolve");
    ptFrameOutline();
    await kit.pause(900);
  }
  ptDraw(piece > 1 ? [ptOutline((piece - 1) as 1 | 2 | 3)] : []);
  ptKeep();
}

/** Open the guide of Loft or Sweep, then a profile for the tool on the given plane, as the Profile button of the guide does. */
async function ptGuideProfile(kit: ShowKit, tool: "Loft" | "Sweep", plane: PlaneRef): Promise<void> {
  await tourPoint(kit, tourTool(tool), 1200);
  if (tool === "Loft") toolLoft();
  else toolSweep();
  kit.point(null);
  await kit.pause(1600);
  await tourPoint(kit, document.querySelector('[data-key="guide-profile"]'), 1200);
  guide = null;
  toolSketch(tool === "Loft" ? "loft" : "sweep");
  kit.point(null);
  await kit.pause(1100);
  startSketch(plane, tool === "Loft" ? "loft" : "sweep");
  await kit.pause(1000);
}

/** The flat face for a profile, by the name the step gives the face. An error points the user back to the right step. */
function ptFace(face: FaceMeta | undefined, what: string): FaceSig {
  if (!face) throw new Error(`The part has no ${what}. Go back a step`);
  return faceSig(face);
}

/** Change a number of a feature in a few visible steps, the part built at each, as one undo step. */
async function ptDrive(kit: ShowKit, get: () => number, set: (v: number) => void, to: number, n = 6): Promise<void> {
  const from = get();
  const steps = kit.quick ? 1 : n;
  for (let k = 1; k <= steps; k++) {
    const v = k === steps ? to : from + ((to - from) * k) / steps;
    edit(() => set(v), k === steps ? "commit" : "live");
    renderInspector();
    await tourBuilt();
    if (k < steps) await kit.pause(170);
  }
}

function partSteps(): TourStep[] {
  const desktop = !!native;
  let sectionStart: number | null = null;
  let sectionMoved = false;
  let rolled = false;
  const measured = new Set<string>();
  let sawDrawing = false;
  /** The chapters, in order. */
  const C = ["The outline", "The wall", "The flange", "The bolt circle", "The mount", "The feed lines", "The name", "Changes and checks", "The finish"];
  return [
    // ----- The outline -----
    {
      title: "A small rocket thruster",
      chapter: C[0],
      tab: "part",
      picture: () => h("div", { html: PT_PICTURE }),
      text: () =>
        "This tutorial builds the small liquid rocket engine in the picture, 185 mm tall, in nine chapters. Each card gives the purpose of the step, then the instructions. Do each step by hand, or click Show Me to watch Mill do the step. Chapters, at the foot of the card, builds the part up to the start of any chapter. Click Next to begin.",
      target: () => null,
      done: () => false,
    },
    {
      title: "Start the outline",
      chapter: C[0],
      tab: "part",
      about: "A round part starts as half of the section, drawn on a plane through the axis. Revolve then turns the half section a full turn about the axis.",
      watch: () => (ptSketching("XZ", "revolve") ? ptFrameOutline() : undefined),
      done: () => ptSketching("XZ", "revolve") || ptAll("revolve").length > 0,
      text() {
        const m = state.mode;
        if (this.done()) return "The profile is open on Front (XZ). The vertical axis of the profile, through the origin, is the axis of the thruster.";
        if (m.kind === "pickPlane" && m.then === "revolve") return "Click the plane named Front (XZ).";
        if (m.kind === "sketch") return "This profile was not started by Revolve. Click Cancel, then click Revolve.";
        return "Click Revolve. Mill then asks for the plane of the profile.";
      },
      target() {
        const m = state.mode;
        if (this.done() || m.kind === "pickPlane") return null;
        return m.kind === "sketch" ? $("sketch-cancel") : tourTool("Revolve");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Revolve"), 1300);
        toolRevolve();
        kit.point(null);
        await kit.pause(1500);
        kit.say("A click on Front (XZ) opens the profile on that plane.");
        await kit.pause(1500);
        startSketch({ kind: "base", name: "XZ" }, "revolve");
        ptFrameOutline();
        kit.say("");
        await kit.pause(1200);
      },
    },
    {
      title: "Draw the exit and the lip",
      chapter: C[0],
      tab: "part",
      about: "The outline is drawn in three pieces, from the exit of the nozzle up to the top of the chamber. The first piece is two lines, the exit and the lip of the nozzle.",
      watch: () => (ptSketching("XZ", "revolve") ? ptFrameOutline() : undefined),
      done: () => ptPieces() >= 1 || ptAll("revolve").length > 0,
      text() {
        if (this.done()) return "The exit reaches 35 mm from the axis. The lip rises 10 mm.";
        if (!ptSketching("XZ", "revolve")) return "The outline is drawn in the profile on Front (XZ). Go back a step to open the profile.";
        if (ptPath()) return "The panel lists the points of the lines. Type the numbers of the plan in the X and Y fields of the points: (0, 0), (35, 0) and (35, 10).";
        return "Press L, or click Line. Click the origin, then the point 35 mm to the right, then the point 10 mm above that one. Shift+Enter ends the lines.";
      },
      target() {
        return !this.done() && ptSketching("XZ", "revolve") && !ptPath() ? tourBanner("Line") : null;
      },
      async show(kit) {
        await ptOutlineOpen(kit, 1);
        await tourPoint(kit, tourBanner("Line"));
        sketcher.setTool("poly");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await ptDrawChain(kit, [], PT_EXIT, undefined, 900);
        ptDraw([ptOutline(1)]);
        ptKeep();
        await kit.pause(900);
      },
    },
    {
      title: "Draw the bell",
      chapter: C[0],
      tab: "part",
      about: "The bell of the nozzle is a smooth curve, a spline. In the bell the hot gas expands and leaves faster than the speed of sound.",
      watch: () => (ptSketching("XZ", "revolve") ? ptFrameOutline() : undefined),
      done: () => ptPieces() >= 2 || ptAll("revolve").length > 0,
      text() {
        if (this.done()) return "The spline passes through the four points. The two points in the middle can be dragged later to change the curve.";
        if (!ptSketching("XZ", "revolve")) return "The outline is drawn in the profile on Front (XZ). Go back to the start of the chapter.";
        return "Press S, or click Spline. Click the top of the lip, (35, 10). Click two points along the curve, near (30, 35) and (21, 60), then the throat, (15, 80). Enter ends the spline.";
      },
      target() {
        return !this.done() && ptSketching("XZ", "revolve") && sketcher.tool !== "spline" ? tourBanner("Spline") : null;
      },
      async show(kit) {
        await ptOutlineOpen(kit, 2);
        await tourPoint(kit, tourBanner("Spline"));
        sketcher.setTool("spline");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        const keep = [ptOutline(1)];
        for (let k = 1; k < PT_BELL.length; k++) {
          const end = PT_BELL[k];
          ptDraw([...keep, ptChain([PT_BELL[0], end], () => (k > 1 ? { spline: { through: PT_BELL.slice(1, k) } } : {}))]);
          await kit.pause(900);
        }
        ptDraw([ptOutline(2)]);
        ptKeep();
        await kit.pause(900);
      },
    },
    {
      title: "Draw the throat and the chamber",
      chapter: C[0],
      tab: "part",
      about: "The throat is the narrowest place of the nozzle, 30 mm across. Above the throat the chamber widens to 60 mm. The fuel burns in the chamber.",
      watch: () => (ptSketching("XZ", "revolve") ? ptFrameOutline() : undefined),
      done: () => ptPieces() >= 3 || ptAll("revolve").length > 0,
      text() {
        if (this.done()) return "The outline is closed and ready to revolve.";
        if (!ptSketching("XZ", "revolve")) return "The outline is drawn in the profile on Front (XZ). Go back to the start of the chapter.";
        const p = ptPath();
        if (p && PT_CHAMBER.slice(1, 4).some((v) => !ptAt(p, v)) && p.segs.length > 3)
          return "Type the numbers of the plan in the X and Y fields of the new points: (30, 105), (30, 145) and (0, 145).";
        return "Press L again. Click the throat, (15, 80), then (30, 105), (30, 145), (0, 145) and the origin. Shift+Enter ends the lines. The outline is then closed.";
      },
      target() {
        return !this.done() && ptSketching("XZ", "revolve") && sketcher.tool !== "poly" ? tourBanner("Line") : null;
      },
      async show(kit) {
        await ptOutlineOpen(kit, 3);
        await tourPoint(kit, tourBanner("Line"));
        sketcher.setTool("poly");
        renderBanner();
        kit.point(null);
        await kit.pause(500);
        await ptDrawChain(kit, [ptOutline(2)], PT_CHAMBER, undefined, 800);
        ptDraw([ptOutline(3)]);
        ptKeep();
        await kit.pause(900);
      },
    },
    {
      title: "Revolve the outline",
      chapter: C[0],
      tab: "part",
      about: "Revolve turns the closed outline a full turn about Profile Y, the vertical axis of the profile.",
      done: () => state.mode.kind === "idle" && ptAll("revolve").length > 0,
      text() {
        if (this.done()) return "The revolve made the outside of the thruster in one piece. Angle, in the panel, can make a part of a turn.";
        if (ptSketching("XZ", "revolve")) return "Click Finish. Mill turns the outline about the axis into a solid.";
        return "The outline is drawn in the profile on Front (XZ). Go back to the start of the chapter.";
      },
      target() {
        return !this.done() && ptSketching("XZ", "revolve") ? tourBanner("Finish") : null;
      },
      async show(kit) {
        await ptOutlineOpen(kit, 4);
        await tourPoint(kit, tourBanner("Finish"), 1300);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(1500);
      },
    },
    // ----- The wall -----
    {
      title: "Name the wall thickness",
      chapter: C[1],
      tab: "part",
      about: "A parameter is a named number. The shell of the next step takes the wall thickness from t. A new value of t later changes the walls at once.",
      done: () => ptT() !== null && ptNear(ptT()!, 2.5, 1e-9),
      text() {
        if (this.done()) return "t = 2.5 mm. The next step uses the name.";
        if (!paramsShown) return "Choose View > Parameters.";
        if (!state.doc.params?.length) return "Click + in the Parameters panel. Type t as the name and 2.5 as the value.";
        return ptT() === null ? "Name the parameter t." : "Set the value of t to 2.5.";
      },
      target() {
        if (this.done() || !paramsShown) return null;
        return state.doc.params?.length ? document.querySelector(`#params [data-key="${ptT() === null ? "pn0" : "pe0"}"]`) : document.querySelector("#params .pm-add");
      },
      async show(kit) {
        tourQuiet();
        kit.say("View > Parameters opens the panel of named values.");
        await kit.pause(1400);
        toggleParams(true);
        await kit.pause(1000);
        kit.say("");
        await tourPoint(kit, document.querySelector("#params .pm-add"), 1300);
        edit(() => (state.doc.params = [...(state.doc.params ?? []).filter((p) => p.name.toLowerCase() !== "t"), { name: "t", expr: "2.5" }]));
        kit.point(null);
        await kit.pause(1400);
      },
    },
    {
      title: "Hollow the thruster",
      chapter: C[1],
      tab: "part",
      about: "Shell hollows the solid and leaves walls of one thickness. The exit of the nozzle stays open as the outlet for the gas.",
      done: () => state.mode.kind === "idle" && ptAll("shell").some((f) => f.faces.length > 0 && f.exprs?.thickness === "t"),
      text() {
        const m = state.mode;
        const f = ptAll("shell")[0];
        if (this.done()) return "The walls are 2.5 mm thick, the value of t.";
        if (m.kind === "pickRefs" && featureById(m.id)?.type === "shell") {
          return f?.faces.length ? "Click Done, or press Enter." : "Drag in the view to look from below. Click the flat bottom of the nozzle, the exit.";
        }
        if (f && state.selFeature === f.id) return "Type t in Wall thickness and press Enter.";
        if (f) return `Click ${f.name} in the list at the left, then type t in Wall thickness.`;
        return "Click Shell. Drag in the view to look from below, then click the flat bottom of the nozzle.";
      },
      target() {
        const m = state.mode;
        const f = ptAll("shell")[0];
        if (this.done()) return null;
        if (m.kind === "pickRefs") return f?.faces.length ? tourBanner("Done") : null;
        if (f) return state.selFeature === f.id ? tourField("thickness") : tourRow(f);
        return m.kind === "idle" ? tourTool("Shell") : null;
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Shell"), 1300);
        toolShell();
        kit.point(null);
        const m = state.mode;
        const f = m.kind === "pickRefs" ? featureById(m.id) : undefined;
        if (f?.type !== "shell") throw new Error("The shell was not started");
        kit.say("The exit is under the part. The view turns to look from below.");
        await ptLook(kit, true);
        await tourBuilt();
        const exit = ptExit();
        if (!exit) throw new Error("The part has no exit to open. Go back to the start");
        kit.say("A click on the exit leaves the exit open.");
        await kit.pause(1000);
        edit(() => (f.faces = [faceSig(exit)]));
        state.sel = [{ kind: "face", id: exit.id }];
        viewer.setSelection(state.sel);
        renderInspector();
        await kit.pause(1400);
        kit.say("");
        await tourPoint(kit, tourBanner("Done"), 1200);
        exitPickRefs();
        selectFeature(f.id);
        await kit.pause(800);
        await tourPoint(kit, tourField("thickness"), 1300);
        edit(() => {
          f.thickness = ptT() ?? 2.5;
          (f.exprs ??= {}).thickness = "t";
        });
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await ptLook(kit, false);
        await kit.pause(600);
      },
    },
    {
      title: "Look inside",
      chapter: C[1],
      tab: "part",
      about: "A section cuts the view open along a plane, so the inside of the part shows. The part does not change.",
      enter: () => {
        sectionStart = null;
        sectionMoved = false;
      },
      done() {
        if (section && sectionStart === null) sectionStart = section.offset;
        if (section && sectionStart !== null && Math.abs(section.offset - sectionStart) > 1e-6) sectionMoved = true;
        return sectionMoved;
      },
      text() {
        if (this.done()) return "The section shows the chamber, the narrow throat and the thin wall of the bell. Click Section again to close the cut.";
        if (section) return "Drag the slider in the Section panel to move the cut.";
        return "Click Section to cut the view open.";
      },
      target() {
        if (this.done()) return null;
        return section ? document.querySelector('#sectionpanel input[type="range"]') : $("sectionbtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) {
          toggleSection(false);
          await kit.pause(500);
        }
        await tourPoint(kit, $("sectionbtn"), 1300);
        toggleSection(true);
        if (!section) throw new Error("The part has no solid to cut open. Go back to the start");
        sectionStart = section.offset;
        await kit.pause(1000);
        await tourPoint(kit, document.querySelector('#sectionpanel input[type="range"]'), 1200);
        const [lo, hi] = sectionRange(section.axis);
        const from = section.offset;
        const far = lo + 0.2 * (hi - lo);
        await tourGlide(kit, 3000, (t) => setSection({ offset: from + (far - from) * t }));
        await kit.pause(800);
        await tourGlide(kit, 2500, (t) => setSection({ offset: far + ((lo + hi) / 2 - far) * t }));
        sectionMoved = true;
        kit.point(null);
        await kit.pause(1500);
        // Show Me leaves the cut open for a look; Next closes the cut again, for the steps that draw on the part.
        if (kit.quick) toggleSection(false);
      },
    },
    // ----- The flange -----
    {
      title: "Draw the flange",
      chapter: C[2],
      tab: "part",
      about: "The flange bolts the thruster to the test stand. The profile of the flange is a circle drawn on the top of the chamber.",
      done: () => state.mode.kind === "idle" && !!ptFlange() && ptNear(ptFlange()!.distance, 10, 1e-6),
      text() {
        const f = ptFlange();
        if (this.done()) return "The flange is 100 mm across and 10 mm thick.";
        if (ptSketching("face")) {
          const c = ptShapes("circle")[0];
          if (!c) return "Press C, or click Circle, and drag from the middle outward.";
          return ptNear(c.r, 50, 1e-6) ? "Click Finish." : "Type 100 in Diameter, then click Finish.";
        }
        if (f) return state.selFeature === f.id ? "Type 10 in Distance and press Enter." : `Click ${f.name} in the list at the left, then type 10 in Distance.`;
        if (section) return "Click Section to close the cut first.";
        return "Double-click the flat top of the chamber. A profile opens on that face.";
      },
      target() {
        const f = ptFlange();
        if (this.done()) return null;
        if (ptSketching("face")) {
          const c = ptShapes("circle")[0];
          return !c ? tourBanner("Circle") : ptNear(c.r, 50, 1e-6) ? tourBanner("Finish") : tourField("d");
        }
        if (f && state.mode.kind === "idle") return state.selFeature === f.id ? tourDistance(f) : tourRow(f);
        return section ? $("sectionbtn") : null;
      },
      async show(kit) {
        tourQuiet();
        if (section) toggleSection(false);
        kit.say("A double-click on the top of the chamber opens a profile on that face.");
        await kit.pause(1600);
        startSketch({ kind: "face", sig: ptFace(ptDeck(), "flat top") });
        kit.say("");
        await kit.pause(1200);
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await ptGrow(kit, [], (t) => ({ type: "circle", x: 0, y: 0, r: 50 * t }));
        ptKeep();
        await tourPoint(kit, tourField("d"), 1300);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        const f = ptFlange();
        if (!f) throw new Error("The flange was not made");
        await kit.pause(800);
        await tourPoint(kit, tourDistance(f), 1200);
        await ptDrive(kit, () => f.distance, (v) => (f.distance = v), 10);
        kit.point(null);
        await kit.pause(800);
      },
    },
    {
      title: "Thicken the flange",
      chapter: C[2],
      tab: "part",
      about: "Push/Pull moves one face of the part. Here the underside of the flange moves down 4 mm to stiffen the flange where the bolts pull.",
      done: () => state.mode.kind === "idle" && ptAll("pushpull").some((f) => ptNear(f.distance, 4, 1e-6)),
      text() {
        const m = state.mode;
        const f = ptAll("pushpull")[0];
        if (this.done()) return "The flange is now 14 mm thick around the chamber.";
        if (m.kind === "holePick" && m.then === "pushpull") return "Drag in the view to look from below. Click the flat underside of the flange, around the chamber.";
        if (f) return state.selFeature === f.id ? "Type 4 in Distance and press Enter. A positive distance moves the face outward and adds material." : `Click ${f.name} in the list at the left, then type 4 in Distance.`;
        return "Click Push/Pull. Drag in the view to look from below, then click the underside of the flange.";
      },
      target() {
        const f = ptAll("pushpull")[0];
        if (this.done() || state.mode.kind !== "idle") return null;
        if (f) return state.selFeature === f.id ? tourField("distance") : tourRow(f);
        return tourTool("Push/Pull");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Push/Pull"), 1300);
        toolPushPull();
        kit.point(null);
        kit.say("The underside of the flange faces down. The view turns to look from below.");
        await ptLook(kit, true);
        const under = ptUnder();
        if (!under) throw new Error("The part has no flange to push. Go back a step");
        kit.say("A click on the underside chooses the face to move.");
        await kit.pause(1200);
        state.mode = { kind: "idle" };
        state.sel = [{ kind: "face", id: under.id }];
        viewer.setSelection(state.sel);
        toolPushPull();
        renderAll();
        const f = ptAll("pushpull")[0];
        if (!f) throw new Error("The push/pull was not made");
        kit.say("");
        await kit.pause(800);
        await tourPoint(kit, tourField("distance"), 1200);
        await ptDrive(kit, () => f.distance, (v) => (f.distance = v), 4, 4);
        kit.point(null);
        await kit.pause(1000);
      },
    },
    {
      title: "Round the joint",
      chapter: C[2],
      tab: "part",
      about: "A sharp inside corner gathers stress. A fillet of 4 mm rounds the corner where the flange meets the chamber.",
      done: () => state.mode.kind === "idle" && ptAll("fillet").some((f) => f.edges.length > 0 && ptNear(f.radius, 4, 1e-6)),
      text() {
        const m = state.mode;
        const f = ptAll("fillet")[0];
        if (this.done()) return "The fillet rounds the joint of the flange and the chamber.";
        if (m.kind === "pickRefs" && featureById(m.id)?.type === "fillet")
          return f?.edges.length ? "Click Done, or press Enter." : "Click the round edge where the underside of the flange meets the chamber. Drag the view to look from below if need be.";
        if (f) return state.selFeature === f.id ? "Type 4 in Radius and press Enter." : `Click ${f.name} in the list at the left, then type 4 in Radius.`;
        return "Click Fillet, then click the round edge where the underside of the flange meets the chamber.";
      },
      target() {
        const m = state.mode;
        const f = ptAll("fillet")[0];
        if (this.done()) return null;
        if (m.kind === "pickRefs") return f?.edges.length ? tourBanner("Done") : null;
        if (f) return state.selFeature === f.id ? tourField("radius") : tourRow(f);
        return m.kind === "idle" ? tourTool("Fillet") : null;
      },
      async show(kit) {
        tourQuiet();
        await ptLook(kit, true);
        await tourPoint(kit, tourTool("Fillet"), 1300);
        toolEdgeFeature("fillet");
        kit.point(null);
        const f = featureById(state.selFeature);
        if (f?.type !== "fillet") throw new Error("The fillet was not started");
        await tourBuilt();
        const joint = ptJoint();
        if (!joint.length) throw new Error("The part has no joint to round. Go back a step");
        kit.say("A click on the round edge at the joint chooses the edge.");
        await kit.pause(1300);
        edit(() => (f.edges = joint.map(edgeSig)));
        state.sel = joint.map((e) => ({ kind: "edge" as const, id: e.id }));
        viewer.setSelection(state.sel);
        renderInspector();
        await kit.pause(1300);
        kit.say("");
        await tourPoint(kit, tourBanner("Done"), 1200);
        exitPickRefs();
        selectFeature(f.id);
        await kit.pause(600);
        await tourPoint(kit, tourField("radius"), 1200);
        edit(() => (f.radius = 4));
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    {
      title: "Bevel the rim",
      chapter: C[2],
      tab: "part",
      about: "A chamfer of 1 mm takes the sharp corner off the top rim of the flange.",
      done: () => state.mode.kind === "idle" && ptAll("chamfer").some((f) => f.edges.length > 0 && ptNear(f.distance, 1, 1e-6)),
      text() {
        const m = state.mode;
        const f = ptAll("chamfer")[0];
        if (this.done()) return "The rim of the flange has a 1 mm chamfer.";
        if (m.kind === "pickRefs" && featureById(m.id)?.type === "chamfer")
          return f?.edges.length ? "Click Done, or press Enter." : "Drag the view to look from above again. Click the outer edge of the top of the flange.";
        if (f) return state.selFeature === f.id ? "Type 1 in Distance and press Enter." : `Click ${f.name} in the list at the left, then type 1 in Distance.`;
        return "Click Chamfer, then click the outer edge of the top of the flange.";
      },
      target() {
        const m = state.mode;
        const f = ptAll("chamfer")[0];
        if (this.done()) return null;
        if (m.kind === "pickRefs") return f?.edges.length ? tourBanner("Done") : null;
        if (f) return state.selFeature === f.id ? tourField("distance") : tourRow(f);
        return m.kind === "idle" ? tourTool("Chamfer") : null;
      },
      async show(kit) {
        tourQuiet();
        await ptLook(kit, false);
        await tourPoint(kit, tourTool("Chamfer"), 1300);
        toolEdgeFeature("chamfer");
        kit.point(null);
        const f = featureById(state.selFeature);
        if (f?.type !== "chamfer") throw new Error("The chamfer was not started");
        await tourBuilt();
        const rim = ptRim();
        if (!rim.length) throw new Error("The part has no flange. Go back to the start of the chapter");
        kit.say("A click on the outer edge of the top chooses the rim.");
        await kit.pause(1300);
        edit(() => (f.edges = rim.map(edgeSig)));
        state.sel = rim.map((e) => ({ kind: "edge" as const, id: e.id }));
        viewer.setSelection(state.sel);
        renderInspector();
        await kit.pause(1300);
        kit.say("");
        await tourPoint(kit, tourBanner("Done"), 1200);
        exitPickRefs();
        selectFeature(f.id);
        await kit.pause(600);
        await tourPoint(kit, tourField("distance"), 1200);
        edit(() => (f.distance = 1));
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    // ----- The bolt circle -----
    {
      title: "Place a bolt hole",
      chapter: C[3],
      tab: "part",
      about: "Six M5 cap screws hold the flange to the stand. A counterbored hole sinks the head of each screw below the surface.",
      done() {
        const f = ptHole("counterbore");
        return state.mode.kind === "idle" && !!f && f.size === "M5" && f.positions.length === 1 && ptNear(f.positions[0][0], 42, 1e-6) && ptNear(f.positions[0][1], 0, 1e-6);
      },
      text() {
        const m = state.mode;
        if (this.done()) return "The hole lies on a circle 84 mm across, the bolt circle of the flange.";
        if (m.kind === "holePick") return "Click the top of the flange.";
        const f = m.kind === "holePlace" ? featureById(m.id) : ptHole("counterbore");
        if (f?.type === "hole") {
          if (f.kind !== "counterbore" || f.size !== "M5") return "Click Cbore in the panel. Choose M5 in Size.";
          if (!f.positions.length) return "Click the top of the flange, right of the chamber, to place the hole.";
          const p = f.positions[0];
          if (!ptNear(p[0], 42, 1e-6) || !ptNear(p[1], 0, 1e-6)) return "Type 42 in X and 0 in Y under Positions, so the hole lies 42 mm from the axis.";
          return m.kind === "holePlace" ? "Click Done, or press Enter." : "Keep one hole. The next step repeats the hole around the flange.";
        }
        return "Click Hole, then click the top of the flange.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type === "hole") {
          if (f.kind !== "counterbore") return tourSeg("Cbore");
          if (f.size !== "M5") return document.querySelector("#inspector select.matsel");
          if (!f.positions.length) return null;
          if (!ptNear(f.positions[0][0], 42, 1e-6)) return tourField("hp0X");
          if (!ptNear(f.positions[0][1], 0, 1e-6)) return tourField("hp0Y");
          return tourBanner("Done");
        }
        return m.kind === "idle" && !ptHole("counterbore") ? tourTool("Hole") : null;
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        await tourPoint(kit, tourTool("Hole"), 1300);
        toolHole();
        kit.point(null);
        await kit.pause(1300);
        startHoles(ptFace(ptDeck(), "flange"));
        const m = state.mode;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type !== "hole") throw new Error("The hole was not started");
        await kit.pause(900);
        await tourPoint(kit, tourSeg("Cbore"), 1200);
        edit(() => Object.assign(f, defaultHole("counterbore", "iso", "M5", "normal")));
        renderInspector();
        await tourPoint(kit, document.querySelector("#inspector select.matsel"), 1200);
        kit.point(null);
        kit.say("A click right of the chamber places the hole. The panel then takes the exact position.");
        await kit.pause(1500);
        edit(() => f.positions.push([40, 3]));
        renderInspector();
        renderBanner();
        await kit.pause(1000);
        await tourPoint(kit, tourField("hp0X"), 1000);
        edit(() => (f.positions[0] = [42, 3]));
        renderInspector();
        await tourPoint(kit, tourField("hp0Y"), 1000);
        edit(() => (f.positions[0] = [42, 0]));
        renderInspector();
        kit.say("");
        await tourPoint(kit, tourBanner("Done"), 1200);
        exitHolePlace();
        kit.point(null);
        await tourBuilt();
        await kit.pause(1000);
      },
    },
    {
      title: "Repeat the hole around the axis",
      chapter: C[3],
      tab: "part",
      about: "A pattern repeats a feature. Six copies of the hole, spaced evenly around a full turn, make the bolt circle.",
      done() {
        const f = ptAll("pattern")[0];
        return state.mode.kind === "idle" && !!f && f.source === ptHole("counterbore")?.id && f.kind === "circular" && f.axis === "z" && !f.datum && f.count === 6 && ptNear(f.spacing, 360, 1e-6);
      },
      text() {
        const f = ptAll("pattern")[0];
        if (this.done()) return "Six holes, 60° apart. A change to the first hole changes the copies too.";
        if (!f) return "Click Pattern. The pattern repeats the last feature made, the hole.";
        if (state.selFeature !== f.id) return `Click ${f.name} in the list at the left.`;
        if (f.kind !== "circular") return "Click Circular in the panel. The copies go around the Z axis, the axis of the thruster.";
        if (f.axis !== "z" || f.datum) return "Click Z under Around.";
        if (f.count !== 6) return "Type 6 in Count and press Enter.";
        return "Type 360 in Total angle and press Enter.";
      },
      target() {
        const f = ptAll("pattern")[0];
        if (this.done() || state.mode.kind !== "idle") return null;
        if (!f) return tourTool("Pattern");
        if (state.selFeature !== f.id) return tourRow(f);
        if (f.kind !== "circular") return tourSeg("Circular");
        if (f.axis !== "z" || f.datum) return tourSeg("Z");
        return tourField(f.count !== 6 ? "count" : "spacing");
      },
      async show(kit) {
        tourQuiet();
        const hole = ptHole("counterbore");
        if (!hole) throw new Error("The part has no bolt hole. Go back a step");
        selectFeature(hole.id);
        await tourPoint(kit, tourTool("Pattern"), 1300);
        toolPattern();
        kit.point(null);
        const f = featureById(state.selFeature);
        if (f?.type !== "pattern") throw new Error("The pattern was not made");
        await kit.pause(1000);
        await tourPoint(kit, tourSeg("Circular"), 1200);
        edit(() => {
          f.kind = "circular";
          f.axis = "z";
          f.spacing = 360;
          delete f.datum;
        });
        renderInspector();
        await tourBuilt();
        await kit.pause(600);
        await tourPoint(kit, tourField("count"), 1200);
        for (const n of kit.quick ? [6] : [4, 5, 6]) {
          edit(() => (f.count = n));
          renderInspector();
          await tourBuilt();
          await kit.pause(500);
        }
        kit.point(null);
        await kit.pause(1000);
      },
    },
    // ----- The mount -----
    {
      title: "Draw the base of the mount",
      chapter: C[4],
      tab: "part",
      about: "The mount passes the thrust to the test stand. A loft blends a round base on the flange into a square top 30 mm higher. The base comes first.",
      done: () => ptAll("loft").length > 0 || ptFree().some((f) => f.plane.kind === "face" && f.profiles.some((p) => p.type === "circle" && ptNear(p.r, 24, 1e-6))),
      text() {
        const m = state.mode;
        if (this.done()) return "The base of the mount is ready. The top needs a separate plane, 30 mm above the flange.";
        if (ptSketching("face", "loft")) {
          const c = ptShapes("circle")[0];
          if (!c) return "Press C and drag a circle from the middle.";
          return ptNear(c.r, 24, 1e-6) ? "Click Finish. The circle is kept as the first profile of the loft." : "Type 48 in Diameter, then click Finish.";
        }
        if (m.kind === "pickPlane" && m.then === "loft") return "Click the top of the flange.";
        if (guide?.title === "Loft") return "Click Profile in the panel, then click the top of the flange.";
        return "Click Loft. The panel at the right says what a loft needs.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (ptSketching("face", "loft")) {
          const c = ptShapes("circle")[0];
          return !c ? tourBanner("Circle") : ptNear(c.r, 24, 1e-6) ? tourBanner("Finish") : tourField("d");
        }
        if (m.kind !== "idle") return null;
        return guide?.title === "Loft" ? document.querySelector('[data-key="guide-profile"]') : tourTool("Loft");
      },
      async show(kit) {
        tourQuiet();
        await ptGuideProfile(kit, "Loft", { kind: "face", sig: ptFace(ptDeck(), "flange") });
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await ptGrow(kit, [], (t) => ({ type: "circle", x: 0, y: 0, r: 24 * t }));
        ptKeep();
        await tourPoint(kit, tourField("d"), 1200);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await kit.pause(1500);
      },
    },
    {
      title: "Add a reference plane",
      chapter: C[4],
      tab: "part",
      about: "A reference plane gives a place to draw where the part has no face. The top of the mount is drawn on a plane 30 mm above the flange.",
      done: () => state.mode.kind === "idle" && ptAll("plane").some((f) => ptNear(f.offset, 30, 1e-6) && !f.about),
      text() {
        const m = state.mode;
        const f = ptAll("plane")[0];
        if (this.done()) return `${f?.name ?? "The plane"} lies 30 mm above the flange.`;
        if (m.kind === "pickDatum") return "Click the top of the flange.";
        if (f) return state.selFeature === f.id ? "Type 30 in Offset and press Enter." : `Click ${f.name} in the list at the left, then type 30 in Offset.`;
        return "Click Datum, then Plane. Then click the top of the flange.";
      },
      target() {
        const f = ptAll("plane")[0];
        if (this.done() || state.mode.kind !== "idle" || !$("menu").hidden) return null;
        if (f) return state.selFeature === f.id ? tourField("offset") : tourRow(f);
        return tourTool("Datum");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, tourTool("Datum"), 1200);
        datumMenu();
        kit.point(null);
        await kit.pause(1200);
        closeMenu();
        toolPlane();
        kit.say("A click on the top of the flange starts the plane there.");
        await kit.pause(1500);
        state.mode = { kind: "idle" };
        viewer.showBasePlanes(planesWanted());
        addPlane({ kind: "face", sig: ptFace(ptDeck(), "flange") });
        renderAll();
        const f = featureById(state.selFeature);
        if (f?.type !== "plane") throw new Error("The plane was not made");
        await tourBuilt();
        kit.say("");
        await tourPoint(kit, tourField("offset"), 1200);
        await ptDrive(kit, () => f.offset, (v) => (f.offset = v), 30, 5);
        kit.point(null);
        await kit.pause(1000);
      },
    },
    {
      title: "Draw the top of the mount",
      chapter: C[4],
      tab: "part",
      about: "The top of the mount is a square with round corners. With two profiles ready, Mill builds the loft through the two.",
      done: () => state.mode.kind === "idle" && ptAll("loft").some((f) => f.sketches.length >= 2),
      text() {
        const m = state.mode;
        if (this.done()) return "The loft blends the round base into the square top.";
        if (ptSketching("datum", "loft")) {
          const r = ptShapes("rect")[0];
          if (!r) return "Press T, or click Center rect, and drag from the middle.";
          if (!ptNear(r.w, 36, 1e-6) || !ptNear(r.h, 36, 1e-6) || !ptNear(r.cr ?? 0, 6, 1e-6)) return "Type 36 in Width and in Height, and 6 in Corner radius. Then click Finish.";
          return "Click Finish. Mill builds the loft.";
        }
        if (m.kind === "pickPlane" && m.then === "loft") return `Click ${ptAll("plane")[0]?.name ?? "the reference plane"}, the reference plane above the flange.`;
        if (guide?.title === "Loft") return "Click Profile in the panel.";
        return "Click Loft, then click Profile in the panel.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (ptSketching("datum", "loft")) {
          const r = ptShapes("rect")[0];
          if (!r) return tourBanner("Center rect");
          if (!ptNear(r.w, 36, 1e-6)) return tourField("w");
          if (!ptNear(r.h, 36, 1e-6)) return tourField("h");
          return ptNear(r.cr ?? 0, 6, 1e-6) ? tourBanner("Finish") : tourField("cr");
        }
        if (m.kind !== "idle") return null;
        return guide?.title === "Loft" ? document.querySelector('[data-key="guide-profile"]') : tourTool("Loft");
      },
      async show(kit) {
        tourQuiet();
        const plane = ptAll("plane")[0];
        if (!plane) throw new Error("The part has no reference plane. Go back a step");
        await ptGuideProfile(kit, "Loft", { kind: "datum", id: plane.id });
        await tourPoint(kit, tourBanner("Center rect"));
        sketcher.setTool("crect");
        renderBanner();
        kit.point(null);
        await ptGrow(kit, [], (t) => ({ type: "rect", x: 0, y: 0, w: 36 * t, h: 36 * t }));
        ptKeep();
        await tourPoint(kit, tourField("cr"), 1200);
        ptDraw([{ type: "rect", x: 0, y: 0, w: 36, h: 36, cr: 6 }]);
        ptKeep();
        await kit.pause(800);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(1500);
      },
    },
    {
      title: "Tap the mount",
      chapter: C[4],
      tab: "part",
      about: "A threaded hole in the top of the mount takes the M10 bolt of the test stand.",
      done() {
        const f = ptHole("tapped");
        return state.mode.kind === "idle" && !!f && f.size === "M10" && f.positions.length === 1 && ptNear(f.positions[0][0], 0, 1e-6) && ptNear(f.positions[0][1], 0, 1e-6);
      },
      text() {
        const m = state.mode;
        if (this.done()) return "The thread is M10, 20 mm deep.";
        if (m.kind === "holePick") return "Click the top of the mount.";
        const f = m.kind === "holePlace" ? featureById(m.id) : ptHole("tapped");
        if (f?.type === "hole") {
          if (f.kind !== "tapped" || f.size !== "M10") return "Click Tapped in the panel. Choose M10 in Size.";
          if (!f.positions.length) return "Click the middle of the top of the mount to place the hole.";
          const p = f.positions[0];
          if (!ptNear(p[0], 0, 1e-6) || !ptNear(p[1], 0, 1e-6)) return "Type 0 in X and 0 in Y under Positions, so the hole lies on the axis.";
          return "Click Done, or press Enter.";
        }
        return "Click Hole, then click the top of the mount.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type === "hole") {
          if (f.kind !== "tapped") return tourSeg("Tapped");
          if (f.size !== "M10") return document.querySelector("#inspector select.matsel");
          if (!f.positions.length) return null;
          if (!ptNear(f.positions[0][0], 0, 1e-6)) return tourField("hp0X");
          if (!ptNear(f.positions[0][1], 0, 1e-6)) return tourField("hp0Y");
          return tourBanner("Done");
        }
        return m.kind === "idle" && !ptHole("tapped") ? tourTool("Hole") : null;
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        await tourPoint(kit, tourTool("Hole"), 1300);
        toolHole();
        kit.point(null);
        await kit.pause(1300);
        startHoles(ptFace(tourTop(), "mount"));
        const m = state.mode;
        const f = m.kind === "holePlace" ? featureById(m.id) : undefined;
        if (f?.type !== "hole") throw new Error("The hole was not started");
        await kit.pause(900);
        await tourPoint(kit, tourSeg("Tapped"), 1200);
        edit(() => Object.assign(f, defaultHole("tapped", "iso", "M10", "normal")));
        renderInspector();
        await tourPoint(kit, document.querySelector("#inspector select.matsel"), 1200);
        kit.point(null);
        kit.say("A click in the middle of the top places the hole on the axis.");
        await kit.pause(1500);
        edit(() => f.positions.push([0, 0]));
        renderInspector();
        renderBanner();
        kit.say("");
        await kit.pause(800);
        await tourPoint(kit, tourBanner("Done"), 1200);
        exitHolePlace();
        kit.point(null);
        await tourBuilt();
        await kit.pause(1000);
      },
    },
    // ----- The feed lines -----
    {
      title: "Add the manifold ring",
      chapter: C[5],
      tab: "part",
      about: "The manifold, a ring of pipe around the exit, takes in the fuel that cools the wall. A circle revolved about the axis makes the ring.",
      done: () => state.mode.kind === "idle" && ptAll("revolve").length > 1,
      text() {
        const m = state.mode;
        if (this.done()) return "The ring circles the exit of the nozzle, 80 mm across.";
        if (ptSketching("XZ", "revolve")) {
          const c = ptShapes("circle")[0];
          if (!c) return "Press C and drag a small circle right of the exit.";
          if (!ptNear(c.x, 40, 1e-6) || !ptNear(c.y, 10, 1e-6) || !ptNear(c.r, 6, 1e-6)) return "Type 40 in Center X, 10 in Center Y and 12 in Diameter. Then click Finish.";
          return "Click Finish. Mill revolves the circle into a ring.";
        }
        if (m.kind === "pickPlane" && m.then === "revolve") return "Click the plane named Front (XZ), where the plane shows beside the part.";
        return "Click Revolve, then click the plane named Front (XZ).";
      },
      target() {
        if (this.done()) return null;
        if (ptSketching("XZ", "revolve")) {
          const c = ptShapes("circle")[0];
          if (!c) return tourBanner("Circle");
          if (!ptNear(c.x, 40, 1e-6)) return tourField("x");
          if (!ptNear(c.y, 10, 1e-6)) return tourField("y");
          return ptNear(c.r, 6, 1e-6) ? tourBanner("Finish") : tourField("d");
        }
        return state.mode.kind === "idle" ? tourTool("Revolve") : null;
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        await tourPoint(kit, tourTool("Revolve"), 1300);
        toolRevolve();
        kit.point(null);
        await kit.pause(1300);
        startSketch({ kind: "base", name: "XZ" }, "revolve");
        await kit.pause(1200);
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await ptGrow(kit, [], (t) => ({ type: "circle", x: 40, y: 10, r: 6 * t }), 1000);
        ptKeep();
        await tourPoint(kit, tourField("x"), 900);
        await tourPoint(kit, tourField("y"), 900);
        await tourPoint(kit, tourField("d"), 900);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(1500);
      },
    },
    {
      title: "Draw the path of a feed line",
      chapter: C[5],
      tab: "part",
      about: "Two feed lines bring the fuel from the top of the flange down to the manifold. A sweep moves a cross-section along a path. The path comes first, drawn on Right (YZ).",
      watch: () => (ptSketching("YZ", "sweep") ? ptFrame([-60, 0], [85, 190]) : undefined),
      done: () =>
        ptAll("sweep").length > 0 ||
        ptFree().some((f) => {
          const sp = f.plane.kind === "base" && f.plane.name === "YZ" ? sweepSpine(solvedProfiles(f)) : "";
          return typeof sp !== "string" && !sp.closed;
        }),
      text() {
        const m = state.mode;
        if (this.done()) return "The path climbs from the flange, loops over the rim and runs down to the manifold.";
        if (ptSketching("YZ", "sweep")) {
          const p = ptPath();
          if (!p) return "Press L. Click (40, 155) on the top of the flange, then (40, 165). Press A for an arc and click (70, 165). Click (70, 25). Press A again and click (55, 10). Click (40, 10), then press Shift+Enter.";
          if (PT_TUBE.some((v) => !ptAt(p, v))) return "Type the numbers of the plan in the X and Y fields of the points: (40, 155), (40, 165), (70, 165), (70, 25), (55, 10) and (40, 10).";
          return "Click Finish. The path is kept for the sweep.";
        }
        if (m.kind === "pickPlane" && m.then === "sweep") return "Click the plane named Right (YZ), where the plane shows beside the part.";
        if (guide?.title === "Sweep") return "Click Profile in the panel.";
        return "Click Sweep, then click Profile in the panel.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (ptSketching("YZ", "sweep")) {
          const p = ptPath();
          return !p ? tourBanner("Line") : PT_TUBE.every((v) => ptAt(p, v)) ? tourBanner("Finish") : null;
        }
        if (m.kind !== "idle") return null;
        return guide?.title === "Sweep" ? document.querySelector('[data-key="guide-profile"]') : tourTool("Sweep");
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        await ptGuideProfile(kit, "Sweep", { kind: "base", name: "YZ" });
        ptFrame([-60, 0], [85, 190]);
        await kit.pause(900);
        await tourPoint(kit, tourBanner("Line"));
        sketcher.setTool("poly");
        renderBanner();
        kit.point(null);
        await ptDrawChain(kit, [], PT_TUBE, (k) => (PT_TUBE_BULGE[k] ? { bulge: PT_TUBE_BULGE[k] } : {}), 750);
        ptDraw([ptChain(PT_TUBE, (k) => (PT_TUBE_BULGE[k] ? { bulge: PT_TUBE_BULGE[k] } : {}))]);
        ptKeep();
        await kit.pause(900);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await kit.pause(1500);
      },
    },
    {
      title: "Draw the cross-section",
      chapter: C[5],
      tab: "part",
      about: "The cross-section of a feed line is a tube, 8 mm across outside and 5 mm inside, drawn where the path starts.",
      done: () => state.mode.kind === "idle" && ptAll("sweep").length > 0,
      text() {
        const m = state.mode;
        if (this.done()) return "The feed line follows the path from the flange to the manifold.";
        if (ptSketching("face", "sweep")) {
          const cs = ptShapes("circle");
          const at = (c: Extract<Profile, { type: "circle" }>) => ptNear(c.x, 0, 1e-6) && ptNear(c.y, 40, 1e-6);
          if (!cs.length) return "Press C. Drag a circle from the point (0, 40), where the path starts.";
          if (cs.length === 1) return at(cs[0]) && ptNear(cs[0].r, 4, 1e-6) ? "Drag a second circle from the same center, and type 5 in Diameter." : "Type 0 in Center X, 40 in Center Y and 8 in Diameter.";
          return cs.every(at) && cs.some((c) => ptNear(c.r, 4, 1e-6)) && cs.some((c) => ptNear(c.r, 2.5, 1e-6)) ? "Click Finish. Mill builds the sweep." : "Give the two circles the center (0, 40) and the diameters 8 and 5.";
        }
        if (m.kind === "pickPlane" && m.then === "sweep") return "Click the top of the flange.";
        if (guide?.title === "Sweep") return "Click Profile in the panel, then click the top of the flange.";
        return "Click Sweep, then click Profile in the panel.";
      },
      target() {
        const m = state.mode;
        if (this.done()) return null;
        if (ptSketching("face", "sweep")) return ptShapes("circle").length < 2 ? tourBanner("Circle") : tourBanner("Finish");
        if (m.kind !== "idle") return null;
        return guide?.title === "Sweep" ? document.querySelector('[data-key="guide-profile"]') : tourTool("Sweep");
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        // The top of the flange: the largest flat face that looks up, under the mount.
        await ptGuideProfile(kit, "Sweep", { kind: "face", sig: ptFace(ptDeck(), "flange") });
        await tourPoint(kit, tourBanner("Circle"));
        sketcher.setTool("circle");
        renderBanner();
        kit.point(null);
        await ptGrow(kit, [], (t) => ({ type: "circle", x: 0, y: 40, r: 4 * t }), 900);
        const outer: Profile = { type: "circle", x: 0, y: 40, r: 4 };
        await ptGrow(kit, [outer], (t) => ({ type: "circle", x: 0, y: 40, r: 2.5 * t }), 800);
        ptKeep();
        await kit.pause(700);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(1500);
      },
    },
    {
      title: "Mirror the feed line",
      chapter: C[5],
      tab: "part",
      about: "The second feed line is a mirror image of the first, across Front (XZ). A mirror copies the whole part or one feature.",
      done() {
        const s = ptAll("sweep")[0];
        return state.mode.kind === "idle" && !!s && ptAll("mirror").some((f) => f.source === s.id && f.plane === "XZ" && !f.datum);
      },
      text() {
        const f = ptAll("mirror")[0];
        const s = ptAll("sweep")[0];
        if (this.done()) return "The two feed lines lie between the bolts, on opposite sides of the thruster.";
        if (!f) return "Click Mirror.";
        if (state.selFeature !== f.id) return `Click ${f.name} in the list at the left.`;
        if (f.source !== s?.id) return `Choose ${s?.name ?? "the sweep"} in Mirror, in the panel.`;
        return "Click XZ under About.";
      },
      target() {
        const f = ptAll("mirror")[0];
        if (this.done() || state.mode.kind !== "idle") return null;
        if (!f) return tourTool("Mirror");
        if (state.selFeature !== f.id) return tourRow(f);
        return f.source !== ptAll("sweep")[0]?.id ? document.querySelector('[data-key="mirror-source"]') : tourSeg("XZ");
      },
      async show(kit) {
        tourQuiet();
        const s = ptAll("sweep")[0];
        if (!s) throw new Error("The part has no feed line. Go back a step");
        await tourPoint(kit, tourTool("Mirror"), 1300);
        // The show makes the mirror with both choices set, then rings the two choices in the panel.
        addFeature({ id: newId("mr"), type: "mirror", name: nextName(features(), "Mirror"), plane: "XZ", source: s.id });
        kit.point(null);
        await tourBuilt();
        kit.say(`Mirror, in the panel, chooses ${s.name}, the feed line.`);
        await tourPoint(kit, document.querySelector('[data-key="mirror-source"]'), 1800);
        kit.say("About chooses XZ, the plane of Front (XZ).");
        await tourPoint(kit, tourSeg("XZ"), 1800);
        kit.say("");
        kit.point(null);
        await kit.pause(800);
      },
    },
    // ----- The name -----
    {
      title: "Write the name",
      chapter: C[6],
      tab: "part",
      about: "Engraved letters name the part. The C key starts a cut, here a cut of text in the top of the flange.",
      done: () => state.mode.kind === "idle" && !!ptName(),
      text() {
        const m = state.mode;
        if (this.done()) return "Mill made the cut. The next step sets the depth.";
        if (ptSketching("face", "cut")) {
          const t = ptShapes("text")[0];
          if (!t) return "Press W, or click Text, and click the flange in front, right of the middle.";
          if (t.text !== PT_NAME.text || !ptNear(t.size, PT_NAME.size, 1e-6)) return "Type MILL-1 in Text in the panel, and 5 in Height.";
          if (!ptNear(t.x, PT_NAME.x, 1e-6) || !ptNear(t.y, PT_NAME.y, 1e-6) || !ptNear(t.rot ?? 0, PT_NAME.rot, 1e-6))
            return "Type 32 in Center X, −18.5 in Center Y and 60 in Rotation. The name then lies between two bolts. Click Finish.";
          return "Click Finish.";
        }
        if (m.kind === "pickPlane" && m.then === "cut") return "Click the top of the flange.";
        return "Press C, then click the top of the flange.";
      },
      target() {
        if (this.done() || !ptSketching("face", "cut")) return null;
        const t = ptShapes("text")[0];
        if (!t) return tourBanner("Text");
        if (t.text !== PT_NAME.text) return document.querySelector('#inspector input[data-key="text"]');
        if (!ptNear(t.size, PT_NAME.size, 1e-6)) return tourField("size");
        if (!ptNear(t.x, PT_NAME.x, 1e-6)) return tourField("x");
        if (!ptNear(t.y, PT_NAME.y, 1e-6)) return tourField("y");
        return ptNear(t.rot ?? 0, PT_NAME.rot, 1e-6) ? tourBanner("Finish") : tourField("rot");
      },
      async show(kit) {
        tourQuiet();
        selectFeature(null);
        kit.say("The C key starts a cut. A cut needs a profile on a plane or a flat face.");
        await kit.pause(1600);
        toolSketch("cut");
        await kit.pause(1200);
        kit.say("A click on the top of the flange opens the profile there.");
        await kit.pause(1400);
        startSketch({ kind: "face", sig: ptFace(ptDeck(), "flange") }, "cut");
        kit.say("");
        await kit.pause(1200);
        await tourPoint(kit, tourBanner("Text"));
        sketcher.setTool("text");
        renderBanner();
        kit.point(null);
        await kit.pause(600);
        ptDraw([{ type: "text", x: PT_NAME.x, y: PT_NAME.y, text: "Text", size: PT_NAME.size }]);
        ptKeep();
        await kit.pause(900);
        await tourPoint(kit, document.querySelector('#inspector input[data-key="text"]'), 1000);
        ptDraw([{ type: "text", x: PT_NAME.x, y: PT_NAME.y, text: PT_NAME.text, size: PT_NAME.size }]);
        ptKeep();
        await kit.pause(700);
        await tourPoint(kit, tourField("rot"), 1000);
        await tourGlide(kit, 900, (t) => ptDraw([{ ...PT_NAME, type: "text", rot: PT_NAME.rot * t }]));
        ptKeep();
        await kit.pause(700);
        await tourPoint(kit, tourBanner("Finish"), 1200);
        finishSketch(true);
        kit.point(null);
        await tourBuilt();
        await kit.pause(1000);
      },
    },
    {
      title: "Set the depth of the letters",
      chapter: C[6],
      tab: "part",
      about: "Letters 0.6 mm deep read well and leave the flange strong.",
      done: () => !!ptName() && ptNear(ptName()!.distance, 0.6, 1e-6),
      text() {
        const f = ptName();
        if (this.done()) return "The name is cut 0.6 mm into the flange.";
        if (!f) return "The part has no name yet. Go back a step.";
        return state.selFeature === f.id ? "Type 0.6 in Distance and press Enter." : `Click ${f.name} in the list at the left, then type 0.6 in Distance.`;
      },
      target() {
        const f = ptName();
        if (this.done() || !f) return null;
        return state.selFeature === f.id ? tourDistance(f) : tourRow(f);
      },
      async show(kit) {
        tourQuiet();
        const f = ptName();
        if (!f) throw new Error("The part has no name yet. Go back a step");
        await tourPoint(kit, tourRow(f), 1100);
        selectFeature(f.id);
        await kit.pause(700);
        await tourPoint(kit, tourDistance(f), 1200);
        edit(() => (f.distance = 0.6));
        renderInspector();
        await tourBuilt();
        kit.point(null);
        await kit.pause(1000);
      },
    },
    // ----- Changes and checks -----
    {
      title: "Thicken the walls",
      chapter: C[7],
      tab: "part",
      about: "A part built from features changes as a whole. A new value of t thickens the walls. The features built on the walls follow.",
      done: () => ptT() !== null && ptNear(ptT()!, 3, 1e-9),
      text() {
        if (this.done()) return "The walls are 3 mm thick. Mill built the flange, the holes, the mount and the feed lines again on the new walls.";
        if (ptT() === null) return "The part has no parameter t. Go back to the chapter The wall.";
        if (!paramsShown) return "Choose View > Parameters.";
        return "Type 3 in place of 2.5 for t and press Enter.";
      },
      target() {
        if (this.done() || !paramsShown || ptT() === null) return null;
        const i = (state.doc.params ?? []).findIndex((p) => p.name.toLowerCase() === "t");
        return document.querySelector(`#params [data-key="pe${i}"]`);
      },
      async show(kit) {
        tourQuiet();
        const i = (state.doc.params ?? []).findIndex((p) => p.name.toLowerCase() === "t");
        if (i < 0) throw new Error("The part has no parameter t. Go back to the chapter The wall");
        toggleParams(true);
        await kit.pause(800);
        await tourPoint(kit, document.querySelector(`#params [data-key="pe${i}"]`), 1300);
        edit(() => (state.doc.params![i].expr = "3"));
        await tourBuilt();
        kit.point(null);
        await kit.pause(1800);
      },
    },
    {
      title: "Replay the history",
      chapter: C[7],
      tab: "part",
      about: "The list at the left holds the features in the order they were made. The rollback bar, under the last feature, rolls the part back to any point of the list.",
      enter: () => (rolled = false),
      done() {
        if (rollback !== null) rolled = true;
        return rolled && rollback === null;
      },
      text() {
        if (this.done()) return "The part is whole again. A feature added while the bar is raised enters the list at the bar.";
        if (rollback !== null) return "Drag the bar back down to the end of the list, or double-click the bar.";
        return "Drag the bar under the last feature slowly up to the top of the list. The features leave the part one at a time.";
      },
      target() {
        return this.done() ? null : document.querySelector("#left .rollbar");
      },
      async show(kit) {
        tourQuiet();
        await tourPoint(kit, document.querySelector("#left .rollbar"), 1300);
        kit.point(null);
        // The part after each feature that changed the solid, from the first.
        const all = features();
        const marks = all.map((f, i) => (f.type === "sketch" || f.type === "plane" ? -1 : i + 1)).filter((n) => n > 0 && n < all.length);
        for (const n of kit.quick ? [] : marks) {
          setRollback(n);
          rolled = true;
          await tourBuilt();
          await kit.pause(650);
        }
        setRollback(null);
        rolled = true;
        await tourBuilt();
        await kit.pause(1200);
      },
    },
    {
      title: "Measure the throat",
      chapter: C[7],
      tab: "part",
      about: "Measure checks the part against the plan. The plan gives the throat a diameter of 30 mm and the lip a diameter of 70 mm.",
      enter: () => measured.clear(),
      done() {
        const r = measure.active ? measure.result() : null;
        if (r?.rows.length) for (const p of r.picks) measured.add(JSON.stringify(p));
        return measured.size >= 2;
      },
      text() {
        if (this.done()) return "The throat measures 30 mm across and the lip 70 mm, as planned. Esc closes Measure.";
        if (!measure.active) return "Click Measure, or press M.";
        if (!measured.size) return "Click the round edge at the throat, the narrowest place on the outside of the nozzle.";
        return "Now click the round side of the lip, at the bottom of the nozzle. The click starts a new measurement.";
      },
      target() {
        return this.done() || measure.active ? null : $("measurebtn");
      },
      async show(kit) {
        tourQuiet();
        if (section) toggleSection(false);
        await tourPoint(kit, $("measurebtn"), 1300);
        toggleMeasure(true);
        kit.point(null);
        await kit.pause(800);
        const throat = ptThroat();
        const lip = ptLip();
        const examples: [string, MeasureRef][] = [];
        if (throat) examples.push(["A click on the round edge at the throat gives the diameter of the throat.", { kind: "edge", id: throat.id }]);
        if (lip) examples.push(["A click on the round side of the lip gives the diameter of the lip.", { kind: "face", id: lip.id }]);
        if (!examples.length) throw new Error("The part has no throat to measure. Go back to the start");
        for (const [words, ref] of examples) {
          measure.clear();
          kit.say(words);
          await kit.pause(1300);
          await measure.pick(ref);
          kit.point(document.getElementById("measurepanel"));
          measured.add(JSON.stringify(ref));
          await kit.pause(3000);
          kit.point(null);
        }
        kit.say("");
      },
    },
    {
      title: "Choose the material",
      chapter: C[7],
      tab: "part",
      about: "Thrusters of this kind are often made of Inconel 718, a nickel alloy that stays strong when hot.",
      done: () => state.doc.material?.name === "Inconel 718",
      text() {
        if (this.done()) return "Mill gives the mass of the thruster from the density of Inconel 718, 8.22 g/cm³.";
        return "Choose Inconel 718 in the menu at the bottom of the left panel.";
      },
      target() {
        return this.done() ? null : document.querySelector(".matrow select.matsel:not([data-key])");
      },
      async show(kit) {
        tourQuiet();
        if (measure.active) toggleMeasure(false);
        await tourPoint(kit, document.querySelector(".matrow select.matsel:not([data-key])"), 1300);
        edit(() => (state.doc.material = { name: "Inconel 718", density: ALL_MATERIALS.find((m) => m.name === "Inconel 718")?.density ?? 8.22 }));
        renderPartInfo();
        kit.point(null);
        await kit.pause(1200);
      },
    },
    // ----- The finish -----
    {
      title: "Render the part",
      chapter: C[8],
      tab: "part",
      about: "Render shows the part in the look of the material.",
      done: () => viewer.quickRender,
      text() {
        if (this.done()) return "The finish menu, under the material, changes the look. Click Render again for the working view.";
        return "Click Render.";
      },
      target() {
        return this.done() ? null : $("renderbtn");
      },
      async show(kit) {
        tourQuiet();
        if (viewer.quickRender) {
          toggleQuickRender(false);
          await kit.pause(600);
        }
        await tourPoint(kit, $("renderbtn"), 1300);
        toggleQuickRender(true);
        kit.point(null);
        viewer.view("iso");
        await kit.pause(1500);
      },
    },
    {
      title: "Make a drawing",
      chapter: C[8],
      tab: "part",
      about: "A drawing gives the shop the views and the dimensions of the part, on one sheet.",
      enter: () => (sawDrawing = false),
      done: () => sawDrawing && !document.getElementById("drawdlg"),
      text() {
        const open = !!document.getElementById("drawdlg");
        if (open) sawDrawing = true;
        if (this.done()) return "The drawing keeps the choices made in the dialog for the next time.";
        if (open) return "Save PDF writes the sheet for the shop. Click Close to continue.";
        return desktop ? "Choose Export > Drawing." : "Click Export, then Drawing.";
      },
      target() {
        if (this.done()) return null;
        if (document.getElementById("drawdlg")) return $("dd-close");
        return desktop || !$("menu").hidden ? null : document.querySelector('#filebtns [data-tool="Export"]');
      },
      async show(kit) {
        tourQuiet();
        document.getElementById("dd-close")?.click();
        if (!kit.quick) {
          kit.say("Export > Drawing lays out views of the part on a sheet, with dimensions.");
          await kit.pause(1600);
        }
        openDrawing();
        sawDrawing = true;
        await kit.pause(1200);
        // Show Me leaves the drawing open for a look; Next closes the drawing again and moves to the closing card.
        if (kit.quick) $("dd-close").click();
      },
    },
  ];
}

// ---------- Claude box ----------

/** Sends one request to Claude. The desktop app supplies this through Claude Code; tests set their own. */
let assistAsk: ((system: string, prompt: string) => Promise<string>) | null = native?.claude
  ? async (system, prompt) => {
      const r = await native.claude!({ system, prompt });
      if (r.error || r.text === undefined) throw new Error(r.error ?? "Claude gave no answer.");
      return r.text;
    }
  : null;
let assistBusy = false;
// While a request runs: shows a short line about each tool Claude uses (desktop app).
let assistStep: ((text: string) => void) | null = null;
native?.onClaudeStep?.((text) => assistStep?.(text));

/** The Claude box at work: the input waits, and Send becomes Stop where a request can be stopped. */
function assistWorking(on: boolean): void {
  assistBusy = on;
  $("assist").classList.toggle("busy", on);
  ($("assist-input") as HTMLTextAreaElement).disabled = on;
  const send = $("assist-send");
  const stop = on && !!native?.claudeStop;
  send.textContent = stop ? "Stop" : "Send";
  send.classList.toggle("stop", stop);
  send.title = stop ? "Stop Claude: nothing of this request is applied" : "";
}

// ---------- the conversation of the Claude box ----------

/**
 * One exchange as the box shows it and as Claude is told of it: the request, a short line of what was done, the full
 * text behind the arrow (the note of Claude and the reports of Mill), and whether the request was done.
 */
interface ShownTurn extends Turn {
  brief: string;
  shown: string;
  ok: boolean;
}
/** The conversation of each tab, and of each part edited inside an assembly, oldest first. Kept while Mill runs. */
const assistTalks = new Map<string, ShownTurn[]>();
/** The conversation of the tab in view (of the part, while a part of an assembly is edited in place). */
function talkOf(): ShownTurn[] {
  const key = asm.editing ? `${activeTab}/${asm.editing}` : activeTab;
  let talk = assistTalks.get(key);
  if (!talk) assistTalks.set(key, (talk = []));
  return talk;
}
/** The box keeps the last 50 exchanges; the last TURNS_SENT go to Claude with a request. */
function remember(talk: ShownTurn[], turn: ShownTurn): void {
  talk.push(turn);
  if (talk.length > 50) talk.splice(0, talk.length - 50);
}

function assistIntro(): string {
  if (!assistAsk) return "The Claude box works in the desktop app, through the Claude Code sign-in on this Mac.";
  return asmAssist()
    ? "Claude adds, copies, moves and turns parts, shows, hides, selects, colors or deletes parts, sets materials and finishes, and answers questions about the assembly, in one step that Undo reverses."
    : "Claude changes the part in one step that Undo reverses. Requests use the Claude Code sign-in on this Mac.";
}

/**
 * The answer to one request: the short line, with an arrow that opens the full text when the full text says more.
 * The answers opened stay open while the conversation is drawn again (by the turn).
 */
const openTurns = new WeakSet<ShownTurn>();
function answerParts(t: ShownTurn): Node[] {
  const more = t.shown.trim() && t.shown.trim() !== t.brief.trim();
  const line = h("div", { class: "assist-brief" }, h("span", { class: "assist-brief-text" }, t.brief));
  if (!more) return [line];
  const body = h("div", { class: "assist-more" }, t.shown);
  const arrow = h("button", { class: "assist-arrow", title: "Show what Claude and Mill said in full", "aria-label": "Show in full", "aria-expanded": "false" }, "▸") as HTMLButtonElement;
  const set = (open: boolean): void => {
    body.hidden = !open;
    arrow.classList.toggle("open", open);
    arrow.setAttribute("aria-expanded", String(open));
    if (open) openTurns.add(t);
    else openTurns.delete(t);
  };
  arrow.onclick = () => set(!!body.hidden);
  set(openTurns.has(t));
  line.prepend(arrow);
  return [line, body];
}

/**
 * Show the conversation in the box: the earlier exchanges, then the last request with the answer in the note under
 * the request. With `pending`, a request just sent: every exchange, then that request, waiting for the answer.
 */
function showTalk(pending: string | null = null): void {
  const past = document.getElementById("assist-past");
  if (!past) return;
  const talk = talkOf();
  past.innerHTML = "";
  for (const t of pending === null ? talk.slice(0, -1) : talk) past.append(h("div", { class: "assist-you" }, t.request), h("div", { class: `assist-said${t.ok ? "" : " bad"}` }, ...answerParts(t)));
  const asked = pending ?? talk.at(-1)?.request;
  if (asked) past.append(h("div", { class: "assist-you" }, asked));
  $("assist-clear").hidden = !talk.length;
  if (pending === null) {
    const last = talk.at(-1);
    const note = $("assist-note");
    if (last) {
      // The answer to the last request ends with "Done", so that the end of the work is plain to see.
      const parts = answerParts(last);
      if (last.ok) parts[0].appendChild(h("span", { class: "assist-done" }, "Done"));
      note.replaceChildren(...parts);
    }
    else note.textContent = assistIntro();
    note.className = `assist-note ${last ? (last.ok ? "ok" : "bad") : ""}`;
  }
  const box = $("assist-talk");
  box.scrollTop = box.scrollHeight;
}

/** The box set for the part or the assembly in view: the example in the input, and the conversation of that tab. */
function refreshAssist(): void {
  if (!document.getElementById("assist-input") || assistBusy) return;
  ($("assist-input") as HTMLTextAreaElement).placeholder = asmAssist() ? "Describe what to do with the parts. Examples: hide all the hardware; put a 6 mm plate under the posts" : "Describe a new part or a change. Example: start with a 2 inch cube with chamfered edges";
  showTalk();
}

function toggleAssist(show?: boolean): void {
  const el = $("assist");
  const on = show ?? !!el.hidden;
  el.hidden = !on;
  $("assistbtn").classList.toggle("on", on);
  if (!on) return;
  if (!el.firstChild) {
    const input = h("textarea", { id: "assist-input", rows: "2", spellcheck: false, placeholder: "Describe a new part or a change. Example: start with a 2 inch cube with chamfered edges" }) as HTMLTextAreaElement;
    const send = h("button", { id: "assist-send", class: "btn primary", onclick: () => (assistBusy ? void native?.claudeStop?.() : void sendAssist()) }, "Send");
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void sendAssist();
      } else if (ev.key === "Escape") toggleAssist(false);
    });
    const clear = h("button", {
      id: "assist-clear",
      class: "assist-x",
      title: "Start a new conversation: Claude no longer sees the earlier requests",
      onclick: () => {
        talkOf().length = 0;
        showTalk();
        input.focus();
      },
    }, "Clear");
    el.append(
      h("div", { class: "assist-head" }, h("span", {}, "Ask Claude"), h("span", { class: "assist-tools" }, clear, h("button", { class: "assist-x", title: "Close", "aria-label": "Close", onclick: () => toggleAssist(false) }, "✕"))),
      // The conversation above the input, newest at the bottom: the answer to the last request is the note.
      h("div", { id: "assist-talk", class: "assist-talk" }, h("div", { id: "assist-past" }), h("div", { id: "assist-note", class: "assist-note" })),
      h("div", { class: "assist-row" }, input, send),
    );
  }
  // In an assembly the box works on the parts of the assembly; while a part is edited in place, on that part.
  refreshAssist();
  ($("assist-input") as HTMLTextAreaElement).focus();
}

/** True when the Claude box works on the assembly in view (not on a part edited in place). */
function asmAssist(): boolean {
  return asm.active && !asm.editing;
}

/**
 * A request about the assembly: Claude answers with actions (asmassist.ts), which the assembly applies as one undo
 * step. Returns true if the answer was applied.
 */
async function sendAsmAssist(request: string, say: (text: string, cls?: string) => void): Promise<boolean> {
  say("Asking Claude", "busy");
  const system = assemblySystemPrompt(ALL_MATERIALS.map((m) => m.name));
  const talk = talkOf();
  const file = asm.filePath ? `The assembly file: ${asm.filePath}\n` : "";
  const asked = `${earlierText(talk)}${file}${fileData(asm.assistSummary(request))}\n\nRequest: ${request}`;
  // An answer Mill cannot use, or a changed part that does not build, goes back to Claude with the problem.
  const ROUNDS = 3;
  let prompt = asked;
  let reply: ReturnType<typeof parseAsmReply> | null = null;
  let text = "";
  let why = "";
  for (let round = 1; round <= ROUNDS && !reply; round++) {
    if (round > 1) say(`Asking Claude again (try ${round} of ${ROUNDS})`, "busy");
    text = await assistAsk!(system, prompt);
    try {
      reply = parseAsmReply(text);
      const problem = await asm.checkPartChanges(reply, (t) => say(t, "busy"));
      if (problem) throw new Error(problem);
    } catch (err: any) {
      reply = null;
      why = String(err?.message ?? err);
      prompt = `${asked}\n\nYour last answer was:\n${text.slice(0, 20000)}\n\nThat answer does not work: ${why}\nReturn a corrected complete answer.`;
    }
  }
  if (!reply) {
    remember(talk, { request, answer: `You answered: ${text.slice(0, 4000)}\nMill could not use the answer: ${why}`, brief: "Not done", shown: why, ok: false });
    showTalk();
    return false;
  }
  const { brief, detail } = await asm.applyAssist(reply, request);
  remember(talk, { request, answer: `You answered: ${JSON.stringify(reply).slice(0, 4000)}\nMill reported: ${detail || brief}`, brief, shown: detail, ok: true });
  showTalk();
  return true;
}

async function sendAssist(): Promise<void> {
  const input = $("assist-input") as HTMLTextAreaElement;
  const note = $("assist-note");
  const say = (text: string, cls = "") => {
    note.textContent = text;
    note.className = `assist-note ${cls}`;
  };
  const request = input.value.trim();
  if (!request || assistBusy) return;
  if (!assistAsk) return say("The Claude box works in the desktop app, through the Claude Code sign-in on this Mac.", "bad");
  if (!asmAssist() && state.mode.kind !== "idle") return say("Finish the profile or the current tool first.", "bad");
  assistStep = (t) => say(t, "busy");
  // The request moves from the input to the conversation at once; one that fails or is stopped comes back to the
  // input, to be edited and sent again.
  input.value = "";
  let done = false;
  const finish = (): void => {
    assistStep = null;
    assistWorking(false);
    if (!done && !input.value.trim()) input.value = request;
    input.focus();
  };
  if (asmAssist()) {
    assistWorking(true);
    showTalk(request);
    try {
      done = await sendAsmAssist(request, say);
    } catch (err: any) {
      say(String(err?.message ?? err), "bad");
    } finally {
      finish();
    }
    return;
  }
  assistWorking(true);
  showTalk(request);
  const wasEmpty = features().length === 0;
  const talk = talkOf();
  try {
    const before = JSON.stringify(state.doc);
    const r = await runAssist(request, JSON.parse(before), { ask: assistAsk, build: (fs) => kernel.rebuild(fs), status: (t) => say(t, "busy"), earlier: earlierText(talk) });
    const changed = JSON.stringify(state.doc) !== before;
    const shown = changed ? "The part changed while Claude was working, so the answer was not applied. Send the request again." : r.note;
    // The short line: what the answer changed in the part, or for an answer that changes nothing, the first sentence.
    const brief = changed || !r.ok || !r.doc ? "Not done" : partBrief(JSON.parse(before), r.doc) || firstSentence(r.note) || "No change to the part";
    remember(talk, { request, answer: !changed && r.ok ? `You answered: ${r.note}` : `That request was not done: ${shown}`, brief, shown, ok: !changed && r.ok });
    done = !changed && r.ok;
    if (changed) {
      showTalk();
    } else if (r.ok && r.doc) {
      const doc = r.doc;
      edit(() => {
        state.doc.features = doc.features;
        if (doc.params) state.doc.params = doc.params;
        state.doc.material = doc.material;
        state.doc.finish = doc.finish;
        if (doc.name !== state.doc.name) {
          state.doc.name = doc.name;
          $<HTMLInputElement>("docname").value = doc.name;
        }
      });
      state.sel = [];
      state.selFeature = null;
      if (doc.units && doc.units !== state.doc.units) setUnits(doc.units);
      renderAll();
      showTalk();
      if (wasEmpty) setTimeout(() => viewer.fit(), 400);
    } else {
      showTalk();
      void rebuild(); // the kernel holds the last trial; build the real part again
    }
  } catch (err: any) {
    say(String(err?.message ?? err), "bad");
    void rebuild();
  } finally {
    finish();
  }
}

// ---------- measure tool ----------

const measure = new MeasureTool({
  viewer,
  host: $("viewport"),
  kernel,
  edges: () => state.result?.edges ?? [],
  onChange: () => {
    document.getElementById("measurebtn")?.classList.toggle("on", measure.active);
    renderStatus();
  },
});

function toggleMeasure(on = !measure.active): void {
  if (on && (state.mode.kind !== "idle" || !state.result?.mesh)) return;
  if (on) measure.start();
  else measure.stop();
  viewer.setSelection(state.sel);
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
  $("shadowbtn").hidden = !on;
}

/** The shadow on the ground in the Render view, on or off. The choice is kept for the next session. */
function toggleShadow(on = !viewer.groundShadowOn): void {
  viewer.setGroundShadow(on);
  localStorage.setItem("mill-shadow", on ? "1" : "0");
  $("shadowbtn").classList.toggle("on", on);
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
  const axes = (["x", "y", "z"] as const).map((a) =>
    h("button", { class: a === sec.axis ? "on" : "", title: `Cut normal to ${a.toUpperCase()}`, onclick: () => setSection({ axis: a }) }, a.toUpperCase()),
  );
  panel.replaceChildren(
    h("div", { class: "seg" }, ...axes),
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
const partChanged = (): boolean => JSON.stringify(state.doc) !== state.savedJson;
/** A part opened from a file that is not a part file (STEP, SolidWorks) becomes the measure of later changes once the holes are found and the part is laid on the ground. */
function importSettled(): void {
  state.savedJson = JSON.stringify(state.doc);
  updateTitle();
}

/** Hand the part in view to the assembly the part belongs to (a linked tab that is being left or closed). */
function sendLinked(t: Tab): void {
  if (!t.link) return;
  const owner = tabs.find((q) => q.id === t.link!.tab);
  if (!owner?.asm?.asm.parts.some((p) => p.id === t.link!.part)) return void delete t.link; // the assembly is closed, or the part is gone from the assembly
  (owner.pending ??= new Map()).set(t.link.part, JSON.parse(JSON.stringify(state.doc)) as PartDocument);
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
    setDocument(doc, { session: { undo: [], redo: [], savedJson: JSON.stringify(doc), view: null } });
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
    menu.append(entry("Make Sub-assembly", () => asm.makeSubassembly()), ...faintEntries(entry));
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
    asm.shownAlone(instId) ? entry("Show All", () => asm.showAll()) : entry("Isolate", () => { asm.select(instId); asm.isolateSelected(); }),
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
  if (!together) {
    menu.append(
      entry("Dissolve", () => asm.dissolveSubassembly(groupId)),
      h("hr"),
      entry(hidden ? "Show" : "Hide", () => asm.setGroupHidden(groupId, !hidden)),
      h("hr"),
      entry("Drawing…", () => void asm.openDrawing(groupId)),
      h("hr"),
      entry("Delete", () => asm.deleteGroup(groupId)),
    );
  }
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
    t.part = { doc: state.doc, undo: state.undo, redo: state.redo, filePath: state.filePath, savedJson: state.savedJson, view: viewer.getView() };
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
    const p = t.part ?? { doc: { ...emptyDocument(), units: getLengthUnit() }, undo: [], redo: [], filePath: null, savedJson: "", view: null };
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
        p.savedJson = JSON.stringify(p.doc);
        toast(`${theirs.name} was changed in the assembly. This tab shows the part as the assembly has the part now`, 4200);
      }
    }
    setDocument(p.doc, { filePath: p.filePath, session: { undo: p.undo, redo: p.redo, savedJson: p.savedJson, view: p.view } });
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

/** Close a tab, after a question if the tab holds changes that are not saved. The last tab leaves an empty part. */
function closeTab(id: string = activeTab): Promise<void> {
  switching = switching.then(async () => {
    const k = tabs.findIndex((q) => q.id === id);
    if (k < 0) return;
    const inView = id === activeTab;
    if (inView) await settleInView();
    const edited = inView ? (asm.open ? asm.edited && asm.asm!.instances.length > 0 : partEdited()) : tabs[k].edited;
    const name = inView ? (asm.open ? asm.asm!.name || "Assembly" : state.doc.name || "Untitled") : tabs[k].name;
    if (edited && !confirm(`Close ${name}? The changes are kept only if the file was saved.`)) return;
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
    if (!inView) return renderTabs();
    asm.close();
    if (!tabs.length) tabs.push({ id: newId("tab"), kind: "part", name: "Untitled", edited: false });
    await showTab(tabs[Math.min(k, tabs.length - 1)]);
  });
  return switching;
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

function setDocument(doc: PartDocument, opts: { fit?: boolean; filePath?: string | null; inAssembly?: boolean; view?: PartSession["view"]; session?: { undo: string[]; redo: string[]; savedJson: string; view: PartSession["view"] | null } } = {}): void {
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
  const opened = (): void => void (state.savedJson = opts.session ? opts.session.savedJson : JSON.stringify(state.doc));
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
  renderAll();
  const view = opts.view ?? opts.session?.view;
  docBuilt = rebuild().then(() => {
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
  const first = asm.open || untouchedStart() ? emptyDocument() : (JSON.parse(JSON.stringify(state.doc)) as PartDocument);
  // As a new part does, the new assembly counts as unchanged until the first edit.
  return inNewTab(() => asm.start(assemblyFromPart(first), { saved: true })).then(() => toast(first.features.length ? `New assembly with ${first.name}. Add Part brings in more parts` : "New assembly. Add Part brings in a part file", 4200));
}

/** A new, empty part in its own tab. */
function newDocument(): void {
  const units = getLengthUnit(); // a new part keeps the unit in use
  void inNewTab(() => setDocument({ ...emptyDocument(), units }));
}

async function saveDocument(forceDialog = false): Promise<void> {
  if (asm.open) return asm.save(forceDialog);
  // A part of an assembly is kept by the assembly. Save As still writes the part to a file of its own.
  const link = linkInView();
  if (link && !forceDialog) return toast(`This part belongs to ${tabs.find((q) => q.id === link.tab)?.name ?? "an assembly"} and is saved with that assembly. Save As writes a separate part file`, 5200);
  syncTwoD();
  const text = twodInView() ? serializeTwoD(state.doc) : JSON.stringify(state.doc, null, 2);
  if (native) {
    const path = await native.save({
      defaultName: `${safeName()}.mill`,
      data: text,
      filters: [{ name: twodInView() ? `Mill ${TWOD_NAME}` : "Mill part", extensions: ["mill"] }],
      filePath: forceDialog ? undefined : (state.filePath ?? undefined),
    });
    if (!path) return;
    state.filePath = path;
    state.savedJson = JSON.stringify(state.doc);
    updateTitle();
    toast(`Saved ${path.split(/[\\/]/).pop()}`);
    return;
  }
  download(`${safeName()}.mill`, text, "application/json");
  state.savedJson = JSON.stringify(state.doc);
  toast(`Saved ${safeName()}.mill`);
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

// ---------- SolidWorks parts ----------
// A .SLDPRT holds the exact solid that SolidWorks made, as a Parasolid transmit: src/sldprt turns that solid into
// STEP text, which comes in as any STEP file does. The work runs in a worker of its own.

const isSldprt = (name: string) => /\.sldprt$/i.test(name);
/** The worker that converts SolidWorks parts, and how to fail each request it has in hand. */
let sldWorker: { w: Worker; waiting: Map<number, (err: Error) => void> } | null = null;
let sldSeq = 0;
/** A conversion that runs longer than this is stopped. */
const SLD_LIMIT = 5 * 60000;

/** End the worker: each request in hand fails with `err`, and the next request starts a new worker. */
function stopSldWorker(one: NonNullable<typeof sldWorker>, err: Error): void {
  one.w.terminate();
  if (sldWorker === one) sldWorker = null;
  for (const fail of [...one.waiting.values()]) fail(err);
  one.waiting.clear();
}

/** The STEP text of a SolidWorks part, and the converter's warnings. */
function sldprtStep(name: string, bytes: Uint8Array): Promise<{ step: string; warnings: string[]; surfaces?: number }> {
  if (!sldWorker) {
    const one = { w: new Worker(new URL("./sldprt/worker.ts", import.meta.url), { type: "module" }), waiting: new Map<number, (err: Error) => void>() };
    // A worker that stops (out of memory, for one) would leave the request waiting with no word.
    one.w.addEventListener("error", (ev) => {
      ev.preventDefault();
      stopSldWorker(one, new Error(ev.message || "the converter stopped"));
    });
    sldWorker = one;
  }
  const one = sldWorker;
  const id = ++sldSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stopSldWorker(one, new Error(`the conversion took longer than ${SLD_LIMIT / 60000} minutes and was stopped`)), SLD_LIMIT);
    const done = () => {
      clearTimeout(timer);
      one.w.removeEventListener("message", on);
      one.waiting.delete(id);
    };
    const on = (ev: MessageEvent) => {
      if (ev.data?.id !== id) return;
      done();
      if (ev.data.ok) resolve(ev.data);
      else reject(Object.assign(new Error(ev.data.message), { code: ev.data.code }));
    };
    one.waiting.set(id, (err) => {
      done();
      reject(err);
    });
    one.w.addEventListener("message", on);
    one.w.postMessage({ id, name, bytes });
  });
}

/** What follows "Imported <name>" for a converted SolidWorks part: the approximations made, if any. */
function sldprtNote(warnings: string[]): string {
  const has = (...keys: string[]) => warnings.some((w) => keys.some((k) => w.startsWith(`${k}:`)));
  let note = "";
  if (has("rolling_ball_blend", "intersection_curve", "sp_curve", "blend_trimmed", "cliff_edge_blend", "tolerant_edge")) note += ". Blends and some curved edges are close approximations of the SolidWorks surfaces";
  if (has("non_solid_bodies")) note += ". Surface bodies were left out";
  return note;
}

/** The reason a SolidWorks part could not be read, for a message. */
function sldprtError(name: string, err: any): string {
  switch (err?.code) {
    case "no_parasolid_geometry":
      return `${name} holds no solid that Mill can read. Mill reads SolidWorks parts (.SLDPRT) and assemblies (.SLDASM); drawings are not read`;
    case "empty_step":
      return `${name} holds no solid body`;
    case "unsupported_surface":
    case "unsupported_curve":
    case "unsupported_topology":
      return `${name} uses geometry that Mill cannot convert yet (${err.message}). Export a STEP file from SolidWorks instead`;
    default:
      return `Mill could not read ${name}: ${err?.message ?? err}`;
  }
}

/**
 * Open a SolidWorks part: as Mill features when the features of the file rebuild the solid stored in the file, and
 * otherwise as an imported solid, the way a STEP file opens, with the feature that stopped the rebuild named.
 */
/** File > Identify Holes on Import, on a part just opened: the holes belong to the opened document, not to an undo step. */
async function importHoles(): Promise<HolesMade> {
  await docBuilt;
  const base = state.undo.length;
  const made = await identifyHoles(true, true);
  state.undo.splice(base);
  renderHistoryButtons();
  return made;
}

/** The end of the note on opening a file: the cuts and holes of the solid that became Hole features, and the holes left. */
function holesNote(h: HolesMade): string {
  const n = h.cuts.length;
  let t = n === 1 ? ". 1 cut is now a hole" : n ? `. ${n} cuts are now holes` : "";
  if (h.solid) t += h.solid === 1 ? ". 1 hole of the solid is now a Hole feature" : `. ${h.solid} holes of the solid are now Hole features`;
  if (h.left) {
    const which = h.solid ? (h.left === 1 ? "the other round hole" : `the other ${h.left} round holes`) : h.left === 1 ? "the round hole of the solid" : `the ${h.left} round holes of the solid`;
    t += `. Tools > Identify Holes makes Hole features of ${which}`;
  }
  return t;
}

/** The notes of the SolidWorks feature reader (how each extrude, cut and revolve was settled) go to the log of the desktop app. */
function logImportNotes(name: string, f: { notes: string[] }): void {
  for (const n of f.notes) native?.log?.("note", `${name}: ${n}`);
}

async function openSldprt(name: string, bytes: Uint8Array): Promise<void> {
  toast(`Reading ${name}…`, 600000);
  let why = "";
  try {
    const f = await kernel.sldprtFeatures(bytes);
    logImportNotes(name, f);
    if (f.ok) {
      const base = name.replace(/\.[^.]+$/, "");
      let holes: HolesMade = { cuts: [], solid: 0, left: 0 };
      void inNewTab(async () => {
        setDocument({ ...emptyDocument(base), features: f.features });
        if (identifyHolesOnImport()) holes = await importHoles();
        await layOnGround();
        importSettled();
      }).then(() => toast(`Opened ${name} as editable features${holesNote(holes)}`, 5000));
      return;
    }
    if (f.failed) why = f.failed.name ? `. The features stop at ${f.failed.name}: ${f.failed.reason}` : `. ${f.failed.reason}`;
  } catch (err: any) {
    why = `. The features could not be read: ${err?.message ?? err}`;
  }
  try {
    const r = await sldprtStep(name, bytes);
    // A part of surfaces only (no solid) opens as those surfaces.
    openText(name, r.step, null, `${r.surfaces ? " as surfaces" : " as a solid"}${why}${sldprtNote(r.warnings)}`);
  } catch (err) {
    toast(sldprtError(name, err), 8000);
  }
}

/** A SolidWorks part added to the assembly in view, or put in place of the parts `replace`. */
async function sldprtToAssembly(file: File, replace: string[] | null): Promise<void> {
  toast(`Reading ${file.name}…`, 30000);
  try {
    const r = await sldprtStep(file.name, new Uint8Array(await file.arrayBuffer()));
    if (replace) await asm.replaceFile(replace, file.name, r.step);
    else await asm.addFile(file.name, r.step);
  } catch (err) {
    toast(sldprtError(file.name, err), 8000);
  }
}

/**
 * A SolidWorks part as a part document: Mill features where the features of the file rebuild the solid stored in the
 * file, else the stored solid. `why` says why the features were not used.
 */
async function sldprtDocument(name: string, bytes: Uint8Array): Promise<{ doc: PartDocument; features: boolean; why: string }> {
  const base = name.replace(/\.[^.]+$/, "");
  let why = "";
  try {
    const f = await kernel.sldprtFeatures(bytes);
    logImportNotes(name, f);
    if (f.ok) return { doc: { ...emptyDocument(base), features: f.features }, features: true, why };
    if (f.failed) why = f.failed.name ? `the features stop at ${f.failed.name}: ${f.failed.reason}` : f.failed.reason;
  } catch (err: any) {
    why = `the features could not be read: ${err?.message ?? err}`;
  }
  const r = await sldprtStep(name, bytes);
  return { doc: stepPart(base, r.step), features: false, why };
}

/** A list of names for a message: the first few, then how many more. */
function someNames(names: string[], most = 4): string {
  const shown = names.slice(0, most).join(", ");
  return names.length > most ? `${shown} and ${names.length - most} more` : shown;
}

/**
 * Open a SolidWorks assembly. Each part file it names is read once (as Mill features where they rebuild the part,
 * else as the stored solid) and placed wherever SolidWorks placed it. Sub-assemblies become sub-assemblies, a
 * suppressed component is left out and a hidden one comes in hidden. The desktop app looks for the part files in
 * the folder of the assembly and the folders inside it; in a browser the part files are chosen with the assembly.
 */
async function openSldasm(name: string, bytes: Uint8Array, from: { path?: string | null; files?: File[] }): Promise<void> {
  const base = name.replace(/\.[^.]+$/, "");
  let list;
  try {
    list = placements(readAssembly(bytes));
  } catch (err: any) {
    return void toast(`Mill could not read ${name}: ${err?.message ?? err}`, 8000);
  }
  if (!list.length) return void toast(`${name} places no parts`, 6000);
  const files = partFiles(list);
  // Where each part file is: by path beside the assembly (desktop app), or among the files chosen with it.
  const read = new Map<string, () => Promise<Uint8Array | null>>();
  if (from.path && native?.findParts && native.readPart) {
    toast(`Looking for the parts of ${name}…`, 600000);
    const paths = await native.findParts(from.path, files);
    files.forEach((f, k) => {
      const p = paths[k];
      if (p) read.set(fileKey(f), async () => {
        const b = await native!.readPart!(p);
        return b ? new Uint8Array(b) : null;
      });
    });
  } else for (const file of from.files ?? []) read.set(fileKey(file.name), async () => new Uint8Array(await file.arrayBuffer()));
  const docs = new Map<string, PartDocument>();
  const missing: string[] = [];
  const unread: string[] = [];
  const empty: string[] = [];
  let features = 0;
  let holes = 0;
  for (const [k, f] of files.entries()) {
    const get = read.get(fileKey(f));
    const got = get ? await get() : null;
    if (!got) {
      missing.push(f);
      continue;
    }
    toast(`Reading ${name}: part ${k + 1} of ${files.length}, ${f}…`, 600000);
    try {
      const r = await sldprtDocument(f, got);
      if (r.features && identifyHolesOnImport()) holes += await partHoles(r.doc);
      docs.set(fileKey(f), r.doc);
      if (r.features) features++;
    } catch (err: any) {
      // A part of sketches or reference geometry alone holds no body.
      if (err?.code === "empty_step" || err?.code === "no_parasolid_geometry") empty.push(f);
      else unread.push(f);
      native?.log?.("note", sldprtError(f, err));
    }
  }
  if (!docs.size) {
    const how = from.path ? "beside the assembly" : "among the files chosen with it. Choose the assembly and its part files together";
    return void toast(`None of the ${files.length} part files of ${name} were found ${how}`, 10000);
  }
  // The assembly: one part per file, placed once per component; a sub-assembly becomes a group the first time one of
  // its parts is placed.
  const doc = emptyAssembly(base);
  const placer = bulkPlacer(doc);
  const partIds = new Map<string, string>();
  const groupIds = new Map<SwComponent, string>();
  const configs = new Map<string, Set<string>>();
  let placed = 0;
  for (const p of list) {
    const key = fileKey(p.component.file);
    const part = docs.get(key);
    if (!part) continue;
    let id = partIds.get(key);
    if (!id) partIds.set(key, (id = placer.part(part, p.component.file).id));
    const inst = placer.place(id);
    inst.pos = p.pos;
    inst.quat = p.quat;
    if (p.hidden) inst.hidden = true;
    let parent: string | undefined;
    for (const c of p.within) {
      let g = groupIds.get(c);
      if (!g) {
        groupIds.set(c, (g = newId("gr")));
        (doc.groups ??= []).push({ id: g, name: c.name.replace(/<1>$/, ""), ...(parent ? { parent } : {}) });
      }
      parent = g;
    }
    if (parent) inst.group = parent;
    if (!configs.has(key)) configs.set(key, new Set());
    configs.get(key)!.add(p.component.configuration);
    placed++;
  }
  const virtual = list.filter((p) => p.component.virtual).map((p) => p.component.name);
  const sizes = files.filter((f) => (configs.get(fileKey(f))?.size ?? 0) > 1);
  let note = `${placed} placed part${placed === 1 ? "" : "s"} from ${docs.size} part file${docs.size === 1 ? "" : "s"}, ${features} as editable features`;
  if (holes) note += `. ${holes === 1 ? "1 cut is now a hole" : `${holes} cuts are now holes`}`;
  if (missing.length) note += `. Not found ${from.path ? "beside the assembly" : "among the chosen files"}: ${someNames(missing)}`;
  if (empty.length) note += `. No solid in: ${someNames(empty)}`;
  if (unread.length) note += `. Could not be read: ${someNames(unread)}`;
  if (virtual.length) note += `. Parts stored inside the assembly are not read yet: ${someNames(virtual)}`;
  if (sizes.length) note += `. Used in more than one configuration, shown as saved: ${someNames(sizes)}`;
  await inNewTab(() => asm.start(doc));
  toast(`Opened ${name}: ${note}`, missing.length || unread.length || empty.length || virtual.length || sizes.length ? 12000 : 5000);
}

async function openFile(file: File, others: File[] = []): Promise<void> {
  if (/\.sldasm$/i.test(file.name)) return openSldasm(file.name, new Uint8Array(await file.arrayBuffer()), { path: native?.pathOf?.(file) || null, files: others });
  if (isSldprt(file.name)) return openSldprt(file.name, new Uint8Array(await file.arrayBuffer()));
  // The desktop app opens an assembly file by path: a copy for sharing holds geometry that the main process unpacks.
  const at = /\.millasm$/i.test(file.name) && native?.openPath ? native.pathOf?.(file) : "";
  if (at) return native!.openPath!(at);
  const path = largeStepPath(file);
  if (path) return openStepPath(file.name, path, file.size);
  openText(file.name, await file.text());
}

/**
 * A STEP file at least this large is read from disk by the kernel of the desktop app, and the geometry of the
 * parts goes to the geometry cache: the document then holds no geometry. Smaller files keep the geometry in the
 * document, which stays one file. (Tests set a lower size through localStorage.)
 */
function largeStepBytes(): number {
  const mb = Number(localStorage.getItem("mill-large-step-mb"));
  return (Number.isFinite(mb) && mb > 0 ? mb : 50) * 1e6;
}

/** The path of a file the user chose, if the file is a large STEP file that the native kernel can read from disk. */
function largeStepPath(file: File): string | null {
  if (!native || !kernel.native || !/\.(step|stp)$/i.test(file.name) || file.size < largeStepBytes()) return null;
  return native.pathOf?.(file) || null;
}

/** Opens a STEP file that the kernel reads from disk, as an assembly in a tab of its own. */
function openStepPath(name: string, path: string, bytes: number): void {
  if (!kernel.native) return void toast(`${name} is too large for the built-in kernel. The desktop app with the native kernel reads files of any size`, 6000);
  const base = name.replace(/\.[^.]+$/, "");
  void inNewTab(() => asm.start(emptyAssembly(base))).then(() => asm.addStepFile(name, path, bytes));
}

function closeMenu(): void {
  $("menu").hidden = true;
  $("menu").dataset.owner = "";
}

type ExportKind = "print" | "png" | "png-noshadow" | "movie" | "bom" | "step" | "stl" | "3mf" | "obj" | "glb" | "ply" | "dxf-face" | "dxf-sketch" | "dxf-top" | "dxf-front" | "dxf-right" | "drawing" | "drawing-dxf" | "drawing-pdf" | "flat" | "twod-dxf" | "twod-svg" | "twod-pdf" | "twod-sheet-dxf";

function exportAvailable(kind: ExportKind): boolean {
  if (kind.startsWith("twod-")) return twodInView() && shapesOf(state.doc).profiles.length > 0;
  if (twodInView()) return false;
  const hasBody = !!state.result?.mesh && state.mode.kind === "idle";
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
 * the ground. The width is kept for the next picture; the shadow starts as the Shadow button of the view.
 */
function openPictureMenu(shadow = viewer.groundShadowOn): void {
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
      h("div", { class: "picture-title" }, "Picture PNG"),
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
  if (asm.active) await asm.addFile(got.name, text, got.path);
  else openText(got.name, text, got.path);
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
    if (!blob) return void toast(viewer.blind ? "A picture needs 3D graphics, which this computer could not start" : "There is nothing in view to make a picture of");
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

// ---------- movies ----------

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
    h("div", { class: "seg movie-seg", "data-key": key }, ...choices.map(([v, label]) => h("button", { class: value() === v ? "on" : "", "data-v": v, onclick: () => (choose(v), draw()) }, label)));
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

/**
 * Make the movie and save the file. While the frames are drawn a box covers the window (the view must not move)
 * with the progress and a Stop button.
 */
async function exportMovie(set: MovieSettings): Promise<void> {
  if (viewer.blind) return void toast("A movie needs 3D graphics, which this computer could not start");
  let stop = false;
  const bar = h("i", {});
  const note = h("span", { "data-key": "movie-progress" }, `Frame 0 of ${Math.max(2, Math.round(set.seconds * MOVIE_FPS))}`);
  const block = h("div", { id: "movieblock" }, h("div", { class: "movie-box glass" }, note, h("div", { class: "movie-bar" }, bar), h("button", { class: "btn", "data-key": "movie-stop", onclick: () => (stop = true) }, "Stop")));
  document.body.append(block);
  try {
    // The tests make small movies: mill-movie-width in localStorage.
    const testWidth = Number(localStorage.getItem("mill-movie-width")) || undefined;
    const file = await makeMovie(viewer, set, {
      progress: (done, total) => {
        note.textContent = `Frame ${done} of ${total}`;
        bar.style.width = `${(100 * done) / total}%`;
      },
      stopped: () => stop,
      ...(set.kind === "explode" && asm.active && { explode: { set: (v: number) => asm.setExplode(v), was: asm.explode } }),
    }, testWidth);
    block.remove();
    if (!file) return void toast("The movie was stopped", 2400);
    const base = asm.open ? (asm.asm!.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly" : safeName();
    const name = `${base}-${set.kind === "orbit" ? "orbit" : set.kind === "explode" ? "orbit-explode" : `section-${set.axis}`}.${file.ext}`;
    const path = await savePath(name, file.data, file.mime, file.ext.toUpperCase(), file.ext);
    if (path === null) return;
    const saved = path ? path.split(/[\\/]/).pop()! : name;
    toast(`${saved} saved at ${path ? shortFolder(path.slice(0, path.length - saved.length - 1)) : "Downloads"}`, 4200);
  } catch (err: any) {
    block.remove();
    toast(String(err?.message ?? err), 5000);
  }
}

/** The 3D Print panel, while open. */
let printPanel: PrintPanel | null = null;

/** Open or close the 3D Print panel: the checks before printing and the export of the part as laid on the bed. */
function togglePrint(on = !printPanel): void {
  if (!on) return void printPanel?.close();
  if (printPanel) return;
  if (asm.active) return void toast("The 3D Print panel works on one part. Open a part of the assembly in a tab of its own, then choose Export > For 3D Printing", 5200);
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
    printMesh: (list, clearance) => kernel.printMesh(list, clearance),
    write: saveAs,
    baseName: safeName,
    toast,
    closed: () => {
      printPanel = null;
    },
  });
}

async function exportFile(kind: ExportKind): Promise<void> {
  if (kind.startsWith("twod-")) return exportTwoD(kind);
  if (kind === "png") return openPictureMenu();
  if (kind === "movie") return openMovieMenu();
  if (kind === "png-noshadow") return openPictureMenu(false);
  if (kind === "print" && asm.active) return asm.exportPrint();
  if (kind === "print") return togglePrint(true);
  if (asm.active) {
    if (kind === "step") return asm.exportSTEP();
    if (kind === "glb" || kind === "stl" || kind === "3mf" || kind === "obj") return asm.exportMesh(kind);
    if (kind === "bom") return asm.exportBom();
    if (kind === "drawing") return asm.openDrawing();
    if (kind === "drawing-pdf") return asm.exportDrawing("pdf");
    if (kind === "drawing-dxf") return asm.exportDrawing("dxf");
    return void toast("A whole assembly exports as STEP, STL, 3MF, OBJ, GLB or a drawing. For other formats, open a part of the assembly and export the part", 4200);
  }
  if (kind === "bom") return void toast("A parts list belongs to an assembly. Start one with File > New Assembly", 4200);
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


// ---------- 2D design: layers panel, exports, Make Part ----------

/** The layers panel: in the place of the feature list while a 2D design is in view. */
function renderLayers(): void {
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
        button("lock", l.locked ? "Unlock the layer" : "Lock the layer: its shapes cannot be picked", ICONS[l.locked ? "lock" : "unlock"], () => edit((x) => (x.locked = !x.locked))),
        button("del", "Delete the layer. Its shapes move to the layer before it", ICONS.trash, () => {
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
function layerField(i: number, p: Profile): HTMLElement {
  const sel = h("select", { "data-key": "layer", title: "The layer of the shape" }) as HTMLSelectElement;
  for (const l of twodLayers()) sel.append(h("option", { value: l.id, selected: l.id === p.layer }, l.name));
  sel.addEventListener("change", () => twodEdit(() => moveToLayer(sketcher.profiles, [i], sel.value)));
  return h("div", { class: "field" }, h("label", {}, "Layer"), sel);
}

/** The callout of a round shape on the sheet: none, a diameter or a radius. */
function calloutField(i: number, p: Profile): HTMLElement {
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
function openHatchMenu(): void {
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

async function exportTwoD(kind: ExportKind): Promise<void> {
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
function openMakePartMenu(): void {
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
function makePart(thickness: number): void {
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

// ---------- drawing dialog ----------

/** What the title block shows of the part: the material may be another from the library, or none, for the drawing. */
function drawingMeta(s: Partial<DrawingSettings> | undefined = state.doc.drawing) {
  const pick = s?.material;
  const lib = pick && pick !== "none" ? ALL_MATERIALS.find((m) => m.name === pick) : undefined;
  const material = pick === "none" ? undefined : lib ? { name: lib.name, density: lib.density } : state.doc.material;
  return { name: state.doc.name || "Untitled", material, holes: holeNotes(features()), chamfers: chamferNotes(features()) };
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
  openFlatDialog({ pattern: () => kernel.flatPattern(), dxf: () => kernel.flatDXF(), drawing: () => kernel.flatDrawing(safeName(), state.doc.material?.name), write: saveAs, baseName: safeName, toast: (m) => toast(m) });
}

function openExportMenu(): void {
  const menu = $("menu");
  if (!menu.hidden) {
    closeMenu();
    return;
  }
  menu.innerHTML = "";
  if (asm.active) {
    // An assembly exports as a whole: solids, a drawing of the parts as placed, or the parts list.
    const entry = (label: string, note: string, run: () => void) => h("button", { title: note, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
    menu.append(
      entry("For 3D Printing", "Printed parts laid out on a plate", () => void asm.exportPrint()),
      entry("Picture PNG", "The view, on a clear or colored background", () => openPictureMenu()),
      entry("Movie", "An orbit, or a section sweeping across", () => openMovieMenu()),
      h("hr"),
      entry("STEP", "Each part as a named solid", () => void asm.exportSTEP()),
      entry("STL", "Mesh of the parts in their places, for 3D printing", () => void asm.exportMesh("stl")),
      entry("3MF", "Each part once, placed as in the assembly, in millimeters", () => void asm.exportMesh("3mf")),
      entry("OBJ", "One object for each placed part, for graphics programs", () => void asm.exportMesh("obj")),
      entry("GLB", "Colored mesh, for the web and slides", () => void asm.exportMesh("glb")),
      h("hr"),
      entry("Drawing", "Views, parts list and balloons, as PDF or DXF", () => void asm.openDrawing()),
      h("hr"),
      entry("Parts list CSV", "Count, material and mass of each part", () => void asm.exportBom()),
    );
    placeExportMenu();
    return;
  }
  if (twodInView()) {
    const entry = (label: string, note: string, kind: ExportKind) =>
      h("button", { title: note, disabled: !exportAvailable(kind), onclick: () => { closeMenu(); void exportFile(kind); } }, h("span", {}, label));
    menu.append(
      entry("DXF", "Each layer as a DXF layer, in millimeters", "twod-dxf"),
      entry("SVG", "Each layer as a group of its color, in millimeters", "twod-svg"),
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
  menu.append(
    item("For 3D Printing", "Checks, bed face and a fine mesh", "print"),
    item("Picture PNG", "The view, on a clear or colored background", "png"),
    item("Movie", "An orbit, or a section sweeping across", "movie"),
    h("hr"),
    item("STEP", "Solid, for CAD and machine shops", "step"),
    item("STL", "Mesh, for 3D printing", "stl"),
    item("3MF", "Mesh with units, for 3D printing", "3mf"),
    item("OBJ", "Mesh, for graphics programs", "obj"),
    item("GLB", "glTF mesh, for the web and viewers", "glb"),
    item("PLY", "Mesh with normals", "ply"),
    h("hr"),
    item("DXF of selected face", face ? "Outline with holes" : "Select a flat face first", "dxf-face"),
    item("DXF of selected profile", sf?.type === "sketch" ? sf.name : "Select a profile first", "dxf-sketch"),
    h("hr"),
    item("DXF top view", "With hidden lines", "dxf-top"),
    item("DXF front view", "With hidden lines", "dxf-front"),
    item("DXF right view", "With hidden lines", "dxf-right"),
    h("hr"),
    item("Drawing", "Views and dimensions, as PDF or DXF", "drawing"),
    item("Flat pattern", "Sheet metal laid flat, as DXF", "flat"),
  );
  placeExportMenu();
}

// The exports of a part and of an assembly, as the Export menu of the desktop app lists them (electron/main.cjs).
const PART_EXPORTS: ExportKind[] = ["print", "png", "movie", "step", "stl", "3mf", "obj", "glb", "ply", "dxf-face", "dxf-sketch", "dxf-top", "dxf-front", "dxf-right", "drawing", "flat"];
const ASSEMBLY_EXPORTS: ExportKind[] = ["print", "png", "movie", "step", "stl", "3mf", "obj", "glb", "drawing", "bom"];
const TWOD_EXPORTS: ExportKind[] = ["twod-dxf", "twod-svg", "twod-pdf", "twod-sheet-dxf"];
let sentExportState = "";
/**
 * Tells the Export menu of the desktop app which list applies and which exports can be made now. The check runs a few
 * times a second and sends only a change: a selection, a finished build or a switch between part and assembly can
 * each change the list, from many places in the code.
 */
function syncExportMenu(): void {
  const st = asm.active
    ? { assembly: true, on: ASSEMBLY_EXPORTS, check: asm.asm!.instances.length > 1, com: asm.showCom, match: asm.asm!.instances.length > 1 && !!asm.selected, part: false }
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

/** Commands sent by the menus of the desktop app. */
function runCommand(command: string, arg: any): void {
  const typing = ["INPUT", "TEXTAREA"].includes((document.activeElement as HTMLElement | null)?.tagName ?? "");
  switch (command) {
    case "new":
      newDocument();
      break;
    case "close-tab":
      void closeTab();
      break;
    case "next-tab":
    case "previous-tab": {
      const k = tabs.findIndex((t) => t.id === activeTab);
      if (tabs.length > 1) void switchTab(tabs[(k + (command === "next-tab" ? 1 : tabs.length - 1)) % tabs.length].id);
      break;
    }
    case "new-assembly":
      void newAssembly();
      break;
    case "new-twod":
      newTwoD();
      break;
    case "twod-make-part":
      if (twodInView()) openMakePartMenu();
      else toast(`Make Part works on a ${TWOD_NAME}. Start one with File > New ${TWOD_NAME}`, 4200);
      break;
    case "parts-list-materials":
      // A parts list gives materials to the parts of an assembly.
      if (asm.active) asm.pickPartsList();
      else toast("Open an assembly first: the parts list gives materials to the parts of the assembly", 4200);
      break;
    case "open-document":
      // A SolidWorks part comes as its bytes; a large STEP file comes by path alone: the kernel reads the file from disk.
      if (arg.twod) openDxfAsTwoD(arg.name, arg.text);
      else if (arg.bytes && /\.sldasm$/i.test(arg.name)) void openSldasm(arg.name, new Uint8Array(arg.bytes), { path: arg.path });
      else if (arg.bytes) void openSldprt(arg.name, new Uint8Array(arg.bytes));
      else if (arg.text === null && arg.path) openStepPath(arg.name, arg.path, arg.size ?? 0);
      else openText(arg.name, arg.text, arg.path);
      break;
    case "save":
      void saveDocument();
      break;
    case "save-as":
      void saveDocument(true);
      break;
    case "save-shared":
      if (asm.open) void asm.saveShared();
      else toast("A copy for sharing is made of an assembly. A part file holds the whole part already", 5000);
      break;
    case "export":
      void exportFile(arg);
      break;
    case "check":
      if (asm.active) void asm.checkOverlaps();
      break;
    case "clearance":
      if (asm.active) void asm.checkClearance();
      break;
    case "holes":
      if (asm.active) asm.checkHoleAlignment();
      break;
    case "match-holes":
      if (asm.active) void asm.matchHolesFor();
      break;
    case "draft":
      if (!asm.active) toolDraft();
      break;
    case "move":
      if (!asm.active) toolMove();
      break;
    case "combine":
      if (!asm.active) toolCombine();
      break;
    case "deletebodies":
      if (!asm.active) toolDeleteBodies();
      break;
    case "splitbody":
      if (!asm.active) toolSplitBody();
      break;
    case "com":
      if (asm.active) asm.toggleCom();
      break;
    case "help":
      toggleHelp(true);
      break;
    case "tutorial":
      startTour();
      break;
    case "parttour":
      startTour("part");
      break;
    case "undo":
      if (typing) document.execCommand("undo");
      else undo();
      break;
    case "redo":
      if (typing) document.execCommand("redo");
      else redo();
      break;
    case "last-session":
      void reopenLastSession();
      break;
    case "default-part":
      if (state.mode.kind === "sketch") finishSketch(false);
      if (asm.open ? !asm.edited || !asm.asm!.instances.length || confirm("Open the default part? The assembly has changes that are not saved.") : !features().length || confirm("Open the default part? The current part is kept only if the part was saved.")) void loadDefaultPart();
      break;
    case "units":
      setUnits(arg === "in" ? "in" : "mm");
      break;
    case "identify-holes-import":
      localStorage.setItem(IDENTIFY_HOLES_KEY, arg ? "1" : "0");
      break;
    case "identify-holes":
      if (!asm.active) void identifyHoles();
      break;
    case "view":
      if (arg === "params") toggleParams();
      else if (arg === "render") toggleQuickRender();
      else if (arg === "shadow") toggleShadow();
      else if (arg === "hardware") {
        // In an assembly: hide all hardware, or show all hardware again.
        if (!asm.active) toast("Hardware is shown and hidden in an assembly");
        else {
          const pieces = asm.membersOf(HARDWARE_SET);
          if (!pieces.length) toast("No part of this assembly is marked as hardware. Find Purchased, in the Parts List panel, looks for hardware");
          else asm.setGroupHidden(HARDWARE_SET, !pieces.every((i) => i.hidden));
        }
      }
      else if (arg === "fit") viewer.fit();
      else viewer.view(arg);
      break;
  }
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

function setupKeyboard(): void {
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
    // Ctrl+Tab and Ctrl+Shift+Tab go through the tabs.
    if (ev.ctrlKey && ev.key === "Tab") {
      ev.preventDefault();
      runCommand(ev.shiftKey ? "previous-tab" : "next-tab", undefined);
      return;
    }
    if (typing || mod) return;
    if (ev.key === "?") return void toggleHelp();
    if (ev.key === "Escape" && document.getElementById("help")) return void toggleHelp(false);
    if (asm.active) {
      if (ev.key === "Escape" && tour && asm.escapeFree) return void tour.close();
      if (key === "0") viewer.view("iso");
      else if (key === "1") viewer.view("front");
      else if (key === "2") viewer.view("top");
      else if (key === "3") viewer.view("right");
      else asm.key(ev);
      return;
    }
    const m = state.mode;
    if (ev.key === "Escape" && measure.active) {
      toggleMeasure(false);
      return;
    }
    if (ev.key === "Escape") {
      closeMenu();
      if (printPanel && m.kind === "idle") return void printPanel.close();
      if (m.kind === "sketch") {
        constrainOpen = false;
        if (!sketcher.cancel()) finishSketch(true, true);
        renderBanner();
      } else if (m.kind !== "idle") cancelMode();
      else if (shapesOpen) toggleShapes(false);
      else if (guide) {
        guide = null;
        renderInspector();
      }
      else if (dropFresh()) return;
      else if (state.sel.length) {
        state.sel = [];
        viewer.setSelection([]);
        renderStatus();
      } else if (state.selFeature || !tour) selectFeature(null);
      else tour.close();
      return;
    }
    if (m.kind === "sketch") {
      const tools: Record<string, SketchTool> = { v: "select", r: "rect", t: "crect", c: "circle", o: "slot", w: "text", l: "poly", s: "spline", k: "trim", u: "extend", b: "split", y: "project", d: "dim" };
      for (const c of CONSTRAINT_KEYS) tools[c.key.toLowerCase()] = c.tool;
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
    if (key === "m" && m.kind === "idle") toggleMeasure();
    else if (ev.key === " ") {
      ev.preventDefault();
      viewer.fit();
    } else if (key === "0") viewer.view("iso");
    else if (key === "1") viewer.view("front");
    else if (key === "2") viewer.view("top");
    else if (key === "3") viewer.view("right");
    else if (m.kind === "idle") {
      if (measure.active && "secf".includes(key)) toggleMeasure(false);
      if (key === "s") toolSketch();
      else if (key === "e") toolExtrude("add");
      else if (key === "c") toolExtrude("cut");
      else if (key === "f") toolEdgeFeature("fillet");
      else if (key === "h") toolHole();
      else if (key === "p") toolPushPull();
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

async function main(): Promise<void> {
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
  state.savedJson = JSON.stringify(state.doc);
  setLengthUnit(state.doc.units);
  native?.setUnits?.(state.doc.units);
  native?.setIdentifyHoles?.(identifyHolesOnImport());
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
  toast,
  tb,
  currentPart: () => state.doc,
  loadPart: (doc, view) => setDocument(doc, { inAssembly: true, view }),
  openPartTab: (partId) => void openPartTab(partId),
  partMenu: openPartMenu,
  groupMenu: openGroupMenu,
  listMenu: openListMenu,
  settlePart: () => {
    if (state.mode.kind === "sketch") finishSketch(true);
    else if (state.mode.kind !== "idle") cancelMode();
  },
  refresh: () => renderAll(),
  changed: () => autosave(),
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

// Hooks for automated tests and debugging from the console.
(window as any).mill = {
  asm,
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
  assist: { toggle: toggleAssist, setAsk: (fn: typeof assistAsk) => (assistAsk = fn) },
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
  tour: { start: startTour, jump: (i: number) => tour?.jump(i), index: () => tour?.index ?? null, tabs: () => ({ part: tourPart, assembly: tourAsm }), pace: (f: number) => (tourPace = f) },
  section: { toggle: toggleSection, set: setSection, get: () => section },
  quickRender: { toggle: toggleQuickRender, on: () => viewer.quickRender, shadow: toggleShadow },
  print: { toggle: togglePrint, open: () => !!printPanel },
  params: { toggle: toggleParams, shown: () => paramsShown },
  measure: {
    toggle: toggleMeasure,
    active: () => measure.active,
    pick: (ref: Parameters<MeasureTool["pick"]>[0]) => measure.pick(ref),
    pickAt: (x: number, y: number) => measure.clickAt(x, y),
    refAt: (x: number, y: number) => measure.refAt(x, y),
    clear: () => measure.clear(),
    result: () => measure.result(),
  },
  order: { move: moveRow, rollback: () => rollbackUpTo() ?? null, setRollback: setRollback },
  actions: { toolSketch, startSketch, finishSketch, toolExtrude, toolEdgeFeature, toolShell, toolDraft, toolMove, runCommand, toolHole, enterHolePlace, toolPattern, toolMirror, toolCombine, toolDeleteBodies, toolSplitBody, toolRevolve, editSketch, selectFeature, deleteFeature, undo, redo, enterPickRefs, exitPickRefs },
};

void main();
