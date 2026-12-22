// Drawing dialog: preview, options, per-dimension control, PDF and DXF export, and persistence in the part.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, makeStep, boot, finish } from "./ui.mjs";

fs.mkdirSync("test/shots", { recursive: true });
const step = makeStep("drawing-", 4);
const XY = { kind: "base", name: "XY" };
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [
    { type: "rect", x: 40, y: 25, w: 80, h: 50 },
    ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })),
    { type: "circle", x: 40, y: 25, r: 6 } ] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12, op: "add" },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 30000 }); };
const dim = (key) => page.locator(`#drawprev .dim[data-key="${key}"]`);
const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
const dimText = (key) => page.evaluate((k) => [...document.querySelectorAll(`#drawprev .dim[data-key="${k}"] text`)].map((t) => t.textContent).join(" "), key);
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
// The letters of the cutting line, set in the large lettering of view labels (zone letters are smaller).
const cutMarks = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].filter((t) => t.textContent === "A" && Number(t.getAttribute("font-size")) > 6).length);
const openDialog = async () => {
  await page.click('[data-tool="Export"]');
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
};
// The advanced groups start folded; opening one keeps it open.
const openAdv = async (key) => {
  if (!(await page.locator(`#drawdlg details[data-fold="${key}"]`).evaluate((d) => d.open))) await page.click(`#drawdlg details[data-fold="${key}"] > summary`);
};
const grab = async (button) => {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
  return { name: dl.suggestedFilename(), data: fs.readFileSync(await dl.path()) };
};

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Mounting block", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(800);

await step("Export menu has one Drawing item and opens the dialog", async () => {
  await page.click('[data-tool="Export"]');
  const menu = await page.locator("#menu").innerText();
  assert.ok(/Drawing/.test(menu), menu);
  assert.ok(!/Drawing \((PDF|DXF)\)/.test(menu), "the two direct items are gone");
  await page.click("#menu >> text=Drawing");
  await page.waitForSelector("#drawdlg");
  await waitPreview();
  await shot("drawing-1-open");
  const panel = await page.locator("#drawdlg .ddlg").boundingBox();
  assert.ok(panel.width > 900 && panel.height > 600, `a large panel: ${JSON.stringify(panel)}`);
  assert.ok(await dim("overall:x").count() === 1 && await dim("pos:top:x:10").count() === 1, "automatic dimensions are in the preview");
  const t = await svgText();
  assert.ok(t.includes("4X Ø6.0") && t.includes("MP") === false, t.join("|"));
  // A plate: a new drawing draws the front and top views, which dimension the whole plate.
  assert.deepEqual(await page.evaluate(() => ["front", "top", "right", "left", "back", "bottom"].filter((v) => document.querySelector(`#dd-${v}`).checked)), ["front", "top"]);
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:right"]').count(), 0);
});

await step("sheet size, scale, units, style and decimals change the preview", async () => {
  await page.selectOption("#dd-sheet", "A3"); await waitPreview();
  assert.equal(await page.getAttribute("#drawprev svg", "data-sheet"), "A3");
  await page.selectOption("#dd-scale", "2"); await waitPreview();
  assert.equal(await page.getAttribute("#drawprev svg", "data-scale"), "2:1");
  await page.click('#dd-units [data-v="inch"]'); await waitPreview();
  assert.ok((await dimText("overall:x")).includes("[80]"), await dimText("overall:x"));
  await page.selectOption("#dd-decimals", "4"); await waitPreview();
  assert.ok((await dimText("overall:x")).startsWith("3.1496"), await dimText("overall:x"));
  await page.click('#dd-units [data-v="mm"]'); await waitPreview();
  await page.click('#dd-style [data-v="ordinate"]'); await waitPreview();
  assert.ok((await svgText()).includes("0"), "ordinate datum");
  assert.equal(await dim("pos:top:x:10").count(), 1);
  await shot("drawing-2-options");
  await page.click('#dd-style [data-v="baseline"]'); await page.selectOption("#dd-decimals", "2"); await waitPreview();
});

