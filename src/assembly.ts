// Assemblies: several parts in one scene. An assembly lists parts (each a whole Mill part document, stored inside
// the assembly file) and instances (one placement of a part: a position and a rotation). One part can be placed
// many times. Pure module: no DOM, no kernel.
import { emptyDocument, FILE_VERSION, newId, partProblem } from "./model.ts";
import { withConfig } from "./configs.ts";
import type { DrawingSettings, PartDocument, Place, V3 } from "./model.ts";
import type { Mate, MateFace } from "./mates.ts";
import { evalPatterns } from "./asmpattern.ts";
import type { PurchasedBy } from "./purchased.ts";

/** A rotation as a unit quaternion [x, y, z, w]. */
export type Quat = [number, number, number, number];
/** A 4 x 4 matrix in column order (the order three.js uses). */
export type Mat4 = number[];
export type Box = { min: V3; max: V3 };

export interface AsmPart {
  id: string;
  name: string;
  doc: PartDocument;
  /** The file the part came from, for display. */
  source?: string;
  /**
   * Desktop app: the full path of the file the part is linked to. The part is brought up to date from the file
   * when the assembly is opened, and a Mill part file is written again when the assembly is saved with changes
   * to the part. Without a path the part lives only inside the assembly file.
   */
  path?: string;
  /** A bought part (a screw, a rail): true or false as set, or absent if not known. */
  purchased?: boolean;
  /** Of the bought parts, the many small pieces (screws, nuts, inserts), as opposed to bought components such as a rail. */
  hardware?: boolean;
  /** How Mill decided that the part is purchased (purchased.ts). Absent when the user set `purchased` and `hardware`, which then stand. */
  purchasedBy?: PurchasedBy;
  /** For a solid read from a file of another program: the number of solids in its product (a part made of several bodies). */
  bodies?: number;
  /** For a part made when a placement took another configuration of a part: the id of that first part. */
  variantOf?: string;
  /** For the opposite hand of a part (a part made by Mirror): the id of the part it mirrors. The part is made again when the source part changes. */
  mirrorOf?: string;
  /** False: the part is left out of the parts list (a reference part, such as the structure the assembly mounts in). Absent: listed. */
  bom?: false;
  /** The id of the part that this part is listed with in the parts list: a piece of one item that the model splits into several solids. */
  bomWith?: string;
}

export interface AsmInstance {
  id: string;
  part: string;
  name: string;
  pos: V3;
  quat: Quat;
  color?: string;
  hidden?: boolean;
  /** Drawn as a faint ghost that clicks pass through; the part stays in the assembly for everything else. */
  faint?: true;
  /** A fixed part does not move when mates are solved. The first part placed in an assembly starts fixed. */
  fixed?: boolean;
  /** The sub-assembly that holds the placement (the id of a group), if any. */
  group?: string;
  /** A copy made by a pattern (AsmPattern): which pattern and which place in it. The pattern sets the placement of the copy; Dissolve makes the copy an independent placement. */
  pattern?: { id: string; slot: [number, number] };
}

/**
 * A pattern of placements that follows its source: the copies are placements of the assembly like any other (the parts
 * list, the mass, the checks, the drawings and the exports count them), and each solve of the mates puts them in place
 * again from the placement of the source (asmpattern.ts). A "line" repeats along `dir` (and along `dir2` for a grid), a
 * "circle" turns about the line through `through` along `dir`, a "mirror" reflects the source in a plane.
 */
export interface AsmPattern {
  id: string;
  name: string;
  /** The placement the copies follow. */
  source: string;
  kind: "line" | "circle" | "mirror";
  /** Line: the direction of the row. Circle: the axis. */
  dir: V3;
  /** Number of places along the first direction, or around the circle, counting the source. */
  count: number;
  /** Line: the distance between places. */
  spacing: number;
  /** A second direction of a grid (line only). */
  dir2?: V3;
  count2?: number;
  spacing2?: number;
  /** Circle: a point on the axis (the origin when absent), and the whole angle covered (360 is a full circle). */
  through?: V3;
  angle?: number;
  /** Circle: the axis is the center line of a round face of a placed part, given in the frame of that part. The axis follows the part when it moves; `dir` and `through` keep the last place, which stands if the part is deleted. */
  axisOf?: { inst: string; p: V3; d: V3 };
  /** Mirror: the plane, as a point and a normal. */
  plane?: { o: V3; n: V3 };
  /** Mirror of a part that is its own mirror image about a plane parallel to a coordinate plane of the part: the same part is placed again, in a turned place. `stamp` is the feature list of the part when this was found. */
  symmetric?: { axis: 0 | 1 | 2; at: number; stamp: string };
  /** Places a user deleted from the pattern. */
  skip?: [number, number][];
}
/** A sub-assembly: a named set of placed parts, which may sit inside another. Groups come in with a STEP assembly. */
export interface AsmGroup {
  id: string;
  name: string;
  /** The group that holds this group; absent at the top. */
  parent?: string;
  /** The drawing of the sub-assembly: the settings of its sheet, as the assembly keeps those of its own. */
  drawing?: Partial<DrawingSettings>;
  /** False: the parts inside are left out of the parts list (reference parts, or a second position of a moving set). Absent: listed. */
  bom?: false;
}

export interface AssemblyDocument {
  format: "mill-assembly";
  version: 1;
  name: string;
  units: "mm" | "in";
  parts: AsmPart[];
  instances: AsmInstance[];
  /** Rules that hold placed parts together (mates.ts). */
  mates?: Mate[];
  /** The parts drawn by kind, in clay or in one color, not in their own colors (the colors are kept); absent: their own colors. */
  colorMode?: ColorMode;
  /** The color of every part when colorMode is "one". */
  oneColor?: string;
  /** The name of the color palette of the parts (PALETTES); Pastel if absent (a file from before Metal became the default). */
  palette?: string;
  /**
   * All parts in the colors of the palette: a color from outside the palette (from a STEP file, say) gives way to a
   * color of the palette, and a STEP file added later brings no colors (paletteEveryPart).
   */
  paletteAll?: boolean;
  /** Sub-assemblies (see AsmGroup). */
  groups?: AsmGroup[];
  /** Patterns of placements that follow their source (see AsmPattern). */
  patterns?: AsmPattern[];
  /** The drawing of the assembly (Export > Drawing): the settings of its sheet, as a part keeps those of its own. */
  drawing?: Partial<DrawingSettings>;
  /** The setup of the analysis of the assembly (Analyze, feasmui.ts). */
  study?: AsmStudySettings;
}

/** The value fields of a part in the analysis of an assembly. */
export type AsmStudyField = "E" | "nu" | "density" | "k" | "cte" | "mass" | "axial" | "shear";

/**
 * The setup of the analysis of an assembly as the file keeps it. Values are the text of the fields of the panel. A
 * part is listed only where its role or values differ from those the part starts with. A face is kept as a mate keeps
 * a face, by its persistent name and its place on the part.
 */
