// The flat pattern as a drawing sheet: the flat outline with its bend lines, each bend numbered, and a table of the bends
// (bend, direction, angle, inner radius). Pure geometry on the flat pattern; the sheet is a list of primitives in paper mm.
import type { SheetPrim } from "./dxf.ts";
import { SHEETS } from "./model.ts";
import type { V2 } from "./model.ts";
import type { FlatPattern } from "./sheetmetal.ts";
import { shiftPrim } from "./sheetmetal.ts";

export interface FlatSheet {
  size: string;
  w: number;
  h: number;
  scale: number;
  scaleLabel: string;
  prims: SheetPrim[];
}

const mm = (v: number): string => String(Math.round(v * 100) / 100);
const SCALES: [number, string][] = [[1, "1:1"], [0.5, "1:2"], [0.2, "1:5"], [0.1, "1:10"], [0.05, "1:20"], [0.02, "1:50"]];
const MARGIN = 10;
const ROW = 6;
const COLS = [14, 24, 22, 22];

/**
 * The drawing of a flat pattern on the smallest standard sheet that holds it at the largest standard scale: the view on
 * the left, the table of bends over the title lines at the right. `info` is what the title lines say.
 */
export function flatSheet(fp: FlatPattern, info: { name: string; material?: string }): FlatSheet {
  const rows = fp.bends.length;
  const tableW = COLS.reduce((a, b) => a + b, 0);
  const tableH = (rows + 2) * ROW;
  let pick: { sheet: (typeof SHEETS)[number]; scale: [number, string] } | null = null;
  const sheets = [...SHEETS].filter((s) => s.size === "A4" || s.size === "A3" || s.size === "A2" || s.size === "A1").sort((a, b) => a.w * a.h - b.w * b.h);
  for (const sheet of sheets) {
    for (const scale of SCALES) {
      const room: V2 = [sheet.w - 2 * MARGIN - tableW - 3 * MARGIN, sheet.h - 2 * MARGIN - 2 * MARGIN];
      if (fp.w * scale[0] <= room[0] && fp.h * scale[0] <= room[1]) {
        pick = { sheet, scale };
        break;
      }
    }
    if (pick) break;
  }
  if (!pick) pick = { sheet: sheets[sheets.length - 1], scale: SCALES[SCALES.length - 1] };
  const { sheet, scale: [s, label] } = pick;
  const prims: SheetPrim[] = [];
  const line = (a: V2, b: V2, layer: string): void => void prims.push({ t: "line", a, b, layer });
  const text = (p: V2, h: number, str: string, layer: string, align: "l" | "c" = "l", rot?: number): void => void prims.push({ t: "text", p, h, s: str, layer, align, ...(rot ? { rot } : {}) } as SheetPrim);
  // The border.
  const [x0, y0, x1, y1] = [MARGIN, MARGIN, sheet.w - MARGIN, sheet.h - MARGIN];
  line([x0, y0], [x1, y0], "BORDER");
  line([x1, y0], [x1, y1], "BORDER");
  line([x1, y1], [x0, y1], "BORDER");
  line([x0, y1], [x0, y0], "BORDER");
  // The flat view, centered in the space left of the table.
  const space = x1 - x0 - tableW - 3 * MARGIN;
  const ox = x0 + MARGIN + (space - fp.w * s) / 2;
  const oy = y0 + 2 * MARGIN + (y1 - y0 - 3 * MARGIN - fp.h * s) / 2;
  const scaled = (p: SheetPrim): SheetPrim => {
    const k = (q: V2): V2 => [q[0] * s, q[1] * s];
    switch (p.t) {
      case "line":
        return { ...p, a: k(p.a), b: k(p.b) };
      case "circle":
        return { ...p, c: k(p.c), r: p.r * s };
      case "arc":
        return { ...p, c: k(p.c), r: p.r * s };
      case "poly":
        return { ...p, pts: p.pts.map(k) };
      case "text":
        return { ...p, p: k(p.p), h: Math.max(2, p.h * s) };
      case "tri":
        return { ...p, pts: p.pts.map(k) as [V2, V2, V2] };
    }
  };
  for (const p of fp.prims) prims.push(shiftPrim(scaled(p), ox, oy));
  // The number of each bend, beside the middle of its line.
  for (const l of fp.labels ?? []) text([ox + l.at[0] * s + 2.5, oy + l.at[1] * s + 2.5], 3.5, String(l.n), "NOTES", "c");
  // The table of bends, at the top right.
  const tx = x1 - MARGIN - tableW;
  const ty = y1 - MARGIN;
  const head = ["BEND", "DIRECTION", "ANGLE", "RADIUS"];
  let cx = tx;
  COLS.forEach((w, i) => {
    text([cx + 1.5, ty - ROW + 1.8], 3, head[i], "TITLE");
    cx += w;
  });
  for (let r = 0; r <= rows + 1; r++) line([tx, ty - r * ROW], [tx + tableW, ty - r * ROW], "TITLE");
  cx = tx;
  for (let i = 0; i <= COLS.length; i++) {
    line([cx, ty], [cx, ty - (rows + 1) * ROW], "TITLE");
    cx += COLS[i] ?? 0;
  }
  fp.bends.forEach((b, r) => {
    const cells = [String(r + 1), b.up ? "UP" : "DOWN", `${mm(b.angle)}°`, `R${mm(b.r)}`];
    let x = tx;
    cells.forEach((c, i) => {
      text([x + 1.5, ty - (r + 2) * ROW + 1.8], 3, c, "TITLE");
      x += COLS[i];
    });
  });
  // The title lines under the table.
  const lines = [`FLAT PATTERN  ${info.name}`, `THICKNESS ${mm(fp.thickness ?? 0)} mm${info.material ? `  ${info.material}` : ""}`, `SIZE ${mm(fp.w)} x ${mm(fp.h)} mm`, `SCALE ${label}`];
  lines.forEach((t, i) => text([x0 + MARGIN, y0 + MARGIN - i * 4.5 + 6], 3.5, t, "NOTES"));
  return { size: sheet.size, w: sheet.w, h: sheet.h, scale: s, scaleLabel: label, prims };
}
