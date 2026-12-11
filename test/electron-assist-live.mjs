// Live check of the Claude box in the desktop app: one real request through Claude Code.
// Usage: node test/electron-assist-live.mjs [path to packaged executable]   (needs Claude Code signed in)
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const env = { ...process.env, PATH: "/usr/bin:/bin" }; // as short as the PATH of an app started from the Finder
const { mkdtempSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
const profile = mkdtempSync(join(tmpdir(), "mill-live-profile-")); // not the profile of the real app
const app = await electron.launch(appPath ? { executablePath: appPath, env, args: [`--user-data-dir=${profile}`] } : { args: [".", `--user-data-dir=${profile}`], env });
const page = await app.firstWindow();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] })); // a fresh profile starts with the default part
await page.waitForTimeout(500);
await page.click("#assistbtn");
await page.locator("#assist-input").fill("start with a 2 inch cube with chamfered edges");
await page.keyboard.press("Enter");
await page.waitForFunction(() => !document.querySelector("#assist").classList.contains("busy"), null, { timeout: 240000 });
await page.waitForTimeout(1500);
const note = await page.textContent("#assist-note");
const r = await page.evaluate(() => ({ n: window.mill.state.doc.features.map((f) => f.type), faces: window.mill.state.result?.faces.length, bbox: window.mill.state.result?.bbox, errors: window.mill.state.result?.errors }));
console.log("note:", note);
console.log(JSON.stringify(r));
await page.screenshot({ path: "test/shots/assist-live.png" });
assert.deepEqual(r.errors, {});
assert.ok(r.n.includes("chamfer"));
assert.ok(Math.abs(r.bbox.max[0] - r.bbox.min[0] - 50.8) < 1e-6);
// The window asks before closing with changes that are not saved: the test answers Close.
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await app.close();
console.log("live Claude box test passed");
