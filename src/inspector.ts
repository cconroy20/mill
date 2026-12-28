// The inspector: the panel of the selected feature, with the fields, checks and choices of each type of feature.
import { solvedProfiles } from "./sketchdims.ts";
import type { Feature, FilletPoint, HelixFeature, PlaneRef, SketchFeature } from "./model.ts";
import { patternSources, sweepSpine } from "./model.ts";
import { fmtLen, fmtNum, h } from "./util.ts";
import { panelHead } from "./panel.ts";
import { renderShapesPanel } from "./shapesui.ts";
import { datumsBefore, pickButton, planeInspector, refName } from "./refgeom.ts";
import { deleteFeature, enterPickRefs, exitPickRefs, foundHolesSection, holeInspector, identifyAsHole } from "./holetools.ts";
import { bodiesBefore, bodyChecks, bodyFields, bodyName } from "./bodiespanel.ts";
import { checkField, endField, lengthSlider, niceCeil, numField, segField, signedSlider } from "./fields.ts";
import { clearMarkSel, markSel } from "./overlay.ts";
import { renderSketchInspector } from "./profilepanel.ts";
import { hasOpenChain } from "./thin.ts";
import { THREAD_CLASSES, THREAD_GROUPS, defaultThreadClass, isInchThread } from "./threads.ts";
import { threadSpec } from "./holes.ts";
import { $, FEATURE_ICON, PROFILE_FOR, asm, clearGuide, closeShapes, dropExpr, edit, editSketch, featureById, features, fieldRefs, guide, inNewTab, kernel, openFlat, selectFeature, setDocument, shapesOpen, shapesState, state, toast, toggleShapes, toolSketch, viewer } from "./app.ts";
import type { ExprSlot, Mode } from "./app.ts";

/** The name of the type of a feature, for the title of its panel. */
function typeLabel(f: Feature): string {
  if (f.type === "extrude") return f.op === "cut" ? "Cut" : "Extrude";
  if (f.type === "pushpull") return "Push/Pull";
  if (f.type === "deletebodies") return "Delete Bodies";
  if (f.type === "splitbody") return "Split Body";
  return f.type === "sketch" ? "Profile" : f.type[0].toUpperCase() + f.type.slice(1);
}

export function renderInspectorErrors(): void {
  const box = document.getElementById("insp-error");
  if (!box) return;
  const err = state.selFeature ? state.result?.errors[state.selFeature] : undefined;
  box.textContent = err ?? "";
  box.style.display = err ? "" : "none";
}

