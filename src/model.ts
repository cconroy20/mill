// Document model for Mill: a part is an ordered list of features.
// This file depends only on the pure text layout (text.ts), so that the UI, the engine and the tests share it.
import { flatten, letterDepths, textBox, textContours } from "./text.ts";
import { ellipseCurves } from "./ellipse.ts";
import { reverseSpline, sampleSpline, splineAreaTerm, splineCurve } from "./spline.ts";
import type { BSpline, SplineData } from "./spline.ts";
export type { BSpline, SplineData } from "./spline.ts";

export type V3 = [number, number, number];
export type V2 = [number, number];

/** A coordinate frame for a sketch plane: origin, in-plane axes x and y, and normal n. */
export interface Frame {
  o: V3;
  x: V3;
  y: V3;
  n: V3;
}

/** Geometric signature of a planar face, used to find the face again after a rebuild. */
export interface FaceSig {
  c: V3; // center
  n: V3; // outward normal
  /** Persistent name from the feature that made the face (see naming.ts). Documents saved before names have none. */
  name?: string;
  /** The surface type (FaceMeta.type) of a face that is not flat; absent for a flat face. */
  t?: string;
  /**
   * The x axis of the frame of a flat face when a profile or holes were placed on the face. An edit that tilts the
   * face keeps that direction (projected onto the face), so the profile does not turn. References saved before this
   * field, and references of other kinds, have none.
   */
  x?: V3;
}

/** One of the two faces that meet at an edge: its surface type and, if flat, its normal. */
export interface AdjFace {
  t: string;
  n?: V3;
}

/** Geometric signature of an edge. */
export interface EdgeSig {
  m: V3; // midpoint
  d: V3; // unit tangent at the midpoint
  type: string; // LINE, CIRCLE, ...
  len: number;
  /** The faces that meet at the edge. They identify an edge far better than its position does. */
  adj?: AdjFace[];
  /** Persistent name: the two faces that meet at the edge (see naming.ts). Absent in older documents. */
  name?: string;
}

export type BasePlane = "XY" | "XZ" | "YZ";
export type PlaneRef = { kind: "base"; name: BasePlane; offset?: number } | { kind: "face"; sig: FaceSig } | { kind: "datum"; id: string };

/**
 * A line in space: the X, Y or Z axis through the origin, an edge of the part (a straight edge, or a round edge
 * such as the rim of a hole, which stands for the center line of the circle), or a reference axis of the part.
 */
export type AxisRef = { kind: "base"; name: "x" | "y" | "z" } | { kind: "edge"; sig: EdgeSig } | { kind: "datum"; id: string };

/** Expressions behind the numbers of a shape, by field name ("w": "2 * t"); the field holds the resolved number. */
type ShapeExprs = {
  exprs?: Record<string, string>;
  /** A construction shape guides dimensions and constraints and is not built into the solid. */
  construction?: boolean;
  /**
   * A projected edge: this shape copies an edge of the part as built before the profile. The engine finds the
   * edge again on every rebuild and rewrites the shape, so dimensions to the shape follow the part.
   */
  external?: EdgeSig;
  /** The layer of a shape of a 2D design, by layer id (see TwoDSettings). */
  layer?: string;
  /** Hatching of the region of a closed shape (twodhatch.ts). */
  hatch?: Hatch;
  /** A diameter (circle, slot) or radius callout of the shape on the sheet of a 2D design. */
  callout?: "d" | "r";
};

/** Hatching: parallel lines (or two crossing sets) `spacing` mm apart at `angle` degrees. */
export interface Hatch {
  pattern: "lines" | "cross";
  spacing: number;
  angle: number;
}

export type Profile = ShapeExprs & ProfileShape;
type ProfileShape =
  | { type: "rect"; x: number; y: number; w: number; h: number; rot?: number; cr?: number } // center, width, height, rotation (deg), corner radius
  | { type: "circle"; x: number; y: number; r: number; rot?: number } // rot (deg) turns the start of the circle, which is where the seam of its cylinder runs
  /**
   * Closed outline of lines and arcs. Edge k runs from vertex k to vertex k + 1 (the last edge closes the outline).
   * bulge[k] bends edge k into an arc: the tangent of a quarter of the included angle, positive for a
   * counterclockwise arc (0 or missing: a straight line). fillet[k] rounds the corner at vertex k with that radius
   * where two straight edges meet; the vertex stays the sharp corner the two lines would make. curves[k], when set,
   * makes edge k a spline from vertex k to vertex k + 1 (the loops of a path carry their splines this way).
   */
  | { type: "poly"; pts: V2[]; bulge?: number[]; fillet?: number[]; curves?: (SplineData | null)[] }
  | { type: "slot"; x1: number; y1: number; x2: number; y2: number; r: number } // rounded slot between two centers
  /** A line of text centered on (x, y): size is the height of a capital letter, rot the turn in degrees. */
  | { type: "text"; x: number; y: number; text: string; size: number; rot?: number }
  /**
   * Free lines and arcs. Each segment runs between two points, named by id; segments that meet share a point.
   * Ids are permanent, so a trim or a split never renumbers what dimensions, constraints and face names refer to.
   * A path may hold several chains. Closed chains are built into the solid; an open end is reported.
   */
  | { type: "path"; pts: PathPoint[]; segs: PathSegment[]; next: number };

export interface PathPoint {
  id: number;
  x: number;
  y: number;
}
/**
 * A line from point a to point b, or an arc with the given bulge (as for an outline edge), or, with `spline`, a
 * curve from a to b: through the points it holds, or an exact B-spline (spline.ts). A spline segment ignores bulge.
 */
export interface PathSegment {
  id: number;
  a: number;
  b: number;
  bulge?: number;
  spline?: SplineData;
}
export type PathProfile = Extract<Profile, { type: "path" }>;

/**
 * The bodies a feature works on. A part starts with one body. An add with `newBody` starts a body of its own
 * (SolidWorks: Merge result off); an add without it joins `bodies`, or else every body it touches, and starts a body
 * of its own when it touches none. A cut works on `bodies`, or else on every body. A body is named by the id of the
 * feature that started it.
 */
export interface BodyScope {
  newBody?: boolean;
  bodies?: string[];
}

interface FeatureBase {
  id: string;
  name: string;
  suppressed?: boolean;
  /** Expressions behind number fields of this feature, by field name ("distance": "2 * t"). The field itself holds the resolved number. */
  exprs?: Record<string, string>;
}

/**
 * A point on a sketch shape that a dimension or constraint can refer to.
 *   center            center of a rectangle or circle, midpoint of a slot, centroid of a polygon
 *   left right top bottom   middle of the bounding edge on that side (any shape)
 *   p1 p2             the two centers of a slot
 *   c0..c3            rectangle corners, counterclockwise from the lower left (in the rectangle's own frame)
 *   e0..e3            midpoints of the rectangle edges: bottom, right, top, left
 *   v0..vN            polygon vertices
 *   m0..mN            midpoints of the polygon edges (edge k runs from vertex k to vertex k + 1)
 */
export type AnchorAt = "center" | "left" | "right" | "top" | "bottom" | "p1" | "p2" | `c${number}` | `e${number}` | `v${number}` | `m${number}` | `a${number}`;
export type Anchor = { kind: "origin" } | { kind: "profile"; index: number; at: AnchorAt };

/** A straight line on a shape: rectangle edge 0..3 (bottom, right, top, left), polygon edge k, or the axis of a slot (edge 0). */
export interface LineRef {
  index: number;
  edge: number;
}

/** A size of a shape: radius of a circle or slot, width or height of a rectangle, center distance of a slot. */
export interface SizeRef {
  index: number;
  prop: "r" | "w" | "h" | "len";
}

export type DimKind =
  | "dx" // (x of b) - (x of a) = value, signed
  | "dy" // (y of b) - (y of a) = value, signed
  | "dist" // distance from a to b = value
  | "pline" // perpendicular distance from point b to line la = value
  | "online" // point b lies on line la (extended as far as needed)
  | "angle" // angle of line la from the sketch x axis = value (degrees), or from la to lb if lb is given
  | "coincident" // b sits on a
  | "concentric" // b sits on a, where both are centers of circles, slot ends or arcs of an outline (or one is a point)
  | "midpoint" // point b sits at the middle of line la, or of the arc la (the point of the arc halfway along it)
  | "collinear" // line lb lies on the infinite line of la
  | "horizontal" // a and b share a y coordinate
  | "vertical" // a and b share an x coordinate
  | "parallel" // lb is parallel to la
  | "perpendicular" // lb is perpendicular to la
  | "tangent" // the circle or slot end that b belongs to touches line la
  | "cocircular" // arc segments la and lb of a path lie on one circle (the two parts of a split arc)
  | "equal" // size sb equals size sa
  | "symmetric" // a and b mirror each other across the sketch y axis (axis "x") or x axis (axis "y"), or across line la if given
  | "fix"; // the shape that a belongs to does not move

/**
 * A dimension or constraint in a sketch. The reference side is a / la / sa and the follower side is
 * b / lb / sb: where there is a choice, the solver moves the follower and leaves the reference alone.
 * Every shape keeps its own numbers (size, rotation); those change only when a constraint needs them to.
 * With no `kind` this is a horizontal or vertical distance chosen by `axis` (the original form).
 * Fields a constraint does not use hold placeholders: a and b the origin, value 0.
 */
export interface SketchDim {
  id: string;
  kind?: DimKind;
  a: Anchor;
  b: Anchor;
  axis: "x" | "y";
  value: number;
  la?: LineRef;
  lb?: LineRef;
  sa?: SizeRef;
  sb?: SizeRef;
  /** The expression behind `value`, if the value was typed with a parameter name ("2 * t"). */
  expr?: string;
  /** A driven (reference) dimension is measured and shown but constrains nothing. */
  driven?: boolean;
  name?: string;
  /** Where the label sits, as an offset in sketch units from the default position. */
  offset?: V2;
}

export interface SketchFeature extends FeatureBase {
  type: "sketch";
  plane: PlaneRef;
  /** Stored with the dimensions already applied; the engine solves again at build time. */
  profiles: Profile[];
  dims?: SketchDim[];
}

export interface ExtrudeFeature extends FeatureBase, BodyScope {
  type: "extrude";
  sketch: string;
  distance: number;
  op: "add" | "cut";
  flip?: boolean;
  throughAll?: boolean; // cuts only
  /**
   * A cut that removes the material outside the profile instead of inside it, as far as the cut reaches (SolidWorks:
   * Flip side to cut). The cut is the slab around the part over the depth of the extrude, less the prism of the profile,
   * so a draft leans the walls of the profile only. Cuts only.
   */
  outside?: boolean;
  /**
   * With throughAll: the cut goes through the first material the cut meets and stops where it comes out (SolidWorks: Up To Next).
   * On an add, without throughAll: the extrusion grows from its profile until it meets the part.
   */
  upToNext?: boolean;
  /** The end is the surface of the face `upTo`, extended past its edges (SolidWorks: Up To Surface). The distance does not apply. */
  upToFace?: boolean;
  /** The face an extrude up to face ends on, once picked. */
  upTo?: FaceSig;
  /**
   * With upToFace: the end lies this far (mm) from the surface of `upTo`, measured square to the surface, so that the
   * end follows the shape of the face (SolidWorks: Offset From Surface). A positive offset stops short of the face, on
   * the side of the profile; a negative one runs past the face.
   */
  offset?: number;
  symmetric?: boolean; // extrude half the distance to each side of the plane
  /** A second blind depth (mm) on the other side of the profile plane, so the extrude runs `distance` one way and `distance2` the other (SolidWorks: Direction 2). Absent for one direction. Needs a blind End; excludes `symmetric`. */
  distance2?: number;
  /**
   * With distance2 on an add: the second direction grows from the profile until it meets the part, and distance2 does
   * not apply (SolidWorks: Direction 2, Up To Next).
   */
  upToNext2?: boolean;
  /**
   * The direction the extrusion runs along, in place of the normal of the profile plane (SolidWorks: Direction of
   * Extrusion): a vector in part coordinates, taken from an edge. Only its line counts: the extrusion runs to the side
   * of the plane the normal points to, or the other side with `flip`. Must leave the profile plane.
   */
  along?: V3;
  /**
   * The walls lean in by this angle (degrees) from the profile to the far end, so that the far end is smaller by
   * depth x tan(angle) all round (SolidWorks: Draft outward off). Negative leans out. Needs a blind End, one direction,
   * and the direction of the profile normal.
   */
  taper?: number;
  /**
   * A thin extrude: the walls of the profile, `thin` mm thick, in place of the solid inside it (SolidWorks: Thin
   * Feature). An open chain of lines and arcs gives a wall; a closed shape gives a tube. `thinSide` puts the wall on
   * the right of the chain as drawn from its first end (for a closed shape, outside it), on the other side, or
   * centered on the profile. Absent: one side. The profile must hold lines and arcs only. Not with `taper`.
   */
  thin?: number;
  thinSide?: "one" | "other" | "mid";
}

