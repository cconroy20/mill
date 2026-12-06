// Purchased parts among the parts of an assembly: screws, nuts, washers, inserts, pins and other bought hardware.
// A part read from another program carries only a name, so the name decides first: a name that begins with one
// of the prefixes the user gave, a name that says what the part is ("screw", "washer", "M4 x 12"), a standard
// number (ISO 4762, DIN 912) or a catalog number in the form 91251A540. Failing that, a small part placed many
// times is taken as hardware. Pure module.

/** Why a part was taken as purchased: by its name, or by how often the part is placed and how small the part is. */
export type PurchasedBy = "name" | "count";

export interface PurchaseRules {
  /** Name prefixes of purchased parts, as the user gave them (case is ignored). */
  prefixes: string[];
  /** A part placed at least this many times... */
  minCount: number;
  /** ...and no longer than this, in millimeters, along every axis, is taken as hardware. */
  maxSize: number;
}

export const PURCHASE_DEFAULTS: PurchaseRules = { prefixes: [], minCount: 8, maxSize: 30 };

// Words for hardware, as whole words: a letter may not stand right before or after the word (an underscore,
// a digit or a space may). "Insert" matches in "HELICAL_INSERT_M6"; "pin" does not match in "spindle".
const WORDS = [
  "screw", "screws", "setscrew", "bolt", "bolts", "nut", "nuts", "locknut", "washer", "washers",
  "insert", "inserts", "helicoil", "heli-coil", "keensert", "dowel", "dowels", "pin", "pins", "rivet", "rivets",
  "standoff", "standoffs", "shcs", "bhcs", "fhcs", "circlip", "o-ring", "oring", "spring", "bearing", "bearings",
];
const WORD = new RegExp(`(?<![a-z])(${WORDS.map((w) => w.replace("-", "-?")).join("|")})(?![a-z])`, "i");
/** A metric thread with a length: M4x12, M2.5 X 8, M6×20. */
const THREAD = /(?<![a-z0-9])m\d{1,2}(\.\d)?\s*[x×]\s*\d/i;
/** A fastener standard: ISO 4762, DIN 912, NAS1352, NASM 35338. */
const STANDARD = /(?<![a-z])(iso|din|nas|nasm)[ _-]?\d{2,6}(?![0-9])/i;
/** A catalog number of the form 91251A540: four or five digits, a letter, two to four digits. */
const CATALOG = /(?<![a-z0-9])\d{4,5}[a-z]\d{2,4}(?![0-9])/i;

/** True if the name begins with the prefix, or has the prefix right after a character that is not a letter or digit ("Copy of ABC_..."). */
function hasPrefix(name: string, prefix: string): boolean {
  const n = name.toLowerCase();
  const p = prefix.toLowerCase();
  if (!p) return false;
  for (let at = n.indexOf(p); at >= 0; at = n.indexOf(p, at + 1)) if (at === 0 || !/[a-z0-9]/.test(n[at - 1])) return true;
  return false;
}

/** The prefixes in a line of text the user typed: separated by commas or spaces, empty ones dropped. */
export function parsePrefixes(text: string): string[] {
  return text.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

/** True if the name marks a purchased part. */
export function purchasedByName(name: string, prefixes: string[]): boolean {
  return prefixes.some((p) => hasPrefix(name, p)) || WORD.test(name) || THREAD.test(name) || STANDARD.test(name) || CATALOG.test(name);
}

/**
 * Whether a part is purchased: "name" if the name says so, "count" if the part is small and placed many times, or
 * null. `size` is the size of the part along each axis in millimeters, or null if not known yet.
 */
export function purchasedKind(name: string, count: number, size: number[] | null, rules: PurchaseRules): PurchasedBy | null {
  if (purchasedByName(name, rules.prefixes)) return "name";
  if (size && count >= rules.minCount && Math.max(...size) <= rules.maxSize) return "count";
  return null;
}
