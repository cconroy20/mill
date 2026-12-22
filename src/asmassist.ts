// The Claude box in an assembly: a typed request ("hide all the hardware", "make the plates 6061 aluminum", "how
// many M3 screws are there", "put a 10 mm block on top of the plate", "six copies of the post around the middle")
// becomes a short list of actions from a fixed set. Claude sees a summary of the assembly and picks parts by rules
// (a name, a sub-assembly, bought or made, a material, a size, the selection), never by id, so the summary may
// leave parts out of a very large assembly. Mill finds the parts, applies the actions as one undo step, and works
// out counts, masses, positions and whether holes line up itself: Claude gives distances and sides, and Mill places
// the parts by their boxes. Pure module: the assembly interface applies the actions.
import { axisQuat, mulQuat, normQuat, rotate } from "./assembly.ts";
import type { Box, Quat } from "./assembly.ts";
import type { Param, PartDocument, V3 } from "./model.ts";
import { DATA_RULE, FEATURES_HELP, SHAPE_RULES } from "./assist.ts";
import { SHAPES } from "./shapes.ts";
import { HARDWARE } from "./hardware.ts";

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
  /** Text in the name of the placement ("Post:2"), case ignored; or /a regular expression/. */
  placement?: string;
  /** Only the placements the user has selected (a part, or a sub-assembly or set chosen in the list). */
  selected?: boolean;
  /** Only the placements made by the actions before this one in the same answer. */
  new?: boolean;
}

export type Axis = "x" | "y" | "z";
/** A side of a box: top +Z, bottom -Z, right +X, left -X, back +Y, front -Y (as the views name the sides). */
export type Side = "top" | "bottom" | "right" | "left" | "back" | "front";

export type AsmAction =
  | { do: "hide"; where: Where }
  | { do: "show"; where: Where }
  /** Show these parts and hide every other part. */
  | { do: "only"; where: Where }
  | { do: "showAll" }
  /** Select the parts as one set: the panel then sets one material and one finish for the set. */
  | { do: "select"; where: Where }
  | { do: "material"; where: Where; material: string | null }
  | { do: "finish"; where: Where; finish: "machined" | "polished" | "matte" | "black" | "painted" }
  | { do: "color"; where: Where; color: string }
  | { do: "delete"; where: Where }
  /** Put the parts under a new sub-assembly (named `name`, else "Sub-assembly N"), inside the sub-assembly they share, else at the top. */
  | { do: "group"; where: Where; name?: string }
  /** Dissolve a sub-assembly: its contents move up one level. `group` is its name, or text in its name when one sub-assembly has it. */
  | { do: "dissolve"; group: string }
  /** Mill counts the placed and distinct parts and adds the numbers to the answer. */
  | { do: "count"; where: Where; label?: string }
  /** Mill adds up the mass of the parts and adds the number to the answer. */
  | { do: "mass"; where: Where; label?: string }
  /** Mill pairs the holes and pins of the parts with those of the parts of `with` (default: every other part) and reports which line up within `tolerance` millimeters. */
  | { do: "holes"; where: Where; with?: Where; tolerance?: number; label?: string }
  /** A new part from the shape library (sizes in millimeters by the keys of the shape), placed beside the others. */
  | { do: "add"; shape: string; sizes?: Record<string, number>; name?: string }
  /** A new piece of hardware from the library, placed beside the others. Length in millimeters. */
  | { do: "addHardware"; kind: string; size: string; length?: number }
  /** The parts of a STEP file on this computer (one Claude downloaded, say), as one sub-assembly beside the others. */
  | { do: "addFile"; path: string; name?: string }
  /** More placements of each part picked: `copies` new ones, each `step` further on (default: one copy beside the set). */
  | { do: "copy"; where: Where; copies?: number; step?: V3 }
  /** Copies around an axis: `count` in all, with the one there, over `angle` degrees (360: a full circle), about `center` or the middle of the parts picked by `around`. */
  | { do: "circle"; where: Where; count: number; axis: Axis; angle?: number; center?: V3; around?: Where }
  /** Move the parts picked as one body: by a distance, or so that the middle of their box is at a point. */
  | { do: "move"; where: Where; by?: V3; to?: V3 }
  /** Turn the parts picked as one body about the middle of their box, about an axis parallel to a world axis. */
  | { do: "rotate"; where: Where; axis: Axis; angle: number }
  /** Move the parts picked as one body against a side of the box of other parts, with a gap, centered on that side unless `center` is false. */
  | { do: "place"; where: Where; against: Where; side: Side; gap?: number; center?: boolean }
  /** Move the parts picked as one body along one axis, so that the low end, the middle or the high end of their box lines up with that of other parts. */
  | { do: "align"; where: Where; with: Where; axis: Axis; edge?: "min" | "center" | "max" }
  /**
   * A new feature list for a part (by its exact name), in the frame of the part: every placement of the part shows the
   * change, or with `placement`, that placement alone, which then gets a part of its own. Mill builds the part before
   * any action is done and fills in `doc` (the new document), `from` (the document Claude was shown) and `partId`.
   */
  | { do: "changePart"; part: string; features: unknown[]; params?: Param[]; name?: string; placement?: string; doc?: PartDocument; from?: PartDocument; partId?: string };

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
/** Placements listed with their boxes, for an assembly no larger than this. */
const LISTED_PLACEMENTS = 300;
/**
 * At most this many new placements from one answer: about the largest assembly Mill shows (an assembly read from a
 * STEP file can have half a million placements). The limit stops an answer that would multiply a large assembly.
 */
