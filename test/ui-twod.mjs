// 2D Design: New 2D Design, a plate with a hole drawn and dimensioned in the profile editor, layers, undo, save and
// reopen, Reopen Last Session, DXF, SVG and PDF export, and Make Part.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-twod-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const skPt = async (x, y) => page.evaluate(([x, y]) => {
  const m = window.mill; const f = m.sketcher.frame;
  const w = [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];
  const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, [x, y]);
const click = async (p) => { await page.mouse.move(p[0], p[1]); await page.mouse.click(p[0], p[1]); await settle(120); };
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const idle = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200); };
const plain = url.replace("?empty", "");
/** The file a click or a command downloads. */
const downloaded = async (run) => {
  const [dl] = await Promise.all([page.waitForEvent("download"), run()]);
  return { name: dl.suggestedFilename(), path: await dl.path() };
};

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await settle(500);

await step("File > New 2D Design opens a tab with the profile editor on a flat view and a layers panel", async () => {
  const before = await page.evaluate(() => window.mill.tabs.list().length);
  await page.evaluate(() => window.mill.runCommand("new-twod"));
  await page.waitForFunction(() => window.mill.state.mode.kind === "sketch" && window.mill.state.mode.id === "twod", null, { timeout: 20000 });
  await idle();
  assert.equal(await page.evaluate(() => window.mill.tabs.list().length), before, "the empty start part is used");
  assert.equal(await page.evaluate(() => document.body.classList.contains("twod")), true);
  assert.equal(await page.getAttribute("#tabs", "data-kind"), "twod");
  assert.equal(await page.textContent("#left .panel-title"), "Layers");
  assert.equal(await page.locator("#tree .row.layer").count(), 1);
  assert.equal(await page.textContent("#tree .row.layer .name"), "Cut");
  assert.match(await page.getAttribute("#tabs .tab.active", "title"), /^2D Design: /);
  // The Profile tools are in the bar; Finish and Cancel are not, and Make Part is.
  assert.equal(await page.locator('#banner [data-tool="Rectangle"]').count(), 1);
  assert.equal(await page.locator('#banner [data-tool="Finish"]').count(), 0);
  assert.equal(await page.locator('#banner [data-tool="Make Part"]').count(), 1);
  assert.equal(await page.locator('#banner [data-tool="Project"]').count(), 0);
  // The view looks straight down at the plane.
  const dir = await st("m.viewer.getView().dir");
  assert.ok(dir[2] > 0.999, `looking down, got ${dir}`);
  await shot("twod-1-new");
});

await step("a plate with a hole is drawn and dimensioned with the profile tools", async () => {
  await click(await skPt(-40, -25)); await click(await skPt(40, 25));
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("c");
  const a = await skPt(-20, 0); const b = await skPt(-12, 0);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1]); await page.mouse.up(); await settle(150);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  near(await st("m.sketcher.profiles[1].x"), -20);
  // Shapes take the current layer.
  assert.deepEqual(await st("m.sketcher.profiles.map((p) => p.layer)"), ["l1", "l1"]);
  await page.keyboard.press("d");
  await click(await skPt(40, 0));
  await click(await skPt(-20, 0));
  const above = await skPt(10, 45);
  await page.mouse.move(above[0], above[1]); await settle(100);
  await page.mouse.click(above[0], above[1]); await settle(150);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("-30"); await page.keyboard.press("Enter"); await settle(200);
  assert.equal(await st("m.sketcher.dims.length"), 1);
  near(await st("m.sketcher.profiles[1].x"), 10);
  await page.keyboard.press("v");
  // The design is in the document at once, with no Finish.
  assert.equal(await st("s.doc.features[0].profiles.length"), 2);
  assert.equal(await st("s.doc.features[0].dims.length"), 1);
  await shot("twod-2-plate");
});

