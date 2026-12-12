// Drawing dialog Check: the features the drawing does not call out, each with a fix (turn on a view, show a hidden
// dimension), the list kept current while it shows, and Done.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

fs.mkdirSync("test/shots", { recursive: true });
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-drawcheck-${name.replace(/\W+/g, "_")}`); }
};
// A plate with a blind hole drilled into its back face: the front view shows the hole only as hidden lines.
const features = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12, op: "add" },
  { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "base", name: "XZ", offset: -50 }, profiles: [{ type: "circle", x: 20, y: 6, r: 2 }] },
  { id: "e2", type: "extrude", name: "Extrude 2", sketch: "s2", distance: 20, op: "cut", symmetric: true },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 30000 }); };
const result = () => page.evaluate(() => document.querySelector("#dd-checkres")?.textContent ?? null);
const waitResult = (want) => page.waitForFunction((want) => document.querySelector("#dd-checkres")?.textContent === want, want, { timeout: 30000 });
const rows = () => page.evaluate(() => [...document.querySelectorAll("#drawcheck [data-check]")].map((r) => ({ text: r.querySelector("span").textContent, fix: r.querySelector("button")?.textContent ?? null })));
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
const load = async (drawing) => {
  await page.evaluate(({ features, drawing }) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Back hole plate", units: "mm", features, ...(drawing ? { drawing } : {}) }); }, { features, drawing });
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await settle(800);
};
const openDialog = async () => {
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
};

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("Check lists the hole the front view hides; Turn On Back fixes it", async () => {
  await load(null);
  await openDialog();
  assert.equal(await page.locator("#drawcheck").isVisible(), false, "no result before Check");
  await page.click("#dd-check");
  await waitResult("2 items not called out");
  const r = await rows();
  assert.deepEqual(r.map((q) => q.fix), ["Turn On Back", "Turn On Back"]);
  assert.ok(r.some((q) => q.text.includes("Ø4") && q.text.includes("no size callout")), JSON.stringify(r));
  assert.ok(r.some((q) => q.text.includes("position not given")), JSON.stringify(r));
  await shot("drawcheck-1-gaps");
  await page.locator("#drawcheck [data-check] button").first().click();
  await waitResult("Every feature is called out");
  await waitPreview();
  assert.equal(await page.locator("#dd-back").isChecked(), true);
  assert.equal((await stored()).views.back, true);
  assert.equal((await rows()).length, 0);
  await shot("drawcheck-2-clean");
});

await step("the list follows changes while it shows; Done closes it", async () => {
  await page.uncheck("#dd-back");
  await waitResult("2 items not called out");
  await page.click("#dd-checkdone");
  assert.equal(await page.locator("#drawcheck").isVisible(), false);
  await page.check("#dd-back");
  await waitPreview();
  await settle(900);
  assert.equal(await result(), null, "no check after Done");
  // Escape closes the Check pane first, and the drawing only at a second press.
  await page.click("#dd-check");
  await waitResult("Every feature is called out");
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.locator("#drawcheck").isVisible(), false);
  assert.equal(await page.locator("#dd-close").isVisible(), true, "the drawing stays open");
  await page.keyboard.press("Escape"); await settle(300);
  assert.equal(await page.locator("#dd-close").count(), 0, "a second Escape closes the drawing");
});

await step("a hidden callout shows as a gap with Show", async () => {
  await load({ views: { back: true }, overrides: { "dia:back:4": { hidden: true } } });
  await openDialog();
  await page.click("#dd-check");
  await waitResult("1 item not called out");
  const r = await rows();
  assert.equal(r.length, 1);
  assert.ok(r[0].text.includes("no size callout"), r[0].text);
  assert.equal(r[0].fix, "Show");
  await page.locator("#drawcheck [data-check] button").click();
  await waitResult("Every feature is called out");
  assert.equal((await stored()).overrides["dia:back:4"]?.hidden, undefined);
  await page.click("#dd-close");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
