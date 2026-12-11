// 2D designs: flat drawings of parts and layouts that exist only in 2D (laser-cut plates, masks, panels). A design is
// the shapes of one profile, their dimensions, and layers. In memory it is a part document that holds one sketch
// feature and a `twod` record, so the tabs, the undo history and the autosave treat it as any document; in a file it
// is a TwoDDocument. Pure module: no DOM, no kernel.
import type { Feature, Layer, PartDocument, Profile, SheetSize, SketchDim, TwoDDocument, TwoDSheet, V2 } from "./model.ts";
import { SCALES, SHEETS, emptyDocument, newId, nextName, pathChains, scaleLabel } from "./model.ts";
import type { FilePrim, Prim } from "./dxf.ts";
import { parseDXFLayers, profileFilePrims, writeDXF } from "./dxf.ts";
import type { DXFLayer } from "./dxf.ts";
import { importDXFLayers } from "./outlines.ts";
import { sheetFrame } from "./drawing.ts";
import { writePDFPages } from "./pdf.ts";
import { sampleSpline } from "./spline.ts";
import { shapeHatch } from "./twodhatch.ts";
import { annotations } from "./twodann.ts";

/** The layer the hatch lines of a design go to in files. */
export const HATCH_LAYER = "HATCH";

/** What the 2D design is called in menus, tabs and messages. The name is kept here, in one place. */
export const TWOD_NAME = "2D Design";
/** The id of the one sketch feature that holds the shapes of a design in memory. */
export const TWOD_ID = "twod";

/** The colors offered for layers: the standard colors of a DXF file, so that a layer keeps its color through a DXF file. */
export const LAYER_COLORS = ["#0000ff", "#ff0000", "#00a000", "#ff00ff", "#00a0a0", "#e08000", "#808080", "#222222"];

const SHEET_DEFAULT: TwoDSheet = { size: "A4", scale: 0, number: "", drawnBy: "", revision: "", dimensions: true };

export const sheetOf = (t: { sheet?: Partial<TwoDSheet> }): TwoDSheet => ({ ...SHEET_DEFAULT, ...t.sheet });

export function defaultLayers(): Layer[] {
  return [{ id: "l1", name: "Cut", color: LAYER_COLORS[0], visible: true, locked: false }];
}

export function emptyTwoD(name = "Untitled"): TwoDDocument {
  const layers = defaultLayers();
  return { format: "mill-2d", version: 1, name, units: "mm", profiles: [], layers, current: layers[0].id };
}

/** True if text is a 2D design file (looked up in the first characters). */
export const isTwoDText = (text: string): boolean => /"format"\s*:\s*"mill-2d"/.test(text.slice(0, 400));

export function parseTwoD(text: string): TwoDDocument {
  const d = JSON.parse(text);
  if (!d || d.format !== "mill-2d" || !Array.isArray(d.profiles)) throw new Error(`This is not a Mill ${TWOD_NAME} file`);
  return normalize(d as TwoDDocument);
}

/** A design with at least one layer, a layer that exists as the current one, and every shape on a layer that exists. */
function normalize(d: TwoDDocument): TwoDDocument {
  if (!Array.isArray(d.layers) || !d.layers.length) d.layers = defaultLayers();
  if (!d.layers.some((l) => l.id === d.current)) d.current = d.layers[0].id;
  for (const p of d.profiles) if (!p.layer || !d.layers.some((l) => l.id === p.layer)) p.layer = d.current;
  if ((d.units as string) !== "in") d.units = "mm";
  return d;
}

/** The document the app holds for a design: one sketch feature on the XY plane, and the `twod` record. */
export function twodToPart(d: TwoDDocument): PartDocument {
  const sketch: Feature = { id: TWOD_ID, type: "sketch", name: "Drawing", plane: { kind: "base", name: "XY" }, profiles: d.profiles, ...(d.dims?.length ? { dims: d.dims } : {}) };
  const doc = emptyDocument(d.name);
  doc.units = d.units;
  doc.features = [sketch];
  doc.twod = { layers: d.layers, current: d.current, ...(d.sheet ? { sheet: d.sheet } : {}) };
  return doc;
}

