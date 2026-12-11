// The sheet metal check: what a shop would stop at in the model of a sheet metal part. Pure geometry on the model.
//
// The shop limits default to Protolabs' published values (see sheetlimits.ts); each can be overridden in the limits.
import type { Profile, V2 } from "./model.ts";
import { builtShapes, profileDepths, profileOutline } from "./model.ts";
import { inPanel, loopsOf, stripRect } from "./sheetmodel.ts";
import type { SBend, SheetModel, SPanel } from "./sheetmodel.ts";
import { protolabsEdge, protolabsReach } from "./sheetlimits.ts";

export interface SheetLimits {
  /** The shortest straight flange (mm) the shop bends. Absent: k t + r from Protolabs' table, per bend. */
  minFlange?: number;
  /** The least distance (mm) from the edge of a hole to the bend tangent line. Absent: k t + r from Protolabs' table, per bend. */
  holeToBend?: number;
  /** The narrowest hole (mm). Absent: the thickness of the sheet. */
  minHole?: number;
  /** The least distance (mm) from the edge of a hole to the edge of the sheet. Absent: 1.574 mm for a sheet up to 0.914 mm thick, 3.175 mm for a thicker one. */
  holeToEdge?: number;
}

export interface SheetIssue {
  kind: "flange" | "hole" | "overlap" | "size" | "edge";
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

/** The narrowest width of an outline: the least distance between two parallel lines that hold it. */
function narrowest(outline: V2[]): number {
  let best = Infinity;
  for (let d = 0; d < 180; d += 1) {
    const c = Math.cos((d * Math.PI) / 180);
    const s = Math.sin((d * Math.PI) / 180);
    const v = outline.map((q) => q[0] * c + q[1] * s);
    best = Math.min(best, Math.max(...v) - Math.min(...v));
  }
  return best;
}

/** The distance from a point to a segment. */
function toSegment(q: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const u = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(q[0] - a[0] - u * dx, q[1] - a[1] - u * dy);
}

/** The checks of the model. Names map the id of a feature to its name; material is the name of the material of the part. */
export function checkModel(m: SheetModel, limits: SheetLimits, names: (id: string) => string, material?: string): SheetIssue[] {
  const issues: SheetIssue[] = [];
  const t = m.set.t;
  const round = (v: number): number => Math.round(v * 100) / 100;
  const radius = (b: SBend): number => b.r ?? m.set.r;
  for (const b of m.bends) {
    // A hem folds flat on itself, and has no flange length of the table.
    if (!b.flange || b.r !== undefined) continue;
    const need = limits.minFlange ?? protolabsReach(t, radius(b), material);
    if (b.flange.wall < need - 1e-9) {
      const f = owner(b.id);
      issues.push({ kind: "flange", feature: f, text: `${names(f)} is ${round(b.flange.wall)} mm long past its bend, less than the shortest flange of ${round(need)} mm` });
    }
  }
  const all = holes(m);
  for (const h of all) {
    const who = names(h.owner.startsWith("cut") ? h.owner : owner(h.owner) || h.owner);
    for (const b of m.bends) {
      const d = Math.min(...h.outline.map((q) => toStrip(b, q)));
      const need = limits.holeToBend ?? protolabsReach(t, radius(b), material);
      if (d < need - 1e-9) {
        const f = owner(b.id);
        issues.push({ kind: "hole", feature: f, text: `A hole of ${who} is ${round(d)} mm from the bend of ${names(f)}, less than ${round(need)} mm` });
      }
    }
    const width = narrowest(h.outline);
    const least = limits.minHole ?? t;
    if (width < least - 1e-6) issues.push({ kind: "size", text: `A hole of ${who} is ${round(width)} mm across, narrower than ${round(least)} mm` });
    // The edge of the sheet: the outer outline of the panel that holds the hole, where it is not a bend.
    const pn = m.panels.find((p) => inPanel(p, h.outline[0]));
    if (pn) {
      const shapes = builtShapes(pn.shapes).shapes.map((q) => q.profile as Profile);
      const depth = profileDepths(shapes);
      let near = Infinity;
      shapes.forEach((p, i) => {
        if (depth[i] % 2 === 1) return;
        const lp = profileOutline(p, 96);
        for (let k = 0; k < lp.length; k++) {
          const a = lp[k];
          const c = lp[(k + 1) % lp.length];
          const mid: V2 = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
          if (m.bends.some((bd) => toStrip(bd, mid) < 1e-3 * (1 + t))) continue;
          for (const q of h.outline) near = Math.min(near, toSegment(q, a, c));
        }
      });
      const need = limits.holeToEdge ?? protolabsEdge(t);
      if (near < need - 1e-9) issues.push({ kind: "edge", text: `A hole of ${who} is ${round(near)} mm from the edge of the sheet, less than ${round(need)} mm` });
    }
  }
  // Parts that overlap in the flat: each panel and each bend strip against the others.
  const parts: { id: string; pn: SPanel }[] = [
    ...m.panels.map((pn) => ({ id: pn.id, pn })),
    ...m.bends.map((b) => ({ id: b.id, pn: { id: b.id, shapes: b.miter?.length && b.mask ? b.mask.shapes : [stripRect(b)], clips: [] } as SPanel })),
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
