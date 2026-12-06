// Hole tool: pick a face, click points, standard sizes, kinds, editable positions, pattern.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-holes-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
// Block 60 x 40 x 20, top face at z = 20.
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 20, op: "add" },
];
const BLOCK = 60 * 40 * 20;
const bore = (d, depth = 20) => Math.PI * (d / 2) ** 2 * depth;
const vol = () => page.evaluate(() => window.mill.state.result.volume);
const hole = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.features.find((f) => f.type === "hole"))));
const mode = () => page.evaluate(() => window.mill.state.mode.kind);
const waitVol = async (expected, tol = 0.5) => {
  await page.waitForFunction(([e, t]) => { const r = window.mill.state.result; return r && !window.mill.viewer.animating && Math.abs(r.volume - e) < t; }, [expected, tol], { timeout: 15000 });
  await settle(250);
};
const px = (p) => page.evaluate((p) => { const r = window.mill.viewer.dom.getBoundingClientRect(); const q = window.mill.viewer.project(p); return [r.left + q[0], r.top + q[1]]; }, p);
const click = async (p) => { const [x, y] = await px(p); await page.mouse.move(x, y); await page.mouse.click(x, y); await settle(350); };
const pickSel = (label, value) => page.locator("#inspector select").selectOption(value);
const seg = (name) => page.locator(`#inspector .seg button:text-is("${name}")`).click();
const field = (key) => page.locator(`#inspector input[data-key="${key}"]`);
const setField = async (key, text) => { const f = field(key); await f.click(); await f.fill(text); await f.press("Enter"); await settle(300); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "holes", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await page.evaluate(() => window.mill.viewer.view("top"));
await settle(900);

await step("the toolbar has a Hole tool and key H starts it", async () => {
  assert.equal(await page.locator('#tools [data-tool="Hole"]').count(), 1);
  await page.keyboard.press("h");
  assert.equal(await mode(), "holePick");
  assert.match(await page.locator("#banner").textContent(), /Pick a flat face/);
  await page.keyboard.press("Escape");
  assert.equal(await mode(), "idle");
});

await step("pick the top face, then click three points", async () => {
  await page.locator('#tools [data-tool="Hole"]').click();
  assert.equal(await mode(), "holePick");
  await click([-25, 15, 20]);
  assert.equal(await mode(), "holePlace");
  await shot("holes-1-placing");
  for (const p of [[-20, 10], [0, -10], [20, 10]]) await click([p[0], p[1], 20]);
  const f = await hole();
  assert.deepEqual(f.positions, [[-20, 10], [0, -10], [20, 10]]);
  assert.equal(f.kind, "simple");
  assert.equal(f.diameter, 4.5);
  assert.equal(f.throughAll, true);
  await waitVol(BLOCK - 3 * bore(4.5));
  assert.match(await page.locator("#banner").textContent(), /3 placed/);
  await shot("holes-2-placed");
});

await step("a click outside the face adds nothing", async () => {
  await click([45, 0, 20]); // beside the block
  assert.equal((await hole()).positions.length, 3);
});

await step("Enter finishes; the inspector lists the holes and the size", async () => {
  await page.keyboard.press("Enter");
  assert.equal(await mode(), "idle");
  assert.equal(await page.locator("#inspector .hole-xy").count(), 3);
  assert.equal(await page.locator("#inspector select").inputValue(), "M4");
  const box = async (sel) => page.locator(sel).first().boundingBox();
  const insp = await box("#inspector"), kind = await box("#inspector .hole-kind .seg"), std = await box("#inspector .seg");
  assert.ok(kind.x + kind.width <= insp.x + insp.width + 1, "the Kind buttons fit in the inspector");
  assert.ok(std.height < 40, "the Standard buttons stay on one line");
  await shot("holes-3-inspector");
});

await step("choosing M6 fills in the clearance diameter; fit changes it", async () => {
  await pickSel("Size", "M6");
  assert.equal((await hole()).diameter, 6.6);
  await waitVol(BLOCK - 3 * bore(6.6));
  await seg("Close");
  assert.equal((await hole()).diameter, 6.4);
  await seg("Loose");
  assert.equal((await hole()).diameter, 7);
  await waitVol(BLOCK - 3 * bore(7));
  await seg("Normal");
});

await step("inch standard: closest size, close and normal fits only", async () => {
  await seg("Inch");
  const f = await hole();
  assert.equal(f.size, "1/4-20");
  assert.equal(f.diameter, 7.1374); // 9/32 in
  assert.equal(await page.locator('#inspector .seg button:text-is("Loose")').count(), 0);
  await seg("ISO");
  assert.equal((await hole()).size, "M6");
});

await step("counterbore fills in the head pocket", async () => {
  await seg("Cbore");
  const f = await hole();
  assert.equal(f.cboreDia, 11);
  assert.equal(f.cboreDepth, 6);
  assert.equal(f.diameter, 6.6);
  await waitVol(BLOCK - 3 * (bore(6.6) + Math.PI * (5.5 ** 2 - 3.3 ** 2) * 6));
  await shot("holes-4-counterbore");
});

await step("editing a number marks it custom; reset returns to the standard", async () => {
  await setField("cboreDepth", "4");
  const f = await hole();
  assert.equal(f.cboreDepth, 4);
  assert.equal(f.custom, true);
  assert.match(await page.locator("#inspector .hole-std").textContent(), /no longer follow/);
  await waitVol(BLOCK - 3 * (bore(6.6) + Math.PI * (5.5 ** 2 - 3.3 ** 2) * 4));
  await page.locator('#inspector button:text-is("Reset to standard")').click();
  await settle(300);
  assert.equal((await hole()).cboreDepth, 6);
  assert.equal((await hole()).custom, undefined);
});

await step("countersink and a blind depth", async () => {
  await seg("Csink");
  const f = await hole();
  assert.equal(f.cskDia, 13.44);
  assert.equal(f.cskAngle, 90);
  const r = 3.3, R = 6.72, h = R - r;
  const cone = (Math.PI * h * (R * R + R * r + r * r)) / 3;
  await waitVol(BLOCK - 3 * (Math.PI * r * r * (20 - h) + cone));
  await page.locator('#inspector label.check:has-text("Through all") input').uncheck();
  await setField("depth", "12");
  const v = Math.PI * r * r * (12 - h) + cone + (Math.PI * r * r * (r / Math.tan((59 * Math.PI) / 180))) / 3;
  await waitVol(BLOCK - 3 * v, 1);
  await shot("holes-5-countersink-blind");
});

await step("tapped holes use the tap drill and show the thread", async () => {
  await seg("Tapped");
  const f = await hole();
  assert.equal(f.diameter, 5);
  assert.equal(f.thread, "M6x1");
  assert.equal(f.throughAll, false);
  assert.match(await page.locator("#inspector").textContent(), /Thread M6x1/);
});

await step("a hole for a heat-set insert: the size list of the inserts, the hole of the chart, and back to a screw size", async () => {
  await seg("Insert"); await settle(400);
  let f = await hole();
  assert.equal(f.kind, "insert");
  assert.equal(f.size, "M6");
  assert.equal(f.diameter, 7.6);
  assert.equal(f.depth, 12);
  assert.equal(f.throughAll, false);
  const sizes = await page.evaluate(() => [...document.querySelectorAll("#inspector select.matsel option")].map((o) => o.textContent));
  assert.deepEqual(sizes, ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"]);
  const text = await page.locator("#inspector").textContent();
  assert.match(text, /Hole for a heat-set insert M6/);
  assert.match(text, /Inserts of this thread are 8 to 12 mm long/);
  assert.match(text, /boss of 11\.5 mm or more/);
  assert.equal(await page.locator("#inspector .seg >> text=Close").count(), 0, "no fit choice for an insert");
  const kind = await page.locator("#inspector .hole-kind .seg").boundingBox(), insp = await page.locator("#inspector").boundingBox();
  assert.ok(kind.x + kind.width <= insp.x + insp.width + 1, "the five Kind buttons fit in the inspector");
  await page.locator("#inspector select.matsel").selectOption("M2.5"); await settle(500);
  f = await hole();
  assert.equal(f.diameter, 3.7);
  await shot("holes-3b-insert");
  // M2.5 is no screw size of the Hole tool: a tapped hole takes the nearest size.
  await seg("Tapped"); await settle(400);
  f = await hole();
  assert.equal(f.kind, "tapped");
  assert.equal(f.size, "M3");
  await page.locator("#inspector select.matsel").selectOption("M6"); await settle(500);
});

await step("positions: edit X, delete, add", async () => {
  await seg("Simple");
  await page.locator('#inspector label.check:has-text("Through all") input').check();
  await settle(300);
  await setField("hp0X", "-10");
  assert.deepEqual((await hole()).positions[0], [-10, 10]);
  await page.locator("#inspector .hole-xy").nth(1).locator("button.hole-del").click();
  await settle(300);
  assert.equal((await hole()).positions.length, 2);
  await page.locator('#inspector button:text-is("Add hole")').click();
  await settle(300);
  assert.deepEqual((await hole()).positions[2], [30, 10]);
  await setField("hp2X", "0"); // the new hole starts on the block edge; move it onto the face
  assert.equal(await page.locator("#inspector .hole-xy").count(), 3);
  // M6 normal fit, simple, through
  await waitVol(BLOCK - 3 * bore(6.6));
});

await step("undo steps back through the edits", async () => {
  await page.evaluate(() => window.mill.actions.undo()); await settle(300);
  assert.deepEqual((await hole()).positions[2], [30, 10]);
  await page.evaluate(() => window.mill.actions.undo()); await settle(300);
  assert.equal((await hole()).positions.length, 2);
  await page.evaluate(() => window.mill.actions.redo()); await settle(300);
  await page.evaluate(() => window.mill.actions.redo()); await settle(300);
  assert.deepEqual((await hole()).positions[2], [0, 10]);
});

await step("Click on face adds holes to an existing feature", async () => {
  await page.locator('#inspector button:text-is("Click on face")').click();
  assert.equal(await mode(), "holePlace");
  await click([-20, -10, 20]);
  assert.equal((await hole()).positions.length, 4);
  await page.keyboard.press("Escape");
  assert.equal(await mode(), "idle");
  assert.equal((await hole()).positions.length, 4, "Escape keeps a feature that has holes");
  await waitVol(BLOCK - 4 * bore(6.6));
});

await step("a pattern repeats the hole feature", async () => {
  await page.evaluate(() => window.mill.actions.toolPattern());
  await settle(400);
  const p = await page.evaluate(() => { const f = window.mill.state.doc.features; return f[f.length - 1]; });
  assert.equal(p.type, "pattern");
  assert.equal(p.source, (await hole()).id);
  await shot("holes-6-pattern");
  await page.evaluate(() => window.mill.actions.undo()); await settle(300);
});

await step("Escape with no holes placed removes the new feature", async () => {
  const before = await page.evaluate(() => window.mill.state.doc.features.length);
  await page.evaluate(() => window.mill.actions.selectFeature(null));
  await page.keyboard.press("h");
  await click([0, 0, 20]);
  assert.equal(await mode(), "holePlace");
  await page.keyboard.press("Escape");
  assert.equal(await mode(), "idle");
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.length), before);
});

await step("a hole on a side face runs into the part", async () => {
  await page.evaluate(() => { window.mill.viewer.view("right"); });
  await settle(900);
  await page.evaluate(() => window.mill.actions.selectFeature(null));
  await page.keyboard.press("h");
  await click([30, 0, 10]); // the +X face, seen from the right
  assert.equal(await mode(), "holePlace");
  await click([30, 0, 10]);
  const hs = await page.evaluate(() => window.mill.state.doc.features.filter((f) => f.type === "hole"));
  assert.equal(hs.length, 2);
  assert.deepEqual(hs[1].face.n.map((v) => Math.round(v) + 0), [1, 0, 0]);
  await page.keyboard.press("Enter");
  await waitVol(BLOCK - 4 * bore(6.6) - bore(hs[1].diameter, 60));
  await page.evaluate(() => window.mill.viewer.view("iso"));
  await settle(900);
  await shot("holes-7-side-iso");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
