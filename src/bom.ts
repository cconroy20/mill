// Bill of materials of an assembly: one row per distinct part, with the count, the material, the magnetism of the material and the mass.
import type { AsmPart, AssemblyDocument } from "./assembly.ts";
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
  /** Mass of one part in grams, or null if the part has no material or no solid. */
  each: number | null;
  total: number | null;
  source: string;
  /** A bought part: "hardware" (a screw, an insert), "yes" (another bought part, such as a rail), or "" for a part made for the assembly. */
  purchased: "" | "hardware" | "yes";
}

/** `volumeOf` gives the volume of a part in mm^3. Hidden placements count: they are still in the assembly. */
export function billOfMaterials(asm: AssemblyDocument, volumeOf: (partId: string) => number | null | undefined, purchased: (part: AsmPart) => BomRow["purchased"] = (p) => (p.purchased ? (p.hardware ? "hardware" : "yes") : "")): BomRow[] {
  // Placements counted in one pass: a count per part by a sweep of the placements would grow as parts x placements.
  const counts = new Map<string, number>();
  for (const i of asm.instances) counts.set(i.part, (counts.get(i.part) ?? 0) + 1);
  const magnetism = new Map<string, Magnetism>();
  for (const m of ALL_MATERIALS) if (!magnetism.has(m.name)) magnetism.set(m.name, m.magnetic);
  return asm.parts
    .map((p) => {
      const count = counts.get(p.id) ?? 0;
      const vol = volumeOf(p.id);
      const each = p.doc.material && vol ? (vol / 1000) * p.doc.material.density : null;
      const magnetic: BomRow["magnetic"] = (p.doc.material && magnetism.get(p.doc.material.name)) ?? "";
      const number = p.doc.drawing?.number?.trim() || catalogNumber(p.name) || "";
      return { part: p.id, name: p.name, number, description: p.doc.description?.trim() ?? "", vendor: p.doc.vendor?.trim() ?? "", count, material: p.doc.material?.name ?? "", magnetic, each, total: each === null ? null : each * count, source: p.source ?? "", purchased: purchased(p) };
    })
    .filter((r) => r.count > 0);
}

const cell = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The bill as CSV text (masses in grams), with a total row. */
export function bomCSV(rows: BomRow[]): string {
  const g = (v: number | null) => (v === null ? "" : String(+v.toFixed(3)));
  const lines = [["Item", "Part", "Part number", "Description", "Vendor", "Quantity", "Purchased", "Material", "Magnetic", "Mass each (g)", "Mass total (g)", "File"].join(",")];
  rows.forEach((r, k) => lines.push([String(k + 1), cell(r.name), cell(r.number), cell(r.description), cell(r.vendor), String(r.count), r.purchased, cell(r.material), r.magnetic, g(r.each), g(r.total), cell(r.source)].join(",")));
  const known = rows.filter((r) => r.total !== null);
  lines.push(["", "Total", "", "", "", String(rows.reduce((s, r) => s + r.count, 0)), "", "", "", "", known.length ? g(known.reduce((s, r) => s + r.total!, 0)) : "", known.length < rows.length ? "parts with no material are left out of the mass" : ""].join(","));
  return lines.join("\n") + "\n";
}