export interface AsmStudySettings {
  parts?: ({ part: string; role?: "solid" | "rigid" | "spring" | "out" } & Partial<Record<AsmStudyField, string>>)[];
  faces?: { role: "hold" | "load" | "probe" | "temp" | "heat" | "cool"; inst: string; face: MateFace }[];
  force?: V3;
  gravity?: string;
  temperature?: string;
  power?: string;
  film?: string;
  air?: string;
  coolRest?: boolean;
  ref?: string;
  size?: number | null;
  gap?: string;
  /** Rigid parts this close (mm) or closer move as one body; empty or absent: the gap. */
  rigidGap?: string;
  /** A study of the natural frequencies (else of loads and heat), the number of modes to find and the fineness of the mesh. */
  kind?: "loads" | "modes";
  modes?: string;
  mesh?: "coarse" | "standard" | "fine";
  /** The fields of the advanced section that hold a value: the settings of the solvers (feui.ts SolverField). */
  solver?: Partial<Record<"tol" | "steps" | "modesTol" | "modesSteps" | "threads" | "memory", string>>;
}

/** Part colors: light, and told apart by lightness as well as hue (safe for red/green color blindness). */
/**
 * Palettes for the colors of the parts. Every palette has eight colors, and in every palette each pair of
 * colors stays apart for red/green color blindness as well as for normal vision (the smallest difference of
 * any pair, simulated for protan and deutan vision, is 8.6 CIELAB units: test/palettes.test.ts checks this).
 * Lightness varies within a palette, so that two parts are told apart by more than hue.
 */
export const PALETTES: Record<string, string[]> = {
  Pastel: ["#d3dae2", "#8fb5ea", "#f3c27a", "#8d76cc", "#5cc0c8", "#f6ecb0", "#c9709f", "#c88c78"],
  Jungle: ["#2f7d4f", "#a8d08d", "#f0d77b", "#a8693a", "#3d8fb3", "#f08a24", "#e6a3d6", "#e4ecd9"],
  Space: ["#4a50a8", "#9c7fe0", "#e06aa9", "#45c4dc", "#f2c14e", "#1f7a8c", "#c4623a", "#eef2f8"],
  Muted: ["#62758a", "#b4bfa3", "#a3705a", "#e6dcb8", "#bcaecf", "#eef1f4", "#3f6f9f", "#d39c78"],
  // Metals as an instrument shows them: clear and bead-blasted aluminum, steel, black anodized, stainless, a faint
  // brass, blue-gray anodized and a faint bronze. Quiet enough for a picture. The colors are told apart by lightness
  // and by a cool or warm tint, which red/green color blindness keeps.
  Metal: ["#c8ccd1", "#9ca1a7", "#66686d", "#47494c", "#bdb5ab", "#ad9f87", "#79889b", "#887a6b"],
  // Four more quiet palettes, as gray as Metal (CIELAB chroma at most 16): each holds four lightness steps, each step
  // once with a warm tint and once with a cool tint. Stone: marble, slate, sandstone, basalt. Linen: cloth, from
  // linen to chambray and charcoal wool. Sage: leaf and lichen greens beside blue-grays. Dusk: lavender, dusty rose, slate blue.
  Stone: ["#e2e5e8", "#7c8590", "#c1ac95", "#60636a", "#d4cabe", "#9aa7b4", "#9e8b74", "#7e6e62"],
  Linen: ["#eaefeb", "#a1b3c2", "#d4bfa5", "#74777c", "#dbdcc8", "#8f979f", "#b8a28f", "#8f857a"],
  Sage: ["#e5efe5", "#8ea3aa", "#d4d0b8", "#686c57", "#c1ced5", "#aaae90", "#908b7d", "#6b797f"],
  Dusk: ["#e5e1ea", "#878ca8", "#d1b5b4", "#705e69", "#becce3", "#b0a4bb", "#a9908d", "#647788"],
  Ocean: ["#1f5f8b", "#2aa198", "#8fd6dd", "#e6f4f1", "#f08a6b", "#ecd9a0", "#5c7482", "#b9a0d6"],
  Ember: ["#5f4391", "#b8477f", "#e4572e", "#f29e4c", "#f6d06f", "#fbeec1", "#8d5b4c", "#c9b7d8"],
  Blueprint: ["#eef3f9", "#d2deec", "#b3c6de", "#92acd0", "#7090bd", "#5475a6", "#3d5b8a", "#2b426b"],
};
/** The palette of a new assembly. */
export const DEFAULT_PALETTE = "Metal";
/** The palette of a file that names none: assemblies were made in Pastel before Metal became the default. */
export const UNNAMED_PALETTE = "Pastel";
/** The colors of the earlier Metal palettes, by position: files made then still hold them. */
const OLDER_METALS = [
  ["#c9ced4", "#7f8b99", "#d0a84a", "#b5683f", "#4f5661", "#3f79c4", "#8f86b3", "#eadfc4"],
  ["#c4c8cd", "#9ea4ab", "#6c7279", "#44484e", "#b9b6b0", "#afaca4", "#7d8a99", "#928f8a"],
];
/** How the parts are colored instead of by their own colors: by kind (aluminum, stainless, black), all in clay, or all in one color. */
export type ColorMode = "kind" | "clay" | "one";
/** The colors of the first version of the Pastel palette, by position: files made then still hold them. */
const FIRST_PASTEL = ["#d3dae2", "#8fb5ea", "#f3c27a", "#b9a6e6", "#86d3d8", "#f0e190", "#e9aacb", "#9aa7b6"];
export const PART_COLORS = PALETTES[UNNAMED_PALETTE];

/** The colors of the palette an assembly uses. */
export const paletteOf = (asm: { palette?: string }): string[] => PALETTES[asm.palette ?? ""] ?? PALETTES[UNNAMED_PALETTE];

/**
 * Change the palette of an assembly. A part whose color is a color of the palette in use takes the color at
 * the same position of the new palette; a color from somewhere else is left as it is.
 */
export function setPalette(asm: AssemblyDocument, name: string): void {
  const to = PALETTES[name];
  if (!to) return;
  const from = paletteOf(asm);
  for (const i of asm.instances) {
    if (!i.color) continue;
    let k = from.indexOf(i.color);
    if (k < 0) k = FIRST_PASTEL.indexOf(i.color);
    for (const m of OLDER_METALS) if (k < 0) k = m.indexOf(i.color);
    if (k >= 0) i.color = to[k];
  }
  asm.palette = name;
  if (asm.paletteAll) paletteEveryPart(asm);
}

/**
 * Each part whose color is not a color of the palette in use (a color from a STEP file, say, or no color) takes a color
 * of the palette: the color of the fewest parts first, one color for a part in all its places. A part with a color of
 * the palette in one place takes that color in its other places. Returns the number of parts given a new color.
 */