export function renderInspector(): void {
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
  if (m.kind !== "idle" || state.selFeature || shapesOpen) clearGuide();
  if (guide) {
    const g = guide;
    el.classList.add("show");
    panelHead(el, { icon: g.icon, title: g.title, close: () => { clearGuide(); renderInspector(); } });
    g.lines.forEach((line, i) => el.append(h("div", { class: i === 1 ? "note guide-now" : "note", "data-key": i === 1 ? "guide-now" : undefined }, line)));
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", "data-key": "guide-profile", onclick: () => { clearGuide(); toolSketch(PROFILE_FOR[g.title]); } }, "Profile")));
    return;
  }
  if (shapesOpen && m.kind === "idle") {
    el.classList.add("show");
    renderShapesPanel(el, shapesState, {
      button: "New Part",
      note: "",
      make: (doc) => {
        closeShapes();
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
  panelHead(el, { icon, title: typeLabel(f), close: () => selectFeature(null) });
  el.append(h("div", { class: "field" }, h("label", {}, "Name"), nameInput));
  el.append(h("div", { class: "error-box", id: "insp-error", style: "display:none" }));

  (PANELS[f.type] as ((el: HTMLElement, f: Feature, m: Mode) => void) | undefined)?.(el, f, m);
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

/**
 * The setter of a number field of the panel: setting a number by hand drops the expression behind the field; typing a
 * parameter name stores one.
 */
function set<K extends string>(obj: any, key: K) {
  const write = (v: number, expr: string | undefined, phase: "live" | "commit") =>
    edit(() => {
      obj[key] = v;
      if (expr) (obj.exprs ??= {})[key] = expr;
      else dropExpr(obj, key);
    }, phase);
  const fn = (v: number, phase: "live" | "commit") => write(v, undefined, phase);
  (fn as { expr?: ExprSlot }).expr = { get: () => obj.exprs?.[key], write };
  return fn;
}

/** The fields of each type of feature, between the name and the bodies of the feature. */
const PANELS: { [T in Feature["type"]]?: (el: HTMLElement, f: Extract<Feature, { type: T }>, m: Mode) => void } = {
  import: importPanel,
  sketch: sketchPanel,
  extrude: extrudePanel,
  revolve: revolvePanel,
  rib: ribPanel,
  loft: loftPanel,
  sweep: sweepPanel,
  helix: helixPanel,
  sheet: sheetPanel,
  edgeflange: edgeflangePanel,
  miterflange: miterflangePanel,
  hem: hemPanel,
  jog: jogPanel,
  sketchbend: sketchbendPanel,
  corner: cornerPanel,
  sheetcut: sheetcutPanel,
  fillet: edgeFeaturePanel,
  chamfer: edgeFeaturePanel,
  draft: draftPanel,
  move: movePanel,
  shell: shellPanel,
  hole: holePanel,
  pattern: patternPanel,
  orient: orientPanel,
  pushpull: pushpullPanel,
  thread: threadPanel,
  mirror: mirrorPanel,
  combine: combinePanel,
  splitbody: splitbodyPanel,
  deletebodies: deletebodiesPanel,
  plane: planePanel,
  axis: axisPanel,
};

/** The fields of an imported solid. */
function importPanel(el: HTMLElement, f: Extract<Feature, { type: "import" }>, m: Mode): void {
  el.append(h("div", { class: "note" }, `Solid read from a STEP file (${fmtNum(f.data.length / 1024, 0)} kB).`));
  foundHolesSection(el);
}

/** The fields of a profile. */
function sketchPanel(el: HTMLElement, f: Extract<Feature, { type: "sketch" }>, m: Mode): void {
  const where = f.plane.kind === "base" ? `${f.plane.name} plane` : f.plane.kind === "datum" ? (featureById(f.plane.id)?.name ?? "a missing plane") : "a face of the part";
  el.append(h("div", { class: "note" }, `${f.profiles.length} shape${f.profiles.length === 1 ? "" : "s"} on ${where}.`));
  if (f.plane.kind === "base") {
    // The profile can sit on a plane parallel to its base plane (for lofts, sweeps and features started in mid-air).
    const plane = f.plane;
    el.append(numField("planeoffset", "Plane offset", () => plane.offset ?? 0, (v, phase) => edit(() => (plane.offset = v || undefined), phase), { slider: signedSlider(plane.offset ?? 0, 1) }));
  }
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn primary", onclick: () => void editSketch(f.id) }, "Edit Profile")));
}

/** The fields of an extrude or a cut. */
function extrudePanel(el: HTMLElement, f: Extract<Feature, { type: "extrude" }>, m: Mode): void {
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
    const offset = numField("offset", "Offset", () => f.offset ?? 0, (v, phase) => edit(() => (f.offset = v ? v : undefined), phase), { slider: [-5, 5] });
    offset.title = "The end lies this far from the face and follows the shape of the face. A positive offset stops short of the face; a negative offset runs past the face";
    el.append(offset);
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
    dir2.title = "Also extrude to the other side of the profile plane, to a second, separate distance. The first distance runs the way the arrow points";
    el.append(dir2);
    if (f.distance2 !== undefined && f.op === "add") {
      const end2 = segField("End 2", [["blind", "Distance"], ["next", "Up to next"]], () => (f.upToNext2 ? "next" : "blind"), (v) => edit(() => (f.upToNext2 = v === "next" || undefined)));
      end2.title = "Up to next: from the profile until the extrusion meets the part";
      el.append(end2);
    }
    if (f.distance2 !== undefined && !(f.op === "add" && f.upToNext2)) el.append(numField("distance2", "Distance 2", () => f.distance2 ?? 0, set(f, "distance2"), { min: 0.001, slider: lengthSlider(f.distance2) }));
  }
  thinFields(el, f);
  if (f.op === "cut" && f.thin === undefined) {
    const out = checkField("Cut outside", () => !!f.outside, (v) => edit(() => (f.outside = v || undefined)));
    out.title = "Cut away the material outside the profile, as far as the cut reaches";
    el.append(out);
  }
  if ((blind || (f.op === "cut" && f.outside && f.throughAll && !f.upToNext)) && f.distance2 === undefined && !f.symmetric && !f.along && f.thin === undefined) {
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
}

/** The thin wall of an extrude: the wall thickness and the side of the profile it takes. */
function thinFields(el: HTMLElement, f: Extract<Feature, { type: "extrude" }>): void {
  const sk = featureById(f.sketch);
  const open = sk?.type === "sketch" && hasOpenChain(sk.profiles);
  const on = checkField("Thin wall", () => f.thin !== undefined, (v) =>
    edit(() => {
      if (v) {
        f.thin = f.thin ?? Math.max(0.5, +(f.distance / 5).toPrecision(2));
        f.taper = undefined;
      } else {
        f.thin = undefined;
        f.thinSide = undefined;
        dropExpr(f, "thin");
      }
    }),
  );
  on.title = "Extrude the walls of the profile, of a thickness you give, in place of the solid inside the profile. A line, an arc or an open chain of lines and arcs gives a wall; a closed shape gives a tube. The profile holds lines and arcs only";
  el.append(on);
  if (f.thin === undefined) {
    if (open) el.append(h("div", { class: "note" }, "The profile is open. Extruding an open profile needs Thin wall."));
    return;
  }
  el.append(numField("thin", "Wall thickness", () => f.thin ?? 0, set(f, "thin"), { min: 0.001, slider: lengthSlider(f.thin) }));
  const side = segField<string>("Wall side", [["one", "Side 1"], ["other", "Side 2"], ["mid", "Centered"]], () => f.thinSide ?? "one", (v) => edit(() => (f.thinSide = v === "one" ? undefined : (v as "other" | "mid"))));
  side.title = "Side 1 is the right of an open chain, drawn from the first end, and the outside of a closed shape. Side 2 is the other side. Centered puts half of the thickness on each side";
  el.append(side);
}

/** The fields of a rib. */
function ribPanel(el: HTMLElement, f: Extract<Feature, { type: "rib" }>, m: Mode): void {
  el.append(numField("thickness", "Thickness", () => f.thickness, set(f, "thickness"), { min: 0.001, slider: lengthSlider(f.thickness) }));
  const side = segField<string>("Thickness side", [["mid", "Centered"], ["one", "Side 1"], ["other", "Side 2"]], () => f.side ?? "mid", (v) => edit(() => (f.side = v === "mid" ? undefined : (v as "one" | "other"))));
  side.title = "Centered puts half of the thickness on each side of the profile plane. Side 1 is the side toward which the normal of the plane points";
  el.append(side);
  const dir = segField<string>("Grows toward", [["auto", "Auto"], ["left", "Left"], ["right", "Right"]], () => f.direction ?? "auto", (v) => edit(() => (f.direction = v === "auto" ? undefined : (v as "left" | "right"))));
  dir.title = "The side of the line on which the rib fills the space up to the part. Left and right are as seen along the line from the first end of the line to the last. Auto takes the side that the part encloses, the smaller rib if both sides are enclosed";
  el.append(dir);
  el.append(h("div", { class: "note" }, "The rib grows in the plane of the profile, from the line, extended at both ends, to the part. The plane must cut through the part, so that the thickness lies inside the extent of the part. A line or an open chain of lines and arcs."));
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile")));
}

/** The fields of a revolve. */
function revolvePanel(el: HTMLElement, f: Extract<Feature, { type: "revolve" }>, m: Mode): void {
  el.append(segField("Axis", [["x", "Profile X"], ["y", "Profile Y"]], () => f.axis, (v) => edit(() => (f.axis = v))));
  const axisOffset = numField("axisOffset", "Axis offset", () => f.offset ?? 0, (v, phase) => edit(() => (f.offset = v || undefined), phase), { min: -1e6, max: 1e6 });
  axisOffset.title = "Move the axis sideways, within the plane of the profile: along profile Y for the X axis, along profile X for the Y axis";
  el.append(axisOffset);
  const axisTilt = numField("axisTilt", "Axis tilt", () => f.tilt ?? 0, (v, phase) => edit(() => (f.tilt = v || undefined), phase), { unit: "°", min: -180, max: 180, step: 5 });
  axisTilt.title = "Turn the axis within the plane of the profile, counterclockwise seen from the normal side, for an axis at a slant to the sketch axes";
  el.append(axisTilt);
  el.append(numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -360, max: 360, step: 5, slider: [f.angle < 0 ? -360 : 0, 360] }));
  el.append(segField("Operation", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) => edit(() => (f.op = v))));
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile")));
}

/** The fields of a loft. */
function loftPanel(el: HTMLElement, f: Extract<Feature, { type: "loft" }>, m: Mode): void {
  const names = f.sketches.map((id) => featureById(id)?.name ?? "a missing profile");
  el.append(h("div", { class: "note" }, `Through ${names.join(", then ")}.`));
  el.append(segField("Result", [["add", "Add"], ["cut", "Cut"]], () => f.op, (v) => edit(() => (f.op = v))));
  el.append(checkField("Straight sides between the profiles", () => !!f.ruled, (v) => edit(() => (f.ruled = v || undefined))));
  if (f.sketches.length > 2) {
    el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", title: "Pass through the profiles in the opposite order", onclick: () => { edit(() => f.sketches.reverse()); renderInspector(); } }, "Reverse")));
  }
}

/** The fields of a sweep. */
function sweepPanel(el: HTMLElement, f: Extract<Feature, { type: "sweep" }>, m: Mode): void {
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
    square.title = "Square the cross-section to the helix at the start and keep the cross-section square along the helix, so that a round wire is a true tube. Off: the cross-section keeps a fixed position relative to the axis of the helix, as a thread does";
    el.append(square);
  }
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
      h("button", { class: "btn", onclick: () => { const pf = featureById(f.path); void editSketch(pf?.type === "helix" ? pf.sketch : f.path); } }, "Edit Path")),
  );
}