/** The shapes and dimensions held by a design in memory. */
export function shapesOf(doc: PartDocument): { profiles: Profile[]; dims: SketchDim[] } {
  const f = doc.features.find((q) => q.id === TWOD_ID);
  return f && f.type === "sketch" ? { profiles: f.profiles, dims: f.dims ?? [] } : { profiles: [], dims: [] };
}

/** The design in a file format, from the document in memory. */
export function partToTwod(doc: PartDocument): TwoDDocument {
  const { profiles, dims } = shapesOf(doc);
  const t = doc.twod ?? { layers: defaultLayers(), current: "l1" };
  return normalize(JSON.parse(JSON.stringify({ format: "mill-2d", version: 1, name: doc.name, units: doc.units, profiles, ...(dims.length ? { dims } : {}), layers: t.layers, current: t.current, ...(t.sheet ? { sheet: t.sheet } : {}) })));
}

export function serializeTwoD(doc: PartDocument): string {
  return JSON.stringify(partToTwod(doc), null, 2);
}

// ---------- layers ----------

export const layerById = (layers: Layer[], id: string | undefined): Layer | undefined => layers.find((l) => l.id === id);

/** A name that no layer has yet (DXF layer names do not differ by case). */
export function freeLayerName(layers: Layer[], base = "Layer"): string {
  const taken = new Set(layers.map((l) => l.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let k = 2;
  while (taken.has(`${base} ${k}`.toLowerCase())) k++;
  return `${base} ${k}`;
}

/** A new layer after the others, with the next color of the list. */
export function addLayer(layers: Layer[], name?: string): Layer {
  const layer: Layer = { id: newId("l"), name: freeLayerName(layers, name?.trim() || "Layer"), color: LAYER_COLORS[layers.length % LAYER_COLORS.length], visible: true, locked: false };
  layers.push(layer);
  return layer;
}

/** Rename a layer. A name that is empty, or that another layer has, is refused: the reason comes back. */
export function renameLayer(layers: Layer[], id: string, name: string): string | null {
  const l = layerById(layers, id);
  const n = name.trim();
  if (!l) return "There is no such layer";
  if (!n) return "A layer needs a name";
  if (layers.some((q) => q.id !== id && q.name.toLowerCase() === n.toLowerCase())) return `A layer named ${n} exists already`;
  l.name = n;
  return null;
}

/** Delete a layer; its shapes move to `to`. The last layer stays. */
export function removeLayer(layers: Layer[], profiles: Profile[], id: string, to?: string): string | null {
  if (layers.length < 2) return "The last layer cannot be deleted";
  const k = layers.findIndex((l) => l.id === id);
  if (k < 0) return "There is no such layer";
  const heir = layers.find((l) => l.id === to && l.id !== id) ?? layers[k === 0 ? 1 : k - 1];
  for (const p of profiles) if (p.layer === id) p.layer = heir.id;
  layers.splice(k, 1);
  return null;
}

/** Put shapes on a layer. */
export function moveToLayer(profiles: Profile[], indices: number[], id: string): void {
  for (const i of indices) if (profiles[i]) profiles[i].layer = id;
}

// ---------- primitives ----------

/**
 * The lines, arcs, circles and splines of a design for a file, each on the layer it belongs to (by the name of the
 * layer). Construction shapes and the shapes of hidden layers are left out.
 */
export function twodPrims(doc: TwoDDocument): FilePrim[] {
  const out: FilePrim[] = [];
  for (const p of doc.profiles) {
    const l = layerById(doc.layers, p.layer);
    if (p.construction || p.external || (l && !l.visible)) continue;
    for (const q of profileFilePrims(p)) out.push({ ...q, layer: l?.name ?? "0" });
  }
  // Hatching: lines on a layer of their own, for the shapes that show.
  doc.profiles.forEach((p, i) => {
    const l = layerById(doc.layers, p.layer);
    if (!p.hatch || p.construction || (l && !l.visible)) return;
    for (const [a, b] of shapeHatch(doc.profiles, i)) out.push({ t: "line", a, b, layer: HATCH_LAYER });
  });
  return out;
}

const dxfLayers = (layers: Layer[]): DXFLayer[] => layers.map((l) => ({ name: l.name, color: l.color, visible: l.visible, locked: l.locked }));

/** The design as a DXF file, millimeters, one DXF layer for each layer (hidden layers are written frozen, with no shapes). */
export function twodToDXF(doc: TwoDDocument): string {
  const prims = twodPrims(doc);
  const layers = dxfLayers(doc.layers);
  if (prims.some((p) => p.layer === HATCH_LAYER)) layers.push({ name: HATCH_LAYER, color: "#808080", visible: true, locked: false });
  return writeDXF(prims, { noDefaultLayer: true, layers });
}

/** The sheet of a design (border, title block, shapes at the scale, dimensions, hatch) as a DXF file, in paper millimeters. */
export function twodSheetToDXF(doc: TwoDDocument, today?: string): string {
  return writeDXF(twodSheet(doc, today).prims, { noDefaultLayer: true });
}

/** A design from a DXF file: its layers kept (name, color, shown, locked), the shapes joined within each layer. */
export function twodFromDXF(text: string, name = "Untitled"): { doc: TwoDDocument; closed: number; open: number; units: string; skipped: Record<string, number> } {
  const r = importDXFLayers(text);
  const table = parseDXFLayers(text);
  const names = [...table.map((t) => t.name), ...r.layers.filter((n) => !table.some((t) => t.name === n))];
  const layers: Layer[] = [];
  names.forEach((n, k) => {
    const t = table.find((q) => q.name === n);
    // Layers that no shape uses stay in the design only if the file lists them.
    layers.push({ id: `l${k + 1}`, name: n, color: t?.color ?? LAYER_COLORS[k % LAYER_COLORS.length], visible: t?.visible ?? true, locked: t?.locked ?? false });
  });
  const idOf = (n: string) => layers.find((l) => l.name === n)!.id;
  const profiles = r.profiles.map((p) => ({ ...p, layer: idOf(p.layer ?? "0") }));
  // A layer "0" that the file lists and nothing uses is dropped when other layers exist.
  const used = new Set(profiles.map((p) => p.layer));
  const kept = layers.length > 1 ? layers.filter((l) => used.has(l.id) || l.name !== "0") : layers;
  const doc: TwoDDocument = { format: "mill-2d", version: 1, name, units: "mm", profiles, layers: kept.length ? kept : defaultLayers(), current: "" };
  doc.current = doc.layers.find((l) => used.has(l.id))?.id ?? doc.layers[0].id;
  return { doc: normalize(doc), closed: r.closed, open: r.open, units: r.units, skipped: r.skipped };
}

// ---------- SVG ----------

const f4 = (v: number): string => {
  const s = (Math.abs(v) < 5e-7 ? 0 : v).toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
};

/** The primitives with splines as fine polylines, for the formats that carry none. */
function flat(prims: FilePrim[]): (Prim & { layer?: string })[] {
  return prims.map((p) => (p.t === "spline" ? ({ t: "poly", pts: sampleSpline(p.bs, 24), closed: false, layer: p.layer } as Prim) : (p as Prim)));
}

/** The corners of the box around primitives, or null if there are none. */
export function primBounds(prims: FilePrim[]): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (q: V2) => {
    x0 = Math.min(x0, q[0]);
    y0 = Math.min(y0, q[1]);
    x1 = Math.max(x1, q[0]);
    y1 = Math.max(y1, q[1]);
  };
  for (const p of flat(prims)) {
    if (p.t === "line") add(p.a), add(p.b);
    else if (p.t === "poly") p.pts.forEach(add);
    else if (p.t === "circle") add([p.c[0] - p.r, p.c[1] - p.r]), add([p.c[0] + p.r, p.c[1] + p.r]);
    else if (p.t === "arc") {
      const rad = Math.PI / 180;
      let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
      if (sweep === 0) sweep = 360;
      const at = (deg: number): V2 => [p.c[0] + p.r * Math.cos(deg * rad), p.c[1] + p.r * Math.sin(deg * rad)];
      add(at(p.a0));
      add(at(p.a0 + sweep));
      for (let q = Math.ceil(p.a0 / 90) * 90; q < p.a0 + sweep; q += 90) add(at(q));
    }
  }
  return x0 > x1 ? null : { x0, y0, x1, y1 };
}

/** The design as an SVG file: millimeters, the y axis up as in the design, one group for each layer in its color. */
export function twodToSVG(doc: TwoDDocument): string {
  const prims = flat(twodPrims(doc));
  const b = primBounds(prims) ?? { x0: 0, y0: 0, x1: 10, y1: 10 };
  const m = 5;
  const w = b.x1 - b.x0 + 2 * m;
  const h = b.y1 - b.y0 + 2 * m;
  const X = (x: number) => f4(x - b.x0 + m);
  const Y = (y: number) => f4(b.y1 - y + m);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const rad = Math.PI / 180;
  const shown = [...doc.layers, ...(prims.some((p) => p.layer === HATCH_LAYER) ? [{ id: "hatch", name: HATCH_LAYER, color: "#808080", visible: true, locked: false }] : [])];
  const groups = shown.map((l) => {
    const mine = prims.filter((p) => p.layer === l.name);
    const body: string[] = [];
    for (const p of mine) {
      if (p.t === "line") body.push(`<path d="M${X(p.a[0])} ${Y(p.a[1])}L${X(p.b[0])} ${Y(p.b[1])}"/>`);
      else if (p.t === "poly") body.push(`<path d="${p.pts.map((q, i) => `${i ? "L" : "M"}${X(q[0])} ${Y(q[1])}`).join("")}${p.closed ? "Z" : ""}"/>`);
      else if (p.t === "circle") body.push(`<circle cx="${X(p.c[0])}" cy="${Y(p.c[1])}" r="${f4(p.r)}"/>`);
      else if (p.t === "arc") {
        let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
        if (sweep === 0) sweep = 360;
        const at = (deg: number): [number, number] => [p.c[0] + p.r * Math.cos(deg * rad), p.c[1] + p.r * Math.sin(deg * rad)];
        const s = at(p.a0);
        const e = at(p.a0 + sweep);
        // The y axis is turned over on the page, so a counterclockwise arc is drawn with sweep flag 0.
        body.push(`<path d="M${X(s[0])} ${Y(s[1])}A${f4(p.r)} ${f4(p.r)} 0 ${sweep > 180 ? 1 : 0} 0 ${X(e[0])} ${Y(e[1])}"/>`);
      }
    }
    return `<g id="${esc(l.name)}" data-layer="${esc(l.name)}" stroke="${l.color}"${l.visible ? "" : ' display="none"'}>${body.join("")}</g>`;
  });
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f4(w)}mm" height="${f4(h)}mm" viewBox="0 0 ${f4(w)} ${f4(h)}">\n` +
    `<g fill="none" stroke-width="0.25" stroke-linecap="round" stroke-linejoin="round">\n${groups.join("\n")}\n</g>\n</svg>\n`
  );
}

