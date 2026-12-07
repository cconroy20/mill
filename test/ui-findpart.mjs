// A long parts list: a field above the list finds parts by name, and a part picked in the view is scrolled into the list.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-findpart-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
const block = (name, w) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: w }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 4, op: "add" },
] });
const Q = [0, 0, 0, 1];
const names = ["Base Plate", "Post", "Bracket, left", "Bracket, right", "Motor mount", "Rail", "Carriage", "Lead screw", "Bearing block", "Cover", "Handle", "Foot", "Clamp", "Knob", "Shaft", "Hub", "Plate, top", "Plate, side", "Bar", "Pin"];
const big = { format: "mill-assembly", version: 1, name: "Big rig", units: "mm",
  parts: names.map((n, k) => ({ id: `p${k}`, name: n, doc: block(n, 6 + k) })),
  groups: [{ id: "g1", name: "Stage" }, { id: "g2", name: "Drive" }],
  // Two placements of each part, the first four in Stage and the next four in Drive; Pin placed last.
  instances: names.flatMap((n, k) => [1, 2].map((c) => ({ id: `i${k}_${c}`, part: `p${k}`, name: `${n}:${c}`, pos: [k * 30, c * 30, 0], quat: Q, ...(k < 2 ? { group: "g1" } : k < 4 ? { group: "g2" } : {}) }))),
};
const open = async (doc) => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(doc));
  await page.waitForFunction((n) => window.mill.asm.active && window.mill.asm.asm.instances.length === n, doc.instances.length, { timeout: 60000 });
  await settle(800);
};
const rows = () => page.evaluate(() => [...document.querySelectorAll("#tree .row")].filter((r) => r.dataset.group || r.dataset.id || r.dataset.part).map((r) => r.querySelector(".name").textContent + (r.dataset.group ? ` [${r.querySelector(".tag").textContent}]` : "")));

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("a short list has no find field", async () => {
  await open({ ...big, instances: big.instances.slice(0, 6) });
  assert.equal(await page.locator("#treefind").isVisible(), false);
});

await step("a long list has the field; typed text keeps the parts whose names hold it, inside their sub-assemblies", async () => {
  await open(big);
  assert.equal(await page.locator("#treefind").isVisible(), true);
  await page.fill("#treefind", "bracket"); await settle(200);
  assert.deepEqual(await rows(), ["Drive [4 found]", "Bracket, left:1", "Bracket, left:2", "Bracket, right:1", "Bracket, right:2"]);
  // A sub-assembly whose name holds the text is listed whole.
  await page.fill("#treefind", "stage"); await settle(200);
  assert.deepEqual(await rows(), ["Stage [4 parts]"]);
  await page.fill("#treefind", "zzz"); await settle(200);
  assert.match(await page.textContent("#tree"), /No part has “zzz” in its name/);
  await shot("findpart-1-none");
});

await step("Escape clears the field and the whole list returns", async () => {
  await page.fill("#treefind", "pin"); await settle(200);
  assert.deepEqual(await rows(), ["Pin:1", "Pin:2"]);
  await page.focus("#treefind"); await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.inputValue("#treefind"), "");
  assert.ok((await rows()).length > 20);
});

await step("a part picked in the view is scrolled into the list", async () => {
  const top = () => page.evaluate(() => document.getElementById("tree").scrollTop);
  assert.equal(await top(), 0);
  await page.evaluate(() => window.mill.asm.select("i19_2")); await settle(200);
  const inView = () => page.evaluate(() => { const t = document.getElementById("tree"); const r = t.querySelector(".row.selected"); return !!r && r.offsetTop >= t.scrollTop && r.offsetTop + r.offsetHeight <= t.scrollTop + t.clientHeight; });
  assert.ok(await top() > 0, "the list scrolled");
  assert.ok(await inView(), "the row is in view");
  // The list follows a pick once: scrolling back up by hand is not undone by the next redraw.
  await page.evaluate(() => { document.getElementById("tree").scrollTop = 0; window.mill.asm.render(); }); await settle(100);
  assert.equal(await top(), 0);
  // A part inside a folded sub-assembly opens the sub-assembly.
  await page.evaluate(() => window.mill.asm.select("i3_1")); await settle(200);
  assert.ok(await inView());
  await shot("findpart-2-picked");
});

await step("a selected part stays in the list while another text is found", async () => {
  await page.fill("#treefind", "pin"); await settle(200);
  assert.deepEqual(await rows(), ["Drive [1 found]", "Bracket, right:1", "Pin:1", "Pin:2"]);
  await page.fill("#treefind", ""); await settle(200);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
