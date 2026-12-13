// The Ellipse tool: three clicks draw an ellipse as exact spline pieces, the panel edits its numbers, and the solid builds.
import assert from "node:assert/strict";
import { page, shot, settle, st, skPt, worldPt, makeClick, nearRel, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("ellipse-");
const click = makeClick(110);
const near = nearRel(1e-4, true);
const key = async (k) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(k); await settle(60); };
const typeInto = async (sel, text) => { await page.click(sel); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await settle(150); };
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(600); };
const radii = () => st(`(() => { const p = m.sketcher.profiles[0]; const c = [(p.pts[0].x + p.pts[2].x) / 2, (p.pts[0].y + p.pts[2].y) / 2]; return [Math.hypot(p.pts[0].x - c[0], p.pts[0].y - c[1]), Math.hypot(p.pts[1].x - c[0], p.pts[1].y - c[1]), c[0], c[1]]; })()`);

await boot();
await settle(500);

await step("three clicks draw an ellipse: center, end of the first axis, then the other radius", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  await key("q");
  assert.equal(await st("m.sketcher.tool"), "ellipse");
  await click(await skPt(0, 0));
  assert.equal(await st("m.sketcher.profiles.length"), 0);
  await click(await skPt(20, 0));
  assert.equal(await st("m.sketcher.profiles.length"), 0, "two clicks do not finish the ellipse");
  await click(await skPt(0, 8));
  assert.equal(await st("m.sketcher.profiles.length"), 1);
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.type, "path"); assert.equal(p.pts.length, 4); assert.equal(p.segs.length, 4);
  assert.ok(p.segs.every((s) => s.spline && s.spline.weights), "exact rational pieces");
  const [a, b, cx, cy] = await radii();
  near(a, 20, 1e-3); near(b, 8, 1e-3); near(cx, 0, 1e-3); near(cy, 0, 1e-3);
  await shot("ellipse-1-drawn");
});

await step("the panel edits radii, angle and center; undo takes the edit back", async () => {
  await key("v");
  await click(await skPt(20, 0)); // the end of the first axis
  assert.equal(await st("m.sketcher.selected"), 0);
  for (const k of ["x", "y", "ra", "rb", "rot"]) assert.equal(await page.locator(`#inspector input[data-key="${k}"]`).count(), 1, k);
  await typeInto('#inspector input[data-key="ra"]', "30");
  let [a, b] = await radii();
  near(a, 30, 1e-6); near(b, 8, 1e-6);
  await typeInto('#inspector input[data-key="rot"]', "90");
  const p = await st("m.sketcher.profiles[0]");
  near(p.pts[0].x, 0, 1e-6); near(p.pts[0].y, 30, 1e-6);
  await typeInto('#inspector input[data-key="x"]', "5");
  near((await radii())[2], 5, 1e-6);
  await page.keyboard.press("Meta+z"); await settle(150);
  near((await radii())[2], 0, 1e-6);
});

await step("the Dimension tool on the curve sets a radius, and the ellipse stays an ellipse", async () => {
  await key("d");
  assert.equal(await st("m.sketcher.tool"), "dim");
  // The ellipse is turned a quarter: its long axis runs up. A point of the curve near the end of the short axis.
  const t = (deg, b = 8) => [-b * Math.sin(deg * Math.PI / 180), 30 * Math.cos(deg * Math.PI / 180)];
  const minor = t(70);
  const P = await skPt(minor[0], minor[1]);
  await click(P);
  await page.waitForSelector(".sk-dimfield");
  near(Number(await page.inputValue(".sk-dimfield")), 8, 1e-3);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("5"); await page.keyboard.press("Enter"); await settle(200);
  let d = await st("m.sketcher.dims");
  assert.equal(d.length, 1);
  assert.equal(d[0].kind, "dist");
  let [a, b] = await radii();
  near(a, 30, 1e-6); near(b, 5, 1e-6);
  // The end of the long axis, from the curve a little way along.
  const major = t(30, 5);
  await click(await skPt(major[0], major[1]));
  await page.waitForSelector(".sk-dimfield");
  await page.keyboard.press("Meta+a"); await page.keyboard.type("25"); await page.keyboard.press("Enter"); await settle(200);
  d = await st("m.sketcher.dims");
  assert.equal(d.length, 2);
  [a, b] = await radii();
  near(a, 25, 1e-6); near(b, 5, 1e-6);
  assert.equal(await st("m.sketcher.problems.size"), 0);
  const p = await st("m.sketcher.profiles[0]");
  assert.ok(p.segs.every((s) => s.spline && s.spline.weights), "still exact rational pieces");
  await shot("ellipse-3-radii");
  await key("v");
});

await step("Offset of an ellipse adds a closed path of splines a distance away", async () => {
  await click(await skPt(0, 25)); // the end of the long axis
  assert.equal(await st("m.sketcher.selected"), 0);
  await page.click('#inspector .dp-cp:has-text("Offset")'); await settle(150);
  await typeInto('#inspector input[data-key="cp-dist"]', "2");
  await page.click('#inspector [data-key="cp-offset"]'); await settle(250);
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  const q = await st("m.sketcher.profiles[1]");
  assert.equal(q.type, "path"); assert.equal(q.segs.length, 4);
  assert.ok(q.segs.every((s) => s.spline && s.spline.through), "splines through the points of the offset curve");
  // The ends of the axes are 2 farther from the center.
  near(Math.hypot(q.pts[0].x, q.pts[0].y), 27, 1e-6);
  near(Math.hypot(q.pts[1].x, q.pts[1].y), 7, 1e-6);
  await shot("ellipse-4-offset");
  // Undo takes the copy back.
  await page.keyboard.press("Meta+z"); await settle(200);
  assert.equal(await st("m.sketcher.profiles.length"), 1);
});

await step("finishing the profile and extruding builds the elliptic cylinder", async () => {
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  const ext = await st("s.doc.features.find((f) => f.type === 'extrude')");
  assert.ok(ext, "finishing the profile made an extrude");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), Math.PI * 25 * 5 * ext.distance, 1e-3);
  await shot("ellipse-2-solid");
});

await finish();
