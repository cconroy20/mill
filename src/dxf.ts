// DXF export (R12 ASCII, millimeters): sketches, planar faces, and projected views.
import { flatten, textContours } from "./text.ts";
import { K, R } from "./kernel/index.ts";
import type { Frame, Profile, V2, V3 } from "./model.ts";
import { ellipseCurves } from "./ellipse.ts";
import { sampleSpline, splineCurve } from "./spline.ts";
import type { BSpline } from "./spline.ts";
import { bulgeArc, cornerRadius, dot, faceFrame, polySegments, profileOutline, sub, unit } from "./model.ts";

/**
 * `key` names the drawing dimension a primitive belongs to (the preview uses it for selection), and `grp` the part
 * of the sheet that moves with it when dragged: a view, a detail view or a note. Files ignore both. `mark` numbers the
 * text shape a line of a drawing view belongs to (drawing.ts markText): the line is drawn and given no dimension.
 */
export type Prim =
  | { t: "line"; a: V2; b: V2; layer?: string; key?: string; grp?: string; mark?: number }
  | { t: "circle"; c: V2; r: number; layer?: string; key?: string; grp?: string; mark?: number }
  | { t: "arc"; c: V2; r: number; a0: number; a1: number; layer?: string; key?: string; grp?: string; mark?: number } // degrees, counterclockwise from a0 to a1
  | { t: "poly"; pts: V2[]; closed: boolean; layer?: string; key?: string; grp?: string; mark?: number };

/** An exact B-spline (a DXF SPLINE). */
export interface SplinePrim {
  t: "spline";
  bs: BSpline;
  layer?: string;
  key?: string;
  grp?: string;
}

/** Text on a drawing sheet. `p` is the baseline anchor; `h` is the size of the font (the em), as in the PDF. */
export interface TextPrim {
  t: "text";
  p: V2;
  h: number;
  s: string;
  rot?: number; // degrees, counterclockwise
  align?: "l" | "c" | "r";
  layer?: string;
  key?: string;
  grp?: string;
}
/** Filled triangle (arrowheads). */
export interface TriPrim {
  t: "tri";
  pts: [V2, V2, V2];
  layer?: string;
  key?: string;
  grp?: string;
}
/** Everything a drawing sheet can hold. */
export type SheetPrim = Prim | TextPrim | TriPrim;
/** What a DXF file can hold: a sheet, and exact splines. */
export type FilePrim = SheetPrim | SplinePrim;

/** The height of the capitals of Helvetica, the font of the sheets, in em (Adobe core-14 AFM). */
const CAP_HEIGHT = 0.718;

/**
 * The string of a DXF text: the diameter, degree and plus-minus signs as the control codes %%c, %%d and %%p, other
 * characters beyond ASCII as \U+ escapes, which keep the file in plain ASCII whatever the code page of the reader.
 */
export function dxfText(s: string): string {
  let out = "";
  for (const ch of s) {
    if (ch === "\u00d8" || ch === "\u2300") out += "%%c";
    else if (ch === "\u00b0") out += "%%d";
    else if (ch === "\u00b1") out += "%%p";
    else if (/[\x20-\x7e]/.test(ch)) out += ch;
    else {
      const c = ch.codePointAt(0)!;
      out += c <= 0xffff && c >= 0xa0 ? `\\U+${c.toString(16).toUpperCase().padStart(4, "0")}` : "?";
    }
  }
  return out;
}

const n = (v: number): string => {
  const s = (Math.abs(v) < 1e-9 ? 0 : v).toFixed(6);
  return s.replace(/\.?0+$/, "") || "0";
};

/** A number of a spline to 15 digits: the curve must come back exact. */
const nx = (v: number): string => String(Number(v.toPrecision(15)));

/** The nine standard colors of a DXF file (AutoCAD color index 1 to 9), as "#rrggbb". Index 7 is white or black, by the background. */
const ACI: Record<number, string> = { 1: "#ff0000", 2: "#ffff00", 3: "#00ff00", 4: "#00ffff", 5: "#0000ff", 6: "#ff00ff", 7: "#222222", 8: "#808080", 9: "#c0c0c0" };

/** The color index nearest to a color. */
export function aciOf(hex: string): number {
  const v = parseInt(hex.slice(1), 16);
  const rgb = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  let best = 7;
  let low = Infinity;
  for (const [k, c] of Object.entries(ACI)) {
    const w = parseInt(c.slice(1), 16);
    const d = (rgb[0] - ((w >> 16) & 255)) ** 2 + (rgb[1] - ((w >> 8) & 255)) ** 2 + (rgb[2] - (w & 255)) ** 2;
    if (d < low) {
      low = d;
      best = Number(k);
    }
  }
  return best;
}

