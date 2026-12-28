// The Claude box: requests to Claude from the side panel, applied in one undo step, and the conversation of each tab.
import { ALL_MATERIALS } from "./materials.ts";
import { assemblySystemPrompt, parseAsmReply } from "./asmassist.ts";
import { h } from "./util.ts";
import { earlierText, fileData, firstSentence, partBrief, runAssist } from "./assist.ts";
import type { Turn } from "./assist.ts";
import { $, activeTab, asm, edit, features, kernel, native, rebuild, renderAll, setUnits, state, viewer } from "./app.ts";

/** Sends one request to Claude. The desktop app supplies this through Claude Code; tests set their own. */
let assistAsk: ((system: string, prompt: string) => Promise<string>) | null = null;
let assistBusy = false;
// While a request runs: shows a short line about each tool Claude uses (desktop app).
let assistStep: ((text: string) => void) | null = null;

/** At start: requests go to Claude through Claude Code in the desktop app, which reports each tool Claude uses. */
export function startAssist(): void {
  const bridge = native;
  if (bridge?.claude) {
    assistAsk = async (system, prompt) => {
      const r = await bridge.claude!({ system, prompt });
      if (r.error || r.text === undefined) throw new Error(r.error ?? "Claude gave no answer.");
      return r.text;
    };
  }
  native?.onClaudeStep?.((text) => assistStep?.(text));
}

/** A test sends requests to a Claude of its own. */
export function setAssistAsk(fn: typeof assistAsk): void {
  assistAsk = fn;
}

/** The Claude box at work: the input waits, and Send becomes Stop where a request can be stopped. */
function assistWorking(on: boolean): void {
  assistBusy = on;
  $("assist").classList.toggle("busy", on);
  ($("assist-input") as HTMLTextAreaElement).disabled = on;
  const send = $("assist-send");
  const stop = on && !!native?.claudeStop;
  send.textContent = stop ? "Stop" : "Send";
  send.classList.toggle("stop", stop);
  send.title = stop ? "Stop Claude: nothing of this request is applied" : "";
}


/**
 * One exchange as the box shows it and as Claude is told of it: the request, a short line of what was done, the full
 * text behind the arrow (the note of Claude and the reports of Mill), and whether the request was done.
 */
interface ShownTurn extends Turn {
  brief: string;
  shown: string;
  ok: boolean;
}
/** The conversation of each tab, and of each part edited inside an assembly, oldest first. Kept while Mill runs. */
const assistTalks = new Map<string, ShownTurn[]>();
/** The conversation of the tab in view (of the part, while a part of an assembly is edited in place). */
function talkOf(): ShownTurn[] {
  const key = asm.editing ? `${activeTab}/${asm.editing}` : activeTab;
  let talk = assistTalks.get(key);
  if (!talk) assistTalks.set(key, (talk = []));
  return talk;
}
/** The box keeps the last 50 exchanges; the last TURNS_SENT go to Claude with a request. */
function remember(talk: ShownTurn[], turn: ShownTurn): void {
  talk.push(turn);
  if (talk.length > 50) talk.splice(0, talk.length - 50);
}

function assistIntro(): string {
  if (!assistAsk) return "The Claude box works in the desktop app, through the Claude Code sign-in on this Mac.";
  return asmAssist()
    ? "Claude adds, copies, moves and turns parts, shows, hides, selects, colors or deletes parts, sets materials and finishes, and answers questions about the assembly, in one step that Undo reverses."
    : "Claude changes the part in one step that Undo reverses. Requests use the Claude Code sign-in on this Mac.";
}

/**
 * The answer to one request: the short line, with an arrow that opens the full text when the full text says more.
 * The answers opened stay open while the conversation is drawn again (by the turn).
 */
