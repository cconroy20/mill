// The shaded isometric view: the colors of the working 3D view by face, the picture under the lines of the view on
// the sheet, in the PDF and in the preview. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { drawingSheet, sheetToPDF } from "../src/drawing.ts";
import { sheetToSVG } from "../src/drawingui.ts";
import { isoX, isoY, shadeIso } from "../src/shade.ts";

before(async () => {
  await initKernel();
});

/** An 80 x 50 x 12 block with its corner at the origin. */
function block(): Engine {
  const eng = new Engine();
  const r = eng.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ] as any);
  assert.deepEqual(r.errors, {});
  return eng;
}

test("shade: each face in the color the working view gives it", () => {
  const eng = block();
  const sh = shadeIso(eng.body, 400)!;
  assert.equal(Math.max(sh.w, sh.h), 400);
  assert.deepEqual([...sh.png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const rgb = inflateSync(sh.rgbZ);
  const alpha = inflateSync(sh.alphaZ);
  // Each row is one filter byte and then the samples; the filters are Sub and Up only.
  assert.equal(rgb.length, sh.h * (3 * sh.w + 1));
  assert.equal(alpha.length, sh.h * (sh.w + 1));
  const unfilter = (raw: Buffer, bpp: number) => {
    const stride = sh.w * bpp;
    const px = new Uint8Array(sh.h * stride);
    for (let j = 0; j < sh.h; j++) {
      const f = raw[j * (stride + 1)];
      assert.ok(f === 1 || f === 2);
      for (let i = 0; i < stride; i++) {
        const pred = f === 1 ? (i >= bpp ? px[j * stride + i - bpp] : 0) : j ? px[(j - 1) * stride + i] : 0;
        px[j * stride + i] = (raw[j * (stride + 1) + 1 + i] + pred) & 255;
      }
    }
    return px;
  };
  const RGB = unfilter(rgb, 3);
  const A = unfilter(alpha, 1);
  const k = sh.w / (sh.x1 - sh.x0);
  const at = (x: number, y: number, z: number) => {
    const i = Math.floor((isoX(x, y) - sh.x0) * k);
    const j = Math.floor((sh.y1 - isoY(x, y, z)) * k);
    return { a: A[j * sh.w + i], c: [...RGB.subarray(3 * (j * sh.w + i), 3 * (j * sh.w + i) + 3)] };
  };
  // The colors of the working view (measured from the app): the top light, the face toward the viewer darker.
  const close = (c: number[], want: number[]) => c.every((v, q) => Math.abs(v - want[q]) <= 4);
  const top = at(40, 25, 12);
  const front = at(40, 0, 6);
  assert.equal(top.a, 255);
  assert.ok(close(top.c, [204, 210, 218]), `top ${top.c}`);
  assert.ok(close(front.c, [137, 142, 148]), `front ${front.c}`);
  // Outside the part (the corners of the picture) the picture is clear.
  assert.equal(A[0], 0);
  assert.equal(A[A.length - 1], 0);
  eng.dispose();
});

test("drawing: the isometric view is shaded under its lines, in the PDF and in the preview", () => {
  const eng = block();
  const meta = { name: "Block", date: "2026-12-08" };
  const sheet = drawingSheet(eng.body, meta);
  assert.equal(sheet.images.length, 1);
  const im = sheet.images[0];
  assert.equal(im.grp, "view:iso");
  // The picture covers the lines of the view, with a margin of no more than a few millimeters.
  const hd = sheet.handles.find((h) => h.grp === "view:iso")!.box;
  assert.ok(im.x0 <= hd.x0 && im.y0 <= hd.y0 && im.x1 >= hd.x1 && im.y1 >= hd.y1, JSON.stringify({ im, hd }));
  assert.ok(hd.x0 - im.x0 < 3 && im.x1 - hd.x1 < 3 && hd.y0 - im.y0 < 3 && im.y1 - hd.y1 < 3);
  // No projection label in the title block.
  assert.ok(!sheet.prims.some((p) => p.t === "text" && /ANGLE PROJECTION/.test(p.s)));

  // In the PDF: the picture and its soft mask, drawn before the lines.
  const text = Buffer.from(sheetToPDF(sheet, "Block")).toString("latin1");
  assert.match(text, /\/XObject << \/Im0 7 0 R >>/);
  assert.match(text, new RegExp(`7 0 obj\\n<< /Type /XObject /Subtype /Image /Width ${im.shade.w} /Height ${im.shade.h} /ColorSpace /DeviceRGB [^]*?/SMask 8 0 R >>`));
  assert.match(text, /8 0 obj\n<< \/Type \/XObject \/Subtype \/Image [^]*?\/ColorSpace \/DeviceGray /);
  const content = text.slice(text.indexOf("4 0 obj"));
  assert.ok(content.indexOf("/Im0 Do") < content.indexOf(" l S"), "the picture comes before the lines");
  // Each picture stream is as long as its /Length says, and the bytes are the zlib streams.
  for (const [n, z] of [[7, im.shade.rgbZ], [8, im.shade.alphaZ]] as const) {
    const o = text.indexOf(`${n} 0 obj`);
    const len = parseInt(/\/Length (\d+)/.exec(text.slice(o))![1], 10);
    assert.equal(len, z.length);
    const s0 = text.indexOf("stream\n", o) + 7;
    assert.equal(text.indexOf("\nendstream", s0) - s0, len);
    assert.equal(text.slice(s0, s0 + len), Buffer.from(z).toString("latin1"));
  }

  // In the preview: a PNG in the group of the view, under its lines.
  const svg = sheetToSVG(sheet);
  const g = svg.indexOf('<g data-grp="view:iso">');
  assert.ok(g >= 0);
  assert.ok(svg.startsWith('<image href="data:image/png;base64,', g + '<g data-grp="view:iso">'.length));

  // Without the isometric view, and for the check, no picture.
  assert.deepEqual(drawingSheet(eng.body, meta, { views: { front: true, top: true, right: true, back: false, left: false, bottom: false, iso: false } }).images, []);
  assert.deepEqual(drawingSheet(eng.body, meta, {}, undefined, false).images, []);
  eng.dispose();
});
