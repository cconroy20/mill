// The mm / in switch in the top bar: every length shown converts, typed numbers are read in the display unit,
// and the part itself stays the same.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-units-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const type = async (sel, text) => { await page.locator(sel).click(); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await waitBuild(); };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `expected ${b}, got ${a}`);
const doc = { format: "mill-part", version: 1, name: "units", units: "mm", features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 50.8, h: 25.4 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12.7, op: "add" },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();

await step("switching to inches converts the size readout and the fields", async () => {
  assert.match(await page.textContent("#partinfo"), /50\.8 × 25\.4 × 12\.7\s*mm/);
  await page.click('#unitseg [data-unit="in"]'); await waitBuild();
  assert.equal(await st("s.doc.units"), "in");
  assert.match(await page.textContent("#partinfo"), /2 × 1 × 0\.5\s*in/);
  assert.match(await page.textContent("#partinfo"), /in³/);
  await page.evaluate(() => window.mill.actions.selectFeature("e1")); await waitBuild();
  assert.equal(await page.inputValue('#inspector [data-key="distance"]'), "0.5");
  assert.equal(await page.locator('#inspector .field:has([data-key="distance"]) .unit').textContent(), "in");
  near(await st("s.doc.features[1].distance"), 12.7);
  await shot("units-1-inch");
});

await step("a bare number typed in inches is inches; mm and a parameter name are taken as written", async () => {
  await type('#inspector [data-key="distance"]', "0.75");
  near(await st("s.doc.features[1].distance"), 19.05);
  await type('#inspector [data-key="distance"]', "10 mm");
  near(await st("s.doc.features[1].distance"), 10);
  assert.equal(await page.inputValue('#inspector [data-key="distance"]'), "0.3937");
});

await step("sketch labels and the sketch panel use inches", async () => {
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await page.click('.dp-shape[data-shape="0"]'); await settle(200);
  assert.equal(await page.inputValue('#inspector input[data-key="w"]'), "2");
  await type('#inspector input[data-key="w"]', "3");
  near(await st("m.sketcher.profiles[0].w"), 76.2);
  const labels = await page.evaluate(() => [...document.querySelectorAll("svg text")].map((t) => t.textContent).join("|"));
  assert.ok(/(^|\|)3(\||$)/.test(labels), `labels: ${labels.slice(0, 200)}`);
  await shot("units-2-sketch");
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
});

await step("the unit is saved with the part, and mm brings the numbers back", async () => {
  await settle(600);
  await page.reload(); await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 }); await waitBuild();
  assert.equal(await st("s.doc.units"), "in");
  assert.ok(await page.locator('#unitseg [data-unit="in"].on').count());
  await page.click('#unitseg [data-unit="mm"]'); await waitBuild();
  assert.match(await page.textContent("#partinfo"), /76\.2 × 25\.4 × 10\s*mm/);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
