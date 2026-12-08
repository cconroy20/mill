// Mate limits and the slot mate: a pin and the round end of a slot make a slot mate, and the pin slides from one
// end of the slot to the other but no further; Hold switches to an axis mate and back; Limits on a flat mate gives
// Min and Max, and a part dragged past Max comes back to Max.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-matelimits-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const near = (got, want, tol = 1e-6) => assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`);
// A plate 60 x 30 x 6 with a slot 8 mm wide from x = 15 to x = 45 along its middle, and a pin 6 mm across, 20 long.
const plate = { format: "mill-part", version: 1, name: "Plate", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 30, y: 15, w: 60, h: 30 }, { type: "slot", x1: 15, y1: 15, x2: 45, y2: 15, r: 4 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 6, op: "add" },
] };
const pin = { format: "mill-part", version: 1, name: "Pin", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 20, op: "add" },
] };
const HELP = `
  const inst = (name) => a.asm.instances.find((q) => q.name === name);
  const res = (name) => a.built.get(inst(name).part).result;
`;
const ev = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; ${HELP} return ${expr}; })()`);
const setPos = async (k, v) => { const f = page.locator(`#inspector input[data-key="p${k}"]`); await f.fill(String(v)); await f.press("Enter"); await settle(250); };

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), plate); await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
await page.evaluate((d) => window.mill.asm.addFile("pin.mill", JSON.stringify(d)), pin);
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2, null, { timeout: 30000 }); await quiet();

await step("a pin and the round end of a slot make a slot mate: the pin stands in the slot", async () => {
  const problem = await ev(`(() => {
    const fp = res('Pin:1').faces.find((f) => f.axis && Math.abs(f.axis.r - 3) < 1e-6);
    const fe = res('Plate:1').faces.find((f) => f.axis && Math.abs(f.axis.r - 4) < 1e-6 && f.axis.p[0] < 30);
    return a.addMate(inst('Pin:1').id, fp, inst('Plate:1').id, fe);
  })()`);
  assert.equal(problem, null);
  await quiet();
  assert.equal(await st("a.asm.mates[0].kind"), "slot");
  assert.equal(await st("a.asm.mates[0].name"), "Slot 1");
  assert.match(await page.textContent("#inspector h3"), /Slot Mate/);
  const p = await ev("inst('Pin:1').pos");
  near(p[1], 15);
  assert.ok(p[0] >= 14 - 1e-6 && p[0] <= 46 + 1e-6, `pin at x = ${p[0]}`);
  await shot("matelimits-1-slot");
});

await step("the pin slides along the slot and stops at the far end, with the play of a 6 mm pin in an 8 mm slot", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === "Pin:1").id); }); await settle(200);
  await setPos(0, 30); await quiet();
  near((await ev("inst('Pin:1').pos"))[0], 30);
  await setPos(0, 80); await quiet();
  near((await ev("inst('Pin:1').pos"))[0], 46);
  near((await ev("inst('Pin:1').pos"))[1], 15);
});

await step("Hold switches the slot mate to an axis mate on the end, and back", async () => {
  await page.evaluate(() => window.mill.asm.selectMate(window.mill.asm.asm.mates[0].id)); await settle(200);
  await page.click('#matekind [data-kind="axis"]'); await quiet();
  assert.equal(await st("a.asm.mates[0].kind"), "axis");
  const p = await ev("inst('Pin:1').pos");
  near(p[0], 15); near(p[1], 15);
  await page.click('#matekind [data-kind="slot"]'); await quiet();
  assert.equal(await st("a.asm.mates[0].kind"), "slot");
  assert.equal(await st("a.mateErrors[a.asm.mates[0].id]"), undefined);
});

await step("Limits on a flat mate gives Min and Max, and a part moved past Max comes back to Max", async () => {
  // The bottom of the pin on the top of the plate, from 0 to 10 mm above.
  await ev(`(() => {
    const fb = res('Pin:1').faces.find((f) => f.planar && f.n[2] < -0.99);
    const ft = res('Plate:1').faces.find((f) => f.planar && f.n[2] > 0.99);
    return a.addMate(inst('Pin:1').id, fb, inst('Plate:1').id, ft);
  })()`);
  await quiet();
  assert.match(await page.textContent("#inspector h3"), /Flat Mate/);
  await page.click('#inspector [data-key="limits"]'); await quiet();
  assert.ok(await page.locator('#inspector input[data-key="min"]').isVisible());
  assert.ok(await page.locator('#inspector input[data-key="max"]').isVisible());
  assert.equal(await page.locator('#inspector input[data-key="offset"]').count(), 0);
  const f = page.locator('#inspector input[data-key="max"]');
  await f.fill("12"); await f.press("Enter"); await quiet();
  assert.equal(await st("a.asm.mates[1].max"), 12);
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === "Pin:1").id); }); await settle(200);
  await setPos(2, 9); await quiet();
  near((await ev("inst('Pin:1').pos"))[2], 9);
  await setPos(2, 40); await quiet();
  near((await ev("inst('Pin:1').pos"))[2], 18);
  assert.deepEqual(await st("a.mateErrors"), {});
  await page.evaluate(() => window.mill.asm.selectMate(window.mill.asm.asm.mates[1].id)); await settle(300);
  await shot("matelimits-2-range");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
