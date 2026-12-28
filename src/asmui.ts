// The assembly workspace: several parts placed in one scene. Shows the parts list, the tools to add, copy, move,
// turn and delete placed parts, and the placement of the selected part. A double-click opens a part for editing
// with the ordinary part tools, and the rest of the assembly is shown faintly around the part.
import type { EscLayer } from "./escstack.ts";
import { panelHead, segControl } from "./panel.ts";
import {
  addInstance,
  bulkPlacer,
  copyPlacements,
  addPart,
  applyMat,
  axisQuat,
  matrixOf,
  mulQuat,
  normQuat,
  rotate,
  anglesFromQuat,
  assemblyBox,
  assemblyMiddle,
  placedBox,
  emptyAssembly,
  canMoveInto,
  dissolveGroup,
  groupInstances,
  groupTree,
  makeGroup,
  moveRows,
  rowsToMove,
  removeGroup,
  removeInstances,
  replacePart,
  freeSpot,
  instancesOf,
  linkedWrites,
  refreshLinked,
  partOf,
  PALETTES,
  UNNAMED_PALETTE,
  PART_COLORS,
  paletteOf,
  setPalette,
  paletteEveryPart,
  quatFromAngles,
  relativePlacement,
  repeatInstance,
  removeInstance,
  renamePart,
  setPlacementConfig,
} from "./assembly.ts";
import { inertiaTables, scaledTensor, shiftTensor, turnTensor } from "./massprops.ts";
import type { Tensor6 } from "./massprops.ts";
import type { AsmGroup, AsmInstance, AsmPattern, AsmRow, AsmPart, AsmStudySettings, AssemblyDocument, Box, ColorMode, LinkSeen, Quat, Repeat } from "./assembly.ts";
import type { BuildResult, FaceMeta, MeshData } from "./engine.ts";
import { rotate as rotateByQuat } from "./assembly.ts";

/** A point of a part, in the coordinates of the part, where the part is placed. */
const placePoint = (p: V3, pos: V3, quat: Quat): V3 => {
  const q = rotateByQuat(quat, p);
  return [q[0] + pos[0], q[1] + pos[1], q[2] + pos[2]];
};
import { addPattern, dissolveCopy, evalPatterns, featuresStamp, meshSymmetry, patternsOf, removePattern, syncOppositeParts, updatePattern } from "./asmpattern.ts";
import type { PatternSpec } from "./asmpattern.ts";
import { findMateFace, mateValue, rangeOf, slotEnd, solveMates } from "./mates.ts";
import type { Mate, MateEnd, MateGeom } from "./mates.ts";
import type { MeasureReply, MeasureSource, Ref as MeasureRef } from "./measure.ts";
import type { Kernel, PartSheetRef, PlacedRef } from "./kernel.ts";
import type { Clearance, Overlap, SplitStep } from "./asmkernel.ts";
import { billOfMaterials, bomCSV, bomHost, bomInstances, bomTree, bomTreeCSV } from "./bom.ts";
import type { BomRow } from "./bom.ts";
import { alikeParts, mirroredName, shapeSig } from "./alike.ts";
import type { ShapeSig } from "./alike.ts";
import { planMaterials, readPartsList } from "./partslist.ts";
import type { MaterialPlan, PartsList } from "./partslist.ts";
import { HARDWARE, hardwareDims, hardwareDoc, hardwareFamily, hardwareSeat, hardwareShortName, hardwareSize, sizeForBore } from "./hardware.ts";
import { holesLike, seatInHole } from "./insert.ts";
import { newShapesState, renderShapesPanel } from "./shapesui.ts";
import { to3MFPlate, toAssembly3MF, toAssemblyGLB, toAssemblyOBJ, toAssemblySTL } from "./meshexport.ts";
import type { TriMesh } from "./meshexport.ts";
import { bedChoices, bedFrame, onBed, packPlates } from "./printcheck.ts";
import type { Mesh as TriSurface } from "./printcheck.ts";
import { shellGroups } from "./touch.ts";
import { PRINTERS } from "./printers.ts";
import { loadSettings, printBuildOf } from "./printui.ts";
import { cutsByPart, fitSteps, roundFaces } from "./printmods.ts";
import type { Fit, FitPlacement, PrintChange, RoundFace } from "./printmods.ts";
import { loadModelSettings, modelBar, renderAsmPrint } from "./asmprint.ts";
import { scaleBarMesh } from "./scalebar.ts";
import type { AsmPrintState } from "./asmprint.ts";
import { LOOSE_SIZE, MODEL_ANGLE, bedRoom, partShape, planModel, remeshTolerance } from "./scaledmodel.ts";
import type { ModelJob } from "./modelpieces.ts";
import type { ModelItem, ModelPlan, PartShape } from "./scaledmodel.ts";
import { convexHull } from "./hull.ts";
import type { PlacedMesh } from "./meshexport.ts";
import type { HardwareKind } from "./hardware.ts";
import { isIges, stepNameOfIges } from "./iges.ts";
import { colorSolids, groupSolids, nameSolids, stepSolids, stepTree } from "./stepnames.ts";
import type { SolidGroups, StepNode, StepSolid } from "./stepnames.ts";
import { alignOffset, assemblySummary, boxOfAll, briefPhrase, circleStep, matcher, middle, MOST_NEW, partDetails, placeOffset, textMatch, turnAbout } from "./asmassist.ts";
import type { AsmReply, GroupFacts, PartFacts, PlacementFacts, Where } from "./asmassist.ts";
import { linedUp, lineReport, pairLines, placeLine, roundLines } from "./lineup.ts";
import { briefOf, checkFeatures, describeDoc, firstSentence } from "./assist.ts";
import type { Pairing, Placed, RoundLine } from "./lineup.ts";
import { shapeDoc } from "./shapes.ts";
import { PURCHASE_DEFAULTS, parsePrefixes, purchasedKind } from "./purchased.ts";
import { openDrawingDialog } from "./drawingui.ts";
import { explode } from "./explode.ts";
import type { Exploded, ExplodeUnit } from "./explode.ts";
import type { DrawingItem } from "./drawingui.ts";
import type { AsmSheetInfo, PartMeta } from "./drawing.ts";
import type { PurchaseRules } from "./purchased.ts";
import { partDrawingMeta } from "./partmeta.ts";
import { asmDrawingOf, drawingOf, resetDrawingOf, DRAWING_MAX_PARTS, DRAWING_MAX_PLACED, drawingTooLarge, emptyDocument, legacyKey, MISSING_GEOMETRY, newId, nextName, partProblem } from "./model.ts";
import type { DrawingSettings, Finish, HoleFeature, ImportFeature, PartDocument, V3 } from "./model.ts";
import { matchHoles } from "./holematch.ts";
import type { HoleSpec, KnownThread } from "./holematch.ts";
import { defaultHole, standardOf } from "./holes.ts";
import { fieldRow, fmtArea, fmtLen, fmtNum, fmtVolume, getLengthUnit, h, ICONS, numberInput, revealRow, setHint } from "./util.ts";
import { COLORS } from "./viewer.ts";
import { CLAY_COLOR, CLAY_LOOK, FINISHES, KIND_COLORS, guessedLook, lookOf } from "./looks.ts";
import type { PartKind } from "./looks.ts";
import { outlineKind } from "./outlines.ts";
import { drawingTurn } from "./drawturn.ts";
import { magnetNote, materialGroups } from "./materialmenu.ts";
import { ALL_MATERIALS, MAGNETISM_LABEL } from "./materials.ts";
import type { PlacedItem, Viewer } from "./viewer.ts";

type MateMode = "faces" | "gears" | "hinge" | "slider" | "screw" | "rack";
/** What each mode of the Mate tool asks for when a face is not round. */
const MATE_ROUND: Record<"gears" | "hinge" | "screw", string> = {
  gears: "Pick a round face: the rim or the bore of a gear, a pulley or a shaft",
  hinge: "Pick a round face: a pin or a hole on the hinge",
  screw: "Pick a round face: the thread of the screw, or the bore of the nut",
};
/** The mate types that the Mate tool lists before a face is picked, with what each takes. */
const MATE_TYPES: [MateMode, string][] = [
  ["faces", "Two flat faces: a flat mate (together, parallel or at an angle). Two round faces: an axis mate. A round end of a slot: a slot mate. A flat and a round face: a tangent mate"],
  ["gears", "Gear: two round faces. The parts turn together by a ratio"],
  ["hinge", "Hinge: two round faces. The parts turn about one shared center line"],
  ["slider", "Slider: two flat faces on each part. The parts slide along one line"],
  ["screw", "Screw: two round faces, the screw and the nut. A turn slides the nut by the pitch"],
  ["rack", "Rack and pinion: a round face (pinion) and a flat face (rack). A turn slides the rack"],
];
type Tool = "move" | "turn" | "mate" | "insert" | "orient" | "mirror" | "axis";

/** An assembly put aside while another tab is in view: the document, its file, and its undo history. */
export interface AsmSession {
  asm: AssemblyDocument;
  filePath: string | null;
  dirty: boolean;
  undo: string[];
  redo: string[];
  pool: Map<number, PartDocument>;
  view: { dir: V3; target: V3; zoom: number };
  /** The parts as built, kept while the assembly is put aside, so that coming back builds nothing again. */
  built: Map<string, BuiltPart>;
  /** The linked part files as the assembly last read or wrote them. */
  seen: LinkSeen;
}

/** One part of an assembly as built: the stamp of the feature list the result was built from, and the result. */
interface BuiltPart {
  json: string;
  stamp: number;
  result: BuildResult;
}

/** The rotation that takes the unit vector `a` to the unit vector `b` the short way. */
function quatFromTo(a: V3, b: V3): Quat {
  const c = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (c < -1 + 1e-12) {
    // Opposite: a half turn about any line square to a.
    const o: V3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const x: V3 = [a[1] * o[2] - a[2] * o[1], a[2] * o[0] - a[0] * o[2], a[0] * o[1] - a[1] * o[0]];
    const n = Math.hypot(...x);
    return [x[0] / n, x[1] / n, x[2] / n, 0];
  }
  return normQuat([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0], 1 + c]);
}

/** A change of the look of parts: undefined leaves a property as it is; null takes the material or the color away. */
export type PartLookChange = { material?: { name: string; density: number } | null; finish?: Finish; color?: string | null };

export interface AsmDeps {
  viewer: Viewer;
  kernel: Kernel;
  /** The Measure tool (measure.ts): whether it is on, and a switch for it. */
  measuring(): boolean;
  toggleMeasure(): void;
  /** The words of the status line while the Measure tool is on. */
  measureHint(): string;
  /**
   * A message at the bottom of the view; `working` for a message of work under way, which ends in dots that count up.
   * The function returned takes the message away, unless another message has taken its place.
   */
  toast(msg: string, ms?: number, working?: boolean): () => void;
  tb(icon: string, label: string, title: string, onClick: () => void, opts?: { active?: boolean; primary?: boolean; disabled?: boolean; iconOnly?: boolean }): HTMLButtonElement;
  /** The part document the part tools are working on. */
  currentPart(): PartDocument;
  /** Hand a part document to the part tools (edit in place). */
  loadPart(doc: PartDocument, view?: { dir: V3; target: V3; zoom: number; up: V3 }): void;
  /** Open a part of the assembly in a tab of its own; changes made there come back to the assembly. */
  openPartTab(partId: string): void;
  /** Show the menu of a placed part at a point of the window (right-click). */
  partMenu(instId: string, x: number, y: number): void;
  /** Show the menu of a sub-assembly at a point of the window (right-click on its line). */
  groupMenu(groupId: string, x: number, y: number): void;
  /** Show the menu of a line that stands for many placements of one part ("Insert × 49"), for all of them at once. */
  placementsMenu(ids: string[], x: number, y: number): void;
  /** Show the menu of the parts list itself (right-click on empty space or on the assembly name). */
  listMenu(x: number, y: number): void;
  /** Leave any part tool that is still open (a profile being drawn), keeping its work. */
  settlePart(): void;
  /** Redraw the whole interface (the app decides which workspace draws). */
  refresh(): void;
  /** The assembly changed: keep the autosave and the window title in step. */
  changed(): void;
  /** The selection or the inspector was drawn again (the Render panel follows). */
  inspected?(): void;
  /** Ask the user for part files to add. */
  chooseFiles(): void;
  /** Desktop app only: read a file by its full path (null if the file cannot be read), and write one. */
  readFile?(path: string): Promise<string | null>;
  writeFile?(path: string, text: string): Promise<boolean>;
  /** Desktop app only: the path of a STEP file the user picks, or null. */
  chooseStep?(title: string): Promise<string | null>;
  /** Desktop app only: save a copy for sharing (the assembly text with the solids `refs` from the cache): the path and size, or null if canceled. */
  writeShared?(defaultName: string, text: string, refs: string[]): Promise<{ path: string; bytes: number } | null>;
  /** Save an exported file (a save dialog in the desktop app, a download in the browser). False if canceled. */
  saveAs(name: string, data: string | ArrayBuffer, mime: string, kind: string, ext: string): Promise<boolean>;
  /** Write a file: returns the path (desktop app), "" for a browser download, or null if canceled. */
  write(defaultName: string, text: string, filePath: string | null, kind?: { name: string; ext: string }): Promise<string | null>;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** A list of more placed parts than this has a field to find a part by name. */
const FIND_FROM = 20;
const fmtMass = (g: number) => (g >= 1000 ? `${fmtNum(g / 1000, 3)} kg` : `${fmtNum(g, g < 10 ? 2 : 1)} g`);

/** The ids of the hardware and of the other purchased parts in the parts list: sets of parts, not sub-assemblies of the file. */
export const HARDWARE_SET = "@hardware";
export const PURCHASED = "@purchased";
const isBoughtSet = (id: string | null): boolean => id === HARDWARE_SET || id === PURCHASED;
/** The parts the Claude box selected (asmassist.ts), worked on as one set in the panel of a sub-assembly. */
export const FOUND_SET = "@found";
/** The sets that are not sub-assemblies of the file: the bought parts, and the parts Claude found. */
const isVirtualSet = (id: string | null): boolean => isBoughtSet(id) || id === FOUND_SET;
const PREFIX_KEY = "mill-purchased-prefixes";
/** The rules for purchased parts on this computer: the name prefixes the user gave, and the count and size of the fallback. */
export function purchaseRules(): PurchaseRules {
  return { ...PURCHASE_DEFAULTS, prefixes: parsePrefixes(localStorage.getItem(PREFIX_KEY) ?? "") };
}

/**
 * The helpers of the model worker on cores of their own (modelpool.ts), and the number of triangles from which a piece's
 * tests are shared among them. The helpers number two fewer than the cores, so that the window and the other programs
 * keep cores of their own, and at most 8; meshes of fewer than 200,000 triangles take less time than handing them over.
 * In the desktop app (`apart`) each helper is a process of its own (modelhost.ts). In a browser the helpers are workers
 * of the window, and a window and its workers draw their script memory from one pool (4 GB in Chromium): a window that
 * already holds more than HELPERS_ROOM leaves the helpers too little, and the model worker works by itself.
 * Conventions of this program; tests set others.
 */
function modelHelpers(apart: boolean): { helpers: number; from: number } {
  const n = Number(localStorage.getItem("mill-model-helpers") ?? NaN);
  const from = Number(localStorage.getItem("mill-parallel-from") ?? NaN);
  const used = (performance as any).memory?.usedJSHeapSize ?? 0;
  return {
    helpers: Number.isFinite(n) && n >= 0 ? Math.floor(n) : !apart && used > HELPERS_ROOM ? 0 : Math.max(0, Math.min(8, (navigator.hardwareConcurrency || 2) - 2)),
    from: Number.isFinite(from) && from >= 0 ? from : 200000,
  };
}

/** The most script memory a window may hold for the model worker to start helpers as workers (bytes). A convention of this program. */
const HELPERS_ROOM = 1.5e9;

/** How long the desktop app may take to start the helper processes (ms). A convention of this program. */
const HELPERS_WAIT = 10000;

let helpersTag = 0;

/**
 * `count` helpers of the model worker, each in a process of the desktop app (modelhost.ts). `ports` settles with the
 * ports to the helpers, or with none where the app starts none within HELPERS_WAIT. `onStop` hears of a helper that
 * stopped, by its place among the ports. `close` ends the helpers whose ports stayed with the window, or have yet to
 * arrive.
 */
function helperProcesses(count: number, start: (tag: number, count: number) => void): { ports: Promise<MessagePort[]>; onStop(f: (index: number, code: number) => void): void; handed: () => void; close: () => void } {
  const tag = ++helpersTag;
  let held: MessagePort[] = [];
  let settled = false;
  let arrived = false;
  let closed = false;
  // The helpers that stopped before anyone listened, told to the first to listen.
  const early: [number, number][] = [];
  let heard: (index: number, code: number) => void = (index, code) => void early.push([index, code]);
  let settle!: (ports: MessagePort[]) => void;
  const ports = new Promise<MessagePort[]>((resolve) => (settle = resolve));
  const timer = setTimeout(() => {
    settled = true;
    settle([]);
  }, HELPERS_WAIT);
  const onWindow = (ev: MessageEvent) => {
    const d = ev.data;
    if (d?.millModelHelpers && d.tag === tag) {
      arrived = true;
      // Ports that arrive too late, or after the export ended, are closed, which ends their processes.
      if (settled) {
        for (const p of ev.ports) p.close();
        if (closed) window.removeEventListener("message", onWindow);
        return;
      }
      clearTimeout(timer);
      settled = true;
      held = [...ev.ports];
      settle(held);
    } else if (d?.millModelHelperExit && d.tag === tag) heard(d.index, d.code);
  };
  window.addEventListener("message", onWindow);
  start(tag, count);
  return {
    ports,
    onStop(f) {
      heard = f;
      for (const [index, code] of early.splice(0)) f(index, code);
    },
    handed: () => (held = []),
    close() {
      clearTimeout(timer);
      settled = true;
      closed = true;
      // Ports yet to arrive are closed as they arrive.
      if (arrived) window.removeEventListener("message", onWindow);
      for (const p of held) p.close();
      held = [];
    },
  };
}

/** From this many solids on, an import asks which components to leave out before anything is placed (tests set fewer). */
function chooseFrom(): number {
  const n = Number(localStorage.getItem("mill-choose-from"));
  return Number.isFinite(n) && n > 0 ? n : 20000;
}

/** A part of one imported solid: STEP text, the kernel's own text, or (format "ref") a solid in the geometry cache read from `source`. */
/** Two center lines this close, in millimeters, line up (the hole alignment check of the Tools menu). */
const ALIGN_TOL = 0.01;
/** Where the clearance limit last used is kept. */
const CLEARANCE_KEY = "mill-clearance-mm";

/** The tip of a faint row. */
const FAINT_TIP = "Faint: drawn as a ghost, clicks pass through";

/** A part document holding one imported solid (STEP text, or geometry the kernel keeps). */
export const stepPart = (label: string, data: string, format: "step" | "brep" | "ref" = "step", source?: string): PartDocument => ({
  ...emptyDocument(label),
  features: [{ id: newId("im"), type: "import", name: `Import ${label}`, format, data, ...(source ? { source } : {}) }],
});

/**
 * Whether the drawing of a part shows the part as it sits in the assembly (drawturn.ts): a part from another program's
 * file keeps the frame of that program. An Orient in the features of the part sets how the part lies, so a part with
 * one is drawn in its own frame, as are the parts made in Mill.
 */
export function drawnAsPlaced(part: AsmPart): boolean {
  const features = part.doc.features;
  if (features.some((f) => f.type === "orient" && !f.suppressed)) return false;
  return /\.(step|stp|sldprt|sldasm|iges|igs)$/i.test(part.source ?? "") || features.some((f) => f.type === "import");
}

/**
 * The milliseconds the search for round fits runs before the window takes a turn: a convention of this program, short
 * enough that the window answers at once.
 */
const FIT_SLICE = 30;
/** From this many placed parts on, the plan of a scaled model follows the drawing of the panel (a convention of this program). */
const PLAN_LATER_FROM = 10000;

/** A search for round fits, run a slice at a time: the gap searched for, the fits once found, the answer, and a stop. */
interface FitSearch {
  gap: number;
  fits: Fit[] | null;
  result: Promise<Fit[] | null>;
  stop: () => void;
}

export class AssemblyUI {
  asm: AssemblyDocument | null = null;
  /** The placed part whose part document is open in the part tools, if any. */
  editing: string | null = null;
  selected: string | null = null;
  /** A sub-assembly selected as a whole (a click on its row in the parts list): its panel sets the material and the finish of the parts inside. */
  selectedGroup: string | null = null;
  /** Several rows of the parts list selected at once (Cmd-click, Shift-click): parts and sub-assemblies. Then no one part or sub-assembly is selected alone. */
  multi: { parts: Set<string>; groups: Set<string> } | null = null;
  /** The row a Shift-click counts from: the row clicked last. */
  private rowAnchor: string | null = null;
  /** The rows being dragged in the parts list. */
  private dragRows: AsmRow[] | null = null;
  /** While a group of parts is moved with the handle: the places the parts had when the drag began. */
  private moveBase: Map<string, { pos: V3; quat: Quat }> | null = null;
  tool: Tool = "move";
  /** The picks of the Measure tool (measure.ts) and the entity under the pointer, while the tool measures the assembly. */
  private measurePicks: MeasureRef[] = [];
  private measureHover: MeasureRef | null = null;
  /** The mate shown in the panel, if any (then no part is selected). */
  selectedMate: string | null = null;
  /** Mates that are not met, with the reason. */
  mateErrors: Record<string, string> = {};
  /** While a mate is being made: the first face picked (on the part that will move). */
  /** The result of the last overlap check, or null if none is shown. Any change to the assembly clears it. */
  overlapsFound: Overlap[] | null = null;
  /** The result of the last clearance check: the pairs of parts closer than the limit (mm), closest first. */
  clearanceFound: { limit: number; pairs: Clearance[] } | null = null;
  /** The result of the last hole alignment check: holes that meet a hole, pin or screw of another part. */
  alignFound: Pairing[] | null = null;
  /** Tools > Show Center of Mass: the mark of the center of mass is drawn over the view. */
  showCom = false;
  /** The center of mass of the parts with a material, in the assembly, as last worked out; null with none. */
  private com: V3 | null = null;
  /** Exploded view, from 0 (assembled) to 1: the parts are shown pushed apart from the middle. Display only. */
  explode = 0;
  /** The Repeat form in the panel of a placed part: what the next Make Copies will do. */
  repeat: Repeat = { kind: "line", axis: "x", count: 3, spacing: 20 };
  private repeatOpen = false;
  /** The Pattern form in the panel of a placed part: what the next Make Pattern will do (a row or a grid along world axes, or a circle about one). */
  patternForm = { kind: "line" as "line" | "circle", axis: "x" as "x" | "y" | "z", count: 3, spacing: 20, grid: false, axis2: "y" as "x" | "y" | "z", count2: 2, spacing2: 20, angle: 360 };
  private patternOpen = false;
  private mirrorOpen = false;
  /** The offset of the plane of the next Mirror, along its normal, from the origin of the assembly. */
  mirrorOffset = 0;
  /** The placement the Mirror tool will mirror, while the tool waits for a flat face. */
  private mirrorSource: string | null = null;
  /** The placement the Pick Axis tool will make a circular pattern of, while the tool waits for a round face. */
  private axisSource: string | null = null;
  /** Parts whose many placements are listed one by one in the parts list. */
  private openGroups = new Set<string>();
  /** The sub-assemblies whose lines are open in the list. */
  private openSubs = new Set<string>();
  /** The text typed in the field above the parts list, and the assembly it was typed for. */
  private find = "";
  private findFor: AssemblyDocument | null = null;
  /** The row last scrolled into view, so that the list follows a pick in the view once and then leaves the scrolling to the user. */
  private revealed: string | null = null;
  /** The parts list is shown in the side panel. */
  showBom = false;
  /** What the last parts list read for materials matched, shown in the panel until another panel opens. */
  private listReport: { file: string; plan: MaterialPlan; columns: PartsList["columns"]; changed: number } | null = null;
  /** The Part Info panel of the selected part: open until closed with the button or the panel's ✕, then shut until opened again. */
  infoOpen = true;
  /** Part Info in the Render view: shut until the Part Info button opens it, so the panels leave the picture in view. */
  infoInRender = false;
  /** The hardware panel, and the choice the panel shows. */
  showHardware = false;
  /** Seconds the last drawing of the whole assembly took. */
  showSeconds = 0;
  /** Seconds spent in each stage of the last import of an assembly file. */
  importTimes: Record<string, number> | null = null;
  /** The Shapes panel: ready-made shapes added as parts. */
  showShapes = false;
  private shapes = newShapesState();
  private inserting = false;
  /** Hardware parts whose mates are listed in full in the Mates list. */
  private openMateGroups = new Set<string>();
  private hw: { kind: HardwareKind; size: string; length: number; fromHole: boolean; everyHole: boolean; washer: boolean } = { kind: "shcs", size: "M6", length: 20, fromHole: true, everyHole: false, washer: false };
  private checking = false;
  private firstPick: { inst: string; face: FaceMeta } | null = null;
  /** What the Mate tool makes: mates between faces, or a gear, hinge, slider, screw or rack mate. */
  private mateMode: MateMode = "faces";
  /** The faces of a slider picked so far (up to three; the fourth makes the mate). */
  private slidePicks: { inst: string; face: FaceMeta }[] = [];
  /** What the last mate made, for the status line until the next pick. */
  private madeNote: string | null = null;
  private hoverFace: { inst: string; face: FaceMeta } | null = null;
  filePath: string | null = null;
  /** The assembly has changes that are not in its file. */
  private dirty = false;
  // Part documents are kept by reference in undo steps and in the build cache: a document is never changed in
  // place, so one number stands for one state of a part. (A part can hold megabytes of STEP text.)
  private docStamp = new WeakMap<object, number>();
  private docPool = new Map<number, PartDocument>();
  private stampSeq = 0;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private built = new Map<string, BuiltPart>();
  /** The linked Mill part files as this assembly last read or wrote them: a save never writes over a newer file. */
  private linkSeen: LinkSeen = new Map();
  /** The holes and pins of each built part, by the stamp of the build they were found in. */
  private linesCache = new Map<string, { stamp: number; lines: RoundLine[] }>();
  private stamp = 0;
  private dragStart: string | null = null;
  private savedView: ReturnType<Viewer["getView"]> | null = null;
  private building = 0;
  private deps: AsmDeps;

  constructor(deps: AsmDeps) {
    this.deps = deps;
    deps.viewer.onPlacedChange = (id, pos, quat, done) => this.dragged(id, pos, quat, done);
  }

  /** An assembly is open (shown, or behind a part that is being edited). */
  get open(): boolean {
    return !!this.asm;
  }
  /** The assembly itself is on screen: the part tools are put away. */
  get active(): boolean {
    return !!this.asm && !this.editing;
  }

  // ---------- opening and closing ----------

  /** Put the open assembly aside (another tab comes into view). Returns what `resume` needs to bring the assembly back. */
  suspend(): AsmSession | null {
    if (!this.asm) return null;
    this.syncEditedPart();
    const s: AsmSession = { asm: this.asm, filePath: this.filePath, dirty: this.dirty, undo: this.undoStack, redo: this.redoStack, pool: new Map(this.docPool), built: this.built, view: this.deps.viewer.getView(), seen: this.linkSeen };
    // The built parts go with the session, and the kernel keeps its caches of the parts: coming back builds nothing again.
    this.built = new Map();
    this.linesCache.clear();
    this.close(true);
    return s;
  }

  /** Bring back an assembly that was put aside, with its undo history and its view. */
  async resume(s: AsmSession): Promise<void> {
    await this.start(s.asm, { filePath: s.filePath, session: s });
  }

  async start(asm: AssemblyDocument, opts: { filePath?: string | null; saved?: boolean; session?: AsmSession } = {}): Promise<void> {
    this.deps.settlePart();
    this.asm = asm;
    this.editing = null;
    this.selected = null;
    this.selectedMate = null;
    this.mateErrors = {};
    this.clearChecks();
    this.showBom = false;
    this.listReport = null;
    this.showHardware = false;
    this.showShapes = false;
    this.explode = 0;
    this.firstPick = this.hoverFace = null;
    this.tool = "move";
    this.filePath = opts.filePath ?? null;
    this.dirty = !(opts.filePath || opts.saved);
    this.docPool.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.linkSeen = opts.session?.seen ?? new Map();
    if (opts.session) {
      this.dirty = opts.session.dirty;
      this.docPool = new Map(opts.session.pool);
      this.undoStack = opts.session.undo;
      this.redoStack = opts.session.redo;
    }
    this.built = opts.session?.built ?? new Map();
    this.linesCache.clear();
    document.body.classList.add("asm");
    this.deps.viewer.showBasePlanes(false); // the planes of an empty part have no place in an assembly
    this.deps.viewer.setContext(null);
    this.deps.viewer.setAssembly([]);
    this.deps.changed();
    this.deps.refresh();
    // Linked parts are brought up to date from their files before anything is built.
    if (!opts.session && this.deps.readFile && asm.parts.some((p) => p.path)) {
      const folder = this.filePath?.replace(/[\\/][^\\/]*$/, "");
      const { changed, missing } = await refreshLinked(asm, this.deps.readFile, this.linkSeen, folder);
      if (this.asm !== asm) return;
      const few = (names: string[]) => `${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}`;
      const notes: string[] = [];
      if (changed.length) {
        this.dirty = true;
        this.deps.changed();
        notes.push(`Updated from ${changed.length === 1 ? "the linked file" : "the linked files"}: ${few(changed)}`);
      }
      if (missing.length) notes.push(`${missing.length === 1 ? "The linked file of this part was" : "The linked files of these parts were"} not found. The assembly keeps ${missing.length === 1 ? "a copy" : "copies"}: ${few(missing)}`);
      if (notes.length) this.deps.toast(notes.join(". "), missing.length ? 8000 : 5000);
    }
    await this.rebuild();
    if (this.asm !== asm) return;
    if (opts.session) return void this.deps.viewer.setView(opts.session.view, false);
    this.deps.viewer.view("iso", false);
    this.deps.viewer.fit(false);
  }

  /**
   * Put the assembly away without asking (the caller has decided). The part tools take over again. With
   * `aside` the assembly will come back (another tab is shown meanwhile), so the kernel keeps the parts.
   */
  close(aside = false): void {
    if (!this.asm) return;
    const partIds = this.asm.parts.map((p) => p.id);
    this.asm = null;
    this.editing = null;
    this.selected = null;
    this.built.clear();
    this.linesCache.clear();
    document.body.classList.remove("asm", "asm-edit");
    this.deps.viewer.setUp([0, 0, 1]);
    this.deps.viewer.setPlacedHandle(null);
    this.deps.viewer.setAssembly(null);
    this.deps.viewer.setContext(null);
    if (!aside) void this.deps.kernel.forgetParts(partIds);
  }

  /** The box around the shown parts (for the range of the section view). */
  box(): Box | null {
    return this.asm ? assemblyBox(this.asm, this.boxOf) : null;
  }

  /** The amount of imported STEP text in the assembly, in characters (a measure of how heavy the document is). */
  weight(): number {
    let n = 0;
    for (const p of this.asm?.parts ?? []) for (const f of p.doc.features) if (f.type === "import") n += f.data.length;
    return n;
  }

  /** The assembly as text, with the part that is being edited brought up to date. */
  text(pretty = false): string {
    if (!this.asm) return "";
    this.syncEditedPart();
    return pretty ? JSON.stringify(this.asm, null, 1) : JSON.stringify(this.asm);
  }

  get edited(): boolean {
    if (!this.asm) return false;
    if (this.dirty) return true;
    // A part open in the part tools counts once it differs from the copy in the assembly.
    const part = this.editedPart();
    return !!part && JSON.stringify({ ...this.deps.currentPart(), name: part.name }) !== JSON.stringify(part.doc);
  }

  private stampOf(obj: object): number {
    let k = this.docStamp.get(obj);
    if (k === undefined) {
      k = ++this.stampSeq;
      this.docStamp.set(obj, k);
    }
    return k;
  }

  /** The assembly as a small text for undo: every part document is a number that stands for the document. */
  private snap(): string {
    const asm = this.asm!;
    return JSON.stringify({
      ...asm,
      parts: asm.parts.map((p) => {
        const k = this.stampOf(p.doc);
        this.docPool.set(k, p.doc);
        return { ...p, doc: k };
      }),
    });
  }

  private unsnap(text: string): AssemblyDocument {
    const a = JSON.parse(text);
    for (const p of a.parts) p.doc = this.docPool.get(p.doc);
    return a as AssemblyDocument;
  }

  /** Save the assembly, and the linked part files with the assembly. Returns false if nothing was written (the save dialog was canceled). */
  async save(forceDialog = false): Promise<boolean> {
    if (!this.asm) return false;
    const name = (this.asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
    const path = await this.deps.write(`${name}.millasm`, this.text(true), forceDialog ? null : this.filePath);
    if (path === null) return false;
    if (path) this.filePath = path;
    this.dirty = false;
    this.deps.changed();
    // Linked Mill part files follow the assembly, so that the files and the assembly agree after a save.
    let wrote = 0;
    let newer: string[] = [];
    if (this.deps.readFile && this.deps.writeFile) {
      const linked = await linkedWrites(this.asm, this.deps.readFile, this.linkSeen);
      for (const w of linked.writes)
        if (await this.deps.writeFile(w.path, w.text)) {
          wrote++;
          this.linkSeen.set(w.path, JSON.stringify(JSON.parse(w.text)));
        }
      newer = linked.newer;
    }
    const saved = `Saved ${path ? path.split(/[\\/]/).pop() : `${name}.millasm`}${wrote ? ` and ${wrote} linked part file${wrote === 1 ? "" : "s"}` : ""}`;
    if (!newer.length) this.deps.toast(saved);
    else this.deps.toast(`${saved}. Not written, as ${newer.length === 1 ? "the file" : "each file"} changed on disk after the assembly read ${newer.length === 1 ? "the file" : "the files"}: ${newer.join(", ")}. Close and open the assembly again to take in the newer ${newer.length === 1 ? "file" : "files"}`, 9000);
    return true;
  }

  /**
   * Save a copy of the assembly for sharing: one file with the geometry of the parts inside, also the geometry
   * that the assembly names in the cache of this computer. The assembly in the tab stays as it was.
   */
  async saveShared(): Promise<void> {
    if (!this.asm) return;
    const name = (this.asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
    const refs = [...new Set(this.asm.parts.flatMap((p) => p.doc.features.flatMap((f) => (f.type === "import" && f.format === "ref" ? [f.data] : []))))];
    if (!this.deps.writeShared) return void this.deps.toast("Pack and Go works in the desktop app. Save the assembly: the file holds the whole assembly", 5000);
    try {
      this.deps.toast(`Packing ${name}`, 600000, true);
      const done = await this.deps.writeShared(`${name} (shared).millasm`, this.text(true), refs);
      if (!done) return void this.deps.toast("Not saved", 1500);
      const mb = done.bytes / 1e6;
      this.deps.toast(`Saved ${done.path.split(/[\\/]/).pop()} (${mb >= 1 ? `${mb.toFixed(0)} MB` : `${Math.ceil(done.bytes / 1e3)} kB`}), with the geometry of the parts inside`, 5000);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), 8000);
    }
  }

  // ---------- building and showing ----------

  private boxOf = (partId: string): Box | null => this.built.get(partId)?.result.bbox ?? null;

  /** Build the parts that changed, then show every placed part. */
  async rebuild(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    const run = ++this.building;
    syncOppositeParts(asm); // the opposite hand of a part that changed is made again
    const keyOf = (p: AsmPart): string => String(this.stampOf(p.doc.features)); // the features list of a part is replaced, never changed in place
    const todo = asm.parts.filter((p) => this.built.get(p.id)?.json !== keyOf(p)).length;
    let done = 0;
    // The desktop app builds several parts at a time, each on a kernel of its own.
    const queue = asm.parts.filter((p) => this.built.get(p.id)?.json !== keyOf(p));
    let stale = false;
    const lane = async (): Promise<void> => {
      for (;;) {
        const part = queue.shift();
        if (!part || stale) return;
        const json = keyOf(part);
        // A large assembly takes a while: say how far the build is.
        if (todo > 3 && !done) this.deps.toast(`Building ${todo} parts`, 600000, true);
        let result: BuildResult;
        try {
          result = await this.deps.kernel.buildPart(part.id, part.doc.features);
        } catch (err: any) {
          // One part that cannot be built must not take the assembly down: the part is shown as missing, with a mark.
          result = { mesh: null, faces: [], edges: [], errors: { build: String(err?.message ?? err) }, frames: {}, axes: {}, volume: 0, area: 0, bbox: null, centerOfMass: null, valid: false, ms: 0, rebuiltFrom: 0 };
          this.deps.toast(`${part.name} could not be built: ${String(err?.message ?? err)}`, 5000);
        }
        if (this.asm !== asm || run !== this.building) {
          stale = true; // replaced while building
          return;
        }
        this.built.set(part.id, { json, stamp: ++this.stamp, result });
        if (todo > 3) this.deps.toast(`Built ${++done} of ${todo} parts`, 600000, true);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(this.deps.kernel.lanes, queue.length)) }, lane));
    if (stale) return;
    for (const id of [...this.built.keys()]) if (!asm.parts.some((p) => p.id === id)) this.built.delete(id);
    if (todo > 3) this.deps.toast(""); // the count is done: the message goes
    const t0 = performance.now();
    this.show();
    this.showSeconds = +((performance.now() - t0) / 1000).toFixed(1);
    void this.recoverGeometry();
    void this.warmShapes(asm);
  }

  /**
   * The shape of each built part for a scaled model, found after the build a few parts at a time between frames, so
   * that the 3D Print panel of a large assembly opens without a wait. Stops once another assembly opens.
   */
  private async warmShapes(asm: AssemblyDocument): Promise<void> {
    this.warmHulls(asm);
    let t = performance.now();
    for (const p of asm.parts) {
      if (this.asm !== asm) return;
      this.shapeOf(p.id);
      if (performance.now() - t > 20) {
        await new Promise((r) => setTimeout(r, 0));
        t = performance.now();
      }
    }
  }

  /**
   * The hull of each solid part placed in a sub-assembly (the outlines of a scaled model are hulls), found after the
   * build by workers away from the window, so that the scaled model of a large assembly opens without a wait. A hull
   * asked for before the workers are done is found at once (AssemblyUI.hullOf).
   */
  private warmHulls(asm: AssemblyDocument): void {
    if (typeof Worker === "undefined") return;
    const grouped = new Set(asm.instances.filter((i) => i.group && !i.hidden).map((i) => i.part));
    const todo: { id: string; stamp: number; positions: Float32Array }[] = [];
    for (const p of asm.parts) {
      const b = this.built.get(p.id);
      if (grouped.has(p.id) && b?.result.mesh && !b.result.surface && this.hullsCache.get(p.id)?.stamp !== b.stamp) todo.push({ id: p.id, stamp: b.stamp, positions: b.result.mesh.positions });
    }
    if (!todo.length) return;
    // A share of about the same number of points for each worker, the largest parts first. The number of workers is
    // a convention of this program: a few, so that the window and the other programs keep cores of their own.
    const lanes = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 2));
    const shares = Array.from({ length: Math.min(lanes, todo.length) }, () => ({ points: 0, parts: [] as typeof todo }));
    for (const part of todo.sort((a, b) => b.positions.length - a.positions.length)) {
      const share = shares.reduce((a, s) => (s.points < a.points ? s : a));
      share.parts.push(part);
      share.points += part.positions.length;
    }
    for (const share of shares) {
      const stamps = new Map(share.parts.map((p) => [p.id, p.stamp]));
      const worker = new Worker(new URL("./hullworker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (ev: MessageEvent) => {
        worker.terminate();
        if (this.asm !== asm) return;
        for (const [id, corners] of ev.data as [string, Float32Array | null][]) {
          const stamp = stamps.get(id)!;
          if (this.built.get(id)?.stamp === stamp && this.hullsCache.get(id)?.stamp !== stamp) this.hullsCache.set(id, { stamp, corners });
        }
      };
      worker.onerror = () => worker.terminate();
      // A copy of the points of each part, handed over whole: the mesh stays with the view.
      const parts = share.parts.map((p): [string, Float32Array] => [p.id, p.positions.slice()]);
      worker.postMessage(parts, parts.map(([, p]) => p.buffer));
    }
  }

  /** The corners of the hull of a part, found from its mesh as shown the first time they are needed. */
  private hullOf = (id: string): Float32Array | null => {
    const b = this.built.get(id);
    const kept = this.hullsCache.get(id);
    if (kept && b && kept.stamp === b.stamp) return kept.corners;
    const corners = b?.result.mesh ? (convexHull(b.result.mesh.positions)?.positions ?? null) : null;
    if (b) this.hullsCache.set(id, { stamp: b.stamp, corners });
    return corners;
  };

  /** The shape of a built part for a scaled model, found once for each build of the part; null for a part with no mesh. */
  private shapeOf(id: string): PartShape | null {
    const b = this.built.get(id);
    if (!b?.result.mesh) return null;
    let kept = this.shapesCache.get(id);
    if (!kept || kept.stamp !== b.stamp) this.shapesCache.set(id, (kept = { stamp: b.stamp, shape: partShape(b.result.mesh) }));
    return kept.shape;
  }

  /** STEP files whose parts were missing and that were read again (or could not be), by path: each is tried once. */
  private recovered = new Set<string>();

  /**
   * Parts whose geometry should be in the geometry cache of the computer but is not (an assembly from another
   * computer, or a cleared cache): the STEP file the parts came from is read again, which puts the geometry back.
   * A STEP file that is not where the parts say is looked for with the user. A file that changed since the parts
   * were read cannot give the same geometry, and the parts stay missing.
   */
  private async recoverGeometry(): Promise<void> {
    const asm = this.asm;
    if (!asm || this.recovering) return;
    const missing = asm.parts.filter((p) => Object.values(this.built.get(p.id)?.result.errors ?? {}).some((e) => e.startsWith(MISSING_GEOMETRY)));
    if (!missing.length) return;
    // The STEP files, by the name of the content in the cache.
    const files = new Map<string, { source: string; parts: AsmPart[] }>();
    for (const p of missing) {
      const f = p.doc.features.find((g): g is ImportFeature => g.type === "import" && g.format === "ref");
      if (!f?.source) continue;
      const key = f.data.split("/")[0];
      const entry = files.get(key) ?? { source: f.source, parts: [] };
      entry.parts.push(p);
      files.set(key, entry);
    }
    this.recovering = true;
    try {
      for (const [key, { source, parts }] of files) {
        if (this.recovered.has(key)) continue;
        this.recovered.add(key);
        const name = source.split(/[\\/]/).pop()!;
        const lead = `The geometry of ${parts.length} part${parts.length === 1 ? "" : "s"} from ${name} is not in the cache of this computer`;
        let file = source;
        // Parts read by the first reader are read again by the first reader (model.ts, legacyKey).
        const legacy = legacyKey(key);
        let read = await this.readStep(name, 0, () => this.deps.kernel.splitSTEPFile(file, legacy)).catch(() => null);
        // The STEP file is not where the parts say: the user may know where the file is now.
        if (!read && this.deps.chooseStep && confirm(`${lead}. ${name} is not at ${source}. Find the STEP file?`)) {
          const chosen = await this.deps.chooseStep(`Find ${name}`);
          if (chosen) {
            file = chosen;
            read = await this.readStep(chosen.split(/[\\/]/).pop()!, 0, () => this.deps.kernel.splitSTEPFile(chosen, legacy)).catch((err) => (this.deps.toast(String(err?.message ?? err), 6000), null));
          }
        }
        if (this.asm !== asm) return;
        if (!read) {
          this.deps.toast(`${lead}. Without ${name} the parts cannot be shown`, 7000);
          continue;
        }
        if ((read.split as SplitStep & { key: string }).key !== key) {
          this.deps.toast(`${lead}. ${file.split(/[\\/]/).pop()} is not the same file as the one the parts were read from: the file has changed since`, 8000);
          continue;
        }
        // The geometry is back in the cache. The kernels forget the failed reads, and the parts are built again
        // (with the new place of the file, if the file moved).
        await this.deps.kernel.forgetParts(parts.map((p) => p.id));
        for (const p of parts) this.built.delete(p.id);
        if (file !== source) {
          for (const p of asm.parts) {
            if (!p.doc.features.some((g) => g.type === "import" && g.format === "ref" && g.source === source)) continue;
            p.doc = { ...p.doc, features: p.doc.features.map((g) => (g.type === "import" && g.source === source ? { ...g, source: file } : g)) };
          }
          this.deps.changed();
        }
        this.deps.toast(`Read ${file.split(/[\\/]/).pop()} again for the geometry of ${parts.length} part${parts.length === 1 ? "" : "s"}`, 4200);
      }
    } finally {
      this.recovering = false;
    }
    if (this.asm === asm && missing.some((p) => !this.built.has(p.id))) await this.rebuild();
  }
  private recovering = false;

  /** The middle of the assembled parts, kept for the exploded view (undefined: not worked out yet). */
  private explodeFrom: V3 | null | undefined;

  /**
   * The middle of the assembled parts (assemblyMiddle), or the middle of the box of the assembly when no part has a
   * volume. An orbit movie turns about this point, and the exploded view pushes the parts out from the point.
   */
  middle(): V3 | null {
    if (!this.asm) return null;
    const m = assemblyMiddle(this.asm, this.boxOf, (id) => this.built.get(id)?.result.volume);
    if (m) return m;
    const b = assemblyBox(this.asm, this.boxOf);
    return b ? (b.min.map((v, k) => (v + b.max[k]) / 2) as V3) : null;
  }

  /** Where a placed part is drawn: its place, or pushed out from the middle of the assembly in an exploded view. */
  private shownPos(inst: AsmInstance): V3 {
    if (!(this.explode > 0) || !this.asm) return inst.pos;
    // The middle of the assembly is the same for every part: worked out once and kept until the assembly changes.
    if (this.explodeFrom === undefined) this.explodeFrom = this.middle();
    const from = this.explodeFrom;
    const own = this.boxOf(inst.part);
    if (!from || !own) return inst.pos;
    const pb = placedBox(own, inst);
    const k = 1.5 * this.explode;
    return inst.pos.map((v, a) => v + k * ((pb.min[a] + pb.max[a]) / 2 - from[a])) as V3;
  }

  /** Set the exploded view (0 to 1). Nothing in the assembly changes: the parts are only drawn apart. */
  setExplode(v: number): void {
    const was = this.explode;
    if (!(was > 0)) this.explodeFrom = undefined; // parts may have moved since the last exploded view
    this.explode = Math.max(0, Math.min(1, v));
    for (const i of this.asm?.instances ?? []) this.deps.viewer.movePlaced(i.id, this.shownPos(i), i.quat);
    // The handle and the face marks change only when the exploded view opens or closes, not at every step of the slider.
    if (was > 0 !== this.explode > 0) this.applySelection();
  }

  /** The material name and the finish of each part, for the quick render. Read again whenever the assembly is shown. */
  private materials: Map<string, { material?: string; finish?: Finish; kind: PartKind; shade: number }> | null = null;
  private materialOf(): Map<string, { material?: string; finish?: Finish; color?: string; kind: PartKind; shade: number }> {
    this.materials ??= new Map(
      (this.asm?.parts ?? []).map((p) => {
        // A number of the part for the shade among the colors of its kind, the same each time.
        let shade = 0;
        for (let i = 0; i < p.id.length; i++) shade = (shade * 31 + p.id.charCodeAt(i)) >>> 0;
        const kind: PartKind = this.isPurchased(p) ? (this.isHardware(p) ? "hardware" : "purchased") : "made";
        return [p.id, { material: p.doc.material?.name, finish: p.doc.finish, color: p.doc.color, kind, shade }];
      }),
    );
    return this.materials;
  }

  private item(inst: AsmInstance, pos: V3 = this.shownPos(inst), quat: Quat = inst.quat): PlacedItem | null {
    const b = this.built.get(inst.part);
    if (!b?.result.mesh || inst.hidden) return null;
    const m = this.materialOf().get(inst.part)!;
    const mode = this.asm?.colorMode;
    // The quick render draws a part in the look of its material and finish; a part with neither takes a metal by
    // its kind (an instrument: aluminum, stainless hardware, black bought parts). Clay draws every part in clay.
    const look = mode === "clay" ? CLAY_LOOK : m.material || m.finish || m.color ? lookOf(m.material, m.finish, m.color) : guessedLook(m.kind);
    // The working view: the color of the part, or the color of its kind, or clay, or the one color of all the parts.
    const color = mode === "clay" ? CLAY_COLOR : mode === "kind" ? KIND_COLORS[m.kind][m.shade % KIND_COLORS[m.kind].length] : mode === "one" ? this.asm!.oneColor ?? PART_COLORS[0] : (inst.color ?? PART_COLORS[0]);
    // While the 3D Print panel shows a scaled model, the parts the model leaves out are drawn faint.
    const faint = inst.faint || this.modelLeft?.has(inst.id);
    return { id: inst.id, key: `${inst.part}:${b.stamp}`, mesh: b.result.mesh, edges: b.result.edges, pos, quat, color, look, faces: b.result.faces, surface: !!b.result.surface, ...(faint ? { faint: true } : {}) };
  }

  private show(): void {
    const asm = this.asm;
    if (!asm) return;
    this.materials = null;
    this.explodeFrom = undefined;
    const v = this.deps.viewer;
    if (this.editing) {
      const home = asm.instances.find((i) => i.id === this.editing);
      const others = home ? asm.instances.filter((i) => i.id !== home.id) : [];
      v.setAssembly(null);
      v.setContext(others.map((i) => { const r = relativePlacement(home!, i); return this.item(i, r.pos, r.quat); }).filter((x): x is PlacedItem => !!x));
      return;
    }
    v.setContext(null);
    // Parts the mates move from where the file has them (a part changed since the save) are a change to save.
    if (this.solve(false) && !this.dirty) {
      this.dirty = true;
      this.deps.changed();
    }
    v.setAssembly(asm.instances.map((i) => this.item(i)).filter((x): x is PlacedItem => !!x));
    this.applySelection();
    this.render();
  }

  private applySelection(): void {
    const v = this.deps.viewer;
    const inst = this.selectedInstance();
    v.setPlacedHighlight(null, this.selectedIds());
    const step = getLengthUnit() === "in" ? 2.54 : 1; // 0.1 in or 1 mm per step
    // A fixed part has no handle: its place is set by the typed numbers. A sub-assembly (or several rows selected)
    // has one handle, on its first shown part, which moves and turns every part inside as one unit.
    const unit = this.moveUnit();
    const idle = this.tool !== "mate" && !this.deps.measuring() && !(this.explode > 0);
    const handle = unit ? idle : inst && !inst.hidden && !inst.fixed && idle;
    v.setPlacedHandle(handle ? (unit ? unit.anchor.id : inst!.id) : null, this.tool === "turn" ? "rotate" : "translate", step, 15);
    this.paintFaces();
  }

  // ---------- mates ----------

  /** The faces of the part of a placement, in the coordinates of the part. */
  facesOf(instId: string): FaceMeta[] {
    const inst = this.asm?.instances.find((i) => i.id === instId);
    return (inst && this.built.get(inst.part)?.result.faces) || [];
  }

  private geomOf = (end: MateEnd, kind: Mate["kind"]): MateGeom | null => {
    const f = findMateFace(this.facesOf(end.inst), end.face);
    if (!f) return null;
    // The face decides: a flat face is a plane, a round face a center line with its radius.
    if (f.planar) return { kind: "plane", p: f.c, n: f.n };
    if (!f.axis) return null;
    // A hinge also holds the place along the line: the middle of the face, on the line.
    const { p, d } = f.axis;
    const along = (f.c[0] - p[0]) * d[0] + (f.c[1] - p[1]) * d[1] + (f.c[2] - p[2]) * d[2];
    const at: V3 = kind === "hinge" ? [p[0] + d[0] * along, p[1] + d[1] * along, p[2] + d[2] * along] : p;
    return { kind: "axis", p: at, d, r: f.axis.r };
  };

  /**
   * Solve the mates and return how many parts moved. With `paint` the view and the panels follow at once; with
   * "live" the parts move on screen but the panels are left alone (a slider is being dragged).
   */
  private solve(paint: boolean | "live" = true, driver?: string): number {
    const asm = this.asm;
    if (!asm) return 0;
    const box = assemblyBox(asm, this.boxOf);
    const scale = box ? Math.max(10, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2) : 50;
    // In a gear mate the part that was moved by hand (the driver) turns the other part.
    const r = solveMates(asm.instances, asm.mates ?? [], this.geomOf, scale, driver);
    this.mateErrors = r.errors;
    // The copies of a pattern follow their source, where the mates have put the source.
    const followed = evalPatterns(asm);
    if (followed.structural) void this.rebuild();
    for (const id of followed.moved) if (!r.moved.includes(id)) r.moved.push(id);
    if (!paint) return r.moved.length;
    for (const id of r.moved) {
      const i = asm.instances.find((q) => q.id === id)!;
      this.deps.viewer.movePlaced(id, i.pos, i.quat);
    }
    if (paint === "live") return r.moved.length;
    this.renderTree();
    this.renderInspector();
    this.renderInfo();
    return r.moved.length;
  }

  /** The face range of a face in the triangle list of its part, for tinting. */
  private mark(instId: string, face: FaceMeta | null | undefined, color: number): { id: string; start: number; count: number; color: number }[] {
    const inst = this.asm?.instances.find((i) => i.id === instId);
    const g = face && inst ? this.built.get(inst.part)?.result.mesh?.faceGroups.find((q) => q.faceId === face.id) : undefined;
    return g ? [{ id: instId, start: g.start, count: g.count, color }] : [];
  }

  private paintFaces(): void {
    if (this.studyMarks.length) {
      // An analysis is open: its marks only, whole parts first so the faces show over them.
      const marks: { id: string; start: number; count: number; color: number }[] = [];
      for (const m of this.studyMarks) {
        const color = parseInt(m.color.slice(1), 16);
        if (m.face) marks.push(...this.mark(m.inst, m.face, color));
        else {
          const inst = this.asm?.instances.find((i) => i.id === m.inst);
          const n = inst ? this.built.get(inst.part)?.result.mesh?.indices.length : 0;
          if (n) marks.unshift({ id: m.inst, start: 0, count: n, color });
        }
      }
      this.deps.viewer.setPlacedFaces(marks);
      return;
    }
    const marks: { id: string; start: number; count: number; color: number }[] = this.printMarks();
    const m = this.asm?.mates?.find((q) => q.id === this.selectedMate);
    if (m) for (const end of [m.a, m.b]) marks.push(...this.mark(end.inst, findMateFace(this.facesOf(end.inst), end.face), COLORS.select));
    if (this.tool === "insert" && this.hoverFace) {
      // Every hole that one click would fill is shown.
      const faces = this.facesOf(this.hoverFace.inst);
      for (const f of this.hw.everyHole ? holesLike(faces, this.hoverFace.face) : [this.hoverFace.face]) marks.push(...this.mark(this.hoverFace.inst, f, COLORS.hover));
    }
    if ((this.tool === "orient" || this.tool === "mirror" || this.tool === "axis") && this.hoverFace) marks.push(...this.mark(this.hoverFace.inst, this.hoverFace.face, COLORS.hover));
    if (this.deps.measuring()) {
      for (const r of this.measurePicks) if (r.kind === "face" && r.inst) marks.push(...this.mark(r.inst, this.facesOf(r.inst).find((f) => f.id === r.id), COLORS.select));
      const hv = this.measureHover;
      if (hv?.kind === "face" && hv.inst && !this.measurePicks.some((r) => r.kind === "face" && r.inst === hv.inst && r.id === hv.id)) marks.push(...this.mark(hv.inst, this.facesOf(hv.inst).find((f) => f.id === hv.id), COLORS.hover));
    }
    if (this.tool === "mate") {
      if (this.firstPick) marks.push(...this.mark(this.firstPick.inst, this.firstPick.face, COLORS.select));
      for (const pick of this.slidePicks) marks.push(...this.mark(pick.inst, pick.face, COLORS.select));
      // A mate needs its second face on another part; a measurement may stay on one part.
      if (this.hoverFace && !(this.tool === "mate" && this.firstPick && this.hoverFace.inst === this.firstPick.inst)) marks.push(...this.mark(this.hoverFace.inst, this.hoverFace.face, COLORS.hover));
    }
    this.deps.viewer.setPlacedFaces(marks);
  }

  /** The face of a placed part under the cursor. */
  private faceAt(ev: { clientX: number; clientY: number }): { inst: string; face: FaceMeta } | null {
    const p = this.deps.viewer.pickPlaced(ev.clientX, ev.clientY);
    const inst = p && this.asm?.instances.find((i) => i.id === p.id);
    const res = inst ? this.built.get(inst.part)?.result : undefined;
    if (!p || !res?.mesh || p.tri < 0) return null;
    const g = res.mesh.faceGroups.find((q) => p.tri * 3 >= q.start && p.tri * 3 < q.start + q.count);
    const face = g && res.faces.find((f) => f.id === g.faceId);
    return face ? { inst: p.id, face } : null;
  }

  /**
   * Mate a face of one placed part (the part that moves) to a face of another: two flat faces come together in
   * one plane, two round faces share a center line. Returns a message if the pair cannot be mated.
   */
  addMate(aInst: string, aFace: FaceMeta, bInst: string, bFace: FaceMeta): string | null {
    const asm = this.asm;
    if (!asm) return "No assembly is open";
    if (aInst === bInst) return "Pick the second face on a different part";
    const round = (f: FaceMeta) => !!f.axis;
    let kind: Mate["kind"];
    if (aFace.planar && bFace.planar) kind = "flat";
    else if (round(aFace) && round(bFace)) kind = "axis";
    else if ((aFace.planar && round(bFace)) || (round(aFace) && bFace.planar)) kind = "tangent";
    else return "A mate needs flat faces or round faces (holes, pins, rods)";
    const end = (inst: string, f: FaceMeta): MateEnd => ({ inst, face: { name: f.name, type: f.type, c: f.c, n: f.n } });
    // A round face and one round end of a slot: the pin goes in the slot.
    const slot = kind === "axis" ? this.slotOf(aInst, aFace, bInst, bFace) : null;
    if (slot) kind = "slot";
    const used = new Set((asm.mates ?? []).map((m) => m.name));
    const base = kind === "flat" ? "Flat" : kind === "axis" ? "Axis" : kind === "slot" ? "Slot" : "Tangent";
    let n = 1;
    while (used.has(`${base} ${n}`)) n++;
    const mate: Mate = { id: newId("mt"), name: `${base} ${n}`, kind, a: end(aInst, aFace), b: end(bInst, bFace), ...(slot ? { slot } : {}) };
    this.edit(() => (asm.mates ??= []).push(mate));
    this.selected = null;
    this.selectedMate = mate.id;
    this.solve();
    this.applySelection();
    this.announceMate(mate);
    this.render();
    // The part has jumped to its mate: the view follows, so that the assembly is not left off to one side.
    this.deps.viewer.fit();
    return this.mateErrors[mate.id] ?? null;
  }

  /**
   * Say what a new mate is: its kind and its two parts, and for a pair of faces that could have made another kind,
   * how to change the kind. The mate is selected, so that the panel and the list show it.
   */
  private announceMate(m: Mate): void {
    const asm = this.asm!;
    const nameOf = (id: string) => asm.instances.find((i) => i.id === id)?.name ?? "a missing part";
    const KIND: Record<Mate["kind"], string> = { flat: "Flat", parallel: "Parallel", angle: "Angle", axis: "Axis", tangent: "Tangent", gear: "Gear", slot: "Slot", hinge: "Hinge", slider: "Slider", screw: "Screw", rack: "Rack" };
    const how: Partial<Record<Mate["kind"], string>> = {
      flat: "The faces lie together. Hold in the panel changes the mate to Parallel or Angle",
      slot: "The pin may slide along the slot. Hold in the panel changes the mate to Axis, one center line",
    };
    const text = `${KIND[m.kind]} mate: ${nameOf(m.a.inst)} to ${nameOf(m.b.inst)}`;
    this.madeNote = `${text}. ${how[m.kind] ?? "Pick two more faces for another mate · Esc to end"}`;
    this.deps.toast(how[m.kind] ? `${text}. ${how[m.kind]}` : text, 4200);
  }

  /**
   * A hinge, screw or rack mate between faces of two placed parts, or a slider between two pairs of flat faces.
   * Returns a message if the faces do not fit the kind.
   */
  addSpecialMate(kind: "hinge" | "screw" | "rack" | "slider", aInst: string, aFace: FaceMeta, bInst: string, bFace: FaceMeta, more?: { second?: { a: FaceMeta; b: FaceMeta } }): string | null {
    const asm = this.asm;
    if (!asm) return "No assembly is open";
    if (aInst === bInst) return "Pick the second face on a different part";
    if (kind === "slider") {
      const second = more?.second;
      if (!aFace.planar || !bFace.planar || !second?.a.planar || !second.b.planar) return "A slider needs four flat faces: two on each part";
      const skew = (f: FaceMeta, g: FaceMeta) => Math.hypot(f.n[1] * g.n[2] - f.n[2] * g.n[1], f.n[2] * g.n[0] - f.n[0] * g.n[2], f.n[0] * g.n[1] - f.n[1] * g.n[0]);
      if (skew(aFace, second.a) < 0.1 || skew(bFace, second.b) < 0.1) return "The second faces of a slider must not be parallel to the first faces";
    } else if (kind === "rack") {
      if (!(aFace.axis && bFace.planar)) return "A rack mate needs a round face on the pinion and a flat face on the rack";
    } else if (!aFace.axis || !bFace.axis) return `A ${kind} mate needs two round faces`;
    const end = (inst: string, f: FaceMeta): MateEnd => ({ inst, face: { name: f.name, type: f.type, c: f.c, n: f.n } });
    const BASE = { hinge: "Hinge", screw: "Screw", rack: "Rack", slider: "Slider" }[kind];
    const used = new Set((asm.mates ?? []).map((m) => m.name));
    let n = 1;
    while (used.has(`${BASE} ${n}`)) n++;
    const mate: Mate = { id: newId("mt"), name: `${BASE} ${n}`, kind, a: end(aInst, aFace), b: end(bInst, bFace) };
    if (kind === "slider") mate.second = { a: end(aInst, more!.second!.a).face, b: end(bInst, more!.second!.b).face };
    // A rack starts at the pitch circle of the pinion; a screw at 1.5 mm for one turn, to be set in the panel.
    if (kind === "rack") mate.pitch = +(2 * Math.PI * (aFace.axis!.r ?? 1)).toPrecision(6);
    if (kind === "screw") mate.pitch = 1.5;
    this.edit(() => (asm.mates ??= []).push(mate));
    this.selected = null;
    this.selectedMate = mate.id;
    this.solve();
    this.applySelection();
    this.announceMate(mate);
    this.render();
    if (kind === "hinge" || kind === "slider") this.deps.viewer.fit();
    return this.mateErrors[mate.id] ?? null;
  }

  /**
   * The slot for a mate of two round faces: the other end of the slot when exactly one of the two faces is a round end
   * of a slot, on the side of that face. Null when neither face, or both, is the end of a slot.
   */
  private slotOf(aInst: string, aFace: FaceMeta, bInst: string, bFace: FaceMeta): Mate["slot"] | null {
    const ea = slotEnd(this.facesOf(aInst), aFace);
    const eb = slotEnd(this.facesOf(bInst), bFace);
    const face = (f: FaceMeta) => ({ name: f.name, type: f.type, c: f.c, n: f.n });
    if (eb && !ea) return { side: "b", face: face(eb) };
    if (ea && !eb) return { side: "a", face: face(ea) };
    return null;
  }

  /** The slot that a mate of two round faces could hold its pin in, if one of the faces is the end of a slot. */
  private slotOfMate(m: Mate): Mate["slot"] | null {
    const fa = findMateFace(this.facesOf(m.a.inst), m.a.face);
    const fb = findMateFace(this.facesOf(m.b.inst), m.b.face);
    return fa && fb ? this.slotOf(m.a.inst, fa, m.b.inst, fb) : null;
  }

  /**
   * A gear mate between round faces of two placed parts: when one part turns about the center line of its face,
   * the other turns about the center line of its own face. Nothing moves when the mate is made; the ratio starts
   * from the sizes of the two faces. Returns a message if the pair cannot be mated.
   */
  addGearMate(aInst: string, aFace: FaceMeta, bInst: string, bFace: FaceMeta): string | null {
    const asm = this.asm;
    if (!asm) return "No assembly is open";
    if (aInst === bInst) return "Pick the second face on a different part";
    if (!aFace.axis || !bFace.axis) return "A gear mate needs two round faces: the rim or the bore of a gear, a pulley or a shaft";
    const ia = asm.instances.find((i) => i.id === aInst)!;
    const ib = asm.instances.find((i) => i.id === bInst)!;
    const ra = aFace.axis.r ?? 0;
    const rb = bFace.axis.r ?? 0;
    const ratio = ra > 0 && rb > 0 ? +(ra / rb).toPrecision(6) : 1;
    const end = (inst: string, f: FaceMeta): MateEnd => ({ inst, face: { name: f.name, type: f.type, c: f.c, n: f.n } });
    const used = new Set((asm.mates ?? []).map((m) => m.name));
    let n = 1;
    while (used.has(`Gear ${n}`)) n++;
    const mate: Mate = { id: newId("mt"), name: `Gear ${n}`, kind: "gear", a: end(aInst, aFace), b: end(bInst, bFace), ratio, ref: { a: [...ia.quat] as Quat, b: [...ib.quat] as Quat }, turn: [0, 0] };
    this.edit(() => (asm.mates ??= []).push(mate));
    this.selected = null;
    this.selectedMate = mate.id;
    this.solve();
    this.applySelection();
    this.announceMate(mate);
    this.render();
    return this.mateErrors[mate.id] ?? null;
  }

  selectMate(id: string | null): void {
    this.selectedMate = id;
    if (id) {
      this.multi = null;
      this.selected = null;
      this.selectedGroup = null;
      this.showBom = false;
      this.listReport = null;
      this.showHardware = false;
      this.showShapes = false;
    }
    this.applySelection();
    this.render();
  }

  private deleteMate(id: string): void {
    const asm = this.asm;
    if (!asm?.mates) return;
    this.edit(() => (asm.mates = asm.mates!.filter((m) => m.id !== id)));
    if (this.selectedMate === id) this.selectedMate = null;
    this.solve();
    this.applySelection();
    this.render();
  }

  /**
   * The assembly as a source for the Measure tool (measure.ts): faces, edges and corners of the placed parts, found
   * on the full mesh of the part even where the view draws a box or a simpler mesh, and measured exactly by the
   * kernel with each part in its place.
   */
  readonly measureSource: MeasureSource = {
    refAt: (cx, cy) => this.measureRefAt(cx, cy),
    measure: (refs) => this.measureRefs(refs),
    select: (picks) => {
      this.measurePicks = picks.slice();
      this.paintFaces();
      this.renderStatus();
    },
    hover: (ref) => {
      this.measureHover = ref;
      this.deps.viewer.setPlacedHighlight(null, []);
      this.paintFaces();
    },
    edgePath: (ref) => (ref.kind === "edge" && ref.inst ? this.edgeWorld(ref.inst, ref.id) : null),
    pointAt: (cx, cy) => {
      const ref = this.measureRefAt(cx, cy);
      if (ref?.kind === "vertex") return ref.p;
      const v = this.deps.viewer;
      const p = v.pickPlaced(cx, cy);
      const pp = p && this.placedPart(p.id);
      return (p && pp && v.pickPlacedMesh(cx, cy, p.id, pp.res.mesh!)?.point) || null;
    },
    planeAt: (cx, cy) => {
      const v = this.deps.viewer;
      const p = v.pickPlaced(cx, cy);
      const pp = p && this.placedPart(p.id);
      const hit = p && pp && v.pickPlacedMesh(cx, cy, p.id, pp.res.mesh!);
      if (!p || !pp || !hit || hit.tri < 0) return null;
      const mesh = pp.res.mesh!;
      const g = mesh.faceGroups.find((q) => hit.tri * 3 >= q.start && hit.tri * 3 < q.start + q.count);
      const f = g && pp.res.faces.find((q) => q.id === g.faceId);
      if (!g || !f?.planar) return null;
      const pts: V3[] = [];
      for (let k = g.start; k < g.start + g.count; k++) {
        const i = mesh.indices[k];
        pts.push(placePoint([mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]], pp.pos, pp.quat));
      }
      return { o: hit.point, n: rotateByQuat(pp.quat, f.n), pts };
    },
  };

  /** The part of a placement, as built, and where the view draws the placement. */
  private placedPart(inst: string): { res: BuildResult; pos: V3; quat: Quat; key: string } | null {
    const i = this.asm?.instances.find((q) => q.id === inst);
    const res = i && this.built.get(i.part)?.result;
    const pose = i && this.deps.viewer.placedPose(inst);
    return i && res?.mesh && pose ? { res, pos: pose.pos, quat: pose.quat as Quat, key: i.part } : null;
  }

  /** The points of an edge of a placed part, along the edge, in the coordinates of the assembly. */
  private edgeWorld(inst: string, edgeId: number): V3[] | null {
    const pp = this.placedPart(inst);
    const g = pp?.res.mesh!.edgeGroups.find((q) => q.edgeId === edgeId);
    if (!pp || !g) return null;
    const L = pp.res.mesh!.lines;
    const out: V3[] = [];
    for (let k = g.start; k < g.start + g.count; k++) {
      const p = placePoint([L[3 * k], L[3 * k + 1], L[3 * k + 2]], pp.pos, pp.quat);
      const last = out[out.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) > 1e-9) out.push(p);
    }
    return out;
  }

  /**
   * The corner, edge or face of a placed part under the pointer, nearest first in that order: a corner within 7
   * pixels, then an edge within 7 pixels, of the part under the pointer, if no face of the part lies in front.
   */
  private measureRefAt(cx: number, cy: number): MeasureRef | null {
    const v = this.deps.viewer;
    const p = v.pickPlaced(cx, cy);
    const pp = p && this.placedPart(p.id);
    if (!p || !pp) return null;
    const mesh = pp.res.mesh!;
    const hit = v.pickPlacedMesh(cx, cy, p.id, mesh);
    const r = v.dom.getBoundingClientRect();
    const toCam = v.viewDirection();
    const tol = 4 / v.pixelsPerUnit();
    // A point behind the face under the pointer is hidden.
    const seen = (q: V3) => !v.isClipped(q) && (!hit || (q[0] - hit.point[0]) * toCam[0] + (q[1] - hit.point[1]) * toCam[1] + (q[2] - hit.point[2]) * toCam[2] >= -tol);
    const screen = (q: V3): [number, number] => {
      const s = v.project(q);
      return [r.left + s[0], r.top + s[1]];
    };
    const corners: { q: V3; d: number }[] = [];
    for (const e of pp.res.edges) {
      if (e.seam) continue;
      for (const a of [e.a, e.b]) {
        const q = placePoint(a, pp.pos, pp.quat);
        const [sx, sy] = screen(q);
        const d = Math.hypot(sx - cx, sy - cy);
        if (d <= 7) corners.push({ q, d });
      }
    }
    corners.sort((a, b) => a.d - b.d);
    const corner = corners.find((c) => seen(c.q));
    if (corner) return { kind: "vertex", p: corner.q, inst: p.id };
    const seams = new Set(pp.res.edges.filter((e) => e.seam).map((e) => e.id));
    const L = mesh.lines;
    let best: { id: number; d: number } | null = null;
    for (const g of mesh.edgeGroups) {
      if (seams.has(g.edgeId)) continue;
      for (let k = g.start; k < g.start + g.count; k += 2) {
        const a = placePoint([L[3 * k], L[3 * k + 1], L[3 * k + 2]], pp.pos, pp.quat);
        const b = placePoint([L[3 * k + 3], L[3 * k + 4], L[3 * k + 5]], pp.pos, pp.quat);
        const [ax, ay] = screen(a);
        const [bx, by] = screen(b);
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, l2 > 0 ? ((cx - ax) * dx + (cy - ay) * dy) / l2 : 0));
        const d = Math.hypot(cx - (ax + t * dx), cy - (ay + t * dy));
        if (d < 7 && (!best || d < best.d) && seen([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])])) best = { id: g.edgeId, d };
      }
    }
    if (best) return { kind: "edge", id: best.id, inst: p.id };
    if (!hit || hit.tri < 0) return null;
    const g = mesh.faceGroups.find((q) => hit.tri * 3 >= q.start && hit.tri * 3 < q.start + q.count);
    return g ? { kind: "face", id: g.faceId, inst: p.id } : null;
  }

  /** The exact measure of picks on placed parts, from the kernel; the parts are built first if their caches were dropped. */
  private async measureRefs(refs: MeasureRef[]): Promise<MeasureReply> {
    const asm = this.asm!;
    const items = refs.map((ref) => {
      const pp = ref.inst ? this.placedPart(ref.inst) : null;
      if (!pp) throw new Error("The part is no longer shown");
      // The view's mesh may come from a helper kernel, whose ids differ from those of the main kernel's build: the
      // face or edge goes with a description by which the main kernel finds it.
      let like: MeasureRef["like"];
      if (ref.kind === "face") {
        const f = pp.res.faces.find((x) => x.id === ref.id);
        if (f) like = { type: f.type, c: f.c, size: f.area, n: f.n, r: f.axis?.r };
      } else if (ref.kind === "edge") {
        const e = pp.res.edges.find((x) => x.id === ref.id);
        if (e) like = { type: e.type, c: e.m, size: e.len };
      }
      return { key: pp.key, pos: pp.pos, quat: pp.quat, ref: like ? { ...ref, like } : ref };
    });
    for (const key of new Set(items.map((i) => i.key))) await this.deps.kernel.buildPartMain(key, asm.parts.find((p) => p.id === key)!.doc.features);
    return this.deps.kernel.asmMeasure(items);
  }

  /** Mirror: a click on a flat face mirrors the selected placement about the plane of the face. */
  private mirrorClick(ev: PointerEvent | MouseEvent): void {
    const hit = this.faceAt(ev);
    if (!hit) return;
    if (!hit.face.planar) return void this.deps.toast("Pick a flat face");
    const home = this.asm?.instances.find((i) => i.id === hit.inst);
    if (!home) return;
    const o = applyMat(matrixOf(home.pos, home.quat), hit.face.c as V3);
    const n = rotate(home.quat, hit.face.n as V3);
    const source = this.mirrorSource;
    this.setTool("move");
    if (source) this.mirrorPlacement(source, { o, n });
  }

  /** Pick Axis: a click on a round face makes the circular pattern of the form about the center line of the face. */
  private axisClick(ev: PointerEvent | MouseEvent): void {
    const hit = this.faceAt(ev);
    if (!hit) return;
    if (!hit.face.axis) return void this.deps.toast("Pick a round face, such as a hole or a pin");
    const asm = this.asm;
    const source = this.axisSource;
    const f = this.patternForm;
    this.setTool("move");
    if (!asm || !source) return;
    const { p, d } = hit.face.axis;
    const spec: PatternSpec = { kind: "circle", dir: [0, 0, 1], count: f.count, spacing: 0, angle: f.angle, axisOf: { inst: hit.inst, p: [...p] as V3, d: [...d] as V3 } };
    let made: AsmPattern | null = null;
    this.edit(() => (made = addPattern(asm, source, spec)));
    if (!made) return void this.deps.toast("The pattern needs between 2 and 500 places");
    this.solve(false);
    void this.rebuild();
    this.deps.toast(`${(made as AsmPattern).name}: the copies turn about the center line of the face and follow ${asm.instances.find((i) => i.id === hit.inst)?.name ?? "the part"}`, 4200);
  }

  /**
   * Mirror a placement about a plane: a mirrored placement that follows the source. A part that is its own mirror image
   * about a plane of its box is placed again in a turned place; a handed part gets a part of its own, the opposite hand,
   * made from the source part by Mirror and made again when the source part changes.
   */
  mirrorPlacement(srcId: string, plane: { o: V3; n: V3 }): void {
    const asm = this.asm;
    const src = asm?.instances.find((i) => i.id === srcId);
    if (!asm || !src) return;
    if (src.pattern) return void this.deps.toast("Mirror the source part of the pattern, not a copy", 3600);
    const positions = this.built.get(src.part)?.result.mesh?.positions;
    const sym = positions ? meshSymmetry(positions) : null;
    const part = asm.parts.find((p) => p.id === src.part);
    let made: AsmPattern | null = null;
    this.edit(() => {
      made = addPattern(asm, src.id, { kind: "mirror", dir: [0, 0, 1], count: 2, spacing: 0, plane, ...(sym && part ? { symmetric: { ...sym, stamp: featuresStamp(part.doc.features) } } : {}) });
    });
    if (!made) return void this.deps.toast("The mirror could not be made");
    this.solve(false);
    void this.rebuild();
    this.deps.toast(sym ? `Mirrored ${src.name}: the part is its own mirror image, so the same part is placed again` : `Mirrored ${src.name}: a part of the opposite hand was made`, 4200);
  }

  private orientClick(ev: PointerEvent | MouseEvent): void {
    const hit = this.faceAt(ev);
    if (!hit) return;
    if (!hit.face.planar) return void this.deps.toast("Pick a flat face");
    this.orientOn(hit.inst, hit.face);
    this.setTool("move");
  }

  /**
   * Lay the whole assembly on a flat face of one placed part: the face becomes the bottom, on the XY plane, the
   * assembly is centered over the origin, and the longer side runs along X. Every placed part takes the same turn
   * and the same shift, so the parts keep their places against each other and every mate still holds.
   */
  orientOn(instId: string, face: FaceMeta): void {
    const asm = this.asm;
    const home = asm?.instances.find((i) => i.id === instId);
    if (!asm || !home || !face.planar) return;
    const n = rotate(home.quat, face.n as V3);
    const down: V3 = [0, 0, -1];
    const dot = n[0] * down[0] + n[1] * down[1] + n[2] * down[2];
    const cross: V3 = [n[1] * down[2] - n[2] * down[1], n[2] * down[0] - n[0] * down[2], n[0] * down[1] - n[1] * down[0]];
    // The turn that takes the outward normal of the face to straight down (half a turn about X if the face looks straight up).
    let turn: Quat = dot > 1 - 1e-12 ? [0, 0, 0, 1] : dot < -1 + 1e-12 ? axisQuat([1, 0, 0], 180) : axisQuat(cross, (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI);
    const turned = (q: Quat) => asm.instances.map((i) => ({ ...i, pos: rotate(q, i.pos), quat: normQuat(mulQuat(q, i.quat)) }));
    const boxAfter = (q: Quat) => assemblyBox({ ...asm, instances: turned(q) }, this.boxOf);
    let box = boxAfter(turn);
    // The longer side along X.
    if (box && box.max[1] - box.min[1] > (box.max[0] - box.min[0]) * 1.001) {
      turn = normQuat(mulQuat(axisQuat([0, 0, 1], 90), turn));
      box = boxAfter(turn);
    }
    const onFace = rotate(turn, [0, 1, 2].map((a) => rotate(home.quat, face.c as V3)[a] + home.pos[a]) as V3);
    const shift: V3 = [box ? -(box.min[0] + box.max[0]) / 2 : 0, box ? -(box.min[1] + box.max[1]) / 2 : 0, -onFace[2]];
    const placed = turned(turn);
    this.edit(() => {
      asm.instances.forEach((i, k) => {
        i.pos = [placed[k].pos[0] + shift[0], placed[k].pos[1] + shift[1], placed[k].pos[2] + shift[2]];
        i.quat = placed[k].quat;
      });
    });
    this.solve(false);
    this.show();
    this.renderHistory();
    this.deps.viewer.fit();
    this.deps.toast("The assembly lies on the face that was clicked");
  }

  private mateClick(ev: PointerEvent | MouseEvent): void {
    const hit = this.faceAt(ev);
    if (!hit) return;
    const mode = this.mateMode;
    const gears = mode === "gears";
    if ((gears || mode === "hinge" || mode === "screw") && !hit.face.axis) return void this.deps.toast(MATE_ROUND[mode as "gears" | "hinge" | "screw"]);
    if (!hit.face.planar && !hit.face.axis) return void this.deps.toast("Pick a flat face, or a round face such as a hole or a pin");
    const copy = this.asm!.instances.find((i) => i.id === hit.inst);
    if (copy?.pattern) return void this.deps.toast(`${copy.name} is a copy in a pattern. Mate the source part, which the copies follow, or dissolve the copy first`, 4200);
    if (mode === "slider") return this.sliderClick(hit);
    if (!this.firstPick) {
      const inst = this.asm!.instances.find((i) => i.id === hit.inst)!;
      this.firstPick = hit;
      this.madeNote = null;
      // The panel of the Mate tool comes back for the new mate.
      if (this.selectedMate) {
        this.selectedMate = null;
        this.renderTree();
        this.renderInspector();
      }
      this.paintFaces();
      this.renderStatus();
      if (inst.fixed && !gears) this.deps.toast(`${inst.name} is fixed in place, so the other part will move`, 3200);
      return;
    }
    const first = this.firstPick;
    const why = first.inst === hit.inst ? "Pick the second face on a different part" : null;
    if (why) return void this.deps.toast(why);
    // A rack mate takes the pinion (round) and the rack (flat), in either order.
    if (mode === "rack" && !((first.face.axis && hit.face.planar) || (first.face.planar && hit.face.axis))) return void this.deps.toast("A rack mate takes a round face on the pinion and a flat face on the rack");
    this.firstPick = this.hoverFace = null;
    const [x, y] = mode === "rack" && first.face.planar ? [hit, first] : [first, hit];
    const problem = gears ? this.addGearMate(first.inst, first.face, hit.inst, hit.face) : mode === "faces" ? this.addMate(first.inst, first.face, hit.inst, hit.face) : this.addSpecialMate(mode, x.inst, x.face, y.inst, y.face);
    if (problem) this.deps.toast(problem, 4200);
  }

  /** The Slider tool takes four flat faces: one on each part, then a second one on each part. */
  private sliderClick(hit: { inst: string; face: FaceMeta }): void {
    const picks = this.slidePicks;
    if (!hit.face.planar) return void this.deps.toast("Pick a flat face");
    const step = picks.length;
    // The picks run: part A, part B, part A again, part B again.
    const part = step === 1 ? null : picks[step === 2 ? 0 : 1]?.inst;
    if (step === 1 && hit.inst === picks[0].inst) return void this.deps.toast("Pick the second face on a different part");
    if (part && hit.inst !== part) return void this.deps.toast(`Pick the face on ${this.asm!.instances.find((i) => i.id === part)?.name ?? "the same part"}`);
    if (step >= 2 && hit.face.id === picks[step - 2].face.id) return void this.deps.toast("Pick a different face from the first one on this part");
    this.madeNote = null;
    if (step < 3) {
      picks.push(hit);
      if (this.selectedMate) {
        this.selectedMate = null;
        this.renderTree();
        this.renderInspector();
      }
      this.paintFaces();
      this.renderStatus();
      return;
    }
    const [a1, b1, a2] = picks;
    this.slidePicks = [];
    this.hoverFace = null;
    const problem = this.addSpecialMate("slider", a1.inst, a1.face, b1.inst, b1.face, { second: { a: a2.face, b: hit.face } });
    if (problem) this.deps.toast(problem, 4200);
    this.paintFaces();
  }

  selectedInstance(): AsmInstance | undefined {
    return this.asm?.instances.find((i) => i.id === this.selected);
  }

  /** True for hardware from the library of the program (its screws, nuts, washers and pins). */
  private fromLibrary(part: AsmPart): boolean {
    return part.source !== undefined && HARDWARE.some((f) => f.standard === part.source);
  }

  /** True for a bought part of either kind: as marked, or else hardware from the library. */
  isPurchased(part: AsmPart): boolean {
    return part.purchased ?? this.fromLibrary(part);
  }

  /** True for hardware: the many small bought pieces (screws, nuts, inserts). */
  isHardware(part: AsmPart): boolean {
    return part.purchased === undefined ? this.fromLibrary(part) : part.purchased && !!part.hardware;
  }

  /**
   * True for a part that a section of a drawing leaves whole where its center line lies along the plane (ASME Y14.3):
   * hardware, and a part whose name or description calls it a pin, a shaft, a dowel, a key, a rod, an axle, a stud,
   * a spindle, a bolt, a screw, a nut, a washer or a rivet.
   */
  leftWhole(part: AsmPart): boolean {
    if (this.isPurchased(part) && this.isHardware(part)) return true;
    return /\b(pins?|shafts?|dowels?|keys?|rods?|axles?|studs?|spindles?|bolts?|screws?|nuts?|washers?|rivets?)\b/i.test(`${part.name} ${part.doc.description ?? ""}`);
  }

  /** The placements of a sub-assembly at any depth, of the hardware, or of the other purchased parts. */
  membersOf(groupId: string): AsmInstance[] {
    const asm = this.asm;
    if (!asm) return [];
    if (groupId === FOUND_SET) return asm.instances.filter((i) => this.found?.ids.has(i.id));
    if (!isBoughtSet(groupId)) return groupInstances(asm, groupId);
    const hardware = groupId === HARDWARE_SET;
    const parts = new Set(asm.parts.filter((p) => this.isPurchased(p) && this.isHardware(p) === hardware).map((p) => p.id));
    return asm.instances.filter((i) => parts.has(i.part));
  }

  /**
   * Mark the purchased parts by the rules (purchased.ts): all parts, or the parts named. A part the user marked by
   * hand keeps the mark. Returns the number of distinct parts taken as hardware and as other purchased parts. Not an undo step by
   * itself: the import that calls this is one.
   */
  findPurchased(partIds?: Set<string>): { hardware: number; other: number } {
    const asm = this.asm;
    const found = { hardware: 0, other: 0 };
    if (!asm) return found;
    const rules = purchaseRules();
    const uses = new Map<string, number>();
    for (const i of asm.instances) uses.set(i.part, (uses.get(i.part) ?? 0) + 1);
    for (const part of asm.parts) {
      if (partIds && !partIds.has(part.id)) continue;
      if (part.purchased !== undefined && part.purchasedBy === undefined) continue; // the user's own mark
      const box = this.built.get(part.id)?.result.bbox;
      const size = box ? [0, 1, 2].map((k) => box.max[k] - box.min[k]) : null;
      const verdict = purchasedKind(part.name, uses.get(part.id) ?? 0, size, rules, part.bodies);
      if (verdict) {
        part.purchased = true;
        part.hardware = verdict.hardware;
        part.purchasedBy = verdict.by;
        found[verdict.hardware ? "hardware" : "other"]++;
      } else {
        delete part.purchased;
        delete part.hardware;
        delete part.purchasedBy;
      }
    }
    return found;
  }

  /** Run the rules for purchased parts again on every part, as one undo step, with the prefixes given. */
  findPurchasedAgain(prefixes: string): void {
    localStorage.setItem(PREFIX_KEY, prefixes.trim());
    let found = { hardware: 0, other: 0 };
    this.edit(() => (found = this.findPurchased()));
    this.render();
    this.applySelection();
    this.deps.toast(`Found ${found.hardware} hardware part${found.hardware === 1 ? "" : "s"} and ${found.other} other purchased part${found.other === 1 ? "" : "s"} (distinct parts)`, 4200);
  }

  /** The placed parts drawn as selected: the selected part, or the parts of the selected sub-assembly. */
  private selectedIds(): string[] {
    if (this.selected) return [this.selected];
    if (this.multi) return this.multiMembers().filter((i) => !i.hidden).map((i) => i.id);
    return this.selectedGroup && this.asm ? this.membersOf(this.selectedGroup).filter((i) => !i.hidden).map((i) => i.id) : [];
  }

  // ---------- several rows selected; sub-assemblies made, dissolved, moved ----------

  /** True for a sub-assembly of the file (not the hardware set, the purchased set or the found set). */
  private isRealGroup(id: string | null): boolean {
    return !!id && !!this.asm?.groups?.some((g) => g.id === id);
  }

  /** Every placement in the rows of the multiple selection, once each. */
  private multiMembers(): AsmInstance[] {
    const asm = this.asm;
    if (!asm || !this.multi) return [];
    const ids = new Set(this.multi.parts);
    for (const g of this.multi.groups) if (this.isRealGroup(g)) for (const i of groupInstances(asm, g)) ids.add(i.id);
    return asm.instances.filter((i) => ids.has(i.id));
  }

  /** Take rows that are gone (after an undo) out of the multiple selection. */
  private pruneMulti(): void {
    const asm = this.asm;
    if (!asm || !this.multi) return;
    for (const id of [...this.multi.parts]) if (!asm.instances.some((i) => i.id === id)) this.multi.parts.delete(id);
    for (const id of [...this.multi.groups]) if (!this.isRealGroup(id)) this.multi.groups.delete(id);
    if (!this.multi.parts.size && !this.multi.groups.size) this.multi = null;
  }

  /** True if the row is among the rows selected. */
  inSelection(row: AsmRow): boolean {
    return this.selectedRows().some((r) => ("part" in r && "part" in row && r.part === row.part) || ("group" in r && "group" in row && r.group === row.group));
  }
  get selectedRowCount(): number {
    return this.selectedRows().length;
  }

  /** The rows selected: the rows of the multiple selection, or the one part or sub-assembly selected. */
  private selectedRows(): AsmRow[] {
    if (this.multi) return [...[...this.multi.groups].map((group) => ({ group })), ...[...this.multi.parts].map((part) => ({ part }))];
    if (this.selected) return [{ part: this.selected }];
    return this.isRealGroup(this.selectedGroup) ? [{ group: this.selectedGroup! }] : [];
  }

  /** The parts the move or turn handle moves as one unit, with the part that carries the handle; null for a single part. */
  private moveUnit(): { anchor: AsmInstance; members: AsmInstance[] } | null {
    if (!this.asm || this.selected) return null;
    const members = this.multi ? this.multiMembers() : this.isRealGroup(this.selectedGroup) ? this.membersOf(this.selectedGroup!) : [];
    const anchor = members.find((i) => !i.hidden);
    return anchor ? { anchor, members } : null;
  }

  /** Select several rows of the parts list. One row alone is an ordinary selection. */
  private setMulti(parts: Set<string>, groups: Set<string>): void {
    if (parts.size + groups.size === 0) return this.select(null);
    if (parts.size + groups.size === 1) return groups.size ? this.selectGroup([...groups][0]) : this.select([...parts][0]);
    this.selected = null;
    this.selectedGroup = null;
    this.selectedMate = null;
    this.showBom = false;
    this.listReport = null;
    this.showHardware = false;
    this.showShapes = false;
    this.multi = { parts, groups };
    this.applySelection();
    this.render();
  }

  /** The click on a row of the parts list: Cmd or Ctrl adds or takes out a row, Shift selects a range, a plain click selects the row alone. */
  private rowClick(ev: MouseEvent, kind: "part" | "group", id: string): void {
    const key = `${kind === "part" ? "p" : "g"}:${id}`;
    const anchor = this.rowAnchor;
    this.rowAnchor = key;
    const add = ev.metaKey || ev.ctrlKey;
    if (!add && !ev.shiftKey) {
      if (kind === "part") this.select(id === this.selected ? null : id);
      else this.selectGroup(id);
      return;
    }
    const parts = new Set<string>();
    const groups = new Set<string>();
    const rows = this.selectedRows();
    for (const r of rows) "part" in r ? parts.add(r.part) : groups.add(r.group);
    if (ev.shiftKey) {
      // The rows from the one clicked last to this one, in the order of the list on screen.
      const order = [...document.querySelectorAll<HTMLElement>("#tree .row[data-id], #tree .row[data-group]")]
        .filter((r) => !r.classList.contains("bought"))
        .map((r) => (r.dataset.group ? `g:${r.dataset.group}` : `p:${r.dataset.id}`));
      const from = order.indexOf(anchor ?? (rows.length ? (("part" in rows[0] ? `p:${rows[0].part}` : `g:${(rows[0] as { group: string }).group}`)) : key));
      const to = order.indexOf(key);
      if (from >= 0 && to >= 0) {
        parts.clear();
        groups.clear();
        for (const k of order.slice(Math.min(from, to), Math.max(from, to) + 1)) (k[0] === "g" ? groups : parts).add(k.slice(2));
      }
      this.rowAnchor = anchor ?? key;
    } else {
      const set = kind === "part" ? parts : groups;
      if (!set.delete(id)) set.add(id);
    }
    this.setMulti(parts, groups);
  }

  /** Put the selected rows under a new sub-assembly, as one undo step, and select the new sub-assembly. */
  makeSubassembly(rows: AsmRow[] = this.selectedRows()): void {
    const asm = this.asm;
    if (!asm || !rows.length) return;
    let made: string | null = null;
    this.edit(() => (made = makeGroup(asm, rows, newId("g"))));
    if (!made) return;
    // The list opens down to the new line.
    for (let g = asm.groups!.find((q) => q.id === made)?.parent; g !== undefined; g = asm.groups!.find((q) => q.id === g)?.parent) this.openSubs.add(g);
    this.selectGroup(made);
  }

  /** Dissolve a sub-assembly, as one undo step: what it holds moves up one level. */
  dissolveSubassembly(groupId: string): void {
    const asm = this.asm;
    if (!asm || !this.isRealGroup(groupId)) return;
    this.edit(() => dissolveGroup(asm, groupId));
    this.openSubs.delete(groupId);
    this.multi?.groups.delete(groupId);
    this.pruneMulti();
    if (this.selectedGroup === groupId) this.selectedGroup = null;
    this.applySelection();
    this.render();
  }

  /** Move rows into a sub-assembly, or to the top (undefined), as one undo step. */
  moveRowsInto(rows: AsmRow[], target: string | undefined): void {
    const asm = this.asm;
    if (!asm || !canMoveInto(asm, rows, target)) return;
    if (!rowsToMove(asm, rows, target).length) return;
    this.edit(() => moveRows(asm, rows, target));
    if (target !== undefined) this.openSubs.add(target);
    if (this.selectedGroup && !isVirtualSet(this.selectedGroup) && !asm.groups?.some((g) => g.id === this.selectedGroup)) this.selectedGroup = null;
    this.pruneMulti();
    this.applySelection();
    this.render();
  }

  /** A row of the parts list is picked up: the rows of the multiple selection go with it if it is one of them. */
  private dragStartRow(ev: DragEvent, row: AsmRow): void {
    const inMulti = this.multi && ("part" in row ? this.multi.parts.has(row.part) : this.multi.groups.has(row.group));
    this.dragRows = inMulti ? this.selectedRows() : [row];
    ev.dataTransfer?.setData("text/plain", "mill-row");
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
  }

  private dragEndRow(): void {
    this.dragRows = null;
    for (const el of document.querySelectorAll(".drop")) el.classList.remove("drop");
  }

  /** The rows dragged may go into the sub-assembly (undefined: the top) when the pointer is over its line. */
  private dragOverTarget(ev: DragEvent, target: string | undefined): void {
    if (!this.asm || !this.dragRows || !rowsToMove(this.asm, this.dragRows, target).length) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
    (ev.currentTarget as HTMLElement).classList.add("drop");
  }

  private dropOn(ev: DragEvent, target: string | undefined): void {
    ev.preventDefault();
    const rows = this.dragRows;
    this.dragEndRow();
    if (rows) this.moveRowsInto(rows, target);
  }

  /** The assembly name and the heading of the list take rows out of their sub-assemblies, to the top. */
  private topTargets(): void {
    for (const el of [$("docname"), document.querySelector<HTMLElement>("#left .panel-title")!]) {
      el.ondragover = (ev) => {
        if (this.active) this.dragOverTarget(ev, undefined);
      };
      el.ondragleave = () => el.classList.remove("drop");
      el.ondrop = (ev) => {
        if (this.active && this.dragRows) this.dropOn(ev, undefined);
      };
      el.oncontextmenu = (ev) => {
        if (!this.active || (ev.target as HTMLElement).closest(".row")) return;
        ev.preventDefault();
        this.deps.listMenu(ev.clientX, ev.clientY);
      };
    }
  }

  /** Select a sub-assembly as a whole, or none. */
  selectGroup(id: string | null): void {
    this.multi = null;
    this.selectedGroup = id && (isBoughtSet(id) || (id === FOUND_SET && !!this.found) || this.asm?.groups?.some((g) => g.id === id)) ? id : null;
    if (this.selectedGroup) {
      this.selected = null;
      this.selectedMate = null;
      this.showBom = false;
      this.listReport = null;
      this.showHardware = false;
      this.showShapes = false;
    }
    this.applySelection();
    this.render();
  }

  /**
   * Give every part of a sub-assembly one material or one finish, as one undo step. Both belong to the part, so a
   * placement of the same part outside the sub-assembly changes too.
   */
  setGroupLook(groupId: string, change: PartLookChange): void {
    this.setPartsLook(this.membersOf(groupId).map((i) => i.part), change);
  }

  /**
   * Give parts one material, finish or Render color, as one undo step (null takes the material or the color away).
   * Each belongs to the part, so every placement of the part changes, and a linked part file is written on save.
   */
  setPartsLook(partIds: Iterable<string>, change: PartLookChange): void {
    const asm = this.asm;
    if (!asm) return;
    const parts = new Set(partIds);
    if (!parts.size) return;
    this.edit(() => {
      for (const part of asm.parts) {
        if (!parts.has(part.id)) continue;
        // A part document is replaced, never changed in place: the undo steps hold the documents by reference.
        const doc = { ...part.doc };
        if (change.material !== undefined) doc.material = change.material ?? undefined;
        if (change.finish !== undefined) doc.finish = change.finish === "machined" ? undefined : change.finish;
        if (change.color !== undefined) doc.color = change.color ?? undefined;
        part.doc = doc;
      }
    });
    this.show();
    this.render();
  }

  /** The parts whose look the Render panel sets: those of the selection, each once, and a name for them. */
  lookTarget(): { label: string; parts: AsmPart[] } | null {
    const asm = this.asm;
    if (!asm) return null;
    const ids = new Set(this.selectedIds().map((id) => asm.instances.find((i) => i.id === id)?.part).filter((p): p is string => !!p));
    const parts = asm.parts.filter((p) => ids.has(p.id));
    if (!parts.length) return null;
    const group = !this.selected && this.selectedGroup ? asm.groups?.find((g) => g.id === this.selectedGroup)?.name : undefined;
    return { label: parts.length === 1 ? parts[0].name : group ? `${group} (${parts.length} parts)` : `${parts.length} parts`, parts };
  }

  select(id: string | null): void {
    this.multi = null;
    this.selected = id;
    this.selectedGroup = null;
    if (id) {
      this.dropPrint();
      this.selectedMate = null;
      this.showBom = false;
      this.listReport = null;
      this.showHardware = false;
      this.showShapes = false;
    }
    this.applySelection();
    this.render();
  }

  // ---------- edits and undo ----------

  private edit(fn: () => void): void {
    if (!this.asm) return;
    this.checkpoint();
    fn();
    this.deps.changed();
  }

  /** The assembly as it is now becomes one undo step, before a change that follows (edit, or the Claude box). */
  private checkpoint(): void {
    if (!this.asm) return;
    this.undoStack.push(this.snap());
    this.dirty = true;
    // At most 100 steps, and at most about 400 MB of them: one step of an assembly of half a million placed parts is about 90 MB.
    if (this.undoStack.length > 100) this.undoStack.shift();
    while (this.undoStack.length > 1 && this.undoStack.reduce((n, t) => n + t.length, 0) > 4e8) this.undoStack.shift();
    this.redoStack = [];
    this.clearChecks();
    if (this.explode > 0) {
      // A change is made on the assembled parts: the exploded view closes first.
      this.explode = 0;
      for (const i of this.asm.instances) this.deps.viewer.movePlaced(i.id, i.pos, i.quat);
    }
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private restore(from: string[], to: string[]): void {
    if (!this.asm || !from.length) return;
    to.push(this.snap());
    this.clearChecks();
    this.dirty = true;
    this.asm = this.unsnap(from.pop()!);
    if (!this.selectedInstance()) this.selected = null;
    if (!this.asm!.groups?.some((g) => g.id === this.selectedGroup)) this.selectedGroup = null;
    if (!this.asm!.mates?.some((m) => m.id === this.selectedMate)) this.selectedMate = null;
    this.pruneMulti();
    this.deps.changed();
    void this.rebuild();
  }
  undo(): void {
    this.restore(this.undoStack, this.redoStack);
  }

  /** The assembly as it is now, to come back to with `rewindTo` (the Quick Tutorial starts a step over this way). */
  keepPoint(): string | null {
    return this.asm ? this.snap() : null;
  }

  /** Put the assembly back as it was at a point kept with `keepPoint`, as one undo step; nothing happens if the assembly has not changed. */
  async rewindTo(point: string): Promise<void> {
    if (!this.asm || this.snap() === point) return;
    this.checkpoint();
    this.asm = this.unsnap(point);
    if (!this.selectedInstance()) this.selected = null;
    if (!this.asm!.groups?.some((g) => g.id === this.selectedGroup)) this.selectedGroup = null;
    if (!this.asm!.mates?.some((m) => m.id === this.selectedMate)) this.selectedMate = null;
    this.pruneMulti();
    this.deps.changed();
    await this.rebuild();
  }

  /** Take the results of the checks out of the panel, so that a check can be seen again. */
  forgetChecks(): void {
    this.clearChecks();
    this.render();
  }
  redo(): void {
    this.restore(this.redoStack, this.undoStack);
  }

  /** The move or turn handle was dragged: one undo step for the whole drag. */
  private dragged(id: string, pos: V3, quat: Quat, done: boolean): void {
    const inst = this.asm?.instances.find((i) => i.id === id);
    if (!inst || !this.asm) return;
    const unit = this.moveUnit();
    const group = unit && unit.anchor.id === id ? unit.members : null;
    if (this.dragStart === null) {
      this.dragStart = this.snap();
      this.moveBase = group ? new Map(group.map((i) => [i.id, { pos: [...i.pos] as V3, quat: [...i.quat] as Quat }])) : null;
    }
    this.clearChecks();
    inst.pos = pos.map((v) => +v.toFixed(6)) as V3;
    inst.quat = quat;
    const base = this.moveBase;
    if (group && base) {
      // The other parts take the same move or turn as the part that carries the handle: one rigid unit.
      const b0 = base.get(id)!;
      const turn = normQuat(mulQuat(quat, [-b0.quat[0], -b0.quat[1], -b0.quat[2], b0.quat[3]]));
      for (const i of group) {
        const b = base.get(i.id);
        if (i.id === id || !b) continue;
        const d = rotate(turn, [b.pos[0] - b0.pos[0], b.pos[1] - b0.pos[1], b.pos[2] - b0.pos[2]]);
        i.pos = [pos[0] + d[0], pos[1] + d[1], pos[2] + d[2]].map((v) => +v.toFixed(6)) as V3;
        i.quat = normQuat(mulQuat(turn, b.quat));
      }
    }
    // The unit stays whole: while the mates are solved its parts count as fixed, so the parts mated to them follow.
    const solveHeld = (): void => {
      const held = group ? group.filter((i) => !i.fixed) : [];
      for (const i of held) i.fixed = true;
      try {
        this.solve(false, id);
      } finally {
        for (const i of held) delete i.fixed;
      }
    };
    if (!done && (this.asm.mates?.length || this.asm.patterns?.length)) {
      // While the part is dragged the mates are solved at every step, so mated parts are seen to hold together.
      solveHeld();
      for (const i of this.asm.instances) this.deps.viewer.movePlaced(i.id, i.pos, i.quat);
    }
    if (done) {
      // The mates pull the part back where the drag broke them; the free motion of the drag stays.
      solveHeld();
      this.moveBase = null;
      for (const i of this.asm.instances) this.deps.viewer.movePlaced(i.id, i.pos, i.quat);
      this.renderTree();
      if (this.snap() !== this.dragStart) {
        this.dirty = true;
        this.undoStack.push(this.dragStart);
        this.redoStack = [];
        this.deps.changed();
      }
      this.dragStart = null;
    }
    this.renderInspector();
    this.renderInfo();
    if (done) this.renderHistory();
  }

  // ---------- tools ----------

  /** Add a part document, placed beside what is already there, and select the new part. */
  async addDocument(doc: PartDocument, source?: string, path?: string): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    if (path && doc.format === "mill-part") this.linkSeen.set(path, JSON.stringify(doc));
    let inst!: AsmInstance;
    this.edit(() => (inst = addPart(asm, doc, { source, path })));
    await this.place(inst);
  }

  /**
   * Add a file the user chose: a Mill part, or a STEP file. A STEP file with one solid becomes one part; a STEP
   * file with several solids (an assembly from another program) becomes one part per solid, each in its place.
   * `props` gives a part read from a STEP file of one solid its vendor and part number (a part bought by number).
   */
  async addFile(name: string, text: string, path?: string, props?: { vendor: string; number: string }): Promise<void> {
    try {
      // An IGES file is turned into STEP text by the native kernel, and comes in as a STEP file does.
      if (isIges(name, text)) {
        text = await this.deps.kernel.igesToSTEP(text);
        name = stepNameOfIges(name);
        path = undefined;
      }
      // A flat drawing is not a part yet: File > Open makes a profile from the outlines, to extrude into a part.
      if (outlineKind(name, text.slice(0, 4000))) return void this.deps.toast(`${name} holds flat outlines and no solid. Open the file with File > Open to make a part from the outlines, then add that part here`, 7000);
      const base = name.replace(/\.[^.]+$/, "");
      if (/\.(step|stp)$/i.test(name) || text.trimStart().startsWith("ISO-10303-21")) {
        // The WebAssembly kernel has 4 GB of memory in all; the native kernel of the desktop app has no such ceiling.
        if (!this.deps.kernel.native && text.length > 30e6) throw new Error("This STEP file is too large for the built-in kernel (limit 30 MB). The desktop app with the native kernel has no limit");
        const read = await this.readStep(name, text.length, () => this.deps.kernel.splitSTEP(text));
        if (!read || !this.asm) return;
        if (read.split.places.length > 1) return void (await this.placeSplit(name, read.split, read.split.names?.solids ?? stepSolids(text), read.split.names?.tree ?? stepTree(text), read.lap));
        const doc = stepPart(base, text);
        if (props) Object.assign(doc, { vendor: props.vendor, drawing: { ...doc.drawing, number: props.number } });
        await this.addDocument(doc, name, path);
      } else {
        const doc = JSON.parse(text);
        if (doc?.format === "mill-assembly") throw new Error("An assembly cannot be added to an assembly yet. Add the parts one by one");
        if (doc?.format !== "mill-part") throw new Error(`${name} is not a Mill part or a STEP file`);
        const bad = partProblem(doc);
        if (bad) throw new Error(`${name}: ${bad}`);
        await this.addDocument(doc as PartDocument, name, path);
      }
      this.deps.toast(`Added ${name}`);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    }
  }

  /**
   * Add a STEP file that the kernel reads from disk (desktop app). A file of any size can be read this way. The
   * geometry of the parts goes to the geometry cache of the computer, and the parts name the geometry there.
   */
  async addStepFile(name: string, path: string, bytes: number): Promise<void> {
    try {
      const read = await this.readStep(name, bytes, () => this.deps.kernel.splitSTEPFile(path));
      if (!read || !this.asm) return;
      const split = read.split as SplitStep;
      await this.placeSplit(name, split, split.names?.solids ?? [], split.names?.tree ?? null, read.lap, path);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 6000);
    }
  }

  /** The parts the Claude box selected, and the request that found them. */
  private found: { ids: Set<string>; label: string } | null = null;

  /** The parts whose feature lists went to Claude with the last request, by name in lower case, as Claude saw them. */
  private askedParts = new Map<string, { id: string; doc: PartDocument; kept: Map<string, unknown> }>();

  /** What the Claude box tells Claude about the assembly (asmassist.ts), with the feature lists of the parts. */
  assistSummary(request = ""): string {
    const asm = this.asm!;
    const { facts } = this.partFacts();
    const groups = asm.groups ?? [];
    const index = new Map(groups.map((g, k) => [g.id, k]));
    const inside = groups.map(() => 0);
    for (const i of asm.instances) for (let g = i.group !== undefined ? index.get(i.group) : undefined; g !== undefined; g = groups[g].parent !== undefined ? index.get(groups[g].parent!) : undefined) inside[g]++;
    const groupFacts: GroupFacts[] = groups.map((g, k) => ({ name: g.name, parent: g.parent !== undefined ? (index.get(g.parent) ?? null) : null, inside: inside[k] }));
    const chosen = new Set(this.selectedIds());
    const partName = new Map(asm.parts.map((p) => [p.id, p.name]));
    const placements: PlacementFacts[] = asm.instances.map((i) => ({ name: i.name, part: partName.get(i.part) ?? "", box: this.placedBoxOf(i), hidden: !!i.hidden, selected: chosen.has(i.id) }));
    const summary = assemblySummary(asm.name || "Assembly", [...facts.values()], groupFacts, asm.instances.filter((i) => i.hidden).length, placements);
    const details = this.partDetailsText(request, facts, chosen);
    return details ? `${summary}\n\n${details}` : summary;
  }

  /**
   * The feature lists of the parts for changePart: the selected parts first, then the parts the request names, then
   * the made parts and the other purchased parts. Hardware goes only when selected or named.
   */
  private partDetailsText(request: string, facts: Map<string, PartFacts>, chosen: Set<string>): string {
    const asm = this.asm!;
    this.askedParts = new Map();
    const low = request.toLowerCase();
    const placed = new Map<string, AsmInstance[]>();
    for (const i of asm.instances) placed.set(i.part, [...(placed.get(i.part) ?? []), i]);
    const selected = new Set(asm.instances.filter((i) => chosen.has(i.id)).map((i) => i.part));
    const named = (p: AsmPart): boolean => {
      const n = p.name.toLowerCase().replace(/\s*\(\d+\)$/, "");
      return n.length >= 2 && low.includes(n);
    };
    const rank = (p: AsmPart): number => (selected.has(p.id) ? 0 : named(p) ? 1 : facts.get(p.id)?.kind === "made" ? 2 : facts.get(p.id)?.kind === "purchased" ? 3 : 4);
    const order = asm.parts
      .map((p, k) => ({ p, k, r: rank(p) }))
      .filter((e) => e.r < 4 && placed.has(e.p.id))
      .sort((a, b) => a.r - b.r || a.k - b.k);
    const seen = new Map<string, { id: string; doc: PartDocument; kept: Map<string, unknown> }>();
    const { text, shown } = partDetails(
      order.map(({ p }) => ({
        name: p.name,
        detail: () => {
          const d = describeDoc(p.doc);
          seen.set(p.name.toLowerCase(), { id: p.id, doc: p.doc, kept: d.kept });
          return { name: p.name, kind: facts.get(p.id)?.kind ?? "made", text: d.text, box: this.boxOf(p.id), placements: placed.get(p.id)!.map((i) => ({ name: i.name, pos: i.pos, quat: i.quat })) };
        },
      })),
    );
    for (const name of shown) {
      const e = seen.get(name.toLowerCase());
      if (e) this.askedParts.set(name.toLowerCase(), e);
    }
    return text;
  }

  /**
   * Build the parts that the changePart actions of an answer change, before any action is done, and fill in the new
   * document of each. Returns the problems for Claude to correct, or null when every changed part builds.
   */
  async checkPartChanges(reply: AsmReply, status?: (text: string) => void): Promise<string | null> {
    const asm = this.asm;
    if (!asm) return null;
    const problems: string[] = [];
    const once = new Set<string>();
    for (const a of reply.actions) {
      if (a.do !== "changePart") continue;
      const seen = this.askedParts.get(a.part.trim().toLowerCase());
      const part = seen && asm.parts.find((p) => p.id === seen.id);
      if (!seen || !part) {
        problems.push(`changePart: no part named "${a.part}" among the feature lists given`);
        continue;
      }
      if (once.has(part.id)) {
        problems.push(`changePart: give one changePart for ${part.name}, with all the changes`);
        continue;
      }
      once.add(part.id);
      const at = a.placement?.trim().toLowerCase();
      if (at !== undefined && !asm.instances.some((i) => i.part === part.id && i.name.toLowerCase() === at)) {
        problems.push(`changePart of ${part.name}: the part has no placement named "${a.placement}"`);
        continue;
      }
      status?.(`Building ${part.name}`);
      const checked = await checkFeatures(a.features, seen.doc, seen.kept, (fs) => this.deps.kernel.buildPart(part.id, fs));
      if (typeof checked === "string") {
        problems.push(`changePart of ${part.name}: ${checked}`);
        continue;
      }
      a.doc = { ...seen.doc, features: checked.features };
      if (a.params) a.doc.params = a.params;
      a.from = seen.doc;
      a.partId = part.id;
    }
    return problems.length ? problems.join("\n") : null;
  }

  /** The box around a placed part, in the assembly (as assembled, not exploded); null before the part is built. */
  private placedBoxOf(inst: AsmInstance): Box | null {
    const b = this.boxOf(inst.part);
    return b ? placedBox(b, inst) : null;
  }

  /** The facts of each distinct part for the summary and the rules, and a counter of placements. */
  private partFacts(): { facts: Map<string, PartFacts> } {
    const asm = this.asm!;
    const placed = new Map<string, number>();
    for (const i of asm.instances) placed.set(i.part, (placed.get(i.part) ?? 0) + 1);
    const facts = new Map<string, PartFacts>();
    for (const p of asm.parts) {
      const box = this.built.get(p.id)?.result.bbox;
      facts.set(p.id, {
        id: p.id,
        name: p.name,
        placed: placed.get(p.id) ?? 0,
        material: p.doc.material?.name ?? null,
        finish: p.doc.finish ?? null,
        kind: this.isPurchased(p) ? (this.isHardware(p) ? "hardware" : "purchased") : "made",
        size: box ? ([0, 1, 2].map((k) => box.max[k] - box.min[k]) as [number, number, number]) : null,
      });
    }
    return { facts };
  }

  /** The placements that a rule set of the Claude box picks. `made` holds the placements made earlier in the same answer. */
  private placementsWhere(where: Where, facts: Map<string, PartFacts>, made: Set<string> = new Set()): AsmInstance[] {
    let out = this.partsWhere(where, facts);
    const name = textMatch(where.placement);
    if (name) out = out.filter((i) => name(i.name));
    if (where.selected) {
      const chosen = new Set(this.selectedIds());
      out = out.filter((i) => chosen.has(i.id));
    }
    if (where.new) out = out.filter((i) => made.has(i.id));
    return out;
  }

  /** The placements whose part, or sub-assembly, meets the rules. */
  private partsWhere(where: Where, facts: Map<string, PartFacts>): AsmInstance[] {
    const asm = this.asm!;
    const test = matcher(where);
    if (!where.group) {
      const pass = new Set([...facts.values()].filter((p) => test(p, () => [])).map((p) => p.id));
      return asm.instances.filter((i) => pass.has(i.part));
    }
    const byId = new Map((asm.groups ?? []).map((g) => [g.id, g]));
    const names = new Map<string, string[]>();
    const chain = (gid: string | undefined): string[] => {
      if (gid === undefined) return [];
      let got = names.get(gid);
      if (!got) {
        const g = byId.get(gid);
        got = g ? [g.name, ...chain(g.parent)] : [];
        names.set(gid, got);
      }
      return got;
    };
    return asm.instances.filter((i) => test(facts.get(i.part)!, () => chain(i.group)));
  }

  /**
   * Apply the actions of the Claude box, as one undo step. Returns the short line the box shows (what was done, with
   * the counts, masses and hole checks Mill works out) and the full text behind the arrow (the note of Claude, the
   * reports of Mill and a line for each action that could not be done). A part added by the answer is built before
   * the next action, so that the actions after can place the part by its box.
   */
  async applyAssist(reply: AsmReply, request: string): Promise<{ brief: string; detail: string }> {
    const asm = this.asm;
    if (!asm) return { brief: firstSentence(reply.note), detail: reply.note };
    let { facts } = this.partFacts();
    const notes: string[] = [];
    // For the short line: the placements each kind of change touched, and the short results, in the order done.
    const order: string[] = [];
    const touched = new Map<string, Map<string, string>>();
    const did = (verb: string, list: AsmInstance[]): void => {
      let m = touched.get(verb);
      if (!m) {
        touched.set(verb, (m = new Map()));
        order.push(verb);
      }
      for (const i of list) m.set(i.id, i.name);
    };
    const told = (text: string): void => {
      order.push(`=${text}`);
    };
    // A label of Claude inside the line: "The plates" reads "the plates"; "M3 screws" stays.
    const inLine = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
    let failed = 0;
    const fail = (text: string): void => {
      notes.push(text);
      failed++;
    };
    let select: AsmInstance[] | null = null;
    // The placements made by this answer, for the rule "new" and for the selection at the end.
    const made = new Set<string>();
    let added = 0;
    const changing = reply.actions.some((a) => !["count", "mass", "holes", "select"].includes(a.do));
    // The part documents as the answer found them, to tell a part the user changed while Claude worked.
    const before = new Map(asm.parts.map((p) => [p.id, p.doc]));
    if (changing) this.checkpoint();
    const pick = (w: Where): AsmInstance[] => this.placementsWhere(w, facts, made);
    const boxOfSet = (list: AsmInstance[]) => boxOfAll(list.map((i) => this.placedBoxOf(i)));
    const shift = (list: AsmInstance[], d: V3): void => {
      for (const i of list) i.pos = [0, 1, 2].map((k) => +(i.pos[k] + d[k]).toFixed(6)) as V3;
    };
    const room = (n: number): boolean => {
      if (added + n <= MOST_NEW) return true;
      fail(`One request adds at most ${MOST_NEW.toLocaleString("en-US")} placements; the ${n.toLocaleString("en-US")} asked for were not added.`);
      return false;
    };
    for (const a of reply.actions) {
      if (this.asm !== asm) break; // the assembly was closed while a part was built
      if (a.do === "showAll") {
        for (const i of asm.instances) delete i.hidden;
        did("showAll", []);
        continue;
      }
      if (a.do === "dissolve") {
        const want = a.group.trim().toLowerCase();
        const named = (asm.groups ?? []).filter((g) => g.name.toLowerCase() === want);
        const found = named.length ? named : (asm.groups ?? []).filter((g) => g.name.toLowerCase().includes(want));
        if (found.length !== 1) {
          fail(found.length ? `More than one sub-assembly has ${a.group} in the name.` : `No sub-assembly is named ${a.group}.`);
          continue;
        }
        const inside = this.membersOf(found[0].id);
        dissolveGroup(asm, found[0].id);
        this.openSubs.delete(found[0].id);
        did("dissolved", inside);
        continue;
      }
      if (a.do === "addFile") {
        const file = a.path.trim();
        const name = a.name?.trim() || file.split(/[\\/]/).pop() || file;
        if (!this.deps.chooseStep) {
          fail(`Adding ${name} from a file works in the desktop app.`);
          continue;
        }
        if (!/\.(step|stp)$/i.test(file)) {
          fail(`${name} is not a STEP file (.step or .stp).`);
          continue;
        }
        let list: AsmInstance[] = [];
        try {
          const read = await this.readStep(name, 0, () => this.deps.kernel.splitSTEPFile(file));
          if (!read || this.asm !== asm) break;
          const split = read.split as SplitStep;
          if (!room(split.places.length)) continue;
          const others = asm.instances.slice();
          list = await this.placeSplit(name, split, split.names?.solids ?? [], split.names?.tree ?? null, read.lap, file, true);
          if (this.asm !== asm) break;
          // The file keeps the places of the parts relative to each other; the whole file moves clear of the parts there before.
          const box = boxOfSet(list);
          if (others.length && box) shift(list, freeSpot({ ...asm, instances: others }, this.boxOf, box).map((v) => Math.round(v)) as V3);
        } catch (err) {
          this.deps.toast("");
          fail(`Mill could not read ${name}: ${String((err as Error)?.message ?? err).replace(/\.$/, "")}.`);
          continue;
        }
        for (const i of list) made.add(i.id);
        added += list.length;
        if (list.length) did("added", list);
        else fail(`${name} holds no solids.`);
        facts = this.partFacts().facts;
        continue;
      }
      if (a.do === "changePart") {
        // The part as Claude saw it: a part the user changed meanwhile is left as the user made it.
        const part = a.partId ? asm.parts.find((p) => p.id === a.partId) : undefined;
        if (!part || !a.doc || before.get(part.id) !== a.from) {
          fail(`${a.part} changed while Claude was working, so Claude's change to ${a.part} was not made. Send the request again.`);
          continue;
        }
        // A name no other part has (`self` may keep its own).
        const freeName = (base: string, self?: AsmPart): string => {
          const names = new Set(asm.parts.filter((p) => p !== self).map((p) => p.name));
          let name = base;
          for (let n = 2; names.has(name); n++) name = `${base} (${n})`;
          return name;
        };
        let target = part;
        const at = a.placement?.trim().toLowerCase();
        const inst = at !== undefined ? asm.instances.find((i) => i.part === part.id && i.name.toLowerCase() === at) : undefined;
        if (inst && asm.instances.some((i) => i.part === part.id && i !== inst)) {
          // One placement changes alone: the placement gets a part of its own. A linked file stays with the first part.
          const { path: _linked, ...rest } = part;
          target = { ...rest, id: newId("pt"), name: freeName(a.name?.trim() || part.name), doc: part.doc };
          asm.parts.push(target);
          inst.part = target.id;
          inst.name = `${target.name}:1`;
        }
        // A part document is replaced, never changed in place: the undo steps hold the documents by reference. The
        // material and the finish stay as they are now (an action before in this answer may have set them).
        target.doc = { ...part.doc, features: a.doc.features, name: target.name };
        if (a.params) target.doc.params = a.params;
        if (target === part && a.name?.trim()) renamePart(asm, part.id, freeName(a.name.trim(), part));
        told(`${target.name} changed`);
        await this.rebuild();
        if (this.asm !== asm) break;
        facts = this.partFacts().facts;
        continue;
      }
      if (a.do === "add" || a.do === "addHardware") {
        let doc: PartDocument;
        let source: string;
        try {
          if (a.do === "add") {
            doc = shapeDoc(a.shape, a.sizes ?? {});
            if (a.name) doc = { ...doc, name: a.name };
            source = "Shapes";
          } else {
            const family = HARDWARE.find((f) => f.kind === a.kind);
            if (!family) throw new Error(`Mill has no hardware of the kind ${a.kind}`);
            doc = hardwareDoc(family.kind, a.size, a.length);
            source = family.standard;
          }
        } catch (err) {
          fail(`${String((err as Error).message ?? err).replace(/\.$/, "")}.`);
          continue;
        }
        if (!room(1)) continue;
        const inst = addPart(asm, doc, { source });
        made.add(inst.id);
        added++;
        did("added", [inst]);
        await this.rebuild();
        if (this.asm !== asm) break;
        const others: AssemblyDocument = { ...asm, instances: asm.instances.filter((i) => i.id !== inst.id) };
        inst.pos = freeSpot(others, this.boxOf, this.boxOf(inst.part)).map((v) => Math.round(v)) as V3;
        facts = this.partFacts().facts;
        continue;
      }
      const these = pick(a.where);
      const parts = new Set(these.map((i) => i.part));
      const label = "label" in a && a.label ? a.label : "Parts";
      // The actions that move or copy need parts with a box.
      const moving = ["copy", "circle", "move", "rotate", "place", "align"].includes(a.do);
      const box = moving ? boxOfSet(these) : null;
      if (moving && !these.length) {
        fail(`No part matched the ${a.do} action.`);
        continue;
      }
      if (moving && !box) {
        fail(`The parts to ${a.do} are not built yet.`);
        continue;
      }
      switch (a.do) {
        case "hide":
          for (const i of these) i.hidden = true;
          did("hidden", these);
          break;
        case "show":
          for (const i of these) delete i.hidden;
          did("shown", these);
          break;
        case "only": {
          const keep = new Set(these.map((i) => i.id));
          for (const i of asm.instances) keep.has(i.id) ? delete i.hidden : (i.hidden = true);
          did("only", these);
          break;
        }
        case "select":
          select = these;
          did("selected", these);
          break;
        case "material": {
          const m = a.material === null ? null : ALL_MATERIALS.find((q) => q.name.toLowerCase() === String(a.material).toLowerCase());
          if (a.material !== null && !m) {
            fail(`Mill has no material named ${a.material}.`);
            break;
          }
          for (const p of asm.parts) if (parts.has(p.id)) p.doc = { ...p.doc, material: m ? { name: m.name, density: m.density } : undefined };
          did("material", these);
          break;
        }
        case "finish":
          for (const p of asm.parts) if (parts.has(p.id)) p.doc = { ...p.doc, finish: a.finish === "machined" ? undefined : a.finish };
          did("finish", these);
          break;
        case "color":
          if (/^#[0-9a-f]{6}$/i.test(a.color)) for (const i of these) i.color = a.color;
          did("color", these);
          break;
        case "group": {
          const id = makeGroup(asm, these.map((i) => ({ part: i.id })), newId("g"));
          if (!id) {
            fail("No part matched the group action.");
            break;
          }
          if (a.name?.trim()) asm.groups!.find((g) => g.id === id)!.name = a.name.trim();
          did("grouped", these);
          break;
        }
        case "delete":
          did("deleted", these);
          removeInstances(asm, new Set(these.map((i) => i.id)));
          break;
        case "count":
          notes.push(`${label}: ${these.length.toLocaleString("en-US")} placed, ${parts.size.toLocaleString("en-US")} distinct.`);
          told(`${inLine(label)}: ${these.length.toLocaleString("en-US")} placed`);
          break;
        case "mass": {
          let grams = 0;
          let bare = 0;
          for (const i of these) {
            const p = facts.get(i.part)!;
            const density = asm.parts.find((q) => q.id === i.part)?.doc.material?.density;
            const vol = this.built.get(i.part)?.result.volume ?? 0;
            if (density) grams += (vol / 1000) * density;
            else if (p) bare++;
          }
          notes.push(`${label}: ${fmtMass(grams)}${bare ? ` (${bare.toLocaleString("en-US")} placed part${bare === 1 ? "" : "s"} with no material left out)` : ""}.`);
          told(`${inLine(label)}: ${fmtMass(grams)}`);
          break;
        }
        case "holes": {
          const others = a.with ? pick(a.with) : asm.instances;
          const r = this.holesReport(these, others, a.tolerance ?? 0.01, a.label, !!a.with);
          notes.push(r.text);
          told(r.brief);
          break;
        }
        case "copy": {
          const n = a.copies ?? 1;
          if (!room(n * these.length)) break;
          // With no step, the copy goes beside the parts along +X, with a gap.
          const wide = box!.max[0] - box!.min[0];
          const step = a.step ?? [wide + Math.max(5, 0.15 * wide), 0, 0];
          const copies = copyPlacements(asm, these, n, (src, k) => ({ pos: [0, 1, 2].map((j) => +(src.pos[j] + step[j] * k).toFixed(6)) as V3, quat: [...src.quat] as Quat }));
          for (const c of copies) made.add(c.id);
          added += copies.length;
          did("copied", copies);
          break;
        }
        case "circle": {
          if (!room((a.count - 1) * these.length)) break;
          const about = a.around ? boxOfSet(pick(a.around)) : null;
          if (a.around && !about) {
            fail("No part matched the middle of the circle.");
            break;
          }
          const center: V3 = a.center ?? (about ? middle(about) : [0, 0, 0]);
          const angle = circleStep(a.count, a.angle ?? 360);
          const copies = copyPlacements(asm, these, a.count - 1, (src, k) => turnAbout(src.pos, src.quat, center, a.axis, angle * k));
          for (const c of copies) made.add(c.id);
          added += copies.length;
          did("copied", copies);
          break;
        }
        case "move": {
          const mid = middle(box!);
          shift(these, a.by ?? [a.to![0] - mid[0], a.to![1] - mid[1], a.to![2] - mid[2]]);
          did("moved", these);
          break;
        }
        case "rotate": {
          const mid = middle(box!);
          for (const i of these) {
            const t = turnAbout(i.pos, i.quat, mid, a.axis, a.angle);
            i.pos = t.pos;
            i.quat = t.quat;
          }
          did("turned", these);
          break;
        }
        case "place":
        case "align": {
          // The parts that move are left out of the parts they are placed against.
          const self = new Set(these.map((i) => i.id));
          const target = boxOfSet(pick(a.do === "place" ? a.against : a.with).filter((i) => !self.has(i.id)));
          if (!target) {
            fail(`No other part matched the ${a.do === "place" ? "parts to place against" : "parts to align with"}.`);
            break;
          }
          shift(these, a.do === "place" ? placeOffset(box!, target, a.side, a.gap ?? 0, a.center !== false) : alignOffset(box!, target, a.axis, a.edge ?? "center"));
          did("moved", these);
          break;
        }
      }
    }
    const result = (): { brief: string; detail: string } => {
      const detail = [reply.note, ...notes].filter(Boolean).join(" ");
      const phrases = order.map((k) => (k.startsWith("=") ? k.slice(1) : briefPhrase(k, touched.get(k)!)));
      if (failed) phrases.push(phrases.length ? `${failed} not done` : "not done");
      return { brief: briefOf(phrases) || firstSentence(reply.note) || "Done", detail };
    };
    if (this.asm !== asm) return result();
    if (select) {
      this.found = { ids: new Set((select as AsmInstance[]).map((i) => i.id)), label: request };
      this.selected = null;
      this.selectGroup(FOUND_SET);
    }
    if (changing) {
      if (this.selected && !asm.instances.some((i) => i.id === this.selected)) this.selected = null;
      // A part added by the answer is selected, to be worked on next.
      const fresh = asm.instances.filter((i) => made.has(i.id));
      if (fresh.length === 1 && !select) {
        this.selectedGroup = null;
        this.selected = fresh[0].id;
      }
      this.show();
      this.deps.changed();
      if (made.size) this.deps.viewer.fit();
    }
    return result();
  }

  /** The holes and pins of a built part, in the coordinates of the part; null before the part is built. */
  private linesOf(partId: string): RoundLine[] | null {
    const b = this.built.get(partId);
    if (!b) return null;
    const got = this.linesCache.get(partId);
    if (got?.stamp === b.stamp) return got.lines;
    const lines = roundLines(b.result.faces, b.result.mesh);
    this.linesCache.set(partId, { stamp: b.stamp, lines });
    return lines;
  }

  /**
   * The tapped holes of a part from its Hole features (tapped, or for an insert), in the coordinates of the part, and
   * whether every hole of the part comes from its features. A part with an imported solid, or a feature that copies
   * other features (pattern, mirror, move, combine), may have holes no Hole feature names.
   */
  private threadsOf(partId: string): { threads: KnownThread[]; known: boolean } {
    const part = this.asm?.parts.find((p) => p.id === partId);
    const b = this.built.get(partId);
    if (!part || !b) return { threads: [], known: false };
    const threads: KnownThread[] = [];
    for (const f of part.doc.features) {
      if (f.type !== "hole" || f.suppressed || (f.kind !== "tapped" && f.kind !== "insert")) continue;
      const fr = b.result.frames?.[f.id];
      if (!fr) continue;
      for (const [u, v] of f.positions) threads.push({ p: [0, 1, 2].map((k) => fr.o[k] + u * fr.x[k] + v * fr.y[k]) as V3, d: fr.n, standard: f.standard, size: f.size });
    }
    const copies = new Set(["import", "pattern", "mirror", "move", "combine"]);
    return { threads, known: !part.doc.features.some((f) => copies.has(f.type)) };
  }

  /** The report of the holes action: the lines of `these` paired with those of `others`, as Mill works them out. */
  private holesReport(these: AsmInstance[], others: AsmInstance[], tol: number, label: string | undefined, withGiven: boolean): { brief: string; text: string } {
    const named = (list: AsmInstance[]): string => (list.length === 1 ? list[0].name : `${list.length.toLocaleString("en-US")} placements`);
    if (!these.length) return { brief: "no holes checked", text: "No part matched the holes action." };
    if (withGiven && !others.some((i) => !these.includes(i))) return { brief: "no holes checked", text: "No other part matched the parts to check the holes against." };
    const placed = (list: AsmInstance[]): Placed[] => {
      const out: Placed[] = [];
      for (const i of list) for (const l of this.linesOf(i.part) ?? []) out.push({ id: i.id, name: i.name, line: placeLine(l, i.pos, i.quat) });
      return out;
    };
    const unbuilt = these.filter((i) => !this.built.has(i.part)).length;
    const heading = label ? label[0].toUpperCase() + label.slice(1) : `Holes of ${named(these)}${withGiven ? ` with ${named(others)}` : " with the other parts"}`;
    const pairs = pairLines(placed(these), placed(others), tol);
    const text = lineReport(pairs, tol, heading);
    const lined = pairs.filter((q) => linedUp(q, tol)).length;
    const brief = pairs.length ? `holes checked: ${lined.toLocaleString("en-US")} of ${pairs.length.toLocaleString("en-US")} line up` : "holes checked: none found";
    return { brief, text: unbuilt ? `${text} (${unbuilt.toLocaleString("en-US")} placed part${unbuilt === 1 ? " is" : "s are"} not built yet and left out.)` : text };
  }

  /** The components offered at an import, while the user chooses which to leave out; null when no choice is open. */
  private choosing: { file: string; total: number; rows: { name: string; solids: number; copies: number }[]; chosen: Set<string>; done: (chosen: Set<string> | null) => void } | null = null;

  /**
   * Asks which components of a large file to leave out, before anything is placed: the top-level sub-assemblies
   * and the heaviest components, with the number of solids in each. The answer is kept for the next import of the
   * same file. Resolves to the names left out, or null if the import was canceled.
   */
  private chooseLeaveOut(file: string, total: number, sub: SolidGroups, key: string): Promise<Set<string> | null> {
    // Solids in each group, counted up through the groups that hold the group.
    const counts = sub.groups.map(() => 0);
    for (const g of sub.of) for (let q = g; q !== null; q = sub.groups[q].parent) counts[q]++;
    const byName = new Map<string, { name: string; solids: number; copies: number; top: boolean }>();
    sub.groups.forEach((g, i) => {
      const e = byName.get(g.name) ?? { name: g.name, solids: 0, copies: 0, top: false };
      e.solids += counts[i];
      e.copies++;
      if (g.parent === null) e.top = true;
      byName.set(g.name, e);
    });
    const all = [...byName.values()].sort((a, b) => b.solids - a.solids);
    const heavy = all.filter((e) => !e.top && e.solids >= total * 0.005).slice(0, 12);
    const rows = [...all.filter((e) => e.top), ...heavy].sort((a, b) => b.solids - a.solids);
    const memory = `mill-leave-out:${key}`;
    let kept: string[] = [];
    try {
      kept = JSON.parse(localStorage.getItem(memory) ?? "[]");
    } catch {
      /* nothing kept */
    }
    return new Promise((resolve) => {
      this.choosing = {
        file,
        total,
        rows,
        chosen: new Set(kept.filter((n) => byName.has(n))),
        done: (chosen) => {
          this.choosing = null;
          if (chosen) localStorage.setItem(memory, JSON.stringify([...chosen]));
          this.renderInspector();
          resolve(chosen);
        },
      };
      this.deps.toast(`${file} places ${total.toLocaleString("en-US")} solids. Choose any components to leave out, in the panel on the right`, 600000);
      this.renderInspector();
    });
  }

  /** The panel of the choice of components to leave out of a large import (see chooseLeaveOut). */
  private renderLeaveOut(el: HTMLElement): void {
    const c = this.choosing!;
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    panelHead(el, { icon: "pattern", title: "Large Assembly", closeTitle: "Cancel the import", close: () => c.done(null) });
    el.append(h("div", { class: "note" }, `${c.file} places ${c.total.toLocaleString("en-US")} solids.`));
    const left = () => c.rows.filter((r) => c.chosen.has(r.name)).reduce((a, r) => a + r.solids, 0);
    const sum = h("div", { class: "note", "data-key": "leave-sum" });
    const tell = () => (sum.textContent = c.chosen.size ? `Left out: ${left().toLocaleString("en-US")} solids. Placed: ${(c.total - left()).toLocaleString("en-US")}.` : "Nothing is left out.");
    for (const r of c.rows) {
      const box = h("input", { type: "checkbox", "data-key": `leave-${r.name}` }) as HTMLInputElement;
      box.checked = c.chosen.has(r.name);
      box.addEventListener("change", () => {
        if (box.checked) c.chosen.add(r.name);
        else c.chosen.delete(r.name);
        tell();
      });
      el.append(h("label", { class: "check leave", title: r.name }, box, h("span", { class: "leave-name" }, r.name), h("small", {}, `${r.solids.toLocaleString("en-US")} solids${r.copies > 1 ? `, ${r.copies.toLocaleString("en-US")} copies` : ""}`)));
    }
    tell();
    el.append(sum);
    el.append(
      h(
        "div",
        { class: "btnrow pinned" },
        h("button", { class: "btn primary", "data-key": "leave-place", onclick: () => c.done(new Set(c.chosen)) }, "Import"),
        h("button", { class: "btn", "data-key": "leave-cancel", onclick: () => c.done(null) }, "Cancel"),
      ),
    );
  }

  /**
   * Reads a STEP file with `split`, with a message that stays up while the kernel reads (a large file takes minutes),
   * and a clock for each stage of the import. The message stays until the next stage of the import takes its place.
   */
  private async readStep(name: string, bytes: number, split: () => Promise<SplitStep>): Promise<{ split: SplitStep; lap: (stage: string) => void } | null> {
    const megabytes = bytes / 1e6;
    const size = megabytes >= 1 ? ` (${megabytes.toFixed(0)} MB)` : "";
    const done = this.deps.toast(`Reading ${name}${size}${megabytes > 100 ? ", a few minutes for a file of this size" : ""}`, 600000, true);
    // How long each stage of a large import takes, in seconds (kept for a look afterwards).
    const times: Record<string, number> = {};
    this.importTimes = times;
    let mark = performance.now();
    const lap = (stage: string) => {
      times[stage] = +((performance.now() - mark) / 1000).toFixed(1);
      mark = performance.now();
    };
    let got: SplitStep;
    try {
      got = await split();
    } catch (err) {
      done();
      throw err;
    }
    lap("read");
    return { split: got, lap };
  }

  /**
   * Places the solids of a STEP file in the assembly. Each distinct solid becomes one part; a solid used many
   * times (a screw) is one part placed many times. Every placement keeps the place it has in the file, so the
   * assembly arrives assembled. `solids` and `tree` are the product records of the file, for the names.
   * `source` is the STEP file on disk, for parts whose geometry is in the cache. Within an answer of the Claude box
   * (`inAnswer`), the placing is part of the undo step of the answer. Returns the new placements.
   */
  private async placeSplit(name: string, split: SplitStep, solids: StepSolid[], tree: StepNode | null, lap: (stage: string) => void, source?: string, inAnswer = false): Promise<AsmInstance[]> {
    const asm = this.asm;
    const placedNow: AsmInstance[] = [];
    if (!asm) return placedNow;
    const base = name.replace(/\.[^.]+$/, "");
    const times = this.importTimes ?? {};
    const wide = String(split.parts.length).length;
    // Part names come from the product records of the file where a solid can be matched to one product.
    // How often each solid is placed, and where each is placed first (counted once: a file can hold half a million placements).
    const uses = split.parts.map(() => 0);
    const firstPlace = split.parts.map(() => -1);
    split.places.forEach((pl, k) => {
      uses[pl.part]++;
      if (firstPlace[pl.part] < 0) firstPlace[pl.part] = k;
    });
    const guessed = nameSolids(solids, split.parts.map((_p, k) => ({ faces: split.faces[k], uses: uses[k] })));
    // The sub-assemblies of the file, and the product of each solid, where the kernel reports how the solids nest.
    const sub = split.nesting ? groupSolids(split.nesting, tree, split.places.map((pl) => split.faces[pl.part])) : null;
    // The name of each distinct solid: the product the solid was matched to, numbered where several distinct solids share one name.
    const matched: (string | null)[] = split.parts.map((_p, k) => (sub ? sub.names[firstPlace[k]] : null));
    const shared = new Map<string, number>();
    for (const nm of matched) if (nm) shared.set(nm, (shared.get(nm) ?? 0) + 1);
    const nth = new Map<string, number>();
    const names: (string | null)[] = matched.map((nm, k) => {
      if (!nm) return guessed[k];
      const c = (nth.get(nm) ?? 0) + 1;
      nth.set(nm, c);
      return shared.get(nm) === 1 || c === 1 ? nm : `${nm} (${c})`;
    });
    // The colors the file gives to its solids (read through XCAF), by the same fit.
    const colors = colorSolids(solids, split.parts.map((_p, k) => ({ faces: split.faces[k], uses: uses[k] })), names);
    lap("names");
    // A large file: components can be left out before anything is placed (cables, say, of which there are thousands).
    let left: boolean[] = [];
    if (sub && split.places.length >= chooseFrom()) {
      const chosen = await this.chooseLeaveOut(name, split.places.length, sub, (split as SplitStep & { key?: string }).key ?? name);
      if (this.asm !== asm) return placedNow;
      if (!chosen) {
        this.deps.toast(`Nothing added from ${name}`, 2400);
        return placedNow;
      }
      // A group is left out if the user chose its name, or if the group holding the group is left out (outermost groups come first).
      sub.groups.forEach((g, i) => (left[i] = chosen.has(g.name) || (g.parent !== null && left[g.parent])));
      lap("choice");
    }
    // The number of solids in each product of the file: the solids of a part made of several bodies are not hardware.
    const bodiesOf = new Map<string, number>();
    const seen = new Set<StepNode>();
    const walk = (n: StepNode | null): void => {
      if (!n || seen.has(n)) return;
      seen.add(n);
      if (n.faces.length) bodiesOf.set(n.name, Math.max(bodiesOf.get(n.name) ?? 0, n.faces.length));
      for (const c of n.children) walk(c);
    };
    walk(tree);
    // A product with no components of its own that the kernel reads as a group of solids is one part of several
    // bodies too: the bodies are the solids directly in the group.
    const leaves = new Set([...seen].filter((n) => !n.children.length).map((n) => n.name));
    const direct = (sub?.groups ?? []).map(() => 0);
    for (const g of sub?.of ?? []) if (g !== null) direct[g]++;
    const bodiesAt = (k: number): number | undefined => {
      const g = sub?.of[k] ?? null;
      if (g !== null && leaves.has(sub!.groups[g].name)) return direct[g];
      return bodiesOf.get(sub?.names[k] ?? "");
    };
    const fresh = new Set<string>();
    const apply = (fn: () => void): void => (inAnswer ? fn() : this.edit(fn));
    apply(() => {
      // Sub-assemblies become groups. A file added to parts that are already there comes in as one group of its own.
      // A group that is left out is not made (the groups inside are left out too).
      const groups: (AsmGroup | undefined)[] = (sub?.groups ?? []).map((g, k) => (left[k] ? undefined : { id: newId("g"), name: g.name }));
      (sub?.groups ?? []).forEach((g, k) => g.parent !== null && groups[k] && (groups[k]!.parent = groups[g.parent]!.id));
      const made = groups.filter((g): g is AsmGroup => !!g);
      const whole: AsmGroup | null = asm.instances.length ? { id: newId("g"), name: base } : null;
      if (whole) for (const g of made) g.parent ??= whole.id;
      if (whole || made.length) asm.groups = [...(asm.groups ?? []), ...(whole ? [whole] : []), ...made];
      const partIds: string[] = [];
      const placer = bulkPlacer(asm);
      split.places.forEach((pl, k) => {
        const g = sub?.of[k] ?? null;
        if (g !== null && left[g]) return; // left out by the user
        if (partIds[pl.part] === undefined) {
          const part = placer.part(stepPart(names[pl.part] ?? `${base}-${String(pl.part + 1).padStart(wide, "0")}`, split.parts[pl.part], split.format, source), name);
          const bodies = bodiesAt(k);
          if (bodies && bodies > 1) part.bodies = bodies;
          partIds[pl.part] = part.id;
          fresh.add(part.id);
        }
        const inst = placer.place(partIds[pl.part]);
        placedNow.push(inst);
        inst.pos = pl.pos;
        inst.quat = pl.quat;
        // An assembly with all parts in the colors of the palette takes no colors from the file.
        if (colors[pl.part] && !asm.paletteAll) inst.color = colors[pl.part];
        if (g !== null) inst.group = groups[g]!.id;
        else if (whole) inst.group = whole.id;
      });
    });
    lap("place");
    await this.rebuild();
    lap("build");
    // Screws, inserts and other bought parts, by name and else by count and size (needs the built sizes).
    const bought = this.findPurchased(fresh);
    // A large import arrives with the hardware hidden: the many small pieces are out of the way at once.
    if (bought.hardware) {
      const hw = this.membersOf(HARDWARE_SET);
      if (hw.length > 200) {
        for (const i of hw) i.hidden = true;
        this.show(); // the view drops the hidden pieces
      }
    }
    this.renderTree();
    this.deps.viewer.fit();
    this.importTimes = times;
    this.deps.toast(""); // the assembly in view says what came in: no summary
    return placedNow;
  }

  /** After a new placement: build, move the part clear of the others, select it and bring everything into view. */
  private async place(inst: AsmInstance): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    await this.rebuild();
    if (this.asm !== asm) return;
    const others: AssemblyDocument = { ...asm, instances: asm.instances.filter((i) => i.id !== inst.id) };
    inst.pos = freeSpot(others, this.boxOf, this.boxOf(inst.part)).map((v) => Math.round(v)) as V3;
    this.selected = inst.id;
    this.show();
    this.deps.changed();
    this.deps.viewer.fit();
  }

  /** One more of the selected part, beside the first. */
  copySelected(): void {
    const asm = this.asm;
    const src = this.selectedInstance();
    if (!asm || !src) return void this.deps.toast("Select a part to copy");
    let inst: AsmInstance | null = null;
    this.edit(() => (inst = addInstance(asm, src.part)));
    if (!inst) return;
    const made: AsmInstance = inst;
    made.quat = [...src.quat] as Quat;
    if (src.group !== undefined) made.group = src.group; // a copy stays in the sub-assembly of the original
    void this.place(made);
  }

  /** True when the placed parts given are in view and every other placed part is hidden. */
  shownAlone(ids: Iterable<string>): boolean {
    const list = this.asm?.instances ?? [];
    const mine = new Set(ids);
    return mine.size > 0 && list.length > mine.size && list.every((q) => (mine.has(q.id) ? !q.hidden : !!q.hidden));
  }

  /** True when the rows selected (a part, a sub-assembly or several rows) are in view by themselves. */
  get selectionShownAlone(): boolean {
    return this.shownAlone(this.selectionMembers().map((i) => i.id));
  }

  /** Hide every placed part outside the rows selected, and show the parts inside them, as one undo step. */
  isolateSelected(): void {
    const members = this.selectionMembers();
    if (!members.length) return void this.deps.toast("Select a part or a sub-assembly to show without the others");
    this.isolate(members);
  }

  /** Hide every placed part but the ones given, and show those, as one undo step. */
  isolate(members: AsmInstance[]): void {
    const asm = this.asm;
    const mine = new Set(members.map((i) => i.id));
    if (!asm || !mine.size) return;
    this.edit(() => asm.instances.forEach((i) => (mine.has(i.id) ? delete i.hidden : (i.hidden = true))));
    if (this.selected && !mine.has(this.selected)) this.selected = null;
    this.show();
    this.deps.viewer.fit();
  }

  showAll(): void {
    const asm = this.asm;
    if (!asm || !asm.instances.some((i) => i.hidden)) return;
    this.edit(() => asm.instances.forEach((i) => delete i.hidden));
    this.show();
    this.deps.viewer.fit();
  }

  /** Hide or show every part of a sub-assembly, at any depth, as one undo step. */
  setGroupHidden(groupId: string, hidden: boolean): void {
    if (this.asm) this.setPlacedHidden(this.membersOf(groupId), hidden);
  }

  /** Hide or show a set of placed parts (a sub-assembly, or the placements of one part on one line), as one undo step. */
  setPlacedHidden(members: AsmInstance[], hidden: boolean): void {
    if (!this.asm || !members.length) return;
    this.edit(() => members.forEach((i) => (hidden ? (i.hidden = true) : delete i.hidden)));
    if (hidden && members.some((i) => i.id === this.selected)) this.selected = null;
    this.show();
    this.render();
  }

  /** Make a set of placed parts faint, or bring them back, as one undo step. Display only: the parts stay in the assembly. */
  setPlacedFaint(members: AsmInstance[], faint: boolean): void {
    if (!this.asm || !members.length || members.every((i) => !!i.faint === faint)) return;
    this.edit(() => members.forEach((i) => (faint ? (i.faint = true) : delete i.faint)));
    this.show();
    this.render();
  }

  /** The placed parts of the rows selected (a part, a sub-assembly or set, or several rows), hidden ones too. */
  selectionMembers(): AsmInstance[] {
    if (this.selected) return this.selectedInstance() ? [this.selectedInstance()!] : [];
    if (this.multi) return this.multiMembers();
    return this.selectedGroup ? this.membersOf(this.selectedGroup) : [];
  }

  /** True if every part of the selection is faint. */
  get selectionFaint(): boolean {
    const m = this.selectionMembers();
    return m.length > 0 && m.every((i) => i.faint);
  }

  /** Faint for the selection, or back to full strength if it is all faint already. */
  toggleFaintSelection(): void {
    this.setPlacedFaint(this.selectionMembers(), !this.selectionFaint);
  }

  /** Every part outside the selection goes faint, as one undo step; the parts of the selection come back to full strength. */
  faintOthers(members = this.selectionMembers()): void {
    const asm = this.asm;
    const mine = new Set(members.map((i) => i.id));
    if (!asm || !mine.size) return;
    const others = asm.instances.filter((i) => !mine.has(i.id));
    const keep = asm.instances.filter((i) => mine.has(i.id) && i.faint);
    if (others.every((i) => i.faint) && !keep.length) return;
    this.edit(() => {
      for (const i of others) i.faint = true;
      for (const i of keep) delete i.faint;
    });
    this.show();
    this.render();
  }

  /** Bring every faint part back to full strength, as one undo step. */
  showAllFaint(): void {
    if (this.asm) this.setPlacedFaint(this.asm.instances.filter((i) => i.faint), false);
  }

  /** Delete the placements of one part listed on one line, with the mates of those placements, as one undo step. */
  deletePlaced(members: AsmInstance[], name: string): void {
    const asm = this.asm;
    if (!asm || !members.length) return;
    if (members.some((i) => i.id === this.selected)) this.selected = null;
    const gone = new Set(members.map((i) => i.id));
    this.edit(() => removeInstances(asm, gone));
    this.deps.toast(`Deleted ${members.length} placements of ${name}. Undo brings the parts back`, 4200);
    void this.rebuild();
  }

  /** Delete a sub-assembly: every part inside, with the mates of those parts, as one undo step. */
  deleteGroup(groupId: string): void {
    const asm = this.asm;
    if (!asm) return;
    const members = this.membersOf(groupId);
    if (!members.length) return;
    const name = groupId === HARDWARE_SET ? "the hardware" : groupId === PURCHASED ? "the purchased parts" : groupId === FOUND_SET ? "the parts found" : (asm.groups?.find((g) => g.id === groupId)?.name ?? "sub-assembly");
    if (members.some((i) => i.id === this.selected)) this.selected = null;
    if (isVirtualSet(groupId)) {
      if (this.selectedGroup === groupId) this.selectedGroup = null;
      const gone = new Set(members.map((i) => i.id));
      this.edit(() => removeInstances(asm, gone));
    } else {
      for (const id of groupTree(asm, groupId)) {
        this.openSubs.delete(id);
        if (this.selectedGroup === id) this.selectedGroup = null;
      }
      this.edit(() => removeGroup(asm, groupId));
    }
    this.deps.toast(`Deleted ${name}: ${members.length} placed part${members.length === 1 ? "" : "s"}. Undo brings the parts back`, 4200);
    void this.rebuild();
  }

  /** More placements of the selected part, in a row or around a circle, as one undo step. */
  repeatSelected(r: Repeat = this.repeat): void {
    const asm = this.asm;
    const src = this.selectedInstance();
    if (!asm || !src) return void this.deps.toast("Select a part to repeat");
    let made: AsmInstance[] = [];
    this.edit(() => (made = repeatInstance(asm, src.id, r)));
    if (!made.length) return void this.deps.toast("Count must be between 2 and 500");
    this.show();
    this.deps.viewer.fit();
    this.deps.toast(`${made.length} more of ${partOf(asm, src)?.name ?? "the part"}`);
  }

  deleteSelected(): void {
    if (this.selectedMate) return this.deleteMate(this.selectedMate);
    const asm = this.asm;
    const inst = this.selectedInstance();
    if (!asm || !inst) return;
    this.edit(() => removeInstance(asm, inst.id));
    this.selected = null;
    void this.rebuild();
  }

  /** Measure (measure.ts) starts on the assembly: no part is selected, and the panels of the parts list and the hardware close. */
  clearForMeasure(): void {
    this.setTool("move");
    this.selectedMate = null;
    this.showBom = false;
    this.listReport = null;
    this.showHardware = false;
    this.showShapes = false;
    this.measurePicks = [];
    this.measureHover = null;
    this.select(null);
  }

  setTool(tool: Tool): void {
    this.tool = tool;
    this.dropPrint();
    this.firstPick = this.hoverFace = null;
    this.slidePicks = [];
    this.madeNote = null;
    // Another tool of the assembly ends the Measure tool.
    if (tool !== "move" && this.deps.measuring()) this.deps.toggleMeasure();
    if (tool === "insert") {
      this.selected = null;
      this.selectedMate = null;
      this.showBom = false;
      this.listReport = null;
      this.showHardware = true;
    }
    if (tool === "orient") {
      this.selected = null;
      this.selectedMate = null;
    }
    this.applySelection();
    this.renderToolbar();
    this.renderStatus();
    this.renderTree();
    this.renderInspector();
  }

  /**
   * Write the part of a placement to a Mill part file of its own. In the desktop app the part is then linked to
   * that file, so the file and the assembly stay in step.
   */
  async savePartFile(instId: string): Promise<void> {
    const asm = this.asm;
    const inst = asm?.instances.find((i) => i.id === instId);
    const part = asm && inst ? partOf(asm, inst) : undefined;
    if (!asm || !part) return;
    const name = (part.name || "part").replace(/[^\w\-. ]+/g, "_").trim() || "part";
    const path = await this.deps.write(`${name}.mill`, JSON.stringify(part.doc, null, 2), null, { name: "Mill part", ext: "mill" });
    if (path === null) return;
    if (path) {
      this.linkSeen.set(path, JSON.stringify(part.doc));
      this.edit(() => {
        part.path = path;
        part.source = path.split(/[\\/]/).pop();
      });
      this.render();
    }
    this.deps.toast(path ? `Saved ${path.split(/[\\/]/).pop()}. The part is now linked to that file` : `Saved ${name}.mill`, 4200);
  }

  /** A new, empty part, opened at once for drawing. */
  newPart(): void {
    const asm = this.asm;
    if (!asm) return;
    const used = new Set(asm.parts.map((p) => p.name));
    let n = 1;
    while (used.has(`Part ${n}`)) n++;
    let inst!: AsmInstance;
    this.edit(() => (inst = addPart(asm, { ...emptyDocument(`Part ${n}`), units: asm.units })));
    const all = assemblyBox({ ...asm, instances: asm.instances.filter((i) => i.id !== inst.id) }, this.boxOf);
    if (all) inst.pos = [Math.round(all.max[0] + Math.max(10, 0.3 * (all.max[0] - all.min[0]))), Math.round((all.min[1] + all.max[1]) / 2), Math.round(all.min[2])];
    this.editPart(inst.id);
  }

  // ---------- checks and output ----------

  /**
   * Every shown part with a solid (of the placements `only`, if given), as the worker needs it. The parts are built
   * first if their caches were dropped.
   */
  private async placedRefs(only?: Set<string>): Promise<PlacedRef[]> {
    const asm = this.asm!;
    const shown = asm.instances.filter((i) => !i.hidden && (!only || only.has(i.id)) && this.built.get(i.part)?.result.mesh);
    for (const id of new Set(shown.map((i) => i.part))) await this.deps.kernel.buildPartMain(id, asm.parts.find((p) => p.id === id)!.doc.features);
    return shown.map((i) => ({ id: i.id, name: i.name, key: i.part, pos: i.pos, quat: i.quat, color: i.color }));
  }

  // ---------- the analysis of the assembly (feasmui.ts) ----------

  /** The marks of an analysis on the placed parts: whole parts (face null) and faces, as CSS colors. */
  private studyMarks: { inst: string; face: FaceMeta | null; color: string }[] = [];

  /** What the analysis of the assembly needs of the assembly. */
  studyHooks() {
    return {
      /** The parts shown, each with its placements, its kind, its material and its solid as built. */
      parts: () => {
        const asm = this.asm;
        if (!asm) return [];
        const shown = asm.instances.filter((i) => !i.hidden && this.built.get(i.part)?.result.mesh);
        return asm.parts
          .map((p) => {
            const r = this.built.get(p.id)?.result;
            const kind: PartKind = this.isPurchased(p) ? (this.isHardware(p) ? "hardware" : "purchased") : "made";
            const placements = shown.filter((i) => i.part === p.id).map((i) => ({ id: i.id, name: i.name, pos: i.pos, quat: i.quat }));
            return { id: p.id, name: p.name, kind, material: p.doc.material ?? null, volume: r?.volume ?? 0, area: r?.area ?? 0, bbox: r?.bbox ?? null, placements };
          })
          .filter((p) => p.placements.length);
      },
      faceAt: (cx: number, cy: number) => this.faceAt({ clientX: cx, clientY: cy }),
      /** A face of a placement by its id in the part's build, for the tests. */
      face: (inst: string, faceId: number): FaceMeta | null => {
        const i = this.asm?.instances.find((q) => q.id === inst);
        return (i && this.built.get(i.part)?.result.faces.find((f) => f.id === faceId)) || null;
      },
      instanceAt: (cx: number, cy: number) => this.instanceAt(cx, cy),
      setMarks: (marks: { inst: string; face: FaceMeta | null; color: string }[]) => {
        this.studyMarks = marks;
        this.paintFaces();
      },
      /** Build the solids of the parts on the main kernel, where the study reads them. */
      prepare: async (partIds: string[]) => {
        const asm = this.asm!;
        for (const id of partIds) await this.deps.kernel.buildPartMain(id, asm.parts.find((p) => p.id === id)!.doc.features);
      },
      facesOf: (inst: string): FaceMeta[] => this.facesOf(inst),
      /**
       * The groups of placements that touch, directly or through others, on the meshes shown: the group of each
       * placement, or -1 for one not built. The meshes stand off the solids by up to their tolerance (2e-4 of the
       * part's size, five times that for a part drawn coarse), so two placements within the gap plus the tolerance of
       * each count as touching. A small part next to a large one is not joined across the large one's tolerance twice.
       */
      touchGroups: (insts: string[], gap: number): number[] => {
        const placed = insts.map((id) => {
          const i = this.asm?.instances.find((q) => q.id === id);
          const r = i && this.built.get(i.part)?.result;
          return i && r?.mesh ? { mesh: r.mesh, pos: i.pos, quat: i.quat as Quat, diag: r.bbox ? Math.hypot(r.bbox.max[0] - r.bbox.min[0], r.bbox.max[1] - r.bbox.min[1], r.bbox.max[2] - r.bbox.min[2]) : 0 } : null;
        });
        const built = placed.flatMap((p, k) => (p ? [k] : []));
        const nv = built.reduce((n, k) => n + placed[k]!.mesh.positions.length, 0);
        const nt = built.reduce((n, k) => n + placed[k]!.mesh.indices.length, 0);
        const positions = new Float32Array(nv);
        const indices = new Uint32Array(nt);
        const shells: { start: number; count: number }[] = [];
        let pv = 0, pt = 0;
        for (const k of built) {
          const { mesh, pos, quat } = placed[k]!;
          const P = mesh.positions;
          for (let v = 0; v < P.length; v += 3) positions.set(placePoint([P[v], P[v + 1], P[v + 2]], pos, quat), pv + v);
          const base = pv / 3;
          for (let t = 0; t < mesh.indices.length; t++) indices[pt + t] = mesh.indices[t] + base;
          shells.push({ start: pt, count: mesh.indices.length });
          pv += P.length;
          pt += mesh.indices.length;
        }
        // Each mesh stands off its solid by up to its own tolerance: a pair is joined within the gap plus the two.
        const slack = built.map((k) => Math.max(1e-3 * placed[k]!.diag, 5e-4));
        const groups = shellGroups({ positions, indices }, shells, gap, slack);
        const out = insts.map(() => -1);
        built.forEach((k, n) => (out[k] = groups[n]));
        return out;
      },
      saved: () => this.asm?.study,
      /** A new setup of the study is kept with the assembly, as the settings of its drawing are. */
      save: (st: AsmStudySettings) => {
        if (!this.asm) return;
        this.asm.study = st;
        this.dirty = true;
        this.deps.changed();
      },
      /** The box around the parts shown. */
      box: () => {
        const min: V3 = [Infinity, Infinity, Infinity];
        const max: V3 = [-Infinity, -Infinity, -Infinity];
        for (const i of this.asm?.instances ?? []) {
          const b = i.hidden ? null : this.placedBoxOf(i);
          if (!b) continue;
          for (let k = 0; k < 3; k++) {
            min[k] = Math.min(min[k], b.min[k]);
            max[k] = Math.max(max[k], b.max[k]);
          }
        }
        return min[0] <= max[0] ? { min, max } : null;
      },
    };
  }

  /** Look for placed parts that share volume, and list the pairs. */
  async checkOverlaps(): Promise<void> {
    const asm = this.asm;
    if (!asm || this.checking || asm.instances.length < 2) return;
    this.checking = true;
    const done = this.deps.toast("Checking the parts for overlap", 600000, true);
    try {
      const found = await this.deps.kernel.asmOverlaps(await this.placedRefs());
      if (this.asm !== asm) return;
      this.overlapsFound = found;
      const hits = found.filter((o) => !o.failed).length;
      const failed = found.length - hits;
      const said = hits ? `${hits} pair${hits === 1 ? "" : "s"} of parts overlap` : failed ? "No other parts overlap" : "No parts overlap";
      this.deps.toast(failed ? `${said}. ${failed} pair${failed === 1 ? "" : "s"} could not be checked` : said, failed ? 6000 : 3600);
      this.render();
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    } finally {
      this.checking = false;
      done();
    }
  }

  /** The results of the checks leave the panel: any change to the assembly makes them out of date. */
  private clearChecks(): void {
    this.overlapsFound = null;
    this.clearanceFound = null;
    this.alignFound = null;
  }

  /** The clearance limit last used, in millimeters. */
  private clearanceLimit(): number {
    const v = Number(localStorage.getItem(CLEARANCE_KEY));
    return Number.isFinite(v) && v > 0 ? v : 1;
  }

  /**
   * Look for placed parts closer than `limit` millimeters that do not touch, and list the pairs. Hardware is left
   * out: a screw stands close to the wall of a clearance hole by design.
   */
  async checkClearance(limit = this.clearanceLimit()): Promise<void> {
    const asm = this.asm;
    if (!asm || this.checking || asm.instances.length < 2) return;
    this.checking = true;
    const done = this.deps.toast("Checking the clearance between the parts", 600000, true);
    try {
      const hardware = new Set(this.membersOf(HARDWARE_SET).map((i) => i.id));
      const refs = (await this.placedRefs()).filter((r) => !hardware.has(r.id));
      const pairs = await this.deps.kernel.asmClearances(refs, limit);
      if (this.asm !== asm) return;
      localStorage.setItem(CLEARANCE_KEY, String(limit));
      this.clearChecks();
      this.clearanceFound = { limit, pairs };
      const within = `${fmtLen(limit, 3)} ${getLengthUnit()}`;
      this.deps.toast(pairs.length ? `${pairs.length} pair${pairs.length === 1 ? "" : "s"} of parts closer than ${within}` : `No parts closer than ${within}`, 3600);
      this.render();
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    } finally {
      this.checking = false;
      done();
    }
  }

  /**
   * Pair the holes, pins and screws of the selected parts (of every part, with none selected) with those of the
   * other parts where the two meet, and list the pairs whose center lines are apart.
   */
  checkHoleAlignment(): void {
    const asm = this.asm;
    if (!asm || asm.instances.length < 2) return;
    const shown = asm.instances.filter((i) => !i.hidden);
    const chosen = new Set(this.selectedIds());
    const placed = (list: AsmInstance[]): Placed[] => {
      const out: Placed[] = [];
      for (const i of list) for (const l of this.linesOf(i.part) ?? []) out.push({ id: i.id, name: i.name, line: placeLine(l, i.pos, i.quat) });
      return out;
    };
    // With no selection every part is checked with every other: one list on both sides, so that a pair found from
    // each end is reported once.
    const all = chosen.size ? null : placed(shown);
    const these = all ?? placed(shown.filter((i) => chosen.has(i.id)));
    const others = all ?? placed(shown.filter((i) => !chosen.has(i.id)));
    // Only lines that meet count: a hole whose stretch ends where the stretch of the other begins, or overlaps it.
    const pairs = pairLines(these, others, ALIGN_TOL).filter((q) => q.b && q.gap <= 0.1);
    this.clearChecks();
    this.alignFound = pairs;
    const lined = pairs.filter((q) => linedUp(q, ALIGN_TOL)).length;
    this.deps.toast(pairs.length ? `${lined} of ${pairs.length} line${pairs.length === 1 ? "" : "s"} up` : "No hole meets a hole, pin or screw of another part", 3600);
    this.render();
  }

  /**
   * Match Holes: the selected part takes holes where the holes, pins and screws of the parts that meet a flat face
   * of the part come through the face (an adapter plate on a base). Each placement of the part gets the holes.
   */
  async matchHolesFor(instId: string | null = this.selected): Promise<void> {
    const asm = this.asm;
    const inst = asm?.instances.find((i) => i.id === instId);
    const part = asm && inst ? partOf(asm, inst) : undefined;
    const b = part ? this.built.get(part.id) : undefined;
    if (!asm || !inst || !part) return void this.deps.toast("Select the part that should take the holes");
    if (!b?.result.mesh) return void this.deps.toast(`${part.name} has no solid yet`);
    const neighbors = asm.instances.filter((i) => i.id !== inst.id && !i.hidden).map((i) => ({ id: i.id, pos: i.pos, quat: i.quat, lines: this.linesOf(i.part) ?? [], ...this.threadsOf(i.part) }));
    const found = matchHoles({ faces: b.result.faces, mesh: b.result.mesh, pos: inst.pos, quat: inst.quat, own: this.linesOf(part.id) ?? [] }, neighbors);
    if (!found.length) return void this.deps.toast(`No hole, pin or screw of another part meets a flat face of ${part.name}`, 3600);
    const features = part.doc.features.slice();
    const told: string[] = [];
    for (const m of found) {
      const body = holeBody(m.spec);
      features.push({ id: newId("h"), type: "hole", name: nextName(features, "Hole"), face: m.face, positions: m.positions, ...body } as HoleFeature);
      told.push(`${m.positions.length} ${specLabel(m.spec)}`);
    }
    // A part document is replaced, never changed in place: the undo steps hold the documents by reference.
    this.edit(() => (part.doc = { ...part.doc, features }));
    await this.rebuild();
    const n = found.reduce((s, m) => s + m.positions.length, 0);
    this.deps.toast(`${n} hole${n === 1 ? "" : "s"} added to ${part.name}: ${told.join(", ")}`, 4200);
  }

  /** Tools > Show Center of Mass: the mark of the center of mass over the view, on or off. */
  toggleCom(): void {
    this.showCom = !this.showCom;
    this.drawOverlay();
  }

  /** The marks drawn over the view of the assembly: the center of mass, while Show Center of Mass is on. */
  drawOverlay(): void {
    const el = $("ov-static");
    if (!this.active || !this.showCom || !this.com) {
      el.innerHTML = "";
      return;
    }
    const [x, y] = this.deps.viewer.project(this.com);
    el.innerHTML = `<g class="com" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><circle r="7"/><path d="M0 0V-7A7 7 0 0 1 7 0ZM0 0V7A7 7 0 0 1 -7 0Z"/></g>`;
  }

  /**
   * Put the part in a file (a Mill part, or a STEP file of one solid) in place of the part of the given placements.
   * The placements keep their places and mates; a mate face that the new part lacks by name is found again by
   * place and direction.
   */
  async replaceFile(instIds: string[], name: string, text: string, path?: string): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    try {
      if (outlineKind(name, text.slice(0, 4000))) throw new Error(`${name} holds flat outlines and no solid`);
      let doc: PartDocument;
      if (isIges(name, text)) {
        text = await this.deps.kernel.igesToSTEP(text);
        name = stepNameOfIges(name);
      }
      if (/\.(step|stp)$/i.test(name) || text.trimStart().startsWith("ISO-10303-21")) {
        if (!this.deps.kernel.native && text.length > 30e6) throw new Error("This STEP file is too large for the built-in kernel (limit 30 MB). The desktop app with the native kernel has no limit");
        const read = await this.readStep(name, text.length, () => this.deps.kernel.splitSTEP(text));
        if (!read || this.asm !== asm) return;
        if (read.split.places.length > 1) throw new Error(`${name} holds ${read.split.places.length} solids. Replace takes a file of one part`);
        doc = stepPart(name.replace(/\.[^.]+$/, ""), text);
      } else {
        const parsed = JSON.parse(text);
        if (parsed?.format !== "mill-part") throw new Error(`${name} is not a Mill part or a STEP file`);
        const bad = partProblem(parsed);
        if (bad) throw new Error(`${name}: ${bad}`);
        doc = parsed as PartDocument;
      }
      const ids = new Set(instIds.filter((id) => asm.instances.some((i) => i.id === id)));
      if (!ids.size) return;
      if (path && doc.format === "mill-part") this.linkSeen.set(path, JSON.stringify(doc));
      this.edit(() => replacePart(asm, ids, doc, { source: name, path }));
      await this.rebuild();
      if (this.asm !== asm) return;
      const lost = this.refindMateFaces(ids);
      this.solve(false);
      this.show();
      this.deps.changed();
      const what = ids.size === 1 ? asm.instances.find((i) => ids.has(i.id))!.name : `${ids.size} placements`;
      this.deps.toast(`Replaced ${what} with ${name}${lost ? `. ${lost} mate face${lost === 1 ? " was" : "s were"} not found on the new part` : ""}`, lost ? 5200 : 3000);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    }
  }

  /** After a part is replaced: a mate face of a replaced placement that has gone by name is found again by place and direction. */
  private refindMateFaces(ids: Set<string>): number {
    let lost = 0;
    for (const m of this.asm?.mates ?? []) {
      for (const end of [m.a, m.b]) {
        if (!ids.has(end.inst)) continue;
        const faces = this.facesOf(end.inst);
        if (findMateFace(faces, end.face)) continue;
        const f = findMateFace(faces, { type: end.face.type, c: end.face.c, n: end.face.n });
        if (f) end.face = { name: f.name, type: f.type, c: f.c, n: f.n };
        else lost++;
      }
    }
    return lost;
  }

  /** The whole assembly as one STEP file: each placed part a named solid in its place. */
  async exportSTEP(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    try {
      const refs = await this.placedRefs();
      if (!refs.length) return void this.deps.toast("The assembly has no parts to export");
      const data = await this.deps.kernel.asmSTEP(refs);
      const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      if (await this.deps.saveAs(`${name}.step`, data, "application/step", "STEP", "step")) this.deps.toast(`Exported ${name}.step with ${refs.length} part${refs.length === 1 ? "" : "s"}`);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    }
  }

  /** The whole assembly as one IGES file: each placed part a solid in its place (native kernel only). */
  async exportIGES(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    try {
      const refs = await this.placedRefs();
      if (!refs.length) return void this.deps.toast("The assembly has no parts to export");
      const data = await this.deps.kernel.asmIGES(refs);
      const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      if (await this.deps.saveAs(`${name}.igs`, data, "model/iges", "IGES", "igs")) this.deps.toast(`Exported ${name}.igs with ${refs.length} part${refs.length === 1 ? "" : "s"}`);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    }
  }

  /** The assembly as one GLB file (glTF binary): every shown part in its place and its color, for web pages, slides and viewers. */
  /**
   * The whole assembly as one mesh file: GLB (the parts in their colors), STL, 3MF or OBJ. Each shown placement is a
   * part in its place; a hidden part is left out.
   */
  async exportMesh(kind: "glb" | "stl" | "3mf" | "obj"): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    try {
      const placed: PlacedMesh[] = [];
      for (const i of asm.instances) {
        const mesh = i.hidden ? null : this.built.get(i.part)?.result.mesh;
        if (mesh?.indices.length) placed.push({ name: i.name, key: i.part, mesh, pos: i.pos, quat: i.quat, color: i.color });
      }
      if (!placed.length) return void this.deps.toast("The assembly has no parts to export");
      const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      const title = asm.name || "Assembly";
      const data = kind === "glb" ? toAssemblyGLB(placed, title) : kind === "stl" ? toAssemblySTL(placed, title) : kind === "3mf" ? toAssembly3MF(placed, title) : toAssemblyOBJ(placed, title);
      const mime = { glb: "model/gltf-binary", stl: "model/stl", "3mf": "model/3mf", obj: "model/obj" }[kind];
      if (await this.deps.saveAs(`${name}.${kind}`, data, mime, kind.toUpperCase(), kind)) this.deps.toast(`Exported ${name}.${kind} with ${placed.length} part${placed.length === 1 ? "" : "s"}`);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 4200);
    }
  }

  /** The 3D Print panel of the assembly, while open (asmprint.ts). */
  private printing: AsmPrintState | null = null;
  /** The placements a scaled model leaves out, drawn faint while the panel shows the model. */
  private modelLeft: Set<string> | null = null;
  /** Whether the round fits of the open panel have been found. */
  private fitsFound = false;
  /** The shape of each built part for a scaled model, and the corners of its hull, by the stamp of the build they were found in. */
  private shapesCache = new Map<string, { stamp: number; shape: PartShape | null }>();
  private hullsCache = new Map<string, { stamp: number; corners: Float32Array | null }>();
  /** The round faces of each built part, by the stamp of the build they were found in. */
  private roundsCache = new Map<string, { stamp: number; rounds: RoundFace[] }>();

  /** The placements to print, the distinct parts among them, and the bought pieces left out. */
  private printScope(): { count: Map<string, number>; printed: AsmPart[]; hardware: number; bought: number } {
    const asm = this.asm!;
    const count = new Map<string, number>();
    for (const i of asm.instances) if (!i.hidden) count.set(i.part, (count.get(i.part) ?? 0) + 1);
    const parts = asm.parts.filter((p) => count.has(p.id));
    const printed = parts.filter((p) => !this.isPurchased(p) && this.built.get(p.id)?.result.mesh);
    const sum = (list: AsmPart[]) => list.reduce((a, p) => a + count.get(p.id)!, 0);
    return { count, printed, hardware: sum(parts.filter((p) => this.isHardware(p))), bought: sum(parts.filter((p) => this.isPurchased(p) && !this.isHardware(p))) };
  }

  /** The search for the round fits that the panel shows: under way, or done (`fits`). */
  private fitJob: FitSearch | null = null;

  /** Stop the panel's search for round fits, if under way, and forget the search. */
  private dropFits(): void {
    this.fitJob?.stop();
    this.fitJob = null;
  }

  /**
   * A search for the round fits between placed parts that are tighter than `gap`. Hardware from the library takes no
   * part: a screw sits in its thread and a pin is pressed in on purpose. The search runs at once until FIT_SLICE ms are
   * spent, then a slice at a time between the window's other work, so that the window stays responsive through the
   * search of a large assembly. `fits` holds the answer once found; the result is null for a search stopped early.
   */
  private searchFits(gap: number): FitSearch {
    const asm = this.asm!;
    let stopped = false;
    let t = performance.now();
    const goOn = async (): Promise<boolean> => {
      await new Promise((r) => setTimeout(r, 0));
      t = performance.now();
      return !stopped;
    };
    const job: FitSearch = { gap, fits: null, result: Promise.resolve(null), stop: () => void (stopped = true) };
    job.result = (async () => {
      const placed: FitPlacement[] = [];
      for (const i of asm.instances) {
        if (performance.now() - t > FIT_SLICE && !(await goOn())) return null;
        const part = i.hidden ? undefined : partOf(asm, i);
        const b = this.built.get(i.part);
        if (!part || !b || this.isHardware(part)) continue;
        let kept = this.roundsCache.get(i.part);
        if (!kept || kept.stamp !== b.stamp) {
          kept = { stamp: b.stamp, rounds: roundFaces(b.result.faces, b.result.mesh) };
          this.roundsCache.set(i.part, kept);
        }
        if (kept.rounds.length) placed.push({ inst: i.id, part: i.part, name: i.name, pos: i.pos, quat: i.quat, printed: !this.isPurchased(part), rounds: kept.rounds });
      }
      const steps = fitSteps(placed, gap);
      for (;;) {
        const r = steps.next();
        if (r.done) return (job.fits = r.value);
        if (performance.now() - t > FIT_SLICE && !(await goOn())) return null;
      }
    })();
    return job;
  }

  /**
   * The round fits of the open panel, searched for the first time the panel shows the printed parts: a scaled model
   * needs none. The panel shows the search under way; showing the scaled model stops the search.
   */
  private findFits(): void {
    const st = this.printing;
    if (!st) return;
    if (loadModelSettings().mode === "model") {
      if (this.fitJob && !this.fitJob.fits) {
        this.dropFits();
        this.fitsFound = false;
      }
      return;
    }
    if (this.fitsFound) return;
    this.fitsFound = true;
    this.showFits(st);
  }

  /** Search for the round fits of the print settings, and show them in the panel once found. */
  private showFits(st: AsmPrintState): void {
    const set = loadSettings();
    this.dropFits();
    if (!set.fits) {
      st.fits = [];
      return;
    }
    const job = (this.fitJob = this.searchFits(set.gap));
    st.fits = job.fits;
    if (st.fits) return;
    void job.result.then((fits) => {
      if (!fits || this.printing !== st || this.fitJob !== job) return;
      st.fits = fits;
      this.paintFaces();
      this.renderInspector();
    });
  }

  /** Open the 3D Print panel of the assembly: the changes for printing, the round fits, and the export on plates. */
  openPrint(): void {
    if (!this.asm) return;
    this.setTool("move");
    this.selected = null;
    this.selectedMate = null;
    this.showBom = false;
    this.listReport = null;
    this.showHardware = false;
    this.showShapes = false;
    const scope = this.printScope();
    this.printing = { fits: [], busy: false, made: null, plan: null, pieces: null, counts: { printed: [...scope.printed].reduce((a, p) => a + scope.count.get(p.id)!, 0), distinct: scope.printed.length, hardware: scope.hardware, bought: scope.bought } };
    this.fitsFound = false;
    this.findFits();
    this.applySelection();
    this.render();
    this.planSoon();
  }

  /** A plan asked for and not yet begun (AssemblyUI.planSoon). */
  private planPending = false;

  /**
   * The plan again. In a large assembly the plan takes a second or two, and follows once the panel has been drawn:
   * the panel answers a click at once, and keeps the last plan until then, or says that the plan is under way. A
   * smaller assembly is planned at once, as are the printed parts, which need no plan.
   */
  private planSoon(): void {
    const st = this.printing;
    if (!st || loadModelSettings().mode !== "model" || (this.asm?.instances.length ?? 0) < PLAN_LATER_FROM) {
      this.replan();
      this.paintFaces();
      this.renderInspector();
      return;
    }
    this.renderInspector();
    if (this.planPending) return;
    this.planPending = true;
    // The frame is drawn between the two calls, with the panel as it is now.
    requestAnimationFrame(() =>
      setTimeout(() => {
        this.planPending = false;
        if (this.printing !== st) return;
        this.replan();
        this.paintFaces();
        this.renderInspector();
      }, 0),
    );
  }

  /** The 3D Print panel gives way to another tool: the parts a scaled model left out come back to full strength. */
  private dropPrint(): void {
    this.printing = null;
    this.dropFits();
    if (this.modelLeft) this.leave(null);
  }

  closePrint(): void {
    if (!this.printing) return;
    this.printing = null;
    this.dropFits();
    this.replan();
    this.paintFaces();
    this.renderInspector();
  }

  /** The placements of the assembly as a scaled model sees them: shown, with the sub-assembly at the top that holds each. */
  private modelItems(): ModelItem[] {
    const asm = this.asm!;
    const parent = new Map((asm.groups ?? []).map((g) => [g.id, g.parent]));
    const topOf = new Map<string, string>();
    const top = (g: string): string => {
      let t = topOf.get(g);
      if (t === undefined) {
        t = g;
        for (let k = 0; k < 1000 && parent.get(t); k++) t = parent.get(t)!;
        topOf.set(g, t);
      }
      return t;
    };
    const parts = new Map(asm.parts.map((p) => [p.id, p]));
    const out: ModelItem[] = [];
    for (const i of asm.instances) {
      const part = parts.get(i.part);
      if (i.hidden || !part) continue;
      const kind = this.isHardware(part) ? "hardware" : this.isPurchased(part) ? "bought" : "made";
      out.push({ id: i.id, part: i.part, name: i.name, pos: i.pos, quat: i.quat, ...(i.group ? { group: i.group, top: top(i.group) } : {}), kind });
    }
    return out;
  }

  /** The scaled model as the settings of the panel make it, from the meshes of the parts as shown. */
  private modelPlan(): ModelPlan {
    const asm = this.asm!;
    // A part of surfaces that enclose no volume has no solid to print: the model leaves it out.
    const shapes = new Map<string, PartShape>();
    for (const p of asm.parts) {
      const shape = this.built.get(p.id)?.result.surface ? null : this.shapeOf(p.id);
      if (shape) shapes.set(p.id, shape);
    }
    const printer = PRINTERS.find((q) => q.id === loadSettings().printer)!;
    return planModel(this.modelItems(), shapes, asm.groups ?? [], asm.name || "Assembly", loadModelSettings(), printer.bed, this.hullOf);
  }

  /** The plan of the scaled model again, while the panel shows the model; the parts left out are drawn faint. */
  private replan(): void {
    const st = this.printing;
    const model = !!st && !!this.asm && loadModelSettings().mode === "model";
    if (st) st.plan = model ? this.modelPlan() : null;
    let left: Set<string> | null = null;
    if (model && st!.plan) {
      // The parts inside an outline stay at full strength: the outline stands for them in the model.
      const kept = new Set(st!.plan.pieces.flatMap((p) => [...p.items, ...p.outlines.flatMap((o) => o.items)].map((i) => i.id)));
      left = new Set(this.asm!.instances.filter((i) => !i.hidden && !kept.has(i.id)).map((i) => i.id));
    }
    const same = left === this.modelLeft || (!!left && !!this.modelLeft && left.size === this.modelLeft.size && [...left].every((id) => this.modelLeft!.has(id)));
    if (!same) this.leave(left);
  }

  /**
   * The parts a scaled model leaves out, drawn faint (null: none). Only the parts that change are drawn again: the
   * whole scene of a large assembly takes seconds to make.
   */
  private leave(left: Set<string> | null): void {
    const before = this.modelLeft;
    this.modelLeft = left;
    if (this.editing) return this.show();
    const faint = new Map<string, boolean>();
    for (const id of left ?? []) if (!before?.has(id)) faint.set(id, true);
    const back = new Set([...(before ?? [])].filter((id) => !left?.has(id)));
    // A part that comes back stays faint if the user made the part faint.
    if (back.size) for (const i of this.asm?.instances ?? []) if (back.has(i.id)) faint.set(i.id, !!i.faint);
    this.deps.viewer.setPlacedFaint(faint);
  }

  /** The faces that the print loosens for a fit, marked while the panel is open. */
  private printMarks(): { id: string; start: number; count: number; color: number }[] {
    if (!this.printing) return [];
    return (this.printing.fits ?? []).flatMap((f) => {
      const inst = f.side === "bore" ? f.bore.inst : f.shaft.inst;
      return this.mark(inst, this.facesOf(inst).find((x) => x.id === f.face), COLORS.select);
    });
  }

  private renderPrint(el: HTMLElement): void {
    this.deps.viewer.rightInset = 272;
    const set = loadSettings();
    renderAsmPrint(el, this.printing!, set, loadModelSettings(), {
      changed: (refit) => {
        if (refit && this.printing) {
          this.showFits(this.printing);
          this.paintFaces();
        }
        this.renderInspector();
      },
      export: () => void this.exportPrint(),
      close: () => this.closePrint(),
      modelChanged: () => {
        this.findFits();
        this.planSoon();
      },
      exportModel: () => void this.exportModel(),
    });
  }

  /**
   * The printed parts of the assembly on print plates, as one 3MF file: each distinct part once for each of its
   * placements, laid on the face that needs the least support, with the changes for printing of the 3D Print panel
   * and the round fits loosened. Bought parts are left out (screws, nuts, washers and pins from the library, rails).
   */
  async exportPrint(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    const st = this.printing;
    try {
      const set = loadSettings();
      const printer = PRINTERS.find((p) => p.id === set.printer)!;
      const { count, printed, hardware, bought } = this.printScope();
      if (!printed.length) return void this.deps.toast(hardware + bought ? "The assembly holds only bought parts: nothing to print" : "The assembly has no parts to print");
      if (st) {
        st.busy = true;
        this.renderInspector();
      }
      this.deps.toast("Preparing the print", 600000, true);
      // The fits are found again for the assembly as it is now, a slice at a time.
      const fits = set.fits ? ((await this.searchFits(set.gap).result) ?? []) : [];
      const cuts = cutsByPart(fits);
      const objects: { name: string; mesh: TriMesh; size: [number, number] }[] = [];
      const sizes: [number, number][] = [];
      const owner: number[] = [];
      const made: { part: string; changes: PrintChange[]; skipped: PrintChange[] }[] = [];
      for (const [k, part] of printed.entries()) {
        if (printed.length > 3) this.deps.toast(`Preparing the print: part ${k + 1} of ${printed.length}`, 600000, true);
        const shown = this.built.get(part.id)!.result;
        const best = bedChoices(shown.mesh!, shown.faces, set.angle)[0];
        const { mesh: fine, plan } = await this.deps.kernel.printPart(part.doc.features, printBuildOf(shown.mesh!, best.down, set), { fits: cuts.get(part.id) ?? [] });
        made.push({ part: part.name, changes: plan.changes.filter((c) => c.group !== "clearance"), skipped: plan.skipped });
        // The part with its corner at the origin: a bed of the size of the part itself.
        const loose = bedFrame(fine, best.down, [0, 0]);
        const frame = bedFrame(fine, best.down, [loose.size[0], loose.size[1]]);
        objects.push({ name: part.name, mesh: onBed(fine, frame), size: [frame.size[0], frame.size[1]] });
        for (let c = 0; c < count.get(part.id)!; c++) {
          sizes.push([frame.size[0], frame.size[1]]);
          owner.push(k);
        }
      }
      const spots = packPlates(sizes, [printer.bed[0], printer.bed[1]]);
      // Plates stand side by side, a little apart.
      const items = spots.map((s, k) => ({ object: owner[k], x: s.x + s.plate * (printer.bed[0] + 20), y: s.y, turned: s.turned }));
      const plates = Math.max(...spots.map((s) => s.plate)) + 1;
      const tooLarge = new Set(spots.map((s, k) => (s.tooLarge ? owner[k] : -1)).filter((k) => k >= 0));
      const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      const left = [hardware ? `${hardware} piece${hardware === 1 ? "" : "s"} of hardware` : "", bought ? `${bought} bought part${bought === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
      const changed = made.reduce((a, m) => a + m.changes.length, 0);
      if (st) st.made = made;
      this.deps.toast("");
      if (await this.deps.saveAs(`${name}-print.3mf`, to3MFPlate(objects, items, asm.name || "Assembly"), "model/3mf", "3MF", "3mf")) {
        this.deps.toast(
          `Saved ${name}-print.3mf for the ${printer.name}: ${items.length} printed part${items.length === 1 ? "" : "s"} (${printed.length} distinct) on ${plates} plate${plates === 1 ? "" : "s"}.${left ? ` Left out: ${left}.` : ""}${changed ? ` Changes for printing: ${changed}.` : ""}${fits.length ? ` Round fits loosened: ${fits.length}.` : ""}${tooLarge.size ? ` ${tooLarge.size} part${tooLarge.size === 1 ? " is" : "s are"} larger than the bed.` : ""}`,
          7000,
        );
      }
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 5200);
    } finally {
      if (st) st.busy = false;
      if (this.printing) this.renderInspector();
    }
  }


  /**
   * The scaled model as one 3MF file: each piece one object, laid on the side that needs the least support, on as
   * many plates as the pieces take. Each part's mesh is made lighter while the surface moves less than the model's
   * tolerance at its scale. The pieces are made in a worker (modelworker.ts).
   */
  async exportModel(): Promise<void> {
    const asm = this.asm;
    const st = this.printing;
    if (!asm) return;
    // One note of work while the model is made, with the part or the piece in hand.
    const say = (text: string) => void this.deps.toast(text, 600000, true);
    let apart: ReturnType<typeof helperProcesses> | undefined;
    try {
      const set = loadSettings();
      const mset = loadModelSettings();
      const printer = PRINTERS.find((p) => p.id === set.printer)!;
      const plan = this.modelPlan();
      if (!plan.pieces.length) return void this.deps.toast("No part of the assembly is large enough to print at this scale");
      if (st) {
        st.busy = true;
        this.renderInspector();
      }
      say("Making the model");
      // The desktop app starts the helpers of the model worker as processes now, while the parts are meshed.
      const bridge = (window as any).millNative as { modelHelpers?: (tag: number, count: number) => void } | undefined;
      const want = modelHelpers(!!bridge?.modelHelpers);
      if (bridge?.modelHelpers && want.helpers) apart = helperProcesses(want.helpers, bridge.modelHelpers);
      // The meshes of parts for the model: a part much smaller than the model's tolerance asks for is meshed again from
      // its solid, a few at a time, for a lighter mesh; the others, and a part with no solid, keep the mesh shown. The
      // desktop app meshes as many batches at once as it has helper kernels.
      const parts = new Map(asm.parts.map((p) => [p.id, p]));
      const meshesOf = async (ids: string[], counted: boolean): Promise<Map<string, TriSurface>> => {
        const meshes = new Map<string, TriSurface>();
        const again = ids.map((id) => ({ id, tolerance: remeshTolerance(plan.shapes.get(id)!, plan.scale) })).filter((r) => r.tolerance !== null);
        const BATCH = 20;
        let next = 0;
        let done = 0;
        const lane = async () => {
          while (next < again.length) {
            const batch = again.slice(next, (next += BATCH));
            if (counted) say(`Making the model: meshing part ${Math.min(again.length, done + 1)} of ${again.length}`);
            const got = await this.deps.kernel.modelMeshes(batch.map((r) => ({ key: r.id, features: parts.get(r.id)!.doc.features, tolerance: r.tolerance! })), MODEL_ANGLE);
            batch.forEach((r, j) => {
              if (got[j]?.indices.length) meshes.set(r.id, got[j]!);
            });
            done += batch.length;
          }
        };
        await Promise.all(Array.from({ length: this.deps.kernel.lanes }, lane));
        for (const id of ids) {
          const m = this.built.get(id)?.result.mesh;
          if (!meshes.has(id) && m) meshes.set(id, { positions: m.positions, indices: m.indices });
        }
        return meshes;
      };
      // The parts printed as they are. The hardware and small parts that may join others wait until the worker finds
      // the few that may join two solids and asks for their meshes.
      const meshes = await meshesOf([...new Set(plan.pieces.flatMap((p) => p.items.map((i) => i.part)))], true);
      const outlined = new Set(plan.pieces.flatMap((p) => p.outlines.flatMap((o) => o.items.map((i) => i.part))));
      const hulls: [string, Float32Array][] = [];
      for (const id of outlined) {
        const h = plan.hullOf(id);
        if (h) hulls.push([id, Float32Array.from(h)]);
      }
      const ratio = fmtNum(plan.ratio, 2);
      const bar = modelBar(plan.ratio, printer.bed[0], mset);
      const job: ModelJob = {
        pieces: plan.pieces,
        scale: plan.scale,
        wall: plan.wall,
        thick: [...plan.thick],
        meshes: [...meshes],
        hulls,
        room: bedRoom(printer.bed, mset),
        angle: set.angle,
        fill: mset.fill ? mset.gap : 0,
        tie: mset.tie ? mset.reach : 0,
        skin: mset.skin,
        slabs: mset.slabs,
        ...(bar ? { bar: { name: `Scale bar, ${bar.label} at 1:${ratio}`, ...scaleBarMesh(bar, `1:${ratio}`) } } : {}),
      };
      const base = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      const file = `${base}-model-1to${ratio}.3mf`;
      // The pieces and the file are made in a worker, so that the window stays responsive. Helpers that are not
      // processes of the desktop app are workers of the model worker.
      const ports = apart ? await apart.ports : [];
      const helpers = ports.length ? 0 : modelHelpers(false).helpers;
      const worker = new Worker(new URL("./modelworker.ts", import.meta.url), { type: "module" });
      let out: { pieces: NonNullable<AsmPrintState["pieces"]>; plates: number; data: ArrayBuffer; dropped: number; cut: { pieces: number; sections: number }; slabbed: { pieces: number; slabs: number }; joined: number; bars: number; tied: { parts: number; rods: number }; hidden: { parts: number; outlines: number } };
      try {
        out = await new Promise((resolve, reject) => {
          worker.onmessage = (ev: MessageEvent) => {
            const r = ev.data;
            if (r.kind === "progress") say(r.step === "file" ? "Making the model: writing the file" : r.of > 1 ? `Making the model: piece ${r.piece + 1} of ${r.of}` : "Making the model");
            else if (r.kind === "need") {
              // The joining parts are meshed under the note of the piece in hand.
              meshesOf(r.parts, false).then((got) => worker.postMessage({ kind: "meshes", meshes: [...got] }), reject);
            } else if (r.kind === "done") resolve(r);
            else reject(new Error(r.message));
          };
          worker.onerror = (ev) => reject(new Error(ev.message || "The model could not be made"));
          worker.postMessage({ job, bed: [printer.bed[0], printer.bed[1]], title: `${asm.name || "Assembly"} at 1:${ratio}`, helpers, from: want.from, ports }, ports);
          apart?.handed();
          // After the job, so that the worker knows the helpers by then.
          apart?.onStop((index, code) => worker.postMessage({ kind: "stopped", index, code }));
        });
      } finally {
        worker.terminate();
      }
      const { pieces, plates, data, dropped, cut, slabbed, joined, bars, tied, hidden } = out;
      const large = pieces.filter((m) => !m.fits).length;
      const loose = pieces.filter((m) => m.loose).length;
      if (st) st.pieces = pieces;
      // The parts printed: those of the plan less those hidden inside their pieces.
      const n = plan.pieces.reduce((a, p) => a + p.items.length, 0) - hidden.parts;
      const outlines = plan.outlined - hidden.outlines;
      // The parts kept to join others are no longer left out.
      const left = plan.left.small + plan.left.hardware + plan.left.bought + plan.left.unbuilt - joined;
      // The note of progress goes before the save dialog, so that a canceled save leaves no note behind.
      this.deps.toast("");
      if (await this.deps.saveAs(file, data, "model/3mf", "3MF", "3mf")) {
        const num = (v: number) => v.toLocaleString("en-US");
        const plural = (v: number, word: string) => `${num(v)} ${word}${v === 1 ? "" : "s"}`;
        const what = [n + joined ? plural(n + joined, "part") : "", outlines ? plural(outlines, "outline") : ""].filter(Boolean).join(" and ");
        const inside = [hidden.parts ? plural(hidden.parts, "part") : "", hidden.outlines ? plural(hidden.outlines, "outline") : ""].filter(Boolean).join(" and ");
        const notes = [
          `Saved ${file} for the ${printer.name}: ${plural(pieces.length - (bar ? 1 : 0), "piece")} at 1:${ratio} on ${plural(plates, "plate")}, with ${what}.`,
          left ? `Left out: ${plural(left, "part")}.` : "",
          inside ? `${inside} hidden inside the pieces ${hidden.parts + hidden.outlines === 1 ? "is" : "are"} left out.` : "",
          joined ? `${joined === 1 ? "One small part or piece of hardware stays" : `${num(joined)} small parts or pieces of hardware stay`} in the model to join others.` : "",
          bars ? `${bars === 1 ? "One bar bridges a narrow gap" : `${num(bars)} bars bridge narrow gaps`} between parts.` : "",
          tied.parts ? `${tied.parts === 1 ? "One part that would print apart is" : `${num(tied.parts)} parts that would print apart are`} tied to the rest by ${plural(tied.rods, "rod")}.` : "",
          loose ? `${loose === 1 ? "One loose piece, free of the rest, prints" : `${num(loose)} loose pieces, free of the rest, print`} separately.` : "",
          dropped ? `${dropped === 1 ? "One loose piece shorter than" : `${num(dropped)} loose pieces shorter than`} ${LOOSE_SIZE} mm ${dropped === 1 ? "is" : "are"} left out.` : "",
          slabbed.pieces ? `${slabbed.pieces === 1 ? "One piece is" : `${num(slabbed.pieces)} pieces are`} cut across into ${num(slabbed.slabs)} flat slabs, which need less support.` : "",
          cut.pieces ? `${cut.pieces === 1 ? "One piece larger than the bed is" : `${num(cut.pieces)} pieces larger than the bed are`} cut into ${num(cut.sections)} sections.` : "",
          large ? `${large === 1 ? "One piece is" : `${num(large)} pieces are`} larger than the bed.` : "",
          bar ? `A scale bar of ${bar.label} prints with the pieces.` : "",
        ];
        this.deps.toast(
          notes.filter(Boolean).join(" "),
          7000,
        );
      }
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 5200);
    } finally {
      apart?.close();
      if (st) st.busy = false;
      if (this.printing) this.renderInspector();
    }
  }

  /**
   * The part that stands for each part of the assembly among the parts of its shape (alike.ts), by id. Only parts of one
   * material, both bought or both made, with no part numbers that differ, share a shape; a part listed with another
   * (`bomWith`), or with others listed with it, stands alone. A part not built yet stands alone.
   */
  private alikeOf(): Map<string, string> {
    const asm = this.asm;
    if (!asm) return new Map();
    const hosts = new Set(asm.parts.map((p) => p.bomWith).filter((id): id is string => !!id));
    return alikeParts(
      asm.parts.map((p) => {
        const mesh = p.bomWith || hosts.has(p.id) ? null : this.built.get(p.id)?.result.mesh;
        const bought = this.isPurchased(p) ? (this.isHardware(p) ? "hardware" : "yes") : "";
        return { id: p.id, sig: mesh ? this.sigOf(mesh) : null, key: [p.doc.material?.name ?? "", bought, p.doc.drawing?.number?.trim() ?? ""].join("\u0000"), rank: mirroredName(p.name) ? 1 : 0 };
      }),
    );
  }

  /** The shape signature of a built mesh, kept with the mesh. */
  private sigOf(mesh: MeshData): ShapeSig | null {
    if (!this.sigs.has(mesh)) this.sigs.set(mesh, shapeSig(mesh));
    return this.sigs.get(mesh)!;
  }
  private sigs = new WeakMap<MeshData, ShapeSig | null>();

  /**
   * The lines of the parts list of a drawing of the assembly, or of the sub-assembly `groupId`, numbered from 1. Each
   * sub-assembly directly inside takes one line (unless `asParts`): sub-assemblies of one name made of the same parts
   * share a line, with their count. The parts placed outside them follow, in the order of the parts list of the
   * assembly. Parts of one shape share a line (alikeOf), though the file holds them as separate parts. A part takes the part number set on it, else the catalog number in its name, and its description, else
   * its name; a sub-assembly takes the number set on its drawing. `unitOf` gives the line of each placement, by placement id; `massG` is the
   * mass of the whole when each part has a mass.
   */
  drawingScope(groupId?: string, asParts = false): { items: DrawingItem[]; unitOf: Map<string, string>; massG?: number; hasSubs: boolean } {
    const asm = this.asm;
    if (!asm) return { items: [], unitOf: new Map(), hasSubs: false };
    const inScope = groupId === undefined ? asm.instances : groupInstances(asm, groupId);
    // A sub-assembly takes a line if the parts list counts a part inside.
    const subs = (asm.groups ?? []).filter((g) => g.parent === groupId && bomInstances(asm, groupInstances(asm, g.id)).length > 0);
    const unitOf = new Map<string, string>();
    const lines = new Map<string, { key: string; group: AsmGroup; count: number; members: AsmInstance[] }>();
    const alike = this.alikeOf();
    const shapeOf = (id: string) => alike.get(id) ?? id;
    if (!asParts) {
      for (const g of subs) {
        const members = groupInstances(asm, g.id);
        const sig = `${g.name}\u0000${members.map((i) => shapeOf(i.part)).sort().join(",")}`;
        const line = lines.get(sig);
        const key = line?.key ?? `group:${g.id}`;
        for (const i of members) unitOf.set(i.id, key);
        if (line) line.count++;
        else lines.set(sig, { key, group: g, count: 1, members });
      }
    }
    const loose = inScope.filter((i) => !unitOf.has(i.id));
    for (const i of loose) unitOf.set(i.id, i.part);
    const items: DrawingItem[] = [];
    let massG: number | undefined = 0;
    for (const l of lines.values()) {
      const rows = this.bomRows(l.members);
      const each = rows.every((r) => r.total !== null) ? rows.reduce((t, r) => t + r.total!, 0) : null;
      massG = each === null || massG === undefined ? undefined : massG + each * l.count;
      items.push({ part: l.key, item: items.length + 1, number: l.group.drawing?.number?.trim() || "", name: l.group.name, qty: l.count, material: "" });
    }
    const partOf = new Map(asm.parts.map((p) => [p.id, p]));
    const looseRows = this.bomRows(loose);
    // Parts of one shape take one line, at the place of the first of them, named by the part that stands for the shape.
    const shapes = new Map<string, { head: BomRow; count: number; total: number | null }>();
    for (const r of looseRows) {
      const k = shapeOf(r.part);
      const sh = shapes.get(k);
      if (!sh) shapes.set(k, { head: r, count: r.count, total: r.total });
      else {
        if (r.part === k) sh.head = r;
        sh.count += r.count;
        sh.total = sh.total === null || r.total === null ? null : sh.total + r.total;
      }
    }
    for (const { head: r, count, total } of shapes.values()) {
      massG = total === null || massG === undefined ? undefined : massG + total;
      const part = partOf.get(r.part);
      items.push({ part: r.part, item: items.length + 1, number: r.number, name: r.description || r.name, qty: count, material: r.material, ...(part && this.leftWhole(part) ? { whole: true } : {}) });
    }
    // A piece listed with another part takes the line of that part.
    const listed = new Set(looseRows.map((r) => r.part));
    for (const i of loose) {
      const host = bomHost(partOf, i.part);
      if (host !== i.part && listed.has(host)) unitOf.set(i.id, host);
      const head = shapes.get(shapeOf(unitOf.get(i.id)!))?.head.part;
      if (head) unitOf.set(i.id, head);
    }
    return { items, unitOf, massG: items.length ? massG : undefined, hasSubs: subs.length > 0 };
  }

  /**
   * The parts list of the sub-assembly `groupId` on the sheet where an assembly drawing shows the sub-assembly on its
   * own, as the drawing of the sub-assembly lists its parts, and the line of that list of each placement `ids`.
   */
  private subassemblyList(groupId: string, ids: string[]): { rows: AsmSheetInfo["rows"]; of: Record<string, number> } {
    const gs = this.asm?.groups?.find((g) => g.id === groupId)?.drawing;
    const sub = this.drawingScope(groupId, !!gs?.subassembliesAsParts);
    const list = this.drawingList(sub.items, gs);
    const of: Record<string, number> = {};
    for (const id of ids) {
      const n = list.itemOf?.[sub.unitOf.get(id) ?? ""];
      if (n !== undefined) of[id] = n;
    }
    return { rows: list.rows, of };
  }

  /** The parts list and balloons of the sheet: the items, with the part numbers, descriptions and quantities set on the drawing. */
  private drawingList(items: DrawingItem[], s: Partial<DrawingSettings> | undefined): AsmSheetInfo {
    const set = s?.items ?? {};
    return {
      rows: items.map((it) => ({ item: it.item, number: set[it.part]?.number?.trim() || it.number, name: set[it.part]?.name?.trim() || it.name, qty: it.qty, ...(set[it.part]?.qty?.trim() ? { qtyText: set[it.part]!.qty!.trim() } : {}), material: it.material })),
      itemOf: Object.fromEntries(items.map((it) => [it.part, it.item])),
    };
  }

  /**
   * The made parts of a drawing of the assembly, or of the sub-assembly `groupId`, each drawn on sheets of its own after
   * the assembly: the parts shown, bought parts left out, in the order of their lines in the parts list (the parts of a
   * sub-assembly at the line of the sub-assembly). Each comes with the description and the part number it takes from
   * the parts list, and the count placed. Empty when the settings leave the parts out.
   */
  private drawingPages(groupId: string | undefined, s: Partial<DrawingSettings> | undefined): { part: AsmPart; label: string; name: string; number: string; count: number; turn?: Quat }[] {
    const asm = this.asm;
    if (!asm || s?.partSheets === false) return [];
    const inScope = groupId === undefined ? asm.instances : groupInstances(asm, groupId);
    const shown = inScope.filter((i) => !i.hidden && this.built.get(i.part)?.result.mesh);
    const { items, unitOf } = this.drawingScope(groupId, !!s?.subassembliesAsParts);
    const itemOf = new Map(items.map((it) => [it.part, it]));
    // The first line of the parts list that holds each part: its own, or that of a sub-assembly.
    const lineOf = new Map<string, DrawingItem>();
    for (const i of shown) {
      const line = itemOf.get(unitOf.get(i.id) ?? i.part);
      const was = lineOf.get(i.part);
      if (line && (!was || line.item < was.item)) lineOf.set(i.part, line);
    }
    const rank = (id: string) => lineOf.get(id)?.item ?? Infinity;
    const rows = new Map(this.bomRows(shown).map((r) => [r.part, r]));
    const set = s?.items ?? {};
    // The first placement shown of each part, which a part from another program's file is drawn as it sits in.
    const firstOf = new Map<string, AsmInstance>();
    for (const i of shown) if (!firstOf.has(i.part)) firstOf.set(i.part, i);
    // Parts of one shape take one drawing, of the part named on their line of the parts list, with the count of all.
    const alike = this.alikeOf();
    const made = asm.parts.filter((p) => rows.has(p.id) && !this.isPurchased(p));
    const shapes = new Map<string, { part: AsmPart; count: number }>();
    for (const p of made) {
      const k = alike.get(p.id) ?? p.id;
      const sh = shapes.get(k);
      if (!sh) shapes.set(k, { part: p, count: rows.get(p.id)!.count });
      else {
        sh.count += rows.get(p.id)!.count;
        if (itemOf.has(p.id) && !itemOf.has(sh.part.id)) sh.part = p;
      }
    }
    return [...shapes.values()]
      .sort((a, b) => rank(a.part.id) - rank(b.part.id))
      .map(({ part, count }) => {
        const row = rows.get(part.id)!;
        const item = itemOf.get(part.id);
        const name = set[part.id]?.name?.trim() || item?.name || row.description || part.name;
        const line = lineOf.get(part.id);
        const label = item ? `${item.item}. ${name}` : line ? `${name} (in ${line.item}. ${set[line.part]?.name?.trim() || line.name})` : name;
        const at = firstOf.get(part.id);
        const built = this.built.get(part.id)?.result;
        const turn = at && built && drawnAsPlaced(part) ? this.drawTurn(built, at.quat) : undefined;
        return { part, label, name, number: set[part.id]?.number?.trim() || row.number, count, turn };
      });
  }

  /** The settings of a new drawing of a part of an assembly: those of a new part drawing, with the drafter and the units of the assembly drawing. */
  private newPartDrawing(s: Partial<DrawingSettings> | undefined): DrawingSettings {
    return { ...drawingOf(), drawnBy: s?.drawnBy ?? "", units: s?.units ?? "mm" };
  }

  /**
   * A part of an assembly drawing as the kernel draws it: with the settings `own` of the drawing of the part (those it
   * keeps, or those of a new drawing), the part number and the count of the parts list where the drawing has none.
   */
  private partSheetRef(page: ReturnType<AssemblyUI["drawingPages"]>[number], s: Partial<DrawingSettings> | undefined, own = page.part.doc.drawing): PartSheetRef {
    const settings: Partial<DrawingSettings> = {
      ...(own ?? this.newPartDrawing(s)),
      number: own?.number?.trim() || page.number,
      quantity: own?.quantity?.trim() || String(page.count),
    };
    const p = page.part;
    const ref: PartSheetRef = { key: p.id, meta: partDrawingMeta(page.name, p.doc.material, p.doc.features, this.built.get(p.id)?.result.threads, settings), settings };
    if (page.turn) ref.turn = page.turn;
    return ref;
  }

  /** The turn of the drawing of a part built as `built` and placed with `quat` (drawturn.ts), kept with the build. */
  private drawTurn(built: BuildResult, quat: Quat): Quat | undefined {
    const was = this.drawTurns.get(built);
    if (was && was.quat.every((x, k) => x === quat[k])) return was.turn;
    const pos = built.mesh?.positions;
    // The width of the part along a direction of its own frame, from the vertices of its mesh.
    const extent = pos && pos.length >= 3
      ? (d: V3) => {
          let lo = Infinity, hi = -Infinity;
          for (let i = 0; i < pos.length; i += 3) {
            const x = pos[i] * d[0] + pos[i + 1] * d[1] + pos[i + 2] * d[2];
            if (x < lo) lo = x;
            if (x > hi) hi = x;
          }
          return hi - lo;
        }
      : undefined;
    const turn = drawingTurn(quat, built.faces, extent) ?? undefined;
    this.drawTurns.set(built, { quat: [...quat], turn });
    return turn;
  }
  private drawTurns = new WeakMap<BuildResult, { quat: Quat; turn: Quat | undefined }>();

  /** The drawings of the made parts of a drawing of the assembly, as the PDF carries them after the assembly (see drawingPages). */
  drawingParts(groupId: string | undefined, s: Partial<DrawingSettings> | undefined): { id: string; label: string; ref: PartSheetRef }[] {
    return this.drawingPages(groupId, s).map((pg) => ({ id: pg.part.id, label: pg.label, ref: this.partSheetRef(pg, s) }));
  }

  /** The sub-assembly `groupId` if there is one by that id, else the assembly: its name and the settings of its drawing. */
  private drawingOwner(groupId?: string): { name: string; group?: AsmGroup } {
    const asm = this.asm!;
    const group = groupId === undefined ? undefined : asm.groups?.find((g) => g.id === groupId);
    return group ? { name: group.name, group } : { name: asm.name || "Assembly" };
  }

  /**
   * The parts as placed and the title of the sheet, for a drawing of the assembly or of the sub-assembly `groupId`;
   * null if no part is shown. The lines of the parts list, and so the balloon of each placement, follow the settings.
   */
  private async drawingSource(groupId?: string): Promise<{
    refs: (s: Partial<DrawingSettings> | undefined) => PlacedRef[];
    meta: (s: Partial<DrawingSettings> | undefined) => PartMeta;
    scope: (s: Partial<DrawingSettings> | undefined) => ReturnType<AssemblyUI["drawingScope"]>;
    /** Read the parts list again: after a change to the drawing of a part, whose number the list shows. */
    forget: () => void;
  } | null> {
    const asm = this.asm!;
    const only = groupId === undefined ? undefined : new Set(groupInstances(asm, groupId).map((i) => i.id));
    // Counted before any part is read: a top-level assembly of thousands of parts is refused at once. The hardware is
    // not counted against the limit on parts, only against the limit on placements.
    const what = groupId === undefined ? "assembly" : "sub-assembly";
    const shownHere = asm.instances.filter((i) => !i.hidden && (!only || only.has(i.id)));
    const hardwareIds = new Set(asm.parts.filter((p) => this.isPurchased(p) && this.isHardware(p)).map((p) => p.id));
    const count = shownHere.filter((i) => !hardwareIds.has(i.part)).length;
    if (count > DRAWING_MAX_PARTS) throw new Error(drawingTooLarge(count, what));
    if (shownHere.length > DRAWING_MAX_PLACED) throw new Error(drawingTooLarge(shownHere.length, what, true));
    const placed = await this.placedRefs(only);
    if (!placed.length) return null;
    const wholeIds = new Set(asm.parts.filter((p) => this.leftWhole(p)).map((p) => p.id));
    let volume = 0;
    for (const r of placed) volume += this.built.get(r.key)?.result.volume ?? 0;
    const scopes = new Map<boolean, ReturnType<AssemblyUI["drawingScope"]>>();
    const scope = (s: Partial<DrawingSettings> | undefined) => {
      const asParts = !!s?.subassembliesAsParts;
      let v = scopes.get(asParts);
      if (!v) scopes.set(asParts, (v = this.drawingScope(groupId, asParts)));
      return v;
    };
    const name = this.drawingOwner(groupId).name;
    // The exploded view: a copy of a sub-assembly on one line of the parts list moves as one, as does each other placement.
    const instById = new Map(asm.instances.map((i) => [i.id, i]));
    const explodes = new Map<string, Exploded>();
    const exploded = (s: Partial<DrawingSettings> | undefined): Exploded | null => {
      if (!s?.explode) return null;
      const key = JSON.stringify([!!s.subassembliesAsParts, s.explode]);
      let ex = explodes.get(key);
      if (!ex) {
        const { unitOf } = scope(s);
        const copyOf = new Map<string, string>();
        if (!s.subassembliesAsParts) for (const g of (asm.groups ?? []).filter((q) => q.parent === groupId)) for (const i of groupInstances(asm, g.id)) copyOf.set(i.id, g.id);
        const units = new Map<string, ExplodeUnit>();
        for (const r of placed) {
          const inst = instById.get(r.id);
          if (!inst) continue;
          const k = copyOf.get(r.id) ?? r.id;
          let u = units.get(k);
          if (!u) units.set(k, (u = { members: [], item: unitOf.get(r.id) ?? r.key }));
          u.members.push(inst);
        }
        ex = explode([...units.values()], (i) => this.boxOf(i.part), asm.mates ?? [], this.geomOf, s.explode);
        if (explodes.size >= 4) explodes.delete(explodes.keys().next().value!);
        explodes.set(key, ex);
      }
      return ex;
    };
    return {
      refs: (s) => {
        const { unitOf } = scope(s);
        const ex = exploded(s);
        return placed.map((r) => {
          const whole = s?.whole?.[r.key] ?? wholeIds.has(r.key);
          const off = ex?.off.get(r.id);
          return { ...r, item: unitOf.get(r.id) ?? r.key, ...(hardwareIds.has(r.key) ? { hardware: true } : {}), ...(whole ? { whole: true } : {}), ...(off ? { off: [...off] as V3 } : {}) };
        });
      },
      meta: (s) => {
        const sc = scope(s);
        const list = this.drawingList(sc.items, s);
        // The items drawn again on sheets of their own: one copy of each, by the placements shown.
        const shownIds = new Set(placed.map((r) => r.id));
        const details = (s?.itemSheets ?? []).flatMap((key) => {
          const it = sc.items.find((q) => q.part === key);
          if (!it) return [];
          const mine = (i: AsmInstance) => shownIds.has(i.id) && (sc.unitOf.get(i.id) ?? i.part) === key;
          const ids = (key.startsWith("group:") ? groupInstances(asm, key.slice(6)).filter(mine) : asm.instances.filter(mine).slice(0, 1)).map((i) => i.id);
          if (!ids.length) return [];
          const sub = key.startsWith("group:") ? this.subassemblyList(key.slice(6), ids) : null;
          return [{ item: it.item, name: list.rows.find((r) => r.item === it.item)?.name ?? it.name, ids, ...(sub?.rows.length ? { list: sub } : {}) }];
        });
        const trails = exploded(s)?.trails ?? [];
        return { name, volumeMm3: volume, assembly: { ...list, ...(details.length ? { details } : {}), ...(trails.length ? { trails } : {}) }, ...(sc.massG !== undefined ? { massG: sc.massG } : {}) };
      },
      scope,
      forget: () => scopes.clear(),
    };
  }

  /** A drawing of the assembly as placed, with the settings saved in the assembly, as a PDF or a DXF file. */
  async exportDrawing(format: "pdf" | "dxf"): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    try {
      const done = this.deps.toast("Drawing the assembly", 600000, true);
      const src = await this.drawingSource();
      if (!src) return void this.deps.toast("The assembly has no parts to draw");
      const st = asmDrawingOf(asm.drawing);
      const data = await this.deps.kernel.asmDrawing(src.refs(st), src.meta(st), format, st, this.drawingParts(undefined, st).map((p) => p.ref));
      // Before the save dialog, so that a canceled save leaves no note behind.
      done();
      const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
      const ok = format === "pdf" ? await this.deps.saveAs(`${name}.pdf`, data, "application/pdf", "PDF", "pdf") : await this.deps.saveAs(`${name}.dxf`, data, "application/dxf", "DXF", "dxf");
      if (ok) this.deps.toast(`Saved the drawing of ${asm.name || "the assembly"}`);
    } catch (err: any) {
      this.deps.toast(String(err?.message ?? err), 8000);
    }
  }

  /**
   * The drawing dialog for the assembly (Export > Drawing), or for the sub-assembly `groupId` (Drawing in the menu of
   * the sub-assembly): the sheet of a part drawing with the parts list and the balloons in place of the dimensions of
   * a part. The settings are saved in the assembly, those of a sub-assembly with the sub-assembly; the first change
   * made in the dialog is one step of undo.
   */
  async openDrawing(groupId?: string): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    const owner = this.drawingOwner(groupId);
    if (groupId !== undefined && !owner.group) return;
    let src: Awaited<ReturnType<AssemblyUI["drawingSource"]>>;
    try {
      const done = this.deps.toast("Preparing the drawing", 600000, true);
      src = await this.drawingSource(groupId);
      done();
    } catch (err: any) {
      return void this.deps.toast(String(err?.message ?? err), 8000);
    }
    if (this.asm !== asm) return;
    if (!src) return void this.deps.toast(owner.group ? "The sub-assembly has no parts shown to draw" : "The assembly has no parts to draw");
    const { refs, meta, scope, forget } = src;
    const name = owner.name.replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
    const saved = () => (owner.group ? owner.group.drawing : asm.drawing);
    const parts = (s: DrawingSettings) => this.drawingParts(groupId, s).map((p) => p.ref);
    const drawnParts = () => {
      const ids = new Set((groupId === undefined ? asm.instances : groupInstances(asm, groupId)).map((i) => i.part));
      return asm.parts.filter((p) => ids.has(p.id) && p.doc.drawing);
    };
    let stepped = false;
    openDrawingDialog({
      settings: () => asmDrawingOf(saved()),
      fresh: () => asmDrawingOf(),
      save: (s) => {
        if (this.asm !== asm || JSON.stringify(s) === JSON.stringify(saved())) return;
        if (!stepped) this.checkpoint();
        stepped = true;
        this.dirty = true;
        if (owner.group) owner.group.drawing = s;
        else asm.drawing = s;
        this.deps.changed();
      },
      sheet: (s) => this.deps.kernel.asmSheet(refs(s), meta(s), s),
      pdf: async (s) => (await this.deps.kernel.asmDrawing(refs(s), meta(s), "pdf", s, parts(s))) as ArrayBuffer,
      dxf: async (s) => (await this.deps.kernel.asmDrawing(refs(s), meta(s), "dxf", s, parts(s))) as string,
      parts: (s) => this.drawingPages(groupId, s).map((pg) => ({ id: pg.part.id, label: pg.label })),
      // The drawings saved with the parts placed in the drawing, hidden or not: Reset all sets them back to new ones.
      partDrawings: {
        count: () => drawnParts().length,
        reset: () => {
          const list = drawnParts();
          if (!list.length || this.asm !== asm) return 0;
          if (!stepped) this.checkpoint();
          stepped = true;
          const fresh = this.newPartDrawing(asmDrawingOf(saved()));
          // New documents, as a save from the dialog makes: the steps of undo keep the old ones.
          for (const part of list) part.doc = { ...part.doc, drawing: resetDrawingOf(fresh, part.doc.drawing!) };
          this.dirty = true;
          forget();
          this.deps.changed();
          return list.length;
        },
      },
      // The drawing of a part, edited in the same window: kept with the part, so the part's own drawing window, a
      // linked part file and the next drawing of the assembly all have the change.
      partHost: (id) => {
        const part = asm.parts.find((p) => p.id === id)!;
        const ref = (s: DrawingSettings): PartSheetRef => {
          const pg = this.drawingPages(groupId, asmDrawingOf(saved())).find((q) => q.part.id === id);
          if (!pg || this.asm !== asm) throw new Error(`${part.name} is no longer in the drawing`);
          return this.partSheetRef(pg, asmDrawingOf(saved()), s);
        };
        const partName = part.name.replace(/[^\w\-. ]+/g, "_").trim() || "part";
        return {
          settings: () => part.doc.drawing ?? this.newPartDrawing(asmDrawingOf(saved())),
          fresh: () => this.newPartDrawing(asmDrawingOf(saved())),
          save: (s) => {
            if (this.asm !== asm || JSON.stringify(s) === JSON.stringify(part.doc.drawing)) return;
            if (!stepped) this.checkpoint();
            stepped = true;
            this.dirty = true;
            // A new document: the steps of undo keep the documents of the parts as they were, unchanged.
            part.doc = { ...part.doc, drawing: s };
            forget();
            this.deps.changed();
          },
          sheet: async (s) => this.deps.kernel.asmPartSheet(ref(s)),
          check: async (s) => this.deps.kernel.asmPartCheck(ref(s)),
          // The files are always the whole drawing of the window: the assembly, then the parts.
          pdf: async () => { const r = asmDrawingOf(saved()); return (await this.deps.kernel.asmDrawing(refs(r), meta(r), "pdf", r, parts(r))) as ArrayBuffer; },
          dxf: async () => { const r = asmDrawingOf(saved()); return (await this.deps.kernel.asmDrawing(refs(r), meta(r), "dxf", r, parts(r))) as string; },
          write: (file, data, mime, kind, ext) => this.deps.saveAs(file, data, mime, kind, ext),
          baseName: () => partName,
          toast: (m) => this.deps.toast(m),
          materials: () => ALL_MATERIALS.map((m) => m.name),
          partMaterial: () => part.doc.material?.name ?? null,
        };
      },
      write: (file, data, mime, kind, ext) => this.deps.saveAs(file, data, mime, kind, ext),
      baseName: () => name,
      toast: (m) => this.deps.toast(m),
      materials: () => [],
      partMaterial: () => null,
      items: (s) => scope(s).items,
      subassemblies: scope(undefined).hasSubs,
      firstWait: "Drawing the views. The first preview of a large assembly takes several seconds",
    });
  }

  /** The parts list of the assembly, or of the placements given. */
  bomRows(instances?: AsmInstance[]) {
    const asm = this.asm;
    return asm ? billOfMaterials(instances ? { ...asm, instances } : asm, (id) => this.built.get(id)?.result.volume, (p) => (!this.isPurchased(p) ? "" : this.isHardware(p) ? "hardware" : "yes")) : [];
  }

  async exportBom(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
    if (await this.deps.saveAs(`${name} parts.csv`, bomCSV(this.bomRows()), "text/csv", "CSV", "csv")) this.deps.toast(`Saved ${name} parts.csv`);
  }

  /** The parts list by sub-assembly, indented, as a CSV file. */
  async exportBomTree(): Promise<void> {
    const asm = this.asm;
    if (!asm) return;
    const name = (asm.name || "assembly").replace(/[^\w\-. ]+/g, "_").trim() || "assembly";
    const tree = bomTree(asm, (id) => this.built.get(id)?.result.volume, (p) => (!this.isPurchased(p) ? "" : this.isHardware(p) ? "hardware" : "yes"));
    if (await this.deps.saveAs(`${name} parts by sub-assembly.csv`, bomTreeCSV(tree), "text/csv", "CSV", "csv")) this.deps.toast(`Saved ${name} parts by sub-assembly.csv`);
  }

  toggleBom(): void {
    this.showBom = !this.showBom;
    this.listReport = null;
    this.showHardware = false;
    this.showShapes = false;
    if (this.showBom) {
      this.selected = null;
      this.selectedMate = null;
      this.applySelection();
    }
    this.render();
  }

  /** The Part Info panel is open: in the Render view only once the button has opened it there. */
  private infoShown(): boolean {
    return this.deps.viewer.quickRender ? this.infoInRender : this.infoOpen;
  }

  /** The Part Info button: show or hide the panel of the selected part. The part stays selected. */
  toggleInfo(): void {
    if (this.deps.measuring()) {
      this.infoOpen = true;
      this.deps.toggleMeasure();
      return;
    }
    if (this.deps.viewer.quickRender) this.infoInRender = !this.infoInRender;
    else this.infoOpen = !this.infoOpen;
    this.render();
  }

  /** The Render view turned on or off: Part Info follows (shut in Render until opened), and the next Render starts shut. */
  renderViewChanged(): void {
    this.infoInRender = false;
    this.render();
  }

  toggleShapes(): void {
    this.showShapes = !this.showShapes;
    this.showBom = false;
    this.listReport = null;
    this.showHardware = false;
    if (this.tool === "insert") this.tool = "move";
    if (this.showShapes) {
      this.selected = null;
      this.selectedMate = null;
      this.applySelection();
    }
    this.render();
  }

  toggleHardware(): void {
    this.showHardware = !this.showHardware;
    this.showBom = false;
    this.listReport = null;
    this.showShapes = false;
    if (!this.showHardware && this.tool === "insert") this.tool = "move";
    if (this.showHardware) {
      this.selected = null;
      this.selectedMate = null;
      this.applySelection();
    }
    this.render();
  }

  /** The type of hardware chosen in the panel. */
  get hardwareKind(): HardwareKind {
    return this.hw.kind;
  }

  /** Change the choice in the hardware panel (the Quick Tutorial does this for Show Me). */
  chooseHardware(patch: Partial<AssemblyUI["hw"]>): void {
    Object.assign(this.hw, patch);
    this.render();
  }

  /** Esc has nothing to close or drop here: no menu, no tool but Move, nothing selected, no Shapes panel. */
  /**
   * What Esc closes in the assembly, as layers of the one Esc stack (escstack.ts): the selection, the tools, the
   * panels. Each is open only while the assembly is.
   */
  escLayers(): EscLayer[] {
    const on = (f: () => boolean) => () => this.active && f();
    return [
      { id: "asm-selection", under: ["asm-shapes", "asm-hardware", "asm-print"], open: on(() => !!this.selected || !!this.selectedMate || !!this.selectedGroup), close: () => (this.selectedMate ? this.selectMate(null) : this.select(null)) },
      { id: "asm-hardware", open: on(() => this.showHardware), close: () => this.toggleHardware() },
      { id: "asm-shapes", open: on(() => this.showShapes), close: () => this.toggleShapes() },
      { id: "asm-print", open: on(() => !!this.printing), close: () => this.closePrint() },
      { id: "asm-tool", open: on(() => this.tool === "insert" || this.tool === "orient" || this.tool === "mirror" || this.tool === "axis"), close: () => this.setTool("move") },
      {
        id: "asm-mate",
        open: on(() => this.tool === "mate"),
        close: () => {
          if (!this.firstPick && !this.slidePicks.length) return this.setTool("move");
          this.firstPick = null;
          this.slidePicks = [];
          this.paintFaces();
          this.renderStatus();
        },
      },
    ];
  }

  /** Place the chosen piece of hardware. The panel stays open, so that more pieces can follow. */
  async addHardware(): Promise<void> {
    const { kind, size, length } = this.hw;
    const family = hardwareFamily(kind);
    try {
      const doc = hardwareDoc(kind, size, family.lengths ? length : undefined);
      await this.addDocument(doc, family.standard);
      this.showHardware = true;
      this.render();
      this.deps.toast(`Added ${doc.name}`);
    } catch (err) {
      this.deps.toast(String((err as Error).message ?? err), 4200);
    }
  }

  private insertClick(ev: PointerEvent | MouseEvent): void {
    const hit = this.faceAt(ev);
    if (!hit) return;
    if (!hit.face.axis) return void this.deps.toast("Click the round wall of a hole");
    // The hardware comes in from the side that is looked at.
    const cam = this.deps.viewer.camera;
    cam.updateMatrixWorld();
    const e = cam.matrixWorld.elements; // the third column is the way back from the scene to the eye
    void this.insertHardware(hit.inst, hit.face, [e[8], e[9], e[10]]);
  }

  /**
   * Put the chosen hardware into the hole of a round face of a placed part, seated and mated: the round face of
   * the hardware on the center line of the hole, and the bearing face on the flat face around the hole (a pin
   * ends level with that face). `toEye` points from the hole toward the side the hardware comes from. With
   * "every hole" the same piece goes into each hole like the one given. Returns the number of pieces placed.
   */
  async insertHardware(hostId: string, picked: FaceMeta, toEye: V3): Promise<number> {
    const asm = this.asm;
    const host = asm?.instances.find((i) => i.id === hostId);
    if (!asm || !host || !picked.axis || this.inserting) return 0;
    const faces = this.facesOf(hostId);
    const q = host.quat;
    const local = rotate([-q[0], -q[1], -q[2], q[3]], toEye);
    const { kind, length } = this.hw;
    const family = hardwareFamily(kind);
    let size = this.hw.size;
    if (this.hw.fromHole) {
      // A tapped hole, or a hole that follows a standard size, names its thread (#10-32, M6); any other hole takes
      // the largest size that passes through the bore.
      const made = partOf(asm, host)?.doc.features.find((f) => f.type === "hole" && !!picked.name?.startsWith(f.id + "."));
      const thread = made && made.type === "hole" && (made.kind === "tapped" || !made.custom) ? standardOf(made.standard).sizes.find((z) => z.id === made.size)?.label : undefined;
      const tapped = thread && family.sizes.includes(thread) ? thread : null;
      const open = seatInHole(faces, picked, local, 0);
      const fit = tapped ?? (open ? sizeForBore(kind, open.diameter) : null);
      if (!fit) return this.deps.toast(`No ${family.label.toLowerCase()} in the library is small enough for this hole`, 4200), 0;
      size = this.hw.size = fit;
    }
    let doc: PartDocument;
    try {
      doc = hardwareDoc(kind, size, family.lengths ? length : undefined);
    } catch (err) {
      return this.deps.toast(String((err as Error).message ?? err), 4200), 0;
    }
    const hs = hardwareSeat(kind, size, family.lengths ? length : undefined);
    // A screw may take a plain washer of its size under the head: the washer rests on the part and the head on the washer.
    const washers = (kind === "shcs" || kind === "bhcs") && this.hw.washer && hardwareFamily("washer").sizes.includes(size);
    const ws = washers ? hardwareSeat("washer", size) : null;
    const wdoc = washers ? hardwareDoc("washer", size) : null;
    const bearing = ws ? Math.max(hs.head, ws.head) : hs.head;
    // With "every hole", a hole that already holds a piece is passed over; the hole that was clicked is always filled.
    const taken = new Set((asm.mates ?? []).filter((m) => m.kind === "axis" && m.b.inst === hostId).map((m) => findMateFace(faces, m.b.face)?.id));
    const seats = (this.hw.everyHole ? holesLike(faces, picked) : [picked])
      .map((f) => ({ f, seat: seatInHole(faces, f, local, bearing) }))
      .filter((z) => !!z.seat && (z.f === picked || !taken.has(z.seat.bore.id)))
      .map((z) => z.seat!);
    if (!seats.length) return this.deps.toast("This hole has no flat face around the rim where the hardware can rest", 4200), 0;
    this.inserting = true;
    try {
      const placed: AsmInstance[] = [];
      const under: AsmInstance[] = [];
      this.edit(() => {
        for (let k = 0; k < seats.length; k++) placed.push(k === 0 ? addPart(asm, doc, { source: family.standard }) : addInstance(asm, placed[0].part));
        if (wdoc) for (let k = 0; k < seats.length; k++) under.push(k === 0 ? addPart(asm, wdoc, { source: hardwareFamily("washer").standard }) : addInstance(asm, under[0].part));
      });
      await this.rebuild();
      if (this.asm !== asm) return 0;
      // The two faces of the hardware that the mates hold: the bearing face and the round face about the Z axis.
      const own = this.facesOf(placed[0].id);
      const flat = own.filter((f) => f.planar && f.n[2] * hs.plane.n[2] > 0.999 && Math.abs(f.c[2] - hs.plane.p[2]) < 1e-6).sort((a, b) => b.area - a.area)[0];
      const round = own.filter((f) => f.axis && Math.abs(f.axis.r - hs.round) < 1e-6 && Math.abs(f.axis.d[2]) > 0.999).sort((a, b) => b.area - a.area)[0];
      const end = (inst: string, f: FaceMeta): MateEnd => ({ inst, face: { name: f.name, type: f.type, c: f.c, n: f.n } });
      // The washer: its underside, its bore, and the top face that the head of the screw comes down on.
      const wown = under.length ? this.facesOf(under[0].id) : [];
      const wflat = ws && wown.filter((f) => f.planar && f.n[2] < -0.999 && Math.abs(f.c[2]) < 1e-6).sort((a, b) => b.area - a.area)[0];
      const wround = ws && wown.filter((f) => f.axis && Math.abs(f.axis.r - ws.round) < 1e-6).sort((a, b) => b.area - a.area)[0];
      const wtop = ws && wown.filter((f) => f.planar && f.n[2] > 0.999).sort((a, b) => b.c[2] - a.c[2] || b.area - a.area)[0];
      const lift = wtop ? wtop.c[2] : 0;
      const M = matrixOf(host.pos, host.quat);
      asm.mates ??= [];
      const used = new Set(asm.mates.map((m) => m.name));
      const name = (base: string) => {
        let n = 1;
        while (used.has(`${base} ${n}`)) n++;
        used.add(`${base} ${n}`);
        return `${base} ${n}`;
      };
      seats.forEach((seat, k) => {
        const inst = placed[k];
        // Placed at once where the mates want the piece, so that the solver has nothing left to move.
        inst.quat = quatFromTo([0, 0, 1], rotate(host.quat, seat.out));
        const at = applyMat(M, seat.point);
        const up = rotate(host.quat, seat.out);
        const back = rotate(inst.quat, hs.plane.p);
        inst.pos = [at[0] - back[0] + up[0] * lift, at[1] - back[1] + up[1] * lift, at[2] - back[2] + up[2] * lift];
        if (round) asm.mates!.push({ id: newId("mt"), name: name("Axis"), kind: "axis", a: end(inst.id, round), b: end(hostId, seat.bore) });
        const w = under[k];
        if (w && wtop) {
          w.quat = [...inst.quat] as Quat;
          w.pos = [at[0], at[1], at[2]];
          if (wround) asm.mates!.push({ id: newId("mt"), name: name("Axis"), kind: "axis", a: end(w.id, wround), b: end(hostId, seat.bore) });
          if (wflat) asm.mates!.push({ id: newId("mt"), name: name("Flat"), kind: "flat", a: end(w.id, wflat), b: end(hostId, seat.face) });
          if (flat) asm.mates!.push({ id: newId("mt"), name: name("Flat"), kind: "flat", a: end(inst.id, flat), b: end(w.id, wtop) });
        } else if (flat) asm.mates!.push({ id: newId("mt"), name: name("Flat"), kind: "flat", a: end(inst.id, flat), b: end(hostId, seat.face), ...(hs.flush ? { flip: true } : {}) });
      });
      this.solve(false);
      this.selected = null;
      this.showHardware = true;
      this.show();
      this.deps.changed();
      const what = wdoc ? `${doc.name} with a washer` : doc.name;
      this.deps.toast(seats.length > 1 ? `Placed ${seats.length} of ${what}` : `Placed ${what}`);
      return seats.length;
    } finally {
      this.inserting = false;
    }
  }

  // ---------- editing one part in place ----------

  editPart(id: string): void {
    const asm = this.asm;
    const inst = asm?.instances.find((i) => i.id === id);
    const part = asm && inst ? partOf(asm, inst) : undefined;
    if (!asm || !inst || !part) return;
    this.savedView = this.deps.viewer.getView();
    this.editing = id;
    this.selected = id;
    document.body.classList.add("asm-edit");
    this.deps.viewer.setPlacedHandle(null);
    this.show();
    // The part is drawn in its own frame, with the other parts around. The eye moves into that frame too, so that the
    // picture on screen stays as it was: an assembly that was turned (Orient) stays turned while a part is edited.
    const back: Quat = [-inst.quat[0], -inst.quat[1], -inst.quat[2], inst.quat[3]];
    const at = this.shownPos(inst);
    const eye = this.savedView;
    const view = { dir: rotate(back, eye.dir), target: rotate(back, [eye.target[0] - at[0], eye.target[1] - at[1], eye.target[2] - at[2]]), zoom: eye.zoom, up: rotate(back, eye.up) };
    this.deps.loadPart(JSON.parse(JSON.stringify(part.doc)), view);
  }

  private editedPart(): AsmPart | undefined {
    const inst = this.asm?.instances.find((i) => i.id === this.editing);
    return this.asm && inst ? partOf(this.asm, inst) : undefined;
  }

  /** Copy the part document from the part tools back into the assembly. */
  private syncEditedPart(): void {
    const part = this.editedPart();
    if (!this.asm || !part) return;
    const doc = this.deps.currentPart();
    if (JSON.stringify(doc) === JSON.stringify(part.doc)) return;
    const name = doc.name;
    part.doc = JSON.parse(JSON.stringify(doc));
    part.doc.name = part.name;
    if (name && name !== part.name) renamePart(this.asm, part.id, name);
  }

  /**
   * Take part documents that were changed in tabs of their own: one undo step for all, then the changed parts are
   * built again. Returns the names of the parts that changed.
   */
  async adoptParts(changes: { part: string; doc: PartDocument }[]): Promise<string[]> {
    const asm = this.asm;
    if (!asm) return [];
    const todo = changes
      .map((c) => ({ part: asm.parts.find((p) => p.id === c.part), doc: c.doc }))
      .filter((c): c is { part: AsmPart; doc: PartDocument } => !!c.part && JSON.stringify({ ...c.doc, name: c.part.name }) !== JSON.stringify(c.part.doc));
    if (!todo.length) return [];
    this.edit(() => {
      for (const c of todo) {
        // A part document is replaced, never changed in place: the undo steps hold the documents by reference.
        const name = c.doc.name;
        c.part.doc = { ...(JSON.parse(JSON.stringify(c.doc)) as PartDocument), name: c.part.name };
        if (name && name !== c.part.name) renamePart(asm, c.part.id, name);
      }
    });
    await this.rebuild();
    this.renderHistory();
    return todo.map((c) => c.part.name);
  }

  /** Hide or show one placed part. */
  setHidden(instId: string, hidden: boolean): void {
    const inst = this.asm?.instances.find((i) => i.id === instId);
    if (!inst || !!inst.hidden === hidden) return;
    this.edit(() => (hidden ? (inst.hidden = true) : delete inst.hidden));
    if (hidden && this.selected === instId) this.selected = null;
    this.show();
    this.render();
  }

  /** The placed part under a point of the view (for the right-click menu), or null. */
  instanceAt(clientX: number, clientY: number): string | null {
    return this.active ? (this.deps.viewer.pickPlaced(clientX, clientY)?.id ?? null) : null;
  }

  /** Back to the assembly: the part keeps its changes, and every placement of the part shows them. */
  async finishEdit(): Promise<void> {
    if (!this.asm || !this.editing) return;
    this.deps.settlePart();
    const before = this.snap();
    this.syncEditedPart();
    if (this.snap() !== before) {
      this.dirty = true;
      this.undoStack.push(before);
      this.redoStack = [];
    }
    this.editing = null;
    document.body.classList.remove("asm-edit");
    this.deps.changed();
    this.deps.refresh();
    await this.rebuild();
    if (this.savedView) this.deps.viewer.setView(this.savedView);
    this.savedView = null;
  }

  /** The name shown while a part is edited in place: "Rig › Plate". */
  editTitle(): string {
    return `${this.asm?.name ?? ""} › ${this.editedPart()?.name ?? ""}`;
  }

  // ---------- pointer and keyboard ----------

  click(ev: PointerEvent | MouseEvent): void {
    if (this.tool === "mate") return this.mateClick(ev);
    if (this.tool === "insert") return this.insertClick(ev);
    if (this.tool === "orient") return this.orientClick(ev);
    if (this.tool === "mirror") return this.mirrorClick(ev);
    if (this.tool === "axis") return this.axisClick(ev);
    if (this.deps.viewer.handleBusy) return;
    const p = this.deps.viewer.pickPlaced(ev.clientX, ev.clientY);
    this.select(p && p.id !== this.selected ? p.id : p ? this.selected : null);
  }

  doubleClick(ev: MouseEvent): void {
    if (this.deps.viewer.handleBusy || this.deps.measuring() || this.tool === "mate" || this.tool === "insert" || this.tool === "orient" || this.tool === "mirror" || this.tool === "axis") return;
    const p = this.deps.viewer.pickPlaced(ev.clientX, ev.clientY);
    if (p) this.editPart(p.id);
  }

  /** The pointer left the view: no part and no face is under the pointer. */
  clearHover(): void {
    const v = this.deps.viewer;
    v.setPlacedHighlight(null, this.selectedIds());
    if (this.hoverFace) {
      this.hoverFace = null;
      this.paintFaces();
    }
    v.dom.style.cursor = "";
  }

  hover(ev: PointerEvent): void {
    const v = this.deps.viewer;
    if (this.tool === "mate" || this.tool === "insert" || this.tool === "orient" || this.tool === "mirror" || this.tool === "axis") {
      const hit = this.faceAt(ev);
      // Orient takes flat faces only; Insert takes round faces only; Mate and Measure take both.
      this.hoverFace = hit && (this.tool === "axis" ? hit.face.axis : this.tool === "orient" || this.tool === "mirror" ? hit.face.planar : hit.face.axis || (hit.face.planar && this.tool !== "insert")) ? hit : null;
      v.setPlacedHighlight(null, []);
      v.dom.style.cursor = this.hoverFace ? "pointer" : "";
      this.paintFaces();
      return;
    }
    const p = v.handleBusy ? null : v.pickPlaced(ev.clientX, ev.clientY);
    v.setPlacedHighlight(p?.id ?? null, this.selectedIds());
    v.dom.style.cursor = p ? "pointer" : "";
  }

  /** Returns true if the key was used. */
  key(ev: KeyboardEvent): boolean {
    const k = ev.key.toLowerCase();
    if (k === "m") this.deps.toggleMeasure();
    else if (k === "a") this.setTool(this.tool === "mate" ? "move" : "mate");
    else if (ev.key === "Delete" || ev.key === "Backspace") this.deleteSelected();
    else if (k === "g") this.setTool("move");
    else if (k === "r") this.setTool("turn");
    else if (k === "d") this.copySelected();
    else if (k === "k") void this.checkOverlaps();
    else if (k === "i") this.selectionShownAlone ? this.showAll() : this.isolateSelected();
    else if (ev.key === "Enter" && this.selected) this.editPart(this.selected);
    else if (ev.key === " ") this.deps.viewer.fit();
    else return false;
    ev.preventDefault();
    return true;
  }

  // ---------- drawing the panels ----------

  render(): void {
    if (!this.active) return;
    document.getElementById("measurebtn")?.classList.toggle("on", this.deps.measuring());
    this.renderToolbar();
    this.renderHistory();
    this.renderTree();
    this.renderInfo();
    this.renderInspector();
    $("params").innerHTML = "";
    $("banner").innerHTML = "";
    $("banner").classList.remove("show");
    for (const id of ["ov-static", "ov-handle"]) $(id).innerHTML = "";
    this.drawOverlay();
    const name = $<HTMLInputElement>("docname");
    if (document.activeElement !== name) name.value = this.asm!.name;
    this.renderStatus();
  }

  renderStatus(): void {
    if (!this.active) return;
    setHint(
      this.deps.measuring()
        ? this.deps.measureHint()
        : this.tool === "axis"
        ? "Circular pattern: click a round face. The copies turn about the center line of the face · Esc to end"
        : this.tool === "mirror"
        ? "Mirror: click the flat face that is the mirror plane · Esc to end"
        : this.tool === "orient"
        ? "Orient: click the flat face that should be the bottom · Esc to end"
        : this.tool === "insert"
        ? `Insert: click a hole to put ${this.hw.everyHole ? "the hardware into each hole of that kind" : "the hardware into the hole"} · Esc to end`
        : this.tool === "mate" && !this.firstPick && !this.slidePicks.length && this.madeNote
        ? this.madeNote
        : this.tool === "mate"
        ? this.mateHint()
        : "",
    );
    $("selinfo").textContent = "";
  }

  /** The line for the Mate tool before a mate is made: what to click next, and what the faces will make. */
  private mateHint(): string {
    const mode = this.mateMode;
    const first = !!this.firstPick;
    if (mode === "gears") return first ? "Now click a round face of the gear on the other part · Esc clears the first face" : "Gear mate: click a round face of one gear, then a round face of the other gear";
    if (mode === "hinge") return first ? "Now click the round face of the other part · Esc clears the first face" : "Hinge mate: click a round face (a pin or a hole) on each part. The parts turn about one shared center line";
    if (mode === "screw") return first ? "Now click the round face of the nut · Esc clears the first face" : "Screw mate: click the round face of the screw, then the round face of the nut";
    if (mode === "rack") return first ? "Now click the other face: the flat face of the rack, or the round face of the pinion · Esc clears the first face" : "Rack and pinion mate: click the round face of the pinion, then the flat face of the rack";
    if (mode === "slider") {
      const n = this.slidePicks.length;
      return ["Slider mate: click a flat face on the first part", "Now click a flat face on the second part", "Now click a second flat face on the first part, at an angle to the first face", "Now click a second flat face on the second part · Esc clears the faces"][n];
    }
    return first ? "Now click the face on the other part that the first face should meet · Esc clears the first face" : "Mate: click a face on the part that should move. Two flat faces make a flat mate, two round faces an axis mate";
  }

  rename(name: string): void {
    if (!this.asm || !name.trim() || name === this.asm.name) return;
    this.edit(() => (this.asm!.name = name.trim()));
  }

  private renderHistory(): void {
    const el = $("history");
    el.innerHTML = "";
    el.append(
      this.deps.tb("undo", "", "Undo (⌘Z)", () => this.undo(), { iconOnly: true, disabled: !this.canUndo }),
      this.deps.tb("redo", "", "Redo (⇧⌘Z)", () => this.redo(), { iconOnly: true, disabled: !this.canRedo }),
    );
  }

  private renderToolbar(): void {
    const el = $("tools");
    el.innerHTML = "";
    const has = !!this.selectedInstance();
    const sep = () => h("div", { class: "sep" });
    const tb = this.deps.tb;
    el.append(
      tb("open", "Add Part", "Add a Mill part or a STEP file to the assembly", () => this.deps.chooseFiles()),
      tb("file", "New Part", "Start a new part inside the assembly", () => this.newPart()),
      tb("shapes", "Shapes", "Add a ready-made shape as a part: block, cylinder, sphere, cone, tube, bar sections", () => this.toggleShapes(), { active: this.showShapes }),
      tb("hardware", "Hardware", "Standard hardware: socket head, button head and countersunk screws, hex nuts, plain washers and dowel pins, in ISO and inch sizes", () => this.toggleHardware(), { active: this.showHardware }),
      sep(),
      tb("move", "Move", "Move the selected part: drag an arrow of the handle, or a square to slide in a plane (G)", () => this.setTool("move"), { active: this.tool === "move" }),
      tb("turn", "Turn", "Turn the selected part: drag a ring of the handle, in steps of 15 degrees (R)", () => this.setTool("turn"), { active: this.tool === "turn" }),
      Object.assign(tb("orient", "Orient", "Orient: click a flat face. The face becomes the bottom and the whole assembly turns as one piece", () => this.setTool(this.tool === "orient" ? "move" : "orient"), { active: this.tool === "orient" }), { id: "orientbtn" }),
      tb("mate", "Mate", "Mate two parts: click a face on the part that should move, then a face on the other part. Flat faces come together. Round faces take one center line (A)", () => this.setTool(this.tool === "mate" ? "move" : "mate"), { active: this.tool === "mate", disabled: this.asm!.instances.length < 2 }),
      sep(),
      tb("pattern", "Copy", "Place one more of the selected part (D)", () => this.copySelected(), { disabled: !has }),
      tb("list", "Parts List", "The parts list: each distinct part with count, material and mass, and a CSV file of the list", () => this.toggleBom(), { active: this.showBom, disabled: !this.asm!.instances.length }),
      Object.assign(tb("palette", "Colors", "The colors of the parts. Each palette keeps the parts distinguishable with red-green color blindness. By kind: aluminum, stainless hardware and black bought parts. Clay: one gray, to show form. One color: all the parts in one color of the palette", () => this.toggleColors()), { id: "colorsbtn" }),
      sep(),
      tb("info", "Part Info", "The panel of the selected part: size, volume, material, mass and place. Edit at the foot of the panel opens the part with the part tools (double-click, or Enter)", () => this.toggleInfo(), { active: has && this.infoShown() && !this.deps.measuring(), disabled: !has }),
    );
  }

  private renderTree(): void {
    this.fillTree();
    // The list follows a part (or a sub-assembly, or a mate) picked in the view.
    const el = $("tree");
    const key = this.selected ? `.row[data-id="${CSS.escape(this.selected)}"]` : this.selectedGroup ? `.row[data-group="${CSS.escape(this.selectedGroup)}"]` : this.selectedMate ? `.row[data-mate="${CSS.escape(this.selectedMate)}"]` : null;
    if (key === this.revealed) return;
    this.revealed = key;
    const row = key ? el.querySelector<HTMLElement>(key) : null;
    if (row) revealRow(el, row);
  }

  private fillTree(): void {
    const asm = this.asm!;
    const el = $("tree");
    el.innerHTML = "";
    el.classList.remove("nested");
    this.topTargets();
    el.oncontextmenu = (ev) => {
      if ((ev.target as HTMLElement).closest(".row")) return;
      ev.preventDefault();
      this.deps.listMenu(ev.clientX, ev.clientY);
    };
    // A field to find a part, above a long list. The text stays while the assembly is open.
    const findEl = $<HTMLInputElement>("treefind");
    if (this.findFor !== asm) {
      this.findFor = asm;
      this.find = "";
    }
    findEl.hidden = asm.instances.length <= FIND_FROM && !this.find;
    if (document.activeElement !== findEl) findEl.value = this.find;
    findEl.oninput = () => {
      this.find = findEl.value;
      this.renderTree();
    };
    findEl.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") {
        this.find = "";
        findEl.value = "";
        findEl.blur();
        this.renderTree();
      }
    };
    const q = this.find.trim().toLowerCase();
    if (!asm.instances.length) {
      el.append(h("div", { class: "empty" }, "No parts yet."));
      return;
    }
    // Hardware goes by a short name in the narrow lists ("Cap screw M4 x 12:2"); the full name is the tip.
    const shortPart = (part: AsmPart | undefined): string | null => (part ? hardwareShortName(part.name, part.source) : null);
    const shown = (inst: AsmInstance): string => {
      const part = partOf(asm, inst);
      const short = shortPart(part);
      return short && part && inst.name.startsWith(part.name) ? short + inst.name.slice(part.name.length) : inst.name;
    };
    // A placement of hardware under a name of its own ("Arm screw") carries the size of the hardware beside the name.
    const sizeTag = (inst: AsmInstance): HTMLElement | null => {
      const part = partOf(asm, inst);
      const size = part && !inst.name.startsWith(part.name) ? hardwareSize(part.name, part.source) : null;
      return size ? h("span", { class: "tag", title: part!.name }, size) : null;
    };
    // While a text is typed in the find field, the list holds the parts whose names hold the text (and the selected part).
    const hit = (inst: AsmInstance): boolean =>
      !q || inst.id === this.selected || inst.name.toLowerCase().includes(q) || shown(inst).toLowerCase().includes(q) || !!partOf(asm, inst)?.name.toLowerCase().includes(q);
    // A copy made by a pattern, and a part that is the opposite hand of another, are marked as the panel of the part says.
    const patternTag = (inst: AsmInstance): HTMLElement | null => {
      const p = inst.pattern ? asm.patterns?.find((q) => q.id === inst.pattern!.id) : undefined;
      if (p) {
        const from = asm.instances.find((i) => i.id === p.source)?.name ?? "its source";
        return h("span", { class: "tag", "data-key": "pattern-tag", title: p.kind === "mirror" ? `${p.name}: the mirror image of ${from}. The placement follows ${from}` : `${p.name}: a copy that follows ${from}. Dissolve it in the panel of the part to make it independent` }, p.kind === "mirror" ? "mirror" : "copy");
      }
      const opposite = partOf(asm, inst)?.mirrorOf ? asm.parts.find((q) => q.id === partOf(asm, inst)!.mirrorOf) : undefined;
      return opposite ? h("span", { class: "tag", "data-key": "pattern-tag", title: `The part is the opposite hand of ${opposite.name}` }, "opp. hand") : null;
    };
    const rowOf = (inst: AsmInstance, child: boolean): HTMLElement => {
      const err = Object.keys(this.built.get(inst.part)?.result.errors ?? {}).length;
      const row = h(
        "div",
        {
          class: `row${inst.id === this.selected || this.multi?.parts.has(inst.id) ? " selected" : ""}${inst.faint && !inst.hidden ? " faint" : ""}${inst.hidden ? " suppressed" : ""}${err ? " error" : ""}`,
          "data-id": inst.id,
          title: err ? "This part has features with errors. Edit the part to see the errors" : inst.faint && !inst.hidden ? FAINT_TIP : shown(inst) !== inst.name ? inst.name : "",
          onclick: (ev: MouseEvent) => this.rowClick(ev, "part", inst.id),
          ondblclick: () => this.editPart(inst.id),
          draggable: "true",
          ondragstart: (ev: DragEvent) => this.dragStartRow(ev, { part: inst.id }),
          ondragend: () => this.dragEndRow(),
          oncontextmenu: (ev: MouseEvent) => {
            ev.preventDefault();
            this.deps.partMenu(inst.id, ev.clientX, ev.clientY);
          },
        },
        h("span", { class: "swatch", style: `background:${inst.color ?? PART_COLORS[0]}` }),
        h("span", { class: "name" }, shown(inst)),
        sizeTag(inst),
        inst.fixed ? h("span", { class: "tag", title: "Fixed in place: mates move the other parts" }, "fixed") : null,
        patternTag(inst),
        err ? h("span", { class: "badge", html: "!" }) : null,
        h("button", {
          class: "rowbtn eye",
          title: inst.hidden ? "Show" : "Hide",
          html: ICONS[inst.hidden ? "eyeoff" : "eye"],
          onclick: (ev: Event) => {
            ev.stopPropagation();
            // Option-click: faint (or back) instead of hidden.
            if ((ev as MouseEvent).altKey) return this.setPlacedFaint([inst], !inst.faint);
            this.edit(() => (inst.hidden = !inst.hidden || undefined));
            this.show();
          },
        }),
        h("button", {
          class: "rowbtn",
          title: "Delete",
          html: ICONS.trash,
          onclick: (ev: Event) => {
            ev.stopPropagation();
            this.selected = inst.id;
            this.deleteSelected();
          },
        }),
      );
      if (child) row.classList.add("child");
      return row;
    };
    // The heading of the list: the count of placed parts, and a button to show the hidden parts again while any are hidden.
    const hiddenCount = asm.instances.filter((i) => i.hidden).length;
    const total = asm.instances.length;
    document.querySelector("#left .panel-title")!.replaceChildren(
      h("span", {}, "Parts", total ? h("span", { class: "count", title: "Placed parts: a part placed three times counts three times" }, String(total)) : ""),
      hiddenCount ? h("button", { class: "showall", title: "Show the hidden parts again (I)", onclick: () => this.showAll() }, `Show ${hiddenCount} hidden`) : "",
    );
    // The arrow of a row that opens (a sub-assembly, a part placed many times, the mates of one kind of hardware): on the
    // left, where a part shows the dot of its color, and turned down when the row is open.
    const chev = (open: boolean, onclick?: (ev: Event) => void): HTMLElement =>
      h("span", { class: "chev", title: open ? "Fold" : "Open", html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>', onclick });
    // Rows inside a sub-assembly stand in from the left, one step for each level.
    const inset = (row: HTMLElement, depth: number): HTMLElement => {
      if (depth) row.style.setProperty("--depth", String(depth));
      return row;
    };
    // The placements of one level. A part placed many times there (screws, inserts) is listed as one line that opens: "Insert × 49".
    const listLevel = (all: AsmInstance[], scope: string, depth: number, whole = false): void => {
      const insts = q && !whole ? all.filter(hit) : all;
      const byPart = new Map<string, AsmInstance[]>();
      for (const i of insts) {
        const list = byPart.get(i.part);
        if (list) list.push(i);
        else byPart.set(i.part, [i]);
      }
      const done = new Set<string>();
      for (const inst of insts) {
        if (done.has(inst.part)) continue;
        const same = byPart.get(inst.part)!;
        if (same.length <= 3) {
          el.append(inset(rowOf(inst, false), depth));
          continue; // its other placements follow in their own turn
        }
        done.add(inst.part);
        const key = scope + inst.part;
        const part = partOf(asm, inst);
        const name = shortPart(part) ?? part?.name ?? inst.name;
        const open = this.openGroups.has(key) || same.some((i) => i.id === this.selected);
        const hidden = same.every((i) => i.hidden);
        el.append(
          inset(
            h(
              "div",
              {
                class: `row group${open ? " open" : ""}${same.every((i) => i.faint) && !hidden ? " faint" : ""}${hidden ? " suppressed" : ""}`,
                "data-part": inst.part,
                title: open ? "Click to fold the list of placements" : "Click to list the placements",
                oncontextmenu: (ev: MouseEvent) => {
                  ev.preventDefault();
                  this.deps.placementsMenu(same.map((i) => i.id), ev.clientX, ev.clientY);
                },
                onclick: () => {
                  if (open) {
                    this.openGroups.delete(key);
                    if (same.some((i) => i.id === this.selected)) this.selected = null;
                    this.applySelection();
                  } else this.openGroups.add(key);
                  this.render();
                },
              },
              chev(open),
              h("span", { class: "name" }, name),
              h("span", { class: "tag" }, `× ${same.length}`),
              // The same two buttons as on a sub-assembly, for every placement on the line.
              h("button", { class: "rowbtn eye", title: hidden ? `Show the ${same.length} placements` : `Hide the ${same.length} placements`, html: ICONS[hidden ? "eyeoff" : "eye"], onclick: (ev: Event) => { ev.stopPropagation(); if ((ev as MouseEvent).altKey) this.setPlacedFaint(same, !same.every((i) => i.faint)); else this.setPlacedHidden(same, !hidden); } }),
              h("button", { class: "rowbtn", title: `Delete the ${same.length} placements`, html: ICONS.trash, onclick: (ev: Event) => { ev.stopPropagation(); this.deletePlaced(same, name); } }),
            ),
            depth,
          ),
        );
        if (open) for (const i of same) el.append(inset(rowOf(i, true), depth + 1));
      }
    };
    // Hardware (screws, inserts) and the other purchased parts, at the top: each one line that selects the set as a
    // whole, hides the set, or opens the list.
    const boughtRow = (setId: string, label: string, tip: string): void => {
      const members = this.membersOf(setId);
      if (!members.length) return;
      const whole = !q || label.toLowerCase().includes(q);
      const found = whole ? members.length : members.filter(hit).length;
      if (!found) return;
      const open = this.openSubs.has(setId) || members.some((i) => i.id === this.selected) || !whole;
      const hidden = members.every((i) => i.hidden);
      el.append(
        h(
          "div",
          {
            class: `row group sub bought${open ? " open" : ""}${hidden ? " suppressed" : ""}${this.selectedGroup === setId ? " selected" : ""}`,
            "data-group": setId,
            title: `${tip}: ${members.length} placed. Click to select all ${members.length} together`,
            onclick: () => this.selectGroup(setId),
          },
          chev(open, (ev: Event) => {
            ev.stopPropagation();
            if (open) {
              this.openSubs.delete(setId);
              if (members.some((i) => i.id === this.selected)) this.selected = null;
              this.applySelection();
            } else this.openSubs.add(setId);
            this.render();
          }),
          h("span", { class: "name" }, label),
          h("span", { class: "tag" }, whole ? `${members.length} parts` : `${found} found`),
          h("button", { class: "rowbtn eye", title: hidden ? `Show the ${label.toLowerCase()}` : `Hide the ${label.toLowerCase()}`, html: ICONS[hidden ? "eyeoff" : "eye"], onclick: (ev: Event) => { ev.stopPropagation(); this.setGroupHidden(setId, !hidden); } }),
        ),
      );
      if (open) listLevel(members, `${setId}:`, 1, whole);
    };
    boughtRow(HARDWARE_SET, "Hardware", "Screws, nuts, inserts and other small bought pieces");
    boughtRow(PURCHASED, "Purchased parts", "Bought components, such as rails and motors");
    // Sub-assemblies first, each a line that opens, with one button to hide or show and one to delete everything inside.
    const groups = asm.groups ?? [];
    const directly = new Map<string, AsmInstance[]>();
    for (const i of asm.instances) {
      const k = i.group ?? "";
      const list = directly.get(k);
      if (list) list.push(i);
      else directly.set(k, [i]);
    }
    const kids = new Map<string, AsmGroup[]>();
    for (const g of groups) {
      const k = g.parent ?? "";
      const list = kids.get(k);
      if (list) list.push(g);
      else kids.set(k, [g]);
    }
    const inside = new Map<string, AsmInstance[]>();
    const allIn = (g: AsmGroup): AsmInstance[] => {
      let list = inside.get(g.id);
      if (!list) {
        list = [...(directly.get(g.id) ?? [])];
        // One push at a time: a sub-assembly can hold half a million parts, too many to pass to one call.
        for (const c of kids.get(g.id) ?? []) for (const i of allIn(c)) list.push(i);
        inside.set(g.id, list);
      }
      return list;
    };
    const listGroups = (parent: string, depth: number, whole = false): void => {
      for (const g of kids.get(parent) ?? []) {
        const members = allIn(g);
        if (!members.length) continue;
        // While finding, a sub-assembly whose name holds the text is listed whole; another is listed with the parts found inside.
        const inner = whole || !q || g.name.toLowerCase().includes(q);
        const found = inner ? members.length : members.filter(hit).length;
        if (!found) continue;
        const hidden = members.every((i) => i.hidden);
        const open = this.openSubs.has(g.id) || members.some((i) => i.id === this.selected) || !inner;
        el.append(
          inset(
            h(
              "div",
              {
                class: `row group sub${open ? " open" : ""}${members.every((i) => i.faint) && !hidden ? " faint" : ""}${hidden ? " suppressed" : ""}${this.selectedGroup === g.id || this.multi?.groups.has(g.id) ? " selected" : ""}`,
                "data-group": g.id,
                title: members.every((i) => i.faint) && !hidden ? FAINT_TIP : `Sub-assembly ${g.name}: ${members.length} placed parts. Click to select the sub-assembly as a whole`,
                // A click selects the sub-assembly as a whole. Only the arrow opens or folds the list of its parts.
                onclick: (ev: MouseEvent) => this.rowClick(ev, "group", g.id),
                oncontextmenu: (ev: MouseEvent) => {
                  ev.preventDefault();
                  this.deps.groupMenu(g.id, ev.clientX, ev.clientY);
                },
                draggable: "true",
                ondragstart: (ev: DragEvent) => this.dragStartRow(ev, { group: g.id }),
                ondragend: () => this.dragEndRow(),
                ondragover: (ev: DragEvent) => this.dragOverTarget(ev, g.id),
                ondragleave: (ev: DragEvent) => (ev.currentTarget as HTMLElement).classList.remove("drop"),
                ondrop: (ev: DragEvent) => this.dropOn(ev, g.id),
              },
              // Only the arrow opens or folds the list of parts.
              chev(open, (ev: Event) => {
                ev.stopPropagation();
                if (open) {
                  this.openSubs.delete(g.id);
                  if (members.some((i) => i.id === this.selected)) this.selected = null;
                  this.applySelection();
                } else this.openSubs.add(g.id);
                this.render();
              }),
              h("span", { class: "name" }, g.name),
              h("span", { class: "tag" }, inner ? `${members.length} parts` : `${found} found`),
              h("button", { class: "rowbtn eye", title: hidden ? "Show the parts of the sub-assembly" : "Hide the parts of the sub-assembly", html: ICONS[hidden ? "eyeoff" : "eye"], onclick: (ev: Event) => { ev.stopPropagation(); if ((ev as MouseEvent).altKey) this.setPlacedFaint(members, !members.every((i) => i.faint)); else this.setGroupHidden(g.id, !hidden); } }),
              h("button", { class: "rowbtn", title: "Delete the sub-assembly and the parts inside", html: ICONS.trash, onclick: (ev: Event) => { ev.stopPropagation(); this.deleteGroup(g.id); } }),
            ),
            depth,
          ),
        );
        if (open) {
          listGroups(g.id, depth + 1, inner && !!q);
          listLevel(directly.get(g.id) ?? [], `${g.id}:`, depth + 1, inner && !!q);
        }
      }
    };
    listGroups("", 0);
    listLevel(directly.get("") ?? [], "", 0);
    // The overlaps and the mates are left out while a part is being found.
    if (q) {
      if (!el.querySelector(".row")) el.append(h("div", { class: "empty" }, `No part has “${this.find.trim()}” in the name.`));
      return;
    }
    const nameOf = (id: string) => asm.instances.find((i) => i.id === id)?.name ?? "a missing part";
    if (this.overlapsFound) {
      el.append(h("div", { class: "panel-title sub" }, "Overlaps"));
      if (!this.overlapsFound.length) el.append(h("div", { class: "empty" }, "No parts overlap."));
      for (const o of this.overlapsFound) {
        el.append(
          h(
            "div",
            {
              class: "row overlap error",
              title: o.failed ? "The kernel could not intersect these two parts, so the check cannot tell if they overlap. Click to show both" : "These two parts share volume. Click to show both",
              onclick: () => {
                this.selected = null;
                this.selectedMate = null;
                this.deps.viewer.setPlacedHandle(null);
                this.deps.viewer.setPlacedHighlight(null, [o.a, o.b]);
              },
            },
            h("span", { class: "badge", html: o.failed ? "?" : "!" }),
            h("span", { class: "name" }, `${nameOf(o.a)} and ${nameOf(o.b)}`),
            h("span", { class: "tag" }, o.failed ? "not checked" : `${fmtNum(o.volume, o.volume < 10 ? 2 : 0)} mm³`),
          ),
        );
      }
    }
    // The two parts of a row of a check, picked out in the view.
    const showPair = (a: string, b: string): void => {
      this.selected = null;
      this.selectedMate = null;
      this.deps.viewer.setPlacedHandle(null);
      this.deps.viewer.setPlacedHighlight(null, [a, b]);
    };
    const unit = getLengthUnit();
    if (this.clearanceFound) {
      const { limit, pairs } = this.clearanceFound;
      el.append(h("div", { class: "panel-title sub" }, "Clearance"));
      const field = numberInput(limit, (v) => void this.checkClearance(v), { length: true, digits: 3, ok: (v) => v > 0, class: "limit", title: "Pairs of parts closer than this, not touching. Hardware is left out" });
      el.append(h("label", { class: "checkline" }, h("span", {}, "Closer than"), field, h("span", {}, unit)));
      if (!pairs.length) el.append(h("div", { class: "empty" }, "None."));
      for (const c of pairs) {
        el.append(
          h("div", { class: "row overlap", title: "Click to show both", onclick: () => showPair(c.a, c.b) },
            h("span", { class: "badge", html: "!" }),
            h("span", { class: "name" }, `${nameOf(c.a)} and ${nameOf(c.b)}`),
            h("span", { class: "tag" }, `${fmtLen(c.gap, 3)} ${unit}`),
          ),
        );
      }
    }
    if (this.alignFound) {
      const pairs = this.alignFound;
      const lined = pairs.filter((q) => linedUp(q, ALIGN_TOL)).length;
      el.append(h("div", { class: "panel-title sub" }, "Hole Alignment"));
      el.append(h("div", { class: "empty" }, pairs.length ? `${lined} of ${pairs.length} line up.` : "No hole meets a hole, pin or screw of another part."));
      // The lines that are off, one row for each two placements, with the largest distance between center lines.
      const groups = new Map<string, Pairing[]>();
      for (const q of pairs) {
        if (linedUp(q, ALIGN_TOL)) continue;
        const k = `${q.a.id}|${q.b!.id}`;
        groups.set(k, [...(groups.get(k) ?? []), q]);
      }
      for (const list of groups.values()) {
        const [a, b] = [list[0].a, list[0].b!];
        const most = Math.max(...list.map((q) => q.offset));
        // One move of the first part lines up every pair only where all are off by the same move.
        const same = list.every((q) => Math.hypot(q.shift[0] - list[0].shift[0], q.shift[1] - list[0].shift[1], q.shift[2] - list[0].shift[2]) < 1e-3 && q.angle < 0.1);
        const move = list[0].shift.map((v) => fmtLen(v, 3)).join(", ");
        el.append(
          h("div", { class: "row overlap", title: same ? `Moving ${a.name} by ${move} ${unit} lines up ${list.length === 1 ? "the two" : `all ${list.length}`}` : "The two parts space their holes differently", onclick: () => showPair(a.id, b.id) },
            h("span", { class: "badge", html: "!" }),
            h("span", { class: "name" }, `${a.name} and ${b.name}`),
            h("span", { class: "tag" }, `${list.length > 1 ? `${list.length} × ` : ""}${fmtLen(most, 3)} ${unit}`),
          ),
        );
      }
    }
    const mates = asm.mates ?? [];
    if (!mates.length) return;
    el.append(h("div", { class: "panel-title sub" }, "Mates"));
    const mateRow = (m: Mate, label: string, child: boolean): HTMLElement => {
      const err = this.mateErrors[m.id];
      const row = h(
        "div",
        {
          class: `row mate${m.id === this.selectedMate ? " selected" : ""}${err ? " error" : ""}`,
          "data-mate": m.id,
          title: err ?? `${nameOf(m.a.inst)} to ${nameOf(m.b.inst)}`,
          onclick: () => this.selectMate(m.id === this.selectedMate ? null : m.id),
        },
        h("span", { html: ICONS.mate.replace("<svg", '<svg class="ficon"') }),
        h("span", { class: "name" }, label),
        err ? h("span", { class: "badge", html: "!" }) : null,
        h("button", { class: "rowbtn", title: "Delete", html: ICONS.trash, onclick: (ev: Event) => { ev.stopPropagation(); this.deleteMate(m.id); } }),
      );
      if (child) {
        row.classList.add("child");
        row.style.setProperty("--depth", "1");
      }
      return row;
    };
    // The mates that hold hardware (two for each screw put into a hole) are listed as one line for each kind of
    // hardware, and the line opens: "M4 x 12 screw, 10 mates".
    const hardwarePart = (m: Mate): AsmPart | undefined => {
      const inst = asm.instances.find((i) => i.id === m.a.inst);
      const part = inst && partOf(asm, inst);
      return part && HARDWARE.some((f) => f.standard === part.source) ? part : undefined;
    };
    const short = (part: AsmPart): string => shortPart(part) ?? part.name;
    const listed = new Set<string>();
    for (const m of mates) {
      const part = hardwarePart(m);
      if (!part) {
        el.append(mateRow(m, `${m.name}: ${nameOf(m.a.inst)} to ${nameOf(m.b.inst)}${m.pitch ? `, ${fmtLen(m.pitch, 3)} ${getLengthUnit()}/turn` : m.kind === "gear" && m.ratio ? `, ratio ${fmtNum(m.ratio, 4)}` : ""}`, false));
        continue;
      }
      if (listed.has(part.id)) continue;
      listed.add(part.id);
      const group = mates.filter((q) => hardwarePart(q)?.id === part.id);
      const bad = group.filter((q) => this.mateErrors[q.id]).length;
      // A group opens by a click, and stays open while one of its mates is selected or is not met.
      const open = this.openMateGroups.has(part.id) || group.some((q) => q.id === this.selectedMate) || bad > 0;
      el.append(
        h(
          "div",
          {
            class: `row group mategroup${open ? " open" : ""}${bad ? " error" : ""}`,
            "data-mategroup": part.id,
            title: `${part.name}. ${open ? "Click to fold the mates of this hardware" : "Click to list the mates of this hardware"}`,
            onclick: () => {
              if (open) {
                this.openMateGroups.delete(part.id);
                if (group.some((q) => q.id === this.selectedMate)) this.selectedMate = null;
                this.applySelection();
              } else this.openMateGroups.add(part.id);
              this.render();
            },
          },
          chev(open),
          h("span", { class: "name" }, short(part)),
          bad ? h("span", { class: "badge", html: "!" }) : null,
          h("span", { class: "tag" }, `${group.length} ${group.length === 1 ? "mate" : "mates"}`),
        ),
      );
      // Inside the group the name of the hardware is not repeated: "Axis 3: piece 2 to Plate:1".
      if (open) for (const q of group) el.append(mateRow(q, `${q.name}: piece ${nameOf(q.a.inst).split(":").pop()} to ${nameOf(q.b.inst)}`, true));
    }
  }

  /** The rules for purchased parts, at the top of their panel: the name prefixes, and a button that runs the rules again. */
  private renderPurchaseRules(el: HTMLElement): void {
    const asm = this.asm!;
    const hardware = asm.parts.filter((p) => this.isPurchased(p) && this.isHardware(p)).length;
    const other = asm.parts.filter((p) => this.isPurchased(p) && !this.isHardware(p)).length;
    const byHand = asm.parts.filter((p) => p.purchased !== undefined && p.purchasedBy === undefined).length;
    el.append(h("div", { class: "note", "data-key": "purchase-why" }, `Distinct parts: ${hardware} hardware, ${other} other purchased${byHand ? `, ${byHand} marked by hand` : ""}.`));
    const prefixes = h("input", { type: "text", class: "wide", value: purchaseRules().prefixes.join(", "), spellcheck: false, placeholder: "none", "data-key": "purchase-prefixes", title: "A part whose name begins with one of these is purchased. Separate the prefixes with commas" });
    prefixes.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") this.findPurchasedAgain(prefixes.value);
    });
    el.append(h("div", { class: "field stack" }, h("label", {}, "Purchased: names that begin with"), prefixes));
    const r = PURCHASE_DEFAULTS;
    el.append(
      h("div", { class: "btnrow" }, h("button", { class: "btn", "data-key": "purchase-again", title: `Names that say screw, nut, washer, insert or pin, metric threads such as M4 x 12, and ISO and DIN numbers mark hardware. Catalog numbers such as 91251A540 and the prefixes above mark a purchased part, which is hardware if no larger than ${r.smallSize} mm, or shaped like a screw (no wider than ${r.screwWidth} mm, no longer than ${r.screwLength} mm). A part with no such name, placed ${r.minCount} times or more and no larger than ${r.smallSize} mm, is hardware too. A part marked by hand keeps the mark.`, onclick: () => this.findPurchasedAgain(prefixes.value) }, "Find")),
    );
  }

  /** The panel of a sub-assembly selected as a whole: one material and one finish for the parts inside. */
  private renderGroupInspector(el: HTMLElement, group: AsmGroup): void {
    const asm = this.asm!;
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    const bought = isBoughtSet(group.id);
    const virtual = isVirtualSet(group.id);
    panelHead(el, { icon: "pattern", title: group.id === HARDWARE_SET ? "Hardware" : group.id === FOUND_SET ? "Parts Found" : bought ? "Purchased Parts" : "Sub-assembly", close: () => this.selectGroup(null) });
    if (group.id === FOUND_SET) el.append(h("div", { class: "note", "data-key": "found-why" }, `Found by Claude: ${group.name}`));
    if (bought) this.renderPurchaseRules(el);
    const name = h("input", { type: "text", class: "wide", value: group.name, spellcheck: false, "data-key": "group-name" });
    name.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") name.blur();
    });
    name.addEventListener("change", () => {
      const v = name.value.trim();
      if (v && v !== group.name) {
        this.edit(() => (group.name = v));
        this.render();
      }
    });
    if (!virtual) el.append(h("div", { class: "field" }, h("label", {}, "Name"), name));
    const members = this.membersOf(group.id);
    const ids = new Set(members.map((i) => i.part));
    const parts = asm.parts.filter((q) => ids.has(q.id));
    el.append(h("div", { class: "note", "data-key": "group-count" }, `${members.length} placed part${members.length === 1 ? "" : "s"}, ${parts.length} distinct`));
    // One material and one finish for every part inside. The menus show the present value when the parts agree.
    const mats = new Set(parts.map((q) => q.doc.material?.name ?? ""));
    const fins = new Set(parts.map((q) => q.doc.finish ?? "machined"));
    const material = h("select", { class: "matsel", "data-key": "group-material", title: "Material of each part of the sub-assembly: sets the mass and the look in the Render view" }) as HTMLSelectElement;
    if (mats.size > 1) material.append(h("option", { value: "*", selected: true, disabled: true }, `${mats.size} materials`));
    material.append(h("option", { value: "", selected: mats.size === 1 && mats.has("") }, "No material"));
    material.append(...materialGroups((n) => mats.size === 1 && mats.has(n)));
    const custom = mats.size === 1 ? parts[0]?.doc.material : undefined;
    if (custom && !ALL_MATERIALS.some((q) => q.name === custom.name)) material.append(h("option", { value: custom.name, selected: true }, custom.name));
    const finish = h("select", { class: "matsel", "data-key": "group-finish", title: "Surface finish of each part of the sub-assembly, shown in the Render view" }) as HTMLSelectElement;
    if (fins.size > 1) finish.append(h("option", { value: "*", selected: true, disabled: true }, `${fins.size} finishes`));
    for (const f of FINISHES) finish.append(h("option", { value: f.id, selected: fins.size === 1 && fins.has(f.id), title: f.note }, `${f.label} finish`));
    material.addEventListener("change", () => {
      const q = ALL_MATERIALS.find((x) => x.name === material.value);
      if (material.value === "" || q) this.setGroupLook(group.id, { material: q ? { name: q.name, density: q.density } : null });
    });
    finish.addEventListener("change", () => this.setGroupLook(group.id, { finish: finish.value as Finish }));
    // The two menus span the panel, as in the part panel, so long names show in full.
    el.append(h("div", { class: "matrow" }, magnetNote(), material, finish));
    // The mass of the parts inside, from the materials set so far.
    const rows = billOfMaterials({ ...asm, instances: members }, (id) => this.built.get(id)?.result.volume, undefined, { all: true });
    const known = rows.filter((r) => r.total !== null);
    if (known.length) {
      const bare = rows.filter((r) => r.total === null).reduce((n, r) => n + r.count, 0);
      el.append(h("div", { class: "field", "data-key": "group-mass" }, h("label", {}, "Mass"), h("b", {}, fmtMass(known.reduce((sum, r) => sum + r.total!, 0)))));
      if (bare) el.append(h("div", { class: "note" }, `${bare} placed part${bare === 1 ? " has" : "s have"} no material and ${bare === 1 ? "is" : "are"} left out of the mass.`));
    }
    // A part is one document: a placement of the same part outside the sub-assembly takes the change too.
    const inside = new Set(members.map((i) => i.id));
    const outside = asm.instances.filter((i) => ids.has(i.part) && !inside.has(i.id)).length;
    if (outside) el.append(h("div", { class: "note", "data-key": "group-outside" }, `${outside} placement${outside === 1 ? "" : "s"} of the same parts outside the sub-assembly take${outside === 1 ? "s" : ""} the same material and finish.`));
    if (!virtual) {
      // Kept out of the parts list: reference parts, or a second position of a moving set drawn for the record.
      const inBom = h("input", { type: "checkbox", checked: group.bom !== false, "data-key": "group-in-bom" }) as HTMLInputElement;
      inBom.addEventListener("change", () => {
        this.edit(() => {
          if (inBom.checked) delete group.bom;
          else group.bom = false;
        });
        this.render();
      });
      el.append(h("label", { class: "check", title: "Clear for reference parts, such as the structure that holds the assembly, or for a second position of a moving set: the parts list, the CSV files of the list and the parts list of a drawing leave the parts inside out" }, inBom, "In the parts list"));
    }
    const hidden = members.every((i) => i.hidden);
    el.append(
      h("div", { class: "btnrow" },
        h("button", { class: "btn", "data-key": "group-hide", onclick: () => this.setGroupHidden(group.id, !hidden) }, hidden ? "Show" : "Hide"),
        ...(virtual ? [] : [h("button", { class: "btn", "data-key": "group-dissolve", title: "Move the parts and sub-assemblies inside up one level, and remove this sub-assembly", onclick: () => this.dissolveSubassembly(group.id) }, "Dissolve")]),
        h("button", { class: "btn danger", "data-key": "group-delete", onclick: () => this.deleteGroup(group.id) }, "Delete")),
    );
  }

  /** The panel of several rows selected together. */
  private renderMultiInspector(el: HTMLElement): void {
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    const members = this.multiMembers();
    panelHead(el, { icon: "pattern", title: "Selection", close: () => this.select(null) });
    const rows = this.selectedRows().length;
    el.append(h("div", { class: "note", "data-key": "multi-count" }, `${rows} rows, ${members.length} placed part${members.length === 1 ? "" : "s"}`));
    const hidden = members.every((i) => i.hidden);
    el.append(
      h("div", { class: "btnrow" },
        h("button", { class: "btn primary", "data-key": "multi-make", title: "Put the selected parts and sub-assemblies under a new sub-assembly", onclick: () => this.makeSubassembly() }, "Make Sub-assembly"),
        h("button", { class: "btn", "data-key": "multi-hide", onclick: () => this.setPlacedHidden(members, !hidden) }, hidden ? "Show" : "Hide")),
    );
  }

  /**
   * Give the parts of the assembly the materials named in a parts list: a CSV with a column of part numbers (or
   * names) and a column headed Material, as SolidWorks saves from a bill of materials. One undo step. The panel then
   * shows what was matched. Returns a message if the file cannot be read as a parts list.
   */
  importPartsList(file: string, text: string): string | null {
    const asm = this.asm;
    if (!asm) return "No assembly is open";
    const list = readPartsList(text);
    if (typeof list === "string") {
      this.deps.toast(`${file}: ${list}`, 4200);
      return list;
    }
    const plan = planMaterials(list, asm.parts.map((p) => ({ id: p.id, name: p.name })));
    const partOfId = new Map(asm.parts.map((p) => [p.id, p]));
    const change = plan.set.filter((s) => partOfId.get(s.part)!.doc.material?.name !== s.entry.name);
    if (change.length) {
      this.edit(() => {
        for (const s of change) {
          const part = partOfId.get(s.part)!;
          // A part document is replaced, never changed in place: the undo steps hold the documents by reference.
          part.doc = { ...part.doc, material: { name: s.entry.name, density: s.entry.density } };
        }
      });
    }
    this.selected = null;
    this.selectedMate = null;
    this.selectedGroup = null;
    this.showBom = false;
    this.showHardware = false;
    this.showShapes = false;
    this.listReport = { file, plan, columns: list.columns, changed: change.length };
    this.show();
    this.renderHistory();
    return null;
  }

  /** Choose a parts list file and read the materials from the file. */
  pickPartsList(): void {
    const input = h("input", { type: "file", accept: ".csv,.txt,text/csv" }) as HTMLInputElement;
    input.addEventListener("change", () => {
      const f = input.files?.[0];
      if (f) void f.text().then((t) => this.importPartsList(f.name, t));
    });
    input.click();
  }

  private renderListReport(el: HTMLElement): void {
    const r = this.listReport!;
    const asm = this.asm!;
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    panelHead(el, { icon: "list", title: "Materials from Parts List", closeTitle: "Close", close: () => { this.listReport = null; this.renderInspector(); } });
    const plural = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
    const { set, unknown, unmatched, missing, blank } = r.plan;
    const same = set.length - r.changed;
    el.append(h("div", { class: "note", "data-key": "list-summary" }, `${r.file}: ${plural(set.length, "part takes", "parts take")} a material from the list${same ? ` (${same} had that material already)` : ""}.`));
    // A table of material names, with how many rows (or parts) each covers.
    const table = (key: string, head: [string, string], pairs: [string, string][]) => {
      const t = h("table", { class: "bom", "data-key": key });
      t.append(h("tr", {}, h("th", {}, head[0]), h("th", {}, head[1])));
      for (const [a, b] of pairs) t.append(h("tr", {}, h("td", {}, a), h("td", {}, b)));
      return t;
    };
    const near = [...new Map(set.filter((s) => !s.exact).map((s) => [`${s.row.material}\u0000${s.entry.name}`, [s.row.material, s.entry.name] as [string, string]])).values()];
    if (near.length) {
      el.append(h("div", { class: "note" }, "The list names a family or a grade that the library lacks; the parts below take the nearest material. Check these parts before relying on the mass."));
      el.append(table("list-nearest", ["In the list", "Nearest"], near));
    }
    if (unknown.length) {
      el.append(h("div", { class: "note" }, `${plural(unknown.length, "row names a material", "rows name materials")} not in the library. Those parts keep the material they had.`));
      el.append(table("list-unknown", ["Material", "Part"], unknown.map((q) => [q.material, q.number || q.description])));
    }
    const names = (rows: string[]) => (rows.length > 12 ? `${rows.slice(0, 12).join(", ")} and ${rows.length - 12} more` : rows.join(", "));
    if (unmatched.length) el.append(h("div", { class: "note", "data-key": "list-unmatched" }, `${plural(unmatched.length, "row matches", "rows match")} no part of the assembly: ${names(unmatched.map((q) => q.number || q.description))}.`));
    if (missing.length) {
      const nameOf = new Map(asm.parts.map((p) => [p.id, p.name]));
      el.append(h("div", { class: "note", "data-key": "list-missing" }, `${plural(missing.length, "part is", "parts are")} not in the list: ${names(missing.map((id) => nameOf.get(id) ?? ""))}.`));
    }
    if (blank) el.append(h("div", { class: "note" }, `${plural(blank, "row gives", "rows give")} no material.`));
    const cols = [r.columns.number, r.columns.description, r.columns.material].filter(Boolean).join(", ");
    el.append(h("div", { class: "note source" }, `Columns read: ${cols}. A part matches the row whose part number is the name of the part, or begins the name.`));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => this.pickPartsList() }, "Read Another")));
  }

  private renderBom(el: HTMLElement): void {
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    panelHead(el, { icon: "list", title: "Parts List", closeTitle: "Close", close: () => this.toggleBom() });
    const rows = this.bomRows();
    const table = h("table", { class: "bom" });
    table.append(h("tr", {}, h("th", {}, "Part"), h("th", { class: "num" }, "Qty"), h("th", { class: "num" }, "Mass")));
    for (const r of rows) {
      const mag = r.magnetic ? `, ${MAGNETISM_LABEL[r.magnetic].toLowerCase()}` : "";
      const ident = [r.number && `Part number ${r.number}`, r.vendor && `from ${r.vendor}`].filter(Boolean).join(", ");
      table.append(h("tr", { title: `${ident ? ident + ". " : ""}${r.description ? r.description + ". " : ""}${r.pieces ? `With ${r.pieces.join(", ")}. ` : ""}${r.purchased === "hardware" ? "Hardware. " : r.purchased ? "Purchased. " : ""}${r.material ? r.material + mag : "No material set: open the part and choose a material to get the mass"}` }, h("td", {}, r.name), h("td", { class: "num" }, String(r.count)), h("td", { class: "num" }, r.total === null ? "" : fmtMass(r.total))));
    }
    const known = rows.filter((r) => r.total !== null);
    table.append(h("tr", { class: "total" }, h("td", {}, "Total"), h("td", { class: "num" }, String(rows.reduce((s, r) => s + r.count, 0))), h("td", { class: "num" }, known.length ? fmtMass(known.reduce((s, r) => s + r.total!, 0)) : "")));
    el.append(table);
    if (known.length < rows.length) el.append(h("div", { class: "note" }, "Parts with no material are left out of the mass."));
    const asm = this.asm!;
    const out = asm.instances.length - bomInstances(asm).length;
    if (out) el.append(h("div", { class: "note", "data-key": "bom-out" }, `${out} placed part${out === 1 ? " is" : "s are"} kept out of the list: parts and sub-assemblies with In the Parts List cleared.`));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void this.exportBom() }, "Save CSV"), h("button", { class: "btn", "data-key": "bom-tree", title: "Save the list indented by sub-assembly, with the quantity in each sub-assembly and the total in the assembly", onclick: () => void this.exportBomTree() }, "Save by Sub-assembly"), h("button", { class: "btn", "data-key": "read-materials", title: "Give the parts the materials named in a parts list: a CSV with a column of part numbers and a column headed Material, as SolidWorks saves from a bill of materials", onclick: () => this.pickPartsList() }, "Read Materials"), h("button", { class: "btn", "data-key": "find-purchased", title: "Mark the screws, inserts and other bought parts by name, and else by count and size. They are then listed together at the top of the parts list", onclick: () => this.findPurchasedAgain(purchaseRules().prefixes.join(", ")) }, "Find Purchased")));
  }

  private renderHardware(el: HTMLElement): void {
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    panelHead(el, { icon: "hardware", title: "Hardware", closeTitle: "Close", close: () => this.toggleHardware(), explain: "hardware" });
    const family = hardwareFamily(this.hw.kind);
    if (!family.sizes.includes(this.hw.size)) {
      // A change of type keeps the diameter where the new type has that diameter: an M4 screw, then a 4 mm pin.
      const bare = this.hw.size.replace(/^M/, "");
      this.hw.size = [bare, `M${bare}`, "M6", "6", "1/4-20"].find((z) => family.sizes.includes(z)) ?? family.sizes[0];
    }
    const choice = (key: string, label: string, options: [string, string, string?][], value: string, set: (v: string) => void) => {
      const opt = ([v, text]: [string, string, string?]) => h("option", { value: v }, text);
      const groups = [...new Set(options.map((o) => o[2]).filter(Boolean))] as string[];
      const sel = h("select", { class: "wide", "data-key": key }, ...(groups.length ? groups.map((g) => h("optgroup", { label: g }, ...options.filter((o) => o[2] === g).map(opt))) : options.map(opt))) as HTMLSelectElement;
      sel.value = value;
      sel.addEventListener("change", () => {
        set(sel.value);
        this.render();
      });
      return h("div", { class: "field" }, h("label", {}, label), sel);
    };
    el.append(choice("hw-kind", "Type", HARDWARE.map((f) => [f.kind, f.menu ?? f.label, f.group] as [string, string, string]), this.hw.kind, (v) => {
      // A change between a metric and an inch family restarts the length in that family's unit.
      const next = hardwareFamily(v as HardwareKind);
      if (!!next.inch !== !!family.inch && next.lengths) this.hw.length = next.inch ? next.defaultLength ?? 25.4 : 20;
      this.hw.kind = v as HardwareKind;
    }));
    el.append(choice("hw-size", family.kind === "pin" ? "Diameter" : "Size", family.sizes.map((z) => [z, family.kind === "pin" ? `${z} mm` : z]), this.hw.size, (v) => (this.hw.size = v)));
    // The part always stores millimeters; an inch family shows and takes the length in inches.
    const unitMm = family.inch ? 25.4 : 1;
    if (family.lengths) {
      const input = h("input", { type: "text", value: String(+(this.hw.length / unitMm).toFixed(4)), spellcheck: false, "data-key": "hw-length", list: "hw-lengths" });
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") {
          input.blur();
          if (!input.classList.contains("bad")) void this.addHardware();
        }
      });
      input.addEventListener("change", () => {
        const v = Number(input.value);
        input.classList.toggle("bad", !(isFinite(v) && v > 0 && v <= 1000));
        if (!input.classList.contains("bad")) this.hw.length = v * unitMm;
      });
      el.append(h("div", { class: "field" }, h("label", {}, "Length"), input, h("span", { class: "unit" }, family.inch ? "in" : "mm")));
      el.append(h("datalist", { id: "hw-lengths" }, ...family.lengths.map((l) => h("option", { value: String(+(l / unitMm).toFixed(4)) }))));
    }
    const table = h("table", { class: "bom" });
    for (const [label, v] of hardwareDims(family.kind, this.hw.size)) table.append(h("tr", {}, h("td", {}, label), h("td", { class: "num" }, family.inch ? `${+(v / 25.4).toFixed(4)} in` : `${v} mm`)));
    el.append(table);
    // Where the numbers come from, then what the model leaves out; both in small type under the table.
    el.append(h("div", { class: "note source", "data-key": "hw-source" }, `Dimensions from ${family.source}.`));
    el.append(h("div", { class: "note source explain", "data-key": "hw-note" }, family.note));
    const check = (key: string, label: string, on: boolean, set: (v: boolean) => void) => {
      const box = h("input", { type: "checkbox", checked: on, "data-key": key });
      box.addEventListener("change", () => {
        set(box.checked);
        this.renderStatus();
      });
      return h("label", { class: "check" }, box, label);
    };
    const inserting = this.tool === "insert";
    el.append(
      h(
        "div",
        { class: "btnrow" },
        h("button", { class: `btn${inserting ? " primary" : ""}`, "data-key": "hw-insert", title: "Click a hole: the piece is seated in the hole and mated there. The piece comes in from the side in view", disabled: !this.asm!.instances.length, onclick: () => this.setTool(inserting ? "move" : "insert") }, inserting ? "Stop Inserting" : "Insert"),
        h("button", { class: `btn${inserting ? "" : " primary"}`, "data-key": "hw-add", title: "Place the piece next to the assembly, to be moved or mated by hand", onclick: () => void this.addHardware() }, "Add"),
      ),
    );
    el.append(check("hw-fromhole", "Size from the hole", this.hw.fromHole, (v) => (this.hw.fromHole = v)));
    el.append(check("hw-every", "All matching holes", this.hw.everyHole, (v) => (this.hw.everyHole = v)));
    if (family.kind === "shcs" || family.kind === "bhcs") el.append(check("hw-washer", "Washer under the head", this.hw.washer, (v) => (this.hw.washer = v)));

  }

  /**
   * The Pattern and Mirror parts of the panel of a placed part. A copy made by a pattern shows its pattern and can be
   * dissolved; a source shows its patterns, with the count and the spacing to change; any other part can start a new
   * pattern or a mirrored placement.
   */
  private patternControls(el: HTMLElement, inst: AsmInstance, num: (key: string, label: string, value: number, unit: string, opts: { length?: boolean; digits?: number }, set: (v: number) => void) => HTMLElement): void {
    const asm = this.asm!;
    const AXIS: Record<"x" | "y" | "z", V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const seg = (id: string, opts: [string, string][], get: () => string, set: (v: string) => void) => segControl(opts, get(), set, { id });
    const axes: [string, string][] = [["x", "X"], ["y", "Y"], ["z", "Z"]];
    const changed = (): void => {
      this.solve(false, inst.id);
      for (const i of asm.instances) this.deps.viewer.movePlaced(i.id, i.pos, i.quat);
      this.renderTree();
      this.renderInspector();
      this.renderInfo();
      this.renderHistory();
    };
    const { source, copyOf } = patternsOf(asm, inst.id);
    if (copyOf) {
      const from = asm.instances.find((i) => i.id === copyOf.source);
      el.append(h("div", { class: "note", "data-key": "pattern-copy" }, `A copy in ${copyOf.name}. The copy follows ${from?.name ?? "the source"}`));
      el.append(h("div", { class: "btnrow" },
        h("button", { class: "btn", "data-key": "pattern-source", title: "Select the part the copies follow", onclick: () => from && this.select(from.id) }, "Select Source"),
        h("button", { class: "btn", "data-key": "pattern-dissolve", title: "Make the copy an independent part: the copy keeps the place and no longer follows the source", onclick: () => { this.edit(() => dissolveCopy(asm, inst.id)); this.render(); } }, "Dissolve")));
      return;
    }
    for (const p of source) {
      const key = `pat-${p.kind}`;
      el.append(h("div", { class: "note", "data-key": key }, `${p.name}: ${p.kind === "mirror" ? "a mirrored placement follows this part" : `${p.count * (p.dir2 ? p.count2 ?? 1 : 1)} places follow this part`}`));
      const apply = (patch: Partial<PatternSpec>): void => {
        let ok = false;
        this.edit(() => (ok = updatePattern(asm, p.id, patch)));
        if (!ok) this.deps.toast("The pattern needs between 2 and 500 places", 3000);
        changed();
        void this.rebuild();
      };
      if (p.axisOf) el.append(h("div", { class: "note", "data-key": `${key}-axis` }, `About the center line of a round face of ${asm.instances.find((i) => i.id === p.axisOf!.inst)?.name ?? "a part now deleted (the axis stays in place)"}`));
      if (p.kind !== "mirror") {
        el.append(num(`${key}-count`, p.kind === "line" ? "Count" : "Places", p.count, "", { digits: 0 }, (v) => apply({ count: Math.round(v) })));
        if (p.kind === "line") el.append(num(`${key}-spacing`, "Spacing", p.spacing, getLengthUnit(), { length: true }, (v) => apply({ spacing: v })));
        else el.append(num(`${key}-angle`, "Total angle", p.angle ?? 360, "°", {}, (v) => apply({ angle: v })));
        if (p.dir2) {
          el.append(num(`${key}-count2`, "Count 2", p.count2 ?? 1, "", { digits: 0 }, (v) => apply({ count2: Math.round(v) })));
          el.append(num(`${key}-spacing2`, "Spacing 2", p.spacing2 ?? 0, getLengthUnit(), { length: true }, (v) => apply({ spacing2: v })));
        }
      }
      el.append(h("div", { class: "btnrow" },
        h("button", { class: "btn", "data-key": `${key}-keep`, title: "Remove the pattern and keep the copies as parts of their own", onclick: () => { this.edit(() => removePattern(asm, p.id, true)); this.render(); } }, "Dissolve All"),
        h("button", { class: "btn danger", "data-key": `${key}-remove`, title: "Remove the pattern with its copies", onclick: () => { this.edit(() => removePattern(asm, p.id, false)); this.show(); this.render(); } }, "Remove")));
    }
    // A new pattern: a row or a grid along world axes, or a circle about a world axis through the origin.
    const f = this.patternForm;
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn fold", "data-key": "pattern", onclick: () => { this.patternOpen = !this.patternOpen; this.renderInspector(); } }, this.patternOpen ? "Pattern ▾" : "Pattern ▸")));
    if (this.patternOpen) {
      el.append(h("div", { class: "field" }, h("label", {}, "Shape"), seg("pat-kind", [["line", "Row"], ["circle", "Circle"]], () => f.kind, (v) => { f.kind = v as "line" | "circle"; if (f.kind === "circle") f.axis = "z"; this.renderInspector(); })));
      el.append(h("div", { class: "field" }, h("label", {}, f.kind === "line" ? "Along" : "Around"), seg("pat-axis", axes, () => f.axis, (v) => { f.axis = v as "x" | "y" | "z"; if (f.axis2 === f.axis) f.axis2 = f.axis === "x" ? "y" : "x"; this.renderInspector(); })));
      el.append(num("pcount", "Count", f.count, "", { digits: 0 }, (v) => { f.count = Math.max(2, Math.min(500, Math.round(v))); this.renderInspector(); }));
      if (f.kind === "line") {
        el.append(num("pspace", "Spacing", f.spacing, getLengthUnit(), { length: true }, (v) => { f.spacing = v; this.renderInspector(); }));
        const grid = h("input", { type: "checkbox", checked: f.grid, "data-key": "pgrid" }) as HTMLInputElement;
        grid.addEventListener("change", () => { f.grid = grid.checked; if (f.axis2 === f.axis) f.axis2 = f.axis === "x" ? "y" : "x"; this.renderInspector(); });
        el.append(h("label", { class: "check", title: "A second direction makes a grid" }, grid, "Second direction"));
        if (f.grid) {
          el.append(h("div", { class: "field" }, h("label", {}, "Along"), seg("pat-axis2", axes.filter(([v]) => v !== f.axis), () => f.axis2, (v) => { f.axis2 = v as "x" | "y" | "z"; this.renderInspector(); })));
          el.append(num("pcount2", "Count 2", f.count2, "", { digits: 0 }, (v) => { f.count2 = Math.max(1, Math.min(500, Math.round(v))); this.renderInspector(); }));
          el.append(num("pspace2", "Spacing 2", f.spacing2, getLengthUnit(), { length: true }, (v) => { f.spacing2 = v; this.renderInspector(); }));
        }
      } else {
        el.append(num("pangle", "Total angle", f.angle, "°", {}, (v) => { f.angle = v; this.renderInspector(); }));
        el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", "data-key": "pattern-pick", title: "Click a round face of a part: the copies turn about the center line of the face and follow the part when it moves. Make Pattern turns the copies about a world axis through the origin", onclick: () => { this.axisSource = inst.id; this.setTool("axis"); } }, "Pick Axis")));
      }
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "pattern-go", title: "Copies that follow this part when it moves, is mated or is replaced", onclick: () => {
        const spec: PatternSpec = f.kind === "line"
          ? { kind: "line", dir: AXIS[f.axis], count: f.count, spacing: f.spacing, ...(f.grid ? { dir2: AXIS[f.axis2], count2: f.count2, spacing2: f.spacing2 } : {}) }
          : { kind: "circle", dir: AXIS[f.axis], count: f.count, spacing: 0, angle: f.angle };
        let made: AsmPattern | null = null;
        this.edit(() => (made = addPattern(asm, inst.id, spec)));
        if (!made) return void this.deps.toast("The pattern needs between 2 and 500 places");
        this.show();
        this.deps.viewer.fit();
        this.render();
        this.deps.toast(`${(made as AsmPattern).name}: ${asm.instances.filter((i) => i.pattern?.id === (made as AsmPattern).id).length} copies follow ${inst.name}`);
      } }, "Make Pattern")));
    }
    // Mirror: a placement that is the mirror image of this one about a base plane of the assembly or a flat face.
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn fold", "data-key": "mirror", onclick: () => { this.mirrorOpen = !this.mirrorOpen; this.renderInspector(); } }, this.mirrorOpen ? "Mirror ▾" : "Mirror ▸")));
    if (this.mirrorOpen) {
      el.append(num("moffset", "Offset", this.mirrorOffset, getLengthUnit(), { length: true }, (v) => { this.mirrorOffset = v; this.renderInspector(); }));
      el.append(h("div", { class: "btnrow" },
        ...(["YZ", "XZ", "XY"] as const).map((name) => h("button", { class: "btn", "data-key": `mirror-${name}`, title: `Mirror about the ${name} plane of the assembly, moved along the normal of the plane by the offset. The mirrored part follows this part`, onclick: () => {
          const n: V3 = name === "YZ" ? [1, 0, 0] : name === "XZ" ? [0, 1, 0] : [0, 0, 1];
          this.mirrorPlacement(inst.id, { o: n.map((c) => c * this.mirrorOffset) as V3, n });
        } }, name))));
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", "data-key": "mirror-face", title: "Click a flat face of any part: the mirror plane is the plane of the face", onclick: () => { this.mirrorSource = inst.id; this.setTool("mirror"); } }, "About a Face")));
    }
  }

  private renderMateInspector(el: HTMLElement, m: Mate): void {
    const asm = this.asm!;
    const nameOf = (id: string) => asm.instances.find((i) => i.id === id)?.name ?? "a missing part";
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    const TITLE: Record<Mate["kind"], string> = { flat: "Flat Mate", parallel: "Parallel Mate", angle: "Angle Mate", axis: "Axis Mate", tangent: "Tangent Mate", gear: "Gear Mate", slot: "Slot Mate", hinge: "Hinge Mate", slider: "Slider Mate", screw: "Screw Mate", rack: "Rack and Pinion Mate" };
    panelHead(el, { icon: "mate", title: TITLE[m.kind], close: () => this.selectMate(null) });
    const err = this.mateErrors[m.id];
    if (err) el.append(h("div", { class: "error-box" }, err));
    const A = nameOf(m.a.inst);
    const B = nameOf(m.b.inst);
    el.append(h("div", { class: "note" }, `${A} to ${B}`));
    const change = (fn: () => void) => {
      this.edit(fn);
      this.solve();
      this.renderInspector();
      this.renderHistory();
    };
    // A slider under a number field: drag for a live view of the parts moving, let go to keep the value (one undo step).
    const withSlider = (row: HTMLElement, input: HTMLInputElement, lo: number, hi: number, value: number, show: (v: number) => string, set: (v: number) => void): HTMLElement => {
      const raw = (hi - lo) / 200;
      const mag = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? raw;
      const sl = h("input", { type: "range", class: "slide", min: String(lo), max: String(hi), step: String(step), value: String(value), "data-key": `${input.dataset.key}-slider`, tabindex: "-1", title: "Drag to change, with a live view" }) as HTMLInputElement;
      const fill = () => sl.style.setProperty("--p", `${Math.max(0, Math.min(100, ((Number(sl.value) - lo) / (hi - lo || 1)) * 100))}%`);
      fill();
      let live = false;
      sl.addEventListener("input", () => {
        const v = Number(sl.value);
        if (live) set(v);
        else this.edit(() => set(v)); // the first move of a drag is the undo step
        live = true;
        this.solve("live");
        input.classList.remove("bad");
        input.value = show(v);
        fill();
      });
      sl.addEventListener("change", () => {
        live = false;
        sl.blur(); // the keys go back to the app
        this.deps.changed();
        this.solve();
        this.renderHistory();
      });
      return h("div", { class: "fieldslide" }, row, sl);
    };
    // The end of a distance slider: a round number that covers the value and half the size of the assembly.
    const box = assemblyBox(asm, this.boxOf);
    const reach = box ? Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2 : 50;
    const roundUp = (v: number) => {
      const mag = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)));
      return [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= v - 1e-12) ?? v;
    };
    const farthest = (v: number) => roundUp(Math.max(Math.abs(v) * 2, reach, 1));
    const flatFamily = m.kind === "flat" || m.kind === "parallel" || m.kind === "angle";
    if (flatFamily) {
      // The same two flat faces can be held three ways.
      const seg = segControl<Mate["kind"]>([["flat", "Together"], ["parallel", "Parallel"], ["angle", "Angle"]], m.kind, (kind) => change(() => { m.kind = kind; if (kind === "angle" && m.angle === undefined) m.angle = 90; }), { id: "matekind", attr: "kind" });
      el.append(h("div", { class: "field" }, h("label", {}, "Hold"), seg));
    }
    // A round face and the round end of a slot: on the center line of the end, or anywhere along the slot.
    const slot = m.kind === "slot" ? m.slot : m.kind === "axis" ? this.slotOfMate(m) : null;
    if (slot) {
      const seg = segControl<Mate["kind"]>([["axis", "Axis"], ["slot", "Slot"]], m.kind, (kind) => change(() => {
        m.kind = kind;
        if (kind === "slot") {
          m.slot = slot;
          delete m.offset;
        } else delete m.slot;
      }), { id: "matekind", attr: "kind" });
      el.append(h("div", { class: "field" }, h("label", {}, "Hold"), seg));
    }
    const range = rangeOf(m);
    // The two ends of a range, each a field with a slider.
    // The angle of an angle mate runs from 0 to 180 degrees; the turn of a hinge from -180 to 180.
    const angle = m.kind === "angle" || m.kind === "hinge";
    const lowest = m.kind === "hinge" ? -180 : 0;
    const rangeField = (key: "min" | "max", label: string): HTMLElement => {
      const show = (v: number) => (angle ? fmtNum(v, 3) : fmtLen(v, 4));
      const input = numberInput(m[key] ?? 0, (v) => change(() => (m[key] = v)), { key, length: !angle, ok: (v) => !angle || (v >= lowest && v <= 180) });
      const far = farthest(Math.max(Math.abs(m.min ?? 0), Math.abs(m.max ?? 0)));
      const row = fieldRow(label, input, angle ? "°" : getLengthUnit());
      return withSlider(row, input, angle ? lowest : -far, angle ? 180 : far, m[key] ?? 0, show, (v) => (m[key] = v));
    };
    if (range) el.append(rangeField("min", "Min"), rangeField("max", "Max"));
    // A hinge or a slider with limits: where the part stands now, counted as the limits are.
    const now = range && (m.kind === "hinge" || m.kind === "slider") ? mateValue(m, asm.instances, this.geomOf) : null;
    if (now !== null) el.append(h("div", { class: "note", "data-key": "mate-now" }, m.kind === "hinge" ? `Turned ${fmtNum(now, 3)}° now` : `At ${fmtLen(now, 3)} ${getLengthUnit()} now`));
    if (m.kind === "angle" && !range) {
      const input = numberInput(m.angle ?? 0, (v) => change(() => (m.angle = v)), { key: "angle" });
      el.append(withSlider(fieldRow("Angle", input, "°"), input, -180, 180, m.angle ?? 0, (v) => fmtNum(v, 3), (v) => (m.angle = v)));
    }
    if ((m.kind === "flat" && !range) || m.kind === "tangent") {
      const input = numberInput(m.offset ?? 0, (v) => change(() => (m.offset = v || undefined)), { key: "offset", length: true });
      const far = farthest(m.offset ?? 0);
      el.append(withSlider(fieldRow("Distance", input, getLengthUnit()), input, -far, far, m.offset ?? 0, (v) => fmtLen(v, 4), (v) => (m.offset = v || undefined)));
    }
    if (m.kind === "flat" || m.kind === "angle" || m.kind === "hinge" || m.kind === "slider") {
      const box = h("input", { type: "checkbox", checked: !!range, "data-key": "limits" });
      const step = getLengthUnit() === "in" ? 25.4 : 10;
      box.addEventListener("change", () => change(() => {
        if (!box.checked) {
          delete m.min;
          delete m.max;
          if (m.kind === "hinge") delete m.ref;
        } else if (m.kind === "angle") {
          m.min = 0;
          m.max = m.angle !== undefined && m.angle > 0 && m.angle <= 180 ? m.angle : 90;
        } else if (m.kind === "hinge") {
          // The turn is counted from where the parts stand now.
          const a = asm.instances.find((i) => i.id === m.a.inst)!;
          const b = asm.instances.find((i) => i.id === m.b.inst)!;
          m.ref = { a: [...a.quat] as Quat, b: [...b.quat] as Quat };
          m.min = 0;
          m.max = 90;
        } else if (m.kind === "slider") {
          const at = mateValue(m, asm.instances, this.geomOf) ?? 0;
          m.min = at - step;
          m.max = at + step;
        } else {
          m.min = m.offset ?? 0;
          m.max = m.min + step;
        }
      }));
      const tip =
        m.kind === "angle" ? "The faces may stand at any angle from Min to Max, as a hinge with stops"
        : m.kind === "hinge" ? "The part may turn from Min to Max degrees, counted from where it stood when the limits were set"
        : m.kind === "slider" ? "The part may slide from Min to Max, counted from where the middles of the first two faces line up"
        : "The faces may stand any distance from Min to Max apart, as a slide with stops";
      el.append(h("label", { class: "check", title: tip }, box, "Limits"));
    }
    if (m.kind === "flat" || m.kind === "parallel") {
      const box = h("input", { type: "checkbox", checked: !!m.flip, "data-key": "flip" });
      box.addEventListener("change", () => change(() => (m.flip = box.checked || undefined)));
      el.append(h("label", { class: "check", title: "The two faces look the same way" }, box, "Flush"));
    } else if (m.kind === "axis") {
      // A center distance turns one shared line into two parallel lines (two shafts, a pin beside a hole).
      const input = numberInput(m.offset ?? 0, (v) => change(() => (m.offset = v || undefined)), { key: "distance", length: true, ok: (v) => v >= 0 });
      el.append(withSlider(fieldRow("Distance", input, getLengthUnit()), input, 0, farthest(m.offset ?? 0), m.offset ?? 0, (v) => fmtLen(v, 4), (v) => (m.offset = v || undefined)));
    } else if (m.kind === "gear") {
      const input = numberInput(m.ratio ?? 1, (v) => change(() => (m.ratio = v)), { key: "ratio", digits: 6, ok: (v) => v > 0 });
      el.append(fieldRow("Ratio", input, "", `Turns of ${B} for each turn of ${A}. For two gears: the teeth of ${A} over the teeth of ${B}`));
      const box = h("input", { type: "checkbox", checked: !!m.flip, "data-key": "flip" });
      box.addEventListener("change", () => change(() => (m.flip = box.checked || undefined)));
      el.append(h("label", { class: "check", title: "Both turn the same way, as on a belt, a chain or a ring gear" }, box, "Reverse"));
    }
    else if (m.kind === "hinge") {
      // A gap along the line between the centers of the two faces.
      const input = numberInput(m.offset ?? 0, (v) => change(() => (m.offset = v || undefined)), { key: "offset", length: true });
      el.append(h("div", { class: "note" }, "The parts turn about one shared center line"));
      el.append(fieldRow("Gap", input, getLengthUnit(), "The gap along the center line between the middles of the two faces"));
    } else if (m.kind === "slider") {
      const box = h("input", { type: "checkbox", checked: !!m.flip, "data-key": "flip" });
      box.addEventListener("change", () => change(() => (m.flip = box.checked || undefined)));
      el.append(h("div", { class: "note" }, "The parts slide along the line where the faces meet"));
      el.append(h("label", { class: "check", title: "Each pair of faces looks the same way" }, box, "Flush"));
    } else if (m.kind === "screw" || m.kind === "rack") {
      const input = numberInput(m.pitch ?? 0, (v) => change(() => (m.pitch = v)), { key: "pitch", length: true, ok: (v) => v > 0 });
      const tip = m.kind === "screw" ? `The slide of ${B} for one turn of ${A}` : `The slide of the rack ${B} for one turn of the pinion ${A}: the circumference of the pitch circle`;
      el.append(fieldRow("Pitch", input, `${getLengthUnit()}/turn`, tip));
      if (m.turn) el.append(h("div", { class: "note", "data-key": "coupled" }, `Turned ${fmtNum(m.turn[0], 3)}°, slid ${fmtLen(m.turn[1], 3)} ${getLengthUnit()}`));
      const box = h("input", { type: "checkbox", checked: !!m.flip, "data-key": "flip" });
      box.addEventListener("change", () => change(() => (m.flip = box.checked || undefined)));
      el.append(h("label", { class: "check", title: "The slide goes the other way for the same turn" }, box, "Reverse"));
    }
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn danger", onclick: () => this.deleteMate(m.id) }, "Delete")));
  }

  private renderInfo(): void {
    const asm = this.asm!;
    const el = $("partinfo");
    const box = assemblyBox(asm, this.boxOf);
    if (!box) {
      el.innerHTML = "";
      this.com = null;
      return;
    }
    const d = box.max.map((v, k) => v - box.min[k]);
    // Mass: volume times density for the parts that have a material. The center of mass weighs the center of each
    // such part (the middle of the box of the part where the kernel gave none) by the mass of the part.
    let grams = 0;
    let without = 0;
    const moment: V3 = [0, 0, 0];
    const bodies: { t: Tensor6; m: number; at: V3 }[] = []; // placed parts: inertia (density-weighted), mass and center
    let missing = false; // a part with a material and no inertia (a build read from the cache)
    for (const inst of asm.instances) {
      const part = partOf(asm, inst);
      const built = this.built.get(inst.part)?.result;
      const vol = built?.volume ?? 0;
      if (!part?.doc.material) {
        without++;
        continue;
      }
      const g = (vol / 1000) * part.doc.material.density;
      grams += g;
      const b = this.boxOf(inst.part);
      const local = built?.centerOfMass ?? (b ? ([0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2) as V3) : null);
      if (!local) continue;
      const at = rotate(inst.quat, local);
      for (let k = 0; k < 3; k++) moment[k] += g * (at[k] + inst.pos[k]);
      if (built?.inertia) {
        const cols = [rotate(inst.quat, [1, 0, 0]), rotate(inst.quat, [0, 1, 0]), rotate(inst.quat, [0, 0, 1])];
        const R = [0, 1, 2].map((i) => [0, 1, 2].map((j) => cols[j][i]));
        const rho = part.doc.material.density;
        bodies.push({ t: turnTensor(built.inertia.map((x) => x * rho) as Tensor6, R), m: (vol / 1000) * rho * 1000, at: at.map((x, k) => x + inst.pos[k]) as V3 });
      } else missing = true;
    }
    this.com = grams > 0 ? (moment.map((v) => v / grams) as V3) : null;
    // Inertia of the assembly about its center of mass: each part's tensor turned to its placement, then the parallel-axis shift.
    let inertia = "";
    if (this.com && bodies.length && !missing) {
      let total: Tensor6 = [0, 0, 0, 0, 0, 0];
      for (const b of bodies) total = shiftTensor(b.t, b.m, b.at.map((x, k) => x - this.com![k]) as V3).map((x, i) => x + total[i]) as Tensor6;
      const { values, unit } = scaledTensor(total, 1, getLengthUnit());
      inertia = `<details class="massprops" data-key="massprops" title="Inertia of the placed parts with a material about the center of mass of the assembly, in ${unit}"><summary>Inertia</summary>${inertiaTables(values, unit)}</details>`;
    }
    const n = asm.instances.length;
    el.innerHTML =
      `<div><b>${fmtLen(d[0], 2)} × ${fmtLen(d[1], 2)} × ${fmtLen(d[2], 2)}</b> ${getLengthUnit()}</div>` +
      // A warning sign after the mass while placed parts have no material: the tip says what the mass leaves out.
      (grams > 0 ? `<div>Mass <b>${fmtMass(grams)}</b>${without ? `<span class="nomat" title="The mass leaves out ${without} placed part${without === 1 ? "" : "s"} with no material. Part Info sets the material of a part">${ICONS.warn}</span>` : ""}</div>` : "") +
      (this.com ? `<div>Center of mass <b>${this.com.map((v) => fmtLen(v, 2)).join(", ")}</b> ${getLengthUnit()}</div>` : "") +
      inertia;
    if (n > 1) {
      const slider = h("input", { type: "range", min: "0", max: "100", step: "1", value: String(Math.round(this.explode * 100)), id: "explode", title: "Exploded view: the parts are drawn apart so that each part can be seen. The assembly does not change" });
      slider.addEventListener("input", () => this.setExplode(Number(slider.value) / 100));
      // Let go, the slider gives the keys back to the assembly (K checks for overlaps, Space fits the view).
      slider.addEventListener("change", () => slider.blur());
      el.append(h("label", { class: "explode" }, h("span", {}, "Explode"), slider));
    }
  }

  /**
   * The list of palettes and looks under the Colors button. Each part keeps its position in the palette when the palette
   * changes. By kind and Clay draw the parts in the colors of metals or of clay, and One color draws them all in one color
   * of the palette; the three keep the colors of the parts for later.
   */
  private toggleColors(): void {
    const menu = $("menu");
    if (!menu.hidden && menu.querySelector("[data-palette]")) return void (menu.hidden = true);
    const asm = this.asm!;
    const MODES: Record<string, ColorMode> = { "By kind": "kind", Clay: "clay" };
    // The entry in use is marked; under One color, its own row is marked and no palette is.
    const current = asm.colorMode === "one" ? "One color" : Object.keys(MODES).find((n) => MODES[n] === asm.colorMode) ?? (PALETTES[asm.palette ?? ""] ? asm.palette! : UNNAMED_PALETTE);
    const choose = (name: string): void => {
      menu.hidden = true;
      const mode = MODES[name];
      this.edit(() => {
        delete asm.oneColor;
        if (mode) asm.colorMode = mode;
        else {
          delete asm.colorMode;
          setPalette(asm, name);
        }
      });
      this.show();
    };
    // One color: all the parts in the color picked from the grid, or from the system color picker.
    const chooseOne = (color: string): void => {
      menu.hidden = true;
      this.edit(() => {
        asm.colorMode = "one";
        asm.oneColor = color;
      });
      this.show();
    };
    const place = (): void => {
      const r = $("colorsbtn").getBoundingClientRect();
      menu.hidden = false;
      menu.style.top = `${r.bottom + 6}px`;
      menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    };
    const entry = (name: string, colors: readonly string[], pick = () => choose(name)) =>
      h("button", { class: name === current ? "on" : "", "data-palette": name, onclick: pick }, h("span", {}, name), h("span", { class: "palchips" }, ...colors.map((c) => h("i", { style: `background:${c}` }))));
    // All parts in the colors of the palette: the parts colored from outside the palette take colors of the palette
    // now and at each change of palette. Off, the colors stay as they are.
    const all = h("input", { type: "checkbox", checked: !!asm.paletteAll, "data-key": "palette-all" }) as HTMLInputElement;
    all.addEventListener("change", () => {
      this.edit(() => {
        if (all.checked) {
          asm.paletteAll = true;
          paletteEveryPart(asm);
        } else delete asm.paletteAll;
      });
      this.show();
    });
    // The list of palettes and looks.
    const list = (): void => {
      menu.innerHTML = "";
      menu.append(
        ...Object.keys(PALETTES).map((name) => entry(name, PALETTES[name])),
        h("hr"),
        entry("By kind", [...KIND_COLORS.made.slice(0, 2), KIND_COLORS.hardware[0], ...KIND_COLORS.purchased.slice(0, 2)]),
        entry("Clay", [CLAY_COLOR]),
        // The chips of One color: the color in use, or a spread of colors from the palettes.
        entry("One color", asm.colorMode === "one" && asm.oneColor ? [asm.oneColor] : ["#1f5f8b", "#2aa198", "#f2c14e", "#e4572e", "#b8477f", "#5f4391", "#66686d", "#eef2f8"], grid),
        h("hr"),
        h("label", { class: "palall", title: "Parts colored by their STEP file, or in any color from outside the palette, take colors of the palette as well" }, all, h("span", {}, "All parts in the colors of the palette")),
      );
      place();
    };
    // The grid of One color: the colors of all the palettes, a row for each palette, and the system picker for any other.
    const grid = (): void => {
      const chip = (c: string) => h("button", { class: asm.colorMode === "one" && asm.oneColor === c ? "on" : "", "data-one-color": c, title: c, "aria-label": `All the parts in ${c}`, style: `background:${c}`, onclick: () => chooseOne(c) });
      const other = h("input", { type: "color", value: asm.oneColor ?? paletteOf(asm)[0], "data-key": "one-other" }) as HTMLInputElement;
      other.addEventListener("change", () => chooseOne(other.value));
      menu.innerHTML = "";
      menu.append(
        h("div", { class: "onepanel", "data-palette": "One color" },
          h("div", { class: "onehead" }, h("button", { class: "oneback", title: "Back to the palettes", "aria-label": "Back to the palettes", onclick: list }, "‹"), h("span", {}, "One color")),
          h("div", { class: "onegrid" }, ...Object.keys(PALETTES).map((name) => h("div", { class: "onerow", title: name }, ...PALETTES[name].map(chip)))),
          h("label", { class: "oneother" }, h("span", {}, "Other color"), other),
        ),
      );
      place();
    };
    list();
  }

  private renderInspector(): void {
    // The Render panel shows the look of the selection: it follows each change of the selection.
    queueMicrotask(() => this.deps.inspected?.());
    if (this.tool === "insert" && !this.showHardware) {
      // The hardware panel was closed by a selection: the insert tool ends with the panel.
      this.tool = "move";
      this.hoverFace = null;
      this.renderStatus();
    }
    const el = $("inspector");
    const asm = this.asm!;
    const inst = this.selectedInstance();
    const part = inst ? partOf(asm, inst) : undefined;
    // Keep a field that is being typed in alive while a drag updates the others.
    const focus = document.activeElement instanceof HTMLInputElement && el.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    el.innerHTML = "";
    el.classList.toggle("pinning", !!this.choosing);
    if (this.choosing) return this.renderLeaveOut(el);
    if (this.printing) return this.renderPrint(el);
    if (this.tool === "mate" && !asm.mates?.some((m) => m.id === this.selectedMate)) {
      el.classList.add("show");
      this.deps.viewer.rightInset = 272;
      panelHead(el, { icon: "mate", title: "Mate", close: () => this.setTool("move"), explain: "mate" });
      const modes = h("div", { id: "matemode" });
      const LABEL: Record<MateMode, string> = { faces: "Faces", gears: "Gears", hinge: "Hinge", slider: "Slider", screw: "Screw", rack: "Rack" };
      // Faces stands first on the row, with a toggle for the other types beside it; the other types open in rows under
      // it, and stay open once the user has opened them.
      const MORE_KEY = "mill-fold-mate-more";
      let kept = false;
      try {
        kept = localStorage.getItem(MORE_KEY) === "1";
      } catch {
        // No storage: the other types start hidden.
      }
      let open = kept || this.mateMode !== "faces";
      const more = h("div", { class: "matemore", "data-key": "mate-more" });
      more.hidden = !open;
      const toggle = h("button", { class: `matemorebtn${open ? " open" : ""}`, "data-key": "mate-more-toggle", "aria-expanded": String(open), title: "Gears, hinge, slider, screw, rack and pinion", onclick: () => {
        open = !open;
        more.hidden = !open;
        toggle.classList.toggle("open", open);
        toggle.setAttribute("aria-expanded", String(open));
        try {
          localStorage.setItem(MORE_KEY, open ? "1" : "0");
        } catch {
          // The choice lasts until the window closes.
        }
      } }, "More types");
      const first = h("div", { class: "materow" });
      for (const row of [["faces"], ["gears", "hinge", "slider"], ["screw", "rack"]] as MateMode[][]) {
        const seg = segControl(row.map((mode) => [mode, LABEL[mode]] as const), this.mateMode, (mode) => {
          this.mateMode = mode;
          this.firstPick = null;
          this.slidePicks = [];
          this.madeNote = null;
          this.paintFaces();
          this.renderStatus();
          this.renderInspector();
        }, { attr: "mode", again: true });
        if (row[0] === "faces") first.append(seg, toggle);
        else more.append(seg);
      }
      modes.append(first, more);
      el.append(modes);
      // The mate types and what each takes, before any face is picked; the type in use is marked.
      const types = h("div", { class: "matetypes explain", "data-key": "matetypes" });
      for (const [mode, text] of MATE_TYPES) types.append(h("div", { class: `note${this.mateMode === mode ? " on" : ""}`, "data-type": mode, style: this.mateMode === mode ? "color: var(--text)" : "" }, text));
      el.append(types);
      return;
    }
    if (this.listReport) return this.renderListReport(el);
    if (this.showBom) return this.renderBom(el);
    if (this.showHardware) return this.renderHardware(el);
    if (this.showShapes) {
      el.classList.add("show");
      this.deps.viewer.rightInset = 272;
      return renderShapesPanel(el, this.shapes, {
        button: "Add to Assembly",
        note: "",
        make: (doc) => {
          void this.addDocument(doc).then(() => {
            // The panel stays open, so that more shapes can follow.
            this.showShapes = true;
            this.render();
            this.deps.toast(`Added ${doc.name}`);
          });
        },
        close: () => this.toggleShapes(),
        render: () => this.renderInspector(),
      });
    }
    const mate = asm.mates?.find((m) => m.id === this.selectedMate);
    if (mate) {
      this.renderMateInspector(el, mate);
      if (focus) el.querySelector<HTMLInputElement>(`input[data-key="${focus}"]`)?.focus();
      return;
    }
    // In the Render view a click selects for the Render panel; Part Info opens only from its button.
    if ((this.multi || this.selectedGroup || inst) && this.deps.viewer.quickRender && !this.infoInRender) {
      el.classList.remove("show");
      this.deps.viewer.rightInset = 0;
      return;
    }
    if (this.multi) return this.renderMultiInspector(el);
    const group = this.selectedGroup === HARDWARE_SET ? { id: HARDWARE_SET, name: "Hardware" } : this.selectedGroup === PURCHASED ? { id: PURCHASED, name: "Purchased parts" } : this.selectedGroup === FOUND_SET ? { id: FOUND_SET, name: this.found?.label ?? "" } : asm.groups?.find((g) => g.id === this.selectedGroup);
    if (group && !inst) return this.renderGroupInspector(el, group);
    if (!inst || !part || !this.infoShown()) {
      el.classList.remove("show");
      this.deps.viewer.rightInset = 0;
      return;
    }
    el.classList.add("show");
    this.deps.viewer.rightInset = 272;
    // ✕ closes the panel and keeps the part selected, as the Part Info button does. Esc clears the selection.
    panelHead(el, { icon: "info", title: "Part Info", closeTitle: "Close (Part Info opens the panel again)", close: () => this.toggleInfo() });
    const text = (key: string, label: string, value: string, set: (v: string) => void) => {
      const input = h("input", { type: "text", class: "wide", value, spellcheck: false, "data-key": key });
      input.addEventListener("keydown", (ev) => {
        ev.stopPropagation();
        if (ev.key === "Enter") input.blur();
      });
      input.addEventListener("change", () => set(input.value.trim()));
      return h("div", { class: "field" }, h("label", {}, label), input);
    };
    const num = (key: string, label: string, value: number, unit: string, opts: { length?: boolean; digits?: number }, set: (v: number) => void) =>
      fieldRow(label, numberInput(value, set, { key, ...opts }), unit);
    el.append(text("name", "Name", inst.name, (v) => v && v !== inst.name && (this.edit(() => (inst.name = v)), this.render())));
    const fact = (key: string, label: string, value: string, title = "") => h("div", { class: "field fact", "data-key": key, title }, h("label", {}, label), h("b", {}, value));
    // A placement under a name of its own also names its part: for hardware, the screw and its size.
    if (!inst.name.startsWith(part.name)) el.append(fact("info-part", "Part", hardwareShortName(part.name, part.source) ?? part.name, part.name));
    // The facts of the part: size, volume, surface, how many times the part is placed, the sub-assembly and the file.
    const built = this.built.get(part.id)?.result;
    if (built?.bbox) {
      const d = built.bbox.max.map((v, k) => v - built.bbox!.min[k]);
      el.append(fact("info-size", "Size", `${fmtLen(d[0], 2)} × ${fmtLen(d[1], 2)} × ${fmtLen(d[2], 2)} ${getLengthUnit()}`, "The box around the part, along X, Y and Z of the part"));
      el.append(built.surface ? fact("info-volume", "Volume", "Surface body", "The file holds surfaces that enclose no volume, so the part has no volume and no mass") : fact("info-volume", "Volume", fmtVolume(built.volume)));
      el.append(fact("info-area", "Surface", fmtArea(built.area)));
    }
    const placed = instancesOf(asm, part.id).length;
    el.append(fact("info-placed", "Placed", placed === 1 ? "once" : `${placed.toLocaleString("en-US")} times`, "How many times the part is placed in the assembly"));
    if ((part.bodies ?? 1) > 1) el.append(fact("info-bodies", "Bodies", String(part.bodies), "The part is one of the solids of a product made of several bodies"));
    const holder = inst.group !== undefined ? asm.groups?.find((g) => g.id === inst.group) : undefined;
    if (holder) el.append(fact("info-group", "Sub-assembly", holder.name));
    if (part.source && !part.path && !this.fromLibrary(part)) el.append(fact("info-file", "File", part.source.split(/[\\/]/).pop()!, part.source));
    {
      // The material and the finish belong to the part, so every placement of the part takes them.
      const mat = part.doc.material;
      const known = ALL_MATERIALS.find((q) => q.name === mat?.name);
      const material = h("select", { class: "matsel", "data-key": "material", title: "Material of the part: sets the mass and the look in the Render view" }) as HTMLSelectElement;
      material.append(h("option", { value: "" }, "No material"), ...materialGroups((n) => mat?.name === n));
      if (mat && !known) material.append(h("option", { value: mat.name, selected: true }, mat.name));
      const finish = h("select", { class: "matsel", "data-key": "finish", title: "Surface finish, shown in the Render view" }) as HTMLSelectElement;
      for (const f of FINISHES) finish.append(h("option", { value: f.id, selected: (part.doc.finish ?? "machined") === f.id, title: f.note }, `${f.label} finish`));
      const apply = (fn: () => void) => {
        this.edit(fn);
        this.show();
        this.render();
      };
      material.addEventListener("change", () => {
        const q = ALL_MATERIALS.find((x) => x.name === material.value);
        // A part document is replaced, never changed in place: the undo steps hold the documents by reference.
        if (material.value === "" || q) apply(() => (part.doc = { ...part.doc, material: q ? { name: q.name, density: q.density } : undefined }));
      });
      finish.addEventListener("change", () => {
        const v = finish.value as Finish;
        apply(() => (part.doc = { ...part.doc, finish: v === "machined" ? undefined : v }));
      });
      // The two menus span the panel, as in the part panel, so long names show in full.
      el.append(h("div", { class: "matrow" }, magnetNote(), material, finish));
      // The magnetism of the material, with any condition on a muted line under the value.
      if (known) el.append(h("div", { class: "field fact", "data-key": "info-magnetic", title: "Pull of a hand magnet at room temperature" }, h("label", {}, "Magnetism"), h("b", {}, MAGNETISM_LABEL[known.magnetic], known.magneticNote ? h("span", { class: "factnote" }, known.magneticNote) : null)));
      // A part with configurations: the configuration of this placement.
      const configs = part.doc.configs ?? [];
      if (configs.length) {
        const config = h("select", { class: "matsel", "data-key": "config", title: "The configuration of this placement. Placements of one part in other configurations become parts of their own" }) as HTMLSelectElement;
        for (const c of configs) config.append(h("option", { value: c.id, selected: c.id === part.doc.config }, c.name));
        config.addEventListener("change", () => {
          const asmNow = this.asm;
          if (!asmNow) return;
          this.checkpoint();
          if (!setPlacementConfig(asmNow, inst.id, config.value)) return;
          this.deps.changed();
          void this.rebuild().then(() => {
            this.solve(false);
            this.show();
            this.render();
          });
        });
        el.append(h("div", { class: "field" }, h("label", {}, "Configuration"), config));
      }
      if (mat && built && !built.surface) el.append(fact("info-mass", "Mass", fmtMass((built.volume / 1000) * mat.density), `Density ${fmtNum(mat.density, 3)} g/cm³`));
    }
    {
      // Purchased, and hardware: set here by hand, the marks stand when the rules run again.
      const bought = h("input", { type: "checkbox", checked: this.isPurchased(part), "data-key": "purchased" }) as HTMLInputElement;
      const small = h("input", { type: "checkbox", checked: this.isHardware(part), "data-key": "hardware" }) as HTMLInputElement;
      const mark = (purchased: boolean, hardware: boolean) => {
        this.edit(() => {
          part.purchased = purchased;
          part.hardware = purchased && hardware;
          delete part.purchasedBy;
        });
        this.render();
      };
      bought.addEventListener("change", () => mark(bought.checked, bought.checked && small.checked));
      small.addEventListener("change", () => mark(small.checked || bought.checked, small.checked));
      const why = part.purchasedBy === "name" ? " (by name)" : part.purchasedBy === "count" ? " (by count and size)" : "";
      el.append(
        h("label", { class: "check", title: "A bought part. Purchased parts are listed together in the parts list and left out of the export for 3D printing" }, bought, `Purchased part${bought.checked ? why : ""}`),
        h("label", { class: "check", title: "One of the many small bought pieces: a screw, a nut, an insert. Hardware has a separate line in the parts list, to hide all of the pieces at once" }, small, "Hardware"),
      );
    }
    {
      // The parts list: a reference part is kept out; a piece of an item that the model splits into several solids is listed with the item.
      const inBom = h("input", { type: "checkbox", checked: part.bom !== false, "data-key": "in-bom" }) as HTMLInputElement;
      inBom.addEventListener("change", () => {
        this.edit(() => {
          if (inBom.checked) delete part.bom;
          else part.bom = false;
        });
        this.render();
      });
      el.append(h("label", { class: "check", title: "Clear for a reference part, such as the structure that holds the assembly: the parts list, the CSV files of the list and the parts list of a drawing leave the part out" }, inBom, "In the parts list"));
      if (inBom.checked) {
        const byId = new Map(asm.parts.map((q) => [q.id, q]));
        const others = asm.parts.filter((q) => q.id !== part.id && bomHost(byId, q.id) !== part.id).sort((x, y) => x.name.localeCompare(y.name));
        const withSel = h("select", { class: "wide", "data-key": "bom-with", title: "A piece of one item that the model splits into several solids, such as the turning ring of a rotary stage or the jacks of a circuit board: the parts list counts the piece in the line of the item and adds its mass there" }, h("option", { value: "" }, "A separate line"), ...others.map((q) => h("option", { value: q.id }, q.name))) as HTMLSelectElement;
        withSel.value = part.bomWith && byId.has(part.bomWith) ? part.bomWith : "";
        withSel.addEventListener("change", () => {
          this.edit(() => {
            if (withSel.value) part.bomWith = withSel.value;
            else delete part.bomWith;
          });
          this.render();
        });
        el.append(h("div", { class: "field" }, h("label", {}, "Listed with"), withSel));
      }
    }
    if (part.path) {
      const linked = h("input", { type: "checkbox", checked: true, "data-key": "linked" });
      linked.addEventListener("change", () => {
        this.edit(() => delete part.path);
        this.render();
      });
      el.append(h("label", { class: "check", title: `${part.path}\nThe part is read again from this file when the assembly is opened. Saving the assembly writes changes to the part back to the file (Mill part files only). Clear the box to keep the part only inside the assembly.` }, linked, `Linked to ${part.path.split(/[\\/]/).pop()}`));
    }
    const moved = () => {
      this.solve(false, inst.id); // parts mated to this one follow, or this one is pulled back onto its mates
      for (const i of asm.instances) this.deps.viewer.movePlaced(i.id, i.pos, i.quat);
      this.renderTree();
      this.renderInspector();
      this.renderInfo();
      this.renderHistory();
    };
    (["X", "Y", "Z"] as const).forEach((ax, k) =>
      el.append(num(`p${k}`, `${ax}`, inst.pos[k], getLengthUnit(), { length: true }, (v) => {
        this.edit(() => (inst.pos[k] = v));
        moved();
      })),
    );
    const ang = anglesFromQuat(inst.quat);
    (["X", "Y", "Z"] as const).forEach((ax, k) =>
      el.append(num(`a${k}`, `Turn ${ax}`, ang[k], "°", {}, (v) => {
        const next = [...ang] as V3;
        next[k] = v;
        this.edit(() => (inst.quat = quatFromAngles(next)));
        moved();
      })),
    );
    const colors = h("div", { class: "swatches" });
    for (const c of paletteOf(asm)) {
      colors.append(h("button", {
        class: `swatch${(inst.color ?? PART_COLORS[0]) === c ? " on" : ""}`,
        style: `background:${c}`,
        title: "Color of this part, in each place the part is used",
        "data-color": c,
        onclick: () => {
          this.edit(() => instancesOf(asm, part.id).forEach((i) => (i.color = c)));
          this.show();
        },
      }));
    }
    // By kind and Clay draw the parts in other colors: the color of the part is not shown then.
    if (!asm.colorMode) el.append(h("div", { class: "field" }, h("label", {}, "Color"), colors));
    const fixed = h("input", { type: "checkbox", checked: !!inst.fixed, "data-key": "fixed" });
    fixed.addEventListener("change", () => {
      this.edit(() => (inst.fixed = fixed.checked || undefined));
      this.solve();
      this.applySelection();
      this.render();
    });
    el.append(h("label", { class: "check", title: "A fixed part stays in place; mates move the other parts to meet the fixed part" }, fixed, "Fixed in place"));
    // Repeat: a row or a circle of the same part.
    const rp = this.repeat;
    const head = h("button", { class: "btn fold", "data-key": "repeat", onclick: () => { this.repeatOpen = !this.repeatOpen; this.renderInspector(); } }, this.repeatOpen ? "Repeat ▾" : "Repeat ▸");
    el.append(h("div", { class: "btnrow" }, head));
    if (this.repeatOpen) {
      const seg = (id: string, opts: [string, string][], get: () => string, set: (v: string) => void) =>
        segControl(opts, get(), (v) => { set(v); this.renderInspector(); }, { id });
      el.append(h("div", { class: "field" }, h("label", {}, "Shape"), seg("rep-kind", [["line", "Row"], ["circle", "Circle"]], () => rp.kind, (v) => (this.repeat = v === "line" ? { kind: "line", axis: rp.axis, count: rp.count, spacing: 20 } : { kind: "circle", axis: "z", count: rp.count, angle: 360 }))));
      el.append(h("div", { class: "field" }, h("label", {}, rp.kind === "line" ? "Along" : "Around"), seg("rep-axis", [["x", "X"], ["y", "Y"], ["z", "Z"]], () => rp.axis, (v) => (rp.axis = v as Repeat["axis"]))));
      el.append(num("rcount", "Count", rp.count, "", { digits: 0 }, (v) => { rp.count = Math.max(2, Math.min(500, Math.round(v))); this.renderInspector(); }));
      if (rp.kind === "line") el.append(num("rspace", "Spacing", rp.spacing, getLengthUnit(), { length: true }, (v) => { rp.spacing = v; this.renderInspector(); }));
      else el.append(num("rangle", "Total angle", rp.angle, "°", {}, (v) => { rp.angle = v; this.renderInspector(); }));
      el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "repeat-go", onclick: () => this.repeatSelected() }, "Repeat")));
    }
    this.patternControls(el, inst, num);
    el.append(
      h("div", { class: "btnrow" },
        h("button", { class: "btn primary", "data-key": "editpart", title: "Edit the part here, with the other parts in view (double-click, or Enter)", onclick: () => this.editPart(inst.id) }, "Edit"),
        h("button", { class: "btn", "data-key": "opentab", title: "Open the part in a separate tab. Changes made there come back to the assembly", onclick: () => this.deps.openPartTab(part.id) }, "Open"),
        h("button", { class: "btn", onclick: () => this.copySelected() }, "Copy")),
      h("div", { class: "btnrow" },
        h("button", { class: "btn", title: "Put the part back at the origin with no turn", onclick: () => { this.edit(() => { inst.pos = [0, 0, 0]; inst.quat = [0, 0, 0, 1]; }); moved(); } }, "Reset"),
        h("button", { class: "btn danger", onclick: () => this.deleteSelected() }, "Delete")),
      h("div", { class: "btnrow" },
        // Once the part is shown by itself, the same button brings the other parts back.
        this.shownAlone([inst.id])
          ? h("button", { class: "btn", "data-key": "isolate", title: "Show the hidden parts again (I)", onclick: () => this.showAll() }, "Show All")
          : h("button", { class: "btn", "data-key": "isolate", title: "Hide the other parts (I). The same button then brings the parts back", onclick: () => this.isolateSelected() }, "Hide Others"),
        // The eye of the parts list, as a button: hide the part, or show a hidden part that was picked from the list.
        h("button", { class: "btn", "data-key": "hide", title: inst.hidden ? "Show the part again" : "Hide the part. The eye beside the part in the parts list, or Show all at the top of the list, brings the part back", onclick: () => this.setHidden(inst.id, !inst.hidden) }, inst.hidden ? "Show" : "Hide"),
        h("button", { class: "btn", "data-key": "savepart", title: "Write this part to a separate Mill part file. In the desktop app the part then stays linked to the file", onclick: () => void this.savePartFile(inst.id) }, "Save")),
    );
    if (focus) el.querySelector<HTMLInputElement>(`input[data-key="${focus}"]`)?.focus();
  }
}

/** A new assembly, holding the given part if the part has any features. */
export function assemblyFromPart(doc: PartDocument): AssemblyDocument {
  const asm = emptyAssembly("Assembly");
  asm.units = doc.units === "in" ? "in" : "mm";
  if (doc.features.length) addPart(asm, doc);
  return asm;
}

/** The numbers of a hole feature for a hole Match Holes asks for. */
function holeBody(spec: HoleSpec): Omit<HoleFeature, "id" | "name" | "face" | "positions" | "type"> {
  if ("diameter" in spec) {
    const body = defaultHole("simple", "iso", "M4", "normal");
    return { ...body, diameter: spec.diameter, throughAll: true, custom: true };
  }
  return defaultHole(spec.kind, spec.standard, spec.size, spec.fit);
}

/** A hole Match Holes asks for, in a few words: "M4 clearance", "M4 tapped", "⌀7.77". */
function specLabel(spec: HoleSpec): string {
  if ("diameter" in spec) return `⌀${spec.diameter} mm`;
  return `${spec.size} ${spec.kind === "tapped" ? "tapped" : "clearance"}`;
}
