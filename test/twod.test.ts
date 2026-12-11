// 2D designs: the file format and its round trip, layers, DXF with layers, SVG, the PDF sheet, and Make Part.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { importOutlines } from "../src/outlines.ts";
import { parseDXFFile } from "../src/dxf.ts";
import { TWOD_ID, addLayer, defaultLayers, emptyTwoD, isTwoDText, layerById, makePartFeatures, moveToLayer, parseTwoD, partToTwod, removeLayer, renameLayer, serializeTwoD, shapesOf, twodFromDXF, twodPrims, twodSheet, twodToDXF, twodToPart, twodToPDF, twodToSVG } from "../src/twod.ts";
import type { Profile, TwoDDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

/** A plate of 80 by 50 with a hole, an engraved circle and slot, and an open line of marks. Synthetic. */
function plate(): TwoDDocument {
  const d = emptyTwoD("Plate");
  const cut = d.layers[0];
  const engrave = addLayer(d.layers, "Engrave");
  const marks = addLayer(d.layers, "Marks");
  d.profiles = [
    { type: "rect", x: 0, y: 0, w: 80, h: 50, layer: cut.id },
    { type: "circle", x: -20, y: 0, r: 5, layer: cut.id },
    { type: "circle", x: 20, y: 10, r: 8, layer: engrave.id },
    { type: "slot", x1: -10, y1: -15, x2: 10, y2: -15, r: 3, layer: engrave.id },
    { type: "path", pts: [{ id: 1, x: -30, y: 20 }, { id: 2, x: 30, y: 20 }], segs: [{ id: 3, a: 1, b: 2 }], next: 4, layer: marks.id },
    { type: "circle", x: 0, y: 0, r: 3, construction: true, layer: cut.id },
  ] as Profile[];
  return d;
}

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);

test("the file format: a design round-trips through the document in memory and through text", () => {
  const d = plate();
  d.dims = [{ id: "dm1", kind: "length", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "origin" }, axis: "x", value: 0 } as never];
  d.sheet = { size: "A3", scale: 0.5, number: "P-1" };
  const mem = twodToPart(d);
  assert.equal(mem.format, "mill-part");
  assert.equal(mem.features.length, 1);
  assert.equal(mem.features[0].id, TWOD_ID);
  assert.equal(shapesOf(mem).profiles.length, d.profiles.length);
  assert.deepEqual(partToTwod(mem), d);
  const text = serializeTwoD(mem);
  assert.ok(isTwoDText(text));
  assert.ok(!isTwoDText(JSON.stringify(mem)));
  assert.deepEqual(parseTwoD(text), d);
  assert.throws(() => parseTwoD('{"format":"mill-part","features":[]}'), /not a Mill 2D Design file/);
});

test("the file format: a missing layer table or a shape on an unknown layer is repaired on reading", () => {
  const text = JSON.stringify({ format: "mill-2d", version: 1, name: "x", units: "mm", profiles: [{ type: "circle", x: 0, y: 0, r: 1, layer: "gone" }, { type: "circle", x: 5, y: 0, r: 1 }], layers: [], current: "nope" });
  const d = parseTwoD(text);
  assert.equal(d.layers.length, 1);
  assert.equal(d.current, d.layers[0].id);
  assert.ok(d.profiles.every((p) => p.layer === d.current));
});

test("layers: add, rename, move shapes, delete", () => {
  const d = plate();
  assert.deepEqual(d.layers.map((l) => l.name), ["Cut", "Engrave", "Marks"]);
  assert.equal(addLayer(d.layers, "cut").name, "cut 2");
  d.layers.pop();
  assert.match(renameLayer(d.layers, d.layers[1].id, "CUT") ?? "", /exists already/);
  assert.match(renameLayer(d.layers, d.layers[1].id, "  ") ?? "", /needs a name/);
  assert.equal(renameLayer(d.layers, d.layers[1].id, "Etch"), null);
  assert.equal(d.layers[1].name, "Etch");
  const [cut, etch, marks] = d.layers;
  moveToLayer(d.profiles, [3], cut.id);
  assert.equal(d.profiles[3].layer, cut.id);
  // Deleting a layer moves its shapes to the layer before it, or to the one named.
  assert.equal(removeLayer(d.layers, d.profiles, etch.id), null);
  assert.deepEqual(d.profiles.map((p) => p.layer), [cut.id, cut.id, cut.id, cut.id, marks.id, cut.id]);
  assert.equal(removeLayer(d.layers, d.profiles, marks.id, cut.id), null);
  assert.equal(d.profiles[4].layer, cut.id);
  assert.match(removeLayer(d.layers, d.profiles, cut.id) ?? "", /last layer/);
  assert.equal(defaultLayers().length, 1);
});

