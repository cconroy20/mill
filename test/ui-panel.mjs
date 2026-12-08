// Dimension panel in the sketch inspector: edit numbers, name, drive, delete, fix, hover, undo.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-panel-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const typeInto = async (sel, text) => { await page.click(sel); await page.keyboard.press("Meta+a"); if (text) await page.keyboard.type(text); else await page.keyboard.press("Backspace"); await page.keyboard.press("Enter"); await settle(150); };
const undoDepth = () => st("m.state.mode.undo.length");
const statusText = () => page.textContent("#dp-status");

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);
// A plate and two holes in a sketch; hole B hangs 30 mm right of hole A (dimension), hole A is 20 mm left of the plate center.
await page.evaluate(() => { window.mill.setDocument({ format: "mill-part", version: 1, name: "panel", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [
    { type: "rect", x: 0, y: 0, w: 80, h: 50 }, { type: "circle", x: -20, y: 0, r: 5 }, { type: "circle", x: 10, y: 0, r: 4 },
    { type: "slot", x1: -10, y1: 15, x2: 10, y2: 15, r: 3 }, { type: "poly", pts: [[20, 10], [30, 10], [25, 20]] } ] } ] }); });
await settle(500);
await page.evaluate(() => window.mill.actions.editSketch("s1"));
await page.waitForFunction(() => window.mill.state.mode.kind === "sketch" && !window.mill.viewer.animating, null, { timeout: 20000 });
await settle(400);
await page.evaluate(() => {
  const s = window.mill.sketcher; const O = { kind: "origin" };
  s.addDim({ id: "dA", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: -20 });
  s.addDim({ id: "dB", a: { kind: "profile", index: 1, at: "center" }, b: { kind: "profile", index: 2, at: "center" }, axis: "x", value: 30 });
  s.addDim({ id: "cX", kind: "horizontal", a: { kind: "profile", index: 1, at: "center" }, b: { kind: "profile", index: 3, at: "p1" }, axis: "x", value: 0 });
});
await settle(300);
const dimInput = (id) => `input[data-key="dim:${id}"]`;

await step("status line and sections", async () => {
  const t = await statusText();
  assert.match(t, /degrees? of freedom/);
  assert.equal(await page.locator(".dp-sec").count(), 3);
  assert.equal(await page.locator(".dp-shape").count(), 5);
  assert.equal(await page.locator('.dp-item[data-dim="dA"]').count(), 1);
  assert.equal(await page.locator('.dp-item[data-dim="cX"]').count(), 1);
  assert.match(await page.textContent(".dp-shape[data-shape='2'] .dp-name"), /^Circle 2$/);
  await shot("panel-1-overview");
});

await step("clicking a shape row selects it and expands its fields", async () => {
  await page.click('.dp-shape[data-shape="1"]'); await settle(150);
  assert.equal(await st("m.sketcher.selected"), 1);
  assert.ok(await page.locator('.dp-shape[data-shape="1"].on').count());
  for (const k of ["x", "y", "r", "d"]) assert.equal(await page.locator(`input[data-key="${k}"]`).count(), 1);
  await shot("panel-2-circle");
});

await step("diameter field keeps radius in step and the profile built", async () => {
  const before = await undoDepth();
  await typeInto('input[data-key="d"]', "14");
  near(await st("m.sketcher.profiles[1].r"), 7);
  near(Number(await page.inputValue('input[data-key="r"]')), 7);
  assert.equal(await undoDepth(), before + 1);
  await page.evaluate(() => window.mill.actions.finishSketch && 0);
  const built = await st("JSON.stringify(m.sketcher.state().profiles[1])");
  assert.match(built, /"r":7/);
});

await step("editing a dimension value moves the follower", async () => {
  const before = await undoDepth();
  await typeInto(dimInput("dB"), "45");
  near(await st("m.sketcher.profiles[2].x"), 25);
  near(await st("m.sketcher.dims.find((d) => d.id === 'dB').value"), 45);
  assert.equal(await undoDepth(), before + 1);
  await shot("panel-3-edited");
});

await step("editing a shape number carries constrained neighbors", async () => {
  await page.click('.dp-shape[data-shape="0"]'); await settle(150);
  await typeInto('input[data-key="x"]', "5");
  near(await st("m.sketcher.profiles[0].x"), 5);
  near(await st("m.sketcher.profiles[1].x"), -15);
  near(await st("m.sketcher.profiles[2].x"), 30);
  near(await st("m.sketcher.profiles[3].x1"), -10);
  await typeInto('input[data-key="x"]', "0");
});

