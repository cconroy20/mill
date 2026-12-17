// The analysis in the packaged app, with the gmsh that comes with the app. The copy is in the resources. A steel bar
// held at one end and loaded at the other bends as beam theory gives.
// Usage: node test/electron-analyze.mjs [path to a packaged executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
assert.ok(appPath, "the path of a packaged executable");
// The resources folder: Mill.app/Contents/Resources on a Mac, resources beside the executable elsewhere.
const res = process.platform === "darwin" ? path.join(path.dirname(appPath), "..", "Resources") : path.join(path.dirname(appPath), "resources");
const own = path.join(res, "gmsh", "bin", process.platform === "win32" ? "gmsh.exe" : "gmsh");
assert.ok(fs.existsSync(own), `gmsh in the app at ${own}`);
assert.ok(fs.existsSync(path.join(res, "gmsh", "LICENSE.txt")), "the license of gmsh in the app");
if (process.platform === "win32") assert.ok(fs.readdirSync(path.dirname(own)).some((f) => /^gmsh-.*\.dll$/i.test(f)), "the gmsh library beside the program");
else fs.accessSync(own, fs.constants.X_OK);

// The copy in the app, not one named by MILL_GMSH (set for the engine tests of the build).
const env = { ...process.env };
delete env.MILL_GMSH;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-analyze-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch({ executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });

// A steel bar 200 mm long, 20 mm wide and 10 mm deep, held at one end, with 100 N down on the other.
await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Bar", units: "mm", material: { name: "Steel 1018", density: 7.87 }, features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 200, h: 20 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 10, op: "add" } ] }));
await page.evaluate(() => window.mill.rebuild());
await page.waitForFunction(() => window.mill.state.doc.name === "Bar" && window.mill.state.result?.faces.length === 6, null, { timeout: 60000 });
await page.evaluate(() => window.mill.analyze.toggle(true));
await page.waitForSelector("#fepanel");
await page.evaluate(() => {
  const faces = window.mill.state.result.faces;
  const end = (x) => faces.find((f) => Math.abs(f.c[0] - x) < 1e-6).id;
  const A = window.mill.analyze;
  A.face(end(-100), "hold");
  A.face(end(100), "load");
  A.face(end(100), "probe");
  A.set({ force: [0, 0, -100], E: 200, nu: 0.3, size: 4 });
});
assert.equal(await page.evaluate(() => window.mill.analyze.state().missing), "", "the study is complete");
const t0 = Date.now();
await page.evaluate(() => window.mill.analyze.solve());
const st = await page.evaluate(() => {
  const s = window.mill.analyze.state();
  return { error: s.error, heat: s.result?.heat ?? null, tip: s.result?.mech?.probes[0]?.displacement ?? null, elements: s.result?.elements ?? 0 };
});
assert.equal(st.error, "", `the analysis failed: ${st.error}`);
assert.equal(st.heat, null, "no heat study");
// Beam theory with shear (Timoshenko): PL³/3EI + PL/κGA = 0.80156 mm.
const tip = Math.hypot(...st.tip);
assert.ok(Math.abs(tip / 0.80156 - 1) < 0.015, `the tip moves ${tip.toFixed(4)} mm, beam theory 0.8016 mm`);
console.log(`gmsh in the app meshed the bar in ${st.elements} elements; the tip moves ${tip.toFixed(4)} mm (beam theory 0.8016 mm), ${((Date.now() - t0) / 1000).toFixed(1)} s`);

assert.deepEqual(errors, [], "console errors");
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
fs.rmSync(profile, { recursive: true, force: true });
console.log("desktop analysis test passed");
