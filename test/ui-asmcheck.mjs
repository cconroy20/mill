// Assemblies, stage 3 and 4: overlap check, parts list, STEP export of the assembly, and a STEP assembly brought in as separate parts.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, url, desktop, makeStep, makeSt, boot, finish } from "./ui.mjs";

const step = makeStep("asmcheck-");
const st = makeSt("s", "a");
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const bar = { format: "mill-part", version: 1, name: "Bar", units: "mm", material: { name: "Aluminum 6061-T6", density: 2.7 }, features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
] };
const place = async (name, pos) => {
  await page.evaluate((name) => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === name).id); }, name); await settle(150);
  for (let k = 0; k < 3; k++) { const f = page.locator(`#inspector input[data-key="p${k}"]`); await f.fill(String(pos[k])); await f.press("Enter"); await settle(150); }
};

await boot();
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
await page.evaluate((d) => window.mill.asm.addFile("bar.mill", JSON.stringify(d)), bar);
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2 && document.querySelectorAll("#tree .row").length === 2, null, { timeout: 30000 }); await quiet();
await page.keyboard.press("d");
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3, null, { timeout: 30000 }); await quiet();

await step("Check Overlaps (the K key, or the Tools menu) finds the pair that shares volume, and a change clears the list", async () => {
  await page.keyboard.press("k");
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 }); await settle(300);
  assert.deepEqual(await st("a.overlapsFound"), []);
  assert.match(await page.textContent("#tree"), /No parts overlap/);
  // Sink the first bar 3 mm into a clear corner region of the plate top (z from 5 to 13; the plate top is at 8).
  await place("Bar:1", [0, -16.5, 5]);
  assert.equal(await st("a.overlapsFound"), null);
  await page.evaluate(() => window.mill.runCommand("check"));
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 }); await settle(300);
  assert.equal(await st("a.overlapsFound.length"), 1);
  const vol = await st("a.overlapsFound[0].volume");
  // The bar hangs 1.5 over the plate edge and stays clear of the round at the foot of the boss: 30 x 8.5 x 3.
  assert.ok(Math.abs(vol - 765) < 1e-3, `shared volume: ${vol} at ${await st("JSON.stringify(a.asm.instances.map((i) => i.pos))")}`);
  assert.ok(await page.locator("#tree .row.overlap", { hasText: "Sample Plate:1 and Bar:1" }).count());
  await page.locator("#tree .row.overlap").click(); await settle(200);
  await shot("asmcheck-1-overlap");
  await place("Bar:1", [0, -16.5, 8]); // resting on the plate: touching is not overlap
  await page.evaluate(() => window.mill.runCommand("check"));
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 }); await settle(300);
  assert.deepEqual(await st("a.overlapsFound"), []);
});

await step("the parts list counts each distinct part and adds up the mass", async () => {
  await page.click('#tools [data-tool="Parts List"]'); await settle(300);
  assert.match(await page.textContent("#inspector h3"), /Parts List/);
  const rows = await page.locator("#inspector table.bom tr").allTextContents();
  assert.equal(rows.length, 4);
  assert.match(rows[1], /Sample Plate\s*1/);
  assert.match(rows[2], /Bar\s*2\s*13 g/); // 2 x 2.4 cm3 x 2.7 g/cm3
  assert.match(rows[3], /Total\s*3\s*13 g/);
  assert.match(await page.textContent("#inspector"), /Parts with no material are left out/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("#inspector button", { hasText: "Save CSV" }).click()]);
  const csv = fs.readFileSync(await dl.path(), "utf8");
  assert.match(csv, /^Item,Part,Part number,Description,Vendor,Quantity,Purchased,Material/);
  assert.match(csv, /2,Bar,,,,2,,Aluminum 6061-T6,no,6\.48,12\.96,bar\.mill/);
  await shot("asmcheck-2-parts-list");
  await page.click('#tools [data-tool="Parts List"]'); await settle(200);
});

await step("a part kept out of the parts list, and a part listed with another, from the part panel", async () => {
  const sel = async () => { await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances.find((i) => i.name === "Bar:1").id); }); await settle(200); };
  const listRows = async () => { await page.click('#tools [data-tool="Parts List"]'); await settle(300); const r = await page.locator("#inspector table.bom tr").allTextContents(); const note = await page.locator('#inspector [data-key="bom-out"]').allTextContents(); await page.click('#tools [data-tool="Parts List"]'); await settle(200); return { r, note }; };
  await sel();
  await page.locator('#inspector input[data-key="in-bom"]').uncheck(); await settle(200);
  let { r, note } = await listRows();
  assert.equal(r.length, 3);
  assert.match(r[2], /Total\s*1\b/);
  assert.match(note[0], /2 placed parts are kept out/);
  await sel();
  await page.locator('#inspector input[data-key="in-bom"]').check(); await settle(200);
  await page.locator('#inspector select[data-key="bom-with"]').selectOption({ label: "Sample Plate" }); await settle(200);
  ({ r } = await listRows());
  assert.equal(r.length, 3);
  assert.match(r[1], /Sample Plate\s*1\s*13 g/); // the plate has no material: the mass is that of the two bars
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Bar').bomWith"), await st("a.asm.parts.find((p) => p.name === 'Sample Plate').id"));
  await sel();
  await page.locator('#inspector select[data-key="bom-with"]').selectOption(""); await settle(200);
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Bar').bomWith"), undefined);
});

