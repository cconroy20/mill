// Drives the app in a headless browser, takes screenshots, and reports console errors.
// Usage: node test/ui.mjs  (starts its own dev server)
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({ server: { port: 5198, strictPort: false }, logLevel: "error" });
await server.listen();
const url = server.resolvedUrls.local[0] + "?empty"; // an empty start: the default part is covered by its own suite
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 880 }, deviceScaleFactor: 2 });
page.setDefaultNavigationTimeout(120000); // the first load compiles the app, which is slow on a busy machine
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
const shot = (name) => page.screenshot({ path: `test/shots/${name}.png` });
const settle = async (ms = 500) => { await page.waitForTimeout(ms); };

export { page, shot, settle, errors, browser, server, url };
