// The steps of Make a Part: a small rocket thruster, from a revolved profile to holes, a pattern and a drawing.
import { ALL_MATERIALS } from "../materials.ts";
import { solvedProfiles } from "../sketchdims.ts";
import type { EdgeMeta, FaceMeta } from "../engine.ts";
import type { BasePlane, ExtrudeFeature, FaceSig, Feature, HoleFeature, HoleKind, PlaneRef, Profile, SketchFeature, V2, V3 } from "../model.ts";
import { newId, nextName, toWorld, pathChains, sweepSpine } from "../model.ts";
import { h } from "../util.ts";
import { evalParams } from "../params.ts";
import type { Ref as MeasureRef } from "../measure.ts";
import type { ShowKit, TourStep } from "../tutorial.ts";
import { defaultHole } from "../holes.ts";
import { addPlane, datumMenu, planesWanted, toolPlane, toolPushPull } from "../refgeom.ts";
import { closeMenu } from "../exports.ts";
import { exitHolePlace, exitPickRefs, startHoles, toolHole } from "../holetools.ts";
import { toolEdgeFeature, toolLoft, toolPattern, toolRevolve, toolShell, toolSweep } from "../featuretools.ts";
import { renderInspector } from "../inspector.ts";
import { $, addFeature, clearGuide, edgeSig, edit, faceSig, featureById, features, finishSketch, guide, keepSketchState, measure, native, openDrawing, paramsShown, renderAll, renderBanner, renderPartInfo, renderStatus, rollback, section, sectionRange, selectFeature, setRollback, setSection, sketcher, startSketch, state, toggleMeasure, toggleParams, toggleQuickRender, toggleSection, toolSketch, viewer } from "../app.ts";
import type { Then } from "../app.ts";
import { tourBanner, tourBuilt, tourDistance, tourField, tourGlide, tourPoint, tourQuiet, tourRow, tourSeg, tourTool, tourTop } from "./index.ts";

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
  keepSketchState();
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
  clearGuide();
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

export function partSteps(): TourStep[] {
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
      about: "A reference plane gives a place to draw if the part has no face there. The top of the mount is drawn on a plane 30 mm above the flange.",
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
