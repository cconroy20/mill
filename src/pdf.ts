// Minimal vector PDF writer for drawing sheets: one page, stroked lines and arcs, filled triangles, text in the
// standard Helvetica font (not embedded), and pictures (the shaded isometric view) under the lines. No dependencies.
import type { SheetPrim } from "./dxf.ts";
import { symbolAdvance } from "./symbols.ts";

// Advance widths of Helvetica for characters 32..126, in 1/1000 em (Adobe core-14 AFM).
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 222, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
  611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 222, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833,
  556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

// The characters of WinAnsiEncoding (the encoding of the PDF font) at 0x80 to 0x9f, which are not those of Latin-1.
const WIN_ANSI_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";
// Characters outside WinAnsiEncoding that have a close stand-in inside it: Greek mu, the diameter sign, the minus sign.
const STAND_IN: Record<string, string> = { "\u03bc": "\u00b5", "\u2300": "\u00d8", "\u2212": "-", "\u2010": "-", "\u2011": "-", "\u00a0": " " };

/** The byte of a character in WinAnsiEncoding, or null for a character the encoding lacks. */
function winAnsi(ch: string): number | null {
  const c = (STAND_IN[ch] ?? ch).codePointAt(0)!;
  if ((c >= 32 && c <= 126) || (c >= 160 && c <= 255)) return c;
  const k = WIN_ANSI_HIGH.indexOf(STAND_IN[ch] ?? ch);
  return k >= 0 && WIN_ANSI_HIGH.charCodeAt(k) > 0x9f ? 0x80 + k : null;
}

// Advance widths of Helvetica above 126 that the sheets use, by WinAnsi byte, in 1/1000 em (Adobe core-14 AFM).
const HELV_HIGH: Record<number, number> = {
  0x80: 556, 0x85: 1000, 0x89: 1000, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333, 0x95: 350, 0x96: 556, 0x97: 1000, 0x99: 1000,
  0xa0: 278, 0xa7: 556, 0xa9: 737, 0xae: 737, 0xb0: 400, 0xb1: 584, 0xb2: 333, 0xb3: 333, 0xb5: 556, 0xb9: 333, 0xbc: 834, 0xbd: 834, 0xbe: 834,
  0xd7: 584, 0xd8: 778, 0xf7: 584, 0xf8: 611,
};

/** Width of a string in Helvetica at the given text height (same units as `h`); the symbols of symbols.ts at their own widths. */
export function textWidth(s: string, h: number): number {
  let w = 0;
  for (const ch of s) {
    const sym = symbolAdvance(ch);
    const b = sym === undefined ? (winAnsi(ch) ?? 63) : 0; // a character the font lacks prints as "?"
    w += sym !== undefined ? sym * 1000 : b <= 126 ? HELV[b - 32] : (HELV_HIGH[b] ?? 556);
  }
  return (w * h) / 1000;
}

const PT = 72 / 25.4; // points per millimeter

/**
 * Line weights (mm) and dashes (mm, dash and gap in turn) per layer, as in the SolidWorks drawing defaults: visible
 * edges 0.25, thin lines 0.18, title block 0.35, border 0.5. Center lines and the cutting line are
 * drawn as separate dashes by the sheet layout (drawing.ts).
 */
export const STYLE: Record<string, { w: number; dash?: number[] }> = {
  VISIBLE: { w: 0.25 },
  HIDDEN: { w: 0.18, dash: [1.27, 0.64] },
  DIMENSIONS: { w: 0.18 },
  HATCH: { w: 0.18 },
  CENTER: { w: 0.18 },
  CUTTING: { w: 0.35 },
  BORDER: { w: 0.5 },
  TITLE: { w: 0.35 },
  // Flat patterns of sheet metal
  OUTLINE: { w: 0.35 },
  BEND: { w: 0.18, dash: [4, 1.5] },
  NOTES: { w: 0.18 },
  BREAK: { w: 0.18 },
};

