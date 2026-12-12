// The tutorials, Window > Quick Tutorial and Window > Make a Part: the tutorial in progress, how one starts and
// ends, and the helpers that the steps of both use to find things on screen and to show them.
import { partOf } from "../assembly.ts";
import type { AsmInstance } from "../assembly.ts";
import { hardwareFamily } from "../hardware.ts";
import type { HardwareKind } from "../hardware.ts";
import type { FaceMeta } from "../engine.ts";
import type { ExtrudeFeature, Feature, HoleFeature, PartDocument, Profile, V3 } from "../model.ts";
import { emptyDocument, profileOutline, toWorld } from "../model.ts";
import { openTour } from "../tutorial.ts";
import type { ShowKit, Tour } from "../tutorial.ts";
import { closeMenu } from "../exports.ts";
import { renderInspector } from "../inspector.ts";
import { $, activeTab, asm, cancelMode, clearGuide, closeTab, edit, features, finishSketch, foldLeft, guide, inNewTab, measure, pushUndo, rebuild, renderTree, restore, rollback, setDocument, setRollback, sketcher, state, switchTab, tabs, toast, toggleHelp, toggleMeasure, viewer } from "../app.ts";
import { tourSteps } from "./quick.ts";
import { partSteps } from "./thruster.ts";

/** The tutorial in progress, and the tabs of its part and of its assembly. */
export let tour: Tour | null = null;
export let tourPart = "";
export let tourAsm = "";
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
export function startTour(kind: TourKind = "quick"): void {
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
export function tourQuiet(): void {
  closeMenu();
  if (asm.active) {
    if (asm.tool !== "move") asm.setTool("move");
    return;
  }
  if (state.mode.kind === "sketch") finishSketch(false);
  else if (state.mode.kind !== "idle") cancelMode();
  if (measure.active) toggleMeasure(false);
  if (guide) {
    clearGuide();
    renderInspector();
  }
  if (rollback !== null) setRollback(null);
  state.sel = [];
  viewer.setSelection([]);
}

/** The geometry is built for the features as they are now. */
export async function tourBuilt(): Promise<void> {
  await rebuild();
}

/** Ring a control, and give the eye time to find the ring. */
export async function tourPoint(kit: ShowKit, el: Element | null, ms = 1100): Promise<void> {
  kit.point(el);
  await kit.pause(ms);
}

/**
 * Move something smoothly over the given time: `frame` is called with the fraction done, eased at both ends. Done at
 * once when Next does the step.
 */
export async function tourGlide(kit: ShowKit, ms: number, frame: (t: number) => void | Promise<void>, frames = Math.round(ms / 40)): Promise<void> {
  if (kit.quick) return void (await frame(1));
  const n = Math.max(2, frames);
  for (let k = 1; k <= n; k++) {
    await frame(0.5 - 0.5 * Math.cos((Math.PI * k) / n));
    if (k < n) await kit.pause(ms / n);
  }
}

/** Change the distance of an extrude in whole millimeters, the part built at each, as one undo step. */
export async function tourDrive(kit: ShowKit, ex: ExtrudeFeature, to: number): Promise<void> {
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
export function tourTop(faces: FaceMeta[] = state.result?.faces ?? []): FaceMeta {
  const up = faces.filter((f) => f.planar && f.n[2] > 0.999);
  const z = Math.max(...up.map((f) => f.c[2]));
  const top = up.filter((f) => f.c[2] > z - 1e-6).sort((a, b) => b.area - a.area)[0];
  if (!top) throw new Error("The part has no flat face on top. Go back to the first step");
  return top;
}

/** A point on top of the part, a fraction of the width left (-) or right (+) of the middle. */
export function tourSpot(across: number): V3 {
  const b = state.result?.bbox;
  if (!b) throw new Error("The part has no solid yet. Go back to the first step");
  return [(b.min[0] + b.max[0]) / 2 + across * (b.max[0] - b.min[0]), (b.min[1] + b.max[1]) / 2, b.max[2]];
}

export const tourExtrude = (): ExtrudeFeature | undefined => features().find((f): f is ExtrudeFeature => f.type === "extrude" && f.op === "add");
export const tourCut = (doc: PartDocument = state.doc): ExtrudeFeature | undefined => doc.features.find((f): f is ExtrudeFeature => f.type === "extrude" && f.op === "cut");
export const tourHole = (doc: PartDocument = state.doc): HoleFeature | undefined => doc.features.find((f): f is HoleFeature => f.type === "hole");
/** A control of the tool bar, by its label. */
export const tourTool = (label: string): Element | null => document.querySelector(`#tools [data-tool="${label}"]`);
/** A button of the banner above the view (the tools of a profile, Finish, Done), by its label. */
export const tourBanner = (label: string): Element | null => document.querySelector(`#banner [data-tool="${label}"]`);
/** The first shape of a kind drawn in the profile open now (guides left out). */
export const tourShape = <K extends "rect" | "circle">(type: K): Extract<Profile, { type: K }> | undefined =>
  sketcher.profiles.find((p): p is Extract<Profile, { type: K }> => p.type === type && !p.construction);
export const tourField = (key: string): Element | null => document.querySelector(`#inspector input[data-key="${key}"]`);
/** The Distance field, while the given feature is open in the panel. */
export const tourDistance = (f: Feature | undefined): Element | null => (f && state.selFeature === f.id && state.mode.kind === "idle" ? tourField("distance") : null);
/** A button of a segmented choice in the panel, by its words. */
export const tourSeg = (words: string): Element | null => [...document.querySelectorAll("#inspector .seg button")].find((b) => b.textContent === words) ?? null;
/** A row of the feature list. */
export const tourRow = (f: Feature | undefined): Element | null => (f ? document.querySelector(`#left .row[data-id="${f.id}"]`) : null);

/** The plate of the tutorial in its assembly: the first placement. */
export function tourPlate(): { inst: AsmInstance; doc: PartDocument; faces: FaceMeta[] } {
  const a = asm.asm;
  const inst = a?.instances[0];
  const part = a && inst ? partOf(a, inst) : undefined;
  if (!a || !inst || !part) throw new Error("The assembly of the tutorial has no plate. Go back a step");
  return { inst, doc: part.doc, faces: asm.facesOf(inst.id) };
}

/** The round faces of a part that stand upright (holes and cuts drilled from the top), made by the given feature. */
export const tourBores = (faces: FaceMeta[], featureId?: string): FaceMeta[] =>
  faces.filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999 && (!featureId || f.name?.split(".")[0] === featureId));

/** The placements of an assembly made from a piece of the hardware library. */
export function tourPieces(kind: HardwareKind): AsmInstance[] {
  const a = asm.asm;
  const standard = hardwareFamily(kind).standard;
  return a ? a.instances.filter((i) => partOf(a, i)?.source === standard) : [];
}
export const tourMated = (inst: AsmInstance): boolean => (asm.asm?.mates ?? []).some((m) => m.a.inst === inst.id || m.b.inst === inst.id);

/** The angle between two directions, in degrees. */
export const tourAngle = (a: V3, b: V3): number => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI;

/** A direction turned about an axis through the given angle, in radians. */
export function tourTurn(v: V3, axis: V3, angle: number): V3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
  const x: V3 = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
  return [0, 1, 2].map((k) => v[k] * c + x[k] * s + axis[k] * d * (1 - c)) as V3;
}

/** Set the tab of the assembly of the Quick Tutorial (its steps make the assembly). */
export function setTourAsm(id: string): void {
  tourAsm = id;
}

/** Set the pace of the shows: their waits are multiplied by `f` (tests run the shows faster). */
export function setTourPace(f: number): number {
  tourPace = f;
  return f;
}