// ---------- the sheet of the PDF ----------

export interface TwoDSheetResult {
  prims: FilePrim[];
  w: number;
  h: number;
  scale: number;
  scaleLabel: string;
  /** False if the design is larger than the sheet area at this scale. */
  fits: boolean;
  size: SheetSize;
}

/** The sheet of a design: the border and the title block, and the shapes at a scale (0: the largest standard scale that fits), centered. */
export function twodSheet(doc: TwoDDocument, today?: string): TwoDSheetResult {
  const st = sheetOf(doc);
  const sh = SHEETS.find((s) => s.size === st.size) ?? SHEETS.find((s) => s.size === "A4")!;
  const prims = flat(twodPrims(doc));
  const b = primBounds(prims) ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  const frame = sheetFrame(sh.w, sh.h, { name: doc.name, size: sh.size, scale: 1, number: st.number, drawnBy: st.drawnBy, revision: st.revision, date: today, units: doc.units });
  const area = frame.drawing;
  // Dimensions and callouts stand outside the shapes: the room for them comes off the sides.
  const notes = st.dimensions && (doc.dims?.length || doc.profiles.some((p) => p.callout));
  const room = notes ? 28 : 0;
  const aw = area.x1 - area.x0 - 2 * room;
  const ah = area.y1 - area.y0 - 2 * room;
  const gw = Math.max(b.x1 - b.x0, 1e-9);
  const gh = Math.max(b.y1 - b.y0, 1e-9);
  const fitScale = SCALES.find((s) => gw * s <= aw && gh * s <= ah) ?? SCALES[SCALES.length - 1];
  const scale = st.scale > 0 ? st.scale : fitScale;
  const fits = gw * scale <= aw + 2 * room + 1e-6 && gh * scale <= ah + 2 * room + 1e-6;
  // Centered in the area above the title block.
  const dx = (area.x0 + area.x1) / 2 - ((b.x0 + b.x1) / 2) * scale;
  const dy = (area.y0 + area.y1) / 2 - ((b.y0 + b.y1) / 2) * scale;
  const P = (q: V2): V2 => [q[0] * scale + dx, q[1] * scale + dy];
  const placed: FilePrim[] = prims.map((p) => {
    const layer = p.layer === HATCH_LAYER ? HATCH_LAYER : "OUTLINE";
    if (p.t === "line") return { t: "line", a: P(p.a), b: P(p.b), layer };
    if (p.t === "poly") return { t: "poly", pts: p.pts.map(P), closed: p.closed, layer };
    if (p.t === "circle") return { t: "circle", c: P(p.c), r: p.r * scale, layer };
    if (p.t === "arc") return { t: "arc", c: P(p.c), r: p.r * scale, a0: p.a0, a1: p.a1, layer };
    return p;
  });
  if (notes) {
    const hidden = (p: Profile) => !!(layerById(doc.layers, p.layer) && !layerById(doc.layers, p.layer)!.visible);
    placed.push(...annotations(doc.profiles, doc.dims ?? [], hidden, P, scale).prims);
  }
  const framed = sheetFrame(sh.w, sh.h, { name: doc.name, size: sh.size, scale, number: st.number, drawnBy: st.drawnBy, revision: st.revision, date: today, units: doc.units });
  return { prims: [...framed.prims, ...placed], w: sh.w, h: sh.h, scale, scaleLabel: scaleLabel(scale), fits, size: sh.size };
}