await step("views and the section toggle", async () => {
  assert.ok((await svgText()).includes("ISOMETRIC") || (await svgText()).includes("ISOMETRIC, NOT TO SCALE"), "isometric shown");
  await page.uncheck("#dd-iso"); await waitPreview();
  assert.ok(!(await svgText()).some((t) => t.startsWith("ISOMETRIC")), "isometric hidden");
  await page.check("#dd-iso");
  await page.uncheck("#dd-right"); await waitPreview();
  const a = (await svgText()).length;
  await page.check("#dd-right"); await waitPreview();
  assert.ok((await svgText()).length >= a);
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:right"]').count(), 1, "the right view turned on by hand");
  const s = await stored();
  assert.ok(s.views.right && s.autoViews === false, "the views are the drawing's own once chosen");
  // Choose views draws the fewest views again.
  await page.click("#dd-chooseviews"); await waitPreview(); await waitPreview();
  assert.equal(await page.isChecked("#dd-right"), false);
  assert.equal(await page.locator('#drawprev .handle[data-grp="view:right"]').count(), 0);
  await page.check("#dd-right"); await waitPreview();
  await page.check("#dd-section"); await waitPreview();
  const t = await svgText();
  assert.ok(t.includes("SECTION A-A") && (await cutMarks()) === 2, "section label and the two A marks of the cutting line");
  await shot("drawing-3-section");
  await page.uncheck("#dd-section"); await waitPreview();
  assert.ok(!(await svgText()).includes("SECTION A-A"));
});

await step("click a dimension, hide it, and show it again", async () => {
  await dim("overall:x").locator(".fillhit").first().click();
  assert.ok((await page.getAttribute('#drawprev .dim[data-key="overall:x"]', "class")).includes("sel"), "selected dimension is marked");
  assert.equal((await page.innerText("#drawseltext")).trim(), "80.00");
  await shot("drawing-4-selected");
  await page.click("#dd-hide"); await waitPreview();
  assert.equal(await dim("overall:x").count(), 0, "hidden dimension is gone from the preview");
  assert.equal(await page.locator('#drawhidden .ddlg-hid[data-key="overall:x"]').count(), 1, "hidden dimension is listed");
  assert.equal((await stored()).overrides["overall:x"].hidden, true);
  await shot("drawing-5-hidden");
  await page.click('#drawhidden .ddlg-hid[data-key="overall:x"] button'); await waitPreview();
  assert.equal(await dim("overall:x").count(), 1, "shown again");
  assert.equal((await stored()).overrides["overall:x"], undefined, "override removed");
});

await step("tolerance, prefix and suffix on a dimension", async () => {
  await dim("pos:top:x:40").locator(".fillhit").first().click();
  await page.click('#dd-tolkind [data-v="sym"]');
  await page.fill("#dd-sym", "0.05"); await waitPreview();
  assert.ok((await dimText("pos:top:x:40")).includes("±0.05"), await dimText("pos:top:x:40"));
  await page.fill("#dd-prefix", "REF "); await page.fill("#dd-suffix", " TYP"); await waitPreview();
  const t = await dimText("pos:top:x:40");
  assert.ok(t.startsWith("REF 40") && t.endsWith(" TYP"), t);
  await dim("pos:top:x:70").locator(".fillhit").first().click();
  await page.click('#dd-tolkind [data-v="lim"]');
  await page.fill("#dd-upper", "0.2"); await page.fill("#dd-lower", "-0.1"); await waitPreview();
  const lim = await dimText("pos:top:x:70");
  assert.ok(lim.includes("+0.2") && lim.includes("-0.1"), lim);
  await shot("drawing-6-tolerance");
  const o = (await stored()).overrides;
  assert.deepEqual(o["pos:top:x:40"].tol, { sym: 0.05 });
  assert.deepEqual(o["pos:top:x:70"].tol, { upper: 0.2, lower: -0.1 });
});

