// Launches the desktop app, checks that the kernel starts, a part builds, and native save works.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
for (const want of ["New Part", "New Assembly", "Open…", "Save", "Save a Copy for Sharing…", "Export…", "Show or Hide Hardware", "Parameters", "Units", "Millimeters", "Inches", "Close Tab"]) assert.ok(fileMenu.includes(want), `menu entry ${want}`);
// What the view row and the keys do is not repeated in the menu bar, nor are the tools of developers.
for (const gone of ["STEP…", "Isometric", "Quick Render", "Next Tab", "Reload", "Toggle Developer Tools"]) assert.ok(!fileMenu.includes(gone), `no menu entry ${gone}`);
// File > Export… opens the list of exports of the window, which shows what applies to the part in view.
await app.evaluate(({ Menu }) => { const find = (items) => { for (const i of items) { if (i.label === "Export…") return i; const s = i.submenu && find(i.submenu.items); if (s) return s; } return null; }; find(Menu.getApplicationMenu().items).click(); });
await page.waitForTimeout(400);
const exports = await page.evaluate(() => ({ shown: !document.getElementById("menu").hidden, entries: [...document.querySelectorAll("#menu button span")].map((q) => q.textContent) }));
assert.ok(exports.shown && exports.entries.includes("STEP") && exports.entries.includes("Picture PNG"), `the export list: ${JSON.stringify(exports)}`);
await page.keyboard.press("Escape");
console.log("console errors:", errors.length ? errors : "none");
fs.rmSync(out); fs.rmSync(stepOut); fs.rmSync(pdfOut);
// A window with changes that are not saved asks before closing. Cancel keeps the window; Close lets the window go.
await page.evaluate(() => window.mill.setDocument({ ...window.mill.state.doc, name: "Desk test 2" }));
await page.waitForFunction(() => document.title.startsWith("Desk test 2"), null, { timeout: 10000 });
await page.waitForTimeout(300);
await app.evaluate(({ dialog, BrowserWindow }) => {
  globalThis.millAsked = [];
  dialog.showMessageBoxSync = (_win, opts) => { globalThis.millAsked.push(`${opts.message} | ${opts.detail} | ${opts.buttons.join("/")}`); return 0; };
  BrowserWindow.getAllWindows()[0].close();
});
await page.waitForTimeout(500);
const asked = await app.evaluate(({ BrowserWindow }) => ({ asked: globalThis.millAsked, windows: BrowserWindow.getAllWindows().length }));
assert.equal(asked.windows, 1, "Cancel keeps the window");
assert.deepEqual(asked.asked, ["Close Mill with unsaved changes? | Desk test 2 has changes that are not saved to a file. | Cancel/Close"]);
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await app.close();
console.log("desktop smoke test passed");