/**
 * A rib (SolidWorks: Rib): the open line or chain of a profile, extended along its ends, carried in the plane of the
 * profile toward the part until it meets the part, and given a thickness square to the plane. `direction` picks the
 * side of the chain the rib grows toward (left or right of the line from the first to the last end of the chain);
 * absent, the side from which the rib is closed in by the part, the smaller rib when both sides are.
 */
export interface RibFeature extends FeatureBase, BodyScope {
  type: "rib";
  sketch: string;
  thickness: number;
  /** Where the thickness lies about the profile plane: both sides, the side the normal points to, or the other. Absent: both. */
  side?: "mid" | "one" | "other";
  direction?: "left" | "right";
}

export interface RevolveFeature extends FeatureBase, BodyScope {
  type: "revolve";
  sketch: string;
  axis: "x" | "y"; // sketch axis through the sketch origin
  /** The axis moved this far (mm) within the profile plane, across itself: along profile Y for axis x, along profile X for axis y. */
  offset?: number;
  /** The axis (and its offset) turned this many degrees about the profile normal, counterclockwise seen from the normal side: an axis that lies in the plane of the profile at a slant to the sketch axes. Absent: 0. */
  tilt?: number;
  angle: number; // degrees
  op: "add" | "cut";
}

/**
 * A profile carried along a path. `sketch` holds the closed cross-section and `path` the line the cross-section
 * follows: an open chain of lines and arcs, a closed loop of them, or a circle. The cross-section should be drawn
 * where the path starts, on a plane the path leaves squarely.
 */
export interface SweepFeature extends FeatureBase, BodyScope {
  type: "sweep";
  sketch: string;
  /** A profile holding the path, or a helix feature. Along a helix the cross-section keeps its place relative to the axis of the helix, as a thread or a spring does. */
  path: string;
  op: "add" | "cut";
  /** Along a helix: the cross-section is turned square to the path at its start and kept square to it, so that a round wire is a true tube. Otherwise it keeps its place relative to the axis. */
  square?: boolean;
}

/**
 * A helix, the path of a sweep. The helix turns about the line through the center of the circle in `sketch`, square
 * to the plane of that profile, and starts on the circle. A helix adds nothing to the part by itself.
 */
export interface HelixFeature extends FeatureBase {
  type: "helix";
  /** A profile holding one circle, which sets the radius, the axis and the start of the helix. */
  sketch: string;
  /** Rise per turn, mm. */
  pitch: number;
  /** Number of turns, which need not be whole. */
  turns: number;
  /** Where the helix starts on the circle: degrees from the x axis of the profile, counterclockwise about its normal. */
  start?: number;
  /** A left-hand helix: it turns clockwise as seen looking back along the rise from its end. Otherwise it turns counterclockwise about the rise (right-hand). */
  clockwise?: boolean;
  /** Rises against the normal of the profile plane. */
  reverse?: boolean;
  /** Degrees: the radius grows along the rise by tan(taper) per unit of rise (shrinks for a negative angle). */
  taper?: number;
  /** Further sections, each continuing from the end of the one before with a pitch and turns of its own (the closed ends of a spring). */
  more?: { pitch: number; turns: number }[];
}

/**
 * A sheet metal part. From an open chain of lines in `sketch`: the chain is one face of the sheet, the thickness lies
 * to the left of the chain (to the right with `flip`), the sheet is `width` wide along the normal of the profile
 * plane, and each corner becomes a bend with inner radius `radius`. From a closed shape: a flat plate of the
 * thickness, along the normal (against it with `flip`). The flat pattern unrolls a bend of angle θ to a length of
 * θ (radius + kFactor × thickness).
 */
export interface SheetFeature extends FeatureBase, BodyScope {
  type: "sheet";
  sketch: string;
  thickness: number;
  radius: number;
  width: number;
  kFactor: number;
  flip?: boolean;
  /** The relief cut where a flange is narrower than its edge (default: rectangular, one thickness wide and deep). */
  relief?: { kind: "rect" | "round"; width: number; depth: number };
  /** What the sheet metal check enforces. A limit that is absent is not checked. */
  limits?: { minFlange?: number; holeToBend?: number; minHole?: number; holeToEdge?: number };
}

/**
 * A flange on a straight outer edge of a sheet metal panel. The flange turns toward the face of the sheet that the edge
 * was picked on (the other face with `flip`) by `angle` degrees. `length` runs from the outer virtual sharp of the bend
 * to the free end. The position tells where the bend sits: "inside" puts the outer face of a flange of 90 degrees flush
 * with the end of the panel, "outside" the inner face, "bend" starts the bend at the end of the panel. `start` and
 * `end` stop the flange short of the ends of the edge.
 */
export interface EdgeFlangeFeature extends FeatureBase {
  type: "edgeflange";
  edge: EdgeSig;
  angle: number;
  length: number;
  position: "inside" | "outside" | "bend";
  flip?: boolean;
  start?: number;
  end?: number;
}

/**
 * Edge flanges along a chain of straight outer edges of a sheet metal panel, each edge meeting the next at a corner, with a
 * miter at each corner. `edges` lie in order along the chain; the angle, length and position are those of an edge flange.
 */
export interface MiterFlangeFeature extends FeatureBase {
  type: "miterflange";
  edges: EdgeSig[];
  angle: number;
  length: number;
  position: "inside" | "outside" | "bend";
  flip?: boolean;
}

/**
 * A hem on a straight outer edge of a sheet metal panel: the edge folds back flat against the panel, `length` long past
 * the bend. A closed hem has no room between the flange and the panel; an open hem leaves `gap`.
 */
export interface HemFeature extends FeatureBase {
  type: "hem";
  edge: EdgeSig;
  kind: "closed" | "open";
  length: number;
  gap: number;
  flip?: boolean;
  start?: number;
  end?: number;
}

/**
 * A jog: two bends of one angle in opposite senses along the first line of a profile on a panel, which carry the part
 * on the `side` of the line a height `offset` (mm, between the two flat parts) up (a positive angle) or down.
 */
export interface JogFeature extends FeatureBase {
  type: "jog";
  sketch: string;
  angle: number;
  side: 1 | -1;
  offset: number;
}

/**
 * A corner where two edge flanges `a` and `b` (ids of edge flange features) of one panel meet. Each flange is shortened
 * at the corner so that the bend zones of the two do not overlap in the flat, `gap` apart. "gap" shortens both
 * flanges; "overlap" lets `a` run to the corner and shortens `b`; "closed" runs both on until they meet, mitered at the
 * plane that halves the corner, `gap` apart. `relief` cuts a square or a circle of `size` in the panel at the corner,
 * or none (a tear).
 */
export interface CornerFeature extends FeatureBase {
  type: "corner";
  a: string;
  b: string;
  relief: "rect" | "round" | "tear";
  size?: number;
  close: "gap" | "overlap" | "closed";
  gap: number;
}

/**
 * A bend along a line of a profile on a flat panel of the sheet. The line must lie in the plane of the panel. `side`
 * is +1 to move the part of the panel left of the line (first end to second, seen from the face the normal points out
 * of), -1 for the part right of it. A positive `angle` (degrees) turns that part toward the normal, a negative one away.
 */
export interface SketchBendFeature extends FeatureBase {
  type: "sketchbend";
  sketch: string;
  angle: number;
  side: 1 | -1;
}

/**
 * A cut or a hole through the sheet, from the closed shapes of a profile on a panel: square to the panel, laid on the
 * flat sheet, so that a cut across a bend is a cut in the flat panels and in the bend.
 */
export interface SheetCutFeature extends FeatureBase {
  type: "sheetcut";
  sketch: string;
}

/**
 * A solid stretched through two or more profiles on different planes, in the order listed. Each profile holds one
 * closed shape. With `ruled` the sides between neighboring profiles are straight; otherwise one smooth skin.
 */
export interface LoftFeature extends FeatureBase, BodyScope {
  type: "loft";
  sketches: string[];
  op: "add" | "cut";
  ruled?: boolean;
}

export interface FilletFeature extends FeatureBase {
  type: "fillet";
  radius: number;
  edges: EdgeSig[];
  /**
   * Radii of their own at vertices of the edges, and between them a smooth or a straight change of radius. A vertex
   * or an edge without a radius here has `radius`. Absent for one radius all round.
   */
  variable?: { transition: "smooth" | "straight"; points: FilletPoint[] };
}

/**
 * A radius at a point of the edges of a fillet, in the frame where the fillet is built. It belongs to the nearest
 * vertex of the chosen edges, so it follows the part through an edit; with `along` it belongs to the nearest place on
 * an edge instead.
 */
export interface FilletPoint {
  at: V3;
  radius: number;
  along?: boolean;
}

/** A place of a variable fillet that has a radius, as the built fillet reports it: the vertices and the points along. */
export interface FilletMark {
  at: V3;
  radius: number;
  along?: boolean;
}

export interface ChamferFeature extends FeatureBase {
  type: "chamfer";
  distance: number;
  edges: EdgeSig[];
  /**
   * The angle in degrees between the chamfer and the face that the distance runs along; absent (or 45) for two equal
   * distances. The distance runs along the face of each edge that looks most nearly up, or along the other face with
   * `flip`.
   */
  angle?: number;
  flip?: boolean;
  /**
   * The edges, by their place in `edges`, whose distance runs along the other face from the one `flip` gives. A rod
   * chamfered alike at both ends needs one: the face that looks most nearly up is the end face at the top and the side
   * of the rod at the bottom.
   */
  flipEdges?: number[];
}

export interface ShellFeature extends FeatureBase {
  type: "shell";
  thickness: number;
  faces: FaceSig[]; // faces removed to open the shell
  /**
   * Where two inner walls part at a corner, the gap is rounded ("arc", the default) or the walls run on until they meet
   * ("intersection", as SolidWorks makes them). The other way is tried if the first cannot be built.
   */
  join?: "arc" | "intersection";
}

/**
 * Faces tilted by an angle, as on a part that must come out of a mold. Each face turns about the line where the face
 * meets the neutral plane, away from the pull direction: the normal of the neutral plane, or the opposite with `flip`.
 */
export interface DraftFeature extends FeatureBase {
  type: "draft";
  faces: FaceSig[];
  neutral: PlaneRef;
  /** Degrees, between 0 and 90. */
  angle: number;
  flip?: boolean;
}

export interface PatternFeature extends FeatureBase {
  type: "pattern";
  /** The feature (an extrude, revolve or hole) whose tool body is repeated; with `sources`, the first of them. */
  source: string;
  /**
   * Several features repeated together, in the order of the feature list (`source` is the first): a boss and the hole
   * in it, or a boss and the fillet on its edges. A fillet or chamfer among them rounds the matching edges of each
   * copy of the geometry the other features make. Absent for one source.
   */
  sources?: string[];
  /** linear: along a line; circular: around an axis; sketch: to the centers of the circles of the sketch `sketch`. */
  kind: "linear" | "circular" | "sketch";
  axis: "x" | "y" | "z";
  /** A reference axis of the part to repeat along or around, in place of `axis`. */
  datum?: string;
  count: number;
  spacing: number; // mm for linear; total degrees for circular
  /**
   * A second direction of a linear pattern, which makes a grid: `count2` rows (the first row included) `spacing2` mm
   * apart along `axis2`, or along the reference axis `datum2`. A count2 below 2 leaves one row.
   */
  axis2?: "x" | "y" | "z";
  datum2?: string;
  count2?: number;
  spacing2?: number;
  /**
   * A pattern of kind "sketch": the sketch whose circles place the copies. Each copy is moved, in the plane of the
   * sketch, from the middle of the original to the center of a circle; a circle at the middle of the original is
   * left out.
   */
  sketch?: string;
}