await step("Section cuts the assembly view, and a click passes through the part that is cut away", async () => {
  await page.click("#sectionbtn"); await settle(500);
  assert.ok(await st("!!m.section.get()"));
  assert.equal(await st("m.section.get().axis"), "x");
  await shot("asmcheck-2b-section");
  // Cut at x = -10, keeping the low side: the copy of the bar far along +x is hidden, and cannot be picked.
  await page.evaluate(() => window.mill.section.set({ offset: -10, flip: false })); await settle(400);
  const far = await page.evaluate(() => { const m = window.mill; const i = m.asm.asm.instances[2]; const p = m.viewer.project([i.pos[0], i.pos[1], i.pos[2] + 4]); const r = m.viewer.dom.getBoundingClientRect(); return { x: r.left + p[0], y: r.top + p[1], id: i.id, kept: !m.viewer.isClipped([i.pos[0], i.pos[1], i.pos[2] + 4]) }; });
  if (!far.kept) assert.notEqual((await page.evaluate((f) => window.mill.viewer.pickPlaced(f.x, f.y)?.id ?? null, far)), far.id);
  else { await page.evaluate(() => window.mill.section.set({ flip: true })); await settle(300); assert.notEqual((await page.evaluate((f) => window.mill.viewer.pickPlaced(f.x, f.y)?.id ?? null, far)), far.id); }
  await page.click("#sectionbtn"); await settle(300);
  assert.equal(await st("m.section.get()"), null);
  assert.equal(await page.evaluate((f) => window.mill.viewer.pickPlaced(f.x, f.y)?.id ?? null, far), far.id);
});

