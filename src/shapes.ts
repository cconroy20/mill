// Shape library: ready-made parts (block, cylinder, sphere, cone, bar sections) as Mill part documents made of
// native features. Each shape lists its sizes; a size that the features can carry as a named parameter is also
// written into the Parameters of the part, so that the number can be changed later. Pure module: no DOM, no kernel.
import { emptyDocument } from "./model.ts";
import type { Feature, PartDocument, Profile, V2 } from "./model.ts";

export interface ShapeField {
  key: string;
  label: string;
  /** Default, in millimeters. */
  value: number;
  /** A size that may be zero (the top of a cone, a corner radius). */
  zero?: boolean;
}

export interface ShapeKind {
  id: string;
  label: string;
  group: "Solids" | "Bar sections";
  fields: ShapeField[];
  /** True if every size becomes a named parameter of the part. */
  parametric: boolean;
}

type Sizes = Record<string, number>;
type Built = { features: Feature[]; params?: [string, string, string][] };

const sketch = (id: string, n: number, plane: "XY" | "XZ", profiles: Profile[]): Feature => ({ id, type: "sketch", name: `Profile ${n}`, plane: { kind: "base", name: plane }, profiles });
const extrude = (id: string, name: string, of: string, distance: number, more: Record<string, unknown> = {}): Feature => ({ id, type: "extrude", name, sketch: of, distance, op: "add", ...more }) as Feature;
const revolve = (of: string): Feature => ({ id: "sh_rv1", type: "revolve", name: "Revolve 1", sketch: of, axis: "y", angle: 360, op: "add" });
const hexagon = (s: number): V2[] => [0, 1, 2, 3, 4, 5].map((k) => [+((s / Math.sqrt(3)) * Math.cos((k * Math.PI) / 3)).toFixed(6), +((s / Math.sqrt(3)) * Math.sin((k * Math.PI) / 3)).toFixed(6)] as V2);
/** A section drawn on the XY plane and drawn out along Z by the length, which is a parameter. */
const bar = (pts: V2[], length: number, note: string): Built => ({
  features: [sketch("sh_sk1", 1, "XY", [{ type: "poly", pts }]), extrude("sh_ex1", "Extrude 1", "sh_sk1", length, { exprs: { distance: "length" } })],
  params: [["length", String(length), note]],
});

