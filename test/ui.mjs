// Drives the app, takes screenshots, and reports console errors. By default the app is the desktop app (Electron, native
// kernel); MILL_UI=web drives the web version in Chromium instead. Usage: node test/ui.mjs  (starts its own dev server)
import { chromium, _electron as electron } from "playwright";
import { createServer } from "vite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// MILL_UI picks what the tests drive. The default, "desktop", is the Electron app with the native kernel, loaded from
// the dev server; MILL_APP=<executable> runs a packaged app instead. MILL_UI=web drives the web version in Chromium
// with the WebAssembly kernel.
const desktop = process.env.MILL_UI !== "web";
const packaged = desktop ? process.env.MILL_APP : undefined;
const viewport = { width: 1400, height: 880 };
const server = packaged ? { close: async () => {} } : await createServer({ server: { port: 5198, strictPort: false }, logLevel: "error" });
if (!packaged) await server.listen();
// An empty start: the default part is covered by its own suite.
const url = (packaged ? "app://mill/index.html" : server.resolvedUrls.local[0]) + "?empty";
let page, browser, app, profile;
if (!desktop) {
  // 2D canvases are drawn on the CPU. With SwiftShader, a movie frame taken from a GPU canvas reaches the video encoder
  // only when the next frame is drawn, so the encoder held the last frames and the movie never finished (ui-movie).
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-accelerated-2d-canvas"] });
  page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
} else {
  // The app always runs out of sight (a transparent window, no Dock icon) with a profile folder of its own, so a test
  // never touches the part that is open in the real app. A machine with no graphics hardware draws in software (MILL_SOFT_GL=1).
  process.env.MILL_HIDDEN = "1";
  // Without the built kernel host the dev app falls back to the WebAssembly kernel, and the tests that expect the native
  // kernel fail far from the cause.
  if (!packaged && !fs.existsSync(path.join("electron", "host", "kernel-host.cjs"))) throw new Error("The kernel host is not built: run npm run build:host first");
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-ui-profile-"));
  const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
  if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
  const env = { ...process.env, ...(packaged ? {} : { MILL_DEV_URL: server.resolvedUrls.local[0] }) };
  app = await electron.launch({ ...(packaged ? { executablePath: packaged, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] }), env });
  page = await app.firstWindow();
  // The tests click the file buttons of the page (New, Open, Save, Export, the units), which the desktop app hides for its menu bar, and answer the questions the page asks itself.
  await page.addInitScript(() => { window.millPageControls = true; });
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [viewport.width, viewport.height]);
  // The tests close the browser; here that quits the app and removes its profile.
  browser = { close: async () => { await app.close().catch(() => {}); fs.rmSync(profile, { recursive: true, force: true }); } };
  // No dialog or other window of the system may appear while a test runs. Every dialog of the main process is stubbed:
  // a message box answers with its default button, an open dialog is canceled, and a save dialog writes to a folder of
  // the test (the file counts as a download, below). What was asked is kept in globalThis.millDialogs. Opening a link
  // or a folder is recorded and not done.
  const saves = path.join(profile, "saves");
  await app.evaluate(({ dialog, shell }, saves) => {
    const fs = process.mainModule.require("node:fs"), path = process.mainModule.require("node:path");
    globalThis.millSaves = [];
    globalThis.millDialogs = [];
    const ask = (kind) => (...a) => { const opts = a.find((x) => x && typeof x === "object" && !x.isDestroyed) || {}; globalThis.millDialogs.push({ kind, opts }); return opts; };
    const save = (...a) => {
      const opts = ask("save")(...a);
      const dir = path.join(saves, String(globalThis.millSaves.length));
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, path.basename(opts.defaultPath || "file"));
      globalThis.millSaves.push(file);
      return file;
    };
    const box = (...a) => { const o = ask("message")(...a); return o.defaultId ?? 0; };
    dialog.showSaveDialog = async (...a) => ({ canceled: false, filePath: save(...a) });
    dialog.showSaveDialogSync = (...a) => save(...a);
    dialog.showMessageBox = async (...a) => ({ response: box(...a), checkboxChecked: false });
    dialog.showMessageBoxSync = (...a) => box(...a);
    dialog.showOpenDialog = async (...a) => { ask("open")(...a); return { canceled: true, filePaths: [] }; };
    dialog.showOpenDialogSync = (...a) => { ask("open")(...a); return undefined; };
    dialog.showErrorBox = (title, content) => { globalThis.millDialogs.push({ kind: "error", opts: { title, content } }); };
    for (const k of ["openExternal", "openPath"]) shell[k] = async (x) => { globalThis.millDialogs.push({ kind: k, opts: { target: x } }); return k === "openPath" ? "" : undefined; };
    shell.showItemInFolder = (x) => { globalThis.millDialogs.push({ kind: "showItemInFolder", opts: { target: x } }); };
  }, saves);
  // The tests of the web version wait for a browser download. Here the same call waits for the next file the app wrote
  // through its save dialog, and gives the same path(), suggestedFilename() and saveAs().
  let taken = 0;
  const nextSave = async (timeout = 30000) => {
    const t0 = Date.now();
    for (;;) {
      const files = await app.evaluate(() => globalThis.millSaves);
      if (files.length > taken) {
        const file = files[taken++];
        // The app writes the file right after the dialog returns; wait until it is there and has stopped growing.
        let last = -1;
        while (Date.now() - t0 < timeout) {
          const size = fs.existsSync(file) ? fs.statSync(file).size : -1;
          if (size >= 0 && size === last) break;
          last = size;
          await new Promise((r) => setTimeout(r, 150));
        }
        return { path: async () => file, suggestedFilename: () => path.basename(file), saveAs: async (to) => { fs.copyFileSync(file, to); } };
      }
      if (Date.now() - t0 > timeout) throw new Error("the app wrote no file through its save dialog");
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  // The app works out the hover in a frame after the pointer moves. A move returns after two frames, so a test that looks
  // at the hover right away finds it set, as it does in the browser.
  const move = page.mouse.move.bind(page.mouse);
  page.mouse.move = async (x, y, opts) => { await move(x, y, opts); await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); };
  const waitForEvent = page.waitForEvent.bind(page);
  page.waitForEvent = (name, opts) => (name === "download" ? nextSave(opts?.timeout) : waitForEvent(name, opts));
  // A test that expects no download listens for one and checks later; here it sees a save of the dialog.
  const once = page.once.bind(page);
  // The alert, confirm and prompt boxes of the page also go through the stubbed message box, which has answered OK
  // already: a test that accepts one gets a dialog whose accept() and dismiss() have nothing left to do.
  const on = page.on.bind(page);
  const spent = (d) => ({ message: () => d.message(), type: () => d.type(), defaultValue: () => d.defaultValue(), accept: async () => {}, dismiss: async () => {} });
  page.on = (name, fn) => (name === "dialog" ? on(name, (d) => fn(spent(d))) : on(name, fn));
  page.once = (name, fn) => {
    if (name === "dialog") return once(name, (d) => fn(spent(d)));
    if (name !== "download") return once(name, fn);
    const n = taken;
    const poll = setInterval(async () => { if ((await app.evaluate(() => globalThis.millSaves.length).catch(() => 0)) > n) { clearInterval(poll); fn(); } }, 100);
    poll.unref();
    return page;
  };
}
page.setDefaultNavigationTimeout(120000); // the first load compiles the app, which is slow on a busy machine
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
const shot = (name) => page.screenshot({ path: `test/shots/${name}.png` });
const settle = async (ms = 500) => { await page.waitForTimeout(ms); };

