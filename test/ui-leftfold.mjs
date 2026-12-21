// The button at the top of the feature list folds the left panel to a small square at the upper left, so the view gets the room.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("leftfold-", 8);
const width = (id) => page.evaluate((i) => document.getElementById(i).getBoundingClientRect().width, id);
const folded = () => page.evaluate(() => document.getElementById("app").classList.contains("leftfolded"));

await boot();
await settle(500);
const open = { left: await width("left"), view: await width("viewport") };

await step("the button folds the panel to a small square at the upper left and the view takes the whole width", async () => {
  assert.equal(await page.getAttribute("#leftfold", "title"), "Hide the feature list");
  await page.click("#leftfold"); await settle(400);
  assert.equal(await folded(), true);
  const sq = await page.evaluate(() => document.getElementById("left").getBoundingClientRect().toJSON());
  assert.ok(sq.width < 50 && sq.height < 50, `the square is ${sq.width} x ${sq.height} px`);
  const vp = await page.evaluate(() => document.getElementById("viewport").getBoundingClientRect().toJSON());
  assert.ok(vp.left < 2 && vp.top >= sq.bottom, `the view starts at the left edge, below the square (${JSON.stringify(vp)})`);
  assert.ok(await width("viewport") > open.view + 200, "the view is wider");
  assert.equal(await page.locator("#tree").isVisible(), false);
  assert.equal(await page.locator("#docname").isVisible(), false);
  assert.equal(await page.locator("#leftfold").isVisible(), true);
  assert.equal(await page.getAttribute("#leftfold", "title"), "Show the feature list");
  // The view draws at its new size.
  const canvas = await page.evaluate(() => document.querySelector("#viewport canvas").getBoundingClientRect().width);
  assert.ok(Math.abs(canvas - await width("viewport")) < 2, "the canvas fills the view");
  await shot("leftfold-1-folded");
});

await step("the panel stays folded after a reload", async () => {
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
  await settle(400);
  assert.equal(await folded(), true);
});

await step("the button opens the panel again", async () => {
  await page.click("#leftfold"); await settle(400);
  assert.equal(await folded(), false);
  assert.ok(Math.abs(await width("left") - open.left) < 1);
  assert.equal(await page.locator("#tree").isVisible(), true);
  assert.equal(await page.getAttribute("#leftfold", "title"), "Hide the feature list");
  // The part name and the button do not overlap.
  const [d, b] = await page.evaluate(() => ["docname", "leftfold"].map((i) => document.getElementById(i).getBoundingClientRect().right));
  assert.ok(d <= b - 26, "the name ends before the button");
  await shot("leftfold-2-open");
});

await step("the tutorial opens a folded panel, since its steps point at the feature list", async () => {
  await page.click("#leftfold"); await settle(200);
  await page.evaluate(() => window.mill.runCommand("tutorial"));
  await settle(800);
  assert.equal(await folded(), false);
});

await step("a drag on the right edge makes the panel wider, and the view narrower", async () => {
  await page.keyboard.press("Escape"); await settle(300);
  const r = await page.evaluate(() => document.getElementById("leftgrip").getBoundingClientRect().toJSON());
  const y = r.top + r.height / 2;
  await page.mouse.move(r.left + 3, y);
  await page.mouse.down();
  await page.mouse.move(r.left + 63, y, { steps: 6 });
  await page.mouse.up(); await settle(400);
  assert.ok(Math.abs(await width("left") - (open.left + 60)) < 2, `the panel is ${await width("left")} px`);
  assert.ok(Math.abs(await width("viewport") - (open.view - 60)) < 2, "the view gives up the room");
  const canvas = await page.evaluate(() => document.querySelector("#viewport canvas").getBoundingClientRect().width);
  assert.ok(Math.abs(canvas - await width("viewport")) < 2, "the canvas fills the view");
  await shot("leftfold-3-wider");
});

await step("the panel keeps its width after a reload, and does not go below its least width", async () => {
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
  await settle(400);
  assert.ok(Math.abs(await width("left") - (open.left + 60)) < 2);
  const r = await page.evaluate(() => document.getElementById("leftgrip").getBoundingClientRect().toJSON());
  await page.mouse.move(r.left + 3, 300);
  await page.mouse.down();
  await page.mouse.move(r.left - 400, 300, { steps: 6 });
  await page.mouse.up(); await settle(300);
  assert.ok(Math.abs(await width("left") - 170) < 2, `the panel is ${await width("left")} px`);
});

await step("a double click on the edge goes back to the width it starts at", async () => {
  await page.dblclick("#leftgrip"); await settle(300);
  assert.ok(Math.abs(await width("left") - open.left) < 1);
});

await finish();
