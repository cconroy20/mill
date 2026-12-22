// Desktop app: an assembly whose part is linked to a Mill part file. The part is read again when the assembly is
// opened, and a change made in the assembly is written back to the file when the assembly is saved.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
// A profile folder of its own: the test must not read or overwrite what is open in the real app.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-linked-profile-"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mill-linked-"));
const partPath = path.join(dir, "bar.mill");
const asmPath = path.join(dir, "rig.millasm");
const bar = (w, d) => ({ format: "mill-part", version: 1, name: "Bar", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: d, op: "add" },
] });
fs.writeFileSync(partPath, JSON.stringify(bar(30, 8)));

const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`] } : { args: [".", `--user-data-dir=${profile}`] });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
page.on("dialog", (d) => d.accept());
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; return ${expr}; })()`);
const settle = (ms = 600) => page.waitForTimeout(ms);

// The bridge reads part files and nothing else.
assert.equal(await page.evaluate((p) => window.millNative.read(p), partPath), fs.readFileSync(partPath, "utf8"));
assert.equal(await page.evaluate(() => window.millNative.read("/etc/hosts")), null);
assert.equal(await page.evaluate((p) => window.millNative.read(p), path.join(dir, "missing.mill")), null);

// An assembly with the bar added from its file: the part remembers the path.
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active, null, { timeout: 30000 });
await page.evaluate(([text, p]) => window.mill.asm.addFile("bar.mill", text, p), [fs.readFileSync(partPath, "utf8"), partPath]);
await page.waitForFunction(() => window.mill.asm.asm.parts.some((p) => p.name === "Bar") && window.mill.asm.built.size >= 1, null, { timeout: 30000 }); await settle();
const barPart = "a.asm.parts.find((p) => p.name === 'Bar')";
// The Export menu of the menu bar switches to the exports of an assembly.
let exportLabels = [];
for (let k = 0; k < 40 && !exportLabels.includes("Parts List CSV…"); k++) {
  await page.waitForTimeout(100);
  exportLabels = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === "Export").submenu.items.filter((i) => i.type !== "separator").map((i) => i.label));
}
// IGES comes with the native kernel (the WebAssembly build has no IGES classes).
const iges = (await page.evaluate(() => window.mill.kernel.native)) ? ["IGES…"] : [];
assert.deepEqual(exportLabels, ["For 3D Printing…", "Picture PNG…", "Movie…", "STEP…", ...iges, "STL…", "3MF…", "OBJ…", "GLB…", "Drawing…", "Parts List CSV…", "Parts List CSV by Sub-assembly…"], "the Export menu of an assembly");
assert.equal(await st(`${barPart}.path`), partPath);

// Save the assembly to a known path (no dialog), then change the part file on disk and open the assembly again.
await page.evaluate((p) => { window.mill.asm.filePath = p; }, asmPath);
await page.evaluate(() => window.mill.asm.save()); await settle();
assert.ok(fs.existsSync(asmPath), "the assembly file was written");
assert.equal(JSON.parse(fs.readFileSync(partPath, "utf8")).features[1].distance, 8, "an unchanged part file is left alone");
fs.writeFileSync(partPath, JSON.stringify(bar(50, 8)));
await page.evaluate(([text, p]) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: p }), [fs.readFileSync(asmPath, "utf8"), asmPath]);
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.parts.find((p) => p.name === "Bar")?.doc.features[0].profiles[0].w === 50, null, { timeout: 30000 });
await page.waitForFunction(() => { const a = window.mill.asm; const p = a.asm.parts.find((q) => q.name === "Bar"); const b = a.built.get(p.id)?.result.bbox; return b && Math.abs(b.max[0] - b.min[0] - 50) < 1e-6; }, null, { timeout: 30000 });

// A change to the part made inside the assembly goes back to the file when the assembly is saved.
await page.evaluate(() => { const a = window.mill.asm; a.asm.parts.find((p) => p.name === "Bar").doc.features[1].distance = 12; });
await page.evaluate(() => window.mill.asm.save()); await settle();
assert.equal(JSON.parse(fs.readFileSync(partPath, "utf8")).features[1].distance, 12, "the linked part file follows the assembly");
assert.equal(JSON.parse(fs.readFileSync(asmPath, "utf8")).parts.find((p) => p.name === "Bar").doc.features[1].distance, 12);

// A part file changed elsewhere after the assembly read the file is not written over, and the save says so.
fs.writeFileSync(partPath, JSON.stringify(bar(50, 15)));
await page.evaluate(() => { const a = window.mill.asm; a.asm.parts.find((p) => p.name === "Bar").doc.features[1].distance = 13; });
await page.evaluate(() => window.mill.asm.save()); await settle();
assert.equal(JSON.parse(fs.readFileSync(partPath, "utf8")).features[1].distance, 15, "a newer part file is left alone");
assert.match(await page.textContent("#toast"), /Not written, as the file changed on disk after the assembly read the file: bar\.mill/);

// With the link cut, the file is no longer written.
await page.evaluate(() => { const a = window.mill.asm; const p = a.asm.parts.find((q) => q.name === "Bar"); delete p.path; p.doc.features[1].distance = 20; });
await page.evaluate(() => window.mill.asm.save()); await settle();
assert.equal(JSON.parse(fs.readFileSync(partPath, "utf8")).features[1].distance, 15);

// Save Part to File writes the part and links the part to the new file (the save dialog is stubbed).
const outPath = path.join(dir, "bar copy.mill");
await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, outPath);
await page.evaluate(() => { const a = window.mill.asm; return a.savePartFile(a.asm.instances.find((i) => i.name.startsWith("Bar")).id); }); await settle();
assert.equal(JSON.parse(fs.readFileSync(outPath, "utf8")).features[1].distance, 20);
assert.equal(await st(`${barPart}.path`), outPath);

console.log(errors.length ? "console errors:\n" + errors.join("\n") : "console errors: none");
// The window asks before closing with changes that are not saved: the test answers Close.
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await app.close();
fs.rmSync(dir, { recursive: true, force: true });
if (errors.length) process.exit(1);
console.log("linked part files test passed");