/** The ids of the features a pattern repeats: `sources`, or the one `source`. */
export function patternSources(f: { source: string; sources?: string[] }): string[] {
  return f.sources?.length ? f.sources : [f.source];
}

// ---- Hole tool (types for src/holes.ts) ----
export type HoleKind = "simple" | "counterbore" | "countersink" | "tapped" | "insert";
export type HoleFit = "close" | "normal" | "loose";

/**
 * Holes on one flat face. Positions are in the face frame (faceFrame of the face signature) and the holes
 * run into the part, against the outward normal. Choosing a standard size fills in the numbers; an edit
 * to any number then sets `custom`. Threads of a tapped hole are not modeled: the bore is the tap drill.
 */
export interface HoleFeature extends FeatureBase, BodyScope {
  type: "hole";
  face: FaceSig;
  /** The holes start on the plane through `face.c` square to `face.n` (a Hole Wizard hole placed on a datum plane), not on a face of the part. */
  fromPlane?: boolean;
  positions: V2[];
  kind: HoleKind;
  standard: "iso" | "inch";
  size: string; // id of a size in holes.ts
  fit: HoleFit; // clearance fit for simple, counterbore and countersink holes
  diameter: number; // bore; for a tapped hole the tap drill
  throughAll: boolean;
  /** With throughAll: the hole goes through the first material it meets and stops where it comes out (SolidWorks: Up To Next). */
  upToNext?: boolean;
  depth: number; // full-diameter depth from the face (blind holes; the 118 degree drill point is extra)
  /** A blind hole with a flat bottom and no drill point, as an end mill or a SolidWorks cut leaves it. */
  flatBottom?: boolean;
  cboreDia?: number;
  cboreDepth?: number;
  cskDia?: number;
  cskAngle?: number; // included angle, degrees
  /**
   * A slot in place of a round hole: each position is the center of a straight slot whose two ends are the round hole
   * described by the other fields, this far apart (center to center, mm). The slot lies along `slotAngle` degrees from
   * the x axis of the face. A blind slot has a flat bottom, and a counterbore or a countersink follows the whole slot.
   */
  slotLength?: number;
  slotAngle?: number;
  threadDepth?: number; // tapped holes
  thread?: string; // designation shown on the drawing, e.g. "M4x0.7"
  custom?: boolean; // a number was edited away from the standard
  /**
   * The upward direction of a 3D print, in the coordinates of the part: each bore and counterbore then takes a 45 degree
   * peak toward it (a teardrop), so the top of a hole that lies on its side prints without support. The peak is cut off
   * at the top of the circle, so the hole is no taller than drawn. Set only on the copy of the feature list that the 3D
   * Print panel builds (printmods.ts), never in a saved part.
   */
  teardrop?: V3;
}

export interface MirrorFeature extends FeatureBase {
  type: "mirror";
  plane: BasePlane;
  /** A reference plane of the part to mirror across, in place of `plane`. */
  datum?: string;
  /** An extrude, revolve or hole whose tool is mirrored alone: the part keeps the rest as it was. */
  source?: string;
  /** Whole bodies to mirror, in place of `source`: each mirror image is a body of its own (SolidWorks: Mirror of bodies). */
  bodies?: string[];
  /** The part becomes its own mirror image: the image replaces the body, where otherwise the body and its image are united. A mirrored part of an assembly (the opposite hand) is made this way. */
  replace?: boolean;
}

/**
 * Bodies combined into one: `target` with the bodies of `tools` added, cut away, or kept where all overlap
 * ("common"). The result keeps the place and the name of `target`; the tool bodies are used up.
 */
export interface CombineFeature extends FeatureBase {
  type: "combine";
  op: "add" | "cut" | "common";
  target: string;
  tools: string[];
}

/**
 * Bodies removed from the part: the bodies of `bodies` are deleted, or with `keep` every body except those. The part
 * must keep at least one body.
 */
export interface DeleteBodiesFeature extends FeatureBase {
  type: "deletebodies";
  bodies: string[];
  keep?: boolean;
}

/**
 * A body cut in two by a plane or by a face (any surface, extended past its edges: a face with `t` set is taken as the
 * surface it lies on, a flat face as its plane). Each piece is a body. The piece on the side the normal of the tool
 * points to keeps the id of `body`, the next is named for this feature (`id`), a third `id:2`, and so on. The cut faces
 * are named `id.cut0` for the first piece and `id.cut1` for the second.
 */
export interface SplitBodyFeature extends FeatureBase {
  type: "splitbody";
  /** The body to split; the first body when absent. */
  body?: string;
  at: PlaneRef;
}

/**
 * A reference plane: a plane to draw a profile on and to mirror across. The plane starts as `from`. With `about`,
 * the plane passes through that line and is turned about the line by `angle` degrees (0 keeps the tilt of `from`);
 * a line that crosses `from` is first laid along it. `offset` then moves the plane along its own normal. A
 * reference plane adds nothing to the solid.
 */
export interface PlaneFeature extends FeatureBase {
  type: "plane";
  from: PlaneRef;
  about?: AxisRef;
  angle: number;
  offset: number;
}

/**
 * A reference axis: a line to repeat a feature around or along. The axis follows an edge (a straight edge, or the
 * center line of a round edge), or lies where two planes cross. A reference axis adds nothing to the solid.
 */
export interface AxisFeature extends FeatureBase {
  type: "axis";
  on: { kind: "edge"; sig: EdgeSig } | { kind: "planes"; a: PlaneRef; b: PlaneRef };
}

/**
 * Turn and move the whole body: the chosen flat face becomes the bottom, lying on the XY plane (or the top, with
 * `up`), the body is turned by `spin` degrees about z, and its middle is put over the origin. With no face the
 * body is only turned and set down on the XY plane.
 */
export interface OrientFeature extends FeatureBase {
  type: "orient";
  face?: FaceSig;
  up?: boolean;
  spin: number;
}

/**
 * Move the part, or add moved copies of the part: a turn of `angle` degrees (right-hand rule) about a line, then a
 * shift (dx, dy, dz), mm. The line runs along `axis` through `at` (the origin when left out), or along a reference
 * axis of the part (`datum`). With `copy`, the part stays where it is and `count` copies join the part, each moved
 * once more than the one before.
 */
export interface MoveFeature extends FeatureBase {
  type: "move";
  dx: number;
  dy: number;
  dz: number;
  angle: number;
  /** A world axis, or any direction (from an imported part). */
  axis: "x" | "y" | "z" | V3;
  at?: V3;
  datum?: string;
  copy?: boolean;
  count?: number;
}

/**
 * Move a flat face along its normal: a positive distance adds material in front of the face, a negative distance
 * removes material behind the face. The bevels, rounds and other faces that lean toward the same side and touch
 * the face move with the face, so a chamfered or filleted edge keeps its size; with `alone` only the face moves.
 */
export interface PushPullFeature extends FeatureBase {
  type: "pushpull";
  face: FaceSig;
  distance: number;
  alone?: boolean;
  /**
   * With `alone` and a push outward: the flat faces next to the face that lean toward the push carry on in their own
   * planes, as for a Move Face in SolidWorks, so a ramp beside a pocket floor stays a ramp instead of ending in a wall.
   */
  extend?: boolean;
}

/**
 * A thread on a round face: the outside of a shaft or the wall of a bore. `thread` is the designation as a callout writes
 * it ("M6x1", "1/4-20 UNC"; see src/threads.ts) and `tclass` the class of fit ("6g", "2A"; the usual class where it is
 * missing). The thread starts at one end of the face and runs `length` mm along it (0 for the whole face), from the other
 * end with `fromEnd`. A cosmetic thread leaves the solid as it is, and the drawing names the thread and draws its minor
 * diameter. With `modeled` the feature cuts the helical groove of the thread, which is slow to build.
 */
export interface ThreadFeature extends FeatureBase {
  type: "thread";
  face: FaceSig;
  thread: string;
  tclass?: string;
  length: number;
  fromEnd?: boolean;
  modeled?: boolean;
  /** A left-hand thread. Otherwise the thread is right-hand. */
  leftHand?: boolean;
}

/**
 * The start of the error for a part whose geometry is held in the geometry cache of the desktop app but is not in
 * the cache of this computer (another computer, or a cleared cache). The window then reads the STEP file again.
 */
export const MISSING_GEOMETRY = "The geometry of this part is not in the cache of this computer";

/**
 * True if the parts of a STEP file kept in the geometry cache under `key` (a hash of the file) were read by the first
 * reader, which mended the parts as it read them. The reader since mends each distinct part once after the read, and
 * its key ends in "-2". The two can make slightly different solids, so the parts of an assembly saved with the first
 * reader are read again with the first reader.
 */
export const legacyKey = (key: string): boolean => !/-\d+$/.test(key);

/** A solid brought in from a STEP file; later features cut, fillet and add to it. */
export interface ImportFeature extends FeatureBase, BodyScope {
  type: "import";
  /**
   * "step": the text of a STEP file. "brep": the solid in the kernel's own text form, which reads back many times
   * faster (the pieces of a large assembly file are kept this way). "ref": the name of the solid in the geometry
   * cache of the desktop app, for parts of a large STEP file; the document then holds no geometry.
   */
  format: "step" | "brep" | "ref";
  data: string;
  /** With format "ref": the STEP file the solid came from, read again where the cache of the computer lacks the solid. */
  source?: string;
}

export type Feature =
  | ImportFeature
  | SketchFeature
  | ExtrudeFeature
  | RevolveFeature
  | RibFeature
  | SweepFeature
  | HelixFeature
  | SheetFeature
  | EdgeFlangeFeature
  | MiterFlangeFeature
  | SketchBendFeature
  | CornerFeature
  | HemFeature
  | JogFeature
  | SheetCutFeature
  | LoftFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature
  | DraftFeature
  | PatternFeature
  | HoleFeature
  | MirrorFeature
  | CombineFeature
  | DeleteBodiesFeature
  | SplitBodyFeature
  | PlaneFeature
  | AxisFeature
  | OrientFeature
  | MoveFeature
  | PushPullFeature
  | ThreadFeature;

export type Finish = "machined" | "polished" | "matte" | "black" | "painted";

export interface Material {
  name: string;
  density: number; // g/cm^3
}

/** A named value: the expression may use numbers, units, functions and other parameters. */
export interface Param {
  name: string;
  expr: string;
  note?: string;
}

/** A configuration of a part: the expression of each parameter by name, and the ids of the suppressed features. */
export interface PartConfig {
  id: string;
  name: string;
  params: Record<string, string>;
  suppressed: string[];
}

export interface PartDocument {
  format: "mill-part";
  version: 1;
  name: string;
  /** Display unit for lengths. The numbers of the part are millimeters either way. */
  units: "mm" | "in";
  features: Feature[];
  material?: Material;
  /** The names of bodies the user renamed, by body id; the others are Body 1, Body 2, ... in order. */
  bodyNames?: Record<string, string>;
  /** The surface finish, for the quick render only: nothing about the shape or the mass. Machined if absent. */
  finish?: Finish;
  /** The color of the part in the Render view, "#rrggbb" (an anodized or painted color): the color of the material if absent. */
  color?: string;
  /**
   * What a parts list shows of the part besides its name and its part number (the part number is `drawing.number`,
   * which the title block shows too): a description, and the vendor of a bought part.
   */
  description?: string;
  vendor?: string;
  /** Named values that expressions in feature fields and sketch dimensions can use. */
  params?: Param[];
  /**
   * Configurations: named variants of the part, each a set of parameter values and of suppressed features. The
   * parameters and the features of the document always hold the configuration in use (`config`), and an edit goes
   * to that configuration (configs.ts).
   */
  configs?: PartConfig[];
  /** The id of the configuration in use. */
  config?: string;
  /** Drawing sheet choices (Export > Drawing); missing fields take the defaults of drawingOf. */
  drawing?: Partial<DrawingSettings>;
  /**
   * Present when the document in memory is a 2D design (twod.ts): the one sketch feature holds its shapes, and this
   * holds the layers and the sheet choices. A 2D design is written to a file as a TwoDDocument.
   */
  twod?: TwoDSettings;
}

// ---------- 2D designs ----------

/** A layer of a 2D design. Shapes name their layer by `id`; the name is what a DXF file carries. */
export interface Layer {
  id: string;
  name: string;
  /** Display color, "#rrggbb". */
  color: string;
  visible: boolean;
  locked: boolean;
}

