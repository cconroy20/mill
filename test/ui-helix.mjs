// The Helix tool: a helix about the center of a circle, drawn as a curve, and a sweep along it.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-helix-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const R = 10;
const axis = { id: "a", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: R }] };
const section = { id: "s", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: R, y: 0, r: 0.5 }] };
const doc = (features) => ({ format: "mill-part", version: 1, name: "spring", units: "mm", features });

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

// Helix is in the Datum menu of the top bar.
const helix = async () => { await page.click('[data-tool="Datum"]'); await page.click('#menu button:has-text("Helix")'); };

await step("with no circle the tool says where a helix comes from", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), doc([])); await waitBuild();
  await helix(); await settle(200);
  assert.match(await page.textContent("#inspector"), /path of a sweep for a spring or a thread/);
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await st("s.doc.features.length"), 0);
});

await step("Helix takes the selected circle and opens a panel of its fields", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), doc([axis])); await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("a")); await settle(200);
  await helix(); await waitBuild();
  assert.deepEqual(await st("(({ type, sketch, pitch, turns, name }) => ({ type, sketch, pitch, turns, name }))(s.doc.features[1])"), { type: "helix", sketch: "a", pitch: 5, turns: 5, name: "Helix 1" });
  assert.deepEqual(await st("s.result.errors"), {});
  assert.match(await page.textContent("#inspector h3"), /Helix/);
  for (const key of ["pitch", "turns", "start", "taper"]) assert.equal(await page.locator(`#inspector input[data-key="${key}"]`).count(), 1, key);
  for (const label of ["Profile", "Clockwise", "Reverse"]) assert.ok((await page.textContent("#inspector")).includes(label), label);
  assert.ok((await page.locator("#ov-static .ghost-sketch").count()) >= 2, "the helix is drawn as a curve");
  await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
  await shot("helix-1-curve");
});

await step("the fields edit the helix", async () => {
  const pitch = page.locator('#inspector input[data-key="pitch"]');
  await pitch.fill("4"); await pitch.press("Enter"); await waitBuild();
  assert.equal(await st("s.doc.features[1].pitch"), 4);
  await page.locator("#inspector label.check", { hasText: "Clockwise" }).locator("input").check(); await waitBuild();
  assert.equal(await st("s.doc.features[1].clockwise"), true);
  const taper = page.locator('#inspector input[data-key="taper"]');
  await taper.fill("3"); await taper.press("Enter"); await waitBuild();
  assert.equal(await st("s.doc.features[1].taper"), 3);
  assert.deepEqual(await st("s.result.errors"), {});
});

await step("Sweep takes the helix as its path and builds the coil", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), doc([axis, { id: "h", type: "helix", name: "Helix 1", sketch: "a", pitch: 5, turns: 5 }, section])); await waitBuild();
  await page.evaluate(() => window.mill.actions.selectFeature("h")); await settle(200);
  // The coil takes a few seconds to build on the WASM kernel: wait for the build that holds the sweep.
  await page.click('[data-tool="Sweep"]');
  await page.waitForFunction(() => { const s = window.mill.state; return s.doc.features[3]?.type === "sweep" && (s.result?.volume > 0 || Object.keys(s.result?.errors ?? {}).length > 0); }, null, { timeout: 60000 });
  await waitBuild();
  assert.deepEqual(await st("(({ type, sketch, path }) => ({ type, sketch, path }))(s.doc.features[3])"), { type: "sweep", sketch: "s", path: "h" });
  assert.deepEqual(await st("s.result.errors"), {});
  const want = Math.PI * 0.25 * 5 * Math.hypot(2 * Math.PI * R, 5);
  assert.ok(Math.abs((await st("s.result.volume")) - want) < 0.01 * want, `volume ${await st("s.result.volume")} vs ${want}`);
  assert.equal(await page.locator('#inspector select[data-key="sweep-path"] option[value="h"]').count(), 1, "the panel lists the helix as a path");
  await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
  await shot("helix-2-coil");
});

await step("deleting the circle takes the helix and the sweep with it", async () => {
  await page.evaluate(() => window.mill.actions.deleteFeature("a")); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map((f) => f.id)"), ["s"]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