await step("title block fields", async () => {
  await page.fill("#dd-by", "C. Conroy"); await page.fill("#dd-num", "MP-007"); await page.fill("#dd-rev", "B"); await waitPreview();
  const t = await svgText();
  // The title block prints in capitals.
  for (const v of ["C. CONROY", "MP-007", "B", "1 OF 1"]) assert.ok(t.includes(v), `${v} in ${t.slice(-14).join("|")}`);
});

await step("tolerance block, general note, general notes and revisions", async () => {
  // A new drawing: a tolerance for each class of decimals; values keep their trailing zeros.
  await openAdv("tolblock");
  assert.equal(await page.locator('#dd-tolstyle .on').getAttribute("data-v"), "block");
  assert.deepEqual(await Promise.all([0, 1, 2, 3].map((i) => page.inputValue(`#dd-tolc${i}`))), ["1", "0.2", "0.13", "0.05"]);
  assert.equal(await page.inputValue("#dd-tolang"), "0.5");
  await page.fill("#dd-tolc1", "0.25"); await waitPreview();
  let t = await svgText();
  for (const v of ["TOLERANCES, UNLESS OTHERWISE SPECIFIED", "X.X", "±0.25", "X.XXX", "±0.050", "ANGLES", "±0.5°"]) assert.ok(t.includes(v), `${v} in the tolerance block`);
  assert.equal((await stored()).tolBlock.mm[1], 0.25);
  assert.equal(await dimText("overall:x"), "80.00");
  // One general note instead: trailing zeros dropped.
  await page.click('#dd-tolstyle [data-v="note"]'); await waitPreview();
  assert.equal(await page.inputValue("#dd-tol"), "±0.1 unless noted");
  await page.fill("#dd-tol", "±0.05 unless noted"); await waitPreview();
  t = await svgText();
  assert.ok(t.includes("±0.05 UNLESS NOTED") && !t.includes("±0.25"), t.slice(-20).join("|"));
  assert.equal(await dimText("overall:x"), "80");
  await page.click('#dd-tolstyle [data-v="block"]'); await waitPreview();
  assert.equal(await dimText("overall:x"), "80.00");
  // One dimension in a class of its own.
  await dim("overall:x").locator(".fillhit").first().click();
  await page.selectOption("#dd-dimdp", "3"); await waitPreview();
  assert.equal(await dimText("overall:x"), "80.000");
  assert.equal((await stored()).overrides["overall:x"].dp, 3);
  await page.selectOption("#dd-dimdp", ""); await waitPreview();
  assert.equal((await stored()).overrides["overall:x"], undefined, "override removed");
  // General notes: numbered in capitals; the note that names the units follows them.
  assert.ok((await page.inputValue("#dd-gnotes")).includes("ASME Y14.5-2018"));
  await page.fill("#dd-gnotes", "Interpret dimensions and tolerances per ASME Y14.5-2018.\nALL DIMENSIONS ARE IN MILLIMETERS.\nBreak sharp edges."); await waitPreview();
  t = await svgText();
  for (const v of ["NOTES, UNLESS OTHERWISE SPECIFIED:", "1. INTERPRET DIMENSIONS AND TOLERANCES PER ASME Y14.5-2018.", "3. BREAK SHARP EDGES."]) assert.ok(t.includes(v), `${v} in the notes`);
  await page.click('#dd-units [data-v="inch"]'); await waitPreview();
  assert.ok((await page.inputValue("#dd-gnotes")).includes("INCHES"), "units note in inches");
  assert.ok((await svgText()).includes(".XXXX"), "inch classes in the block");
  await page.click('#dd-units [data-v="mm"]'); await waitPreview();
  assert.ok((await page.inputValue("#dd-gnotes")).includes("MILLIMETERS"));
  assert.equal(await page.inputValue("#dd-decimals"), "2", "the class of decimals survives the trip through inches");
  // Revisions: a line each, lettered in turn; the title block shows the latest.
  await page.click("#dd-revadd"); await page.fill("#dd-revd0", "Initial release");
  await page.click("#dd-revadd"); await page.fill("#dd-revd1", "Hole size"); await waitPreview();
  assert.equal(await page.inputValue("#dd-revr1"), "B");
  assert.equal(await page.inputValue("#dd-rev"), "B");
  t = await svgText();
  for (const v of ["REVISIONS", "DESCRIPTION", "APPROVED", "INITIAL RELEASE", "HOLE SIZE"]) assert.ok(t.includes(v), `${v} in the revision block`);
  const s = await stored();
  assert.deepEqual(s.revisions.map((r) => [r.rev, r.description]), [["A", "Initial release"], ["B", "Hole size"]]);
  assert.equal(s.revision, "B");
  await shot("drawing-6b-furniture");
});

