// Paths in the profile editor: a line chain ended open (Shift+Enter), a second chain that joins the first at shared
// points and closes the loop, a point dragged by its handle, and the solid built from the path. Real mouse events.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-paths-${name.replace(/\W+/g, "_")}`); }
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

await step("Shift+Enter ends a line chain open: a path with two open ends", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  await key("l");
  for (const [x, y] of [[-20, 10], [-20, -10], [20, -10], [20, 10]]) await click(await skPt(x, y));
  await key("Shift+Enter");
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.type, "path"); assert.equal(p.pts.length, 4); assert.equal(p.segs.length, 3);
  assert.equal(await st("m.sketcher.drawing"), false);
  assert.equal(await page.locator('#ov-sketch circle title').filter({ hasText: "Open end" }).count(), 2);
  await shot("paths-1-open");
});

await step("a second chain from one open end to the other joins the path and closes the loop", async () => {
  await key("l");
  await click(await skPt(20, 10));
  await click(await skPt(0, 20)); await click(await skPt(-20, 10));
  await key("Shift+Enter");
  assert.equal(await st("m.sketcher.profiles.length"), 1);
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.pts.length, 5); assert.equal(p.segs.length, 5);
  assert.equal(await page.locator('#ov-sketch circle title').filter({ hasText: "Open end" }).count(), 0);
  await key("v");
  await shot("paths-2-closed");
});

await step("dragging a point of the path moves both segments that meet there", async () => {
  if (await st("m.sketcher.selected") === null) await click(await skPt(0, 0));
  assert.equal(await st("m.sketcher.selected"), 0);
  await drag(await skPt(0, 20), await skPt(0, 26));
  const q = await st("m.sketcher.profiles[0].pts.find((o) => Math.abs(o.x) < 1e-6)");
  near(q.y, 26, 0.05);
  assert.equal(await st("m.sketcher.profiles[0].segs.length"), 5);
});

await step("the Horizontal tool on a slanted path segment levels the two end points only", async () => {
  const before = await st("m.sketcher.profiles[0].pts.map((o) => [o.x, o.y])");
  await page.evaluate(() => window.mill.sketcher.setTool("horizontal")); await settle(100);
  await click(await skPt(-15, 14)); // on the roof segment from (-20, 10) to the apex at (0, 26), away from its middle anchor
  const d = await st("m.sketcher.dims.find((q) => q.kind === 'horizontal')");
  assert.ok(d && /^v\d+$/.test(d.a.at) && /^v\d+$/.test(d.b.at), JSON.stringify(d));
  const pts = await st("m.sketcher.profiles[0].pts");
  const apex = pts.find((o) => Math.abs(o.x) < 1e-6);
  const left = pts.find((o) => Math.abs(o.x + 20) < 1e-6 && o.y > 0);
  near(apex.y, left.y);
  // The bottom corners did not move.
  assert.ok(pts.some((o) => Math.abs(o.x + 20) < 1e-6 && Math.abs(o.y + 10) < 1e-6) && pts.some((o) => Math.abs(o.x - 20) < 1e-6 && Math.abs(o.y + 10) < 1e-6), JSON.stringify(before));
  assert.equal(await st("m.sketcher.problems.size"), 0);
  await page.evaluate(() => { const m = window.mill.sketcher; m.removeDim(m.dims.find((q) => q.kind === "horizontal").id); }); await settle(100);
  await key("v");
  await click(await skPt(0, 0));
  if (await st("m.sketcher.selected") === null) await click(await skPt(0, 0));
  const y0 = await st("m.sketcher.profiles[0].pts.find((o) => Math.abs(o.x) < 1e-6).y");
  await drag(await skPt(0, y0), await skPt(0, 26));
});

await step("the closed path builds a solid; faces carry segment names", async () => {
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const pts = await st("s.doc.features[0].profiles[0].pts");
  const h = await st("s.doc.features[1].distance");
  // The outline is convex: order the points around the middle and take the shoelace area.
  const cx = pts.reduce((t, o) => t + o.x, 0) / pts.length, cy = pts.reduce((t, o) => t + o.y, 0) / pts.length;
  const ring = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  const area = Math.abs(ring.reduce((t, o, k) => t + o.x * ring[(k + 1) % ring.length].y - ring[(k + 1) % ring.length].x * o.y, 0)) / 2;
  near(await st("s.result.volume"), area * h, 1e-3);
  const names = await st("s.result.faces.map((f) => f.name).filter((n) => /\\.g\\d+$/.test(n)).length");
  assert.equal(names, 5);
  await shot("paths-3-solid");
});

