// Sub-assemblies in the parts list: a line that opens, hide and show for everything inside, delete, undo, and the file.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-groups-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const built = (n) => page.waitForFunction((n) => window.mill.asm.active && window.mill.asm.asm.instances.length === n && window.mill.viewer.placed.size === window.mill.asm.asm.instances.filter((i) => !i.hidden).length, n, { timeout: 60000 });
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  groups: [{ id: "g1", name: "Stage" }, { id: "g2", name: "Posts", parent: "g1" }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true, group: "g1" },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q, group: "g2" },
    { id: "c", part: "pB", name: "Post:2", pos: [-10, 0, 5], quat: Q, group: "g2" },
    { id: "d", part: "pB", name: "Post:3", pos: [60, 0, 0], quat: Q },
    { id: "e", part: "pA", name: "Plate:2", pos: [0, 60, 0], quat: Q },
  ] };
const rows = () => page.evaluate(() => [...document.querySelectorAll("#tree .row")].filter((r) => r.dataset.group || r.dataset.id).map((r) => (r.dataset.group ? `[${r.querySelector(".name").textContent} ${r.querySelector(".tag").textContent}]` : r.querySelector(".name").textContent)));
const rowBtn = async (group, title) => { const row = page.locator(`#tree .row[data-group="${group}"]`); await row.hover(); await row.locator(`.rowbtn[title^="${title}"]`).click(); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await built(5); await settle(500);

await step("a sub-assembly is one line that opens by the arrow; a sub-assembly inside it is a line of its own", async () => {
  assert.deepEqual(await rows(), ["[Stage 3 parts]", "Post:3", "Plate:2"]);
  // A click on the line selects the sub-assembly and leaves the list closed; the arrow opens the list.
  await page.click('#tree .row[data-group="g1"] .name'); await settle(150);
  assert.deepEqual(await rows(), ["[Stage 3 parts]", "Post:3", "Plate:2"]);
  await page.keyboard.press("Escape"); await settle(150);
  await page.click('#tree .row[data-group="g1"] .chev'); await settle(150);
  assert.deepEqual(await rows(), ["[Stage 3 parts]", "[Posts 2 parts]", "Plate:1", "Post:3", "Plate:2"]);
  await page.click('#tree .row[data-group="g2"] .chev'); await settle(150);
  assert.deepEqual(await rows(), ["[Stage 3 parts]", "[Posts 2 parts]", "Post:1", "Post:2", "Plate:1", "Post:3", "Plate:2"]);
  // Rows inside stand in from the left, one step for each level.
  const left = (sel) => page.evaluate((sel) => document.querySelector(sel).getBoundingClientRect().left, sel);
  assert.ok((await left('#tree .row[data-group="g2"]')) > (await left('#tree .row[data-group="g1"]')) + 8);
  assert.ok((await left('#tree .row[data-id="b"]')) > (await left('#tree .row[data-group="g2"]')) + 8);
  assert.doesNotMatch(await page.textContent("#tree"), /Sketch/);
  await shot("groups-1-open");
});

await step("the eye of a sub-assembly hides and shows every part inside, as one undo step", async () => {
  await rowBtn("g2", "Hide"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.hidden).map((i) => i.id)"), ["b", "c"]);
  assert.equal(await st("v.placed.size"), 3);
  assert.match(await page.getAttribute('#tree .row[data-group="g2"]', "class"), /suppressed/);
  assert.match(await page.textContent("#left .panel-title .showall"), /2 hidden/);
  // The outer sub-assembly hides the rest too; one click shows all three again.
  await rowBtn("g1", "Hide"); await built(5); await settle(300);
  assert.equal(await st("v.placed.size"), 2);
  await rowBtn("g1", "Show"); await built(5); await settle(300);
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  assert.equal(await st("v.placed.size"), 5);
  await page.keyboard.press("Meta+z"); await built(5); await settle(300);
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 3);
  await page.keyboard.press("Meta+Shift+z"); await built(5); await settle(300);
  assert.equal(await st("v.placed.size"), 5);
});