await step("layers: add, rename, move the selection, undo and redo, lock", async () => {
  await page.click('#tree [data-key="add-layer"]');
  assert.equal(await page.locator("#tree .row.layer").count(), 2);
  assert.equal(await page.textContent("#tree .row.layer:nth-child(2) .name"), "Layer");
  await page.dblclick("#tree .row.layer:nth-child(2) .name");
  await page.fill("#tree .row.layer:nth-child(2) input.rename", "Engrave");
  await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await st("m.twod.layers().map((l) => l.name).join()"), "Cut,Engrave");
  // The new layer is current; the picked shape moves to it.
  const engrave = await st("m.twod.layers()[1].id");
  assert.match(await page.getAttribute("#tree .row.layer:nth-child(2)", "class"), /selected/);
  await page.evaluate(() => { window.mill.sketcher.selected = 1; window.mill.sketcher.render(); });
  await page.click('#tree [data-key="move-selection"]'); await settle(150);
  assert.deepEqual(await st("m.sketcher.profiles.map((p) => p.layer)"), ["l1", engrave]);
  // The layer field of the picked shape shows it.
  assert.equal(await page.inputValue('#inspector select[data-key="layer"]'), engrave);
  // Undo takes the move back, and the layer list with it as one more step; redo returns.
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  assert.deepEqual(await st("m.sketcher.profiles.map((p) => p.layer)"), ["l1", "l1"]);
  await page.evaluate(() => window.mill.actions.redo()); await settle(150);
  assert.deepEqual(await st("m.sketcher.profiles.map((p) => p.layer)"), ["l1", engrave]);
  // New shapes go to the current layer.
  await page.keyboard.press("c");
  const a = await skPt(25, 10); const b = await skPt(30, 10);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1]); await page.mouse.up(); await settle(150);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await st("m.sketcher.profiles[2].layer"), engrave);
  await page.evaluate(() => window.mill.actions.undo()); await settle(100);
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  // A locked layer's shapes cannot be picked; an unlocked layer's shapes can.
  await page.keyboard.press("v");
  await page.click('#tree .row.layer:nth-child(2) .rowbtn.lock'); await settle(150);
  await page.evaluate(() => { window.mill.sketcher.selected = null; window.mill.sketcher.render(); });
  const rim = await skPt(10, 8);
  await click(rim);
  assert.notEqual(await st("m.sketcher.selected"), 1, "the plate under the hole is picked, not the locked hole");
  await page.click('#tree .row.layer:nth-child(2) .rowbtn.lock'); await settle(150);
  await click(rim);
  assert.equal(await st("m.sketcher.selected"), 1);
  // A hidden layer is not drawn and not picked.
  await page.evaluate(() => { window.mill.sketcher.selected = null; });
  await page.click('#tree .row.layer:nth-child(2) .rowbtn.eye'); await settle(150);
  await click(rim);
  assert.notEqual(await st("m.sketcher.selected"), 1);
  await page.click('#tree .row.layer:nth-child(2) .rowbtn.eye'); await settle(150);
  assert.equal(await st("m.twod.layers().every((l) => l.visible && !l.locked)"), true);
  await shot("twod-3-layers");
});

await step("save writes a mill-2d file; opening the file in a new tab brings back shapes, dimensions and layers", async () => {
  await page.fill("#docname", "Plate"); await page.keyboard.press("Enter"); await settle(200);
  const f = await downloaded(() => page.evaluate(() => window.mill.runCommand("save")));
  assert.equal(f.name, "Plate.mill");
  const text = readFileSync(f.path, "utf8");
  const d = JSON.parse(text);
  assert.equal(d.format, "mill-2d");
  assert.equal(d.name, "Plate");
  assert.equal(d.profiles.length, 2);
  assert.equal(d.dims.length, 1);
  assert.deepEqual(d.layers.map((l) => l.name), ["Cut", "Engrave"]);
  const tabs = await page.evaluate(() => window.mill.tabs.list().length);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "Plate.mill", text, path: null }), text);
  await page.waitForFunction((n) => window.mill.tabs.list().length === n + 1 && window.mill.state.mode.kind === "sketch", tabs, { timeout: 20000 }); await idle();
  assert.equal(await st("s.doc.name"), "Plate");
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  assert.equal(await st("m.sketcher.dims.length"), 1);
  assert.equal(await st("m.twod.layers().map((l) => l.name).join()"), "Cut,Engrave");
  assert.deepEqual(await st("m.sketcher.profiles.map((p) => p.layer)"), ["l1", d.layers[1].id]);
  assert.equal(await page.locator("#tree .row.layer").count(), 2);
  await shot("twod-4-reopened");
});