const BUILD: Record<string, (z: Sizes) => Built> = {
  block: (z) => ({
    features: [
      sketch("sh_sk1", 1, "XY", [{ type: "rect", x: 0, y: 0, w: z.width, h: z.depth, ...(z.corner > 0 ? { cr: z.corner } : {}), exprs: { w: "width", h: "depth", ...(z.corner > 0 ? { cr: "corner" } : {}) } }]),
      extrude("sh_ex1", "Extrude 1", "sh_sk1", z.height, { exprs: { distance: "height" } }),
    ],
    params: [["width", String(z.width), "along X"], ["depth", String(z.depth), "along Y"], ["height", String(z.height), "along Z"], ...(z.corner > 0 ? [["corner", String(z.corner), "radius of the upright corners"] as [string, string, string]] : [])],
  }),
  cylinder: (z) => ({
    features: [sketch("sh_sk1", 1, "XY", [{ type: "circle", x: 0, y: 0, r: z.diameter / 2, exprs: { d: "diameter" } }]), extrude("sh_ex1", "Extrude 1", "sh_sk1", z.height, { exprs: { distance: "height" } })],
    params: [["diameter", String(z.diameter), ""], ["height", String(z.height), "along Z"]],
  }),
  tube: (z) => ({
    features: [
      sketch("sh_sk1", 1, "XY", [{ type: "circle", x: 0, y: 0, r: z.outer / 2, exprs: { d: "outer_d" } }]),
      extrude("sh_ex1", "Extrude 1", "sh_sk1", z.height, { exprs: { distance: "height" } }),
      sketch("sh_sk2", 2, "XY", [{ type: "circle", x: 0, y: 0, r: z.inner / 2, exprs: { d: "inner_d" } }]),
      extrude("sh_ex2", "Bore", "sh_sk2", z.height, { op: "cut", throughAll: true, flip: true }),
    ],
    params: [["outer_d", String(z.outer), "outside diameter"], ["inner_d", String(z.inner), "inside diameter"], ["height", String(z.height), "along Z"]],
  }),
  sphere: (z) => {
    const r = z.diameter / 2;
    // Half a disk on the XZ plane, resting on the origin, turned about the vertical axis.
    return { features: [sketch("sh_sk1", 1, "XZ", [{ type: "poly", pts: [[0, 0], [0, 2 * r]], bulge: [1, 0] }]), revolve("sh_sk1")] };
  },
  hemisphere: (z) => {
    const r = z.diameter / 2;
    return { features: [sketch("sh_sk1", 1, "XZ", [{ type: "poly", pts: [[0, 0], [r, 0], [0, r]], bulge: [0, Math.tan(Math.PI / 8), 0] }]), revolve("sh_sk1")] };
  },
  cone: (z) => {
    const [a, b, h] = [z.base / 2, z.top / 2, z.height];
    return { features: [sketch("sh_sk1", 1, "XZ", [{ type: "poly", pts: b > 1e-9 ? [[0, 0], [a, 0], [b, h], [0, h]] : [[0, 0], [a, 0], [0, h]] }]), revolve("sh_sk1")] };
  },
  torus: (z) => ({
    features: [sketch("sh_sk1", 1, "XZ", [{ type: "circle", x: z.ring / 2, y: z.section / 2, r: z.section / 2, exprs: { x: "ring_d / 2", y: "section_d / 2", d: "section_d" } }]), revolve("sh_sk1")],
    params: [["ring_d", String(z.ring), "diameter of the center line of the ring"], ["section_d", String(z.section), "diameter of the round section"]],
  }),
  wedge: (z) => ({
    // A right triangle on the XZ plane, drawn out evenly to both sides along Y.
    features: [sketch("sh_sk1", 1, "XZ", [{ type: "poly", pts: [[-z.width / 2, 0], [z.width / 2, 0], [-z.width / 2, z.height]] }]), extrude("sh_ex1", "Extrude 1", "sh_sk1", z.depth, { symmetric: true, exprs: { distance: "depth" } })],
    params: [["depth", String(z.depth), "along Y"]],
  }),
  hexbar: (z) => bar(hexagon(z.flats), z.length, "length of the bar, along Z"),
  angle: (z) => bar([[0, 0], [z.a, 0], [z.a, z.t], [z.t, z.t], [z.t, z.b], [0, z.b]], z.length, "length of the angle, along Z"),
  channel: (z) => {
    const [w, hh, t] = [z.width / 2, z.height, z.t];
    return bar([[-w, 0], [w, 0], [w, hh], [w - t, hh], [w - t, t], [-w + t, t], [-w + t, hh], [-w, hh]], z.length, "length of the channel, along Z");
  },
  ibeam: (z) => {
    const [w, h2, f, wb] = [z.width / 2, z.height / 2, z.flange, z.web / 2];
    return bar([[-w, -h2], [w, -h2], [w, -h2 + f], [wb, -h2 + f], [wb, h2 - f], [w, h2 - f], [w, h2], [-w, h2], [-w, h2 - f], [-wb, h2 - f], [-wb, -h2 + f], [-w, -h2 + f]], z.length, "length of the beam, along Z");
  },
  boxtube: (z) => ({
    features: [
      sketch("sh_sk1", 1, "XY", [{ type: "rect", x: 0, y: 0, w: z.width, h: z.depth, exprs: { w: "width", h: "depth" } }]),
      extrude("sh_ex1", "Extrude 1", "sh_sk1", z.length, { exprs: { distance: "length" } }),
      sketch("sh_sk2", 2, "XY", [{ type: "rect", x: 0, y: 0, w: z.width - 2 * z.wall, h: z.depth - 2 * z.wall, exprs: { w: "width - 2 * wall", h: "depth - 2 * wall" } }]),
      extrude("sh_ex2", "Bore", "sh_sk2", z.length, { op: "cut", throughAll: true, flip: true }),
    ],
    params: [["width", String(z.width), "along X"], ["depth", String(z.depth), "along Y"], ["wall", String(z.wall), "wall thickness"], ["length", String(z.length), "along Z"]],
  }),
};

