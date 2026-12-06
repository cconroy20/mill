import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";
await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(600);
await shot("01-empty");
await page.evaluate(() => {
  const m = window.mill;
  m.setDocument({ format: "mill-part", version: 1, name: "Bracket", units: "mm", features: [
    { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [
      { type: "rect", x: 0, y: 0, w: 80, h: 50 }, { type: "circle", x: -22, y: 0, r: 8 }, { type: "slot", x1: 10, y1: -8, x2: 26, y2: 8, r: 5 } ] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12, op: "add" },
  ]});
});
await settle(1200);
await shot("02-plate");
console.log("errors:", errors);
console.log(await page.evaluate(() => JSON.stringify({ vol: window.mill.state.result?.volume, errs: window.mill.state.result?.errors, faces: window.mill.state.result?.faces.length })));
await browser.close(); await server.close();
