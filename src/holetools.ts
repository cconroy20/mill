// Holes in the part tools: the Hole tool, and the round holes of an imported solid made into Hole features.
import type { BuildResult, FaceMeta } from "./engine.ts";
import { matchFace } from "./match.ts";
import type { ExtrudeFeature, FaceSig, Feature, Frame, HoleFeature, HoleFit, HoleKind, PartDocument, SketchFeature, V2, V3 } from "./model.ts";
import { add, patternSources, cross, dist, dot, frameOf, newId, nextName, profileOutline, scale, sub, toLocal, toWorld, faceFrame, withFrameX, baseFrame, placeFrame, unplaceDir, unplacePoint } from "./model.ts";
import { fmtLen, fmtNum, getLengthUnit, h, ICONS } from "./util.ts";
import { groupHoles } from "./recognized.ts";
import { identifyHoles as cutsToHoles, standardSize as holeSize } from "./cutholes.ts";
import type { RecognizedHole } from "./recognized.ts";
import { applyHoleNumbers, defaultHole, HOLE_STANDARDS, holeNumbers, INSERT_SOURCE, INSERTS, insertOf, sizeOf, standardOf } from "./holes.ts";
import { someNames } from "./opening.ts";
import { usesDatum } from "./refgeom.ts";
import { checkField, endField, numField, segField, segIconField } from "./fields.ts";
import { renderInspector } from "./inspector.ts";
import { addFeature, asm, dropExpr, edit, faceSig, featureById, features, indexOf, insertAtBar, kernel, partDiag, placeRollback, rebuild, refsToSelection, renderAll, renderBanner, renderHistoryButtons, rollback, selectFeature, selectedFaces, shownFaceSig, shownMove, state, toast, undo, viewer } from "./app.ts";
import type { Mode } from "./app.ts";

export let foundHoles: { doc: string; groups: { key: string; holes: RecognizedHole[] }[] } | null = null;
let findingHoles = false;
/** The group of found holes being made editable or filled, while the part builds. */
let takingHoles: { key: string; fill: boolean } | null = null;

/** Text for one group: "4 × ⌀6 through", "2 × ⌀5.5 through, counterbore ⌀10 × 5.4". */
function holeGroupText(hs: RecognizedHole[]): string {
  const h0 = hs[0];
  let t = `${hs.length} × ⌀${fmtLen(h0.diameter, 3)} ${h0.through ? "through" : `× ${fmtLen(h0.depth, 2)} deep`}`;
  if (h0.cbore) t += `, counterbore ⌀${fmtLen(h0.cbore.diameter, 3)} × ${fmtLen(h0.cbore.depth, 2)}`;
  if (h0.csink) t += `, countersink ⌀${fmtLen(h0.csink.diameter, 2)} at ${fmtNum(h0.csink.angle, 0)}°`;
  return t;
}

