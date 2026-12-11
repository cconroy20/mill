// The sheet metal check: what a shop would stop at in the model of a sheet metal part. Pure geometry on the model.
//
// The checks that depend on a shop's limits run only where a limit is set. No limit has a default: shops differ, and
// a number without a source would only look like a standard.
import type { Profile, V2 } from "./model.ts";
import { builtShapes, profileDepths, profileOutline } from "./model.ts";
import { inPanel, loopsOf, stripRect } from "./sheetmodel.ts";
import type { SBend, SheetModel, SPanel } from "./sheetmodel.ts";

export interface SheetLimits {
  /** The shortest straight flange (mm) the shop bends. Absent: not checked. */
  minFlange?: number;
  /** The least distance (mm) from the edge of a hole to a bend. Absent: not checked. */
  holeToBend?: number;
}

export interface SheetIssue {
  kind: "flange" | "hole" | "overlap";
  /** The id of the feature the issue belongs to, where there is one (the first part of the id of a bend or a panel). */
  feature?: string;
  text: string;
}

const owner = (id: string): string => id.slice(0, id.lastIndexOf("."));

/** The distance from a point to the rectangle of a bend strip (0 inside). */
function toStrip(b: SBend, q: V2): number {
  const l: V2 = [-b.m[1], b.m[0]];
  const z = (q[0] - b.p[0]) * b.m[0] + (q[1] - b.p[1]) * b.m[1];
  const s = (q[0] - b.p[0]) * l[0] + (q[1] - b.p[1]) * l[1];
  return Math.hypot(Math.max(0, -z, z - b.len), Math.max(0, b.s0 - s, s - b.s1));
}

/** The holes of the flat: the cuts and the loops inside the shapes of a panel, each as an outline in the flat. */
function holes(m: SheetModel): { owner: string; outline: V2[] }[] {
  const out: { owner: string; outline: V2[] }[] = [];
  m.cuts.forEach((c, i) => {
    for (const lp of loopsOf(c)) out.push({ owner: `cut ${i + 1}`, outline: lp });
  });
  for (const pn of m.panels) {
    const shapes = builtShapes(pn.shapes).shapes.map((b) => b.profile as Profile);
    const depth = profileDepths(shapes);
    shapes.forEach((p, i) => {
      if (depth[i] % 2 === 1) out.push({ owner: pn.id, outline: profileOutline(p, 96) });
    });
  }
  return out;
}

/** Points of the flat sheet on a grid, for the overlap test. */
function grid(pn: SPanel, n: number): V2[] {
  const pts = loopsOf(pn.shapes).flat();
  if (!pts.length) return [];
  const x0 = Math.min(...pts.map((q) => q[0]));
  const x1 = Math.max(...pts.map((q) => q[0]));
  const y0 = Math.min(...pts.map((q) => q[1]));
  const y1 = Math.max(...pts.map((q) => q[1]));
  const out: V2[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push([x0 + ((i + 0.5) * (x1 - x0)) / n, y0 + ((j + 0.5) * (y1 - y0)) / n]);
  return out.filter((q) => inPanel(pn, q));
}

/** The checks of the model. Names map the id of a feature to its name. */
export function checkModel(m: SheetModel, limits: SheetLimits, names: (id: string) => string): SheetIssue[] {
  const issues: SheetIssue[] = [];
  if (limits.minFlange !== undefined) {
    for (const b of m.bends) {
      if (b.flange && b.flange.wall < limits.minFlange) {
        const f = owner(b.id);
        issues.push({ kind: "flange", feature: f, text: `${names(f)} is ${Math.round(b.flange.wall * 100) / 100} mm long past its bend, less than the shortest flange of ${limits.minFlange} mm` });
      }
    }
  }
  if (limits.holeToBend !== undefined) {
    for (const h of holes(m)) {
      for (const b of m.bends) {
        const d = Math.min(...h.outline.map((q) => toStrip(b, q)));
        if (d < limits.holeToBend - 1e-9) {
          const f = owner(b.id);
          issues.push({ kind: "hole", feature: f, text: `A hole of ${names(h.owner.startsWith("cut") ? h.owner : owner(h.owner) || h.owner)} is ${Math.round(d * 100) / 100} mm from the bend of ${names(f)}, less than ${limits.holeToBend} mm` });
        }
      }
    }
  }
  // Parts that overlap in the flat: each panel and each bend strip against the others.
  const parts: { id: string; pn: SPanel }[] = [
    ...m.panels.map((pn) => ({ id: pn.id, pn })),
    ...m.bends.map((b) => ({ id: b.id, pn: { id: b.id, shapes: [stripRect(b)], clips: b.mask ? [] : [] } as SPanel })),
  ];
  const seen = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const pts = grid(parts[i].pn, 24);
    for (let j = i + 1; j < parts.length; j++) {
      const a = owner(parts[i].id);
      const b = owner(parts[j].id);
      if (a === b || seen.has(`${a}|${b}`)) continue;
      if (pts.some((q) => inPanel(parts[j].pn, q))) {
        seen.add(`${a}|${b}`);
        issues.push({ kind: "overlap", feature: b, text: `${names(a)} and ${names(b)} overlap in the flat sheet. Add a Corner or shorten a flange` });
      }
    }
  }
  return issues;
}
