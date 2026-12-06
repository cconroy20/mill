// Named parameters: the Parameters panel, expressions in feature fields and sketch dimensions, renaming, undo.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-params-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const type = async (sel, text) => { await page.locator(sel).click(); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await waitBuild(); };
const XY = { kind: "base", name: "XY" };
// Plate 60 x 40 x 5 with one hole of radius 3, located by a horizontal dimension of 15 from the lower left corner.
const doc = { format: "mill-part", version: 1, name: "params", units: "mm", features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: -15, y: 0, r: 3 }],
    dims: [{ id: "d1", kind: "dx", a: { kind: "profile", index: 0, at: "c0" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 15 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 5, op: "add" },
] };
const AREA = 2400 - Math.PI * 9;

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => { window.__r = window.mill.state.result; window.mill.setDocument(d); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await waitBuild();

await step("the Parameters panel is a panel of its own: closed at first, opened from the View menu, and says what a parameter is", async () => {
  assert.equal(await page.isVisible("#params"), false);
  assert.equal(await page.locator("#left #params").count(), 0, "no longer in the left panel");
  await page.evaluate(() => window.mill.runCommand("view", "params")); await settle(200);
  assert.equal(await page.isVisible("#params"), true);
  assert.match(await page.textContent("#params"), /A parameter is a named number, such as t = 6/);
  // The close button puts the panel away; the menu brings the panel back, and the choice outlives a restart.
  await page.click('#params [data-key="params-close"]'); await settle(150);
  assert.equal(await page.isVisible("#params"), false);
  await page.evaluate(() => window.mill.runCommand("view", "params")); await settle(200);
  assert.equal(await page.isVisible("#params"), true);
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-params")), "1");
  const box = await page.locator("#params").boundingBox(), left = await page.locator("#left").boundingBox();
  assert.ok(box.x >= left.x + left.width, "the panel stands in the view, clear of the left panel");
});

await step("add two parameters, one built from the other", async () => {
  await page.locator("#params .pm-add").click(); await settle(150);
  await page.keyboard.type("t"); await page.keyboard.press("Enter"); await settle(150);
  await type('#params [data-key="pe0"]', "6");
  await page.locator("#params .pm-add").click(); await settle(150);
  await page.keyboard.type("inset"); await page.keyboard.press("Enter"); await settle(150);
  await type('#params [data-key="pe1"]', "2 * t + 1");
  assert.deepEqual(await st("s.doc.params"), [{ name: "t", expr: "6" }, { name: "inset", expr: "2 * t + 1" }]);
  assert.match(await page.locator("#params .pm-row").nth(1).locator(".pm-val").textContent(), /= 13/);
});

await step("an extrude distance typed as an expression follows the parameter", async () => {
  await page.evaluate(() => window.mill.actions.selectFeature("e1")); await settle(300);
  await type('#inspector [data-key="distance"]', "t * 2");
  assert.equal(await st("s.doc.features[1].distance"), 12);
  assert.deepEqual(await st("s.doc.features[1].exprs"), { distance: "t * 2" });
  near(await st("s.result.volume"), AREA * 12);
  assert.ok(await page.locator('#inspector [data-key="distance"]').evaluate((e) => e.classList.contains("has-expr")));
  await shot("params-1-extrude");
  await type('#params [data-key="pe0"]', "4");
  assert.equal(await st("s.doc.features[1].distance"), 8);
  near(await st("s.result.volume"), AREA * 8);
  assert.equal(await page.locator('#inspector [data-key="distance"]').inputValue(), "8");
});

await step("focusing the field shows the expression; a plain number removes the expression", async () => {
  await page.locator('#inspector [data-key="distance"]').click(); await settle(100);
  assert.equal(await page.locator('#inspector [data-key="distance"]').inputValue(), "t * 2");
  await page.keyboard.press("Escape"); await settle(100);
  assert.deepEqual(await st("s.doc.features[1].exprs"), { distance: "t * 2" });
  await type('#inspector [data-key="distance"]', "5");
  assert.equal(await st("s.doc.features[1].exprs"), undefined);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.deepEqual(await st("s.doc.features[1].exprs"), { distance: "t * 2" });
  assert.equal(await st("s.doc.features[1].distance"), 8);
});

await step("a sketch dimension typed with a parameter moves the hole when the parameter changes", async () => {
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await type('#inspector [data-key="dim:d1"]', "inset");
  assert.equal(await st("m.sketcher.dims[0].expr"), "inset");
  assert.equal(await st("m.sketcher.dims[0].value"), 9);
  await page.evaluate(() => document.activeElement?.blur());
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  assert.equal(await st("s.doc.features[0].dims[0].expr"), "inset");
  const holeX = () => st("s.result.faces.filter((f) => !f.planar).map((f) => f.c[0])");
  assert.ok((await holeX()).some((x) => Math.abs(x - (-30 + 9)) < 1e-6), `hole x at 9: ${await holeX()}`);
  await type('#params [data-key="pe0"]', "7");
  assert.equal(await st("s.doc.features[0].dims[0].value"), 15);
  assert.equal(await st("s.doc.features[1].distance"), 14);
  near(await st("s.result.volume"), AREA * 14);
  // The hole center sits 15 mm from the left edge of the plate (x = -30).
  const holes = await st("s.result.faces.filter((f) => !f.planar).map((f) => f.c[0])");
  assert.ok(holes.some((x) => Math.abs(x - (-30 + 15)) < 1e-6), `hole x: ${holes}`);
  await shot("params-2-sketch");
});

await step("a shape field takes a parameter name and follows the parameter", async () => {
  await page.evaluate(() => window.mill.actions.editSketch("s1")); await waitBuild();
  await page.click('.dp-shape[data-shape="1"]'); await settle(150);
  await type('#inspector input[data-key="r"]', "t / 2");
  assert.equal(await st("m.sketcher.profiles[1].exprs.r"), "t / 2");
  near(await st("m.sketcher.profiles[1].r"), 3.5);
  assert.ok(await page.locator('#inspector input[data-key="r"].has-expr').count());
  await page.evaluate(() => document.activeElement?.blur());
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  await type('#params [data-key="pe0"]', "8");
  near(await st("s.doc.features[0].profiles[1].r"), 4);
  near(await st("s.result.volume"), (2400 - Math.PI * 16) * 16);
  await type('#params [data-key="pe0"]', "7");
  near(await st("s.doc.features[0].profiles[1].r"), 3.5);
});

await step("renaming a parameter rewrites the expressions that use the name", async () => {
  await type('#params [data-key="pn0"]', "thick");
  assert.equal(await st("s.doc.params[1].expr"), "2 * thick + 1");
  assert.deepEqual(await st("s.doc.features[1].exprs"), { distance: "thick * 2" });
  assert.equal(await st("s.doc.features[1].distance"), 14);
});

await step("bad names and a parameter in use are refused; an unknown name in a field is refused", async () => {
  await type('#params [data-key="pn1"]', "mm");
  assert.equal(await st("s.doc.params[1].name"), "inset");
  await page.locator("#params .pm-row").first().hover();
  await page.locator("#params .pm-row").first().locator(".pm-del").click(); await settle(200);
  assert.equal(await st("s.doc.params.length"), 2);
  await page.evaluate(() => window.mill.actions.selectFeature("e1")); await settle(300);
  const f = page.locator('#inspector [data-key="distance"]');
  await f.click(); await page.keyboard.press("Meta+a"); await page.keyboard.type("nope + 1"); await page.keyboard.press("Enter"); await settle(200);
  assert.ok(await f.evaluate((e) => e.classList.contains("bad")));
  await page.keyboard.press("Escape"); await settle(100);
  assert.equal(await st("s.doc.features[1].distance"), 14);
});

await step("a parameter with an error says why, and the part keeps its last numbers", async () => {
  await type('#params [data-key="pe0"]', "thick + 1");
  assert.match(await page.locator("#params .pm-err").first().textContent(), /Depends on itself/);
  assert.equal(await st("s.doc.features[1].distance"), 14);
  await shot("params-3-error");
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.params[0].expr"), "7");
});

await step("parameters are saved with the part and come back on reload", async () => {
  await settle(600);
  await page.reload(); await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 }); await waitBuild();
  assert.deepEqual(await st("s.doc.params.map((p) => p.name)"), ["thick", "inset"]);
  assert.equal(await page.locator("#params .pm-row").count(), 2);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
