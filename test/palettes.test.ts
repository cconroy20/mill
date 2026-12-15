// The part palettes of an assembly: every pair of colors in a palette stays apart for normal vision and for
// red/green color blindness, and a change of palette keeps each part at its position in the palette.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PALETTE, PALETTES, UNNAMED_PALETTE, addPart, emptyAssembly, paletteEveryPart, paletteOf, parseAssembly, setPalette } from "../src/assembly.ts";
import { emptyDocument } from "../src/model.ts";
import type { Feature } from "../src/model.ts";

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const rgb = (h: string) => [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
// Machado, Oliveira & Fernandes (2009), IEEE TVCG 15, 1291: full protanopia and deuteranopia, in linear RGB.
const VISION: Record<string, number[][]> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
const seen = (m: number[][], v: number[]) => m.map((r) => Math.max(0, Math.min(1, r[0] * v[0] + r[1] * v[1] + r[2] * v[2])));
function lab([r, g, b]: number[]): number[] {
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

test("every palette has eight colors that stay apart, also for red/green color blindness", () => {
  assert.ok(Object.keys(PALETTES).length >= 6);
  assert.ok(PALETTES[DEFAULT_PALETTE]);
  for (const [name, colors] of Object.entries(PALETTES)) {
    assert.equal(colors.length, 8, name);
    for (const c of colors) assert.match(c, /^#[0-9a-f]{6}$/, `${name} ${c}`);
    for (const [vision, m] of Object.entries(VISION)) {
      const L = colors.map((c) => lab(seen(m, rgb(c))));
      let worst = Infinity;
      let pair = "";
      for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) {
        const d = Math.hypot(L[i][0] - L[j][0], L[i][1] - L[j][1], L[i][2] - L[j][2]);
        if (d < worst) [worst, pair] = [d, `${colors[i]} and ${colors[j]}`];
      }
      assert.ok(worst >= 8, `${name}, ${vision} vision: ${pair} are only ${worst.toFixed(1)} apart`);
    }
    // No color so dark that the black edge lines of a part would be lost on the color.
    for (const c of colors) assert.ok(lab(rgb(c))[0] >= 25, `${name} ${c} is too dark`);
  }
});

test("a change of palette keeps each part at its position; other colors are left alone", () => {
  const block = (w: number): Feature[] => [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 10 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
  ];
  const asm = emptyAssembly();
  const made = [10, 20, 30].map((w) => addPart(asm, { ...emptyDocument(`P${w}`), features: block(w) }));
  assert.deepEqual(made.map((i) => i.color), PALETTES.Metal.slice(0, 3), "a new assembly is in Metal");
  made[2].color = "#123456"; // a color of the user's own
  setPalette(asm, "Jungle");
  assert.equal(asm.palette, "Jungle");
  assert.deepEqual(asm.instances.map((i) => i.color), [PALETTES.Jungle[0], PALETTES.Jungle[1], "#123456"]);
  // The next part takes a color of the palette in use that no part has yet.
  const next = addPart(asm, { ...emptyDocument("P40"), features: block(40) });
  assert.ok(PALETTES.Jungle.includes(next.color!) && next.color !== PALETTES.Jungle[0] && next.color !== PALETTES.Jungle[1]);
  setPalette(asm, "Space");
  assert.deepEqual(asm.instances.slice(0, 2).map((i) => i.color), PALETTES.Space.slice(0, 2));
  assert.deepEqual(paletteOf(asm), PALETTES.Space);
  // The palette is kept in the file; a name that no longer exists falls back to the default.
  assert.equal(parseAssembly(JSON.stringify(asm)).palette, "Space");
  assert.equal(parseAssembly(JSON.stringify({ ...asm, palette: "Nope" })).palette, undefined);
  setPalette(asm, "Nope");
  assert.equal(asm.palette, "Space");
  // A file that names no palette was made in Pastel, the default then, and opens in Pastel.
  assert.equal(DEFAULT_PALETTE, "Metal");
  const unnamed = parseAssembly(JSON.stringify({ format: "mill-assembly", version: 1, name: "old", units: "mm", parts: [], instances: [] }));
  assert.equal(unnamed.palette, undefined);
  assert.deepEqual(paletteOf(unnamed), PALETTES[UNNAMED_PALETTE]);
  assert.equal(UNNAMED_PALETTE, "Pastel");
  // A file from before the palettes: its colors are the first Pastel set, and they move by position too.
  const old = emptyAssembly();
  addPart(old, { ...emptyDocument("A"), features: block(10) }).color = "#b9a6e6"; // the fourth color then
  setPalette(old, "Metal");
  assert.equal(old.instances[0].color, PALETTES.Metal[3]);
  // A file colored with an earlier Metal palette opens in the Metal colors of now, by position.
  const metal = { ...emptyAssembly(), palette: "Metal" };
  addPart(metal, { ...emptyDocument("M"), features: block(10) }).color = "#afaca4"; // the sixth color of the second Metal palette
  assert.equal(parseAssembly(JSON.stringify(metal)).instances[0].color, PALETTES.Metal[5]);
});

test("One color: a file keeps the mode with a color, and drops a mode with no color or a color that is not #rrggbb", () => {
  const asm = { ...emptyAssembly("one"), colorMode: "one", oneColor: "#2aa198" };
  const back = parseAssembly(JSON.stringify(asm));
  assert.equal(back.colorMode, "one");
  assert.equal(back.oneColor, "#2aa198");
  for (const oneColor of [undefined, "teal", "#2aa19", 7]) {
    const bad = parseAssembly(JSON.stringify({ ...asm, oneColor }));
    assert.equal(bad.colorMode, undefined, String(oneColor));
    assert.equal(bad.oneColor, undefined, String(oneColor));
  }
  // A color left over from One color goes with a change to another mode.
  const clay = parseAssembly(JSON.stringify({ ...asm, colorMode: "clay" }));
  assert.equal(clay.colorMode, "clay");
  assert.equal(clay.oneColor, undefined);
});

test("all parts in the colors of the palette: colors from outside the palette give way, now and at each change of palette", () => {
  const asm = emptyAssembly();
  const doc = (name: string) => ({ ...emptyDocument(name), features: [] });
  const [a, b, c] = ["A", "B", "C"].map((n) => addPart(asm, doc(n)));
  // A part placed twice with the default color of its STEP file, a part with no color, and a part in the palette.
  const twice = { ...a, id: "a2", name: "A:2" };
  asm.instances.push(twice);
  a.color = twice.color = "#cad1ee";
  delete b.color;
  const kept = c.color;
  assert.equal(paletteEveryPart(asm), 2);
  assert.ok(asm.instances.every((i) => PALETTES.Metal.includes(i.color!)), JSON.stringify(asm.instances.map((i) => i.color)));
  assert.equal(twice.color, a.color, "one color for a part in all its places");
  assert.equal(c.color, kept, "a color of the palette stays");
  assert.equal(new Set([a.color, b.color, c.color]).size, 3, "the colors used by the fewest parts first");
  assert.equal(paletteEveryPart(asm), 0);
  // Without the setting a change of palette leaves a color from outside the palette alone; with the setting the color gives way.
  a.color = twice.color = "#cad1ee";
  setPalette(asm, "Ocean");
  assert.equal(a.color, "#cad1ee");
  asm.paletteAll = true;
  setPalette(asm, "Jungle");
  assert.ok(asm.instances.every((i) => PALETTES.Jungle.includes(i.color!)), JSON.stringify(asm.instances.map((i) => i.color)));
  assert.equal(twice.color, a.color);
  // The setting is kept in the file; any other value is dropped.
  assert.equal(parseAssembly(JSON.stringify(asm)).paletteAll, true);
  assert.equal(parseAssembly(JSON.stringify({ ...asm, paletteAll: "yes" })).paletteAll, undefined);
});