/** The choices for the sheet of the PDF of a 2D design. A scale of 0 fits the design to the sheet. */
export interface TwoDSheet {
  size: SheetSize;
  scale: number;
  number: string;
  drawnBy: string;
  revision: string;
  /** Draw the dimensions and callouts of the design on the sheet. */
  dimensions: boolean;
}

/** What a 2D design holds besides its shapes. */
export interface TwoDSettings {
  layers: Layer[];
  /** The id of the layer that new shapes go to. */
  current: string;
  sheet?: Partial<TwoDSheet>;
}

/** The file format of a 2D design: shapes and dimensions as a profile holds them, and the layers. */
export interface TwoDDocument {
  format: "mill-2d";
  version: 1;
  name: string;
  units: "mm" | "in";
  profiles: Profile[];
  dims?: SketchDim[];
  layers: Layer[];
  current: string;
  sheet?: Partial<TwoDSheet>;
}

// ---------- drawing sheet settings ----------

export type SheetSize = "A" | "B" | "C" | "D" | "A4" | "A3" | "A2" | "A1";
export type DrawingSheetName = "auto" | SheetSize;
/** ANSI A to D and ISO A4 to A1, landscape, in millimeters. */
export const SHEETS: { size: SheetSize; w: number; h: number; label: string }[] = [
  { size: "A", w: 11 * 25.4, h: 8.5 * 25.4, label: "ANSI A (11 x 8.5 in)" },
  { size: "B", w: 17 * 25.4, h: 11 * 25.4, label: "ANSI B (17 x 11 in)" },
  { size: "C", w: 22 * 25.4, h: 17 * 25.4, label: "ANSI C (22 x 17 in)" },
  { size: "D", w: 34 * 25.4, h: 22 * 25.4, label: "ANSI D (34 x 22 in)" },
  { size: "A4", w: 297, h: 210, label: "ISO A4 (297 x 210 mm)" },
  { size: "A3", w: 420, h: 297, label: "ISO A3 (420 x 297 mm)" },
  { size: "A2", w: 594, h: 420, label: "ISO A2 (594 x 420 mm)" },
  { size: "A1", w: 841, h: 594, label: "ISO A1 (841 x 594 mm)" },
];
/**
 * Standard drawing scales, paper / model, largest first. Neighboring scales differ by at most a factor of 1.5, so
 * the views at the scale chosen automatically fill most of the sheet.
 */
export const SCALES = [20, 15, 10, 8, 6, 5, 4, 3, 2, 1.5, 1, 1 / 1.5, 1 / 2, 1 / 2.5, 1 / 3, 1 / 4, 1 / 5, 1 / 6, 1 / 8, 1 / 10, 1 / 15, 1 / 20];
/** A scale as a drawing names it: 3:1, 1:1, 1:2.5. */
export const scaleLabel = (s: number): string => (s >= 1 ? `${Number(s.toPrecision(3))}:1` : `1:${Number((1 / s).toPrecision(3))}`);
/** Changes to one automatic dimension of the drawing, keyed by what the dimension measures. */
export interface DimOverride {
  hidden?: boolean;
  tol?: { sym: number } | { upper: number; lower: number }; // mm
  prefix?: string;
  suffix?: string;
  /** An ISO fit class (H7, g6...) in place of a tolerance: the size gets the class and its limits. */
  fit?: string;
  /** A diameter callout names a thread (M8x1.25, 1/4-20 UNC): the callout reads the thread, drawn as a thin arc. */
  thread?: string;
  /** A linear or ordinate dimension moved by hand: paper mm farther from the view (negative: closer). */
  offset?: number;
  /** A callout moved by hand: the bend of its leader, paper mm from the origin of the view it points into. */
  at?: V2;
  /** With a tolerance block: the decimals of this dimension, which choose its tolerance class (default: the sheet's). */
  dp?: number;
  /** A radius that no view shows as a visible arc: dimension it on a hidden arc. */
  hiddenArc?: boolean;
  /** A bolt circle given by its radius (R1.391) in place of its diameter. */
  radius?: boolean;
}
/** A line of the revision block. */
export interface DrawingRevision {
  rev: string;
  description: string;
  date: string;
  approved: string;
}
/**
 * The tolerance block: the tolerance of each class of decimals, in the drawing's units. Millimeters list the classes
 * X, X.X, X.XX and X.XXX; inches list .X, .XX, .XXX and .XXXX. A class of 0 is left out of the block.
 */
export interface ToleranceBlock {
  mm: number[];
  inch: number[];
}
/** Revision letters leave out I, O, Q, S, X and Z (ASME Y14.35). */
const REV_LETTERS = "ABCDEFGHJKLMNPRTUVWY";

/**
 * The revision after `last`: A after none, the next number after a number, and the next letter after a letter, with
 * AA after Y, AB after AA and BA after AY (ASME Y14.35). A revision Mill cannot count on from gives "".
 */
export function nextRevision(last: string): string {
  const rev = last.trim().toUpperCase();
  if (!rev) return "A";
  if (/^\d+$/.test(rev)) return String(Number(rev) + 1);
  if (![...rev].every((c) => REV_LETTERS.includes(c))) return "";
  const out = [...rev];
  for (let k = out.length - 1; k >= 0; k--) {
    const at = REV_LETTERS.indexOf(out[k]);
    if (at < REV_LETTERS.length - 1) {
      out[k] = REV_LETTERS[at + 1];
      return out.join("");
    }
    out[k] = REV_LETTERS[0];
  }
  return REV_LETTERS[0] + out.join("");
}

export const TOL_CLASSES = { mm: [0, 1, 2, 3], inch: [1, 2, 3, 4] };
export const TOL_DEFAULT: ToleranceBlock = { mm: [1, 0.2, 0.13, 0.05], inch: [0.1, 0.01, 0.005, 0.0005] };
/** The general tolerance note of a new drawing, in its units (tolStyle "note"). */
export const TOL_NOTE_DEFAULT = { mm: "\u00b10.1 unless noted", inch: "\u00b1.005 unless noted" };
export const GENERAL_NOTES_DEFAULT = "INTERPRET DIMENSIONS AND TOLERANCES PER ASME Y14.5-2018.\nALL DIMENSIONS ARE IN MILLIMETERS.";
/** A detail view: a circle on one of the views, drawn again larger elsewhere on the sheet. */
export interface DetailView {
  view: "front" | "top" | "right" | "left" | "back" | "bottom";
  /** Center and radius of the circle in the coordinates of that view, mm of the part. */
  c: V2;
  r: number;
  /** How many times larger than the sheet scale the detail is drawn. */
  k: number;
  /** Moved by hand: the center of the enlarged view with its label, paper mm on the sheet. */
  at?: V2;
  /** The sheet the enlarged view stands on, numbered from 1; without it, the sheet of the view it enlarges. */
  sheet?: number;
}
/** One step of an offset section: past `at` along the cutting line, the plane stands at `offset` (both mm from the middle of the box). */
export interface SectionStep {
  at: number;
  offset: number;
}
/**
 * A section view added to the drawing (src/drawviews.ts). The plane is normal to `axis`, `offset` mm from the middle of
 * the box; with `steps` the cutting line steps from one plane to the next (an offset section). A section stands out of
 * projection under its name unless it `replaces` the view that looks along the cut (front for y, right for x, top for z).
 */
export interface SectionView {
  axis: "x" | "y" | "z";
  offset: number;
  steps?: SectionStep[];
  replaces?: boolean;
  /** Moved by hand: the center of the view with its label, paper mm on the sheet. */
  at?: V2;
  /** The sheet the view stands on, numbered from 1; without it, the sheet of the view that carries the cutting line. */
  sheet?: number;
}
/**
 * An auxiliary view: the part seen square to an inclined flat face, which shows in its true shape. `c` is a point of
 * the face and `n` its normal pointing out of the part, in part coordinates.
 */
export interface AuxView {
  c: V3;
  n: V3;
  at?: V2;
  sheet?: number;
}
/**
 * A break: the part is shortened along `axis` by leaving out the stretch from `from` to `to` (part coordinates, mm).
 * The views along that axis close the gap and show break lines; dimensions across the break keep the true length.
 */
export interface PartBreak {
  axis: "x" | "y" | "z";
  from: number;
  to: number;
}
/** A note on the sheet: lines of text, at the top left corner given (paper mm), or in free space when not moved. */
export interface DrawingNote {
  text: string;
  at?: V2;
  /** The sheet the note stands on, numbered from 1 (default 1). */
  sheet?: number;
}
/** The views a drawing can show, each on one of its sheets. */
export type SheetView = "front" | "top" | "right" | "left" | "back" | "bottom" | "iso";
/** The most sheets a drawing can have. */
export const MAX_SHEETS = 4;
/**
 * What a mark placed by hand attaches to: a point on a line of a view (u, v in the coordinates of the view, mm of the
 * part) with the unit normal n pointing out of the material, or a dimension by its key.
 */
export interface MarkTarget {
  view?: Exclude<SheetView, "iso">;
  u?: number;
  v?: number;
  n?: V2;
  dim?: string;
}
/** Lay of a surface (ASME Y14.36): parallel, perpendicular, crossed, multidirectional, circular, radial, particulate. */
export type FinishLay = "" | "=" | "\u22a5" | "X" | "M" | "C" | "R" | "P";
/** A surface finish symbol placed by hand. */
export interface FinishMark {
  target: MarkTarget;
  /** Roughness average Ra in micrometers (inch drawings: microinches), as typed. */
  ra: string;
  /** "required": material removal by machining (a bar on the symbol); "prohibited": a circle; "any": the plain symbol. */
  removal: "required" | "prohibited" | "any";
  lay: FinishLay;
  /** Machining allowance, in the units of the drawing, as typed. */
  allowance: string;
  /** The symbol stands on the other side of the edge. */
  flip?: boolean;
  /** Moved by hand: paper mm from where the sheet puts it. */
  off?: V2;
}
export type GdtChar = "position" | "flatness" | "perpendicularity" | "parallelism" | "profile" | "runout" | "totalrunout";
/** A datum feature symbol or a feature control frame placed by hand (ASME Y14.5). */
export interface GdtMark {
  target: MarkTarget;
  kind: "datum" | "frame";
  /** The letter of a datum feature symbol. */
  letter: string;
  char: GdtChar;
  /** The tolerance in millimeters (shown in inches on an inch drawing), 0 for none. */
  tol: number;
  dia: boolean;
  /** Material condition of the tolerance: maximum, least, or none. */
  mod: "" | "M" | "L";
  /** Datum references in order, up to three. */
  refs: { letter: string; mod: "" | "M" | "L" }[];
  /** The symbol stands on the other side of the edge. */
  flip?: boolean;
  off?: V2;
}
/**
 * A flag note (ASME Y14.2): a triangle holding the number of a general note, beside the feature, dimension or balloon
 * the note applies to. The same triangle stands in place of the number in the list of general notes.
 */
