// Plain-word descriptions of sketch shapes, anchors, lines, sizes, dimensions and constraints.
// Pure functions (no DOM), used by the dimension panel in the sketch inspector.
import type { Anchor, DimKind, LineRef, Profile, SizeRef, SketchDim } from "./model.ts";
import { kindOf } from "./sketchdims.ts";

const TYPE_NAME: Record<Profile["type"], string> = { rect: "Rectangle", circle: "Circle", slot: "Slot", poly: "Polygon", path: "Path", text: "Text" };

/** "Rectangle 1", "Circle 2": numbered per type in list order. */
export function shapeName(profiles: Profile[], index: number): string {
  const p = profiles[index];
  if (!p) return "Missing shape";
  if (p.external) return `Projected edge ${index + 1}`;
  let n = 0;
  for (let i = 0; i <= index; i++) if (profiles[i].type === p.type) n++;
  return `${TYPE_NAME[p.type]} ${n}`;
}

const CORNERS = ["lower left corner", "lower right corner", "upper right corner", "upper left corner"];
const EDGES = ["bottom edge", "right edge", "top edge", "left edge"];

/** Where on the shape an anchor sits, without the shape name. */
function atText(at: string): string {
  switch (at) {
    case "center":
      return "center";
    case "left":
    case "right":
    case "top":
    case "bottom":
      return `${at} edge`;
    case "p1":
      return "first center";
    case "p2":
      return "second center";
  }
  const k = Number(at.slice(1));
  switch (at[0]) {
    case "c":
      return CORNERS[k] ?? `corner ${k + 1}`;
    case "e":
      return `${EDGES[k] ?? `edge ${k + 1}`} middle`;
    case "v":
      return `vertex ${k + 1}`;
    case "m":
      return `edge ${k + 1} middle`;
    case "a":
      return `edge ${k + 1} arc center`;
  }
  return at;
}

export function anchorText(profiles: Profile[], a: Anchor): string {
  if (a.kind === "origin") return "origin";
  if (profiles[a.index]?.type === "path" && (a.at[0] === "v" || a.at[0] === "m" || a.at[0] === "a")) return `${shapeName(profiles, a.index)} ${a.at[0] === "v" ? "point" : "segment"} ${a.at.slice(1)}${a.at[0] === "m" ? " middle" : a.at[0] === "a" ? " arc center" : ""}`;
  return `${shapeName(profiles, a.index)} ${atText(a.at)}`;
}

export function lineText(profiles: Profile[], l: LineRef): string {
  const p = profiles[l.index];
  const name = shapeName(profiles, l.index);
  if (!p) return name;
  if (p.type === "rect") return `${name} ${EDGES[l.edge] ?? `edge ${l.edge + 1}`}`;
  if (p.type === "slot") return `${name} axis`;
  if (p.type === "path") return `${name} segment ${l.edge}`;
  return `${name} edge ${l.edge + 1}`;
}

const SIZE_WORD: Record<SizeRef["prop"], string> = { r: "radius", w: "width", h: "height", len: "length" };

export function sizeText(profiles: Profile[], s: SizeRef): string {
  return `${shapeName(profiles, s.index)} ${SIZE_WORD[s.prop]}`;
}

/** Short name of a kind, as shown in the panel. */
export function kindLabel(k: DimKind): string {
  switch (k) {
    case "dx":
      return "Horizontal";
    case "dy":
      return "Vertical";
    case "dist":
      return "Aligned";
    case "pline":
      return "To line";
    case "online":
      return "On line";
    case "angle":
      return "Angle";
    case "coincident":
      return "Coincident";
    case "concentric":
      return "Concentric";
    case "midpoint":
      return "Midpoint";
    case "collinear":
      return "Collinear";
    case "horizontal":
      return "Horizontal";
    case "vertical":
      return "Vertical";
    case "parallel":
      return "Parallel";
    case "perpendicular":
      return "Perpendicular";
    case "tangent":
      return "Tangent";
    case "cocircular":
      return "One circle";
    case "equal":
      return "Equal";
    case "symmetric":
      return "Symmetric";
    case "fix":
      return "Fixed";
  }
}

/** Description of what a dimension or constraint ties together. */
export function dimText(profiles: Profile[], d: SketchDim): string {
  const A = anchorText(profiles, d.a);
  const B = anchorText(profiles, d.b);
  const la = d.la ? lineText(profiles, d.la) : "line";
  const lb = d.lb ? lineText(profiles, d.lb) : "line";
  switch (kindOf(d)) {
    case "dx":
    case "dy":
    case "dist":
      return `${A} to ${B}`;
    case "pline":
      return `${B} to ${la}`;
    case "angle":
      return d.lb ? `${la} to ${lb}` : `${la} from the x axis`;
    case "coincident":
    case "concentric":
    case "horizontal":
    case "vertical":
      return `${A} and ${B}`;
    case "parallel":
    case "perpendicular":
    case "collinear":
      return `${la} and ${lb}`;
    case "midpoint":
      return `${B} at the middle of ${la}`;
    case "tangent":
      if (d.lb) return `${lb} and ${la}`;
      return `${B} on ${la}`;
    case "online":
      return `${B} on ${la}`;
    case "cocircular":
      return `${shapeName(profiles, d.la?.index ?? -1)} arcs ${d.la?.edge} and ${d.lb?.edge}`;
    case "equal":
      return `${d.sa ? sizeText(profiles, d.sa) : "size"} and ${d.sb ? sizeText(profiles, d.sb) : "size"}`;
    case "symmetric":
      return d.la ? `${A} and ${B} about ${la}` : `${A} and ${B} about the ${d.axis === "x" ? "y" : "x"} axis`;
    case "fix":
      return d.a.kind === "profile" ? shapeName(profiles, d.a.index) : "origin";
  }
}
