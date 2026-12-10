// The button at the top of the feature list folds the left panel to a small square at the upper left, so the view gets the room.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-leftfold-${name.replace(/\W+/g, "_")}`); }
};
const width = (id) => page.evaluate((i) => document.getElementById(i).getBoundingClientRect().width, id);
const folded = () => page.evaluate(() => document.getElementById("app").classList.contains("leftfolded"));

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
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

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
