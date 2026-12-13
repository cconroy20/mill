// One Extrude tool: the two-way arrow adds material when dragged away from the part and cuts when dragged into the part.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, makeWaitBuild, boot, finish } from "./ui.mjs";

const step = makeStep("extrude-", 4);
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
const waitBuild = makeWaitBuild(700);
const knob = async () => { const b = await page.locator("#extrude-knob").boundingBox(); assert.ok(b, "handle is shown"); return [b.x + b.width / 2, b.y + b.height / 2]; };
const drag = async (dy) => { const c = await knob(); await page.mouse.move(c[0], c[1]); await page.mouse.down(); await page.mouse.move(c[0], c[1] + dy, { steps: 10 }); await page.mouse.up(); await waitBuild(); };

await boot();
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

const setDoc = async (features) => {
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "extrude", units: "mm", features }); }, features);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await waitBuild();
};
const line = (x1, y1, x2, y2) => ({ type: "path", next: 9, pts: [{ id: 1, x: x1, y: y1 }, { id: 2, x: x2, y: y2 }], segs: [{ id: 3, a: 1, b: 2 }] });
const field = async (key, text) => { await page.click(`#inspector input[data-key="${key}"]`); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await waitBuild(); };

await step("Thin wall extrudes an open line as a wall of a thickness, on one side or centered", async () => {
  // The block with a 30 mm line on its top face, extruded 10 mm up.
  await setDoc([...doc.slice(0, 2), { id: "s3", type: "sketch", name: "Sketch 3", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [line(-15, 0, 15, 0)] }, { id: "e3", type: "extrude", name: "Extrude 3", sketch: "s3", distance: 10, op: "add" }]);
  await page.evaluate(() => window.mill.actions.selectFeature("e3")); await waitBuild();
  assert.ok(await page.evaluate(() => !!window.mill.state.result.errors.e3), "an open profile is an error without a wall");
  assert.equal(await page.locator('#inspector .note:has-text("The profile is open")').count(), 1, "the panel says why");
  await page.locator('#inspector label.check:has-text("Thin wall") input').check(); await waitBuild();
  assert.equal(await page.evaluate(() => !!window.mill.state.result.errors.e3), false, "the wall builds");
  assert.equal(await page.locator('#inspector input[data-key="thin"]').count(), 1, "the panel has Wall thickness");
  assert.equal(await page.locator('#inspector input[data-key="taper"]').count(), 0, "a thin wall has no taper");
  await field("thin", "3");
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e3").thin), 3);
  assert.ok(Math.abs(await vol() - (32000 + 30 * 3 * 10)) < 1e-3, "the wall is 30 x 3 x 10");
  await page.locator('#inspector .field:has(> label:text-is("Wall side")) button:text-is("Centered")').click(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e3").thinSide), "mid");
  assert.ok(Math.abs(await vol() - (32000 + 30 * 3 * 10)) < 1e-3, "centered, the same volume");
  await shot("extrude-3-thin");
  await page.locator('#inspector label.check:has-text("Thin wall") input').uncheck(); await waitBuild();
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((g) => g.id === "e3").thin), undefined);
});

await step("Rib fills the space between a line and the part: the toolbar button makes it from the selected profile", async () => {
  // An L of two arms 10 thick and 20 deep, with the inside corner at (10, 10), and a line across the corner at mid depth.
  const L = { type: "poly", pts: [[0, 0], [60, 0], [60, 10], [10, 10], [10, 60], [0, 60]] };
  await setDoc([
    { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [L] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 20, op: "add" },
    { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [line(30, 10, 10, 30)] },
  ]);
  const part = await vol();
  assert.equal(await page.locator('#tools [data-tool="Rib"]').count(), 1, "the toolbar has Rib");
  await page.evaluate(() => window.mill.actions.selectFeature("s2")); await waitBuild();
  await page.locator('#tools [data-tool="Rib"]').click(); await waitBuild();
  const rib = await page.evaluate(() => window.mill.state.doc.features.find((g) => g.type === "rib"));
  assert.ok(rib && rib.sketch === "s2" && rib.thickness > 0, "a rib is made from the profile");
  assert.equal(await page.evaluate(() => Object.keys(window.mill.state.result.errors).length), 0, "the rib builds");
  assert.ok(Math.abs(await vol() - (part + 200 * rib.thickness)) < 1e-3, "the triangle between the line and the corner");
  await field("thickness", "4");
  assert.ok(Math.abs(await vol() - (part + 800)) < 1e-3, "4 thick");
  assert.equal(await page.locator('#inspector .field:has(> label:text-is("Grows toward")) button.on, #inspector .field:has(> label:text-is("Grows toward")) button:text-is("Auto")').count() > 0, true);
  // Pointing the rib away from the corner leaves open space: the panel reports the error.
  const wrong = await page.evaluate(() => { const r = window.mill.state.doc.features.find((g) => g.type === "rib"); return r.id; });
  for (const side of ["Left", "Right"]) {
    await page.locator(`#inspector .field:has(> label:text-is("Grows toward")) button:text-is("${side}")`).click(); await waitBuild();
    const err = await page.evaluate((id) => window.mill.state.result.errors[id] ?? "", wrong);
    if (err) assert.match(err, /does not meet the part on the side picked/);
    else assert.ok(Math.abs(await vol() - (part + 800)) < 1e-3, "the side that meets the part");
  }
  await shot("extrude-4-rib");
});

await finish();