/** The fields of a helix. */
function helixPanel(el: HTMLElement, f: Extract<Feature, { type: "helix" }>, m: Mode): void {
  const circles = features().slice(0, features().indexOf(f)).filter((g): g is SketchFeature => g.type === "sketch" && g.profiles.some((p) => p.type === "circle" && !p.external));
  const select = h("select", { "data-key": "helix-sketch" });
  for (const sk of circles) select.append(h("option", { value: sk.id, selected: f.sketch === sk.id }, sk.name));
  select.addEventListener("change", () => {
    edit(() => (f.sketch = select.value));
    renderInspector();
  });
  const profile = h("div", { class: "field", title: "The profile that holds the circle. The radius of the circle sets the radius of the helix; the center and the plane normal set the axis. The helix starts on the circle" }, h("label", {}, "Profile"), select);
  const pitch = numField("pitch", "Pitch", () => f.pitch, set(f, "pitch"), { min: 0.001, step: 0.5, slider: lengthSlider(f.pitch, 0.15) });
  pitch.title = "The rise of the helix in one full turn";
  const turns = numField("turns", "Turns", () => f.turns, set(f, "turns"), { unit: "", min: 0.01, step: 0.5, slider: [0, Math.max(10, Math.ceil(f.turns * 2))] });
  turns.title = "The number of turns, which need not be whole";
  const start = numField("start", "Start angle", () => f.start ?? 0, (v, phase) => edit(() => (f.start = v ? v : undefined), phase), { unit: "°", min: -360, max: 360, step: 15, slider: [0, 360] });
  start.title = "Where the helix starts on the circle, counterclockwise from the x axis of the profile";
  const cw = checkField("Clockwise", () => !!f.clockwise, (v) => edit(() => (f.clockwise = v || undefined)));
  cw.title = "Turn clockwise, as seen looking back along the rise from the end of the rise (a left-hand helix). Otherwise the helix turns counterclockwise (right-hand)";
  const rev = checkField("Reverse", () => !!f.reverse, (v) => edit(() => (f.reverse = v || undefined)));
  rev.title = "Rise against the normal of the plane of the profile";
  const taper = numField("taper", "Taper", () => f.taper ?? 0, (v, phase) => edit(() => (f.taper = v ? v : undefined), phase), { unit: "°", min: -89, max: 89, step: 1, slider: [-15, 15] });
  taper.title = "The angle by which the radius grows along the rise (0: a cylinder). A negative angle makes the radius shrink";
  el.append(profile, pitch, turns, start, cw, rev, taper);
  el.append(h("div", { class: "btnrow" }, h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile")));
}

/** The fields of a sheet. */
function sheetPanel(el: HTMLElement, f: Extract<Feature, { type: "sheet" }>, m: Mode): void {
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
  kind.title = "The shape of the relief cut beside an edge flange that is narrower than the edge, so that the sheet does not tear at the end of the bend";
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
}

/** The fields of an edge flange. */
function edgeflangePanel(el: HTMLElement, f: Extract<Feature, { type: "edgeflange" }>, m: Mode): void {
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
  start.title = "How far the flange stops short of the first end of the edge. A relief is cut if the flange is narrower than the edge";
  el.append(start);
  const end = numField("end", "End inset", () => f.end ?? 0, (v, phase) => edit(() => (f.end = v || undefined), phase), { min: 0, slider: lengthSlider(Math.max(f.edge.len / 4, 1)) });
  end.title = "How far the flange stops short of the second end of the edge";
  el.append(end);
  const flip = checkField("Flip direction", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
  flip.title = "Turn the flange toward the other face of the sheet. At first the flange turns toward the face on which the edge was picked";
  el.append(flip);
  el.append(
    h("div", { class: "btnrow" },
      m.kind === "pickRefs" ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done") : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change Edge"),
      h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
  );
}

/** The fields of a miter flange. */
function miterflangePanel(el: HTMLElement, f: Extract<Feature, { type: "miterflange" }>, m: Mode): void {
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
  flip.title = "Turn the flanges toward the other face of the sheet. At first the flanges turn toward the face where the edges were picked";
  el.append(flip);
  el.append(
    h("div", { class: "btnrow" },
      m.kind === "pickRefs" ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done") : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change Edges"),
      h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
  );
}

/** The fields of a hem. */
function hemPanel(el: HTMLElement, f: Extract<Feature, { type: "hem" }>, m: Mode): void {
  const kind = segField<"closed" | "open">("Hem", [["closed", "Closed"], ["open", "Open"]], () => f.kind, (v) => { edit(() => (f.kind = v)); renderInspector(); });
  kind.title = "Closed: the flange lies against the panel. Open: the flange leaves a gap";
  el.append(kind);
  const length = numField("length", "Length", () => f.length, set(f, "length"), { min: 0.01, slider: lengthSlider(f.length) });
  length.title = "The straight length of the flange past the bend";
  el.append(length);
  if (f.kind === "open") {
    const gap = numField("gap", "Gap", () => f.gap, set(f, "gap"), { min: 0.01, step: 0.1, slider: lengthSlider(f.gap) });
    gap.title = "The room between the flange and the panel. The inner radius of the bend is half of that distance";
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
}

/** The fields of a jog. */
function jogPanel(el: HTMLElement, f: Extract<Feature, { type: "jog" }>, m: Mode): void {
  const offset = numField("offset", "Offset", () => f.offset, set(f, "offset"), { min: 0.01, slider: lengthSlider(f.offset) });
  offset.title = "How far the two flat parts are apart, along the normal of the panel";
  el.append(offset);
  const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -179, max: 179, step: 5, slider: [-175, 175] });
  angle.title = "The angle of both bends. A positive angle moves the part beyond the line toward the face from which the normal of the panel points, a negative angle away from that face";
  el.append(angle);
  const side = segField<"1" | "-1">("Moving side", [["1", "Left"], ["-1", "Right"]], () => (f.side > 0 ? "1" : "-1"), (v) => edit(() => (f.side = v === "1" ? 1 : -1)));
  side.title = "The part that moves: left or right of the line, going from the first end of the line to the second, seen from the face that the normal leaves";
  el.append(side);
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
      h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
  );
}

/** The fields of a sketched bend. */
function sketchbendPanel(el: HTMLElement, f: Extract<Feature, { type: "sketchbend" }>, m: Mode): void {
  const angle = numField("angle", "Angle", () => f.angle, set(f, "angle"), { unit: "°", min: -179, max: 179, step: 5, slider: [-175, 175] });
  angle.title = "How far the moving part turns. A positive angle turns the part toward the face from which the normal of the panel points, a negative angle away from that face";
  el.append(angle);
  const side = segField<"1" | "-1">("Moving side", [["1", "Left"], ["-1", "Right"]], () => (f.side > 0 ? "1" : "-1"), (v) => edit(() => (f.side = v === "1" ? 1 : -1)));
  side.title = "The part of the panel that moves: left or right of the line, going from the first end of the line to the second, seen from the face that the normal leaves";
  el.append(side);
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
      h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
  );
}

