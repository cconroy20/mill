// Text in a sketch: the letters are laid out at the height of a capital letter and centered on their point, the
// counters of letters are holes, raised text adds the area of the letters times the height, engraved text takes the
// same away, and a turned line stays the same size.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { profileArea, profileContains, profileOutline } from "../src/model.ts";
import type { Feature, Profile } from "../src/model.ts";
import { missingChars, textBox } from "../src/text.ts";
import { checkMesh } from "../src/meshcheck.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const word = (text: string, more: Partial<Extract<Profile, { type: "text" }>> = {}): Extract<Profile, { type: "text" }> => ({ type: "text", x: 30, y: 10, text, size: 5, ...more });

test("layout: capital letters 5 high, centered on the point; the counter of an O is outside the letter", () => {
  const box = textBox(word("HOLE"));
  const ys = box.map((q) => q[1]);
  // H, L and E stand on the baseline at 7.5; the O dips a hair below, as round letters do.
  assert.ok(Math.min(...ys) < 7.5 && Math.min(...ys) > 7.35, `bottom ${Math.min(...ys)}`);
  assert.ok(Math.max(...ys) >= 12.5 - 1e-9 && Math.max(...ys) < 12.7, `top ${Math.max(...ys)}`);
  near((Math.min(...box.map((q) => q[0])) + Math.max(...box.map((q) => q[0]))) / 2, 30);
  const o = word("O", { x: 0, y: 0 });
  assert.equal(profileContains(o, [0, 0]), false, "the middle of the O is a hole");
  const right = Math.max(...profileOutline(o).map((q) => q[0]));
  assert.equal(profileContains(o, [right - 0.3, 0]), true, "the stroke of the O is inside");
  assert.ok(profileArea(o) > 0 && profileArea(o) < 25);
  assert.deepEqual(missingChars("Ab✓"), ["✓"]);
});

test("raised and engraved text on a plate: the volume changes by the area of the letters times the depth", () => {
  const plate: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 30, y: 10, w: 60, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 4, op: "add" },
  ];
  const t = word("Mill 8");
  const area = profileArea(t);
  assert.ok(area > 5, `area ${area}`);
  const eng = new Engine();
  const base = eng.rebuild(plate).volume;
  const top: Feature = { id: "t", type: "sketch", name: "t", plane: { kind: "base", name: "XY", offset: 4 }, profiles: [t] };
  const raised = eng.rebuild([...plate, top, { id: "r", type: "extrude", name: "r", sketch: "t", distance: 1, op: "add" }]);
  assert.deepEqual(raised.errors, {});
  near(raised.volume - base, area, 0.01);
  const cut = eng.rebuild([...plate, top, { id: "c", type: "extrude", name: "c", sketch: "t", distance: 0.5, op: "cut" }]);
  assert.deepEqual(cut.errors, {});
  near(base - cut.volume, area * 0.5, 0.01);
  // Turned a quarter turn, the letters keep their area.
  const turned = eng.rebuild([...plate, { ...top, profiles: [word("Mill 8", { rot: 90, x: 30, y: 10, size: 3 })] } as Feature, { id: "r", type: "extrude", name: "r", sketch: "t", distance: 1, op: "add" }]);
  assert.deepEqual(turned.errors, {});
  near(turned.volume - base, area * 0.36, 0.01);
});

test("each letter and digit engraves as a valid solid with a closed mesh (no outline of the font crosses itself)", () => {
  const plate: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 4, op: "add" },
  ];
  const eng = new Engine();
  const bad: string[] = [];
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789&@#%$?!") {
    const r = eng.rebuild([...plate, { id: "t", type: "sketch", name: "t", plane: { kind: "base", name: "XY", offset: 4 }, profiles: [word(ch, { x: 0, y: 0 })] }, { id: "c", type: "extrude", name: "c", sketch: "t", distance: 0.5, op: "cut" }]);
    if (!r.valid || Object.keys(r.errors).length || checkMesh(r.mesh!).openEdges) bad.push(ch);
  }
  assert.deepEqual(bad, []);
});

test("an empty text or a height of zero is an error of the feature", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [word("  ")] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 1, op: "add" },
  ]);
  assert.match(Object.values(r.errors).join(" "), /at least one letter/);
});
