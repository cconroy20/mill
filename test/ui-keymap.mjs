// One key map for the part and the assembly: the same letter for the same idea; a letter of the other mode says
// what it does there; the palette shows the keys of the table.
import assert from "node:assert/strict";
import { page, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("keymap-", 3);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "keys", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(400);
const key = async (k) => { await page.keyboard.press(k); await settle(250); };

await step("in a part, a key of the assembly says what it does there", async () => {
  await key("a");
  assert.match(await page.textContent("#toast"), /A in an assembly: Mate/);
  await key("d");
  assert.match(await page.textContent("#toast"), /D in an assembly: One more of the selected part/);
});

await step("G moves in both: in a part it starts Move/Copy, and Esc takes the new feature back", async () => {
  const n = await page.evaluate(() => window.mill.state.doc.features.length);
  await page.mouse.click(700, 500); await settle(100); // focus off any field
  await key("g");
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.at(-1).type), "move");
  await page.evaluate(() => document.activeElement?.blur()); await settle(50);
  await key("Escape");
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.length), n);
  const e = await page.evaluate(() => Object.fromEntries(window.mill.palette.entries().filter((x) => x.keys && x.keys.length <= 2).map((x) => [x.label, x.keys])));
  assert.equal(e["Move/Copy bodies"], "G"); assert.equal(e.Section, "X"); assert.equal(e.Render, "⇧R");
});

await step("in an assembly, a key of the part says what it does there; G is Move", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 1, null, { timeout: 30000 }); await settle(500);
  await key("e");
  assert.match(await page.textContent("#toast"), /E in a part: Extrude/);
  const e = await page.evaluate(() => Object.fromEntries(window.mill.palette.entries().filter((x) => x.keys).map((x) => [x.label, x.keys])));
  assert.equal(e.Move, "G"); assert.equal(e.Mate, "A"); assert.equal(e.Section, "X");
});

await finish();
