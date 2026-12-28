// The storage of a SolidWorks part file (.SLDPRT): where the Parasolid transmits sit, and how to unpack them.
//
// Translated to TypeScript from sldprt2step (container/container.py, blobs.py, ole_cfb.py), Copyright the sldprt2step
// authors, Apache License 2.0; see NOTICE and LICENSE-APACHE in this folder. Changes: TypeScript, fflate for zlib.
//
// Two storage formats exist:
// * OLE2 compound files (SolidWorks 2014 and earlier): the live model is the Config-N-Partition stream.
// * Flat sections (SolidWorks 2015 and later): raw-deflate sections, each led by the marker 14 00 06 00 08 00.
// In both, each Parasolid transmit is wrapped in the same record:
//   u32 blob size | 16-byte marker 231dd571-da81-48a2-a858-98b21b89ef99 | u32 inflated size | u32 deflated size |
//   zlib data ( | u32 inflated size | u32 deflated size | zlib data )*
// A blob may follow, within about 200 bytes, a UTF-16 name record ff fe ff <len> <text>, the SolidWorks body name.
import { Inflate, Unzlib } from "fflate";
import { bodiesOf, faceCount, readXt, XtError } from "./xt.ts";
import type { XtFile } from "./xt.ts";

export type TransmitKind = "partition" | "part" | "deltas" | "other";

export interface Transmit {
  format: "ole2" | "sw3d";
  /** Stream name, or section offset. */
  location: string;
  kind: TransmitKind;
  /** The SolidWorks body name, when known. */
  name: string;
  data: Uint8Array;
}

export interface Extraction {
  format: "ole2" | "sw3d";
  transmits: Transmit[];
}

const MARKER = Uint8Array.of(0x23, 0x1d, 0xd5, 0x71, 0xda, 0x81, 0x48, 0xa2, 0xa8, 0x58, 0x98, 0xb2, 0x1b, 0x89, 0xef, 0x99);
const SW3D_MARKER = Uint8Array.of(0x14, 0x00, 0x06, 0x00, 0x08, 0x00);
const SW3D_HEADER = 26;
const OLE2_SIGNATURE = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);

/** The first index at or after `from` where `pat` occurs in `buf`, or -1. */
export function find(buf: Uint8Array, pat: Uint8Array, from = 0): number {
  const n = buf.length - pat.length;
  const first = pat[0];
  for (let i = Math.max(0, from); i <= n; i++) {
    if (buf[i] !== first) continue;
    let k = 1;
    while (k < pat.length && buf[i + k] === pat[k]) k++;
    if (k === pat.length) return i;
  }
  return -1;
}

const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u32 = (b: Uint8Array, at: number) => dv(b).getUint32(at, true);
const i32 = (b: Uint8Array, at: number) => dv(b).getInt32(at, true);
const u16 = (b: Uint8Array, at: number) => dv(b).getUint16(at, true);

function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** What a transmit holds, from its first 80 bytes. */
function kindOf(data: Uint8Array): TransmitKind {
  const head = latin1(data.subarray(0, 80));
  if (!head.startsWith("PS")) return "other";
  if (head.includes("(partition)")) return "partition";
  if (head.includes("(deltas)")) return "deltas";
  if (head.includes("TRANSMIT FILE created")) return "part";
  return "other";
}

/**
 * What the streams of one file may inflate to in all. Real part files inflate to approximately 4 times their size;
 * the budget stands far above that and keeps a small crafted file from filling the memory (one of 290 KB inflated to 1.1 GB).
 */
export interface Budget {
  left: number;
}
export const inflateBudget = (fileSize: number): Budget => ({ left: Math.min(2e9, 64e6 + 64 * fileSize) });

/** A stream that would inflate past its declared size or past the budget of the file. */
class TooLarge extends Error {}

/**
 * A deflate stream inflated in steps, so that no step can grow large: zlib-wrapped or raw, at most `cap` bytes and at
 * most what the budget has left. A corrupt stream throws, and so does one that grows too large. With `lenient`, a
 * stream cut short gives what precedes the cut.
 */
