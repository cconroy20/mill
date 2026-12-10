// One Extrude tool: the two-way arrow adds material when dragged away from the part and cuts when dragged into the part.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-extrude-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
// Block 40 x 40 x 20 (vol 32000) with a 10 x 10 pad, 5 high, on top (vol 500).
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 20, op: "add" },
  { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e2", type: "extrude", name: "Extrude 2", sketch: "s2", distance: 5, op: "add" },
];
const feat = (id) => page.evaluate((id) => { const f = window.mill.state.doc.features.find((g) => g.id === id); return { op: f.op, distance: f.distance, name: f.name }; }, id);
const vol = () => page.evaluate(() => window.mill.state.result.volume);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const knob = async () => { const b = await page.locator("#extrude-knob").boundingBox(); assert.ok(b, "handle is shown"); return [b.x + b.width / 2, b.y + b.height / 2]; };
const drag = async (dy) => { const c = await knob(); await page.mouse.move(c[0], c[1]); await page.mouse.down(); await page.mouse.move(c[0], c[1] + dy, { steps: 10 }); await page.mouse.up(); await waitBuild(); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "extrude", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await waitBuild();

await step("the toolbar has one Extrude tool and no Cut tool", async () => {
  assert.equal(await page.locator('#tools [data-tool="Extrude"]').count(), 1);
  assert.equal(await page.locator('#tools [data-tool="Cut"]').count(), 0);
});

await step("dragging the arrow into the part turns the pad into a cut", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature("e2")); await waitBuild();
  await shot("extrude-1-add");
  await drag(160);
  const f = await feat("e2");
  assert.equal(f.op, "cut");
  assert.equal(f.name, "Cut 1");
  assert.ok(f.distance > 0);
  assert.ok(Math.abs(await vol() - (32000 - 100 * f.distance)) < 1, "volume is the block less the pocket");
  assert.equal(await page.locator("#inspector .seg .on, #inspector .seg button.on").first().textContent(), "Cut", "the inspector shows the cut");
  await shot("extrude-2-cut");
});

await step("one undo restores the pad", async () => {
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  const f = await feat("e2");
  assert.deepEqual(f, { op: "add", distance: 5, name: "Extrude 2" });
});

await step("dragging back out returns to added material", async () => {
  await drag(160);
  assert.equal((await feat("e2")).op, "cut");
  await drag(-260);
  const f = await feat("e2");
  assert.equal(f.op, "add");
  assert.equal(f.name, "Extrude 2");
  assert.ok(Math.abs(await vol() - (32000 + 100 * f.distance)) < 1);
});

await step("the first extrude cannot become a cut", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature("e1")); await waitBuild();
  await drag(400);
  const f = await feat("e1");
  assert.equal(f.op, "add");
  assert.ok(f.distance > 0);
});

