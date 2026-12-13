// Launches the desktop app, checks that the kernel starts, a part builds, and native save works.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2]; // optional: path to a packaged executable
// A profile folder of its own: the test must not read or overwrite the part that is open in the real app.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-smoke-profile-"));
// On Linux a test machine has no permission for the sandbox of the browser engine.
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
// A test machine with no graphics hardware draws the 3D view in software (MILL_SOFT_GL=1).
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
// A slow test machine may need minutes for the first start. If the app never reports ready, say what the window knows.
try {
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });
} catch (err) {
  const seen = await page.evaluate(() => ({ mill: typeof window.mill, ready: window.mill?.state?.ready, native: window.mill?.kernel?.native, bridge: !!window.millNative, title: document.title, text: document.body?.innerText?.slice(0, 300) })).catch((e) => String(e));
  console.log("the app did not report ready:", JSON.stringify(seen), "console errors:", JSON.stringify(errors).slice(0, 1500));
  throw err;
}
assert.ok(await page.evaluate(() => !!window.millNative), "native bridge present");
// Under the tests the app stays out of sight: a transparent window that takes no clicks, and no Dock icon.
if (process.env.MILL_HIDDEN === "1") {
  const seen = await app.evaluate(({ app, BrowserWindow }) => ({ opacity: BrowserWindow.getAllWindows()[0]?.getOpacity(), dock: process.platform === "darwin" ? app.dock.isVisible() : false }));
  assert.deepEqual(seen, { opacity: 0, dock: false }, "the window of a test launch is out of sight");
}
// A test machine may have no 3D graphics: the app then runs with an empty view, and the rest of this test still holds.
console.log("3D graphics:", (await page.evaluate(() => window.mill.viewer.blind)) ? "not available on this machine (the app ran with an empty view)" : "yes");
// The desktop app runs the native geometry kernel (unless MILL_KERNEL=wasm asks for the built-in one).
const wantNative = process.env.MILL_KERNEL !== "wasm";
await page.evaluate(() => window.mill.kernel.init());
const problem = await page.evaluate(() => window.mill.kernel.nativeProblem);
if (problem) console.log("the native kernel is not in use:", problem);
assert.equal(await page.evaluate(() => window.mill.kernel.native), wantNative, `kernel in use${problem ? ` (${problem})` : ""}`);
await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Desk test", units: "mm", features: [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: 0, y: 0, r: 9 }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 15, op: "add" } ] }));
// The app starts with the default part: wait for the build of the test part, not for any solid.
await page.evaluate(() => window.mill.rebuild());
await page.waitForFunction(() => window.mill.state.doc.name === "Desk test" && window.mill.state.result?.faces.length === 7, null, { timeout: 20000 });
const vol = await page.evaluate(() => window.mill.state.result.volume);
assert.ok(Math.abs(vol - (2400 - Math.PI * 81) * 15) < 1e-6, "volume " + vol);