function inflateCapped(data: Uint8Array, opts: { zlib: boolean; cap: number; budget: Budget; lenient?: boolean }): Uint8Array {
  const parts: Uint8Array[] = [];
  const room = Math.min(opts.cap, opts.budget.left);
  let n = 0;
  const take = (chunk: Uint8Array) => {
    n += chunk.length;
    if (n > room) throw new TooLarge("The stream inflates past the size limit");
    parts.push(chunk);
  };
  const z = opts.zlib ? new Unzlib(take) : new Inflate(take);
  const STEP = 1 << 14; // 16 KB of input inflate to 17 MB at most
  try {
    for (let i = 0; i < data.length; i += STEP) z.push(data.subarray(i, Math.min(data.length, i + STEP)), false);
    try {
      z.push(new Uint8Array(0), true);
    } catch (err) {
      if (err instanceof TooLarge || !opts.lenient) throw err;
    }
  } finally {
    opts.budget.left -= n;
  }
  return concat(parts);
}

/** A zlib stream inflated; a stream cut short gives what precedes the cut, and a corrupt one throws. */
function unzlibLenient(data: Uint8Array, budget: Budget): Uint8Array {
  return inflateCapped(data, { zlib: true, cap: Infinity, budget, lenient: true });
}

/** The first chunk of a blob inflated, and any continuation chunks up to `limit`. */
function inflateChunks(data: Uint8Array, pos: number, limit: number, firstCsz: number, budget: Budget): Uint8Array {
  const out: Uint8Array[] = [];
  let csz = firstCsz;
  for (;;) {
    if (csz <= 0 || pos + csz > data.length) break;
    try {
      out.push(unzlibLenient(data.subarray(pos, pos + csz), budget));
    } catch {
      break;
    }
    pos += csz;
    if (pos + 8 > limit || pos + 9 > data.length) break;
    csz = u32(data, pos + 4);
    if (csz <= 0 || pos + 8 + csz > data.length || data[pos + 8] !== 0x78) break;
    pos += 8;
  }
  return concat(out);
}

export interface Blob {
  offset: number;
  name: string;
  data: Uint8Array;
}

/** Every marked blob in `data`, inflated, with its body name if any. The inflated blobs share the budget of the file. */
export function findBlobs(data: Uint8Array, budget: Budget = inflateBudget(data.length)): Blob[] {
  const out: Blob[] = [];
  for (let h = find(data, MARKER); h >= 0 && budget.left > 0; h = find(data, MARKER, h + MARKER.length)) {
    if (h < 4 || h + 24 > data.length) continue;
    const blobSize = u32(data, h - 4);
    const csz = u32(data, h + 20);
    const limit = blobSize ? Math.min(data.length, h - 4 + 4 + blobSize + 8) : data.length;
    const payload = inflateChunks(data, h + 24, limit, csz, budget);
    if (!payload.length) continue;
    // The last name record (ff fe ff, then a length byte) in the 200 bytes before the marker.
    let name = "";
    const w0 = Math.max(0, h - 200);
    let last = -1;
    for (let i = w0; i + 4 <= h; ) {
      if (data[i] === 0xff && data[i + 1] === 0xfe && data[i + 2] === 0xff) {
        last = i;
        i += 4;
      } else i++;
    }
    if (last >= 0) {
      const n = data[last + 3];
      const s = last + 4;
      if (s + 2 * n <= h) {
        try {
          name = new TextDecoder("utf-16le", { fatal: true }).decode(data.subarray(s, s + 2 * n));
        } catch {
          name = "";
        }
      }
    }
    out.push({ offset: h, name, data: payload });
  }
  return out;
}

/** Every section of a 2015+ file that inflates, with its offset. A section inflates to its declared size at most. */
function* sw3dSections(buf: Uint8Array, budget: Budget = inflateBudget(buf.length)): Generator<[number, Uint8Array]> {
  const n = buf.length;
  for (let idx = find(buf, SW3D_MARKER); idx >= 0 && idx + SW3D_HEADER <= n && budget.left > 0; idx = find(buf, SW3D_MARKER, idx + 1)) {
    const csz = u32(buf, idx + 14);
    const dsz = u32(buf, idx + 18);
    const nl = u32(buf, idx + 22);
    if (nl > 0 && nl < 1024 && csz > 4 && csz < n && dsz > 4 && dsz < 200_000_000) {
      const start = idx + SW3D_HEADER + nl;
      const end = start + csz;
      if (end <= n) {
        let section: Uint8Array | null = null;
        try {
          section = inflateCapped(buf.subarray(start, end), { zlib: false, cap: dsz, budget });
        } catch {
          section = null;
        }
        if (section) yield [idx, section];
      }
    }
  }
}

