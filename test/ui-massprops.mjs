// The Inertia disclosure of the part panel: the tensor and the principal moments in kg·mm² or lb·in².
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-massprops-${name.replace(/\W+/g, "_")}`); }
};
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const doc = { format: "mill-part", version: 1, name: "mass", units: "mm", material: { name: "Custom", density: 7.85 }, features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 50, h: 20 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 10, op: "add" },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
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

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