/** The fields of a corner of two flanges. */
function cornerPanel(el: HTMLElement, f: Extract<Feature, { type: "corner" }>, m: Mode): void {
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
  const close = segField<"gap" | "overlap" | "closed">("Close", [["gap", "Gap"], ["overlap", "Overlap"], ["closed", "Closed"]], () => f.close, (v) => edit(() => (f.close = v)));
  close.title = "Gap: both flanges stop short of the corner. Overlap: the first flange runs to the corner; the second stops short of the corner. Closed: both flanges run on until they meet, mitered";
  el.append(close);
  const gap = numField("gap", "Gap", () => f.gap, set(f, "gap"), { min: 0, step: 0.1, slider: [0, 5] });
  gap.title = f.close === "closed" ? "The clearance between the mitered ends of the two flanges" : "The clearance between the bend zones of the two flanges at the corner";
  el.append(gap);
}

/** The fields of a sheet cut. */
function sheetcutPanel(el: HTMLElement, f: Extract<Feature, { type: "sheetcut" }>, m: Mode): void {
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => void editSketch(f.sketch) }, "Edit Profile"),
      h("button", { class: "btn", onclick: () => openFlat() }, "Flat Pattern")),
  );
}

/** The fields of a fillet or a chamfer. */
function edgeFeaturePanel(el: HTMLElement, f: Extract<Feature, { type: "fillet" | "chamfer" }>, m: Mode): void {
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
    angle.title = "The angle between the chamfer and the face along which the distance runs. At 45° the two distances are equal";
    el.append(angle);
    if (angled()) {
      const flip = checkField("Flip side", () => !!f.flip, (v) => edit(() => (f.flip = v || undefined)));
      flip.title = "Run the distance along the other face of each edge. At first the distance runs along the most upward-facing face";
      el.append(flip);
      // With several edges, each can take the other face on its own.
      const turning = m.kind === "pickRefs" && m.slot === "flip";
      const own = f.flipEdges?.length ?? 0;
      if (f.edges.length > 1 || own) {
        const one = h("button", { class: "btn" + (turning ? " primary" : ""), "data-key": "flip-edges", onclick: () => (turning ? exitPickRefs() : enterPickRefs(f.id, false, "flip")) }, turning ? "Done" : "Flip Edges");
        one.title = "Click faces of the chamfer to run the distance along the other face of those edges only";
        el.append(h("div", { class: "btnrow" }, one));
      }
      if (own) el.append(h("div", { class: "note" }, `${own} edge${own === 1 ? " takes" : "s take"} the distance along the other face.`));
    }
  }
  if (f.type === "fillet") {
    const kind = segField<"constant" | "variable">(
      "Radii",
      [["constant", "Constant"], ["variable", "Variable"]],
      () => (f.variable ? "variable" : "constant"),
      (v) => {
        edit(() => (f.variable = v === "variable" ? f.variable ?? { transition: "smooth", points: [] } : undefined));
        clearMarkSel();
      },
    );
    kind.title = "Variable: give the vertices of the edges radii of their own. The radius above holds at a vertex that has none";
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
      m.kind === "pickRefs" && !m.slot
        ? h("button", { class: "btn primary", onclick: exitPickRefs }, "Done")
        : h("button", { class: "btn", onclick: () => enterPickRefs(f.id) }, "Change"),
    ),
  );
}

