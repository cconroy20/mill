// The panel of a profile while it is drawn: the shapes, the dimensions and constraints, and the copy tools.
import { ellipseOf, ellipsePath } from "./ellipse.ts";
import type { EllipseShape } from "./ellipse.ts";
import { fmt } from "./sketcher.ts";
import { mirrorProfile, offsetProfile, patternProfiles } from "./sketchops.ts";
import { hasValue, kindOf } from "./sketchdims.ts";
import { dimText, kindLabel, shapeName } from "./dimtext.ts";
import type { Profile, SketchDim, V2 } from "./model.ts";
import { newId, bulgeArc, pathChains } from "./model.ts";
import { fmtLen, fmtNum, getLengthUnit, h, ICONS } from "./util.ts";
import { SHAPE_KEYS } from "./params.ts";
import { calloutField, layerField, syncTwoD, twodActive } from "./twodpanel.ts";
import { renderInspector } from "./inspector.ts";
import { numField } from "./fields.ts";
import { autosave, fieldRefs, keepSketchState, renderBanner, renderStatus, sketcher, sketcherSnapshot, state, syncInspector, toast } from "./app.ts";
import type { ExprSlot } from "./app.ts";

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

export function renderSketchInspector(el: HTMLElement): void {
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
    keepSketchState();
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
    keepSketchState();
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
    } else if (p.type === "path" && ellipseOf(p)) {
      // An ellipse drawn with the Ellipse tool: the numbers rebuild the four exact pieces, and the point ids stay.
      const el = () => ellipseOf(p)!;
      const set = (patch: Partial<EllipseShape>) => {
        const next = ellipsePath({ ...el(), ...patch }, p);
        p.pts = next.pts;
        p.segs = next.segs;
      };
      box.append(
        F("x", "Center X", () => el().x, (v) => set({ x: v })),
        F("y", "Center Y", () => el().y, (v) => set({ y: v })),
        F("ra", "Radius along the axis", () => el().a, (v) => set({ a: v }), { min: 0.0005 }),
        F("rb", "Radius across the axis", () => el().b, (v) => set({ b: v }), { min: 0.0005 }),
        F("rot", "Angle", () => el().rot, (v) => set({ rot: v }), { unit: "°", step: 5 }),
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
export let panelRefresh: (() => void) | null = null;
const DP_SVG = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const DP_ICON: Record<string, string> = {
  chev: DP_SVG('<path d="M9 6l6 6-6 6"/>'),
  dx: DP_SVG('<path d="M4 7v10M20 7v10M4 12h16M8 9l-4 3 4 3M16 9l4 3-4 3"/>'),
  dy: DP_SVG('<path d="M7 4h10M7 20h10M12 4v16M9 8l3-4 3 4M9 16l3 4 3-4"/>'),
  dist: DP_SVG('<g transform="rotate(-38 12 12)"><path d="M3 7v10M21 7v10M3 12h18M7 9.5L3 12l4 2.5M17 9.5L21 12l-4 2.5"/></g>'),
  pline: DP_SVG('<path d="M3 19h18"/><path d="M12 5v14M9 8.5L12 5l3 3.5"/><circle cx="12" cy="5" r="1.3" fill="currentColor"/>'),
  angle: DP_SVG('<path d="M4 19h16M4 19L16 6"/><path d="M13 19a9 9 0 0 0-2.6-6.2"/>'),
};

// The orientation gizmo and the view buttons.