await step("a click on a sub-assembly selects every part inside, and the panel gives the parts one material and one finish", async () => {
  await page.click('#tree .row[data-group="g2"] .name'); await settle(250);
  assert.equal(await st("a.selectedGroup"), "g2");
  assert.equal(await st("a.selected"), null);
  assert.deepEqual(await st("[...v.asmSelected].sort()"), ["b", "c"]);
  assert.match(await page.getAttribute('#tree .row[data-group="g2"]', "class"), /selected/);
  assert.equal(await page.textContent("#inspector h3"), "Sub-assembly");
  assert.match(await page.textContent('#inspector [data-key="group-count"]'), /2 placed parts, 1 distinct/);
  // The post is also placed once outside the sub-assembly: the panel says that this placement follows.
  assert.match(await page.textContent('#inspector [data-key="group-outside"]'), /^1 placement of the same parts outside/);
  await page.selectOption('#inspector [data-key="group-material"]', "Aluminum 6061-T6"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.parts.map((q) => q.doc.material?.name ?? null)"), [null, "Aluminum 6061-T6"]);
  assert.equal(await page.inputValue('#inspector [data-key="group-material"]'), "Aluminum 6061-T6");
  // Two posts of 6 x 6 x 20 mm at 2.7 g/cm^3.
  assert.match(await page.textContent('#inspector [data-key="group-mass"]'), /3\.89 g/);
  await page.selectOption('#inspector [data-key="group-finish"]', "polished"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.parts.map((q) => q.doc.finish ?? null)"), [null, "polished"]);
  assert.equal(await st("a.selectedGroup"), "g2");
  // The outer sub-assembly holds two parts that now differ: the menus say so, and one choice sets both.
  await page.click('#tree .row[data-group="g1"] .name'); await settle(250);
  assert.deepEqual(await st("[...v.asmSelected].sort()"), ["a", "b", "c"]);
  assert.equal(await page.inputValue('#inspector [data-key="group-material"]'), "*");
  assert.match(await page.textContent('#inspector [data-key="group-material"] option:checked'), /2 materials/);
  await page.selectOption('#inspector [data-key="group-material"]', "Brass 360"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.parts.map((q) => q.doc.material?.name)"), ["Brass 360", "Brass 360"]);
  // Each choice is one undo step.
  await page.keyboard.press("Meta+z"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.parts.map((q) => q.doc.material?.name ?? null)"), [null, "Aluminum 6061-T6"]);
  await page.keyboard.press("Meta+z"); await page.keyboard.press("Meta+z"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.parts.map((q) => [q.doc.material?.name ?? null, q.doc.finish ?? null])"), [[null, null], [null, null]]);
  // The arrow folds the list and leaves the selection; a click on a part, or Esc, ends the selection of the sub-assembly.
  await page.click('#tree .row[data-group="g2"] .chev'); await settle(200);
  assert.equal(await page.locator('#tree .row[data-id="b"]').count(), 0);
  assert.equal(await st("a.selectedGroup"), "g1");
  await page.click('#tree .row[data-group="g2"] .chev'); await settle(200);
  await page.click('#tree .row[data-id="b"]'); await settle(200);
  assert.equal(await st("a.selectedGroup"), null);
  assert.equal(await st("a.selected"), "b");
  await page.click('#tree .row[data-group="g2"] .name'); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("a.selectedGroup"), null);
  assert.equal(await st("v.asmSelected.size"), 0);
  assert.equal(await page.locator("#inspector.show").count(), 0);
});

await step("purchased parts: hardware and other bought parts found by name, each listed together, with one material, hand marks, and a prefix", async () => {
  // A screw placed twice comes in by name as hardware; nothing else is bought yet.
  await page.evaluate(() => {
    const a = window.mill.asm;
    const screw = { format: "mill-part", version: 1, name: "Cap screw M3x8", units: "mm", features: [
      { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 1.5 }] },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" } ] };
    return a.addDocument(screw);
  });
  await built(6); await settle(300);
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[a.asm.instances.length - 1].id); });
  await page.keyboard.press("d"); await built(7); await settle(400);
  assert.equal(await page.locator('#tree .row.bought').count(), 0);
  await page.evaluate(() => { window.mill.asm.select(null); window.mill.asm.toggleBom(); }); await settle(300);
  await page.click('#inspector [data-key="find-purchased"]'); await settle(400);
  assert.match(await page.textContent("#toast"), /Found 1 hardware part and 0 other purchased parts/);
  assert.deepEqual(await st("a.asm.parts.filter((p) => p.purchased).map((p) => [p.name, p.hardware, p.purchasedBy])"), [["Cap screw M3x8", true, "name"]]);
  const hw = page.locator('#tree .row[data-group="@hardware"]');
  assert.match(await hw.textContent(), /Hardware\s*2 parts/);
  assert.equal(await page.locator('#tree .row[data-group="@purchased"]').count(), 0);
  // The row selects the screws as a whole; the panel sets their material, as one undo step.
  await hw.locator(".name").click(); await settle(300);
  assert.equal(await st("a.selectedGroup"), "@hardware");
  assert.equal(await page.textContent("#inspector h3"), "Hardware");
  assert.match(await page.textContent('#inspector [data-key="purchase-why"]'), /1 hardware, 0 other purchased/);
  await page.selectOption('#inspector [data-key="group-material"]', "Stainless 316"); await settle(400);
  assert.equal(await st("a.asm.parts.find((p) => p.purchased).doc.material?.name"), "Stainless 316");
  // The eye of the row hides the hardware and nothing else.
  await hw.hover(); await hw.locator(".rowbtn.eye").click(); await settle(300);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.hidden).length"), 2);
  await page.keyboard.press("Meta+z"); await settle(300);
  // The command of the View menu does the same.
  await page.evaluate(() => window.mill.runCommand("view", "hardware")); await settle(300);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.hidden).length"), 2);
  await page.evaluate(() => window.mill.runCommand("view", "hardware")); await settle(300);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  // The post marked by hand as purchased, not hardware: the post is on a line of its own. The mark stands when the rules run again.
  await page.evaluate(() => window.mill.asm.select("b")); await settle(250);
  await page.click('#inspector [data-key="purchased"]'); await settle(300);
  assert.deepEqual(await st("(({ purchased, hardware, purchasedBy }) => [purchased, hardware, purchasedBy ?? null])(a.asm.parts.find((p) => p.name === 'Post'))"), [true, false, null]);
  const other = page.locator('#tree .row[data-group="@purchased"]');
  assert.match(await other.textContent(), /Purchased parts\s*3 parts/);
  assert.match(await hw.textContent(), /2 parts/);
  // A prefix finds the plates by name: bought, and too large to be hardware.
  await other.locator(".name").click(); await settle(300);
  assert.equal(await page.textContent("#inspector h3"), "Purchased Parts");
  await page.fill('#inspector [data-key="purchase-prefixes"]', "Pla");
  await page.click('#inspector [data-key="purchase-again"]'); await settle(400);
  assert.deepEqual(await st("a.asm.parts.map((p) => [p.name, p.purchased ?? null, p.hardware ?? null, p.purchasedBy ?? null])"), [["Plate", true, false, "name"], ["Post", true, false, null], ["Cap screw M3x8", true, true, "name"]]);
  assert.match(await other.textContent(), /5 parts/);
  // The Hardware box makes a part hardware by hand.
  await page.evaluate(() => window.mill.asm.select("b")); await settle(250);
  await page.click('#inspector [data-key="hardware"]'); await settle(300);
  assert.match(await hw.textContent(), /5 parts/);
  // The file keeps the marks.
  assert.match(await st("a.text()"), /"purchased":true,"hardware":true,"purchasedBy":"name"/);
  // Back to where the step began, for the steps that follow.
  for (let k = 0; k < 5; k++) { await page.keyboard.press("Meta+z"); await settle(150); }
  await page.evaluate(() => localStorage.removeItem("mill-purchased-prefixes"));
  await page.evaluate(() => { const a = window.mill.asm; a.select(null); a.asm.instances.filter((i) => a.asm.parts.find((p) => p.id === i.part)?.name === "Cap screw M3x8").forEach((i) => { a.select(i.id); a.deleteSelected(); }); a.asm.parts.forEach((p) => { delete p.purchased; delete p.hardware; delete p.purchasedBy; }); a.select(null); });
  await built(5); await settle(300);
});