/** The fields of a draft. */
function draftPanel(el: HTMLElement, f: Extract<Feature, { type: "draft" }>, m: Mode): void {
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
}

/** The fields of a move. */
function movePanel(el: HTMLElement, f: Extract<Feature, { type: "move" }>, m: Mode): void {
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
}

/** The fields of a shell. */
function shellPanel(el: HTMLElement, f: Extract<Feature, { type: "shell" }>, m: Mode): void {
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
}

/** The fields of a hole. */
function holePanel(el: HTMLElement, f: Extract<Feature, { type: "hole" }>, m: Mode): void {
  holeInspector(el, f, m);
}

/** The sketches before a feature that hold a circle: the places a sketch pattern may use. */
function placesBefore(f: Feature): SketchFeature[] {
  const list = features();
  return list.slice(0, list.indexOf(f)).filter((g): g is SketchFeature => g.type === "sketch" && g.profiles.some((p) => p.type === "circle"));
}

/** The features before a pattern that it can repeat: those with a tool body, and the fillets and chamfers on their edges. */
function patternChoices(f: Feature): Feature[] {
  const list = features();
  return list.slice(0, list.indexOf(f)).filter((g) => ["extrude", "revolve", "sweep", "loft", "hole", "fillet", "chamfer"].includes(g.type));
}