export { page, shot, settle, errors, browser, server, url, desktop };
// True when the app runs the native geometry kernel; the engine tests branch on it the same way.
export const nativeKernel = () => page.evaluate(() => !!window.mill.kernel.native);

// ---------- helpers shared by the ui-*.mjs tests ----------
// A file that needs a different timeout, settle time, or message length keeps the difference through the
// make* factory arguments; the plain names are the defaults most files use.
export { nearAbs, nearRel } from "./near.ts";

// Opens the app with empty local storage and waits until the model is ready.
export const boot = async () => {
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
};

// step(name, fn) runs one check and records "ok" or "FAIL" in results. prefix names the failure screenshot
// (fail-<prefix><name>); prefix = null takes no screenshot. lines is the number of message lines kept.
export const results = [];
export const makeStep = (prefix = "", lines = 6) => async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) {
    results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, lines).join(" | ")}`);
    if (prefix !== null) await shot(`fail-${prefix}${name.replace(/\W+/g, "_")}`);
  }
};
export const step = makeStep();

// st(expr) evaluates an expression in the page with m = window.mill and the named aliases:
// s = m.state, v = m.viewer, a = m.asm.
const aliases = { s: "state", v: "viewer", a: "asm" };
export const makeSt = (...vars) => (expr) =>
  page.evaluate(`(() => { const m = window.mill; ${vars.map((v) => `const ${v} = m.${aliases[v]};`).join(" ")} return ${expr}; })()`);
export const st = makeSt("s");

// Client coordinates of a point given in sketch coordinates of the active sketch.
export const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
// Client coordinates of a world point.
export const worldPt = async (w) => page.evaluate((w) => {
  const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, w);

// Moves the mouse to a client point, clicks, and waits ms.
export const makeClick = (ms = 120) => async (p, opts) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1], opts); await settle(ms); };
export const click = makeClick();
// Waits until the viewer has stopped animating, then ms more.
export const makeIdle = (ms = 120) => async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(ms); };
export const idle = makeIdle();
// Same wait as makeIdle, named for the pause after an edit that rebuilds the part.
export const makeWaitBuild = makeIdle;
// Waits for the next rebuild to finish (up to 15 s), then 150 ms.
export const waitRebuild = async () => {
  const n = await st("m.rebuildCount()");
  await page.waitForFunction((n) => window.mill.rebuildCount() > n, n, { timeout: 15000 }).catch(() => {});
  await settle(150);
};

// Prints the results and the console errors, closes the browser and the server, and exits nonzero on a failure.
// style picks the console-error format: "lines" (default), "colon", or "array". errs replaces the error list.
export const finish = async ({ style = "lines", errs = errors } = {}) => {
  console.log(results.join("\n"));
  if (style === "array") console.log("console errors:", errs.length ? errs : "none");
  else if (style === "colon") console.log(errs.length ? `console errors:\n${errs.join("\n")}` : "console errors: none");
  else console.log(errs.length ? "console errors:\n" + errs.join("\n") : "no console errors");
  await browser.close(); await server.close();
  process.exit(results.some((r) => r.startsWith("FAIL")) || errs.length ? 1 : 0);
};
