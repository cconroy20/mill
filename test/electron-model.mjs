// The scaled model of an assembly in the desktop app: the helpers of the export run as processes of their own
// (src/modelhost.ts), and the file they help make is the same as the one made without them.
// Usage: node test/electron-model.mjs [path to a packaged executable]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-model-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });

/** The model file of a 3MF package, stored or compressed by deflate. */
const model3mf = (buf) => {
  for (let o = 0; o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50; ) {
    const method = buf.readUInt16LE(o + 8), size = buf.readUInt32LE(o + 18), nameLen = buf.readUInt16LE(o + 26), extra = buf.readUInt16LE(o + 28);
    const name = buf.toString("latin1", o + 30, o + 30 + nameLen);
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size);
    if (name === "3D/3dmodel.model") return (method === 8 ? zlib.inflateRawSync(data) : data).toString("latin1");
    o += 30 + nameLen + extra + size;
  }
  throw new Error("no model in the 3MF file");
};

// A plate, two blocks and a cover held by a screw, in two sub-assemblies (the assembly of test/ui-print.mjs).
const XY = { kind: "base", name: "XY" };
const Q = [0, 0, 0, 1];
const solid = (name, profile, distance) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [profile] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance, op: "add" } ] });
const model = { format: "mill-assembly", version: 1, name: "bench", units: "mm",
  parts: [
    { id: "pP", name: "Plate", doc: solid("Plate", { type: "rect", x: 0, y: 0, w: 200, h: 100 }, 3) },
    { id: "pB", name: "Block", doc: solid("Block", { type: "rect", x: 0, y: 0, w: 100, h: 80 }, 60) },
    { id: "pS", name: "Screw", doc: solid("Screw", { type: "circle", x: 0, y: 0, r: 3 }, 20), source: "ISO 4762" },
  ],
  groups: [{ id: "g1", name: "Base" }, { id: "g2", name: "Drive" }],
  instances: [
    { id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true, group: "g1" },
    { id: "b", part: "pB", name: "Block:1", pos: [0, 0, 3], quat: Q, group: "g1" },
    { id: "c", part: "pS", name: "Screw:1", pos: [10, 10, 63], quat: Q, group: "g1" },
    { id: "e", part: "pB", name: "Block:2", pos: [300, 0, 0], quat: Q, group: "g2" },
    { id: "f", part: "pP", name: "Plate:2", pos: [0, 0, 70], quat: Q, group: "g1" },
  ] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "bench.millasm", text, path: null }), JSON.stringify(model));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "bench" && window.mill.asm.built.size === 3, null, { timeout: 60000 });
await page.evaluate(() => localStorage.setItem("mill-print-model", JSON.stringify({ mode: "model", ratio: 10, fit: false })));
await page.evaluate(() => window.mill.asm.openPrint());
await page.waitForSelector('#inspector [data-key="aprint-model"]', { timeout: 60000 });
assert.match(await page.textContent('#inspector [data-key="aprint-model"]'), /^At 1:10 the model measures /);

// The helper processes of the model, sampled as the export runs.
const helperPids = () => app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === "Utility" && m.name === "Mill model helper").map((m) => m.pid));
const out = path.join(profile, "bench-model.3mf");
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, out);
const exportModel = async () => {
  fs.rmSync(out, { force: true });
  await page.evaluate(() => { document.querySelector("#toast").textContent = ""; });
  const seen = new Set();
  await page.click('#inspector [data-key="aprint-export"]');
  for (let k = 0; k < 600 && !/^Saved /.test((await page.textContent("#toast")) ?? ""); k++) {
    for (const pid of await helperPids()) seen.add(pid);
    await page.waitForTimeout(100);
  }
  assert.match(await page.textContent("#toast"), /^Saved bench-model-1to10\.3mf/);
  return { text: model3mf(fs.readFileSync(out)), helpers: seen.size };
};
await page.evaluate(() => localStorage.setItem("mill-model-helpers", "0"));
const home = await exportModel();
assert.equal(home.helpers, 0, "no helpers when none are asked for");
// Two helpers, sharing the tests of even this small piece.
await page.evaluate(() => { localStorage.setItem("mill-model-helpers", "2"); localStorage.setItem("mill-parallel-from", "0"); });
const workers = [];
page.on("worker", (w) => workers.push(w.url()));
const shared = await exportModel();
assert.ok(shared.text === home.text, `the file with helpers differs: ${shared.text.length} and ${home.text.length} characters`);
assert.equal(shared.helpers, 2, "two helper processes");
assert.ok(!workers.some((u) => /modelhelper/.test(u)), `no helper workers in the window: ${JSON.stringify(workers)}`);
// The helpers end with the export.
let left = await helperPids();
for (let k = 0; k < 50 && left.length; k++) { await page.waitForTimeout(100); left = await helperPids(); }
assert.deepEqual(left, [], "the helper processes have ended");
console.log("the helpers of the export run as 2 processes, end with the export, and give the same file");

// A helper process that stops is reported: the work goes on without the helper, and the file is the same.
await page.evaluate(() => localStorage.setItem("mill-model-helpers", "3"));
await page.click('#inspector [data-key="aprint-export"]');
fs.rmSync(out, { force: true });
let pids = [];
for (let k = 0; k < 100 && pids.length < 3; k++) { pids = await helperPids(); await page.waitForTimeout(20); }
assert.equal(pids.length, 3, "three helper processes");
process.kill(pids[0], "SIGKILL");
await page.waitForFunction(() => /^Saved /.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 60000 });
assert.ok(model3mf(fs.readFileSync(out)) === home.text, "the file made after a helper stopped");
// The stop is in the log of the launch, with the exit code that the window was told.
const logs = path.join(profile, "logs");
const logText = fs.readdirSync(logs).filter((f) => f.endsWith(".log")).map((f) => fs.readFileSync(path.join(logs, f), "utf8")).join("");
assert.match(logText, /a helper of the model stopped, exit code [1-9]/);
console.log("a helper process that stops leaves its work to the others");

assert.deepEqual(errors, [], "console errors");
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
fs.rmSync(profile, { recursive: true, force: true });
console.log("desktop model test passed");
