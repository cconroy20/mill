// A menu of common drawing notes for the general notes of a sheet. The wording follows the usual practice of
// ASME Y14.100 drawings: capitals, terse, with values in the units of the drawing. Standards are named only where
// the callout is widely used (MIL-A-8625, ASTM A967, ASTM B633, AS9102). A blank (___) marks a value the drafter fills in.

export type NoteUnits = "mm" | "inch";

/** What Mill knows about the part and the sheet; a note that names one of these takes its value from here. */
export interface NoteContext {
  units: NoteUnits;
  partNumber: string;
  revision: string;
  /** The material of the part, or an empty string for none. */
  material: string;
}

export interface CatalogNote {
  /** Stable name, for tests and storage. */
  id: string;
  /** The entry of the menu. */
  label: string;
  /** The note as the general notes hold it. */
  text: string;
}

export interface NoteGroup {
  group: string;
  notes: CatalogNote[];
}

const up = (s: string): string => s.trim().toUpperCase();

/** The unit of a length: "MM" in millimeters, "IN" in inches. */
const unit = (c: NoteContext): string => (c.units === "inch" ? "IN" : "MM");

/** The common notes in groups, in the units of `c` and with the part number, revision and material filled in. */
export function commonNotes(c: NoteContext): NoteGroup[] {
  const pn = up(c.partNumber);
  const rev = up(c.revision);
  const mat = up(c.material);
  const marking = [pn ? `PART NUMBER ${pn}` : "PART NUMBER", rev ? `REVISION ${rev}` : "REVISION"].join(" AND ");
  const inch = c.units === "inch";
  const breakSize = inch ? `.010-.020 ${unit(c)}` : `0.25-0.5 ${unit(c)}`;
  const radius = inch ? `R.020` : `R0.5`;
  const rough = inch ? "RA 125 µIN" : "RA 3.2 µm";
  const flat = inch ? `.004 ${unit(c)}` : `0.1 ${unit(c)}`;
  const threads = inch ? "UNIFIED THREADS: CLASS 2B INTERNAL, CLASS 2A EXTERNAL, UNLESS OTHERWISE SPECIFIED." : "METRIC THREADS: TOLERANCE CLASS 6H INTERNAL, 6g EXTERNAL, UNLESS OTHERWISE SPECIFIED.";
  return [
    {
      group: "Edges",
      notes: [
        { id: "break-edges", label: "Break all sharp edges", text: `BREAK ALL SHARP EDGES ${breakSize}.` },
        { id: "deburr", label: "Remove burrs", text: "REMOVE ALL BURRS." },
        { id: "no-sharp", label: "No sharp edges", text: "NO SHARP EDGES." },
      ],
    },
    {
      group: "Finish",
      notes: [
        { id: "anodize-2-clear", label: "Anodize, type II, class 1 (clear)", text: "ANODIZE PER MIL-A-8625, TYPE II, CLASS 1, CLEAR." },
        { id: "anodize-2-black", label: "Anodize, type II, class 2 (black)", text: "ANODIZE PER MIL-A-8625, TYPE II, CLASS 2, BLACK." },
        { id: "anodize-3", label: "Hard anodize, type III", text: "HARD ANODIZE PER MIL-A-8625, TYPE III, CLASS 1." },
        { id: "black-oxide", label: "Black oxide", text: "BLACK OXIDE FINISH." },
        { id: "passivate", label: "Passivate", text: "PASSIVATE PER ASTM A967." },
        { id: "zinc", label: "Zinc plate", text: "ZINC PLATE PER ASTM B633." },
        { id: "powder", label: "Powder coat", text: "POWDER COAT, COLOR ___." },
        { id: "paint", label: "Paint", text: "PAINT, COLOR ___." },
        { id: "after-finish", label: "Dimensions apply after finish", text: "DIMENSIONS APPLY AFTER FINISH." },
        { id: "mask", label: "Masking", text: "MASK SURFACES IDENTIFIED ON THE DRAWING BEFORE FINISH." },
      ],
    },
    {
      group: "Material and treatment",
      notes: [
        { id: "material", label: "Material", text: mat ? `MATERIAL: ${mat}.` : "MATERIAL PER TITLE BLOCK." },
        { id: "heat-treat", label: "Heat treat to a hardness", text: "HEAT TREAT TO ___ HRC." },
        { id: "stress-relieve", label: "Stress relieve", text: "STRESS RELIEVE AFTER ROUGH MACHINING." },
      ],
    },
    {
      group: "Machining defaults",
      notes: [
        { id: "radii", label: "Inside radii", text: `INSIDE CORNER RADII ${radius} MAX UNLESS OTHERWISE SPECIFIED.` },
        { id: "fillets", label: "Fillets", text: `ALL FILLETS ${radius} UNLESS OTHERWISE SPECIFIED.` },
        { id: "roughness", label: "Surface roughness", text: `SURFACE ROUGHNESS ${rough} MAX UNLESS OTHERWISE SPECIFIED.` },
        { id: "flatness", label: "Flatness", text: `FLATNESS ${flat} OVERALL UNLESS OTHERWISE SPECIFIED.` },
      ],
    },
    {
      group: "Marking and inspection",
      notes: [
        { id: "mark", label: "Mark part number and revision", text: `MARK ${marking}. METHOD AND LOCATION AT MANUFACTURER'S OPTION.` },
        { id: "inspect", label: "Inspect per the drawing", text: "INSPECT PER THIS DRAWING." },
        { id: "fai", label: "First article inspection", text: "FIRST ARTICLE INSPECTION REQUIRED PER AS9102." },
        { id: "clean-bag", label: "Clean and bag", text: "CLEAN AND BAG PARTS INDIVIDUALLY." },
      ],
    },
    {
      group: "Threads and hardware",
      notes: [
        { id: "inserts", label: "Install inserts", text: "INSTALL THREADED INSERTS PER MANUFACTURER'S INSTRUCTIONS." },
        { id: "thread-class", label: "Thread classes", text: threads },
      ],
    },
  ];
}

/** True when the note is already a line of `existing` (compared without case or edge spaces). */
export function hasNote(existing: string, text: string): boolean {
  const t = up(text);
  return existing.split("\n").some((l) => up(l) === t);
}

/** The general notes with `text` added as a new last line, or unchanged when a line already holds it. */
export function addNote(existing: string, text: string): string {
  if (hasNote(existing, text)) return existing;
  const body = existing.replace(/\s+$/, "");
  return body ? `${body}\n${text}` : text;
}

/**
 * The general notes with each catalog note written in the units `was` rewritten in the units `now`. An inch note saved
 * with its millimeters in brackets, as Mill once wrote them, is found as well.
 */
export function convertNotes(existing: string, was: NoteContext, now: NoteContext): string {
  const map = new Map<string, string>();
  const a = commonNotes(was).flatMap((g) => g.notes);
  const b = commonNotes(now).flatMap((g) => g.notes);
  a.forEach((n, i) => map.set(up(n.text), b[i].text));
  return existing
    .split("\n")
    .map((l) => map.get(up(l)) ?? map.get(up(l.replace(/ \[[^\]]*\]/g, ""))) ?? l)
    .join("\n");
}