export async function findHoles(): Promise<void> {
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

export function foundHolesSection(el: HTMLElement): void {
  // The list holds while a group is being taken (the features change under the list meanwhile).
  const fresh = foundHoles && (takingHoles || foundHoles.doc === JSON.stringify(features())) ? foundHoles : null;
  el.append(h("div", { class: "hole-head" }, "Holes in the solid"));
  if (!fresh) {
    el.append(
      h("div", { class: "btnrow" }, h("button", { class: "btn", id: "findholes", disabled: findingHoles, onclick: () => void findHoles() }, findingHoles ? h("span", { class: "dots" }, "Finding") : "Find Holes")),
    );
    return;
  }
  if (!fresh.groups.length) {
    el.append(h("div", { class: "note" }, "No round holes were found."));
    return;
  }
  const total = fresh.groups.reduce((n, g) => n + g.holes.length, 0);
  el.append(h("div", { class: "note" }, `${total} hole${total === 1 ? "" : "s"} in ${fresh.groups.length} size${fresh.groups.length === 1 ? "" : "s"}.`));
  // A group made editable or filled leaves the list; the other groups stay, so the groups can be taken one after
  // another. Their holes keep their places, sizes and directions in the new part, and so need not be found again (a
  // slow search in a large solid). The faces that light up under the pointer are looked up again by place and area.
  const take = async (group: (typeof fresh.groups)[number], fill: boolean): Promise<void> => {
    if (takingHoles) return;
    const at = state.selFeature;
    const rest = fresh.groups.filter((q) => q !== group);
    const was = new Map((state.result?.faces ?? []).map((q) => [q.id, q]));
    takingHoles = { key: group.key, fill };
    renderInspector();
    const made = await makeHolesEditable(group.holes, fill, false, true).finally(() => (takingHoles = null));
    if (!made) return void renderInspector();
    const now = state.result?.faces ?? [];
    const tol = 1e-5 * partDiag();
    const moved = (id: number): number[] => {
      const a = was.get(id);
      const b = a && now.find((q) => dist(q.c, a.c) <= tol && Math.abs(q.area - a.area) <= 1e-4 * a.area + tol * tol);
      return b ? [b.id] : [];
    };
    foundHoles = { doc: JSON.stringify(features()), groups: rest.map((q) => ({ ...q, holes: q.holes.map((w) => ({ ...w, faces: w.faces.flatMap(moved) })) })) };
    if (at) selectFeature(at);
    else renderInspector();
  };
  fresh.groups.forEach((g, k) => {
    const busy = takingHoles?.key === g.key;
    const ids = new Set(g.holes.flatMap((q) => q.faces));
    const show = (on: boolean) => {
      state.sel = on ? (state.result?.faces ?? []).filter((q) => ids.has(q.id)).map((q) => ({ kind: "face" as const, id: q.id })) : [];
      viewer.setSelection(state.sel);
    };
    el.append(
      h("div", { class: "found-hole", "data-group": String(k), onmouseenter: () => show(true), onmouseleave: () => show(false) },
        h("span", {}, holeGroupText(g.holes)),
        h("button", { class: "btn", disabled: !!takingHoles, title: "Fill these holes and drill the same holes again as a Hole feature whose sizes can be changed", onclick: () => void take(g, false) }, busy && !takingHoles!.fill ? h("span", { class: "dots" }, "Working") : "Make Editable"),
        h("button", { class: "btn", "data-act": "fill", disabled: !!takingHoles, title: "Remove these holes. The holes are filled with material", onclick: () => void take(g, true) }, busy && takingHoles!.fill ? h("span", { class: "dots" }, "Filling") : "Fill")),
    );
  });
}

/**
 * Replace recognized holes by a Hole feature: a plug (a profile of circles on the entry face, extruded into the
 * part) fills them, then a Hole feature drills the same sizes at the same places. The volume must come out the
 * same; if not, the change is undone. The new feature is picked, unless `stay` keeps the feature picked before.
 */
export async function makeHolesEditable(holes: RecognizedHole[], fillOnly = false, quiet = false, stay = false): Promise<boolean> {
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
    if (!stay) selectFeature(plug.id);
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
  if (!quiet && !stay) selectFeature(hole.id);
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
export async function identifyAsHole(f: ExtrudeFeature): Promise<void> {
  if (state.mode.kind !== "idle" || f.op !== "cut") return;
  const sk = featureById(f.sketch);
  if (sk?.type !== "sketch") return;
  const shapes = sk.profiles.filter((p) => !p.construction);
  if (!shapes.length || shapes.some((p) => p.type !== "circle")) return void toast("Only a cut of circles can become a hole. This profile holds other shapes", 5000);
  if (f.symmetric) return void toast("A hole runs one way from a face. This cut runs both ways from the profile", 5000);
  const k = indexOf(f.id);
  const users = features().filter((g) => g.id !== f.id && JSON.stringify(g).includes(`"${f.id}"`));
  // The part as built just before the cut, as shown.
  const r = await kernel.rebuild(features(), k);
  void rebuild(); // back to the view as it was
  if (!r?.mesh) return void toast("The part could not be built up to this cut. Try again", 4000);
  const frame = r.frames[sk.id];
  if (!frame) return void toast("The profile of this cut has an error", 4000);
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
    if (!face) return void toast("The cut does not start on a flat face of the part, so the cut cannot become a hole", 5000);
    const key = `${face.id}:${c.r.toFixed(6)}`;
    const g = groups.get(key) ?? { face, r: c.r, at: [] };
    g.at.push(at);
    groups.set(key, g);
  }
  if (groups.size > 1 && users.some((g) => g.type === "pattern")) return void toast("A pattern repeats this cut, which holds more than one diameter. Make the circles one size first", 5000);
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
    for (const g of list) {
      if (g.type === "pattern" && g.sources) g.sources = g.sources.map((id) => (id === f.id ? holes[0].id : id));
      if (g.type === "pattern" && g.source === f.id) g.source = holes[0].id;
    }
    if (bar !== undefined) placeRollback(bar === f.id ? indexOf(holes[0].id) : indexOf(bar));
  });
  await rebuild();
  const after = state.result;
  const errs = after ? holes.map((h) => after.errors[h.id]).filter(Boolean) : ["no result"];
  // A blind hole keeps the flat bottom of the cut, so the part keeps its volume.
  if (errs.length || !after || Math.abs(after.volume - before) > 1e-6 * Math.max(before, 1)) {
    undo();
    return void toast(errs[0] ?? "The holes did not match the cut, so the cut stays a cut", 5000);
  }
  selectFeature(holes[0].id);
  toast(holes.length === 1 ? `${f.name} is now ${holes[0].name}` : `${f.name} is now ${holes.map((h) => h.name).join(", ")}`);
}

