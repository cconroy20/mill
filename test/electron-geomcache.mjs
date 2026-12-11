// Desktop app: a large STEP file is read from disk by the kernel, the geometry of the parts goes to the geometry
// cache, and the saved assembly holds references to the geometry. Opened again, the assembly is drawn from the
// builds kept in the cache. The size from which a STEP file counts as large is lowered for the test.
// Run: node test/electron-geomcache.mjs [path to the app]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const fixture = path.resolve("test/fixtures/blocks.step");
// A profile folder of its own: the test must not read or overwrite what is open in the real app. The geometry
// cache is inside the profile folder.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-profile-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-"));
const asmPath = path.join(dir, "blocks.millasm");
const cacheDir = path.join(profile, "geometry");
let failed = 0;

async function launch(profileDir = profile) {
  const args = [`--user-data-dir=${profileDir}`];
  const env = { ...process.env, MILL_LARGE_STEP_MB: "0.01" };
  const app = await electron.launch(appPath ? { executablePath: appPath, args, env } : { args: [".", ...args], env });
  const page = await app.firstWindow();
  const errors = [];
  // A build machine with no graphics card cannot always make a WebGL context for the view: not a fault of the cache.
  page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
  page.on("dialog", (d) => d.accept());
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
  await page.evaluate(() => localStorage.setItem("mill-large-step-mb", "0.01"));
  const st = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; return ${expr}; })()`);
  const close = async () => {
    await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
    await app.close();
  };
  return { app, page, st, errors, close };
}

async function step(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(err?.stack ?? err).split("\n").slice(0, 6).join("\n     ")}`);
  }
}

const run1 = await launch();
await step("a large STEP file opens from disk: the parts name geometry in the cache, with the product names", async () => {
  const { app, page, st } = run1;
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, fixture);
  await app.evaluate(({ Menu }) => {
    const find = (items) => { for (const i of items) { if (i.label === "Open…") return i; const s = i.submenu && find(i.submenu.items); if (s) return s; } return null; };
    find(Menu.getApplicationMenu().items).click();
  });
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm?.instances.length === 3 && window.mill.asm.built.size === 3, null, { timeout: 60000 });
  assert.deepEqual(await st("a.asm.parts.map((p) => p.doc.features[0].format)"), ["ref", "ref", "ref"]);
  assert.deepEqual(await st("a.asm.parts.map((p) => p.doc.features[0].source)"), [fixture, fixture, fixture]);
  assert.deepEqual((await st("a.asm.parts.map((p) => p.name)")).sort(), ["Block body 1", "Block body 2", "Pin"]);
  const volumes = await st("a.asm.parts.map((p) => Math.round(a.built.get(p.id).result.volume))");
  assert.deepEqual(volumes.sort((x, y) => x - y), [707, 6000, 6000]);
  const key = (await st("a.asm.parts[0].doc.features[0].data")).split("/")[0];
  assert.equal(fs.readdirSync(path.join(cacheDir, "parts", key)).filter((f) => f.endsWith(".bin")).length, 3);
  // The builds for display are kept too.
  assert.equal(fs.readdirSync(path.join(cacheDir, "meshes")).filter((f) => f.endsWith(".bin")).length, 3);
});

await step("the saved assembly holds references and no geometry", async () => {
  const { page } = run1;
  await page.evaluate((p) => { window.mill.asm.filePath = p; }, asmPath);
  await page.evaluate(() => window.mill.asm.save());
  await page.waitForTimeout(500);
  const text = fs.readFileSync(asmPath, "utf8");
  assert.ok(text.length < 20000, `${text.length} characters`);
  assert.doesNotMatch(text, /ISO-10303|CASCADE Topology/);
});
await run1.close();

const run2 = await launch();
await step("opened again, the assembly is drawn from the cache with no build", async () => {
  const { page, st } = run2;
  await page.evaluate(([text, p]) => window.mill.runCommand("open-document", { name: "blocks.millasm", text, path: p }), [fs.readFileSync(asmPath, "utf8"), asmPath]);
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.built.size === 3, null, { timeout: 60000 });
  assert.deepEqual(await st("[...a.built.values()].map((b) => !!b.result.cached)"), [true, true, true]);
  assert.equal(await st("m.viewer.placed.size"), 3);
});