/** The features a pattern repeats, one check each: several may be chosen, and at least one stays chosen. */
function patternSourceChecks(el: HTMLElement, f: Extract<Feature, { type: "pattern" }>): void {
  const choices = patternChoices(f);
  const chosen = patternSources(f);
  const missing = chosen.filter((id) => !choices.some((g) => g.id === id));
  const list = h("div", { class: "bodychecks" });
  const rows: [string, string][] = [...choices.map((g): [string, string] => [g.id, g.name]), ...missing.map((id): [string, string] => [id, "A missing feature"])];
  for (const [id, name] of rows) {
    const input = h("input", { type: "checkbox", checked: chosen.includes(id), "data-key": `pattern-source-${id}` });
    input.addEventListener("change", () => {
      const next = rows.map(([r]) => r).filter((r) => (r === id ? input.checked : patternSources(f).includes(r)));
      if (next.length) {
        edit(() => {
          f.source = next[0];
          if (next.length > 1) f.sources = next;
          else delete f.sources;
        });
      }
      renderInspector();
    });
    list.append(h("label", { class: "check" }, input, name));
  }
  el.append(h("div", { class: "field stack", title: "The features the pattern repeats together, such as a boss and the hole in it. A fillet or chamfer rounds the matching edges of each copy of the other features" }, h("label", {}, "Repeats"), list));
  if (choices.some((g) => (g.type === "fillet" || g.type === "chamfer") && chosen.includes(g.id)))
    el.append(h("div", { class: "note" }, "A fillet or chamfer rounds the matching edges of each copy. Choose the feature that makes those edges too."));
}

