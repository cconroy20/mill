// Text in a profile: the Text tool puts a line of text where it is clicked with the words selected in the panel, the
// letters are drawn in the sketch and picked anywhere in their box, and a cut engraves them into the face.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";
import { profileArea } from "../src/model.ts";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-text-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const worldPt = async (w) => page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, w);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(150); };
const key = async (k) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(k); await settle(80); };
const typeIn = async (k, v) => { const f = page.locator(`#inspector input[data-key="${k}"]`); await f.fill(String(v)); await f.press("Enter"); await settle(150); };
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const XY = { kind: "base", name: "XY" };
// A plate 60 x 30 x 5 (volume 9000) centered on the origin.
const doc = [
  { id: "s1", type: "sketch", name: "Profile 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 30 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 5, op: "add" },
];

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "plate", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await quiet();

await step("Cut, a click on the top face, then the Text tool and a click put a line of text there", async () => {
  await key("c");
  await click(await worldPt([20, 10, 5]));
  await quiet();
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await page.locator('#banner [title^="Text (W)"], [title^="Text (W)"]').count() > 0, true, "the banner has a Text tool");
  await key("w");
  assert.equal(await st("m.sketcher.tool"), "text");
  await click(await worldPt([0, 0, 5]));
  assert.equal(await st("m.sketcher.profiles.length"), 1);
  assert.equal(await st("m.sketcher.profiles[0].type"), "text");
  assert.equal(await st("document.activeElement?.dataset.key"), "text", "the words are ready to type over");
});

await step("typing replaces the words; the height is set in the panel", async () => {
  await page.keyboard.type("MILL");
  await page.keyboard.press("Enter"); await settle(200);
  assert.equal(await st("m.sketcher.profiles[0].text"), "MILL");
  await typeIn("size", 8);
  await typeIn("x", 0); await typeIn("y", 0);
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.size, 8);
  assert.ok(await page.locator("#sketch-svg path, svg path").count() > 0);
  await shot("text-1-sketch");
});

await step("the text is picked by a click inside the box round the letters", async () => {
  await key("Escape"); // the select tool
  await key("Escape"); // nothing selected
  await st("(m.sketcher.selected = null, m.sketcher.render(), 0)");
  // Just above the baseline, between the two L's: inside the box, on no letter.
  const box = await st("m.sketcher.profiles[0]");
  await click(await worldPt([box.x + 0.2, box.y - box.size * 0.3, 5]));
  assert.equal(await st("m.sketcher.selected"), 0);
});

await step("Enter finishes, and a cut 0.5 deep engraves the letters", async () => {
  const p = await st("m.sketcher.profiles[0]");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Enter");
  await quiet();
  assert.equal(await st("s.mode.kind"), "idle");
  const f = page.locator('#inspector input[data-key="distance"]');
  await f.fill("0.5"); await f.press("Enter");
  await quiet();
  const cut = await st("s.doc.features.find((f) => f.type === 'extrude' && f.op === 'cut')");
  assert.ok(cut, "a cut feature");
  assert.equal(cut.distance, 0.5);
  const want = 9000 - profileArea(p) * 0.5;
  const got = await st("s.result.volume");
  assert.ok(Math.abs(got - want) < 0.01 * profileArea(p) * 0.5 + 1e-6, `volume ${got}, want ${want}`);
  assert.deepEqual(await st("s.result.errors"), {});
  await page.evaluate(() => window.mill.viewer.view("top")); await quiet();
  await shot("text-2-engraved");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