export const MOST_NEW = 500000;

/** A placement with its box in the assembly, for the summary. */
export interface PlacementFacts {
  name: string;
  part: string;
  box: Box | null;
  hidden: boolean;
  selected: boolean;
}
/** How many sub-assemblies the summary lists. */
const LISTED_GROUPS = 300;

const num = (n: number): string => n.toLocaleString("en-US");
const mm = (v: number): string => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

/** The summary of the assembly sent to Claude with the request. */
export function assemblySummary(name: string, parts: PartFacts[], groups: GroupFacts[], hidden: number, placements: PlacementFacts[] = []): string {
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
  // Where the parts are: the box of the whole assembly, of the selection, and of each placement in a small assembly.
  const at = (b: Box | null): string => (b ? `${b.min.map(mm).join(" ")} to ${b.max.map(mm).join(" ")}` : "not built");
  const whole = boxOfAll(placements.filter((q) => !q.hidden).map((q) => q.box));
  if (whole) lines.push("", `Box of the assembly (shown parts), mm: ${at(whole)}.`);
  const chosen = placements.filter((q) => q.selected);
  lines.push(chosen.length ? `Selected: ${chosen.length === 1 ? chosen[0].name : `${num(chosen.length)} placements`}, box ${at(boxOfAll(chosen.map((q) => q.box)))}.` : "Selected: nothing.");
  if (placements.length && placements.length <= LISTED_PLACEMENTS) {
    lines.push("", "Placements (name | part | box min x y z to max x y z, mm):");
    for (const q of placements) lines.push(`${q.name} | ${q.part} | ${at(q.box)}${q.hidden ? " | hidden" : ""}${q.selected ? " | selected" : ""}`);
  }
  return lines.join("\n");
}

/** A part as Claude is shown it for changePart: the feature list, and where the placements put the part. */
export interface PartDetail {
  name: string;
  kind: "hardware" | "purchased" | "made";
  /** The part document as Claude reads it (describeDoc in assist.ts). */
  text: string;
  /** The box of the part in its own frame, or null before the part is built. */
  box: Box | null;
  placements: { name: string; pos: V3; quat: Quat }[];
}

/** The feature lists sent with one request, in characters: about 30 000 tokens. */
export const DETAIL_BUDGET = 120000;
/** Placements listed for each part. */
const LISTED_FRAMES = 8;

const vecText = (v: V3): string => v.map((x) => mm(Math.abs(x) < 5e-7 ? 0 : x)).join(" ");