export const IDENTIFY_HOLES_KEY = "mill-identify-holes";
/** File > Identify Holes on Import: on unless turned off. */
export const identifyHolesOnImport = (): boolean => localStorage.getItem(IDENTIFY_HOLES_KEY) !== "0";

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
export type HolesMade = { cuts: string[]; solid: number; left: number };

export async function identifyHoles(quiet = false, opening = false): Promise<HolesMade> {
  const none = { cuts: [], solid: 0, left: 0 };
  const say = (text: string, ms = 5000): void => void (quiet || toast(text, ms));
  if (asm.active || state.mode.kind !== "idle") return none;
  if (rollback !== null) return say("Drag the rollback bar to the end of the list first"), none;
  const before = state.result;
  if (!before?.mesh || Object.keys(before.errors).length) return say("Holes are identified in a part that builds without errors"), none;
  const list = features();
  const names = new Map(list.map((g) => [g.id, g.name]));
  if (!quiet) toast("Identifying holes", 600000, true);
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
async function holePass(list: Feature[], before: BuildResult, light = false): Promise<Awaited<ReturnType<typeof cutsToHoles>>> {
  // The frame of a profile on a reference plane comes from a build. Frames are reported where the part ends up, so
  // a build stopped at the first Orient or Move gives them where the features are built, with the moves to undo.
  const stop = list.findIndex((g) => !g.suppressed && (g.type === "orient" || (g.type === "move" && !g.copy)));
  const onDatum = list.some((g) => g.type === "sketch" && g.plane.kind === "datum");
  const early = stop < 0 || !onDatum ? before : await kernel.rebuild(list, stop, light);
  const view = early?.view ?? [];
  const built = (sk: SketchFeature): Frame | null => {
    if (sk.plane.kind === "face") return faceFrame(sk.plane.sig);
    if (sk.plane.kind === "base") return baseFrame(sk.plane.name, sk.plane.offset ?? 0);
    const fr = early?.frames[sk.id];
    if (!fr || (stop >= 0 && list.findIndex((g) => g.id === sk.id) >= stop)) return null;
    return { o: unplacePoint(fr.o, view), x: unplaceDir(fr.x, view), y: unplaceDir(fr.y, view), n: unplaceDir(fr.n, view) };
  };
  return cutsToHoles(list, before, built, (l) => kernel.rebuild(l, undefined, light), getLengthUnit() === "in");
}

/** File > Identify Holes on Import for a part of an assembly: the cuts of the part that became holes. The builds have the lighter mesh of a part among many. */
export async function partHoles(doc: PartDocument): Promise<number> {
  try {
    const before = await kernel.rebuild(doc.features, undefined, true);
    if (!before?.mesh || Object.keys(before.errors).length) return 0;
    const out = await holePass(doc.features, before, true);
    if (out.made.length) doc.features = out.list;
    return out.made.length;
  } catch {
    return 0;
  }
}

/** The screw size of a round hole, inch sizes first where lengths show in inches. */
export const standardSize = (d: number) => holeSize(d, getLengthUnit() === "in");


const HOLE_GRID_STEPS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25, 50, 100, 250, 500];
export let holeCursor: V2 | null = null;
/** The point under the pointer while holes are placed, for the overlay. */
export function setHoleCursor(p: V2 | null): void {
  holeCursor = p;
}

export const holeModeActive = (): boolean => (state.mode.kind === "holePick" && !state.mode.then) || state.mode.kind === "holePlace";