/** A layer named in a file: its color, whether it is shown, and whether it is locked. */
export interface DXFLayer {
  name: string;
  color?: string;
  visible: boolean;
  locked: boolean;
}

/**
 * Serialize primitives to a DXF file (R12, or R2000 when a spline is in it). `layers` lists layers to write whether
 * or not a primitive lies on them, with their color (a true color is kept beside the nearest standard color),
 * and the frozen and locked flags.
 */
export function writeDXF(prims: FilePrim[], opts: { noDefaultLayer?: boolean; layers?: DXFLayer[] } = {}): string {
  const out: string[] = [];
  const g = (code: number, value: string | number) => {
    out.push(String(code), String(value));
  };
  const table = opts.layers ?? [];
  const layers = Array.from(new Set([...table.map((l) => l.name), ...prims.map((p) => p.layer ?? "OUTLINE")]));
  if (!layers.includes("OUTLINE") && !opts.noDefaultLayer && !table.length) layers.unshift("OUTLINE");

  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  // SPLINE entities need the R13 format or later; a file with none stays R12.
  g(1, prims.some((p) => p.t === "spline") ? "AC1015" : "AC1009");
  g(9, "$INSUNITS");
  g(70, 4); // millimeters
  g(9, "$MEASUREMENT");
  g(70, 1); // metric
  g(0, "ENDSEC");

  g(0, "SECTION");
  g(2, "TABLES");
  g(0, "TABLE");
  g(2, "LTYPE");
  g(70, 2);
  g(0, "LTYPE");
  g(2, "CONTINUOUS");
  g(70, 0);
  g(3, "Solid line");
  g(72, 65);
  g(73, 0);
  g(40, 0);
  g(0, "LTYPE");
  g(2, "HIDDEN");
  g(70, 0);
  g(3, "Hidden __ __ __");
  g(72, 65);
  g(73, 2);
  g(40, 3);
  g(49, 2);
  g(49, -1);
  g(0, "ENDTAB");
  g(0, "TABLE");
  g(2, "LAYER");
  g(70, layers.length);
  for (const l of layers) {
    const tl = table.find((q) => q.name === l);
    g(0, "LAYER");
    g(2, l);
    g(70, tl ? (tl.visible ? 0 : 1) | (tl.locked ? 4 : 0) : 0);
    g(62, tl?.color ? aciOf(tl.color) : l === "HIDDEN" ? 8 : l === "DIMENSIONS" ? 3 : l === "BEND" ? 5 : 7);
    if (tl?.color) g(420, parseInt(tl.color.slice(1), 16));
    g(6, l === "HIDDEN" || l === "BEND" ? "HIDDEN" : "CONTINUOUS");
  }
  g(0, "ENDTAB");
  g(0, "ENDSEC");

  g(0, "SECTION");
  g(2, "ENTITIES");
  for (const p of prims) {
    const layer = p.layer ?? "OUTLINE";
    switch (p.t) {
      case "line":
        g(0, "LINE");
        g(8, layer);
        g(10, n(p.a[0]));
        g(20, n(p.a[1]));
        g(30, 0);
        g(11, n(p.b[0]));
        g(21, n(p.b[1]));
        g(31, 0);
        break;
      case "circle":
        g(0, "CIRCLE");
        g(8, layer);
        g(10, n(p.c[0]));
        g(20, n(p.c[1]));
        g(30, 0);
        g(40, n(p.r));
        break;
      case "arc":
        g(0, "ARC");
        g(8, layer);
        g(10, n(p.c[0]));
        g(20, n(p.c[1]));
        g(30, 0);
        g(40, n(p.r));
        g(50, n(((p.a0 % 360) + 360) % 360));
        g(51, n(((p.a1 % 360) + 360) % 360));
        break;
      case "text": {
        const al = p.align === "c" ? 1 : p.align === "r" ? 2 : 0;
        g(0, "TEXT");
        g(8, layer);
        g(10, n(p.p[0]));
        g(20, n(p.p[1]));
        g(30, 0);
        // The height of a DXF text is the height of its capitals; the layout gives the em, as the PDF does.
        g(40, n(p.h * CAP_HEIGHT));
        g(1, dxfText(p.s));
        if (p.rot) g(50, n(((p.rot % 360) + 360) % 360));
        if (al) {
          g(72, al);
          g(11, n(p.p[0]));
          g(21, n(p.p[1]));
          g(31, 0);
        }
        break;
      }
      case "tri":
        g(0, "SOLID");
        g(8, layer);
        for (const [k, q] of [p.pts[0], p.pts[1], p.pts[2], p.pts[2]].entries()) {
          g(10 + k, n(q[0]));
          g(20 + k, n(q[1]));
          g(30 + k, 0);
        }
        break;
      case "spline": {
        const bs = p.bs;
        const kn: number[] = [];
        bs.knots.forEach((k, i) => {
          for (let j = 0; j < bs.mults[i]; j++) kn.push(k);
        });
        g(0, "SPLINE");
        g(100, "AcDbEntity");
        g(8, layer);
        g(100, "AcDbSpline");
        g(210, 0);
        g(220, 0);
        g(230, 1);
        g(70, 8 | (bs.weights ? 4 : 0)); // planar, and rational with weights
        g(71, bs.degree);
        g(72, kn.length);
        g(73, bs.poles.length);
        g(74, 0);
        g(42, "0.0000001");
        g(43, "0.0000001");
        for (const k of kn) g(40, nx(k));
        if (bs.weights) for (const w of bs.weights) g(41, nx(w));
        for (const q of bs.poles) {
          g(10, nx(q[0]));
          g(20, nx(q[1]));
          g(30, 0);
        }
        break;
      }
      case "poly":
        g(0, "POLYLINE");
        g(8, layer);
        g(66, 1);
        g(70, p.closed ? 1 : 0);
        for (const q of p.pts) {
          g(0, "VERTEX");
          g(8, layer);
          g(10, n(q[0]));
          g(20, n(q[1]));
          g(30, 0);
        }
        g(0, "SEQEND");
        break;
    }
  }
  g(0, "ENDSEC");
  g(0, "EOF");
  return out.join("\n") + "\n";
}

