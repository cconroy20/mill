// A large STEP import asks which components to leave out before anything is placed. The test hands the import a
// split of a small file (two racks, each with a cable of two solids and two posts, and a base) with the size from
// which a file counts as large lowered, ticks the cable, and checks what is placed. The choice is kept for the
// next import of the same file.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-leaveout-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const box = fs.readFileSync(new URL("./fixtures/box.brep", import.meta.url), "utf8");

// Nine solids, all the same box: rack 1 (cable: 0, 1; posts: 2, 3), rack 2 (cable: 4, 5; posts: 6, 7), base: 8.
const Q = [0, 0, 0, 1];
const split = {
  parts: [box],
  format: "brep",
  faces: [6],
  places: Array.from({ length: 9 }, (_, k) => ({ part: 0, pos: [20 * k, 0, 0], quat: Q })),
  nesting: { parents: [-1, 0, 0, 1, 2], members: [[1, 2, -9], [3, -3, -4], [4, -7, -8], [-1, -2], [-5, -6]] },
};
const tree = () => {
  const leaf = (name, n) => ({ name, children: [], faces: Array(n).fill(6) });
  const cable = leaf("Cable", 2);
  const post = leaf("Post", 1);
  const rack = { name: "Rack", children: [cable, post, post], faces: [] };
  return { name: "Rig", children: [rack, rack, leaf("Base", 1)], faces: [] };
};
const importRig = () => page.evaluate(([split, tree]) => {
  window.__done = false;
  window.mill.asm.placeSplit("rig.step", split, [], tree, () => {}, undefined).then(() => (window.__done = true));
}, [split, tree()]);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => localStorage.setItem("mill-choose-from", "5"));
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active, null, { timeout: 30000 });
await page.evaluate(() => { const a = window.mill.asm; a.edit(() => { a.asm.instances = []; a.asm.parts = []; }); });
await settle(300);

await step("the panel lists the racks and the cable, with the solids in each", async () => {
  await importRig();
  await page.waitForSelector('#inspector [data-key="leave-place"]', { timeout: 30000 });
  const text = await page.textContent("#inspector");
  assert.match(text, /rig\.step places 9 solids/);
  assert.match(text, /Rack\s*8 solids, 2 copies/);
  assert.match(text, /Cable\s*4 solids, 2 copies/);
  assert.equal(await st("a.asm.instances.length"), 0, "nothing is placed while the choice is open");
  assert.equal(await page.textContent('#inspector [data-key="leave-place"]'), "Import");
  // With a list longer than the panel, the buttons stay at the bottom of the panel in view.
  const pinned = await page.evaluate(() => { const el = document.querySelector("#inspector"); el.style.maxHeight = "160px"; const b = document.querySelector('#inspector [data-key="leave-place"]').getBoundingClientRect(); const p = el.getBoundingClientRect(); return b.bottom <= p.bottom + 1 && b.top >= p.top; });
  await settle(400);
  await shot("leaveout-1b-short");
  await page.evaluate(() => (document.querySelector("#inspector").style.maxHeight = ""));
  assert.ok(pinned, "the Import button is in view at the bottom of a short panel");
  await shot("leaveout-1");
});

await step("a ticked component is left out, with the groups inside", async () => {
  await page.click('#inspector [data-key="leave-Cable"]');
  assert.match(await page.textContent('#inspector [data-key="leave-sum"]'), /Left out: 4 solids\. Placed: 5\./);
  await page.click('#inspector [data-key="leave-place"]');
  await page.waitForFunction(() => window.__done, null, { timeout: 60000 }); await settle(300);
  assert.equal(await st("a.asm.instances.length"), 5);
  assert.deepEqual(await st("a.asm.instances.map((i) => i.pos[0])"), [40, 60, 120, 140, 160]);
  assert.deepEqual(await st("(a.asm.groups ?? []).map((g) => g.name)"), ["Rack", "Rack"]);
  assert.match(await st("document.querySelector('#toast').textContent"), /Added 5 parts .*4 solids of the components you chose are left out/);
});

await step("the choice is kept for the next import of the same file, and Cancel adds nothing", async () => {
  await importRig();
  await page.waitForSelector('#inspector [data-key="leave-place"]', { timeout: 30000 });
  assert.equal(await page.isChecked('#inspector [data-key="leave-Cable"]'), true);
  await page.click('#inspector [data-key="leave-cancel"]');
  await page.waitForFunction(() => window.__done, null, { timeout: 60000 }); await settle(200);
  assert.equal(await st("a.asm.instances.length"), 5);
  assert.equal(await page.locator('#inspector [data-key="leave-place"]').count(), 0);
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