test("DXF: a design writes one DXF layer for each layer and reads back with the layers kept", () => {
  const d = plate();
  d.layers[1].color = "#ff0000";
  d.layers[1].locked = true;
  d.layers[2].visible = false;
  const text = twodToDXF(d);
  // Hidden layers are listed frozen and carry no shapes; construction shapes are not written.
  const prims = parseDXFFile(text);
  assert.deepEqual([...new Set(prims.map((p) => p.layer))].sort(), ["Cut", "Engrave"]);
  const back = twodFromDXF(text, "Plate").doc;
  assert.deepEqual(back.layers.map((l) => l.name), ["Cut", "Engrave", "Marks"]);
  const by = (n: string) => back.layers.find((l) => l.name === n)!;
  assert.equal(by("Cut").color, "#0000ff");
  assert.equal(by("Engrave").color, "#ff0000");
  assert.equal(by("Engrave").locked, true);
  assert.equal(by("Cut").locked, false);
  assert.equal(by("Marks").visible, false);
  assert.equal(by("Cut").visible, true);
  const onLayer = (n: string) => back.profiles.filter((p) => p.layer === by(n).id);
  assert.equal(onLayer("Cut").length, 2); // the plate outline and the hole
  assert.equal(onLayer("Engrave").length, 2); // the circle and the slot (a closed outline of two lines and two arcs)
  assert.equal(onLayer("Marks").length, 0);
  assert.equal(back.current, by("Cut").id);
  // The shapes of one layer join; an outline on another layer does not join with a touching one.
  const outline = onLayer("Cut").find((p) => p.type !== "circle")!;
  assert.equal(outline.type, "poly");
  const circle = onLayer("Cut").find((p) => p.type === "circle") as Extract<Profile, { type: "circle" }>;
  near(circle.r, 5);
  near(circle.x, -20);
});