export interface FlagMark {
  target: MarkTarget;
  /** The number of the general note, from 1, as the sheet numbers the lines of the general notes. */
  note: number;
  /** Moved by hand: paper mm from where the sheet puts it. */
  off?: V2;
}
/** The holes of a view in a table, with a tag beside each hole, in place of the callouts and position dimensions. */
export interface HoleTable {
  view: Exclude<SheetView, "iso">;
  /** X and Y run from the low corner of the part in the view, from its center, or from the first hole. */
  origin: "corner" | "center" | "first";
  /** Moved by hand: the upper left corner of the table, paper mm. */
  at?: V2;
}
export interface DrawingSettings {
  sheet: DrawingSheetName;
  scale: "auto" | number; // paper / model
  /**
   * How many sheets the drawing has, 1 to MAX_SHEETS, all of one size and scale. The projected views go on the sheets
   * in the way that gives the largest scale; the first sheet carries the general notes and the full title block.
   */
  sheetCount: number;
  /** Views put on a sheet by hand, numbered from 1; a view without an entry goes where the layout puts it. */
  onSheet: Partial<Record<SheetView, number>>;
  /**
   * Projected views drawn by themselves at a scale of their own, larger than the sheet's, out of projection and under
   * their name and scale. A view without an entry is enlarged when its positions crowd at the sheet scale; 0 keeps it
   * in projection at the sheet scale. The front view is not enlarged.
   */
  viewScales: Partial<Record<"top" | "right" | "left" | "back" | "bottom", number>>;
  /** The left, back and bottom views start off. */
  views: { front: boolean; top: boolean; right: boolean; left: boolean; back: boolean; bottom: boolean; iso: boolean };
  /**
   * A new drawing: the sheet draws the fewest views that call out what the drawing must give, with a section through
   * a blind hole whose depth no view gives (drawing.ts chooseViews). The sheet reports the views and sections it drew;
   * once they are adopted the flag is false.
   */
  autoViews: boolean;
  section: boolean;
  /** Axis the section plane is normal to: y replaces the front view, x the right view, z the top view. */
  sectionAxis: "x" | "y" | "z";
  /** Distance of the section plane from the middle of the bounding box, mm (clamped inside the box). */
  sectionOffset: number;
  dimStyle: "baseline" | "ordinate";
  decimals: number; // 0 to 4
  units: "mm" | "inch"; // inch shows the millimeter value in brackets
  /**
   * "block": the title block lists a tolerance for each number of decimals, and each value keeps its trailing zeros
   * to show its class (25.0, 12.50). "note": one general tolerance note covers the sheet, and trailing zeros are
   * dropped. A new drawing takes the block; a saved drawing without this field keeps its note.
   */
  tolStyle: "block" | "note";
  tolBlock: ToleranceBlock;
  /** The tolerance of angles in the tolerance block, degrees. */
  tolAngle: number;
  tolerance: string; // general tolerance note of the title block (tolStyle "note")
  drawnBy: string;
  number: string;
  revision: string;
  /** The revision block in the upper right corner of the sheet; empty leaves the block out. */
  revisions: DrawingRevision[];
  /** The general notes in the upper left (or upper right) corner, one per line, numbered under NOTES, UNLESS OTHERWISE SPECIFIED. */
  generalNotes: string;
  /** Text height of the general notes in mm; absent prints the notes at the height of the dimensions (TEXT_H). */
  noteTextH?: number;
  /** Zone ticks and labels around the border: columns numbered from the right, rows lettered from the bottom. */
  zones: boolean;
  /**
   * Geometric tolerancing (ASME Y14.5): datums A, B and C on the faces the part is measured from, a position frame
   * under each hole callout, hole positions and bolt circles as basic dimensions, and a general profile note. A new
   * drawing takes it; a saved drawing without this field does not.
   */
  gdt: boolean;
  /** Position tolerance of holes, a diameter at maximum material condition, mm. */
  gdtPosition: number;
  /** Flatness of datum A and perpendicularity of datums B and C, mm; 0 leaves the frames out. */
  gdtForm: number;
  /** The general profile of the surfaces to the datums, mm; 0 leaves the note out. */
  gdtProfile: number;
  overrides: Record<string, DimOverride>;
  details: DetailView[];
  /**
   * More kinds of views (src/drawviews.ts): sections on any plane, each with its own cutting line, auxiliary views, and
   * breaks that shorten a long part. The section of `section` above stays as it was.
   */
  sections: SectionView[];
  auxViews: AuxView[];
  breaks: PartBreak[];
  notes: DrawingNote[];
  /**
   * Annotations placed by hand (drawnotes.ts): surface finish symbols, datum feature symbols and feature control
   * frames, the general finish (Ra in micrometers or microinches, "" for none) and the hole table of a view. A saved
   * drawing without these has none.
   */
  finishes: FinishMark[];
  gdtMarks: GdtMark[];
  /** Flag notes, on part and assembly drawings alike; a saved drawing without them has none. */
  flags: FlagMark[];
  finishGeneral: string;
  holeTable?: HoleTable;
  /**
   * Views moved by hand, paper mm. The front view carries the other projections with it, and the right view carries
   * the back view; each also moves by its own entry (see moveAlone in drawing.ts, which moves one view and holds the
   * rest). The isometric view is placed by its center.
   */
  moves: { front?: V2; top?: V2; right?: V2; left?: V2; back?: V2; bottom?: V2; iso?: V2 };
  /**
   * The isometric view at a scale of its own (paper / model), about its center. The projected views all take the
   * sheet's scale: entries for them, from older files, are not used.
   */
  scales: { front?: number; top?: number; right?: number; left?: number; back?: number; bottom?: number; iso?: number };
  /** How many to make, for the title block; empty leaves the box out. */
  quantity: string;
  /** A material for the title block in place of the part's own ("" keeps the part's, "none" leaves it out). */
  material: string;
  /**
   * A drawing of an assembly: the part number and the description of a part in the parts list, by part id, where
   * they were set on the drawing. A part without an entry takes its own drawing number and its name. `qty` is written
   * in the QTY column in place of the count placed, as "AR" (as required) for an adhesive or a shim.
   */
  items?: Record<string, { number?: string; name?: string; qty?: string }>;
  /**
   * A drawing of an assembly: the materials of the items in the general notes of the first sheet ("MATERIAL OF ITEM 2:
   * STEEL 4140"), in place of a MATERIAL column in the parts list.
   */
  materialNotes?: boolean;
  /**
   * A drawing of an assembly with sub-assemblies: each part on its own line of the parts list, in place of one line for
   * each sub-assembly (the parts of a sub-assembly are listed on the drawing of the sub-assembly).
   */
  subassembliesAsParts?: boolean;
  /**
   * A drawing of an assembly: false leaves out the drawings of the made parts, which otherwise follow the sheets of the
   * assembly, each part on sheets of its own.
   */
  partSheets?: boolean;
  /**
   * A drawing of an assembly: the lines of the parts list (by the keys of `items`) drawn again on sheets of their own,
   * after the sheets of the assembly, at the largest scale that fits.
   */
  itemSheets?: string[];
  /**
   * A drawing of an assembly: the parts a section leaves whole (true) or cuts (false), by part id, in place of the
   * default. By default hardware, pins and shafts whose center line lies along the cutting plane are left whole.
   */
  whole?: Record<string, boolean>;
  /** A drawing of an assembly: the isometric view drawn exploded, each part moved out of its place. */
  explode?: ExplodeSettings;
  /** A drawing of a sheet metal part: the flat pattern as a view of the drawing (absent: shown, placed by the sheet). */
  flat?: FlatViewSettings;
}

/** The flat pattern view of a sheet metal part drawing. */
export interface FlatViewSettings {
  /** Left off the drawing. */
  hidden?: boolean;
  /** The sheet the view stands on, numbered from 1 (default: the sheet of the front view). */
  sheet?: number;
  /** Where the view was put by hand: the center of the view with its dimensions and label (paper mm). */
  at?: V2;
  /** The scale set by hand (paper / model); absent, the sheet scale or the next smaller standard scale that finds room. */
  scale?: number;
}

/** How an item of an assembly drawing moves in the exploded view: the direction and the distance, where set by hand. */
export interface ExplodeItem {
  /** Along an axis of the assembly, or "none" to stay with the part it is mated to; absent, along its mates. */
  dir?: "+x" | "-x" | "+y" | "-y" | "+z" | "-z" | "none";
  /** How far it moves from the part it is mated to, mm; absent, its own length along the way and a gap. */
  dist?: number;
}

/** The exploded isometric view of an assembly drawing. */
export interface ExplodeSettings {
  /** The automatic distances are multiplied by this (1 when absent). */
  spread?: number;
  /** The items set by hand, by the keys of `items`. */
  items?: Record<string, ExplodeItem>;
}

/** The units note of an inch drawing when Mill gave the millimeters in brackets. */
const OLD_INCH_NOTE = "ALL DIMENSIONS ARE IN INCHES; VALUES IN [ ] ARE IN MILLIMETERS.";

export const drawingOf = (d?: Partial<DrawingSettings>): DrawingSettings => ({
  sheet: "auto",
  scale: "auto",
  sheetCount: 1,
  section: false,
  sectionAxis: "y",
  sectionOffset: 0,
  dimStyle: "ordinate",
  autoViews: d === undefined,
  decimals: d === undefined ? 1 : 2,
  units: "mm",
  tolStyle: d === undefined ? "block" : "note",
  tolAngle: 0.5,
  tolerance: TOL_NOTE_DEFAULT[d?.units ?? "mm"],
  drawnBy: "",
  number: "",
  revision: "",
  generalNotes: d === undefined ? GENERAL_NOTES_DEFAULT : "",
  zones: true,
  gdt: d === undefined,
  gdtPosition: 0.25,
  gdtForm: 0.13,
  gdtProfile: 0.25,
  quantity: "",
  material: "",
  ...d,
  // An inch drawing saved with the note of a millimeter drawing (a default that did not follow the units) reads
  // ±0.1 in, which no one meant: it takes the inch note.
  ...(d?.units === "inch" && d.tolerance?.trim() === TOL_NOTE_DEFAULT.mm ? { tolerance: TOL_NOTE_DEFAULT.inch } : {}),
  // An inch drawing once gave the millimeters in brackets, and its note said so: the note now names inches alone.
  ...(d?.generalNotes?.includes(OLD_INCH_NOTE) ? { generalNotes: d.generalNotes.split(OLD_INCH_NOTE).join("ALL DIMENSIONS ARE IN INCHES.") } : {}),
  tolBlock: { mm: [...(d?.tolBlock?.mm ?? TOL_DEFAULT.mm)], inch: [...(d?.tolBlock?.inch ?? TOL_DEFAULT.inch)] },
  revisions: (d?.revisions ?? []).map((r) => ({ ...r })),
  views: { front: true, top: true, right: true, left: false, back: false, bottom: false, iso: true, ...d?.views },
  onSheet: { ...d?.onSheet },
  viewScales: { ...d?.viewScales },
  overrides: { ...d?.overrides },
  details: [...(d?.details ?? [])],
  sections: (d?.sections ?? []).map((q) => ({ ...q })),
  auxViews: (d?.auxViews ?? []).map((q) => ({ ...q })),
  breaks: (d?.breaks ?? []).map((q) => ({ ...q })),
  notes: [...(d?.notes ?? [])],
  finishes: (d?.finishes ?? []).map((m) => JSON.parse(JSON.stringify(m))),
  gdtMarks: (d?.gdtMarks ?? []).map((m) => JSON.parse(JSON.stringify(m))),
  flags: (d?.flags ?? []).map((m) => JSON.parse(JSON.stringify(m))),
  finishGeneral: d?.finishGeneral ?? "",
  ...(d?.holeTable ? { holeTable: { ...d.holeTable } } : {}),
  moves: { ...d?.moves },
  scales: { ...d?.scales },
  ...(d?.itemSheets ? { itemSheets: [...d.itemSheets] } : {}),
  ...(d?.whole ? { whole: { ...d.whole } } : {}),
  ...(d?.explode ? { explode: JSON.parse(JSON.stringify(d.explode)) as ExplodeSettings } : {}),
  ...(d?.flat ? { flat: { ...d.flat, ...(d.flat.at ? { at: [...d.flat.at] as V2 } : {}) } } : {}),
});

/**
 * The settings `fresh` of a new drawing with the title block of the drawing `old` kept: the drafter, the part number,
 * the revisions and the units (with the tolerance note of those units). What Reset drawing sets a drawing to.
 */
export const resetDrawingOf = (fresh: DrawingSettings, old: Partial<DrawingSettings>): DrawingSettings => {
  const units = old.units ?? fresh.units;
  return { ...fresh, drawnBy: old.drawnBy ?? fresh.drawnBy, number: old.number ?? fresh.number, revision: old.revision ?? fresh.revision, revisions: (old.revisions ?? []).map((r) => ({ ...r })), units, tolerance: TOL_NOTE_DEFAULT[units] };
};

/**
 * The settings of a drawing of an assembly: those saved, or for a new drawing the defaults of a new part drawing with
 * the isometric view as the only view (the main view of the sheet) and no geometric tolerancing.
 */
export const asmDrawingOf = (d?: Partial<DrawingSettings>): DrawingSettings =>
  d ? drawingOf(d) : { ...drawingOf(), autoViews: false, gdt: false, views: { front: false, top: false, right: false, left: false, back: false, bottom: false, iso: true } };

/**
 * The most parts placed in an assembly or sub-assembly that a drawing takes, the hardware not counted. A drawing of
 * more is hard to read; the hidden lines of a top-level assembly of thousands of parts also take hours and gigabytes
 * of memory, with no way to stop them.
 */