await step("Measure gives exact distances between faces, edges and corners of two parts", async () => {
  await place("Bar:1", [0, -16.5, 20]); // 12 above the plate top
  await page.click("#measurebtn"); await settle(200);
  assert.ok(await st("m.measure.active()"));
  assert.equal(await st("a.selected"), null, "no part stays selected");
  assert.equal(await st("m.viewer.gizmoHelper?.visible ?? false"), false, "the move handle goes");
  assert.match(await page.textContent("#hint"), /Click a face, an edge or a corner/);
  const rows = () => page.evaluate(() => Object.fromEntries(window.mill.measure.result().rows.map((r) => [r.label, r.text])));
  const done = () => page.waitForFunction(() => { const r = window.mill.measure.result(); return r.picks.length === 2 && (r.rows.length || r.error); }, null, { timeout: 30000 });
  const pt = (name, p) => page.evaluate(([name, p]) => { const m = window.mill; const i = m.asm.asm.instances.find((q) => q.name === name); const s = m.viewer.project([i.pos[0] + p[0], i.pos[1] + p[1], i.pos[2] + p[2]]); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + s[0], r.top + s[1]]; }, [name, p]);
  // The top of the bar, then the top of the plate (8 + 12 + 8 = 28 down to 8: 20 apart).
  const a1 = await pt("Bar:1", [-8, 0, 8]);
  await page.mouse.move(a1[0], a1[1]); await settle(100);
  await page.mouse.click(a1[0], a1[1]); await settle(250);
  assert.equal((await st("m.measure.result().picks[0]")).kind, "face");
  assert.match(await page.textContent("#hint"), /Click a second face, edge or corner/);
  const a2 = await pt("Sample Plate:1", [24, 2, 8]);
  await page.mouse.click(a2[0], a2[1]); await done();
  const r = await page.evaluate(() => window.mill.measure.result());
  assert.equal(r.error, "");
  assert.notEqual(r.picks[0].inst, r.picks[1].inst, "the picks are on two parts");
  assert.match((await rows()).distance, /^20(\.0+)? mm$/);
  assert.match(await page.textContent("#measurepanel"), /20/);
  assert.ok(await page.locator("#measure-overlay line.mline").count() >= 1, "a dimension line is drawn");
  await shot("asmcheck-2c-measure");
  // A corner of the bar to a corner of the plate, through the refs the pointer finds, as exact numbers.
  await page.evaluate(() => window.mill.measure.clear());
  const corner = await page.evaluate(() => {
    const m = window.mill; const i = m.asm.asm.instances.find((q) => q.name === "Bar:1");
    const e = m.asm.built.get(i.part).result.edges.find((x) => !x.seam);
    const pose = m.viewer.placedPose(i.id);
    return { local: e.a, pose };
  });
  const cw = await page.evaluate(({ local, pose }) => { const [x, y, z, w] = pose.quat; const v = local; const cx = y * v[2] - z * v[1], cy = z * v[0] - x * v[2], cz = x * v[1] - y * v[0]; return [v[0] + 2 * (w * cx + y * cz - z * cy) + pose.pos[0], v[1] + 2 * (w * cy + z * cx - x * cz) + pose.pos[1], v[2] + 2 * (w * cz + x * cy - y * cx) + pose.pos[2]]; }, corner);
  const barInst = await st('a.asm.instances.find((q) => q.name === "Bar:1").id');
  const plateInst = await st('a.asm.instances.find((q) => q.name === "Sample Plate:1").id');
  const pf = await st(`a.built.get(a.asm.instances.find((q) => q.name === "Sample Plate:1").part).result.faces.find((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - 8) < 1e-6).id`);
  await page.evaluate(([p, inst]) => window.mill.measure.pick({ kind: "vertex", p, inst }), [cw, barInst]);
  await page.evaluate(([id, inst]) => window.mill.measure.pick({ kind: "face", id, inst }), [pf, plateInst]);
  await done();
  const r2 = await page.evaluate(() => window.mill.measure.result());
  assert.equal(r2.error, "");
  // The corner is on the top or the bottom of the bar, 20 or 12 above the plate top (z = 8). The plate's face may end
  // short of the corner across the plate, so the line runs to the nearest point of the face, which is not straight down.
  const dz = cw[2] - 8;
  assert.ok(Math.abs(dz) === 12 || Math.abs(dz) === 20, `corner at z ${cw[2]}`);
  const line = r2.lines[0];
  const len = Math.hypot(line.a[0] - line.b[0], line.a[1] - line.b[1], line.a[2] - line.b[2]);
  assert.ok(Math.abs(line.a[2] - line.b[2] - dz) < 1e-6, "the line drops to the plate top");
  assert.ok(Math.abs(Number(r2.rows.find((q) => q.label === "minimum distance").copy) - len) < 1e-3, `the distance is the length of the line: ${JSON.stringify(r2.rows)}`);
  // The pointer on an edge of the bar finds the edge, which the overlay draws.
  const edgeAt = await page.evaluate(() => {
    const m = window.mill; const i = m.asm.asm.instances.find((q) => q.name === "Bar:1");
    const res = m.asm.built.get(i.part).result; const pose = m.viewer.placedPose(i.id);
    const rot = (v) => { const [x, y, z, w] = pose.quat; const cx = y * v[2] - z * v[1], cy = z * v[0] - x * v[2], cz = x * v[1] - y * v[0]; return [v[0] + 2 * (w * cx + y * cz - z * cy) + pose.pos[0], v[1] + 2 * (w * cy + z * cx - x * cz) + pose.pos[1], v[2] + 2 * (w * cz + x * cy - y * cx) + pose.pos[2]]; };
    const r = m.viewer.dom.getBoundingClientRect();
    for (const e of res.edges) {
      if (e.seam || e.type !== "LINE") continue;
      const s = m.viewer.project(rot(e.m));
      const ref = m.measure.refAt(r.left + s[0], r.top + s[1]);
      if (ref?.kind === "edge") return { x: r.left + s[0], y: r.top + s[1], ref };
    }
    return null;
  });
  assert.ok(edgeAt, "an edge of the bar is found under the pointer");
  await page.evaluate(() => window.mill.measure.clear());
  await page.mouse.move(edgeAt.x, edgeAt.y); await settle(150);
  assert.equal(await page.locator("#measure-overlay polyline.medge.hover").count(), 1, "the edge under the pointer is drawn");
  // A grid on the top of the bar and a ruler from the bar to the plate, in the assembly.
  await page.click('#measurepanel .mmode [data-mode="grid"]'); await settle(100);
  const top = await pt("Bar:1", [-8, 0, 8]);
  await page.mouse.move(top[0], top[1]); await page.mouse.click(top[0], top[1]); await settle(200);
  const grid = await page.evaluate(() => window.mill.measure.aids().find((x) => x.kind === "grid"));
  assert.ok(grid && Math.abs(grid.o[2] - 28) < 1e-6, `a grid lies on the top of the bar (z 28): ${JSON.stringify(grid?.o)}`);
  await page.click('#measurepanel .mmode [data-mode="ruler"]'); await settle(100);
  await page.mouse.click(top[0], top[1]); await settle(150);
  await page.mouse.click(a2[0], a2[1]); await settle(200);
  const ruler = await page.evaluate(() => window.mill.measure.aids().find((x) => x.kind === "ruler"));
  assert.ok(ruler && Math.abs(ruler.a[2] - 28) < 1e-6 && Math.abs(ruler.b[2] - 8) < 1e-6, `a ruler runs from the bar top to the plate top: ${JSON.stringify(ruler)}`);
  await shot("asmcheck-2d-ruler");
  await page.click('#measurepanel [data-key="clear-aids"]'); await settle(100);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("m.measure.active()"), false);
  assert.equal(await page.locator("#measurepanel").count(), 0);
});

let stepText = "";
await step("Export writes the whole assembly as one STEP file", async () => {
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  assert.deepEqual(await page.locator("#menu button span").allTextContents(), ["Drawing", "For 3D Printing", "Picture", "Movie", "STEP", ...(desktop ? ["IGES"] : []), "STL", "3MF", "OBJ", "GLB", "Parts list", "Parts list by sub-assembly"]); // IGES comes with the native kernel
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#menu button", { hasText: "STEP" }).click()]);
  assert.equal(dl.suggestedFilename(), "Assembly.step");
  stepText = fs.readFileSync(await dl.path(), "utf8");
  assert.ok(stepText.startsWith("ISO-10303-21"));
  for (const name of ["Sample Plate:1", "Bar:1", "Bar:2"]) assert.ok(stepText.includes(name), `${name} is named in the file`);
});