const openTurns = new WeakSet<ShownTurn>();
function answerParts(t: ShownTurn): Node[] {
  const more = t.shown.trim() && t.shown.trim() !== t.brief.trim();
  const line = h("div", { class: "assist-brief" }, h("span", { class: "assist-brief-text" }, t.brief));
  if (!more) return [line];
  const body = h("div", { class: "assist-more" }, t.shown);
  const arrow = h("button", { class: "assist-arrow", title: "Show what Claude and Mill said in full", "aria-label": "Show in full", "aria-expanded": "false" }, "▸") as HTMLButtonElement;
  const set = (open: boolean): void => {
    body.hidden = !open;
    arrow.classList.toggle("open", open);
    arrow.setAttribute("aria-expanded", String(open));
    if (open) openTurns.add(t);
    else openTurns.delete(t);
  };
  arrow.onclick = () => set(!!body.hidden);
  set(openTurns.has(t));
  line.prepend(arrow);
  return [line, body];
}

/**
 * Show the conversation in the box: the earlier exchanges, then the last request with the answer in the note under
 * the request. With `pending`, a request just sent: every exchange, then that request, waiting for the answer.
 */
function showTalk(pending: string | null = null): void {
  const past = document.getElementById("assist-past");
  if (!past) return;
  const talk = talkOf();
  past.innerHTML = "";
  for (const t of pending === null ? talk.slice(0, -1) : talk) past.append(h("div", { class: "assist-you" }, t.request), h("div", { class: `assist-said${t.ok ? "" : " bad"}` }, ...answerParts(t)));
  const asked = pending ?? talk.at(-1)?.request;
  if (asked) past.append(h("div", { class: "assist-you" }, asked));
  $("assist-clear").hidden = !talk.length;
  if (pending === null) {
    const last = talk.at(-1);
    const note = $("assist-note");
    if (last) {
      // The answer to the last request ends with "Done", so that the end of the work is plain to see.
      const parts = answerParts(last);
      if (last.ok) parts[0].appendChild(h("span", { class: "assist-done" }, "Done"));
      note.replaceChildren(...parts);
    }
    else note.textContent = assistIntro();
    note.className = `assist-note ${last ? (last.ok ? "ok" : "bad") : ""}`;
  }
  const box = $("assist-talk");
  box.scrollTop = box.scrollHeight;
}

/** The box set for the part or the assembly in view: the example in the input, and the conversation of that tab. */
export function refreshAssist(): void {
  if (!document.getElementById("assist-input") || assistBusy) return;
  ($("assist-input") as HTMLTextAreaElement).placeholder = asmAssist() ? "Describe what to do with the parts. Examples: hide all the hardware; put a 6 mm plate under the posts" : "Describe a new part or a change. Example: start with a 2 inch cube with chamfered edges";
  showTalk();
}

/** The size the box was dragged to, kept between sessions; none for the box sized by its conversation. */
const SIZE_KEY = "mill-assist-size";

/** The least height and width of the box dragged by an edge, px: room for the header, one line and the input. */
const LEAST_HEIGHT = 140;
const LEAST_WIDTH = 320;

/** The box at the size kept, or at its own size where none is kept. */
function applySize(el: HTMLElement): void {
  let size: { height?: number; width?: number } = {};
  try {
    size = JSON.parse(localStorage.getItem(SIZE_KEY) ?? "{}") ?? {};
  } catch {}
  const height = typeof size.height === "number" && size.height > 0 ? size.height : 0;
  const width = typeof size.width === "number" && size.width > 0 ? size.width : 0;
  el.classList.toggle("sized", !!height);
  el.style.height = height ? `${height}px` : "";
  el.style.width = width ? `${width}px` : "";
  el.style.left = width ? "auto" : "";
}

/**
 * An edge that sizes the box as it is dragged: the top edge sets the height, the left edge the width, the corner both
 * (the box keeps its bottom and right edges). A double click goes back to the size of the conversation.
 */