/** The layers of the layer table of a DXF file, in order. A true color (code 420) wins over the color index. */
export function parseDXFLayers(text: string): DXFLayer[] {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  const out: DXFLayer[] = [];
  const start = pairs.findIndex((p, k) => p[0] === 2 && p[1] === "LAYER" && pairs[k - 1]?.[1] === "TABLE");
  if (start < 0) return out;
  let i = start + 1;
  while (i < pairs.length && !(pairs[i][0] === 0 && pairs[i][1] === "ENDTAB")) {
    if (pairs[i][0] === 0 && pairs[i][1] === "LAYER") {
      const f = new Map<number, string>();
      i++;
      while (i < pairs.length && pairs[i][0] !== 0) f.set(pairs[i][0], pairs[i++][1]);
      const flags = parseInt(f.get(70) ?? "0", 10) || 0;
      const aci = parseInt(f.get(62) ?? "7", 10) || 7;
      const rgb = f.has(420) ? parseInt(f.get(420)!, 10) : NaN;
      const color = Number.isFinite(rgb) ? `#${(rgb & 0xffffff).toString(16).padStart(6, "0")}` : ACI[Math.abs(aci)];
      if (f.has(2)) out.push({ name: f.get(2)!, color, visible: !(flags & 1) && aci >= 0, locked: !!(flags & 4) });
    } else i++;
  }
  return out;
}

/** Read back the entities of a DXF written by writeDXF (used by the tests). */
export function parseDXF(text: string): Prim[] {
  return parseDXFSheet(text).filter((p): p is Prim => p.t !== "text" && p.t !== "tri");
}

/** Like parseDXF, and also reads the TEXT and SOLID entities of a drawing sheet. */
export function parseDXFSheet(text: string): SheetPrim[] {
  return parseDXFFile(text).filter((p): p is SheetPrim => p.t !== "spline");
}