await step("a path left open reports the open ends on the feature", async () => {
  await page.evaluate(() => { const d = JSON.parse(JSON.stringify(window.mill.state.doc)); d.features[0].profiles[0].segs.pop(); window.mill.setDocument(d); });
  await waitBuild();
  assert.match(Object.values(await st("s.result.errors")).join(" "), /2 open ends/);
});

await step("Trim: a keyhole from a circle and a rectangle, by clicking the pieces to remove", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "keyhole", units: "mm", features: [
    { id: "s1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 10 }, { type: "rect", x: 0, y: 17.5, w: 8, h: 25 }] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 2, op: "add" }] }));
  await waitBuild();
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await key("k");
  assert.ok(await page.locator('#banner [data-tool="Trim"].active').count(), "the Trim tool is on");
  const at = await skPt(0, 10);
  await page.mouse.move(at[0], at[1]); await settle(120);
  assert.equal(await page.locator('#ov-sketch path[stroke="#f08c00"][stroke-width="4"]').count(), 1, "the piece under the pointer is shown");
  await shot("paths-4-trim-hover");
  await click(at); // the arc of the circle inside the rectangle
  assert.equal(await st("m.sketcher.profiles.length"), 1);
  assert.equal(await st("m.sketcher.profiles[0].type"), "path");
  await click(await skPt(4, 7)); await click(await skPt(-4, 7)); await click(await skPt(0, 5));
  assert.equal(await page.locator('#ov-sketch circle title').count(), 0, "no open ends or branches are left");
  await key("v");
  await shot("paths-5-keyhole");
  // One undo step per trim.
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  assert.ok(await page.locator('#ov-sketch circle title').count() > 0);
  await page.evaluate(() => window.mill.actions.redo()); await settle(150);
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const yx = Math.sqrt(84), theta = 2 * Math.asin(0.4);
  near(await st("s.result.volume"), (Math.PI * 100 - 50 * (theta - Math.sin(theta)) + 8 * (30 - yx)) * 2, 1e-4);
  await shot("paths-6-keyhole-solid");
});

await step("Extend, Split and joining by a drag close an open path", async () => {
  // A hook: bottom edge, a short stub up the right side, and a lid that starts above the left end and overshoots on the right.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "hook", units: "mm", features: [
    { id: "s1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [
      { type: "path", next: 20, pts: [{ id: 1, x: -20, y: -10 }, { id: 2, x: 20, y: -10 }, { id: 3, x: 20, y: -4 }, { id: 4, x: -20, y: -3 }, { id: 5, x: -20, y: 10 }, { id: 6, x: 30, y: 10 }],
        segs: [{ id: 10, a: 1, b: 2 }, { id: 11, a: 2, b: 3 }, { id: 12, a: 4, b: 5 }, { id: 13, a: 5, b: 6 }] }] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 2, op: "add" }] }));
  await waitBuild();
  assert.match(Object.values(await st("s.result.errors")).join(" "), /open end/);
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await key("u");
  const stub = await skPt(20, -5);
  await page.mouse.move(stub[0], stub[1]); await settle(120);
  assert.equal(await page.locator('#ov-sketch path[stroke="#f08c00"][stroke-width="4"]').count(), 1, "the extension is shown");
  await click(stub);
  assert.ok(await st("m.sketcher.profiles[0].pts.some((o) => Math.abs(o.x - 20) < 1e-6 && Math.abs(o.y - 10) < 1e-6)"), "the stub reaches the lid");
  await key("k"); await click(await skPt(26, 10)); // the overhang of the lid
  await key("b"); await click(await skPt(0, -10)); // a point in the middle of the bottom edge
  // The constraint from splitting the lid went with the trimmed overhang; the split bottom edge has its own.
  assert.equal(await st("m.sketcher.dims.filter((d) => d.kind === 'parallel').length"), 1);
  // Drag the loose lower end of the left side down onto the corner: the two points become one.
  await key("v");
  await click(await skPt(-20, 3));
  assert.equal(await st("m.sketcher.selected"), 0);
  const before = await st("m.sketcher.profiles[0].pts.length");
  await drag(await skPt(-20, -3), await skPt(-19.7, -9.8));
  assert.equal(await st("m.sketcher.profiles[0].pts.length"), before - 1);
  assert.equal(await page.locator('#ov-sketch circle title').count(), 0, "the path is closed");
  await shot("paths-7-closed-by-tools");
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 40 * 20 * 2, 1e-4);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
