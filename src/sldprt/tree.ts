// The feature tree of a SolidWorks part, read from the stream Contents/Config-0-ResolvedFeatures.
//
// The stream is an MFC archive in which each feature is an object led by a moNodeName_c record: the name (UTF-16), two
// u32 values, the u32 node id and more. The parameters of a feature (D1, D2, ...) follow the feature as records of
// their own: name, u32 values, then the value in meters or radians. Features name each other by node id and creation
// time (u32 Unix seconds), never by position in the archive. References take three forms:
//
//   node reference  FF x16, 00 x8, u32 id, u32 time. Files from SolidWorks 2023 on write 00 x20 and a u32 version
//                   (17000 or 18000) before the id. The id -1 stands for a face, named by the face reference after it.
//   face name       class tag, u16, holder class tag, u16, u32 feature id, u32 time, then u32 values set by the class.
//                   A shell, mirror or pattern face wraps the name of the face it copies; the wrapped name follows.
//   face reference  00 02 00 00, u32 id, the double 1e100 twice, 00 00, then face names: the face first.
//
// An edge is named by four faces: the two that meet along the edge, then the two at its ends. A fillet or chamfer lists
// the names of the faces it makes, then one edge per face, so that edge n makes face n.
//
// A sketch keeps its points and its lines and arcs as records of their own, each led by the header
// FF FF 1F 00 xx FF x8 00 00 80 BF and preceded by u32 entity id and u32 sub id. A point record holds 1E 00 then x and
// y at offset 47 of its body; a line holds the indices of its end points in the point list (0-based, counting every
// point record), a flag (0 for construction) and the double -1. An arc adds the direction (+1 or -1) and the index of
// its center. Bit 0 of byte 20 of the body marks an entity that seldom bounds a region. The side faces of an extrude
// name the entity id that swept them.
//
// A helix (moHelix_c, named Helix or Helix/Spiral) holds its numbers after a long run of strings and a compressed
// Parasolid transmit of its wire body: u16 6, eight zero bytes, the start angle, two u32 flags (1, 0 for a helix that
// rises along the normal of its sketch, 0, 1 for one that rises against it), then the height, the pitch, the revolutions
// and the taper angle as doubles (see readHelix). The wire is an exact cubic B-spline whose first control point is
// the start of the helix, whose last is its end and whose second gives the direction of travel (see readWire). A
// composite curve (moCompositeCurve_c) and a sweep (moSweep_c, moSweepCut_c) hold node references only: the curve
// lists its helices in order; the sweep lists its profile sketch, then its path.
//
// A suppressed feature has the flag 1 in its node record, after the objects the feature holds (suppressedAt).
//
// The placement of a sketch sits in a holder near the end of the record: a node reference to a plane, with the frame
// when the flag byte 6 bytes later is 1; or the id -1 and a face reference, with the frame after the face names. The
// frame is twelve doubles: B (rows; columns x axis, y axis and normal) and t, with sketch coordinates = B^T p + t. No
// frame is stored when the sketch axes are the model axes.
import { findBlobs } from "./container.ts";
import { splitName } from "./faces.ts";
import { readXt } from "./xt.ts";
import type { SolidFaces } from "./faces.ts";

export type V2 = [number, number];
export type V3 = [number, number, number];

export interface SwRecord {
  /** Offset of the record in the stream; the record ends where the next one starts. */
  at: number;
  end: number;
  name: string;
  id: number;
  cls: string;
  /** The word after the name: its low byte is 0xca for a cut and 0x40 for a boss among the extrudes. */
  word?: number;
}

/** A face name: the feature that made the face and its values; a wrapper holds the name it wraps in `inner`. */
export interface SwFaceName {
  feature: number;
  values: number[];
  inner?: SwFaceName;
}

/** A sketch frame in millimeters: the x axis, y axis and normal of the sketch, and its origin, in model space. */
export interface SwFrame {
  x: V3;
  y: V3;
  n: V3;
  o: V3;
}

export type SwSegment =
  | { kind: "line"; id: number; a: number; b: number; construction: boolean; stale?: boolean }
  | { kind: "arc"; id: number; a: number; b: number; c: number; ccw: boolean; construction: boolean; stale?: boolean };

export interface SwSketch {
  name: string;
  id: number;
  /** Points in millimeters, in the order of the point records; null for a point record with no coordinates. */
  points: (V2 | null)[];
  segments: SwSegment[];
  /**
   * The plane: a plane by node id, or a face by name, or (as the reader of features sets it from `near`) a face known
   * by its frame alone. The frame is null when the sketch has the model axes.
   */
  on: { kind: "plane"; plane: number; frame: SwFrame | null } | { kind: "face"; face: SwFaceName; frame: SwFrame | null } | { kind: "frame"; frame: SwFrame } | null;
  /**
   * For a sketch with no placement: the first frame after a reference to a face that the record does not name. The
   * frame may place the sketch, or belong to a dimension of the sketch.
   */
  near?: SwFrame;
  /**
   * For a sketch with no placement: the face the reference names, read from the bytes after the reference where the
   * names of the record do not hold it. Only the first name is read, with one value; the faces of the part as rebuilt
   * say whether it is the face the sketch is on.
   */
  faceRef?: SwFaceName;
}

export interface SwEdge {
  /** The two faces that meet along the edge, then the faces at its two ends. */
  faces: [SwFaceName, SwFaceName, SwFaceName, SwFaceName];
}

export interface SwFeature {
  record: SwRecord;
  /** The bytes of the feature: from its record to the record of the next feature. */
  span: [number, number];
  /** Parameters by name, as stored: lengths in meters, angles in radians (the record does not say which). */
  params: Record<string, number>;
  /** The sketches between the previous feature and this one; an extrude or cut uses these. */
  sketches: string[];
  /** Node ids that the feature names by node reference. */
  refs: number[];
  /**
   * For an extrude or cut: the end condition (0 blind, 1 through all, 2 up to next, 3 up to vertex, 4 up to surface,
   * 5 offset from surface, 6 mid-plane, 7 up to body, as in the SolidWorks API), whether the direction is reversed,
   * and for a cut whether the cut takes the material outside the profile (SolidWorks: Flip side to cut).
   */
  end?: { type: number; reverse: boolean; outside?: boolean };
  /** The end condition of a second direction other than blind (a blind one has its depth in D2), in the same terms. */
  end2?: number;
  /** For a fillet or chamfer: the names of the faces it makes, and the edges in the same order. */
  ownFaces?: SwFaceName[];
  edges?: SwEdge[];
  /** The groups of face names written in the bytes of the feature, in order, with their offsets in the stream. */
  faceGroups?: { names: SwFaceName[]; at: number }[];
  /**
   * A direction of its own (SolidWorks: Direction of Extrusion), written as a moDirectionSpec_c object and then a
   * reference: to an edge (moLineRef_w), whose two faces and two end faces are named in `names`, or to a plane
   * (moPlaneRef_w). The names are absent when no group of face names follows the reference.
   */
  direction?: { kind: "line" | "plane"; names?: SwFaceName[] };
  /** True when the feature is suppressed: it is in the tree but adds nothing to the solid. */
  suppressed?: boolean;
  /** The bodies the feature makes and works on, where the record holds them (see readBodies). */
  bodies?: SwBodies;
  /** For a helix (Helix/Spiral): the numbers of its record (see readHelix). */
  helix?: SwHelix;
}