await step("geometric tolerancing: datums, frames and the profile note, with a setting and three fields", async () => {
  const profile = async () => (await svgText()).some((s) => s.includes("PROFILE OF ALL SURFACES"));
  await openAdv("gdt");
  assert.equal(await page.isChecked("#dd-gdt"), true, "a new drawing starts with geometric tolerancing");
  assert.equal(await dim("datum:A").count(), 1, "datum A in the preview");
  assert.ok(await profile(), "the profile note follows the general notes");
  assert.ok((await dimText("dia:top:6")).includes("Ø0.25"), await dimText("dia:top:6"));
  assert.equal(await page.inputValue("#dd-gdtpos"), "0.25");
  await page.fill("#dd-gdtpos", "0.1"); await waitPreview();
  assert.ok((await dimText("dia:top:6")).includes("Ø0.1"), await dimText("dia:top:6"));
  assert.equal((await stored()).gdtPosition, 0.1);
  await shot("drawing-6c-gdt");
  await page.uncheck("#dd-gdt"); await waitPreview();
  assert.equal(await dim("datum:A").count(), 0, "no datums with the setting off");
  assert.ok(!(await profile()), "no profile note");
  assert.equal(await page.locator("#dd-gdtpos").count(), 0, "the fields go with the setting");
  await page.check("#dd-gdt"); await waitPreview();
  await page.fill("#dd-gdtpos", "0.25"); await waitPreview();
  assert.equal(await dim("datum:A").count(), 1);
});

await step("sheets: add a sheet, switch between the sheets, put a view on a sheet, remove the sheet", async () => {
  const viewsShown = () => page.evaluate(() => [...document.querySelectorAll('#drawprev .handle[data-grp^="view:"]')].map((e) => e.dataset.grp.slice(5)).sort());
  const statusText = () => page.locator("#drawstatus").innerText();
  assert.equal(await page.isVisible("#dd-pages"), false, "one sheet: no tabs");
  assert.equal(await page.isVisible("#dd-pageprev"), false, "one sheet: no arrows");
  assert.equal(await page.isDisabled("#dd-sheetdel"), true);
  const one = await viewsShown();
  await page.click("#dd-sheetadd"); await waitPreview();
  assert.equal(await page.locator("#dd-pages button").count(), 2);
  assert.match(await statusText(), /^Sheet 2 of 2, size [A-D]/, "the preview shows the new sheet");
  assert.ok((await svgText()).includes("2 OF 2"));
  const second = await viewsShown();
  await page.click('#dd-pages button[data-v="1"]'); await settle(150);
  assert.match(await statusText(), /^Sheet 1 of 2/);
  assert.ok((await svgText()).includes("1 OF 2"));
  assert.deepEqual([...(await viewsShown()), ...second].sort(), one, "each view on one of the sheets");
  // The arrows and Page Up and Page Down step between the sheets; each stops at the end.
  assert.equal(await page.isDisabled("#dd-pageprev"), true);
  await page.click("#dd-pagenext"); await settle(150);
  assert.match(await statusText(), /^Sheet 2 of 2/);
  assert.equal(await page.isDisabled("#dd-pagenext"), true);
  await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press("PageUp"); await settle(150);
  assert.match(await statusText(), /^Sheet 1 of 2/);
  assert.equal((await stored()).sheetCount, 2);
  // A view put on the second sheet goes there under its name, and the preview follows it.
  assert.match(await page.locator("#dd-on-top option").first().innerText(), /^Auto \(sheet \d\)$/);
  await page.selectOption("#dd-on-top", "2"); await waitPreview();
  assert.match(await statusText(), /^Sheet 2 of 2/);
  assert.ok((await viewsShown()).includes("top"));
  assert.ok((await svgText()).includes("TOP VIEW"));
  assert.equal((await stored()).onSheet.top, 2);
  await shot("drawing-6d-sheets");
  const pdf = await grab("#dd-pdfbtn");
  assert.match(pdf.data.toString("latin1"), /\/Type \/Pages \/Kids \[[^\]]*\] \/Count 2/, "one page for each sheet");
  // Without the sheet the views come back on the first.
  await page.click("#dd-sheetdel"); await waitPreview();
  assert.equal(await page.isVisible("#dd-pages"), false);
  assert.deepEqual(await viewsShown(), one);
  const s = await stored();
  assert.equal(s.sheetCount, 1);
  assert.equal(s.onSheet.top, undefined);
});

