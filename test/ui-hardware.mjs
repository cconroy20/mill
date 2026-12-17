// The hardware library in an assembly: the panel, a screw and a washer added, the same screw twice, the parts list, and a mate.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, url, makeStep, makeSt, boot, finish } from "./ui.mjs";

const step = makeStep("hardware-");
const st = makeSt("s", "a");
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const count = (n) => page.waitForFunction((n) => window.mill.asm.asm.instances.length === n && document.querySelectorAll("#tree .row[data-inst], #tree .row").length >= n, n, { timeout: 30000 });

await boot();
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });

await step("the Hardware panel opens with a screw, its table numbers and their source", async () => {
  await page.click('#tools [data-tool="Hardware"]'); await settle(200);
  const text = await page.textContent("#inspector");
  assert.match(text, /Hardware/);
  assert.equal(await page.inputValue('#inspector select[data-key="hw-kind"]'), "shcs");
  assert.equal(await page.inputValue('#inspector select[data-key="hw-size"]'), "M6");
  assert.match(text, /Head diameter\s*10 mm/);
  assert.match(text, /ISO 4762:2004, Table 1/);
  assert.doesNotMatch(text, /Sketch/);
  // Escape closes the panel, as it closes the Shapes panel; the button opens the panel again.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("a.showHardware"), false);
  await page.click('#tools [data-tool="Hardware"]'); await settle(200);
  assert.equal(await st("a.showHardware"), true);
});

await step("Add places an M4 x 12 screw; a second Add places one more of the same part", async () => {
  await page.selectOption('#inspector select[data-key="hw-size"]', "M4"); await settle(150);
  assert.match(await page.textContent("#inspector"), /Head diameter\s*7 mm/);
  const len = page.locator('#inspector input[data-key="hw-length"]');
  await len.fill("12"); await len.press("Tab"); await settle(150);
  assert.equal(await page.textContent('#inspector [data-key="hw-add"]'), "Add");
  await page.click('#inspector [data-key="hw-add"]'); await count(2); await quiet();
  assert.equal(await st("a.asm.parts[1].name"), "Socket head cap screw ISO 4762 M4 x 12");
  assert.equal(await st("a.asm.parts[1].source"), "ISO 4762");
  assert.equal(await st("a.asm.parts[1].doc.features.length"), 4);
  // The panel is still open for the next piece.
  assert.equal(await st("a.showHardware"), true);
  await page.click('#inspector [data-key="hw-add"]'); await count(3); await quiet();
  assert.equal(await st("a.asm.parts.length"), 2);
  // The screws stand clear of the plate and of each other.
  await page.evaluate(() => window.mill.runCommand("check"));
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 });
  assert.deepEqual(await st("a.overlapsFound"), []);
});

await step("a washer and a dowel pin of a typed length", async () => {
  assert.equal(await st("a.showHardware"), true); // Check leaves the panel open
  await page.selectOption('#inspector select[data-key="hw-kind"]', "washer"); await settle(150);
  assert.equal(await page.locator('#inspector input[data-key="hw-length"]').count(), 0);
  assert.match(await page.textContent("#inspector"), /Outside diameter\s*9 mm/);
  await page.click('#inspector [data-key="hw-add"]'); await count(4); await quiet();
  await page.selectOption('#inspector select[data-key="hw-kind"]', "pin"); await settle(150);
  assert.equal(await page.inputValue('#inspector select[data-key="hw-size"]'), "4"); // the diameter follows the M4 washer
  await page.selectOption('#inspector select[data-key="hw-size"]', "6"); await settle(150);
  const len = page.locator('#inspector input[data-key="hw-length"]');
  await len.fill("-3"); await len.press("Tab"); await settle(100);
  assert.ok(await len.evaluate((e) => e.classList.contains("bad")));
  await len.fill("24"); await len.press("Enter"); await count(5); await quiet();
  assert.deepEqual(await st("a.asm.parts.map((p) => p.name).slice(2)"), ["Plain washer ISO 7089 M4", "Dowel pin ISO 8734 6 x 24"]);
  await shot("hardware-1-panel");
});

