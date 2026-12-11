// The log of each launch: written in the profile's log folder for a test launch, with the start, the kernel, the ready
// mark and the quit; a launch that never got ready and one that stopped without quitting are reported by the next.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2]; // optional: path to a packaged executable
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-log-profile-"));
const logs = path.join(profile, "logs");
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const launch = () => electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
const ready = (page) => page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });
const logFiles = () => fs.readdirSync(logs).filter((f) => /^mill-.*\.log$/.test(f)).sort();
const marks = () => fs.readdirSync(logs).filter((f) => /^running-\d+\.json$/.test(f));
// The newest log, once a line matching `re` is in it (the window's lines arrive a moment after the window shows them).
async function logWith(re, timeout = 20000) {
  const until = Date.now() + timeout;
  for (;;) {
    const files = logFiles();
    const text = files.length ? fs.readFileSync(path.join(logs, files.at(-1)), "utf8") : "";
    if (re.test(text) || Date.now() > until) return text;
    await new Promise((r) => setTimeout(r, 200));
  }
}

// 1. A launch that starts and quits.
let app = await launch();
let page = await app.firstWindow();
await ready(page);
let text = await logWith(/window +ready/);
for (const want of [/main +Mill \S+ starting/, /main +.* on (arm64|x64|ia32)/, /main +Electron /, /window +page loaded/, /window +kernel: (native|WebAssembly)/, /window +ready, [\d.]+ s after the start/, /window +3D graphics: /])
  assert.match(text, want, `log line ${want}`);
const wantNative = process.env.MILL_KERNEL !== "wasm";
assert.match(text, wantNative ? /kernel: native/ : /kernel: WebAssembly/);
assert.equal(marks().length, 1, "the mark of the running launch");
assert.equal(JSON.parse(fs.readFileSync(path.join(logs, marks()[0]), "utf8")).ready, true, "the mark says ready");
// The menu leads to the folder.
const entries = await app.evaluate(({ Menu }) => {
  const flat = (items) => items.flatMap((i) => [i.label, ...(i.submenu ? flat(i.submenu.items) : [])]);
  return flat(Menu.getApplicationMenu().items);
});
assert.ok(entries.includes("Show Log Folder"), "menu entry Show Log Folder");
// Lines from the window name no files.
const secret = path.join(os.homedir(), "Desktop", "Top Secret Part 7.SLDPRT");
await page.evaluate((s) => window.millNative.log("note", `could not open ${s} today`), secret);
text = await logWith(/could not open/);
assert.match(text, /could not open <a SLDPRT file> today/);
assert.ok(!text.includes("Secret") && !text.includes(os.homedir()), "no file names and no home folder in the log");
await app.close();
text = fs.readFileSync(path.join(logs, logFiles().at(-1)), "utf8");
assert.match(text, /main +quit\n$/, "the quit line ends the log");
assert.equal(marks().length, 0, "no mark after a quit");
console.log("a launch that quits: ok");

// 2. A launch that never got ready (a mark left by a process that is gone): the next launch says so.
fs.writeFileSync(path.join(logs, "running-999999.json"), JSON.stringify({ log: "mill-20260101-000000-999999.log", started: Date.now() - 60000, ready: false }));
app = await launch();
page = await app.firstWindow();
await ready(page);
assert.equal(await app.evaluate(() => globalThis.millStartNotice), "mill-20260101-000000-999999.log", "the notice of the unfinished start");
text = await logWith(/window +ready/);
assert.match(text, /the last launch did not finish starting \(its log: mill-20260101-000000-999999\.log\)/);
assert.ok(!marks().includes("running-999999.json"), "the old mark is gone");
// 3. The same launch stops without quitting (a crash, or a forced quit): the next launch says so.
const pid = await app.evaluate(() => process.pid);
process.kill(pid, "SIGKILL");
await new Promise((r) => setTimeout(r, 1500));
app = await launch();
page = await app.firstWindow();
await ready(page);
text = await logWith(/window +ready/);
assert.match(text, /the last launch stopped without quitting, in a crash or a forced quit/);
assert.equal(await app.evaluate(() => globalThis.millStartNotice ?? null), null, "no notice for a launch that got ready");
await app.close();
assert.ok(logFiles().length <= 10, "at most 10 logs kept");
console.log("launch log test passed");
