// Quick Tutorial: a card that goes through the main tools of Mill one step at a time. The card rings the control to
// use next and says what to do. Show Me does the step in the app; a step done by hand moves the card on by itself.
import { h } from "./util.ts";

/** One step of the tutorial. */
export interface TourStep {
  title: string;
  /** Where the step is done: in the part of the tutorial, in the assembly of the tutorial, or in either. */
  tab: "part" | "assembly" | "any";
  /** Called when the card first comes to the step. */
  enter?(): void;
  /** What to do next, for the state the app is in now. */
  text(): string;
  /** The control to use next, ringed on screen; null when the next click is in the view or in a menu. */
  target(): Element | null;
  /** True once the step is done. The card keeps a step done from then on. */
  done(): boolean;
  /**
   * Do the step in the app. `pause` waits between the moves, so that the eye can follow. Next does a step passed over
   * with `quick` set: the waits are skipped, and a dialog opened by the step is closed again.
   */
  show(pause: (ms: number) => Promise<void>, quick: boolean): Promise<void>;
}

/** What the tutorial needs from the application. */
export interface TourHost {
  steps: TourStep[];
  /** The name of the tab where the step is done, when another tab is in view; null when the step can go on here. */
  away(step: TourStep): string | null;
  goTo(step: TourStep): Promise<void>;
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

/** The panels of the app: the card keeps clear of the panel that holds the control it rings. */
const PANELS = "#inspector, #left, #topbar, #viewbtns, #params, #assist, #sectionpanel, #menu, .ddlg";

/** How long the card stays on a step done by hand before it moves on, in milliseconds. */
const DWELL = 1400;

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
  /** The place the card was dragged to, kept until the next step. */
  let dragged: { x: number; y: number } | null = null;
  let drawn = "";
  const entered = new Set<number>();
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

  // The card can be dragged by the top, out of the way of what it covers.
  head.addEventListener("pointerdown", (ev) => {
    const r = card.getBoundingClientRect();
    const dx = ev.clientX - r.left;
    const dy = ev.clientY - r.top;
    head.setPointerCapture(ev.pointerId);
    card.classList.add("dragging");
    const move = (e: PointerEvent) => {
      dragged = { x: e.clientX - dx, y: e.clientY - dy };
      place(null, true);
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
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, closed ? 0 : ms));

  function go(i: number): void {
    if (busy) return;
    index = Math.max(0, Math.min(n, i));
    advanceAt = 0;
    dragged = null;
    drawn = "";
    tick();
  }

  /** Do the step in the app: with pauses for Show Me, without for Next. True if the step ran without an error. */
  async function run(quick: boolean): Promise<boolean> {
    const s = step();
    if (!s) return false;
    const i = index;
    busy = true;
    drawn = "";
    tick();
    try {
      if (host.away(s) !== null) await host.goTo(s);
      await s.show(quick ? () => Promise.resolve() : wait, quick);
      if (s.done()) done.add(i);
      return true;
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
      return false;
    } finally {
      shown.add(i);
      busy = false;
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
        if (!entered.has(index)) {
          entered.add(index);
          s.enter?.();
        }
        if (!done.has(index) && s.done()) {
          done.add(index);
          if (!busy && !shown.has(index)) advanceAt = Date.now() + DWELL;
        }
        text = s.text();
        target = busy ? null : s.target();
      }
    }
    if (advanceAt && Date.now() >= advanceAt && !busy) return go(index + 1);
    const isDone = !!s && done.has(index);
    const look = JSON.stringify([index, text, away, isDone, busy]);
    if (look !== drawn) {
      drawn = look;
      count.textContent = s ? `Step ${index + 1} of ${n}` : "Quick Tutorial";
      title.replaceChildren(s ? s.title : host.closing.title, ...(isDone ? [h("span", { class: "tour-done" }, "✓ Done")] : []));
      body.textContent = text;
      back.disabled = busy || index === 0;
      action.hidden = !s;
      action.textContent = away !== null ? "Go There" : "Show Me";
      action.disabled = busy || (away === null && isDone);
      next.textContent = s ? "Next" : "Close";
      next.disabled = busy;
      next.classList.toggle("primary", !s || isDone);
      action.classList.toggle("primary", !!s && !isDone);
    }
    place(target);
  }

  /** Put the ring round the target and the card beside the target, inside the window. */
  function place(target: Element | null, keepRing = false): void {
    const W = card.offsetWidth;
    const H = card.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const m = 10;
    const fits = (x: number, y: number) => x >= m && y >= m && x + W <= vw - m && y + H <= vh - m;
    const clampX = (x: number) => Math.max(m, Math.min(vw - m - W, x));
    const clampY = (y: number) => Math.max(m, Math.min(vh - m - H, y));
    const r = target?.getBoundingClientRect();
    const seen = !!r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
    if (!keepRing) {
      ring.style.display = seen ? "block" : "none";
      if (seen && r) Object.assign(ring.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    }
    let at: { x: number; y: number } | undefined;
    if (dragged) at = { x: clampX(dragged.x), y: clampY(dragged.y) };
    else if (seen && r && target) {
      const gap = 16;
      // Beside the panel that holds the target, so that the card covers no field of that panel; failing that, beside
      // the target alone (a dialog that fills the window leaves no room beside the panel).
      const zone = target.closest(PANELS)?.getBoundingClientRect();
      const around = (z: DOMRect) => [
        { x: clampX(r.left + r.width / 2 - W / 2), y: z.bottom + gap },
        { x: clampX(r.left + r.width / 2 - W / 2), y: z.top - gap - H },
        { x: z.left - gap - W, y: clampY(r.top + r.height / 2 - H / 2) },
        { x: z.right + gap, y: clampY(r.top + r.height / 2 - H / 2) },
      ];
      const clear = (z: DOMRect) => (p: { x: number; y: number }) => p.x + W <= z.left || p.x >= z.right || p.y + H <= z.top || p.y >= z.bottom;
      at = (zone ? around(zone).filter(clear(zone)) : []).find((p) => fits(p.x, p.y)) ?? around(r).find((p) => fits(p.x, p.y));
    }
    at ??= home();
    card.style.left = `${Math.round(at.x)}px`;
    card.style.top = `${Math.round(at.y)}px`;
  }

  /** With nothing to ring: the top of the view, in the middle. */
  function home(): { x: number; y: number } {
    const view = document.getElementById("viewport")?.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const x = view ? view.left + view.width / 2 - card.offsetWidth / 2 : vw / 2 - card.offsetWidth / 2;
    const y = (view?.top ?? 0) + 70;
    return { x: Math.max(10, x), y };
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
