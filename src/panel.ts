// The parts the floating panels share: the header (icon, title, the "i" button and ✕) and the segmented control.
// One builder each keeps the panels alike; the look is in style.css (#inspector h3, .insp-close, .seg).
import { explainButton } from "./explain.ts";
import { h, ICONS } from "./util.ts";

export interface PanelHeadOptions {
  /** A key of ICONS, or none for a header with the title only. */
  icon?: string;
  title: string;
  /** Called by ✕. A panel without it has no ✕. */
  close?: () => void;
  /** The tooltip of ✕; "Close (Esc)" unless the panel says otherwise. */
  closeTitle?: string;
  /** The name under which the "i" button keeps its choice, for a panel that has paragraphs of explanation. */
  explain?: string;
}

/** Appends the header of a panel to el: the title row, then ✕ and the "i" button, which style.css places at the top right. */
export function panelHead(el: HTMLElement, o: PanelHeadOptions): void {
  el.append(h("h3", o.icon ? { html: ICONS[o.icon] ?? "" } : {}, h("span", {}, o.title)));
  if (o.close) {
    const close = o.close;
    el.append(h("button", { class: "insp-close", type: "button", title: o.closeTitle ?? "Close (Esc)", "aria-label": "Close", onclick: () => close() }, "✕"));
  }
  if (o.explain) el.append(explainButton(o.explain, el));
}

/** One choice of a segmented control: its value, its label and an optional tooltip. */
export type SegChoice<T extends string> = readonly [value: T, label: string, title?: string];

export interface SegOptions<T extends string> {
  id?: string;
  /** Classes beside "seg", such as "mmode" or "rows". */
  class?: string;
  /** The data-key of the control. */
  key?: string;
  /** The data attribute that carries each button's value, "v" (data-v) unless given. */
  attr?: string;
  /** A data-key for each button. */
  keyOf?: (v: T) => string;
  /** Call pick for a click on the chosen button too, as the mate types do to start the picks over. */
  again?: boolean;
}

/**
 * A segmented control: one button per choice, the chosen one marked "on" and aria-pressed. A click on another choice
 * calls pick; the caller then draws the panel again, so the control holds no state of its own.
 */
export function segControl<T extends string>(choices: readonly SegChoice<T>[], value: T, pick: (v: T) => void, o: SegOptions<T> = {}): HTMLDivElement {
  const box = h("div", { class: o.class ? `seg ${o.class}` : "seg", role: "group" }) as HTMLDivElement;
  if (o.id) box.id = o.id;
  if (o.key) box.dataset.key = o.key;
  const attr = `data-${o.attr ?? "v"}`;
  for (const [v, label, title] of choices) {
    const on = v === value;
    const b = h("button", { type: "button", class: on ? "on" : "", "aria-pressed": String(on), [attr]: v, onclick: () => { if (v !== value || o.again) pick(v); } }, label);
    if (title) b.title = title;
    if (o.keyOf) b.dataset.key = o.keyOf(v);
    box.append(b);
  }
  return box;
}
