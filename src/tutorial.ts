// Quick Tutorial: a card that goes through the main tools of Mill one step at a time. The card rings the control to
// use next and says what to do. Show Me does the step in the app, as often as wanted; a step done by hand moves the
// card on by itself.
import { h } from "./util.ts";

/** What a step's show is given to work with. */
export interface ShowKit {
  /** Wait between the moves, so that the eye can follow. No wait when Next does the step at once. */
  pause(ms: number): Promise<void>;
  /** Ring a control before the show uses it; null takes the ring away. */
  point(el: Element | null): void;
  /** Put a line on the card while the show runs, to name what the show does. */
  say(text: string): void;
  /** True when Next does a step passed over: the waits are skipped, and a dialog opened by the step is closed again. */
  quick: boolean;
}

/** One step of the tutorial. */
export interface TourStep {
  title: string;
  /** Where the step is done: in the part of the tutorial, in the assembly of the tutorial, or in either. */
  tab: "part" | "assembly" | "any";
  /** Called when the card comes to the step, and again when Show Me starts the step over. */
  enter?(): void;
  /** What to do next, for the state the app is in now. */
  text(): string;
  /** The control to use next, ringed on screen; null when the next click is in the view or in a menu. */
  target(): Element | null;
  /** True once the step is done. The card keeps a step done from then on. */
  done(): boolean;
  /** Do the step in the app, from the state the card found at the step. */
  show(kit: ShowKit): Promise<void>;
}

/** What the tutorial needs from the application. */
export interface TourHost {
  steps: TourStep[];
  /** The name of the tab where the step is done, when another tab is in view; null when the step can go on here. */
  away(step: TourStep): string | null;
  goTo(step: TourStep): Promise<void>;
  /** The waits of the shows are multiplied by this; 1 when not given. */
  pace?(): number;
  /** The state of the tutorial as the card comes to a step, kept for Show Me to start the step over from there. */
  save(step: TourStep): unknown;
  /** Put the tutorial back as it was saved for the step (as one undo step, where anything changed). */
  rewind(step: TourStep, saved: unknown): Promise<void>;
  toast(msg: string): void;
  /** The last card, after the steps. */
  closing: { title: string; text: string };
  onClose(): void;
}

export interface Tour {
  close(): void;
  /** The card in view, from 0; the number of steps means the last card. */
  readonly index: number;
}

/** Open panels the card keeps clear of (the last is the sheet of the drawing dialog). */
const KEEP_CLEAR = "#banner.show, #inspector.show, #params:not([hidden]), #measurepanel, #sectionpanel, #assist:not([hidden]), #viewbtns, #assistwrap, #menu:not([hidden]), .ddlg-body > :first-child";

/** How long the card stays on a step done by hand before it moves on, in milliseconds. */
const DWELL = 2200;