/** Pick a face (or use the selected flat face), then click points on it. */
export function toolHole(): void {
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

export function startHoles(face: FaceSig): void {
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

export function enterHolePlace(id: string): void {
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

export function leaveHoleMode(): void {
  state.mode = { kind: "idle" };
  holeCursor = null;
  viewer.setSketchGrid(null);
  state.sel = [];
  viewer.setSelection([]);
}

/** Done (keeps the feature) or cancel (drops a feature with no holes). */
export function exitHolePlace(drop = false): void {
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
export function holeFrameOf(f: HoleFeature): Frame {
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
export function holePoint(ev: { clientX: number; clientY: number; metaKey: boolean; ctrlKey: boolean }, f: HoleFeature): V2 | null {
  const frame = holeFrameOf(f);
  const p = viewer.pick(ev.clientX, ev.clientY, { faces: true });
  if (!p || p.kind !== "face") return null;
  const meta = viewer.faceMeta(p.id);
  if (!meta?.planar || dot(meta.n, frame.n) < 0.999 || Math.abs(dot(sub(meta.c, frame.o), frame.n)) > 1e-3) return null;
  const raw = viewer.rayToPlane(ev.clientX, ev.clientY, frame);
  return raw ? holeSnap(raw, frame, f, ev.metaKey || ev.ctrlKey) : null;
}

export function holeClick(ev: PointerEvent, id: string): void {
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
export function holeMarks(f: HoleFeature, cursor: V2 | null): string {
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

export function holeInspector(el: HTMLElement, f: HoleFeature, m: Mode): void {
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
  const num = (key: "diameter" | "depth" | "cboreDia" | "cboreDepth" | "cskDia" | "cskAngle" | "threadDepth" | "slotLength" | "slotAngle", label: string, opts: { unit?: string; max?: number; min?: number; step?: number } = {}) =>
    numField(key, label, () => (f[key] as number) ?? 0, (v, phase) => {
      // The slot numbers belong to no standard size, so they do not make the numbers custom.
      const slotKey = key === "slotLength" || key === "slotAngle";
      const first = !f.custom && !slotKey;
      edit(() => { (f as any)[key] = v; if (!slotKey) f.custom = true; dropExpr(f, key); }, phase);
      if (first && phase === "commit") renderInspector(); // show the custom note and the reset button
    }, {
      min: 0.001,
      ...opts,
      expr: {
        get: () => f.exprs?.[key],
        write: (v, expr, phase) => {
          const slotKey = key === "slotLength" || key === "slotAngle";
          const first = !f.custom && !slotKey;
          edit(() => {
            (f as any)[key] = v;
            if (!slotKey) f.custom = true;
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
      segIconField<HoleKind>("Kind", [["simple", "Simple", ICONS.holeSimple], ["counterbore", "Counterbore", ICONS.holeCbore], ["countersink", "Countersink", ICONS.holeCsink], ["tapped", "Tapped", ICONS.holeTapped], ["insert", "Insert", ICONS.holeInsert]], () => f.kind, (v) => refill({ kind: v }))),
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
  if (f.kind !== "tapped" && f.kind !== "insert") {
    el.append(checkField("Slot", () => (f.slotLength ?? 0) > 0, (v) => edit(() => { if (v) f.slotLength = Math.max(f.diameter, 1); else { delete f.slotLength; delete f.slotAngle; } })));
    if ((f.slotLength ?? 0) > 0) {
      el.append(num("slotLength", "Slot length"), num("slotAngle", "Slot angle", { unit: "°", min: -360, max: 360, step: 5 }));
      el.append(h("div", { class: "note" }, "Length is center to center. Each position is the middle of a slot."));
    }
  }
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

export function enterPickRefs(id: string, isNew = false, slot?: "along" | "flip"): void {
  state.mode = { kind: "pickRefs", id, isNew, ...(slot ? { slot } : {}) };
  state.selFeature = id;
  renderAll();
  void rebuild();
}

export function exitPickRefs(): void {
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
    toast(`${f.name} was not kept: the feature needs two or more edges`, 3200);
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

export function deleteFeature(id: string): void {
  const doomed = new Set([id]);
  // Features built from a deleted feature go with it.
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of features()) {
      if (doomed.has(f.id)) continue;
      const dep = ((f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut") && doomed.has(f.sketch)) || (f.type === "helix" && doomed.has(f.sketch)) || (f.type === "sweep" && (doomed.has(f.sketch) || doomed.has(f.path))) || (f.type === "loft" && f.sketches.some((id) => doomed.has(id)));
      const dep2 = ((f.type === "pattern" ? patternSources(f).some((id) => doomed.has(id)) : f.type === "mirror" && !!f.source && doomed.has(f.source))) || usesDatum(f, doomed);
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
