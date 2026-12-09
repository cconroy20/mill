// The Orient tool: select a flat face, click Orient; the part lies on that face with its long side along X.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-orient-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const size = () => st("s.result.bbox.max.map((v, i) => +(v - s.result.bbox.min[i]).toFixed(4))");
const doc = { format: "mill-part", version: 1, name: "bar", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 7, w: 9, h: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 35, op: "add" },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();

await step("without a selected face the tool asks for one", async () => {
  // With no face selected the tool asks for one, and Esc leaves the tool with the part unchanged.
  await page.click('[data-tool="Orient"]'); await settle(200);
  assert.equal(await st("s.mode.kind + ':' + s.mode.then"), "holePick:orient");
  assert.match(await page.textContent("#banner"), /face/i);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await st("s.doc.features.length"), 2);
});

await step("with the broad face selected, the part is laid flat, turned along X and centered", async () => {
  assert.deepEqual(await size(), [9, 3, 35]);
  // Click the broad face (the one that looks along -y) in the view.
  const at = await page.evaluate(() => { const m = window.mill; const f = m.state.result.faces.filter((q) => q.planar && q.n[1] < -0.99)[0]; const p = m.viewer.project(f.c); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; });
  await page.mouse.click(at[0], at[1]); await settle(250);
  assert.equal(await st("s.sel.length"), 1);
  await page.click('[data-tool="Orient"]'); await waitBuild(); await waitBuild();
  assert.equal(await st("s.doc.features[2].type"), "orient");
  assert.equal(await st("s.doc.features[2].spin"), 90);
  assert.deepEqual(await size(), [35, 9, 3]);
  assert.deepEqual(await st("s.result.bbox.min.map((v) => +v.toFixed(4))"), [-17.5, -4.5, 0]);
  assert.match(await page.textContent("#partinfo"), /35 × 9 × 3/);
  await shot("orient-1-flat");
});

await step("Turn 90, Flip and Undo work from the inspector", async () => {
  await page.locator("#inspector button", { hasText: "Turn 90°" }).click(); await waitBuild();
  assert.deepEqual(await size(), [9, 35, 3]);
  await page.locator("#inspector button", { hasText: "Flip" }).click(); await waitBuild();
  assert.equal(await st("s.doc.features[2].up"), true);
  await page.evaluate(() => { const a = window.mill.actions; a.undo(); a.undo(); }); await waitBuild();
  assert.deepEqual(await size(), [35, 9, 3]);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.features.length"), 2);
  assert.deepEqual(await size(), [9, 3, 35]);
});

await step("a profile before the Orient is edited on the part as the Orient left the part", async () => {
  // The bar with a hole through the broad face, laid on that face; then the profile of the hole is opened.
  const broad = await st("(() => { const f = s.result.faces.find((q) => q.planar && q.n[1] < -0.99); return { c: f.c, n: f.n, name: f.name }; })()");
  await page.evaluate(([d, face]) => window.mill.setDocument({ ...d, features: [...d.features,
    { id: "s2", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: 20, y: 28, r: 2 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "s2", distance: 50, op: "cut", symmetric: true },
    { id: "o", type: "orient", name: "Orient 1", face, spin: 90 }] }), [doc, broad]);
  await waitBuild();
  assert.deepEqual(await size(), [35, 9, 3]);
  const full = await st("s.result.frames.s2");
  await page.evaluate(() => window.mill.actions.editSketch("s2")); await waitBuild();
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await st("s.result.view?.length"), 1);
  assert.deepEqual(await size(), [35, 9, 3]);
  assert.deepEqual(await st("s.result.bbox.min.map((v) => +v.toFixed(4))"), [-17.5, -4.5, 0]);
  const shown = await st("s.result.frames.s2");
  for (const k of ["o", "x", "y", "n"]) shown[k].forEach((v, j) => assert.ok(Math.abs(v - full[k][j]) < 1e-6, `frame ${k}`));
  await shot("orient-2-edit-profile");
  await page.evaluate(() => window.mill.actions.finishSketch(false)); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await st("s.result.view"), undefined);
  assert.deepEqual(await size(), [35, 9, 3]);
});

await step("a profile started on a face of the part rolled back above the Orient is stored where the features are built", async () => {
  // Roll back above the Orient and start a profile on the face that is on top as shown: the stored face is the
  // broad face at y = 8.5 before the turn (the far side of the bar from the face it lies on).
  await page.evaluate(() => window.mill.order.setRollback(4)); await waitBuild();
  assert.equal(await st("s.result.view?.length"), 1);
  const top = await st("s.result.faces.find((q) => q.planar && q.n[2] > 0.99).id");
  await page.evaluate((id) => { window.mill.state.sel = [{ kind: "face", id }]; window.mill.actions.toolSketch(); }, top); await settle(400);
  assert.equal(await st("s.mode.kind"), "sketch");
  const plane = await st("s.mode.plane");
  assert.equal(plane.kind, "face");
  assert.ok(Math.abs(plane.sig.n[1] - 1) < 1e-9 && Math.abs(plane.sig.c[1] - 8.5) < 1e-6, JSON.stringify(plane.sig));
  await page.evaluate(() => window.mill.actions.finishSketch(false)); await waitBuild();
  await page.evaluate(() => window.mill.order.setRollback(null)); await waitBuild();
});

// An optional STEP part from another CAD program: set MILL_TEST_STEP_PART to its path.
const real = process.env.MILL_TEST_STEP_PART ?? "";
if (real && fs.existsSync(real)) {
  await step("a real imported part: the largest flat face goes down", async () => {
    await page.evaluate((text) => window.mill.setDocument({ format: "mill-part", version: 1, name: "Imported part", units: "mm", features: [{ id: "i", type: "import", name: "Import 1", format: "step", data: text }] }), fs.readFileSync(real, "utf8"));
    await page.waitForFunction(() => window.mill.state.result?.volume > 0 && window.mill.state.doc.features[0]?.type === "import" && window.mill.state.result.faces.length > 20, null, { timeout: 60000 });
    await waitBuild();
    await shot("orient-2-import-before");
    await page.evaluate(() => { const m = window.mill; const f = m.state.result.faces.filter((q) => q.planar).sort((a, b) => b.area - a.area)[0]; m.state.sel = [{ kind: "face", id: f.id }]; m.viewer.setSelection(m.state.sel); });
    await page.click('[data-tool="Orient"]'); await waitBuild(); await waitBuild();
    assert.deepEqual(await st("s.result.errors"), {});
    const s = await size();
    assert.ok(s[0] > s[1] && s[1] > s[2], `long side along X, thickness along Z: ${s}`);
    assert.ok(Math.abs(await st("s.result.bbox.min[2]")) < 1e-6);
    await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
    await shot("orient-3-import-after");
    console.log("real part size after Orient:", s.join(" x "));
  });
}

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
