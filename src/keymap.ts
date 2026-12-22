// The one key map of the part and the assembly: the same letter for the same idea in both. A letter whose action
// exists in only one of the two is left unused in the other, where it says what it does there. The palette and the
// sheet of keys read their keys from this table, and the key handlers dispatch from it. Drawing a profile has keys of
// its own (sketcher tools), listed on the sheet while a profile is open.

export interface KeyBinding {
  /** The key as KeyboardEvent.key gives it, lower case; Shift is a flag of its own. */
  key: string;
  shift?: boolean;
  /** The command in a part and in an assembly, by its label in the palette. */
  part?: string;
  asm?: string;
}

export const KEYMAP: KeyBinding[] = [
  { key: "s", part: "Profile" },
  { key: "e", part: "Extrude" },
  { key: "c", part: "Extrude as a cut" },
  { key: "f", part: "Fillet" },
  { key: "h", part: "Hole" },
  { key: "p", part: "Push/Pull" },
  { key: "g", part: "Move/Copy bodies", asm: "Move" },
  { key: "r", asm: "Turn" },
  { key: "a", asm: "Mate" },
  { key: "d", asm: "One more of the selected part" },
  { key: "k", asm: "Check for overlaps" },
  { key: "i", asm: "Show the selected part by itself, or all parts" },
  { key: "m", part: "Measure", asm: "Measure" },
  { key: "x", part: "Section", asm: "Section" },
  { key: "n", part: "Analyze", asm: "Analyze" },
  { key: "r", shift: true, part: "Render", asm: "Render" },
];

/** The keys that are the same everywhere, for the palette and the sheet. */
export const COMMON_KEYS: Record<string, string> = {
  Fit: "Space", "Isometric view": "0", "Front view": "1", "Top view": "2", "Right view": "3",
  Undo: "⌘Z", Redo: "⇧⌘Z", Save: "⌘S", "Save as": "⇧⌘S", Open: "⌘O", "Keyboard shortcuts": "?", "Command palette": "⌘K", "Settings…": "⌘,",
};

const shown = (b: KeyBinding): string => (b.shift ? "⇧" : "") + b.key.toUpperCase();

/** The key of a command in a part or an assembly, as the palette and the sheet show it. */
export function keyFor(label: string, inAsm: boolean): string | undefined {
  const b = KEYMAP.find((k) => (inAsm ? k.asm : k.part) === label);
  return b ? shown(b) : COMMON_KEYS[label];
}

/** The binding of a key press, if the table has one (with or without Shift as pressed). */
export function bindingOf(ev: { key: string; shiftKey: boolean }): KeyBinding | undefined {
  const key = ev.key.toLowerCase();
  return KEYMAP.find((b) => b.key === key && !!b.shift === ev.shiftKey);
}

/** For a key bound only in the other mode: a line that says what the key does there. */
export function elsewhere(b: KeyBinding, inAsm: boolean): string | null {
  const other = inAsm ? b.part : b.asm;
  if ((inAsm ? b.asm : b.part) || !other) return null;
  return `${shown(b)} in ${inAsm ? "a part" : "an assembly"}: ${other}`;
}
