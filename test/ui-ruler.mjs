// Rulers and grids of the Measure tool: a ruler laid by two clicks (a corner taken exactly), a grid laid on a flat
// face with its spacing set in the panel, both kept when the tool closes, and cleared by the panel's button.
import assert from "node:assert/strict";
import { page, shot, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("ruler-", 8);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
// A 60 x 40 x 20 block, z 0 to 20, centered on the origin.
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "ruler", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(500);
await page.evaluate(() => window.mill.viewer.setFurniture(false));
const px = (w) => page.evaluate((w) => { const v = window.mill.viewer; const r = v.dom.getBoundingClientRect(); const p = v.project(w); return [r.left + p[0], r.top + p[1]]; }, w);
const clickAt = async (w) => { const [x, y] = await px(w); await page.mouse.move(x, y); await settle(80); await page.mouse.click(x, y); await settle(250); };
const aids = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.measure.aids())));

await step("the Ruler mode lays a ruler between two corners, marked off and labeled with its length", async () => {
  await page.keyboard.press("m"); await settle(200);
  await page.click('#measurepanel .mmode [data-mode="ruler"]'); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.measure.mode()), "ruler");
  assert.match(await page.textContent("#hint"), /Ruler: click where a ruler starts/);
  await clickAt([-30, -20, 20]);
  assert.match(await page.textContent("#hint"), /click where the ruler ends/);
  // While the second end is chosen, a ruler follows the pointer.
  const [x, y] = await px([0, -20, 20]); await page.mouse.move(x, y); await settle(120);
  assert.equal(await page.locator("#measure-overlay .mruler.live").count(), 1);
  await clickAt([30, -20, 20]);
  const a = await aids();
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].a, [-30, -20, 20]);
  assert.deepEqual(a[0].b, [30, -20, 20]);
  assert.match(await page.locator("#measurepanel").innerText(), /60 mm/);
  assert.ok(await page.locator("#measure-overlay .mruler .rtick").count() >= 6, "the ruler has marks");
  await shot("ruler-1-ruler");
});

await step("Esc drops a ruler half laid, and a second Esc leaves the tool", async () => {
  await clickAt([-30, 20, 20]);
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.measure.active()), true);
  assert.equal((await aids()).length, 1);
  assert.match(await page.textContent("#hint"), /click where a ruler starts/);
});

await step("the Grid mode lays a grid on a flat face, its lines through the point clicked; the spacing is set in the panel", async () => {
  await page.click('#measurepanel .mmode [data-mode="grid"]'); await settle(150);
  await clickAt([5, 3, 20]);
  let g = (await aids()).find((x) => x.kind === "grid");
  assert.ok(g, "a grid is laid");
  assert.ok(Math.abs(g.o[0] - 5) < 0.05 && Math.abs(g.o[1] - 3) < 0.05 && Math.abs(g.o[2] - 20) < 1e-6, `the grid goes through the point clicked: ${g.o}`);
  assert.ok(Math.abs(Math.abs(g.u[0]) - 1) < 1e-9 && Math.abs(Math.abs(g.v[1]) - 1) < 1e-9, "the lines run along X and Y on the top face");
  assert.equal(g.step, 5, "a round spacing for a 60 mm face");
  assert.ok(g.lo[0] <= -35 - 5 + 1e-9 && g.hi[0] >= 25 + 5 - 1e-9, "the grid covers the face and a step more");
  await page.fill('#measurepanel [data-key="grid-step"]', "2"); await page.press('#measurepanel [data-key="grid-step"]', "Enter"); await settle(150);
  g = (await aids()).find((x) => x.kind === "grid");
  assert.equal(g.step, 2);
  assert.ok(await page.locator("#measure-overlay .mgrid line").count() > 40);
  await shot("ruler-2-grid");
});

await step("a side face takes a grid too, standing up", async () => {
  await clickAt([0, -20, 10]);
  const gs = (await aids()).filter((x) => x.kind === "grid");
  assert.equal(gs.length, 2);
  assert.ok(Math.abs(Math.abs(gs[1].v[2]) - 1) < 1e-9, "one set of lines runs up the face");
});

await step("rulers and grids stay when the tool closes, follow the view, and the panel's button clears them", async () => {
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.measure.active()), false);
  assert.equal(await page.locator("#measure-overlay .mruler").count(), 1);
  const before = await page.locator("#measure-overlay .rline").getAttribute("x1");
  await page.evaluate(() => window.mill.viewer.view("top", false)); await settle(300);
  assert.notEqual(await page.locator("#measure-overlay .rline").getAttribute("x1"), before, "the ruler is drawn again for the new view");
  await shot("ruler-3-top");
  await page.keyboard.press("m"); await settle(150);
  await page.click('#measurepanel [data-key="clear-aids"]'); await settle(150);
  assert.equal((await aids()).length, 0);
  assert.equal(await page.locator("#measure-overlay .mgrid").count(), 0);
});

await step("in inches the ruler reads in inches", async () => {
  await page.evaluate(() => window.mill.runCommand("units", "in")); await settle(150);
  await page.click('#measurepanel .mmode [data-mode="ruler"]'); await settle(100);
  await clickAt([-30, -20, 20]);
  await clickAt([30, -20, 20]);
  assert.match(await page.locator("#measurepanel").innerText(), /2\.3622 in/, JSON.stringify({ aids: await aids(), mode: await page.evaluate(() => window.mill.measure.mode()) }));
  await page.evaluate(() => window.mill.runCommand("units", "mm"));
});

await finish();
