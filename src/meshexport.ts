// Mesh file formats written from the triangle mesh of a part or of the parts of an assembly in their places: STL, OBJ,
// PLY, glTF binary (GLB) and 3MF.
// Lengths are millimeters, except GLB, where the glTF rule of meters applies.

export interface TriMesh {
  positions: Float32Array; // x, y, z per vertex
  normals: Float32Array;
  indices: Uint32Array; // three per triangle
}

const enc = new TextEncoder();

/** A name on one line of a text file: line breaks, tabs and other control characters become spaces. */
function oneLine(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim() || "part";
}

/** A name in an XML attribute or element: escaped, with the control characters XML 1.0 forbids taken out. */
function xmlText(name: string): string {
  return name
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The vertices, normals and triangles of one OBJ object, numbered from `base` (the vertices written before it). */
function objBody(out: string[], m: TriMesh, base: number): void {
  for (let i = 0; i < m.positions.length; i += 3) out.push(`v ${m.positions[i]} ${m.positions[i + 1]} ${m.positions[i + 2]}`);
  for (let i = 0; i < m.normals.length; i += 3) out.push(`vn ${m.normals[i]} ${m.normals[i + 1]} ${m.normals[i + 2]}`);
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [base + m.indices[i] + 1, base + m.indices[i + 1] + 1, base + m.indices[i + 2] + 1];
    out.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }
}

export function toOBJ(m: TriMesh, name = "part"): string {
  const out: string[] = [`# ${oneLine(name)}, millimeters`, `o ${oneLine(name)}`];
  objBody(out, m, 0);
  return out.join("\n") + "\n";
}

/** Binary little-endian PLY with vertex normals. */
/** Binary STL: the triangles with their normals, in the units of the mesh (millimeters). */
export function toSTL(m: TriMesh, name = "part"): ArrayBuffer {
  const n = m.indices.length / 3;
  const out = new ArrayBuffer(84 + 50 * n);
  const view = new DataView(out);
  new Uint8Array(out, 0, 80).set(enc.encode(`Mill ${name}`.slice(0, 80)));
  view.setUint32(80, n, true);
  const p = m.positions;
  for (let t = 0; t < n; t++) {
    const a = 3 * m.indices[3 * t], b = 3 * m.indices[3 * t + 1], c = 3 * m.indices[3 * t + 2];
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const at = 84 + 50 * t;
    [nx, ny, nz, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]].forEach((v, k) => view.setFloat32(at + 4 * k, v, true));
  }
  return out;
}

export function toPLY(m: TriMesh): ArrayBuffer {
  const nv = m.positions.length / 3;
  const nf = m.indices.length / 3;
  const head = enc.encode(
    `ply\nformat binary_little_endian 1.0\ncomment millimeters\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\nproperty float nx\nproperty float ny\nproperty float nz\nelement face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`,
  );
  const buf = new ArrayBuffer(head.length + nv * 24 + nf * 13);
  new Uint8Array(buf).set(head);
  const v = new DataView(buf);
  let o = head.length;
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) v.setFloat32(o + 4 * k, m.positions[3 * i + k], true);
    for (let k = 0; k < 3; k++) v.setFloat32(o + 12 + 4 * k, m.normals[3 * i + k], true);
    o += 24;
  }
  for (let i = 0; i < nf; i++) {
    v.setUint8(o, 3);
    for (let k = 0; k < 3; k++) v.setInt32(o + 1 + 4 * k, m.indices[3 * i + k], true);
    o += 13;
  }
  return buf;
}