export function paletteEveryPart(asm: AssemblyDocument): number {
  const colors = paletteOf(asm);
  const count = new Map(colors.map((c) => [c, 0]));
  const colorOf = new Map<string, string>();
  for (const i of asm.instances)
    if (i.color && count.has(i.color) && !colorOf.has(i.part)) {
      colorOf.set(i.part, i.color);
      count.set(i.color, count.get(i.color)! + 1);
    }
  let given = 0;
  for (const i of asm.instances) {
    if (i.color && count.has(i.color)) continue;
    let c = colorOf.get(i.part);
    if (!c) {
      c = colors.reduce((best, x) => (count.get(x)! < count.get(best)! ? x : best), colors[0]);
      count.set(c, count.get(c)! + 1);
      colorOf.set(i.part, c);
      given++;
    }
    i.color = c;
  }
  return given;
}

export function emptyAssembly(name = "Assembly"): AssemblyDocument {
  return { format: "mill-assembly", version: 1, name, units: "mm", parts: [], instances: [], palette: DEFAULT_PALETTE };
}

export const isAssemblyText = (text: string): boolean => /"format"\s*:\s*"mill-assembly"/.test(text.slice(0, 400));

export function parseAssembly(text: string): AssemblyDocument {
  return readMillAssembly(text).doc;
}

/**
 * An assembly file read, with notes on what could not be read. A part whose document cannot be read opens empty,
 * so the rest of the assembly opens; a linked part is read again from its own file. A placement of a part the file
 * does not hold is left out, as are the mates of the placement.
 */
export function readMillAssembly(text: string): { doc: AssemblyDocument; notes: string[] } {
  const notes: string[] = [];
  const a = JSON.parse(text);
  if (!a || a.format !== "mill-assembly" || !Array.isArray(a.parts) || !Array.isArray(a.instances)) throw new Error("This is not a Mill assembly file");
  if (typeof a.version === "number" && a.version > FILE_VERSION) throw new Error(`This assembly was saved by a newer version of Mill (file version ${a.version}). Update Mill to open the assembly`);
  a.parts = a.parts.filter((p: AsmPart) => p && typeof p.id === "string");
  const ids = new Set(a.parts.map((p: AsmPart) => p.id));
  for (const p of a.parts as AsmPart[]) {
    if (typeof p.name !== "string") p.name = "Part";
    if (!partProblem(p.doc)) continue;
    p.doc = emptyDocument(p.name);
    notes.push(`The part "${p.name}" cannot be read and opens empty${p.path ? " until its file is read" : ""}`);
  }
  const lost = a.instances.filter((i: AsmInstance) => !i || !ids.has(i.part)).length;
  if (lost) notes.push(`${lost} placement${lost === 1 ? " names a part" : "s name parts"} the file does not hold. ${lost === 1 ? "The placement was" : "The placements were"} left out`);
  a.instances = a.instances.filter((i: AsmInstance) => i && ids.has(i.part));
  for (const i of a.instances as AsmInstance[]) {
    if (!Array.isArray(i.pos) || i.pos.length !== 3) i.pos = [0, 0, 0];
    i.quat = Array.isArray(i.quat) && i.quat.length === 4 ? normQuat(i.quat) : [0, 0, 0, 1];
  }
  if (a.units !== "in") a.units = "mm";
  if (a.palette !== undefined && !PALETTES[a.palette]) delete a.palette;
  if (a.paletteAll !== true) delete a.paletteAll;
  if (a.colorMode !== "kind" && a.colorMode !== "clay" && a.colorMode !== "one") delete a.colorMode;
  // One color needs a color: "#" and six hex digits.
  if (a.colorMode !== "one" || typeof a.oneColor !== "string" || !/^#[0-9a-f]{6}$/i.test(a.oneColor)) {
    if (a.colorMode === "one") delete a.colorMode;
    delete a.oneColor;
  }
  if (a.drawing !== undefined && (!a.drawing || typeof a.drawing !== "object" || Array.isArray(a.drawing))) delete a.drawing;
  // A file colored with an earlier Metal palette takes the Metal colors of now, by position.
  if (a.palette === "Metal")
    for (const i of a.instances as AsmInstance[]) {
      const older = OLDER_METALS.find((m) => i.color && m.includes(i.color));
      if (older) i.color = PALETTES.Metal[older.indexOf(i.color!)];
    }
  // Sub-assemblies: a group must have an id and a name; a parent or a membership that names no group is dropped.
  const groups: AsmGroup[] = (Array.isArray(a.groups) ? a.groups : []).filter((g: AsmGroup) => g && typeof g.id === "string" && typeof g.name === "string");
  const groupIds = new Set(groups.map((g) => g.id));
  for (const g of groups) if (g.parent !== undefined && (!groupIds.has(g.parent) || g.parent === g.id)) delete g.parent;
  for (const g of groups) if (g.drawing !== undefined && (typeof g.drawing !== "object" || g.drawing === null || Array.isArray(g.drawing))) delete g.drawing;
  for (const g of groups) if (g.bom !== undefined && g.bom !== false) delete g.bom;
  for (const p of a.parts as AsmPart[]) {
    if (p.bom !== undefined && p.bom !== false) delete p.bom;
    if (p.bomWith !== undefined && (typeof p.bomWith !== "string" || p.bomWith === p.id || !ids.has(p.bomWith))) delete p.bomWith;
  }
  for (const i of a.instances as AsmInstance[]) if (i.group !== undefined && !groupIds.has(i.group)) delete i.group;
  if (groups.length) a.groups = groups;
  else delete a.groups;
  const placed = new Set(a.instances.map((i: AsmInstance) => i.id));
  // Patterns: one needs a source that is placed; a copy of a pattern that is gone is an independent placement.
  const patterns: AsmPattern[] = (Array.isArray(a.patterns) ? a.patterns : []).filter((p: AsmPattern) => p && typeof p.id === "string" && placed.has(p.source) && (p.kind === "line" || p.kind === "circle" || p.kind === "mirror") && Array.isArray(p.dir) && p.dir.length === 3);
  for (const p of patterns) if (p.axisOf !== undefined && !(p.axisOf && placed.has(p.axisOf.inst) && Array.isArray(p.axisOf.p) && Array.isArray(p.axisOf.d))) delete p.axisOf;
  const patternIds = new Set(patterns.map((p) => p.id));
  for (const i of a.instances as AsmInstance[]) if (i.pattern !== undefined && !(i.pattern && patternIds.has(i.pattern.id) && Array.isArray(i.pattern.slot))) delete i.pattern;
  if (patterns.length) a.patterns = patterns;
  else delete a.patterns;
  a.mates = (Array.isArray(a.mates) ? a.mates : []).filter((m: Mate) => m && m.a && m.b && placed.has(m.a.inst) && placed.has(m.b.inst));
  // The analysis: the settings of parts the file does not hold and the faces of placements it does not hold are dropped.
  const st = a.study;
  if (st !== undefined && (!st || typeof st !== "object" || Array.isArray(st))) delete a.study;
  else if (st) {
    st.parts = (Array.isArray(st.parts) ? st.parts : []).filter((p: { part: string }) => p && ids.has(p.part));
    const face = (f: MateFace) => f && typeof f.type === "string" && Array.isArray(f.c) && f.c.length === 3 && Array.isArray(f.n) && f.n.length === 3;
    st.faces = (Array.isArray(st.faces) ? st.faces : []).filter((f: { inst: string; face: MateFace }) => f && placed.has(f.inst) && face(f.face));
  }
  return { doc: a as AssemblyDocument, notes };
}

