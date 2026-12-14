// The geometry cache of the desktop app, on the disk of the computer. Used only in the kernel processes of the
// desktop app (nativehost.ts), which have the file system; the folder comes from MILL_CACHE_DIR.
//
// parts/<file>/<n>.bin  the distinct solids of a large STEP file, in the kernel's binary form. <file> names the
//                       content of the STEP file (a hash, followed by "-2" for a file whose parts were mended after
//                       the read), so a file read again, or a copy of the file, finds the solids already there. A
//                       document names a solid as "<file>/<n>" (an import feature of format "ref") and holds no
//                       geometry.
// parts/<file>/split.json  how the solids are placed and named, so the same file is split once.
// meshes/<hash>.bin     the build of a part for display (mesh, faces, edges, measures), by the features of the
//                       part. A part found here is drawn without a build; the kernel builds the solid only for a
//                       tool that needs the solid. The app removes old meshes (electron/main.cjs).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { R } from "./kernel/index.ts";
import { MISSING_GEOMETRY } from "./model.ts";
import type { BuildResult } from "./engine.ts";
import type { Feature } from "./model.ts";
import { splitShape } from "./asmkernel.ts";
import type { SplitStep } from "./asmkernel.ts";
import { fromXcaf, stepRecords, stepSolids, stepTree } from "./stepnames.ts";
import type { StepRecords } from "./stepnames.ts";

/** Bump when the split of a file changes, so that files are split again. */
const SPLIT_VERSION = 2; // 2: names and colors from XCAF
/** Bump when the build of a part for display changes (meshing, face data), so that old meshes are not used. */
const MESH_VERSION = 2; // 2: the box of an imported solid from its mesh

const root = (): string | null => process.env.MILL_CACHE_DIR || null;
const partsDir = (): string => path.join(root()!, "parts");
const meshDir = (): string => path.join(root()!, "meshes");

/** Writes a file whole or not at all: to a temporary name first, then renamed. */
function writeWhole(file: string, write: (tmp: string) => void): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    write(tmp);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** The file of a solid in the cache, from the name of the solid in a document ("<file>/<n>"). */
function refFile(ref: string): string {
  const m = /^([0-9a-f]{8,64}(?:-\d+)?)\/(\d+)$/.exec(ref);
  if (!m) throw new Error(`${MISSING_GEOMETRY} (the name ${ref} is not valid)`);
  return path.join(partsDir(), m[1], `${m[2]}.bin`);
}

/** Reads a solid from the cache. */
export function loadRef(ref: string): any {
  const file = refFile(ref);
  if (!fs.existsSync(file)) throw new Error(MISSING_GEOMETRY);
  return R.readShapeFile(file);
}

/** False if one of the solids that the features name in the cache is not there. */
export function hasRefs(features: Feature[]): boolean {
  try {
    return features.every((f) => f.type !== "import" || f.format !== "ref" || fs.existsSync(refFile(f.data)));
  } catch {
    return false; // a name that is not valid: the build reports the error
  }
}

/**
 * Reads a file in pieces of about `size` bytes: the hash of the whole content, and (with `records`) the records
 * of the STEP text that name the products. A piece of text ends at the end of a line that ends a record.
 */
async function readPieces(file: string, records: StepRecords | null, size = 64 << 20): Promise<string> {
  const hash = crypto.createHash("sha256");
  const decoder = new StringDecoder("utf8");
  let rest = "";
  const fd = await fs.promises.open(file, "r");
  try {
    const buf = Buffer.allocUnsafe(size);
    for (;;) {
      const { bytesRead } = await fd.read(buf, 0, size, null);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead);
      hash.update(chunk);
      if (!records) continue;
      const text = rest + decoder.write(chunk);
      const end = Math.max(text.lastIndexOf(";\n"), text.lastIndexOf(";\r\n"));
      if (end < 0) {
        rest = text;
        continue;
      }
      stepRecords(text.slice(0, end + 1), records);
      rest = text.slice(end + 1);
    }
    if (records) stepRecords(rest + decoder.end(), records);
  } finally {
    await fd.close();
  }
  return hash.digest("hex").slice(0, 32);
}

/** The name of the content of a file: a hash, which is also the folder of the solids of the file in the cache. */
export function fileKey(file: string): Promise<string> {
  return readPieces(file, null);
}

/**
 * Splits a STEP file read from disk into parts, as `splitSTEP` does with a text. The solids go to the cache and
 * the result names each solid ("ref" format), with the product names read from the file. A file split before is
 * not read again. `legacy` reads the file with the first reader, for the parts of an assembly saved then (model.ts, legacyKey).
 */
