// Make a Part: Window > Make a Part opens a part of its own and a wider card, in chapters, that builds a small rocket
// thruster with most of the tools of the part. Each card says what the step is for above the instructions. Show Me
// and Next build the part as the plan has it; a step done by hand moves the card on by itself; Chapters builds the
// part up to the start of any chapter.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-parttour-${name.replace(/\W+/g, "_")}`); }
};
const card = () => page.evaluate(() => ({
  index: window.mill.tour.index(),
  count: document.querySelector("#tour .tour-count")?.textContent ?? null,
  title: document.querySelector("#tour h4")?.firstChild?.textContent ?? null,
  about: document.querySelector("#tour .tour-about")?.hidden ? null : document.querySelector("#tour .tour-about")?.textContent ?? null,
  text: document.querySelector("#tour .tour-text")?.textContent ?? null,
  done: !!document.querySelector("#tour .tour-done"),
  show: !document.querySelector('#tour [data-key="tour-show"]')?.hidden,
}));
const doc = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc)));
const types = async () => (await doc()).features.map((f) => f.type);
const built = () => page.evaluate(() => {
  const r = window.mill.state.result;
  return { valid: r?.valid, errors: r?.errors, volume: r?.volume, bbox: r?.bbox };
});
const showMe = async () => {
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForFunction(() => document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 120000 });
  await page.waitForSelector("#tour .tour-done", { timeout: 15000 });
  await settle(400);
};
const next = async () => {
  const i = (await card()).index;
  await page.click('#tour [data-key="tour-next"]');
  await page.waitForFunction((i) => window.mill.tour.index() === i + 1, i, { timeout: 120000 });
  await settle(300);
};
const titles = [
  "A small rocket thruster", "Start the outline", "Draw the exit and the lip", "Draw the bell", "Draw the throat and the chamber", "Revolve the outline",
  "Name the wall thickness", "Hollow the thruster", "Look inside",
  "Draw the flange", "Thicken the flange", "Round the joint", "Bevel the rim",
  "Place a bolt hole", "Repeat the hole around the axis",
  "Draw the base of the mount", "Add a reference plane", "Draw the top of the mount", "Tap the mount",
  "Add the manifold ring", "Draw the path of a feed line", "Draw the cross-section", "Mirror the feed line",
  "Write the name", "Set the depth of the letters",
  "Thicken the walls", "Replay the history", "Measure the throat", "Choose the material",
  "Render the part", "Make a drawing",
];

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(600);

await step("Make a Part opens a tab of its own and a wide card in chapters, with a picture and no Show Me", async () => {
  await page.evaluate(() => window.mill.runCommand("parttour"));
  await page.waitForSelector("#tour");
  await page.evaluate(() => window.mill.tour.pace(0.15));
  await settle(500);
  const tabs = await page.evaluate(() => window.mill.tabs.list());
  assert.equal(tabs.find((t) => t.active)?.name, "Thruster");
  const c = await card();
  assert.equal(c.title, titles[0]);
  assert.equal(c.count, "Chapter 1 of 9 · The outline · Step 1 of 6");
  assert.equal(c.show, false, "the first card only says something");
  assert.equal(await page.getAttribute("#tour", "aria-label"), "Make a Part");
  assert.equal(await page.locator("#tour .tour-pic svg").count(), 1);
  assert.ok(await page.$eval('#tour [data-key="tour-next"]', (b) => b.classList.contains("primary")));
  const w = await page.$eval("#tour", (el) => el.getBoundingClientRect().width);
  assert.equal(w, 380);
  await shot("parttour-01-start");
  // The card stays at a step that only says something.
  await settle(3200);
  assert.equal((await card()).index, 0);
  await next();
});

await step("the outline: Revolve then Front (XZ) by hand moves the card on by itself", async () => {
  const c = await card();
  assert.equal(c.title, titles[1]);
  assert.ok(c.about?.startsWith("A round part starts as half of the section"), c.about);
  await page.click('#tools [data-tool="Revolve"]');
  await settle(400);
  assert.match((await card()).text, /Front \(XZ\)/);
  await page.evaluate(() => window.mill.actions.startSketch({ kind: "base", name: "XZ" }, "revolve"));
  await page.waitForFunction(() => window.mill.tour.index() === 2, null, { timeout: 10000 });
});

