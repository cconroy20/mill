// Holes found in an imported solid: a plate with four kinds of hole is exported to STEP and imported again, the
// holes are listed by size, and each group is made editable (filled and drilled again as a Hole feature).
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-foundholes-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const near = (a, b, tol = 1e-4) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

// Build the plate natively, then turn the part into a STEP import.
await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "plate", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 40 }, { type: "circle", x: -30, y: 10, r: 3 }, { type: "circle", x: -30, y: -10, r: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 12, op: "add" }] }));
await waitBuild();
await page.evaluate(() => {
  const m = window.mill; const top = m.state.result.faces.find((f) => f.planar && f.n[2] > 0.99);
  const face = { c: top.c, n: top.n, name: top.name };
  const base = (kind, x, extra) => ({ id: "h" + kind, type: "hole", name: kind, face, positions: [[x, 0]], kind, standard: "iso", size: "M5", fit: "normal", diameter: 5.5, throughAll: true, depth: 10, ...extra });
  m.edit(() => m.state.doc.features.push(
    base("simple", -10, { throughAll: false, depth: 7 }),
    base("counterbore", 10, { cboreDia: 10, cboreDepth: 5 }),
    base("countersink", 30, { cskDia: 11, cskAngle: 90 })));
});
await waitBuild();
const volume = await st("s.result.volume");
const stepText = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
await page.evaluate((text) => window.mill.setDocument({ format: "mill-part", version: 1, name: "imported plate", units: "mm", features: [{ id: "i", type: "import", name: "Import 1", format: "step", data: text }] }), stepText);
await page.waitForFunction(() => window.mill.state.doc.features[0]?.type === "import" && window.mill.state.result?.faces.length > 10, null, { timeout: 60000 });
await waitBuild();

await step("the Import inspector lists the holes by size", async () => {
  near(await st("s.result.volume"), volume, 1e-6);
  await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
  await page.click("#findholes");
  await page.waitForFunction(() => document.querySelectorAll(".found-hole").length > 0, null, { timeout: 30000 });
  const rows = await page.locator(".found-hole span").allTextContents();
  assert.equal(rows.length, 4, rows.join(" | "));
  assert.ok(rows.some((r) => /^2 × ⌀6 through$/.test(r)), rows.join(" | "));
  assert.ok(rows.some((r) => /^1 × ⌀5\.5 × 7 deep$/.test(r)), rows.join(" | "));
  assert.ok(rows.some((r) => /counterbore ⌀10 × 5/.test(r)), rows.join(" | "));
  assert.ok(rows.some((r) => /countersink ⌀11 at 90°/.test(r)), rows.join(" | "));
  await page.hover('.found-hole[data-group="0"]'); await settle(200);
  assert.ok((await st("s.sel.length")) > 0, "pointing at a row shows the holes");
  await shot("foundholes-1-list");
});

await step("Fill removes a group of holes, and undo brings the holes back", async () => {
  const before = await st("s.result.volume");
  const row = page.locator(".found-hole", { hasText: "2 × ⌀6 through" });
  await row.locator('button[data-act="fill"]').click();
  await page.waitForFunction((v) => window.mill.state.result.volume > v + 1, before, { timeout: 30000 }); await settle(500);
  assert.equal(await st("s.doc.features.length"), 3);
  assert.equal(await st("s.doc.features[2].name"), "Fill holes");
  assert.deepEqual(await st("s.result.errors"), {});
  // Two through holes of 6 mm: the volume gained is two cylinders through the plate.
  const gained = (await st("s.result.volume")) - before;
  const thick = await st("s.result.bbox.max[2] - s.result.bbox.min[2]");
  near(gained, 2 * Math.PI * 9 * thick, 1e-3);
  await page.evaluate(() => window.mill.actions.undo());
  await page.waitForFunction((v) => Math.abs(window.mill.state.result.volume - v) < 1e-6, before, { timeout: 30000 }); await settle(300);
  assert.equal(await st("s.doc.features.length"), 1);
  await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
});