await step("Export writes the whole assembly as one GLB file, the parts in their places and colors", async () => {
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#menu button", { hasText: "GLB" }).click()]);
  assert.equal(dl.suggestedFilename(), "Assembly.glb");
  const bytes = fs.readFileSync(await dl.path());
  fs.writeFileSync(new URL("./shots/asmcheck-assembly.glb", import.meta.url), bytes);
  assert.equal(bytes.readUInt32LE(0), 0x46546c67);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));
  assert.deepEqual(json.nodes.slice(1).map((n) => n.name), ["Sample Plate:1", "Bar:1", "Bar:2"]);
  assert.equal(json.meshes.length, 2); // the two bars share one mesh
  assert.equal(json.nodes[2].mesh, json.nodes[3].mesh);
  // The places in the file are the places in the assembly, in meters.
  const want = await st("a.asm.instances.map((i) => i.pos.map((v) => +(v / 1000).toFixed(6)))");
  assert.deepEqual(json.nodes.slice(1).map((n) => n.translation.map((v) => +v.toFixed(6))), want);
  assert.equal(json.materials.length, 2);
});

await step("Export writes the whole assembly as STL and as 3MF, each part in its place", async () => {
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  const [stl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#menu button", { hasText: "STL" }).click()]);
  assert.equal(stl.suggestedFilename(), "Assembly.stl");
  const bytes = fs.readFileSync(await stl.path());
  const tris = await st("a.asm.instances.reduce((n, i) => n + a.built.get(i.part).result.mesh.indices.length / 3, 0)");
  assert.equal(bytes.readUInt32LE(80), tris);
  assert.equal(bytes.length, 84 + 50 * tris);
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  const [mf] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#menu button", { hasText: "3MF" }).click()]);
  assert.equal(mf.suggestedFilename(), "Assembly.3mf");
  const model = fs.readFileSync(await mf.path()).toString("utf8");
  assert.equal(model.match(/<object /g).length, 2, "the two bars share one object");
  const shifts = [...model.matchAll(/<item objectid="\d+" transform="([^"]+)"\/>/g)].map((r) => r[1].split(" ").slice(9).map(Number));
  assert.deepEqual(shifts, await st("a.asm.instances.map((i) => i.pos.map((v) => +v.toFixed(9)))"));
});

await step("the drawing of the assembly opens in the drawing dialog: one isometric view with balloons over the parts list; the part numbers are set there and saved with the assembly", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 120000 }); };
  const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  await page.locator("#menu button", { hasText: "Drawing" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  // A new drawing of an assembly: the isometric view by itself, at the scale of the sheet, without a name; no
  // dimensions of a part, and none of the controls that only a part drawing has.
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#drawprev .handle[data-grp^="view:"]')].map((e) => e.dataset.grp)), ["view:iso"]);
  for (const id of ["#dd-section", "#dd-detadd", "#dd-gdt", "#dd-material", "#dd-style"]) assert.equal(await page.locator(id).count(), 0, `no ${id} for an assembly`);
  const text = await svgText();
  assert.ok(!text.includes("ISOMETRIC"), "the main view has no name");
  for (const want of ["ASSEMBLY", "ITEM", "PART NUMBER", "DESCRIPTION", "MATERIAL", "QTY", "SAMPLE PLATE", "BAR", "2X"]) assert.ok(text.includes(want), `the sheet shows ${want}`);
  // A balloon for each part: the item number in a circle, with a leader that ends in an arrowhead on the part.
  const balloons = await page.evaluate(() => [...document.querySelectorAll('#drawprev .dim[data-key^="balloon:"]')].map((g) => g.getAttribute("data-key")).sort());
  assert.deepEqual(balloons, ["balloon:1", "balloon:2"]);
  // The part number of the plate set in the panel goes to the parts list.
  await page.locator(".ddlg-detail[data-item]", { hasText: "Sample Plate" }).locator('input[id^="dd-itemnum"]').fill("MA-0101"); await waitPreview();
  assert.ok((await svgText()).includes("MA-0101"), "the part number in the parts list");
  assert.deepEqual(await st("a.asm.drawing.items"), { [await st("a.asm.parts.find((p) => p.name === 'Sample Plate').id")]: { number: "MA-0101" } });
  await shot("asmcheck-2d-drawing");
  // The drawing of each made part follows the assembly. The menu over the preview opens the drawing of a part in the
  // same window, with the controls of a part drawing.
  const menu = () => page.evaluate(() => [...document.querySelectorAll("#dd-partpage option")].map((o) => o.textContent));
  assert.deepEqual(await menu(), ["Assembly", "1. Sample Plate", "2. Bar"]);
  // The arrows beside the menu step through the sheets in the order of the PDF: the assembly, then each part.
  const shown = () => page.evaluate(() => document.querySelector("#dd-partpage").selectedOptions[0].textContent);
  assert.equal(await page.isDisabled("#dd-pageprev"), true, "nothing before the assembly");
  for (const want of ["1. Sample Plate", "2. Bar"]) {
    await page.click("#dd-pagenext"); await waitPreview();
    assert.equal(await shown(), want);
  }
  assert.equal(await page.isDisabled("#dd-pagenext"), true, "nothing after the last part");
  for (const want of ["1. Sample Plate", "Assembly"]) {
    await page.click("#dd-pageprev"); await waitPreview();
    assert.equal(await shown(), want);
  }
  // A flag note beside a balloon: the number of the last general note in a triangle by the balloon and in the list.
  await page.click("#dd-flagadd");
  assert.match(await page.innerText("#drawstatus"), /^Click a balloon/);
  const bb = await page.locator('#drawprev .dim[data-key="balloon:2"] polygon').first().boundingBox();
  await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.flags.map((f) => [f.target.dim, f.note])"), [["balloon:2", 2]]);
  assert.equal(await page.locator('#drawprev .handle[data-grp="flag:0"]').count(), 1);
  assert.match(await page.innerText('.ddlg-flagrow[data-flag="0"]'), /^Balloon 2/);
  const words0 = await svgText();
  assert.ok(words0.includes("ALL DIMENSIONS ARE IN MILLIMETERS.") && !words0.includes("2. ALL DIMENSIONS ARE IN MILLIMETERS."), "the flagged note takes the triangle");
  await shot("asmcheck-2d-flag");
  assert.match(await page.textContent("#dd-partnote"), /^2 made parts, each on sheets of their own after the assembly/);
  assert.equal(await page.isVisible("#dd-check"), false, "no check of an assembly drawing");
  await page.selectOption("#dd-partpage", { label: "2. Bar" });
  await waitPreview();
  let words = await svgText();
  assert.ok(words.includes("BAR") && !words.includes("ASSEMBLY") && !words.includes("ITEM"), `the drawing of the bar: ${words.join("|")}`);
  assert.ok(words.includes("QTY") && words.includes("2"), "the count placed in the title block");
  for (const id of ["#dd-gdt", "#dd-material", "#dd-chooseviews", "#dd-style"]) assert.equal(await page.locator(id).count(), 1, `${id} for the drawing of a part`);
  assert.equal(await page.locator("#dd-partsheets").count(), 0);
  assert.equal(await page.isVisible("#dd-check"), true, "the check of a part drawing");
  // A change goes to the drawing kept with the part: the part number shows on the sheet of the bar and in the parts list.
  await page.fill("#dd-num", "MA-0200"); await page.press("#dd-num", "Tab"); await waitPreview();
  assert.ok((await svgText()).includes("MA-0200"));
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Bar').doc.drawing.number"), "MA-0200");
  await page.click("#dd-check");
  await page.waitForSelector("#dd-checkres", { timeout: 120000 });
  await page.click("#dd-checkdone");
  await shot("asmcheck-2d-partpage");
  await page.selectOption("#dd-partpage", { label: "Assembly" });
  await waitPreview();
  words = await svgText();
  assert.ok(words.includes("ASSEMBLY") && words.includes("MA-0200"), "the parts list takes the number of the drawing of the bar");
  assert.equal(await page.locator("#dd-partsheets").count(), 1);
  assert.equal(await page.isVisible("#dd-check"), false);
  const grab = async (sel) => {
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click(sel)]);
    return dl;
  };
  const pages = (pdfBytes) => pdfBytes.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length;
  const pdf = await grab("#dd-pdfbtn");
  assert.equal(pdf.suggestedFilename(), "Assembly-drawing.pdf");
  const bytes = fs.readFileSync(await pdf.path());
  assert.equal(pages(bytes), 3, "the assembly, the plate and the bar");
  assert.equal(bytes.toString("latin1").match(/\(MA-0200\) Tj/g)?.length, 2, "the number in the parts list and on the drawing of the bar");
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.ok(bytes.length > 3000, `a real drawing: ${bytes.length} bytes`);
  fs.writeFileSync(new URL("./shots/asmcheck-assembly-drawing.pdf", import.meta.url), bytes);
  const pdfText = bytes.toString("latin1");
  for (const want of ["ASSEMBLY", "ITEM", "QTY", "SAMPLE PLATE", "BAR", "MA-0101", "1", "2"]) assert.ok(pdfText.includes(`(${want}) Tj`), `the PDF shows ${want}`);
  assert.ok((pdfText.match(/\(2\) Tj/g) ?? []).length >= 2, "the quantity 2 of the bars and the balloon of item 2");
  const dxf = await grab("#dd-dxfbtn");
  const dxfText = fs.readFileSync(await dxf.path(), "utf8");
  assert.match(dxfText, /ENTITIES/);
  for (const want of ["ASSEMBLY", "SAMPLE PLATE", "BAR", "QTY", "MA-0101"]) assert.ok(dxfText.includes(want), `the DXF shows ${want}`);
  // Without the drawings of the parts the PDF is the assembly alone.
  await page.click("#dd-partsheets"); await waitPreview();
  assert.equal(await page.isVisible("#dd-partpage"), false);
  assert.equal(await st("a.asm.drawing.partSheets"), false);
  assert.equal(pages(fs.readFileSync(await (await grab("#dd-pdfbtn")).path())), 1);
  await page.click("#dd-partsheets"); await waitPreview();
  assert.equal(await st("a.asm.drawing.partSheets ?? null"), null);
  await page.click("#dd-close"); await settle(200);
  // The change made in the dialog is one step of undo.
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.drawing ?? null"), null);
  await page.keyboard.press("Meta+Shift+z"); await quiet();
  assert.equal(await st("a.asm.drawing.items !== undefined"), true);
});

