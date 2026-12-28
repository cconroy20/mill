// Add Part > By part number in the browser: the form takes a vendor and a part number, refuses a part number that
// is not one, and opens the vendor's page of the part in a new tab (the desktop app opens a window of its own).
import assert from "node:assert/strict";
import { page, shot, settle, browser, desktop, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("vendor-");

await boot();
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
  // The desktop app opens a window of its own on the vendor's site, which electron-vendor.mjs covers; a test run must show none.
  if (desktop) return;
  await page.fill('#menu input[data-key="part-number"]', "91290A115");
  await page.press('#menu input[data-key="part-number"]', "Enter"); await settle(150);
  assert.deepEqual(await page.evaluate(() => window.__opened), ["https://www.mcmaster.com/91290A115/"]);
  assert.match(await page.textContent("#toast"), /Download the STEP file from the McMaster-Carr page/);
  assert.ok(await page.locator("#menu").isHidden());
});

await finish();