test("DXF: shapes that touch on different layers stay apart, and a block on layer 0 takes the layer of its INSERT", () => {
  const line = (a: number[], b: number[], layer: string) => `0\nLINE\n8\n${layer}\n10\n${a[0]}\n20\n${a[1]}\n11\n${b[0]}\n21\n${b[1]}\n`;
  const sq = (layer: string, x: number) => line([x, 0], [x + 10, 0], layer) + line([x + 10, 0], [x + 10, 10], layer) + line([x + 10, 10], [x, 10], layer) + line([x, 10], [x, 0], layer);
  const text = `0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n70\n2\n0\nLAYER\n2\nA\n70\n0\n62\n1\n6\nCONTINUOUS\n0\nLAYER\n2\nB\n70\n0\n62\n5\n6\nCONTINUOUS\n0\nENDTAB\n0\nENDSEC\n` + `0\nSECTION\n2\nENTITIES\n${sq("A", 0)}${sq("B", 10)}0\nENDSEC\n0\nEOF\n`;
  const r = twodFromDXF(text);
  assert.equal(r.closed, 2);
  assert.deepEqual(r.doc.layers.map((l) => [l.name, l.color]), [["A", "#ff0000"], ["B", "#0000ff"]]);
  assert.deepEqual(r.doc.profiles.map((p) => layerById(r.doc.layers, p.layer)!.name), ["A", "B"]);
  const block = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nK\n10\n0\n20\n0\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n2\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n8\nB\n2\nK\n10\n5\n20\n5\n0\nENDSEC\n0\nEOF\n`;
  const c = twodFromDXF(block);
  assert.deepEqual(c.doc.layers.map((l) => l.name), ["B"]);
  assert.equal(c.doc.profiles.length, 1);
});

test("SVG: one group for each layer; the file reads back as the same outlines", () => {
  const d = plate();
  const svg = twodToSVG(d);
  assert.match(svg, /<g id="Cut"/);
  assert.match(svg, /<g id="Engrave"/);
  assert.match(svg, /stroke="#0000ff"/);
  const back = importOutlines("svg", svg);
  // The plate outline, the hole, the engraved circle and the slot; the line of marks is open.
  assert.equal(back.closed, 4);
  assert.equal(back.open, 1);
  const circles = back.profiles.filter((p) => p.type === "circle") as Extract<Profile, { type: "circle" }>[];
  assert.deepEqual(circles.map((c) => +c.r.toFixed(3)).sort((a, b) => a - b), [5, 8]);
});

test("PDF: a sheet with a border, a title block and the design at a standard scale", () => {
  const d = plate();
  d.sheet = { size: "A4", scale: 0, number: "PL-1", drawnBy: "ab" };
  const s = twodSheet(d, "2030-01-02");
  assert.equal(s.w, 297);
  assert.equal(s.h, 210);
  assert.equal(s.scale, 2);
  assert.equal(s.scaleLabel, "2:1");
  assert.ok(s.fits);
  const text = s.prims.filter((p) => p.t === "text").map((p) => (p as { s: string }).s);
  for (const word of ["PLATE", "2:1", "2030-01-02", "A4", "PL-1", "AB", "1 OF 1"]) assert.ok(text.includes(word), `title block has ${word}`);
  // The plate is 160 by 100 on paper at 2:1.
  const outline = s.prims.filter((p) => p.t === "poly" && p.layer === "OUTLINE")[0] as { pts: [number, number][] };
  const xs = outline.pts.map((q) => q[0]);
  near(Math.max(...xs) - Math.min(...xs), 160);
  // A fixed scale that is too large says so.
  d.sheet = { size: "A4", scale: 10 };
  assert.equal(twodSheet(d).fits, false);
  d.sheet = { size: "A3", scale: 1 };
  const big = twodSheet(d);
  assert.equal(big.w, 420);
  assert.ok(big.fits);
  const { pdf } = twodToPDF(d, "2030-01-02");
  const head = new TextDecoder("latin1").decode(pdf.slice(0, 8));
  assert.equal(head.slice(0, 5), "%PDF-");
  const all = new TextDecoder("latin1").decode(pdf);
  assert.match(all, /MediaBox \[0 0 1190\.551 841\.89\]/);
  assert.ok(all.includes("(PLATE)"));
});

test("Make Part: the closed shapes are extruded, the shapes inside are holes, a hidden layer is left out", async () => {
  const d = plate();
  const feats = makePartFeatures(d, 4);
  assert.deepEqual(feats.map((f) => f.type), ["sketch", "extrude"]);
  const run = async (doc: TwoDDocument) => {
    const fs = makePartFeatures(doc, 4);
    const eng = new Engine();
    await eng.prepare(fs);
    const r = eng.rebuild(fs);
    assert.deepEqual(r.errors, {});
    return r.volume;
  };
  // Plate 80 x 50 less the hole of radius 5 and the two engraved shapes inside it, all extruded to 4 (the engraved
  // circle and the slot lie inside the plate, so they are holes as well).
  const slotArea = Math.PI * 9 + 20 * 6;
  const full = (80 * 50 - Math.PI * 25 - Math.PI * 64 - slotArea) * 4;
  near(await run(d), full, 1e-3);
  // Hide the layer of the engraved shapes: they no longer cut.
  d.layers[1].visible = false;
  near(await run(d), (80 * 50 - Math.PI * 25) * 4, 1e-3);
  assert.ok(feats[0].type === "sketch" && feats[0].profiles.every((p) => p.layer === undefined));
  assert.equal(twodPrims(d).some((p) => p.layer === "Engrave"), false);
});
