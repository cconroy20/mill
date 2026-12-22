// Bill of materials of an assembly: one row per distinct part, with the count, the material, the magnetism of the material and the mass.
// A part or a sub-assembly can be left out of the list (the setting `bom: false`): a reference part such as the
// structure the assembly mounts in, or a second position of a moving set drawn for the record. A part can also be
// listed with another part (`bomWith`): a piece of one bought item that its model splits into several solids, such as
// the turning ring of a rotary stage or the jacks of a circuit board. The piece then adds its mass to that line.
import type { AsmGroup, AsmInstance, AsmPart, AssemblyDocument } from "./assembly.ts";
import { ALL_MATERIALS } from "./materials.ts";
import { catalogNumber } from "./purchased.ts";
import type { Magnetism } from "./materials.ts";

export interface BomRow {
  part: string;
  name: string;
  /** The part number set on the part (its drawing number), else the catalog number in its name, else "". */
  number: string;
  description: string;
  vendor: string;
  count: number;
  material: string;
  /** Magnetism of the material from the library, or "" for no material or one outside the library. */
  magnetic: Magnetism | "";
  /** Mass of one part in grams, or null if the part has no material or no solid. With pieces listed with the part, the mass of the whole item. */
  each: number | null;
  total: number | null;
  source: string;
  /** A bought part: "hardware" (a screw, an insert), "yes" (another bought part, such as a rail), or "" for a part made for the assembly. */
  purchased: "" | "hardware" | "yes";
  /** The names of the parts listed with this one (pieces of the same item), if any. */
  pieces?: string[];
}

export interface BomOptions {
  /** Count every placement, each part on a line of its own: for a mass that includes the parts kept out of the list. */
  all?: boolean;
}

type Purchased = (part: AsmPart) => BomRow["purchased"];
const markedPurchased: Purchased = (p) => (p.purchased ? (p.hardware ? "hardware" : "yes") : "");

/** True if the group or a group that holds it is left out of the parts list. */
function groupOut(groups: Map<string, AsmGroup>, id: string | undefined): boolean {
  for (let k = 0; id !== undefined && k < 64; k++) {
    const g = groups.get(id);
    if (!g) return false;
    if (g.bom === false) return true;
    id = g.parent;
  }
  return false;
}

/** The placements that the parts list counts: those of parts and sub-assemblies not left out of the list. */
export function bomInstances(asm: AssemblyDocument, instances: AsmInstance[] = asm.instances): AsmInstance[] {
  const groups = new Map((asm.groups ?? []).map((g) => [g.id, g]));
  const out = new Set(asm.parts.filter((p) => p.bom === false).map((p) => p.id));
  return instances.filter((i) => !out.has(i.part) && !groupOut(groups, i.group));
}

/**
 * The part that the part `id` is listed with: the end of its chain of `bomWith`, or the part itself. A chain that
 * names a missing part or comes back on itself ends at the last part that is found.
 */
export function bomHost(byId: Map<string, AsmPart>, id: string): string {
  const seen = new Set([id]);
  let at = id;
  for (;;) {
    const next = byId.get(at)?.bomWith;
    if (next === undefined || !byId.has(next) || seen.has(next)) return at;
    seen.add(next);
    at = next;
  }
}

