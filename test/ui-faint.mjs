// Faint parts and sub-assemblies: drawn as ghosts, passed over by a click in the view, still in the assembly; Faint,
// Faint Others, Show All, Option-click on the eye, undo, and the file; Hide Others on a sub-assembly and on several rows.
import assert from "node:assert/strict";
import { page, shot, settle, makeSt, boot, finish, results } from "./ui.mjs";

// The local step keeps its own failure message; the results list is the shared one that finish() prints.
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")} @${(e.stack.match(/ui-faint.mjs:(\d+)/) ?? [])[1]}`); await shot(`fail-faint-${name.replace(/\W+/g, "_")}`); }
};
const st = makeSt("v", "a");
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  groups: [{ id: "g1", name: "Left" }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, group: "g1" },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q, group: "g1" },
    { id: "c", part: "pB", name: "Post:2", pos: [100, 0, 5], quat: Q },
    { id: "d", part: "pB", name: "Post:3", pos: [60, 0, 0], quat: Q },
    { id: "e", part: "pA", name: "Plate:2", pos: [0, 60, 0], quat: Q },
  ] };
const faints = () => st("a.asm.instances.filter((i) => i.faint).map((i) => i.id).join('')");
const ghost = (id) => st(`(() => { const o = v.placed.get(${JSON.stringify(id)}); return !!o.mesh.userData.faint && o.mesh.material.opacity < 0.5; })()`);
// The screen point of the middle of a part, in client coordinates.
const centerOf = (id) => page.evaluate((id) => {
  const v = window.mill.viewer; v.camera.updateMatrixWorld(); const o = v.placed.get(id);
  const bb = o.mesh.geometry.boundingBox ?? (o.mesh.geometry.computeBoundingBox(), o.mesh.geometry.boundingBox);
  const p = bb.getCenter(new bb.min.constructor()).add(o.group.position).project(v.camera);
  const r = document.querySelector("#canvas canvas").getBoundingClientRect();
  return [r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height];
}, id);
const pickAt = async (id) => { const [x, y] = await centerOf(id); return page.evaluate(([x, y]) => window.mill.viewer.pickPlaced(x, y)?.id ?? null, [x, y]); };

await boot();
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 5 && window.mill.viewer.placed.size === 5, null, { timeout: 60000 });
await settle(600);

await step("right-click Faint draws the part as a ghost, and a click in the view passes over it", async () => {
  assert.equal(await pickAt("d"), "d");
  await page.click('#tree .row[data-id="d"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Faint")'); await settle(300);
  assert.equal(await faints(), "d");
  assert.equal(await ghost("d"), true);
  assert.equal(await ghost("c"), false);
  assert.equal(await pickAt("d"), null);
  assert.equal(await st("a.asm.instances.length"), 5);
  assert.match(await page.getAttribute('#tree .row[data-id="d"]', "class"), /faint/);
  assert.match(await page.getAttribute('#tree .row[data-id="d"]', "title"), /Faint: drawn as a ghost, clicks pass through/);
  // From the list it can still be selected.
  await st("a.select('d')"); await settle(150);
  assert.equal(await st("a.selected"), "d");
  await shot("faint-1-part");
  await page.click('#tree .row[data-id="d"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Show")'); await settle(300);
  assert.equal(await faints(), "");
  assert.equal(await pickAt("d"), "d");
  await st("a.undo()"); await settle(300);
  assert.equal(await faints(), "d");
  await st("a.undo()"); await settle(300);
  assert.equal(await faints(), "");
});

await step("the eye hides as before; Option-click on the eye toggles Faint for a part and for a sub-assembly", async () => {
  const row = page.locator('#tree .row[data-id="c"]');
  await row.hover(); await row.locator(".rowbtn.eye").click(); await settle(300);
  assert.equal(await st("a.asm.instances.find((i) => i.id === 'c').hidden === true"), true);
  assert.equal(await faints(), "");
  await row.hover(); await row.locator(".rowbtn.eye").click(); await settle(300);
  await row.hover(); await row.locator(".rowbtn.eye").click({ modifiers: ["Alt"] }); await settle(300);
  assert.equal(await faints(), "c");
  assert.equal(await st("!a.asm.instances.find((i) => i.id === 'c').hidden"), true);
  await row.hover(); await row.locator(".rowbtn.eye").click({ modifiers: ["Alt"] }); await settle(300);
  assert.equal(await faints(), "");
  const g = page.locator('#tree .row[data-group="g1"]');
  await g.hover(); await g.locator(".rowbtn.eye").click({ modifiers: ["Alt"] }); await settle(300);
  assert.equal(await faints(), "ab");
  assert.match(await page.getAttribute('#tree .row[data-group="g1"]', "class"), /faint/);
  await st("a.undo()"); await settle(300);
  assert.equal(await faints(), "");
});

await step("Faint Others fades every part outside the selection; Show All in the list menu brings them back", async () => {
  await page.click('#tree .row[data-group="g1"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Faint Others")'); await settle(300);
  assert.equal(await faints(), "cde");
  assert.equal(await ghost("a"), false);
  assert.equal(await ghost("e"), true);
  await page.click("#tree", { button: "right", position: { x: 20, y: 600 } }); await settle(150);
  await page.click('#menu button:has-text("Show All")'); await settle(300);
  assert.equal(await faints(), "");
  assert.equal(await ghost("e"), false);
});

await step("Faint applies to the whole selection, and the file keeps it", async () => {
  await page.click('#tree .row[data-id="c"] .name');
  await page.click('#tree .row[data-id="e"] .name', { modifiers: [process.platform === "darwin" ? "Meta" : "Control"] }); await settle(150);
  await page.click('#tree .row[data-id="e"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Faint")'); await settle(300);
  assert.equal(await faints(), "ce");
  const text = await st("JSON.stringify(a.asm)");
  await page.evaluate((t) => window.mill.runCommand("open-document", { name: "again.millasm", text: t, path: null }), text);
  await settle(1500);
  assert.equal(await faints(), "ce");
  assert.equal(await ghost("c"), true);
});

await step("Hide Others on a sub-assembly or on several rows hides every other part; Show All in the same menu, or I, brings them back", async () => {
  const hidden = () => st("a.asm.instances.filter((i) => i.hidden).map((i) => i.id).join('')");
  await page.click('#tree .row[data-group="g1"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Hide Others")'); await settle(300);
  assert.equal(await hidden(), "cde");
  await page.click('#tree .row[data-group="g1"] .name', { button: "right" }); await settle(150);
  assert.ok((await page.locator("#menu button").allTextContents()).includes("Show All"));
  await page.click('#menu button:has-text("Show All")'); await settle(300);
  assert.equal(await hidden(), "");
  // Two rows selected: the menu of either row acts on both.
  await page.click('#tree .row[data-id="c"] .name');
  await page.click('#tree .row[data-id="e"] .name', { modifiers: [process.platform === "darwin" ? "Meta" : "Control"] }); await settle(150);
  await page.click('#tree .row[data-id="e"] .name', { button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Hide Others")'); await settle(300);
  assert.equal(await hidden(), "abd");
  assert.equal(await faints(), "ce", "the faint parts stay faint");
  await page.keyboard.press("i"); await settle(300);
  assert.equal(await hidden(), "");
});

await finish({ style: "colon" });