const f = (v: number): string => {
  const s = (Math.abs(v) < 1e-9 ? 0 : v).toFixed(3);
  return s.replace(/\.?0+$/, "") || "0";
};

/** PDF string literal in WinAnsiEncoding: bytes above 126 as octal escapes, characters the encoding lacks as "?". */
function pdfString(s: string): string {
  let out = "";
  for (const ch of s) {
    const b = winAnsi(ch);
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (b === null) out += "?";
    else if (b <= 126) out += String.fromCharCode(b);
    else out += "\\" + b.toString(8);
  }
  return `(${out})`;
}

/** Path operators for an arc (counterclockwise, degrees) as cubic Beziers of at most 90 degrees each. */
function arcPath(cx: number, cy: number, r: number, a0: number, sweep: number, move: boolean): string {
  const segs = Math.max(1, Math.ceil(sweep / 90 - 1e-9));
  const d = sweep / segs;
  const rad = Math.PI / 180;
  const k = (4 / 3) * Math.tan((d * rad) / 4);
  const P = (deg: number): [number, number] => [cx + r * Math.cos(deg * rad), cy + r * Math.sin(deg * rad)];
  const T = (deg: number): [number, number] => [-Math.sin(deg * rad), Math.cos(deg * rad)];
  let out = "";
  for (let i = 0; i < segs; i++) {
    const t0 = a0 + i * d;
    const t1 = t0 + d;
    const p0 = P(t0);
    const p1 = P(t1);
    const v0 = T(t0);
    const v1 = T(t1);
    if (i === 0 && move) out += `${f(p0[0] * PT)} ${f(p0[1] * PT)} m\n`;
    out += `${f((p0[0] + k * r * v0[0]) * PT)} ${f((p0[1] + k * r * v0[1]) * PT)} ${f((p1[0] - k * r * v1[0]) * PT)} ${f((p1[1] - k * r * v1[1]) * PT)} ${f(p1[0] * PT)} ${f(p1[1] * PT)} c\n`;
  }
  return out;
}

/**
 * A picture for the page: `w` by `h` samples, row 0 at the top, in the box (sheet mm). The samples are zlib streams
 * of rows each led by a PNG filter byte: RGB in `rgbZ`, and the coverage (0 to 255) in `alphaZ`.
 */
export interface PDFImage {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
  rgbZ: Uint8Array;
  alphaZ: Uint8Array;
}

/** Bytes as the characters 0 to 255 of the file text. */
function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}

/** One page of a PDF: the primitives and the pictures under them, in sheet millimeters with the origin at the lower left. */
export interface PDFPage {
  prims: SheetPrim[];
  width: number;
  height: number;
  images?: PDFImage[];
}

/** One-page PDF of the primitives; coordinates are sheet millimeters with the origin at the lower left. */
export function writePDF(prims: SheetPrim[], width: number, height: number, title = "Drawing", images: PDFImage[] = []): Uint8Array {
  return writePDFPages([{ prims, width, height, images }], title);
}

