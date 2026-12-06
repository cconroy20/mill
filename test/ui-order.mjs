// Feature reordering by dragging tree rows, and the rollback bar.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-order-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
// Block 40 x 40 x 10 (vol 16000), pad 10 x 10 x 20 on top via second sketch (vol 2000), through hole d=10 (cut), fillet-free.
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 10, op: "add" },
  { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e2", type: "extrude", name: "Extrude 2", sketch: "s2", distance: 20, op: "add" },
];
const VOL = 16000 + 2000;
const ids = () => page.evaluate(() => window.mill.state.doc.features.map((f) => f.id).join(","));
const vol = () => page.evaluate(() => window.mill.state.result.volume);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(500); };
const load = async () => {
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "order", units: "mm", features }); }, doc);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await waitBuild();
};
const rowBox = async (id) => page.locator(`.row[data-id="${id}"]`).boundingBox();
const dragTo = async (from, x, y, steps = 8) => { await page.mouse.move(from[0], from[1]); await page.mouse.down(); await page.mouse.move(x, y, { steps }); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await load();

await step("initial volume and order", async () => {
  assert.ok(Math.abs(await vol() - VOL) < 1);
  assert.equal(await ids(), "s1,e1,s2,e2");
});

await step("drag Sketch 2 above Extrude 1: insertion line, new order, same volume", async () => {
  const a = await rowBox("s2"), b = await rowBox("e1");
  await dragTo([a.x + 60, a.y + a.height / 2], b.x + 60, b.y + 4);
  assert.equal(await page.locator(".dropline").count(), 1, "insertion line shown");
  const line = await page.locator(".dropline").boundingBox();
  assert.ok(Math.abs(line.y - b.y) < 6, `line at top of Extrude 1: ${line.y} vs ${b.y}`);
  await shot("order-1-dragging");
  await page.mouse.up(); await waitBuild();
  assert.equal(await ids(), "s1,s2,e1,e2");
  assert.ok(Math.abs(await vol() - VOL) < 1, `volume ${await vol()}`);
  assert.equal(await page.locator(".dropline").count(), 0);
  assert.equal(await page.evaluate(() => window.mill.state.selFeature), null, "drag does not select");
  await shot("order-2-after");
});

await step("undo restores the order in one step", async () => {
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await ids(), "s1,e1,s2,e2");
  await page.evaluate(() => window.mill.actions.redo()); await waitBuild();
  assert.equal(await ids(), "s1,s2,e1,e2");
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await ids(), "s1,e1,s2,e2");
});

await step("a move that breaks a dependency is refused with a toast", async () => {
  const a = await rowBox("e2"), b = await rowBox("s1");
  await dragTo([a.x + 60, a.y + a.height / 2], b.x + 60, b.y + 2);
  assert.ok(await page.locator(".dropline.refused").count() === 1, "refused line style");
  await page.mouse.up(); await settle(300);
  assert.equal(await ids(), "s1,e1,s2,e2");
  assert.ok(await page.evaluate(() => document.getElementById("toast").classList.contains("show")), "toast shown");
  const msg = await page.evaluate(() => document.getElementById("toast").textContent);
  assert.match(msg, /Sketch 2/);
  await shot("order-3-refused");
});

await step("a plain click selects and a double-click still edits the sketch", async () => {
  const a = await rowBox("e1");
  await page.mouse.click(a.x + 60, a.y + a.height / 2); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.state.selFeature), "e1");
  const s = await rowBox("s1");
  await page.mouse.dblclick(s.x + 60, s.y + s.height / 2); await settle(500);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "sketch");
  await page.evaluate(() => window.mill.actions.finishSketch(false)); await settle(500);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
});

await step("rollback bar drag shows the part as of the bar", async () => {
  const bar = await page.locator(".rollbar").boundingBox();
  const y1 = (await rowBox("s2")).y + 2; // slot 2: above Sketch 2
  await dragTo([bar.x + 80, bar.y + bar.height / 2], bar.x + 80, y1, 12);
  await page.mouse.up(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), 2);
  assert.ok(Math.abs(await vol() - 16000) < 1, `rolled-back volume ${await vol()}`);
  assert.equal(await page.locator(".row.rolled").count(), 2);
  assert.equal(await ids(), "s1,e1,s2,e2", "document untouched");
  await shot("order-4-rollback");
});

await step("a new feature at the bar goes in at the bar and the bar moves below it", async () => {
  await page.evaluate(() => window.mill.actions.startSketch({ kind: "base", name: "XY", offset: 10 }, "add"));
  await settle(300);
  await page.evaluate(() => { const sk = window.mill.sketcher; sk.profiles = [{ type: "circle", x: 0, y: 0, r: 5 }]; sk.onChange?.(true); });
  await page.evaluate(() => window.mill.actions.finishSketch(true)); await waitBuild();
  const order = await ids();
  assert.match(order, /^s1,e1,sk_[^,]+,ex_[^,]+,s2,e2$/);
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), 4);
  await shot("order-5-inserted");
});

await step("Show all and double-click return the bar to the end", async () => {
  await page.click(".rbshow"); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), null);
  assert.equal(await page.locator(".row.rolled").count(), 0);
  await page.evaluate(() => window.mill.order.setRollback(1)); await waitBuild();
  assert.equal(await page.locator(".row.rolled").count(), 5);
  await page.locator(".rollbar").dblclick(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), null);
});

await step("opening a document resets the rollback", async () => {
  await page.evaluate(() => window.mill.order.setRollback(1)); await waitBuild();
  await load();
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), null);
  assert.ok(Math.abs(await vol() - VOL) < 1);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