await step("deleting a sub-assembly takes every part inside; undo brings the parts and the group back", async () => {
  await rowBtn("g2", "Delete"); await built(3); await settle(300);
  assert.deepEqual(await st("a.asm.instances.map((i) => i.id)"), ["a", "d", "e"]);
  assert.deepEqual(await st("a.asm.groups.map((g) => g.name)"), ["Stage"]);
  assert.match(await page.textContent("#toast"), /Deleted Posts: 2 placed parts/);
  assert.deepEqual(await rows(), ["[Stage 1 parts]", "Plate:1", "Post:3", "Plate:2"]);
  await page.keyboard.press("Meta+z"); await built(5); await settle(300);
  assert.deepEqual(await st("a.asm.groups.map((g) => g.name)"), ["Stage", "Posts"]);
  // The outer sub-assembly: everything inside at any depth.
  await rowBtn("g1", "Delete"); await built(2); await settle(300);
  assert.deepEqual(await st("a.asm.instances.map((i) => i.id)"), ["d", "e"]);
  assert.equal(await st("a.asm.groups"), undefined);
  assert.equal(await st("a.asm.parts.length"), 2);
  assert.deepEqual(await rows(), ["Post:3", "Plate:2"]);
  await page.keyboard.press("Meta+z"); await built(5); await settle(300);
  assert.equal(await st("a.asm.instances.length"), 5);
});

await step("a copy of a part stays in the sub-assembly, and the file keeps the sub-assemblies", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.select("b"); }); await settle(200);
  await page.keyboard.press("d"); await built(6); await settle(300);
  assert.equal(await st("a.asm.instances[5].group"), "g2");
  const text = await st("a.text()");
  assert.match(text, /"groups":\[\{"id":"g1","name":"Stage"\},\{"id":"g2","name":"Posts","parent":"g1"\}\]/);
  const tabs = await st("m.tabs.list().length");
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "again.millasm", text, path: null }), text);
  await page.waitForFunction((n) => window.mill.tabs.list().length === n + 1 && window.mill.asm.active && window.mill.asm.asm.instances.length === 6 && window.mill.viewer.placed.size === 6, tabs, { timeout: 60000 }); await settle(400);
  assert.deepEqual(await rows(), ["[Stage 4 parts]", "Post:3", "Plate:2"]);
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
