// Quick Tutorial: Window > Quick Tutorial opens a part of its own and a card at the first step. Show Me does each step
// in the app, and does the step again on a second click, from where the step started. A step done by hand moves the
// card on by itself, and Next does a step passed over at once. The card stays where it stands unless it would cover
// the control in use, follows the steps into the assembly tab, and says where the tutorial goes on when another tab
// is in view.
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
  at: [parseFloat(document.getElementById("tour")?.style.left ?? "NaN"), parseFloat(document.getElementById("tour")?.style.top ?? "NaN")],
}));
const doc = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc)));
const idle = () => page.waitForFunction(() => !window.mill.state.building && window.mill.state.mode.kind === "idle", null, { timeout: 60000 }).catch(() => {});
const running = () => page.evaluate(() => document.querySelector('#tour [data-key="tour-next"]').disabled);
const showMe = async () => {
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForFunction(() => document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 5000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 90000 });
  await page.waitForSelector("#tour .tour-done", { timeout: 10000 });
  await settle(400);
};
const next = async () => {
  const i = (await card()).index;
  await page.click('#tour [data-key="tour-next"]');
  await page.waitForFunction((i) => window.mill.tour.index() === i + 1, i, { timeout: 90000 });
  await settle(300);
};
/** The parts of the assembly in view, by name, and the mates. */
const asmState = () => page.evaluate(() => {
  const a = window.mill.asm.asm;
  return a ? { parts: a.instances.map((i) => a.parts.find((p) => p.id === i.part)?.name ?? ""), mates: (a.mates ?? []).map((m) => [m.kind, m.a.inst, m.b.inst]) } : null;
});
const titles = ["Draw a profile", "Set the thickness", "Turn the view", "Zoom in and out", "Cut through the plate", "Add a counterbored hole", "Round the top edges", "Change a feature", "Name a value", "Look inside", "Measure", "Choose a material", "Render the part", "Make a drawing", "Start an assembly", "Add a screw", "Add a dowel pin", "Mate the pin", "Explode the assembly", "Check for overlaps", "Ask Claude"];

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(600);
let home;

await step("Quick Tutorial opens a part of its own and the first card, with Profile ringed", async () => {
  await page.evaluate(() => window.mill.runCommand("tutorial"));
  await page.waitForSelector("#tour");
  await page.evaluate(() => window.mill.tour.pace(0.15));
  await settle(500);
  const tabs = await page.evaluate(() => window.mill.tabs.list());
  assert.equal(tabs.find((t) => t.active)?.name, "Plate");
  const c = await card();
  assert.equal(c.index, 0);
  assert.equal(c.title, titles[0]);
  assert.equal(await page.textContent("#tour .tour-count"), `Step 1 of ${titles.length}`);
  assert.ok(c.ring, "a ring round Profile");
  const ring = await page.$eval("#tourring", (r) => r.getBoundingClientRect().toJSON());
  const btn = await page.$eval('#tools [data-tool="Profile"]', (b) => b.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(ring.left + 4 - btn.left) < 1 && Math.abs(ring.top + 4 - btn.top) < 1, JSON.stringify([ring, btn]));
  home = c.at;
  await shot("tutorial-01-start");
});

await step("Show Me draws the rectangle and makes the extrude, and plays again from the start of the step", async () => {
  assert.equal(await page.$eval('#tour [data-key="tour-back"]', (b) => b.disabled), true);
  // While the show runs, the ring goes to the controls the show uses, and the card stays where it stands.
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForFunction(() => document.getElementById("tourring")?.style.display === "block", null, { timeout: 10000 });
  assert.deepEqual((await card()).at, home);
  await page.waitForFunction(() => !document.querySelector('#tour [data-key="tour-next"]').disabled, null, { timeout: 90000 });
  await settle(300);
  let d = await doc();
  assert.deepEqual(d.features.map((f) => f.type), ["sketch", "extrude"]);
  assert.deepEqual(d.features[0].profiles.map((p) => [p.type, p.w, p.h]), [["rect", 80, 50]]);
  assert.equal(await page.$eval('#tour [data-key="tour-show"]', (b) => b.disabled), false, "Show Me stays on after a show");
  assert.ok(await page.$eval('#tour [data-key="tour-next"]', (b) => b.classList.contains("primary")));
  await showMe();
  d = await doc();
  assert.deepEqual(d.features.map((f) => f.type), ["sketch", "extrude"], "the second show starts from the empty part again");
  assert.deepEqual((await card()).at, home);
  await shot("tutorial-02-profile");
  await next();
});

await step("the thickness typed by hand moves the card on by itself, and the card stays put", async () => {
  const c = await card();
  assert.equal(c.title, titles[1]);
  assert.ok(c.ring, "a ring round Distance");
  assert.deepEqual(c.at, home);
  await page.fill('#inspector input[data-key="distance"]', "10");
  await page.press('#inspector input[data-key="distance"]', "Enter");
  await page.waitForFunction(() => window.mill.tour.index() === 2, null, { timeout: 10000 });
  assert.equal((await doc()).features[1].distance, 10);
});

