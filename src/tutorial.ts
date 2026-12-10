// Tutorials: a card that goes through the tools of Mill one step at a time. The card rings the control to use next
// and says what to do. Show Me does the step in the app, as often as wanted. A step done by hand moves the card to the
// next step. The Quick Tutorial takes one tool to a step. Make a Part builds one part in chapters, with a line on the
// purpose of each step.
import { h } from "./util.ts";

/** What a step's show is given to work with. */
export interface ShowKit {
  /** Wait between the moves, so that the eye can follow. No wait when Next does the step at once. */
  pause(ms: number): Promise<void>;
  /** Ring a control before the show clicks the control; null removes the ring. */
  point(el: Element | null): void;
  /** Put a line on the card while the show runs, to name what the show does. */
  say(text: string): void;
  /** True when Next does a step passed over: the waits are skipped, and a dialog opened by the step is closed again. */
  quick: boolean;
}

/** One step of the tutorial. */
export interface TourStep {
  title: string;
  /** The chapter the step belongs to, in a tutorial made of chapters. The steps of one chapter stand together. */
  chapter?: string;
  /** Where the step is done: in the part of the tutorial, in the assembly of the tutorial, or in either. */
  tab: "part" | "assembly" | "any";
  /** Called when the card comes to the step, and again when Show Me starts the step over. */
  enter?(): void;
  /** Called four times a second while the card stands at the step and no show runs (to frame a profile, say). */
  watch?(): void;
  /** The purpose of the step: one or two sentences above the instructions, the same in each state of the step. */
  about?: string;
  /** A picture for the card, such as the finished part. */
  picture?(): Element;
  /** What to do next, for the state the app is in now. */
  text(): string;
  /** The control to use next, ringed on screen; null when the next click is in the view or in a menu. */
  target(): Element | null;
  /** True once the step is done. The card keeps a step done from then on. */
  done(): boolean;
  /**
   * Do the step in the app, from the state the card found at the step. A step with no show only says something:
   * the card then has no Show Me, and Next goes on.
   */
  show?(kit: ShowKit): Promise<void>;
}

/** What the tutorial needs from the application. */
export interface TourHost {
  /** The name of the tutorial, on the card. */
  name: string;
  steps: TourStep[];
  /** The name of the tab where the step is done, when another tab is in view; null when the step can go on here. */
  away(step: TourStep): string | null;
  goTo(step: TourStep): Promise<void>;
  /** The waits of the shows are multiplied by this; 1 when not given. */
  pace?(): number;
  /** How long the card stays on a step done by hand before the next step, in milliseconds. */
  dwell?: number;
  /**
   * Places on screen that the card keeps clear of where possible, such as the part in the view. The card checks these
   * places on arrival at a step and at the end of a show, so that the card does not chase the part while the view
   * turns.
   */
  avoid?(): DOMRect[];
  /** The state of the tutorial as the card comes to a step, kept for Show Me to start the step over from there. */
  save(step: TourStep): unknown;
  /** Restore the state saved for the step (as one undo step, where anything changed). */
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
  /** Build the part up to the start of the chapter that holds step `i`, and put the card there (tests use this). */
  jump(i: number): Promise<void>;
}

/** Open panels the card keeps clear of (the last is the sheet of the drawing dialog). */
const KEEP_CLEAR = "#banner.show, #inspector.show, #params:not([hidden]), #measurepanel, #sectionpanel, #assist:not([hidden]), #viewbtns, #assistwrap, #menu:not([hidden]), .ddlg-body > :first-child";

/** How long the card stays on a step done by hand before the next step, in milliseconds, unless the host sets a value. */
const DWELL = 2200;

