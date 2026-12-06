// Construction shapes in the sketch: a centerline from the Line tool, symmetry about that line, tangency for a
// handle-bent edge, and a solid built without the guides. Real mouse events throughout.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-construction-${name.replace(/\W+/g, "_")}`); }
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
const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const key = async (k) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(k); await settle(60); };
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(600); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);

await step("X then the Line tool: two clicks make a centerline", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  await key("x");
  assert.ok(await page.locator('#banner [data-tool="Construction"].active').count(), "the Construction button shows as on");
  await key("l");
  await click(await skPt(0, -30)); await click(await skPt(0, 30));
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.type, "poly"); assert.equal(p.pts.length, 2); assert.equal(p.construction, true);
  assert.equal(await st("m.sketcher.drawing"), false);
  await key("x");
  assert.equal(await page.locator('#banner [data-tool="Construction"].active').count(), 0);
  assert.equal(await st("m.sketcher.profiles[0].construction"), true, "X with a drawing tool leaves the finished centerline alone");
});

await step("two circles are made symmetric about the centerline", async () => {
  await key("c");
  await drag(await skPt(-15, 5), await skPt(-15, 9));
  await drag(await skPt(12, -4), await skPt(12, 0));
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  await key("m");
  await click(await skPt(0, 20)); // the centerline
  await click(await skPt(-15, 5)); await click(await skPt(12, -4));
  const d = await st("m.sketcher.dims.find((q) => q.kind === 'symmetric')");
  assert.ok(d && d.la, "a symmetric constraint about the line");
  const [a, b] = [await st("m.sketcher.profiles[1]"), await st("m.sketcher.profiles[2]")];
  near(a.x, -b.x); near(a.y, b.y);
  await key("v");
  await shot("construction-1-symmetric");
});

await step("a rectangle around the circles; the sketch builds without the centerline", async () => {
  await key("r");
  await drag(await skPt(-25, -15), await skPt(25, 20));
  await key("v");
  // With the Select tool, X changes the selected shape: the rectangle becomes a guide and then a built shape again.
  assert.equal(await st("m.sketcher.selected"), 3);
  await key("x"); assert.equal(await st("m.sketcher.profiles[3].construction"), true);
  await key("x"); assert.equal(await st("m.sketcher.profiles[3].construction"), undefined);
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const r = await st("s.doc.features[0].profiles.find((p) => p.type === 'circle').r");
  const h = await st("s.doc.features[1].distance");
  near(await st("s.result.volume"), (50 * 35 - 2 * Math.PI * r * r) * h, 1e-3);
  await shot("construction-2-solid");
});

await step("Tangent tool: a line and the arc edge next to the line", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "t", units: "mm", features: [
    { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "poly", pts: [[-20, -10], [20, -10], [20, 10], [-20, 10]], bulge: [0, 0.6, 0, 0] }] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 5, op: "add" }] }));
  await waitBuild();
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await key("g");
  await click(await skPt(0, -10)); // bottom line
  const mid = await st("(() => { const p = m.sketcher.profiles[0]; return [20 + 0.6 * 10, 0]; })()");
  await click(await skPt(mid[0], mid[1])); // the arc on the right side
  const d = await st("m.sketcher.dims.find((q) => q.kind === 'tangent')");
  assert.ok(d && d.lb && d.lb.edge === 1 && d.la.edge === 0, JSON.stringify(d));
  assert.equal(await st("m.sketcher.problems.size"), 0);
  // Tangent to the bottom line at (20, -10): the arc leaves along +x, a half circle up to (20, 10).
  near(await st("m.sketcher.profiles[0].bulge[1]"), 1, 1e-3);
  await key("v");
  await shot("construction-3-tangent");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