await step("Show Me turns the view a full turn, then zooms in and out", async () => {
  assert.equal((await card()).title, titles[2]);
  const before = await page.evaluate(() => window.mill.viewer.getView());
  await showMe();
  const after = await page.evaluate(() => window.mill.viewer.getView());
  assert.ok(after.dir.every((v, k) => Math.abs(v - before.dir[k]) < 1e-6), JSON.stringify([before.dir, after.dir]));
  await next();
  assert.equal((await card()).title, titles[3]);
  await showMe();
  const z = await page.evaluate(() => window.mill.viewer.getView().zoom);
  assert.ok(Math.abs(z - after.zoom) < 1e-6 * after.zoom, "the zoom comes back");
  await next();
});

await step("Show Me cuts a circle through the plate", async () => {
  assert.equal((await card()).title, titles[4]);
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

await step("Show Me opens the extrude from a side face and makes the plate thicker, twice over to 15", async () => {
  await showMe();
  assert.equal((await doc()).features.find((f) => f.type === "extrude").distance, 15);
  await showMe();
  assert.equal((await doc()).features.find((f) => f.type === "extrude").distance, 15, "the second show starts from 10 again");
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

await step("Show Me opens the section and moves the cut", async () => {
  assert.equal((await card()).title, titles[9]);
  await showMe();
  assert.equal(await page.locator("#sectionpanel").count(), 1);
  await shot("tutorial-04-section");
  await next();
});

await step("Measure by hand: the step is done after a second measurement", async () => {
  assert.equal((await card()).title, titles[10]);
  await page.click("#measurebtn");
  const faces = await page.evaluate(() => {
    const all = window.mill.state.result.faces;
    const top = all.filter((f) => f.planar && f.n[2] > 0.999).sort((a, b) => b.c[2] - a.c[2] || b.area - a.area)[0];
    const bottom = all.filter((f) => f.planar && f.n[2] < -0.999).sort((a, b) => a.c[2] - b.c[2])[0];
    const wall = all.filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999).sort((a, b) => b.axis.r - a.axis.r)[0];
    return [top.id, bottom.id, wall.id];
  });
  for (const id of faces.slice(0, 2)) await page.evaluate((id) => window.mill.measure.pick({ kind: "face", id }), id);
  await settle(600);
  let c = await card();
  assert.equal(c.done, false, "one pair of faces is one measurement");
  assert.match(c.text, /round wall of a hole/);
  await page.evaluate((id) => window.mill.measure.pick({ kind: "face", id }), faces[2]);
  await page.waitForSelector("#tour .tour-done", { timeout: 5000 });
  assert.equal((await card()).index, 10);
});

await step("Show Me measures in five ways, one after another", async () => {
  assert.equal((await card()).title, titles[10]);
  const seen = new Set();
  // Slower here, so that each example stays in the panel long enough to be read by the test.
  await page.evaluate(() => window.mill.tour.pace(0.5));
  await page.click('#tour [data-key="tour-show"]');
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const title = await page.evaluate(() => window.mill.measure.result().title);
    if (title) seen.add(title);
    if (!(await running()) && seen.size) break;
    await settle(40);
  }
  assert.ok(seen.size >= 5, JSON.stringify([...seen]));
  const r = await page.evaluate(() => window.mill.measure.result());
  assert.ok(r.rows.some((row) => row.label === "angle" && /90/.test(row.text)), JSON.stringify(r.rows));
  await page.waitForSelector("#tour .tour-done", { timeout: 10000 });
  await page.evaluate(() => window.mill.tour.pace(0.15));
  await shot("tutorial-05-measure");
  await next();
});

await step("Show Me sets aluminum, then turns on Render", async () => {
  assert.equal((await card()).title, titles[11]);
  await showMe();
  assert.equal((await doc()).material?.name, "Aluminum 6061-T6");
  await next();
  await showMe();
  assert.equal(await page.evaluate(() => window.mill.quickRender.on()), true);
  await next();
});

await step("Show Me opens the drawing; the step is done when the drawing is closed", async () => {
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForSelector("#drawdlg");
  // The ring goes round Close once the dialog has opened, and the card stands clear of the sheet.
  await page.waitForFunction(() => {
    const ring = document.getElementById("tourring");
    const close = document.getElementById("dd-close").getBoundingClientRect();
    return ring?.style.display === "block" && Math.abs(ring.getBoundingClientRect().left + 4 - close.left) < 1 && !document.querySelector('#tour [data-key="tour-next"]').disabled;
  }, null, { timeout: 10000 });
  const clear = () => page.evaluate(() => {
    const [tour, sheet] = [document.getElementById("tour"), document.querySelector(".ddlg-body > :first-child")].map((e) => e.getBoundingClientRect());
    return tour.left >= sheet.right || tour.right <= sheet.left || tour.top >= sheet.bottom || tour.bottom <= sheet.top;
  });
  const t0 = Date.now();
  while (!(await clear()) && Date.now() - t0 < 3000) await settle(100);
  assert.ok(await clear(), "the card stands clear of the sheet");
  assert.equal((await card()).done, false);
  await shot("tutorial-06-drawing");
  await page.click("#dd-close");
  await page.waitForSelector("#tour .tour-done");
  await next();
});

await step("Show Me starts the assembly in a new tab, with the plate", async () => {
  assert.equal((await card()).title, titles[14]);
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
  assert.equal((await card()).title, titles[15]);
});

await step("Show Me inserts a screw in the counterbored hole, mated there", async () => {
  await showMe();
  const a = await asmState();
  assert.equal(a.parts.length, 2);
  assert.match(a.parts[1], /ISO 4762 M6/);
  assert.equal(a.mates.length, 2);
  await shot("tutorial-07-screw");
  await next();
});

await step("Show Me adds a dowel pin, then mates the pin in the cut hole, twice over", async () => {
  assert.equal((await card()).title, titles[16]);
  await showMe();
  let a = await asmState();
  assert.match(a.parts[2], /ISO 8734 10/);
  assert.equal(a.mates.length, 2, "the pin is not mated yet");
  await next();
  assert.equal((await card()).title, titles[17]);
  await showMe();
  await showMe();
  a = await asmState();
  assert.equal(a.parts.length, 3, "the second show starts from the free pin again");
  const pin = await page.evaluate(() => window.mill.asm.asm.instances[2].id);
  assert.deepEqual(a.mates.filter(([, x, y]) => x === pin || y === pin).map(([k]) => k), ["axis"]);
  await shot("tutorial-08-pin");
  await next();
});

await step("the Explode slider dragged by hand, then K, move the card on by itself", async () => {
  assert.equal((await card()).title, titles[18]);
  assert.ok((await card()).ring, "a ring round the slider");
  const r = await page.$eval("#explode", (e) => e.getBoundingClientRect().toJSON());
  await page.mouse.move(r.left + 4, r.top + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.left + r.width * 0.6, r.top + r.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.ok(await page.evaluate(() => window.mill.asm.explode) > 0.3);
  await page.waitForFunction(() => window.mill.tour.index() === 19, null, { timeout: 10000 });
  // Let go, the slider leaves the keys to the assembly: K checks for overlaps.
  await page.keyboard.press("k");
  await page.waitForFunction(() => window.mill.tour.index() === 20, null, { timeout: 30000 });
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
  await shot("tutorial-09-end");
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
  for (let i = 0; i < titles.length; i++) await next();
  assert.equal((await card()).title, "The end of the tutorial");
  const a = await asmState();
  assert.equal(a.parts.length, 3);
  assert.equal(await page.locator("#drawdlg").count(), 0);
});

await step("Show Me on a step before the assembly closes the assembly and starts the part over; Undo brings the part back", async () => {
  const { assembly } = await page.evaluate(() => window.mill.tour.tabs());
  for (let i = 0; i < titles.length - 1; i++) await page.click('#tour [data-key="tour-back"]');
  assert.equal((await card()).title, titles[1]);
  // The assembly is in view: Go There first, then Show Me.
  assert.equal(await page.textContent('#tour [data-key="tour-show"]'), "Go There");
  await page.click('#tour [data-key="tour-show"]');
  await page.waitForFunction(() => document.querySelector('#tour [data-key="tour-show"]').textContent === "Show Me", null, { timeout: 30000 });
  page.once("dialog", (d) => d.accept());
  await showMe();
  const tabs = await page.evaluate(() => window.mill.tabs.list());
  assert.ok(!tabs.some((t) => t.id === assembly), "the assembly of the tutorial is closed");
  assert.equal(await page.evaluate(() => window.mill.tour.tabs().assembly), "");
  const kinds = (await doc()).features.map((f) => f.type);
  assert.deepEqual(kinds, ["sketch", "extrude"], `after the show: ${kinds.join(" ")}`);
  // The later steps start over: the card shows Turn the view as not done.
  await page.click('#tour [data-key="tour-next"]');
  await settle(300);
  const c = await card();
  assert.deepEqual([c.title, c.done], [titles[2], false]);
  // One Undo takes back the change of thickness made by the show, the next one the start over.
  await page.evaluate(() => window.mill.runCommand("undo"));
  await page.evaluate(() => window.mill.runCommand("undo"));
  await idle();
  const back = (await doc()).features.map((f) => f.type);
  assert.deepEqual(back, ["sketch", "extrude", "sketch", "extrude", "hole", "fillet"], `after Undo: ${back.join(" ")}`);
  assert.deepEqual(await page.evaluate(() => window.mill.state.result.errors), {});
  await page.click('#tour [data-key="tour-close"]');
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