await step("each group becomes a Hole feature with the same volume, and the new holes can be edited", async () => {
  for (let k = 0; k < 4; k++) {
    await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
    if (!(await page.locator(".found-hole").count())) { await page.click("#findholes"); await page.waitForFunction(() => document.querySelectorAll(".found-hole").length > 0, null, { timeout: 30000 }); }
    const n = await st("s.doc.features.length");
    await page.locator(".found-hole .btn").first().click();
    await page.waitForFunction((n) => window.mill.state.doc.features.length === n + 3, n, { timeout: 30000 });
    await waitBuild();
    assert.deepEqual(await st("s.result.errors"), {});
    near(await st("s.result.volume"), volume, 3e-4);
  }
  assert.equal(await st("s.doc.features.filter((f) => f.type === 'hole').length"), 4);
  await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
  await page.click("#findholes");
  await page.waitForFunction(() => /No round holes/.test(document.querySelector("#inspector").textContent), null, { timeout: 30000 });
  // Nothing is left to find but the holes that are now features; widen the pair of plain holes from 6 to 8 mm.
  const id = await st("s.doc.features.find((f) => f.type === 'hole' && f.positions.length === 2).id");
  await page.evaluate((id) => { const m = window.mill; m.edit(() => { m.state.doc.features.find((f) => f.id === id).diameter = 8; }); }, id);
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), volume - 2 * Math.PI * (16 - 9) * 12, 3e-4);
  await shot("foundholes-2-editable");
});

await step("a hole through a wall with more solid beyond on the same line stops at the far side of the wall", async () => {
  // A block with a tunnel across, and a hole from the top that opens into the tunnel: Through All would drill on
  // into the floor of the tunnel.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "tunnel", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 30, op: "add" },
    { id: "s2", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "rect", x: 0, y: 21, w: 20, h: 6 }] },
    { id: "e2", type: "extrude", name: "Tunnel", sketch: "s2", distance: 100, op: "cut", symmetric: true }] }));
  await waitBuild();
  await page.evaluate(() => {
    const m = window.mill; const top = m.state.result.faces.find((f) => f.planar && f.n[2] > 0.99 && f.c[2] > 29);
    m.edit(() => m.state.doc.features.push({ id: "h", type: "hole", name: "Hole 1", face: { c: top.c, n: top.n, name: top.name }, positions: [[0, 0]], kind: "simple", standard: "iso", size: "M5", fit: "normal", diameter: 5.5, throughAll: false, depth: 6 }));
  });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const v = await st("s.result.volume");
  const text = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
  await page.evaluate((text) => window.mill.setDocument({ format: "mill-part", version: 1, name: "imported tunnel", units: "mm", features: [{ id: "i", type: "import", name: "Import 1", format: "step", data: text }] }), text);
  await page.waitForFunction(() => window.mill.state.doc.features[0]?.type === "import" && window.mill.state.result?.faces.length > 8, null, { timeout: 60000 });
  await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
  await page.click("#findholes");
  await page.waitForFunction(() => document.querySelectorAll(".found-hole").length > 0, null, { timeout: 30000 });
  const rows = await page.locator(".found-hole span").allTextContents();
  assert.deepEqual(rows, ["1 × ⌀5.5 through"]);
  await page.locator(".found-hole .btn").first().click();
  await page.waitForFunction(() => window.mill.state.doc.features.length === 4, null, { timeout: 30000 });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), v, 3e-4);
  const hole = await st("s.doc.features[3]");
  assert.equal(hole.throughAll, false);
  near(hole.depth, 6, 1e-6);
});

await step("rolled back above an Orient, holes found in the part as shown become Hole features in the right place", async () => {
  // The imported plate stood on its long side by an Orient, with the list rolled back above the Orient.
  await page.evaluate((text) => window.mill.setDocument({ format: "mill-part", version: 1, name: "plate on its side", units: "mm", features: [
    { id: "i", type: "import", name: "Import 1", format: "step", data: text },
    { id: "o", type: "orient", name: "Orient 1", face: { c: [0, -20, 6], n: [0, -1, 0] }, spin: 0 }] }), stepText);
  await page.waitForFunction(() => window.mill.state.doc.features[0]?.type === "import" && window.mill.state.result?.faces.length > 10, null, { timeout: 60000 });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  await page.evaluate(() => window.mill.order.setRollback(1)); await waitBuild();
  assert.equal(await st("s.result.view.length"), 1);
  await page.evaluate(() => window.mill.actions.selectFeature("i")); await settle(200);
  await page.click("#findholes");
  await page.waitForFunction(() => document.querySelectorAll(".found-hole").length > 0, null, { timeout: 30000 });
  await page.locator(".found-hole", { hasText: "2 × ⌀6 through" }).locator(".btn").first().click();
  await page.waitForFunction(() => window.mill.state.doc.features.some((f) => f.type === "hole"), null, { timeout: 30000 });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), volume, 3e-4);
  // The new features stand above the Orient, and the whole part builds with the same volume.
  assert.deepEqual(await st("s.doc.features.map((f) => f.type)"), ["import", "sketch", "extrude", "hole", "orient"]);
  await page.evaluate(() => window.mill.order.setRollback(null)); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), volume, 3e-4);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
