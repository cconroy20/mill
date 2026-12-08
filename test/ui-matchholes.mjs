// Match Holes: a plate laid on a base with four tapped M4 holes takes four M4 clearance holes, from the menu of the
// part and from Tools; the holes then line up, a second match adds nothing, and one undo takes the holes away.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-matchholes-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const box = (name, w, d, h, extra = []) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: w / 2, y: d / 2, w, h: d }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: h, op: "add" },
  ...extra,
] });
const tapped = { id: "h", type: "hole", name: "Hole 1", face: { c: [30, 20, 10], n: [0, 0, 1] }, positions: [[10, 10], [50, 10], [10, 30], [50, 30]],
  kind: "tapped", standard: "iso", size: "M4", fit: "normal", diameter: 3.3, throughAll: false, depth: 10, threadDepth: 8, thread: "M4x0.7" };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), box("Base", 60, 40, 10, [tapped]));
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
await page.evaluate((d) => window.mill.asm.addFile("plate.mill", JSON.stringify(d)), box("Plate", 60, 40, 5));
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2, null, { timeout: 30000 }); await quiet();
// The plate on the base.
await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === "Plate:1").id); }); await settle(150);
for (const [k, v] of [[0, 0], [1, 0], [2, 10]]) { const f = page.locator(`#inspector input[data-key="p${k}"]`); await f.fill(String(v)); await f.press("Enter"); await settle(150); }
await quiet();

await step("the menu of the plate offers Match Holes, which adds four M4 clearance holes on the bottom of the plate", async () => {
  await page.locator("#tree .row", { hasText: "Plate:1" }).first().click({ button: "right" }); await settle(200);
  await page.locator("#menu button", { hasText: "Match Holes" }).click();
  await page.waitForFunction(() => window.mill.asm.asm.parts.find((p) => p.name === "Plate").doc.features.some((f) => f.type === "hole"), null, { timeout: 30000 });
  await quiet();
  const h = await st("a.asm.parts.find((p) => p.name === 'Plate').doc.features.find((f) => f.type === 'hole')");
  assert.equal(h.kind, "simple");
  assert.equal(h.size, "M4");
  assert.equal(h.positions.length, 4);
  assert.equal(h.face.n[2], -1);
  assert.match(await page.textContent("#toast"), /4 holes added to Plate: 4 M4 clearance/);
  await shot("matchholes-1");
});

await step("the holes line up, and Match Holes from Tools adds nothing more", async () => {
  await page.evaluate(() => window.mill.runCommand("holes")); await settle(400);
  assert.match(await page.textContent("#tree"), /4 of 4 line up\./);
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === "Plate:1").id); }); await settle(150);
  await page.evaluate(() => window.mill.runCommand("match-holes")); await settle(400);
  assert.match(await page.textContent("#toast"), /No hole, pin or screw of another part meets a flat face of Plate/);
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Plate').doc.features.filter((f) => f.type === 'hole').length"), 1);
});

await step("one undo takes the holes away", async () => {
  await page.keyboard.press("Escape"); await settle(150);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Plate').doc.features.some((f) => f.type === 'hole')"), false);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