export async function splitSTEPFile(file: string, legacy = false): Promise<SplitStep & { key: string }> {
  if (!root()) throw new Error("The geometry cache is not available");
  const key = (await fileKey(file)) + (legacy ? "" : "-2");
  const dir = path.join(partsDir(), key);
  const splitFile = path.join(dir, "split.json");
  try {
    const known = JSON.parse(fs.readFileSync(splitFile, "utf8"));
    if (known.version === SPLIT_VERSION && known.split.parts.every((ref: string) => fs.existsSync(refFile(ref)))) return { ...known.split, key };
  } catch {
    /* not split before, or not whole: split now */
  }
  // Through XCAF the names, structure and colors come with the shape, and the file is not read a second time for its text.
  let shape: any = null;
  if (typeof R.importSTEPFileXcaf === "function") {
    try {
      shape = R.importSTEPFileXcaf(file, legacy);
    } catch {
      /* the plain reader and the text give the names */
    }
  }
  const records: StepRecords = new Map();
  if (!shape?.wrapped?.xcaf) await readPieces(file, records);
  shape ??= R.importSTEPFile(file);
  let split: SplitStep;
  try {
    split = await splitShape(
      shape,
      "ref",
      async (wrapped, n) => {
        const ref = `${key}/${n}`;
        writeWhole(refFile(ref), (tmp) => R.writeShapeFile(R.cast(wrapped), tmp));
        return ref;
      },
      null,
    );
  } finally {
    shape.delete?.();
  }
  split.names = shape.wrapped?.xcaf ? fromXcaf(shape.wrapped.xcaf) : { solids: stepSolids(records), tree: stepTree(records) };
  writeWhole(splitFile, (tmp) => fs.writeFileSync(tmp, JSON.stringify({ version: SPLIT_VERSION, file: path.basename(file), split })));
  return { ...split, key };
}

// ---------- meshes ----------

/** The name of the build of a part: the features (an imported text by its hash) and the options of the build. */
function meshKey(features: Feature[], opts: object): string {
  const h = crypto.createHash("sha256");
  h.update(JSON.stringify({ v: MESH_VERSION, opts }));
  for (const f of features) {
    if (f.type === "import") {
      // Where the file was found, and the id and name of the feature, do not change the solid (a file imported again keeps its meshes).
      const { data, source, id, name, ...rest } = f;
      void source, id, name;
      h.update(JSON.stringify(rest));
      h.update(data); // the whole text: a mesh kept on disk must never be taken for another part
    } else h.update(JSON.stringify(f));
  }
  return h.digest("hex").slice(0, 40);
}

const ARRAYS: Record<string, new (b: ArrayBuffer) => ArrayBufferView> = { Float32Array, Uint32Array, Float64Array, Int32Array, Uint16Array, Uint8Array };

/** A build result as one buffer: the lengths of the arrays, the rest as JSON, then the arrays. */
function packResult(result: BuildResult): Buffer {
  const arrays: ArrayBufferView[] = [];
  const json = Buffer.from(JSON.stringify(result, (_k, v) => (ArrayBuffer.isView(v) ? { $array: arrays.push(v) - 1, type: v.constructor.name } : v)));
  const head = Buffer.alloc(8 + 4 * arrays.length);
  head.writeUInt32LE(json.length, 0);
  head.writeUInt32LE(arrays.length, 4);
  arrays.forEach((a, k) => head.writeUInt32LE(a.byteLength, 8 + 4 * k));
  return Buffer.concat([head, json, ...arrays.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))]);
}

function unpackResult(buf: Buffer): BuildResult {
  const jsonLen = buf.readUInt32LE(0);
  const n = buf.readUInt32LE(4);
  let at = 8 + 4 * n;
  const json = buf.toString("utf8", at, at + jsonLen);
  at += jsonLen;
  const blobs: ArrayBuffer[] = [];
  for (let k = 0; k < n; k++) {
    const len = buf.readUInt32LE(8 + 4 * k);
    blobs.push(buf.buffer.slice(buf.byteOffset + at, buf.byteOffset + at + len) as ArrayBuffer); // a copy, aligned
    at += len;
  }
  return JSON.parse(json, (_k, v) => (v && typeof v === "object" && typeof v.$array === "number" ? new ARRAYS[v.type](blobs[v.$array]) : v));
}

/** The build of a part for display from the cache, or null. */
export function meshGet(features: Feature[], opts: object): BuildResult | null {
  if (!root()) return null;
  const file = path.join(meshDir(), `${meshKey(features, opts)}.bin`);
  try {
    const result = unpackResult(fs.readFileSync(file));
    const now = new Date();
    fs.utimesSync(file, now, now); // used: kept longer when old meshes are cleared
    return result;
  } catch {
    return null;
  }
}

/** Keeps the build of a part for display. Called before the arrays are handed to the window (which empties them). */
export function meshPut(features: Feature[], opts: object, result: BuildResult): void {
  if (!root() || !result.mesh || Object.keys(result.errors).length) return;
  try {
    const file = path.join(meshDir(), `${meshKey(features, opts)}.bin`);
    writeWhole(file, (tmp) => fs.writeFileSync(tmp, packResult(result)));
  } catch {
    /* a cache that cannot be written only means a build next time */
  }
}