function grip(el: HTMLElement, which: "top" | "left" | "corner"): HTMLElement {
  const g = h("div", { class: `assist-grip ${which}`, title: "Drag to size the box; double-click to restore the default size" });
  g.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    g.setPointerCapture(ev.pointerId);
    const view = el.parentElement!.getBoundingClientRect();
    const start = el.getBoundingClientRect();
    const [x0, y0] = [ev.clientX, ev.clientY];
    el.classList.add("sizing");
    const move = (e: PointerEvent) => {
      if (which !== "left") {
        el.classList.add("sized");
        el.style.height = `${Math.round(Math.min(0.85 * view.height, Math.max(LEAST_HEIGHT, start.height + y0 - e.clientY)))}px`;
      }
      if (which !== "top") {
        el.style.left = "auto";
        el.style.width = `${Math.round(Math.min(view.width - 24, Math.max(LEAST_WIDTH, start.width + x0 - e.clientX)))}px`;
      }
    };
    const up = () => {
      g.removeEventListener("pointermove", move);
      g.removeEventListener("pointerup", up);
      g.removeEventListener("pointercancel", up);
      el.classList.remove("sizing");
      localStorage.setItem(SIZE_KEY, JSON.stringify({ height: parseFloat(el.style.height) || undefined, width: parseFloat(el.style.width) || undefined }));
    };
    g.addEventListener("pointermove", move);
    g.addEventListener("pointerup", up);
    g.addEventListener("pointercancel", up);
  });
  g.addEventListener("dblclick", () => {
    localStorage.removeItem(SIZE_KEY);
    applySize(el);
  });
  return g;
}

export function toggleAssist(show?: boolean): void {
  const el = $("assist");
  const on = show ?? !!el.hidden;
  el.hidden = !on;
  $("assistbtn").classList.toggle("on", on);
  if (!on) return;
  if (!el.firstChild) {
    const input = h("textarea", { id: "assist-input", rows: "2", spellcheck: false, placeholder: "Describe a new part or a change. Example: start with a 2 inch cube with chamfered edges" }) as HTMLTextAreaElement;
    const send = h("button", { id: "assist-send", class: "btn primary", onclick: () => (assistBusy ? void native?.claudeStop?.() : void sendAssist()) }, "Send");
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void sendAssist();
      } else if (ev.key === "Escape") toggleAssist(false);
    });
    const clear = h("button", {
      id: "assist-clear",
      class: "assist-x",
      title: "Start a new conversation: Claude no longer sees the earlier requests",
      onclick: () => {
        talkOf().length = 0;
        showTalk();
        input.focus();
      },
    }, "Clear");
    el.append(
      h("div", { class: "assist-head" }, h("span", {}, "Ask Claude"), h("span", { class: "assist-tools" }, clear, h("button", { class: "assist-x", title: "Close", "aria-label": "Close", onclick: () => toggleAssist(false) }, "✕"))),
      // The conversation above the input, newest at the bottom: the answer to the last request is the note.
      h("div", { id: "assist-talk", class: "assist-talk" }, h("div", { id: "assist-past" }), h("div", { id: "assist-note", class: "assist-note" })),
      h("div", { class: "assist-row" }, input, send),
      grip(el, "top"),
      grip(el, "left"),
      grip(el, "corner"),
    );
    applySize(el);
  }
  // In an assembly the box works on the parts of the assembly; while a part is edited in place, on that part.
  refreshAssist();
  ($("assist-input") as HTMLTextAreaElement).focus();
}

/** True when the Claude box works on the assembly in view (not on a part edited in place). */
function asmAssist(): boolean {
  return asm.active && !asm.editing;
}

/**
 * A request about the assembly: Claude answers with actions (asmassist.ts), which the assembly applies as one undo
 * step. Returns true if the answer was applied.
 */
