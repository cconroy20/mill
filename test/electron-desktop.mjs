// A launch as from the Windows Start menu: the packaged app started with no console and no standard handles, as
// Explorer starts it (test/no-std-launch.ps1). The window must get ready with the native kernel, and no crash report
// may appear.
// Windows only; elsewhere the test passes over. Usage: node test/electron-desktop.mjs release/win-unpacked/Mill.exe
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.log("desktop launch test: Windows only, passed over");
  process.exit(0);
}
const exe = path.resolve(process.argv[2] ?? "release/win-unpacked/Mill.exe");
assert.ok(fs.existsSync(exe), `no app at ${exe}`);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-desktop-profile-"));
const logs = path.join(profile, "logs");

// Started from a console, Electron attaches to the console of its parent and has working standard handles. Explorer has
// no console, so the app is started by CreateProcess with three null standard handles and without that attachment
// (ELECTRON_NO_ATTACH_CONSOLE).
const launcher = path.join(path.dirname(fileURLToPath(import.meta.url)), "no-std-launch.ps1");
const pid = Number(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", launcher, "-Exe", exe, "-Arguments", `--user-data-dir="${profile}"`], { encoding: "utf8", env: { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" } }).trim());
assert.ok(pid > 0, "the process id of the app");
const alive = () => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
const crashes = () => {
  const dir = path.join(logs, "crashes", "reports");
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".dmp")) : [];
};
const logText = () => {
  const files = fs.existsSync(logs) ? fs.readdirSync(logs).filter((f) => /^mill-.*\.log$/.test(f)).sort() : [];
  return files.length ? read(path.join(logs, files.at(-1))) : "";
};

const mark = path.join(logs, `running-${pid}.json`);
let ready = false;
let failure = "";
const until = Date.now() + 240000;
while (Date.now() < until) {
  if (!alive()) {
    failure = "the app stopped before the window was ready";
    break;
  }
  try {
    if (JSON.parse(read(mark) || "{}").ready) {
      ready = true;
      break;
    }
  } catch {
    // the mark is being written
  }
  await new Promise((r) => setTimeout(r, 500));
}
// The kernel and the window settle for a few seconds; the app must still be running after them.
if (ready) {
  await new Promise((r) => setTimeout(r, 5000));
  if (!alive()) failure = "the app stopped after the window was ready";
}
const text = logText();
const dumps = crashes();
try {
  if (alive()) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
} catch {
  // already gone
}
if (!ready && !failure) failure = "the window was not ready within 4 minutes";
if (failure || dumps.length) {
  console.error(`log of the launch:\n${text || "(none)"}`);
  console.error(`crash reports: ${dumps.join(", ") || "none"}`);
}
assert.equal(failure, "", failure);
assert.deepEqual(dumps, [], "no crash report");
assert.match(text, /kernel: native/, "the window uses the native kernel");
console.log("desktop launch test passed");