/**
 * The numbers of a Helix/Spiral record, in meters and radians as stored. A helix stores its height, pitch and
 * revolutions whichever of them the user set; `reverse` is the direction flag: the helix rises against the normal of
 * the plane of its sketch.
 */
export interface SwHelix {
  /** The start angle. */
  start: number;
  reverse: boolean;
  height: number;
  pitch: number;
  turns: number;
  /** The taper angle, signed. */
  taper: number;
  /** The curve as SolidWorks stored it, in millimeters (see readWire); null where it could not be read. */
  wire: SwWire | null;
}

/** The wire body of a helix: its first and last points, and the direction of the curve at the first. */
export interface SwWire {
  start: V3;
  end: V3;
  tangent: V3;
}

/**
 * The bodies of a feature, as versions of bodies: the versions it makes (`out`) and the versions it works on (`in`). A
 * feature that works on no body starts one (SolidWorks: Merge result off, or a mirror of bodies). `tags` numbers each
 * version made, in the order of `out` (when there are as many tags as versions made; a feature can list more tags);
 * for a mirror of bodies, `pairs` gives each copy by its tag and the tag of the
 * version it copies.
 */
export interface SwBodies {
  out: number[];
  in: number[];
  tags: number[];
  pairs?: [number, number][];
}

export interface SwPlane {
  name: string;
  id: number;
  frame: SwFrame | null;
  /** The Front Plane, under whatever name: the plane of the model axes, which stores no frame. */
  front?: boolean;
  /** Offset of the plane from the plane it was made from, mm: the double written before the run 0, 0, 1, 0. */
  offset?: number;
}

export interface SwTree {
  records: SwRecord[];
  features: SwFeature[];
  sketches: Map<string, SwSketch>;
  planes: Map<number, SwPlane>;
  /** Node id to name, for every record. */
  names: Map<number, string>;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
function f64(b: Uint8Array, o: number): number {
  return new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, true);
}

/** The bytes as a string of char codes 0-255, so that regular expressions can scan them. */
function byteString(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 0x8000)));
  return s;
}

const NREF = /\xff{16}(?:\x00{20}[\s\S][\x40-\x7f]\x00\x00|\x00{8})([\s\S]{4})([\s\S]{4})/g;
const BIG2 = "\x7d\xc3\x94\x25\xad\x49\xb2\x54\x7d\xc3\x94\x25\xad\x49\xb2\x54\x00\x00";
const FREF = new RegExp("\\x00\\x02\\x00\\x00[\\s\\S]{4}" + BIG2.replace(/[\s\S]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0")), "g");
const ENTITY = /\xff\xff[\x07\x1f]\x00[\s\S]\xff{8}\x00\x00\x80\xbf/g;
const SKIP = /^(D\d+|CW .*|DetailItem\d+|.*@.*|.*EndTag.*)$/;
const PLAUSIBLE = (t: number) => t > 9e8 && t < 1.9e9;

/** Twelve doubles at `o` that form a rotation (rows of B) and a translation, or null. */
function frameAt(b: Uint8Array, o: number): SwFrame | null {
  if (o < 0 || o + 96 > b.length) return null;
  const v: number[] = [];
  for (let k = 0; k < 12; k++) v.push(f64(b, o + 8 * k));
  if (!v.every(Number.isFinite) || !v.slice(0, 9).every((x) => Math.abs(x) <= 1.0000001)) return null;
  const rows = [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)];
  for (const r of rows) if (Math.abs(r[0] * r[0] + r[1] * r[1] + r[2] * r[2] - 1) > 1e-9) return null;
  for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(rows[p][0] * rows[q][0] + rows[p][1] * rows[q][1] + rows[p][2] * rows[q][2]) > 1e-9) return null;
  if (!v.slice(9).every((x) => Math.abs(x) < 100)) return null;
  const col = (c: number): V3 => [rows[0][c], rows[1][c], rows[2][c]];
  const x = col(0), y = col(1), n = col(2);
  const t = v.slice(9);
  // Sketch coordinates s = B^T p + t, so the sketch origin is p = -B t.
  const origin = [0, 1, 2].map((r) => -1000 * (rows[r][0] * t[0] + rows[r][1] * t[1] + rows[r][2] * t[2])) as V3;
  return { x, y, n, o: origin };
}

/**
 * True if the feature whose node record starts at `i` is suppressed. After the node id the record holds a string, six
 * zero bytes, the number of objects the feature holds (its sketches) and the objects, a u32, then the u32 flag 1 for a
 * suppressed feature. Only objects written as references to earlier objects (two bytes, high bit clear) are skipped
 * over; after an object written in full, the flag is not found and the feature counts as not suppressed.
 */
export function suppressedAt(b: Uint8Array, i: number): boolean {
  const e = i + 6 + 2 * b[i + 5];
  if (b[e + 16] !== 0xff || b[e + 17] !== 0xfe || b[e + 18] !== 0xff || b[e + 19] === 0xff) return false;
  const c = e + 20 + 2 * b[e + 19];
  if (c + 20 > b.length) return false;
  const count = u16(b, c + 6);
  if (count > 16) return false;
  for (let k = 0; k < count; k++) {
    const tag = u16(b, c + 8 + 2 * k);
    if (tag === 0 || tag & 0x8000) return false;
  }
  return u32(b, c + 12 + 2 * count) === 1;
}

/**
 * The numbers of the Helix/Spiral record that spans [i, j). They follow a compressed picture of the curve (a Parasolid
 * transmit of its wire body) as: u16 6, eight zero bytes, the start angle (double), two u32 flags (1, 0 for a helix that
 * rises along the normal of its sketch, 0, 1 for one that rises against it), then the height, the pitch, the
 * revolutions and the taper angle (doubles). Returns null where no such run is found.
 */
