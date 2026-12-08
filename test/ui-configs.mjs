// Configurations: + under the parameters adds a configuration, an edit goes to the configuration in use, the list
// under the part name switches, a name can be typed over; in an assembly a copy of the part takes another
// configuration and becomes a part of its own.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-configs-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`);
const doc = { format: "mill-part", version: 1, name: "Bar", units: "mm", params: [{ name: "L", expr: "40" }], features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 40, op: "add", exprs: { distance: "L" } },
] };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), doc); await quiet();
await page.evaluate(() => window.mill.params.toggle(true)); await settle(200);

await step("+ under the parameters makes Default and a second configuration, which is in use", async () => {
  assert.ok(await page.locator("#configrow").isHidden());
  await page.click('[data-key="config-add"]'); await quiet();
  assert.deepEqual(await st("s.doc.configs.map((c) => c.name)"), ["Default", "Configuration 2"]);
  assert.equal(await st("s.doc.config"), await st("s.doc.configs[1].id"));
  assert.ok(await page.locator("#configrow select").isVisible());
});

await step("an edit goes to the configuration in use, and the list under the name switches", async () => {
  const f = page.locator('[data-key="pe0"]');
  await f.fill("80"); await f.press("Enter"); await quiet();
  near(await st("s.result.volume"), 8000);
  const def = await st("s.doc.configs[0].id");
  await page.selectOption("#configrow select", def); await quiet();
  near(await st("s.result.volume"), 4000);
  assert.equal(await page.inputValue('[data-key="pe0"]'), "40");
  await page.selectOption("#configrow select", await st("s.doc.configs[1].id")); await quiet();
  near(await st("s.result.volume"), 8000);
});

await step("a configuration can be renamed in the panel", async () => {
  const n = page.locator('[data-key="cfgname1"]');
  await n.fill("Long"); await n.press("Enter"); await settle(200);
  assert.equal(await st("s.doc.configs[1].name"), "Long");
  assert.match(await page.textContent("#configrow select"), /Long/);
  await shot("configs-1-panel");
});

await step("in an assembly, a copy set to Default becomes a part of its own", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 }); await quiet();
  await page.evaluate(() => window.mill.asm.select(window.mill.asm.asm.instances[0].id)); await settle(150);
  await page.keyboard.press("d");
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2, null, { timeout: 30000 }); await quiet();
  const second = await st("a.asm.instances[1].id");
  await page.evaluate((id) => window.mill.asm.select(id), second); await settle(200);
  const sel = page.locator('#inspector select[data-key="config"], #partinfo select[data-key="config"]').first();
  await sel.selectOption({ label: "Default" });
  await page.waitForFunction(() => window.mill.asm.asm.parts.length === 2, null, { timeout: 30000 }); await quiet();
  assert.deepEqual(await st("a.asm.parts.map((p) => p.name).sort()"), ["Bar", "Bar (Default)"]);
  assert.match(await page.textContent("#tree"), /Bar \(Default\):1/);
  await shot("configs-2-assembly");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
