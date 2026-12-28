// The body lists of SolidWorks feature records (src/sldprt/tree.ts, readBodies), read from the NIST parts. Parsing
// only: no geometry kernel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readStream } from "../src/sldprt/container.ts";
import { configSketches, mentionedNames, readTree } from "../src/sldprt/tree.ts";

const dir = new URL("./fixtures/sldprt/", import.meta.url);
function bodies(file: string) {
  const bytes = new Uint8Array(readFileSync(new URL(file, dir)));
  const tree = readTree(readStream(bytes, "Contents/Config-0-ResolvedFeatures")!, null);
  return new Map(tree.features.map((f) => [f.record.name, f.bodies]));
}

test("ftc_07 lists the body versions each feature makes and uses, and the pairs of the mirrors", () => {
  const m = bodies("nist_ftc_07_asme1_rd_sw1802.SLDPRT");
  const want: [string, number[], number[], number[], [number, number][]?][] = [
    ["Boss-Extrude3", [0xf3], [], [0x6d]],
    ["Cut-Extrude3", [0xf2], [0xf3], [0x6e]],
    ["Mirror2", [0x105], [], [0x71], [[0x71, 0x6e]]],
    ["Mirror4", [0x104, 0x103], [], [0x72, 0x73], [[0x72, 0x6e], [0x73, 0x71]]],
    ["Combine2", [0x102], [0xf4, 0x104, 0x103, 0x105, 0xf2], [0x74]],
    ["Boss-Extrude5", [0x101], [0x102], [0x75]],
    ["Body-Move/Copy1", [0x106], [0xfb], [0x7d]],
  ];
  for (const [name, out, used, tags, pairs] of want) {
    const b = m.get(name);
    assert.ok(b, name);
    assert.deepEqual(b.out, out, `${name} made`);
    assert.deepEqual(b.in, used, `${name} used`);
    assert.deepEqual(b.tags, tags, `${name} tags`);
    assert.deepEqual(b.pairs, pairs, `${name} pairs`);
  }
  // Short records, fillets, drafts and holes hold no lists.
  for (const name of ["Cut-Extrude-Thin4", "Fillet1", "Draft5", "9/16 Clearance Hole1"]) assert.equal(m.get(name), undefined, name);
});

test("ftc_06 lists the bodies of its two revolves and the extrude that joins them", () => {
  const m = bodies("nist_ftc_06_asme1_rd_sw1802.SLDPRT");
  assert.deepEqual([m.get("Revolve2")!.out, m.get("Revolve2")!.in], [[0x42], []]);
  assert.deepEqual([m.get("Boss-Extrude5")!.out, m.get("Boss-Extrude5")!.in], [[0x41], [0x43, 0x42]]);
  assert.equal(m.get("Rib1"), undefined);
});

test("equations name sketches of any name, which the base stream then gives in full", () => {
  // The bytes of a stream as one character per byte, the text in it as UTF-16.
  const bytes = (...parts: (string | number[])[]) => parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf16le") : Buffer.from(p)).toString("latin1")).join("");
  const s = bytes([0xff, 0xfe, 0xff, 0x0f], '"D4@SK-Profile"', [1, 0, 0], '"D1@Sketch12"', [0, 0], '"D2@Sketch3@Part1.Part"', '"D3@Bracket é"');
  assert.deepEqual(mentionedNames(s).map((m) => m.name), ["SK-Profile", "Sketch12", "Sketch3", "Part1.Part", "Bracket é"]);
});

test("a sketch that the base stream holds goes to the first empty sketch named after it", () => {
  // As in the thumb screw 99607A167 of McMaster-Carr: the text of the equation "D1@Sketch1" = "dia@Sketch2", then
  // Sketch1 with the dimension on the left side, then the equation as tokens, where Sketch2 comes with the dimension on
  // the right side, just before the text of its name.
  const entity = [0xff, 0xff, 0x07, 0x00, 0x01, ...Array(8).fill(0xff), 0x00, 0x00, 0x80, 0xbf];
  const gap = Array(2000).fill(0);
  const parts: (string | number[])[] = ['"D1@Sketch1" = "dia@Sketch2"', [0, 0], entity, gap, '"D1@Sketch1"', '"D1@Sketch1" ', [0, 0], entity, gap, '"dia@Sketch2"'];
  const base = new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf16le") : Buffer.from(p)))));
  const at = (k: number) => parts.slice(0, k).reduce((n, p) => n + (typeof p === "string" ? 2 * p.length : p.length), 0);
  const got = configSketches(base, new Set(["Sketch1", "Sketch2"]));
  assert.equal(got.get("Sketch1")?.lo, at(2));
  assert.equal(got.get("Sketch2")?.lo, at(7));
});

