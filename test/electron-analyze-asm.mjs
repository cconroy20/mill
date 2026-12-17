// The analysis of an assembly in the desktop app: a steel bar held at one end, a bought block on the other end (a
// rigid body), and a rubber pad under the end (a spring with nothing below it, so a joint to the ground). The parts
// take their roles by default; a load on the block's far face bends the bar, and the pad takes part of the load. The
// setup of the study is kept with the assembly.
// Usage: node test/electron-analyze-asm.mjs [path to a packaged executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const env = { ...process.env };
if (appPath) delete env.MILL_GMSH;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-analyze-asm-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra], env } : { args: [".", `--user-data-dir=${profile}`, ...extra], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });

// The bar from x = −100 to 100 (20 × 10 mm), the block from x = 100 to 120, the pad from x = 80 to 100 under the bar.
const XY = { kind: "base", name: "XY" };
const Q = [0, 0, 0, 1];
const solid = (name, w, h, d, material) => ({ format: "mill-part", version: 1, name, units: "mm", ...(material ? { material } : {}), features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add" } ] });
const model = { format: "mill-assembly", version: 1, name: "beam", units: "mm",
  parts: [
    { id: "pBar", name: "Bar", doc: solid("Bar", 200, 20, 10, { name: "Steel 1018", density: 7.87 }) },
    { id: "pBlock", name: "Block", purchased: true, doc: solid("Block", 20, 20, 10, null) },
    { id: "pPad", name: "Pad", purchased: true, doc: solid("Pad", 20, 20, 10, { name: "Natural rubber with steel inserts", density: 1.6 }) },
  ],
  instances: [
    { id: "bar", part: "pBar", name: "Bar", pos: [0, 0, 0], quat: Q, fixed: true },
    { id: "block", part: "pBlock", name: "Block", pos: [110, 0, 0], quat: Q },
    { id: "pad", part: "pPad", name: "Pad", pos: [90, 0, -10], quat: Q },
  ] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "beam.millasm", text, path: null }), JSON.stringify(model));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "beam" && window.mill.asm.built.size === 3, null, { timeout: 60000 });

await page.evaluate(() => window.mill.analyze.toggle(true));
await page.waitForSelector("#fepanel");
const roles = await page.evaluate(() => Object.fromEntries(window.mill.analyze.asm.parts().map((p) => [p.name, p.role])));
assert.deepEqual(roles, { Bar: "solid", Block: "rigid", Pad: "spring" }, "the roles the parts start with");

// Hold the bar's left end; load and probe the block's far face.
await page.evaluate(() => {
  const faces = (inst) => window.mill.asm.built.get(window.mill.asm.asm.instances.find((i) => i.id === inst).part).result.faces;
  const end = (inst, x) => faces(inst).find((f) => f.planar && Math.abs(f.c[0] - x) < 1e-6 && Math.abs(Math.abs(f.n[0]) - 1) < 1e-9).id;
  const A = window.mill.analyze.asm;
  A.face("bar", end("bar", -100), "hold");
  A.face("block", end("block", 10), "load");
  A.face("block", end("block", 10), "probe");
  A.set({ force: [0, 0, -100], size: 4, part: { id: "pPad", axial: 500, shear: 50 } });
});
assert.equal(await page.evaluate(() => window.mill.analyze.asm.state().missing), "", "the study is complete");
if (process.env.MILL_SHOT) {
  await page.evaluate(() => [...document.querySelectorAll("#fepanel .fepart")].find((b) => b.textContent.includes("Pad"))?.click());
  await page.screenshot({ path: process.env.MILL_SHOT.replace(/\.png$/, "-setup.png") });
}
const t0 = Date.now();
await page.evaluate(() => window.mill.analyze.asm.solve());
const st = await page.evaluate(() => {
  const s = window.mill.analyze.asm.state();
  const m = s.result?.mech;
  return { error: s.error, maxDisplacement: m?.maxDisplacement.value, model: s.result?.model, springs: s.result?.springs, probe: m?.probes[0] ?? null, load: m?.load, reaction: m?.reaction, elements: s.result?.elements ?? 0 };
});
assert.equal(st.error, "", `the analysis failed: ${st.error}`);
assert.deepEqual(st.model && { solids: st.model.solids, bodies: st.model.bodies, springs: st.model.springs }, { solids: 1, bodies: 1, springs: 1 }, "the bar, the block, the pad");
assert.ok(st.springs[0].ground, "the pad joins the bar to the ground");
for (let c = 0; c < 3; c++) assert.ok(Math.abs(st.reaction[c] + st.load[c]) < 1e-4, `the supports carry the load: ${st.reaction} ${st.load}`);
// The block's far face turns with the end of the bar; without the pad it would drop 1.17 mm.
const drop = -st.probe.displacement[2];
assert.ok(st.maxDisplacement >= drop - 1e-9, "the block counts for the largest displacement");
assert.ok(drop > 0.1 && drop < 1.17, `the far face drops ${drop.toFixed(4)} mm`);
console.log(`the assembly meshed in ${st.elements} elements; the block's far face drops ${drop.toFixed(4)} mm and turns ${(st.probe.rotation[1] * 206265).toFixed(1)}″, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (process.env.MILL_SHOT) await page.screenshot({ path: process.env.MILL_SHOT });

// Back to the study, then out: the assembly shows as before.
await page.evaluate(() => window.mill.analyze.toggle(false));
assert.equal(await page.$("#fepanel"), null, "the panel closes");

// The setup is kept with the assembly. Opened again from the text of the file, the study is set up as before, and
// opening the study changes nothing in the assembly.
const kept = await page.evaluate(() => window.mill.asm.asm.study);
assert.deepEqual(kept.faces.map((f) => `${f.role} ${f.inst}`), ["hold bar", "load block", "probe block"], "the faces kept");
assert.deepEqual(kept.parts, [{ part: "pPad", axial: "500", shear: "50" }], "the values of the pad kept");
assert.deepEqual([kept.size, kept.force], [4, [0, 0, -100]]);
const text = await page.evaluate(() => { window.__before = window.mill.asm.asm; return JSON.stringify(window.mill.asm.asm); });
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "beam-again.millasm", text, path: null }), text);
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm !== window.__before && window.mill.asm.built.size === 3, null, { timeout: 60000 });
await page.evaluate(() => { window.__study = window.mill.asm.asm.study; window.__dirty = window.mill.asm.dirty; window.mill.analyze.toggle(true); });
await page.waitForSelector("#fepanel");
const again = await page.evaluate(() => {
  const s = window.mill.analyze.asm.state();
  return { faces: Object.fromEntries(Object.entries(s.faces).map(([r, l]) => [r, l.length])), missing: s.missing, same: window.mill.asm.asm.study === window.__study, dirty: [window.__dirty, window.mill.asm.dirty] };
});
assert.deepEqual(again.faces, { hold: 1, load: 1, probe: 1, temp: 0, heat: 0, cool: 0 }, "the faces found again");
assert.equal(again.missing, "", "the study is complete");
assert.ok(again.same, `the setup is not written again: unsaved before and after ${again.dirty}`);
await page.evaluate(() => window.mill.analyze.toggle(false));
assert.deepEqual(errors, [], "console errors");
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
fs.rmSync(profile, { recursive: true, force: true });
console.log("desktop assembly analysis test passed");
