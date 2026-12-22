// Drawing dialog by hand: Edit layout (move each view, all of them with Shift, snap into line, resize by a corner);
// drag dimension lines, callouts and notes; zoom and pan the preview; notes, material and quantity; Reset layout; and
// the drawing kept in the part (one undo step, the edited state, a reload).
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, makeStep, nearAbs, boot, finish } from "./ui.mjs";

fs.mkdirSync("test/shots", { recursive: true });
const step = makeStep("drawmove-", 4);
const XY = { kind: "base", name: "XY" };
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [
    { type: "rect", x: 40, y: 25, w: 80, h: 50 },
    ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })),
    { type: "circle", x: 40, y: 25, r: 6 } ] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 16, op: "add" },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 30000 }); };
const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
const openDialog = async () => {
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
};
/** Screen pixels per sheet millimeter. */
const pxPerMM = () => page.evaluate(() => document.querySelector("#drawprev svg").getScreenCTM().a);
const box = (sel) => page.locator(sel).boundingBox();
/** A point of the screen where a press lands on the element `sel` (or inside the element), not on something above. */
const pressPoint = (sel) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const r = el.getBoundingClientRect();
  for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
    const x = r.left + (r.width * i) / 16;
    const y = r.top + (r.height * j) / 16;
    const hit = document.elementFromPoint(x, y);
    if (hit && (hit === el || el.contains(hit))) return { x, y };
  }
  return null;
}, sel);
const drag = async (sel, dx, dy) => {
  const p = await pressPoint(sel);
  assert.ok(p, `a place to press on ${sel}`);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(p.x + (dx * k) / 6, p.y + (dy * k) / 6);
  await page.mouse.up();
  await waitPreview();
};
const near = nearAbs(NaN);
const viewBox = () => page.evaluate(() => document.querySelector("#drawprev svg").getAttribute("viewBox").split(" ").map(Number));

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Mounting block", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(800);
const undo0 = await page.evaluate(() => window.mill.state.undo.length);

const hb = (v) => box(`#drawprev .handle[data-grp="view:${v}"]`);
const dragShift = async (sel, dx, dy) => {
  await page.keyboard.down("Shift");
  try { await drag(sel, dx, dy); } finally { await page.keyboard.up("Shift"); }
};