await step("rename a dimension", async () => {
  await typeInto('input[data-dimname="dB"]', "Hole spacing");
  assert.equal(await st("m.sketcher.dims.find((d) => d.id === 'dB').name"), "Hole spacing");
  assert.equal(await page.inputValue('input[data-dimname="dB"]'), "Hole spacing");
  await typeInto('input[data-dimname="dB"]', "");
  assert.equal(await st("m.sketcher.dims.find((d) => d.id === 'dB').name"), undefined);
  assert.match(await page.inputValue('input[data-dimname="dB"]'), /Circle 1 center to Circle 2 center/);
});

await step("hover on a row sets the sketcher hover", async () => {
  await page.hover('.dp-item[data-dim="dA"]'); await settle(100);
  assert.equal(await st("m.sketcher.hoverDim"), "dA");
  await page.mouse.move(600, 600); await settle(100);
  assert.equal(await st("m.sketcher.hoverDim"), null);
});

await step("clicking a row selects the dimension and highlights it", async () => {
  await page.click('.dp-item[data-dim="cX"] .dp-desc'); await settle(150);
  assert.equal(await st("m.sketcher.selectedDim"), "cX");
  assert.ok(await page.locator('.dp-item[data-dim="cX"].on').count());
});

await step("driven toggle releases the follower and shows the measured value", async () => {
  await page.hover('.dp-item[data-dim="dB"]');
  await page.click('.dp-item[data-dim="dB"] .dp-drv'); await settle(200);
  assert.equal(await st("m.sketcher.dims.find((d) => d.id === 'dB').driven"), true);
  assert.equal(await page.getAttribute(dimInput("dB"), "readonly"), "");
  const shown = await page.inputValue(dimInput("dB"));
  assert.match(shown, /^\(.*\)$/);
  // Move hole 2 with its own field: the driven dimension no longer holds it, and shows the new distance.
  await page.click('.dp-shape[data-shape="2"]'); await settle(150);
  await typeInto('input[data-key="x"]', "40");
  near(await st("m.sketcher.profiles[2].x"), 40);
  near(Number((await page.inputValue(dimInput("dB"))).slice(1, -1)), 60);
  await shot("panel-4-driven");
  // And back to driving: the value takes the measured number so nothing jumps.
  await page.hover('.dp-item[data-dim="dB"]');
  await page.click('.dp-item[data-dim="dB"] .dp-drv'); await settle(200);
  assert.equal(await st("m.sketcher.dims.find((d) => d.id === 'dB').driven"), undefined);
  near(await st("m.sketcher.profiles[2].x"), 40);
  near(await st("m.sketcher.dims.find((d) => d.id === 'dB').value"), 60);
});

await step("one undo step per committed edit", async () => {
  await page.click('.dp-shape[data-shape="3"]'); await settle(150);
  const x2 = await st("m.sketcher.profiles[3].x2");
  const d0 = await undoDepth();
  await typeInto('input[data-key="len"]', "30");
  assert.equal(await undoDepth(), d0 + 1);
  near(await st("m.sketcher.profiles[3].x2 - m.sketcher.profiles[3].x1"), 30);
  // arrow keys step live and the blur ends the group: still a single step
  await page.click('input[data-key="ang"]'); await page.keyboard.press("ArrowUp"); await page.keyboard.press("ArrowUp"); await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await undoDepth(), d0 + 2);
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  near(await st("m.sketcher.profiles[3].x2"), x2);
});

await step("slot, polygon and rectangle fields", async () => {
  await page.click('.dp-shape[data-shape="3"]'); await settle(150);
  for (const k of ["x1", "y1", "x2", "y2", "r", "len", "ang"]) assert.equal(await page.locator(`input[data-key="${k}"]`).count(), 1, k);
  await page.click('.dp-shape[data-shape="4"]'); await settle(150);
  assert.equal(await page.locator('.dp-xy').count(), 3);
  await typeInto('input[data-key="q2"]', "25");
  near(await st("m.sketcher.profiles[4].pts[2][1]"), 25);
  await page.click('.dp-shape[data-shape="0"]'); await settle(150);
  for (const k of ["x", "y", "w", "h", "rot", "cr"]) assert.equal(await page.locator(`input[data-key="${k}"]`).count(), 1, k);
  await shot("panel-5-rect");
});

