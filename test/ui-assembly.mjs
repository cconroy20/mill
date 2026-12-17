// Assemblies, stage 1: several parts placed in one scene; move, turn, copy, hide, delete; edit a part in place.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, url, makeStep, makeSt, boot, finish } from "./ui.mjs";
import { PALETTES } from "../src/assembly.ts";

const step = makeStep("assembly-");
const st = makeSt("s", "a");
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const bar = { format: "mill-part", version: 1, name: "Bar", units: "mm", material: { name: "Aluminum 6061-T6", density: 2.7 }, features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
] };
// The middle of a placed part on screen.
const at = (name) => page.evaluate((name) => {
  const m = window.mill; const i = m.asm.asm.instances.find((q) => q.name === name);
  const p = m.viewer.project([i.pos[0], i.pos[1], i.pos[2] + 4]); const r = m.viewer.dom.getBoundingClientRect();
  return [r.left + p[0], r.top + p[1]];
}, name);

await boot();
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await quiet();

await step("New Assembly starts with the open part", async () => {
  await page.click('#filebtns [data-tool^="New assembly"]');
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.instances[0].name"), "Sample Plate:1");
  assert.ok(await page.evaluate(() => document.body.classList.contains("asm")));
  assert.equal(await page.textContent("#left .panel-title > span"), "Parts1");
  assert.equal(await page.inputValue("#docname"), "Assembly");
  assert.equal(await page.textContent("#left .panel-title .count"), "1");
  assert.doesNotMatch(await page.textContent("#partinfo"), /placed|distinct/);
  assert.ok(await page.locator('#tools [data-tool="Add Part"]').count());
  assert.equal(await page.locator('#tools [data-tool="Extrude"]').count(), 0);
  assert.ok(await page.locator("#measurebtn").isVisible());
});

await step("a second part lands beside the first, and a copy shares its part and color", async () => {
  await page.evaluate((d) => window.mill.asm.addFile("bar.mill", JSON.stringify(d)), bar);
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2 && document.querySelectorAll("#tree .row").length === 2, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.selected === a.asm.instances[1].id"), true);
  assert.ok((await st("a.asm.instances[1].pos[0]")) > 30 + 15, "clear of the plate, which reaches x = 30");
  await page.keyboard.press("d");
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3, null, { timeout: 30000 }); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => i.name)"), ["Sample Plate:1", "Bar:1", "Bar:2"]);
  assert.equal(await st("a.asm.parts.length"), 2);
  assert.equal(await st("a.asm.instances[1].color === a.asm.instances[2].color && a.asm.instances[0].color !== a.asm.instances[1].color"), true);
  assert.ok((await st("a.asm.instances[2].pos[0]")) > (await st("a.asm.instances[1].pos[0]")) + 30);
  assert.equal(await page.textContent("#left .panel-title .count"), "3");
  assert.match(await page.textContent("#partinfo"), /Mass.*g/);
  assert.equal(await page.getAttribute("#partinfo .nomat", "title"), "The mass leaves out 1 placed part with no material. Part Info sets the material of a part");
  await shot("assembly-1-three-parts");
});

await step("the ? key shows the shortcuts of the assembly", async () => {
  await page.keyboard.press("?"); await settle(200);
  assert.match(await page.textContent("#help"), /Mate two faces/);
  assert.ok(!/Push\/Pull/.test(await page.textContent("#help")));
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.locator("#help").count(), 0);
});

await step("the Explode slider draws the parts apart without changing the assembly", async () => {
  const before = await st("JSON.stringify(a.asm)");
  const drawn = () => st("a.asm.instances.map((i) => m.viewer.placedPosition(i.id))");
  const d0 = await drawn();
  await page.locator("#explode").fill("100"); await settle(300);
  const d1 = await drawn();
  assert.ok(d1[2][0] - d1[0][0] > (d0[2][0] - d0[0][0]) * 1.5, `drawn farther apart: ${d0.map((p) => p[0])} -> ${d1.map((p) => p[0])}`);
  assert.equal(await st("JSON.stringify(a.asm)"), before);
  await shot("assembly-1b-exploded");
  await page.locator("#explode").fill("0"); await settle(300);
  assert.deepEqual(await drawn(), d0);
});

