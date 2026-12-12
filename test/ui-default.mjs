// The start: Mill opens an empty part; the part of the last session is kept aside and can be reopened.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-default-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const plain = url.replace("?empty", "");

await step("a start opens an empty part", async () => {
  await page.goto(plain); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 });
  await settle(800);
  assert.equal(await st("s.doc.features.length"), 0);
  assert.equal(await page.inputValue("#docname"), "Untitled");
  await shot("default-1-start");
  // The feature list of the empty part says how a part begins, with buttons for a profile, the tutorial and a file.
  assert.match(await page.textContent("#tree"), /A part begins with a profile/);
  assert.deepEqual(await page.locator("#tree .startcard button").allTextContents(), ["Draw a Profile", "Tutorial: Make a Part", "Open a File…"]);
  await page.click('#tree [data-key="start-profile"]'); await settle(300);
  assert.equal(await st("s.mode.kind"), "pickPlane");
  assert.equal(await page.locator("#tree .startcard").count(), 0, "the card stands aside while a plane is picked");
  await page.keyboard.press("Escape"); await settle(300);
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await page.locator("#tree .startcard").count(), 1);
});

await step("every start opens an empty part; the part from the last session can be reopened", async () => {
  // Leave a part open, as a session would.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "my work", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" }] }));
  await settle(1200);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 }); await settle(600);
  assert.equal(await st("s.doc.features.length"), 0);
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "my work" && Math.abs((window.mill.state.result?.volume ?? 0) - 1000) < 1e-6, null, { timeout: 30000 });
  // A launch that finds an empty part, or the unchanged sample plate of an earlier version, in storage keeps the session it kept before.
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("default-part"));
  await page.waitForFunction(() => window.mill.state.doc.name === "Sample Plate" && window.mill.state.result?.volume > 0, null, { timeout: 60000 }); await settle(1200);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 }); await settle(1200);
  assert.equal(await st("s.doc.features.length"), 0);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 });
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "my work", null, { timeout: 30000 });
});

await step("every tab of the last session comes back, the tab that was in view last, and each counts as unsaved", async () => {
  await page.goto(plain); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 }); await settle(600);
  const part = (name, w) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 10 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" }] });
  await page.evaluate((d) => window.mill.setDocument(d), part("first", 20)); await settle(800);
  await page.click("#tabs .tabadd"); await page.evaluate(() => window.mill.tabs.settled());
  await page.evaluate((d) => window.mill.setDocument(d), part("second", 30)); await settle(800);
  await page.click("#tabs .tabadd"); await page.evaluate(() => window.mill.tabs.settled()); await settle(400); // an empty third tab is not work
  await page.evaluate(() => window.mill.store.settled());
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 }); await settle(600);
  const tabs = () => st("m.tabs.list().map((t) => (t.active ? '*' : '') + t.kind + ':' + t.name)");
  assert.deepEqual(await tabs(), ["*part:Untitled"]);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("mill.autosave.tab"))), [], "the autosaves of the tabs put aside are let go");
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.tabs.list().length === 2 && window.mill.state.doc.name === "second" && Math.abs((window.mill.state.result?.volume ?? 0) - 1500) < 1e-6, null, { timeout: 30000 });
  assert.deepEqual(await tabs(), ["part:first", "*part:second"]);
  assert.equal(await page.locator("#tabs .tab .tabdot").count(), 2);
});

await step("a STEP file opens in place of the empty part", async () => {
  await page.goto(plain); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 });
  await settle(800);
  // A plate to export: the sample part, set in place of the empty part, then a fresh start.
  const plate = await page.evaluate(async () => {
    const r = await fetch("default-part.mill");
    window.mill.setDocument(JSON.parse(await r.text()));
    await window.mill.rebuild();
    return new TextDecoder().decode(await window.mill.kernel.exportSTEP());
  });
  await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 }); await settle(600);
  const tabs = () => st("m.tabs.list().map((t) => t.kind + ':' + t.name)");
  await page.setInputFiles("#fileinput", { name: "plate.step", mimeType: "model/step", buffer: Buffer.from(plate) });
  await page.waitForFunction(() => window.mill.state.doc.name === "plate" && window.mill.state.result?.volume > 0, null, { timeout: 60000 });
  await page.evaluate(() => window.mill.tabs.settled()); await settle(600);
  // The part starts with the import; the holes found in it follow as features of their own.
  const types = await st("s.doc.features.map((f) => f.type)");
  assert.equal(types[0], "import");
  assert.equal(types.filter((t) => t === "import").length, 1);
  assert.deepEqual(await tabs(), ["part:plate"]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
