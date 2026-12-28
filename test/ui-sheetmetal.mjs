// Sheet metal features in the app: Edge Flange on a picked edge, Sketched Bend from a line of a profile, Sheet Cut
// from the shapes of a profile, Show Flat in the 3D view, and the flat pattern of the whole part.
import assert from "node:assert/strict";
import { page, shot, settle, errors, url, makeStep, st, makeWaitBuild, nearRel, finish } from "./ui.mjs";

const step = makeStep("sheetmetal-");
const waitBuild = makeWaitBuild(900);
const quarter = (Math.PI / 2) * (2 + 0.5 * 2);
const base = [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 40 }] },
  { id: "sm", type: "sheet", name: "Sheet 1", sketch: "s", thickness: 2, radius: 2, width: 20, kFactor: 0.5 },
];
const open = async (features) => {
  await page.evaluate((fs) => window.mill.setDocument({ format: "mill-part", version: 1, name: "tray", units: "mm", features: fs }), features);
  await waitBuild();
};
const menu = async (item) => { await page.click('#tools [data-tool="Sheet"]'); await settle(150); await page.locator("#menu button", { hasText: new RegExp(`^${item}$`) }).click(); };
const near = nearRel(1e-3);

await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("Edge Flange on the picked edge of a plate turns the end of the plate up", async () => {
  await open(base);
  assert.equal(await page.locator('#tools [data-tool="Sheet"]').count(), 1);
  await page.click('#tools [data-tool="Sheet"]');
  assert.deepEqual(await page.$$eval("#menu button", (b) => b.map((x) => x.textContent)), ["Sheet", "Edge Flange", "Miter Flange", "Sketched Bend", "Hem", "Jog", "Corner", "Sheet Cut", "Show Flat"]);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const e = window.mill.state.result.edges.find((q) => q.type === "LINE" && Math.abs(q.m[0] - 40) < 1e-6 && Math.abs(q.m[1]) < 1e-6 && Math.abs(q.m[2] - 2) < 1e-6);
    window.mill.state.sel = [{ kind: "edge", id: e.id }];
  });
  await menu("Edge Flange");
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 40 * (76 + quarter + 16) * 2);
  assert.ok((await st("s.result.bbox.max[2]")) > 19.9);
  for (const k of ["angle", "length", "start", "end"]) assert.ok(await page.locator(`#inspector input[data-key="${k}"]`).count(), k);
  await shot("sheetmetal-1-flange");
});

await step("the position of the flange moves the bend", async () => {
  await page.click('#inspector .seg >> text=Material outside');
  await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.type === 'edgeflange').position"), "outside");
  near(await st("s.result.volume"), 40 * (78 + quarter + 16) * 2);
});

await step("Show Flat lays the part flat in the 3D view and a second click folds it", async () => {
  await menu("Show Flat");
  await page.waitForFunction(() => window.mill.viewer.lastResult && Math.abs(window.mill.viewer.lastResult.bbox.max[2]) < 1e-6, null, { timeout: 20000 });
  const b = await st("m.viewer.lastResult.bbox");
  near(b.max[0] - b.min[0], 78 + quarter + 16, 1e-3);
  await shot("sheetmetal-2-flat-view");
  await menu("Show Folded");
  await settle(600);
  assert.ok((await st("m.viewer.lastResult.bbox.max[2]")) > 19);
});

await step("the flat pattern holds the flange and its bend", async () => {
  await page.click('#inspector [data-key="flat-pattern"], #inspector >> text=Flat Pattern');
  await page.waitForSelector("#flatdlg");
  await page.waitForFunction(() => document.querySelector("#flatprev svg"), null, { timeout: 30000 });
  assert.match(await page.textContent("#flatstatus"), /× 40 mm, 1 bend$/);
  await page.keyboard.press("Escape");
});

await step("Sketched Bend turns the part of a plate beyond a line", async () => {
  await open([
    ...base,
    { id: "l", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY" }, profiles: [{ type: "path", pts: [{ id: 1, x: 0, y: -30 }, { id: 2, x: 0, y: 30 }], segs: [{ id: 10, a: 1, b: 2 }], next: 20 }] },
  ]);
  await menu("Sketched Bend");
  await waitBuild();
  const f = await st("s.doc.features.find((q) => q.type === 'sketchbend')");
  assert.deepEqual([f.angle, f.side], [90, 1]);
  await page.click('#inspector .seg >> text=Right');
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 80 * 40 * 2);
  assert.ok((await st("s.result.bbox.max[2]")) > 30);
  await shot("sheetmetal-3-sketched-bend");
});

await step("Sheet Cut makes a hole that shows in the flat pattern", async () => {
  await open([
    ...base,
    { id: "h", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 10, y: 5, r: 3 }] },
  ]);
  await menu("Sheet Cut");
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), (80 * 40 - Math.PI * 9) * 2, 1e-4);
});

await step("Miter Flange on two picked edges makes both flanges and meets them at the corner", async () => {
  await open(base);
  await page.evaluate(() => {
    const at = (x, y) => window.mill.state.result.edges.find((q) => q.type === "LINE" && Math.abs(q.m[0] - x) < 1e-6 && Math.abs(q.m[1] - y) < 1e-6 && Math.abs(q.m[2] - 2) < 1e-6);
    window.mill.state.sel = [{ kind: "edge", id: at(40, 0).id }, { kind: "edge", id: at(0, 20).id }];
  });
  await menu("Miter Flange");
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  assert.equal(await st("s.doc.features.find((f) => f.type === 'miterflange').edges.length"), 2);
  near(await st("s.result.bbox.max[0]"), 40);
  near(await st("s.result.bbox.max[1]"), 20);
  assert.ok((await st("s.result.bbox.max[2]")) > 19.9);
  await shot("sheetmetal-4-miter");
});

await step("Corner set to Closed runs two edge flanges on until they meet, as the miter flange does", async () => {
  const flange = (id, name, m, d, len) => ({ id, type: "edgeflange", name, edge: { m, d, type: "LINE", len }, angle: 90, length: 20, position: "inside" });
  await open([...base, flange("ef", "Edge Flange 1", [40, 0, 2], [0, 1, 0], 40), flange("ef2", "Edge Flange 2", [-2, 20, 2], [1, 0, 0], 76),
    { id: "co", type: "corner", name: "Corner 1", a: "ef", b: "ef2", relief: "tear", close: "gap", gap: 0 }]);
  const gapVolume = await st("s.result.volume");
  await page.evaluate(() => window.mill.actions.selectFeature("co")); await settle(300);
  await page.locator("#inspector .seg button", { hasText: /^Closed$/ }).click();
  await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.id === 'co').close"), "closed");
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok((await st("s.result.volume")) > gapVolume, "the flanges grow to close the corner");
  near(await st("s.result.bbox.max[0]"), 40);
  near(await st("s.result.bbox.max[1]"), 20);
  // From outside the corner, where the two walls meet.
  await page.evaluate(() => window.mill.viewer.setView({ dir: [1, 1, 0.6], target: [30, 10, 8], zoom: window.mill.viewer.camera.zoom * 1.6 }, false)); await settle(300);
  await shot("sheetmetal-5-closed-corner");
});

await finish();
