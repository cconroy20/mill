// Purchased parts among the parts of an assembly, in two kinds. Hardware is the many small bought pieces (screws,
// nuts, washers, inserts, pins), which one wants out of the way. Other purchased parts (a rail, a motor, a large
// bearing) are bought too, but are components in their own right.
//
// A part read from another program carries only a name, so the name decides first whether a part is bought: a
// name that begins with one of the prefixes the user gave, a name that says what the part is ("screw", "washer",
// "M4 x 12"), a fastener standard (ISO 4762, DIN 912) or a catalog number in the form 91251A540. Failing that, a
// small part placed many times is taken as hardware. Of the bought parts, those whose name says fastener are
// hardware, and so are the small ones and the ones shaped like a screw; the rest are other purchased parts.
// Pure module.

/** Why a part was taken as bought: by its name, or by how often the part is placed and how small the part is. */
export type PurchasedBy = "name" | "count";

export interface PurchaseRules {
  /** Name prefixes of purchased parts, as the user gave them (case is ignored). */
  prefixes: string[];
  /** A part with no telling name, placed at least this many times and no larger than `smallSize`, is hardware. */
  minCount: number;
  /** A bought part no larger than this along every axis, in millimeters, is hardware. */
  smallSize: number;
  /** A bought part shaped like a screw is hardware: no wider than this across... */
  screwWidth: number;
  /** ...and no longer than this, in millimeters. */
  screwLength: number;
}

export const PURCHASE_DEFAULTS: PurchaseRules = { prefixes: [], minCount: 8, smallSize: 30, screwWidth: 16, screwLength: 150 };

// Words, as whole words: a letter may not stand right before or after the word (an underscore, a digit or a space
// may). "Insert" matches in "HELICAL_INSERT_M6"; "pin" does not match in "spindle".
const asWords = (words: string[]): RegExp => new RegExp(`(?<![a-z])(${words.map((w) => w.replace("-", "-?")).join("|")})(?![a-z])`, "i");
/** Words for fasteners: a part so named is hardware whatever the size. */
const FASTENER = asWords([
  "screw", "screws", "setscrew", "bolt", "bolts", "nut", "nuts", "locknut", "washer", "washers",
  "insert", "inserts", "helicoil", "heli-coil", "keensert", "dowel", "dowels", "pin", "pins", "rivet", "rivets",
  "standoff", "standoffs", "shcs", "bhcs", "fhcs", "circlip", "o-ring", "oring",
]);
/** Words for other bought parts, which may be small (hardware) or large. */
const BOUGHT = asWords(["spring", "springs", "bearing", "bearings", "bushing", "bushings"]);
/** A metric thread with a length: M4x12, M2.5 X 8, M6×20. */
const THREAD = /(?<![a-z0-9])m\d{1,2}(\.\d)?\s*[x×]\s*\d/i;
/** A fastener standard: ISO 4762, DIN 912, NAS1352, NASM 35338. */
const STANDARD = /(?<![a-z])(iso|din|nas|nasm)[ _-]?\d{2,6}(?![0-9])/i;
/** A catalog number of the form 91251A540: four or five digits, a letter, two to four digits. */
const CATALOG = /(?<![a-z0-9])\d{4,5}[a-z]\d{2,4}(?![0-9])/i;

/** An aluminum alloy with its temper, written without the hyphen (6061T651, 5052H32): the form of a catalog number, and not one. */
const ALLOY_TEMPER = /^[1-7]\d{3}[th]\d+$/i;

/** The catalog number in the name of a part (91251A540), in capitals, or null if the name has none. */
export function catalogNumber(name: string): string | null {
  for (const m of name.matchAll(new RegExp(CATALOG.source, "gi"))) if (!ALLOY_TEMPER.test(m[0])) return m[0].toUpperCase();
  return null;
}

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

/** Words after a fastener word that make the name one of a feature or a shape: a bolt circle, a pin fin, a screw boss. */
const NOT_FASTENER = /^[\s_-]*(circle|pattern|holes?|fins?|pcd|spacing|pitch|slots?|boss(es)?)(?![a-z])/i;

/** True if the name has a fastener word that names a fastener ("Bolt" in "Bolt M6", not in "Bolt Circle Plate"). */
function fastenerWord(name: string): boolean {
  for (const m of name.matchAll(new RegExp(FASTENER.source, "gi"))) if (!NOT_FASTENER.test(name.slice(m.index + m[0].length))) return true;
  return false;
}

/** True if the name says the part is a fastener: a fastener word, a metric thread with a length, or a fastener standard. */
export function fastenerByName(name: string): boolean {
  return fastenerWord(name) || THREAD.test(name) || STANDARD.test(name);
}

/** True if the name marks a bought part of any kind. */
export function purchasedByName(name: string, prefixes: string[]): boolean {
  return prefixes.some((p) => hasPrefix(name, p)) || fastenerByName(name) || BOUGHT.test(name) || catalogNumber(name) !== null;
}

/** True for a part small enough, or shaped enough like a screw, to be hardware. `size` is along each axis, in millimeters. */
export function hardwareSize(size: number[], rules: PurchaseRules): boolean {
  const [, mid, long] = [...size].sort((a, b) => a - b);
  return long <= rules.smallSize || (mid <= rules.screwWidth && long <= rules.screwLength);
}

export interface PurchaseVerdict {
  /** Hardware (small bought pieces) or another purchased part. */
  hardware: boolean;
  by: PurchasedBy;
}

/**
 * Whether a part is bought, and if so whether the part is hardware, or null for a part that is not bought. `size`
 * is the size of the part along each axis in millimeters, or null if not known yet. `bodies` is the number of
 * solids in the product the part came from, in a file from another program.
 */
export function purchasedKind(name: string, count: number, size: number[] | null, rules: PurchaseRules, bodies = 1): PurchaseVerdict | null {
  if (purchasedByName(name, rules.prefixes)) return { hardware: fastenerByName(name) || (!!size && hardwareSize(size, rules)), by: "name" };
  // A solid that is one body of a part made of several bodies (830 small bodies of one product, say) is not a
  // piece of hardware, however often the part is placed.
  if (size && bodies <= 2 && count >= rules.minCount && Math.max(...size) <= rules.smallSize) return { hardware: true, by: "count" };
  return null;
}