test("the parameters of a feature are read from both layouts of the record", () => {
  // A node record: the tag 4, 80 FF FE FF, the name in UTF-16, then eight bytes, the type byte 0x40 and the id.
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = (v: number) => [...new Uint8Array(new Float64Array([v]).buffer)];
  const cls = (c: string) => [0xff, 0xff, 1, 0, c.length, 0, ...Buffer.from(c, "latin1")];
  const head = (s: string, id: number) => [4, 0x80, 0xff, 0xfe, 0xff, s.length, ...Buffer.from(s, "utf16le"), ...Array(7).fill(0), 0x40, ...u32(id)];
  // Current layout: FF FE FF, an empty string, then the double. Older layout: six zero bytes, then the double.
  const current = (s: string, v: number) => [...head(s, 0xffffffff), 0, 0, 0, 0, 0xff, 0xfe, 0xff, 0, 0, 0, ...f64(v), 0, 0, 0, 1];
  const older = (s: string, v: number) => [...head(s, 0xffffffff), 0, 0, 0, 0, 0, 0, ...f64(v), 0, 0, 0, 1];
  const feature = (s: string, id: number) => [...head(s, id), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const read = (p: (s: string, v: number) => number[]) => {
    const stream = new Uint8Array([
      ...[1, 2, 3, 4, 5, 6, 7, 8],
      ...cls("moExtrusion_c"), ...feature("Boss-Extrude1", 7), ...p("D1", 0.012), ...p("D2", 0.5),
      ...cls("moRefPlane_c"), ...feature("Plane1", 8),
      ...Array(40).fill(0),
    ]);
    return readTree(stream, null).features.find((f) => f.record.name === "Boss-Extrude1")?.params;
  };
  assert.deepEqual(read(current), { D1: 0.012, D2: 0.5 });
  assert.deepEqual(read(older), { D1: 0.012, D2: 0.5 });
  // A double that is no sensible length or angle is no parameter in the older layout.
  assert.deepEqual(read((s) => older(s, 1e30)), {});
  assert.deepEqual(read((s) => older(s, NaN)), {});
});

test("a count in the older layout does not end the run of parameters, so the width after it is read", () => {
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const f64 = (v: number) => [...new Uint8Array(new Float64Array([v]).buffer)];
  const cls = (c: string) => [0xff, 0xff, 1, 0, c.length, 0, ...Buffer.from(c, "latin1")];
  const head = (s: string, id: number) => [4, 0x80, 0xff, 0xfe, 0xff, s.length, ...Buffer.from(s, "utf16le"), ...Array(7).fill(0), 0x40, ...u32(id)];
  const feature = (s: string, id: number) => [...head(s, id), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  // A length is a double; a count is a four-byte integer followed by three zero bytes and the id byte of the next record.
  const length = (s: string, v: number) => [...head(s, 0xffffffff), 0, 0, 0, 0, 0, 0, ...f64(v), 0, 0, 0, 0x70];
  const count = (s: string, n: number) => [...head(s, 0xffffffff), 0, 0, 0, 0, 0, 0, ...u32(n), 0, 0, 0, 0x71];
  const stream = new Uint8Array([
    ...[1, 2, 3, 4, 5, 6, 7, 8],
    ...cls("moSketchBend_c"), ...feature("BaseBend4", 7), ...length("D1", 0.00005), ...count("D5", 2), ...length("D8", 0.00005), ...length("D2", 0.0004),
    ...cls("moRefPlane_c"), ...feature("Plane1", 8),
    ...Array(40).fill(0),
  ]);
  const got = readTree(stream, null).features.find((f) => f.record.name === "BaseBend4")?.params;
  assert.deepEqual(got, { D1: 0.00005, D5: 2, D8: 0.00005, D2: 0.0004 });
});