await step("switching tabs keeps the design and its undo history", async () => {
  await page.keyboard.press("c");
  const a = await skPt(25, 10); const b = await skPt(30, 10);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move(b[0], b[1]); await page.mouse.up(); await settle(150);
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  const ids = await page.evaluate(() => window.mill.tabs.list().map((t) => t.id));
  await page.evaluate((id) => window.mill.tabs.show(id), ids[0]); await settle(500);
  assert.equal(await st("m.tabs.list().find((t) => t.active).kind"), "part");
  assert.equal(await page.evaluate(() => document.body.classList.contains("twod")), true, "the first tab is a 2D design too");
  await page.evaluate((id) => window.mill.tabs.show(id), ids[ids.length - 1]); await settle(500);
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  assert.equal(await st("m.sketcher.profiles.length"), 2, "undo works after a switch of tabs");
});

await step("after a reload and an ordinary start, Reopen Last Session brings back the design", async () => {
  await page.evaluate(() => window.mill.store.settled());
  await page.goto(plain);
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 90000 });
  assert.notEqual(await st("s.doc.name"), "Plate");
  await page.evaluate(() => window.mill.runCommand("last-session"));
  await page.waitForFunction(() => window.mill.state.doc.name === "Plate" && window.mill.state.mode.kind === "sketch", null, { timeout: 30000 }); await idle();
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  assert.equal(await st("m.twod.layers().length"), 2);
  assert.equal(await page.getAttribute("#tabs", "data-kind"), "twod");
});

await step("DXF export keeps the layers, and Open DXF as 2D Design brings them back", async () => {
  const f = await downloaded(() => page.evaluate(() => window.mill.runCommand("export", "twod-dxf")));
  assert.equal(f.name, "Plate.dxf");
  const text = readFileSync(f.path, "utf8");
  assert.match(text, /\nLAYER\n2\nCut\n/);
  assert.match(text, /\nLAYER\n2\nEngrave\n/);
  assert.match(text, /\nCIRCLE\n8\nEngrave\n/);
  assert.match(text, /\nPOLYLINE\n8\nCut\n/);
  const tabs = await page.evaluate(() => window.mill.tabs.list().length);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.dxf", text, path: null, twod: true }), text);
  await page.waitForFunction((n) => window.mill.tabs.list().length === n + 1 && window.mill.state.mode.kind === "sketch", tabs, { timeout: 20000 }); await idle();
  assert.equal(await st("m.twod.layers().map((l) => l.name).join()"), "Cut,Engrave");
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  assert.match(await page.textContent("#toast"), /Opened 2 closed outlines on 2 layers from plate\.dxf/);
  assert.equal(await st("s.doc.name"), "plate");
  await shot("twod-5-dxf");
});

await step("SVG export has a group for each layer in its color", async () => {
  const f = await downloaded(() => page.evaluate(() => window.mill.runCommand("export", "twod-svg")));
  assert.equal(f.name, "plate.svg");
  const text = readFileSync(f.path, "utf8");
  assert.match(text, /<g id="Cut"/);
  assert.match(text, /<g id="Engrave"/);
  assert.match(text, /<circle /);
});

