// Drives the app in a headless browser, takes screenshots, and reports console errors.
// Usage: node test/ui.mjs  (starts its own dev server)
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { port: 5198, strictPort: false }, logLevel: "error" });
await server.listen();
const url = server.resolvedUrls.local[0] + "?empty"; // an empty start: the default part is covered by its own suite
// 2D canvases are drawn on the CPU. With SwiftShader, a movie frame taken from a GPU canvas reaches the video encoder
// only when the next frame is drawn, so the encoder held the last frames and the movie never finished (ui-movie).
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-accelerated-2d-canvas"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 880 }, deviceScaleFactor: 2 });
page.setDefaultNavigationTimeout(120000); // the first load compiles the app, which is slow on a busy machine
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
const shot = (name) => page.screenshot({ path: `test/shots/${name}.png` });
const settle = async (ms = 500) => { await page.waitForTimeout(ms); };

export { page, shot, settle, errors, browser, server, url };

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
