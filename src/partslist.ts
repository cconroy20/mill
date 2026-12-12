// Materials from a parts list: the CSV that SolidWorks and other CAD programs export from an assembly or a
// drawing, with a column for the part number and a column for the material. Each row is matched to a part of the
// assembly by number (or by description), and the material named in the row to a material of the library.
// Pure module: text in, matches out.
import { ALL_MATERIALS } from "./materials.ts";
import type { MaterialEntry } from "./materials.ts";

/** Split CSV text into rows of cells. Quoted cells may hold the separator, doubled quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^﻿/, "");
  // The separator is the one of comma, semicolon and tab found most often in the first line.
  const first = body.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const count = (c: string) => first.split(c).length - 1;
  const sep = [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best), ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell.trim()) {
      quoted = true;
      cell = "";
    } else if (ch === sep) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell.trim() || row.length) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c));
}

export interface PartsListRow {
  number: string;
  description: string;
  material: string;
}

export interface PartsList {
  rows: PartsListRow[];
  /** The headings of the columns that were read. */
  columns: { number?: string; description?: string; material: string };
}

/** Read a parts list. Returns a message if the text has no column of materials. */
export function readPartsList(text: string): PartsList | string {
  const cells = parseCsv(text);
  // The heading row is the first row (of the first 30) with a column headed Material (a title such as "Bill of
  // Materials" above the table does not count).
  const isMaterial = (c: string) => /^materials?\b/i.test(c.trim());
  const head = cells.slice(0, 30).findIndex((r) => r.some(isMaterial));
  if (head < 0) return "The file has no column headed Material";
  const names = cells[head];
  const col = (re: RegExp) => names.findIndex((c) => re.test(c.trim()));
  const mat = names.findIndex(isMaterial);
  const num = [/^part\s*(no\.?|number|num|#)$/i, /^p\/?n$/i, /part\s*(no\.?|number|num|#)/i, /^(file|document|component|part)\s*name$/i, /^(name|part)$/i]
    .map(col)
    .find((k) => k >= 0);
  const desc = col(/desc/i);
  if (num === undefined && desc < 0) return "The file has no column of part numbers or names";
  const rows: PartsListRow[] = [];
  for (const r of cells.slice(head + 1)) {
    const number = num !== undefined ? r[num] ?? "" : "";
    const description = desc >= 0 ? r[desc] ?? "" : "";
    if (number || description) rows.push({ number, description, material: r[mat] ?? "" });
  }
  return { rows, columns: { number: num !== undefined ? names[num] : undefined, description: desc >= 0 ? names[desc] : undefined, material: names[mat] } };
}

// ---------- materials ----------

/**
 * Names and grades as they appear in parts lists, with the material of the library they stand for. `exact` is false
 * where the row names a family or a grade that the library lacks, and the library material is the nearest one.
 * The order matters: compounds and particular grades come before the families they contain (aluminum oxide before
 * aluminum, 316L before 316, acetal copolymer before Delrin).
 */
const RULES: [RegExp, string, boolean][] = [
  // Compounds and names that contain the name of another family.
  [/alumin(i)?um\s*oxide|\balumina\b|\bal2o3\b/, "Alumina 99.5% (CoorsTek AD-995)", true],
  [/alumin(i)?um\s*nitride|\baln\b/, "Aluminum nitride (AN-170)", true],
  [/alumin(i)?um\s*bronze|\bc954\b|\bc95400\b/, "Bronze 954 (aluminum)", true],
  [/zinc\s*selenide|\bznse\b/, "Zinc selenide (ZnSe)", true],
  [/beryllium\s*copper|\bc172(00)?\b|\bbecu\b/, "Beryllium copper C172", true],
  [/cvd\s*(silicon carbide|sic)|puresic/, "Silicon carbide, CVD (PureSiC)", true],
  [/silicon\s*carbide|\bsic\b|hexoloy/, "Silicon carbide, sintered (Hexoloy SA)", true],
  [/silicon\s*nitride|\bsi3n4\b/, "Silicon nitride (Kyocera SN240)", true],
  [/fib(er|re)\s*glass|\bgfrp\b|glass[- ]fib(er|re)/, "GFRP pultruded (Strongwell EXTREN)", false],
  [/carbon[- ]fib(er|re)|\bcfrp\b|carbon\s*composite/, "CFRP quasi-isotropic (IM7/8552)", false],
  [/\bpc\s*[/-]?\s*abs\b|\babs\s*[/-]?\s*pc\b/, "PC Blend (Prusament)", false],
  [/acetal\s*copolymer|\bpom[- ]?c\b|celcon|duracon|hostaform/, "Acetal copolymer", true],
  [/super\s*invar/, "Super Invar 32-5", true],
  [/tungsten\s*heavy|heavy\s*alloy|densimet/, "Tungsten heavy alloy (90W)", true],
  [/ti-?6al-?4v\s*eli|grade\s*23/, "Ti-6Al-4V ELI (Grade 23)", true],
  [/ti-?6al-?4v|\bti64\b|titanium.*grade\s*5\b/, "Ti-6Al-4V (Grade 5)", true],
  [/\bcp[- ]?ti\b|commercially\s*pure.*ti|titanium.*grade\s*2\b/, "Titanium Grade 2 (CP)", true],
  // Aluminum by grade.
  [/\b6061\b/, "Aluminum 6061-T6", true],
  [/\b7075\b/, "Aluminum 7075-T6", true],
  [/\b2024\b/, "Aluminum 2024-T3", true],
  [/\b5052\b/, "Aluminum 5052-H32", true],
  [/\b5083\b/, "Aluminum 5083-H116", true],
  [/\b6063\b/, "Aluminum 6063-T5", true],
  [/\b6082\b/, "Aluminum 6082-T6", true],
  [/\b2219\b/, "Aluminum 2219-T87", true],
  [/\ba?356\b/, "Aluminum A356-T6 (cast)", true],
  // Stainless steel by grade.
  [/\b17-?4\s*ph\b|\b17-?4\b/, "Stainless 17-4 PH (H900)", true],
  [/\b15-?5\s*ph\b|\b15-?5\b/, "Stainless 15-5 PH (H900)", true],
  [/\b316l\b/, "Stainless 316L", true],
  [/\b316\b/, "Stainless 316", true],
  [/\b304\b/, "Stainless 304", true],
  [/\b304l\b|\b18-8\b|\b302\b/, "Stainless 304", false],
  [/\b303\b/, "Stainless 303", true],
  [/\b410\b/, "Stainless 410", true],
  [/\b416\b/, "Stainless 416", true],
  [/\b420\b/, "Stainless 420", true],
  [/\b440c?\b/, "Stainless 440C", true],
  [/nitronic/, "Nitronic 60", true],
  [/\ba-?286\b/, "A286", true],
  // Low-expansion alloys.
  [/invar/, "Invar 36", true],
  [/kovar/, "Kovar", true],
  [/alloy\s*42\b/, "Alloy 42", true],
  // Copper alloys by grade.
  [/\bc110(00)?\b|\bofhc\b|\betp\b/, "Copper C110", true],
  [/\bc360(00)?\b|brass\s*360|free[- ]?(cutting|machining)\s*brass/, "Brass 360", true],
  [/\bc260(00)?\b|cartridge\s*brass|brass\s*260/, "Brass 260 (cartridge)", true],
  [/\bc932(00)?\b|bearing\s*bronze|bronze\s*932|\bsae\s*660\b/, "Bronze 932 (bearing)", true],
  [/\bc510(00)?\b|phosphor\s*bronze/, "Bronze 510 (phosphor)", true],
  // Nickel and other metals.
  [/inconel\s*718|\balloy\s*718\b/, "Inconel 718", true],
  [/inconel\s*625|\balloy\s*625\b/, "Inconel 625", true],
  [/inconel/, "Inconel 625", false],
  [/monel/, "Monel 400", true],
  [/nickel\s*200/, "Nickel 200", true],
  [/tungsten/, "Tungsten", true],
  [/molybdenum/, "Molybdenum", true],
  [/tantalum/, "Tantalum", true],
  [/beryllium/, "Beryllium S-200F", true],
  [/\blead\b(?![- _]?(free|screws?|nuts?|in|out|wires?)\b)/, "Lead", true],
  [/\bzinc\b(?![- ]?(plated|coated))/, "Zinc", true],
  [/zamak/, "Zinc", false],
  // Steel by grade.
  [/\ba36\b/, "Steel A36", true],
  [/\b1018\b/, "Steel 1018", true],
  [/\b1045\b/, "Steel 1045", true],
  [/\b12l14\b/, "Steel 12L14", true],
  [/\b4140\b/, "Steel 4140", true],
  [/\b4340\b/, "Steel 4340", true],
  [/\b1095\b/, "Steel 1095 spring", true],
  [/\bd-?2\b.*tool|tool.*\bd-?2\b/, "Tool steel D2", true],
  [/\ba-?2\b.*tool|tool.*\ba-?2\b/, "Tool steel A2", true],
  [/\bo-?1\b.*tool|tool.*\bo-?1\b/, "Tool steel O1", true],
  [/ductile|nodular|65-45-12/, "Cast iron, ductile (65-45-12)", true],
  [/gr[ae]y\s*(cast\s*)?iron|class\s*30/, "Cast iron, gray (A48 Class 30)", true],
  [/cast\s*iron|malleable/, "Cast iron, gray (A48 Class 30)", false],
  // Plastics.
  [/delrin|acetal|\bpom\b|polyoxymethylene/, "Acetal homopolymer (Delrin 150)", true],
  [/ultem|\bpei\b|polyetherimide/, "Ultem 1000 (PEI)", true],
  [/\bpeek\b/, "PEEK (Victrex 450G)", true],
  [/\bptfe\b|teflon/, "PTFE", true],
  [/uhmw/, "UHMW-PE", true],
  [/\bpet\b|mylar|polyethylene\s*terephthalate/, "PET", true],
  [/\bhdpe\b|high[- ]density\s*polyethylene|pe\s*high\s*density/, "HDPE", true],
  [/polyethylene|\bldpe\b|\bpe\b/, "HDPE", false],
  [/polypropylene|\bpp\b/, "Polypropylene", true],
  [/\bpvc\b|polyvinyl\s*chloride/, "PVC (rigid)", true],
  [/\bpetg\b/, "PETG (Prusament)", true],
  [/kapton|polyimide/, "Kapton HN", true],
  [/\bg-?10\b|\bfr-?4\b/, "G10/FR4", true],
  [/\bpla\b/, "PLA (Prusament)", true],
  [/\basa\b/, "ASA (Stratasys)", true],
  [/\babs\b/, "ABS (Stratasys ABS-M30)", true],
  [/polycarbonate|\bpc\b|lexan|makrolon/, "Polycarbonate", true],
  [/acrylic|\bpmma\b|plexiglas|perspex|lucite/, "Acrylic (PMMA)", true],
  [/nylon\s*12|\bpa\s*-?12\b|pa2200/, "Nylon 12 (SLS PA2200)", true],
  [/nylon\s*6\/?6|\bpa\s*-?66\b/, "Nylon 6/6", true],
  [/nylon|polyamide|\bpa\s*-?6\b/, "Nylon 6/6", false],
  [/\btpu\b|ninjaflex|thermoplastic\s*polyurethane/, "TPU (NinjaFlex 85A)", true],
  [/resin|\bsla\b/, "SLA resin (Formlabs Clear V5)", false],
  // Glass and ceramics.
  [/fused\s*(silica|quartz)|\bquartz\b|\b7980\b/, "Fused silica (Corning 7980)", true],
  [/\bule\b|\b7972\b/, "ULE (Corning 7972)", true],
  [/zerodur/, "Zerodur", true],
  [/clearceram/, "Clearceram-Z HS", true],
  [/borofloat|borosilicate|pyrex/, "Borosilicate (Borofloat 33)", true],
  [/n-?bk-?7/, "N-BK7", true],
  [/sapphire/, "Sapphire", true],
  [/calcium\s*fluoride|\bcaf2\b/, "Calcium fluoride (CaF2)", true],
  [/magnesium\s*fluoride|\bmgf2\b/, "Magnesium fluoride (MgF2)", true],
  [/germanium/, "Germanium", true],
  [/\bsilicon\b/, "Silicon", true],
  [/macor/, "Macor", true],
  [/zirconia|\bzro2\b/, "Zirconia (Y-TZP)", true],
  [/soda[- ]?lime|float\s*glass/, "Soda-lime glass (float)", true],
  [/\bglass\b/, "Soda-lime glass (float)", false],
  [/granite/, "Granite, black (Rock of Ages)", false],
  // Elastomers.
  [/viton|\bfkm\b|fluoroelastomer/, "Viton (FKM) 70A sheet", true],
  [/nitrile|\bbuna\b|\bnbr\b/, "Buna-N (nitrile), unfilled", true],
  [/silicone/, "Silicone rubber, unfilled", true],
  [/\bepdm\b/, "EPDM, unfilled", true],
  [/neoprene|chloroprene/, "Neoprene, unfilled", true],
  [/rubber|elastomer/, "Buna-N (nitrile), unfilled", false],
  // Families named without a grade.
  [/alumin(i)?um|\b[1-7]\d{3}\s*alloy\b|\b[1-7]\d{3}-[toh]\d*\b/, "Aluminum 6061-T6", false],
  [/stainless|\binox\b|\bcres\b/, "Stainless 304", false],
  [/titanium/, "Ti-6Al-4V (Grade 5)", false],
  [/brass/, "Brass 360", false],
  [/bronze/, "Bronze 932 (bearing)", false],
  [/copper/, "Copper C110", false],
  [/nickel(?![- ]?(plated|coated))/, "Nickel 200", false],
  [/tool\s*steel/, "Tool steel A2", false],
  [/alloy\s*steel|chromoly|chrome[- ]moly/, "Steel 4140", false],
  [/\bsteel\b|carbon\s*steel|mild\s*steel/, "Steel 1018", false],
  [/\b1[01]\d\d\b/, "Steel 1018", false],
];

/**
 * A rule that knows a grade by its number alone (2024, 304, A36). Such a number may as well be a revision, a year or a
 * size, so it counts only where the text names no other material.
 */
const gradeOnly = (re: RegExp): boolean => !/[a-z]{3,}/i.test(re.source.replace(/\\[bsdw]/g, ""));
/** The family of a library material, its first word: aluminum, stainless, steel. */
const familyOf = (name: string): string => name.split(/[\s,(]/)[0].toLowerCase();

const BY_NAME = new Map(ALL_MATERIALS.map((m) => [m.name.toLowerCase(), m]));

/** A material cell that says there is no material. */
export function noMaterial(text: string): boolean {
  return !text.trim() || /not\s*specified|^\s*(-+|n\/?a|none|tbd|tbc|\?+)\s*$/i.test(text);
}

/** The library material that a material named in a parts list stands for, or null if there is none. */
export function materialFor(text: string): { entry: MaterialEntry; exact: boolean } | null {
  if (noMaterial(text)) return null;
  const exactName = BY_NAME.get(text.trim().toLowerCase());
  if (exactName) return { entry: exactName, exact: true };
  // SolidWorks marks the source of its data in parentheses: (SS), (SN), (SW).
  const s = text.toLowerCase().replace(/\((ss|sn|sw|sc)\)/g, " ").replace(/\s+/g, " ").trim();
  // The first rule that names a material wins, in the order of RULES. A grade by number wins over that rule only if the
  // text also names the family of the grade ("aluminum 2024", "steel 1018"): beside the name of another material
  // ("Rev 2024 Delrin") the number is not a grade.
  const hits = RULES.filter(([re]) => re.test(s));
  const named = hits.filter(([re]) => !gradeOnly(re));
  const grade = hits.find(([re]) => gradeOnly(re));
  const pick = grade && (!named.length || named.some(([, n]) => familyOf(n) === familyOf(grade[1]))) ? grade : named[0];
  return pick ? { entry: BY_NAME.get(pick[1].toLowerCase())!, exact: pick[2] } : null;
}

// ---------- rows to parts ----------

/** A part name or number, compared without case, file extension or the difference between spaces and underscores. */
const key = (s: string): string =>
  s
    .toLowerCase()
    .replace(/\.(sldprt|sldasm|step|stp|prt|ipt|iam|par|asm)$/, "")
    .replace(/[\s_]+/g, " ")
    .trim();

export interface MaterialPlan {
  /** Parts that take a material from the list. */
  set: { part: string; row: PartsListRow; entry: MaterialEntry; exact: boolean }[];
  /** Rows that match a part but name a material the library does not have. */
  unknown: PartsListRow[];
  /** Rows that match no part of the assembly. */
  unmatched: PartsListRow[];
  /** Parts that no row matches. */
  missing: string[];
  /** Rows that match a part and give no material. */
  blank: number;
}

/**
 * Match the rows of a parts list to the parts of an assembly. A part takes the row whose number is the name of
 * the part, else the row whose description is the name, else the row whose number begins the name (a name such as
 * "1234-01 (Default)" or "1234-01_bracket"). The first such row in the list counts.
 */
export function planMaterials(list: PartsList, parts: { id: string; name: string }[]): MaterialPlan {
  const plan: MaterialPlan = { set: [], unknown: [], unmatched: [], missing: [], blank: 0 };
  const used = new Set<PartsListRow>();
  const rows = list.rows.map((r) => ({ r, n: key(r.number), d: key(r.description) }));
  for (const p of parts) {
    const k = key(p.name);
    const row =
      rows.find((q) => q.n && q.n === k) ??
      rows.find((q) => q.d && q.d === k) ??
      rows
        .filter((q) => q.n.length >= 3 && k.startsWith(q.n) && /^[\s\-_.(<,]/.test(k.slice(q.n.length)))
        .sort((a, b) => b.n.length - a.n.length)[0];
    if (!row) {
      plan.missing.push(p.id);
      continue;
    }
    used.add(row.r);
    if (noMaterial(row.r.material)) {
      plan.blank++;
      continue;
    }
    const m = materialFor(row.r.material);
    if (!m) {
      if (!plan.unknown.includes(row.r)) plan.unknown.push(row.r);
      continue;
    }
    plan.set.push({ part: p.id, row: row.r, entry: m.entry, exact: m.exact });
  }
  plan.unmatched = list.rows.filter((r) => !used.has(r));
  return plan;
}