await step("Hatch fills a picked closed shape; a callout and the dimensions go to the sheet DXF", async () => {
  const plate = await st("m.sketcher.profiles.findIndex((p) => p.type !== 'circle')");
  const hole = await st("m.sketcher.profiles.findIndex((p) => p.type === 'circle')");
  await page.evaluate((i) => { window.mill.sketcher.selected = i; window.mill.sketcher.render(); }, plate);
  await page.click('#banner [data-tool="Hatch"]');
  await page.fill('#menu [data-key="hatch-spacing"]', "4");
  await page.fill('#menu [data-key="hatch-angle"]', "30");
  await page.click('#menu [data-key="hatch-apply"]'); await settle(200);
  assert.deepEqual(await st("m.sketcher.profiles[" + plate + "].hatch"), { pattern: "lines", spacing: 4, angle: 30 });
  assert.ok((await page.locator("#ov-sketch path[stroke-width='0.8']").count()) >= 1, "the hatch is drawn");
  await page.click(`#inspector .dp-shape[data-shape="${hole}"]`); await settle(150);
  await page.selectOption('#inspector select[data-key="callout"]', "d"); await settle(200);
  assert.equal(await st("m.sketcher.profiles[" + hole + "].callout"), "d");
  // Undo takes the callout back.
  await page.evaluate(() => window.mill.actions.undo()); await settle(150);
  assert.equal(await st("m.sketcher.profiles[" + hole + "].callout"), undefined);
  await page.evaluate(() => window.mill.actions.redo()); await settle(150);
  const f = await downloaded(() => page.evaluate(() => window.mill.runCommand("export", "twod-sheet-dxf")));
  assert.equal(f.name, "plate-sheet.dxf");
  const text = readFileSync(f.path, "utf8");
  assert.match(text, /\nTEXT\n8\nDIMENSIONS\n/);
  assert.match(text, /%%c16/);
  assert.match(text, /\nLINE\n8\nHATCH\n/);
  // The plain DXF keeps the hatch and has no dimensions.
  const g = await downloaded(() => page.evaluate(() => window.mill.runCommand("export", "twod-dxf")));
  const plainText = readFileSync(g.path, "utf8");
  assert.match(plainText, /\nLINE\n8\nHATCH\n/);
  assert.doesNotMatch(plainText, /DIMENSIONS/);
  await shot("twod-6-hatch");
});

await step("a distance and an angle dimension appear in the sheet DXF as TEXT with the control code for the degree sign", async () => {
  const dimsBefore = await st("m.sketcher.dims.length");
  await page.keyboard.press("l");
  for (const [x, y] of [[20, -20], [35, -20], [20, -8]]) await click(await skPt(x, y));
  await page.keyboard.press("Enter"); await settle(150);
  await page.keyboard.press("v");
  const tri = await st("m.sketcher.profiles.length") - 1;
  assert.equal(await st("m.sketcher.profiles[" + tri + "].type"), "poly");
  await page.keyboard.press("d");
  const dimAt = async (pts, to, value) => {
    for (const p of pts) await click(await skPt(...p));
    const at = await skPt(...to);
    await page.mouse.move(at[0], at[1]); await settle(100);
    await page.mouse.click(at[0], at[1]); await settle(150);
    await page.keyboard.press("Meta+a"); await page.keyboard.type(value); await page.keyboard.press("Enter"); await settle(200);
  };
  await dimAt([[20, -20], [35, -20]], [27, -30], "20");
  await dimAt([[24, -20], [20, -12]], [12, -26], "60");
  await page.keyboard.press("v");
  assert.ok((await st("m.sketcher.dims.some((d) => d.kind === 'angle')")), "an angle dimension: " + JSON.stringify(await st("m.sketcher.dims")) + JSON.stringify(await st("m.sketcher.profiles.map((p) => p.type)")));
  const f = await downloaded(() => page.evaluate(() => window.mill.runCommand("export", "twod-sheet-dxf")));
  const text = readFileSync(f.path, "utf8");
  const { parseDXFSheet } = await import("../src/dxf.ts");
  const texts = parseDXFSheet(text).filter((p) => p.t === "text" && p.layer === "DIMENSIONS").map((p) => p.s);
  assert.ok(texts.some((t) => /^\d+(\.\d+)?$/.test(t)), `a distance: ${texts.join("|")}`);
  assert.ok(texts.some((t) => /^60(\.0+)?\u00b0$/.test(t)), `an angle: ${texts.join("|")}`);
  assert.match(text, /60(\.0+)?%%d/);
  // The shapes and dimensions added here go again.
  for (let i = 0; i < 8 && (await st("m.sketcher.profiles.length")) > 2; i++) { await page.evaluate(() => window.mill.actions.undo()); await settle(150); }
  assert.equal(await st("m.sketcher.profiles.length"), 2);
  assert.equal(await st("m.sketcher.dims.length"), dimsBefore);
});

