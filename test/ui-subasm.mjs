// Sub-assemblies made from rows of the parts list: several rows selected, Make Sub-assembly, Dissolve, drag into a
// sub-assembly, the handle moving a sub-assembly as one unit, and the nesting kept in the file.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-subasm-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  groups: [{ id: "g1", name: "Left" }, { id: "g2", name: "Right" }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, group: "g1" },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q, group: "g1" },
    { id: "c", part: "pB", name: "Post:2", pos: [100, 0, 5], quat: Q, group: "g2" },
    { id: "d", part: "pB", name: "Post:3", pos: [60, 0, 0], quat: Q },
    { id: "e", part: "pA", name: "Plate:2", pos: [0, 60, 0], quat: Q },
  ] };
const groups = () => st("JSON.stringify((a.asm.groups ?? []).map((g) => [g.id, g.name, g.parent ?? null]))").then(JSON.parse);
const of = (id) => st(`a.asm.instances.find((i) => i.id === ${JSON.stringify(id)}).group ?? null`);
const pos = (id) => st(`a.asm.instances.find((i) => i.id === ${JSON.stringify(id)}).pos`);
const key = process.platform === "darwin" ? "Meta" : "Control";

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 5 && window.mill.viewer.placed.size === 5, null, { timeout: 60000 });
await settle(500);

await step("Cmd-click adds two sub-assemblies to the selection and the view shows all their parts selected", async () => {
  await page.click('#tree .row[data-group="g1"] .name');
  await page.click('#tree .row[data-group="g2"] .name', { modifiers: [key] }); await settle(200);
  assert.equal(await page.locator("#tree .row.selected").count(), 2);
  assert.equal(await st("a.selected"), null);
  assert.equal(await st("a.selectedGroup"), null);
  assert.match(await page.textContent('#inspector [data-key="multi-count"]'), /2 rows, 3 placed parts/);
  await shot("subasm-1-multi");
  // Cmd-click again takes a row out, and one row left is an ordinary selection.
  await page.click('#tree .row[data-group="g2"] .name', { modifiers: [key] }); await settle(200);
  assert.equal(await st("a.selectedGroup"), "g1");
  assert.equal(await st("a.multi"), null);
});

await step("a plain click goes back to one selection; Shift-click selects a range", async () => {
  await page.click('#tree .row[data-group="g1"] .name');
  await page.click('#tree .row[data-group="g2"] .name', { modifiers: [key] });
  await page.click('#tree .row[data-id="d"] .name'); await settle(150);
  assert.equal(await st("a.selected"), "d");
  assert.equal(await page.locator("#tree .row.selected").count(), 1);
  await page.click('#tree .row[data-group="g1"] .name');
  await page.click('#tree .row[data-id="e"] .name', { modifiers: ["Shift"] }); await settle(150);
  assert.equal(await page.locator("#tree .row.selected").count(), 4);
});

await step("Make Sub-assembly nests the two sub-assemblies at the top, selects the new one, and undo restores", async () => {
  await page.click('#tree .row[data-group="g1"] .name');
  await page.click('#tree .row[data-group="g2"] .name', { modifiers: [key] }); await settle(150);
  await page.click('#inspector [data-key="multi-make"]'); await settle(300);
  const gs = await groups();
  const made = gs[2];
  assert.equal(made[1], "Sub-assembly 1");
  assert.equal(made[2], null);
  assert.equal(gs[0][2], made[0]);
  assert.equal(gs[1][2], made[0]);
  assert.equal(await st("a.selectedGroup"), made[0]);
  assert.equal(await of("a"), "g1");
  assert.match(await page.textContent('#inspector [data-key="group-count"]'), /3 placed parts/);
  await st("a.undo()"); await settle(300);
  assert.deepEqual(await groups(), [["g1", "Left", null], ["g2", "Right", null]]);
  await st("a.redo()"); await settle(300);
  assert.equal((await groups()).length, 3);
});

await step("Dissolve moves the contents up one level and removes the sub-assembly, as one undo step", async () => {
  const made = (await groups())[2][0];
  await page.click(`#tree .row[data-group="${made}"] .name`);
  await page.click('#inspector [data-key="group-dissolve"]'); await settle(300);
  assert.deepEqual(await groups(), [["g1", "Left", null], ["g2", "Right", null]]);
  assert.equal(await of("a"), "g1");
  await st("a.undo()"); await settle(300);
  assert.equal((await groups()).length, 3);
  await st("a.undo()"); await settle(300);
  assert.deepEqual(await groups(), [["g1", "Left", null], ["g2", "Right", null]]);
});

await step("a part and a sub-assembly make a sub-assembly inside the sub-assembly they share; right-click Make Sub-assembly", async () => {
  // Post:1 and Plate:1 share Left: the new one sits inside it.
  await page.click('#tree .row[data-group="g1"] .chev'); await settle(150);
  await page.click('#tree .row[data-id="a"] .name');
  await page.click('#tree .row[data-id="b"] .name', { modifiers: [key] }); await settle(150);
  await page.click('#tree .row[data-id="b"] .name', { button: "right" }); await settle(150);
  assert.deepEqual(await page.locator("#menu button").allTextContents(), ["Make Sub-assembly", "Faint", "Faint Others"]);
  await page.click('#menu button:has-text("Make Sub-assembly")'); await settle(300);
  const gs = await groups();
  assert.equal(gs.length, 3);
  assert.equal(gs[2][2], "g1");
  assert.equal(await of("a"), gs[2][0]);
  assert.equal(await of("b"), gs[2][0]);
  assert.equal(gs[2][1], "Sub-assembly 1");
});