await step("Reset drawing, from the drawing of a part: Reset this part, or Reset all with the drawing of the assembly; one step of undo", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 120000 }); };
  const before = await st("JSON.stringify([a.asm.drawing, a.asm.parts.map((p) => p.doc.drawing ?? null)])");
  assert.ok(await st("a.asm.drawing.flags.length") > 0);
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  await page.locator("#menu button", { hasText: "Drawing" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  await page.selectOption("#dd-partpage", { label: "2. Bar" }); await waitPreview();
  await page.check("#dd-bottom"); await waitPreview();
  assert.equal(await st("a.asm.parts.find((p) => p.name === 'Bar').doc.drawing.views.bottom"), true);
  await page.click("#dd-resetall");
  assert.match(await page.textContent("#dd-resetask"), /Reset all does the same to the assembly drawing and to the one part drawing/);
  assert.equal(await page.textContent("#dd-resetyes"), "Reset this part");
  await shot("asmcheck-2e-resetask");
  await page.click("#dd-resetallyes"); await waitPreview();
  const bar = await st("a.asm.parts.find((p) => p.name === 'Bar').doc.drawing");
  assert.equal(bar.number, "MA-0200", "the part number stays");
  assert.equal(bar.views.bottom, false);
  assert.equal(await page.isChecked("#dd-bottom"), false, "the panel shows the drawing of the bar as reset");
  assert.equal(await st("a.asm.drawing.flags.length"), 0, "the drawing of the assembly is reset too");
  assert.equal(await st("a.asm.drawing.items"), undefined);
  await page.click("#dd-close"); await settle(200);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("JSON.stringify([a.asm.drawing, a.asm.parts.map((p) => p.doc.drawing ?? null)])"), before, "one undo takes back the reset and the change before it");
});