await step("Save PDF and Save DXF match the preview", async () => {
  await page.selectOption("#dd-sheet", "auto"); await page.selectOption("#dd-scale", "auto"); await waitPreview();
  const previewDims = await page.evaluate(() => [...document.querySelectorAll("#drawprev .dim")].map((g) => g.getAttribute("data-key")).sort());
  const pdf = await grab("#dd-pdfbtn");
  assert.match(pdf.name, /drawing\.pdf$/);
  const ptxt = pdf.data.toString("latin1");
  assert.ok(ptxt.startsWith("%PDF-"));
  for (const v of ["(C. CONROY)", "(MP-007)", "(MOUNTING BLOCK)", "(REF 40.00 \\2610.05 TYP)", "(REVISIONS)"]) assert.ok(ptxt.includes(v), `PDF has ${v}`);
  const dxf = await grab("#dd-dxfbtn");
  assert.match(dxf.name, /drawing\.dxf$/);
  const { parseDXFSheet } = await import("./dxfread.ts");
  const prims = parseDXFSheet(dxf.data.toString("utf8"));
  const texts = prims.filter((p) => p.t === "text").map((p) => p.s);
  for (const v of ["C. CONROY", "MP-007", "MOUNTING BLOCK", "REF 40.00 \u00b10.05 TYP", "4X \u00d86.00"]) assert.ok(texts.includes(v), `DXF has ${v}: ${texts.join("|")}`);
  assert.ok(prims.some((p) => p.layer === "HIDDEN"), "hidden layer");
  assert.ok(!texts.includes("80") || previewDims.includes("overall:x"), "dimension list follows the preview");
  // Same primitives: the dimension texts of the DXF are the dimension texts of the preview.
  const dimTexts = await page.evaluate(() => [...document.querySelectorAll("#drawprev .dim text")].map((t) => t.textContent));
  for (const t of dimTexts) assert.ok(texts.includes(t), `preview text ${t} is in the DXF`);
  assert.equal(dimTexts.length, prims.filter((p) => p.t === "text" && p.layer === "DIMENSIONS").length, "same count of dimension texts");
});

await step("hidden dimensions stay out of the files", async () => {
  await dim("overall:z").locator(".fillhit").first().click();
  await page.click("#dd-hide"); await waitPreview();
  const dxf = await grab("#dd-dxfbtn");
  const { parseDXFSheet } = await import("./dxfread.ts");
  const dims = parseDXFSheet(dxf.data.toString("utf8")).filter((p) => p.t === "text" && p.layer === "DIMENSIONS").map((p) => p.s);
  assert.ok(!dims.includes("12.00"), `no height dimension: ${dims.join("|")}`);
});