/** Everything parseDXFSheet reads, and the SPLINE entities as exact B-splines. */
export function parseDXFFile(text: string): FilePrim[] {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  const prims: FilePrim[] = [];
  let i = pairs.findIndex((p, k) => p[0] === 2 && p[1] === "ENTITIES" && pairs[k - 1]?.[1] === "SECTION");
  if (i < 0) return prims;
  i++;
  const readEntity = (start: number): { fields: Map<number, string>; all: Map<number, string[]>; next: number } => {
    const fields = new Map<number, string>();
    const all = new Map<number, string[]>();
    let k = start + 1;
    while (k < pairs.length && pairs[k][0] !== 0) {
      fields.set(pairs[k][0], pairs[k][1]);
      all.set(pairs[k][0], [...(all.get(pairs[k][0]) ?? []), pairs[k][1]]);
      k++;
    }
    return { fields, all, next: k };
  };
  const num = (f: Map<number, string>, c: number) => parseFloat(f.get(c) ?? "0");
  while (i < pairs.length) {
    const kind = pairs[i][1];
    if (pairs[i][0] !== 0 || kind === "ENDSEC") break;
    const { fields: f, all, next } = readEntity(i);
    const layer = f.get(8);
    if (kind === "LINE") prims.push({ t: "line", a: [num(f, 10), num(f, 20)], b: [num(f, 11), num(f, 21)], layer });
    else if (kind === "CIRCLE") prims.push({ t: "circle", c: [num(f, 10), num(f, 20)], r: num(f, 40), layer });
    else if (kind === "ARC")
      prims.push({ t: "arc", c: [num(f, 10), num(f, 20)], r: num(f, 40), a0: num(f, 50), a1: num(f, 51), layer });
    else if (kind === "ELLIPSE") {
      // An ellipse or an elliptic arc, counterclockwise from the start parameter to the end parameter: exact spline pieces.
      const u: V2 = [num(f, 11), num(f, 21)];
      const ratio = num(f, 40);
      if (Math.hypot(u[0], u[1]) > 0 && ratio > 0) {
        const t0 = f.has(41) ? num(f, 41) : 0;
        let sweep = (f.has(42) ? num(f, 42) : 2 * Math.PI) - t0;
        while (sweep <= 1e-9) sweep += 2 * Math.PI;
        if (sweep > 2 * Math.PI + 1e-9) sweep = ((sweep - 1e-9) % (2 * Math.PI)) + 1e-9;
        for (const bs of ellipseCurves([num(f, 10), num(f, 20)], u, [-u[1] * ratio, u[0] * ratio], t0, sweep)) prims.push({ t: "spline", bs, layer });
      }
    } else if (kind === "SPLINE") {
      // An exact B-spline: the degree, the knots, the control points and, if rational, the weights.
      const degree = num(f, 71);
      const list = (c: number) => (all.get(c) ?? []).map(parseFloat);
      const knots = list(40);
      const xs = list(10);
      const ys = list(20);
      const w = list(41);
      if (degree >= 1 && xs.length > degree && knots.length === xs.length + degree + 1) {
        const ks: number[] = [];
        const ms: number[] = [];
        for (const k of knots) {
          if (ks.length && Math.abs(ks[ks.length - 1] - k) < 1e-12) ms[ms.length - 1]++;
          else {
            ks.push(k);
            ms.push(1);
          }
        }
        const bs: BSpline = { degree, poles: xs.map((x, q) => [x, ys[q]] as V2), knots: ks, mults: ms };
        if (w.length === xs.length) bs.weights = w;
        prims.push({ t: "spline", bs, layer });
      }
    } else if (kind === "TEXT") {
      const al = num(f, 72);
      const at: V2 = f.has(11) ? [num(f, 11), num(f, 21)] : [num(f, 10), num(f, 20)];
      const s = (f.get(1) ?? "").replace(/%%[cC]/g, "\u00d8").replace(/%%[dD]/g, "\u00b0").replace(/%%[pP]/g, "\u00b1").replace(/\\U\+([0-9a-fA-F]{4})/g, (_m, x: string) => String.fromCharCode(parseInt(x, 16)));
      prims.push({ t: "text", p: at, h: num(f, 40) / CAP_HEIGHT, s, rot: num(f, 50), align: al === 1 ? "c" : al === 2 ? "r" : "l", layer });
    } else if (kind === "SOLID")
      prims.push({ t: "tri", pts: [[num(f, 10), num(f, 20)], [num(f, 11), num(f, 21)], [num(f, 12), num(f, 22)]], layer });
    else if (kind === "POLYLINE") {
      const closed = (num(f, 70) & 1) === 1;
      const pts: V2[] = [];
      let k = next;
      while (k < pairs.length && pairs[k][1] === "VERTEX") {
        const v = readEntity(k);
        pts.push([num(v.fields, 10), num(v.fields, 20)]);
        k = v.next;
      }
      prims.push({ t: "poly", pts, closed, layer });
      i = readEntity(k).next; // skip SEQEND
      continue;
    }
    i = next;
  }
  return prims;
}

// ---------- sketches ----------

export function profilePrims(p: Profile): Prim[] {
  return profileFilePrims(p, false) as Prim[];
}

