// The Settings sheet (⌘,): the kept choices in one place; a change is kept and reaches the program; an empty field is
// the default; Reset all brings everything back; Esc closes the sheet, even from a field.
import assert from "node:assert/strict";
import { page, shot, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("settings-", 4);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
const ls = (k) => page.evaluate((k) => localStorage.getItem(k), k);

await step("⌘, opens the sheet; the limits for large models are folded away", async () => {
  await page.keyboard.press("ControlOrMeta+,"); await settle(200);
  assert.equal(await page.locator("#settings").count(), 1);
  assert.ok(await page.locator('#settings [data-key="mill-middle-rolls"]').isVisible());
  assert.ok(!(await page.locator('#settings [data-key="mill-batch-from"]').isVisible()), "folded under More settings");
  await page.locator("#settings .setmore summary").click(); await settle(100);
  assert.ok(await page.locator('#settings [data-key="mill-batch-from"]').isVisible());
  assert.equal(await page.locator('#settings [data-key="mill-batch-from"]').getAttribute("placeholder"), "10000");
  await shot("settings-1-sheet");
});

await step("a check box goes through its command; a number is kept, and an empty field is the default", async () => {
  await page.locator('#settings [data-key="mill-middle-rolls"]').check(); await settle(100);
  assert.equal(await page.evaluate(() => window.mill.viewer.middleRolls), true);
  assert.equal(await ls("mill-middle-rolls"), "1");
  await page.locator('#settings [data-key="mill-shadow"]').uncheck(); await settle(100);
  assert.equal(await ls("mill-shadow"), "0");
  const f = page.locator('#settings [data-key="mill-clearance-mm"]');
  await f.fill("0.5"); await f.press("Tab"); await settle(100);
  assert.equal(await ls("mill-clearance-mm"), "0.5");
  await f.fill(""); await f.press("Tab"); await settle(100);
  assert.equal(await ls("mill-clearance-mm"), null);
  await f.fill("-3"); await f.press("Tab"); await settle(100);
  assert.equal(await ls("mill-clearance-mm"), null, "a negative number is not kept");
});

await step("Esc in a field closes the sheet; the sheet opened again shows the kept choices", async () => {
  await page.locator('#settings [data-key="mill-purchased-prefixes"]').fill("MCM, ACME");
  await page.locator('#settings [data-key="mill-purchased-prefixes"]').press("Tab");
  await page.locator('#settings [data-key="mill-clearance-mm"]').focus();
  await page.keyboard.press("Escape"); await settle(100);
  assert.equal(await page.locator("#settings").count(), 0);
  await page.evaluate(() => window.mill.runCommand("settings")); await settle(150);
  assert.equal(await page.locator('#settings [data-key="mill-middle-rolls"]').isChecked(), true);
  assert.equal(await page.locator('#settings [data-key="mill-purchased-prefixes"]').inputValue(), "MCM, ACME");
});

await step("Reset all brings the choices and the panel sizes back", async () => {
  await page.evaluate(() => { localStorage.setItem("mill-left-width", "400"); document.getElementById("app").style.setProperty("--leftw", "400px"); });
  await page.locator('#settings [data-key="reset-settings"]').click(); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.viewer.middleRolls), false);
  for (const k of ["mill-middle-rolls", "mill-shadow", "mill-purchased-prefixes", "mill-left-width"]) assert.equal(await ls(k), null, k);
  assert.equal(await page.evaluate(() => document.getElementById("app").style.getPropertyValue("--leftw")), "");
  assert.equal(await page.locator('#settings [data-key="mill-middle-rolls"]').isChecked(), false);
  await page.keyboard.press("Escape"); await settle(100);
  // The palette finds the sheet.
  await page.keyboard.press("ControlOrMeta+k"); await settle(100);
  await page.fill("#palette .palin", "settings"); await settle(100);
  assert.equal(await page.locator("#palette .palrow.sel .pallabel").innerText(), "Settings…");
  await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await page.locator("#settings").count(), 1);
});

await finish();
