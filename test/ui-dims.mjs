// Driving dimensions in the sketcher: place one with the tool, edit a shape, check the neighbor follows.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-dims-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const worldPt = async (w) => page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, w);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(120); };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const typeField = async (key, text) => { await page.click(`input[data-key="${key}"]`); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await settle(150); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);

await step("draw a plate and a hole", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -30, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(150);
  await click(await skPt(-40, -25)); await click(await skPt(40, 25));
  await page.evaluate(() => document.activeElement?.blur()); // the width field takes focus after drawing
  await page.keyboard.press("c");
  const a = await skPt(-20, 0); const b = await skPt(-12, 0);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1]); await page.mouse.up(); await settle(150);
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  near(await st("m.sketcher.profiles[1].x"), -20);
  await page.evaluate(() => document.activeElement?.blur());
});

await step("place a dimension from the plate edge to the hole center", async () => {
  await page.locator('#banner [data-tool="Dimension"]').click();
  assert.equal(await st("m.sketcher.tool"), "dim");
  await page.keyboard.press("Escape"); // back to select
  await page.keyboard.press("d");
  assert.equal(await st("m.sketcher.tool"), "dim");
  await click(await skPt(40, 0));   // right edge of the plate
  await click(await skPt(-20, 0));  // center of the hole
  const above = await skPt(10, 45);
  await page.mouse.move(above[0], above[1]); await settle(100);
  await shot("dims-1-preview");
  await page.mouse.click(above[0], above[1]); await settle(150);
  const val = await page.inputValue(".sk-dimfield");
  near(Number(val), -60);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("-30"); await page.keyboard.press("Enter"); await settle(200);
  const d = await st("m.sketcher.dims");
  assert.equal(d.length, 1);
  assert.equal(d[0].axis, "x");
  near(d[0].value, -30);
  near(await st("m.sketcher.profiles[1].x"), 10);
  await page.keyboard.press("v");
  await shot("dims-2-placed");
});

await step("widening the plate carries the hole along", async () => {
  await click(await skPt(30, 15));
  assert.equal(await st("m.sketcher.selected"), 0);
  await typeField("w", "100");
  near(await st("m.sketcher.profiles[0].w"), 100);
  near(await st("m.sketcher.profiles[1].x"), 20);
  await shot("dims-3-widened");
});

await step("dragging a plate corner moves the hole live", async () => {
  const from = await skPt(50, 25); const to = await skPt(60, 25);
  await page.mouse.move(from[0], from[1]); await page.mouse.down(); await page.mouse.move((from[0] + to[0]) / 2, to[1]); await page.mouse.move(to[0], to[1]);
  near(await st("m.sketcher.profiles[1].x"), 30, 1e-2);
  await page.mouse.up(); await settle(150);
});

await step("undo steps back through the edits and the dimension", async () => {
  await page.keyboard.press("Meta+z"); await settle(100); // the corner drag
  near(await st("m.sketcher.profiles[0].w"), 100);
  near(await st("m.sketcher.profiles[1].x"), 20);
  await page.keyboard.press("Meta+z"); await settle(100); // the width
  near(await st("m.sketcher.profiles[0].w"), 80);
  near(await st("m.sketcher.profiles[1].x"), 10);
  assert.equal(await st("m.sketcher.dims.length"), 1);
  await page.keyboard.press("Meta+z"); await settle(100); // the dimension
  assert.equal(await st("m.sketcher.dims.length"), 0);
  near(await st("m.sketcher.profiles[1].x"), -20);
  await page.keyboard.press("Meta+Shift+z"); await settle(100);
  assert.equal(await st("m.sketcher.dims.length"), 1);
  near(await st("m.sketcher.profiles[1].x"), 10);
});

await step("edit a value by double-click, select and delete a dimension", async () => {
  const box = await page.locator('[data-dim]').first().boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2); await settle(150);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("-1in"); await page.keyboard.press("Enter"); await settle(200);
  near(await st("m.sketcher.dims[0].value"), -25.4);
  near(await st("m.sketcher.profiles[1].x"), 40 - 25.4);
  await page.locator('[data-dim]').first().click(); await settle(100);
  assert.ok(await st("m.sketcher.selectedDim"));
  await shot("dims-4-selected");
  await page.keyboard.press("Delete"); await settle(100);
  assert.equal(await st("m.sketcher.dims.length"), 0);
  await page.keyboard.press("Meta+z"); await settle(100);
  assert.equal(await st("m.sketcher.dims.length"), 1);
});

await step("a conflicting dimension shows in the select color with a message; the hole keeps to the first", async () => {
  await st("(m.sketcher.dims.push({ ...m.sketcher.dims[0], id: 'dx', value: -3 }), m.sketcher.resolve(), m.sketcher.render(), 1)");
  assert.deepEqual(await st("[...m.sketcher.problems.keys()]"), ["dx"]);
  near(await st("m.sketcher.profiles[1].x"), 40 - 25.4);
  const title = await page.locator("[data-dim] title").first().textContent();
  assert.match(title, /conflicts/i);
  await shot("dims-5-conflict");
  await st("(m.sketcher.dims.pop(), m.sketcher.resolve(), m.sketcher.render(), 1)");
});

await step("finishing stores the dimension and the solved positions; editing the sketch restores them", async () => {
  await page.keyboard.press("Enter"); await settle(300);
  assert.equal(await st("s.mode.kind"), "idle");
  const sk = await st("s.doc.features[0]");
  assert.equal(sk.dims.length, 1);
  near(sk.profiles[1].x, sk.profiles[0].x + sk.profiles[0].w / 2 - 25.4);
  await page.waitForFunction(() => window.mill.state.result && !window.mill.viewer.animating, null, { timeout: 15000 });
  await settle(300);
  const vol = await st("s.result.volume");
  near(vol, (80 * 50 - Math.PI * 64) * await st("s.doc.features[1].distance"), 5e-3);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