/** The pieces of a shape for a file: with `exact`, a spline segment is one SPLINE; otherwise a fine open polyline. */
export function profileFilePrims(p: Profile, exact = true): (Prim | SplinePrim)[] {
  switch (p.type) {
    case "path": {
      // Every segment, open chains included: a line, or a true arc.
      const at = new Map(p.pts.map((q) => [q.id, [q.x, q.y] as V2]));
      const out: (Prim | SplinePrim)[] = [];
      for (const sg of p.segs) {
        const a = at.get(sg.a);
        const b = at.get(sg.b);
        if (!a || !b) continue;
        if (sg.spline) {
          const bs = splineCurve(a, b, sg.spline);
          out.push(exact ? { t: "spline", bs } : { t: "poly", pts: sampleSpline(bs, 24), closed: false });
        } else if (!sg.bulge) out.push({ t: "line", a, b });
        else {
          const arc = bulgeArc(a, b, sg.bulge);
          const d0 = (arc.a0 * 180) / Math.PI;
          const d1 = ((arc.a0 + arc.sweep) * 180) / Math.PI;
          out.push({ t: "arc", c: arc.c, r: arc.r, a0: arc.sweep > 0 ? d0 : d1, a1: arc.sweep > 0 ? d1 : d0 });
        }
      }
      return out;
    }
    case "circle":
      return [{ t: "circle", c: [p.x, p.y], r: p.r }];
    case "slot": {
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const l = Math.hypot(dx, dy);
      if (l < 1e-9) return [{ t: "circle", c: [p.x1, p.y1], r: p.r }];
      const a = (Math.atan2(dy, dx) * 180) / Math.PI;
      const v: V2 = [(-dy / l) * p.r, (dx / l) * p.r];
      return [
        { t: "line", a: [p.x1 - v[0], p.y1 - v[1]], b: [p.x2 - v[0], p.y2 - v[1]] },
        { t: "arc", c: [p.x2, p.y2], r: p.r, a0: a - 90, a1: a + 90 },
        { t: "line", a: [p.x2 + v[0], p.y2 + v[1]], b: [p.x1 + v[0], p.y1 + v[1]] },
        { t: "arc", c: [p.x1, p.y1], r: p.r, a0: a + 90, a1: a + 270 },
      ];
    }
    case "rect": {
      const r = cornerRadius(p);
      if (r <= 0) return [{ t: "poly", pts: profileOutline(p), closed: true }];
      // Rounded rectangle: four lines and four true arcs, rotated with the rectangle.
      const rot = p.rot ?? 0;
      const c = Math.cos((rot * Math.PI) / 180);
      const s = Math.sin((rot * Math.PI) / 180);
      const T = (u: number, v: number): V2 => [p.x + u * c - v * s, p.y + u * s + v * c];
      const hw = p.w / 2;
      const hh = p.h / 2;
      return [
        { t: "line", a: T(-hw + r, -hh), b: T(hw - r, -hh) },
        { t: "arc", c: T(hw - r, -hh + r), r, a0: rot - 90, a1: rot },
        { t: "line", a: T(hw, -hh + r), b: T(hw, hh - r) },
        { t: "arc", c: T(hw - r, hh - r), r, a0: rot, a1: rot + 90 },
        { t: "line", a: T(hw - r, hh), b: T(-hw + r, hh) },
        { t: "arc", c: T(-hw + r, hh - r), r, a0: rot + 90, a1: rot + 180 },
        { t: "line", a: T(-hw, hh - r), b: T(-hw, -hh + r) },
        { t: "arc", c: T(-hw + r, -hh + r), r, a0: rot + 180, a1: rot + 270 },
      ];
    }
    case "poly": {
      if (!p.bulge?.some(Boolean) && !p.fillet?.some(Boolean)) return [{ t: "poly", pts: profileOutline(p), closed: true }];
      // Lines and true arcs. A DXF arc runs counterclockwise from a0 to a1.
      const deg = 180 / Math.PI;
      return polySegments(p).map((sg) => {
        if (!sg.bulge) return { t: "line", a: sg.a, b: sg.b } as Prim;
        const arc = bulgeArc(sg.a, sg.b, sg.bulge);
        const a0 = arc.a0 * deg;
        const a1 = (arc.a0 + arc.sweep) * deg;
        return (arc.sweep > 0 ? { t: "arc", c: arc.c, r: arc.r, a0, a1 } : { t: "arc", c: arc.c, r: arc.r, a0: a1, a1: a0 }) as Prim;
      });
    }
    case "text":
      // Each outline of each letter as a closed polyline, the curves cut finely.
      return textContours(p).flat().map((c) => ({ t: "poly", pts: flatten(c, 12), closed: true }) as Prim);
    default:
      return [{ t: "poly", pts: profileOutline(p), closed: true }];
  }
}

export function sketchToDXF(profiles: Profile[]): string {
  return writeDXF(profiles.filter((p) => !p.construction).flatMap((p) => profileFilePrims(p)));
}

// ---------- faces of the solid ----------

const tuple = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};

