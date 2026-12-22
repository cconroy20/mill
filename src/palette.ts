// The command palette (Cmd+K): every tool, menu command and setting, found by typing part of its name. The entries
// are the buttons of the toolbars in view, which the palette clicks so that a command behaves as its button does,
// and the commands that have no button (the Tools and Export menus of the desktop app, views, settings). The table
// of keys here also writes the sheet of keys (?), so the palette, the sheet and the keys cannot drift apart.
import { asm, measure, state, toggleHelp, toggleMeasure, viewer } from "./app.ts";
import { toolExtrude } from "./featuretools.ts";
import { runCommand } from "./commands.ts";
import { getLengthUnit, h } from "./util.ts";
import { startTour } from "./tours/index.ts";
import { identifyHolesOnImport } from "./holetools.ts";

export interface PaletteEntry {
  /** The name typed to find the entry. */
  label: string;
  /** The heading the entry is listed under. */
  group: string;
  /** The key that runs the command without the palette, as written on the sheet of keys. */
  keys?: string;
  /** A longer description, shown under the name. */
  tip?: string;
  /** A setting that is on (a check mark) or off. */
  on?: boolean;
  /** Not available now, and the reason. */
  blocked?: string;
  run: () => void;
}

/** The keys of the part and of the assembly, by the label of the command. One table, read by the palette and the sheet of keys. */
const PART_KEYS: Record<string, string> = {
  Profile: "S", Extrude: "E", "Extrude as a cut": "C", Fillet: "F", Hole: "H", "Push/Pull": "P",
};
const ASM_KEYS: Record<string, string> = {
  Move: "G", Turn: "R", Mate: "A", "One more of the selected part": "D", "Check for overlaps": "K", "Show the selected part by itself, or all parts": "I",
};
const COMMON_KEYS: Record<string, string> = {
  Measure: "M", Section: "X", Analyze: "N", Render: "⇧R", Fit: "Space", "Isometric view": "0", "Front view": "1", "Top view": "2", "Right view": "3",
  Undo: "⌘Z", Redo: "⇧⌘Z", Save: "⌘S", "Save as": "⇧⌘S", Open: "⌘O", "Keyboard shortcuts": "?", "Command palette": "⌘K",
};

/** Longer names for the sheet of keys, where the short name of a button says too little without the button beside it. */
const SHEET_NAMES: Record<string, string> = {
  Mate: "Mate two faces", Move: "Move handle", Turn: "Turn handle", Fillet: "Fillet the selected edges", "Push/Pull": "Push/Pull the selected face",
};

const keyOf = (label: string): string | undefined => (asm.active ? ASM_KEYS[label] : PART_KEYS[label]) ?? COMMON_KEYS[label];