/** Open the tutorial at the first step. */
export function openTour(host: TourHost): Tour {
  document.getElementById("tour")?.remove();
  document.getElementById("tourring")?.remove();
  const n = host.steps.length;
  let index = 0;
  let closed = false;
  let busy = false;
  /** A step done by hand moves the card on at this time (0: not set). */
  let advanceAt = 0;
  /** Where the card stands: one of the places of `places`, or where the card was dragged to. */
  let at: string | { x: number; y: number } = "low";
  /** While a show runs: the control the show is about to use, and the line the show puts on the card. */
  let pointAt: Element | null = null;
  let said = "";
  let drawn = "";
  const entered = new Set<number>();
  const saved = new Map<number, unknown>();
  const done = new Set<number>();
  const shown = new Set<number>();

  const ring = h("div", { id: "tourring" });
  const count = h("div", { class: "tour-count" });
  const title = h("h4", {});
  const body = h("div", { class: "tour-text" });
  const btn = (label: string, key: string, run: () => void) => {
    const b = h("button", { type: "button", class: "btn", "data-key": key }, label) as HTMLButtonElement;
    b.addEventListener("click", (ev) => {
      // A button keeps no focus: Space and Enter belong to the app, not to the last button clicked.
      (ev.currentTarget as HTMLElement).blur();
      run();
    });
    return b;
  };
  const back = btn("Back", "tour-back", () => go(index - 1));
  const action = btn("Show Me", "tour-show", () => void act());
  const next = btn("Next", "tour-next", () => void forward());
  const head = h("div", { class: "tour-head" }, count, title);
  const card = h(
    "div",
    { id: "tour", class: "glass", role: "dialog", "aria-label": "Quick Tutorial" },
    h("button", { type: "button", class: "insp-close", "data-key": "tour-close", title: "End the tutorial", "aria-label": "End the tutorial", onclick: () => close() }, "✕"),
    head,
    body,
    h("footer", {}, back, h("span", { class: "grow" }), action, next),
  );
  document.body.append(ring, card);

  // The card can be dragged by the top, out of the way of what it covers, and stays where it is put.
  head.addEventListener("pointerdown", (ev) => {
    const r = card.getBoundingClientRect();
    const dx = ev.clientX - r.left;
    const dy = ev.clientY - r.top;
    head.setPointerCapture(ev.pointerId);
    card.classList.add("dragging");
    const move = (e: PointerEvent) => {
      at = { x: e.clientX - dx, y: e.clientY - dy };
      moveCard(null);
    };
    const up = () => {
      card.classList.remove("dragging");
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
  });

  const step = (): TourStep | undefined => host.steps[index];
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, closed ? 0 : ms * (host.pace?.() ?? 1)));

  function enterStep(i: number, s: TourStep): void {
    entered.add(i);
    saved.set(i, host.save(s));
    s.enter?.();
  }

  function go(i: number): void {
    if (busy) return;
    index = Math.max(0, Math.min(n, i));
    advanceAt = 0;
    drawn = "";
    tick();
  }

  /**
   * Do the step in the app: with pauses for Show Me, without for Next. The step starts over from the state the card
   * found at the step, so that a show can be seen again; the steps after it start over as well. True if the step ran
   * without an error.
   */
  async function run(quick: boolean): Promise<boolean> {
    const s = step();
    if (!s) return false;
    const i = index;
    busy = true;
    advanceAt = 0;
    pointAt = null;
    said = "";
    drawn = "";
    tick();
    try {
      if (host.away(s) !== null) await host.goTo(s);
      if (!entered.has(i)) enterStep(i, s);
      await host.rewind(s, saved.get(i));
      for (let j = i; j < n; j++) {
        done.delete(j);
        shown.delete(j);
        if (j > i) {
          entered.delete(j);
          saved.delete(j);
        }
      }
      s.enter?.();
      const kit: ShowKit = {
        pause: quick ? () => Promise.resolve() : wait,
        point: (el) => {
          pointAt = el;
          tick();
        },
        say: (text) => {
          said = text;
          tick();
        },
        quick,
      };
      await s.show(kit);
      if (s.done()) done.add(i);
      return true;
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
      return false;
    } finally {
      shown.add(i);
      busy = false;
      pointAt = null;
      said = "";
      drawn = "";
      tick();
    }
  }

  async function act(): Promise<void> {
    const s = step();
    if (!s || busy) return;
    if (host.away(s) !== null) {
      await host.goTo(s);
      drawn = "";
      tick();
      return;
    }
    await run(false);
  }

  async function forward(): Promise<void> {
    if (busy) return;
    if (index >= n) return close();
    // A step passed over is done at once, so that the steps after it find what they need.
    if (!done.has(index) && !(await run(true))) return;
    go(index + 1);
  }

  function tick(): void {
    if (closed) return;
    const s = step();
    let away: string | null = null;
    let text: string;
    let target: Element | null = null;
    if (!s) text = host.closing.text;
    else {
      away = host.away(s);
      if (closed) return; // the tab of the tutorial was closed
      if (away !== null) text = `The tutorial continues in the tab ${away}.`;
      else {
        if (!entered.has(index)) enterStep(index, s);
        if (!busy && !done.has(index) && s.done()) {
          done.add(index);
          if (!shown.has(index)) advanceAt = Date.now() + DWELL;
        }
        text = busy && said ? said : s.text();
        target = busy ? pointAt : s.target();
      }
    }
    if (advanceAt && Date.now() >= advanceAt && !busy) return go(index + 1);
    const isDone = !!s && done.has(index) && !busy;
    const look = JSON.stringify([index, text, away, isDone, busy]);
    if (look !== drawn) {
      drawn = look;
      count.textContent = s ? `Step ${index + 1} of ${n}` : "Quick Tutorial";
      title.replaceChildren(s ? s.title : host.closing.title, ...(isDone ? [h("span", { class: "tour-done" }, "✓ Done")] : []));
      body.textContent = text;
      back.disabled = busy || index === 0;
      action.hidden = !s;
      action.textContent = away !== null ? "Go There" : "Show Me";
      action.disabled = busy;
      next.textContent = s ? "Next" : "Close";
      next.disabled = busy;
      next.classList.toggle("primary", !s || isDone);
      action.classList.toggle("primary", !!s && !isDone);
    }
    ringRound(target);
    moveCard(target);
  }

  /** The visible box of a control, or null when the control is not on screen. */
  function boxOf(el: Element | null): DOMRect | null {
    const r = el?.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    return r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw ? r : null;
  }

  function ringRound(target: Element | null): void {
    const r = boxOf(target);
    ring.style.display = r ? "block" : "none";
    if (r) Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
  }

  /**
   * The places the card can stand, in order of preference: low in the middle of the view, high in the middle, at the
   * left and right of the view, at the right of the window (beside the sheet of the drawing dialog), and in the corner
   * of the window.
   */
  function places(W: number, H: number): { id: string; x: number; y: number }[] {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const v = document.getElementById("viewport")?.getBoundingClientRect() ?? new DOMRect(0, 0, vw, vh);
    const mid = v.left + v.width / 2 - W / 2;
    return [
      // Above the buttons at the foot of the view, the Section panel and the short messages of the app.
      { id: "low", x: mid, y: v.bottom - 124 - H },
      { id: "high", x: mid, y: v.top + 12 },
      { id: "left", x: v.left + 12, y: v.top + v.height / 2 - H / 2 },
      { id: "right", x: v.right - 12 - W, y: v.top + v.height / 2 - H / 2 },
      { id: "side", x: vw - 12 - W, y: vh / 2 - H / 2 },
      { id: "corner", x: vw - 12 - W, y: vh - 12 - H },
    ].map((p) => ({ ...p, ...inside(p, W, H) }));
  }

  function inside(p: { x: number; y: number }, W: number, H: number): { x: number; y: number } {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    return { x: Math.max(10, Math.min(vw - 10 - W, p.x)), y: Math.max(10, Math.min(vh - 10 - H, p.y)) };
  }

  /**
   * The card stays where it stands. The card moves only when it covers the ringed control or, between shows, an open
   * panel (a place the card was dragged to keeps clear of the ringed control alone), and then to the first place that
   * covers less.
   */
  function moveCard(target: Element | null): void {
    const W = card.offsetWidth;
    const H = card.offsetHeight;
    const list = places(W, H);
    const here = typeof at === "string" ? (list.find((p) => p.id === at) ?? list[0]) : inside(at, W, H);
    const t = boxOf(target);
    // Under an open dialog the panels of the app are hidden: then only the panels of the dialog count.
    const scope = document.querySelector(".ddlg-dim") ?? document;
    const panels = [...scope.querySelectorAll(KEEP_CLEAR)].map((el) => boxOf(el)).filter((r): r is DOMRect => !!r);
    const cover = (p: { x: number; y: number }, r: DOMRect, margin = 0) =>
      Math.max(0, Math.min(p.x + W, r.right + margin) - Math.max(p.x, r.left - margin)) * Math.max(0, Math.min(p.y + H, r.bottom + margin) - Math.max(p.y, r.top - margin));
    const onTarget = (p: { x: number; y: number }) => (t && cover(p, t, 8) > 0 ? 1e9 : 0);
    const cost = (p: { x: number; y: number }) => onTarget(p) + panels.reduce((sum, r) => sum + cover(p, r), 0);
    const stays = busy || typeof at !== "string" ? onTarget(here) === 0 : cost(here) === 0;
    let to = here;
    if (!stays) {
      const best = list.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      if (cost(best) < cost(here)) {
        to = best;
        at = best.id;
      }
    }
    card.style.left = `${Math.round(to.x)}px`;
    card.style.top = `${Math.round(to.y)}px`;
  }

  const timer = setInterval(tick, 250);
  const onResize = () => tick();
  window.addEventListener("resize", onResize);

  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    window.removeEventListener("resize", onResize);
    card.remove();
    ring.remove();
    host.onClose();
  }

  tick();
  return {
    close,
    get index() {
      return index;
    },
  };
}