await step("an item drawn again on a sheet of its own, a section that cuts each part on its own, and the isometric view exploded, each set in the parts list of the drawing dialog", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 120000 }); };
  const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
  const before = await st("JSON.stringify(a.asm.drawing)");
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  await page.locator("#menu button", { hasText: "Drawing" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  const plateId = await st("a.asm.parts.find((p) => p.name === 'Sample Plate').id");
  const barId = await st("a.asm.parts.find((p) => p.name === 'Bar').id");
  const rowOf = (name) => page.locator(".ddlg-detail[data-item]", { hasText: name });
  // The plate drawn again: a second sheet with ITEM 1 and the name of the plate in its title block, and no parts list.
  assert.equal(await page.isVisible("#dd-pages"), false);
  await rowOf("Sample Plate").locator('input[id^="dd-itemsheet"]').check(); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.itemSheets"), [plateId]);
  assert.equal(await page.locator("#dd-pages button").count(), 2);
  await page.click('#dd-pages button[data-v="2"]'); await settle(150);
  const two = await svgText();
  assert.ok(two.includes("ITEM 1") && two.includes("SAMPLE PLATE") && two.includes("2 OF 2") && !two.includes("PART NUMBER"), `the sheet of the plate: ${two.join("|")}`);
  await page.click('#dd-pages button[data-v="1"]'); await settle(150);
  await rowOf("Sample Plate").locator('input[id^="dd-itemsheet"]').uncheck(); await waitPreview();
  assert.equal(await st("a.asm.drawing.itemSheets ?? null"), null);
  assert.equal(await page.isVisible("#dd-pages"), false);
  // A section: Add section turns on the front and top views and draws SECTION A-A in place of the front view.
  await page.click("#dd-sx-add"); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.sections"), [{ axis: "y", offset: 0, replaces: true }]);
  assert.deepEqual(await st("[a.asm.drawing.views.front, a.asm.drawing.views.top]"), [true, true]);
  assert.ok((await svgText()).includes("SECTION A-A"), "the section on the sheet");
  // The bar left whole by hand, and back to the default.
  const whole = rowOf("Bar").locator('input[id^="dd-itemwhole"]');
  assert.equal(await whole.isChecked(), false, "a bar is cut by default");
  await whole.check(); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.whole"), { [barId]: true });
  await whole.uncheck(); await waitPreview();
  assert.equal(await st("a.asm.drawing.whole ?? null"), null);
  await page.click("#dd-sx-del0"); await waitPreview();
  assert.equal(await page.locator('input[id^="dd-itemwhole"]').count(), 0, "no section, no choice");
  // The isometric view exploded: the spacing, and a direction and a distance set by hand for the bars.
  assert.equal(await page.locator('select[id^="dd-itemexdir"]').count(), 0);
  await page.check("#dd-explode"); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.explode"), {});
  assert.equal(await st("a.asm.drawing.views.iso"), true);
  await page.fill("#dd-spread", "2"); await waitPreview();
  await rowOf("Bar").locator('select[id^="dd-itemexdir"]').selectOption("+x"); await waitPreview();
  await rowOf("Bar").locator('input[id^="dd-itemexd"]').fill("40"); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.explode"), { spread: 2, items: { [barId]: { dir: "+x", dist: 40 } } });
  assert.equal(await page.locator('#drawprev .dim[data-key^="balloon:"]').count(), 2, "a balloon on each part, moved");
  await shot("asmcheck-2d-exploded");
  await rowOf("Bar").locator('select[id^="dd-itemexdir"]').selectOption(""); await waitPreview();
  await rowOf("Bar").locator('input[id^="dd-itemexd"]').fill(""); await waitPreview();
  assert.deepEqual(await st("a.asm.drawing.explode"), { spread: 2 });
  await page.uncheck("#dd-explode"); await waitPreview();
  assert.equal(await st("a.asm.drawing.explode ?? null"), null);
  await page.click("#dd-close"); await settle(200);
  // The changes of the dialog are one step of undo.
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("JSON.stringify(a.asm.drawing)"), before);
});

