// The examples that ship with the app (File > Open Example): each opens in a tab of its own with no file behind it, and
// a turn of the crankshaft of the engine drives the connecting rod and the piston.
import assert from "node:assert/strict";
import { page, shot, settle, boot, makeStep, makeSt, finish } from "./ui.mjs";

const step = makeStep("examples-");
const st = makeSt("s", "a");
await boot();

await step("the start card offers the examples; the bracket opens as a part with no file", async () => {
  const labels = await page.locator("#tree .startcard button").allTextContents();
  assert.ok(labels.includes("Example: Motor Bracket") && labels.includes("Example: Crank Engine"), labels.join(", "));
  await page.click('#tree [data-key="start-example-bracket.mill"]');
  await page.waitForFunction(() => window.mill.state.doc.name === "Motor Bracket" && window.mill.state.result?.volume > 0, null, { timeout: 60000 });
  await settle(1200);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.equal(await st("s.filePath"), null, "Save asks where to put the copy");
  assert.ok((await st("s.doc.params.length")) >= 5);
  await shot("examples-1-bracket");
});

await step("the engine opens as an assembly in a new tab, every mate met", async () => {
  await page.evaluate(() => window.mill.runCommand("open-example", "engine.millasm"));
  await page.waitForFunction(() => window.mill.asm.open && window.mill.asm.asm?.name === "Crank Engine" && window.mill.asm.built.size === window.mill.asm.asm.parts.length, null, { timeout: 120000 });
  await settle(2000);
  assert.equal(await st("a.asm.instances.length"), 21);
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.equal(await st("a.filePath"), null);
  assert.equal(await st("a.edited"), false, "an untouched example closes without asking");
  assert.ok((await st("m.tabs.list().length")) >= 2, "the bracket keeps its tab");
  await shot("examples-2-engine");
});

await step("a turn of the crankshaft moves the piston down the bore and back", async () => {
  const z = (name) => page.evaluate((n) => window.mill.asm.asm.instances.find((i) => i.name === n).pos[2], name);
  const top = await z("Piston:1");
  // As a drag of the turn handle does: the turn is set from where the drag began, and the mates are solved at each step.
  const turn = (deg, done) => page.evaluate(([deg, done]) => {
    const a = window.mill.asm;
    const c = a.asm.instances.find((i) => i.name === "Crankshaft:1");
    a.__start ??= [...c.quat];
    const s = a.__start; const h = (deg * Math.PI) / 360;
    const q = [0, Math.sin(h), 0, Math.cos(h)]; // about Y, the crank axis
    const quat = [q[3] * s[0] + q[0] * s[3] + q[1] * s[2] - q[2] * s[1], q[3] * s[1] - q[0] * s[2] + q[1] * s[3] + q[2] * s[0], q[3] * s[2] + q[0] * s[1] - q[1] * s[0] + q[2] * s[3], q[3] * s[3] - q[0] * s[0] - q[1] * s[1] - q[2] * s[2]];
    a.dragged(c.id, [...c.pos], quat, done);
    if (done) delete a.__start;
  }, [deg, done]);
  for (let d = 15; d <= 180; d += 15) await turn(d, d === 180);
  await settle(800);
  const bottom = await z("Piston:1");
  assert.ok(Math.abs(top - bottom - 30) < 0.5, `the stroke is twice the throw: ${top} to ${bottom}`);
  assert.deepEqual(await st("a.mateErrors"), {});
  await shot("examples-3-engine-turned");
  for (let d = 15; d <= 180; d += 15) await turn(d, d === 180);
  await settle(800);
  assert.ok(Math.abs((await z("Piston:1")) - top) < 0.5, "a whole turn brings the piston back to the top");
});

await finish();
