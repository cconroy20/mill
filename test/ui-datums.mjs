// Reference planes and axes: the Datum menu, a plane offset from a selected face, a profile on the plane, a click on the
// plane in the view, a mirror across the plane, an axis on a picked edge with a pattern around the axis, and the
// features that go with a deleted plane.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-datums-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`);
// The page coordinates of a point of the model.
const screen = (p) => page.evaluate((p) => { const v = window.mill.viewer; const q = v.project(p); const r = v.dom.getBoundingClientRect(); return [r.left + q[0], r.top + q[1]]; }, p);
const menu = async (item) => {
  await page.click('[data-tool="Datum"]'); await settle(150);
  await page.locator("#menu button", { hasText: item }).click(); await settle(200);
};
// A block 40 x 20 x 10 with a hole of radius 3 at (10, 10).
const doc = { format: "mill-part", version: 1, name: "block", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 10, w: 40, h: 20 }, { type: "circle", x: 10, y: 10, r: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 10, op: "add" },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();

await step("Datum > Plane with the top face selected makes a plane 10 above the face", async () => {
  const at = await screen([30, 10, 10]);
  await page.mouse.click(at[0], at[1]); await settle(250);
  assert.equal(await st("s.sel.length"), 1);
  await menu("Plane"); await waitBuild();
  const f = await st("s.doc.features[2]");
  assert.equal(f.type, "plane");
  assert.equal(f.name, "Plane 1");
  assert.equal(f.from.kind, "face");
  assert.equal(f.offset, 10);
  near(await st("s.result.frames[s.doc.features[2].id].o[2]"), 20);
  assert.equal(await page.inputValue('#inspector select[data-key="plane-from"]'), "face");
  assert.equal(await st("m.viewer.datumMeshes.length"), 1);
  await shot("datums-1-plane");
  // The offset typed in the panel moves the plane.
  const field = page.locator('#inspector input[data-key="offset"]');
  await field.fill("5"); await field.press("Enter"); await waitBuild();
  near(await st("s.result.frames[s.doc.features[2].id].o[2]"), 15);
});

await step("Profile with the plane open draws on the plane, and a click on the plane opens the plane", async () => {
  await page.click('[data-tool="Profile"]'); await settle(300);
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.deepEqual(await st("s.mode.plane"), { kind: "datum", id: await st("s.doc.features[2].id") });
  await page.click("#sketch-cancel"); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  await page.evaluate(() => window.mill.actions.selectFeature(null)); await settle(200);
  // A corner of the plane square reaches past the part.
  const corner = await page.evaluate(() => { const v = window.mill.viewer; const g = v.datumMeshes[0].geometry.attributes.position; return [g.getX(1), g.getY(1), g.getZ(1)]; });
  const mid = await page.evaluate(() => { const m = window.mill.state; const b = m.result.bbox; return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, 15]; });
  const p = corner.map((v, k) => mid[k] + 0.9 * (v - mid[k]));
  const at = await screen(p);
  await page.mouse.click(at[0], at[1]); await settle(300);
  assert.equal(await st("s.selFeature"), await st("s.doc.features[2].id"));
});

await step("the Mirror panel offers the plane, and the mirror crosses the plane", async () => {
  // A plane at the right end of the block, from the YZ plane, offset 40.
  await page.evaluate(() => window.mill.edit(() => window.mill.state.doc.features.push({ id: "pr", type: "plane", name: "Plane 2", from: { kind: "base", name: "YZ" }, angle: 0, offset: 40 })));
  await waitBuild();
  await page.evaluate(() => window.mill.state.sel = []);
  await page.click('[data-tool="Mirror"]'); await waitBuild();
  const seg = page.locator("#inspector .seg button", { hasText: "Plane 2" });
  assert.equal(await seg.count(), 1);
  await seg.click(); await waitBuild();
  assert.equal(await st("s.doc.features.at(-1).datum"), "pr");
  near(await st("s.result.bbox.max[0]"), 80);
  near(await st("s.result.bbox.min[0]"), 0);
});

await step("Datum > Axis waits for an edge; the rim of the hole gives an axis the Pattern panel offers", async () => {
  await menu("Axis");
  assert.deepEqual(await st("[s.mode.kind, s.mode.slot]"), ["pickDatum", "axis"]);
  assert.match(await page.textContent("#banner"), /edge/);
  // The top rim of the hole, at the back of the circle.
  const at = await screen([10, 13, 10]);
  await page.mouse.click(at[0], at[1]); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  const ax = await st("s.doc.features.at(-1)");
  assert.equal(ax.type, "axis");
  assert.equal(ax.on.kind, "edge");
  const line = await st(`s.result.axes['${ax.id}']`);
  near(line.p[0], 10, 1e-6);
  near(line.p[1], 10, 1e-6);
  near(Math.abs(line.d[2]), 1);
  // A cut beside the hole, patterned around the axis.
  await page.evaluate(() => window.mill.edit(() => window.mill.state.doc.features.push(
    { id: "s9", type: "sketch", name: "Profile 9", plane: { kind: "base", name: "XY", offset: 10 }, profiles: [{ type: "circle", x: 16, y: 10, r: 1 }] },
    { id: "c9", type: "extrude", name: "Cut 9", sketch: "s9", distance: 10, op: "cut" },
  )));
  await waitBuild();
  await page.evaluate(() => window.mill.state.selFeature = "c9");
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  await page.locator("#inspector .seg button", { hasText: "Circular" }).click(); await waitBuild();
  await page.locator("#inspector .seg button", { hasText: "Axis 1" }).click(); await waitBuild();
  const pt = await st("s.doc.features.at(-1)");
  assert.equal(pt.datum, ax.id);
  assert.deepEqual(await st("s.result.errors"), {});
  await shot("datums-2-axis");
});

await step("deleting a plane takes the mirror across the plane with it, and undo brings both back", async () => {
  const n = await st("s.doc.features.length");
  await page.evaluate(() => window.mill.actions.deleteFeature("pr")); await waitBuild();
  assert.equal(await st("s.doc.features.some((f) => f.id === 'pr' || f.type === 'mirror')"), false);
  assert.equal(await st("s.doc.features.length"), n - 2);
  await page.keyboard.press("Meta+z"); await waitBuild();
  assert.equal(await st("s.doc.features.length"), n);
});

await step("the reference planes are hidden in the Render view and while a profile is drawn", async () => {
  assert.equal(await st("m.viewer.datumGroup.visible && m.viewer.furniture.visible"), true);
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await waitBuild();
  assert.equal(await st("m.viewer.furniture.visible"), false);
  await page.evaluate(() => window.mill.quickRender.toggle(false)); await waitBuild();
  await page.evaluate(() => window.mill.state.sel = []);
  await page.evaluate(() => window.mill.state.selFeature = null);
  await page.click('[data-tool="Profile"]'); await settle(200);
  const at = await screen([30, 15, 10]);
  await page.mouse.click(at[0], at[1]); await settle(300);
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await st("m.viewer.datumGroup.visible"), false);
  await page.click("#sketch-cancel"); await waitBuild();
  assert.equal(await st("m.viewer.datumGroup.visible"), true);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
