// Measure tool: real mouse clicks on faces, edges and corners; the panel text and the drawn annotation.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 14).join(" | ")}`); await shot(`fail-measure-${name.replace(/\W+/g, "_")}`); }
};
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
// A 60 x 40 x 20 block (z 0 to 20), a boss of radius 8 on top (z 20 to 30) at x = 15, a through hole of radius 5 at x = -15.
await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "measure", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" },
  { id: "s2", name: "Sketch 2", type: "sketch", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "circle", x: 15, y: 0, r: 8 }] },
  { id: "e2", name: "Extrude 2", type: "extrude", sketch: "s2", distance: 10, op: "add" },
  { id: "s3", name: "Sketch 3", type: "sketch", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "circle", x: -15, y: 0, r: 5 }] },
  { id: "e3", name: "Extrude 3", type: "extrude", sketch: "s3", distance: 20, op: "cut" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(500);
await page.evaluate(() => window.mill.viewer.setFurniture(false));

// Client coordinates of a world point.
const px = (w) => page.evaluate((w) => { const v = window.mill.viewer; const r = v.dom.getBoundingClientRect(); const p = v.project(w); return [r.left + p[0], r.top + p[1]]; }, w);
const clickAt = async (w) => { const [x, y] = await px(w); await page.mouse.move(x, y); await page.mouse.click(x, y); await settle(350); };
const view = async (name) => { await page.evaluate((n) => window.mill.viewer.view(n, false), name); await settle(300); };
const rows = () => page.evaluate(() => Object.fromEntries(window.mill.measure.result().rows.map((r) => [r.label, r.text])));
const panelText = () => page.locator("#measurepanel").innerText();
const picks = () => page.evaluate(() => window.mill.measure.result().picks.length);

await step("button and key turn the mode on and off", async () => {
  assert.equal(await page.locator("#measurepanel").count(), 0);
  await page.click("#measurebtn"); await settle(200);
  assert.ok(await page.evaluate(() => window.mill.measure.active()));
  assert.equal(await page.locator("#measurepanel").count(), 1);
  assert.ok(await page.locator("#measurebtn.active").count());
  await page.keyboard.press("Escape"); await settle(200);
  assert.ok(!(await page.evaluate(() => window.mill.measure.active())));
  assert.equal(await page.locator("#measurepanel").count(), 0);
  await page.keyboard.press("m"); await settle(200);
  assert.ok(await page.evaluate(() => window.mill.measure.active()));
});

await step("distance between two parallel flat faces", async () => {
  await view("iso");
  await clickAt([-5, -12, 20]); // the top of the block
  let r = await rows();
  assert.ok(r.area && r.normal === "(0, 0, 1)", JSON.stringify(r));
  assert.ok(/^\d+(\.\d+)? mm²$/.test(r.area), r.area);
  await clickAt([15, 0, 30]); // the top of the boss
  r = await rows();
  assert.equal(r.distance, "10 mm", JSON.stringify(r));
  assert.equal(r.relation, "parallel");
  assert.equal(r.ΔZ, "10 mm");
  const label = await page.evaluate(() => [...document.querySelectorAll("#measure-overlay text")].map((n) => n.textContent));
  assert.deepEqual(label, ["10 mm"]);
  assert.equal(await page.locator("#measure-overlay line").count(), 1);
  await shot("measure-1-face-distance");
});

await step("third click starts over", async () => {
  assert.equal(await picks(), 2);
  await clickAt([-5, -12, 20]);
  assert.equal(await picks(), 1);
  assert.equal(await page.locator("#measure-overlay line").count(), 0);
  assert.ok((await panelText()).includes("area ="));
});

await step("circular edges: center distance and radius", async () => {
  await page.evaluate(() => window.mill.measure.clear());
  await view("top");
  await clickAt([-15 + 5, 0, 20]); // the hole rim
  let r = await rows();
  assert.equal(r.radius, "5 mm"); assert.equal(r.diameter, "10 mm");
  assert.equal(r.length, "31.416 mm");
  await clickAt([15 + 8, 0, 30]); // the boss rim
  r = await rows();
  assert.equal(r["center distance"], "31.623 mm", JSON.stringify(r));
  assert.equal(await page.locator("#measure-overlay line").count(), 2, "closest-point line and center line");
  await shot("measure-2-circles-top");
});

await step("cylindrical face: radius, diameter and axis", async () => {
  await page.evaluate(() => window.mill.measure.clear());
  await view("front");
  await clickAt([15, -8, 25]);
  const r = await rows();
  assert.equal(r.radius, "8 mm"); assert.equal(r.diameter, "16 mm");
  assert.equal(r.axis, "(0, 0, 1)");
  assert.ok(/^\d+(\.\d+)? mm²$/.test(r.area), r.area);
  await shot("measure-3-cylinder-front");
});

await step("corners snap, with signed components", async () => {
  await page.evaluate(() => window.mill.measure.clear());
  await view("top");
  const [x, y] = await px([30, 20, 20]);
  await page.mouse.move(x + 3, y - 2); await settle(250);
  assert.equal(await page.locator("#measure-overlay .mdot.hover").count(), 1, "corner is highlighted under the pointer");
  await page.mouse.click(x + 3, y - 2); await settle(350);
  let r = await rows();
  assert.deepEqual([r.X, r.Y, r.Z], ["30 mm", "20 mm", "20 mm"]);
  await clickAt([-30, -20, 20]);
  r = await rows();
  assert.equal(r["minimum distance"], "72.111 mm", JSON.stringify(r) + await page.evaluate(() => JSON.stringify(window.mill.measure.result().picks)));
  assert.equal(r.ΔX, "−60 mm"); assert.equal(r.ΔY, "−40 mm"); assert.equal(r.ΔZ, "0 mm");
  assert.ok((await panelText()).includes("−60 mm"));
  await shot("measure-4-vertices");
});

await step("angle between faces and edges through the hooks", async () => {
  await page.evaluate(() => window.mill.measure.clear());
  const ids = await page.evaluate(() => { const f = window.mill.state.result.faces; const e = window.mill.state.result.edges;
    return { bottom: f.find((m) => m.planar && m.n[2] < -0.9).id, side: f.find((m) => m.planar && m.n[1] < -0.9).id,
      edge: e.find((m) => m.type === "LINE" && Math.abs(m.d[0]) > 0.99 && m.m[1] < -19 && m.m[2] < 1).id }; });
  await page.evaluate((i) => window.mill.measure.pick({ kind: "face", id: i.bottom }), ids);
  await page.evaluate((i) => window.mill.measure.pick({ kind: "face", id: i.side }), ids);
  let r = await rows();
  assert.equal(r.angle, "90°", JSON.stringify(r) + await page.evaluate(() => JSON.stringify(window.mill.measure.result().error))); assert.equal(r.relation, "perpendicular");
  await page.evaluate((i) => window.mill.measure.pick({ kind: "face", id: i.bottom }), ids);
  await page.evaluate((i) => window.mill.measure.pick({ kind: "edge", id: i.edge }), ids);
  r = await rows();
  assert.equal(r.angle, "0°"); assert.equal(r.relation, "parallel");
  await page.evaluate(() => window.mill.measure.pick({ kind: "vertex", p: [30, -20, 0] }));
  r = await page.evaluate(() => window.mill.measure.result().picks.length);
  assert.equal(r, 1);
});

await step("click a value to copy it", async () => {
  const btn = page.locator("#measurepanel .mval").first();
  await btn.click(); await settle(100);
  assert.ok(await btn.evaluate((b) => b.classList.contains("copied")));
  await shot("measure-5-panel");
});

await step("leaving the mode restores normal picking", async () => {
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.locator("#measure-overlay *").count(), 0);
  await view("iso");
  const [x, y] = await px([-5, -12, 20]);
  await page.mouse.click(x, y); await settle(250);
  assert.equal(await page.evaluate(() => window.mill.state.sel.length), 1, "a click selects a face again");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
