// Drawn over the view: the ghosts of a profile, the extrude handle, the points of a variable fillet, and the
// orientation gizmo with the view buttons.
import { helixGeom, helixPolyline } from "./helix.ts";
import { solvedProfiles } from "./sketchdims.ts";
import type { FilletMark, Profile, SketchFeature, V2, V3 } from "./model.ts";
import { add, dot, nextName, profileArea, profileDepths, profileLoops, profileOutline, scale, toWorld, builtShapes, unplacePoint } from "./model.ts";
import { fmtLen, h } from "./util.ts";
import { toggleAssist } from "./assistbox.ts";
import { planesWanted } from "./refgeom.ts";
import { holeCursor, holeMarks } from "./holetools.ts";
import { renderInspector } from "./inspector.ts";
import { $, asm, dropExpr, edit, endLiveEdit, featureById, features, renderAll, shownMove, state, syncInspector, toggleAnalyze, toggleHelp, toggleMeasure, toggleQuickRender, toggleSection, toggleShadow, lightMenu, viewer } from "./app.ts";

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
export let markSel: { fid: string; at: V3; along?: boolean } | null = null;
/** No point of a variable fillet is picked. */
export function clearMarkSel(): void {
  markSel = null;
}
const markOf = (mk: FilletMark): V3 => unplacePoint(mk.at, shownMove());

// The last markup written to each overlay layer (with the child count then), so an unchanged layer is not parsed again.
const lastMarkup = new Map<Element, [string, number]>();
let layers: { stat: HTMLElement; hand: HTMLElement } | null = null;
function setMarkup(el: HTMLElement, html: string): void {
  const last = lastMarkup.get(el);
  if (last && last[0] === html && last[1] === el.childNodes.length) return;
  el.innerHTML = html;
  lastMarkup.set(el, [html, el.childNodes.length]);
}

export function renderOverlay(): void {
  if (asm.active) {
    lastMarkup.clear();
    return asm.drawOverlay();
  }
  layers ??= { stat: document.getElementById("ov-static")!, hand: document.getElementById("ov-handle")! };
  const { stat, hand } = layers;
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
    setMarkup(hand, "");
    return;
  }
  if (state.mode.kind === "holePlace" && state.result) {
    const hf = featureById(state.mode.id);
    setMarkup(stat, hf?.type === "hole" ? holeMarks(hf, holeCursor) : "");
    setMarkup(hand, "");
    return;
  }
  if (state.mode.kind !== "idle" || !state.result) {
    setMarkup(stat, "");
    setMarkup(hand, "");
    return;
  }
  const f = featureById(state.selFeature);
  const res = state.result;
  let out = "";
  const sk = f?.type === "sketch" ? f : f && (f.type === "extrude" || f.type === "revolve" || f.type === "rib" || f.type === "sweep" || f.type === "sheet" || f.type === "sketchbend" || f.type === "jog" || f.type === "sheetcut" || f.type === "helix") ? (featureById(f.sketch) as SketchFeature | undefined) : f?.type === "loft" ? (featureById(f.sketches[0]) as SketchFeature | undefined) : undefined;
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
  setMarkup(stat, out);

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
  setMarkup(hand, hs);
}

export function setupHandle(): void {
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


export function renderGizmo(): void {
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

export function setupGizmo(): void {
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
    // Measure, Analyze, Section and Render look at the model and change nothing.
    h("button", { id: "measurebtn", title: "Measure distances, sizes and angles (M)", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleMeasure(); } }, "Measure"),
    h("button", { id: "analyzebtn", title: "Analyze the part or the assembly by finite elements: hold faces, load faces or set gravity, then see the bending and the stress (N; desktop app)", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleAnalyze(); } }, "Analyze"),
    h("button", { id: "sectionbtn", title: "Cut the view with a plane to see inside; the model is unchanged (X)", onclick: () => toggleSection() }, "Section"),
    h("button", { id: "renderbtn", title: "Quick render: the finished model with no edge lines, each part in the look of the chosen material, over a soft shadow (Shift+R)", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleQuickRender(); } }, "Render"),
    // Shown with the Render view only: the shadow on the ground, on or off. A picture of the view follows the choice.
    h("button", { id: "shadowbtn", class: viewer.groundShadowOn ? "on" : "", hidden: !viewer.quickRender, title: "The shadow on the ground in the Render view, on or off. A picture of the view follows the choice", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); toggleShadow(); } }, "Shadow"),
    // Shown with the Render view only: the lighting, and its turn about the vertical.
    h("button", { id: "lightbtn", hidden: !viewer.quickRender, title: "The lighting of the Render view: Studio, Soft, Dramatic or Daylight, and a turn of the light about the part", onclick: (ev: Event) => { (ev.currentTarget as HTMLElement).blur(); lightMenu(); } }, "Lighting"),
  );
  // Claude stands apart, at the bottom right of the view, where the box of Claude opens.
  $("assistwrap").replaceChildren(h("button", { id: "assistbtn", title: "Ask Claude to make or change the part from a description", onclick: () => toggleAssist() }, "Claude"));
  // The sheet of keys opens from the top right corner of the window.
  if (!document.getElementById("helpbtn")) $("app").append(h("button", { id: "helpbtn", title: "Keyboard shortcuts (?)", onclick: () => toggleHelp() }, "?"));
}