await step("PDF export asks for the sheet and the scale and writes a page with a title block", async () => {
  await page.evaluate(() => window.mill.runCommand("export", "twod-pdf"));
  await page.waitForSelector('#menu [data-key="pdf-size"]');
  await page.selectOption('#menu [data-key="pdf-size"]', "A3");
  await page.selectOption('#menu [data-key="pdf-scale"]', "1");
  await page.fill('#menu [data-key="pdf-number"]', "PL-7");
  assert.match(await page.textContent('#menu [data-key="pdf-note"]'), /Drawn at 1:1/);
  await shot("twod-6-pdf");
  const f = await downloaded(() => page.click('#menu [data-key="pdf-save"]'));
  assert.equal(f.name, "plate.pdf");
  const bytes = readFileSync(f.path);
  const text = bytes.toString("latin1");
  assert.equal(text.slice(0, 5), "%PDF-");
  assert.match(text, /MediaBox \[0 0 1190\.551 841\.89\]/);
  assert.ok(text.includes("(PLATE)") && text.includes("(PL-7)") && text.includes("(1:1)"));
  // The sheet choice is kept in the design.
  assert.equal(await st("s.doc.twod.sheet.size"), "A3");
});

await step("Make Part extrudes the closed shapes to a thickness, with the hole, in a new tab", async () => {
  const tabs = await page.evaluate(() => window.mill.tabs.list().length);
  await page.click('#banner [data-tool="Make Part"]');
  await page.fill('#menu [data-key="thickness"]', "4");
  await page.click('#menu [data-key="make-part"]');
  await page.waitForFunction((n) => window.mill.tabs.list().length === n + 1 && window.mill.state.doc.features.some((f) => f.type === "extrude"), tabs, { timeout: 20000 });
  await page.waitForFunction(() => window.mill.state.result?.volume > 0, null, { timeout: 60000 });
  assert.equal(await page.getAttribute("#tabs", "data-kind"), "part");
  assert.equal(await st("s.doc.twod"), undefined);
  assert.deepEqual(await st("s.doc.features.map((f) => f.type)"), ["sketch", "extrude"]);
  assert.deepEqual(await st("s.result.errors"), {});
  // The plate is 80 by 50 with a hole of radius 8, 4 thick.
  near(await st("s.result.volume"), (80 * 50 - Math.PI * 64) * 4, 1e-4);
  assert.match(await page.textContent("#toast"), /Made plate: 2 closed shapes, 4 mm thick/);
  await shot("twod-7-part");
  // The design is still open in its own tab.
  const ids = await page.evaluate(() => window.mill.tabs.list().map((t) => t.id));
  await page.evaluate((id) => window.mill.tabs.show(id), ids[ids.length - 2]); await settle(500);
  await page.waitForFunction(() => window.mill.state.mode.kind === "sketch", null, { timeout: 10000 });
  assert.equal(await st("m.sketcher.profiles.length"), 2);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