async function sendAsmAssist(request: string, say: (text: string, cls?: string) => void): Promise<boolean> {
  say("Asking Claude", "busy");
  const system = assemblySystemPrompt(ALL_MATERIALS.map((m) => m.name));
  const talk = talkOf();
  const file = asm.filePath ? `The assembly file: ${asm.filePath}\n` : "";
  const asked = `${earlierText(talk)}${file}${fileData(asm.assistSummary(request))}\n\nRequest: ${request}`;
  // An answer Mill cannot use, or a changed part that does not build, goes back to Claude with the problem.
  const ROUNDS = 3;
  let prompt = asked;
  let reply: ReturnType<typeof parseAsmReply> | null = null;
  let text = "";
  let why = "";
  for (let round = 1; round <= ROUNDS && !reply; round++) {
    if (round > 1) say(`Asking Claude again (try ${round} of ${ROUNDS})`, "busy");
    text = await assistAsk!(system, prompt);
    try {
      reply = parseAsmReply(text);
      const problem = await asm.checkPartChanges(reply, (t) => say(t, "busy"));
      if (problem) throw new Error(problem);
    } catch (err: any) {
      reply = null;
      why = String(err?.message ?? err);
      prompt = `${asked}\n\nYour last answer was:\n${text.slice(0, 20000)}\n\nThat answer does not work: ${why}\nReturn a corrected complete answer.`;
    }
  }
  if (!reply) {
    remember(talk, { request, answer: `You answered: ${text.slice(0, 4000)}\nMill could not use the answer: ${why}`, brief: "Not done", shown: why, ok: false });
    showTalk();
    return false;
  }
  const { brief, detail } = await asm.applyAssist(reply, request);
  remember(talk, { request, answer: `You answered: ${JSON.stringify(reply).slice(0, 4000)}\nMill reported: ${detail || brief}`, brief, shown: detail, ok: true });
  showTalk();
  return true;
}

async function sendAssist(): Promise<void> {
  const input = $("assist-input") as HTMLTextAreaElement;
  const note = $("assist-note");
  const say = (text: string, cls = "") => {
    note.textContent = text;
    note.className = `assist-note ${cls}`;
  };
  const request = input.value.trim();
  if (!request || assistBusy) return;
  if (!assistAsk) return say("The Claude box works in the desktop app, through the Claude Code sign-in on this Mac.", "bad");
  if (!asmAssist() && state.mode.kind !== "idle") return say("Finish the profile or the current tool first.", "bad");
  assistStep = (t) => say(t, "busy");
  // The request moves from the input to the conversation at once; one that fails or is stopped comes back to the
  // input, to be edited and sent again.
  input.value = "";
  let done = false;
  const finish = (): void => {
    assistStep = null;
    assistWorking(false);
    if (!done && !input.value.trim()) input.value = request;
    input.focus();
  };
  if (asmAssist()) {
    assistWorking(true);
    showTalk(request);
    try {
      done = await sendAsmAssist(request, say);
    } catch (err: any) {
      say(String(err?.message ?? err), "bad");
    } finally {
      finish();
    }
    return;
  }
  assistWorking(true);
  showTalk(request);
  const wasEmpty = features().length === 0;
  const talk = talkOf();
  try {
    const before = JSON.stringify(state.doc);
    const r = await runAssist(request, JSON.parse(before), { ask: assistAsk, build: (fs) => kernel.rebuild(fs), status: (t) => say(t, "busy"), earlier: earlierText(talk) });
    const changed = JSON.stringify(state.doc) !== before;
    const shown = changed ? "The part changed while Claude was working, so the answer was not applied. Send the request again." : r.note;
    // The short line: what the answer changed in the part, or for an answer that changes nothing, the first sentence.
    const brief = changed || !r.ok || !r.doc ? "Not done" : partBrief(JSON.parse(before), r.doc) || firstSentence(r.note) || "No change to the part";
    remember(talk, { request, answer: !changed && r.ok ? `You answered: ${r.note}` : `That request was not done: ${shown}`, brief, shown, ok: !changed && r.ok });
    done = !changed && r.ok;
    if (changed) {
      showTalk();
    } else if (r.ok && r.doc) {
      const doc = r.doc;
      edit(() => {
        state.doc.features = doc.features;
        if (doc.params) state.doc.params = doc.params;
        state.doc.material = doc.material;
        state.doc.finish = doc.finish;
        if (doc.name !== state.doc.name) {
          state.doc.name = doc.name;
          $<HTMLInputElement>("docname").value = doc.name;
        }
      });
      state.sel = [];
      state.selFeature = null;
      if (doc.units && doc.units !== state.doc.units) setUnits(doc.units);
      renderAll();
      showTalk();
      if (wasEmpty) setTimeout(() => viewer.fit(), 400);
    } else {
      showTalk();
      void rebuild(); // the kernel holds the last trial; build the real part again
    }
  } catch (err: any) {
    say(String(err?.message ?? err), "bad");
    void rebuild();
  } finally {
    finish();
  }
}
