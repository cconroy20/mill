// The analysis in the packaged app, with the gmsh that comes with the app. The copy is in the resources. A steel bar
// held at one end and loaded at the other bends as beam theory gives; the lowest natural frequencies of the bar are
// those of a cantilever, and the shape of the mode chosen moves on the screen. With no executable named, the test runs
// the app as built in this folder, with the gmsh that MILL_GMSH names.
// Usage: node test/electron-analyze.mjs [path to a packaged executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const env = { ...process.env };
if (appPath) {
  // The resources folder: Mill.app/Contents/Resources on a Mac, resources beside the executable elsewhere.
  const res = process.platform === "darwin" ? path.join(path.dirname(appPath), "..", "Resources") : path.join(path.dirname(appPath), "resources");
  const own = path.join(res, "gmsh", "bin", process.platform === "win32" ? "gmsh.exe" : "gmsh");
  assert.ok(fs.existsSync(own), `gmsh in the app at ${own}`);
  assert.ok(fs.existsSync(path.join(res, "gmsh", "LICENSE.txt")), "the license of gmsh in the app");
  if (process.platform === "win32") assert.ok(fs.readdirSync(path.dirname(own)).some((f) => /^gmsh-.*\.dll$/i.test(f)), "the gmsh library beside the program");
  else fs.accessSync(own, fs.constants.X_OK);
  // The copy in the app, not one named by MILL_GMSH (set for the engine tests of the build).
  delete env.MILL_GMSH;
}
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-analyze-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra], env } : { args: [".", `--user-data-dir=${profile}`, ...extra], env });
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

// The natural frequencies of the bar as held: the density is asked for, then the lowest three modes are found.
await page.evaluate(() => { window.mill.analyze.edit(); window.mill.analyze.set({ kind: "modes", modes: 3, density: "" }); });
assert.equal(await page.evaluate(() => window.mill.analyze.state().missing), "The modes need the density of the material.");
await page.evaluate(() => window.mill.analyze.set({ density: 7.87 }));
assert.equal(await page.evaluate(() => window.mill.analyze.state().missing), "", "the study of the modes is complete");
const t1 = Date.now();
await page.evaluate(() => window.mill.analyze.solve());
const md = await page.evaluate(() => {
  const s = window.mill.analyze.state();
  const m = s.result?.modes;
  return { error: s.error, mech: s.result?.mech ?? null, f: m?.modes.map((x) => x.frequency), share: m?.modes[0].share, probes: m?.modes.map((x) => x.probes.length), shapes: s.result?.surface.modes?.length, moving: s.moving, rows: document.querySelectorAll("#fepanel .femodes tr").length, stage: s.stage };
});
assert.equal(md.error, "", `the study of the modes failed: ${md.error}`);
assert.equal(md.mech, null, "no displacement under load");
assert.deepEqual([md.f.length, md.shapes, md.probes], [3, 3, [1, 1, 1]], "three modes, each with its shape and its probe");
// Euler–Bernoulli for the bar, 10 mm deep: 1.8751²/(2π) √(EI/ρAL⁴) = 203.6 Hz; across the 20 mm width, twice that.
assert.ok(Math.abs(md.f[0] / 203.6 - 1) < 0.02, `the lowest mode at ${md.f[0].toFixed(1)} Hz, beam theory 203.6 Hz`);
assert.ok(Math.abs(md.f[1] / md.f[0] / 2 - 1) < 0.03, `the second mode at ${md.f[1].toFixed(1)} Hz, twice the first`);
assert.ok(Math.abs(md.share[2] - 0.613) < 0.02 && md.share[0] < 0.01 && md.share[1] < 0.01, `the first mode moves 61% of the mass in z: ${md.share}`);
assert.equal(md.rows, 5, "the table: a head, three modes and the sum");
assert.ok(md.moving, "the shape of the mode moves");
assert.match(md.stage, /^Finding the modes/, "the Solve button named the stage of the study");
await page.evaluate(() => window.mill.analyze.set({ mode: 1, motion: "still" }));
assert.deepEqual(await page.evaluate(() => [window.mill.analyze.state().mode, window.mill.analyze.state().moving]), [1, false], "the second mode, held at its peak");
console.log(`the bar's lowest modes: ${md.f.map((x) => x.toFixed(1)).join(", ")} Hz (beam theory 203.6 and 407.2 Hz), ${((Date.now() - t1) / 1000).toFixed(1)} s`);

// A movie of the three modes, one panel each: a short, small MP4 (mill-movie-width), saved where the dialog says.
const moviePath = path.join(profile, "bar-modes.mp4");
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, moviePath);
await page.evaluate(() => localStorage.setItem("mill-movie-width", "640"));
assert.equal(await page.locator('#fepanel [data-key="fe-movie-save"]').count(), 1, "the panel offers a movie of the modes");
const saved = await page.evaluate(() => window.mill.analyze.movie({ modes: 3, seconds: 1 }));
assert.equal(saved, moviePath, "the movie was saved");
const mp4 = fs.readFileSync(moviePath);
assert.equal(mp4.subarray(4, 8).toString("latin1"), "ftyp", "an MP4 file");
assert.ok(mp4.length > 2000, `the movie has frames (${mp4.length} bytes)`);
assert.deepEqual(await page.evaluate(() => [window.mill.analyze.state().mode, window.mill.analyze.state().moving]), [1, false], "the view of the results is back as it was");
if (process.env.MILL_KEEP_MOVIE) fs.copyFileSync(moviePath, process.env.MILL_KEEP_MOVIE);
await page.evaluate(() => localStorage.removeItem("mill-movie-width"));
await page.evaluate(() => window.mill.analyze.toggle(false));

assert.deepEqual(errors, [], "console errors");
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
fs.rmSync(profile, { recursive: true, force: true });
console.log("desktop analysis test passed");
