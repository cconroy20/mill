// The Push/Pull tool: select a flat face, click Push/Pull, drag the arrow or type a distance.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-pushpull-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const size = () => st("s.result.bbox.max.map((v, i) => +(v - s.result.bbox.min[i]).toFixed(4))");
const knob = async () => { const b = await page.locator("#pushpull-knob").boundingBox(); assert.ok(b, "handle is shown"); return [b.x + b.width / 2, b.y + b.height / 2]; };
const pick = (filter) => page.evaluate((src) => { const m = window.mill; const f = m.state.result.faces.filter(new Function("q", `return ${src}`))[0]; m.state.sel = [{ kind: "face", id: f.id }]; m.viewer.setSelection(m.state.sel); }, filter);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("without a selected face the tool asks for one", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "block", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" },
  ] })); await waitBuild();
  await page.evaluate(() => { window.mill.state.selFeature = null; window.mill.state.sel = []; });
  // With no face selected the tool asks for one, and Esc leaves the tool with the part unchanged.
  await page.click('[data-tool="Push/Pull"]'); await settle(200);
  assert.equal(await st("s.mode.kind + ':' + s.mode.then"), "holePick:pushpull");
  assert.match(await page.textContent("#banner"), /face/i);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await st("s.doc.features.length"), 2);
});

await step("the tool adds a feature at zero distance with an arrow on the face", async () => {
  await pick("q.planar && q.n[2] > 0.99");
  await page.click('[data-tool="Push/Pull"]'); await waitBuild();
  assert.equal(await st("s.doc.features[2].type"), "pushpull");
  assert.equal(await st("s.doc.features[2].distance"), 0);
  assert.equal(await st("s.doc.features[2].name"), "Push/Pull 1");
  assert.deepEqual(await st("s.result.errors"), {});
  assert.deepEqual(await size(), [20, 10, 5]);
  assert.match(await page.textContent("#inspector h3"), /Push\/Pull/);
  await knob();
});

await step("dragging the arrow outward adds material, inward removes material, in one undo step each", async () => {
  let [x, y] = await knob();
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(x, y - i * 8); await settle(40); }
  await page.mouse.up(); await waitBuild();
  const d1 = await st("s.doc.features[2].distance");
  assert.ok(d1 > 0, `distance ${d1}`);
  assert.deepEqual(await size(), [20, 10, +(5 + d1).toFixed(4)]);
  await shot("pushpull-1-out");
  [x, y] = await knob();
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 14; i++) { await page.mouse.move(x, y + i * 8); await settle(40); }
  await page.mouse.up(); await waitBuild();
  const d2 = await st("s.doc.features[2].distance");
  assert.ok(d2 < 0 && d2 > -5, `distance ${d2}`);
  assert.deepEqual(await size(), [20, 10, +(5 + d2).toFixed(4)]);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.features[2].distance"), d1);
});

await step("a typed distance, in inches too", async () => {
  const field = page.locator('#inspector input[data-key="distance"]');
  await field.fill("-2"); await field.press("Enter"); await waitBuild();
  assert.equal(await st("s.doc.features[2].distance"), -2);
  assert.deepEqual(await size(), [20, 10, 3]);
  await page.click('#unitseg [data-unit="in"]'); await waitBuild();
  const f2 = page.locator('#inspector input[data-key="distance"]');
  await f2.fill("0.5"); await f2.press("Enter"); await waitBuild();
  assert.ok(Math.abs((await st("s.doc.features[2].distance")) - 12.7) < 1e-9);
  await page.click('#unitseg [data-unit="mm"]'); await waitBuild();
});

await step("an imported V-block: an end face pulls out by 5 and the bevels stay", async () => {
  await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("./fixtures/vblock.mill", import.meta.url), "utf8"));
  await page.waitForFunction(() => window.mill.state.doc.features[0]?.type === "import" && window.mill.state.result?.faces.length > 20, null, { timeout: 60000 });
  await waitBuild();
  const before = await size();
  const v0 = await st("s.result.volume");
  await pick("q.planar && q.n[0] > 0.99");
  await page.keyboard.press("p"); await waitBuild();
  const n = await st("s.doc.features.length");
  assert.equal(await st(`s.doc.features[${n - 1}].type`), "pushpull");
  const field = page.locator('#inspector input[data-key="distance"]');
  await field.fill("5"); await field.press("Enter"); await waitBuild(); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const after = await size();
  assert.ok(Math.abs(after[0] - before[0] - 5) < 1e-3, `length ${before[0]} -> ${after[0]}`);
  assert.ok((await st("s.result.volume")) > v0);
  await page.evaluate(() => window.mill.viewer.view("iso")); await waitBuild();
  await shot("pushpull-2-vblock");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