export function readHelix(b: Uint8Array, i: number, j: number): SwHelix | null {
  for (let q = i; q + 10 + 56 <= Math.min(j, b.length); q++) {
    if (b[q] !== 6 || b[q + 1] !== 0) continue;
    let zeros = true;
    for (let k = 2; k < 10 && zeros; k++) zeros = b[q + k] === 0;
    if (!zeros) continue;
    const A = q + 10;
    const start = f64(b, A);
    const f1 = u32(b, A + 8), f2 = u32(b, A + 12);
    const [height, pitch, turns, taper] = [16, 24, 32, 40].map((k) => f64(b, A + k));
    if (!(Math.abs(start) <= 2 * Math.PI + 1e-9) || (start !== 0 && Math.abs(start) < 1e-6) || f1 > 1 || f2 > 1 || f1 === f2) continue;
    if (![height, pitch, turns, taper].every(Number.isFinite) || !(pitch > 0) || !(turns > 0) || height < 0 || Math.abs(taper) >= Math.PI / 2) continue;
    return { start, reverse: f2 === 1, height, pitch, turns, taper: taper === 0 ? 0 : taper, wire: readWire(b, i, j) };
  }
  return null;
}

/**
 * The curve of a helix: the record holds a Parasolid transmit of its wire body (an exact B-spline), in meters. The
 * first control point is where the helix starts, the last where it ends, and the second tells which way it turns.
 */
export function readWire(b: Uint8Array, i: number, j: number): SwWire | null {
  try {
    for (const blob of findBlobs(b.subarray(i, j))) {
      const xt = readXt(blob.data);
      const curve = [...xt.nodes.values()].find((n) => n.type === 136);
      const poles = curve && xt.get(curve.f.bspline_vertices);
      const dim = curve?.f.vertex_dim as number;
      const n = curve?.f.n_vertices as number;
      const v = poles?.f.vertices as number[] | undefined;
      if (!v || dim !== 3 || curve!.f.rational || n < 2 || v.length < 3 * n) continue;
      const at = (k: number): V3 => [1000 * v[3 * k], 1000 * v[3 * k + 1], 1000 * v[3 * k + 2]];
      const s = at(0), e = at(n - 1), t1 = at(1);
      return { start: s, end: e, tangent: [t1[0] - s[0], t1[1] - s[1], t1[2] - s[2]] };
    }
  } catch {
    // A curve that does not read leaves the helix without a wire.
  }
  return null;
}

/**
 * True if the parameter record whose name ends at `e` is written in the older layout of some SolidWorks files (the
 * sparkfun parts of the corpus): the six bytes after the id are zero, with no FF FE FF marker and no empty string, so the
 * double follows at e + 18, not e + 22. The double must be zero or a sensible magnitude, from a nanometer to a kilometer
 * (meters or radians).
 */
export function olderParam(b: Uint8Array, e: number): boolean {
  return olderValue(b, e) !== null;
}

/**
 * The value of a parameter record in the older layout, or null if the record is none. A length or angle is a double at
 * e + 18. A count (the number of bends, say) is a four-byte integer there, with the next record's id byte right after
 * it, so that the eight bytes read as a huge double: the three bytes at e + 22 are zero and the integer is small.
 * Reading counts keeps the run of parameter records of a feature unbroken, so that the width that follows them is found.
 */
export function olderValue(b: Uint8Array, e: number): number | null {
  for (let k = 12; k < 18; k++) if (b[e + k] !== 0) return null;
  const v = f64(b, e + 18);
  if (Number.isFinite(v) && (v === 0 || (Math.abs(v) > 1e-9 && Math.abs(v) < 1e3))) return v;
  const n = u32(b, e + 18);
  if (b[e + 22] === 0 && b[e + 23] === 0 && b[e + 24] === 0 && b[e + 25] !== 0 && n > 0 && n <= 1000) return n;
  return null;
}

