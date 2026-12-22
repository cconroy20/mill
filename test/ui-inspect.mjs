// The tools that look at the model share keys and a place on screen: M Measure, X Section, N Analyze, Shift+R Render;
// Esc closes Section; a tool key during an open step says why it waits. The panels of Measure and 3D Print stand at the
// right, clear of the Claude button, and Measure shows only the rows that carry a number.
import assert from "node:assert/strict";
import { page, shot, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("inspect-", 6);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "inspect", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(500);
const rect = (sel) => page.evaluate((s) => document.querySelector(s)?.getBoundingClientRect().toJSON() ?? null, sel);
const px = (w) => page.evaluate((w) => { const v = window.mill.viewer; const r = v.dom.getBoundingClientRect(); const p = v.project(w); return [r.left + p[0], r.top + p[1]]; }, w);
const clickAt = async (w) => { const [x, y] = await px(w); await page.mouse.move(x, y); await settle(60); await page.mouse.click(x, y); await settle(250); };

await step("X turns Section on and off; Esc closes it once nothing else is open", async () => {
  await page.keyboard.press("x"); await settle(250);
  assert.ok(await page.evaluate(() => !!window.mill.section.get()));
  await page.keyboard.press("x"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.section.get()), null);
  await page.keyboard.press("x"); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.section.get()), null);
});

await step("Shift+R turns the Render view on and off", async () => {
  await page.keyboard.press("Shift+R"); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.viewer.quickRender), true);
  await page.keyboard.press("Shift+R"); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.viewer.quickRender), false);
});

await step("a tool key during an open step says why nothing happens", async () => {
  await page.keyboard.press("s"); await settle(200); // the Profile tool asks for a plane
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "pickPlane");
  await page.keyboard.press("m"); await settle(150);
  assert.match(await page.textContent("#toast"), /Finish or cancel the current step first/);
  await page.keyboard.press("Escape"); await settle(200);
});

await step("Measure stands at the right, where the inspector is hidden, and shows only rows with a number", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature("e1")); await settle(300);
  assert.ok(await page.locator("#inspector").isVisible());
  await page.keyboard.press("m"); await settle(200);
  const mp = await rect("#measurepanel");
  const vp = await rect("#viewport");
  assert.ok(vp.right - mp.right < 20, "the panel is at the right edge of the view");
  assert.equal(await page.locator("#inspector").isVisible(), false, "the inspector gives way");
  // Two parallel side faces, 60 apart along x: no zero ΔY or ΔZ rows, the relation beside the angle.
  const ids = await page.evaluate(() => window.mill.state.result.faces.filter((f) => f.planar && Math.abs(f.n[0]) > 0.99).map((f) => f.id));
  for (const id of ids) await page.evaluate((id) => window.mill.measure.pick({ kind: "face", id }), id);
  await page.waitForFunction(() => window.mill.measure.result().rows.length > 0, null, { timeout: 15000 });
  const labels = await page.locator("#measurepanel .mval").evaluateAll((els) => els.map((e) => e.dataset.label));
  assert.ok(labels.includes("distance") && labels.includes("ΔX") && !labels.includes("ΔY") && !labels.includes("ΔZ") && !labels.includes("relation"), labels.join(","));
  assert.match(await page.locator('#measurepanel .mval[data-label="angle"]').innerText(), /0°, parallel/);
  assert.equal(await page.locator("#measurepanel .mtitle").innerText(), "Measure");
  await shot("inspect-1-measure");
});

await step("each ruler and grid can be taken away by itself", async () => {
  await page.click('#measurepanel .mmode [data-mode="ruler"]');
  await clickAt([-30, -20, 20]); await clickAt([30, -20, 20]);
  await clickAt([-30, 20, 20]); await clickAt([30, 20, 20]);
  assert.equal(await page.locator("#measurepanel [data-aid]").count(), 2);
  await page.locator('#measurepanel [data-aid="0"] .maidx').click(); await settle(150);
  const aids = await page.evaluate(() => JSON.parse(JSON.stringify(window.mill.measure.aids())));
  assert.equal(aids.length, 1);
  assert.deepEqual(aids[0].a, [-30, 20, 20], "the second ruler stays");
  await page.keyboard.press("Escape"); await settle(200);
  assert.ok(await page.locator("#inspector").isVisible(), "the inspector comes back");
});

await step("the 3D Print panel ends above the Claude button", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature(null)); await settle(200);
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(600);
  const pp = await rect("#printpanel");
  const cb = await rect("#assistwrap");
  assert.ok(pp.bottom <= cb.top + 1, `panel bottom ${pp.bottom}, button top ${cb.top}`);
});

await finish();
