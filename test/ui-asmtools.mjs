// The Tools menu of an assembly: Check Clearance, Check Hole Alignment and Show Center of Mass, and Replace… in the
// menu of a part, which keeps the place and the mates of the placement.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-asmtools-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const near = (got, want, tol = 1e-3) => assert.ok(Math.abs(got - want) < tol, `${got} is not ${want}`);
// A block 40 x 20 x 10 with a hole of diameter 6 at x = 10, and a rod of diameter 5.6 and length 20. The name
// "Rod" keeps the rod out of the hardware, which the clearance check leaves out.
const block = { format: "mill-part", version: 1, name: "Block", units: "mm", material: { name: "Aluminum 6061-T6", density: 2.7 }, features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }, { type: "circle", x: 10, y: 0, r: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 10, op: "add" },
] };
const rod = (name, r, ids) => ({ format: "mill-part", version: 1, name, units: "mm", material: { name: "Steel", density: 7.9 }, features: [
  { id: ids[0], type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r }] },
  { id: ids[1], type: "extrude", name: "Extrude 1", sketch: ids[0], distance: 20, op: "add" },
] });
const place = async (name, pos) => {
  await page.evaluate((name) => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === name).id); }, name); await settle(150);
  for (let k = 0; k < 3; k++) { const f = page.locator(`#inspector input[data-key="p${k}"]`); await f.fill(String(pos[k])); await f.press("Enter"); await settle(150); }
  await page.evaluate(() => window.mill.asm.select(null)); await settle(150);
};

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), block);
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
await page.evaluate((d) => window.mill.asm.addFile("rod.mill", JSON.stringify(d)), rod("Rod", 2.8, ["s", "e"]));
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2 && document.querySelectorAll("#tree .row").length === 2, null, { timeout: 30000 }); await quiet();
await place("Rod:1", [10, 0, 0]);
await quiet();

await step("the center of mass stands in the summary, and Show Center of Mass marks the point in the view", async () => {
  // The block: 8000 mm³ less the hole (π 3² 10), its middle moved off the hole; the rod: π 2.8² 20 centered on the hole.
  const hole = Math.PI * 9 * 10;
  const vb = 8000 - hole;
  const vr = Math.PI * 2.8 ** 2 * 20;
  const mb = vb * 2.7e-3;
  const mr = vr * 7.9e-3;
  const xb = (-hole * 10) / vb;
  const want = [(mb * xb + mr * 10) / (mb + mr), 0, (mb * 5 + mr * 10) / (mb + mr)];
  const got = await st("a.com");
  for (let k = 0; k < 3; k++) near(got[k], want[k], 1e-2);
  assert.match(await page.textContent("#partinfo"), new RegExp(`Center of mass ${want[0].toFixed(2)}, 0(\\.00)?, ${want[2].toFixed(2)} mm`));
  assert.equal(await page.locator("#ov-static .com").count(), 0);
  await page.evaluate(() => window.mill.runCommand("com")); await settle(200);
  assert.equal(await page.locator("#ov-static .com").count(), 1);
  // The mark follows the view.
  const before = await page.getAttribute("#ov-static .com", "transform");
  await page.keyboard.press("1"); await quiet();
  assert.notEqual(await page.getAttribute("#ov-static .com", "transform"), before);
  await shot("asmtools-1-com");
  await page.evaluate(() => window.mill.runCommand("com")); await settle(200);
  assert.equal(await page.locator("#ov-static .com").count(), 0);
});

await step("the inertia about the center of mass of the assembly follows from the parts and the parallel-axis theorem", async () => {
  // Izz about a line along z: the block (box less the hole) and the rod about the z axis through the origin, then moved to the center of mass.
  const hole = Math.PI * 9 * 10, vr = Math.PI * 2.8 ** 2 * 20;
  const kg = (v, rho) => v * rho * 1e-6;
  const mBox = kg(8000, 2.7), mHole = kg(hole, 2.7), mRod = kg(vr, 7.9);
  const iBlock = (mBox * (1600 + 400)) / 12 - mHole * (9 / 2 + 100);
  const iRod = mRod * (2.8 ** 2 / 2 + 100);
  const mass = mBox - mHole + mRod;
  const xc = (-mHole * 10 + mRod * 10) / mass; // the box is centered on the origin; the hole and the rod are at x = 10
  const want = iBlock + iRod - mass * xc * xc;
  await page.locator("#partinfo details.massprops summary").click();
  const cells = await page.locator("#partinfo details.massprops table.inertia >> nth=0").locator("td").allTextContents();
  const got = Number(cells[8]);
  assert.ok(Math.abs(got - want) < 2e-3 * want, `Izz ${got} is not ${want}`);
  assert.match(await page.textContent("#partinfo details.massprops"), /kg·mm²/);
});

