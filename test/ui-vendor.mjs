// Add Part > By part number in the browser: the form takes a vendor and a part number, refuses a part number that
// is not one, and opens the vendor's page of the part in a new tab (the desktop app opens a window of its own).
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-vendor-${name.replace(/\W+/g, "_")}`); }
};

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active, null, { timeout: 30000 });
await settle(600);
await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(u); return null; }; });

await step("Add Part lists From a file and By part number", async () => {
  await page.click('#tools [data-tool="Add Part"]'); await settle(150);
  const items = await page.$$eval("#menu button span", (b) => b.map((x) => x.textContent));
  assert.deepEqual(items.slice(0, 2), ["From a file…", "By part number…"]);
});

await step("By part number shows the form, with the part number field ready to type in", async () => {
  await page.click('#menu button:has-text("By part number")'); await settle(150);
  assert.equal(await page.inputValue('#menu select[data-key="vendor"]'), "mcmaster");
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.key), "part-number");
  await shot("vendor-1-form");
});

await step("a part number that is not one is refused; Enter on a good one opens the vendor's page", async () => {
  await page.fill('#menu input[data-key="part-number"]', "a b");
  await page.click('#menu [data-key="vendor-open"]');
  assert.ok(await page.locator('#menu input[data-key="part-number"].bad').count(), "marked");
  assert.deepEqual(await page.evaluate(() => window.__opened), []);
  await page.fill('#menu input[data-key="part-number"]', "91290A115");
  await page.press('#menu input[data-key="part-number"]', "Enter"); await settle(150);
  assert.deepEqual(await page.evaluate(() => window.__opened), ["https://www.mcmaster.com/91290A115/"]);
  assert.match(await page.textContent("#toast"), /Download the STEP file from the McMaster-Carr page/);
  assert.ok(await page.locator("#menu").isHidden());
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