/** The content stream of one page; its pictures are named Im0, Im1... in their order. */
function pageContent(prims: SheetPrim[], images: PDFImage[]): string {
  let c = "";
  // Pictures first, so the lines fall on top.
  images.forEach((im, i) => {
    c += `q ${f((im.x1 - im.x0) * PT)} 0 0 ${f((im.y1 - im.y0) * PT)} ${f(im.x0 * PT)} ${f(im.y0 * PT)} cm /Im${i} Do Q\n`;
  });
  let lastStyle = "";
  const setStyle = (layer: string) => {
    if (layer === lastStyle) return;
    lastStyle = layer;
    const st = STYLE[layer] ?? { w: 0.25 };
    c += `${f(st.w * PT)} w\n`;
    c += st.dash ? `[${st.dash.map((d) => f(d * PT)).join(" ")}] 0 d\n` : "[] 0 d\n";
  };
  c += "0 G 0 g 1 J 1 j\n"; // black, round caps and joins
  for (const p of prims) {
    const layer = p.layer ?? "VISIBLE";
    switch (p.t) {
      case "line":
        setStyle(layer);
        c += `${f(p.a[0] * PT)} ${f(p.a[1] * PT)} m ${f(p.b[0] * PT)} ${f(p.b[1] * PT)} l S\n`;
        break;
      case "poly":
        setStyle(layer);
        p.pts.forEach((q, i) => (c += `${f(q[0] * PT)} ${f(q[1] * PT)} ${i === 0 ? "m" : "l"}\n`));
        c += p.closed ? "s\n" : "S\n";
        break;
      case "circle":
        setStyle(layer);
        c += arcPath(p.c[0], p.c[1], p.r, 0, 360, true) + "h S\n";
        break;
      case "arc": {
        setStyle(layer);
        let sweep = (((p.a1 - p.a0) % 360) + 360) % 360;
        if (sweep === 0) sweep = 360;
        c += arcPath(p.c[0], p.c[1], p.r, p.a0, sweep, true) + "S\n";
        break;
      }
      case "tri":
        c += `${f(p.pts[0][0] * PT)} ${f(p.pts[0][1] * PT)} m ${f(p.pts[1][0] * PT)} ${f(p.pts[1][1] * PT)} l ${f(p.pts[2][0] * PT)} ${f(p.pts[2][1] * PT)} l h f\n`;
        break;
      case "text": {
        const w = textWidth(p.s, p.h);
        const shift = p.align === "c" ? -w / 2 : p.align === "r" ? -w : 0;
        const rot = ((p.rot ?? 0) * Math.PI) / 180;
        const co = Math.cos(rot);
        const si = Math.sin(rot);
        const x = p.p[0] + shift * co;
        const y = p.p[1] + shift * si;
        c += `BT /F1 ${f(p.h * PT)} Tf ${f(co)} ${f(si)} ${f(-si)} ${f(co)} ${f(x * PT)} ${f(y * PT)} Tm ${pdfString(p.s)} Tj ET\n`;
        break;
      }
    }
  }
  return c;
}

/** A PDF of one page for each sheet, all pages in one file. */
export function writePDFPages(pages: PDFPage[], title = "Drawing"): Uint8Array {
  // Objects: the catalog, the page tree, the font and the information, then each page with its content and its
  // pictures, each picture followed by its soft mask.
  const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", `<< /Title ${pdfString(title)} /Producer (Mill) >>`];
  const kids: number[] = [];
  for (const pg of pages) {
    const images = pg.images ?? [];
    const pageNo = objs.length + 1;
    const first = pageNo + 2;
    const xobj = images.map((_, i) => `/Im${i} ${first + 2 * i} 0 R`).join(" ");
    const c = pageContent(pg.prims, images);
    kids.push(pageNo);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pg.width * PT)} ${f(pg.height * PT)}] /Contents ${pageNo + 1} 0 R /Resources << /Font << /F1 3 0 R >>${xobj ? ` /XObject << ${xobj} >>` : ""} >> >>`);
    objs.push(`<< /Length ${c.length} >>\nstream\n${c}endstream`);
    images.forEach((im, i) => {
      const head = (colors: number, space: string, n: number) =>
        `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /${space} /BitsPerComponent 8 /Interpolate true ` +
        `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent 8 /Columns ${im.w} >> /Length ${n}`;
      objs.push(`${head(3, "DeviceRGB", im.rgbZ.length)} /SMask ${first + 2 * i + 1} 0 R >>\nstream\n${latin1(im.rgbZ)}\nendstream`);
      objs.push(`${head(1, "DeviceGray", im.alphaZ.length)} >>\nstream\n${latin1(im.alphaZ)}\nendstream`);
    });
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}