await step("a click selects a part; typed position and turn move the part; undo steps back", async () => {
  const p = await at("Bar:1");
  await page.mouse.click(p[0], p[1]); await settle(300);
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:1");
  assert.match(await page.textContent("#inspector h3"), /Part Info/);
  const z = page.locator('#inspector input[data-key="p2"]');
  await z.fill("25"); await z.press("Enter"); await settle(300);
  assert.equal(await st("a.asm.instances[1].pos[2]"), 25);
  const t = page.locator('#inspector input[data-key="a2"]');
  await t.fill("90"); await t.press("Enter"); await settle(300);
  assert.ok(Math.abs((await st("a.asm.instances[1].quat[2]")) - Math.SQRT1_2) < 1e-9);
  assert.equal(await page.inputValue('#inspector input[data-key="a2"]'), "90");
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await st("a.asm.instances[1].quat"), [0, 0, 0, 1]);
  assert.equal(await st("a.asm.instances[1].pos[2]"), 25);
});

await step("Part Info: the size, volume, magnetism and mass of the part, and how many times the part is placed; the magnet switch filters the material menu; the button and ✕ close the panel and keep the part selected", async () => {
  const fact = (key) => page.textContent(`#inspector [data-key="${key}"] b`);
  assert.equal(await fact("info-size"), "30 × 10 × 8 mm");
  assert.equal(await fact("info-volume"), "2.4 cm³");
  assert.equal(await fact("info-placed"), "2 times");
  assert.equal(await fact("info-mass"), "6.48 g");
  assert.equal(await fact("info-magnetic"), "Nonmagnetic");
  // View > Material List lists the magnetic or the nonmagnetic materials; the material of the part stays listed.
  const listed = () => page.evaluate(() => [...document.querySelectorAll('#inspector select[data-key="material"] optgroup option')].map((o) => o.value));
  const filterBy = async (f) => { await page.evaluate((f) => window.mill.runCommand("magnet-filter", f), f); await settle(200); };
  assert.equal(await page.locator('#inspector [data-key="magnet-filter"]').count(), 0, "no switch in the panel while all materials are listed");
  const all = (await listed()).length;
  await filterBy("magnetic");
  let names = await listed();
  assert.ok(names.includes("Steel 4140") && names.includes("Monel 400") && !names.includes("Stainless 304"), names.join("; "));
  assert.ok(names.includes("Aluminum 6061-T6"), "the material of the part stays in the menu");
  assert.equal(await page.inputValue('#inspector select[data-key="material"]'), "Aluminum 6061-T6");
  assert.equal(await page.textContent('#inspector [data-key="magnet-filter"]'), "Magnetic materials only (View > Material List)");
  await filterBy("nonmagnetic");
  names = await listed();
  assert.ok(names.includes("Stainless 304") && !names.includes("Steel 4140") && !names.includes("Monel 400"), names.join("; "));
  await filterBy("all");
  assert.equal((await listed()).length, all);
  assert.equal(await page.locator('#inspector [data-key="magnet-filter"]').count(), 0);
  assert.equal(await page.locator('#tools [data-tool="Edit Part"]').count(), 0, "Edit Part is in the panel, not in the toolbar");
  assert.equal(await page.locator('#inspector [data-key="editpart"]').count(), 1);
  const btn = page.locator('#tools [data-tool="Part Info"]');
  assert.match(await btn.getAttribute("class"), /\bactive\b/);
  await shot("assembly-1c-part-info");
  await btn.click(); await settle(300);
  assert.equal(await page.evaluate(() => document.getElementById("inspector").classList.contains("show")), false, "closed");
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:1", "still selected");
  assert.doesNotMatch(await btn.getAttribute("class"), /\bactive\b/);
  // Another part, picked while the panel is closed: the panel stays closed until Part Info is clicked.
  const p = await at("Bar:2");
  await page.mouse.click(p[0], p[1]); await settle(300);
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:2");
  assert.equal(await page.evaluate(() => document.getElementById("inspector").classList.contains("show")), false);
  await btn.click(); await settle(300);
  assert.match(await page.textContent("#inspector h3"), /Part Info/);
  await page.click("#inspector .insp-close"); await settle(300);
  assert.equal(await page.evaluate(() => document.getElementById("inspector").classList.contains("show")), false, "✕ closes");
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:2");
  await btn.click(); await settle(200);
  const q = await at("Bar:1");
  await page.mouse.click(q[0], q[1]); await settle(300);
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:1");
});

