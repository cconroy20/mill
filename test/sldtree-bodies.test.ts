// The body lists of SolidWorks feature records (src/sldprt/tree.ts, readBodies), read from the NIST parts. Parsing
// only: no geometry kernel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readStream } from "../src/sldprt/container.ts";
import { mentionedNames, readTree } from "../src/sldprt/tree.ts";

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