await step("a row dragged onto a sub-assembly goes in; onto the assembly name it goes to the top; not into itself", async () => {
  await page.click('#tree .row[data-group="g2"] .chev'); await settle(150);
  await page.dragAndDrop('#tree .row[data-id="d"]', '#tree .row[data-group="g2"]'); await settle(300);
  assert.equal(await of("d"), "g2");
  await page.dragAndDrop('#tree .row[data-id="d"]', "#docname"); await settle(300);
  assert.equal(await of("d"), null);
  // Left is not dropped into the sub-assembly inside it.
  const inner = (await groups())[2][0];
  await page.dragAndDrop('#tree .row[data-group="g1"]', `#tree .row[data-group="${inner}"]`); await settle(300);
  assert.equal((await groups()).find((g) => g[0] === "g1")[2], null);
  await page.dragAndDrop('#tree .row[data-group="g1"]', '#tree .row[data-group="g2"]'); await settle(300);
  assert.equal((await groups()).find((g) => g[0] === "g1")[2], "g2");
  await st("a.undo()"); await settle(200);
  assert.equal((await groups()).find((g) => g[0] === "g1")[2], null);
});

await step("the handle moves every part of a selected sub-assembly by the same amount", async () => {
  await page.click('#tree .row[data-group="g1"] .name'); await settle(200);
  const before = { a: await pos("a"), b: await pos("b"), c: await pos("c") };
  // The handle sits on the first shown part; drag it 7 mm along x, as the viewer reports a drag.
  const anchor = await st("a.moveUnit()?.anchor.id");
  assert.ok(anchor, "a sub-assembly has a handle");
  const at = await pos(anchor);
  await page.evaluate(([id, p]) => { const v = window.mill.viewer; v.onPlacedChange(id, p, [0, 0, 0, 1], false); v.onPlacedChange(id, p, [0, 0, 0, 1], true); }, [anchor, [at[0] + 7, at[1] + 2, at[2]]]);
  await settle(200);
  for (const id of ["a", "b"]) {
    const now = await pos(id);
    near(now[0] - before[id][0], 7); near(now[1] - before[id][1], 2); near(now[2] - before[id][2], 0);
  }
  assert.deepEqual(await pos("c"), before.c);
  // A turn of 90 degrees about z carries the parts round the handle.
  const s = Math.SQRT1_2;
  const p1 = await pos(anchor);
  const rel = { a: (await pos("a")).map((v, k) => v - p1[k]), b: (await pos("b")).map((v, k) => v - p1[k]) };
  await page.evaluate(([id, p, q]) => { const v = window.mill.viewer; v.onPlacedChange(id, p, q, false); v.onPlacedChange(id, p, q, true); }, [anchor, p1, [0, 0, s, s]]);
  await settle(200);
  for (const id of ["a", "b"]) { const n = await pos(id); near(n[0] - p1[0], -rel[id][1]); near(n[1] - p1[1], rel[id][0]); near(n[2] - p1[2], rel[id][2]); }
  await st("a.undo()"); await st("a.undo()"); await settle(200);
  assert.deepEqual(await pos("a"), before.a);
});

await step("the Claude box groups parts and dissolves a sub-assembly, in one undo step", async () => {
  const before = JSON.stringify(await groups());
  const say = (obj) => page.evaluate((text) => window.mill.assist.setAsk(async () => text), JSON.stringify(obj));
  const ask = async (request) => {
    if (!(await page.isVisible("#assist-input"))) await page.click("#assistbtn");
    await page.fill("#assist-input", request);
    await page.click("#assist-send");
    await page.waitForFunction(() => !document.querySelector("#assist").classList.contains("busy"), null, { timeout: 30000 });
    await settle(300);
  };
  await say({ note: "Grouped the plates.", actions: [{ do: "group", where: { placement: "Plate:2" }, name: "Spare" }] });
  await ask("group the second plate as Spare");
  assert.ok((await groups()).some((g) => g[1] === "Spare"));
  await say({ note: "Dissolved it.", actions: [{ do: "dissolve", group: "spare" }] });
  await ask("dissolve Spare");
  assert.equal(JSON.stringify(await groups()), before);
  assert.equal(await of("e"), null);
});

await step("saving and reopening keeps the nesting", async () => {
  const text = await st("JSON.stringify(a.asm)");
  const gs = JSON.parse(text).groups;
  await page.evaluate((t) => window.mill.runCommand("open-document", { name: "again.millasm", text: t, path: null }), text);
  await settle(800);
  assert.deepEqual(await groups(), gs.map((g) => [g.id, g.name, g.parent ?? null]));
  assert.equal(await of("a"), JSON.parse(text).instances.find((i) => i.id === "a").group ?? null);
});

function near(got, want, tol = 1e-3) { assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`); }

console.log(results.join("\n"));
if (errors.length) console.log("console errors:\n" + errors.join("\n"));
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
