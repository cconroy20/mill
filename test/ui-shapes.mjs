// The Shapes panel: a ready-made shape starts a new part, with sizes and parameters, and is added to an assembly.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-shapes-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const built = () => page.waitForFunction(() => window.mill.state.result?.mesh && !window.mill.state.result.pending, null, { timeout: 30000 });
const near = (a, b, tol = 2e-3) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
page.on("dialog", (d) => d.accept());

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("the Shapes panel lists the shapes in two groups and starts on a block", async () => {
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  assert.deepEqual(await page.$$eval('#inspector select[data-key="shape-kind"] optgroup', (g) => g.map((x) => x.label)), ["Solids", "Bar sections"]);
  assert.equal(await page.$$eval('#inspector select[data-key="shape-kind"] option', (o) => o.length), 13);
  assert.equal(await page.inputValue('#inspector select[data-key="shape-kind"]'), "block");
  assert.equal(await page.inputValue('#inspector input[data-key="shape-width"]'), "40");
  assert.doesNotMatch(await page.textContent("#inspector"), /Sketch/);
});

await step("a cylinder of typed sizes becomes a new part with parameters", async () => {
  await page.selectOption('#inspector select[data-key="shape-kind"]', "cylinder"); await settle(150);
  const d = page.locator('#inspector input[data-key="shape-diameter"]');
  await d.fill("12"); await d.press("Tab");
  const hgt = page.locator('#inspector input[data-key="shape-height"]');
  await hgt.fill("50"); await hgt.press("Tab"); await settle(100);
  await page.click('#inspector [data-key="shape-make"]');
  await page.waitForFunction(() => window.mill.state.doc.name === "Cylinder" && window.mill.state.result?.mesh, null, { timeout: 30000 }); await quiet();
  near(await st("s.result.volume"), Math.PI * 36 * 50);
  assert.deepEqual(await st("s.doc.params.map((p) => p.name)"), ["diameter", "height"]);
  assert.equal(await st("s.doc.features.length"), 2);
  // The panel has closed, and the parameter changes the part.
  assert.equal(await page.locator('#inspector select[data-key="shape-kind"]').count(), 0);
  await page.evaluate(() => window.mill.params.toggle(true)); await settle(150); // the Parameters panel (View > Parameters)
  const f = page.locator("#params input").nth(1);
  await f.fill("20"); await f.press("Enter");
  await page.waitForFunction(() => Math.abs(window.mill.state.result.volume - Math.PI * 100 * 50) < 1, null, { timeout: 30000 });
  await shot("shapes-1-cylinder");
});

await step("sizes that cannot make the shape are refused; a sphere opens in a tab of its own", async () => {
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.selectOption('#inspector select[data-key="shape-kind"]', "tube"); await settle(150);
  const inner = page.locator('#inspector input[data-key="shape-inner"]');
  await inner.fill("30"); await inner.press("Tab"); await settle(100);
  assert.match(await page.textContent('#inspector [data-key="shape-problem"]'), /inside diameter must be less/);
  assert.ok(await page.locator('#inspector [data-key="shape-make"]').isDisabled());
  await page.selectOption('#inspector select[data-key="shape-kind"]', "sphere"); await settle(150);
  assert.match(await page.textContent("#inspector"), /opens as a new part in a new tab/);
  const d = page.locator('#inspector input[data-key="shape-diameter"]');
  await d.fill("30"); await d.press("Enter");
  await page.waitForFunction(() => window.mill.state.doc.name === "Sphere" && window.mill.state.result?.mesh, null, { timeout: 30000 }); await quiet();
  near(await st("s.result.volume"), (4 / 3) * Math.PI * 15 ** 3);
  assert.deepEqual(await st("m.tabs.list().map((t) => t.name)"), ["Cylinder", "Sphere"]);
  await shot("shapes-2-sphere");
  // Esc closes the panel.
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.locator('#inspector select[data-key="shape-kind"]').count(), 0);
});

await step("inches: the sizes are shown and typed in inches", async () => {
  await page.click('#filebtns >> text=in'); await settle(300);
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.selectOption('#inspector select[data-key="shape-kind"]', "block"); await settle(150);
  const w = page.locator('#inspector input[data-key="shape-width"]');
  assert.equal(await w.inputValue(), "1.5748");
  for (const k of ["width", "depth", "height"]) { const f = page.locator(`#inspector input[data-key="shape-${k}"]`); await f.fill("2"); await f.press("Tab"); }
  await page.click('#inspector [data-key="shape-make"]');
  await page.waitForFunction(() => window.mill.state.doc.name === "Block" && window.mill.state.result?.mesh, null, { timeout: 30000 }); await quiet();
  near(await st("s.result.volume"), 50.8 ** 3);
  assert.equal(await st("s.doc.units"), "in");
  await page.click('#filebtns >> text=mm'); await settle(300);
});

await step("in an assembly a shape is added as a part, and the panel stays open for the next", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 }); await quiet();
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.selectOption('#inspector select[data-key="shape-kind"]', "angle"); await settle(150);
  assert.equal(await page.textContent('#inspector [data-key="shape-make"]'), "Add to Assembly");
  await page.click('#inspector [data-key="shape-make"]');
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.parts[1].name"), "Angle");
  assert.equal(await st("a.showShapes"), true);
  await page.selectOption('#inspector select[data-key="shape-kind"]', "torus"); await settle(150);
  await page.click('#inspector [data-key="shape-make"]');
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3, null, { timeout: 30000 }); await quiet();
  await page.click('#tools [data-tool="Check"]');
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 });
  assert.deepEqual(await st("a.overlapsFound"), []);
  // The ring is drawn (a whole ring once built with nothing to show).
  assert.ok(await st("a.built.get(a.asm.instances[2].part).result.mesh.indices.length") > 1000);
  await shot("shapes-3-assembly");
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("a.showShapes"), false);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
