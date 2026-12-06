// Line-and-arc outlines in the sketch: tangent arcs drawn with the A key, bending an edge by its middle handle,
// corner fillets from the panel, and the point-on-line constraint. Real mouse events throughout.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-lines-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const worldPt = async (w) => page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, w);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(110); };
const drag = async (a, b) => { await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 }); await page.mouse.move(b[0], b[1], { steps: 4 }); await page.mouse.up(); await settle(150); };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const blur = () => page.evaluate(() => document.activeElement?.blur());
const key = async (k) => { await blur(); await page.keyboard.press(k); await settle(60); };
const prof = (i) => st(`m.sketcher.profiles[${i}]`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(600); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);

await step("draw a tab: three lines, then a tangent half circle back to the start", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  await key("l");
  // Up the left side, across... the outline runs (-20,-20) -> (20,-20) -> (20,10) then an arc over the top to (-20,10), then closes.
  for (const [x, y] of [[-20, -20], [20, -20], [20, 10]]) await click(await skPt(x, y));
  await key("a");
  await shot("lines-1-arc-preview");
  await click(await skPt(-20, 10));
  await page.keyboard.press("Enter"); await settle(150);
  await key("v");
  const p = await prof(0);
  assert.equal(p.type, "poly");
  assert.equal(p.pts.length, 4);
  // Tangent to the vertical edge at (20, 10): a half circle, counterclockwise.
  near(p.bulge[2], 1, 1e-6);
  assert.equal(p.bulge[0] || 0, 0); assert.equal(p.bulge[3] || 0, 0);
  await shot("lines-2-tab");
});

await step("the edge labels show the arc radius", async () => {
  if (await st("m.sketcher.selected") === null) await click(await skPt(0, 0));
  const txt = await page.evaluate(() => [...document.querySelectorAll("#sketch-overlay text, svg text")].map((t) => t.textContent).join("|"));
  assert.ok(/R 20/.test(txt), `labels: ${txt.slice(0, 200)}`);
});

await step("dragging the middle handle of the bottom edge bends the edge into an arc", async () => {
  if (await st("m.sketcher.selected") === null) await click(await skPt(0, 0)); // select the outline
  assert.equal(await st("m.sketcher.selected"), 0);
  await drag(await skPt(0, -20), await skPt(0, -25));
  const p = await prof(0);
  // Edge 0 runs left to right; a point below the chord is on the right of travel: counterclockwise, positive bulge.
  near(p.bulge[0], 5 / 20, 1e-6);
  await shot("lines-3-bent");
});

await step("dragging the handle back onto the chord makes the edge straight again", async () => {
  await drag(await skPt(0, -25), await skPt(0, -20));
  const p = await prof(0);
  assert.equal(p.bulge[0] || 0, 0);
});

await step("the arc drawn with A carries a tangent constraint and stays tangent when a corner is dragged", async () => {
  const d = await st("m.sketcher.dims");
  assert.equal(d.length, 1); assert.equal(d[0].kind, "tangent");
  assert.deepEqual([d[0].la, d[0].lb], [{ index: 0, edge: 1 }, { index: 0, edge: 2 }]);
  await drag(await skPt(20, 10), await skPt(26, 10));
  const p = await prof(0);
  assert.ok(Math.abs(p.pts[2][0] - 26) < 0.5, `corner x ${p.pts[2][0]}`);
  const side = Math.atan2(p.pts[2][1] - p.pts[1][1], p.pts[2][0] - p.pts[1][0]);
  const chord = Math.atan2(p.pts[3][1] - p.pts[2][1], p.pts[3][0] - p.pts[2][0]);
  let diff = chord - 2 * Math.atan(p.bulge[2]) - side; diff -= 2 * Math.PI * Math.round(diff / (2 * Math.PI));
  near(diff, 0, 1e-5);
  await shot("lines-3b-tangent");
  await page.evaluate(() => window.mill.actions.undo()); await settle(200);
  const q = await prof(0);
  assert.deepEqual(q.pts[2], [20, 10]); near(q.bulge[2], 1, 1e-6);
  if (await st("m.sketcher.selected") === null) await click(await skPt(0, 0));
});

await step("fillet all corners from the panel rounds the two straight corners", async () => {
  const f = page.locator('#inspector [data-key="fall"] input, #inspector input[data-key="fall"]').first();
  await f.click(); await page.keyboard.press("Meta+a"); await page.keyboard.type("4"); await page.keyboard.press("Enter"); await settle(250);
  const p = await prof(0);
  assert.deepEqual(p.fillet, [4, 4, 4, 4]);
  await shot("lines-4-fillets");
});

await step("finish and extrude: the volume matches the closed form", async () => {
  await blur();
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  const d = await st("s.doc.features.at(-1).distance");
  // 40 x 30 rectangle, a half disk of radius 20 on top, two filleted corners at the bottom (the corners that
  // touch the arc are not filleted).
  const area = 40 * 30 + Math.PI * 400 / 2 - 2 * (1 - Math.PI / 4) * 16;
  near(await st("s.result.volume"), area * d, 1e-6);
  await shot("lines-5-solid");
});

await step("point on line: a circle center goes onto a slanted edge and stays there when dragged", async () => {
  await page.evaluate(() => {
    window.__r = window.mill.state.result;
    window.mill.setDocument({ format: "mill-part", version: 1, name: "online", units: "mm", features: [
      { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [
        { type: "poly", pts: [[-30, -20], [30, -20], [30, 25]] }, { type: "circle", x: -15, y: 15, r: 3 } ] } ] });
  });
  await settle(800);
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await key("i");
  // The slanted edge runs from (30, 25) to (-30, -20); pick the edge away from its ends and middle, then the circle center.
  await click(await skPt(15, 13.75));
  await click(await skPt(-15, 15));
  await key("v");
  const d = await st("m.sketcher.dims");
  assert.equal(d.length, 1); assert.equal(d[0].kind, "online");
  const onLine = async () => { const c = await prof(1); return 60 * (c.y + 20) - 45 * (c.x + 30); };
  near(await onLine(), 0, 1e-4);
  const c0 = await prof(1);
  await drag(await skPt(c0.x, c0.y), await skPt(c0.x + 12, c0.y - 6));
  near(await onLine(), 0, 1e-4);
  const c1 = await prof(1);
  assert.ok(Math.hypot(c1.x - c0.x, c1.y - c0.y) > 3, "the circle moved along the line");
  await shot("lines-6-online");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
