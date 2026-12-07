// The Claude box in an assembly: a typed request ("hide all the hardware", "make the plates 6061 aluminum", "how
// many M3 screws are there") becomes a short list of actions from a fixed set. Claude sees a summary of the
// assembly and picks parts by rules (a name, a sub-assembly, bought or made, a material, a size), never by id, so
// the summary may leave parts out of a very large assembly. Mill finds the parts, applies the actions as one undo
// step, and works out counts and masses itself. Pure module: the assembly interface applies the actions.

/** The parts an action applies to. Every rule given must hold; an empty rule set means every placed part. */
export interface Where {
  /** Text in the name of the part, case ignored; or /a regular expression/. */
  name?: string;
  /** Text in the name of a sub-assembly that holds the part, at any depth, case ignored. */
  group?: string;
  /** Bought hardware, other purchased parts, or parts made here (neither). */
  kind?: "hardware" | "purchased" | "made";
  /** Text in the name of the material of the part, or "none" for parts with no material. */
  material?: string;
  /** The largest size of the part, in millimeters, at least / at most. */
  minSize?: number;
  maxSize?: number;
}

export type AsmAction =
  | { do: "hide"; where: Where }
  | { do: "show"; where: Where }
  /** Show these parts and hide every other part. */
  | { do: "only"; where: Where }
  | { do: "showAll" }
  /** Select the parts as one set: the panel then sets one material and one finish for the set. */
  | { do: "select"; where: Where }
  | { do: "material"; where: Where; material: string | null }
  | { do: "finish"; where: Where; finish: "machined" | "polished" | "matte" | "black" }
  | { do: "color"; where: Where; color: string }
  | { do: "delete"; where: Where }
  /** Mill counts the placed and distinct parts and adds the numbers to the answer. */
  | { do: "count"; where: Where; label?: string }
  /** Mill adds up the mass of the parts and adds the number to the answer. */
  | { do: "mass"; where: Where; label?: string };

export interface AsmReply {
  note: string;
  actions: AsmAction[];
}

/** What the summary and the rules need to know about each distinct part. */
export interface PartFacts {
  id: string;
  name: string;
  /** Placements, and those hidden. */
  placed: number;
  material: string | null;
  finish: string | null;
  kind: "hardware" | "purchased" | "made";
  /** Size along x, y and z in millimeters, or null if not built. */
  size: [number, number, number] | null;
}

/** What the summary needs to know about the sub-assemblies. */
export interface GroupFacts {
  name: string;
  parent: number | null;
  /** Placed parts inside, at any depth. */
  inside: number;
}

/** How many distinct parts the summary lists by name; a larger assembly is listed in part (most placed and largest). */
const LISTED_PARTS = 500;
/** How many sub-assemblies the summary lists. */
const LISTED_GROUPS = 300;

const num = (n: number): string => n.toLocaleString("en-US");
const mm = (v: number): string => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2));

/** The summary of the assembly sent to Claude with the request. */
export function assemblySummary(name: string, parts: PartFacts[], groups: GroupFacts[], hidden: number): string {
  const placed = parts.reduce((a, p) => a + p.placed, 0);
  const lines: string[] = [`Assembly "${name}": ${num(placed)} placed parts (${num(hidden)} hidden), ${num(parts.length)} distinct, ${num(groups.length)} sub-assemblies.`];
  // Sub-assemblies: the top level, then the level beneath, largest first.
  if (groups.length) {
    lines.push("", "Sub-assemblies (name: placed parts inside):");
    const kids = new Map<number | null, number[]>();
    groups.forEach((g, k) => kids.set(g.parent, [...(kids.get(g.parent) ?? []), k]));
    const byName = (ks: number[]): { name: string; inside: number; copies: number; ks: number[] }[] => {
      const m = new Map<string, { name: string; inside: number; copies: number; ks: number[] }>();
      for (const k of ks) {
        const e = m.get(groups[k].name) ?? { name: groups[k].name, inside: 0, copies: 0, ks: [] };
        e.inside += groups[k].inside;
        e.copies++;
        e.ks.push(k);
        m.set(groups[k].name, e);
      }
      return [...m.values()].sort((a, b) => b.inside - a.inside);
    };
    let listed = 0;
    for (const top of byName(kids.get(null) ?? [])) {
      if (listed++ >= LISTED_GROUPS) break;
      lines.push(`- ${top.name}: ${num(top.inside)}${top.copies > 1 ? ` (${top.copies} copies)` : ""}`);
      const below = byName(top.ks.flatMap((k) => kids.get(k) ?? []));
      for (const g of below.slice(0, 20)) {
        if (listed++ >= LISTED_GROUPS) break;
        lines.push(`  - ${g.name}: ${num(g.inside)}${g.copies > 1 ? ` (${g.copies} copies)` : ""}`);
      }
      if (below.length > 20) lines.push(`  - and ${below.length - 20} more`);
    }
  }
  // Materials in use.
  const mats = new Map<string, number>();
  for (const p of parts) mats.set(p.material ?? "none", (mats.get(p.material ?? "none") ?? 0) + 1);
  lines.push("", `Materials (distinct parts): ${[...mats].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(", ")}.`);
  const kinds = { hardware: 0, purchased: 0, made: 0 };
  for (const p of parts) kinds[p.kind]++;
  lines.push(`Bought: ${kinds.hardware} distinct hardware parts, ${kinds.purchased} other purchased parts; ${kinds.made} made parts.`);
  // Distinct parts: all of them, or the most placed and the largest.
  let shown = parts;
  if (parts.length > LISTED_PARTS) {
    const big = (p: PartFacts) => (p.size ? Math.max(...p.size) : 0);
    const most = [...parts].sort((a, b) => b.placed - a.placed).slice(0, LISTED_PARTS / 2);
    const largest = [...parts].sort((a, b) => big(b) - big(a)).filter((p) => !most.includes(p)).slice(0, LISTED_PARTS / 2);
    shown = [...most, ...largest];
    lines.push("", `Distinct parts (${shown.length} of ${num(parts.length)}: the most placed and the largest; pick others by name patterns or sub-assembly):`);
  } else lines.push("", "Distinct parts:");
  lines.push("name | placed | material | finish | bought | size x y z mm");
  for (const p of shown) lines.push(`${p.name} | ${num(p.placed)} | ${p.material ?? "none"} | ${p.finish ?? "machined"} | ${p.kind === "made" ? "-" : p.kind} | ${p.size ? p.size.map(mm).join(" ") : "?"}`);
  return lines.join("\n");
}