interface OleEntry {
  name: string;
  type: number;
  startSector: number;
  size: number;
}

/** A reader of OLE2 compound files (Microsoft [MS-CFB]), as far as SolidWorks part files need. */
class OleFile {
  private buf: Uint8Array;
  private sectorSize: number;
  private fat: number[];
  entries: OleEntry[];

  constructor(buf: Uint8Array) {
    this.buf = buf;
    if (buf.length < 512) throw new Error("Buffer too small to be a valid OLE2 file");
    this.sectorSize = 1 << u16(buf, 30);
    this.fat = this.buildFat();
    this.entries = this.readDirectory();
  }

  static is(buf: Uint8Array): boolean {
    return buf.length >= 8 && OLE2_SIGNATURE.every((b, i) => buf[i] === b);
  }

  private buildFat(): number[] {
    const buf = this.buf;
    const ss = this.sectorSize;
    const difat: number[] = [];
    for (let i = 0; i < 109; i++) {
      const sector = i32(buf, 76 + i * 4);
      if (sector >= 0) difat.push(sector);
    }
    const seen = new Set<number>();
    for (let sec = i32(buf, 68); sec >= 0 && !seen.has(sec); ) {
      seen.add(sec);
      const off = (sec + 1) * ss;
      const per = ss / 4 - 1;
      for (let i = 0; i < per; i++) {
        const sector = i32(buf, off + i * 4);
        if (sector >= 0) difat.push(sector);
      }
      sec = i32(buf, off + ss - 4);
    }
    const fat: number[] = [];
    for (const sec of difat) {
      const off = (sec + 1) * ss;
      for (let i = 0; i < ss / 4; i++) fat.push(i32(buf, off + i * 4));
    }
    return fat;
  }

  private readChain(start: number): Uint8Array {
    const chunks: Uint8Array[] = [];
    const seen = new Set<number>();
    for (let sec = start; sec >= 0 && !seen.has(sec); ) {
      seen.add(sec);
      const off = (sec + 1) * this.sectorSize;
      if (off + this.sectorSize > this.buf.length) break;
      chunks.push(this.buf.subarray(off, off + this.sectorSize));
      sec = sec < this.fat.length ? this.fat[sec] : -1;
    }
    return concat(chunks);
  }

  private readDirectory(): OleEntry[] {
    const dir = this.readChain(u32(this.buf, 48));
    const out: OleEntry[] = [];
    for (let i = 0; i + 128 <= dir.length; i += 128) {
      const nameLen = u16(dir, i + 64);
      if (nameLen === 0) continue;
      let name = "";
      const end = i + Math.max(0, nameLen - 2);
      for (let k = i; k < end; k += 2) name += String.fromCharCode(dir[k] | ((k + 1 < end ? dir[k + 1] : 0) << 8));
      out.push({ name, type: dir[i + 66], startSector: i32(dir, i + 116), size: u32(dir, i + 120) });
    }
    return out;
  }

  stream(name: string): Uint8Array | null {
    const e = this.entries.find((c) => c.type === 2 && c.name === name && c.startSector >= 0);
    return e ? this.readChain(e.startSector).subarray(0, e.size) : null;
  }
}

/** The name of the section at `idx` of a 2015+ file: bytes whose nibbles SolidWorks swaps. */
function sw3dName(buf: Uint8Array, idx: number): string {
  const nl = u32(buf, idx + 22);
  let s = "";
  for (let k = 0; k < nl; k++) {
    const c = buf[idx + SW3D_HEADER + k];
    s += String.fromCharCode(((c << 4) | (c >> 4)) & 255);
  }
  return s;
}

/** A named stream of a part file, such as Contents/Config-0-ResolvedFeatures, inflated; null if the file has none. */
export function readStream(buf: Uint8Array, name: string): Uint8Array | null {
  if (OleFile.is(buf)) {
    try {
      return new OleFile(buf).stream(name.split("/").pop()!);
    } catch {
      return null;
    }
  }
  for (const [off, section] of sw3dSections(buf)) if (sw3dName(buf, off) === name) return section;
  return null;
}