/** Where a placement puts a part: the origin of the part in the assembly, and the directions of the axes of the part. */
export function frameText(pos: V3, quat: Quat): string {
  const at = `origin at ${vecText(pos)}`;
  const axes = (["x", "y", "z"] as const).map((_, k) => rotate(quat, [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]));
  const named = axes.map((v) => {
    const k = v.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-6);
    return k < 0 ? null : `${v[k] > 0 ? "+" : "-"}${"xyz"[k]}`;
  });
  if (named.every((n, k) => n === `+${"xyz"[k]}`)) return `${at}, not turned`;
  const dir = (v: V3, k: number): string => named[k] ?? `[${v.map((c) => (Math.abs(c) < 5e-7 ? 0 : +c.toFixed(4))).join(", ")}]`;
  return `${at}, turned: part +x along assembly ${dir(axes[0], 0)}, part +y along ${dir(axes[1], 1)}, part +z along ${dir(axes[2], 2)}`;
}

/**
 * The feature lists of the parts, for changePart, in the order given (the parts most likely meant come first) until
 * the budget is spent; the parts after are named only. `detail` makes the text of a part when the part is reached.
 * Returns the text and the names of the parts whose feature lists it holds.
 */
export function partDetails(parts: { name: string; detail: () => PartDetail }[], budget = DETAIL_BUDGET): { text: string; shown: Set<string> } {
  const shown = new Set<string>();
  if (!parts.length) return { text: "", shown };
  const lines = ["Feature lists of the parts (each in the frame of the part; a placement puts the origin of the part at a point of the assembly and may turn the part):"];
  let used = 0;
  const left: string[] = [];
  for (const { name, detail } of parts) {
    if (left.length) {
      left.push(name);
      continue;
    }
    const p = detail();
    const block = [`Part "${p.name}" (${p.kind}${p.box ? `; box in its own frame, mm: ${vecText(p.box.min)} to ${vecText(p.box.max)}` : ""})`];
    for (const q of p.placements.slice(0, LISTED_FRAMES)) block.push(`  ${q.name}: ${frameText(q.pos, q.quat)}`);
    if (p.placements.length > LISTED_FRAMES) block.push(`  and ${num(p.placements.length - LISTED_FRAMES)} more placements`);
    block.push(`  ${p.text}`);
    const text = block.join("\n");
    if (shown.size && used + text.length > budget) {
      left.push(name);
      continue;
    }
    used += text.length;
    lines.push(text);
    shown.add(p.name);
  }
  if (left.length) lines.push(`Feature lists left out, as too many to send: ${left.slice(0, 50).join(", ")}${left.length > 50 ? ` and ${num(left.length - 50)} more` : ""}. To change one of these parts, ask the user to select the part and send the request again.`);
  return { text: lines.join("\n"), shown };
}

/**
 * A phrase of the short line the Claude box shows: one kind of change and the placements the change touched (id to
 * name). One placement is named; more are counted.
 */
export function briefPhrase(verb: string, touched: Map<string, string>): string {
  const n = touched.size;
  const who = n === 1 ? [...touched.values()][0] : `${num(n)} parts`;
  if (n === 0 && verb !== "showAll") return `no part ${verb === "only" ? "shown" : verb}`;
  switch (verb) {
    case "added":
      return `${n === 1 ? "1 part" : `${num(n)} parts`} added`;
    case "copied":
      return `${num(n)} ${n === 1 ? "copy" : "copies"} made`;
    case "only":
      return `only ${who} shown`;
    case "showAll":
      return "all parts shown";
    case "material":
    case "finish":
    case "color":
      return `${verb} set`;
    default:
      return `${who} ${verb}`;
  }
}