await step("the handle drags a part along one axis, as one undo step", async () => {
  const before = await st("a.asm.instances[1].pos.slice()");
  // The X arrow of the handle starts at the origin of the part and runs along +X on screen.
  const g = await page.evaluate(() => {
    const m = window.mill; const i = m.asm.selectedInstance(); const r = m.viewer.dom.getBoundingClientRect();
    const o = m.viewer.project(i.pos); const x = m.viewer.project([i.pos[0] + 10, i.pos[1], i.pos[2]]);
    const len = Math.hypot(x[0] - o[0], x[1] - o[1]);
    return { o: [r.left + o[0], r.top + o[1]], u: [(x[0] - o[0]) / len, (x[1] - o[1]) / len], perMm: len / 10 };
  });
  let grabbed = null;
  for (const d of [40, 55, 70, 85, 30, 100]) {
    await page.mouse.move(g.o[0] + g.u[0] * d, g.o[1] + g.u[1] * d); await settle(120);
    if (await st("m.viewer.handleBusy")) { grabbed = d; break; }
  }
  assert.ok(grabbed, "the cursor found the X arrow of the handle");
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) { await page.mouse.move(g.o[0] + g.u[0] * (grabbed + k * 10), g.o[1] + g.u[1] * (grabbed + k * 10)); await settle(30); }
  await page.mouse.up(); await settle(400);
  const after = await st("a.asm.instances[1].pos.slice()");
  const moved = after[0] - before[0];
  assert.ok(moved > 0.5 * (100 / g.perMm) && Math.abs(after[1] - before[1]) < 1e-6 && Math.abs(after[2] - before[2]) < 1e-6, `moved ${moved} along x only: ${before} -> ${after}`);
  assert.equal(moved, Math.round(moved), "whole millimeters");
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:1");
  await shot("assembly-2-handle");
  await page.mouse.move(g.o[0] - 300, g.o[1] - 200);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await st("a.asm.instances[1].pos"), before);
});

await step("a double-click opens the part for editing among the others, and the change reaches every copy", async () => {
  await page.locator("#tree .row", { hasText: "Bar:1" }).dblclick();
  await page.waitForFunction(() => window.mill.asm.editing && window.mill.state.doc.name === "Bar" && window.mill.state.result?.volume > 0, null, { timeout: 30000 }); await quiet();
  assert.ok(await page.evaluate(() => document.body.classList.contains("asm-edit")));
  assert.equal(await page.textContent("#left .panel-title"), "Features");
  assert.ok(await page.locator('#tools [data-tool="Assembly"]').count());
  assert.ok(await page.locator('#tools [data-tool="Extrude"]').count());
  assert.equal(await page.locator("#tree .row").count(), 1, "one line: the extrude, with the profile inside");
  await shot("assembly-3-edit-in-place");
  await page.locator("#tree .row", { hasText: "Extrude 1" }).click(); await settle(200);
  const f = page.locator('#inspector input[data-key="distance"]');
  await f.fill("20"); await f.press("Enter"); await quiet();
  await page.click('#tools [data-tool="Assembly"]');
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 3, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.parts[1].doc.features[1].distance"), 20);
  assert.match(await page.textContent("#partinfo"), /× 4[05]\b|× 45\b|× 20\b/);
  const zmax = await st("(() => { const b = a.built.get(a.asm.parts[1].id).result.bbox; return b.max[2]; })()");
  assert.equal(zmax, 20);
  // Undo in the assembly takes the part change back.
  await page.keyboard.press("Meta+z"); await quiet(); await settle(800);
  assert.equal(await st("a.asm.parts[1].doc.features[1].distance"), 8);
});

await step("Hide Others hides the other parts, and Show all brings the parts back", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[1].id); }); await settle(200);
  await page.keyboard.press("i"); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [true, false, true]);
  assert.match(await page.textContent("#left .panel-title .showall"), /Show 2 hidden/);
  await page.locator("#left .panel-title .showall").click(); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [false, false, false]);
  assert.equal(await page.locator("#left .panel-title .showall").count(), 0);
  // The button of the panel does both: Hide Others, and then Show All in the same place.
  const btn = page.locator('#inspector [data-key="isolate"]');
  assert.equal(await btn.textContent(), "Hide Others");
  await btn.click(); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [true, false, true]);
  assert.equal(await btn.textContent(), "Show All");
  await btn.click(); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [false, false, false]);
  assert.equal(await btn.textContent(), "Hide Others");
  assert.equal(await page.textContent('#inspector [data-key="opentab"]'), "Open");
  // Hide, in the same row, takes the part out of view as the eye of the parts list does; undo brings the part back.
  const id = await st("a.selected");
  await page.click('#inspector [data-key="hide"]'); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [false, true, false]);
  assert.equal(await st("a.selected"), null);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [false, false, false]);
  await page.evaluate((id) => window.mill.asm.select(id), id); await settle(200);
});

