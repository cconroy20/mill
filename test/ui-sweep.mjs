// The Sweep tool: a cross-section drawn in one profile carried along the path drawn in another.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-sweep-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const bend = { type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 30, y: 0 }, { id: 3, x: 50, y: 20 }, { id: 4, x: 50, y: 30 }], segs: [{ id: 10, a: 1, b: 2 }, { id: 11, a: 2, b: 3, bulge: Math.tan(Math.PI / 8) }, { id: 12, a: 3, b: 4 }], next: 20 };
const doc = { format: "mill-part", version: 1, name: "handle", units: "mm", features: [
  { id: "p", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [bend] },
  { id: "s", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "circle", x: 0, y: 0, r: 3 }] },
] };
const tube = Math.PI * 9 * (30 + (Math.PI / 2) * 20 + 10);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("with one profile the tool says what a sweep needs", async () => {
  await page.evaluate((d) => window.mill.setDocument({ ...d, features: d.features.slice(0, 1) }), doc); await waitBuild();
  await page.click('[data-tool="Sweep"]'); await settle(200);
  // Clicked too early, the tool says in the side panel what is missing and how to get there.
  assert.match(await page.textContent("#inspector"), /A sweep carries a cross-section along a path/);
  assert.match(await page.textContent('#inspector [data-key="guide-now"]'), /no path and no cross-section yet|needed next/);
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await page.locator('#inspector [data-key="guide-now"]').count(), 0);
  assert.equal(await st("s.doc.features.length"), 1);
});

await step("Sweep finds the path and the cross-section and builds the bent rod", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), doc); await waitBuild();
  await page.click('[data-tool="Sweep"]'); await waitBuild();
  assert.deepEqual(await st("(({ type, sketch, path, op, name }) => ({ type, sketch, path, op, name }))(s.doc.features[2])"), { type: "sweep", sketch: "s", path: "p", op: "add", name: "Sweep 1" });
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - tube) < 1e-3 * tube);
  assert.match(await page.textContent("#inspector h3"), /Sweep/);
  assert.equal(await page.inputValue('#inspector select[data-key="sweep-path"]'), "p");
  await shot("sweep-1-rod");
});

await step("swapping the two profiles in the panel gives a plain error, and undo restores the rod", async () => {
  await page.selectOption('#inspector select[data-key="sweep-path"]', "s"); await waitBuild();
  assert.match(await st("s.result.errors[s.doc.features[2].id]"), /two different profiles/);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
});

await step("a swept cut makes a groove in a block, and deleting the path deletes the sweep", async () => {
  const block = [
    { id: "b", type: "sketch", name: "Profile 0", plane: { kind: "base", name: "XY", offset: -6 }, profiles: [{ type: "rect", x: 25, y: 15, w: 70, h: 50 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "b", distance: 6, op: "add" },
  ];
  await page.evaluate((d) => window.mill.setDocument(d), { ...doc, features: [...block, ...doc.features] }); await waitBuild();
  const v0 = await st("s.result.volume");
  await page.click('[data-tool="Sweep"]'); await waitBuild();
  await page.locator("#inspector .seg button", { hasText: "Cut" }).click(); await waitBuild();
  assert.equal(await st("s.doc.features[4].op"), "cut");
  assert.deepEqual(await st("s.result.errors"), {});
  const cut = v0 - (await st("s.result.volume"));
  assert.ok(Math.abs(cut - tube / 2) < 2e-3 * tube, `half the rod is cut out of the top: ${cut} vs ${tube / 2}`);
  await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
  await shot("sweep-2-groove");
  await page.evaluate(() => window.mill.actions.deleteFeature("p")); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map((f) => f.id)"), ["b", "e", "s"]);
});

await step("Loft: a plane offset set in the panel of a profile, then a cone through two circles", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "cone", units: "mm", features: [
    { id: "a", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 10 }] },
    { id: "b", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
  ] })); await waitBuild();
  await page.locator("#tree .row", { hasText: "Profile 2" }).click(); await settle(200);
  const off = page.locator('#inspector input[data-key="planeoffset"]');
  await off.fill("20"); await off.press("Enter"); await waitBuild();
  assert.equal(await st("s.doc.features[1].plane.offset"), 20);
  await page.evaluate(() => window.mill.actions.selectFeature(null));
  await page.click('[data-tool="Loft"]'); await waitBuild();
  assert.deepEqual(await st("s.doc.features[2].sketches"), ["a", "b"]);
  assert.deepEqual(await st("s.result.errors"), {});
  const cone = (Math.PI * 20 / 3) * (100 + 25 + 50);
  assert.ok(Math.abs((await st("s.result.volume")) - cone) < 1e-4 * cone);
  assert.match(await page.textContent("#inspector"), /Through Profile 1, then Profile 2/);
  await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
  await shot("sweep-3-loft");
  // Moving the top profile up makes the cone taller; deleting a profile deletes the loft. The profiles are listed inside the loft.
  await page.locator("#tree .row", { hasText: "Loft" }).locator(".chev").click(); await settle(150);
  await page.locator("#tree .row", { hasText: "Profile 2" }).click(); await settle(200);
  const off2 = page.locator('#inspector input[data-key="planeoffset"]');
  await off2.fill("40"); await off2.press("Enter"); await waitBuild();
  assert.equal(await st("+(s.result.bbox.max[2] - s.result.bbox.min[2]).toFixed(6)"), 40);
  await page.evaluate(() => window.mill.actions.deleteFeature("a")); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map((f) => f.id)"), ["b"]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