/** Every Parasolid transmit in a part file that unpacks, with its kind and body name; null if there is none. */
export function extractTransmits(buf: Uint8Array): Extraction | null {
  if (OleFile.is(buf)) {
    let ole: OleFile;
    try {
      ole = new OleFile(buf);
    } catch {
      return null;
    }
    const ext: Extraction = { format: "ole2", transmits: [] };
    const budget = inflateBudget(buf.length);
    for (const e of ole.entries) {
      if (e.type !== 2 || e.startSector < 0 || e.size <= 0) continue;
      let data: Uint8Array | null = null;
      try {
        data = ole.stream(e.name);
      } catch {
        continue;
      }
      if (!data || find(data, MARKER) < 0) continue;
      for (const b of findBlobs(data, budget)) ext.transmits.push({ format: "ole2", location: e.name, kind: kindOf(b.data), name: b.name, data: b.data });
    }
    return ext.transmits.length ? ext : null;
  }
  const ext: Extraction = { format: "sw3d", transmits: [] };
  const budget = inflateBudget(buf.length);
  for (const [off, section] of sw3dSections(buf, budget)) {
    if (find(section, MARKER) < 0) continue;
    for (const b of findBlobs(section, budget)) ext.transmits.push({ format: "sw3d", location: `section@${off}`, kind: kindOf(b.data), name: b.name, data: b.data });
  }
  return ext.transmits.length ? ext : null;
}

/** A partition transmit parsed once: its Parasolid file (null when it does not parse), the error, and its face count (-1 when it does not parse). */
export interface PartitionRead {
  xt: XtFile | null;
  error: string | null;
  faces: number;
}
const reads = new WeakMap<Uint8Array, PartitionRead>();

/** A transmit parsed and its faces counted, kept for the next ask. */
export function readPartition(t: Transmit): PartitionRead {
  let r = reads.get(t.data);
  if (!r) {
    try {
      const xt = readXt(t.data);
      r = { xt, error: null, faces: bodiesOf(xt).reduce((s, b) => s + faceCount(xt, b), 0) };
    } catch (err: any) {
      if (!(err instanceof XtError)) throw err;
      r = { xt: null, error: err.message, faces: -1 };
    }
    reads.set(t.data, r);
  }
  return r;
}

/** The configuration that a partition transmit belongs to, from the number in its Config-N-Partition name; null when the name has none. */
export function partitionConfig(buf: Uint8Array, t: Transmit): number | null {
  const name = t.format === "sw3d" ? sw3dName(buf, Number(t.location.replace(/^section@/, ""))) : t.location;
  const m = /Config-(\d+)-Partition/.exec(name);
  return m ? Number(m[1]) : null;
}

/**
 * The number of the configuration that the file marks as active, or null when it marks none. The part files at hand
 * hold one configuration each, and the streams that name configurations (Contents/CMgrHdr2, Contents/CMgr,
 * Contents/CnfgObjs, docProps/Config-N-Properties.xml) show no field that differs from one configuration to another,
 * so no marker is read yet. This function is where one is to be read.
 */
export function activeConfigMarker(_buf: Uint8Array): number | null {
  return null;
}

/**
 * The partition transmit that holds the live solid, and the one place that decides it: the partition of the active
 * configuration when the file marks one and that partition holds faces, else the partition with the most faces.
 * `marker` overrides the marker that the file gives. Null when the file has no partition that parses.
 */
export function livePartition(buf: Uint8Array, ext: Extraction, marker: number | null = activeConfigMarker(buf)): Transmit | null {
  const parts = ext.transmits.filter((t) => t.kind === "partition" && readPartition(t).xt);
  const most = (list: Transmit[]) => list.reduce<Transmit | null>((b, t) => (!b || readPartition(t).faces > readPartition(b).faces ? t : b), null);
  if (marker !== null) {
    const marked = most(parts.filter((t) => partitionConfig(buf, t) === marker));
    if (marked && readPartition(marked).faces > 0) return marked;
  }
  return most(parts);
}

/**
 * The configuration whose partition is the live solid, as `livePartition` takes it: the feature tree that built that
 * solid is the one of the same configuration. 0 when the file does not say.
 */
export function liveConfig(buf: Uint8Array): number {
  const ext = extractTransmits(buf);
  const part = ext ? livePartition(buf, ext) : null;
  return (part && partitionConfig(buf, part)) ?? 0;
}