await step("Repeat places a row of the selected part as one undo step", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[2].id); }); await settle(200);
  const from = await st("a.asm.instances[2].pos.slice()");
  await page.locator('#inspector button[data-key="repeat"]').click(); await settle(150);
  const count = page.locator('#inspector input[data-key="rcount"]');
  await count.fill("4"); await count.press("Enter"); await settle(150);
  await page.click('#rep-axis [data-v="y"]'); await settle(150);
  const sp = page.locator('#inspector input[data-key="rspace"]');
  await sp.fill("15"); await sp.press("Enter"); await settle(150);
  await page.locator('#inspector button[data-key="repeat-go"]').click(); await quiet();
  assert.equal(await st("a.asm.instances.length"), 6);
  assert.deepEqual(await st("a.asm.instances.slice(3).map((i) => i.pos)"), [1, 2, 3].map((k) => [from[0], from[1] + 15 * k, from[2]]));
  assert.deepEqual(await st("a.asm.instances.slice(3).map((i) => i.name)"), ["Bar:3", "Bar:4", "Bar:5"]);
  // Five placements of one part fold into one line of the list; the line with the selected part is open.
  assert.equal(await page.locator("#tree .row.group").count(), 1);
  assert.match(await page.textContent("#tree .row.group"), /Bar\s*× 5/);
  assert.equal(await page.locator("#tree .row.child").count(), 5);
  await page.locator("#tree .row.group").click(); await settle(200);
  assert.equal(await page.locator("#tree .row.child").count(), 0);
  assert.equal(await st("a.selected"), null);
  await page.locator("#tree .row.group").click(); await settle(200);
  assert.equal(await page.locator("#tree .row.child").count(), 5);
  await shot("assembly-4-repeat");
  // The line hides, shows and deletes the five placements, as the line of a sub-assembly does.
  await page.locator("#tree .row.group[data-part] .rowbtn.eye").click(); await quiet();
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 5);
  assert.equal(await page.locator("#tree .row.group.suppressed").count(), 1);
  await page.locator("#tree .row.group[data-part] .rowbtn.eye").click(); await quiet();
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  // Its menu acts on the five placements: Hide Others leaves them alone in view, then Show All in the same place.
  await page.locator("#tree .row.group[data-part] .name").click({ button: "right" }); await settle(150);
  assert.deepEqual(await page.locator("#menu button span").allTextContents(), ["Hide", "Faint", "Faint Others", "Hide Others"]);
  await page.click('#menu button:has-text("Hide Others")'); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => !!i.hidden)"), [true, false, false, false, false, false]);
  await page.locator("#tree .row.group[data-part] .name").click({ button: "right" }); await settle(150);
  await page.click('#menu button:has-text("Show All")'); await quiet();
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  await page.keyboard.press("Meta+z"); await quiet();
  await page.keyboard.press("Meta+z"); await quiet();
  await page.locator("#tree .row.group[data-part]").hover(); // the buttons of a row show under the pointer
  await page.locator("#tree .row.group[data-part] .rowbtn:not(.eye)").click(); await quiet();
  assert.equal(await st("a.asm.instances.length"), 1);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 6);
  await page.keyboard.press("Meta+z"); await quiet();
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 3);
});

