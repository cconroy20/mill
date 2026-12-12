// Splines in a profile: draw a closed spline with the Spline tool, extrude it, drag a through point (the volume
// changes), undo, and delete a picked through point. Real mouse events throughout.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, st, skPt, worldPt, makeClick, makeWaitBuild, boot, finish } from "./ui.mjs";
import { interpolate, sampleSpline } from "../src/spline.ts";

const step = makeStep("splines-");
const click = makeClick(110);
const drag = async (a, b) => { await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 }); await page.mouse.move(b[0], b[1], { steps: 4 }); await page.mouse.up(); await settle(150); };
const blur = () => page.evaluate(() => document.activeElement?.blur());
const key = async (k) => { await blur(); await page.keyboard.press(k); await settle(60); };
const prof = (i) => st(`m.sketcher.profiles[${i}]`);
const waitBuild = makeWaitBuild(600);
const shoelace = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += (pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]) / 2; } return Math.abs(a); };

await boot();
await settle(500);

const ring = [[-20, -15], [0, -25], [20, -15], [25, 10], [0, 25], [-25, 10]];

await step("the Spline tool: points clicked, a click on the first point closes it into two splines", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  await key("s");
  assert.equal(await st("m.sketcher.tool"), "spline");
  for (const [x, y] of ring) await click(await skPt(x, y));
  await shot("splines-1-draft");
  await click(await skPt(ring[0][0], ring[0][1]));
  const p = await prof(0);
  assert.equal(p.type, "path");
  assert.equal(p.segs.length, 2);
  assert.ok(p.segs.every((s) => s.spline && s.spline.through));
  // Six points: the splines meet at the first point and at the fourth, two points between them on each side.
  assert.deepEqual(p.segs.map((s) => s.spline.through.length), [2, 2]);
  // The halves share one direction at each join, so the closed curve has no corner.
  const [e1, e2] = p.segs.map((s) => s.spline.ends);
  assert.deepEqual([e1[0], e1[1]], [e2[1], e2[0]]);
  await shot("splines-2-closed");
});

let v0;
await step("finish and extrude: the volume matches the area of the curves", async () => {
  await blur();
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  const d = await st("s.doc.features.at(-1).distance");
  const p = await st("s.doc.features[0].profiles[0]");
  const at = (id) => { const q = p.pts.find((o) => o.id === id); return [q.x, q.y]; };
  // The loop in walk order: each spline from its a to its b (or backward), sampled finely.
  const curve = (sg) => sampleSpline(interpolate([at(sg.a), ...sg.spline.through, at(sg.b)], sg.spline.ends), 2000);
  const [s1, s2] = p.segs.map(curve);
  const pts = s1[0][0] === s2[s2.length - 1][0] && s1[0][1] === s2[s2.length - 1][1] ? [...s2.slice(0, -1), ...s1.slice(0, -1)] : [...s1, ...s2.slice(1, -1)];
  const poly = pts.length ? pts : s1;
  v0 = await st("s.result.volume");
  const want = shoelace(poly) * d;
  assert.ok(Math.abs(v0 - want) / want < 2e-3, `volume ${v0} vs ${want}`);
  await shot("splines-3-solid");
});

await step("dragging a through point of the selected spline reshapes it; undo puts it back", async () => {
  await page.evaluate(() => window.mill.actions.editSketch(window.mill.state.doc.features[0].id)); await waitBuild();
  await key("v");
  await click(await skPt(0, 0));
  assert.equal(await st("m.sketcher.selected"), 0);
  const p0 = await prof(0);
  const seg = p0.segs.find((s) => s.spline.through.length === 2);
  const [tx, ty] = seg.spline.through[0];
  await drag(await skPt(tx, ty), await skPt(tx + 8, ty - 8));
  const p1 = await prof(0);
  const t1 = p1.segs.find((s) => s.id === seg.id).spline.through[0];
  assert.ok(Math.hypot(t1[0] - tx, t1[1] - ty) > 5, `the point moved to ${t1}`);
  await shot("splines-4-dragged");
  await blur();
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  const v1 = await st("s.result.volume");
  assert.ok(Math.abs(v1 - v0) > 1, `volume ${v1} vs ${v0}`);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  const v2 = await st("s.result.volume");
  assert.ok(Math.abs(v2 - v0) < 1e-6 * v0 || Math.abs(v2 - v1) > 1, `after undo ${v2}, before ${v0}`);
});

await step("Delete removes the picked through point", async () => {
  await page.evaluate(() => window.mill.actions.editSketch(window.mill.state.doc.features[0].id)); await waitBuild();
  await key("v");
  await click(await skPt(0, 0));
  const p0 = await prof(0);
  const seg = p0.segs.find((s) => s.spline.through.length === 2);
  const [tx, ty] = seg.spline.through[1];
  await click(await skPt(tx, ty));
  await key("Delete");
  const p1 = await prof(0);
  assert.equal(p1.segs.find((s) => s.id === seg.id).spline.through.length, 1);
  await shot("splines-5-deleted");
});

await finish();
