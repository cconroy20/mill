// Autosave of large documents: a part too big for the quick browser storage still comes back after a restart.
import assert from "node:assert/strict";
import { page, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const plain = url.replace("?empty", "");
const big = (name) => ({ format: "mill-part", version: 1, name, units: "mm", params: [{ name: "t", expr: "5", note: "x".repeat(7_000_000) }], features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" },
] });

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("a small part stays in the quick storage", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "small", units: "mm", features: [] })); await settle(300);
  assert.match(await page.evaluate(() => localStorage.getItem("mill.autosave.v1")), /"name":"small"/);
});

await step("a part of 7 MB is kept in the large storage and comes back after a reload", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), big("heavy")); await settle(500);
  await page.evaluate(() => window.mill.store.settled());
  assert.equal(await page.evaluate(() => localStorage.getItem("mill.autosave.v1")), "@indexeddb");
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  assert.equal(await st("s.doc.name"), "heavy");
  assert.equal(await st("s.doc.params[0].note.length"), 7_000_000);
  assert.ok(Math.abs((await st("s.result.volume")) - 1000) < 1e-6);
});

await step("on an ordinary start the large part is kept as the last session", async () => {
  await page.goto(plain);
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  assert.equal(await st("s.doc.name"), "Sample Plate");
  await page.evaluate(() => window.mill.store.settled());
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "heavy", null, { timeout: 30000 });
  assert.equal(await st("s.doc.params[0].note.length"), 7_000_000);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