await step("close, reopen and reload keep the choices", async () => {
  await page.click("#dd-close");
  assert.equal(await page.locator("#drawdlg").count(), 0, "dialog closed");
  const s = await stored();
  assert.equal(s.overrides["overall:z"].hidden, true);
  assert.equal(s.revision, "B");
  await openDialog();
  assert.equal(await page.inputValue("#dd-rev"), "B");
  assert.equal(await page.inputValue("#dd-by"), "C. Conroy");
  assert.equal(await dim("overall:z").count(), 0);
  assert.equal(await page.locator('#drawhidden .ddlg-hid[data-key="overall:z"]').count(), 1);
  assert.ok((await dimText("pos:top:x:40")).includes("±0.05"));
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#drawdlg").count(), 0, "Escape closes the dialog");
  // Through the saved part file and a reload.
  const text = await page.evaluate(() => JSON.stringify(window.mill.state.doc));
  assert.equal(JSON.parse(text).drawing.overrides["pos:top:x:70"].tol.upper, 0.2);
  await page.reload();
  await page.waitForFunction(() => window.mill?.state.ready && window.mill.state.result, null, { timeout: 60000 });
  await settle(600);
  await openDialog();
  assert.equal(await page.inputValue("#dd-num"), "MP-007");
  assert.equal(await page.locator('#drawhidden .ddlg-hid[data-key="overall:z"]').count(), 1);
  assert.ok((await dimText("pos:top:x:70")).includes("+0.2"));
  await shot("drawing-7-reopened");
  await page.click("#dd-close");
});

await step("section plane controls: axis, offset and clamping", async () => {
  await openDialog();
  await page.check("#dd-section"); await waitPreview();
  assert.equal(await page.locator("#dd-secaxis .on").getAttribute("data-v"), "y");
  assert.equal(await page.inputValue("#dd-secoff"), "0");
  const aMarks = cutMarks;
  assert.equal(await aMarks(), 2);
  const hatchCount = () => page.evaluate(() => document.querySelectorAll("#drawprev svg line").length);
  const base = await hatchCount();
  await page.click('#dd-secaxis [data-v="x"]'); await waitPreview();
  assert.equal(await aMarks(), 2);
  assert.ok((await svgText()).includes("SECTION A-A"));
  assert.equal((await stored()).sectionAxis, "x");
  await page.fill("#dd-secoff", "-10"); await waitPreview();
  assert.equal((await stored()).sectionOffset, -10);
  assert.ok((await hatchCount()) > 0 && base > 0);
  await shot("drawing-8-section-x");
  await page.fill("#dd-secoff", "500"); await waitPreview();
  const note = await page.innerText("#drawsecnote");
  assert.ok(/stays within 39 mm|stays within 3\d(\.\d+)? mm|drawing uses/.test(note), note);
  assert.ok((await svgText()).includes("SECTION A-A"), "clamped section still drawn");
  await shot("drawing-9-section-clamped");
  await page.fill("#dd-secoff", "0");
  await page.click('#dd-secaxis [data-v="y"]'); await waitPreview();
  await page.uncheck("#dd-section"); await waitPreview();
  await page.click("#dd-close");
});