export function readTree(stream: Uint8Array, solid: SolidFaces | null, config: Uint8Array | null = null, keywords: Uint8Array | null = null): SwTree {
  const b = stream;
  const s = byteString(b);
  const configured = new Map<string, { b: Uint8Array; s: string; lo: number; hi: number }>();
  let configRead = false;

  // ---- node records ----
  const tagCount = new Map<number, number>();
  for (let i = s.indexOf("\x80\xff\xfe\xff"); i > 0; i = s.indexOf("\x80\xff\xfe\xff", i + 1)) tagCount.set(b[i - 1], (tagCount.get(b[i - 1]) ?? 0) + 1);
  const NODE = [...tagCount].sort((p, q) => q[1] - p[1])[0]?.[0];
  type Raw = { at: number; name: string; id: number; cls: string | null; ref: number; value: number | null; word: number };
  const raw: Raw[] = [];
  if (NODE !== undefined) {
    const lead = String.fromCharCode(NODE) + "\x80\xff\xfe\xff";
    for (let i = s.indexOf(lead); i >= 0; i = s.indexOf(lead, i + 1)) {
      const n = b[i + 5];
      if (n === 0xff) continue;
      const e = i + 6 + 2 * n;
      if (e + 12 > b.length || (b[e + 7] !== 0x40 && b[e + 7] !== 0xc0)) continue;
      let name = "";
      for (let k = 0; k < n; k++) name += String.fromCharCode(u16(b, i + 6 + 2 * k));
      // A new class written just before the record: FF FF, schema 1, length, name.
      let cls: string | null = null;
      for (let k = Math.max(0, i - 90); k + 6 <= i; k++) {
        if (b[k] === 0xff && b[k + 1] === 0xff && b[k + 2] === 1 && b[k + 3] === 0 && b[k + 5] === 0 && k + 6 + b[k + 4] === i) {
          const c = s.slice(k + 6, i);
          if (/^[A-Za-z_][A-Za-z0-9_]+$/.test(c)) cls = c;
        }
      }
      let value: number | null = null;
      if (e + 30 <= b.length && b[e + 7] === 0x40 && u32(b, e + 8) === 0xffffffff && b[e + 16] === 0xff && b[e + 17] === 0xfe && b[e + 18] === 0xff) value = f64(b, e + 22);
      else if (e + 26 <= b.length && b[e + 7] === 0x40 && u32(b, e + 8) === 0xffffffff && olderParam(b, e)) value = olderValue(b, e);
      raw.push({ at: i, name, id: u32(b, e + 8), cls, ref: u16(b, i - 2) & 0x7fff, value, word: u16(b, e + 4) });
    }
  }
  const prefix = (x: string) => x.replace(/[\d\s]+$/, "");
  const known = new Map<string, string>();
  for (const r of raw) if (r.cls && !known.has(prefix(r.name))) known.set(prefix(r.name), r.cls);
  // The names SolidWorks gives sketches, planes and axes. A part whose first sketch the user renamed (SK-Profile) writes
  // the class with that record, and the sketches after it refer back to the class: their default names (Sketch6) tell
  // which class the index stands for, so that a renamed sketch further on (SK-UnderCut) is read as a sketch too.
  for (const [p, c] of [["Sketch", "moProfileFeature_c"], ["Plane", "moRefPlane_c"], ["Front Plane", "moRefPlane_c"], ["Top Plane", "moRefPlane_c"], ["Right Plane", "moRefPlane_c"], ["XY Plane", "moRefPlane_c"], ["XZ Plane", "moRefPlane_c"], ["YZ Plane", "moRefPlane_c"], ["Axis", "moRefAxis_c"], ["X-Axis", "moRefAxis_c"], ["Y-Axis", "moRefAxis_c"], ["Z-Axis", "moRefAxis_c"]])
    if (!known.has(p)) known.set(p, c);
  // A record of a class written before refers back to the class by its index in the archive. The records named as
  // SolidWorks names them tell which class an index stands for, so a feature the user renamed gets its class too.
  const byRef = new Map<number, string>();
  for (const r of raw) {
    const c = r.cls ? null : known.get(prefix(r.name));
    if (c && !byRef.has(r.ref)) byRef.set(r.ref, c);
  }
  const records: SwRecord[] = raw.map((r, k) => ({ at: r.at, end: k + 1 < raw.length ? raw[k + 1].at : b.length, name: r.name, id: r.id, cls: r.cls ?? known.get(prefix(r.name)) ?? byRef.get(r.ref) ?? `#${r.ref.toString(16)}`, word: r.word }));
  const names = new Map<number, string>();
  for (const r of records) if (r.id < 0x10000000) names.set(r.id, r.name);

  // Features: records that are neither parameters nor annotations; a feature spans the records up to the next one.
  const featIdx: number[] = [];
  raw.forEach((r, k) => {
    if (r.value === null && !SKIP.test(r.name)) featIdx.push(k);
  });
  const span = (fk: number): [number, number] => [records[featIdx[fk]].at, fk + 1 < featIdx.length ? records[featIdx[fk + 1]].at : b.length];

  // ---- face names ----
  const times = new Map<number, number>(solid?.times ?? []);
  NREF.lastIndex = 0;
  for (let m; (m = NREF.exec(s)); ) {
    const v = u32(b, m.index + m[0].length - 8), t = u32(b, m.index + m[0].length - 4);
    if (names.has(v) && PLAUSIBLE(t) && !times.has(v)) times.set(v, t);
  }
  // The holder: the four bytes most often in front of a (feature id, time) pair.
  const holderCount = new Map<string, number>();
  const tagCount2 = new Map<string, number>();
  for (let q = 4; q + 8 <= b.length; q++) {
    if (!(b[q - 3] & 0x80)) continue;
    const v = u32(b, q);
    if (v > 5 && times.get(v) === u32(b, q + 4) && names.has(v)) {
      const key = s.slice(q - 4, q);
      holderCount.set(key, (holderCount.get(key) ?? 0) + 1);
      const tag = s.slice(q - 4, q - 2);
      tagCount2.set(tag, (tagCount2.get(tag) ?? 0) + 1);
    }
  }
  let H = [...holderCount].sort((p, q) => q[1] - p[1])[0]?.[0];
  // Files from newer SolidWorks write a new holder object in front of each name, so the last two bytes (its index in the
  // archive) differ from name to name: the class tag alone is then the mark.
  const best2 = [...tagCount2].sort((p, q) => q[1] - p[1])[0];
  if (H && best2 && (holderCount.get(H) ?? 0) < 0.5 * best2[1]) H = best2[0];
  type Rep = { start: number; end: number; cls: number; feature: number; values: number[] };
  const reps: Rep[] = [];
  if (H) {
    for (let q = s.indexOf(H); q >= 0; q = s.indexOf(H, q + 1)) {
      if (q < 4 || q + 12 > b.length) continue;
      const tag = u16(b, q - 4);
      const v = u32(b, q + 4), t = u32(b, q + 8);
      if (tag & 0x8000 && tag !== 0xffff && times.get(v) === t) reps.push({ start: q - 4, end: q + 12, cls: tag & 0x7fff, feature: v, values: [] });
    }
  }
  // A wrapper (the name of a face that a shell, mirror or pattern copied) is written as its header, the whole name it
  // wraps, then its own values. Which feature wraps which comes from the names of the stored solid.
  const pairs = new Set<string>();
  const wrapValues = new Map<number, Map<number, number>>();
  for (const f of solid?.faces ?? [])
    for (const L of f.raw) {
      const parts = splitName(L, times);
      for (let k = 0; k + 1 < parts.length; k++) {
        pairs.add(`${parts[k].feature}>${parts[k + 1].feature}`);
        const m = wrapValues.get(parts[k].feature) ?? new Map<number, number>();
        m.set(parts[k].values.length, (m.get(parts[k].values.length) ?? 0) + 1);
        wrapValues.set(parts[k].feature, m);
      }
    }
  const wraps = (k: number) => k + 1 < reps.length && reps[k + 1].start === reps[k].end && pairs.has(`${reps[k].feature}>${reps[k + 1].feature}`);
  const inner = (k: number) => k > 0 && wraps(k - 1);
  // The number of values of each class: the most common gap to the next name, in u32 steps, among plain names.
  const gaps = new Map<number, Map<number, number>>();
  for (let k = 0; k + 1 < reps.length; k++) {
    if (wraps(k) || inner(k)) continue;
    const g = reps[k + 1].start - reps[k].end;
    if (g >= 0 && g <= 16 && g % 4 === 0) {
      const m = gaps.get(reps[k].cls) ?? new Map();
      m.set(g / 4, (m.get(g / 4) ?? 0) + 1);
      gaps.set(reps[k].cls, m);
    }
  }
  const most = (m: Map<number, number> | undefined) => (m ? [...m].sort((p, q) => q[1] - p[1])[0]?.[0] : undefined);
  const nValues = new Map<number, number>();
  for (const [c, m] of gaps) nValues.set(c, most(m)!);
  const ints = (at: number, n: number) => Array.from({ length: n }, (_, j) => i32(b, at + 4 * j));
  // Parse the name that starts at rep k: its name, where it ends, and the rep after it.
  const parse = (k: number, depth = 0): { name: SwFaceName; end: number; next: number } => {
    const r = reps[k];
    if (depth < 8 && wraps(k)) {
      const sub = parse(k + 1, depth + 1);
      const n = most(wrapValues.get(r.feature)) ?? nValues.get(r.cls) ?? 0;
      return { name: { feature: r.feature, values: ints(sub.end, n), inner: sub.name }, end: sub.end + 4 * n, next: sub.next };
    }
    const n = nValues.get(r.cls) ?? 1;
    return { name: { feature: r.feature, values: ints(r.end, n) }, end: r.end + 4 * n, next: k + 1 };
  };
  // A group: names that follow one another without a gap.
  type Named = { name: SwFaceName; at: number; end: number };
  const groups: Named[][] = [];
  for (let k = 0; k < reps.length; ) {
    const got = parse(k);
    const named = { name: got.name, at: reps[k].start, end: got.end };
    const last = groups[groups.length - 1];
    if (last && last[last.length - 1].end === named.at) last.push(named);
    else groups.push([named]);
    k = got.next;
  }
  const groupAt = new Map<number, Named[]>();
  for (const g of groups) groupAt.set(g[0].at, g);

  // ---- planes ----
  const planes = new Map<number, SwPlane>();
  const defaults: [string, SwFrame | null][] = [
    ["Front Plane", null],
    ["Top Plane", { x: [1, 0, 0], y: [0, 0, -1], n: [0, 1, 0], o: [0, 0, 0] }],
    ["Right Plane", { x: [0, 0, -1], y: [0, 1, 0], n: [1, 0, 0], o: [0, 0, 0] }],
  ];
  const planeCls = records.find((r) => r.name === "Front Plane")?.cls ?? "moRefPlane_c";
  // SolidWorks makes the three default planes first, in the order Front, Top, Right, with ids one after another. A
  // template may rename them (Front, Top, Right): the first three planes of the tree are then the defaults.
  const firsts = featIdx.map((k) => records[k]).filter((r) => r.cls === planeCls).slice(0, 3);
  const renamed = !records.some((r) => r.name === "Front Plane") && firsts.length === 3 && firsts.every((r, i) => r.id === firsts[0].id + i);
  featIdx.forEach((k, fk) => {
    const r = records[k];
    const at = renamed ? firsts.indexOf(r) : -1;
    const d = at >= 0 ? defaults[at] : defaults.find((x) => x[0] === r.name);
    if (d) planes.set(r.id, { name: r.name, id: r.id, frame: d[1], ...(d[0] === "Front Plane" ? { front: true } : {}) });
    else if (r.cls === planeCls || /^Plane\d+$/.test(r.name)) {
      const [i, j] = span(fk);
      let frame: SwFrame | null = null;
      for (let q = i; q + 96 <= j && !frame; q++) frame = frameAt(b, q);
      let offset: number | undefined;
      for (let q = r.at; q + 40 <= r.end && offset === undefined; q++) {
        const d = f64(b, q);
        if (f64(b, q + 8) === 0 && f64(b, q + 16) === 0 && f64(b, q + 24) === 1 && f64(b, q + 32) === 0 && Number.isFinite(d) && Math.abs(d) < 100) offset = d * 1000;
      }
      planes.set(r.id, { name: r.name, id: r.id, frame, ...(offset !== undefined ? { offset } : {}) });
    }
  });

  // ---- sketches and features ----
  const sketches = new Map<string, SwSketch>();
  const features: SwFeature[] = [];
  let pending: string[] = [];
  featIdx.forEach((k, fk) => {
    const rec = records[k];
    const [i, j] = span(fk);
    if (rec.cls === "moProfileFeature_c" || /^(3D)?Sketch/.test(rec.name)) {
      const sk = readSketch(b, s, rec, i, j, names, groupAt, times);
      // A sketch whose dimensions an equation or a global variable names is written out in the base stream, where the
      // equation first reaches it, and the record of the feature holds no entities.
      if (config && !sk.points.length && !sk.segments.length) {
        if (!configRead) {
          configRead = true;
          const empty = new Set<string>();
          for (const q of featIdx) if (records[q].cls === "moProfileFeature_c" || /^(3D)?Sketch/.test(records[q].name)) empty.add(records[q].name);
          for (const [n, g] of configSketches(config, empty)) configured.set(n, g);
        }
        const g = configured.get(rec.name);
        if (g) readEntities(g.b, g.s, g.lo, g.hi, sk);
      }
      sketches.set(rec.name, sk);
      pending.push(rec.name);
      return;
    }
    const params: Record<string, number> = {};
    for (let p = k + 1; p < raw.length && raw[p].value !== null; p++) params[raw[p].name] = raw[p].value!;
    // A chamfer of a distance and an angle whose distance has no parameter record of its own (D1 is missing and D2 is the
    // angle): the record body holds the distance as a length, written over and over. The length that occurs most often,
    // leaving out the two constants every record holds (a tolerance of 2.01168e-5 m and a sketch epsilon of 1e-4 m), is it.
    if (rec.cls === "Chamfer_c" && params.D1 === undefined && params.D2 !== undefined && params.D3 === undefined) {
      const seen = new Map<number, number>();
      for (let q = rec.at; q + 8 <= rec.end; q++) {
        const d = f64(b, q);
        if (!(d > 1e-6 && d < 0.1) || Math.abs(d - 2.01168e-5) < 1e-12 || Math.abs(d - 1e-4) < 1e-12) continue;
        const key = Math.round(d * 1e12) / 1e12;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      const best = [...seen].sort((u, v) => v[1] - u[1] || u[0] - v[0])[0];
      if (best && best[1] >= 2) params.D1 = best[0];
    }
    const refs: number[] = [];
    NREF.lastIndex = i;
    for (let m; (m = NREF.exec(s)) && m.index < j; ) {
      const v = u32(b, m.index + m[0].length - 8), t = u32(b, m.index + m[0].length - 4);
      if (names.has(v) && v !== rec.id && PLAUSIBLE(t) && !refs.includes(v)) refs.push(v);
    }
    const feat: SwFeature = { record: rec, span: [i, j], params, sketches: pending, refs, ...(suppressedAt(b, rec.at) ? { suppressed: true } : {}) };
    pending = [];
    if (/Fillet|Chamfer/.test(rec.cls + rec.name)) readEdges(feat, groups, i, j);
    else feat.faceGroups = groups.filter((g) => g[0].at >= i && g[0].at < j).map((g) => ({ names: g.map((x) => x.name), at: g[0].at }));
    // The class is written out in full where the file first uses it; a later use names it by class index, which is
    // not read here.
    const dirAt = s.indexOf("moDirectionSpec_c", i);
    if (dirAt >= 0 && dirAt < j) {
      const ref = s.slice(dirAt + 17, dirAt + 17 + 40);
      const kind = ref.includes("moLineRef_w") ? "line" : ref.includes("moPlaneRef_w") ? "plane" : null;
      if (kind) {
        const g = feat.faceGroups?.find((x) => x.at > dirAt && x.at < dirAt + 400);
        feat.direction = { kind, ...(g ? { names: g.names } : {}) };
      }
    }
    if (/moHelix_c/.test(rec.cls) || /^Helix/.test(rec.name)) {
      const h = readHelix(b, i, j);
      if (h) feat.helix = h;
    }
    features.push(feat);
  });
  if (config && keywords) readRenamedLengths(features, config, keywords);
  readEndSpecs(b, s, features);
  for (const f of features) {
    const bodies = readBodies(b, f.record, f.span[1]);
    if (bodies) f.bodies = bodies;
  }
  return { records, features, sketches, planes, names };
}

/** A list of body versions: a u32 count of groups, each a u16 count and that many u16 versions. */
function versionList(b: Uint8Array, p: number, end: number): { ids: number[]; end: number } | null {
  if (p + 4 > end) return null;
  const n = u32(b, p);
  if (n > 16) return null;
  p += 4;
  const ids: number[] = [];
  for (let g = 0; g < n; g++) {
    if (p + 2 > end) return null;
    const k = u16(b, p);
    if (k < 1 || k > 32 || p + 2 + 2 * k > end) return null;
    p += 2;
    for (let t = 0; t < k; t++, p += 2) ids.push(u16(b, p));
  }
  return { ids, end: p };
}

/**
 * The body versions of a feature. The lists sit a fixed distance after the end of the feature's name: 153 bytes for
 * a pattern, mirror, combine or body move, 155 for an extrude, cut, revolve or sweep, and up to about 230 for a split
 * line (the distance does not depend on the length of the name, as the distance from the start of the span does).
 * There come the versions the feature makes, the versions it works on, two zero bytes, and a u32 count with that many
 * u32 tags. The count can be larger than the number of versions made (an extrude that works on two bodies lists two
 * tags for one version); only for a count equal to the number of versions made does tag k go with version k. A
 * Body-Delete/Keep lists no version made and no tags, only the versions it works on. A mirror of bodies then lists,
 * some way on, a u32 count of pairs (u32 tag of a copy, u32 tag of the version copied). A short record (one whose
 * contents are stored elsewhere), a suppressed feature and a feature that made nothing hold no lists (both lists are
 * empty); so do holes, fillets, chamfers, drafts, shells, ribs and moves of faces.
 */
function readBodies(b: Uint8Array, rec: SwRecord, j: number): SwBodies | null {
  const nameEnd = rec.at + 6 + 2 * rec.name.length;
  // A split lists its versions a little farther on than the other features do.
  const from = nameEnd + 140, to = Math.min(j - 14, nameEnd + (rec.cls === "moSplit_c" ? 420 : 260));
  // A list of versions made that is empty is four zero bytes, which also read as an empty list just before the real
  // one. So a list that makes versions is looked for first, and a feature that makes none (Body-Delete/Keep) second.
  return bodiesIn(b, from, to, j, true) ?? bodiesIn(b, from, to, j, false);
}

function bodiesIn(b: Uint8Array, from: number, to: number, j: number, makes: boolean): SwBodies | null {
  for (let q = from; q < to; q++) {
    if (u32(b, q) > 16) continue;
    const made = versionList(b, q, j);
    if (!made || !!made.ids.length !== makes) continue;
    const used = versionList(b, made.end, j);
    if (!used || (!made.ids.length && !used.ids.length)) continue;
    const p = used.end;
    if (p + 6 > j || u16(b, p) !== 0) continue;
    const count = u32(b, p + 2);
    if (count > 32 || p + 6 + 4 * count > j || (count === 0 && made.ids.length)) continue;
    const tags: number[] = [];
    for (let t = 0; t < count; t++) tags.push(u32(b, p + 6 + 4 * t));
    if (tags.some((t) => t < 1 || t > 0xffff)) continue;
    const out: SwBodies = { out: made.ids, in: used.ids, tags };
    // The pairs of a mirror of bodies: every copy made, each with the tag of the version it copies.
    const end = p + 6 + 4 * count;
    for (let r = end; count && r + 4 + 8 * count <= Math.min(j, end + 200); r++) {
      if (u32(b, r) !== count) continue;
      const pairs: [number, number][] = [];
      for (let t = 0; t < count; t++) pairs.push([u32(b, r + 4 + 8 * t), u32(b, r + 8 + 8 * t)]);
      if (pairs.every(([copy, of]) => tags.includes(copy) && of >= 1 && of <= 0xffff && !tags.includes(of)) && new Set(pairs.map((x) => x[0])).size === count) {
        out.pairs = pairs;
        break;
      }
    }
    return out;
  }
  return null;
}

/**
 * Dimensions that the feature record does not hold: one the user renamed (<Extrusion Name="Boss-Extrude1"><Dimension
 * Name="Lg">) or one that an equation drives (D1 = "Pitch" * .75). Such a dimension is an object of the base stream (name,
 * the double 2.0, FF FF FF FF, four zeros, an empty string, two zeros, the value in meters), and the KeyWords XML names
 * the feature that owns it and gives its value in the units of the document. Every object of that name whose value is
 * the value of the XML, in meters or in inches, stands for it. Only lengths are read (angles carry a degree sign).
 */
function readRenamedLengths(features: SwFeature[], config: Uint8Array, keywords: Uint8Array): void {
  const xml = byteString(keywords);
  const cs = byteString(config);
  const valuesOf = (name: string): number[] => {
    let want = "\xff\xfe\xff" + String.fromCharCode(name.length);
    for (const c of name) want += c + "\0";
    const out: number[] = [];
    for (let at = cs.indexOf(want); at >= 0; at = cs.indexOf(want, at + 1)) {
      const e = at + want.length;
      if (f64(config, e) !== 2 || u32(config, e + 8) !== 0xffffffff) continue;
      const v = f64(config, e + 22);
      if (Number.isFinite(v) && v > 0) out.push(v);
    }
    return out;
  };
  for (const m of xml.matchAll(/<(?:Extrusion|Feature)[^>]*? Name="([^"]+)"[^>]*>((?:<Dimension [^>]*>[^<]*<\/Dimension>)+)/g)) {
    const f = features.find((g) => g.record.name === m[1]);
    if (!f) continue;
    for (const d of m[2].matchAll(/<Dimension Name="([^"]+)">([^<]*)</g)) {
      const name = d[1], x = Number(d[2]);
      if (name in f.params || /[^\d.eE+-]/.test(d[2]) || !(x > 0)) continue;
      const found = valuesOf(name).find((v) => [x, x * 0.0254].some((w) => Math.abs(v - w) <= 1e-6 * w));
      if (found === undefined) continue;
      // A renamed depth stands for D1 when the feature holds no other length.
      const lengths = [...m[2].matchAll(/<Dimension Name="[^"]+">([^<]*)</g)].filter((q) => !/[^\d.eE+-]/.test(q[1]));
      if (!/^D\d+$/.test(name)) {
        if (lengths.length === 1 && !("D1" in f.params) && /Extru|ICE|Cut_c/.test(f.record.cls + f.record.name)) f.params.D1 = found;
      } else f.params[name] = found;
    }
  }
}