/** `volumeOf` gives the volume of a part in mm^3. Hidden placements count: they are still in the assembly. */
export function billOfMaterials(asm: AssemblyDocument, volumeOf: (partId: string) => number | null | undefined, purchased: Purchased = markedPurchased, opts: BomOptions = {}): BomRow[] {
  const instances = opts.all ? asm.instances : bomInstances(asm);
  // Placements counted in one pass: a count per part by a sweep of the placements would grow as parts x placements.
  const counts = new Map<string, number>();
  for (const i of instances) counts.set(i.part, (counts.get(i.part) ?? 0) + 1);
  const magnetism = new Map<string, Magnetism>();
  for (const m of ALL_MATERIALS) if (!magnetism.has(m.name)) magnetism.set(m.name, m.magnetic);
  const rows = asm.parts
    .map((p): BomRow => {
      const count = counts.get(p.id) ?? 0;
      const vol = volumeOf(p.id);
      const each = p.doc.material && vol ? (vol / 1000) * p.doc.material.density : null;
      const magnetic: BomRow["magnetic"] = (p.doc.material && magnetism.get(p.doc.material.name)) ?? "";
      const number = p.doc.drawing?.number?.trim() || catalogNumber(p.name) || "";
      return { part: p.id, name: p.name, number, description: p.doc.description?.trim() ?? "", vendor: p.doc.vendor?.trim() ?? "", count, material: p.doc.material?.name ?? "", magnetic, each, total: each === null ? null : each * count, source: p.source ?? "", purchased: purchased(p) };
    })
    .filter((r) => r.count > 0);
  if (opts.all) return rows;
  // Pieces listed with another part go into the line of that part, if that part is counted here; else they keep a line.
  const byId = new Map(asm.parts.map((p) => [p.id, p]));
  const rowOf = new Map(rows.map((r) => [r.part, r]));
  const merged = new Set<string>();
  for (const r of rows) {
    const host = rowOf.get(bomHost(byId, r.part));
    if (!host || host === r) continue;
    merged.add(r.part);
    (host.pieces ??= []).push(r.name);
    if (r.total !== null) host.total = (host.total ?? 0) + r.total;
  }
  for (const r of rows) if (r.pieces && r.total !== null) r.each = r.total / r.count;
  return rows.filter((r) => !merged.has(r.part));
}

const cell = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const grams = (v: number | null) => (v === null ? "" : String(+v.toFixed(3)));

/** The bill as CSV text (masses in grams), with a total row. */
export function bomCSV(rows: BomRow[]): string {
  const lines = [["Item", "Part", "Part number", "Description", "Vendor", "Quantity", "Purchased", "Material", "Magnetic", "Mass each (g)", "Mass total (g)", "File"].join(",")];
  rows.forEach((r, k) => lines.push([String(k + 1), cell(r.name), cell(r.number), cell(r.description), cell(r.vendor), String(r.count), r.purchased, cell(r.material), r.magnetic, grams(r.each), grams(r.total), cell(r.source)].join(",")));
  const known = rows.filter((r) => r.total !== null);
  lines.push(["", "Total", "", "", "", String(rows.reduce((s, r) => s + r.count, 0)), "", "", "", "", known.length ? grams(known.reduce((s, r) => s + r.total!, 0)) : "", known.length < rows.length ? "parts with no material are left out of the mass" : ""].join(","));
  return lines.join("\n") + "\n";
}

/** A line of the parts list by sub-assembly: a sub-assembly, with the lines inside it, or a part. */
export interface BomTreeLine {
  /** "1", "1.2", "1.2.3": the place of the line in the tree. */
  item: string;
  level: number;
  /** Placed this many times in the line above it (sub-assemblies of one name made of the same parts share a line). */
  qty: number;
  /** Placed this many times in the whole assembly: the quantity times those of the lines above. */
  total: number;
  group?: AsmGroup;
  row?: BomRow;
  /** Mass of one, in grams, or null if a part inside has no mass. */
  mass: number | null;
  children: BomTreeLine[];
}

