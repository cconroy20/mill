// The Inertia disclosure of the part panel: the tensor and the principal moments in kg·mm² or lb·in².
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("massprops-");
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const doc = { format: "mill-part", version: 1, name: "mass", units: "mm", material: { name: "Custom", density: 7.85 }, features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 50, h: 20 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 10, op: "add" },
] };

await boot();
await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();

await step("a part with a material shows the inertia in kg·mm²", async () => {
  await page.locator("#partinfo details.massprops summary").click();
  const text = await page.textContent("#partinfo details.massprops");
  assert.match(text, /kg·mm²/);
  // Box 50 x 20 x 10 mm of 7.85 g/cm³: mass 0.0785 kg, Ixx = m (b² + c²) / 12 = 3.271 kg·mm².
  assert.match(text, /3\.27\d/);
  assert.match(text, /Principal moments/);
  await shot("massprops-mm");
});

await step("inches give lb·in²", async () => {
  await page.click('#unitseg [data-unit="in"]'); await waitBuild();
  await page.locator("#partinfo details.massprops summary").click();
  const text = await page.textContent("#partinfo details.massprops");
  assert.match(text, /lb·in²/);
  // 3.2708 kg·mm² = 3.2708 * 2.20462 / 645.16 lb·in² = 0.01118.
  assert.match(text, /0\.01117|0\.01118/);
});

await step("the part number, description and vendor are typed in the part panel and undone", async () => {
  const props = page.locator("#partinfo details.partprops");
  await props.locator("summary").click();
  const type = async (key, text) => { const f = page.locator(`#partinfo input[data-key="${key}"]`); await f.fill(text); await f.press("Enter"); await waitBuild(); };
  await type("part-number", "BR-104");
  await type("part-description", "Base plate");
  await type("part-vendor", "Misumi");
  const got = await page.evaluate(() => { const d = window.mill.state.doc; return [d.drawing?.number, d.description, d.vendor]; });
  assert.deepEqual(got, ["BR-104", "Base plate", "Misumi"]);
  assert.ok(await props.evaluate((d) => d.open), "the disclosure stays open over the redraw");
  assert.match(await props.locator("summary").textContent(), /Part number BR-104/);
  await shot("massprops-partprops");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Meta+z"); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.vendor), undefined);
  assert.equal(await page.evaluate(() => window.mill.state.doc.description), "Base plate");
});

await finish();
