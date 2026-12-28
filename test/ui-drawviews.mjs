// More kinds of views in the drawing dialog: sections added on any plane, an offset section, an auxiliary view chosen
// from the inclined faces, a break, and each moved by hand and deleted.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("drawviews-");
const XY = { kind: "base", name: "XY" };
// A bar 160 long with a sloped end face.
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [
    { type: "poly", pts: [[0, 0], [160, 0], [160, 20], [120, 50], [0, 50]] },
    { type: "circle", x: 30, y: 25, r: 6 } ] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 30, op: "add" },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 60000 }); };
const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
const handles = () => page.evaluate(() => [...document.querySelectorAll("#drawprev .handle")].map((h) => h.dataset.grp));
const dragHandle = async (grp, dx, dy) => {
  const at = await page.evaluate((grp) => {
    const el = document.querySelector(`#drawprev .handle[data-grp="${grp}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
      const x = r.left + (r.width * i) / 16;
      const y = r.top + (r.height * j) / 16;
      if (document.elementFromPoint(x, y) === el) return { x, y };
    }
    return null;
  }, grp);
  assert.ok(at, `${grp} can be grabbed`);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(at.x + dx * k, at.y + dy * k);
  await page.mouse.up();
  await waitPreview();
};

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Sloped bar", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(800);
await page.click('[data-tool="Export"]');
await page.click("#menu >> text=Drawing");
await page.waitForSelector("#drawdlg");
await waitPreview();
// The steps below use the right view, which a new drawing of the bar leaves out.
if (!(await page.isChecked("#dd-right"))) {
  await page.check("#dd-right");
  await waitPreview();
}

await step("the section of the settings can replace the top view", async () => {
  await page.check("#dd-section"); await waitPreview();
  await page.click('#dd-secaxis [data-v="z"]'); await waitPreview();
  assert.equal((await stored()).sectionAxis, "z");
  assert.ok((await svgText()).includes("SECTION A-A"));
  assert.ok(!(await svgText()).includes("TOP VIEW"));
  await page.uncheck("#dd-section"); await waitPreview();
});

await step("Add section puts a section of its own on the sheet, with its cutting line, lettered after the others", async () => {
  await page.click("#dd-sx-add"); await waitPreview();
  await page.click('#dd-sx-axis0 [data-v="y"]'); await waitPreview();
  let d = await stored();
  assert.equal(d.sections.length, 1);
  assert.equal(d.sections[0].axis, "y");
  assert.ok((await svgText()).includes("SECTION A-A"));
  assert.ok((await handles()).includes("xs:0"));
  await page.click("#dd-sx-add"); await waitPreview();
  await page.fill("#dd-sx-off1", "10"); await waitPreview();
  assert.ok((await svgText()).includes("SECTION B-B"));
  assert.equal((await stored()).sections[1].offset, 10);
  assert.match(await page.innerText("#dd-sx-note1"), /Lettered B/);
  await shot("drawviews-1-sections");
});

await step("Add step makes an offset section: the cutting line steps, the section is still drawn", async () => {
  const before = await page.evaluate(() => document.querySelectorAll('#drawprev [data-grp^="view:top"] line').length);
  await page.click("#dd-sx-step0"); await waitPreview();
  await page.fill("#dd-sx-stat0-0", "-20"); await waitPreview();
  await page.fill("#dd-sx-stoff0-0", "12"); await waitPreview();
  const d = (await stored()).sections[0];
  assert.deepEqual(d.steps, [{ at: -20, offset: 12 }]);
  assert.ok((await svgText()).includes("SECTION A-A"));
  assert.ok((await page.evaluate(() => document.querySelectorAll('#drawprev [data-grp^="view:top"] line').length)) >= before);
  await shot("drawviews-2-offset");
  await page.click("#dd-sx-unstep0"); await waitPreview();
  assert.equal((await stored()).sections[0].steps, undefined);
});

await step("a section set to replace a view takes the place of it", async () => {
  await page.check("#dd-sx-rep1"); await waitPreview();
  assert.equal((await stored()).sections[1].replaces, true);
  assert.match(await page.innerText("#dd-sx-note1"), /Replaces the right view/);
  assert.ok(!(await svgText()).includes("RIGHT VIEW"));
  await page.uncheck("#dd-sx-rep1"); await waitPreview();
});

await step("an auxiliary view is chosen from the inclined faces and stands in projection with its arrow", async () => {
  assert.equal(await page.locator("#dd-aux-add option").count(), 2, "one inclined face");
  await page.selectOption("#dd-aux-add", "0"); await waitPreview();
  const d = await stored();
  assert.equal(d.auxViews.length, 1);
  assert.ok(Math.abs(Math.hypot(...d.auxViews[0].n) - 1) < 1e-9);
  const t = await svgText();
  assert.ok(t.some((s) => /^VIEW [A-Z]$/.test(s)), t.join("|"));
  assert.ok((await handles()).includes("xa:0"));
  assert.match(await page.innerText("#dd-aux-note0"), /Lettered/);
  await shot("drawviews-3-aux");
});

await step("a break shortens the long bar, and the overall length still reads 160", async () => {
  await page.click("#dd-br-add"); await waitPreview();
  const b = (await stored()).breaks;
  assert.equal(b.length, 1);
  assert.equal(b[0].axis, "x");
  assert.ok(b[0].from > 40 && b[0].to > b[0].from && b[0].to < 120, JSON.stringify(b));
  assert.ok((await svgText()).some((t) => /^160(\.0+)?$/.test(t)), "the overall length is the true length");
  await page.fill("#dd-br-from0", "50"); await waitPreview();
  assert.equal((await stored()).breaks[0].from, 50);
  await shot("drawviews-4-break");
});

await step("Edit layout moves a section and an auxiliary view by hand; Reset layout puts them back", async () => {
  await page.click("#dd-layout");
  await dragHandle("xs:0", -6, 4);
  assert.ok((await stored()).sections[0].at, "section moved");
  await dragHandle("xa:0", 4, -3);
  assert.ok((await stored()).auxViews[0].at, "auxiliary view moved");
  await page.click("#dd-layout");
  await page.click("#dd-resetpos"); await waitPreview();
  const d = await stored();
  assert.ok(!d.sections[0].at && !d.auxViews[0].at);
});

await step("the sheet and the check take the new views; a drawing reopens with them", async () => {
  await page.click("#dd-close");
  await page.waitForSelector("#drawdlg", { state: "detached" });
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
  const d = await stored();
  assert.equal(d.sections.length, 2);
  assert.equal(d.auxViews.length, 1);
  assert.equal(d.breaks.length, 1);
  assert.ok((await svgText()).includes("SECTION B-B"));
  await page.click("#dd-check");
  await page.waitForSelector("#dd-checkres", { timeout: 60000 });
  assert.match(await page.innerText("#dd-checkres"), /not called out|Each feature is called out/);
  await page.click("#dd-checkdone");
});

await step("Delete takes each view and the break away", async () => {
  await page.click("#dd-br-del0"); await waitPreview();
  await page.click("#dd-aux-del0"); await waitPreview();
  await page.click("#dd-sx-del1"); await waitPreview();
  await page.click("#dd-sx-del0"); await waitPreview();
  const d = await stored();
  assert.deepEqual([d.sections, d.auxViews, d.breaks], [[], [], []]);
  const t = await svgText();
  assert.ok(!t.some((s) => /^SECTION/.test(s) || /^VIEW [A-Z]$/.test(s)));
});

await finish();
