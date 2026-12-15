// Sheet metal in the app: the Sheet tool bends a sheet along a chain of lines, the panel sets thickness, bend radius,
// width and K-factor, and the Flat Pattern dialog shows the sheet laid flat and saves the DXF file.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("sheet-");
// An L: 50 along +X, then 30 along +Y.
const L = { type: "path", pts: [{ id: 1, x: 0, y: 0 }, { id: 2, x: 50, y: 0 }, { id: 3, x: 50, y: 30 }], segs: [{ id: 10, a: 1, b: 2 }, { id: 11, a: 2, b: 3 }], next: 20 };
const doc = [{ id: "s1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [L] }];
const sheetOf = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.features.find((f) => f.type === "sheet") ?? null)));
const built = async () => {
  await settle(200);
  await page.waitForFunction(() => window.mill.state.result && !window.mill.state.building, null, { timeout: 30000 }).catch(() => {});
  await settle(400);
};
const flatReady = () => page.waitForFunction(() => document.querySelector("#flatprev svg") || document.querySelector("#flatprev .ddlg-empty:not(:empty)")?.textContent !== "Laying the sheet flat", null, { timeout: 30000 });

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Bracket", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(600);

await step("the Sheet tool bends a sheet along the chain of lines", async () => {
  await page.click('#tools [data-tool="Sheet"]');
  await page.locator("#menu button", { hasText: /^Sheet$/ }).click();
  await built();
  const f = await sheetOf();
  assert.ok(f, "a sheet feature");
  assert.equal(f.sketch, "s1");
  assert.deepEqual([f.thickness, f.radius, f.width, f.kFactor], [2, 2, 25, 0.44]);
  const res = await page.evaluate(() => ({ errors: window.mill.state.result.errors, volume: window.mill.state.result.volume }));
  assert.deepEqual(res.errors, {});
  const area = 46 * 2 + 26 * 2 + (Math.PI / 4) * (16 - 4);
  assert.ok(Math.abs(res.volume - area * 25) < 1e-3, String(res.volume));
  for (const k of ["thickness", "radius", "width", "kFactor"]) assert.ok(await page.locator(`#inspector input[data-key="${k}"]`).count(), k);
  await shot("sheet-1-bent");
});

await step("a new thickness in the panel bends the sheet again", async () => {
  await page.fill('#inspector input[data-key="thickness"]', "1.5");
  await page.press('#inspector input[data-key="thickness"]', "Enter");
  await built();
  assert.equal((await sheetOf()).thickness, 1.5);
  assert.deepEqual(await page.evaluate(() => window.mill.state.result.errors), {});
});

await step("Flat Pattern in the panel lays the sheet flat: size, bend line and note", async () => {
  await page.click('#inspector [data-key="flat-pattern"]');
  await page.waitForSelector("#flatdlg");
  await flatReady();
  // 46.5 + 26.5 of straight walls and a quarter bend of (π/2)(2 + 0.44 × 1.5).
  const length = 46.5 + 26.5 + (Math.PI / 2) * (2 + 0.44 * 1.5);
  assert.equal(await page.textContent("#flatstatus"), `${Math.round(length * 100) / 100} × 25 mm, 1 bend`);
  assert.ok(await page.locator("#flatprev svg [stroke-dasharray]").count(), "a dashed bend line");
  const notes = await page.$$eval("#flatprev svg text", (t) => t.map((x) => x.textContent));
  assert.deepEqual(notes, ["DOWN 90° R2"]);
  await shot("sheet-2-flat");
});

await step("Save DXF writes the outline and the bend line on layers of their own", async () => {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#flat-dxf")]);
  assert.equal(dl.suggestedFilename(), "Bracket-flat.dxf");
  const text = fs.readFileSync(await dl.path(), "utf8");
  assert.match(text, /\nOUTLINE\n/);
  assert.match(text, /\nBEND\n/);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#flatdlg").count(), 0);
});

await step("Export > Drawing shows the flat pattern as a view of the drawing, with its bend note; the Views group leaves it off or sets its scale", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 60000 }); };
  const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
  let t = await svgText();
  for (const want of ["FLAT PATTERN", "DOWN 90° R2.0", "THICKNESS 1.5"]) assert.ok(t.includes(want), `${want}: ${t.join("|")}`);
  assert.equal(await page.isChecked("#dd-flat"), true);
  await page.selectOption("#dd-flatscale", "0.5"); await waitPreview();
  assert.ok((await svgText()).includes("SCALE 1:2"));
  assert.deepEqual(await page.evaluate(() => window.mill.state.doc.drawing.flat), { scale: 0.5 });
  await shot("sheet-3-drawing-flat");
  await page.uncheck("#dd-flat"); await waitPreview();
  t = await svgText();
  assert.ok(!t.includes("FLAT PATTERN"), "the flat pattern left off");
  assert.equal(await page.locator("#dd-flatscale").count(), 0);
  await page.check("#dd-flat"); await waitPreview();
  await page.selectOption("#dd-flatscale", ""); await waitPreview();
  assert.equal(await page.evaluate(() => window.mill.state.doc.drawing.flat ?? null), null);
  await page.click("#dd-close");
  assert.equal(await page.locator("#drawdlg").count(), 0);
});

await step("Export > Flat pattern opens the same dialog; a plate from a closed shape has no bends", async () => {
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Flat pattern");
  await page.waitForSelector("#flatdlg");
  await flatReady();
  assert.match(await page.textContent("#flatstatus"), /× 25 mm, 1 bend$/);
  await page.click("#flat-close");
  const plate = [{ id: "s1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 40 }, { type: "circle", x: 20, y: 0, r: 4 }] },
    { id: "sm", type: "sheet", name: "Sheet 1", sketch: "s1", thickness: 3, radius: 2, width: 20, kFactor: 0.44 }];
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Plate", units: "mm", features }); }, plate);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await settle(500);
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Flat pattern");
  await flatReady();
  assert.equal(await page.textContent("#flatstatus"), "80 × 40 mm, no bends");
  assert.equal(await page.locator("#flatprev svg circle").count(), 1);
  await page.click("#flat-close");
});

await finish();
