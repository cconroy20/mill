// Measure in an assembly in the desktop app, where the view's meshes come from helper kernels: a face picked on the
// view is found again in the main kernel's build, whose ids differ, and two faces of two parts measure exactly.
// Usage: node test/electron-measure-asm.mjs [path to a packaged executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-measure-asm-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });

// Two blocks 20 × 20 × 10 mm with a hole; the second 50 mm along x, so its near face is 30 mm from the first's far face.
const XY = { kind: "base", name: "XY" };
const Q = [0, 0, 0, 1];
const block = (name) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }, { type: "circle", x: 0, y: 0, r: 4 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" } ] });
const model = { format: "mill-assembly", version: 1, name: "pair", units: "mm",
  parts: [{ id: "pA", name: "A", doc: block("A") }, { id: "pB", name: "B", doc: block("B") }],
  instances: [
    { id: "a", part: "pA", name: "A", pos: [0, 0, 0], quat: Q, fixed: true },
    { id: "b", part: "pB", name: "B", pos: [50, 0, 0], quat: Q },
  ] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "pair.millasm", text, path: null }), JSON.stringify(model));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.built.size === 2, null, { timeout: 60000 });

const reply = await page.evaluate(async () => {
  const A = window.mill.asm;
  const faces = (inst) => A.built.get(A.asm.instances.find((i) => i.id === inst).part).result.faces;
  const side = (inst, x) => faces(inst).find((f) => f.planar && Math.abs(f.c[0] - x) < 1e-6 && Math.abs(Math.abs(f.n[0]) - 1) < 1e-9).id;
  const hole = (inst) => faces(inst).find((f) => f.axis).id;
  const two = await A.measureSource.measure([{ kind: "face", id: side("a", 10), inst: "a" }, { kind: "face", id: side("b", -10), inst: "b" }]);
  const one = await A.measureSource.measure([{ kind: "face", id: hole("b"), inst: "b" }]);
  return { two, one };
});
assert.ok(Math.abs(reply.two.distance - 30) < 1e-6, `the two faces are 30 mm apart, measured ${reply.two.distance}`);
assert.equal(reply.one.geos[0].type, "cylinder", "the hole is a round face");
assert.ok(Math.abs(reply.one.geos[0].radius - 4) < 1e-6, "the hole's radius is 4 mm");
assert.deepEqual(errors, [], "no errors in the console");
console.log("ok: measure in an assembly on the desktop app");
await app.close();
fs.rmSync(profile, { recursive: true, force: true });
