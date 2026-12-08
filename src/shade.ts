// A shaded picture of a part for the isometric view of a drawing: the faces in the colors of the working 3D view, read
// by surface normal from a table made from the view itself, drawn under the edge lines of the isometric view.
// The picture is made from the triangles of the solid with a depth buffer, in the projection the isometric view of
// the sheet uses, so the lines of the view fall on the edges of the picture.
import { unzlibSync, zlibSync } from "fflate";
import { MATCAP_DATA, MATCAP_SIZE } from "./matcap.ts";

/** The isometric projection of the sheet (drawing.ts isoCamera): the eye along (1, -1, 1), x to the right along (1, 1, 0). */
export const isoX = (x: number, y: number): number => (x + y) / Math.SQRT2;
export const isoY = (x: number, y: number, z: number): number => (-x + y + 2 * z) / Math.sqrt(6);
const isoDepth = (x: number, y: number, z: number): number => (x - y + z) / Math.sqrt(3);

export interface Shade {
  /** The rectangle of the isometric projection the picture covers, model millimeters, y up. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
  /** The picture as a PNG file (RGBA), for the preview. */
  png: Uint8Array;
  /** The picture for a PDF: zlib streams of the RGB samples and of the alpha samples, each row led by a PNG filter byte. */
  rgbZ: Uint8Array;
  alphaZ: Uint8Array;
}

type V3 = [number, number, number];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
// The camera of the isometric view: right, up and toward the eye, in model coordinates.
const CAM_X: V3 = norm([1, 1, 0]);
const CAM_Y: V3 = norm([-1, 1, 2]);
const EYE: V3 = norm([1, -1, 1]);

// The colors of the working view by normal (src/matcap.ts, made from the app by scripts/make-matcap.mjs).
let table: Uint8Array | null = null;
function matcap(): Uint8Array {
  if (!table) {
    const bin = atob(MATCAP_DATA);
    const z = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) z[i] = bin.charCodeAt(i);
    table = unzlibSync(z);
  }
  return table;
}

/** The sRGB color (0 to 255) of the working view at a point of the surface with the unit normal `n`, toward the eye. */
function shadeOf(n: V3, out: V3): void {
  const t = matcap();
  const S = MATCAP_SIZE;
  const u = n[0] * CAM_X[0] + n[1] * CAM_X[1] + n[2] * CAM_X[2];
  const v = n[0] * CAM_Y[0] + n[1] * CAM_Y[1] + n[2] * CAM_Y[2];
  const x = Math.min(S - 1, Math.max(0, ((u + 1) / 2) * S - 0.5));
  const y = Math.min(S - 1, Math.max(0, ((1 - v) / 2) * S - 0.5));
  const i0 = Math.floor(x);
  const j0 = Math.floor(y);
  const i1 = Math.min(S - 1, i0 + 1);
  const j1 = Math.min(S - 1, j0 + 1);
  const fx = x - i0;
  const fy = y - j0;
  for (let c = 0; c < 3; c++) {
    const a = t[(j0 * S + i0) * 3 + c] * (1 - fx) + t[(j0 * S + i1) * 3 + c] * fx;
    const b = t[(j1 * S + i0) * 3 + c] * (1 - fx) + t[(j1 * S + i1) * 3 + c] * fx;
    out[c] = a * (1 - fy) + b * fy;
  }
}

const cache = new WeakMap<object, Shade>();

/**
 * The shaded picture of `body` in the isometric projection, `px` pixels along the longer side of the projection,
 * made once per body. Null when the body gives no triangles.
 */
