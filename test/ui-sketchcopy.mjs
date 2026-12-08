// Copies of a sketch shape from the shape panel: Offset makes a larger copy, Mirror a mirror image in the Y axis or
// in a line clicked in the sketch, and Pattern a row or a fan of copies; one undo takes a whole pattern away.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-sketchcopy-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const worldPt = async (w) => page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, w);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(110); };
const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const key = async (k) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(k); await settle(60); };
const typeIn = async (k, v) => { const f = page.locator(`#inspector input[data-key="${k}"]`); await f.fill(String(v)); await f.press("Enter"); await settle(120); };
const circles = () => st("m.sketcher.profiles.filter((p) => p.type === 'circle').map((p) => [+p.x.toFixed(4), +p.y.toFixed(4), +p.r.toFixed(4)])");
// Select the first shape (a click on the row of a selected shape clears the selection).
const pick0 = async () => { if ((await st("m.sketcher.selected")) !== 0) await page.click('#inspector [data-shape="0"]'); await settle(150); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);
await page.click('[data-tool="Profile"]');
await click(await worldPt([30, -45, 0]));
await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
// A circle of radius 4 at (20, 0), set by its fields.
await key("c");
await page.mouse.move(...(await skPt(20, 0))); await page.mouse.down(); await page.mouse.move(...(await skPt(22, 0)), { steps: 4 }); await page.mouse.move(...(await skPt(24, 0)), { steps: 4 }); await page.mouse.up(); await settle(200);
await typeIn("x", 20); await typeIn("y", 0); await typeIn("r", 4);

await step("Offset adds a copy 2 larger all round about the same center", async () => {
  await key("Escape");
  await pick0();
  await page.click('#inspector .dp-cp:has-text("Offset")'); await settle(150);
  await typeIn("cp-dist", 2);
  await page.click('#inspector [data-key="cp-offset"]'); await settle(200);
  assert.deepEqual(await circles(), [[20, 0, 4], [20, 0, 6]]);
  assert.equal(await st("m.sketcher.selected"), 1);
});

await step("Mirror in the Y axis, and in a centerline clicked in the sketch", async () => {
  await pick0();
  await page.click('#inspector .dp-cp:has-text("Mirror")'); await settle(150);
  await page.click('#inspector [data-key="cp-my"]'); await settle(200);
  assert.deepEqual((await circles())[2], [-20, 0, 4]);
  // A centerline at x = 40.
  await key("Escape"); // nothing selected, so that X turns the mode for new shapes on
  await key("x"); await key("l");
  await click(await skPt(40, -30)); await click(await skPt(40, 30));
  await key("x"); await key("Escape"); await key("Escape");
  await pick0();
  await page.click('#inspector [data-key="cp-mline"]'); await settle(150);
  assert.match(await page.textContent("#hint"), /Click a straight line to mirror the shape in/);
  await page.mouse.move(...(await skPt(40, 12))); await settle(100);
  await shot("sketchcopy-1-pickline");
  await click(await skPt(40, 12));
  assert.deepEqual((await circles())[3], [60, 0, 4]);
  assert.doesNotMatch(await page.textContent("#hint"), /mirror/);
});

await step("Pattern: a row of three, then a fan of three over 90 degrees; one undo takes the fan away", async () => {
  await pick0();
  await page.click('#inspector .dp-cp:has-text("Pattern")'); await settle(150);
  await typeIn("cp-count", 3); await typeIn("cp-dx", 0); await typeIn("cp-dy", 12);
  await page.click('#inspector [data-key="cp-pattern"]'); await settle(200);
  assert.deepEqual((await circles()).slice(4), [[20, 12, 4], [20, 24, 4]]);
  await pick0();
  await page.click('#inspector [data-key="cp-circ"]'); await settle(150);
  await typeIn("cp-angle", 90);
  await page.click('#inspector [data-key="cp-pattern"]'); await settle(200);
  const fan = (await circles()).slice(6);
  near(fan[0][0], 14.1421); near(fan[0][1], 14.1421); near(fan[1][0], 0); near(fan[1][1], 20);
  await shot("sketchcopy-2-pattern");
  const n = await st("m.sketcher.profiles.length");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Meta+z"); await settle(300);
  assert.equal(await st("m.sketcher.profiles.length"), n - 2);
});

await step("Esc while a line is awaited stops waiting and keeps the sketch open", async () => {
  await pick0();
  await page.click('#inspector .dp-cp:has-text("Mirror")'); await settle(150);
  await page.click('#inspector [data-key="cp-mline"]'); await settle(150);
  assert.equal(await st("m.sketcher.wantsLine"), true);
  await key("Escape");
  assert.equal(await st("m.sketcher.wantsLine"), false);
  assert.equal(await st("s.mode.kind"), "sketch");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