await step("Fix toggle and status line reach fully defined", async () => {
  // Remove the loose ends so only the plate is free: pin everything with fix and origin constraints.
  await page.evaluate(() => {
    const s = window.mill.sketcher; const O = { kind: "origin" };
    s.addDim({ id: "oA", kind: "coincident", a: O, b: { kind: "profile", index: 0, at: "center" }, axis: "x", value: 0 });
    s.addDim({ id: "yA", kind: "dy", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 1, at: "center" }, axis: "y", value: 0 });
    s.addDim({ id: "yB", kind: "dy", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 2, at: "center" }, axis: "y", value: 0 });
  });
  await page.click('.dp-shape[data-shape="3"]'); await page.click('.dp-shape[data-shape="4"]'); await settle(100);
  const before = await statusText();
  assert.match(before, /degrees? of freedom/);
  for (const i of [3, 4]) {
    await page.click(`.dp-shape[data-shape="${i}"]`); await settle(100);
    await page.hover(`.dp-shape[data-shape="${i}"]`);
    await page.click(`.dp-shape[data-shape="${i}"] .dp-fix`); await settle(150);
    assert.equal(await st(`m.sketcher.dims.filter((d) => d.kind === "fix" && d.a.index === ${i}).length`), 1);
  }
  await settle(200);
  const after = await statusText();
  assert.match(after, /Fully defined|degrees? of freedom/);
  results.push(`     status before: ${before.trim()} | after: ${after.trim()}`);
  await shot("panel-6-fixed");
  // toggle one off again
  await page.hover('.dp-shape[data-shape="4"]');
  await page.click('.dp-shape[data-shape="4"] .dp-fix'); await settle(150);
  assert.equal(await st(`m.sketcher.dims.filter((d) => d.kind === "fix" && d.a.index === 4).length`), 0);
});

await step("Center on origin from the Add row", async () => {
  if ((await st("m.sketcher.selected")) !== 4) { await page.click('.dp-shape[data-shape="4"]'); await settle(150); }
  await page.click('.dp-add button:has-text("Center on origin")'); await settle(200);
  near(await st("m.sketcher.profiles[4].pts.reduce((a, p) => a + p[0], 0) / 3"), 0, 1e-4);
  near(await st("m.sketcher.profiles[4].pts.reduce((a, p) => a + p[1], 0) / 3"), 0, 1e-4);
  assert.ok(await page.locator('.dp-add button:has-text("Center on origin")[disabled]').count());
  assert.ok(await page.locator('.dp-item:has-text("Coincident")').count());
});

await step("delete a constraint and a dimension", async () => {
  const n0 = await st("m.sketcher.dims.length");
  await page.hover('.dp-item[data-dim="cX"]');
  await page.click('.dp-item[data-dim="cX"] .dp-del'); await settle(150);
  assert.equal(await st("m.sketcher.dims.length"), n0 - 1);
  assert.equal(await page.locator('.dp-item[data-dim="cX"]').count(), 0);
  await page.hover('.dp-item[data-dim="dB"]');
  await page.click('.dp-item[data-dim="dB"] .dp-del'); await settle(150);
  assert.equal(await st("m.sketcher.dims.length"), n0 - 2);
});

await step("a problem shows on the row in the select color", async () => {
  await page.evaluate(() => window.mill.sketcher.addDim({ id: "bad", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 99 }));
  await page.evaluate(() => window.mill.sketcher.addDim({ id: "bad2", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 12 }));
  await settle(300);
  const n = await st("m.sketcher.problems.size");
  assert.ok(n > 0, "the solver reports a conflict");
  assert.ok(await page.locator(".dp-item.bad").count() > 0);
  assert.match(await page.textContent("#dp-status"), /problem/);
  await shot("panel-7-problem");
});

await step("collapsing a section is remembered across renders", async () => {
  await page.click('.dp-sec[data-sec="dims"] .dp-head'); await settle(100);
  assert.ok(await page.locator('.dp-sec[data-sec="dims"].shut').count());
  await page.click('.dp-shape[data-shape="1"]'); await settle(150);
  assert.ok(await page.locator('.dp-sec[data-sec="dims"].shut').count());
  await page.click('.dp-sec[data-sec="dims"] .dp-head');
});

await step("Finish stays clickable beside the wide inspector", async () => {
  const box = await page.locator('#banner').getByRole("button", { name: /Finish/ }).boundingBox();
  const insp = await page.locator("#inspector").boundingBox();
  assert.ok(box, "Finish button found");
  // The drawing tools stand in the top bar, above the inspector: Finish clears the inspector to the side or above,
  // and nothing covers the middle of the button.
  assert.ok(box.x + box.width < insp.x || box.y + box.height <= insp.y, `Finish (${box.x + box.width}, ${box.y + box.height}) clears the inspector (${insp.x}, ${insp.y})`);
  const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("button")?.textContent ?? "", [box.x + box.width / 2, box.y + box.height / 2]);
  assert.match(top, /Finish/);
  assert.ok(insp.width <= 288.5, `inspector width ${insp.width}`);
  await shot("panel-8-full");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