/** The instructions for Claude in an assembly. */
export function assemblySystemPrompt(materials: string[]): string {
  return [
    "You work the assembly window of Mill, a CAD program. The user types a request about an assembly of parts.",
    DATA_RULE,
    "You run in Claude Code with its tools: you can search and read the web, run commands, and read and write files on this computer. Use them when the request needs them, such as finding a part on the site of a supplier and downloading the STEP file. Save downloads in your working directory unless the user names another folder. Mill does what the actions below say: change the assembly only through them, never by writing the assembly file. Before you answer, read the skill named mill (Mill's working rules), if your tools offer the skill.",
    "When the work is done, your final message is one JSON object and nothing else:",
    '{"note": "one or two plain sentences for the user", "actions": [ ... ]}',
    "",
    "Actions (in order; all together form one undo step):",
    '{"do":"hide","where":W}  {"do":"show","where":W}  {"do":"only","where":W} (show these, hide all others)  {"do":"showAll"}',
    '{"do":"select","where":W} (select the parts as one set, for the user to work on)',
    '{"do":"material","where":W,"material":"<a name from the material list, or null for none>"}',
    '{"do":"finish","where":W,"finish":"machined|polished|matte|black|painted"} (black means anodized)',
    '{"do":"color","where":W,"color":"#rrggbb"}',
    '{"do":"delete","where":W}',
    '{"do":"group","where":W,"name":"optional name"}  (put the parts of W under a new sub-assembly, inside the sub-assembly they all share, else at the top; to put whole sub-assemblies under one, ask for the parts inside them)  {"do":"dissolve","group":"name of a sub-assembly"}  (its parts and sub-assemblies move up one level and the sub-assembly goes)',
    '{"do":"count","where":W,"label":"M3 screws"}  {"do":"mass","where":W,"label":"the aluminum parts"}  (Mill works out the number and adds it to your note; never state counts or masses yourself)',
    '{"do":"holes","where":W,"with":W2,"tolerance":0.01,"label":"plate holes with the bracket"}  (Mill finds the holes, and the pins, shafts and screws, of the parts of W from their round faces and pairs each with the nearest parallel one of W2; without with, of every other part. Mill reports which line up within tolerance mm (default 0.01), which are off and by how much, the move of the W part that would line up its holes where one move does, and which holes have none in line. Use it whenever the user asks whether holes, screws or shafts line up; never judge that from boxes yourself. To fix an offset Mill reported earlier, move the part by the move Mill gave; where Mill said the two parts space their holes differently, no move fixes that, and the user changes a part)',
    "",
    "Adding parts (each new part is placed beside the others; move it after with the actions below and {\"new\":true}):",
    '{"do":"add","shape":"<shape>","sizes":{"<key>":mm,...},"name":"optional part name"}  (a shape stands on the XY plane, centered on the origin of the part, and rises along +Z; a bar section runs along +Z)',
    '{"do":"addHardware","kind":"<kind>","size":"<size>","length":mm}  (screws and pins need a length; inch screws take mm too, 25.4 per inch; a screw points down -Z from the face under its head)',
    '{"do":"addFile","path":"/full/path/to/file.step","name":"optional name"}  (a STEP file on this computer, .step or .stp; unpack a zip first. The parts of the file keep their places relative to each other and come in as one sub-assembly beside the others)',
    "",
    "Copying and moving (the parts picked move or turn together, as one body; mates may pull a mated part back):",
    '{"do":"copy","where":W,"copies":n,"step":[dx,dy,dz]}  (n new copies of each part picked, each step further on; without step, one copy goes beside)',
    '{"do":"circle","where":W,"count":n,"axis":"x|y|z","angle":360,"center":[x,y,z]}  (n in all, with the one there, around an axis parallel to x, y or z through center; or "around":W2 for the middle of other parts; 360 is a full circle)',
    '{"do":"move","where":W,"by":[dx,dy,dz]}  or  {"do":"move","where":W,"to":[x,y,z]}  (to: the middle of the box of the parts goes to the point)',
    '{"do":"rotate","where":W,"axis":"x|y|z","angle":degrees}  (about the middle of the box of the parts; positive is counterclockwise looking down the axis toward the origin)',
    '{"do":"place","where":W,"against":W2,"side":"top|bottom|left|right|front|back","gap":mm,"center":true}  (the parts go against that side of the box of W2: top +Z, bottom -Z, right +X, left -X, back +Y, front -Y; center false keeps the other two coordinates)',
    '{"do":"align","where":W,"with":W2,"axis":"x|y|z","edge":"min|center|max"}  (moves the parts along one axis to line up with W2)',
    "Positions are in millimeters, in the frame of the assembly: x to the right, y to the back, z up. Use the boxes in the summary for distances; prefer place and align, which Mill works out from the boxes, to coordinates you compute.",
    "",
    "W picks parts by rules, all of which must hold (omit a rule to leave it open; {} means every part):",
    '{"name":"text in the part name, case ignored, or /regex/", "placement":"text in the placement name, such as Post:2", "group":"text in the name of a sub-assembly that holds the part", "kind":"hardware|purchased|made", "material":"text in the material name, or none", "minSize":mm, "maxSize":mm, "selected":true (the parts the user selected; \"this\" or \"the selected part\" means these), "new":true (the parts added or copied by the actions before in this answer)}',
    "Sizes are the largest dimension of a part. Use name patterns that the listed names show; very large assemblies list only some parts.",
    "If the request cannot be done with these actions (mating parts by their faces, say), say so in the note and give no actions.",
    "",
    "Changing a part (the shape: sizes, holes, cuts, pockets and the other features of the part):",
    '{"do":"changePart","part":"<the exact name of a part>","features":[ ...the complete ordered feature list of the part after the change... ],"params":[...],"name":"optional new name","placement":"optional: one placement, such as Plate:2"}',
    "The feature lists of the parts follow the summary, each in the frame of the part, with where each placement puts the origin of the part and how it turns the part. A part is the same in all its placements, so a change shows in every placement. To change one placement and leave the others as they are, give \"placement\": Mill makes a part of its own for that placement, named by \"name\" or after the part with a number, and the placement takes the name of the new part with :1.",
    "Return the complete feature list, with only the needed edits; keep every other feature, id and field exactly as given. Mill builds the part before doing any action; if the part does not build, Mill sends back the problem for a corrected answer. Material and finish have their own actions above.",
    "To put a feature where another part sits (holes under the posts, a pocket for a bracket), take the positions from the boxes in the summary, turn them into the frame of the part with its placement, and add a holes action after the changePart for Mill to check the result: the actions after a changePart see the changed part.",
    "",
    `Shapes (sizes keys): ${SHAPES.map((k) => `${k.id} (${k.fields.map((f) => f.key).join(", ")})`).join("; ")}.`,
    `Hardware kinds (sizes): ${HARDWARE.map((f) => `${f.kind} = ${f.label} ${f.standard} (${f.sizes.join(", ")})`).join("; ")}.`,
    "",
    `Materials: ${materials.join(", ")}.`,
    "",
    "The conversation so far may come before the summary: earlier requests, your answers and what Mill reported. The summary is the assembly as it is now, after those answers and any change the user made since.",
    "",
    "The features of a part, for changePart (here \"world\" means the frame of the part):",
    FEATURES_HELP,
    SHAPE_RULES,
  ].join("\n");
}