await step("views stay put outside Edit layout; in it each view moves alone, snaps into line, moves with all by Shift, and resizes", async () => {
  await openDialog();
  // A new drawing of this plate draws the front and top views: the right view is turned on by hand.
  assert.equal(await page.isChecked("#dd-right"), false);
  await page.check("#dd-right"); await waitPreview();
  assert.equal(await page.locator("#dd-resetpos").isDisabled(), true);
  assert.equal(await pressPoint('#drawprev .handle[data-grp="view:top"]'), null, "no press lands on a view outside Edit layout");
  await page.click("#dd-layout");
  assert.equal(await page.getAttribute("#dd-layout", "aria-pressed"), "true");
  assert.equal(await page.locator("#drawprev .grip").count(), 16, "four grips on each of the front, top, right and isometric views");
  const k = await pxPerMM();

  const [f0, t0, r0] = [await hb("front"), await hb("top"), await hb("right")];
  await drag('#drawprev .handle[data-grp="view:top"]', 30, -40);
  const s = await stored();
  near(s.moves.top[0], 30 / k, 0.15);
  near(s.moves.top[1], 40 / k, 0.15);
  const t1 = await hb("top");
  near(t1.x - t0.x, 30, 1.5);
  near(t1.y - t0.y, -40, 1.5);
  assert.equal(await page.locator("#dd-resetpos").isDisabled(), false);

  // The front view alone: the top and right views hold their places.
  await drag('#drawprev .handle[data-grp="view:front"]', 24, 12);
  const f1 = await hb("front");
  near(f1.x - f0.x, 24, 1.5);
  near(f1.y - f0.y, 12, 1.5);
  near((await hb("top")).x, t1.x, 1, "top x after the front moves");
  near((await hb("right")).y, r0.y, 1, "right y after the front moves");

  // Dragged near the row of the front view, the right view falls into it.
  await drag('#drawprev .handle[data-grp="view:right"]', 20, 9);
  const r1 = await hb("right");
  near(r1.x - r0.x, 20, 1.5, "right dx");
  near(r1.y, f1.y, 0.6, "right snapped into the row");
  near(r1.height, f1.height, 0.6);

  // With Shift, all the projected views move; the isometric view stays.
  const i0 = await hb("iso");
  const t2 = await hb("top");
  await dragShift('#drawprev .handle[data-grp="view:right"]', -20, 10);
  near((await hb("front")).x - f1.x, -20, 1.5, "front with Shift");
  near((await hb("top")).y - t2.y, 10, 1.5, "top with Shift");
  near((await hb("right")).x - r1.x, -20, 1.5, "right with Shift");
  near((await hb("iso")).x, i0.x, 1, "iso stays");
  await shot("drawmove-1-views");

  // A corner of the top view dragged out to twice its distance from the middle: the sheet goes to a scale near twice
  // its own, and every projected view grows by that much. The isometric view keeps its size.
  const sheetScale = await page.evaluate(() => document.querySelector("#drawprev").sheet.scale);
  // Widths of the views on the paper (mm), since a larger scale can take a larger sheet.
  const fw = (n) => page.evaluate((v) => { const f = document.querySelector("#drawprev").sheet.frames.find((q) => q.name === v); return f.box.x1 - f.box.x0; }, n);
  const before = { top: await fw("top"), front: await fw("front"), right: await fw("right") };
  const tb = await hb("top");
  await drag('#drawprev .grip[data-for="view:top"][data-corner="3"]', tb.width / 2, -tb.height / 2);
  const st1 = await stored();
  const sc = st1.scale;
  assert.ok(sc > sheetScale * 1.5 && sc <= sheetScale * 2.6, `sheet scale ${sc}, was ${sheetScale}`);
  assert.equal(st1.scales.top, undefined, "no scale of its own for the top view");
  assert.equal(await page.inputValue("#dd-scale"), String(sc), "the Scale menu shows the new scale");
  assert.equal(await page.evaluate(() => document.querySelector("#drawprev").sheet.scale), sc);
  assert.ok(!(await svgText()).some((t) => t.startsWith("SCALE ") && t !== "SCALE"), "no view names a scale of its own");
  for (const n of ["top", "front", "right"]) near((await fw(n)) / before[n], sc / sheetScale, 1e-6, `${n} grows with the sheet scale`);
  await shot("drawmove-1b-resized");
  // Back to the automatic scale for the steps that follow.
  await page.selectOption("#dd-scale", "auto"); await waitPreview();
  for (const n of ["top", "front", "right"]) near(await fw(n), before[n], 1e-6, `${n} back at its size`);

  // The slider sits at the scale Auto took. Moved to 1.1 times that, between two standard scales, it grows the
  // projected views on the sheet as it moves; let go, the sheet takes the new scale, and the menu lists it.
  near(10 ** Number(await page.inputValue("#dd-scaleslider")), sheetScale, sheetScale * 0.01, "the slider shows the automatic scale");
  const target = Math.log10(sheetScale * 1.1);
  await page.$eval("#dd-scaleslider", (el, v) => { el.value = String(v); el.dispatchEvent(new Event("input", { bubbles: true })); }, target);
  const tf = await page.getAttribute('#drawprev [data-grp="view:front"]', "transform");
  const grow = Number((tf ?? "").match(/scale\(([\d.]+)\)/)?.[1]);
  near(grow, 1.1, 0.012, `the front view grows while the slider moves: ${tf}`);
  await page.$eval("#dd-scaleslider", (el) => el.dispatchEvent(new Event("change", { bubbles: true })));
  await waitPreview();
  const sc2 = (await stored()).scale;
  near(sc2 / sheetScale, 1.1, 0.012, "the sheet takes the scale of the slider");
  const label = await page.evaluate(() => document.querySelector("#drawprev").sheet.scaleLabel);
  assert.equal(await page.inputValue("#dd-scale"), String(sc2), "the Scale menu shows the slider's scale");
  assert.equal(await page.$eval("#dd-scale", (el) => el.selectedOptions[0].textContent), label, `the menu names ${label}`);
  assert.ok((await page.textContent("#drawstatus")).includes(`scale ${label}`), "the status line names the scale");
  for (const n of ["top", "front", "right"]) near((await fw(n)) / before[n], sc2 / sheetScale, 1e-6, `${n} at the slider's scale`);
  await shot("drawmove-1c-slider");
  await page.selectOption("#dd-scale", "auto"); await waitPreview();
  assert.equal(await page.$$eval("#dd-scale option", (os) => os.length), 23, "the in-between scale leaves the menu with Auto");

  await page.click("#dd-layout");
  assert.equal(await page.getAttribute("#dd-layout", "aria-pressed"), "false");
  assert.equal(await page.locator("#drawprev .grip").count(), 0);
});