/** Open the tutorial at the first step. */
export function openTour(host: TourHost): Tour {
  document.getElementById("tour")?.remove();
  document.getElementById("tourring")?.remove();
  const n = host.steps.length;
  const dwell = host.dwell ?? DWELL;
  // The chapters, in order, with the first step of each.
  const chapters: { name: string; first: number }[] = [];
  host.steps.forEach((s, i) => {
    if (s.chapter && s.chapter !== chapters[chapters.length - 1]?.name) chapters.push({ name: s.chapter, first: i });
  });
  let index = 0;
  let closed = false;
  let busy = false;
  /** While the part is built up to a chapter: the name of the chapter. */
  let jumping: string | null = null;
  /** A step done by hand moves the card on at this time (0: not set). */
  let advanceAt = 0;
  /** Where the card stands: one of the places of `places`, or where the card was dragged to. */
  let at: string | { x: number; y: number } = "low";
  /** While a show runs: the control the show is about to use, and the line the show puts on the card. */
  let pointAt: Element | null = null;
  let said = "";
  let drawn = "";
  /** True when the card should choose a new place, clear of the places the host asks the card to avoid. */
  let placeAnew = true;
  const entered = new Set<number>();
  const saved = new Map<number, unknown>();
  const done = new Set<number>();
  const shown = new Set<number>();

  const ring = h("div", { id: "tourring" });
  const count = h("div", { class: "tour-count" });
  const title = h("h4", {});
  const pic = h("div", { class: "tour-pic" });
  const about = h("div", { class: "tour-about" });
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
  const menuBtn = btn("Chapters", "tour-chapters", () => toggleMenu());
  const menu = h("div", { class: "tour-menu", hidden: true });
  const head = h("div", { class: "tour-head" }, count, title);
  const card = h(
    "div",
    { id: "tour", class: `glass${chapters.length ? " long" : ""}`, role: "dialog", "aria-label": host.name },
    h("button", { type: "button", class: "insp-close", "data-key": "tour-close", title: "End the tutorial", "aria-label": "End the tutorial", onclick: () => close() }, "✕"),
    head,
    pic,
    about,
    body,
    menu,
    h("footer", {}, back, ...(chapters.length ? [menuBtn] : []), h("span", { class: "grow" }), action, next),
  );
  document.body.append(ring, card);

  // A drag on the top of the card moves the card off the view beneath. The card then stays at the new place.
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
  /** The chapter that holds step i, from 0; -1 for a tutorial without chapters. */
  const chapterOf = (i: number): number => {
    let c = -1;
    chapters.forEach((ch, k) => {
      if (ch.first <= i) c = k;
    });
    return c;
  };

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
    placeAnew = true;
    menu.hidden = true;
    tick();
  }

  function kitFor(quick: boolean): ShowKit {
    return {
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
  }

  /**
   * Do the step in the app, with pauses for Show Me and none for Next. The step starts over from the state saved on
   * arrival at the step, so that a show can be seen again. The later steps start over as well. True if the step ran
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
    menu.hidden = true;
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
      await s.show?.(kitFor(quick));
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
      placeAnew = true;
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
    // A step passed over is done at once, so that the later steps find the state they need. A step without a show
    // has nothing to do.
    const s = step();
    if (s?.show && !done.has(index) && !(await run(true))) return;
    go(index + 1);
  }

  /**
   * Build the part up to the start of the chapter that holds step `to`, as the tutorial makes the part. The part
   * returns to the state at the first step. The steps before the chapter are then done at once. The changes are steps
   * of Undo, as for any other change.
   */
  async function jump(to: number): Promise<void> {
    if (busy || closed) return;
    const c = chapterOf(to);
    const target = c >= 0 ? chapters[c].first : Math.max(0, Math.min(n, to));
    menu.hidden = true;
    busy = true;
    jumping = c >= 0 ? chapters[c].name : null;
    advanceAt = 0;
    drawn = "";
    tick();
    try {
      const s0 = host.steps[0];
      if (host.away(s0) !== null) await host.goTo(s0);
      if (!entered.has(0)) enterStep(0, s0);
      await host.rewind(s0, saved.get(0));
      const first = saved.get(0);
      entered.clear();
      saved.clear();
      done.clear();
      shown.clear();
      entered.add(0);
      saved.set(0, first);
      const kit = kitFor(true);
      for (let j = 0; j < target; j++) {
        index = j;
        const s = host.steps[j];
        if (host.away(s) !== null) await host.goTo(s);
        if (j > 0) enterStep(j, s);
        else s.enter?.();
        await s.show?.(kit);
        if (s.done()) done.add(j);
        shown.add(j);
      }
      index = target;
    } catch (err: any) {
      host.toast(String(err?.message ?? err));
    } finally {
      busy = false;
      jumping = null;
      pointAt = null;
      said = "";
      drawn = "";
      placeAnew = true;
      tick();
    }
  }

  function toggleMenu(): void {
    if (busy) return;
    if (!menu.hidden) {
      menu.hidden = true;
      return;
    }
    const here = chapterOf(index);
    menu.replaceChildren(
      h("div", { class: "tour-menu-note" }, "Mill builds the part up to the start of the chapter chosen. Undo restores the earlier part."),
      ...chapters.map((ch, k) =>
        h(
          "button",
          { type: "button", class: `tour-menu-item${k === here ? " here" : ""}`, "data-key": `tour-chapter-${k}`, onclick: () => void jump(ch.first) },
          h("span", { class: "tour-menu-n" }, String(k + 1)),
          h("span", {}, ch.name),
        ),
      ),
    );
    menu.hidden = false;
  }

  function tick(): void {
    if (closed) return;
    const s = step();
    let away: string | null = null;
    let text: string;
    let target: Element | null = null;
    if (!s) text = host.closing.text;
    else if (jumping !== null) text = `Mill builds the part up to the chapter ${jumping}.`;
    else {
      away = host.away(s);
      if (closed) return; // the tab of the tutorial was closed
      if (away !== null) text = `The tutorial continues in the tab ${away}.`;
      else {
        if (!entered.has(index)) enterStep(index, s);
        if (!busy) s.watch?.();
        if (!busy && !done.has(index) && s.done()) {
          done.add(index);
          if (!shown.has(index)) advanceAt = Date.now() + dwell;
        }
        text = busy && said ? said : s.text();
        target = busy ? pointAt : s.target();
      }
    }
    if (advanceAt && Date.now() >= advanceAt && !busy) return go(index + 1);
    const isDone = !!s && done.has(index) && !busy;
    const look = JSON.stringify([index, text, away, isDone, busy, jumping]);
    if (look !== drawn) {
      drawn = look;
      const c = chapterOf(index);
      if (!s) count.textContent = host.name;
      else if (c >= 0) {
        const ch = chapters[c];
        const end = c + 1 < chapters.length ? chapters[c + 1].first : n;
        count.textContent = `Chapter ${c + 1} of ${chapters.length} · ${ch.name} · Step ${index - ch.first + 1} of ${end - ch.first}`;
      } else count.textContent = `Step ${index + 1} of ${n}`;
      title.replaceChildren(s ? s.title : host.closing.title, ...(isDone ? [h("span", { class: "tour-done" }, "✓ Done")] : []));
      const picture = s && !jumping ? s.picture?.() : undefined;
      pic.replaceChildren(...(picture ? [picture] : []));
      pic.hidden = !picture;
      about.textContent = s && !jumping && away === null ? (s.about ?? "") : "";
      about.hidden = !about.textContent;
      body.textContent = text;
      back.disabled = busy || index === 0;
      menuBtn.disabled = busy;
      action.hidden = !s || (!s.show && away === null);
      action.textContent = away !== null ? "Go There" : "Show Me";
      action.disabled = busy;
      next.textContent = s ? "Next" : "Close";
      next.disabled = busy;
      const showable = !!s?.show;
      next.classList.toggle("primary", !s || isDone || !showable);
      action.classList.toggle("primary", !!s && !isDone && showable);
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
   * The places the card can stand, in order of preference: low in the middle of the view, low at the right and at the
   * left of the view, high in the middle, at the left and right of the view, at the right of the window (beside the
   * sheet of the drawing dialog), and in the corner of the window.
   */
  function places(W: number, H: number): { id: string; x: number; y: number }[] {
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const v = document.getElementById("viewport")?.getBoundingClientRect() ?? new DOMRect(0, 0, vw, vh);
    const mid = v.left + v.width / 2 - W / 2;
    return [
      // Above the buttons at the foot of the view, the Section panel and the short messages of the app.
      { id: "low", x: mid, y: v.bottom - 124 - H },
      { id: "lowright", x: v.right - 12 - W, y: v.bottom - 124 - H },
      { id: "lowleft", x: v.left + 12, y: v.bottom - 124 - H },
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
   * panel, and then to the first place that covers less. A place chosen by a drag keeps clear solely of the ringed
   * control. On arrival at a step, the places the host asks the card to avoid count as well, at a third of the weight
   * of a panel.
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
    const soft = placeAnew && !busy && typeof at === "string" ? (host.avoid?.() ?? []) : [];
    if (!busy) placeAnew = false;
    const cost = (p: { x: number; y: number }) => onTarget(p) + panels.reduce((sum, r) => sum + cover(p, r), 0) + soft.reduce((sum, r) => sum + cover(p, r) / 3, 0);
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
    jump,
  };
}