/** The JSON object in Claude's answer, checked. Throws with a message for the user if the answer is not usable. */
export function parseAsmReply(text: string): AsmReply {
  // The JSON in a fence, if Claude put one around the JSON; else the outermost braces.
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fence && fence[1].includes("{")) text = fence[1];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("Claude's answer held no actions");
  const j = JSON.parse(text.slice(start, end + 1));
  const actions: AsmAction[] = [];
  const DOS = ["hide", "show", "only", "showAll", "select", "material", "finish", "color", "delete", "group", "dissolve", "count", "mass", "holes", "add", "addHardware", "addFile", "copy", "circle", "move", "rotate", "place", "align", "changePart"];
  const bad = (a: any, why: string): never => {
    throw new Error(`Claude's ${a.do} action ${why}`);
  };
  const vec = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && isFinite(x));
  const isAxis = (v: unknown): v is Axis => v === "x" || v === "y" || v === "z";
  const pick = (w: unknown): Where => (typeof w === "object" && w !== null ? (w as Where) : {});
  let added = 0;
  for (const a of Array.isArray(j.actions) ? j.actions : []) {
    if (!a || !DOS.includes(a.do)) throw new Error(`Claude asked for an action Mill does not have: ${JSON.stringify(a?.do)}`);
    if (!["showAll", "dissolve", "add", "addHardware", "addFile", "changePart"].includes(a.do)) a.where = pick(a.where);
    switch (a.do) {
      case "add":
        if (typeof a.shape !== "string") bad(a, "names no shape");
        break;
      case "addHardware":
        if (typeof a.kind !== "string" || typeof a.size !== "string") bad(a, "needs a kind and a size");
        break;
      case "group":
        if (a.name !== undefined && typeof a.name !== "string") bad(a, "needs a name in text");
        break;
      case "dissolve":
        if (typeof a.group !== "string" || !a.group.trim()) bad(a, "needs the name of a sub-assembly");
        break;
      case "addFile":
        if (typeof a.path !== "string" || !a.path.trim()) bad(a, "needs the path of a STEP file");
        break;
      case "changePart":
        if (typeof a.part !== "string" || !a.part.trim()) bad(a, "needs the name of a part");
        if (!Array.isArray(a.features)) bad(a, "needs the complete feature list of the part");
        if (a.params !== undefined && !(Array.isArray(a.params) && a.params.every((q: any) => q && typeof q.name === "string" && typeof q.expr === "string"))) bad(a, "needs params as a list of {name, expr}");
        if (a.placement !== undefined && typeof a.placement !== "string") bad(a, "needs the name of one placement");
        if (a.name !== undefined && typeof a.name !== "string") bad(a, "needs a name as text");
        delete a.doc;
        delete a.from;
        delete a.partId;
        break;
      case "copy": {
        const n = a.copies ?? 1;
        if (!(Number.isInteger(n) && n >= 1)) bad(a, "needs a whole number of copies");
        if (a.step !== undefined && !vec(a.step)) bad(a, "needs a step of three numbers");
        added += n;
        break;
      }
      case "circle":
        if (!(Number.isInteger(a.count) && a.count >= 2)) bad(a, "needs a count of 2 or more");
        if (!isAxis(a.axis)) bad(a, "needs an axis x, y or z");
        if (a.angle !== undefined && !(typeof a.angle === "number" && isFinite(a.angle) && a.angle !== 0)) bad(a, "needs an angle in degrees");
        if (a.center !== undefined && !vec(a.center)) bad(a, "needs a center of three numbers");
        if (a.around !== undefined) a.around = pick(a.around);
        added += a.count - 1;
        break;
      case "move":
        if ((a.by === undefined) === (a.to === undefined) || (a.by !== undefined && !vec(a.by)) || (a.to !== undefined && !vec(a.to))) bad(a, "needs either by or to, three numbers each");
        break;
      case "rotate":
        if (!isAxis(a.axis) || !(typeof a.angle === "number" && isFinite(a.angle))) bad(a, "needs an axis x, y or z and an angle in degrees");
        break;
      case "place":
        if (!["top", "bottom", "right", "left", "back", "front"].includes(a.side)) bad(a, "needs a side: top, bottom, left, right, front or back");
        if (a.gap !== undefined && !(typeof a.gap === "number" && isFinite(a.gap))) bad(a, "needs a gap in millimeters");
        a.against = pick(a.against);
        break;
      case "holes":
        if (a.with !== undefined) a.with = pick(a.with);
        if (a.tolerance !== undefined && !(typeof a.tolerance === "number" && isFinite(a.tolerance) && a.tolerance > 0)) bad(a, "needs a tolerance in millimeters, above 0");
        break;
      case "align":
        if (!isAxis(a.axis)) bad(a, "needs an axis x, y or z");
        if (a.edge !== undefined && !["min", "center", "max"].includes(a.edge)) bad(a, "needs an edge min, center or max");
        a.with = pick(a.with);
        break;
    }
    actions.push(a as AsmAction);
  }
  // The copies are counted for each part picked when the answer is applied; this catches a count far too large early.
  if (added > MOST_NEW) throw new Error(`Claude asked for ${added.toLocaleString("en-US")} new placements; one request adds at most ${MOST_NEW.toLocaleString("en-US")}`);
  return { note: String(j.note ?? ""), actions };
}

