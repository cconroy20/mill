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
// its center. The side faces of an extrude name the entity id that swept them.
//
// The placement of a sketch sits in a holder near the end of the record: a node reference to a plane, with the frame
// when the flag byte 6 bytes later is 1; or the id -1 and a face reference, with the frame after the face names. The
// frame is twelve doubles: B (rows; columns x axis, y axis and normal) and t, with sketch coordinates = B^T p + t. No
// frame is stored when the sketch axes are the model axes.
import { splitName } from "./faces.ts";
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
  | { kind: "line"; id: number; a: number; b: number; construction: boolean }
  | { kind: "arc"; id: number; a: number; b: number; c: number; ccw: boolean; construction: boolean };

export interface SwSketch {
  name: string;
  id: number;
  /** Points in millimeters, in the order of the point records; null for a point record with no coordinates. */
  points: (V2 | null)[];
  segments: SwSegment[];
  /** The plane: a plane by node id, or a face by name. The frame is null when the sketch has the model axes. */
  on: { kind: "plane"; plane: number; frame: SwFrame | null } | { kind: "face"; face: SwFaceName; frame: SwFrame | null } | null;
}

export interface SwEdge {
  /** The two faces that meet along the edge, then the faces at its two ends. */
  faces: [SwFaceName, SwFaceName, SwFaceName, SwFaceName];
}

export interface SwFeature {
  record: SwRecord;
  /** Parameters by name, as stored: lengths in meters, angles in radians (the record does not say which). */
  params: Record<string, number>;
  /** The sketches between the previous feature and this one; an extrude or cut uses these. */
  sketches: string[];
  /** Node ids that the feature names by node reference. */
  refs: number[];
  /** For a fillet or chamfer: the names of the faces it makes, and the edges in the same order. */
  ownFaces?: SwFaceName[];
  edges?: SwEdge[];
}

export interface SwPlane {
  name: string;
  id: number;
  frame: SwFrame | null;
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
const ENTITY = /\xff\xff\x1f\x00[\s\S]\xff{8}\x00\x00\x80\xbf/g;
const SKIP = /^(D\d+|CW .*|DetailItem\d+|.*@.*|.*EndTag.*)$/;
const PLAUSIBLE = (t: number) => t > 1.2e9 && t < 1.9e9;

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

export function readTree(stream: Uint8Array, solid: SolidFaces | null): SwTree {
  const b = stream;
  const s = byteString(b);

  // ---- node records ----
  const tagCount = new Map<number, number>();
  for (let i = s.indexOf("\x80\xff\xfe\xff"); i > 0; i = s.indexOf("\x80\xff\xfe\xff", i + 1)) tagCount.set(b[i - 1], (tagCount.get(b[i - 1]) ?? 0) + 1);
  const NODE = [...tagCount].sort((p, q) => q[1] - p[1])[0]?.[0];
  type Raw = { at: number; name: string; id: number; cls: string | null; ref: number; value: number | null };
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
      raw.push({ at: i, name, id: u32(b, e + 8), cls, ref: u16(b, i - 2) & 0x7fff, value });
    }
  }
  const prefix = (x: string) => x.replace(/[\d\s]+$/, "");
  const known = new Map<string, string>();
  for (const r of raw) if (r.cls && !known.has(prefix(r.name))) known.set(prefix(r.name), r.cls);
  const records: SwRecord[] = raw.map((r, k) => ({ at: r.at, end: k + 1 < raw.length ? raw[k + 1].at : b.length, name: r.name, id: r.id, cls: r.cls ?? known.get(prefix(r.name)) ?? `#${r.ref.toString(16)}` }));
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
  for (let q = 4; q + 8 <= b.length; q++) {
    if (!(b[q - 3] & 0x80)) continue;
    const v = u32(b, q);
    if (v > 5 && times.get(v) === u32(b, q + 4) && names.has(v)) {
      const key = s.slice(q - 4, q);
      holderCount.set(key, (holderCount.get(key) ?? 0) + 1);
    }
  }
  const H = [...holderCount].sort((p, q) => q[1] - p[1])[0]?.[0];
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
  // The number of values of each class: the most common gap to the next name, in u32 steps.
  const gaps = new Map<number, Map<number, number>>();
  for (let k = 0; k + 1 < reps.length; k++) {
    const g = reps[k + 1].start - reps[k].end;
    if (g >= 0 && g <= 16 && g % 4 === 0) {
      const m = gaps.get(reps[k].cls) ?? new Map();
      m.set(g / 4, (m.get(g / 4) ?? 0) + 1);
      gaps.set(reps[k].cls, m);
    }
  }
  const nValues = new Map<number, number>();
  for (const [c, m] of gaps) nValues.set(c, [...m].sort((p, q) => q[1] - p[1])[0][0]);
  for (const r of reps) {
    const k = nValues.get(r.cls) ?? 1;
    for (let j = 0; j < k; j++) r.values.push(i32(b, r.end + 4 * j));
    r.end += 4 * k;
  }
  // Runs of names that follow one another without a gap.
  const runs: Rep[][] = [];
  for (const r of reps) {
    const last = runs[runs.length - 1];
    if (last && last[last.length - 1].end === r.start) last.push(r);
    else runs.push([r]);
  }
  // A class wraps if the solid holds a name that starts with a name of the class followed by the next name of the run.
  const key = (feature: number, values: number[]) => `${feature}:${values.join(",")}`;
  const compound = new Set<string>();
  for (const f of solid?.faces ?? [])
    for (const L of f.raw) {
      const parts = splitName(L, times);
      for (let k = 0; k + 1 < parts.length; k++) compound.add(key(parts[k].feature, parts[k].values) + "|" + key(parts[k + 1].feature, parts[k + 1].values));
    }
  const wrapping = new Set<number>();
  for (const run of runs) for (let k = 0; k + 1 < run.length; k++) if (compound.has(key(run[k].feature, run[k].values) + "|" + key(run[k + 1].feature, run[k + 1].values))) wrapping.add(run[k].cls);
  // A group: the names of a run, each name taking the names after it while its class wraps.
  type Named = { name: SwFaceName; at: number; end: number };
  const groups: Named[][] = runs.map((run) => {
    const out: Named[] = [];
    for (let k = 0; k < run.length; ) {
      const chain = [run[k++]];
      while (wrapping.has(chain[chain.length - 1].cls) && k < run.length) chain.push(run[k++]);
      let name: SwFaceName | undefined;
      for (let j = chain.length - 1; j >= 0; j--) name = { feature: chain[j].feature, values: chain[j].values, ...(name ? { inner: name } : {}) };
      out.push({ name: name!, at: chain[0].start, end: chain[chain.length - 1].end });
    }
    return out;
  });
  const groupAt = new Map<number, Named[]>();
  for (const g of groups) groupAt.set(g[0].at, g);

  // ---- planes ----
  const planes = new Map<number, SwPlane>();
  const defaults: [string, SwFrame | null][] = [
    ["Front Plane", null],
    ["Top Plane", { x: [1, 0, 0], y: [0, 0, -1], n: [0, 1, 0], o: [0, 0, 0] }],
    ["Right Plane", { x: [0, 0, -1], y: [0, 1, 0], n: [1, 0, 0], o: [0, 0, 0] }],
  ];
  const planeCls = records.find((r) => r.name === "Front Plane")?.cls;
  featIdx.forEach((k, fk) => {
    const r = records[k];
    const d = defaults.find((x) => x[0] === r.name);
    if (d) planes.set(r.id, { name: r.name, id: r.id, frame: d[1] });
    else if (r.cls === planeCls || /^Plane\d+$/.test(r.name)) {
      const [i, j] = span(fk);
      let frame: SwFrame | null = null;
      for (let q = i; q + 96 <= j && !frame; q++) frame = frameAt(b, q);
      planes.set(r.id, { name: r.name, id: r.id, frame });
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
      sketches.set(rec.name, readSketch(b, s, rec, i, j, names, groupAt));
      pending.push(rec.name);
      return;
    }
    const params: Record<string, number> = {};
    for (let p = k + 1; p < raw.length && raw[p].value !== null; p++) params[raw[p].name] = raw[p].value!;
    const refs: number[] = [];
    NREF.lastIndex = i;
    for (let m; (m = NREF.exec(s)) && m.index < j; ) {
      const v = u32(b, m.index + m[0].length - 8), t = u32(b, m.index + m[0].length - 4);
      if (names.has(v) && v !== rec.id && PLAUSIBLE(t) && !refs.includes(v)) refs.push(v);
    }
    const feat: SwFeature = { record: rec, params, sketches: pending, refs };
    pending = [];
    if (/Fillet|Chamfer/.test(rec.cls + rec.name)) readEdges(feat, groups, i, j);
    features.push(feat);
  });
  return { records, features, sketches, planes, names };
}

