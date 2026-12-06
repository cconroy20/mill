import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1240, height: 880 }, deviceScaleFactor: 1.5 });
await p.goto("file://" + new URL("./sheet.html", import.meta.url).pathname);
await p.screenshot({ path: new URL("./cubes.png", import.meta.url).pathname });
await b.close();