/** glTF 2.0 binary. glTF lengths are meters and +Y is up, so the part is scaled by 0.001 and Z-up is turned to Y-up by the node. */
export function toGLB(m: TriMesh, name = "part"): ArrayBuffer {
  const nv = m.positions.length / 3;
  const pos = new Float32Array(m.positions.length);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) {
    pos[i] = m.positions[i] * 0.001;
    min[i % 3] = Math.min(min[i % 3], pos[i]);
    max[i % 3] = Math.max(max[i % 3], pos[i]);
  }
  const bin = new Uint8Array(pos.byteLength + m.normals.byteLength + m.indices.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(m.normals.buffer, m.normals.byteOffset, m.normals.byteLength), pos.byteLength);
  bin.set(new Uint8Array(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength), pos.byteLength + m.normals.byteLength);
  const json = {
    asset: { version: "2.0", generator: "Mill" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.72, 0.75, 0.8, 1], metallicFactor: 0.6, roughnessFactor: 0.45 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: nv, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: nv, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: m.indices.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: m.normals.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength + m.normals.byteLength, byteLength: m.indices.byteLength, target: 34963 },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };
  let jb = enc.encode(JSON.stringify(json));
  const pad = (4 - (jb.length % 4)) % 4;
  if (pad) {
    const p = new Uint8Array(jb.length + pad).fill(0x20);
    p.set(jb);
    jb = p;
  }
  const total = 12 + 8 + jb.length + 8 + bin.length;
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  v.setUint32(0, 0x46546c67, true); // "glTF"
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jb.length, true);
  v.setUint32(16, 0x4e4f534a, true); // "JSON"
  new Uint8Array(buf, 20, jb.length).set(jb);
  const o = 20 + jb.length;
  v.setUint32(o, bin.length, true);
  v.setUint32(o + 4, 0x004e4942, true); // "BIN"
  new Uint8Array(buf, o + 8, bin.length).set(bin);
  return buf;
}

/** One placement of a part in an assembly, for the GLB of the whole assembly. */
export interface PlacedMesh {
  name: string;
  /** Placements with the same key share one mesh in the file. */
  key: string;
  mesh: TriMesh;
  pos: [number, number, number];
  /** Rotation as a unit quaternion [x, y, z, w]. */
  quat: [number, number, number, number];
  /** "#rrggbb" */
  color?: string;
}

/**
 * glTF 2.0 binary of an assembly: one node for each placed part, in its place and its color. A part that is
 * placed many times is stored once and used by every one of its nodes. Lengths are meters and +Y is up, as in
 * toGLB: the meshes are scaled by 0.001, and one node above the parts turns Z-up to Y-up.
 */
export function toAssemblyGLB(placed: PlacedMesh[], name = "assembly"): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: any[] = [];
  const accessors: any[] = [];
  const view = (data: Uint8Array, target: number): number => {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.byteLength, target });
    chunks.push(data);
    offset += data.byteLength;
    // Every view starts on a multiple of four bytes.
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      offset += pad;
    }
    return bufferViews.length - 1;
  };
  // Display colors are sRGB; glTF wants linear color.
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const materials: any[] = [];
  const materialOf = new Map<string, number>();
  const material = (hex: string | undefined): number => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex ?? "");
    const key = m ? m[1].toLowerCase() : "b8bfcc";
    let k = materialOf.get(key);
    if (k === undefined) {
      const rgb = [0, 2, 4].map((i) => +linear(parseInt(key.slice(i, i + 2), 16) / 255).toFixed(4));
      k = materials.push({ name: `#${key}`, pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: 0.5, roughnessFactor: 0.5 } }) - 1;
      materialOf.set(key, k);
    }
    return k;
  };
  // The triangles of a part are written once; a mesh entry joins them to a material.
  const geometry = new Map<string, { POSITION: number; NORMAL: number; indices: number }>();
  const meshes: any[] = [];
  const meshOf = new Map<string, number>();
  const nodes: any[] = [{ name, rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], children: [] as number[] }];
  for (const p of placed) {
    if (!p.mesh.indices.length) continue;
    let g = geometry.get(p.key);
    if (!g) {
      const nv = p.mesh.positions.length / 3;
      const pos = new Float32Array(p.mesh.positions.length);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < pos.length; i++) {
        pos[i] = p.mesh.positions[i] * 0.001;
        min[i % 3] = Math.min(min[i % 3], pos[i]);
        max[i % 3] = Math.max(max[i % 3], pos[i]);
      }
      const nrm = new Float32Array(p.mesh.normals);
      const idx = new Uint32Array(p.mesh.indices);
      accessors.push({ bufferView: view(new Uint8Array(pos.buffer), 34962), componentType: 5126, count: nv, type: "VEC3", min, max });
      accessors.push({ bufferView: view(new Uint8Array(nrm.buffer), 34962), componentType: 5126, count: nv, type: "VEC3" });
      accessors.push({ bufferView: view(new Uint8Array(idx.buffer), 34963), componentType: 5125, count: idx.length, type: "SCALAR" });
      g = { POSITION: accessors.length - 3, NORMAL: accessors.length - 2, indices: accessors.length - 1 };
      geometry.set(p.key, g);
    }
    const mat = material(p.color);
    const mk = `${p.key}|${mat}`;
    let mesh = meshOf.get(mk);
    if (mesh === undefined) {
      mesh = meshes.push({ name: p.name.replace(/:\d+$/, ""), primitives: [{ attributes: { POSITION: g.POSITION, NORMAL: g.NORMAL }, indices: g.indices, material: mat }] }) - 1;
      meshOf.set(mk, mesh);
    }
    nodes[0].children.push(nodes.push({ name: p.name, mesh, translation: p.pos.map((v) => v * 0.001), rotation: [...p.quat] }) - 1);
  }
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) {
    bin.set(c, at);
    at += c.byteLength;
  }
  const json = { asset: { version: "2.0", generator: "Mill" }, scene: 0, scenes: [{ name, nodes: [0] }], nodes, meshes, materials, accessors, bufferViews, buffers: [{ byteLength: bin.byteLength }] };
  let jb = enc.encode(JSON.stringify(json));
  const pad = (4 - (jb.length % 4)) % 4;
  if (pad) {
    const q = new Uint8Array(jb.length + pad).fill(0x20);
    q.set(jb);
    jb = q;
  }
  const total = 12 + 8 + jb.length + 8 + bin.length;
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  v.setUint32(0, 0x46546c67, true); // "glTF"
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jb.length, true);
  v.setUint32(16, 0x4e4f534a, true); // "JSON"
  new Uint8Array(buf, 20, jb.length).set(jb);
  const o = 20 + jb.length;
  v.setUint32(o, bin.length, true);
  v.setUint32(o + 4, 0x004e4942, true); // "BIN"
  new Uint8Array(buf, o + 8, bin.length).set(bin);
  return buf;
}

