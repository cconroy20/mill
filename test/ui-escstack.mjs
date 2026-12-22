// One Esc stack: Esc closes the panel, tool or mode opened last, in a part and in an assembly alike.
import assert from "node:assert/strict";
import { page, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("escstack-", 12);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "esc", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(400);
const order = () => page.evaluate(() => window.mill.esc.order().filter((x) => x !== "tour"));
const esc = async () => { await page.keyboard.press("Escape"); await settle(200); };
const key = async (k) => { await page.keyboard.press(k); await settle(250); };

await step("in a part, panels close newest first, whatever the kind; Render stays on", async () => {
  await key("x"); await key("Shift+R"); await key("m");
  assert.deepEqual((await order()).slice(0, 2), ["measure", "section"]);
  await esc();
  assert.equal(await page.evaluate(() => window.mill.measure.active()), false);
  assert.deepEqual(await order(), ["section"]);
  await esc();
  assert.deepEqual(await order(), []);
  await esc();
  assert.equal(await page.evaluate(() => window.mill.viewer.quickRender), true, "Esc leaves Render on");
  await key("Shift+R");
  assert.equal(await page.evaluate(() => window.mill.viewer.quickRender), false);
});

await step("the opposite order closes in the opposite order", async () => {
  await key("m"); await key("x");
  assert.deepEqual((await order()).slice(0, 2), ["section", "measure"]);
  await esc();
  assert.deepEqual(await order(), ["measure"]);
  await esc();
  assert.deepEqual(await order(), []);
});

await step("a tool started after Section is canceled first; the selection it leaves goes next; Section last", async () => {
  await key("x");
  await page.evaluate(() => window.mill.runCommand("view", "params")); // something harmless between
  await key("f"); // Fillet waits for edges
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "pickRefs");
  assert.equal((await order())[0], "part-mode");
  await esc();
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
  assert.ok((await order()).includes("section"));
  while ((await order())[0] !== "section" && (await order()).length) await esc();
  await esc();
  assert.deepEqual(await order(), []);
});

await step("in an assembly: a part selected after Section is dropped first, then Section, then Analyze", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 1, null, { timeout: 30000 }); await settle(500);
  await page.evaluate(() => window.mill.asm.select(null)); await settle(100);
  // Analyze opens once its panel is built; Section waits for it, so that the two are stamped in the order pressed.
  await key("n");
  await page.waitForFunction(() => window.mill.esc.order().includes("analyze"), null, { timeout: 10000 });
  await key("x");
  await page.evaluate(() => window.mill.asm.select(window.mill.asm.asm.instances[0].id)); await settle(200);
  assert.deepEqual((await order()).slice(0, 3), ["asm-selection", "section", "analyze"]);
  await esc(); assert.equal(await page.evaluate(() => window.mill.asm.selected), null);
  await esc(); assert.deepEqual(await order(), ["analyze"]);
  await esc(); assert.deepEqual(await order(), []);
});

await finish();