await step("a pattern follows its source, a copy can be dissolved, and a mirrored placement follows the part", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[2].id); }); await settle(200);
  const before = await st("a.asm.instances.length");
  const from = await st("a.asm.instances[2].pos.slice()");
  await page.locator('#inspector button[data-key="pattern"]').click(); await settle(150);
  await page.click('#pat-axis [data-v="y"]'); await settle(150);
  const count = page.locator('#inspector input[data-key="pcount"]');
  await count.fill("3"); await count.press("Enter"); await settle(150);
  const sp = page.locator('#inspector input[data-key="pspace"]');
  await sp.fill("25"); await sp.press("Enter"); await settle(150);
  await page.locator('#inspector button[data-key="pattern-go"]').click(); await quiet();
  assert.equal(await st("a.asm.instances.length"), before + 2);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.pattern).map((i) => i.pos)"), [1, 2].map((k) => [from[0], from[1] + 25 * k, from[2]]));
  assert.equal(await st("a.asm.patterns.length"), 1);
  await shot("assembly-4-pattern");
  // The source moves: the copies follow.
  const x = page.locator('#inspector input[data-key="p0"]');
  await x.fill(String(from[0] + 12)); await x.press("Enter"); await quiet();
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.pattern).map((i) => i.pos)"), [1, 2].map((k) => [from[0] + 12, from[1] + 25 * k, from[2]]));
  // The count and the spacing change from the panel of the source.
  const n = page.locator('#inspector input[data-key="pat-line-count"]');
  await n.fill("4"); await n.press("Enter"); await quiet();
  assert.equal(await st("a.asm.instances.length"), before + 3);
  const gap = page.locator('#inspector input[data-key="pat-line-spacing"]');
  await gap.fill("30"); await gap.press("Enter"); await quiet();
  assert.deepEqual(await st(`a.asm.instances.filter((i) => i.pattern).map((i) => +(i.pos[1] - ${from[1]}).toFixed(6))`), [30, 60, 90]);
  // A copy shows its pattern and dissolves into an independent placement.
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.pattern).id); }); await settle(200);
  assert.match(await page.textContent('#inspector [data-key="pattern-copy"]'), /A copy in Linear Pattern/);
  await page.click('#inspector [data-key="pattern-dissolve"]'); await quiet();
  assert.equal(await st("a.asm.instances.filter((i) => i.pattern).length"), 2);
  assert.equal(await st("a.asm.instances.length"), before + 3);
  // Mirror about the YZ plane, moved 100 along X: a placement that follows the part.
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[2].id); }); await settle(200);
  await page.locator('#inspector button[data-key="mirror"]').click(); await settle(150);
  const off = page.locator('#inspector input[data-key="moffset"]');
  await off.fill("100"); await off.press("Enter"); await settle(150);
  await page.click('#inspector [data-key="mirror-YZ"]'); await quiet();
  assert.equal(await st("a.asm.patterns.filter((p) => p.kind === 'mirror').length"), 1);
  const twin = await st("a.asm.instances.find((i) => i.pattern && a.asm.patterns.find((p) => p.id === i.pattern.id).kind === 'mirror').pos.slice()");
  const src = await st("a.asm.instances[2].pos.slice()");
  assert.ok(Math.abs(twin[0] + src[0] - 200) < 40, "the mirrored placement lies across the plane x = 100");
  assert.equal(twin[1], src[1]);
  await x.fill(String(src[0] + 20)); await x.press("Enter"); await quiet();
  const moved = await st("a.asm.instances.find((i) => i.pattern && a.asm.patterns.find((p) => p.id === i.pattern.id).kind === 'mirror').pos[0]");
  assert.ok(Math.abs(moved - (twin[0] - 20)) < 1e-6, "the mirrored placement moves the other way with the source");
  await shot("assembly-4-mirror");
  // Back to the three placements.
  for (let k = 0; k < 20 && (await st("a.asm.instances.length")) !== before; k++) { await page.keyboard.press("Meta+z"); await quiet(); }
  assert.equal(await st("a.asm.instances.length"), before);
  assert.equal(await st("a.asm.patterns === undefined"), true);
});

