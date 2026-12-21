// The left edge of the inspector: a drag makes the panel wider or narrower, the width is kept, and a double click resets it.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, makeWaitBuild, boot, finish } from "./ui.mjs";

const step = makeStep("inspgrip-", 5);
const XY = { kind: "base", name: "XY" };
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 20, op: "add" },
];
const waitBuild = makeWaitBuild(700);
const rect = (sel) => page.evaluate((s) => document.querySelector(s).getBoundingClientRect().toJSON(), sel);
const select = async () => { await page.evaluate(() => window.mill.actions.selectFeature("e1")); await waitBuild(); await settle(300); };
const dragBy = async (dx) => {
  const g = await rect("#inspgrip");
  const y = g.top + g.height / 2;
  await page.mouse.move(g.left + 3, y);
  await page.mouse.down();
  await page.mouse.move(g.left + 3 + dx, y, { steps: 6 });
  await page.mouse.up(); await settle(300);
};

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "grip", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await waitBuild();

await step("the grip shows only with the inspector, over its left edge", async () => {
  assert.equal(await page.locator("#inspgrip").isVisible(), false);
  await select();
  const i = await rect("#inspector"), g = await rect("#inspgrip");
  assert.equal(Math.round(i.width), 248);
  assert.ok(Math.abs(g.left + 3 - i.left) < 1.5 && g.top >= i.top && g.bottom <= i.bottom, `grip ${JSON.stringify(g)} panel ${JSON.stringify(i)}`);
});

await step("a drag to the left makes the panel wider, with its right edge in place", async () => {
  const before = await rect("#inspector");
  await dragBy(-80);
  const i = await rect("#inspector");
  assert.ok(Math.abs(i.width - 328) < 2, `the panel is ${i.width} px`);
  assert.ok(Math.abs(i.right - before.right) < 1);
  const g = await rect("#inspgrip");
  assert.ok(Math.abs(g.left + 3 - i.left) < 1.5, "the grip follows the edge");
  await shot("inspgrip-1-wider");
});

await step("the width is kept after a reload, and the panel does not go below its least width", async () => {
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "grip", units: "mm", features }); }, doc);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await waitBuild();
  await select();
  assert.ok(Math.abs((await rect("#inspector")).width - 328) < 2);
  await dragBy(400);
  assert.ok(Math.abs((await rect("#inspector")).width - 200) < 2, `the panel is ${(await rect("#inspector")).width} px`);
});

await step("a double click on the edge goes back to the width it starts at", async () => {
  await page.dblclick("#inspgrip"); await settle(300);
  assert.equal(Math.round((await rect("#inspector")).width), 248);
});

await finish();
