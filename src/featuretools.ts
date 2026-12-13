// The feature tools of the part toolbar: Extrude, Revolve, Loft, Sweep, Helix, Fillet and Chamfer, Shell, Draft, Move,
// Pattern, Mirror, and the sheet-metal tools.
import { solvedProfiles } from "./sketchdims.ts";
import type { Feature, HelixFeature, Profile, SketchFeature } from "./model.ts";
import { newId, nextName, profileArea, builtShapes, sweepSpine } from "./model.ts";
import { enterPickRefs } from "./holetools.ts";
import { hasOpenChain } from "./thin.ts";
import { addFeature, edgeSig, faceSig, featureById, features, focusField, partDiag, selectedEdges, selectedFaces, showGuide, state, toast, toolSketch, undo } from "./app.ts";

export function defaultDistance(profiles: Profile[]): number {
  const a = Math.max(...profiles.filter((p) => !p.construction).map(profileArea), 1);
  const size = Math.sqrt(a);
  const nice = [1, 2, 5, 10, 20, 25, 50, 100];
  const target = size / 3;
  return nice.reduce((best, v) => (Math.abs(v - target) < Math.abs(best - target) ? v : best), 10);
}

function unusedSketch(): SketchFeature | undefined {
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
  return [...features()].reverse().find((f) => f.type === "sketch" && !used.has(f.id)) as SketchFeature | undefined;
}

/** Loft: a solid through the unused profiles that hold one closed shape each, in the order they were drawn. */
export function toolLoft(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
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
export function toolSweep(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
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
export function toolHelix(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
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
export function toolSheet(): void {
  if (state.mode.kind !== "idle") return;
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "helix" ? [f.sketch] : f.type === "loft" ? f.sketches : [])));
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
  const used = new Set(features().flatMap((f) => (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" ? [f.sketch] : f.type === "sweep" ? [f.sketch, f.path] : f.type === "loft" ? f.sketches : [])));
  const sf = featureById(state.selFeature);
  if (sf?.type === "sketch" && wanted(sf)) return sf;
  return features().filter((f): f is SketchFeature => f.type === "sketch" && !used.has(f.id) && wanted(f)).reverse()[0];
}

export function toolEdgeFlange(): void {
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

export function toolMiterFlange(): void {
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

export function toolSketchBend(): void {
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

export function toolHem(): void {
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

export function toolJog(): void {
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

export function toolCorner(): void {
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

export function toolSheetCut(): void {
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

/** The wall of a thin extrude that a new extrude of an open profile starts with: a fifth of the distance. */
export function defaultWall(profiles: Profile[]): number {
  return Math.max(0.5, +(defaultDistance(profiles) / 5).toPrecision(1));
}

/** The thickness a new rib starts with: a fortieth of the size of the part. */
export function defaultRibThickness(): number {
  return Math.max(1, Math.round(partDiag() / 40));
}

export function toolExtrude(op: "add" | "cut"): void {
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
      ...(hasOpenChain(solvedProfiles(sk)) ? { thin: defaultWall(sk.profiles) } : {}),
    });
    setTimeout(() => focusField(["distance"]), 30);
    return;
  }
  toolSketch(op);
}

export function toolRevolve(): void {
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

/** Rib: a line of an unused profile (or the selected profile) becomes a rib; with no profile, one is drawn first. */
export function toolRib(): void {
  if (state.mode.kind !== "idle") return;
  const sf = featureById(state.selFeature);
  const sk = sf?.type === "sketch" ? sf : unusedSketch();
  if (!sk) {
    toolSketch("rib");
    return;
  }
  addFeature({ id: newId("rb"), type: "rib", name: nextName(features(), "Rib"), sketch: sk.id, thickness: defaultRibThickness() });
  setTimeout(() => focusField(["thickness"]), 30);
}

export function toolEdgeFeature(type: "fillet" | "chamfer"): void {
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

export function toolShell(): void {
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

export function toolDraft(): void {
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

export function toolMove(): void {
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
export let fresh: { id: string; depth: number } | null = null;
function addFresh(f: Feature): void {
  addFeature(f);
  fresh = { id: f.id, depth: state.undo.length };
}
/** Escape on a feature just made by a tool of one click: the feature is taken back. Returns false if there is none. */
export function dropFresh(): boolean {
  const f = fresh && state.selFeature === fresh.id && state.undo.length === fresh.depth ? featureById(fresh.id) : null;
  fresh = null;
  if (!f) return false;
  undo();
  toast(`${f.name} was not kept`, 2400);
  return true;
}

export function toolPattern(): void {
  if (state.mode.kind !== "idle") return;
  const sf = featureById(state.selFeature);
  const tools = ["extrude", "revolve", "sweep", "loft", "hole"];
  const blends = ["fillet", "chamfer"];
  const list = features();
  // A fillet or chamfer is repeated with the nearest feature before it that has a tool body.
  const from = sf && blends.includes(sf.type) ? list.indexOf(sf) : list.length;
  const base = sf && tools.includes(sf.type) ? sf : [...list.slice(0, from)].reverse().find((f) => tools.includes(f.type));
  if (!base) {
    toast("Select an extrude, cut or hole to pattern");
    return;
  }
  const sources = sf && blends.includes(sf.type) ? [base.id, sf.id] : [base.id];
  addFresh({ id: newId("pt"), type: "pattern", name: nextName(features(), "Pattern"), source: sources[0], ...(sources.length > 1 ? { sources } : {}), kind: "linear", axis: "x", count: 3, spacing: 20 });
}

export function toolMirror(): void {
  if (state.mode.kind !== "idle") return;
  if (!state.result?.mesh) {
    toast("There is no solid yet");
    return;
  }
  addFresh({ id: newId("mr"), type: "mirror", name: nextName(features(), "Mirror"), plane: "YZ" });
}
