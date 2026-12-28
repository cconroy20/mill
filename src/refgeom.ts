// Reference planes and axes (the Datum menu, picks and panels), the Sheet menu, and the Orient and Push/Pull tools on a
// flat face.
import type { BuildResult, EdgeMeta } from "./engine.ts";
import type { AxisRef, EdgeSig, Feature, PlaneFeature, PlaneRef } from "./model.ts";
import { newId, nextName } from "./model.ts";
import { nearestThread } from "./threads.ts";
import { h } from "./util.ts";
import { closeMenu } from "./exports.ts";
import { toolCorner, toolEdgeFlange, toolHelix, toolHem, toolJog, toolMiterFlange, toolSheet, toolSheetCut, toolSketchBend } from "./featuretools.ts";
import { numField, signedSlider } from "./fields.ts";
import { renderInspector } from "./inspector.ts";
import { $, addFeature, asm, autosave, cancelMode, edgeSig, edit, faceSig, featureById, features, flatView, focusField, rebuild, renderAll, selectedEdges, selectedFaces, state, toast, toggleFlatView, viewer } from "./app.ts";
import type { Mode } from "./app.ts";

/** Whether the three base planes are shown: to start a profile or a reference plane on, and in an empty part. */
export function planesWanted(): boolean {
  const m = state.mode;
  return m.kind === "pickPlane" || (m.kind === "pickDatum" && (m.slot === "plane" || m.slot === "from")) || (features().length === 0 && m.kind === "idle" && !asm.active);
}

/** A straight or round edge: the edges that stand for a line. */
export const lineEdge = (e: EdgeMeta | null | undefined): boolean => !!e && (e.type === "LINE" || e.type === "CIRCLE");

/** The reference planes and axes of a build, drawn in the view. */
export function showDatumsOf(res: BuildResult | null): void {
  const list = features()
    .filter((f) => f.type === "plane" || f.type === "axis")
    .map((f) => ({ id: f.id, frame: f.type === "plane" ? res?.frames[f.id] : undefined, line: f.type === "axis" ? res?.axes?.[f.id] : undefined }))
    .filter((d) => d.frame || d.line);
  viewer.setDatums(list, res?.bbox ?? null);
}

/** The reference planes or axes that come before a feature in the list. */
export function datumsBefore(f: Feature, type: "plane" | "axis"): Feature[] {
  const list = features();
  return list.slice(0, list.indexOf(f)).filter((g) => g.type === type);
}

/** Whether a feature is built on one of the reference planes or axes in `ids`. */
export function usesDatum(f: Feature, ids: Set<string>): boolean {
  const plane = (r: PlaneRef | undefined) => r?.kind === "datum" && ids.has(r.id);
  const axis = (r: AxisRef | undefined) => r?.kind === "datum" && ids.has(r.id);
  if (f.type === "sketch") return plane(f.plane);
  if (f.type === "pattern" && f.datum2 && ids.has(f.datum2)) return true;
  if (f.type === "mirror" || f.type === "pattern" || f.type === "move") return !!f.datum && ids.has(f.datum);
  if (f.type === "plane") return plane(f.from) || axis(f.about);
  if (f.type === "axis") return f.on.kind === "planes" && (plane(f.on.a) || plane(f.on.b));
  return false;
}

/** The name of a plane for a panel. */
export function refName(r: PlaneRef): string {
  if (r.kind === "base") return `${r.name} plane`;
  if (r.kind === "datum") return featureById(r.id)?.name ?? "a missing plane";
  return "a face";
}

