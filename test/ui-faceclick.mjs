// A click on a face of the part opens the feature that made the face, ready to edit.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-faceclick-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
// A screen point where the face under the cursor has a name that starts with the given text.
const find = (start, pts) => page.evaluate(([start, pts]) => {
  const m = window.mill; const r = m.viewer.dom.getBoundingClientRect();
  for (const w of pts) {
    const q = m.viewer.project(w); const x = r.left + q[0]; const y = r.top + q[1]; if (x > window.innerWidth - 340 || x < 460) continue;
    const p = m.viewer.pick(x, y, { faces: true, edges: true });
    if (p?.kind === "face" && (m.viewer.faceMeta(p.id)?.name ?? "").startsWith(start)) return [x, y];
  }
  return null;
}, [start, pts]);
const ring = (r, z, cx = 0, cy = 0) => Array.from({ length: 24 }, (_, k) => [cx + r * Math.cos(k * Math.PI / 12), cy + r * Math.sin(k * Math.PI / 12), z]);
// Points on the floor and walls of a slot pocket (side +1 or -1 of the boss).
const slot = (side) => [5, 5.8, 6.6, 7.4].flatMap((z) => [-4, -2, 0, 2, 4].flatMap((y) => [14.05, 15, 16.5, 18, 18.95].map((x) => [side * x, y, z])));
const clickFace = async (start, pts) => { const at = await find(start, pts); assert.ok(at, `a visible point on a face named ${start}*`); await page.mouse.click(at[0], at[1]); await settle(300); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await waitBuild();

await step("a click on the boss wall opens Extrude 2, and a typed height rebuilds the part", async () => {
  assert.equal(await st("s.selFeature"), null);
  await clickFace("ex2.s0", ring(9, 14));
  assert.equal(await st("s.selFeature"), "ex2");
  assert.equal(await st("s.sel.length"), 1);
  assert.match(await page.textContent("#inspector h3"), /Extrude/);
  assert.ok(await page.locator("#tree .row.selected", { hasText: "Extrude 2" }).count());
  const field = page.locator('#inspector input[data-key="distance"]');
  await field.fill("14"); await field.press("Enter"); await waitBuild();
  assert.equal(await st("+(s.result.bbox.max[2] - s.result.bbox.min[2]).toFixed(4)"), 22);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  await shot("faceclick-1-boss");
});

await step("each kind of face leads to its own feature", async () => {
  await clickFace("fl1.", [[28.6, 18.6, 4], [-28.6, -18.6, 4], [28.6, -18.6, 4], [-28.6, 18.6, 4]]);
  assert.equal(await st("s.selFeature"), "fl1");
  await clickFace("ho1.", [[23, -13], [-23, -13], [23, 13], [-23, 13]].flatMap(([x, y]) => [...ring(3.9, 6.5, x, y), ...ring(3.9, 5.5, x, y), ...ring(3.2, 3.6, x, y)]));
  assert.equal(await st("s.selFeature"), "ho1");
  assert.match(await page.textContent("#inspector h3"), /Hole/);
  await clickFace("ex4.", slot(1));
  assert.equal(await st("s.selFeature"), "ex4");
  // The second pocket was made by the pattern.
  await clickFace("ex4.", slot(-1));
  assert.equal(await st("s.selFeature"), "pt1");
  await clickFace("ch1.", ring(8.5, 17.5));
  assert.equal(await st("s.selFeature"), "ch1");
});

await step("a click on empty space closes a feature opened from a face, and leaves one chosen in the list", async () => {
  const r = await page.evaluate(() => { const b = window.mill.viewer.dom.getBoundingClientRect(); return [b.left + b.width / 2, b.top + 30]; });
  await page.mouse.click(r[0], r[1]); await settle(300);
  assert.equal(await st("s.selFeature"), null);
  assert.equal(await st("s.sel.length"), 0);
  await page.locator("#tree .row", { hasText: "Fillet 2" }).click(); await settle(200);
  assert.equal(await st("s.selFeature"), "fl2");
  await page.mouse.click(r[0], r[1]); await settle(300);
  assert.equal(await st("s.selFeature"), "fl2");
});

await step("the Delete key does not delete a feature opened from a face; tools still use the selected face", async () => {
  await clickFace("ex2.s0", ring(9, 14));
  await page.keyboard.press("Delete"); await settle(300);
  assert.equal(await st("s.doc.features.length"), 13);
  await clickFace("ex2.end", ring(7, 18));
  assert.equal(await st("s.selFeature"), "ex2");
  await page.keyboard.press("p"); await waitBuild();
  assert.equal(await st("s.doc.features.at(-1).type"), "pushpull");
});

await step("the ? key shows the shortcuts of the part tools, and Esc closes the sheet", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature(null));
  await page.keyboard.press("?"); await settle(200);
  assert.match(await page.textContent("#help"), /Push\/Pull the selected face/);
  assert.match(await page.textContent("#help"), /Fit the view/);
  await shot("faceclick-2-shortcuts");
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.locator("#help").count(), 0);
  await page.click("#helpbtn"); await settle(200);
  assert.equal(await page.locator("#help").count(), 1);
  await page.click("#helpbtn"); await settle(200);
  assert.equal(await page.locator("#help").count(), 0);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
