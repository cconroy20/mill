// Renders icon.svg to electron/icon.png (1024 px). Then: see README for the .icns step.
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const svg = readFileSync(new URL("./icon.svg", import.meta.url), "utf8");
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1024, height: 1024 } });
await p.setContent(`<body style="margin:0;background:transparent">${svg}</body>`);
await p.screenshot({ path: new URL("../icon.png", import.meta.url).pathname, omitBackground: true });
await b.close();
