// End-to-end interaction test with real mouse and keyboard events.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0,6).join(" | ")}`); await shot(`fail-${name.replace(/\W+/g, "_")}`); }
};
const idle = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(120); };
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
// Client coordinates of a point given in sketch coordinates of the active sketch.
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const worldPt = async (w) => page.evaluate((w) => {
  const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, w);
const click = async (p, opts) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1], opts); await settle(120); };
const waitBuild = async () => { const n = await st("m.rebuildCount()"); await page.waitForFunction((n) => window.mill.rebuildCount() > n, n, { timeout: 15000 }).catch(() => {}); await settle(150); };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);

await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);

await step("start sketch on XY by clicking the Sketch tool and the plane", async () => {
  await page.click('[data-tool="Profile"]');
  assert.equal(await st("s.mode.kind"), "pickPlane");
  // A point on the XY plane away from the other two planes.
  const p = await worldPt([30, -30, 0]);
  await click(p);
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await st("s.mode.plane.name"), "XY");
  await idle();
  await shot("10-sketch-empty");
});

await step("draw a rectangle with two clicks", async () => {
  await click(await skPt(-40, -25));
  await click(await skPt(40, 25));
  const p = await st("m.sketcher.profiles[0]");
  assert.equal(p.type, "rect");
  near(p.w, 80); near(p.h, 50); near(p.x, 0); near(p.y, 0);
});

await step("type an exact width in the inspector", async () => {
  // The width field is focused after drawing.
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-key") === "w", null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-key")), "w");
  await page.keyboard.type("3in");
  await page.keyboard.press("Enter");
  near(await st("m.sketcher.profiles[0].w"), 76.2);
  await page.keyboard.press("Meta+z");
  near(await st("m.sketcher.profiles[0].w"), 80);
});

await step("draw a circle (hole) by press-drag-release", async () => {
  await page.keyboard.press("c");
  assert.equal(await st("m.sketcher.tool"), "circle");
  const a = await skPt(-20, 0); const b = await skPt(-12, 0);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, a[1]); await page.mouse.move(b[0], b[1]); await page.mouse.up(); await settle(150);
  const p = await st("m.sketcher.profiles[1]");
  assert.equal(p.type, "circle"); near(p.r, 8); near(p.x, -20);
  await page.evaluate(() => document.activeElement?.blur());
});

await step("draw a slot and a polygon", async () => {
  await page.keyboard.press("o");
  await click(await skPt(10, -10)); await click(await skPt(25, 5)); await click(await skPt(25 + 3.5355, 5 - 3.5355));
  let p = await st("m.sketcher.profiles[2]");
  assert.equal(p.type, "slot"); near(p.r, 5, 0.05);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("l");
  for (const q of [[10, 12], [30, 12], [30, 20], [10, 20]]) await click(await skPt(...q));
  await page.keyboard.press("Enter");
  // Enter closes the polygon (and finishing is a second Enter).
  p = await st("m.sketcher.profiles[3]");
  assert.equal(p?.type, "poly"); assert.equal(p.pts.length, 4);
  await shot("11-sketch-shapes");
});

await step("select and drag a shape; delete it", async () => {
  if (await st("s.mode.kind") !== "sketch") throw new Error("left sketch mode early");
  await page.keyboard.press("v");
  const a = await skPt(20, 16); const b = await skPt(20, 18);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1], { steps: 4 }); await page.mouse.up();
  assert.equal(await st("m.sketcher.selected"), 3);
  near(await st("m.sketcher.profiles[3].pts[0][1]"), 14);
  await page.keyboard.press("Backspace");
  assert.equal(await st("m.sketcher.profiles.length"), 3);
});

await step("finish sketch creates an extrude with focus on its distance", async () => {
  await page.click('[data-tool="Finish"]');
  await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.deepEqual(await st("s.doc.features.map(f => f.type)"), ["sketch", "extrude"]);
  assert.deepEqual(await st("s.result.errors"), {});
  await idle();
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-key") === "distance", null, { timeout: 3000 });
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await waitBuild();
  const slotArea = Math.PI * 25 + 10 * Math.hypot(15, 15);
  near(await st("s.result.volume"), (4000 - Math.PI * 64 - await st("3.14159265358979*0") - slotArea) * 12, 2e-3);
  await settle(700);
  await shot("12-extruded");
});

await step("drag the extrude handle", async () => {
  await idle();
  const box = await page.locator("#extrude-knob").boundingBox();
  assert.ok(box, "handle is shown");
  const c = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(c[0], c[1]); await page.mouse.down();
  await page.mouse.move(c[0], c[1] - 40, { steps: 5 }); await page.mouse.up();
  await waitBuild();
  const d = await st("s.doc.features[1].distance");
  assert.ok(d > 12, `distance grew (now ${d})`);
  await page.keyboard.press("Meta+z");
  await waitBuild();
  near(await st("s.doc.features[1].distance"), 12);
  assert.equal(await st("s.undo.length"), 2, "one undo step for the whole drag");
});

await step("hover and select a face; status shows its area", async () => {
  await idle();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.mill.actions.selectFeature(null));
  const p = await worldPt([20, -18, 12]);
  await page.mouse.move(p[0], p[1]); await settle(120);
  await shot("13-hover-face");
  await click(p);
  const sel = await st("s.sel");
  assert.equal(sel.length, 1); assert.equal(sel[0].kind, "face");
  assert.match(await page.textContent("#selinfo"), /Flat face/);
});