await step("Direction: Edge runs the extrusion along a picked straight edge, Normal goes back to the profile normal", async () => {
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "extrude", units: "mm", features }); }, doc);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 }); await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("e2")); await waitBuild();
  const before = await vol();
  await page.locator('#inspector .field:has(> label:text-is("Direction")) button:text-is("Edge")').click();
  assert.equal(await page.evaluate(() => window.mill.state.mode.slot), "along", "Edge starts the edge pick");
  // Click one of the vertical edges of the block: an edge square to the profile plane leaves the pad as it was.
  const box = await page.evaluate(() => { const r = window.mill.viewer.dom.getBoundingClientRect(); return [r.left, r.top]; });
  for (const [x, y] of [[-20, -20], [20, -20], [-20, 20], [20, 20]]) {
    const at = await page.evaluate((p) => window.mill.viewer.project(p), [x, y, 10]);
    await page.mouse.click(box[0] + at[0], box[1] + at[1]);
    await settle(300);
    if (await page.evaluate(() => window.mill.state.mode.kind) !== "pickRefs") break;
  }
  await waitBuild();
  const along = await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").along);
  assert.ok(along && Math.abs(Math.abs(along[2]) - 1) < 1e-9, `the edge sets the direction: ${JSON.stringify(along)}`);
  assert.ok(Math.abs(await vol() - before) < 1e-6, "a direction square to the profile keeps the pad");
  // A slanted direction: the pad, 10 x 10 mm and d long along (1, 0, 1), is 100 d / sqrt 2 in volume.
  const d = (await feat("e2")).distance;
  await page.evaluate(() => { window.__r = window.mill.state.result; const f = window.mill.state.doc.features.find((g) => g.id === "e2"); f.along = [1, 0, 1]; window.mill.setDocument(JSON.parse(JSON.stringify(window.mill.state.doc))); });
  await page.waitForFunction(() => window.mill.state.result !== window.__r, null, { timeout: 30000 }); await waitBuild();
  assert.ok(Math.abs(await vol() - (before - 100 * d + (100 * d) / Math.SQRT2)) < 1e-3, "the slanted pad");
  await page.evaluate(() => window.mill.actions.selectFeature("e2")); await waitBuild();
  await page.locator('#inspector .field:has(> label:text-is("Direction")) button:text-is("Normal")').click(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").along), undefined);
  assert.ok(Math.abs(await vol() - before) < 1e-3, "back along the normal");
});

await step("Taper leans the walls in toward the far end of a blind extrude", async () => {
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "extrude", units: "mm", features }); }, doc);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 }); await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("e2")); await waitBuild();
  const before = await vol();
  const d = (await feat("e2")).distance;
  assert.equal(await page.locator('#inspector input[data-key="taper"]').count(), 1, "the panel has one Taper field");
  await page.click('#inspector input[data-key="taper"]'); await page.keyboard.press("Meta+a"); await page.keyboard.type("10"); await page.keyboard.press("Enter"); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").taper), 10);
  // A 10 mm square pad d high whose far end is smaller by 2 d tan(10 degrees): a frustum.
  const b = 10 - 2 * d * Math.tan((10 * Math.PI) / 180);
  assert.ok(Math.abs(await vol() - (before - 100 * d + (d / 3) * (100 + 10 * b + b * b))) < 1e-3, "the frustum");
  await page.click('#inspector input[data-key="taper"]'); await page.keyboard.press("Meta+a"); await page.keyboard.type("0"); await page.keyboard.press("Enter"); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").taper), undefined);
  assert.ok(Math.abs(await vol() - before) < 1e-3, "no taper, the straight pad");
});

await step("End 2 Up to next grows the second direction of a pad until it meets the part", async () => {
  // The pad drawn 8 mm above the block, 5 mm high. Direction 2 at its first distance (5 mm) leaves a gap of 3 mm;
  // Up to next fills the gap.
  const above = [...doc.slice(0, 2), { ...doc[2], plane: { kind: "base", name: "XY", offset: 28 } }, doc[3]];
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "extrude", units: "mm", features }); }, above);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 }); await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("e2")); await waitBuild();
  await page.locator('#inspector label.check:has-text("Direction 2") input').check(); await waitBuild();
  assert.equal(await page.locator('#inspector .field:has(> label:text-is("End 2"))').count(), 1, "the panel has End 2");
  await page.locator('#inspector .field:has(> label:text-is("End 2")) button:text-is("Up to next")').click(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").upToNext2), true);
  assert.equal(await page.locator('#inspector input[data-key="distance2"]').count(), 0, "no Distance 2 field");
  assert.ok(Math.abs(await vol() - (32000 + 100 * 13)) < 1e-3, "the pad reaches the block");
  await page.locator('#inspector .field:has(> label:text-is("End 2")) button:text-is("Distance")').click(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e2").upToNext2), undefined);
  assert.equal(await page.locator('#inspector input[data-key="distance2"]').count(), 1, "Distance 2 is back");
  assert.ok(Math.abs(await vol() - (32000 + 100 * 10)) < 1e-3, "5 mm each way, short of the block");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
