// Projected edges in the profile editor: the Project tool, a constraint picked straight on an edge of the part,
// and a hole that follows the edge when the part changes. Real mouse events.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-project-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(120); };
const drag = async (a, b) => { await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 }); await page.mouse.move(b[0], b[1], { steps: 4 }); await page.mouse.up(); await settle(150); };
const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const key = async (k) => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(k); await settle(60); };
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
// Plate from x = 0 to x = 60, y = -15 to 15, 10 thick.
const doc = { format: "mill-part", version: 1, name: "project", units: "mm", features: [
  { id: "s1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 30, y: 0, w: 60, h: 30 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 10, op: "add" },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();

await step("the Project tool brings an edge of the top face into the profile", async () => {
  await page.evaluate(() => { const m = window.mill; const top = m.state.result.faces.find((f) => f.planar && f.n[2] > 0.99); m.actions.startSketch({ kind: "face", sig: { c: top.c, n: top.n, name: top.name } }, "cut"); });
  await waitBuild();
  await key("y");
  assert.ok(await page.locator('#banner [data-tool="Project"].active').count());
  assert.ok(await page.locator('#ov-sketch path[stroke="#7048e8"]').count() >= 4, "the edges of the face are offered");
  await click(await skPt(60, 5)); // the right edge
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.type, "poly"); assert.ok(p.external && p.external.name, "the guide records the edge");
  near(p.pts[0][0], 60); near(p.pts[1][0], 60);
  assert.match(await page.textContent(".dp-shape .dp-name"), /Projected edge/);
  // A projected edge does not move.
  await key("v");
  await drag(await skPt(60, 5), await skPt(50, 5));
  near(await st("m.sketcher.profiles[0].pts[0][0]"), 60);
});

await step("a hole placed 8 mm in from the projected edge, and on the middle line picked straight from the part", async () => {
  await key("c");
  await drag(await skPt(30, 6), await skPt(33, 6));
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  await page.evaluate(() => window.mill.sketcher.addDim({ id: "d8", kind: "pline", a: { kind: "origin" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 8, la: { index: 0, edge: 0 } }));
  await settle(150);
  near(await st("m.sketcher.profiles[1].x"), 52);
  // Coincident tool: the circle center, then the bottom edge of the face, which is not yet in the profile.
  await key("i");
  await click(await skPt(52, 6));
  await click(await skPt(20, -15));
  const shapes = await st("m.sketcher.profiles");
  assert.equal(shapes.length, 3, "the picked edge was projected");
  assert.ok(shapes[2].external);
  near(shapes[1].y, -15);
  assert.equal(await st("m.sketcher.dims.filter((d) => d.kind === 'online').length"), 1);
  await page.evaluate(() => { const m = window.mill.sketcher; m.removeDim(m.dims.find((d) => d.kind === "online").id); }); await settle(100);
  await page.evaluate(() => { const m = window.mill.sketcher; m.profiles[1].y = 0; m.resolve(); m.render(); });
  await key("v");
  await shot("project-1-editor");
});

await step("the cut follows the edge when the plate is made wider", async () => {
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const holeX = () => st("s.result.faces.find((f) => !f.planar).c[0]");
  near(await holeX(), 52);
  // Widen the plate from 60 to 90, keeping its left edge at x = 0.
  await page.evaluate(() => window.mill.actions.selectFeature("s1")); await settle(200);
  await page.evaluate(() => { const m = window.mill; m.edit(() => { const r = m.state.doc.features[0].profiles[0]; r.w = 90; r.x = 45; }); });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await holeX(), 82);
  const guide = await st("s.doc.features.find((f) => f.type === 'sketch' && f.id !== 's1').profiles[0]");
  near(guide.pts[0][0], 90);
  await shot("project-2-follows");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