// Native save: bypass the dialog by stubbing it in the main process.
const out = path.join(os.tmpdir(), `mill-smoke-${Date.now()}.mill`);
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, out);
await page.evaluate(() => window.mill.runCommand("save"));
await page.waitForTimeout(500);
const saved = JSON.parse(fs.readFileSync(out, "utf8"));
assert.equal(saved.format, "mill-part"); assert.equal(saved.features.length, 2);
// STEP export through the same path.
const stepOut = out.replace(/\.mill$/, ".step");
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, stepOut);
await page.evaluate(() => window.mill.exportFile("step"));
await page.waitForTimeout(1500);
assert.ok(fs.readFileSync(stepOut, "utf8").startsWith("ISO-10303-21"));
// Drawing sheet as PDF through the same path.
const pdfOut = out.replace(/\.mill$/, ".pdf");
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, pdfOut);
await page.evaluate(() => window.mill.exportFile("drawing-pdf"));
await page.waitForTimeout(2500);
assert.ok(fs.readFileSync(pdfOut).subarray(0, 5).toString() === "%PDF-", "drawing PDF written");
// The isometric view is shaded: the native kernel makes the picture too.
assert.ok(fs.readFileSync(pdfOut).toString("latin1").includes("/Subtype /Image"), "drawing PDF has the shaded isometric view");
// Re-open through the menu command path.
await page.evaluate((text) => window.mill.runCommand("open-document", { path: "/tmp/x.mill", name: "x.mill", text }), fs.readFileSync(out, "utf8"));
await page.waitForTimeout(800);
assert.equal(await page.evaluate(() => window.mill.state.filePath), "/tmp/x.mill");
await page.waitForTimeout(600);
await page.screenshot({ path: "test/shots/30-desktop.png" });
const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
console.log("menus:", menu.join(", "));
// The desktop app shows no upper-right group: new, open, save, export and the units are in the menu bar.
assert.ok(await page.evaluate(() => document.getElementById("filebtns").parentElement.hidden && document.getElementById("filebtns").children.length === 0), "the upper-right group is hidden");
const fileMenu = await app.evaluate(({ Menu }) => {
  const flat = (items) => items.flatMap((i) => [i.label, ...(i.submenu ? flat(i.submenu.items) : [])]);
  return flat(Menu.getApplicationMenu().items);
});
if (process.env.MILL_SHOT) await page.screenshot({ path: process.env.MILL_SHOT });
for (const want of ["New Part", "New Assembly", "Open…", "Save", "Save a Copy for Sharing…", "Show or Hide Hardware", "Parameters", "Units", "Millimeters", "Inches", "Close Tab", "Help", "Quick Tutorial"]) assert.ok(fileMenu.includes(want), `menu entry ${want}`);
// What the view row and the keys do is not repeated in the menu bar, nor are the tools of developers.
for (const gone of ["Export…", "Isometric", "Quick Render", "Next Tab", "Reload", "Toggle Developer Tools"]) assert.ok(!fileMenu.includes(gone), `no menu entry ${gone}`);
// The Export menu of the menu bar lists the exports of the part, between View and Window. An export that needs a
// selection is off until the selection is made.
const exportMenu = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === "Export")?.submenu.items.filter((i) => i.type !== "separator").map((i) => ({ label: i.label, enabled: i.enabled })));
assert.deepEqual(menu.slice(-4), ["View", "Tools", "Export", "Window"], `the menus: ${menu.join(", ")}`);
// The Tools menu: the tools of a part (Draft, Move/Copy, Combine, Delete Bodies, Split Body, Identify Holes), then the checks of an
// assembly, which are off in a part.
const toolsMenu = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === "Tools")?.submenu.items.filter((i) => i.type !== "separator").map((i) => ({ label: i.label, enabled: i.enabled })));
const toolsList = await toolsMenu();
assert.deepEqual(toolsList.slice(0, 6).map((e) => e.label), ["Draft", "Move/Copy", "Combine", "Delete Bodies", "Split Body", "Identify Holes"], `the Tools menu: ${JSON.stringify(toolsList)}`);
// Make Part… (of a 2D Design) follows, off in a part.
assert.deepEqual(toolsList[6], { label: "Make Part…", enabled: false }, `the Tools menu: ${JSON.stringify(toolsList)}`);
const checkEntry = toolsList.slice(toolsList.findIndex((e) => e.label === "Check Overlaps"));
// File > Identify Holes on Import is checked until turned off.
assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("identify-holes-import")?.checked), true, "Identify Holes on Import is checked");
// View > Material List narrows the material menu of the panel; the panel then says so. All Materials lists the library again.
const materialsListed = () => page.evaluate(() => document.querySelectorAll("#partinfo select.matsel optgroup option").length);
const pick = (id) => app.evaluate(({ Menu }, id) => Menu.getApplicationMenu().getMenuItemById(id).click(), id);
assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById("magnet-all")?.checked), true, "View > Material List starts with all materials");
const allListed = await materialsListed();
await pick("magnet-nonmagnetic");
await page.waitForFunction(() => /Nonmagnetic materials only/.test(document.body.textContent), null, { timeout: 5000 });
assert.ok((await materialsListed()) < allListed, "fewer materials are listed");
await pick("magnet-all");
await page.waitForFunction(() => !/materials only/.test(document.body.textContent), null, { timeout: 5000 });
assert.equal(await materialsListed(), allListed);
console.log("View > Material List narrows the material menu");
assert.deepEqual(checkEntry, ["Check Overlaps", "Check Clearance", "Check Hole Alignment", "Match Holes", "Show Center of Mass"].map((label) => ({ label, enabled: false })), `the Tools menu: ${JSON.stringify(checkEntry)}`);
let exportList = [];
for (let k = 0; k < 40; k++) {
  exportList = await exportMenu();
  if (exportList.some((e) => e.label === "STEP…" && e.enabled)) break;
  await page.waitForTimeout(100);
}
// With the part built, Draft and Move/Copy are on.
let draftOn = false;
for (let k = 0; k < 40 && !draftOn; k++) {
  const t = await toolsMenu();
  draftOn = !!(t[0]?.enabled && t[1]?.enabled);
  if (!draftOn) await page.waitForTimeout(100);
}
assert.ok(draftOn, "Draft and Move/Copy are on in a part with a solid");
const exportLabels = exportList.map((e) => e.label);
for (const want of ["For 3D Printing…", "Picture PNG…", "Movie…", "STEP…", "STL…", "3MF…", "GLB…", "DXF Top View…", "Drawing…"]) assert.ok(exportLabels.includes(want), `Export menu entry ${want}: ${exportLabels}`);
assert.ok(!exportLabels.includes("Parts List CSV…"), "a part has no parts list");
assert.ok(exportList.find((e) => e.label === "STEP…").enabled && !exportList.find((e) => e.label === "DXF of Selected Face…").enabled, `entries on and off: ${JSON.stringify(exportList)}`);
// The flat pattern needs a sheet metal feature, which the sample part has not.
assert.equal(exportList.find((e) => e.label === "Flat Pattern…")?.enabled, false, `Flat Pattern: ${JSON.stringify(exportList)}`);
// An entry goes straight to the export: Picture PNG… opens the panel of the picture, with no list of exports first.
await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === "Export").submenu.items.find((i) => i.label === "Picture PNG…").click());
await page.waitForTimeout(400);
const picturePanel = await page.evaluate(() => ({ shown: !document.getElementById("menu").hidden, title: document.querySelector("#menu .picture-title")?.textContent }));
assert.deepEqual(picturePanel, { shown: true, title: "Picture PNG" }, "Export > Picture PNG… opens the picture panel");
await page.keyboard.press("Escape");
await page.evaluate(() => { document.getElementById("menu").hidden = true; });
// A SolidWorks part is read as features on a kernel process of its own, which ends with the job.
const utilities = () => app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === "Utility").length);
const before = await utilities();
const sw = [...fs.readFileSync(new URL("./fixtures/sldprt/nist_ctc_01_asme1_rd_sw1802.SLDPRT", import.meta.url))];
const reading = page.evaluate(async (b) => { const f = await window.mill.kernel.sldprtFeatures(new Uint8Array(b)); return { ok: f.ok, n: f.features.length }; }, sw);
let during = before;
let done = false;
void reading.finally(() => (done = true));
while (!done) { during = Math.max(during, await utilities()); await page.waitForTimeout(50); }
assert.deepEqual(await reading, { ok: true, n: 14 }, "ctc_01 reads as 14 features");
let after = await utilities();
for (let i = 0; i < 50 && after > before; i++) { await page.waitForTimeout(100); after = await utilities(); }
console.log(`SolidWorks features read; kernel processes before ${before}, during ${during}, after ${after}`);
if (wantNative) assert.equal(during, before + 1, "the SolidWorks read runs on a kernel process of its own");
assert.ok(after <= before, "the kernel process of the SolidWorks read has ended");
// A read past its time limit is stopped, and its process ends.
const late = await page.evaluate(async (b) => { window.mill.kernel.onceLimit = 300; try { await window.mill.kernel.sldprtFeatures(new Uint8Array(b)); return "answered"; } catch (e) { return String(e.message); } finally { window.mill.kernel.onceLimit = undefined; } }, sw);
assert.match(late, /longer than 1 minute and was stopped/);
let left = await utilities();
for (let i = 0; i < 50 && left > before; i++) { await page.waitForTimeout(100); left = await utilities(); }
assert.ok(left <= before, `the kernel process of the stopped read has ended (${left} vs ${before})`);
console.log("a read past its time limit is stopped");
// A read past its memory limit is stopped too (the limit set very low here, so that any read passes it).
const heavy = await page.evaluate(async (b) => { window.mill.kernel.onceMemory = 0.05; try { await window.mill.kernel.sldprtFeatures(new Uint8Array(b)); return "answered"; } catch (e) { return String(e.message); } finally { window.mill.kernel.onceMemory = undefined; } }, sw);
assert.match(heavy, /more than 0\.05 GB of memory and was stopped/);
left = await utilities();
for (let i = 0; i < 50 && left > before; i++) { await page.waitForTimeout(100); left = await utilities(); }
assert.ok(left <= before, `the kernel process of the read past its memory limit has ended (${left} vs ${before})`);
console.log("a read past its memory limit is stopped");
// A kernel process that stops is reported, and the window asks for a new one: the next change builds the part again.
if (wantNative) {
  const pids = await app.evaluate(({ app }) => app.getAppMetrics().filter((m) => m.type === "Utility" && /geometry kernel/i.test(m.name ?? "")).map((m) => m.pid));
  assert.ok(pids.length >= 1, "the kernel processes are found");
  for (const pid of pids) process.kill(pid, "SIGKILL");
  await page.waitForFunction(() => /geometry kernel stopped/.test(document.getElementById("toast")?.textContent ?? ""), null, { timeout: 15000 });
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Desk test 3", units: "mm", features: [
    { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 20, op: "add" } ] }));
  await page.waitForFunction(() => window.mill.state.doc.name === "Desk test 3" && Math.abs((window.mill.state.result?.volume ?? 0) - 48000) < 1e-6, null, { timeout: 60000 });
  assert.equal(await page.evaluate(() => window.mill.kernel.native), true, "the new kernel is native again");
  console.log("a kernel process that stops is reported, and a new one builds the part");
}
console.log("console errors:", errors.length ? errors : "none");
fs.rmSync(out); fs.rmSync(stepOut); fs.rmSync(pdfOut);
// The window never leaves the app. A link to the web goes to the browser; a file address is not opened at all.
await app.evaluate(({ shell }) => { globalThis.millOpened = []; shell.openExternal = async (u) => { globalThis.millOpened.push(u); }; });
const home = page.url();
await page.evaluate(() => { location.href = "https://example.com/"; });
await page.waitForTimeout(500);
assert.equal(page.url(), home, "the window stays on the app");
assert.equal(await page.evaluate(() => !!window.mill?.state.ready), true);
await page.evaluate(() => { window.open("file:///etc/hosts"); window.open("https://example.org/"); });
await page.waitForTimeout(300);
assert.deepEqual(await app.evaluate(() => globalThis.millOpened), ["https://example.com/", "https://example.org/"]);
console.log("the window stays on the app; only web links go to the browser");
// Changes that are not saved bring a question before a tab or the window closes: Save, Discard or Cancel, in a
// message box of the system. A part just opened has no changes; a switch of units is a change.
await page.evaluate(() => window.mill.setDocument({ ...window.mill.state.doc, name: "Desk test 2" }));
await page.waitForFunction(() => document.title.startsWith("Desk test 2"), null, { timeout: 10000 });
assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isDocumentEdited?.() ?? false), false, "a part just opened is not edited");
await page.evaluate(() => window.mill.runCommand("units", window.mill.state.doc.units === "in" ? "mm" : "in"));
await page.waitForTimeout(300);
const box = (opts) => `${opts.message} | ${opts.detail} | ${opts.buttons.join("/")}`;
await app.evaluate(({ dialog }) => {
  globalThis.millAsked = [];
  dialog.showMessageBox = async (_win, opts) => { globalThis.millAsked.push(`${opts.message} | ${opts.detail} | ${opts.buttons.join("/")}`); return { response: opts.cancelId }; };
});
await page.evaluate(() => window.mill.runCommand("close-tab"));
await page.evaluate(() => window.mill.tabs.settled());
assert.deepEqual(await app.evaluate(() => globalThis.millAsked), [box({ message: "There are unsaved changes.", detail: "Desk test 2 has changes that are not saved to a file.", buttons: ["Save", "Discard", "Cancel"] })]);
assert.equal(await page.evaluate(() => window.mill.state.doc.name), "Desk test 2", "Cancel keeps the tab");
assert.equal(await page.locator("#askdlg").count(), 0, "the desktop app asks in a message box of the system");
// The window: Cancel keeps the window open.
await app.evaluate(({ dialog, BrowserWindow }) => {
  globalThis.millAsked = [];
  dialog.showMessageBoxSync = (_win, opts) => { globalThis.millAsked.push(`${opts.message} | ${opts.detail} | ${opts.buttons.join("/")}`); return opts.cancelId; };
  BrowserWindow.getAllWindows()[0].close();
});
await page.waitForTimeout(500);
const asked = await app.evaluate(({ BrowserWindow }) => ({ asked: globalThis.millAsked, windows: BrowserWindow.getAllWindows().length }));
assert.equal(asked.windows, 1, "Cancel keeps the window");
assert.deepEqual(asked.asked, [box({ message: "There are unsaved changes.", detail: "Desk test 2 has changes that are not saved to a file.", buttons: ["Save", "Discard", "Cancel"] })]);
// Save writes the part to a file, then the window closes without a second question.
const saveOut = path.join(os.tmpdir(), `mill-smoke-close-${Date.now()}.mill`);
await app.evaluate(({ dialog, BrowserWindow }, out) => {
  globalThis.millAsked = [];
  dialog.showMessageBoxSync = (_win, opts) => { globalThis.millAsked.push(opts.message); return 0; };
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: out });
  BrowserWindow.getAllWindows()[0].close();
}, saveOut);
await page.waitForEvent("close", { timeout: 30000 });
assert.equal(JSON.parse(fs.readFileSync(saveOut, "utf8")).name, "Desk test 2");
fs.rmSync(saveOut, { force: true });
console.log("unsaved changes: Cancel keeps a tab and the window; Save writes the file and closes the window");
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]).catch(() => {});
console.log("desktop smoke test passed");