/** "Camera rotator 3" and "Camera rotator 1" are copies of "Camera rotator"; other names stand as they are. */
const stem = (name: string) => name.replace(/\s*[\s_#-]\(?\d+\)?$/, "").trim() || name;

/**
 * The parts list by sub-assembly: the sub-assemblies at the top, each with its sub-assemblies and its own parts, then
 * the parts placed outside any sub-assembly. Sub-assemblies side by side that hold the same parts and whose names
 * differ at most in a number at the end ("Pod 1", "Pod 2") share one line with their count. Placements and
 * sub-assemblies left out of the parts list are left out here too; pieces listed with another part join its line.
 */
export function bomTree(asm: AssemblyDocument, volumeOf: (partId: string) => number | null | undefined, purchased: Purchased = markedPurchased): BomTreeLine[] {
  const counted = bomInstances(asm);
  const direct = new Map<string | undefined, AsmInstance[]>();
  for (const i of counted) {
    const list = direct.get(i.group);
    if (list) list.push(i);
    else direct.set(i.group, [i]);
  }
  const groups = (asm.groups ?? []).filter((g) => g.bom !== false);
  const byId = new Map(asm.parts.map((p) => [p.id, p]));
  const countedParts = new Set(counted.map((i) => i.part));
  const kids = new Map<string | undefined, AsmGroup[]>();
  for (const g of groups) {
    const list = kids.get(g.parent);
    if (list) list.push(g);
    else kids.set(g.parent, [g]);
  }
  // The signature of a sub-assembly: its parts and those of the sub-assemblies inside, for finding copies.
  const sigs = new Map<string, string>();
  const sig = (g: AsmGroup): string => {
    const known = sigs.get(g.id);
    if (known !== undefined) return known;
    sigs.set(g.id, "");
    const parts = (direct.get(g.id) ?? []).map((i) => i.part).sort().join(",");
    const inner = (kids.get(g.id) ?? []).map((k) => [k, sig(k)] as const).filter(([, t]) => t !== "").map(([k, t]) => `${stem(k.name)}{${t}}`).sort().join(";");
    const s = parts || inner ? `${parts}|${inner}` : "";
    sigs.set(g.id, s);
    return s;
  };
  const level = (parent: string | undefined, prefix: string, depth: number, times: number): BomTreeLine[] => {
    const lines: BomTreeLine[] = [];
    // Sub-assemblies first, copies together.
    const shared = new Map<string, { group: AsmGroup; count: number; names: Set<string> }>();
    for (const g of kids.get(parent) ?? []) {
      const s = sig(g);
      if (s === "") continue; // nothing counted inside
      const key = `${stem(g.name)}\u0000${s}`;
      const line = shared.get(key);
      if (line) {
        line.count++;
        line.names.add(g.name);
      } else shared.set(key, { group: g, count: 1, names: new Set([g.name]) });
    }
    for (const { group, count, names } of shared.values()) {
      const item = `${prefix}${lines.length + 1}`;
      const children = level(group.id, `${item}.`, depth + 1, times * count);
      const shown = names.size > 1 ? { ...group, name: stem(group.name) } : group;
      const mass = children.every((c) => c.mass !== null) ? children.reduce((s, c) => s + c.mass! * c.qty, 0) : null;
      lines.push({ item, level: depth, qty: count, total: times * count, group: shown, mass, children });
    }
    // Then the parts placed directly here.
    // A piece whose item is placed in another sub-assembly is counted there.
    const rows = billOfMaterials({ ...asm, instances: direct.get(parent) ?? [], groups: [] }, volumeOf, purchased).filter((r) => {
      const host = bomHost(byId, r.part);
      return host === r.part || !countedParts.has(host);
    });
    for (const r of rows) lines.push({ item: `${prefix}${lines.length + 1}`, level: depth, qty: r.count, total: times * r.count, row: r, mass: r.each, children: [] });
    return lines;
  };
  return level(undefined, "", 1, 1);
}

/** The parts list by sub-assembly as CSV text (masses in grams): one line per sub-assembly and per part, indented by the level. */
export function bomTreeCSV(tree: BomTreeLine[]): string {
  const lines = [["Item", "Level", "Name", "Part number", "Description", "Vendor", "Quantity", "Total quantity", "Purchased", "Material", "Mass each (g)", "Includes", "File"].join(",")];
  const walk = (list: BomTreeLine[]) => {
    for (const l of list) {
      const pad = "  ".repeat(l.level - 1);
      if (l.group) lines.push([l.item, String(l.level), cell(pad + l.group.name), cell(l.group.drawing?.number?.trim() ?? ""), "Sub-assembly", "", String(l.qty), String(l.total), "", "", grams(l.mass), "", ""].join(","));
      else if (l.row) {
        const r = l.row;
        lines.push([l.item, String(l.level), cell(pad + r.name), cell(r.number), cell(r.description), cell(r.vendor), String(l.qty), String(l.total), r.purchased, cell(r.material), grams(r.each), cell((r.pieces ?? []).join("; ")), cell(r.source)].join(","));
      }
      walk(l.children);
    }
  };
  walk(tree);
  return lines.join("\n") + "\n";
}