/** The fields of a pattern. */
function patternPanel(el: HTMLElement, f: Extract<Feature, { type: "pattern" }>, m: Mode): void {
  patternSourceChecks(el, f);
  const type = segField("Type", [["linear", "Linear"], ["circular", "Circular"], ["sketch", "Sketch"]], () => f.kind, (v) =>
    edit(() => {
      f.kind = v;
      f.spacing = v === "circular" ? 360 : 20;
      if (v !== "linear") {
        // Only a linear pattern has rows.
        delete f.count2;
        delete f.spacing2;
        delete f.axis2;
        delete f.datum2;
      }
      if (v === "circular") f.axis = "z";
      if (v === "sketch") {
        f.sketch ??= placesBefore(f)[0]?.id;
        delete f.datum; // a sketch pattern moves in the plane of its sketch
      } else delete f.sketch;
    }),
  );
  type.classList.add("tight"); // three choices beside the label
  el.append(type);
  if (f.kind === "sketch") {
    const select = h("select", { "data-key": "pattern-sketch" }, h("option", { value: "", selected: !f.sketch }, "None"));
    for (const sk of placesBefore(f)) select.append(h("option", { value: sk.id, selected: f.sketch === sk.id }, sk.name));
    select.addEventListener("change", () => edit(() => (f.sketch = select.value || undefined)));
    el.append(
      h("div", { class: "field", title: "A copy goes to the center of each circle of this sketch, moved in the plane of the sketch from the middle of the original. A circle at the middle of the original is left out" }, h("label", {}, "Places"), select),
      h("div", { class: "note" }, "A copy at the center of each circle of the sketch. Construction circles and circles projected from edges count."),
    );
    return;
  }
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
  if (f.kind !== "linear") return;
  // A second direction makes a grid: rows of the copies along another axis.
  const grid = (f.count2 ?? 1) >= 2;
  el.append(
    segField<string>("Rows along", [["none", "None"], ["x", "X"], ["y", "Y"], ["z", "Z"], ...axes.map((g): [string, string] => [g.id, g.name])], () => (grid ? (f.datum2 ?? f.axis2 ?? "y") : "none"), (v) =>
      edit(() => {
        if (v === "none") {
          delete f.count2;
          delete f.spacing2;
          delete f.axis2;
          delete f.datum2;
          return;
        }
        if (!grid) {
          f.count2 = 2;
          f.spacing2 = f.spacing || 20;
        }
        if (v === "x" || v === "y" || v === "z") {
          f.axis2 = v;
          delete f.datum2;
        } else f.datum2 = v;
      }),
    ),
  );
  if (!grid) return;
  el.append(numField("count2", "Rows", () => f.count2 ?? 1, set(f, "count2"), { unit: "", min: 1, max: 200, integer: true, slider: [1, Math.max(12, niceCeil(f.count2 ?? 1))] }));
  el.append(numField("spacing2", "Row spacing", () => f.spacing2 ?? 0, set(f, "spacing2"), { slider: signedSlider(f.spacing2 ?? 0, 1) }));
}

/** The fields of an orient. */
function orientPanel(el: HTMLElement, f: Extract<Feature, { type: "orient" }>, m: Mode): void {
  el.append(numField("spin", "Turn about Z", () => f.spin, set(f, "spin"), { unit: "°", min: -360, max: 360, step: 90, slider: [-180, 180] }));
  el.append(
    h("div", { class: "btnrow" },
      h("button", { class: "btn", onclick: () => { edit(() => (f.spin = ((f.spin + 90 + 180) % 360) - 180)); renderInspector(); } }, "Turn 90°"),
      h("button", { class: "btn", title: "Turn the part over: the chosen face goes to the top, or back to the bottom", onclick: () => { edit(() => (f.up = f.up ? undefined : true)); renderInspector(); } }, "Flip")),
  );
}

/** The fields of a push or pull. */
function pushpullPanel(el: HTMLElement, f: Extract<Feature, { type: "pushpull" }>, m: Mode): void {
  el.append(numField("distance", "Distance", () => f.distance, set(f, "distance"), { slider: signedSlider(f.distance, 0.5) }));
  el.append(checkField("Bevels and rounds move with the face", () => !f.alone, (v) => edit(() => (f.alone = v ? undefined : true))));
}