// ---- 3MF: a zip archive (stored, no compression) with the model as XML ----

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A zip archive with every file stored uncompressed. */
export function zipStored(files: { name: string; data: Uint8Array }[]): ArrayBuffer {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, f.data);
    central.push(cen);
    offset += local.length + f.data.length;
  }
  const csize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, csize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + csize + 22);
  let o = 0;
  for (const p of [...parts, ...central, end]) {
    out.set(p, o);
    o += p.length;
  }
  return out.buffer;
}

/** Data compressed by deflate (raw, as a zip file holds it), with the compressor of the browser or of Node. */
async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A zip archive with each file compressed by deflate. */
export async function zipDeflated(files: { name: string; data: Uint8Array }[]): Promise<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const packed = await deflateRaw(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 8, true); // deflate
    lv.setUint32(14, crc, true);
    lv.setUint32(18, packed.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, packed.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    parts.push(local, packed);
    central.push(cen);
    offset += local.length + packed.length;
  }
  const csize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, csize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + csize + 22);
  let o = 0;
  for (const p of [...parts, ...central, end]) {
    out.set(p, o);
    o += p.length;
  }
  return out.buffer;
}

/** Vertices that share a position become one vertex, so the 3MF mesh is closed where the solid is. */
export function weld(m: TriMesh): { verts: number[]; tris: number[] } {
  const map = new Map<string, number>();
  const verts: number[] = [];
  const remap = new Uint32Array(m.positions.length / 3);
  for (let i = 0; i < remap.length; i++) {
    const x = m.positions[3 * i], y = m.positions[3 * i + 1], z = m.positions[3 * i + 2];
    const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let j = map.get(key);
    if (j === undefined) {
      j = verts.length / 3;
      map.set(key, j);
      verts.push(x, y, z);
    }
    remap[i] = j;
  }
  const tris: number[] = [];
  for (let i = 0; i < m.indices.length; i += 3) {
    const a = remap[m.indices[i]], b = remap[m.indices[i + 1]], c = remap[m.indices[i + 2]];
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  return { verts, tris };
}

/**
 * Text written in chunks of a few megabytes, each encoded as it fills, so that the model file of a large print never
 * stands as one string.
 */
class Chunks {
  private done: Uint8Array[] = [];
  private lines: string[] = [];
  private size = 0;
  push(line: string): void {
    this.lines.push(line);
    this.size += line.length;
    if (this.size > 1 << 22) this.flush();
  }
  private flush(): void {
    if (!this.lines.length) return;
    this.done.push(enc.encode(this.lines.join("\n") + "\n"));
    this.lines = [];
    this.size = 0;
  }
  bytes(): Uint8Array {
    this.flush();
    const out = new Uint8Array(this.done.reduce((n, d) => n + d.length, 0));
    let o = 0;
    for (const d of this.done) {
      out.set(d, o);
      o += d.length;
    }
    return out;
  }
}

export interface PlateObject {
  name: string;
  mesh: { positions: Float32Array; indices: Uint32Array };
  size: [number, number];
  welded?: boolean;
}
export interface PlateItem {
  object: number;
  x: number;
  y: number;
  turned?: boolean;
}

/** The model file of a 3MF print plate. */
function plateModel(objects: PlateObject[], items: PlateItem[], title: string): Uint8Array {
  const clean = xmlText;
  const x = new Chunks();
  x.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  x.push(`<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`);
  x.push(`<metadata name="Title">${clean(title)}</metadata><metadata name="Application">Mill</metadata>`);
  x.push(`<resources>`);
  objects.forEach((o, k) => {
    const { verts, tris } = o.welded ? { verts: o.mesh.positions, tris: o.mesh.indices } : weld(o.mesh as TriMesh);
    x.push(`<object id="${k + 1}" type="model" name="${clean(o.name)}"><mesh><vertices>`);
    for (let i = 0; i < verts.length; i += 3) x.push(`<vertex x="${+verts[i].toFixed(5)}" y="${+verts[i + 1].toFixed(5)}" z="${+verts[i + 2].toFixed(5)}"/>`);
    x.push(`</vertices><triangles>`);
    for (let i = 0; i < tris.length; i += 3) x.push(`<triangle v1="${tris[i]}" v2="${tris[i + 1]}" v3="${tris[i + 2]}"/>`);
    x.push(`</triangles></mesh></object>`);
  });
  x.push(`</resources><build>`);
  for (const it of items) {
    // The transform of 3MF is written by rows, for a point as a row: x' = x m00 + y m10 + z m20 + m30.
    // Turned: (x, y) goes to (depth - y, x), where depth is the Y size of the object, so that the piece stays at its corner.
    const depth = objects[it.object].size[1];
    const m = it.turned ? `0 1 0 -1 0 0 0 0 1 ${+(it.x + depth).toFixed(5)} ${+it.y.toFixed(5)} 0` : `1 0 0 0 1 0 0 0 1 ${+it.x.toFixed(5)} ${+it.y.toFixed(5)} 0`;
    x.push(`<item objectid="${it.object + 1}" transform="${m}"/>`);
  }
  x.push(`</build></model>`);
  return x.bytes();
}

/**
 * A 3MF file with several parts on a print plate: each distinct part is one object, and each copy is placed by a
 * shift (and, if `turned`, a quarter turn about Z first, which keeps the piece on the positive side of its corner).
 * An object marked `welded` is written as it is: its vertices are not merged, which keeps the separate shells of a
 * piece of a scaled model apart where they touch.
 */
export function to3MFPlate(objects: PlateObject[], items: PlateItem[], title = "plate"): ArrayBuffer {
  return pack3MF(plateModel(objects, items, title));
}

/** The same 3MF file compressed, for a large print such as a scaled model of an assembly. */
export async function to3MFPlateDeflated(objects: PlateObject[], items: PlateItem[], title = "plate"): Promise<ArrayBuffer> {
  return zipDeflated(packageFiles(plateModel(objects, items, title)));
}

export function to3MF(m: TriMesh, name = "part"): ArrayBuffer {
  const { verts, tris } = weld(m);
  const x: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`,
    `<metadata name="Title">${xmlText(name)}</metadata><metadata name="Application">Mill</metadata>`,
    `<resources><object id="1" type="model"><mesh><vertices>`,
  ];
  for (let i = 0; i < verts.length; i += 3) x.push(`<vertex x="${+verts[i].toFixed(5)}" y="${+verts[i + 1].toFixed(5)}" z="${+verts[i + 2].toFixed(5)}"/>`);
  x.push(`</vertices><triangles>`);
  for (let i = 0; i < tris.length; i += 3) x.push(`<triangle v1="${tris[i]}" v2="${tris[i + 1]}" v3="${tris[i + 2]}"/>`);
  x.push(`</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`);
  return pack3MF(x.join("\n"));
}

/** The files of a 3MF package around its model file. */
function packageFiles(model: string | Uint8Array): { name: string; data: Uint8Array }[] {
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return [
    { name: "[Content_Types].xml", data: enc.encode(types) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "3D/3dmodel.model", data: typeof model === "string" ? enc.encode(model) : model },
  ];
}

/** A 3MF package around its model file, stored uncompressed. */
function pack3MF(model: string | Uint8Array): ArrayBuffer {
  return zipStored(packageFiles(model));
}

/** The rotation of a unit quaternion [x, y, z, w], as a 3 x 3 matrix by rows. */
function rotation([x, y, z, w]: [number, number, number, number]): number[] {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/** The mesh of a part moved to its place in the assembly. */
export function placeMesh(p: PlacedMesh): TriMesh {
  const r = rotation(p.quat);
  const src = p.mesh.positions, nsrc = p.mesh.normals;
  const positions = new Float32Array(src.length);
  const normals = new Float32Array(nsrc.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    for (let k = 0; k < 3; k++) positions[i + k] = r[3 * k] * x + r[3 * k + 1] * y + r[3 * k + 2] * z + p.pos[k];
  }
  for (let i = 0; i < nsrc.length; i += 3) {
    const x = nsrc[i], y = nsrc[i + 1], z = nsrc[i + 2];
    for (let k = 0; k < 3; k++) normals[i + k] = r[3 * k] * x + r[3 * k + 1] * y + r[3 * k + 2] * z;
  }
  return { positions, normals, indices: p.mesh.indices };
}

/** Binary STL of an assembly: the triangles of each placed part, in its place, in one list (STL holds no names). */
export function toAssemblySTL(placed: PlacedMesh[], name = "assembly"): ArrayBuffer {
  const meshes = placed.filter((p) => p.mesh.indices.length).map(placeMesh);
  const nv = meshes.reduce((n, m) => n + m.positions.length, 0);
  const ni = meshes.reduce((n, m) => n + m.indices.length, 0);
  const all: TriMesh = { positions: new Float32Array(nv), normals: new Float32Array(nv), indices: new Uint32Array(ni) };
  let v = 0, t = 0;
  for (const m of meshes) {
    all.positions.set(m.positions, v);
    all.normals.set(m.normals, v);
    for (let i = 0; i < m.indices.length; i++) all.indices[t + i] = m.indices[i] + v / 3;
    v += m.positions.length;
    t += m.indices.length;
  }
  return toSTL(all, name);
}

/** OBJ of an assembly: one object for each placed part, named as the placement, in its place. */
export function toAssemblyOBJ(placed: PlacedMesh[], name = "assembly"): string {
  const out: string[] = [`# ${oneLine(name)}, millimeters`];
  let base = 0;
  for (const p of placed) {
    if (!p.mesh.indices.length) continue;
    out.push(`o ${oneLine(p.name)}`);
    objBody(out, placeMesh(p), base);
    base += p.mesh.positions.length / 3;
  }
  return out.join("\n") + "\n";
}

/**
 * 3MF of an assembly: each part once, as an object named for the part, and one build item for each placement, which
 * puts the object in its place. Lengths are millimeters.
 */
export function toAssembly3MF(placed: PlacedMesh[], name = "assembly"): ArrayBuffer {
  const x: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">`,
    `<metadata name="Title">${xmlText(name)}</metadata><metadata name="Application">Mill</metadata>`,
    `<resources>`,
  ];
  const ids = new Map<string, number>();
  const items: string[] = [];
  for (const p of placed) {
    if (!p.mesh.indices.length) continue;
    let id = ids.get(p.key);
    if (id === undefined) {
      id = ids.size + 1;
      ids.set(p.key, id);
      const { verts, tris } = weld(p.mesh);
      x.push(`<object id="${id}" type="model" name="${xmlText(p.name.replace(/:\d+$/, ""))}"><mesh><vertices>`);
      for (let i = 0; i < verts.length; i += 3) x.push(`<vertex x="${+verts[i].toFixed(5)}" y="${+verts[i + 1].toFixed(5)}" z="${+verts[i + 2].toFixed(5)}"/>`);
      x.push(`</vertices><triangles>`);
      for (let i = 0; i < tris.length; i += 3) x.push(`<triangle v1="${tris[i]}" v2="${tris[i + 1]}" v3="${tris[i + 2]}"/>`);
      x.push(`</triangles></mesh></object>`);
    }
    // 3MF writes the transform for a point as a row (x' = x m00 + y m10 + z m20 + m30): the columns of the rotation, then the shift.
    const r = rotation(p.quat);
    const m = [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8], ...p.pos].map((v) => +v.toFixed(9));
    items.push(`<item objectid="${id}" transform="${m.join(" ")}"/>`);
  }
  x.push(`</resources><build>`, ...items, `</build></model>`);
  return pack3MF(x.join("\n"));
}