export const DRAWING_MAX_PARTS = 100;
/** The most placements a drawing takes, the hardware counted. */
export const DRAWING_MAX_PLACED = 500;

/** The message for a drawing of `count` placed parts besides the hardware (over DRAWING_MAX_PARTS), or with `all`, of `count` placements in all (over DRAWING_MAX_PLACED). */
export const drawingTooLarge = (count: number, what = "assembly", all = false): string =>
  all
    ? `A drawing takes at most ${DRAWING_MAX_PLACED} placed parts, hardware included; this ${what} has ${count}. Draw a sub-assembly instead, with Drawing… in the menu of the sub-assembly.`
    : `A drawing takes at most ${DRAWING_MAX_PARTS} placed parts besides the hardware; this ${what} has ${count}. Draw a sub-assembly instead, with Drawing… in the menu of the sub-assembly.`;

/** Corner radius of a rectangle, limited to what fits. */
export function cornerRadius(p: { w: number; h: number; cr?: number }): number {
  return Math.max(0, Math.min(p.cr ?? 0, Math.min(p.w, p.h) / 2 - 1e-6));
}

export function emptyDocument(name = "Untitled"): PartDocument {
  return { format: "mill-part", version: 1, name, units: "mm", features: [] };
}

/** The newest file version this Mill reads, of parts and of assemblies. */
export const FILE_VERSION = 1;

/**
 * Why a part document read from a file cannot be used, or null when it can: a newer file version, or a field of the
 * wrong type where the program reads it at once (parameters, expressions, profiles, dimensions). A file passes when
 * the parts that are read can be read; the rebuild reports a feature that is wrong in other ways.
 */
export function partProblem(doc: unknown): string | null {
  const d = doc as Record<string, any> | null;
  if (!d || typeof d !== "object" || d.format !== "mill-part" || !Array.isArray(d.features)) return "This is not a Mill part file";
  if (typeof d.version === "number" && d.version > FILE_VERSION) return `This part was saved by a newer version of Mill (file version ${d.version}). Update Mill to open the part`;
  const obj = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
  const texts = (v: unknown) => v === undefined || (obj(v) && Object.values(v as object).every((e) => typeof e === "string"));
  const damaged = (what: string) => `The part file is damaged: ${what}`;
  if (d.params !== undefined && !(Array.isArray(d.params) && d.params.every((q: any) => obj(q) && typeof q.name === "string" && typeof q.expr === "string"))) return damaged("the parameters are not a list of names and expressions");
  for (const [k, f] of (d.features as any[]).entries()) {
    if (!obj(f) || typeof f.id !== "string" || typeof f.type !== "string") return damaged(`feature ${k + 1} has no id or no type`);
    const name = typeof f.name === "string" ? f.name : f.id;
    if (!texts(f.exprs)) return damaged(`the expressions of ${name} are not text`);
    if (f.type !== "sketch") continue;
    if (!Array.isArray(f.profiles) || !f.profiles.every((p: any) => obj(p) && typeof p.type === "string" && texts(p.exprs))) return damaged(`the shapes of ${name} are not a list of shapes`);
    if (f.dims !== undefined && !(Array.isArray(f.dims) && f.dims.every((q: any) => obj(q) && (q.expr === undefined || typeof q.expr === "string")))) return damaged(`the dimensions of ${name} are not a list of dimensions`);
  }
  return null;
}