await step("a dimension line drags away from its view, a callout goes where it is dropped, and a click still selects", async () => {
  const k = await pxPerMM();
  const lin = '#drawprev .dim[data-key="overall:x"]';
  assert.equal(await page.getAttribute(lin, "data-drag"), "y");
  const t0 = await box(`${lin} text`);
  await drag(lin, 0, 20);
  const o = (await stored()).overrides["overall:x"];
  near(Math.abs(o.offset), 20 / k, 0.15);
  const t1 = await box(`${lin} text`);
  near(t1.y - t0.y, 20, 1.5);
  near(t1.x, t0.x, 1);

  const call = await page.evaluate(() => document.querySelector('#drawprev .dim[data-key^="dia:top:"]').dataset.key);
  const sel = `#drawprev .dim[data-key="${call}"]`;
  assert.equal(await page.getAttribute(sel, "data-drag"), "xy");
  // The first line of the callout: a hole callout carries its position frame under it.
  const c0 = await page.locator(`${sel} text`).first().boundingBox();
  await drag(sel, 36, 28);
  assert.ok((await stored()).overrides[call].at, "the callout keeps its place");
  const c1 = await page.locator(`${sel} text`).first().boundingBox();
  near(c1.x - c0.x, 36, 3);
  near(c1.y - c0.y, 28, 3);

  const p = await pressPoint(lin);
  await page.mouse.click(p.x, p.y); await settle(150);
  assert.ok(await page.locator(`${lin}.sel`).count() === 1, "the dimension is selected");
  await shot("drawmove-2-dims");
});

await step("zoom in and out with the buttons and the wheel, pan by dragging the sheet, and Fit", async () => {
  const vb0 = await viewBox();
  await page.click("#dd-zoomin"); await settle(100);
  const vb1 = await viewBox();
  near(vb1[2], vb0[2] / 1.5, 0.01);
  const r = await box("#drawprev svg");
  await page.mouse.move(r.x + r.width * 0.3, r.y + r.height * 0.3);
  await page.mouse.wheel(0, -400); await settle(150);
  const vb2 = await viewBox();
  assert.ok(vb2[2] < vb1[2] * 0.9, `the wheel zooms in: ${vb1[2]} -> ${vb2[2]}`);
  // Panning: a press on bare sheet.
  const bare = await page.evaluate(() => {
    const svg = document.querySelector("#drawprev svg");
    const r = svg.getBoundingClientRect();
    for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
      const x = r.left + (r.width * i) / 20;
      const y = r.top + (r.height * j) / 20;
      const hit = document.elementFromPoint(x, y);
      if (hit && hit.parentElement === svg && hit.tagName === "rect") return { x, y };
    }
    return null;
  });
  assert.ok(bare, "some bare sheet in view");
  await page.mouse.move(bare.x, bare.y); await page.mouse.down();
  for (let k = 1; k <= 5; k++) await page.mouse.move(bare.x + 10 * k, bare.y + 6 * k);
  await page.mouse.up(); await settle(100);
  const vb3 = await viewBox();
  assert.ok(vb3[0] < vb2[0] && vb3[1] < vb2[1], `the sheet follows the pointer: ${vb2} -> ${vb3}`);
  near(vb3[2], vb2[2], 1e-6);
  await shot("drawmove-3-zoomed");
  await page.click("#dd-zoomout"); await settle(50);
  await page.click("#dd-zoomfit"); await settle(100);
  assert.deepEqual(await viewBox(), vb0);
});