await step("chamfer callout appears with a count and can be hidden", async () => {
  await page.evaluate(() => {
    const r = window.mill.state.result;
    const top = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.m[2] - 12) < 1e-6 && Math.abs(e.m[0] - 40) < 41 && (Math.abs(e.m[0]) < 1e-6 || Math.abs(e.m[0] - 80) < 1e-6 || Math.abs(e.m[1]) < 1e-6 || Math.abs(e.m[1] - 50) < 1e-6));
    const sig = (e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
    window.__r = r;
    const d = JSON.parse(JSON.stringify(window.mill.state.doc));
    d.features.push({ id: "ch1", type: "chamfer", name: "Chamfer 1", distance: 2, edges: top.map(sig) });
    window.mill.setDocument(d);
  });
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await settle(600);
  await openDialog();
  assert.equal(await dim("chamfer:2").count(), 1, "chamfer callout in the preview");
  assert.equal(await dimText("chamfer:2"), "4X 2.00 X 45\u00b0");
  await shot("drawing-10-chamfer");
  await dim("chamfer:2").locator(".fillhit").first().click();
  assert.equal((await page.innerText("#drawseltext")).trim(), "4X 2.00 X 45\u00b0");
  await page.fill("#dd-suffix", " TYP"); await waitPreview();
  assert.equal(await dimText("chamfer:2"), "4X 2.00 X 45\u00b0 TYP");
  await page.click("#dd-hide"); await waitPreview();
  assert.equal(await dim("chamfer:2").count(), 0);
  assert.equal(await page.locator('#drawhidden .ddlg-hid[data-key="chamfer:2"]').count(), 1);
  await page.click("#dd-close");
});

await step("the menu of common notes adds a note to the general notes and the sheet", async () => {
  await openDialog();
  await page.fill("#dd-gnotes", "ALL DIMENSIONS ARE IN MILLIMETERS."); await waitPreview();
  await page.selectOption("#dd-notemenu", { label: "Break all sharp edges" }); await waitPreview();
  const notes = await page.inputValue("#dd-gnotes");
  assert.ok(notes.endsWith("\nBREAK ALL SHARP EDGES 0.25-0.5 MM."), notes);
  assert.ok((await svgText()).includes("2. BREAK ALL SHARP EDGES 0.25-0.5 MM."), "the note is on the sheet");
  assert.equal(await page.locator('#dd-notemenu option:checked').innerText(), "Add a common note...");
  assert.equal(await page.locator('#dd-notemenu option[data-note-id="break-edges"]').isDisabled(), true, "a note in the list is disabled");
  await page.click('#dd-units [data-v="inch"]'); await waitPreview();
  assert.ok((await page.inputValue("#dd-gnotes")).includes("BREAK ALL SHARP EDGES .010-.020 IN [0.25-0.5]."), "the size follows the units");
  await page.click('#dd-units [data-v="mm"]'); await waitPreview();
  await page.click("#dd-close");
});

await step("the groups of the panel fold under their headings, and a folded group stays folded in the next drawing", async () => {
  await openDialog();
  const heads = await page.evaluate(() => [...document.querySelectorAll("#drawdlg .ddlg-fold:not(.ddlg-adv) > summary")].map((q) => q.textContent));
  assert.deepEqual(heads, ["Sheet", "Views", "Sections, details and breaks", "Dimensions", "Notes", "Annotations", "Title block", "Revisions"]);
  assert.equal(await page.locator("#dd-qty").isVisible(), true);
  await page.click('#drawdlg [data-fold="title"] > summary');
  assert.equal(await page.locator("#dd-qty").isVisible(), false, "the title block folds away");
  await page.click("#dd-close");
  await openDialog();
  assert.equal(await page.locator("#dd-qty").isVisible(), false, "still folded in the next drawing");
  await page.click('#drawdlg [data-fold="title"] > summary');
  assert.equal(await page.locator("#dd-qty").isVisible(), true);
  // Section A-A shows its choices only while it is on.
  assert.equal(await page.locator("#dd-secaxis").count(), 0);
  await page.check("#dd-section"); await waitPreview();
  assert.equal(await page.locator("#dd-secaxis").count(), 1);
  await page.uncheck("#dd-section"); await waitPreview();
  await page.click("#dd-close");
});

await step("shortcuts of the application stay out while the dialog is open", async () => {
  const before = await page.evaluate(() => window.mill.state.mode.kind);
  await openDialog();
  await page.locator("#dd-front").focus();
  await page.keyboard.press("l");
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), before);
  await page.click("#dd-close");
});

await finish();