export const SHAPES: ShapeKind[] = [
  { id: "block", label: "Block", group: "Solids", parametric: true, fields: [{ key: "width", label: "Width", value: 40 }, { key: "depth", label: "Depth", value: 30 }, { key: "height", label: "Height", value: 20 }, { key: "corner", label: "Corner radius", value: 0, zero: true }] },
  { id: "cylinder", label: "Cylinder", group: "Solids", parametric: true, fields: [{ key: "diameter", label: "Diameter", value: 20 }, { key: "height", label: "Height", value: 30 }] },
  { id: "tube", label: "Tube", group: "Solids", parametric: true, fields: [{ key: "outer", label: "Outside diameter", value: 25 }, { key: "inner", label: "Inside diameter", value: 19 }, { key: "height", label: "Height", value: 40 }] },
  { id: "sphere", label: "Sphere", group: "Solids", parametric: false, fields: [{ key: "diameter", label: "Diameter", value: 25 }] },
  { id: "hemisphere", label: "Half sphere", group: "Solids", parametric: false, fields: [{ key: "diameter", label: "Diameter", value: 30 }] },
  { id: "cone", label: "Cone", group: "Solids", parametric: false, fields: [{ key: "base", label: "Base diameter", value: 30 }, { key: "top", label: "Top diameter", value: 0, zero: true }, { key: "height", label: "Height", value: 30 }] },
  { id: "torus", label: "Ring (torus)", group: "Solids", parametric: true, fields: [{ key: "ring", label: "Ring diameter", value: 40 }, { key: "section", label: "Section diameter", value: 8 }] },
  { id: "wedge", label: "Wedge", group: "Solids", parametric: false, fields: [{ key: "width", label: "Width", value: 40 }, { key: "depth", label: "Depth", value: 30 }, { key: "height", label: "Height", value: 20 }] },
  { id: "hexbar", label: "Hexagonal bar", group: "Bar sections", parametric: false, fields: [{ key: "flats", label: "Across flats", value: 13 }, { key: "length", label: "Length", value: 50 }] },
  { id: "angle", label: "Angle (L)", group: "Bar sections", parametric: false, fields: [{ key: "a", label: "Leg along X", value: 25 }, { key: "b", label: "Leg along Y", value: 25 }, { key: "t", label: "Thickness", value: 3 }, { key: "length", label: "Length", value: 100 }] },
  { id: "channel", label: "Channel (U)", group: "Bar sections", parametric: false, fields: [{ key: "width", label: "Width", value: 40 }, { key: "height", label: "Height", value: 20 }, { key: "t", label: "Thickness", value: 3 }, { key: "length", label: "Length", value: 100 }] },
  { id: "ibeam", label: "I-beam", group: "Bar sections", parametric: false, fields: [{ key: "width", label: "Flange width", value: 30 }, { key: "height", label: "Height", value: 40 }, { key: "flange", label: "Flange thickness", value: 4 }, { key: "web", label: "Web thickness", value: 3 }, { key: "length", label: "Length", value: 100 }] },
  { id: "boxtube", label: "Rectangular tube", group: "Bar sections", parametric: true, fields: [{ key: "width", label: "Width", value: 30 }, { key: "depth", label: "Depth", value: 20 }, { key: "wall", label: "Wall", value: 2 }, { key: "length", label: "Length", value: 100 }] },
];

export const shapeKind = (id: string): ShapeKind | undefined => SHAPES.find((s) => s.id === id);

/** The default sizes of a shape. */
export const shapeDefaults = (kind: ShapeKind): Sizes => Object.fromEntries(kind.fields.map((f) => [f.key, f.value]));

/** What is wrong with a set of sizes, in words, or null if the shape can be made. */
export function shapeProblem(kind: ShapeKind, z: Sizes): string | null {
  for (const f of kind.fields) {
    const v = z[f.key];
    if (typeof v !== "number" || !isFinite(v) || v < 0 || (!f.zero && v <= 0)) return `${f.label} must be ${f.zero ? "zero or more" : "more than zero"}`;
  }
  if (kind.id === "block" && z.corner > Math.min(z.width, z.depth) / 2) return "The corner radius is more than half the smaller side";
  if (kind.id === "tube" && z.inner >= z.outer) return "The inside diameter must be less than the outside diameter";
  if (kind.id === "torus" && z.section >= z.ring) return "The section must be smaller than the ring";
  if (kind.id === "cone" && z.top >= z.base) return "The top must be smaller than the base (a cylinder has equal ends)";
  if (kind.id === "angle" && z.t >= Math.min(z.a, z.b)) return "The thickness must be less than both legs";
  if (kind.id === "channel" && (2 * z.t >= z.width || z.t >= z.height)) return "The thickness leaves no opening in the channel";
  if (kind.id === "ibeam" && (2 * z.flange >= z.height || z.web >= z.width)) return "The flanges or the web are too thick for the beam";
  if (kind.id === "boxtube" && 2 * z.wall >= Math.min(z.width, z.depth)) return "The wall leaves no opening in the tube";
  return null;
}

/**
 * A shape as a part document. The base of a solid sits on the XY plane, centered over the origin, and rises
 * along Z; a bar section is drawn on the XY plane and runs along Z. Sizes are millimeters.
 */
export function shapeDoc(id: string, sizes: Sizes = {}, units: "mm" | "in" = "mm"): PartDocument {
  const kind = shapeKind(id);
  if (!kind) throw new Error(`There is no shape "${id}"`);
  const z = { ...shapeDefaults(kind), ...sizes };
  const problem = shapeProblem(kind, z);
  if (problem) throw new Error(problem);
  const built = BUILD[id](z);
  const doc: PartDocument = { ...emptyDocument(kind.label.replace(/ \(.*\)$/, "")), units, features: built.features };
  if (built.params?.length) doc.params = built.params.map(([name, expr, note]) => ({ name, expr, ...(note ? { note } : {}) }));
  return doc;
}