await step("Show Me draws the exit and the lip, the bell and the chamber, and starts a piece over from the earlier pieces", async () => {
  assert.equal((await card()).title, titles[2]);
  await showMe();
  const pts = () => page.evaluate(() => window.mill.sketcher.profiles.filter((p) => p.type === "path").map((p) => p.pts.map((q) => [q.x, q.y])));
  assert.deepEqual(await pts(), [[[0, 0], [35, 0], [35, 10]]]);
  await next();
  assert.equal((await card()).title, titles[3]);
  await next(); // the bell, done at once
  assert.equal((await card()).title, titles[4]);
  let segs = await page.evaluate(() => window.mill.sketcher.profiles[0].segs.filter((s) => s.spline).length);
  assert.equal(segs, 1, "one spline");
  await showMe();
  await showMe();
  segs = await page.evaluate(() => window.mill.sketcher.profiles.map((p) => [p.type, p.pts.length, p.segs.length]));
  assert.deepEqual(segs, [["path", 7, 7]], "the second show starts over with the two earlier pieces");
  await shot("parttour-02-outline");
  await next();
  assert.equal((await card()).title, titles[5]);
  await next();
  assert.deepEqual(await types(), ["sketch", "revolve"]);
  const b = await built();
  assert.equal(b.valid, true);
  assert.ok(Math.abs(b.bbox.max[2] - 145) < 1e-6 && Math.abs(b.bbox.max[0] - 35) < 1e-6, JSON.stringify(b.bbox));
});

await step("the wall: t typed by hand in the Parameters panel, then Show Me shells the part with t", async () => {
  const c = await card();
  assert.equal(c.count, "Chapter 2 of 9 · The wall · Step 1 of 3");
  assert.equal(c.title, titles[6]);
  await page.evaluate(() => window.mill.params.toggle(true));
  await page.click("#params .pm-add");
  await page.fill('#params [data-key="pn0"]', "t");
  await page.press('#params [data-key="pn0"]', "Enter");
  await page.fill('#params [data-key="pe0"]', "2.5");
  await page.press('#params [data-key="pe0"]', "Enter");
  await page.waitForFunction(() => window.mill.tour.index() === 7, null, { timeout: 10000 });
  await showMe();
  const shell = (await doc()).features.find((f) => f.type === "shell");
  assert.deepEqual([shell.thickness, shell.exprs?.thickness, shell.faces.length], [2.5, "t", 1]);
  assert.equal((await built()).valid, true);
  await shot("parttour-03-shell");
  await next();
  await showMe(); // the section
  await shot("parttour-04-section");
  await next();
});

await step("Next builds the flange, the bolt circle, the mount and the feed lines as planned", async () => {
  for (let i = 9; i <= 22; i++) {
    assert.equal((await card()).title, titles[i], `step ${i + 1}`);
    await next();
    const b = await built();
    assert.ok(b.valid && !Object.keys(b.errors ?? {}).length, `${titles[i]}: ${JSON.stringify(b)}`);
  }
  const d = await doc();
  assert.deepEqual(d.features.filter((f) => f.type !== "sketch").map((f) => f.type), ["revolve", "shell", "extrude", "pushpull", "fillet", "chamfer", "hole", "pattern", "plane", "loft", "hole", "revolve", "sweep", "mirror"]);
  const holes = d.features.filter((f) => f.type === "hole").map((f) => [f.kind, f.size, f.positions]);
  assert.deepEqual(holes, [["counterbore", "M5", [[42, 0]]], ["tapped", "M10", [[0, 0]]]]);
  const b = await built();
  assert.ok(Math.abs(b.bbox.min[1] + 74) < 0.01 && Math.abs(b.bbox.max[1] - 74) < 0.01 && Math.abs(b.bbox.max[2] - 185) < 0.01, JSON.stringify(b.bbox));
  await shot("parttour-05-feedlines");
});