await step("notes: add, type, drag, pick by a click, and delete", async () => {
  await page.click("#dd-zoomfit"); await settle(100);
  await page.click("#dd-noteadd");
  assert.equal(await page.evaluate(() => document.activeElement.id), "dd-note0");
  await page.fill("#dd-note0", "NOTES:\n1. BREAK SHARP EDGES\n2. ANODIZE BLACK");
  await waitPreview();
  const t = await svgText();
  assert.ok(t.includes("NOTES:") && t.includes("1. BREAK SHARP EDGES") && t.includes("2. ANODIZE BLACK"), t.join("|"));
  const n0 = await box('#drawprev .handle[data-grp="note:0"]');
  await drag('#drawprev .handle[data-grp="note:0"]', 60, -50);
  assert.ok((await stored()).notes[0].at, "the note keeps its place");
  const n1 = await box('#drawprev .handle[data-grp="note:0"]');
  near(n1.x - n0.x, 60, 2);
  near(n1.y - n0.y, -50, 2);
  await page.locator("#dd-qty").focus();
  const p = await pressPoint('#drawprev .handle[data-grp="note:0"]');
  await page.mouse.click(p.x, p.y); await settle(100);
  assert.equal(await page.evaluate(() => document.activeElement.id), "dd-note0", "a click on the note picks its text");
  await page.click("#dd-noteadd");
  await page.fill("#dd-note1", "SECOND"); await waitPreview();
  assert.ok((await svgText()).includes("SECOND"));
  await page.click("#dd-notedel1"); await waitPreview();
  assert.ok(!(await svgText()).includes("SECOND"));
  assert.equal((await stored()).notes.length, 1);
  await shot("drawmove-4-notes");
});

await step("material and quantity in the title block", async () => {
  const opts = await page.locator("#dd-material option").allTextContents();
  assert.equal(opts[0], "None", "a part with no material starts at None");
  assert.ok(opts.length > 5, opts.join("|"));
  const pick = opts[3];
  await page.selectOption("#dd-material", pick); await waitPreview();
  await page.fill("#dd-qty", "4"); await waitPreview();
  const t = await svgText();
  // The title block prints in capitals.
  assert.ok(t.includes("MATERIAL") && t.includes(pick.toUpperCase()) && t.includes("QTY") && t.includes("4"), t.join("|"));
  const s = await stored();
  assert.equal(s.material, pick);
  assert.equal(s.quantity, "4");
  await shot("drawmove-5-title");
});

await step("Reset layout puts back everything moved or resized by hand", async () => {
  await page.click("#dd-resetpos"); await waitPreview();
  const s = await stored();
  assert.deepEqual(s.moves, {});
  assert.deepEqual(s.scales, {});
  assert.equal(s.notes[0].at, undefined);
  assert.ok(Object.values(s.overrides).every((o) => o.offset === undefined && o.at === undefined), JSON.stringify(s.overrides));
  assert.equal(await page.locator("#dd-resetpos").isDisabled(), true);
  assert.equal(s.notes[0].text.split("\n").length, 3, "the note itself stays");
  await page.click("#dd-layout");
  await drag('#drawprev .handle[data-grp="view:right"]', 30, 0);
  assert.ok((await stored()).moves.right[0] > 0);
  await page.click("#dd-layout");
});

await step("the drawing is part of the part: one undo step, the edited state, and a reload", async () => {
  await page.click("#dd-close");
  const s = await page.evaluate(() => ({ undo: window.mill.state.undo.length, edited: JSON.stringify(window.mill.state.doc) !== window.mill.state.savedJson }));
  assert.equal(s.undo, undo0 + 1, "one undo step for the whole session in the dialog");
  assert.ok(s.edited, "the part counts as changed");
  await page.evaluate(() => window.mill.actions.undo()); await settle(300);
  assert.equal((await stored())?.notes?.length ?? 0, 0, "undo takes the drawing back");
  await page.evaluate(() => window.mill.actions.redo()); await settle(300);
  assert.equal((await stored()).notes.length, 1, "redo brings the drawing back");
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result, null, { timeout: 60000 });
  await settle(600);
  await openDialog();
  const t = await svgText();
  assert.ok(t.includes("1. BREAK SHARP EDGES") && t.includes("QTY"), t.join("|"));
  assert.equal(await page.inputValue("#dd-qty"), "4");
  assert.ok((await stored()).moves.right[0] > 0);
  await shot("drawmove-6-reloaded");
  await page.click("#dd-close");
});