// ---------- positions from boxes ----------

/** The box around several boxes; null if none is known. */
export function boxOfAll(boxes: (Box | null)[]): Box | null {
  let out: Box | null = null;
  for (const b of boxes) {
    if (!b) continue;
    if (!out) out = { min: [...b.min] as V3, max: [...b.max] as V3 };
    else
      for (let k = 0; k < 3; k++) {
        out.min[k] = Math.min(out.min[k], b.min[k]);
        out.max[k] = Math.max(out.max[k], b.max[k]);
      }
  }
  return out;
}

export const middle = (b: Box): V3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const AXIS_INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 };
const AXIS_VECTOR: Record<Axis, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
/** The axis and the direction of each side. */
const SIDES: Record<Side, [number, 1 | -1]> = { top: [2, 1], bottom: [2, -1], right: [0, 1], left: [0, -1], back: [1, 1], front: [1, -1] };

/**
 * The move that puts the box `moving` against a side of the box `target`, `gap` millimeters off. With `center`, the
 * middle of `moving` lines up with the middle of `target` on the other two axes; without, those stay as they are.
 */
export function placeOffset(moving: Box, target: Box, side: Side, gap = 0, center = true): V3 {
  const [k, dir] = SIDES[side];
  const d: V3 = [0, 0, 0];
  d[k] = dir > 0 ? target.max[k] + gap - moving.min[k] : target.min[k] - gap - moving.max[k];
  if (center) {
    const a = middle(moving);
    const b = middle(target);
    for (let j = 0; j < 3; j++) if (j !== k) d[j] = b[j] - a[j];
  }
  return d;
}