/** The fields of a thread: the designation and class, the length, and whether the groove is modeled. */
function threadPanel(el: HTMLElement, f: Extract<Feature, { type: "thread" }>, m: Mode): void {
  const geom = state.result?.threads?.[f.id];
  const external = geom ? geom.external : true;
  el.append(
    h("div", { class: "field" }, h("label", {}, "Face"),
      h("button", { class: "btn" + (m.kind === "pickRefs" ? " primary" : ""), "data-key": "thread-face", title: "Click another round face for this thread", onclick: () => (m.kind === "pickRefs" ? exitPickRefs() : enterPickRefs(f.id)) }, m.kind === "pickRefs" ? "Done" : "Pick Face")),
  );
  const select = h("select", { "data-key": "thread-name", title: "The thread, as a drawing calls it out: metric coarse and fine, and the Unified coarse and fine series" });
  for (const g of THREAD_GROUPS) select.append(h("optgroup", { label: g.label }, ...g.names.map((n) => h("option", { value: n, selected: f.thread === n }, n))));
  if (!THREAD_GROUPS.some((g) => g.names.includes(f.thread))) select.append(h("option", { value: f.thread, selected: true }, f.thread));
  select.addEventListener("change", () => edit(() => (f.thread = select.value)));
  el.append(h("div", { class: "field" }, h("label", {}, "Thread"), select));
  const classes = isInchThread(f.thread) ? THREAD_CLASSES.inch : THREAD_CLASSES.metric;
  const cls = h("input", { type: "text", "data-key": "thread-class", list: "thread-classes", value: f.tclass ?? defaultThreadClass(f.thread, external), spellcheck: false, title: "The class of fit, such as 6g or 2A. Empty leaves the class out of the callout" }) as HTMLInputElement;
  cls.addEventListener("change", () => edit(() => (f.tclass = cls.value.trim())));
  el.append(h("div", { class: "field" }, h("label", {}, "Class"), cls, h("datalist", { id: "thread-classes" }, ...(external ? classes.external : classes.internal).map((c) => h("option", { value: c })))));
  el.append(numField("length", "Length", () => f.length, set(f, "length"), { min: 0, slider: lengthSlider(f.length) }));
  el.append(h("div", { class: "note" }, "A length of 0 threads the whole face."));
  el.append(checkField("Start at the other end", () => !!f.fromEnd, (v) => edit(() => (f.fromEnd = v ? true : undefined))));
  el.append(checkField("Model the thread", () => !!f.modeled, (v) => edit(() => { f.modeled = v ? true : undefined; if (!v) f.leftHand = undefined; })));
  const spec = threadSpec(f.thread);
  if (f.modeled) {
    el.append(checkField("Left-hand thread", () => !!f.leftHand, (v) => edit(() => (f.leftHand = v ? true : undefined))));
    const turns = spec && geom ? Math.hypot(geom.p1[0] - geom.p0[0], geom.p1[1] - geom.p0[1], geom.p1[2] - geom.p0[2]) / spec.pitch : 0;
    el.append(h("div", { class: "note" }, `A modeled thread is slow to build${turns ? `: ${fmtNum(turns, 0)} turns take about ${fmtNum(Math.max(1, turns * 0.7), 0)} seconds` : ""}. The groove starts one pitch outside the face and has the 60° form of the thread, cut between the minor and major diameters. Leave the thread cosmetic while you design the part.`));
  } else el.append(h("div", { class: "note" }, "A cosmetic thread leaves the solid unchanged. The drawing calls out the thread and draws the minor diameter."));
}

/** The fields of a mirror. */
function mirrorPanel(el: HTMLElement, f: Extract<Feature, { type: "mirror" }>, m: Mode): void {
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
}

/** The fields of a combine. */
function combinePanel(el: HTMLElement, f: Extract<Feature, { type: "combine" }>, m: Mode): void {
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
}

/** The fields of a split of a body. */
function splitbodyPanel(el: HTMLElement, f: Extract<Feature, { type: "splitbody" }>, m: Mode): void {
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
}

/** The fields of a delete of bodies. */
function deletebodiesPanel(el: HTMLElement, f: Extract<Feature, { type: "deletebodies" }>, m: Mode): void {
  const pool = bodiesBefore(f.id);
  el.append(segField("Mode", [["delete", "Delete"], ["keep", "Keep"]], () => (f.keep ? "keep" : "delete"), (v) => edit(() => (f.keep = v === "keep" || undefined))));
  el.append(bodyChecks("Bodies", pool, () => f.bodies, (ids) => edit(() => (f.bodies = ids)), 1));
}

/** The fields of a reference plane. */
function planePanel(el: HTMLElement, f: Extract<Feature, { type: "plane" }>, m: Mode): void {
  planeInspector(el, f, set);
}

/** The fields of a reference axis. */
function axisPanel(el: HTMLElement, f: Extract<Feature, { type: "axis" }>, m: Mode): void {
  const on = f.on.kind === "edge" ? "An edge" : `Where ${refName(f.on.a)} and ${refName(f.on.b)} cross`;
  el.append(h("div", { class: "field" }, h("label", {}, "On"), h("span", { class: "refname" }, on), pickButton(f.id, "on", "Pick an edge for the axis")));
}