await step("Left and Back start unchecked; checked, the two views join the row; the right view moves alone, or with the back view by Shift", async () => {
  await openDialog();
  assert.equal(await page.isChecked("#dd-left"), false);
  assert.equal(await page.isChecked("#dd-back"), false);
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:left"], #drawprev .handle[data-grp="view:back"]').count(), 0);
  await page.check("#dd-left"); await waitPreview();
  await page.check("#dd-back"); await waitPreview();
  const s = await stored();
  assert.equal(s.views.left, true);
  assert.equal(s.views.back, true);
  const L = await box('#drawprev .handle[data-grp="view:left"]');
  const F = await box('#drawprev .handle[data-grp="view:front"]');
  const R = await box('#drawprev .handle[data-grp="view:right"]');
  const B0 = await box('#drawprev .handle[data-grp="view:back"]');
  assert.ok(L.x + L.width < F.x && B0.x > R.x + R.width, "left, front, right, back from left to right");
  near(L.y, F.y, 1);
  near(B0.y, F.y, 1);
  await shot("drawmove-7-leftback");
  await page.click("#dd-layout");
  await drag('#drawprev .handle[data-grp="view:right"]', -12, 0);
  const B1 = await box('#drawprev .handle[data-grp="view:back"]');
  near(B1.x, B0.x, 1, "the back view holds its place");
  await dragShift('#drawprev .handle[data-grp="view:right"]', -12, 0);
  const B2 = await box('#drawprev .handle[data-grp="view:back"]');
  near(B2.x - B1.x, -12, 1.5, "the back view moves with the rest");
  await page.click("#dd-layout");
  await page.uncheck("#dd-left"); await waitPreview();
  await page.uncheck("#dd-back"); await waitPreview();
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:left"], #drawprev .handle[data-grp="view:back"]').count(), 0);
  await page.click("#dd-close");
});

await step("Bottom starts unchecked; checked, the bottom view stands under the front view and snaps into its column", async () => {
  await openDialog();
  assert.equal(await page.isChecked("#dd-bottom"), false);
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:bottom"]').count(), 0);
  await page.check("#dd-bottom"); await waitPreview();
  assert.equal((await stored()).views.bottom, true);
  const F = await hb("front");
  const U0 = await hb("bottom");
  assert.ok(U0.y > F.y + F.height, "under the front view");
  near(U0.x, F.x, 1);
  near(U0.width, F.width, 1);
  await shot("drawmove-8-bottom");
  await page.click("#dd-layout");
  // Dragged near the column of the front view, the bottom view falls into it.
  await drag('#drawprev .handle[data-grp="view:bottom"]', 4, 15);
  const U1 = await hb("bottom");
  near(U1.x, (await hb("front")).x, 0.6, "bottom snapped into the column");
  near(U1.y - U0.y, 15, 1.5, "bottom dy");
  await page.click("#dd-layout");
  await page.uncheck("#dd-bottom"); await waitPreview();
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:bottom"]').count(), 0);
  await page.click("#dd-close");
});

await step("Reset drawing asks first, then sets the drawing back to a new one and keeps the title block's drafter, number and revisions", async () => {
  await openDialog();
  await page.fill("#dd-by", "CC"); await waitPreview();
  await page.check("#dd-bottom"); await waitPreview();
  const before = await stored();
  assert.ok(before.notes.length > 0 && before.moves.right && before.views.bottom, JSON.stringify(before).slice(0, 300));
  // A click shows the warning in place of the button; Cancel takes it away and changes nothing.
  await page.click("#dd-resetall");
  await page.waitForSelector("#dd-resetask .ddlg-confirm-icon svg");
  assert.match(await page.textContent("#dd-resetask"), /Are you sure\?/);
  assert.equal(await page.locator("#dd-resetall").isVisible(), false);
  await shot("drawmove-9-resetask");
  await page.click("#dd-resetno");
  assert.equal(await page.locator("#dd-resetask").count(), 0);
  assert.equal(await page.locator("#dd-resetall").isVisible(), true);
  assert.deepEqual(await stored(), before);
  // Confirmed: the settings of a new drawing, with the drafter kept.
  await page.click("#dd-resetall");
  await page.click("#dd-resetyes"); await waitPreview();
  const s = await stored();
  assert.equal(s.drawnBy, "CC");
  assert.deepEqual(s.moves, {});
  assert.deepEqual(s.notes, []);
  assert.equal(s.views.bottom, false);
  assert.equal(s.autoViews, true);
  assert.equal(await page.locator("#dd-resetask").count(), 0);
  assert.equal(await page.inputValue("#dd-by"), "CC");
  await page.click("#dd-close");
});

await finish();