await step("Check Hole Alignment pairs the hole with the rod, and lists the pair while the rod is off", async () => {
  await page.evaluate(() => window.mill.runCommand("holes")); await settle(300);
  assert.equal(await st("a.alignFound.length"), 1);
  assert.match(await page.textContent("#tree"), /Hole Alignment\s*1 of 1 line up\./);
  await place("Rod:1", [10.1, 0, 0]);
  assert.equal(await st("a.alignFound"), null, "a change clears the result");
  await page.evaluate(() => window.mill.runCommand("holes")); await settle(300);
  assert.match(await page.textContent("#tree"), /0 of 1 line up\./);
  const row = page.locator("#tree .row.overlap");
  assert.equal(await row.count(), 1);
  assert.match(await row.textContent(), /(Rod:1 and Block:1|Block:1 and Rod:1)\s*0\.1 mm/);
  assert.match(await row.getAttribute("title"), /^Moving (Rod|Block):1 by -?0\.1, 0, 0 mm lines up the two$/);
});

await step("Check Clearance lists the parts closer than the limit, and the limit can be changed in the list", async () => {
  // Off by 0.1, the rod (radius 2.8) comes within 0.1 of the wall of the hole (radius 3).
  await page.evaluate(() => window.mill.runCommand("clearance"));
  await page.waitForFunction(() => window.mill.asm.clearanceFound !== null, null, { timeout: 60000 }); await settle(300);
  assert.equal(await st("a.clearanceFound.pairs.length"), 1);
  near(await st("a.clearanceFound.pairs[0].gap"), 0.1);
  assert.equal(await page.inputValue("#tree .checkline input"), "1");
  assert.match(await page.textContent("#tree .row.overlap"), /0\.1 mm/);
  await shot("asmtools-2-clearance");
  await page.fill("#tree .checkline input", "0.05"); await page.press("#tree .checkline input", "Enter");
  await page.waitForFunction(() => window.mill.asm.clearanceFound?.limit === 0.05, null, { timeout: 60000 }); await settle(300);
  assert.equal(await st("a.clearanceFound.pairs.length"), 0);
  assert.match(await page.textContent("#tree"), /Clearance\s*Closer than\s*mm\s*None\./);
  // The limit is kept for the next check.
  await page.evaluate(() => window.mill.runCommand("clearance"));
  await page.waitForFunction(() => window.mill.asm.clearanceFound !== null, null, { timeout: 60000 }); await settle(300);
  assert.equal(await st("a.clearanceFound.limit"), 0.05);
});

await step("Replace puts a new part in the place of the rod, and the mate of the rod holds on the new part", async () => {
  // A mate puts the rod on the center line of the hole.
  await page.evaluate(() => {
    const a = window.mill.asm;
    const blk = a.asm.instances.find((i) => i.name === "Block:1");
    const r = a.asm.instances.find((i) => i.name === "Rod:1");
    const face = (id, rad) => { const f = a.facesOf(id).find((q) => q.axis && Math.abs(q.axis.r - rad) < 1e-6); return { name: f.name, type: f.type, c: f.c, n: f.n }; };
    a.asm.mates = [{ id: "m1", name: "Rod on the hole", kind: "axis", a: { inst: r.id, face: face(r.id, 2.8) }, b: { inst: blk.id, face: face(blk.id, 3) } }];
    a.solve(false);
    a.show();
  });
  await quiet();
  near(await st("a.asm.instances.find((i) => i.name === 'Rod:1').pos[0]"), 10);
  const id = await st("a.asm.instances.find((i) => i.name === 'Rod:1').id");
  // The new rod has other feature ids, so its faces have other names: the mate finds the face by place.
  await page.evaluate(([id, d]) => window.mill.asm.replaceFile([id], "rod2.mill", JSON.stringify(d)), [id, rod("Rod2", 2.9, ["s2", "e2"])]);
  await page.waitForFunction((id) => window.mill.asm.asm.instances.find((i) => i.id === id)?.name === "Rod2:1", id, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.parts.length"), 2, "the old rod left the assembly");
  assert.deepEqual(await st("a.mateErrors"), {});
  near(await st(`a.asm.instances.find((i) => i.id === '${id}').pos[0]`), 10);
  assert.equal(await st("a.asm.mates[0].a.inst"), id);
  near(await st(`a.facesOf('${id}').find((f) => f.name === a.asm.mates[0].a.face.name).axis.r`), 2.9);
  assert.match(await page.textContent("#tree"), /Rod2:1/);
  // One undo brings the old rod back.
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st(`a.asm.instances.find((i) => i.id === '${id}').name`), "Rod:1");
});

await step("the menu of a part offers Replace…, and Replace All… for a part placed more than once", async () => {
  const menuOf = async (name) => {
    await page.locator("#tree .row", { hasText: name }).first().click({ button: "right" }); await settle(200);
    const labels = await page.locator("#menu button span").allTextContents();
    await page.keyboard.press("Escape"); await page.evaluate(() => { document.getElementById("menu").hidden = true; }); await settle(100);
    return labels;
  };
  assert.ok((await menuOf("Rod:1")).includes("Replace…"));
  assert.ok(!(await menuOf("Rod:1")).includes("Replace All…"));
  await page.evaluate(() => window.mill.asm.select(window.mill.asm.asm.instances.find((i) => i.name === "Rod:1").id));
  await page.keyboard.press("d");
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3, null, { timeout: 30000 }); await quiet();
  assert.ok((await menuOf("Rod:1")).includes("Replace All…"));
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