export function edgePrim(e: any, frame: Frame): Prim {
  const loc = (p: V3): V2 => {
    const d = sub(p, frame.o);
    return [dot(d, frame.x), dot(d, frame.y)];
  };
  const a = tuple(e.startPoint);
  const b = tuple(e.endPoint);
  const type = e.geomType as string;
  if (type === "LINE") return { t: "line", a: loc(a), b: loc(b) };
  if (type === "CIRCLE") {
    const circ = K.curve(e);
    const c3 = circ.p!;
    const r = circ.r!;
    const axis = circ.d!;
    // Only circles lying in the face plane map to DXF circles and arcs.
    if (Math.abs(Math.abs(dot(unit(axis), frame.n)) - 1) < 1e-6) {
      const c = loc(c3);
      const closed = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-7;
      if (closed) return { t: "circle", c, r };
      const ang = (p: V3) => {
        const q = loc(p);
        return (Math.atan2(q[1] - c[1], q[0] - c[0]) * 180) / Math.PI;
      };
      const norm360 = (x: number) => ((x % 360) + 360) % 360;
      const a0 = ang(a);
      const a1 = ang(b);
      const am = ang(tuple(e.pointAt(0.5)));
      // Counterclockwise from a0 to a1 if the midpoint lies on that sweep.
      const ccw = norm360(am - a0) < norm360(a1 - a0);
      return ccw ? { t: "arc", c, r, a0, a1 } : { t: "arc", c, r, a0: a1, a1: a0 };
    }
  }
  const pts: V2[] = [];
  const steps = 48;
  for (let i = 0; i <= steps; i++) pts.push(loc(tuple(e.pointAt(i / steps))));
  return { t: "poly", pts, closed: false };
}

/** Outline of a planar face (outer boundary and holes) in the face's own 2D frame. */
export function facePrims(body: any, faceId: number): Prim[] {
  if (!body) throw new Error("Nothing to export");
  const face = body.faces.find((f: any) => f.hashCode === faceId);
  if (!face) throw new Error("Face not found");
  if (face.geomType !== "PLANE") throw new Error("Select a flat face to export as DXF");
  const frame = faceFrame({ c: tuple(face.center), n: unit(tuple(face.normalAt())) });
  const seen = new Set<number>();
  const prims: Prim[] = [];
  for (const e of face.edges) {
    if (seen.has(e.hashCode)) continue;
    seen.add(e.hashCode);
    prims.push(edgePrim(e, frame));
  }
  return prims;
}

export function faceToDXF(body: any, faceId: number): string {
  return writeDXF(facePrims(body, faceId));
}

// ---------- projected views with hidden lines ----------

