// The Thread tool: a cosmetic thread on a round face reaches the drawing data; a modeled thread cuts a groove.
import assert from "node:assert/strict";
import { page, shot, settle, errors, makeStep, st, makeWaitBuild, boot, finish, worldPt } from "./ui.mjs";

const step = makeStep("threads-");
const waitBuild = makeWaitBuild(900);
const pickRound = () => page.evaluate(() => { const m = window.mill; const f = m.state.result.faces.find((q) => q.axis); m.state.sel = [{ kind: "face", id: f.id }]; m.viewer.setSelection(m.state.sel); });

await boot();

await step("without a round face the tool asks for one, and a flat face is refused", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "pin", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 3 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 20, op: "add" },
  ] })); await waitBuild();
  await page.evaluate(() => { window.mill.state.selFeature = null; window.mill.state.sel = []; });
  await page.click('[data-tool="Thread"]'); await settle(200);
  assert.equal(await st("s.mode.kind + ':' + s.mode.then"), "holePick:thread");
  assert.match(await page.textContent("#banner"), /Thread: click the round face/);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("s.mode.kind"), "idle");
  assert.equal(await st("s.doc.features.length"), 2);
});

let volume = 0;
await step("the tool adds a cosmetic thread of the size of the face, and the solid does not change", async () => {
  volume = await st("s.result.volume");
  await pickRound();
  await page.click('[data-tool="Thread"]'); await waitBuild();
  const f = await st("s.doc.features[2]");
  assert.equal(f.type, "thread");
  assert.equal(f.thread, "M6x1");
  assert.equal(f.face.t, "CYLINDRE");
  assert.ok(!f.modeled);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - volume) < 1e-9);
  assert.match(await page.textContent("#inspector h3"), /Thread/);
  assert.match(await page.textContent("#inspector"), /cosmetic thread leaves the solid unchanged/);
});

await step("the panel sets the designation, class and length, and the drawing data follows", async () => {
  await page.selectOption('#inspector select[data-key="thread-name"]', "M6x0.75"); await waitBuild();
  assert.equal(await st("s.doc.features[2].thread"), "M6x0.75");
  const len = page.locator('#inspector input[data-key="length"]');
  await len.fill("8"); await len.press("Enter"); await waitBuild();
  const cls = page.locator('#inspector input[data-key="thread-class"]');
  await cls.fill("6e"); await cls.press("Enter"); await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  const meta = await page.evaluate(() => window.mill.drawingMeta());
  assert.deepEqual(meta.holes.at(-1).lines, ["M6X0.75 - 6E", "LENGTH 8"]);
  assert.equal(meta.threads.length, 1);
  assert.ok(Math.abs(meta.threads[0].minor - (6 - 2 * (5 / 8) * (Math.sqrt(3) / 2) * 0.75)) < 1e-9);
  assert.deepEqual(await st("s.result.threads.th ? 1 : Object.values(s.result.threads).map((g) => [g.p0[2], g.p1[2]])"), [[20, 12]]);
  await shot("threads-1-cosmetic");
});

await step("a modeled thread says that it is slow, cuts the groove, and can be turned off", async () => {
  await page.selectOption('#inspector select[data-key="thread-name"]', "M6x1"); await waitBuild();
  const len = page.locator('#inspector input[data-key="length"]');
  await len.fill("4"); await len.press("Enter"); await waitBuild();
  await page.getByLabel("Model the thread").check();
  await page.waitForFunction(() => window.mill.state.result.volume < 560, null, { timeout: 120000 });
  await waitBuild();
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok((await st("s.result.volume")) < volume - 5, "a groove is cut");
  assert.match(await page.textContent("#inspector"), /modeled thread is slow to build/);
  await shot("threads-2-modeled");
  await page.getByLabel("Model the thread").uncheck(); await waitBuild();
  assert.ok(Math.abs((await st("s.result.volume")) - volume) < 1e-9);
});

await step("Pick Face puts the thread on another round face", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "collar", units: "mm", features: [
    { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 3 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 20, op: "add" },
    { id: "s3", type: "sketch", name: "Profile 2", plane: { kind: "base", name: "XY", offset: -4 }, profiles: [{ type: "circle", x: 0, y: 0, r: 6 }] },
    { id: "e3", type: "extrude", name: "Extrude 2", sketch: "s3", distance: 4, op: "add" },
  ] })); await waitBuild();
  await page.evaluate(() => { const m = window.mill; const f = m.state.result.faces.find((q) => q.axis && q.axis.r < 4); m.state.sel = [{ kind: "face", id: f.id }]; m.viewer.setSelection(m.state.sel); });
  await page.click('[data-tool="Thread"]'); await waitBuild();
  assert.equal(await st("s.doc.features.at(-1).thread"), "M6x1");
  await page.selectOption('#inspector select[data-key="thread-name"]', "M12x1.75"); await waitBuild();
  assert.match(await st("Object.values(s.result.errors)[0]"), /across/);
  await page.click('#inspector [data-key="thread-face"]'); await settle(300);
  assert.equal(await st("s.mode.kind"), "pickRefs");
  const [x, y] = await worldPt([4.2, -4.2, -2]);
  await page.mouse.click(x, y); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("Object.values(s.result.threads)[0].r")) - 6) < 1e-6);
});

await finish();
