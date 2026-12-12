// A part of an assembly opened in a tab of its own: the menu of a placed part, the linked tab, and changes that go back to the assembly.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-parttab-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const asmShown = (n) => page.waitForFunction((n) => window.mill.asm.active && window.mill.asm.asm.instances.length === n && window.mill.viewer.placed.size === n, n, { timeout: 60000 });
const partShown = () => page.waitForFunction(() => !window.mill.asm.open && window.mill.state.result?.mesh && !window.mill.viewer.animating, null, { timeout: 60000 });
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q },
    { id: "c", part: "pB", name: "Post:2", pos: [-10, 0, 5], quat: Q },
  ] };
const tabsNow = () => st("m.tabs.list().map((t) => (t.active ? '*' : '') + t.kind + ':' + t.name)");
const height = (part) => st(`(() => { const b = a.built.get(${JSON.stringify(part)}).result.bbox; return +(b.max[2] - b.min[2]).toFixed(6); })()`);

// Every question the app asks is answered yes, and counted.
let asked = 0;
page.on("dialog", (d) => { asked++; void d.accept(); });

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await asmShown(3); await settle(500);
const asmTab = await st("m.tabs.list().find((t) => t.active).id");

await step("Control and a drag over a part pans the view and opens no menu; Control-click without a drag opens the menu", async () => {
  const at = await st("(() => { const p = v.project([0, 0, 5]); const r = v.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; })()");
  const target = () => st("v.controls.target.toArray().map((x) => +x.toFixed(2))");
  const before = await target();
  await page.keyboard.down("Control");
  await page.mouse.move(at[0], at[1]); await page.mouse.down(); await page.mouse.move(at[0] + 90, at[1] + 40, { steps: 8 }); await page.mouse.up();
  await page.keyboard.up("Control"); await settle(250);
  assert.equal(await page.isVisible("#menu"), false, "no menu after a drag");
  assert.notDeepEqual(await target(), before, "the view panned");
  const at2 = await st("(() => { const p = v.project([0, 0, 5]); const r = v.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; })()");
  await page.keyboard.down("Control"); await page.mouse.click(at2[0], at2[1]); await page.keyboard.up("Control"); await settle(200);
  assert.equal(await page.isVisible("#menu"), true, "the menu of the part");
  await page.keyboard.press("Escape"); await settle(150);
  await page.evaluate(() => { window.mill.viewer.fit(); window.mill.asm.select(null); }); await settle(400);
});

await step("a right-click on a placed part opens its menu; Open shows the part by itself", async () => {
  const at = await st("(() => { const p = v.project([0, 0, 5]); const r = v.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; })()");
  await page.mouse.click(at[0], at[1], { button: "right" }); await settle(200);
  assert.equal(await page.isVisible("#menu"), true);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#menu button span")].map((q) => q.textContent)), ["Open", "Edit", "Match Holes", "Replace…", "Hide", "Faint", "Faint Others", "Isolate", "Make Sub-assembly", "Delete"]);
  assert.equal(await st("a.selected"), "a");
  assert.doesNotMatch(await page.textContent("#menu"), /Sketch/);
  assert.equal(await page.locator("#menu small").count(), 0, "the entries carry no notes");
  await shot("parttab-1-menu");
  await page.click("#menu button:first-child"); await partShown(); await settle(400);
  assert.deepEqual(await tabsNow(), ["assembly:rig", "*part:Plate"]);
  assert.equal(await st("s.doc.features.length"), 2);
  assert.deepEqual(await st("m.tabs.links().filter(Boolean).map((l) => l.part)"), ["pA"]);
  assert.match(await page.getAttribute("#tabs .tab.active", "class"), /linked/);
  assert.match(await page.getAttribute("#tabs .tab.active", "title"), /Part of the assembly rig/);
  assert.equal(await page.locator("#tabs .tab.active .tabdot").count(), 0);
  assert.match(await page.textContent("#toast"), /Changes made here go back to rig/);
});

await step("a change in the part tab reaches the assembly as one undo step", async () => {
  await page.evaluate(() => window.mill.edit(() => (window.mill.state.doc.features[1].distance = 9))); await partShown(); await settle(300);
  assert.equal(await page.locator("#tabs .tab.active .tabdot").count(), 0, "a part of an assembly shows no unsaved mark");
  await page.evaluate((id) => window.mill.tabs.show(id), asmTab); await asmShown(3); await settle(600);
  assert.equal(await st("a.asm.parts[0].doc.features[1].distance"), 9);
  assert.equal(await height("pA"), 9);
  assert.match(await page.textContent("#toast"), /Plate updated from the part tab/);
  assert.equal(await st("a.edited"), true);
  await page.keyboard.press("Meta+z"); await asmShown(3); await settle(500);
  assert.equal(await height("pA"), 5);
  await page.keyboard.press("Meta+Shift+z"); await asmShown(3); await settle(500);
  assert.equal(await height("pA"), 9);
});

await step("the same part opens in the same tab again, and the tab follows a change made in the assembly", async () => {
  await page.keyboard.press("Meta+z"); await asmShown(3); await settle(400); // the assembly goes back to 5
  await page.evaluate(() => window.mill.tabs.openPart("pA")); await partShown(); await settle(400);
  assert.deepEqual(await tabsNow(), ["assembly:rig", "*part:Plate"]);
  assert.equal(await st("s.doc.features[1].distance"), 5);
  assert.match(await page.textContent("#toast"), /was changed in the assembly/);
});

await step("Save in the part tab points to the assembly; closing the tab asks nothing and keeps the change", async () => {
  await page.evaluate(() => window.mill.runCommand("save")); await settle(200);
  assert.match(await page.textContent("#toast"), /belongs to rig and is saved with that assembly/);
  await page.evaluate(() => window.mill.edit(() => (window.mill.state.doc.features[1].distance = 7))); await partShown(); await settle(300);
  const before = asked;
  await page.evaluate(() => window.mill.tabs.close()); await asmShown(3); await settle(600);
  assert.equal(asked, before, "no question on closing a part of an assembly");
  assert.deepEqual(await tabsNow(), ["*assembly:rig"]);
  assert.equal(await height("pA"), 7);
});

await step("the panel of a placed part and the line of the part in the list open the tab too; closing the assembly frees the part", async () => {
  await page.evaluate(() => window.mill.asm.select("b")); await settle(200);
  await page.locator("#tree .row[data-id='b']").click({ button: "right" }); await settle(200);
  assert.equal(await page.isVisible("#menu"), true);
  await page.keyboard.press("Escape"); await page.mouse.click(700, 500); await settle(200);
  await page.evaluate(() => window.mill.asm.select("b")); await settle(200);
  await page.click('#inspector [data-key="opentab"]'); await partShown(); await settle(400);
  assert.deepEqual(await tabsNow(), ["assembly:rig", "*part:Post"]);
  await page.evaluate((id) => window.mill.tabs.close(id), asmTab); await settle(400);
  assert.deepEqual(await tabsNow(), ["*part:Post"]);
  assert.deepEqual(await st("m.tabs.links().filter(Boolean)"), []);
  assert.doesNotMatch(await page.getAttribute("#tabs .tab.active", "class"), /linked/);
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