/** The name of a toolbar button: its label, or for a button with an icon only, its tip up to the first parenthesis or colon. */
function buttonLabel(b: HTMLElement): string {
  const label = b.querySelector("span")?.textContent?.trim();
  if (label) return label;
  return (b.title || b.dataset.tool || "").replace(/\s*\(.*$/, "").replace(/:.*$/, "").replace(/…$/, "").trim();
}

/** The entries of the palette for what is in view now. */
export function paletteEntries(): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  const seen = new Set<string>();
  const add = (e: PaletteEntry) => {
    const k = `${e.group}|${e.label}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ ...e, keys: e.keys ?? keyOf(e.label) });
  };
  const inAsm = asm.active;
  // The buttons of the tools in view, clicked as they are.
  const group = inAsm ? "Assembly" : state.mode.kind === "sketch" ? "Profile" : "Part";
  for (const b of document.querySelectorAll<HTMLButtonElement>("#tools button.tb, #history button.tb")) {
    const label = buttonLabel(b);
    if (!label) continue;
    add({ label, group, tip: b.title !== label ? b.title : undefined, blocked: b.disabled ? b.title.match(/(Not available now[^.]*|Needs a solid[^.]*)/)?.[1] ?? "Not available now" : undefined, run: () => b.click() });
  }
  // Commands of the keys that have no button of their own.
  if (inAsm) {
    const has = !!asm.selectedInstance();
    add({ label: "One more of the selected part", group, run: () => asm.copySelected(), blocked: has ? undefined : "Select a part first" });
    add({ label: "Show the selected part by itself, or all parts", group, run: () => (asm.selectionShownAlone ? asm.showAll() : asm.isolateSelected()), blocked: has || asm.selectionShownAlone ? undefined : "Select a part first" });
  } else if (state.mode.kind === "idle") add({ label: "Extrude as a cut", group, tip: "Extrude a profile into the part", run: () => toolExtrude("cut") });
  // The tools that look at the model.
  const insp = (label: string, tip: string, run: () => void, on?: boolean) => add({ label, group: "Inspect", tip, run, on });
  insp("Measure", "Distances, sizes and angles between faces, edges and corners", () => toggleMeasure(), measure.active && measure.mode === "measure");
  insp("Ruler", "Lay a ruler between two points, kept until cleared", () => openMeasureMode("ruler"), measure.active && measure.mode === "ruler");
  insp("Grid", "Lay a grid on a flat face, kept until cleared", () => openMeasureMode("grid"), measure.active && measure.mode === "grid");
  if (measure.aids.length) insp("Clear rulers and grids", "Take away every ruler and grid in the view", () => measure.clearAids());
  insp("Section", "Cut the view with a plane to see inside; the model is unchanged", () => document.getElementById("sectionbtn")?.click(), !!document.getElementById("sectionbtn")?.classList.contains("on"));
  insp("Analyze", "Finite elements: hold faces, load faces or set gravity, then see the bending and the stress (desktop app)", () => document.getElementById("analyzebtn")?.click(), !!document.getElementById("analyzebtn")?.classList.contains("on"));
  insp("Render", "The finished model with no edge lines, in the look of the chosen material", () => runCommand("view", "render"), viewer.quickRender);
  if (viewer.quickRender) insp("Shadow", "The shadow on the ground in the Render view", () => runCommand("view", "shadow"), viewer.groundShadowOn);
  // Views.
  const view = (label: string, arg: string) => add({ label, group: "View", run: () => runCommand("view", arg) });
  view("Fit", "fit");
  view("Isometric view", "iso");
  view("Front view", "front");
  view("Back view", "back");
  view("Top view", "top");
  view("Bottom view", "bottom");
  view("Right view", "right");
  view("Left view", "left");
  add({ label: "Parameters", group: "View", tip: "The named numbers that dimensions and features can use", run: () => runCommand("view", "params") });
  if (inAsm) add({ label: "Show or hide hardware", group: "View", keys: "⇧⌘H", run: () => runCommand("view", "hardware") });
  // The Tools menu of the desktop app.
  const tool = (label: string, command: string, tip?: string) => add({ label, group: "Tools", tip, run: () => runCommand(command, undefined) });
  if (inAsm) {
    tool("Check for overlaps", "check", "Pairs of parts that share volume");
    tool("Check clearance", "clearance", "Pairs of parts closer than a limit that do not touch");
    tool("Check hole alignment", "holes", "Holes of mated parts that do not line up");
    tool("Match holes", "match-holes", "Holes in one part where the holes of another part meet the part");
  } else if (state.mode.kind === "idle") {
    tool("Draft", "draft", "Tilt faces away from a pull direction");
    tool("Move/Copy bodies", "move");
    tool("Combine bodies", "combine");
    tool("Delete bodies", "deletebodies");
    tool("Split body", "splitbody");
    tool("Identify holes", "identify-holes", "Find the round holes of an imported part and make them holes of the Hole tool");
  }
  // Files.
  const file = (label: string, command: string, arg?: unknown, tip?: string) => add({ label, group: "File", tip, run: () => runCommand(command, arg) });
  file("New part", "new");
  file("New assembly", "new-assembly");
  add({ label: "Open", group: "File", run: () => document.getElementById("fileinput")?.click() });
  file("Save", "save");
  file("Save as", "save-as");
  if (asm.open) file("Save a copy for sharing", "save-shared");
  file("Reopen last session", "last-session");
  const exports: [string, string][] = inAsm
    ? [["For 3D printing", "print"], ["Picture PNG", "png"], ["Movie", "movie"], ["STEP", "step"], ["IGES", "iges"], ["STL", "stl"], ["3MF", "3mf"], ["OBJ", "obj"], ["GLB", "glb"], ["Drawing", "drawing"], ["Parts list CSV", "bom"]]
    : [["For 3D printing", "print"], ["Picture PNG", "png"], ["Movie", "movie"], ["STEP", "step"], ["IGES", "iges"], ["STL", "stl"], ["3MF", "3mf"], ["OBJ", "obj"], ["GLB", "glb"], ["PLY", "ply"], ["DXF of the selected face", "dxf-face"], ["DXF top view", "dxf-top"], ["DXF front view", "dxf-front"], ["DXF right view", "dxf-right"], ["Drawing", "drawing"], ["Flat pattern", "flat"]];
  for (const [label, arg] of exports) file(`Export ${label}`, "export", arg);
  // Settings.
  add({ label: "Settings…", group: "Settings", keys: "⌘,", tip: "Every setting kept on this computer, with its default", run: () => runCommand("settings", undefined) });
  const inch = getLengthUnit() === "in";
  add({ label: "Units: millimeters", group: "Settings", on: !inch, run: () => runCommand("units", "mm") });
  add({ label: "Units: inches", group: "Settings", on: inch, run: () => runCommand("units", "in") });
  add({ label: "Middle button rolls the view", group: "Settings", tip: "A drag with the middle button turns the view about the line of sight; off, the middle button zooms", on: viewer.middleRolls, run: () => runCommand("middle-rolls", !viewer.middleRolls) });
  add({ label: "Identify holes on import", group: "Settings", tip: "Round holes of an imported STEP or SolidWorks part become holes of the Hole tool", on: identifyHolesOnImport(), run: () => runCommand("identify-holes-import", !identifyHolesOnImport()) });
  // Help.
  add({ label: "Keyboard shortcuts", group: "Help", run: () => toggleHelp(true) });
  add({ label: "Quick tutorial", group: "Help", run: () => startTour() });
  add({ label: "Tutorial: make a part", group: "Help", run: () => startTour("part") });
  return out;
}

function openMeasureMode(mode: "ruler" | "grid"): void {
  if (!measure.active) toggleMeasure(true);
  if (measure.active) measure.setMode(mode);
}

/** The keys of the part or the assembly for the sheet of keys, by group, in the order of the palette. */
export function keyRows(): { group: string; rows: [string, string][] }[] {
  const by = new Map<string, [string, string][]>();
  for (const e of paletteEntries()) {
    if (!e.keys || e.keys.includes("⌘") || e.group === "File" || e.group === "Help" || e.group === "Settings") continue;
    const g = e.group === "View" ? "View" : e.group;
    if (!by.has(g)) by.set(g, []);
    by.get(g)!.push([e.keys, SHEET_NAMES[e.label] ?? e.label]);
  }
  return [...by].map(([group, rows]) => ({ group, rows }));
}

/**
 * How well `q` matches `label`: the letters of q in order in the label, scored higher where they start words and
 * follow each other. -1 if they do not all appear.
 */
export function matchScore(q: string, label: string): number {
  const s = label.toLowerCase();
  const t = q.toLowerCase().trim();
  if (!t) return 0;
  const at = s.indexOf(t);
  if (at >= 0) return 1000 - at * 2 - (s.length - t.length) * 0.1 + (at === 0 || s[at - 1] === " " ? 200 : 0);
  let score = 0;
  let i = 0;
  let prev = -2;
  for (const c of t) {
    if (c === " ") continue;
    const j = s.indexOf(c, i);
    if (j < 0) return -1;
    score += (j === 0 || s[j - 1] === " " || s[j - 1] === "/" ? 12 : 1) + (j === prev + 1 ? 6 : 0);
    prev = j;
    i = j + 1;
  }
  return score - s.length * 0.05;
}

let panel: HTMLElement | null = null;

/** Open the palette, or close it (open false). */
export function openPalette(open = true): void {
  panel?.remove();
  panel = null;
  if (!open) return;
  const input = h("input", { type: "text", class: "palin", placeholder: "Type a command, a tool, a view or a setting", "aria-label": "Command", spellcheck: "false", autocomplete: "off" }) as HTMLInputElement;
  const list = h("div", { class: "pallist", role: "listbox" });
  panel = h("div", { id: "palette", class: "glass", role: "dialog", "aria-label": "Command palette" }, input, list);
  const entries = paletteEntries();
  let shown: PaletteEntry[] = [];
  let sel = 0;
  const draw = () => {
    const q = input.value;
    shown = q.trim()
      ? entries
          .map((e) => ({ e, s: Math.max(matchScore(q, e.label), matchScore(q, `${e.group} ${e.label}`) - 50) }))
          .filter((x) => x.s >= 0)
          .sort((a, b) => b.s - a.s || Number(!!a.e.blocked) - Number(!!b.e.blocked))
          .map((x) => x.e)
      : entries;
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.replaceChildren(
      ...shown.slice(0, 60).map((e, i) =>
        h(
          "div",
          { class: `palrow${i === sel ? " sel" : ""}${e.blocked ? " off" : ""}`, role: "option", "aria-selected": i === sel ? "true" : "false", title: e.blocked ?? e.tip ?? "", onmousedown: (ev: Event) => ev.preventDefault(), onclick: () => run(i), onmousemove: () => { if (sel !== i) { sel = i; draw(); } } },
          h("span", { class: "palcheck" }, e.on === undefined ? "" : e.on ? "✓" : ""),
          h("span", { class: "pallabel" }, e.label),
          h("span", { class: "palgroup" }, e.group),
          e.keys ? h("kbd", {}, e.keys) : "",
        ),
      ),
    );
    if (!shown.length) list.append(h("div", { class: "palnone" }, "No command matches"));
    list.querySelector(".sel")?.scrollIntoView({ block: "nearest" });
  };
  const run = (i: number) => {
    const e = shown[i];
    if (!e) return;
    if (e.blocked) return void flash(e.blocked);
    openPalette(false);
    e.run();
  };
  const flash = (msg: string) => {
    const note = panel?.querySelector(".palnote") ?? h("div", { class: "palnote" });
    note.textContent = msg;
    panel?.append(note);
  };
  input.addEventListener("input", () => {
    sel = 0;
    panel?.querySelector(".palnote")?.remove();
    draw();
  });
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Escape") return void openPalette(false);
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = Math.min(shown.length, 60);
      if (n) sel = (sel + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
      draw();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      run(sel);
    }
  });
  input.addEventListener("blur", () => window.setTimeout(() => panel && !panel.contains(document.activeElement) && openPalette(false), 120));
  document.getElementById("app")!.append(panel);
  draw();
  input.focus();
}

export const paletteOpen = (): boolean => !!panel;