/** The PDF of a design: one page, the sheet and scale of the design's settings, with a title block. */
export function twodToPDF(doc: TwoDDocument, today?: string): { pdf: Uint8Array; sheet: TwoDSheetResult } {
  const sheet = twodSheet(doc, today);
  const pdf = writePDFPages([{ prims: sheet.prims as never, width: sheet.w, height: sheet.h }], doc.name || "Drawing");
  return { pdf, sheet };
}

// ---------- Make Part ----------

/** The features of a part made from a design: the shapes of the visible layers extruded `thickness` mm. Shapes inside a closed shape are holes. */
export function makePartFeatures(doc: TwoDDocument, thickness: number): Feature[] {
  const profiles: Profile[] = doc.profiles.map((p) => {
    const l = layerById(doc.layers, p.layer);
    const { layer: _layer, ...rest } = p;
    // A shape of a hidden layer stays in the profile as a guide, so that the dimensions keep their shapes.
    // An open chain cannot be extruded: it stays as a guide too.
    const open = p.type === "path" && pathChains(p).openEnds.length > 0;
    return (l && !l.visible) || open ? ({ ...rest, construction: true } as Profile) : (rest as Profile);
  });
  const sk: Feature = { id: newId("sk"), type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles, ...(doc.dims?.length ? { dims: JSON.parse(JSON.stringify(doc.dims)) } : {}) };
  const ex: Feature = { id: newId("ex"), type: "extrude", name: nextName([sk], "Extrude"), sketch: sk.id, distance: thickness, op: "add" };
  return [sk, ex];
}