/** Arc or full circle through the start, middle and end points of a circular curve. */
function arcThrough(a: V2, m: V2, b: V2, quarter: V2, layer: string): Prim | null {
  const closed = Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7;
  if (closed) {
    const c: V2 = [(a[0] + m[0]) / 2, (a[1] + m[1]) / 2];
    const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    // Guard against a curve that is not a circle after projection.
    if (Math.abs(Math.hypot(quarter[0] - c[0], quarter[1] - c[1]) - r) > 1e-6 * Math.max(1, r)) return null;
    return { t: "circle", c, r, layer };
  }
  // Circumcenter of the three points.
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const m2 = m[0] * m[0] + m[1] * m[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c: V2 = [
    (a2 * (m[1] - b[1]) + m2 * (b[1] - a[1]) + b2 * (a[1] - m[1])) / d,
    (a2 * (b[0] - m[0]) + m2 * (a[0] - b[0]) + b2 * (m[0] - a[0])) / d,
  ];
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  if (Math.abs(Math.hypot(quarter[0] - c[0], quarter[1] - c[1]) - r) > 1e-6 * Math.max(1, r)) return null;
  const ang = (p: V2) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;
  const n360 = (x: number) => ((x % 360) + 360) % 360;
  const a0 = ang(a);
  const a1 = ang(b);
  const ccw = n360(ang(m) - a0) < n360(a1 - a0);
  return ccw ? { t: "arc", c, r, a0, a1, layer } : { t: "arc", c, r, a0: a1, a1: a0, layer };
}

function drawingPrims(drawing: any, layer: string): Prim[] {
  const prims: Prim[] = [];
  const collect = (bp: any) => {
    if (!bp) return;
    if (bp.blueprints) {
      bp.blueprints.forEach(collect);
      return;
    }
    for (const c of bp.curves ?? []) {
      const a = c.firstPoint as V2;
      const b = c.lastPoint as V2;
      if (c.geomType === "LINE") {
        prims.push({ t: "line", a: [a[0], a[1]], b: [b[0], b[1]], layer });
        continue;
      }
      const t0 = c.firstParameter;
      const t1 = c.lastParameter;
      const at = (f: number): V2 => {
        const q = c.value(t0 + (t1 - t0) * f);
        return [q[0], q[1]];
      };
      if (c.geomType === "CIRCLE") {
        const arc = arcThrough(at(0), at(0.5), at(1), at(0.25), layer);
        if (arc) {
          prims.push(arc);
          continue;
        }
      }
      const pts: V2[] = [];
      const steps = 32;
      for (let i = 0; i <= steps; i++) pts.push(at(i / steps));
      prims.push({ t: "poly", pts, closed: false, layer });
    }
  };
  collect(drawing.innerShape ?? drawing.blueprint ?? drawing);
  return joinCircles(prims);
}

/**
 * Arcs of one circle that together go all the way round become the circle: a hole whose edge the file stores in two
 * halves is still a round hole on the drawing, called out by its diameter.
 */
export function joinCircles(prims: Prim[]): Prim[] {
  type ArcP = Extract<Prim, { t: "arc" }>;
  const groups: ArcP[][] = [];
  for (const p of prims) {
    if (p.t !== "arc") continue;
    const tol = 1e-6 * (1 + Math.abs(p.c[0]) + Math.abs(p.c[1]) + p.r);
    const g = groups.find((q) => q[0].layer === p.layer && Math.abs(q[0].r - p.r) < tol && Math.hypot(q[0].c[0] - p.c[0], q[0].c[1] - p.c[1]) < tol);
    if (g) g.push(p);
    else groups.push([p]);
  }
  const joined = new Set<Prim>();
  const out: Prim[] = [];
  for (const g of groups) {
    if (g.length < 2) continue;
    // The spans counterclockwise from a0 to a1, in degrees from 0 to 360, and whether they leave a gap.
    const spans: [number, number][] = [];
    for (const a of g) {
      const a0 = ((a.a0 % 360) + 360) % 360;
      let sweep = (((a.a1 - a.a0) % 360) + 360) % 360;
      if (sweep < 1e-9) sweep = 360;
      if (a0 + sweep <= 360 + 1e-9) spans.push([a0, Math.min(360, a0 + sweep)]);
      else spans.push([a0, 360], [0, a0 + sweep - 360]);
    }
    spans.sort((u, v) => u[0] - v[0]);
    let reach = 0;
    for (const [u, v] of spans) {
      if (u > reach + 1e-6) break;
      reach = Math.max(reach, v);
    }
    if (reach < 360 - 1e-6) continue;
    for (const a of g) joined.add(a);
    const r = g.reduce((t, a) => t + a.r, 0) / g.length;
    out.push({ t: "circle", c: [g[0].c[0], g[0].c[1]], r, ...(g[0].layer !== undefined ? { layer: g[0].layer } : {}) });
  }
  return joined.size ? [...prims.filter((p) => !joined.has(p)), ...out] : prims;
}

function distToSegment(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function primSegments(p: Prim): [V2, V2][] {
  if (p.t === "line") return [[p.a, p.b]];
  if (p.t === "poly") {
    const segs: [V2, V2][] = [];
    const m = p.closed ? p.pts.length : p.pts.length - 1;
    for (let i = 0; i < m; i++) segs.push([p.pts[i], p.pts[(i + 1) % p.pts.length]]);
    return segs;
  }
  // Circles and arcs: approximate by short chords.
  const a0 = p.t === "arc" ? p.a0 : 0;
  let sweep = p.t === "arc" ? (((p.a1 - p.a0) % 360) + 360) % 360 : 360;
  if (sweep === 0) sweep = 360;
  const steps = Math.max(8, Math.ceil(sweep / 3));
  const pt = (deg: number): V2 => [p.c[0] + p.r * Math.cos((deg * Math.PI) / 180), p.c[1] + p.r * Math.sin((deg * Math.PI) / 180)];
  const segs: [V2, V2][] = [];
  for (let i = 0; i < steps; i++) segs.push([pt(a0 + (sweep * i) / steps), pt(a0 + (sweep * (i + 1)) / steps)]);
  return segs;
}

/** Drop hidden lines that lie directly behind a visible line, as a drafter would. */
function dropCoveredHidden(visible: Prim[], hidden: Prim[], tol: number): Prim[] {
  const segs = visible.flatMap(primSegments);
  const covered = (q: V2) => segs.some(([a, b]) => distToSegment(q, a, b) < tol);
  return hidden.filter((h) => {
    const samples: V2[] = [];
    for (const [a, b] of primSegments(h)) {
      for (const t of [0.02, 0.25, 0.5, 0.75, 0.98]) samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    return samples.length === 0 || !samples.every(covered);
  });
}

/**
 * Straight pieces (x1, y1, x2, y2 to a piece) joined end to end into lines and polylines on one layer. Points closer
 * than `tol` count as one; a point between two pieces in line is dropped; a sharp corner ends a line or polyline.
 */
export function chainSegments(segs: Float64Array, layer: string, tol: number): Prim[] {
  const n = segs.length / 4;
  const keyOf = (x: number, y: number) => `${Math.round(x / tol)},${Math.round(y / tol)}`;
  const ends = new Map<string, number[]>();
  const add = (k: string, end: number) => {
    const list = ends.get(k);
    if (list) list.push(end);
    else ends.set(k, [end]);
  };
  // End 2i is the start of piece i, end 2i + 1 its finish.
  const keys: string[] = new Array(2 * n);
  for (let i = 0; i < n; i++) {
    keys[2 * i] = keyOf(segs[4 * i], segs[4 * i + 1]);
    keys[2 * i + 1] = keyOf(segs[4 * i + 2], segs[4 * i + 3]);
    if (keys[2 * i] === keys[2 * i + 1]) continue;
    add(keys[2 * i], 2 * i);
    add(keys[2 * i + 1], 2 * i + 1);
  }
  const used = new Uint8Array(n);
  const pt = (end: number): V2 => {
    const i = end >> 1;
    return end & 1 ? [segs[4 * i + 2], segs[4 * i + 3]] : [segs[4 * i], segs[4 * i + 1]];
  };
  // From the far end of a piece on to the next piece that meets it there, where only two pieces meet.
  const walk = (end: number, pts: V2[]) => {
    for (;;) {
      const far = end ^ 1;
      pts.push(pt(far));
      const at = ends.get(keys[far])!;
      if (at.length !== 2) return;
      const next = at[0] === far ? at[1] : at[0];
      if (used[next >> 1]) return;
      used[next >> 1] = 1;
      end = next;
    }
  };
  const out: Prim[] = [];
  const emit = (pts: V2[]) => {
    // Drop the points between pieces in line.
    const kept: V2[] = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = kept[kept.length - 1];
      const c = pts[i + 1];
      const b = pts[i];
      const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
      if (l > 0 && Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / l < tol) continue;
      kept.push(b);
    }
    kept.push(pts[pts.length - 1]);
    // A corner ends a piece: the mesh turns a curve by 14° at most from one point to the next, an edge meets another
    // at a sharper turn.
    let from = 0;
    const piece = (to: number) => {
      if (to - from === 1) out.push({ t: "line", a: kept[from], b: kept[to], layer });
      else out.push({ t: "poly", pts: kept.slice(from, to + 1), closed: false, layer });
      from = to;
    };
    for (let i = 1; i < kept.length - 1; i++) {
      const u = [kept[i][0] - kept[i - 1][0], kept[i][1] - kept[i - 1][1]];
      const v = [kept[i + 1][0] - kept[i][0], kept[i + 1][1] - kept[i][1]];
      const cos = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
      if (cos < Math.cos((35 * Math.PI) / 180)) piece(i);
    }
    piece(kept.length - 1);
  };
  // Chains with free ends first, then the closed loops left over.
  for (const pass of [0, 1]) {
    for (let i = 0; i < n; i++) {
      if (used[i] || keys[2 * i] === keys[2 * i + 1]) continue;
      const startAt = ends.get(keys[2 * i])!;
      const endAt = ends.get(keys[2 * i + 1])!;
      if (pass === 0 && startAt.length === 2 && endAt.length === 2) continue;
      used[i] = 1;
      // Start from an end where the chain stops, so that the walk takes the whole chain.
      const from = pass === 1 || startAt.length !== 2 ? 2 * i : 2 * i + 1;
      const pts: V2[] = [pt(from)];
      walk(from, pts);
      emit(pts);
    }
  }
  return out;
}

/**
 * The visible edges of `body` as seen along `view`, found on a mesh with the given deflection (mm), as lines and
 * polylines. The native kernel finds them far faster than projectionPrims on a large shape; elsewhere this is the
 * visible part of projectionPrims.
 */
export function projectionPrimsFast(body: any, view: any, deflection: number): Prim[] {
  if (!body) throw new Error("Nothing to export");
  if (!R.drawProjectionPoly) return projectionPrims(body, view).filter((p) => p.layer !== "HIDDEN");
  const { visible } = R.drawProjectionPoly(body, view, deflection);
  return chainSegments(visible, "OUTLINE", deflection * 1e-3);
}

/** `view` is a replicad projection plane name or a ProjectionCamera. */
export function projectionPrims(body: any, view: any): Prim[] {
  if (!body) throw new Error("Nothing to export");
  const { visible, hidden } = R.drawProjection(body, view);
  const vis = drawingPrims(visible, "OUTLINE");
  const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
  const diag = Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]) || 1;
  const hid = dropCoveredHidden(vis, drawingPrims(hidden, "HIDDEN"), diag * 1e-3);
  return [...vis, ...hid];
}

/**
 * replicad names its top/bottom and right/left projection planes from the far side:
 * its "top" is the view from below and its "right" the view from the left.
 * This maps a true view name to the plane that produces that view.
 */
const TRUE_VIEW: Record<string, string> = { top: "bottom", bottom: "top", right: "left", left: "right" };

export function projectionToDXF(body: any, view: string): string {
  return writeDXF(projectionPrims(body, TRUE_VIEW[view] ?? view));
}
