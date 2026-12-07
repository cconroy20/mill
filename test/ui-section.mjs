// Section view: the cut hides one side, the cap fills the cut face in the flat color of the part, and picking ignores hidden geometry.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-section-${name.replace(/\W+/g, "_")}`); }
};
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
// A 80 x 50 x 30 block with a 20 mm through hole along z at the origin.
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "section", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }, { type: "circle", x: 0, y: 0, r: 10 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 30, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(500);
await page.evaluate(() => window.mill.viewer.setFurniture(false));

// Color at a world point, and whether anything is drawn there.
const at = (w) => page.evaluate((w) => { const v = window.mill.viewer; const { width, data } = v.readPixels(); const dpr = width / v.dom.clientWidth; const p = v.project(w); const i = (Math.round(p[1] * dpr) * width + Math.round(p[0] * dpr)) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; }, w);
// The cut face is drawn flat in the color of the part: the plain part color here (read from the cap once the section is on).
let CAP = null;
const capColor = () => page.evaluate(() => { const h = window.mill.viewer.capMesh.material.color.getHex(); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; });
const isCap = (c) => c[3] > 200 && Math.abs(c[0] - CAP[0]) < 6 && Math.abs(c[1] - CAP[1]) < 6 && Math.abs(c[2] - CAP[2]) < 6;

await step("cut normal to y through the hole", async () => {
  await page.click("#sectionbtn"); await settle(200);
  await page.evaluate(() => window.mill.section.set({ axis: "y", offset: 0, flip: true }));
  await page.evaluate(() => window.mill.viewer.view("front", false)); await settle(300);
  await shot("section-1-front");
  CAP = await capColor();
  assert.deepEqual(CAP, [0xd3, 0xda, 0xe2], "the cut face is in the color of the part");
  // Front view looks along +y; with flip the kept side is y > 0, so the cut face at y = 0 faces the viewer.
  assert.ok(isCap(await at([-25, 0, 15])), "solid left of the hole is capped");
  assert.ok(isCap(await at([25, 0, 15])), "solid right of the hole is capped");
  const hole = await at([0, 0, 15]);
  assert.ok(!isCap(hole) && hole[3] > 200, `the hole shows the far wall, not a cap: ${hole}`);
  const outside = await at([60, 0, 15]);
  assert.ok(outside[3] < 50, `nothing is drawn outside the part: ${outside}`);
});

await step("slider and number field move the plane", async () => {
  await page.fill("#sectionvalue", "20"); await page.press("#sectionvalue", "Enter"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.section.get().offset), 20);
  assert.ok(isCap(await at([0, 20, 15])), "past the hole the whole cut face is solid");
  await page.evaluate(() => window.mill.section.set({ offset: 40 })); await settle(200);
  const c = await at([0, 40, 15]);
  assert.ok(c[3] < 50, `plane beyond the part leaves nothing: ${c}`);
});

await step("picking ignores the hidden half", async () => {
  await page.evaluate(() => { window.mill.section.set({ axis: "z", offset: 15, flip: false }); window.mill.viewer.view("top", false); });
  await settle(300);
  await shot("section-2-top");
  const hit = await page.evaluate(() => { const v = window.mill.viewer; const r = v.dom.getBoundingClientRect(); const p = v.project([30, 0, 15]); const k = v.pick(r.left + p[0], r.top + p[1], { faces: true }); return k ? { kind: k.kind, z: k.point[2] } : null; });
  // The top face at z = 30 is cut away; the pick lands on nothing above z = 15.
  assert.ok(!hit || hit.z <= 15 + 1e-6, `picked hidden geometry: ${JSON.stringify(hit)}`);
  assert.ok(isCap(await at([30, 0, 15])), "cap seen from above");
});

await step("iso view and closing the section", async () => {
  await page.evaluate(() => { window.mill.section.set({ axis: "x", offset: 0, flip: false }); window.mill.viewer.view("iso", false); });
  await settle(300); await shot("section-3-iso");
  await page.click("#sectionpanel > button:last-child"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.section.get()), null);
  assert.equal(await page.locator("#sectionpanel").count(), 0);
  const c = await at([30, -25, 15]);
  assert.ok(c[3] > 200, "the whole part is back");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