await step("Mirror About a Face, Pick Axis for a circular pattern, and the marks in the parts list", async () => {
  const before = await st("a.asm.instances.length");
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[2].id); }); await settle(200);
  // Mirror about the top face of the other bar: click the face in the view.
  const top = await page.evaluate(() => {
    const m = window.mill; const a = m.asm; const i = a.asm.instances[1];
    const f = a.facesOf(i.id).find((q) => q.planar && q.n[2] > 0.999);
    const w = [i.pos[0] + f.c[0], i.pos[1] + f.c[1], i.pos[2] + f.c[2]];
    const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect();
    return { x: r.left + p[0], y: r.top + p[1], z: w[2] };
  });
  if (!(await page.locator('#inspector button[data-key="mirror-face"]').count())) { await page.locator('#inspector button[data-key="mirror"]').click(); await settle(150); }
  await page.locator('#inspector button[data-key="mirror-face"]').click(); await settle(150);
  assert.equal(await st("a.tool"), "mirror");
  await page.mouse.move(top.x, top.y); await settle(150);
  await page.mouse.click(top.x, top.y); await quiet();
  assert.equal(await st("a.tool"), "move");
  const mirrored = await st("a.asm.patterns.filter((p) => p.kind === 'mirror').map((p) => p.plane)");
  assert.equal(mirrored.length, 1);
  assert.ok(Math.abs(mirrored[0].n[2]) > 0.999 && Math.abs(mirrored[0].o[2] - top.z) < 1e-6, "the plane is the plane of the clicked face");
  assert.equal(await st("a.asm.instances.length"), before + 1);
  // The mirrored placement is marked in the list, with the name of the pattern in the tooltip.
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.pattern).id); }); await settle(250);
  assert.equal(await page.locator('#tree .tag[data-key="pattern-tag"]').count(), 1);
  assert.match(await page.getAttribute('#tree .tag[data-key="pattern-tag"]', "title"), /Mirror: the mirror image of/);
  // Pick Axis: a circular pattern about the center line of a round face of the plate.
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[2].id); }); await settle(200);
  if (!(await page.locator('#inspector button[data-key="pattern-go"]').count())) { await page.locator('#inspector button[data-key="pattern"]').click(); await settle(150); }
  await page.click('#pat-kind [data-v="circle"]'); await settle(150);
  await page.locator('#inspector button[data-key="pattern-pick"]').click(); await settle(150);
  assert.equal(await st("a.tool"), "axis");
  const spots = await page.evaluate(() => {
    const m = window.mill; const a = m.asm; const b = a.placedBoxOf(a.asm.instances[0]); const r = m.viewer.dom.getBoundingClientRect();
    const xs = []; const ys = [];
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) { const p = m.viewer.project([x, y, z]); xs.push(r.left + p[0]); ys.push(r.top + p[1]); }
    const out = []; const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    for (let i = 0; i <= 30; i++) for (let j = 0; j <= 30; j++) out.push([x0 + ((x1 - x0) * i) / 30, y0 + ((y1 - y0) * j) / 30]);
    return out;
  });
  let picked = false;
  for (const [x, y] of spots) {
    await page.mouse.move(x, y);
    if (await st("!!a.hoverFace && !!a.hoverFace.face.axis")) { await page.mouse.click(x, y); picked = true; break; }
  }
  assert.ok(picked, "a round face of the plate lies under the pointer somewhere");
  await quiet();
  assert.equal(await st("a.tool"), "move");
  const circ = await st("a.asm.patterns.filter((p) => p.kind === 'circle').map((p) => p.axisOf.inst === a.asm.instances[0].id)");
  assert.deepEqual(circ, [true]);
  assert.equal(await st("a.asm.instances.length"), before + 1 + 2);
  // Moving the plate moves the axis, and the copies turn about the new place.
  const c0 = await st("a.asm.instances.filter((i) => i.pattern && a.asm.patterns.find((p) => p.id === i.pattern.id).kind === 'circle').map((i) => i.pos.slice())");
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[0].id); }); await settle(200);
  const px = page.locator('#inspector input[data-key="p0"]');
  const x0 = await st("a.asm.instances[0].pos[0]");
  await px.fill(String(x0 + 30)); await px.press("Enter"); await quiet();
  const c1 = await st("a.asm.instances.filter((i) => i.pattern && a.asm.patterns.find((p) => p.id === i.pattern.id).kind === 'circle').map((i) => i.pos.slice())");
  assert.notDeepEqual(c1, c0);
  await shot("assembly-4-axis");
  for (let k = 0; k < 20 && (await st("a.asm.instances.length")) !== before; k++) { await page.keyboard.press("Meta+z"); await quiet(); }
  assert.equal(await st("a.asm.instances.length"), before);
  assert.equal(await st("a.asm.patterns === undefined"), true);
});