/** The Sheet menu, under the Sheet button: the sheet-metal tools. */
export function sheetMenu(): void {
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
    entry("Corner", "Two edge flanges meeting at a corner: shorten the flanges so that the bends do not overlap. Cut a relief in the panel", toolCorner),
    entry("Sheet Cut", "Cut or drill the sheet square to the face with the shapes of a profile; the cut shows in the flat pattern", toolSheetCut),
    entry(flatView ? "Show Folded" : "Show Flat", "Show the sheet metal part laid flat in the 3D view, or folded again", toggleFlatView),
  );
  const btn = document.querySelector('[data-tool="Sheet"]') as HTMLElement | null;
  const r = btn?.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${(r?.bottom ?? 60) + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(r?.left ?? 8, window.innerWidth - menu.offsetWidth - 8))}px`;
}

/** The Datum menu, under the Datum button: a new reference plane or axis. */
export function datumMenu(): void {
  const menu = $("menu");
  if (!menu.hidden && menu.dataset.owner === "datum") return closeMenu();
  menu.innerHTML = "";
  menu.dataset.owner = "datum";
  const entry = (label: string, tip: string, run: () => void) => h("button", { title: tip, onclick: () => { closeMenu(); run(); } }, h("span", {}, label));
  menu.append(
    entry("Plane", "A plane offset from a plane or a flat face, or turned about an edge of the face", toolPlane),
    entry("Axis", "A line along a straight edge, through the center of a round edge, or where two flat faces cross", toolAxis),
    entry("Helix", "A spring or thread path that turns about the center of a circle. Sweep a cross-section along the path", toolHelix),
  );
  const btn = document.querySelector('[data-tool="Datum"]') as HTMLElement | null;
  const r = btn?.getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = `${(r?.bottom ?? 60) + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(r?.left ?? 8, window.innerWidth - menu.offsetWidth - 8))}px`;
}

/** A new reference plane: from the selected flat face (turned about a selected edge), or from a plane clicked next. */
export function toolPlane(): void {
  if (state.mode.kind !== "idle") return;
  const faces = selectedFaces().filter((f) => f.planar);
  const edges = selectedEdges().filter(lineEdge);
  const open = featureById(state.selFeature);
  const from: PlaneRef | null =
    faces.length === 1 ? { kind: "face", sig: faceSig(faces[0]) } : !faces.length && open?.type === "plane" ? { kind: "datum", id: open.id } : null;
  if (!from) return enterPickDatum("plane");
  addPlane(from, edges.length === 1 ? { kind: "edge", sig: edgeSig(edges[0]) } : undefined);
}

export function addPlane(from: PlaneRef, about?: AxisRef): void {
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
export function pickDatumAt(m: Extract<Mode, { kind: "pickDatum" }>, p: NonNullable<ReturnType<typeof viewer.pick>>): void {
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
export function pickButton(id: string, slot: "from" | "about" | "on", tip: string): HTMLElement {
  const m = state.mode;
  const waiting = m.kind === "pickDatum" && m.id === id && m.slot === slot;
  return h("button", { class: "btn pick", title: waiting ? "Stop waiting for a click" : tip, onclick: () => (waiting ? cancelMode() : enterPickDatum(slot, id)) }, waiting ? "Cancel" : "Pick");
}

/** The panel of a reference plane. */
export function planeInspector(el: HTMLElement, f: PlaneFeature, set: (obj: any, key: string) => (v: number, phase: "live" | "commit") => void): void {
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
export function toolOrient(): void {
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

/** A thread on the selected round face: the outside of a shaft or the wall of a bore. The feature is cosmetic until the panel models it. */
export function toolThread(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  const faces = selectedFaces().filter((f) => f.axis);
  if (faces.length !== 1) {
    state.mode = { kind: "holePick", then: "thread" };
    state.sel = [];
    viewer.setSelection([]);
    renderAll();
    return;
  }
  const meta = faces[0];
  // The coarse metric thread that suits the diameter of the face, or the nearest inch size.
  const thread = nearestThread(2 * meta.axis!.r);
  addFeature({ id: newId("th"), type: "thread", name: nextName(features(), "Thread"), face: { ...faceSig(meta), t: meta.type }, thread, length: 0 });
  toast("A cosmetic thread: the drawing names the thread and draws the minor diameter. Tick Model the thread to cut the groove", 5200);
}

/** Push or pull the selected flat face. The feature starts at zero distance; the arrow or the field sets the distance. */
export function toolPushPull(): void {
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