await step("the depth of the letters typed by hand moves the card on", async () => {
  assert.equal((await card()).title, titles[23]);
  await next();
  const c = await card();
  assert.equal(c.title, titles[24]);
  const cut = (await doc()).features.find((f) => f.type === "extrude" && f.op === "cut");
  // The cut made in the last step is still open in the panel.
  assert.equal(await page.evaluate(() => window.mill.state.selFeature), cut.id);
  await page.fill('#inspector input[data-key="distance"]', "0.6");
  await page.press('#inspector input[data-key="distance"]', "Enter");
  await page.waitForFunction(() => window.mill.tour.index() === 25, null, { timeout: 10000 });
  assert.equal((await built()).valid, true);
});

await step("the checks: a new t, the history replayed, Measure of the throat and the lip, Inconel 718", async () => {
  await next();
  assert.equal((await doc()).params[0].expr, "3");
  const b = await built();
  assert.equal(b.valid, true);
  assert.equal((await card()).title, titles[26]);
  await showMe();
  assert.equal(await page.evaluate(() => window.mill.order.rollback()), null, "the bar back at the end");
  await next();
  await showMe();
  // The show measures the throat, then the lip.
  const rows = await page.evaluate(() => Object.fromEntries(window.mill.measure.result().rows.map((r) => [r.label, r.text])));
  assert.equal(rows.diameter, "70 mm", JSON.stringify(rows));
  await shot("parttour-06-measure");
  await next();
  await next();
  assert.equal((await doc()).material.name, "Inconel 718");
});

await step("the finish: Render, the drawing, and the last card", async () => {
  assert.equal((await card()).title, titles[29]);
  await next();
  await shot("parttour-07-render");
  await next();
  assert.equal(await page.locator("#drawdlg").count(), 0, "Next closes the drawing again");
  const c = await card();
  assert.equal(c.index, titles.length);
  assert.equal(c.title, "The end of the tutorial");
  assert.match(c.text, /Export > STEP/);
  assert.equal(c.count, "Make a Part");
  const b = await built();
  assert.ok(b.valid && b.volume > 2.5e5 && b.volume < 2.7e5, JSON.stringify(b));
});

await step("Chapters builds the part up to the start of a chapter; Undo brings the part back", async () => {
  const before = await types();
  await page.click('#tour [data-key="tour-back"]');
  await page.click('#tour [data-key="tour-chapters"]');
  await page.waitForSelector('#tour .tour-menu:not([hidden])');
  assert.equal(await page.locator("#tour .tour-menu-item").count(), 9);
  await shot("parttour-08-chapters");
  await page.click('#tour [data-key="tour-chapter-4"]');
  await page.waitForFunction(() => !document.querySelector('#tour [data-key="tour-next"]').disabled && window.mill.tour.index() === 15, null, { timeout: 180000 });
  await settle(500);
  const c = await card();
  assert.equal(c.count, "Chapter 5 of 9 · The mount · Step 1 of 4");
  assert.deepEqual((await doc()).features.filter((f) => f.type !== "sketch").map((f) => f.type), ["revolve", "shell", "extrude", "pushpull", "fillet", "chamfer", "hole", "pattern"]);
  assert.equal((await built()).valid, true);
  // The steps of the chapter go on from there.
  await showMe();
  await next();
  await showMe();
  assert.equal((await doc()).features.find((f) => f.type === "plane")?.offset, 30);
  // Undo goes back through the changes, to the whole part again.
  for (let k = 0; k < 400 && (await types()).length !== before.length; k++) await page.evaluate(() => window.mill.runCommand("undo"));
  assert.deepEqual(await types(), before);
});

await step("the help panel and the closing button", async () => {
  await page.click('#tour [data-key="tour-close"]');
  assert.equal(await page.locator("#tour").count(), 0);
  await page.evaluate(() => window.mill.runCommand("help"));
  await page.click('#help [data-key="help-parttour"]');
  await page.waitForSelector("#tour");
  assert.equal((await card()).title, titles[0]);
  await page.click('#tour [data-key="tour-close"]');
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
