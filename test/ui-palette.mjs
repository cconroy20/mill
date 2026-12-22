// The command palette (⌘K): commands found by typing part of a name, run with Enter as their buttons run; tools that
// cannot be used now say why; settings show a check mark; the sheet of keys takes its keys from the same table.
import assert from "node:assert/strict";
import { page, shot, settle, url, makeStep, finish } from "./ui.mjs";

const step = makeStep("palette-", 6);
await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
const open = async () => { await page.keyboard.press("ControlOrMeta+k"); await settle(150); };
const first = () => page.locator("#palette .palrow.sel .pallabel").innerText();
const type = async (t) => { await page.fill("#palette .palin", t); await settle(100); };

await step("on an empty part, ⌘K opens the palette; a tool that needs a solid is listed but says why it waits", async () => {
  await open();
  assert.equal(await page.locator("#palette").count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("palin")), true, "the field has the focus");
  await type("fillet");
  assert.equal(await first(), "Fillet");
  assert.ok(await page.locator("#palette .palrow.sel.off").count() === 1, "Fillet waits for a solid");
  await page.keyboard.press("Enter"); await settle(150);
  assert.match(await page.locator("#palette .palnote").innerText(), /Needs a solid/);
  await page.keyboard.press("Escape"); await settle(100);
  assert.equal(await page.locator("#palette").count(), 0);
});

await page.evaluate(() => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "palette", units: "mm", features: [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 20, op: "add" } ] }); });
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r && !window.mill.viewer.animating, null, { timeout: 30000 });
await settle(400);

await step("typing part of a name finds the command; Enter runs it as its button does", async () => {
  await open(); await type("fil");
  assert.equal(await first(), "Fillet");
  assert.match(await page.locator("#palette .palrow.sel kbd").innerText(), /^F$/, "the key is shown");
  await page.keyboard.press("Enter"); await settle(300);
  assert.equal(await page.locator("#palette").count(), 0);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "pickRefs", "Fillet waits for edges");
  await page.keyboard.press("Escape"); await settle(200);
  // Words out of order and initials: "bot vi" finds Bottom view; arrows move the choice.
  await open(); await type("bot vi");
  assert.equal(await first(), "Bottom view");
  await page.keyboard.press("Enter"); await settle(300);
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(100);
  const dir = await page.evaluate(() => window.mill.viewer.getView().dir);
  assert.ok(dir[2] < -0.99, `looking up from below: ${dir}`);
  await shot("palette-1-after");
});

await step("commands with no button are there: the Tools and Export menus, the views, Ruler and Grid", async () => {
  const labels = await page.evaluate(() => window.mill.palette.entries().map((e) => `${e.group}: ${e.label}`));
  for (const l of ["Tools: Draft", "Tools: Split body", "File: Export STEP", "File: Export Drawing", "View: Left view", "Inspect: Ruler", "Inspect: Grid", "Inspect: Section", "Settings: Units: inches"]) assert.ok(labels.includes(l), `${l} in ${labels.join(" | ")}`);
  await open(); await type("ruler"); await page.keyboard.press("Enter"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.measure.active() && window.mill.measure.mode()), "ruler");
  await page.keyboard.press("Escape"); await settle(150);
});

await step("a setting shows a check mark, and the palette turns it on and off", async () => {
  await open(); await type("middle button");
  assert.equal(await first(), "Middle button rolls the view");
  assert.equal(await page.locator("#palette .palrow.sel .palcheck").innerText(), "");
  await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.viewer.middleRolls), true);
  await open(); await type("middle button");
  assert.equal(await page.locator("#palette .palrow.sel .palcheck").innerText(), "✓");
  await shot("palette-2-setting");
  await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await page.evaluate(() => window.mill.viewer.middleRolls), false);
});

await step("the sheet of keys lists the keys of the palette's table, Section and ⌘K among them", async () => {
  await page.keyboard.press("?"); await settle(200);
  const text = await page.locator("#help").innerText();
  for (const re of [/X\s+Section/, /N\s+Analyze/, /⇧R\s+Render/, /M\s+Measure/, /⌘K\s+Find any command/, /S\s+Profile/, /C\s+Extrude as a cut/]) assert.match(text, re);
  await page.keyboard.press("Escape"); await settle(100);
});

await step("in an assembly the palette lists the assembly's tools with their keys", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 1, null, { timeout: 30000 }); await settle(500);
  const e = await page.evaluate(() => Object.fromEntries(window.mill.palette.entries().filter((x) => x.group === "Assembly").map((x) => [x.label, x.keys ?? ""])));
  assert.equal(e.Mate, "A"); assert.equal(e.Move, "G"); assert.equal(e.Turn, "R");
  await open(); await type("overl"); assert.equal(await first(), "Check for overlaps");
  await page.keyboard.press("Escape");
});

await finish();