await step("a sub-assembly takes one line in the drawing of the assembly, or its parts lines of their own; its own drawing lists its parts", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 120000 }); };
  const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
  // The two bars become the sub-assembly Bar Pair.
  await page.evaluate(() => {
    const a = window.mill.asm;
    a.edit(() => {
      a.asm.groups = [{ id: "gbars", name: "Bar Pair" }];
      const bar = a.asm.parts.find((p) => p.name === "Bar").id;
      for (const i of a.asm.instances) if (i.part === bar) i.group = "gbars";
    });
    a.render();
  });
  await quiet();
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  await page.locator("#menu button", { hasText: "Drawing" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  let text = await svgText();
  assert.ok(text.includes("BAR PAIR") && text.includes("SAMPLE PLATE") && !text.includes("BAR") && !text.includes("2X"), `one line for the sub-assembly: ${text.join("|")}`);
  await page.click("#dd-subparts"); await waitPreview();
  text = await svgText();
  assert.ok(text.includes("BAR") && text.includes("2X") && !text.includes("BAR PAIR"), "the bars on a line of their own");
  assert.equal(await st("a.asm.drawing.subassembliesAsParts"), true);
  await page.click("#dd-close"); await settle(200);
  // The drawing of the sub-assembly, from its menu: the two bars, under the name of the sub-assembly.
  await page.click('#tree .row.group[data-group="gbars"]', { button: "right" }); await settle(150);
  await page.locator("#menu button", { hasText: "Drawing…" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  text = await svgText();
  assert.ok(text.includes("BAR PAIR") && text.includes("BAR") && text.includes("2X") && !text.includes("SAMPLE PLATE"), `the parts of the sub-assembly: ${text.join("|")}`);
  assert.equal(await page.locator("#dd-subparts").count(), 0, "no sub-assemblies inside");
  await page.locator(".ddlg-detail[data-item]", { hasText: "Bar" }).locator('input[id^="dd-itemnum"]').fill("MA-0300"); await waitPreview();
  assert.ok((await svgText()).includes("MA-0300"));
  assert.deepEqual(await st("a.asm.groups[0].drawing.items"), { [await st("a.asm.parts.find((p) => p.name === 'Bar').id")]: { number: "MA-0300" } });
  await page.click("#dd-close"); await settle(200);
});

await step("a sub-assembly drawn on a sheet of its own carries its own parts list; a quantity written as AR and the materials in the general notes", async () => {
  const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !/^(Updating|Drawing the views)/.test(document.querySelector("#drawstatus")?.textContent ?? ""), null, { timeout: 120000 }); };
  const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
  const before = await st("JSON.stringify(a.asm.drawing)");
  await page.click('#filebtns [data-tool="Export"]'); await settle(200);
  await page.locator("#menu button", { hasText: "Drawing" }).click();
  await page.waitForSelector("#drawdlg", { timeout: 120000 });
  await waitPreview();
  const rowOf = (name) => page.locator(".ddlg-detail[data-item]", { hasText: name });
  if (await page.isChecked("#dd-subparts")) { await page.click("#dd-subparts"); await waitPreview(); }
  // Bar Pair on a sheet of its own: the parts list of the sub-assembly, with the part number set on its own drawing.
  await rowOf("Bar Pair").locator('input[id^="dd-itemsheet"]').check(); await waitPreview();
  await page.click('#dd-pages button[data-v="2"]'); await settle(150);
  const two = await svgText();
  assert.ok(two.includes("BAR PAIR") && two.includes("PART NUMBER") && two.includes("MA-0300") && two.includes("2 OF 2"), `the sheet of the sub-assembly: ${two.join("|")}`);
  assert.equal(await page.evaluate(() => document.querySelectorAll("#drawprev svg circle").length > 0), true, "balloons on the sheet of the sub-assembly");
  await page.click('#dd-pages button[data-v="1"]'); await settle(150);
  // The bars on lines of their own, with the material of the bar.
  await page.click("#dd-subparts"); await waitPreview();
  // A quantity written by hand stands in the QTY column.
  const plateId = await st("a.asm.parts.find((p) => p.name === 'Sample Plate').id");
  await rowOf("Sample Plate").locator('input[id^="dd-itemqty"]').fill("AR"); await waitPreview();
  assert.ok((await svgText()).includes("AR"), "AR in the parts list");
  assert.equal(await st(`a.asm.drawing.items[${JSON.stringify(plateId)}].qty`), "AR");
  // The materials go to the general notes, and the MATERIAL column goes.
  assert.ok((await svgText()).includes("MATERIAL"));
  await page.check("#dd-matnotes"); await waitPreview();
  const t = await svgText();
  assert.ok(!t.includes("MATERIAL") && t.some((x) => /MATERIAL OF ITEM/.test(x)), `the materials in the notes: ${t.filter((x) => /MATERIAL/.test(x)).join("|")}`);
  assert.equal(await st("a.asm.drawing.materialNotes"), true);
  await shot("asmcheck-2d-subsheet");
  await page.click("#dd-close"); await settle(200);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("JSON.stringify(a.asm.drawing)"), before);
});