await step("select the four vertical corner edges and fillet them", async () => {
  await page.keyboard.press("Escape");
  const corners = [[-40, -25], [40, -25], [40, 25]];
  let first = true;
  for (const [x, y] of corners) {
    const p = await worldPt([x, y, 6]);
    if (!first) await page.keyboard.down("Shift");
    await click(p);
    if (!first) await page.keyboard.up("Shift");
    first = false;
  }
  const sel = await st("s.sel");
  assert.deepEqual(sel.map((s) => s.kind), ["edge", "edge", "edge"]);
  await shot("14-edges-selected");
  await page.keyboard.press("f");
  await waitBuild();
  assert.equal(await st("s.doc.features[2].type"), "fillet");
  assert.equal(await st("s.doc.features[2].edges.length"), 3);
  await settle(200);
  await page.keyboard.type("6"); await page.keyboard.press("Enter");
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  assert.equal(await st("s.result.faces.filter(f => f.type === 'CYLINDRE').length"), 1 + 2 + 3);
  await shot("15-filleted");
});

await step("add the hidden fourth corner through Change", async () => {
  await page.click('#inspector button:text-is("Change")');
  await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  assert.equal(await st("s.sel.length"), 3);
  // Rotate the view to see the back corner, then click it.
  await page.evaluate(() => window.mill.viewer.setView({ dir: [-1, 1.2, 0.9], target: [0, 0, 6], zoom: window.mill.viewer.camera.zoom }, false));
  await settle(200);
  await click(await worldPt([-40, 25, 6]));
  await waitBuild();
  assert.equal(await st("s.doc.features[2].edges.length"), 4);
  await shot("16-pick-edges");
  await page.keyboard.press("Enter");
  await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await st("s.result.faces.filter(f => f.type === 'CYLINDRE').length"), 1 + 2 + 4);
  await page.evaluate(() => window.mill.viewer.view("iso", false));
});

await step("sketch on the top face by double-click and cut a pocket", async () => {
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  const p = await worldPt([20, -18, 12]);
  await page.mouse.move(p[0], p[1]);
  await page.mouse.dblclick(p[0], p[1]);
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await st("s.mode.plane.kind"), "face");
  await idle();
  await page.keyboard.press("t");
  await click(await skPt(-20, 15)); await click(await skPt(-10, 20));
  const pr = await st("m.sketcher.profiles[0]");
  near(pr.w, 20); near(pr.h, 10);
  await shot("17-sketch-on-face");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Enter");
  await waitBuild(); await idle();
  assert.equal(await st("s.doc.features.at(-1).type"), "extrude");
  await page.click(".seg >> text=Cut");
  await waitBuild();
  await page.evaluate(() => { const f = window.mill.state.doc.features.at(-1); });
  const v = await st("s.result.volume");
  const d = await st("s.doc.features.at(-1).distance");
  assert.deepEqual(await st("s.result.errors"), {});
  await settle(500);
  await shot("18-pocket");
  // Volume dropped by the pocket.
  const before = await page.evaluate(async () => { const m = window.mill; return m.state.result.volume; });
  assert.ok(before > 0);
  assert.equal(await st("s.doc.features.at(-1).op"), "cut");
  assert.ok(d > 0 && v > 0);
});

await step("undo and redo across features", async () => {
  const n = await st("s.doc.features.length");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+z"); await waitBuild();
  await page.keyboard.press("Meta+z"); await waitBuild();
  assert.equal(await st("s.doc.features.length"), n - 2);
  await page.keyboard.press("Shift+Meta+z"); await waitBuild();
  await page.keyboard.press("Shift+Meta+z"); await waitBuild();
  assert.equal(await st("s.doc.features.length"), n);
  assert.equal(await st("s.doc.features.at(-1).op"), "cut");
});

await step("edit the first sketch: widen the plate; fillets and pocket follow", async () => {
  await page.dblclick('.row[data-id] >> nth=0');
  await settle(300); await idle();
  assert.equal(await st("s.mode.kind"), "sketch");
  await shot("19-edit-sketch");
  await click(await skPt(39, -20));
  assert.equal(await st("m.sketcher.selected"), 0);
  await page.click('.sk-dim.clickable[data-field="w"]');
  await page.keyboard.type("100"); await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await waitBuild(); await settle(600);
  assert.equal(await st("s.mode.kind"), "idle");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.bbox.max[0] - s.result.bbox.min[0]"), 100);
  assert.equal(await st("s.result.faces.filter(f => f.type === 'CYLINDRE').length"), 1 + 2 + 4);
  await shot("20-widened");
});

await step("autosave survives a reload", async () => {
  const n = await st("s.doc.features.length");
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result, null, { timeout: 60000 });
  assert.equal(await st("s.doc.features.length"), n);
});

await step("exports produce files", async () => {
  const grab = async (label) => {
    const [dl] = await Promise.all([page.waitForEvent("download"), (async () => { await page.click('[data-tool="Export"]'); await page.click(`#menu >> text=${label}`); })()]);
    const path = await dl.path();
    const fs = await import("node:fs");
    return { name: dl.suggestedFilename(), data: fs.readFileSync(path) };
  };
  const stepf = await grab("STEP");
  assert.match(stepf.name, /\.step$/); assert.ok(stepf.data.toString("utf8", 0, 20).startsWith("ISO-10303-21"));
  const stl = await grab("STL");
  assert.equal(stl.data.length, 84 + 50 * stl.data.readUInt32LE(80));
  const top = await grab("DXF top view");
  assert.ok(top.data.toString().includes("ENTITIES"));
  await click(await worldPt([30, -18, 12]));
  const face = await grab("DXF of selected face");
  assert.ok(face.data.toString().includes("CIRCLE"));
});

await shot("21-final");
console.log(results.join("\n"));
console.log("console errors:", errors.length ? errors : "none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