// ---------- vector helpers ----------

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const norm = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => {
  const l = norm(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const dist = (a: V3, b: V3): number => norm(sub(a, b));

/** A point turned about an axis through the origin by an angle in degrees (right-hand rule). */
export function rotateAbout(p: V3, axis: V3, deg: number): V3 {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const k = unit(axis);
  const kxp = cross(k, p);
  const kp = dot(k, p);
  return [p[0] * c + kxp[0] * s + k[0] * kp * (1 - c), p[1] * c + kxp[1] * s + k[1] * kp * (1 - c), p[2] * c + kxp[2] * s + k[2] * kp * (1 - c)];
}

/** How an Orient moves the part: turns (degrees) about axes through the origin, in order, then a shift. */
export interface Place {
  turns: { axis: V3; angle: number }[];
  shift: V3;
}

/** A point moved by each Orient in `places`, in order. */
export function placePoint(p: V3, places: Place[]): V3 {
  for (const pl of places) {
    for (const t of pl.turns) p = rotateAbout(p, t.axis, t.angle);
    p = add(p, pl.shift);
  }
  return p;
}

/** A direction turned by each Orient in `places`, in order. */
export function placeDir(d: V3, places: Place[]): V3 {
  for (const pl of places) for (const t of pl.turns) d = rotateAbout(d, t.axis, t.angle);
  return d;
}

/** A point moved back through `places`: the inverse of placePoint. */
export function unplacePoint(p: V3, places: Place[]): V3 {
  for (let i = places.length - 1; i >= 0; i--) {
    p = sub(p, places[i].shift);
    for (let k = places[i].turns.length - 1; k >= 0; k--) p = rotateAbout(p, places[i].turns[k].axis, -places[i].turns[k].angle);
  }
  return p;
}

/** A direction turned back through `places`: the inverse of placeDir. */
export function unplaceDir(d: V3, places: Place[]): V3 {
  for (let i = places.length - 1; i >= 0; i--) for (let k = places[i].turns.length - 1; k >= 0; k--) d = rotateAbout(d, places[i].turns[k].axis, -places[i].turns[k].angle);
  return d;
}

/** A frame moved by each Orient in `places`. */
export function placeFrame(f: Frame, places: Place[]): Frame {
  return places.length ? { o: placePoint(f.o, places), x: placeDir(f.x, places), y: placeDir(f.y, places), n: placeDir(f.n, places) } : f;
}

/** The turn of an Orient feature: the axis and angle (degrees) that bring the face normal `n` to -z, or to +z with `up`. */
export function orientTurn(n: V3, up = false): { axis: V3; angle: number } {
  const m = unit(n);
  const to: V3 = [0, 0, up ? 1 : -1];
  const axis = cross(m, to);
  const c = Math.max(-1, Math.min(1, dot(m, to)));
  const angle = (Math.acos(c) * 180) / Math.PI;
  // Already along z: nothing to do, or a half turn about x.
  return { axis: norm(axis) < 1e-9 ? [1, 0, 0] : unit(axis), angle };
}

// ---------- sketch frames ----------

export function baseFrame(name: BasePlane, offset = 0): Frame {
  switch (name) {
    case "XY":
      return { o: [0, 0, offset], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
    case "XZ":
      // Front view: x to the right, z up, normal toward the viewer (-y).
      return { o: [0, -offset, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] };
    case "YZ":
      return { o: [offset, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] };
  }
}

/**
 * Frame on a planar face. The origin is the projection of the world origin onto the
 * face plane, so sketch coordinates do not shift when the face is resized.
 * The y axis points as far up (+z) as the plane allows; a face within 2.5° of level takes world x for its x axis.
 * With `x` in the signature (the x axis when the face was picked), the x axis is that direction laid onto the face,
 * so a profile on the face does not turn by a quarter when an edit tilts the face past 2.5°.
 */
export function faceFrame(sig: FaceSig): Frame {
  const n = unit(sig.n);
  const o = scale(n, dot(n, sig.c));
  let x: V3;
  const kept = sig.x ? sub(sig.x, scale(n, dot(sig.x, n))) : null;
  if (kept && Math.hypot(...kept) > 0.1) {
    x = unit(kept);
  } else if (Math.abs(n[2]) > 0.999) {
    x = [1, 0, 0];
  } else {
    x = unit(cross([0, 0, 1], n));
  }
  const y = unit(cross(n, x));
  return { o, x, y, n };
}

/** The signature of a flat face with the x axis of its frame kept, for a profile or holes placed on the face. */
export function withFrameX(sig: FaceSig): FaceSig {
  return sig.x || sig.t ? sig : { ...sig, x: faceFrame(sig).x };
}

/** The frame of a plane. A reference plane is looked up in `datums` (the frames of a build, by feature id). */
export function frameOf(plane: PlaneRef, datums?: Record<string, Frame>): Frame {
  if (plane.kind === "datum") {
    const f = datums?.[plane.id];
    if (!f) throw new Error("The reference plane is missing or has an error");
    return f;
  }
  return plane.kind === "base" ? baseFrame(plane.name, plane.offset ?? 0) : faceFrame(plane.sig);
}

/**
 * The frame of a reference plane: `base` turned about the line (`p`, `d`) by `angle` degrees and moved `offset`
 * along its normal. The plane passes through the line, and its x axis runs along the line. With no line the plane
 * keeps the axes of `base`. Throws for a line square to the plane, which has no plane through it at a set tilt.
 */
export function turnedFrame(base: Frame, line: { p: V3; d: V3 } | null, angle: number, offset: number): Frame {
  let { o, x, n } = base;
  if (line) {
    const d = unit(line.d);
    const along = sub(n, scale(d, dot(n, d)));
    if (norm(along) < 1e-6) throw new Error("The line to turn about stands square to the plane. Pick a line that runs along the plane");
    const a = (angle * Math.PI) / 180;
    const n0 = unit(along);
    // Turned about d by the angle (right-hand rule): n0 toward d x n0.
    n = unit(add(scale(n0, Math.cos(a)), scale(cross(d, n0), Math.sin(a))));
    o = add(line.p, scale(d, dot(sub(base.o, line.p), d)));
    x = d;
  }
  o = add(o, scale(n, offset));
  return { o, x, y: unit(cross(n, x)), n };
}

export function toWorld(f: Frame, p: V2): V3 {
  return add(f.o, add(scale(f.x, p[0]), scale(f.y, p[1])));
}

export function toLocal(f: Frame, p: V3): V2 {
  const d = sub(p, f.o);
  return [dot(d, f.x), dot(d, f.y)];
}

// ---------- profile helpers ----------

/** One piece of a line-and-arc outline: a straight line (bulge 0) or an arc from a to b. */
export interface PathSeg {
  a: V2;
  b: V2;
  bulge: number;
  /** The edge of the outline this piece belongs to, or -1 for a corner fillet. */
  edge: number;
  /** For a corner fillet, the vertex the fillet rounds. */
  corner?: number;
  /** For a spline edge, the curve from a to b (bulge is 0). */
  curve?: BSpline;
}

/** Center, radius, start angle and signed sweep (radians, positive counterclockwise) of the arc from a to b with the given bulge. */
export function bulgeArc(a: V2, b: V2, bulge: number): { c: V2; r: number; a0: number; sweep: number } {
  const cx = b[0] - a[0];
  const cy = b[1] - a[1];
  const l = Math.hypot(cx, cy) || 1e-12;
  const d = (l * (1 - bulge * bulge)) / (4 * bulge);
  const c: V2 = [(a[0] + b[0]) / 2 - (cy / l) * d, (a[1] + b[1]) / 2 + (cx / l) * d];
  return { c, r: (l * (1 + bulge * bulge)) / (4 * Math.abs(bulge)), a0: Math.atan2(a[1] - c[1], a[0] - c[0]), sweep: 4 * Math.atan(bulge) };
}

/** The middle point of the arc from a to b with the given bulge (the middle of the chord for a straight line). */
export function bulgeMid(a: V2, b: V2, bulge: number): V2 {
  return [(a[0] + b[0]) / 2 + ((b[1] - a[1]) * bulge) / 2, (a[1] + b[1]) / 2 - ((b[0] - a[0]) * bulge) / 2];
}

/** The bulge of the arc from a to b that passes through the point m. */
export function bulgeThrough(a: V2, b: V2, m: V2): number {
  const cx = b[0] - a[0];
  const cy = b[1] - a[1];
  const l2 = cx * cx + cy * cy || 1e-12;
  // Angle subtended at m by the chord: the included angle of the arc is 2 * (pi - that angle).
  const ux = a[0] - m[0], uy = a[1] - m[1];
  const vx = b[0] - m[0], vy = b[1] - m[1];
  const cross = ux * vy - uy * vx;
  const dot = ux * vx + uy * vy;
  if (Math.abs(cross) < 1e-12 * l2) return 0;
  const sub = Math.atan2(Math.abs(cross), dot);
  const side = cx * (m[1] - a[1]) - cy * (m[0] - a[0]); // > 0: m is left of the chord, so the arc runs clockwise
  return (side > 0 ? -1 : 1) * Math.tan((Math.PI - sub) / 2);
}

/** The lines and arcs of a polygon outline in order, with the corner fillets worked in. */
export function polySegments(p: Extract<Profile, { type: "poly" }>): PathSeg[] {
  const n = p.pts.length;
  const bulge = (k: number) => p.bulge?.[((k % n) + n) % n] || 0;
  // Where each edge starts and ends once the fillets trim the corners.
  const enter: V2[] = p.pts.map((q) => [q[0], q[1]] as V2); // end of the edge that arrives at vertex k
  const leave: V2[] = p.pts.map((q) => [q[0], q[1]] as V2); // start of the edge that departs from vertex k
  const arcs: (number | null)[] = new Array(n).fill(null);
  for (let k = 0; k < n; k++) {
    const r = p.fillet?.[k] || 0;
    if (!(r > 0) || n < 3 || bulge(k - 1) || bulge(k) || p.curves?.[(k - 1 + n) % n] || p.curves?.[k]) continue;
    const v = p.pts[k];
    const prev = p.pts[(k - 1 + n) % n];
    const next = p.pts[(k + 1) % n];
    const l1 = Math.hypot(prev[0] - v[0], prev[1] - v[1]);
    const l2 = Math.hypot(next[0] - v[0], next[1] - v[1]);
    if (l1 < 1e-9 || l2 < 1e-9) continue;
    const d1: V2 = [(prev[0] - v[0]) / l1, (prev[1] - v[1]) / l1];
    const d2: V2 = [(next[0] - v[0]) / l2, (next[1] - v[1]) / l2];
    const phi = Math.acos(Math.max(-1, Math.min(1, d1[0] * d2[0] + d1[1] * d2[1]))); // angle inside the corner
    if (phi < 1e-3 || phi > Math.PI - 1e-3) continue;
    // A fillet may use at most half of each edge, so two fillets on one edge never overlap.
    const t = Math.min(r / Math.tan(phi / 2), l1 / 2, l2 / 2);
    enter[k] = [v[0] + d1[0] * t, v[1] + d1[1] * t];
    leave[k] = [v[0] + d2[0] * t, v[1] + d2[1] * t];
    const turn = -d1[0] * d2[1] + d1[1] * d2[0]; // > 0: the outline turns left at this corner
    arcs[k] = (turn > 0 ? 1 : -1) * Math.tan((Math.PI - phi) / 4);
  }
  const out: PathSeg[] = [];
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    const cv = p.curves?.[k];
    if (cv) out.push({ a: leave[k], b: enter[j], bulge: 0, edge: k, curve: splineCurve(p.pts[k], p.pts[j], cv) });
    else out.push({ a: leave[k], b: enter[j], bulge: bulge(k), edge: k });
    if (arcs[j] !== null) out.push({ a: enter[j], b: leave[j], bulge: arcs[j]!, edge: -1, corner: j });
  }
  return out;
}

/** Outline of a profile as a closed polyline in sketch coordinates (for display and DXF). */
export function profileOutline(p: Profile, segments = 64): V2[] {
  switch (p.type) {
    case "rect": {
      const c = Math.cos(((p.rot ?? 0) * Math.PI) / 180);
      const s = Math.sin(((p.rot ?? 0) * Math.PI) / 180);
      const hw = p.w / 2;
      const hh = p.h / 2;
      const r = cornerRadius(p);
      let corners: V2[] = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ];
      if (r > 0) {
        // Quarter arcs at the four corners, counterclockwise from the lower right.
        const centers: [number, number, number][] = [
          [hw - r, -hh + r, -90],
          [hw - r, hh - r, 0],
          [-hw + r, hh - r, 90],
          [-hw + r, -hh + r, 180],
        ];
        const n = Math.max(4, Math.floor(segments / 8));
        corners = [];
        for (const [cx, cy, a0] of centers) {
          for (let i = 0; i <= n; i++) {
            const a = ((a0 + (90 * i) / n) * Math.PI) / 180;
            corners.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
          }
        }
      }
      return corners.map(([u, v]) => [p.x + u * c - v * s, p.y + u * s + v * c] as V2);
    }
    case "circle": {
      const out: V2[] = [];
      for (let i = 0; i < segments; i++) {
        const a = (2 * Math.PI * i) / segments;
        out.push([p.x + p.r * Math.cos(a), p.y + p.r * Math.sin(a)]);
      }
      return out;
    }
    case "poly": {
      if (!p.bulge?.some(Boolean) && !p.fillet?.some(Boolean) && !p.curves?.some(Boolean)) return p.pts.map((q) => [q[0], q[1]] as V2);
      const out: V2[] = [];
      for (const sg of polySegments(p)) {
        out.push([sg.a[0], sg.a[1]]);
        if (sg.curve) {
          out.push(...sampleSpline(sg.curve, Math.max(4, Math.ceil(segments / 4))).slice(1, -1));
          continue;
        }
        if (!sg.bulge) continue;
        const arc = bulgeArc(sg.a, sg.b, sg.bulge);
        const n = Math.max(2, Math.ceil((Math.abs(arc.sweep) / (2 * Math.PI)) * segments));
        for (let i = 1; i < n; i++) {
          const a = arc.a0 + (arc.sweep * i) / n;
          out.push([arc.c[0] + arc.r * Math.cos(a), arc.c[1] + arc.r * Math.sin(a)]);
        }
      }
      return out;
    }
    case "path": {
      // Every segment sampled in turn: a cloud of points for fitting and hit tests, not one closed outline.
      const out: V2[] = [];
      const at = new Map(p.pts.map((q) => [q.id, [q.x, q.y] as V2]));
      for (const sg of p.segs) {
        const a = at.get(sg.a);
        const b = at.get(sg.b);
        if (!a || !b) continue;
        out.push(...(sg.spline ? sampleSpline(splineCurve(a, b, sg.spline), Math.max(4, Math.ceil(segments / 4))) : segmentPoints(a, b, sg.bulge || 0, segments)));
      }
      return out.length ? out : p.pts.map((q) => [q.x, q.y] as V2);
    }
    case "text":
      // The box round the letters: the letters themselves are drawn from textContours.
      return textBox(p);
    case "slot": {
      const out: V2[] = [];
      const a0 = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
      const half = Math.max(8, Math.floor(segments / 2));
      for (let i = 0; i <= half; i++) {
        const a = a0 - Math.PI / 2 + (Math.PI * i) / half;
        out.push([p.x2 + p.r * Math.cos(a), p.y2 + p.r * Math.sin(a)]);
      }
      for (let i = 0; i <= half; i++) {
        const a = a0 + Math.PI / 2 + (Math.PI * i) / half;
        out.push([p.x1 + p.r * Math.cos(a), p.y1 + p.r * Math.sin(a)]);
      }
      return out;
    }
  }
}

/** The closed outlines that draw a shape: one for most shapes, and every outline of every letter for text. */
export function profileLoops(p: Profile, segments = 64): V2[][] {
  return p.type === "text" ? textContours(p).flat().map((c) => flatten(c)) : [profileOutline(p, segments)];
}

export function profileArea(p: Profile): number {
  switch (p.type) {
    case "rect": {
      const r = cornerRadius(p);
      return Math.abs(p.w * p.h) - (4 - Math.PI) * r * r;
    }
    case "circle":
      return Math.PI * p.r * p.r;
    case "poly": {
      // Shoelace sum over the chords, plus the circular segment between each arc and its chord.
      return Math.abs(signedArea(p));
    }
    case "slot":
      return Math.PI * p.r * p.r + 2 * p.r * Math.hypot(p.x2 - p.x1, p.y2 - p.y1);
    case "path":
      return Math.max(0, ...pathChains(p).loops.map((l) => profileArea(l.poly)));
    case "text": {
      // The letters, less their holes.
      let a = 0;
      for (const letter of textContours(p)) {
        for (const { contour, depth } of letterDepths(letter)) {
          const pts = flatten(contour);
          let s2 = 0;
          for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s2 += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
          a += (depth % 2 ? -1 : 1) * Math.abs(s2 / 2);
        }
      }
      return a;
    }
  }
}

/** True if the point lies inside the closed run of points (even-odd: the edges crossed on the way out are counted). */
export function inPolygon(pts: V2[], q: V2): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a[1] > q[1] !== b[1] > q[1] && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** True if the point lies inside the profile. */
export function profileContains(p: Profile, q: V2): boolean {
  switch (p.type) {
    case "circle":
      return Math.hypot(q[0] - p.x, q[1] - p.y) < p.r;
    case "slot": {
      const dx = p.x2 - p.x1;
      const dy = p.y2 - p.y1;
      const l2 = dx * dx + dy * dy || 1;
      let t = ((q[0] - p.x1) * dx + (q[1] - p.y1) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(q[0] - (p.x1 + t * dx), q[1] - (p.y1 + t * dy)) < p.r;
    }
    case "path":
      // Inside an odd number of loops (a loop within a loop is a hole).
      return pathChains(p).loops.filter((l) => profileContains(l.poly, q)).length % 2 === 1;
    case "text":
      // Inside a letter: inside an odd number of the outlines of the letters (the counter of an o is outside).
      return textContours(p).flat().filter((c) => profileContains({ type: "poly", pts: flatten(c) }, q)).length % 2 === 1;
    default:
      return inPolygon(profileOutline(p), q);
  }
}

/**
 * Nesting depth of each profile: 0 for an outer boundary, 1 for a hole inside it,
 * 2 for an island inside the hole, and so on.
 */
/** True if an edge lies in the plane of a frame (both ends and the middle), within tol. */
export function edgeInPlane(e: { a: V3; b: V3; m: V3 }, f: Frame, tol: number): boolean {
  return [e.a, e.b, e.m].every((p) => Math.abs(dot(sub(p, f.o), f.n)) < tol);
}

/**
 * An edge of the part drawn in a sketch frame, as a guide shape: a line, an arc through the middle of the edge,
 * or a circle. Null for an edge that is none of these.
 */
export function projectEdge(e: { type: string; a: V3; b: V3; m: V3; len: number; bspline?: { degree: number; poles: V3[]; weights?: number[]; knots: number[]; mults: number[] }; ellipse?: { c: V3; u: V3; v: V3; t0: number; sweep: number } }, f: Frame): Profile | null {
  const a = toLocal(f, e.a);
  const b = toLocal(f, e.b);
  const m = toLocal(f, e.m);
  const closed = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7 * Math.max(1, e.len);
  if (e.type === "LINE" && !closed) return { type: "poly", pts: [a, b], construction: true };
  if (e.type === "CIRCLE" && closed) return { type: "circle", x: (a[0] + m[0]) / 2, y: (a[1] + m[1]) / 2, r: e.len / (2 * Math.PI), construction: true };
  if (e.type === "CIRCLE") return { type: "poly", pts: [a, b], bulge: [bulgeThrough(a, b, m), 0], construction: true };
  if (e.type === "ELLIPSE" && e.ellipse) {
    // An ellipse or an elliptic arc in the plane of the frame: a chain of exact rational spline pieces.
    const { c, u, v, t0, sweep } = e.ellipse;
    const lift = Math.max(Math.abs(dot(sub(c, f.o), f.n)), Math.abs(dot(u, f.n)), Math.abs(dot(v, f.n)));
    if (lift > 1e-6 * Math.max(1, e.len)) return null;
    const c2 = toLocal(f, c);
    const vec = (w: V3): V2 => [dot(w, f.x), dot(w, f.y)];
    const pieces = ellipseCurves(c2, vec(u), vec(v), t0, sweep);
    const pts: PathPoint[] = [];
    const segs: PathSegment[] = [];
    const first = pieces[0].poles[0];
    pts.push({ id: 1, x: first[0], y: first[1] });
    pieces.forEach((bs, k) => {
      const end = bs.poles[bs.poles.length - 1];
      const last = k === pieces.length - 1 && closed;
      if (!last) pts.push({ id: k + 2, x: end[0], y: end[1] });
      segs.push({ id: 100 + k, a: k + 1, b: last ? 1 : k + 2, spline: bs });
    });
    return { type: "path", pts, segs, next: 200, construction: true };
  }
  if (e.type === "BSPLINE_CURVE" && e.bspline && !closed) {
    // The exact curve, in the plane of the frame: a path of one spline segment from a to b.
    const poles = e.bspline.poles.map((q) => toLocal(f, q));
    const lift = Math.max(...e.bspline.poles.map((q) => Math.abs(dot(sub(q, f.o), f.n))));
    if (lift > 1e-6 * Math.max(1, e.len)) return null;
    let bs: SplineData = { degree: e.bspline.degree, poles, knots: e.bspline.knots, mults: e.bspline.mults };
    if (e.bspline.weights) bs.weights = e.bspline.weights;
    // The curve may run from b to a.
    const da = Math.hypot(poles[0][0] - a[0], poles[0][1] - a[1]);
    const db = Math.hypot(poles[0][0] - b[0], poles[0][1] - b[1]);
    if (db < da) bs = reverseSpline(bs);
    return { type: "path", pts: [{ id: 1, x: a[0], y: a[1] }, { id: 2, x: b[0], y: b[1] }], segs: [{ id: 3, a: 1, b: 2, spline: bs }], next: 4, construction: true };
  }
  return null;
}

/** Points along a line or arc from a to b, both ends included. */
export function segmentPoints(a: V2, b: V2, bulge: number, segments = 64): V2[] {
  if (!bulge) return [[a[0], a[1]], [b[0], b[1]]];
  const arc = bulgeArc(a, b, bulge);
  const n = Math.max(2, Math.ceil((Math.abs(arc.sweep) / (2 * Math.PI)) * segments));
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = arc.a0 + (arc.sweep * i) / n;
    out.push([arc.c[0] + arc.r * Math.cos(t), arc.c[1] + arc.r * Math.sin(t)]);
  }
  return out;
}

/** One closed chain of a path, as a counterclockwise outline. segIds[k] is the path segment behind edge k. */
export interface PathLoop {
  poly: Extract<Profile, { type: "poly" }>;
  segIds: number[];
  ptIds: number[];
}

/**
 * Sort the segments of a path into chains. A point with two segments continues a chain; a point with one
 * segment is an open end; a point with three or more is a branch. Only chains that close are loops.
 */
export function pathChains(p: PathProfile): { loops: PathLoop[]; openEnds: number[]; branches: number[]; loose: number[] } {
  const at = new Map(p.pts.map((q) => [q.id, q]));
  const segs = p.segs.filter((s) => at.has(s.a) && at.has(s.b) && s.a !== s.b);
  const uses = new Map<number, PathSegment[]>();
  for (const s of segs) for (const id of [s.a, s.b]) uses.set(id, [...(uses.get(id) ?? []), s]);
  const openEnds = [...uses].filter(([, u]) => u.length === 1).map(([id]) => id);
  const branches = [...uses].filter(([, u]) => u.length > 2).map(([id]) => id);
  const done = new Set<number>();
  const loops: PathLoop[] = [];
  const loose: number[] = []; // segments that are not part of a loop
  for (const start of segs) {
    if (done.has(start.id)) continue;
    const chain: { seg: PathSegment; from: number }[] = [];
    let seg: PathSegment | undefined = start;
    let from = start.a;
    let closed = false;
    while (seg && !done.has(seg.id)) {
      done.add(seg.id);
      chain.push({ seg, from });
      const to: number = seg.a === from ? seg.b : seg.a;
      const u: PathSegment[] = uses.get(to) ?? [];
      if (u.length !== 2) break; // an open end or a branch stops the chain
      if (to === start.a) {
        closed = true;
        break;
      }
      const cur: PathSegment = seg;
      seg = u.find((s) => s.id !== cur.id);
      from = to;
    }
    if (!closed || chain.length < 2) {
      // A chain that stopped may continue backward from the start; those segments are not in a loop either way.
      loose.push(...chain.map((c) => c.seg.id));
      continue;
    }
    let pts = chain.map((c) => [at.get(c.from)!.x, at.get(c.from)!.y] as V2);
    // Walking a segment from b to a turns its arc the other way.
    let bulge = chain.map((c) => (c.seg.bulge || 0) * (c.seg.a === c.from ? 1 : -1));
    // A spline walked from b to a runs the other way.
    let curves: (SplineData | null)[] = chain.map((c) => (c.seg.spline ? (c.seg.a === c.from ? c.seg.spline : reverseSpline(c.seg.spline)) : null));
    let segIds = chain.map((c) => c.seg.id);
    let ptIds = chain.map((c) => c.from);
    const poly = (): Extract<Profile, { type: "poly" }> => {
      const out: Extract<Profile, { type: "poly" }> = { type: "poly", pts };
      if (bulge.some(Boolean)) out.bulge = bulge;
      if (curves.some(Boolean)) out.curves = curves;
      return out;
    };
    if (signedArea(poly()) < 0) {
      // Reverse to counterclockwise: edge k of the reversed outline is old edge n - 1 - k, walked backward.
      const n = pts.length;
      const rp = pts.map((_, k) => pts[(n - k) % n]);
      const rid = ptIds.map((_, k) => ptIds[(n - k) % n]);
      const rb = bulge.map((_, k) => -bulge[(((n - 1 - k) % n) + n) % n]);
      const rs = segIds.map((_, k) => segIds[(((n - 1 - k) % n) + n) % n]);
      const rc = curves.map((_, k) => {
        const c = curves[(((n - 1 - k) % n) + n) % n];
        return c ? reverseSpline(c) : null;
      });
      pts = rp; ptIds = rid; bulge = rb; segIds = rs; curves = rc;
    }
    loops.push({ poly: poly(), segIds, ptIds });
  }
  // A segment visited on a walk that began in the middle of an open chain leaves its other half for a later walk;
  // both halves are loose, so the list is complete.
  return { loops, openEnds, branches, loose };
}

function signedArea(p: Extract<Profile, { type: "poly" }>): number {
  let a = 0;
  for (const sg of polySegments(p)) {
    if (sg.curve) {
      a += splineAreaTerm(sg.curve);
      continue;
    }
    a += (sg.a[0] * sg.b[1] - sg.b[0] * sg.a[1]) / 2;
    if (sg.bulge) {
      const arc = bulgeArc(sg.a, sg.b, sg.bulge);
      a += (arc.r * arc.r * (arc.sweep - Math.sin(arc.sweep))) / 2;
    }
  }
  return a;
}

/** A closed shape as the engine builds it: one of the four closed shapes, or one loop of a path. */
export interface BuiltShape {
  profile: Exclude<Profile, { type: "path" }>;
  /** Position of the source shape in the list of the sketch. */
  index: number;
  /** For a loop of a path: the id of the path segment behind each edge of the outline. */
  segIds?: number[];
}

/** The closed shapes a sketch builds, with paths taken apart into their loops, and what keeps a path from building. */
export function builtShapes(profiles: Profile[]): { shapes: BuiltShape[]; problems: string[] } {
  const shapes: BuiltShape[] = [];
  const problems: string[] = [];
  profiles.forEach((p, index) => {
    if (p.construction) return;
    if (p.type !== "path") {
      shapes.push({ profile: p, index });
      return;
    }
    const c = pathChains(p);
    if (c.branches.length) problems.push(`${c.branches.length} point${c.branches.length === 1 ? "" : "s"} where three or more segments meet`);
    if (c.openEnds.length) problems.push(`${c.openEnds.length} open end${c.openEnds.length === 1 ? "" : "s"}`);
    for (const l of c.loops) shapes.push({ profile: l.poly, index, segIds: l.segIds });
  });
  return { shapes, problems };
}

export function profileDepths(profiles: Profile[]): number[] {
  return profileNesting(profiles).depths;
}

/**
 * The nesting depth of each shape, and whether a shape touches the outline of a shape it lies in (a circle tangent to
 * the inside of a rectangle), where a cut in the plane may fail.
 */
export function profileNesting(profiles: Profile[]): { depths: number[]; touches: boolean[] } {
  const loops = profiles.map((p) => profileLoops(p, 64).flat());
  const boxes = loops.map((pts) => {
    const xs = pts.map((q) => q[0]);
    const ys = pts.map((q) => q[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });
  const areas = profiles.map(profileArea);
  const touches = profiles.map(() => false);
  const depths = profiles.map((p, i) => {
    let depth = 0;
    profiles.forEach((q, j) => {
      if (i === j || !(areas[j] > areas[i])) return;
      const r = profileInside(loops[i], boxes[i], q, boxes[j]);
      if (r === "no") return;
      depth++;
      if (r === "touches") touches[i] = true;
    });
    return depth;
  });
  return { depths, touches };
}

/**
 * Whether a shape lies within another: no point of its outline falls outside the other, a point on the other's
 * outline included. A shape that crosses the outline of a larger one is not within it, and the two are joined.
 * A circle that touches the outline from inside is within it, and "touches".
 */
function profileInside(pts: V2[], box: { x0: number; x1: number; y0: number; y1: number }, q: Profile, qBox: typeof box): "no" | "yes" | "touches" {
  const size = Math.max(qBox.x1 - qBox.x0, qBox.y1 - qBox.y0, 1e-9);
  // The outline of a curved shape is drawn with chords, so a point on the curve may lie a little outside them.
  const tol = 1e-4 * size;
  if (box.x0 < qBox.x0 - tol || box.x1 > qBox.x1 + tol || box.y0 < qBox.y0 - tol || box.y1 > qBox.y1 + tol) return "no";
  let edges: [V2, V2][] | null = null;
  let touches = false;
  for (const s of pts) {
    if (profileContains(q, s)) continue;
    edges ??= profileLoops(q, 512).flatMap((l) => l.map((a, k) => [a, l[(k + 1) % l.length]] as [V2, V2]));
    if (!edges.some(([a, b]) => segDist(s, a, b) <= tol)) return "no";
    touches = true;
  }
  return touches ? "touches" : "yes";
}

function segDist(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter++;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}`;
}

export function nextName(features: Feature[], base: string): string {
  let n = 1;
  const names = new Set(features.map((f) => f.name));
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/**
 * The path of a sweep, from the shapes of its sketch: the first open chain of lines and arcs, or else the first
 * closed loop or circle. Points are in sketch coordinates; bulge[k] bends the segment from point k to the next.
 * Returns a message if the sketch holds no usable path.
 */
export function sweepSpine(profiles: Profile[]): { pts: V2[]; bulge: number[]; closed: boolean; curves?: (SplineData | null)[] } | string {
  const live = profiles.filter((p) => !p.construction && !p.external);
  for (const p of live) {
    if (p.type !== "path") continue;
    const chains = pathChains(p);
    if (chains.branches.length) return "The path of a sweep cannot branch: three or more lines meet at one point";
    if (chains.openEnds.length === 2) {
      // Walk from one open end to the other.
      const at = new Map(p.pts.map((q) => [q.id, q]));
      const pts: V2[] = [];
      const bulge: number[] = [];
      const curves: (SplineData | null)[] = [];
      let from = chains.openEnds[0];
      let prev = -1;
      for (let guard = 0; guard <= p.segs.length; guard++) {
        const seg = p.segs.find((sg) => sg.id !== prev && (sg.a === from || sg.b === from) && sg.a !== sg.b && at.has(sg.a) && at.has(sg.b));
        const q = at.get(from)!;
        pts.push([q.x, q.y]);
        if (!seg) break;
        bulge.push((seg.bulge || 0) * (seg.a === from ? 1 : -1));
        curves.push(seg.spline ? (seg.a === from ? seg.spline : reverseSpline(seg.spline)) : null);
        prev = seg.id;
        from = seg.a === from ? seg.b : seg.a;
      }
      if (pts.length >= 2 && bulge.length === pts.length - 1) return curves.some(Boolean) ? { pts, bulge, closed: false, curves } : { pts, bulge, closed: false };
    }
    if (chains.openEnds.length > 2) return "The path of a sweep must be one chain: this profile has more than one open chain";
    if (chains.loops.length) {
      const poly = chains.loops[0].poly;
      return { pts: poly.pts, bulge: poly.pts.map((_q, k) => poly.bulge?.[k] ?? 0), closed: true, ...(poly.curves?.some(Boolean) ? { curves: poly.curves } : {}) };
    }
  }
  for (const p of live) {
    if (p.type === "circle") return { pts: [[p.x + p.r, p.y], [p.x - p.r, p.y]], bulge: [1, 1], closed: true };
    if (p.type === "poly") return { pts: p.pts, bulge: p.pts.map((_q, k) => p.bulge?.[k] ?? 0), closed: true };
  }
  return "The path profile needs an open chain of lines and arcs (end the chain with Shift+Enter), a closed loop, or a circle";
}