await step("the parts list counts the hardware and gives a mass; undo takes the pin back out", async () => {
  await page.click('#tools [data-tool="Parts List"]'); await settle(300);
  const text = await page.textContent("#inspector table.bom");
  assert.match(text, /Socket head cap screw ISO 4762 M4 x 12\s*2\s*[\d.]+ g/);
  assert.match(text, /Dowel pin ISO 8734 6 x 24\s*1\s*5\.\d+ g/); // 6 mm x 24 mm of steel is a little over 5 g
  await page.click('#tools [data-tool="Parts List"]'); await settle(200);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 4);
  await page.keyboard.press("Meta+Shift+z"); await quiet(); await settle(800);
  assert.equal(await st("a.asm.instances.length"), 5);
  await shot("hardware-2-placed");
});

await step("a screw under a name of its own keeps its size in the parts list and in Part Info", async () => {
  if (await st("a.showHardware")) await page.click('#tools [data-tool="Hardware"]');
  const id = await st("a.asm.instances.find((i) => i.part === a.asm.parts[1].id).id");
  await page.evaluate((id) => window.mill.asm.select(id), id); await settle(300);
  const name = page.locator('#inspector input[data-key="name"]');
  await name.fill("Arm screw"); await name.press("Enter"); await settle(300);
  assert.equal(await st(`a.asm.instances.find((i) => i.id === ${JSON.stringify(id)}).name`), "Arm screw");
  const row = page.locator(`#tree .row[data-id="${id}"]`).first(); // also listed under Hardware at the top
  assert.equal(await row.locator(".name").textContent(), "Arm screw");
  assert.equal(await row.locator(".tag").first().textContent(), "M4 x 12");
  assert.equal(await page.textContent('#inspector [data-key="info-part"] b'), "Cap screw M4 x 12");
  assert.equal(await page.getAttribute('#inspector [data-key="info-part"]', "title"), "Socket head cap screw ISO 4762 M4 x 12");
  assert.equal(await page.locator('#inspector [data-key="info-file"]').count(), 0, "the standard is not a file");
  await page.keyboard.press("Escape"); await page.keyboard.press("Meta+z"); await quiet();
  assert.match(await st(`a.asm.instances.find((i) => i.id === ${JSON.stringify(id)}).name`), /^Socket head cap screw ISO 4762 M4 x 12/);
});

await step("inch, button head and countersunk screws: grouped Type list, inch length, sources", async () => {
  await page.click('#tools [data-tool="Hardware"]'); await settle(200);
  assert.deepEqual(await page.$$eval('#inspector select[data-key="hw-kind"] optgroup', (g) => g.map((x) => x.label)), ["Metric screws", "Inch screws", "Nuts, washers and pins"]);
  await page.selectOption('#inspector select[data-key="hw-kind"]', "shcs_in"); await settle(150);
  assert.equal(await page.inputValue('#inspector select[data-key="hw-size"]'), "1/4-20"); // the metric size has no inch twin
  assert.ok((await page.$$eval('#inspector select[data-key="hw-size"] option', (o) => o.map((x) => x.value))).includes("#10-32"));
  let text = await page.textContent("#inspector");
  assert.match(text, /Head diameter\s*0\.375 in/);
  assert.match(text, /Unbrako Engineering Guide/);
  const len = page.locator('#inspector input[data-key="hw-length"]');
  assert.equal(await len.inputValue(), "1"); // the length restarts at 1 in
  await len.fill("1.5"); await len.press("Enter"); await count(6); await quiet();
  assert.equal(await st("a.asm.parts[a.asm.parts.length - 1].name"), "Inch socket head cap screw ASME B18.3 1/4-20 x 1.5");
  await page.selectOption('#inspector select[data-key="hw-kind"]', "bhcs"); await settle(150);
  assert.equal(await page.inputValue('#inspector input[data-key="hw-length"]'), "20"); // millimeters again, restarting at 20
  await page.selectOption('#inspector select[data-key="hw-size"]', "M5"); await settle(150);
  assert.match(await page.textContent("#inspector"), /ISO 7380-1:2022, Table 1/);
  await page.selectOption('#inspector select[data-key="hw-kind"]', "fhcs"); await settle(150);
  assert.equal(await page.inputValue('#inspector select[data-key="hw-size"]'), "M5");
  assert.match(await page.textContent("#inspector"), /Head diameter\s*11\.2 mm/);
  assert.match(await page.textContent("#inspector"), /ISO 10642:1997, Table 1/);
  await page.selectOption('#inspector select[data-key="hw-kind"]', "shcs"); await settle(150);
  await page.selectOption('#inspector select[data-key="hw-size"]', "M20"); await settle(150);
  assert.match(await page.textContent("#inspector"), /Head diameter\s*30 mm/);
  assert.doesNotMatch(await page.textContent("#inspector"), /Sketch/);
  await shot("hardware-3-families");

});