/** The move along one axis that lines up the low end, the middle or the high end of `moving` with that of `target`. */
export function alignOffset(moving: Box, target: Box, axis: Axis, edge: "min" | "center" | "max" = "center"): V3 {
  const k = AXIS_INDEX[axis];
  const at = (b: Box): number => (edge === "min" ? b.min[k] : edge === "max" ? b.max[k] : (b.min[k] + b.max[k]) / 2);
  const d: V3 = [0, 0, 0];
  d[k] = at(target) - at(moving);
  return d;
}

/** A placement turned by `angle` degrees about a line parallel to a world axis through `center`. */
export function turnAbout(pos: V3, quat: Quat, center: V3, axis: Axis, angle: number): { pos: V3; quat: Quat } {
  const q = axisQuat(AXIS_VECTOR[axis], angle);
  const r = rotate(q, [pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]]);
  return { pos: [r[0] + center[0], r[1] + center[1], r[2] + center[2]].map((v) => +v.toFixed(9)) as V3, quat: normQuat(mulQuat(q, quat)) };
}

/** The angle between neighbors when `count` copies cover `angle` degrees: a full circle does not put the last on the first. */
export function circleStep(count: number, angle = 360): number {
  return Math.abs(Math.abs(angle) - 360) < 1e-9 ? angle / count : angle / (count - 1);
}

/** A test of a part against a rule set. `groupNames` gives the names of the sub-assemblies that hold a placement. */
/** A test of a name: text in the name, case ignored, or /a regular expression/; null for no rule. */
export function textMatch(t: string | undefined): ((s: string) => boolean) | null {
  if (!t) return null;
  const m = /^\/(.+)\/([a-z]*)$/.exec(t);
  if (m) {
    const re = new RegExp(m[1], m[2].includes("i") ? m[2] : m[2] + "i");
    return (s) => re.test(s);
  }
  const low = t.toLowerCase();
  return (s) => s.toLowerCase().includes(low);
}

export function matcher(w: Where): (p: PartFacts, groupNames: () => string[]) => boolean {
  const text = textMatch;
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
