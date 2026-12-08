// Quick Tutorial: Window > Quick Tutorial opens a part of its own and a card at the first step. Show Me does each step
// in the app, a step done by hand moves the card on by itself, and Next does a step passed over at once. The card
// follows the steps into the assembly tab and says where the tutorial goes on when another tab is in view.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-tutorial-${name.replace(/\W+/g, "_")}`); }
};
const card = () => page.evaluate(() => ({
  index: window.mill.tour.index(),
  title: document.querySelector("#tour h4")?.firstChild?.textContent ?? null,
  text: document.querySelector("#tour .tour-text")?.textContent ?? null,
  done: !!document.querySelector("#tour .tour-done"),
  ring: document.getElementById("tourring")?.style.display === "block",
}));
const doc = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc)));
const idle = () => page.waitForFunction(() => !window.mill.state.building && window.mill.state.mode.kind === "idle", null, { timeout: 60000 }).catch(() => {});
const showMe = async () => {
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForSelector("#tour .tour-done", { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 90000 });
  await settle(400);
};
const next = async () => {
  const i = (await card()).index;
  await page.click('#tour [data-key="tour-next"]');
  await page.waitForFunction((i) => window.mill.tour.index() === i + 1, i, { timeout: 90000 });
  await settle(300);
};
/** The parts of the assembly in view, by name, and the number of mates. */
const asmState = () => page.evaluate(() => {
  const a = window.mill.asm.asm;
  return a ? { parts: a.instances.map((i) => a.parts.find((p) => p.id === i.part)?.name ?? ""), mates: (a.mates ?? []).map((m) => [m.kind, m.a.inst, m.b.inst]) } : null;
});

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(600);

await step("Quick Tutorial opens a part of its own and the first card, with Profile ringed", async () => {
  await page.evaluate(() => window.mill.runCommand("tutorial"));
  await page.waitForSelector("#tour");
  await settle(500);
  const tabs = await page.evaluate(() => window.mill.tabs.list());
  assert.equal(tabs.find((t) => t.active)?.name, "Plate");
  const c = await card();
  assert.equal(c.index, 0);
  assert.equal(c.title, "Draw a profile");
  assert.ok(c.ring, "a ring round Profile");
  const ring = await page.$eval("#tourring", (r) => r.getBoundingClientRect().toJSON());
  const btn = await page.$eval('#tools [data-tool="Profile"]', (b) => b.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(ring.left + 4 - btn.left) < 1 && Math.abs(ring.top + 4 - btn.top) < 1, JSON.stringify([ring, btn]));
  await shot("tutorial-01-start");
});

await step("Show Me draws the rectangle and makes the extrude; Back is off on the first card", async () => {
  assert.equal(await page.$eval('#tour [data-key="tour-back"]', (b) => b.disabled), true);
  await showMe();
  const d = await doc();
  assert.deepEqual(d.features.map((f) => f.type), ["sketch", "extrude"]);
  assert.deepEqual(d.features[0].profiles.map((p) => [p.type, p.w, p.h]), [["rect", 80, 50]]);
  assert.equal(await page.$eval('#tour [data-key="tour-show"]', (b) => b.disabled), true);
  assert.ok(await page.$eval('#tour [data-key="tour-next"]', (b) => b.classList.contains("primary")));
  await shot("tutorial-02-profile");
  await next();
});

await step("the thickness typed by hand moves the card on by itself", async () => {
  const c = await card();
  assert.equal(c.title, "Set the thickness");
  assert.ok(c.ring, "a ring round Distance");
  await page.fill('#inspector input[data-key="distance"]', "10");
  await page.press('#inspector input[data-key="distance"]', "Enter");
  await page.waitForFunction(() => window.mill.tour.index() === 2, null, { timeout: 10000 });
  assert.equal((await doc()).features[1].distance, 10);
});

await step("Show Me cuts a circle through the plate", async () => {
  assert.equal((await card()).title, "Cut through the plate");
  await showMe();
  const cut = (await doc()).features.find((f) => f.type === "extrude" && f.op === "cut");
  assert.ok(cut?.throughAll, "a cut through all");
  await next();
});

