// A variable-radius fillet: make a fillet variable, pick a vertex mark, set its radius, then undo.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-varfillet-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

const base = { format: "mill-part", version: 1, name: "block", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 10, op: "add" },
] };

let flat = 0;
await step("a fillet on one edge starts constant", async () => {
  await page.evaluate((doc) => window.mill.setDocument(doc), base); await waitBuild();
  await page.evaluate(() => {
    const m = window.mill;
    const r = m.state.result;
    const yMax = Math.max(...r.edges.map((e) => e.m[1]));
    const e = r.edges.find((q) => q.type === "LINE" && Math.abs(q.d[0]) > 0.9 && Math.abs(q.m[1] - yMax) < 1e-6 && Math.abs(q.m[2] - 10) < 1e-6);
    const doc = JSON.parse(JSON.stringify(m.state.doc));
    doc.features.push({ id: "f", type: "fillet", name: "Fillet 1", radius: 2, edges: [{ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj }] });
    m.setDocument(doc);
  });
  await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("f")); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  flat = await st("s.result.volume");
});

await step("Variable shows a mark at each end of the edge with its radius", async () => {
  await page.locator('#inspector .seg button', { hasText: "Variable" }).click(); await waitBuild();
  assert.equal(await st("!!s.doc.features[2].variable"), true);
  assert.equal(await page.locator("#ov-handle .fmark").count(), 2);
  assert.match(await page.locator("#ov-handle .fmark").first().textContent(), /2/);
  assert.equal(await page.locator('#inspector .seg button', { hasText: "Smooth" }).count(), 1);
  assert.ok(Math.abs((await st("s.result.volume")) - flat) < 1e-9, "no vertex has a radius of its own yet");
});

await step("a vertex radius changes the volume, and undo puts it back", async () => {
  // The marks are redrawn with the view, so the click goes to where the first one is.
  // (one of the two can lie under the panel)
  const at = await page.evaluate(() => {
    for (const c of document.querySelectorAll("#ov-handle .fmark circle:first-of-type")) {
      const b = c.getBoundingClientRect();
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      if (top?.closest("#ov-handle")) return [b.x + b.width / 2, b.y + b.height / 2];
    }
    return null;
  });
  assert.ok(at, "a mark is in the clear");
  await page.mouse.click(at[0], at[1]); await settle(300);
  const field = page.locator('#inspector input[data-key="vertex-radius"]');
  await field.fill("5"); await field.press("Enter"); await waitBuild();
  assert.equal(await st("s.doc.features[2].variable.points.length"), 1);
  assert.equal(await st("s.doc.features[2].variable.points[0].radius"), 5);
  const v = await st("s.result.volume");
  assert.ok(v < flat - 1, `volume ${flat} -> ${v}`);
  await shot("varfillet-1");
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.features[2].variable.points.length"), 0);
  assert.ok(Math.abs((await st("s.result.volume")) - flat) < 1e-9);
});

await step("Straight is a choice of the transition", async () => {
  await page.locator('#inspector .seg button', { hasText: "Straight" }).click(); await settle(200);
  assert.equal(await st("s.doc.features[2].variable.transition"), "straight");
  await page.locator('#inspector .seg button', { hasText: "Constant" }).click(); await waitBuild();
  assert.equal(await st("s.doc.features[2].variable"), undefined);
  assert.equal(await page.locator("#ov-handle .fmark").count(), 0);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