/** The instructions for Claude in an assembly. */
export function assemblySystemPrompt(materials: string[]): string {
  return [
    "You work the assembly window of Mill, a CAD program. The user types a request about an assembly of parts. You answer with one JSON object and nothing else:",
    '{"note": "one or two plain sentences for the user", "actions": [ ... ]}',
    "",
    "Actions (in order; all together form one undo step):",
    '{"do":"hide","where":W}  {"do":"show","where":W}  {"do":"only","where":W} (show these, hide all others)  {"do":"showAll"}',
    '{"do":"select","where":W} (select the parts as one set, for the user to work on)',
    '{"do":"material","where":W,"material":"<a name from the material list, or null for none>"}',
    '{"do":"finish","where":W,"finish":"machined|polished|matte|black"} (black means black anodized)',
    '{"do":"color","where":W,"color":"#rrggbb"}',
    '{"do":"delete","where":W}',
    '{"do":"count","where":W,"label":"M3 screws"}  {"do":"mass","where":W,"label":"the aluminum parts"}  (Mill works out the number and adds it to your note; never state counts or masses yourself)',
    "",
    "W picks parts by rules, all of which must hold (omit a rule to leave it open; {} means every part):",
    '{"name":"text in the part name, case ignored, or /regex/", "group":"text in the name of a sub-assembly that holds the part", "kind":"hardware|purchased|made", "material":"text in the material name, or none", "minSize":mm, "maxSize":mm}',
    "Sizes are the largest dimension of a part. Use name patterns that the listed names show; very large assemblies list only some parts.",
    "If the request cannot be done with these actions (moving or mating parts, changing a part's shape), say so in the note and give no actions.",
    "",
    `Materials: ${materials.join(", ")}.`,
  ].join("\n");
}

/** The JSON object in Claude's answer, checked. Throws with a message for the user if the answer is not usable. */
export function parseAsmReply(text: string): AsmReply {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Claude's answer held no actions");
  const j = JSON.parse(text.slice(start, end + 1));
  const actions: AsmAction[] = [];
  const DOS = ["hide", "show", "only", "showAll", "select", "material", "finish", "color", "delete", "count", "mass"];
  for (const a of Array.isArray(j.actions) ? j.actions : []) {
    if (!a || !DOS.includes(a.do)) throw new Error(`Claude asked for an action Mill does not have: ${JSON.stringify(a?.do)}`);
    if (a.do !== "showAll" && (typeof a.where !== "object" || a.where === null)) a.where = {};
    actions.push(a as AsmAction);
  }
  return { note: String(j.note ?? ""), actions };
}

/** A test of a part against a rule set. `groupNames` gives the names of the sub-assemblies that hold a placement. */
export function matcher(w: Where): (p: PartFacts, groupNames: () => string[]) => boolean {
  const text = (t: string | undefined): ((s: string) => boolean) | null => {
    if (!t) return null;
    const m = /^\/(.+)\/([a-z]*)$/.exec(t);
    if (m) {
      const re = new RegExp(m[1], m[2].includes("i") ? m[2] : m[2] + "i");
      return (s) => re.test(s);
    }
    const low = t.toLowerCase();
    return (s) => s.toLowerCase().includes(low);
  };
  const name = text(w.name);
  const group = text(w.group);
  const material = w.material && w.material.toLowerCase() !== "none" ? text(w.material) : null;
  const noMaterial = w.material?.toLowerCase() === "none";
  return (p, groupNames) => {
    if (name && !name(p.name)) return false;
    if (w.kind && p.kind !== w.kind) return false;
    if (noMaterial && p.material) return false;
    if (material && !(p.material && material(p.material))) return false;
    const big = p.size ? Math.max(...p.size) : null;
    if (w.minSize !== undefined && !(big !== null && big >= w.minSize)) return false;
    if (w.maxSize !== undefined && !(big !== null && big <= w.maxSize)) return false;
    if (group && !groupNames().some(group)) return false;
    return true;
  };
}