/** The points and segments of the entity records between two offsets. */
function readEntities(b: Uint8Array, s: string, i: number, j: number, sk: SwSketch): void {
  const heads: number[] = [];
  ENTITY.lastIndex = i;
  for (let m; (m = ENTITY.exec(s)) && m.index < j; ) heads.push(m.index);
  const byId = new Map<number, number>();
  heads.forEach((p, n) => {
    const end = n + 1 < heads.length ? heads[n + 1] - 8 : Math.min(p + 300, j);
    const body = p + 17;
    const len = end - body;
    // A line or arc has the double -1 at offset 55. A point has 1E 00 at offset 47, which a line from point 30 also
    // has, so the test for a line comes first.
    const segment = len >= 67 && f64(b, body + 55) === -1;
    if (!segment) {
      sk.points.push(len >= 65 && b[body + 47] === 0x1e && b[body + 48] === 0 ? [f64(b, body + 49) * 1000, f64(b, body + 57) * 1000] : null);
      return;
    }
    const id = i32(b, p - 8);
    const a = u16(b, body + 47), c = u16(b, body + 49);
    const construction = u32(b, body + 51) === 0;
    // Bit 0 of byte 20 marks an entity that seldom bounds a region (151 of 154 drawn ones in the parts studied swept no
    // face). The point indices of such an entity can be out of date.
    const stale = (b[body + 20] & 1) === 1;
    const dirn = len >= 73 ? i32(b, body + 63) : 0;
    const seg: SwSegment =
      (dirn === 1 || dirn === -1) && i32(b, body + 69) === -2
        ? { kind: "arc", id, a, b: c, c: u16(b, body + 67), ccw: dirn === 1, construction, ...(stale ? { stale } : {}) }
        : { kind: "line", id, a, b: c, construction, ...(stale ? { stale } : {}) };
    // A later record of the same entity replaces an earlier one.
    if (byId.has(id) && id > 0) sk.segments[byId.get(id)!] = seg;
    else {
      byId.set(id, sk.segments.length);
      sk.segments.push(seg);
    }
  });
}