await step("Insert: a click on a counterbored hole seats an M4 screw on the floor of the counterbore, with two mates", async () => {
  if (!(await st("a.showHardware"))) await page.click('#tools [data-tool="Hardware"]');
  await settle(200);
  await page.selectOption('#inspector select[data-key="hw-kind"]', "shcs"); await settle(100);
  await page.selectOption('#inspector select[data-key="hw-size"]', "M10"); await settle(100); // the hole will set the size
  const len = page.locator('#inspector input[data-key="hw-length"]');
  await len.fill("12"); await len.press("Tab"); await settle(100);
  await page.click('#inspector [data-key="hw-insert"]'); await settle(200);
  assert.equal(await st("a.tool"), "insert");
  assert.match(await page.textContent("#hint"), /click a hole/);
  // The wall of the counterbore of the hole at (23, 13), seen from above: click its screen position.
  await page.click("#viewbtns >> text=Top"); await quiet();
  const before = await st("a.asm.instances.length");
  const pt = await page.evaluate(() => {
    const m = window.mill; const a = m.asm; const host = a.asm.instances[0];
    const faces = a.facesOf(host.id);
    const cb = faces.find((f) => f.axis && Math.abs(f.axis.r - 4) < 1e-3 && Math.abs(f.axis.p[0] - 23) < 1e-3 && Math.abs(f.axis.p[1] - 13) < 1e-3);
    // A point on the wall, a little down from the top face.
    const w = [host.pos[0] + 23 + 4 * Math.cos(2.3), host.pos[1] + 13 + 4 * Math.sin(2.3), host.pos[2] + 6];
    const [x, y] = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return { x: r.left + x, y: r.top + y, id: cb.id };
  });
  await page.mouse.move(pt.x, pt.y); await settle(150);
  await page.mouse.click(pt.x, pt.y);
  await page.waitForFunction((n) => window.mill.asm.asm.instances.length === n + 1 && !window.mill.asm.inserting, before, { timeout: 30000 }); await quiet();
  const got = await st("(() => { const i = a.asm.instances[a.asm.instances.length - 1]; const host = a.asm.instances[0]; return { name: a.asm.parts.find((p) => p.id === i.part).name, rel: i.pos.map((v, k) => +(v - host.pos[k]).toFixed(4)), quat: i.quat.map((v) => +v.toFixed(4)), mates: a.asm.mates.slice(-2).map((m) => m.kind), errors: a.mateErrors, size: a.hw.size }; })()");
  assert.equal(got.name, "Socket head cap screw ISO 4762 M4 x 12");
  assert.equal(got.size, "M4");
  assert.deepEqual(got.rel, [23, 13, 4]); // the bearing face of the head on the floor of the counterbore, 4 below the top
  assert.deepEqual(got.mates, ["axis", "flat"]);
  assert.deepEqual(got.errors, {});
  // The screw does not cut into the plate.
  await page.evaluate(() => window.mill.runCommand("check"));
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 });
  assert.deepEqual(await st("a.overlapsFound"), []);
  await shot("hardware-3-inserted");
});

