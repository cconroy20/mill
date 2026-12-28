// The fields of the side panels of the part tools: numbers with expressions, sliders, choices, ends and checks.
import { evalLength, evalNumber, exprNames, fmtLen, fmtNum, getLengthUnit, h } from "./util.ts";
import { renderInspector } from "./inspector.ts";
import { edit, endLiveEdit, fieldRefs, paramVars, partDiag } from "./app.ts";
import type { ExprSlot } from "./app.ts";

export function numField(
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
export function niceCeil(v: number): number {
  const mag = 10 ** Math.floor(Math.log10(Math.max(v, 1e-9)));
  return [1, 2, 5, 10].map((m) => m * mag).find((m) => m >= v - 1e-12) ?? v;
}
/** The range of a slider for a length: from `lo` (0 by default) to a round number that covers the value and the size of the part. */
export function lengthSlider(value: number, share = 1, lo = 0): [number, number] {
  return [lo, niceCeil(Math.max(Math.abs(value) * 2, partDiag() * share, 1))];
}
/** A slider that goes both ways from zero. */
export function signedSlider(value: number, share = 0.5): [number, number] {
  const hi = niceCeil(Math.max(Math.abs(value) * 2, partDiag() * share, 1));
  return [-hi, hi];
}

export function segField<T extends string>(label: string, options: [T, string][], get: () => T, set: (v: T) => void): HTMLElement {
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

/**
 * A row of buttons with an icon each, for choices whose names are too long for a row of words. Each button names
 * its choice in a tip, and the name of the choice made follows the label.
 */
export function segIconField<T extends string>(label: string, options: [T, string, string][], get: () => T, set: (v: T) => void): HTMLElement {
  const seg = h("div", { class: "seg icons" });
  for (const [val, name, icon] of options) {
    const on = get() === val;
    seg.append(h("button", { class: on ? "on" : "", title: name, "aria-label": name, "aria-pressed": String(on), html: icon, onclick: () => { set(val); renderInspector(); } }));
  }
  const chosen = options.find(([v]) => v === get())?.[1] ?? "";
  return h("div", { class: "field" }, h("label", {}, label, h("span", { class: "segname" }, chosen)), seg);
}

/** Where an extrude or a hole ends: at its distance or depth, through all, where a cut first comes out of the part, or on a picked face. */
export function endField(blind: string, f: { throughAll?: boolean; upToNext?: boolean; upToFace?: boolean }, only?: "extrude-add" | "extrude-cut"): HTMLElement {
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
        // An offset from the face goes with an end on a face only.
        if (v !== "face") (f as { offset?: number }).offset = undefined;
        // A second depth goes with a blind end only.
        if (v !== "blind" && !("depth" in f)) (f as { distance2?: number; upToNext2?: boolean }).distance2 = (f as { upToNext2?: boolean }).upToNext2 = undefined;
      }),
  );
  field.title = "Up to next: for a cut, through the first material in the way, stopping where the cut comes out; for an add, from the profile until the extrusion meets the part. Up to face: to the surface of a face you pick, extended past the edges of the face";
  // Three or four choices are too wide for one row of the panel.
  if (options.length > 2) {
    field.classList.add("stack");
    field.querySelector(".seg")?.classList.add("rows");
  }
  return field;
}

export function checkField(label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement {
  const input = h("input", { type: "checkbox", checked: get() });
  input.addEventListener("change", () => {
    set(input.checked);
    renderInspector();
  });
  return h("label", { class: "check" }, input, label);
}