/**
 * The names that equations mention after an @, as in "D1@Sketch3" or "D4@SK-Profile", with where each mention starts.
 * `s` holds the bytes of a stream, one character per byte; the names are UTF-16 text from the @ to the closing quote or
 * the next @.
 */
export function mentionedNames(s: string): { at: number; name: string }[] {
  const out: { at: number; name: string }[] = [];
  const re = /@\0((?:[^\0"@][\0-\xff]){1,128})(?="\0|@\0)/g;
  for (let m; (m = re.exec(s)); ) {
    const t = m[1];
    out.push({ at: m.index, name: Array.from({ length: t.length / 2 }, (_, k) => String.fromCharCode(t.charCodeAt(2 * k) | (t.charCodeAt(2 * k + 1) << 8))).join("") });
  }
  return out;
}

/**
 * The sketches that the base stream (Contents/Config-N) holds in full, by feature name. Each sgSketch object starts
 * with its class tag and a u32 count, then its entity records follow, with only dimension objects between them.
 * SolidWorks writes an equation as its text, then the dimension on its left side, then the equation again as tokens, in
 * which each name on the right side follows the dimension it names. A dimension appears in full once, with its sketch,
 * at its first place. So the name that next follows a sketch object, as in "D1@Sketch3" or "D4@SK-Profile", is a name
 * of that sketch. The object goes to the first name after it that no object has taken yet and whose feature record is
 * empty. The name before the object can be another sketch's: after the text "D1@Sketch1" = "dia@Sketch2" comes the
 * object of Sketch1, whose D1 the equation drives.
 */
export function configSketches(base: Uint8Array, empty: Set<string>): Map<string, { b: Uint8Array; s: string; lo: number; hi: number }> {
  const out = new Map<string, { b: Uint8Array; s: string; lo: number; hi: number }>();
  const s = byteString(base);
  const heads: number[] = [];
  ENTITY.lastIndex = 0;
  for (let m; (m = ENTITY.exec(s)); ) heads.push(m.index);
  // Runs of entity records with no long gap between them.
  const runs: [number, number][] = [];
  for (const h of heads) {
    const last = runs[runs.length - 1];
    if (last && h - last[1] < 1500) last[1] = h;
    else runs.push([h, h]);
  }
  // A sketch may have any name (SK-Profile as well as Sketch3); the names of no empty sketch are passed over below.
  const mentions = mentionedNames(s);
  const taken = new Set<string>();
  let lastPick: string | null = null;
  let lastHi = 0;
  for (const [lo, hi] of runs) {
    // A run with no name of a sketch between it and the run before, a little after that run (the dimensions of the
    // sketch lie between): the rest of that sketch (its points in the first run, its lines and arcs in the next).
    if (lastPick && lo - lastHi < 4000 && !mentions.some((m) => m.at >= lastHi && m.at < lo && empty.has(m.name))) {
      out.get(lastPick)!.hi = hi + 300;
      lastHi = hi;
      continue;
    }
    const pick = mentions.find((m) => m.at > hi && empty.has(m.name) && !taken.has(m.name))?.name ?? null;
    if (pick) {
      taken.add(pick);
      out.set(pick, { b: base, s, lo, hi: hi + 300 });
    }
    lastPick = pick;
    lastHi = hi;
  }
  return out;
}

function readSketch(b: Uint8Array, s: string, rec: SwRecord, i: number, j: number, names: Map<number, string>, groupAt: Map<number, { name: SwFaceName; at: number; end: number }[]>, times: Map<number, number>): SwSketch {
  const sk: SwSketch = { name: rec.name, id: rec.id, points: [], segments: [], on: null };
  readEntities(b, s, i, j, sk);
  // Placement: the last node reference to a plane, or to -1 for a face.
  let hold: { end: number; id: number } | null = null;
  NREF.lastIndex = i;
  for (let m; (m = NREF.exec(s)) && m.index < j; ) {
    const e = m.index + m[0].length;
    const v = u32(b, e - 8), t = u32(b, e - 4);
    if (v === 0xffffffff || (names.has(v) && PLAUSIBLE(t))) hold = { end: e, id: v };
  }
  if (hold && hold.id !== 0xffffffff) {
    sk.on = { kind: "plane", plane: hold.id, frame: b[hold.end + 6] === 1 ? frameAt(b, hold.end + 7) : null };
  } else if (hold) {
    FREF.lastIndex = hold.end;
    for (let m; (m = FREF.exec(s)) && m.index < j; ) {
      const e = m.index + m[0].length;
      const g = groupAt.get(e);
      if (!g) {
        // A file whose name objects have holders of several kinds: the name still starts with its class tag, the holder
        // and the feature with its time, then the value.
        const feature = u32(b, e + 8);
        if (!sk.faceRef && b[e + 1] & 0x80 && names.has(feature) && times.get(feature) === u32(b, e + 12) && e + 20 <= j) sk.faceRef = { feature, values: [i32(b, e + 16)] };
        continue;
      }
      let frame: SwFrame | null = null;
      for (let q = g[g.length - 1].end; q + 96 <= j && !frame; q++) frame = frameAt(b, q);
      sk.on = { kind: "face", face: g[0].name, frame };
      break;
    }
    // A face that the record does not name (no group of face names follows the reference): the frame after the
    // reference may place the sketch, if the sketch has lines and arcs to place.
    if (!sk.on && sk.segments.some((g) => !g.construction)) {
      let frame: SwFrame | null = null;
      for (let q = hold.end; q + 96 <= j && !frame; q++) frame = frameAt(b, q);
      if (frame) sk.near = frame;
    }
  }
  return sk;
}

function readEdges(feat: SwFeature, groups: { name: SwFaceName; at: number; end: number }[][], i: number, j: number): void {
  const id = feat.record.id;
  const mine = groups.filter((g) => g[0].at >= i && g[0].at < j);
  // The group of the faces the blend made: the longest group of names that are all its own. (A short group of its own
  // names can also appear earlier, where a face the blend made is cited as the neighbor of another face.)
  let own = -1;
  mine.forEach((g, k) => {
    if (g.every((x) => x.name.feature === id) && (own < 0 || g.length > mine[own].length)) own = k;
  });
  const nameKey = (n: SwFaceName): string => `${n.feature}:${n.values.join(",")}` + (n.inner ? `(${nameKey(n.inner)})` : "");
  const seen = new Set<string>();
  if (own < 0) {
    // A blend whose record does not list the faces it made (seen in a chamfer of a single edge): the edge is the
    // four-name groups of the record, which the stored solid's blend face then confirms.
    const gs = mine.filter((q) => q.length === 4 && q.every((x) => x.name.feature !== id));
    if (gs.length) feat.edges = [];
    for (const g of gs) {
      const k = g.map((x) => nameKey(x.name)).join("|");
      if (seen.has(k)) continue;
      seen.add(k);
      feat.edges!.push({ faces: [g[0].name, g[1].name, g[2].name, g[3].name] });
    }
    return;
  }
  feat.ownFaces = mine[own].map((x) => x.name);
  feat.edges = [];
  for (const g of mine.slice(own + 1)) {
    if (g.length !== 4 || g.some((x) => x.name.feature === id)) break;
    const k = g.map((x) => nameKey(x.name)).join("|");
    if (seen.has(k)) break;
    seen.add(k);
    feat.edges.push({ faces: [g[0].name, g[1].name, g[2].name, g[3].name] });
  }
}

/**
 * The end condition of each extrude and cut, from its moEndSpec_c object. The data of the object start with 00 00,
 * then u32 values: at offset 6 the flag of a cut outside the profile, at offset 10 the reverse flag, at offset 16 the
 * end condition. The class is written out in the
 * first extrude of the part; later extrudes name it by class index, which is found here as the tag in front of data
 * of that shape that most extrudes share.
 */
export function readEndSpecs(b: Uint8Array, s: string, features: SwFeature[]): void {
  const def = s.indexOf("\xff\xff\x01\x00\x0b\x00moEndSpec_c");
  if (def < 0) return;
  const loose = (q: number) =>
    q + 26 <= b.length && b[q] === 0 && b[q + 1] === 0 && u32(b, q + 2) <= 1 && u32(b, q + 6) <= 1 && u32(b, q + 10) <= 1 && u16(b, q + 14) === 0 && u32(b, q + 16) <= 10;
  // The data end with the tag of the object that follows them, the same in every extrude of the file. Other data of
  // the loose shape (a run of zeros and small numbers) match it by chance, and some tags are outvoted by them.
  // Where a new class follows the first data (FF FF), that class takes the index two past moEndSpec_c (the class, then
  // its first object). Later data then end with a reference to the new class, which is the tag before the data plus two.
  const after = loose(def + 6 + 11) ? u16(b, def + 6 + 11 + 24) : -1;
  const strict = (q: number) => {
    const tag = u16(b, q - 2);
    if (after < 0 || !loose(q) || !(tag & 0x8000)) return false;
    return after === 0xffff ? tag !== 0xffff && u16(b, q + 24) === tag + 2 : u16(b, q + 24) === after;
  };
  const shaped = loose;
  const ext = features.filter((f) => /Extru|ICE|Cut_c/.test(f.record.cls + f.record.name));
  const spans = ext.map((f) => f.span);
  const votes = new Map<number, number>();
  for (const [i, j] of spans) {
    const seen = new Set<number>();
    for (let q = i; q + 22 <= j; q++) {
      const t = u16(b, q);
      if (t & 0x8000 && t !== 0xffff && !seen.has(t) && shaped(q + 2)) {
        seen.add(t);
        votes.set(t, (votes.get(t) ?? 0) + 1);
      }
    }
  }
  const tag = [...votes].sort((p, q) => q[1] - p[1])[0]?.[0];
  const data0 = def + 6 + 11;
  ext.forEach((f, k) => {
    const [i, j] = spans[k];
    let at = -1;
    if (data0 > i && data0 < j && shaped(data0)) at = data0;
    else for (let q = i + 2; q + 26 <= j && at < 0; q++) if (strict(q)) at = q;
    if (at < 0 && tag !== undefined) for (let q = i; q + 22 <= j && at < 0; q++) if (u16(b, q) === tag && shaped(q + 2)) at = q + 2;
    if (at >= 0) f.end = { type: u32(b, at + 16), reverse: u32(b, at + 10) === 1, ...(u32(b, at + 6) === 1 ? { outside: true } : {}) };
    // The word before the reverse flag is 0 for an extrude that runs both ways (1 for one way); the word after the end
    // condition is then the end condition of the second direction.
    if (at >= 0 && u32(b, at + 2) === 0 && u32(b, at + 20) >= 1 && u32(b, at + 20) <= 7) f.end2 = u32(b, at + 20);
  });
}