await step("Every hole like the one clicked: the other three holes are filled in one step, and one undo takes the three out", async () => {
  assert.equal(await st("a.tool"), "insert");
  await page.check('#inspector input[data-key="hw-every"]'); await settle(100);
  const before = await st("a.asm.instances.length");
  // The hole at (-23, -13) and its two free twins; the hole at (23, 13) already holds a screw and is passed over.
  const n = await page.evaluate(async () => {
    const a = window.mill.asm; const host = a.asm.instances[0];
    const bore = a.facesOf(host.id).find((f) => f.axis && Math.abs(f.axis.r - 2.25) < 1e-3 && Math.abs(f.axis.p[0] + 23) < 1e-3 && Math.abs(f.axis.p[1] + 13) < 1e-3);
    return a.insertHardware(host.id, bore, [0, 0, 1]);
  });
  assert.equal(n, 3);
  await quiet();
  assert.equal(await st("a.asm.instances.length"), before + 3);
  assert.deepEqual(await st("a.mateErrors"), {});
  const zs = await st("a.asm.instances.slice(-3).map((i) => +(i.pos[2] - a.asm.instances[0].pos[2]).toFixed(4))");
  assert.deepEqual(zs, [4, 4, 4]);
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await st("a.tool"), "move");
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), before);
  await page.keyboard.press("Meta+Shift+z"); await quiet(); await settle(800);
  assert.equal(await st("a.asm.instances.length"), before + 3);
  await page.click("#viewbtns >> text=Iso"); await quiet();
  await shot("hardware-4-every-hole");
});

await step("a dowel pin in the bore of the boss ends level with the top of the boss", async () => {
  const n = await page.evaluate(async () => {
    const a = window.mill.asm; const host = a.asm.instances[0];
    a.hw.kind = "pin"; a.hw.length = 16; a.hw.everyHole = false; a.hw.fromHole = true;
    const bore = a.facesOf(host.id).find((f) => f.axis && Math.abs(f.axis.r - 5) < 1e-3 && Math.hypot(f.axis.p[0], f.axis.p[1]) < 1e-3);
    return a.insertHardware(host.id, bore, [0, 0, 1]);
  });
  assert.equal(n, 1); await quiet();
  const got = await st("(() => { const i = a.asm.instances[a.asm.instances.length - 1]; const host = a.asm.instances[0]; return { name: a.asm.parts.find((p) => p.id === i.part).name, rel: i.pos.map((v, k) => +(v - host.pos[k]).toFixed(4)), flip: a.asm.mates[a.asm.mates.length - 1].flip, errors: a.mateErrors }; })()");
  assert.equal(got.name, "Dowel pin ISO 8734 10 x 16");
  assert.deepEqual(got.rel, [0, 0, 2]); // 16 long, top at 18
  assert.equal(got.flip, true);
  assert.deepEqual(got.errors, {});
});