await step("Show Me places a counterbored M6 hole", async () => {
  await showMe();
  const hole = (await doc()).features.find((f) => f.type === "hole");
  assert.deepEqual([hole.kind, hole.size, hole.positions.length], ["counterbore", "M6", 1]);
  await next();
});

await step("Show Me rounds the four top edges", async () => {
  await showMe();
  const fillet = (await doc()).features.find((f) => f.type === "fillet");
  assert.deepEqual([fillet.edges.length, fillet.radius], [4, 2]);
  assert.deepEqual(await page.evaluate(() => window.mill.state.result.errors), {});
  await shot("tutorial-03-fillet");
  await next();
});

await step("Show Me opens the extrude from a side face and makes the plate thicker", async () => {
  await showMe();
  assert.equal((await doc()).features.find((f) => f.type === "extrude").distance, 15);
  await next();
});

await step("Show Me names t = 12 and drives the thickness with t", async () => {
  await showMe();
  const d = await doc();
  assert.deepEqual(d.params, [{ name: "t", expr: "12" }]);
  const ex = d.features.find((f) => f.type === "extrude");
  assert.deepEqual([ex.exprs?.distance, ex.distance], ["t", 12]);
  await idle();
  const box = await page.evaluate(() => window.mill.state.result.bbox);
  assert.ok(Math.abs(box.max[2] - box.min[2] - 12) < 1e-6, JSON.stringify(box));
  await next();
});

await step("Show Me sweeps a section across and measures top to bottom", async () => {
  await showMe();
  const r = await page.evaluate(() => window.mill.measure.result());
  assert.equal(r.picks.length, 2);
  assert.ok(r.rows.some((row) => /12/.test(row.text)), JSON.stringify(r.rows));
  await shot("tutorial-04-measure");
  await next();
});

await step("Show Me sets aluminum and turns on Render", async () => {
  await showMe();
  assert.equal((await doc()).material?.name, "Aluminum 6061-T6");
  assert.equal(await page.evaluate(() => window.mill.quickRender.on()), true);
  await next();
});

await step("Show Me opens the drawing; the step is done when the drawing is closed", async () => {
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForSelector("#drawdlg");
  await page.waitForFunction(() => document.getElementById("tourring")?.style.display === "block", null, { timeout: 10000 });
  const ring = await page.$eval("#tourring", (r) => r.getBoundingClientRect().toJSON());
  const close = await page.$eval("#dd-close", (b) => b.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(ring.left + 4 - close.left) < 1, "the ring is round Close");
  assert.equal((await card()).done, false);
  await shot("tutorial-05-drawing");
  await page.click("#dd-close");
  await page.waitForSelector("#tour .tour-done");
  await next();
});

await step("Show Me starts the assembly in a new tab, with the plate", async () => {
  assert.equal((await card()).title, "Start an assembly");
  await showMe();
  const tabs = await page.evaluate(() => window.mill.tabs.list());
  assert.equal(tabs.find((t) => t.active)?.kind, "assembly");
  assert.deepEqual((await asmState()).parts, ["Plate"]);
  await next();
});

await step("in another tab the card says where the tutorial goes on, and Go There goes back", async () => {
  const { part, assembly } = await page.evaluate(() => window.mill.tour.tabs());
  await page.evaluate((id) => window.mill.tabs.show(id), part);
  await page.evaluate(() => window.mill.tabs.settled());
  await settle(500);
  const c = await card();
  assert.match(c.text, /^The tutorial continues in the tab /);
  assert.equal(await page.textContent('#tour [data-key="tour-show"]'), "Go There");
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForFunction((id) => window.mill.tabs.list().find((t) => t.active)?.id === id, assembly, { timeout: 30000 });
  await settle(500);
  assert.equal((await card()).title, "Add a screw");
});