export function shadeIso(body: any, px = 1600): Shade | null {
  const hit = cache.get(body);
  if (hit && Math.max(hit.w, hit.h) === px) return hit;
  const [bmin, bmax] = body.boundingBox.bounds as [V3, V3];
  const diag = Math.hypot(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]) || 1;
  const m = body.mesh({ tolerance: Math.max(diag * 2e-4, 1e-4), angularTolerance: 0.1 });
  const P: ArrayLike<number> = m.vertices;
  const N: ArrayLike<number> = m.normals;
  const T: ArrayLike<number> = m.triangles;
  const nv = P.length / 3;
  if (!T.length) return null;
  const sx = new Float64Array(nv);
  const sy = new Float64Array(nv);
  const sd = new Float64Array(nv);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < nv; i++) {
    const x = P[3 * i];
    const y = P[3 * i + 1];
    const z = P[3 * i + 2];
    sx[i] = isoX(x, y);
    sy[i] = isoY(x, y, z);
    sd[i] = isoDepth(x, y, z);
    if (sx[i] < x0) x0 = sx[i];
    if (sx[i] > x1) x1 = sx[i];
    if (sy[i] < y0) y0 = sy[i];
    if (sy[i] > y1) y1 = sy[i];
  }
  const pad = 0.01 * Math.max(x1 - x0, y1 - y0);
  x0 -= pad;
  y0 -= pad;
  x1 += pad;
  y1 += pad;
  const k = px / Math.max(x1 - x0, y1 - y0);
  const W = Math.max(1, Math.ceil((x1 - x0) * k));
  const H = Math.max(1, Math.ceil((y1 - y0) * k));
  // The picture covers whole pixels: the rectangle grows to fit them.
  x1 = x0 + W / k;
  y0 = y1 - H / k;
  for (let i = 0; i < nv; i++) {
    sx[i] = (sx[i] - x0) * k;
    sy[i] = (y1 - sy[i]) * k; // rows run down
  }
  const depth = new Float64Array(W * H).fill(-Infinity);
  const rgb = new Uint8Array(W * H * 3);
  const alpha = new Uint8Array(W * H);
  const n: V3 = [0, 0, 0];
  const col: V3 = [0, 0, 0];
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t];
    const b = T[t + 1];
    const c = T[t + 2];
    const ax = sx[a];
    const ay = sy[a];
    const bx = sx[b];
    const by = sy[b];
    const cx = sx[c];
    const cy = sy[c];
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    if (Math.abs(area) < 1e-12) continue;
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const i1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
    const j0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const j1 = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
    const eps = -1e-6;
    for (let j = j0; j <= j1; j++) {
      const py = j + 0.5;
      for (let i = i0; i <= i1; i++) {
        const qx = i + 0.5;
        const wa = ((bx - qx) * (cy - py) - (cx - qx) * (by - py)) / area;
        const wb = ((cx - qx) * (ay - py) - (ax - qx) * (cy - py)) / area;
        const wc = 1 - wa - wb;
        if (wa < eps || wb < eps || wc < eps) continue;
        const d = wa * sd[a] + wb * sd[b] + wc * sd[c];
        const at = j * W + i;
        if (d <= depth[at]) continue;
        depth[at] = d;
        n[0] = wa * N[3 * a] + wb * N[3 * b] + wc * N[3 * c];
        n[1] = wa * N[3 * a + 1] + wb * N[3 * b + 1] + wc * N[3 * c + 1];
        n[2] = wa * N[3 * a + 2] + wb * N[3 * b + 2] + wc * N[3 * c + 2];
        let l = Math.hypot(n[0], n[1], n[2]) || 1;
        // Seen from behind (a face turned away, inside a hole): lit as its front, as the view draws both sides.
        if (n[0] * EYE[0] + n[1] * EYE[1] + n[2] * EYE[2] < 0) l = -l;
        n[0] /= l;
        n[1] /= l;
        n[2] /= l;
        shadeOf(n, col);
        rgb[3 * at] = Math.round(col[0]);
        rgb[3 * at + 1] = Math.round(col[1]);
        rgb[3 * at + 2] = Math.round(col[2]);
        alpha[at] = 255;
      }
    }
  }
  const rgbRows = filterRows(rgb, W, H, 3);
  const alphaRows = filterRows(alpha, W, H, 1);
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    rgba[4 * i] = rgb[3 * i];
    rgba[4 * i + 1] = rgb[3 * i + 1];
    rgba[4 * i + 2] = rgb[3 * i + 2];
    rgba[4 * i + 3] = alpha[i];
  }
  const out: Shade = { x0, y0, x1, y1, w: W, h: H, png: pngOf(rgba, W, H), rgbZ: zlibSync(rgbRows, { level: 6 }), alphaZ: zlibSync(alphaRows, { level: 6 }) };
  cache.set(body, out);
  return out;
}

/** Rows of samples, each led by a PNG filter byte: Up (2) or Sub (1), whichever leaves the smaller differences. */
function filterRows(px: Uint8Array, w: number, h: number, bpp: number): Uint8Array {
  const stride = w * bpp;
  const out = new Uint8Array((stride + 1) * h);
  const up = new Uint8Array(stride);
  const sub = new Uint8Array(stride);
  for (let j = 0; j < h; j++) {
    const row = j * stride;
    let su = 0;
    let ss = 0;
    for (let i = 0; i < stride; i++) {
      const v = px[row + i];
      const u = (v - (j ? px[row - stride + i] : 0)) & 255;
      const s = (v - (i >= bpp ? px[row + i - bpp] : 0)) & 255;
      up[i] = u;
      sub[i] = s;
      su += u < 128 ? u : 256 - u;
      ss += s < 128 ? s : 256 - s;
    }
    const o = j * (stride + 1);
    out[o] = su <= ss ? 2 : 1;
    out.set(su <= ss ? up : sub, o + 1);
  }
  return out;
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG file of RGBA pixels. */
function pngOf(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA, deflate, filters by row, no interlace
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(filterRows(rgba, w, h, 4), { level: 6 })), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