await step("the Colors list of the toolbar recolors the parts by position, in one undo step", async () => {
  // The Colors button opens the list of palettes and looks, the one in use marked; a second press closes the list.
  const current = async () => { await page.click("#colorsbtn"); await settle(150); const name = await page.textContent("#menu button.on span"); await page.click("#colorsbtn"); await settle(100); return name; };
  assert.equal(await current(), "Metal");
  assert.equal(await page.isHidden("#menu"), true);
  const before = await st("a.asm.instances.map((i) => i.color)");
  await page.click("#colorsbtn"); await settle(150);
  assert.equal(await page.locator('#menu button[data-palette="Jungle"] .palchips i').count(), 8);
  const inside = await page.evaluate(() => { const r = document.getElementById("menu").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  assert.ok(inside, "the Colors list runs out of the window");
  await page.click('#menu button[data-palette="Jungle"]'); await settle(300);
  assert.equal(await page.isHidden("#menu"), true);
  const after = await st("a.asm.instances.map((i) => i.color)");
  assert.equal(await st("a.asm.palette"), "Jungle");
  assert.ok(after.every((c, k) => c !== before[k]), "every part has a new color");
  // Parts that shared a color still share one.
  assert.equal(new Set(after).size, new Set(before).size);
  assert.equal(await page.locator("#partinfo .palchips").count(), 0);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => i.color)"), before);
  assert.equal(await current(), "Metal");
  // All parts in the colors of the palette: a part in the default color of its STEP file takes a color of the palette,
  // in one undo step, and the list stays open. Off, the colors stay as they are.
  await page.evaluate(() => { window.mill.asm.asm.instances[0].color = "#cad1ee"; });
  await page.click("#colorsbtn"); await settle(150);
  const box = '#menu input[data-key="palette-all"]';
  assert.equal(await page.isChecked(box), false);
  await page.click(box); await settle(300);
  assert.equal(await page.isHidden("#menu"), false, "the list stays open");
  assert.equal(await st("a.asm.paletteAll"), true);
  const all = await st("a.asm.instances.map((i) => i.color)");
  assert.ok(all.every((c) => PALETTES.Metal.includes(c)), JSON.stringify(all));
  assert.deepEqual(all.slice(1), before.slice(1), "the parts in the palette keep their colors");
  await page.click(box); await settle(300);
  assert.equal(await st("a.asm.paletteAll"), undefined);
  assert.deepEqual(await st("a.asm.instances.map((i) => i.color)"), all);
  await page.keyboard.press("Escape"); await settle(100);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Meta+z"); await quiet();
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances[0].color"), "#cad1ee");
  await page.evaluate((c) => { window.mill.asm.asm.instances[0].color = c; }, before[0]);
  // Esc closes the list.
  await page.click("#colorsbtn"); await settle(150);
  await page.keyboard.press("Escape"); await settle(100);
  assert.equal(await page.isHidden("#menu"), true);
});

await step("hide, delete, and the file round trip", async () => {
  await page.locator("#tree .row", { hasText: "Bar:2" }).hover();
  await page.locator("#tree .row", { hasText: "Bar:2" }).locator(".rowbtn.eye").click(); await settle(300);
  assert.equal(await st("a.asm.instances[2].hidden"), true);
  const text = await st("a.text()");
  await page.evaluate(() => window.mill.asm.select(null));
  await page.locator("#tree .row", { hasText: "Bar:1" }).click(); await settle(200);
  assert.equal(await st("a.selectedInstance()?.name"), "Bar:1");
  await page.keyboard.press("Delete"); await quiet();
  assert.deepEqual(await st("a.asm.instances.map((i) => i.name)"), ["Sample Plate:1", "Bar:2"]);
  // A file opens in a tab of its own: the assembly with the unsaved change stays open beside the file, and nothing is asked.
  const before = await st("m.tabs.list().length");
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), text);
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 3 && document.querySelectorAll("#tree .row[data-id]").length === 3, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("m.tabs.list().length"), before + 1);
  // The tab that was left still has its two parts.
  const from = await st("m.tabs.list().findIndex((t) => t.active) - 1");
  await page.locator("#tabs .tab").nth(from).click();
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 2, null, { timeout: 30000 }); await quiet();
  await page.locator("#tabs .tab").nth(from + 1).click();
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 3 && document.querySelectorAll("#tree .row[data-id]").length === 3, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.instances[2].hidden"), true);
  assert.equal(await page.locator("#tree .row.suppressed").count(), 1);
});

await step("opening a part by itself puts the assembly away", async () => {
  await page.evaluate((d) => window.mill.setDocument(d), bar); await quiet();
  assert.equal(await st("a.open"), false);
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("asm"))));
  assert.equal(await page.textContent("#left .panel-title"), "Features");
  assert.ok(await page.locator('#tools [data-tool="Extrude"]').count());
  assert.equal(await st("+s.result.volume.toFixed(3)"), 2400);
  assert.ok(await page.locator("#measurebtn").isVisible());
});

await finish();