await step("a screw with a washer: the washer rests on the part and the head on the washer", async () => {
  // The bore of the boss from below, with an M10 screw: the washer (20 mm) lies on the underside of the plate.
  const before = await st("a.asm.instances.length");
  const n = await page.evaluate(async () => {
    const a = window.mill.asm; const host = a.asm.instances[0];
    Object.assign(a.hw, { kind: "shcs", length: 25, everyHole: false, fromHole: true, washer: true });
    const bore = a.facesOf(host.id).find((f) => f.axis && Math.abs(f.axis.r - 5) < 1e-3 && Math.hypot(f.axis.p[0], f.axis.p[1]) < 1e-3);
    const n = await a.insertHardware(host.id, bore, [0, 0, -1]);
    a.hw.washer = false;
    return n;
  });
  assert.equal(n, 1); await quiet();
  assert.equal(await st("a.asm.instances.length"), before + 2);
  const got = await st("(() => { const host = a.asm.instances[0]; const two = a.asm.instances.slice(-2).map((i) => ({ name: a.asm.parts.find((p) => p.id === i.part).name, z: +(i.pos[2] - host.pos[2]).toFixed(4), down: +i.quat[3].toFixed(4) })); return { two, mates: a.asm.mates.slice(-4).map((m) => m.kind), errors: a.mateErrors }; })()");
  assert.deepEqual(got.two.map((t) => t.name), ["Socket head cap screw ISO 4762 M10 x 25", "Plain washer ISO 7089 M10"]);
  assert.deepEqual(got.two.map((t) => t.z), [-2, 0]); // the washer is 2 thick: the head bears 2 below the underside
  assert.deepEqual(got.mates, ["axis", "axis", "flat", "flat"]);
  assert.deepEqual(got.errors, {});
  // Neither piece cuts into the plate or into the other, and the pin put in from above is clear of the screw end... the pin is in the same bore, so that pair alone overlaps.
  await page.evaluate(() => window.mill.runCommand("check"));
  await page.waitForFunction(() => window.mill.asm.overlapsFound !== null, null, { timeout: 60000 });
  const pairs = await st("a.overlapsFound.map((o) => [o.a, o.b].map((id) => a.asm.instances.find((i) => i.id === id).name.replace(/:\\d+$/, '')).sort().join(' + '))");
  assert.deepEqual(pairs, ["Dowel pin ISO 8734 10 x 16 + Socket head cap screw ISO 4762 M10 x 25"]);
  // Take the screw and washer out again for the steps that follow.
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), before);
});

await step("the Mates list folds the mates of hardware into one line for each kind of hardware", async () => {
  // Four screws and a pin were put into holes: ten mates, shown as two lines.
  assert.equal(await st("a.asm.mates.length"), 10);
  assert.equal(await page.locator("#tree .row.mate").count(), 0);
  const groups = page.locator("#tree .row.mategroup");
  assert.equal(await groups.count(), 2);
  assert.match(await groups.nth(0).textContent(), /^Cap screw M4 x 12\s*8 mates/);
  assert.match(await groups.nth(1).textContent(), /^Pin 10 x 16\s*2 mates/);
  // A click opens the group; the rows inside name the piece, and a row opens its mate.
  await groups.nth(0).click(); await settle(200);
  const rows = page.locator("#tree .row.mate.child");
  assert.equal(await rows.count(), 8);
  assert.match(await rows.nth(0).textContent(), /^Axis \d+: piece \d+ to Sample Plate:1/);
  await rows.nth(1).click(); await settle(200);
  assert.match(await page.textContent("#inspector"), /Flat Mate/);
  // The three ways to hold the faces fit inside the panel.
  const fits = await page.evaluate(() => { const seg = document.getElementById("matekind").getBoundingClientRect(); const box = document.getElementById("inspector").getBoundingClientRect(); return seg.right <= box.right - 8; });
  assert.ok(fits, "the Hold choices run out of the panel");
  await shot("hardware-5-mate-groups");
  // Folding the group lets go of the selected mate.
  await page.locator("#tree .row.mategroup").nth(0).click(); await settle(200);
  assert.equal(await page.locator("#tree .row.mate.child").count(), 0);
  assert.equal(await st("a.selectedMate"), null);
  // A mate made by hand between two ordinary parts keeps its own line (covered by the mates suite); a mate that is not met opens its group.
  await page.evaluate(() => { const a = window.mill.asm; const m = a.asm.mates[0]; m.b.face = { name: "gone.face", type: "CYLINDRE", c: [0, 0, 0], n: [0, 0, 1] }; a.solve(); });
  await settle(300);
  assert.ok(await page.locator("#tree .row.mategroup.error.open").count() === 1);
  assert.equal(await page.locator("#tree .row.mate.child.error").count(), 1);
});

await finish();