await step("a drawing of more than 100 placed parts besides the hardware is refused at once, with a message that points to the sub-assemblies", async () => {
  await page.evaluate(async () => {
    const a = window.mill.asm;
    const base = a.asm.instances.find((i) => !i.hidden);
    const added = 101 - a.asm.instances.filter((i) => !i.hidden).length;
    for (let k = 0; k < added; k++) a.asm.instances.push({ ...base, id: `big${k}`, group: undefined });
    try {
      await a.openDrawing();
    } finally {
      a.asm.instances.splice(a.asm.instances.length - added, added);
    }
  });
  assert.match(await page.textContent("#toast"), /at most 100 placed parts besides the hardware; this assembly has 101\. Draw a sub-assembly instead/);
  assert.equal(await page.locator("#drawdlg").count(), 0, "no dialog");
});

await step("a STEP file with several solids comes in as separate parts, each in its place", async () => {
  const size = await st("(() => { const t = document.querySelector('#partinfo').textContent; return t.match(/[\\d.]+ × [\\d.]+ × [\\d.]+/)[0]; })()");
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 0, null, { timeout: 30000 });
  await page.evaluate((text) => window.mill.asm.addFile("rig.step", text), stepText);
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3 && document.querySelectorAll("#tree .row").length === 3, null, { timeout: 120000 }); await quiet();
  // The plate is the only solid with its face count, so the plate takes its name from the file; the two bars cannot be told apart by the file.
  assert.deepEqual(await st("a.asm.instances.map((i) => i.name)"), ["Sample Plate:1", "rig-2:1", "rig-3:1"]);
  assert.equal(await st("a.asm.parts.length"), 3);
  assert.match(await page.textContent("#partinfo"), new RegExp(size.replace(/[.×]/g, (c) => (c === "." ? "\\." : c))));
  // One undo takes all three back out.
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 0);
  await page.keyboard.press("Meta+Shift+z"); await quiet(); await settle(1500);
  assert.equal(await st("a.asm.instances.length"), 3);
  await shot("asmcheck-3-step-assembly");
});

await step("File > Open on a STEP file with several solids opens an assembly in a new tab", async () => {
  const tabs = await st("m.tabs.list().length");
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.step", text, path: null }), stepText);
  await page.waitForFunction((n) => window.mill.tabs.list().length === n + 1 && window.mill.asm.active && window.mill.asm.asm.instances.length === 3, tabs, { timeout: 120000 }); await quiet();
  assert.equal(await st("a.asm.name"), "rig");
  assert.equal(await st("a.asm.parts.length"), 3);
  assert.equal(await st("m.tabs.list().find((t) => t.active).kind"), "assembly");
});

await step("the drawing of a part from a STEP assembly squares the part with the views, its long side across the sheet and its broad face toward the front view", async () => {
  // A plate standing on edge in its own frame (drawn on YZ: 80 along y, 50 along z, 12 thick), placed 10 degrees off flat.
  const edge = { format: "mill-part", version: 1, name: "Edge", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" }] };
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 0, null, { timeout: 30000 });
  await page.evaluate((d) => window.mill.asm.addFile(`${d.name}.mill`, JSON.stringify(d)), edge);
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 1, null, { timeout: 30000 }); await quiet();
  const t = (-80 * Math.PI) / 360;
  await page.evaluate((q) => { window.mill.asm.asm.instances[0].quat = q; }, [0, Math.sin(t), 0, Math.cos(t)]);
  const text = await page.evaluate(async () => { const a = window.mill.asm; return new TextDecoder().decode(await window.mill.kernel.asmSTEP(await a.placedRefs())); });
  page.once("dialog", (d) => d.accept());
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 0, null, { timeout: 30000 });
  await page.evaluate((text) => window.mill.asm.addFile("tipped.step", text), text);
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 1 && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 120000 }); await quiet();
  const got = await page.evaluate(async () => {
    const a = window.mill.asm;
    const [sheetPage] = a.drawingParts(undefined, {});
    const inst = a.asm.instances[0];
    const faces = a.built.get(inst.part).result.faces.filter((f) => f.planar).sort((p, q) => q.area - p.area);
    const turn = (q, v) => {
      const [x, y, z, w] = q;
      const c = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
      return [v[0] + 2 * (w * c[0] + y * c[2] - z * c[1]), v[1] + 2 * (w * c[1] + z * c[0] - x * c[2]), v[2] + 2 * (w * c[2] + x * c[1] - y * c[0])];
    };
    const q = sheetPage.ref.turn;
    const dot = Math.abs(q.reduce((s, x, k) => s + x * inst.quat[k], 0));
    // The drawing window of the app has the solids on the main kernel by now (placedRefs builds them there); with helper kernels, as in the desktop app, a part is built in a helper first.
    await a.placedRefs();
    const sheet = await window.mill.kernel.asmPartSheet(sheetPage.ref);
    return {
      types: a.asm.parts[0].doc.features.map((f) => f.type),
      broad: turn(q, faces[0].n).map((x) => Math.abs(+x.toFixed(6))),
      side: turn(q, faces[2].n).map((x) => Math.abs(+x.toFixed(6))),
      angle: +((360 / Math.PI) * Math.acos(Math.min(1, dot))).toFixed(3),
      drawn: sheet.prims.length > 0,
    };
  });
  // The part keeps the frame of the file. The drawing turns the broad face toward the front view (into the sheet, y)
  // and the 80 mm side across the sheet, leaving the 50 mm side up (z).
  assert.ok(got.angle > 10, `turned from the placement: ${got.angle}`);
  delete got.angle;
  assert.deepEqual(got, { types: ["import"], broad: [0, 1, 0], side: [0, 0, 1], drawn: true });
});

await finish();