await step("a tool that needs the solids builds them from the cached geometry", async () => {
  const { page, st } = run2;
  await page.evaluate(() => window.mill.asm.checkOverlaps());
  await page.waitForFunction(() => /overlap/i.test(document.querySelector("#toast")?.textContent ?? "") && !/Checking/.test(document.querySelector("#toast").textContent), null, { timeout: 60000 });
  assert.match(await st("document.querySelector('#toast').textContent"), /No parts overlap/);
});

const sharedPath = path.join(dir, "blocks (shared).millasm");
await step("a copy for sharing holds the assembly and the geometry of the parts", async () => {
  const { app, page, st } = run2;
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, sharedPath);
  await page.evaluate(() => window.mill.runCommand("save-shared"));
  await page.waitForFunction(() => /with the geometry of the parts inside/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 30000 });
  const head = fs.readFileSync(sharedPath).subarray(0, 14).toString("latin1");
  assert.equal(head, "MILL-SHARED 1\n");
  const key = (await st("a.asm.parts[0].doc.features[0].data")).split("/")[0];
  const solids = fs.readdirSync(path.join(cacheDir, "parts", key)).filter((f) => f.endsWith(".bin")).reduce((n, f) => n + fs.statSync(path.join(cacheDir, "parts", key, f)).size, 0);
  assert.ok(fs.statSync(sharedPath).size > solids, "the solids are inside");
  // The assembly in the tab keeps its own file.
  assert.equal(await st("a.filePath"), asmPath);
});
await run2.close();

// Another computer, or a cleared cache: an empty profile.
const other = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-other-"));
const run3 = await launch(other);
const openAsm = (run, text) => run.page.evaluate(([t, p]) => window.mill.runCommand("open-document", { name: "blocks.millasm", text: t, path: p }), [text, asmPath]);
await step("geometry missing from the cache is read again from the STEP file", async () => {
  const { page, st } = run3;
  await openAsm(run3, fs.readFileSync(asmPath, "utf8"));
  await page.waitForFunction(() => { const a = window.mill.asm; return a.active && a.built.size === 3 && [...a.built.values()].every((b) => !Object.keys(b.result.errors).length); }, null, { timeout: 60000 });
  assert.match(await st("document.querySelector('#toast').textContent"), /Read blocks\.step again for the geometry of 3 parts/);
  assert.equal(await st("m.viewer.placed.size"), 3);
});
await run3.close();
fs.rmSync(other, { recursive: true, force: true });

const moved = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-moved-"));
const run4 = await launch(moved);
await step("a STEP file that moved is found with the user, and the parts take the new place", async () => {
  const { app, page, st } = run4;
  const gone = path.join(dir, "gone", "blocks.step");
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, fixture);
  await openAsm(run4, fs.readFileSync(asmPath, "utf8").split(JSON.stringify(fixture).slice(1, -1)).join(JSON.stringify(gone).slice(1, -1)));
  await page.waitForFunction(() => { const a = window.mill.asm; return a.active && a.built.size === 3 && [...a.built.values()].every((b) => !Object.keys(b.result.errors).length); }, null, { timeout: 60000 });
  assert.deepEqual(await st("a.asm.parts.map((p) => p.doc.features[0].source)"), [fixture, fixture, fixture]);
});
await run4.close();
fs.rmSync(moved, { recursive: true, force: true });

// A computer that has neither the cache nor the STEP file: the copy for sharing is enough.
const third = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-third-"));
const run5 = await launch(third);
await step("a copy for sharing opens on another computer without the STEP file", async () => {
  const { app, page, st } = run5;
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, sharedPath);
  await app.evaluate(({ Menu }) => {
    const find = (items) => { for (const i of items) { if (i.label === "Open…") return i; const s = i.submenu && find(i.submenu.items); if (s) return s; } return null; };
    find(Menu.getApplicationMenu().items).click();
  });
  await page.waitForFunction(() => { const a = window.mill.asm; return a.active && a.built.size === 3 && [...a.built.values()].every((b) => !Object.keys(b.result.errors).length); }, null, { timeout: 60000 });
  assert.doesNotMatch(await st("document.querySelector('#toast').textContent"), /again/);
  assert.equal(await st("m.viewer.placed.size"), 3);
  // The tab has no file behind it: Save asks where, and the copy for sharing stays whole.
  assert.equal(await st("a.filePath"), null);
});
await run5.close();
fs.rmSync(third, { recursive: true, force: true });

await step("no errors in the console", async () => {
  assert.deepEqual([...run1.errors, ...run2.errors, ...run3.errors, ...run4.errors, ...run5.errors], []);
});

fs.rmSync(profile, { recursive: true, force: true });
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
