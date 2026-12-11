// Drawing upgrades in the dialog: a detail view placed by a click on a view, then sized; a fit class on a diameter;
// a thread named on a diameter callout; the detail the sheet makes of a set of narrow grooves, moved and hidden.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-drawdetail-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [
    { type: "rect", x: 40, y: 25, w: 80, h: 50 },
    ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })),
    { type: "circle", x: 40, y: 25, r: 6 } ] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12, op: "add" },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 30000 }); };
const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
// The screen point of a point (u, v) of a view of the sheet in the preview.
const viewPoint = (name, u, v) => page.evaluate(([name, u, v]) => {
  const prev = document.querySelector("#drawprev");
  const sh = prev.sheet;
  const f = sh.frames.find((q) => q.name === name);
  const x = (u - f.u0) * f.s + f.x;
  const y = sh.h - ((v - f.v0) * f.s + f.y);
  const p = new DOMPoint(x, y).matrixTransform(prev.querySelector("svg").getScreenCTM());
  return [p.x, p.y];
}, [name, u, v]);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Plate", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(800);
await page.click('[data-tool="Export"]');
await page.click("#menu >> text=Drawing");
await page.waitForSelector("#drawdlg");
await waitPreview();

await step("Add detail view, then a click on the top view at a corner hole places detail B there", async () => {
  await page.click("#dd-detadd");
  assert.match(await page.textContent("#drawstatus"), /Click a view to place detail B/);
  const p = await viewPoint("top", 10, 10);
  await page.mouse.click(p[0], p[1]);
  await waitPreview();
  const d = (await stored()).details;
  assert.equal(d.length, 1);
  assert.equal(d[0].view, "top");
  assert.ok(Math.hypot(d[0].c[0] - 10, d[0].c[1] - 10) < 1, JSON.stringify(d[0].c));
  assert.equal(d[0].k, 2);
  const t = await svgText();
  assert.ok(t.includes("DETAIL B") && t.some((s) => /^SCALE \d/.test(s)), t.join("|"));
  assert.doesNotMatch(await page.textContent("#drawstatus"), /Click a view/);
});

await step("the radius and the enlargement of the detail are set in the panel", async () => {
  await page.fill("#dd-detr0", "8"); await waitPreview();
  await page.selectOption("#dd-detk0", "3"); await waitPreview();
  const d = (await stored()).details[0];
  assert.equal(d.r, 8);
  assert.equal(d.k, 3);
  await shot("drawdetail-1-detail");
});

await step("a fit class on the middle hole: the callout gives the class and its limits", async () => {
  await page.locator(`#drawprev .dim[data-key="dia:top:12"] .fillhit`).first().click();
  await page.click('#dd-tolkind button[data-v="fit"]'); await waitPreview();
  assert.ok((await svgText()).includes("Ø12 H7 (+0.018/0)"), (await svgText()).join("|"));
  await page.selectOption("#dd-fit", "H8"); await waitPreview();
  assert.ok((await svgText()).includes("Ø12 H8 (+0.027/0)"));
});

await step("a thread named on the corner holes replaces the diameter in the callout", async () => {
  await page.locator(`#drawprev .dim[data-key="dia:top:6"] .fillhit`).first().click();
  await page.fill("#dd-thread", "M6x1"); await waitPreview();
  assert.ok((await svgText()).includes("4X M6X1"));
  assert.equal((await stored()).overrides["dia:top:6"].thread, "M6x1");
  await shot("drawdetail-2-fit-thread");
});

await step("Delete takes the detail away", async () => {
  await page.click("#dd-detdel0"); await waitPreview();
  assert.equal((await stored()).details.length, 0);
  assert.ok(!(await svgText()).some((t) => /^DETAIL B/.test(t)));
});

// Eleven narrow 45 degree grooves across the top of a bar: a detail of one groove, made by the sheet.
const dv = 0.2 / Math.tan(Math.PI / 8);
const gpts = [[0, 0], [38, 0], [38, 10]];
for (let i = 10; i >= 0; i--) gpts.push([4.2 + 3 * i, 10], [4 + 3 * i, 10 - dv], [3.8 + 3 * i, 10]);
gpts.push([0, 10]);
const grooved = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "poly", pts: gpts }] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 8, op: "add" },
];

await step("a bar with eleven narrow grooves gets a detail of one groove with its angles; Edit layout moves it, Hide takes it away", async () => {
  await page.click("#dd-close");
  await page.waitForSelector("#drawdlg", { state: "detached" });
  await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Grooved bar", units: "mm", features }); }, grooved);
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await settle(800);
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
  let t = await svgText();
  for (const s of ["DETAIL B", "11 PLACES", "45.0°", "22.5°"]) assert.ok(t.includes(s), `${s} in ${t.join("|")}`);
  await shot("drawdetail-3-grooves");
  // Moved under Edit layout, the detail keeps its new place.
  await page.click("#dd-layout");
  // A point where a press lands on the detail itself, not on a line or label above it.
  const at = await page.evaluate(() => {
    const el = document.querySelector('#drawprev .handle[data-grp="gdet:top:45"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
      const x = r.left + (r.width * i) / 16;
      const y = r.top + (r.height * j) / 16;
      if (document.elementFromPoint(x, y) === el) return { x, y };
    }
    return null;
  });
  assert.ok(at, "the detail can be grabbed");
  const { x, y } = at;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(x + 5 * k, y + 3 * k);
  await page.mouse.up();
  await waitPreview();
  assert.ok((await stored()).overrides["gdet:top:45"]?.at, JSON.stringify((await stored()).overrides));
  await page.click("#dd-layout");
  // Selected by its label, the detail can be hidden: the angles go back to the view with the count.
  await page.locator('#drawprev .dim[data-key="gdet:top:45"] .fillhit').first().click();
  await page.click("#dd-hide");
  await waitPreview();
  assert.equal((await stored()).overrides["gdet:top:45"].hidden, true);
  t = await svgText();
  assert.ok(!t.includes("DETAIL B") && t.includes("11X 45.0°") && t.includes("11X 22.5°"), t.join("|"));
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