await step("Show Me inserts a screw in the counterbored hole, mated there", async () => {
  await showMe();
  const a = await asmState();
  assert.equal(a.parts.length, 2);
  assert.match(a.parts[1], /ISO 4762 M6/);
  assert.equal(a.mates.length, 2);
  await shot("tutorial-06-screw");
  await next();
});

await step("Show Me adds a dowel pin and mates the pin in the cut hole", async () => {
  await showMe();
  const a = await asmState();
  assert.match(a.parts[2], /ISO 8734 10/);
  const pin = await page.evaluate(() => window.mill.asm.asm.instances[2].id);
  assert.ok(a.mates.some(([k, x, y]) => k === "axis" && (x === pin || y === pin)), JSON.stringify(a.mates));
  await shot("tutorial-07-pin");
  await next();
});

await step("the Explode slider dragged by hand, then K, move the card on by itself", async () => {
  assert.equal((await card()).title, "Explode and check");
  assert.ok((await card()).ring, "a ring round the slider");
  const r = await page.$eval("#explode", (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.move(r.left + 4, r.top + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.left + r.width * 0.6, r.top + r.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => window.mill.asm.explode) > 0.3);
  // Let go, the slider leaves the keys to the assembly: K checks for overlaps.
  await page.keyboard.press("k");
  await page.waitForFunction(() => window.mill.tour.index() === 14, null, { timeout: 30000 });
  assert.notEqual(await page.evaluate(() => window.mill.asm.overlapsFound), null);
});

await step("Show Me opens the Claude box; Next then shows the last card", async () => {
  await showMe();
  assert.equal(await page.evaluate(() => document.getElementById("assist").hidden), false);
  await next();
  const c = await card();
  assert.equal(c.title, "The end of the tutorial");
  assert.equal(await page.textContent('#tour [data-key="tour-next"]'), "Close");
  assert.equal(await page.isHidden('#tour [data-key="tour-show"]'), true);
  await shot("tutorial-08-end");
});

await step("Back shows the step before as done; Close ends the tutorial", async () => {
  await page.click('#tour [data-key="tour-back"]');
  await settle(300);
  const c = await card();
  assert.deepEqual([c.title, c.done], ["Ask Claude", true]);
  await page.click('#tour [data-key="tour-close"]');
  assert.equal(await page.locator("#tour").count(), 0);
  assert.equal(await page.evaluate(() => window.mill.tour.index()), null);
});

await step("the Help sheet starts the tutorial again; Next through every step does each step at once", async () => {
  await page.evaluate(() => window.mill.runCommand("help"));
  await page.click('#help [data-key="help-tour"]');
  await page.waitForSelector("#tour");
  await page.waitForFunction(() => window.mill.tabs.list().find((t) => t.active)?.name === "Plate" && window.mill.state.doc.features.length === 0, null, { timeout: 30000 });
  for (let i = 0; i < 15; i++) await next();
  assert.equal((await card()).title, "The end of the tutorial");
  const a = await asmState();
  assert.equal(a.parts.length, 3);
  assert.equal(await page.locator("#drawdlg").count(), 0);
  const { part } = await page.evaluate(() => window.mill.tour.tabs());
  await page.click('#tour [data-key="tour-next"]');
  assert.equal(await page.locator("#tour").count(), 0);
  await page.evaluate((id) => window.mill.tabs.show(id), part);
  await page.evaluate(() => window.mill.tabs.settled());
  await idle();
  const d = await doc();
  assert.deepEqual(d.features.map((f) => f.type), ["sketch", "extrude", "sketch", "extrude", "hole", "fillet"]);
  assert.deepEqual(await page.evaluate(() => window.mill.state.result.errors), {});
});

await step("Esc ends the tutorial once nothing else is open", async () => {
  await page.evaluate(() => window.mill.runCommand("tutorial"));
  await page.waitForSelector("#tour");
  await settle(400);
  await page.click('#tools [data-tool="Profile"]');
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#tour").count(), 1, "the first Esc leaves the choice of plane");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#tour").count(), 0);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