// ---------- rotations and matrices ----------

export function normQuat(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-12 ? [q[0] / n, q[1] / n, q[2] / n, q[3] / n] : [0, 0, 0, 1];
}

/** a then b: the rotation that turns by b first and by a second (a * b). */
export function mulQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

export function axisQuat(axis: V3, deg: number): Quat {
  const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const t = (deg * Math.PI) / 360;
  const s = Math.sin(t) / n;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(t)];
}

/**
 * The placement of a part after an Orient (or a Move) at the end of its features moved the part by `place` in its own
 * frame: the part stays where it stood in the assembly.
 */
export function placeAfterMove(pos: V3, quat: Quat, place: Place): { pos: V3; quat: Quat } {
  let turn: Quat = [0, 0, 0, 1];
  for (const t of place.turns) turn = mulQuat(axisQuat(t.axis, t.angle), turn);
  const q = normQuat(mulQuat(quat, [-turn[0], -turn[1], -turn[2], turn[3]]));
  const s = rotate(q, place.shift);
  return { pos: [pos[0] - s[0], pos[1] - s[1], pos[2] - s[2]], quat: q };
}

export function rotate(q: Quat, v: V3): V3 {
  const [x, y, z, w] = q;
  // v + 2 w (u x v) + 2 u x (u x v), with u = (x, y, z)
  const cx = y * v[2] - z * v[1];
  const cy = z * v[0] - x * v[2];
  const cz = x * v[1] - y * v[0];
  return [v[0] + 2 * (w * cx + y * cz - z * cy), v[1] + 2 * (w * cy + z * cx - x * cz), v[2] + 2 * (w * cz + x * cy - y * cx)];
}

/**
 * Turns about the fixed world axes, in degrees: first about X, then about Y, then about Z. These are the three
 * angles shown for a placed part.
 */
export function quatFromAngles(deg: V3): Quat {
  return normQuat(mulQuat(axisQuat([0, 0, 1], deg[2]), mulQuat(axisQuat([0, 1, 0], deg[1]), axisQuat([1, 0, 0], deg[0]))));
}

export function anglesFromQuat(q: Quat): V3 {
  const [x, y, z, w] = q;
  // Rotation matrix R = Rz Ry Rx.
  const r20 = 2 * (x * z - w * y);
  const d = (v: number) => (v * 180) / Math.PI;
  const clean = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v);
  if (Math.abs(r20) > 1 - 1e-12) {
    // Looking straight along the Y turn: the X and Z turns act about one line, so Z is taken as zero.
    const r01 = 2 * (x * y - w * z);
    const r11 = 1 - 2 * (x * x + z * z);
    return [clean(d(Math.atan2(r01 * Math.sign(-r20), r11))), -90 * Math.sign(r20), 0];
  }
  const r21 = 2 * (y * z + w * x);
  const r22 = 1 - 2 * (x * x + y * y);
  const r10 = 2 * (x * y + w * z);
  const r00 = 1 - 2 * (y * y + z * z);
  return [clean(d(Math.atan2(r21, r22))), clean(d(Math.asin(-r20))), clean(d(Math.atan2(r10, r00)))];
}

export function matrixOf(pos: V3, q: Quat): Mat4 {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 0,
    2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), 0,
    2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), 0,
    pos[0], pos[1], pos[2], 1,
  ];
}

export const applyMat = (m: Mat4, p: V3): V3 => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];

/** Where instance `other` sits as seen from the frame of instance `home` (used to show the rest of the assembly around a part that is being edited). */
export function relativePlacement(home: AsmInstance, other: AsmInstance): { pos: V3; quat: Quat } {
  const inv: Quat = [-home.quat[0], -home.quat[1], -home.quat[2], home.quat[3]];
  const d: V3 = [other.pos[0] - home.pos[0], other.pos[1] - home.pos[1], other.pos[2] - home.pos[2]];
  return { pos: rotate(inv, d), quat: normQuat(mulQuat(inv, other.quat)) };
}

/** The box around a placed part, from the box of the part itself. */
export function placedBox(box: Box, inst: AsmInstance): Box {
  const m = matrixOf(inst.pos, inst.quat);
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
    const p = applyMat(m, [x, y, z]);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  return { min, max };
}

/**
 * The middle of an assembly, for an orbit and for the exploded view: the middle of the box of each shown part,
 * weighted by the volume of the part. The middle of the box of the assembly can lie far from the parts: on a tripod
 * the legs put the middle of the box well off the axis of the body the legs hold, by 0.5 m on one instrument. Null
 * when no shown part has a volume. An exploded view that pushes each part out from this point along the line from the
 * point to the middle of the part leaves the point where it was.
 */
export function assemblyMiddle(asm: AssemblyDocument, boxOf: (partId: string) => Box | null | undefined, volumeOf: (partId: string) => number | undefined): V3 | null {
  const sum: V3 = [0, 0, 0];
  let weight = 0;
  for (const i of asm.instances) {
    if (i.hidden) continue;
    const v = volumeOf(i.part) ?? 0;
    const b = v > 0 ? boxOf(i.part) : null;
    if (!b) continue;
    const p = placedBox(b, i);
    for (let k = 0; k < 3; k++) sum[k] += (v * (p.min[k] + p.max[k])) / 2;
    weight += v;
  }
  return weight > 0 ? (sum.map((s) => s / weight) as V3) : null;
}

export function assemblyBox(asm: AssemblyDocument, boxOf: (partId: string) => Box | null | undefined): Box | null {
  let out: Box | null = null;
  for (const i of asm.instances) {
    if (i.hidden) continue;
    const b = boxOf(i.part);
    if (!b) continue;
    const p = placedBox(b, i);
    out = out ? { min: out.min.map((v, k) => Math.min(v, p.min[k])) as V3, max: out.max.map((v, k) => Math.max(v, p.max[k])) as V3 } : p;
  }
  return out;
}

// ---------- editing ----------

