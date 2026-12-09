// The default part: a first start with no saved session opens the part that ships with the app, a plate made of native features.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-default-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const plain = url.replace("?empty", "");

await step("a first start opens the default part, built from editable features", async () => {
  await page.goto(plain); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  await settle(1500);
  assert.deepEqual(await st("s.doc.features.map((f) => f.type)"), ["sketch", "extrude", "fillet", "sketch", "extrude", "sketch", "extrude", "hole", "sketch", "extrude", "pattern", "fillet", "chamfer"]);
  assert.equal(await st("s.doc.params.length"), 5);
  assert.deepEqual(await st("s.result.errors"), {});
  const size = await st("s.result.bbox.max.map((v, i) => +(v - s.result.bbox.min[i]).toFixed(2))");
  assert.deepEqual(size, [60, 40, 18]);
  assert.equal(await page.inputValue("#docname"), "Sample Plate");
  await shot("default-1-start");
});

await step("every start opens the default part; the part from the last session can be reopened", async () => {
  // Leave a different part open, as a session would.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "my work", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" }] }));
  await settle(1200);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  assert.equal(await st("s.doc.name"), "Sample Plate");
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "my work" && Math.abs((window.mill.state.result?.volume ?? 0) - 1000) < 1e-6, null, { timeout: 30000 });
  // A launch that finds the untouched default part in storage must not replace the kept session with the default.
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("default-part"));
  await page.waitForFunction(() => window.mill.state.doc.name === "Sample Plate", null, { timeout: 30000 }); await settle(1200);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "my work", null, { timeout: 30000 });
  // New gives an empty part; Open Default Part brings the default back.
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("new")); await settle(600);
  assert.equal(await st("s.doc.features.length"), 0);
  await page.evaluate(() => window.mill.runCommand("default-part"));
  await page.waitForFunction(() => window.mill.state.doc.name === "Sample Plate" && window.mill.state.result?.volume > 0, null, { timeout: 60000 });
});

await step("the untouched default part counts as an empty tab: a STEP file opens in place of the part; once the part is changed, the file joins the part", async () => {
  await page.goto(plain); await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result?.volume > 0, null, { timeout: 90000 });
  await settle(800);
  const text = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
  const tabs = () => st("m.tabs.list().map((t) => t.kind + ':' + t.name)");
  await page.setInputFiles("#fileinput", { name: "plate.step", mimeType: "model/step", buffer: Buffer.from(text) });
  await page.waitForFunction(() => window.mill.state.doc.name === "plate" && window.mill.state.result?.volume > 0, null, { timeout: 60000 });
  await page.evaluate(() => window.mill.tabs.settled()); await settle(600);
  assert.deepEqual(await st("s.doc.features.map((f) => f.type)"), ["import"]);
  assert.deepEqual(await tabs(), ["part:plate"]);
  // A fresh start again, with the default part renamed: a changed part takes the STEP file in as one more body.
  await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.doc.name === "Sample Plate" && window.mill.state.result?.volume > 0, null, { timeout: 90000 }); await settle(600);
  await page.fill("#docname", "My plate"); await page.press("#docname", "Enter"); await settle(300);
  await page.setInputFiles("#fileinput", { name: "plate.step", mimeType: "model/step", buffer: Buffer.from(text) });
  await page.waitForFunction(() => window.mill.state.doc.features.at(-1)?.type === "import", null, { timeout: 60000 }); await settle(600);
  assert.equal(await st("s.doc.name"), "My plate");
  assert.equal(await st("s.doc.features.length"), 14);
  assert.deepEqual(await tabs(), ["part:My plate"]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