function readSketch(b: Uint8Array, s: string, rec: SwRecord, i: number, j: number, names: Map<number, string>, groupAt: Map<number, { name: SwFaceName; at: number; end: number }[]>): SwSketch {
  const sk: SwSketch = { name: rec.name, id: rec.id, points: [], segments: [], on: null };
  // Entities.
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
    const dirn = len >= 73 ? i32(b, body + 63) : 0;
    const seg: SwSegment =
      (dirn === 1 || dirn === -1) && i32(b, body + 69) === -2
        ? { kind: "arc", id, a, b: c, c: u16(b, body + 67), ccw: dirn === 1, construction }
        : { kind: "line", id, a, b: c, construction };
    // A later record of the same entity replaces an earlier one.
    if (byId.has(id) && id > 0) sk.segments[byId.get(id)!] = seg;
    else {
      byId.set(id, sk.segments.length);
      sk.segments.push(seg);
    }
  });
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
      const g = groupAt.get(m.index + m[0].length);
      if (!g) continue;
      let frame: SwFrame | null = null;
      for (let q = g[g.length - 1].end; q + 96 <= j && !frame; q++) frame = frameAt(b, q);
      sk.on = { kind: "face", face: g[0].name, frame };
      break;
    }
  }
  return sk;
}

function readEdges(feat: SwFeature, groups: { name: SwFaceName; at: number; end: number }[][], i: number, j: number): void {
  const id = feat.record.id;
  const mine = groups.filter((g) => g[0].at >= i && g[0].at < j);
  const own = mine.findIndex((g) => g.every((x) => x.name.feature === id));
  if (own < 0) return;
  feat.ownFaces = mine[own].map((x) => x.name);
  feat.edges = [];
  const seen = new Set<string>();
  const nameKey = (n: SwFaceName): string => `${n.feature}:${n.values.join(",")}` + (n.inner ? `(${nameKey(n.inner)})` : "");
  for (const g of mine.slice(own + 1)) {
    if (g.length !== 4 || g.some((x) => x.name.feature === id)) break;
    const k = nameKey(g[0].name) + "|" + nameKey(g[1].name);
    if (seen.has(k)) break;
    seen.add(k);
    feat.edges.push({ faces: [g[0].name, g[1].name, g[2].name, g[3].name] });
  }
}
