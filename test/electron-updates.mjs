// Check for Updates in the desktop app: the menu item asks a local stand-in for GitHub (MILL_UPDATE_URL), then the
// message box says whether a newer release exists, and Download opens the release page. The message box and the
// browser are stand-ins too, so the test needs no network and opens no window of its own.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2]; // optional: path to a packaged executable
let reply = { status: 200, body: {} };
const server = http.createServer((req, res) => {
  res.writeHead(reply.status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(reply.body));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.MILL_UPDATE_URL = `http://127.0.0.1:${server.address().port}/latest`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-updates-profile-"));
const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
await app.firstWindow();
const version = await app.evaluate(({ app }) => app.getVersion());

// Each box is kept, answered with its first button, and each page to open is kept.
await app.evaluate(({ dialog, shell }) => {
  globalThis.boxes = [];
  globalThis.opened = [];
  dialog.showMessageBox = async (...args) => {
    globalThis.boxes.push(args.at(-1));
    return { response: 0 };
  };
  shell.openExternal = async (url) => void globalThis.opened.push(url);
});

/** Clicks Check for Updates and returns the box it shows and the pages opened. */
async function check() {
  const n = await app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu().getMenuItemById("check-updates");
    if (!item) throw new Error("no Check for Updates in the menu");
    item.click();
    return globalThis.boxes.length;
  });
  const until = Date.now() + 20000;
  for (;;) {
    const got = await app.evaluate((_, n) => (globalThis.boxes.length > n ? { box: globalThis.boxes.at(-1), opened: [...globalThis.opened] } : null), n);
    if (got) return got;
    if (Date.now() > until) throw new Error("no message box");
    await new Promise((r) => setTimeout(r, 100));
  }
}

const [maj, min] = version.split(".").map(Number);
const next = `v${maj}.${min + 1}`;
reply = { status: 200, body: { tag_name: next, published_at: "2026-12-20T18:00:00Z" } };
let { box, opened } = await check();
assert.equal(box.message, `Mill ${maj}.${min + 1} is available`);
assert.match(box.detail, /was released on December 20, 2026/);
assert.deepEqual(box.buttons, ["Download", "Later"]);
// The box is answered when the click's promise settles; give the open a moment.
await new Promise((r) => setTimeout(r, 300));
opened = await app.evaluate(() => globalThis.opened);
assert.deepEqual(opened, [`https://github.com/cconroy20/mill/releases/tag/${next}`]);
console.log("a newer release: ok");

reply = { status: 200, body: { tag_name: `v${version}`, published_at: "2026-12-12T18:00:00Z" } };
({ box } = await check());
assert.equal(box.message, "Mill is up to date");
console.log("up to date: ok");

reply = { status: 403, body: { message: "API rate limit exceeded" } };
({ box } = await check());
assert.equal(box.message, "Mill could not check for updates");
assert.match(box.detail, /HTTP 403/);
console.log("no answer: ok");

const log = fs.readdirSync(path.join(profile, "logs")).filter((f) => /^mill-.*\.log$/.test(f)).sort().at(-1);
assert.match(fs.readFileSync(path.join(profile, "logs", log), "utf8"), /update check: the latest release is/);

await app.close();
server.close();
fs.rmSync(profile, { recursive: true, force: true });
console.log("electron updates: ok");