/** The parts of an assembly by id, made again when the list of parts is replaced or changes in length. */
const partIndex = new WeakMap<AsmPart[], { n: number; byId: Map<string, AsmPart> }>();
/** The part of a placement. A table of the parts serves the lookups: an assembly can place half a million parts. */
export const partOf = (asm: AssemblyDocument, inst: AsmInstance): AsmPart | undefined => {
  let index = partIndex.get(asm.parts);
  if (!index || index.n !== asm.parts.length) partIndex.set(asm.parts, (index = { n: asm.parts.length, byId: new Map(asm.parts.map((p) => [p.id, p])) }));
  return index.byId.get(inst.part);
};
export const instancesOf = (asm: AssemblyDocument, partId: string): AsmInstance[] => asm.instances.filter((i) => i.part === partId);

/**
 * Put a configuration of its part in use for one placement. The parts made from one part by configuration form a
 * family: a member already in that configuration takes the placement; a part placed only here switches as a whole;
 * otherwise the placement gets a new member of the family, named for the configuration. Returns false if nothing
 * changed.
 */
export function setPlacementConfig(asm: AssemblyDocument, instId: string, configId: string): boolean {
  const inst = asm.instances.find((i) => i.id === instId);
  const part = inst ? partOf(asm, inst) : undefined;
  const config = part?.doc.configs?.find((c) => c.id === configId);
  if (!inst || !part || !config || part.doc.config === configId) return false;
  const root = part.variantOf ?? part.id;
  const have = asm.parts.find((p) => (p.id === root || p.variantOf === root) && p.doc.config === configId);
  const alone = !asm.instances.some((i) => i.part === part.id && i !== inst);
  if (have) {
    inst.part = have.id;
    inst.name = instanceName(asm, have);
  } else if (alone) {
    part.doc = withConfig(part.doc, configId);
  } else {
    const { path: _linked, purchasedBy: _by, ...rest } = part;
    const used = new Set(asm.parts.map((p) => p.name.toLowerCase()));
    const base = asm.parts.find((p) => p.id === root)?.name ?? part.name;
    let name = `${base} (${config.name})`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${config.name} ${n})`;
    const made: AsmPart = { ...rest, id: newId("pt"), name, doc: { ...withConfig(part.doc, configId), name }, variantOf: root };
    asm.parts.push(made);
    inst.part = made.id;
    inst.name = instanceName(asm, made);
  }
  // A part left with no placement leaves the assembly, as when its last placement is deleted.
  const used = new Set(asm.instances.map((i) => i.part));
  asm.parts = asm.parts.filter((p) => used.has(p.id));
  return true;
}

/** "Plate:1", "Plate:2": the part name and the next free number. */
export function instanceName(asm: AssemblyDocument, part: AsmPart): string {
  const used = new Set(asm.instances.map((i) => i.name));
  for (let n = 1; ; n++) if (!used.has(`${part.name}:${n}`)) return `${part.name}:${n}`;
}

function nextColor(asm: AssemblyDocument): string {
  const colors = paletteOf(asm);
  const count = new Map(colors.map((c) => [c, 0]));
  for (const i of asm.instances) if (i.color && count.has(i.color)) count.set(i.color, count.get(i.color)! + 1);
  return colors.reduce((best, c) => (count.get(c)! < count.get(best)! ? c : best), colors[0]);
}

/** The length of a part document as text. A document is never changed in place, so the length is worked out once. */
const lengths = new WeakMap<object, number>();
function textLength(doc: PartDocument): number {
  let n = lengths.get(doc);
  if (n === undefined) lengths.set(doc, (n = JSON.stringify(doc).length));
  return n;
}

/**
 * Add a part document to the assembly and place it once. A document identical to a part already in the assembly
 * is not stored twice: the new instance uses the part that is there.
 */
export function addPart(asm: AssemblyDocument, doc: PartDocument, opts: { source?: string; pos?: V3; path?: string } = {}): AsmInstance {
  return addInstance(asm, partFor(asm, doc, opts).id, opts.pos);
}

/** The part of the assembly that holds the document: one already there with the same document, or a new one. */
function partFor(asm: AssemblyDocument, doc: PartDocument, opts: { source?: string; path?: string } = {}): AsmPart {
  const text = JSON.stringify(doc);
  // Most parts differ in the length of their text already; only a part of the same length is compared in full.
  // (Comparing every part in full, for every part added, took most of a minute on an assembly of 900 parts.)
  let part = asm.parts.find((p) => textLength(p.doc) === text.length && JSON.stringify(p.doc) === text);
  if (!part) {
    const names = new Set(asm.parts.map((p) => p.name));
    let name = doc.name || "Part";
    for (let n = 2; names.has(name); n++) name = `${doc.name || "Part"} (${n})`;
    part = { id: newId("pt"), name, doc: JSON.parse(text), source: opts.source };
    lengths.set(part.doc, text.length);
    if (opts.path) part.path = opts.path;
    asm.parts.push(part);
  }
  return part;
}

/**
 * Puts the part in the document in place of the part of the given placements. Each placement keeps its place, turn,
 * color, sub-assembly and mates, and takes the name of the new part. A part no longer placed leaves the assembly.
 */
export function replacePart(asm: AssemblyDocument, instIds: Set<string>, doc: PartDocument, opts: { source?: string; path?: string } = {}): AsmPart {
  const part = partFor(asm, doc, opts);
  for (const inst of asm.instances) {
    if (!instIds.has(inst.id) || inst.part === part.id) continue;
    inst.part = part.id;
    inst.name = "";
    inst.name = instanceName(asm, part);
  }
  // The copies of a pattern take the new part of their source before the parts no longer placed leave.
  if (asm.patterns?.length) evalPatterns(asm);
  const used = new Set(asm.instances.map((i) => i.part));
  asm.parts = asm.parts.filter((p) => used.has(p.id));
  return part;
}

export function addInstance(asm: AssemblyDocument, partId: string, pos: V3 = [0, 0, 0]): AsmInstance {
  const part = asm.parts.find((p) => p.id === partId);
  if (!part) throw new Error("The part is not in this assembly");
  // Every placement of one part shares the color of the first, so that equal parts look equal.
  const first = asm.instances.find((i) => i.part === partId);
  const inst: AsmInstance = { id: newId("in"), part: partId, name: instanceName(asm, part), pos: [...pos] as V3, quat: [0, 0, 0, 1], color: first?.color ?? nextColor(asm) };
  if (!asm.instances.length) inst.fixed = true; // the first part is the one the others are mated to
  asm.instances.push(inst);
  return inst;
}

/**
 * Places many parts at once, as addPart and addInstance do one at a time: an assembly read from another program
 * can have half a million placements. The names in use and the colors are counted once and then kept up to date,
 * so each placement takes the same short time however many came before. Each document given to `part` becomes a
 * part of its own (the solids of one file are distinct).
 */
export function bulkPlacer(asm: AssemblyDocument): { part(doc: PartDocument, source?: string): AsmPart; place(partId: string): AsmInstance } {
  const partNames = new Set(asm.parts.map((p) => p.name));
  const instNames = new Set(asm.instances.map((i) => i.name));
  const nextNumber = new Map<string, number>();
  const colorOfPart = new Map<string, string>();
  for (const i of asm.instances) if (i.color && !colorOfPart.has(i.part)) colorOfPart.set(i.part, i.color);
  // Colors go round the distinct parts: a part placed half a million times takes one color, not all of them.
  const colors = paletteOf(asm);
  const count = new Map(colors.map((c) => [c, 0]));
  for (const c of colorOfPart.values()) if (count.has(c)) count.set(c, count.get(c)! + 1);
  const parts = new Map(asm.parts.map((p) => [p.id, p]));
  return {
    part(doc, source) {
      let name = doc.name || "Part";
      for (let n = 2; partNames.has(name); n++) name = `${doc.name || "Part"} (${n})`;
      partNames.add(name);
      const part: AsmPart = { id: newId("pt"), name, doc, source };
      asm.parts.push(part);
      parts.set(part.id, part);
      return part;
    },
    place(partId) {
      const part = parts.get(partId);
      if (!part) throw new Error("The part is not in this assembly");
      let n = nextNumber.get(partId) ?? 1;
      while (instNames.has(`${part.name}:${n}`)) n++;
      nextNumber.set(partId, n + 1);
      const name = `${part.name}:${n}`;
      instNames.add(name);
      let color = colorOfPart.get(partId);
      if (!color) {
        color = colors.reduce((best, c) => (count.get(c)! < count.get(best)! ? c : best), colors[0]);
        colorOfPart.set(partId, color);
        count.set(color, count.get(color)! + 1);
      }
      const inst: AsmInstance = { id: newId("in"), part: partId, name, pos: [0, 0, 0], quat: [0, 0, 0, 1], color };
      if (!asm.instances.length) inst.fixed = true; // the first part is the one the others are mated to
      asm.instances.push(inst);
      return inst;
    },
  };
}

export function duplicateInstance(asm: AssemblyDocument, id: string, offset: V3): AsmInstance | null {
  const src = asm.instances.find((i) => i.id === id);
  if (!src) return null;
  const inst = addInstance(asm, src.part, [src.pos[0] + offset[0], src.pos[1] + offset[1], src.pos[2] + offset[2]]);
  inst.quat = [...src.quat] as Quat;
  inst.color = src.color;
  if (src.group !== undefined) inst.group = src.group; // a copy stays in the sub-assembly of the original
  return inst;
}

/**
 * Copies of many placements at once: for each step k from 1 to `steps`, each source placement is copied, at the
 * place given by `place(source, k)`. A sub-assembly whose placements (at any depth) are all copied is copied too,
 * once per step, so that a copy of a whole sub-assembly is a sub-assembly of its own ("Stage (2)"); the copy of some
 * of the parts of a sub-assembly stays in that sub-assembly. The names and colors are counted once (bulkPlacer), so
 * tens of thousands of copies take about as long as reading the assembly. Returns the new placements.
 */
export function copyPlacements(asm: AssemblyDocument, sources: AsmInstance[], steps: number, place: (src: AsmInstance, k: number) => { pos: V3; quat: Quat }): AsmInstance[] {
  const groups = asm.groups ?? [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  // Placements in each sub-assembly at any depth: all of them, and those copied.
  const all = new Map<string, number>();
  const copied = new Map<string, number>();
  const count = (into: Map<string, number>, gid: string | undefined): void => {
    for (let g = gid; g !== undefined; g = byId.get(g)?.parent) into.set(g, (into.get(g) ?? 0) + 1);
  };
  for (const i of asm.instances) count(all, i.group);
  for (const i of sources) count(copied, i.group);
  const whole = (gid: string | undefined): boolean => gid !== undefined && byId.has(gid) && copied.get(gid) === all.get(gid);
  const names = new Set(groups.map((g) => g.name));
  const fresh = (name: string): string => {
    const base = name.replace(/ \(\d+\)$/, "");
    let n = 2;
    while (names.has(`${base} (${n})`)) n++;
    names.add(`${base} (${n})`);
    return `${base} (${n})`;
  };
  const placer = bulkPlacer(asm);
  const out: AsmInstance[] = [];
  for (let k = 1; k <= steps; k++) {
    // The copies of the whole sub-assemblies for this step, made parents first.
    const twin = new Map<string, string>();
    const copyOf = (gid: string): string => {
      let id = twin.get(gid);
      if (id) return id;
      const g = byId.get(gid)!;
      const parent = g.parent !== undefined && whole(g.parent) ? copyOf(g.parent) : g.parent;
      id = newId("g");
      const made: AsmGroup = { id, name: fresh(g.name) };
      if (parent !== undefined) made.parent = parent;
      (asm.groups ??= []).push(made);
      twin.set(gid, id);
      return id;
    };
    for (const src of sources) {
      const inst = placer.place(src.part);
      const at = place(src, k);
      inst.pos = at.pos;
      inst.quat = at.quat;
      if (src.color) inst.color = src.color;
      if (src.group !== undefined) inst.group = whole(src.group) ? copyOf(src.group) : src.group;
      delete inst.fixed; // a copy is free to move, even of the first part placed
      out.push(inst);
    }
  }
  return out;
}

export type Repeat =
  | { kind: "line"; axis: "x" | "y" | "z"; count: number; spacing: number }
  /** Around a world axis through the origin of the assembly; `angle` is the whole angle covered (360 = a full circle). */
  | { kind: "circle"; axis: "x" | "y" | "z"; count: number; angle: number };

/**
 * More placements of the part of one placement, in a row or around a circle. `count` includes the one that is
 * there, so count - 1 placements are added. A full circle does not put a copy on top of the first.
 */
export function repeatInstance(asm: AssemblyDocument, id: string, r: Repeat): AsmInstance[] {
  const src = asm.instances.find((i) => i.id === id);
  const count = Math.round(r.count);
  if (!src || !(count >= 2) || count > 500) return [];
  const ax: V3 = r.axis === "x" ? [1, 0, 0] : r.axis === "y" ? [0, 1, 0] : [0, 0, 1];
  const out: AsmInstance[] = [];
  for (let k = 1; k < count; k++) {
    const inst = addInstance(asm, src.part);
    inst.color = src.color;
    if (src.group !== undefined) inst.group = src.group;
    if (r.kind === "line") {
      inst.pos = [src.pos[0] + ax[0] * r.spacing * k, src.pos[1] + ax[1] * r.spacing * k, src.pos[2] + ax[2] * r.spacing * k];
      inst.quat = [...src.quat] as Quat;
    } else {
      const full = Math.abs(Math.abs(r.angle) - 360) < 1e-9;
      const q = axisQuat(ax, ((full ? r.angle / count : r.angle / (count - 1)) * k));
      inst.pos = rotate(q, src.pos).map((v) => +v.toFixed(9)) as V3;
      inst.quat = normQuat(mulQuat(q, src.quat));
    }
    out.push(inst);
  }
  return out;
}

/** Remove a placement. A part with no placement left is dropped from the assembly. */
export function removeInstance(asm: AssemblyDocument, id: string): void {
  removeInstances(asm, new Set([id]));
}

/** Take several placements out at once, with their mates, the parts no longer placed, and the groups left empty. */
export function removeInstances(asm: AssemblyDocument, ids: Set<string>): void {
  if (asm.patterns?.length) {
    // A pattern goes with its source, copies included. A copy deleted alone leaves its place empty.
    ids = new Set(ids);
    const gone = new Set(asm.patterns.filter((p) => ids.has(p.source)).map((p) => p.id));
    for (const i of asm.instances) if (i.pattern && gone.has(i.pattern.id)) ids.add(i.id);
    for (const i of asm.instances) {
      const p = i.pattern && !gone.has(i.pattern.id) && ids.has(i.id) ? asm.patterns.find((q) => q.id === i.pattern!.id) : undefined;
      if (p) (p.skip ??= []).push([...i.pattern!.slot]);
    }
    asm.patterns = asm.patterns.filter((p) => !gone.has(p.id));
    if (!asm.patterns.length) delete asm.patterns;
  }
  asm.instances = asm.instances.filter((i) => !ids.has(i.id));
  if (asm.mates) asm.mates = asm.mates.filter((m) => !ids.has(m.a.inst) && !ids.has(m.b.inst));
  const used = new Set(asm.instances.map((i) => i.part));
  asm.parts = asm.parts.filter((p) => used.has(p.id));
  pruneGroups(asm);
}

// ---------- sub-assemblies ----------

/** The ids of a group and of every group inside it. */
export function groupTree(asm: AssemblyDocument, groupId: string): Set<string> {
  // The groups inside each group, then a walk down from the group: one pass over the table, at any depth. (A group
  // lists after its parent in most files, but not by rule.)
  const kids = new Map<string, string[]>();
  for (const g of asm.groups ?? []) {
    if (g.parent === undefined) continue;
    const list = kids.get(g.parent);
    if (list) list.push(g.id);
    else kids.set(g.parent, [g.id]);
  }
  const out = new Set([groupId]);
  const todo = [groupId];
  while (todo.length) {
    for (const k of kids.get(todo.pop()!) ?? []) {
      if (out.has(k)) continue;
      out.add(k);
      todo.push(k);
    }
  }
  return out;
}

/** Every placement in a group, at any depth. */
export function groupInstances(asm: AssemblyDocument, groupId: string): AsmInstance[] {
  const ids = groupTree(asm, groupId);
  return asm.instances.filter((i) => i.group !== undefined && ids.has(i.group));
}

/** Drop the groups that hold no placement at any depth. */
export function pruneGroups(asm: AssemblyDocument): void {
  if (!asm.groups) return;
  const byId = new Map(asm.groups.map((g) => [g.id, g]));
  const live = new Set<string>();
  for (const i of asm.instances) for (let g = i.group !== undefined ? byId.get(i.group) : undefined; g && !live.has(g.id); g = g.parent !== undefined ? byId.get(g.parent) : undefined) live.add(g.id);
  asm.groups = asm.groups.filter((g) => live.has(g.id));
  if (!asm.groups.length) delete asm.groups;
}

/** A row of the parts list: a placed part or a sub-assembly. */
export type AsmRow = { part: string } | { group: string };

/** The sub-assembly that holds a row, or undefined at the top. */
export function rowParent(asm: AssemblyDocument, row: AsmRow): string | undefined {
  return "part" in row ? asm.instances.find((i) => i.id === row.part)?.group : asm.groups?.find((g) => g.id === row.group)?.parent;
}

/** The name "Sub-assembly N" with the smallest N that no sub-assembly carries yet. */
export function newGroupName(asm: AssemblyDocument): string {
  const names = new Set((asm.groups ?? []).map((g) => g.name));
  let n = 1;
  while (names.has(`Sub-assembly ${n}`)) n++;
  return `Sub-assembly ${n}`;
}

/** Drop the rows that sit inside another row of the list, and the rows that are not in the assembly. */
function topRows(asm: AssemblyDocument, rows: AsmRow[]): AsmRow[] {
  const trees = new Set<string>();
  for (const r of rows) if ("group" in r) for (const id of groupTree(asm, r.group)) trees.add(id);
  const byId = new Map((asm.groups ?? []).map((g) => [g.id, g]));
  return rows.filter((r) => {
    if ("part" in r) {
      const i = asm.instances.find((q) => q.id === r.part);
      return !!i && !(i.group !== undefined && trees.has(i.group));
    }
    const g = byId.get(r.group);
    return !!g && !(g.parent !== undefined && trees.has(g.parent));
  });
}

/**
 * Put rows (placed parts and sub-assemblies, mixed) under one new sub-assembly. It sits where the rows sat: inside
 * their sub-assembly if they all share one, else at the top. A sub-assembly keeps its contents. Returns the new id,
 * or null when no row is left to move.
 */
export function makeGroup(asm: AssemblyDocument, rows: AsmRow[], id: string): string | null {
  const top = topRows(asm, rows);
  if (!top.length) return null;
  const parents = new Set(top.map((r) => rowParent(asm, r) ?? ""));
  const made: AsmGroup = { id, name: newGroupName(asm) };
  if (parents.size === 1 && [...parents][0] !== "") made.parent = [...parents][0];
  (asm.groups ??= []).push(made);
  for (const r of top) {
    if ("part" in r) asm.instances.find((i) => i.id === r.part)!.group = id;
    else asm.groups.find((g) => g.id === r.group)!.parent = id;
  }
  return id;
}

/** Dissolve a sub-assembly: its parts and sub-assemblies move up one level and the sub-assembly goes. */
export function dissolveGroup(asm: AssemblyDocument, groupId: string): boolean {
  const g = asm.groups?.find((q) => q.id === groupId);
  if (!g) return false;
  for (const i of asm.instances) if (i.group === groupId) g.parent === undefined ? delete i.group : (i.group = g.parent);
  for (const c of asm.groups!) if (c.parent === groupId) g.parent === undefined ? delete c.parent : (c.parent = g.parent);
  asm.groups = asm.groups!.filter((q) => q.id !== groupId);
  if (!asm.groups.length) delete asm.groups;
  return true;
}

/** True if rows may move into a sub-assembly (undefined: the top): a sub-assembly cannot go into itself or inside itself. */
export function canMoveInto(asm: AssemblyDocument, rows: AsmRow[], target: string | undefined): boolean {
  if (target !== undefined && !asm.groups?.some((g) => g.id === target)) return false;
  for (const r of rows) if ("group" in r && target !== undefined && groupTree(asm, r.group).has(target)) return false;
  return rows.length > 0;
}

/** The rows that a move into a sub-assembly (undefined: the top) would change: none if the move is not allowed. */
export function rowsToMove(asm: AssemblyDocument, rows: AsmRow[], target: string | undefined): AsmRow[] {
  return canMoveInto(asm, rows, target) ? topRows(asm, rows).filter((r) => rowParent(asm, r) !== target) : [];
}

/** Move rows into a sub-assembly, or to the top (undefined). Returns false, changing nothing, if that is not allowed or nothing would move. */
export function moveRows(asm: AssemblyDocument, rows: AsmRow[], target: string | undefined): boolean {
  const top = rowsToMove(asm, rows, target);
  if (!top.length) return false;
  for (const r of top) {
    const t = asm.instances.find((i) => "part" in r && i.id === r.part) ?? asm.groups?.find((g) => "group" in r && g.id === r.group);
    if (!t) continue;
    if ("part" in r) target === undefined ? delete (t as AsmInstance).group : ((t as AsmInstance).group = target);
    else target === undefined ? delete (t as AsmGroup).parent : ((t as AsmGroup).parent = target);
  }
  pruneGroups(asm);
  return true;
}

/** Delete a sub-assembly: every placement inside it, at any depth. */
export function removeGroup(asm: AssemblyDocument, groupId: string): void {
  removeInstances(asm, new Set(groupInstances(asm, groupId).map((i) => i.id)));
}

/** Rename a part; placements that still carry the default name ("Old:2") follow. */
export function renamePart(asm: AssemblyDocument, partId: string, name: string): void {
  const part = asm.parts.find((p) => p.id === partId);
  if (!part || !name.trim() || name === part.name) return;
  const old = part.name;
  part.name = name.trim();
  part.doc = { ...part.doc, name: part.name }; // a new object: part documents are never changed in place (undo keeps them by reference)
  for (const i of instancesOf(asm, partId)) {
    const m = /^(.*):(\d+)$/.exec(i.name);
    if (m && m[1] === old) i.name = `${part.name}:${m[2]}`;
  }
}

/** A spot for a new part: beside the parts already placed, along +X, with a gap. */
export function freeSpot(asm: AssemblyDocument, boxOf: (partId: string) => Box | null | undefined, incoming: Box | null): V3 {
  const all = assemblyBox(asm, boxOf);
  if (!all || !incoming) return [0, 0, 0];
  const gap = Math.max(5, 0.15 * Math.max(all.max[0] - all.min[0], incoming.max[0] - incoming.min[0]));
  return [all.max[0] + gap - incoming.min[0], (all.min[1] + all.max[1]) / 2 - (incoming.min[1] + incoming.max[1]) / 2, all.min[2] - incoming.min[2]];
}

// ---------- linked part files ----------

const isStepPath = (path: string): boolean => /\.(step|stp)$/i.test(path);

/**
 * The documents of the linked Mill part files as the assembly last read or wrote them (path → JSON). A save writes a
 * linked file only if the file still holds what the assembly last saw, so a newer file is never written over.
 */
export type LinkSeen = Map<string, string>;

/** The file of the same name in a folder, with the separator of that folder. */
function besideFile(folder: string, path: string): string {
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return `${folder}${sep}${path.split(/[\\/]/).pop()}`;
}

/**
 * Bring every linked part up to date from its file. `read` gives the text of a file, or null if the file cannot
 * be read (then the copy inside the assembly is kept). A file missing from its path is looked for, by name, in the
 * folder of the assembly (`folder`), where a moved project puts the file; the part then links to the file found.
 * Returns the names of the parts that changed and of the parts whose file was not found.
 */
export async function refreshLinked(asm: AssemblyDocument, read: (path: string) => Promise<string | null>, seen: LinkSeen, folder?: string): Promise<{ changed: string[]; missing: string[] }> {
  const changed: string[] = [];
  const missing: string[] = [];
  const tryRead = async (path: string): Promise<string | null> => {
    try {
      return await read(path);
    } catch {
      return null;
    }
  };
  for (const part of asm.parts) {
    if (!part.path) continue;
    let text = await tryRead(part.path);
    if (text === null && folder) {
      const there = besideFile(folder, part.path);
      if (there !== part.path && (text = await tryRead(there)) !== null) {
        part.path = there;
        if (!changed.includes(part.name)) changed.push(part.name);
      }
    }
    if (text === null) {
      missing.push(part.name);
      continue;
    }
    if (isStepPath(part.path)) {
      // A STEP link feeds the import feature; features added on top of the import inside Mill are kept.
      const imp = part.doc.features.find((f) => f.type === "import");
      if (imp && imp.type === "import" && imp.data !== text) {
        part.doc = { ...part.doc, features: part.doc.features.map((f) => (f === imp ? { ...imp, data: text! } : f)) };
        if (!changed.includes(part.name)) changed.push(part.name);
      }
      continue;
    }
    let doc: PartDocument;
    try {
      doc = JSON.parse(text);
    } catch {
      continue;
    }
    if (partProblem(doc)) continue;
    seen.set(part.path, JSON.stringify(doc));
    if (JSON.stringify(doc) === JSON.stringify(part.doc)) continue;
    const name = doc.name;
    part.doc = doc;
    if (name && name !== part.name) renamePart(asm, part.id, name);
    part.doc.name = part.name;
    if (!changed.includes(part.name)) changed.push(part.name);
  }
  return { changed, missing };
}

/**
 * The linked Mill part files that differ from the parts in the assembly: what a save of the assembly must write
 * so that the files and the assembly agree. Only an existing Mill part file is written again; a missing file is
 * not made, and STEP files are never written. A file changed on disk since the assembly last read or wrote it
 * (`seen`) is left as it is and named in `newer`.
 */
export async function linkedWrites(asm: AssemblyDocument, read: (path: string) => Promise<string | null>, seen: LinkSeen): Promise<{ writes: { path: string; text: string; name: string }[]; newer: string[] }> {
  const writes: { path: string; text: string; name: string }[] = [];
  const newer: string[] = [];
  for (const part of asm.parts) {
    if (!part.path || isStepPath(part.path)) continue;
    let now: string | null = null;
    try {
      now = await read(part.path);
    } catch {
      now = null;
    }
    // Only a file that is there and is a Mill part is written over: a path in an assembly file from elsewhere
    // must never be able to create or replace any other kind of file.
    if (now === null || !/\.mill$/i.test(part.path)) continue;
    let disk: string;
    try {
      const onDisk = JSON.parse(now);
      if (partProblem(onDisk)) continue;
      disk = JSON.stringify(onDisk);
    } catch {
      continue;
    }
    if (disk === JSON.stringify(part.doc)) continue;
    if (seen.get(part.path) !== disk) newer.push(part.path.split(/[\\/]/).pop()!);
    else writes.push({ path: part.path, text: JSON.stringify(part.doc, null, 2), name: part.name });
  }
  return { writes, newer };
}
