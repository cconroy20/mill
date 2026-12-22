// Assemblies, stage 2: mates. Flat faces come together, round faces line up, and the mates hold through edits.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, url, makeStep, makeSt, boot, finish } from "./ui.mjs";

const step = makeStep("mates-");
const st = makeSt("s", "a");
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
// A bar 30 x 10 x 8 with a 4.5 mm hole 10 mm from its middle.
const bar = { format: "mill-part", version: 1, name: "Bar", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 10 }, { type: "circle", x: 10, y: 0, r: 2.25 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
] };
// World box of a placed part, and a world point of the part, worked out in the page.
const HELP = `
  const inst = (name) => a.asm.instances.find((q) => q.name === name);
  const res = (name) => a.built.get(inst(name).part).result;
  const rot = (q, v) => { const [x, y, z, w] = q; const cx = y * v[2] - z * v[1], cy = z * v[0] - x * v[2], cz = x * v[1] - y * v[0]; return [v[0] + 2 * (w * cx + y * cz - z * cy), v[1] + 2 * (w * cy + z * cx - x * cz), v[2] + 2 * (w * cz + x * cy - y * cx)]; };
  const world = (name, p) => { const i = inst(name); const r = rot(i.quat, p); return [r[0] + i.pos[0], r[1] + i.pos[1], r[2] + i.pos[2]]; };
  const zrange = (name) => { const b = res(name).bbox; const zs = []; for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) zs.push(world(name, [x, y, z])[2]); return [Math.min(...zs), Math.max(...zs)].map((v) => +v.toFixed(6)); };
`;
const ev = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; ${HELP} return ${expr}; })()`);
const screen = (name, p) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; ${HELP} const w = world(${JSON.stringify(name)}, ${JSON.stringify(p)}); const q = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + q[0], r.top + q[1]]; })()`);

await boot();
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
await page.evaluate((d) => window.mill.asm.addFile("bar.mill", JSON.stringify(d)), bar);
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2 && document.querySelectorAll("#tree .row").length === 2, null, { timeout: 30000 }); await quiet();

await step("the first part is fixed in place; the Mate tool asks for two faces", async () => {
  assert.equal(await st("a.asm.instances[0].fixed"), true);
  assert.equal(await st("!!a.asm.instances[1].fixed"), false);
  assert.ok(await page.locator("#tree .row", { hasText: "Sample Plate:1" }).locator(".tag").count());
  await page.click('#tools [data-tool="Mate"]'); await settle(200);
  assert.equal(await st("a.tool"), "mate");
  assert.match(await page.textContent("#hint"), /click a face on the part that should move/);
  assert.match(await page.textContent("#hint"), /Two flat faces make a flat mate, two round faces an axis mate/);
  // The mate types are listed before a face is picked, each with what it takes.
  const types = await page.locator('#inspector [data-key="matetypes"] .note').allTextContents();
  assert.equal(types.length, 6);
  assert.match(types[0], /Two flat faces: a flat mate.*Two round faces: an axis mate/);
  for (const [word, text] of [["Gear", types[1]], ["Hinge", types[2]], ["Slider", types[3]], ["Screw", types[4]], ["Rack", types[5]]]) assert.ok(text.startsWith(word), `${word}: ${text}`);
  assert.ok(await page.locator('#inspector #matemode [data-mode="hinge"]').count());
  // The types are explained behind the "i" button, and the types beyond Faces sit in a fold.
  assert.equal(await page.locator('#inspector [data-key="matetypes"]').isVisible(), false);
  assert.equal(await page.locator('#inspector [data-key="mate-more"]').evaluate((d) => d.open), false);
  await page.click('#inspector [data-key="explain-mate"]'); await settle(100);
  assert.equal(await page.locator('#inspector [data-key="matetypes"]').isVisible(), true);
  await shot("mates-0-types");
  await page.click('#inspector [data-key="explain-mate"]'); await settle(100);
});

await step("two clicks make a flat mate: the bar turns over onto the plate", async () => {
  const p1 = await screen("Bar:1", [-8, 0, 8]); // the top of the bar
  await page.mouse.click(p1[0], p1[1]); await settle(300);
  assert.match(await page.textContent("#hint"), /Now click the face on the other part/);
  const p2 = await screen("Sample Plate:1", [22, 0, 8]); // the top of the plate, clear of the holes and the pocket
  await page.mouse.click(p2[0], p2[1]); await quiet();
  assert.equal(await st("a.asm.mates.length"), 1);
  assert.equal(await st("a.asm.mates[0].kind"), "flat");
  assert.equal(await st("a.asm.mates[0].name"), "Flat 1");
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.deepEqual(await ev("zrange('Bar:1')"), [8, 16]); // upside down, sitting on the plate top at z = 8
  assert.ok((await ev("world('Bar:1', [0, 0, 1])[2] - world('Bar:1', [0, 0, 0])[2]")) < -0.999, "the bar is turned over");
  assert.deepEqual(await st("a.asm.instances[0].pos"), [0, 0, 0]);
  assert.ok(await page.locator("#tree .row.mate", { hasText: "Flat 1: Bar:1 to Sample Plate:1" }).count());
  assert.match(await page.textContent("#inspector h3"), /Flat Mate/);
  // The mate says what it made, and how to change it; the new mate is selected in the list.
  assert.match(await page.textContent("#toast"), /Flat mate: Bar:1 to Sample Plate:1\. .*Hold in the panel changes the mate to Parallel or Angle/);
  assert.match(await page.textContent("#hint"), /^Flat mate: Bar:1 to Sample Plate:1/);
  assert.ok(await page.locator("#tree .row.mate.selected", { hasText: "Flat 1" }).count());
  await shot("mates-1-flat");
});

await step("an axis mate lines the bar hole up with a plate hole, and the flat mate still holds", async () => {
  const problem = await ev(`(() => {
    const hb = res('Bar:1').faces.find((f) => f.axis && Math.abs(f.axis.r - 2.25) < 1e-6);
    const hp = res('Sample Plate:1').faces.find((f) => f.axis && Math.abs(f.axis.r - 2.25) < 1e-6 && f.axis.p[0] > 0 && f.axis.p[1] > 0);
    return a.addMate(inst('Bar:1').id, hb, inst('Sample Plate:1').id, hp);
  })()`);
  assert.equal(problem, null);
  await quiet();
  assert.equal(await st("a.asm.mates[1].kind"), "axis");
  assert.deepEqual(await st("a.mateErrors"), {});
  const hole = await ev("world('Bar:1', [10, 0, 4])");
  assert.ok(Math.abs(hole[0] - 23) < 1e-5 && Math.abs(hole[1] - 13) < 1e-5, `bar hole over the plate hole at 23, 13: ${hole}`);
  assert.deepEqual(await ev("zrange('Bar:1')"), [8, 16]);
  await shot("mates-2-axis");
});

await step("a gap on the flat mate lifts the bar; flush turns the bar back over", async () => {
  await page.locator("#tree .row.mate", { hasText: "Flat 1" }).click(); await settle(200);
  const gap = page.locator('#inspector input[data-key="offset"]');
  await gap.fill("5"); await gap.press("Enter"); await quiet();
  assert.deepEqual(await ev("zrange('Bar:1')"), [13, 21]);
  await page.locator('#inspector input[data-key="flip"]').check(); await quiet();
  // Flush with a gap of 5: the top of the bar is 5 above the top of the plate, and the bar is the right way up.
  assert.ok((await ev("world('Bar:1', [0, 0, 1])[2] - world('Bar:1', [0, 0, 0])[2]")) > 0.999);
  assert.deepEqual(await ev("zrange('Bar:1')"), [5, 13]);
  await page.keyboard.press("Meta+z"); await quiet();
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await ev("zrange('Bar:1')"), [8, 16]);
});

await step("the slider under the distance moves the bar live, and one undo takes the whole drag back", async () => {
  await page.evaluate(() => { const a = window.mill.asm; a.selectMate(a.asm.mates.find((m) => m.kind === "flat").id); }); await settle(200);
  const slide = (v, type) => page.evaluate(([v, type]) => { const s = document.querySelector('#inspector input[data-key="offset-slider"]'); if (v !== null) s.value = String(v); s.dispatchEvent(new Event(type, { bubbles: true })); }, [v, type]);
  await slide(2, "input"); await slide(4, "input");
  // Live, before the slider is let go.
  assert.deepEqual(await ev("zrange('Bar:1')"), [12, 20]);
  assert.equal(await page.inputValue('#inspector input[data-key="offset"]'), "4");
  await slide(null, "change"); await quiet();
  assert.equal(await st("a.asm.mates.find((m) => m.kind === 'flat').offset"), 4);
  assert.equal(await page.inputValue('#inspector input[data-key="offset-slider"]'), "4");
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await ev("zrange('Bar:1')"), [8, 16]);
});

await step("Orient lays the whole assembly on a clicked face; the mates hold and one undo brings the assembly back", async () => {
  const plate = await st("a.asm.instances[0].name");
  const gapBefore = await ev(`(() => { const p = world(${JSON.stringify(plate)}, [0, 0, 0]), b = world('Bar:1', [0, 0, 0]); return Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]); })()`);
  assert.equal(await page.isVisible("#orientbtn"), true);
  await page.click("#orientbtn"); await settle(200);
  assert.equal(await st("a.tool"), "orient");
  assert.match(await page.getAttribute("#orientbtn", "class"), /\bactive\b/);
  assert.match(await page.textContent("#hint"), /Orient: click the flat face/);
  // The front face of the plate (the face that looks along -y) is in view: click the middle of the face.
  const face = await ev(`res(${JSON.stringify(plate)}).faces.filter((q) => q.planar && q.n[1] < -0.99).map((q) => ({ c: q.c, n: q.n }))[0]`);
  const at = await screen(plate, face.c);
  await page.mouse.move(at[0], at[1]); await settle(150);
  await page.mouse.click(at[0], at[1]); await quiet();
  assert.equal(await st("a.tool"), "move");
  // The face now looks straight down and lies in the XY plane.
  const n = await ev(`rot(inst(${JSON.stringify(plate)}).quat, ${JSON.stringify(face.n)})`);
  assert.ok(Math.abs(n[2] + 1) < 1e-9, `the face looks down: ${n}`);
  assert.ok(Math.abs((await ev(`world(${JSON.stringify(plate)}, ${JSON.stringify(face.c)})`))[2]) < 1e-9);
  const box = await st("a.box()");
  assert.ok(Math.abs(box.min[0] + box.max[0]) < 1e-6 && Math.abs(box.min[1] + box.max[1]) < 1e-6, "centered over the origin");
  assert.ok(box.max[0] - box.min[0] >= box.max[1] - box.min[1] - 1e-6, "the long side runs along X");
  assert.ok(box.min[2] > -1e-6, "nothing below the XY plane");
  // The parts kept their places against each other, and every mate still holds.
  const gapAfter = await ev(`(() => { const p = world(${JSON.stringify(plate)}, [0, 0, 0]), b = world('Bar:1', [0, 0, 0]); return Math.hypot(p[0] - b[0], p[1] - b[1], p[2] - b[2]); })()`);
  assert.ok(Math.abs(gapAfter - gapBefore) < 1e-9);
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.equal(await st("a.asm.mates.length"), 2);
  await shot("mates-2a-orient");
  // A part edited in place: the picture on screen stays as it was (the turned assembly does not jump back).
  const before = { view: await st("m.viewer.getView()"), bar: await screen("Bar:1", [0, 0, 0]), far: await screen("Bar:1", [10, 5, 3]) };
  await st("a.editPart(a.asm.instances.find((q) => q.name === 'Bar:1').id)");
  await page.waitForFunction(() => window.mill.asm.editing && window.mill.state.result?.mesh && !window.mill.viewer.animating, null, { timeout: 20000 }); await settle(600);
  const local = (p) => page.evaluate((p) => { const v = window.mill.viewer; const q = v.project(p); const r = v.dom.getBoundingClientRect(); return [r.left + q[0], r.top + q[1]]; }, p);
  for (const [was, now] of [[before.bar, await local([0, 0, 0])], [before.far, await local([10, 5, 3])]]) assert.ok(Math.hypot(was[0] - now[0], was[1] - now[1]) < 1.5, `a point of the bar moved on screen: ${was} -> ${now}`);
  const up = await st("m.viewer.getView().up");
  assert.ok(Math.abs(up[2]) < 0.999, `the bar lies turned in the assembly, so up is not the Z of the bar: ${up}`);
  await shot("mates-2a-orient-edit");
  await st("a.finishEdit()"); await quiet();
  const after = await st("m.viewer.getView()");
  for (const k of ["dir", "target", "up"]) for (let i = 0; i < 3; i++) assert.ok(Math.abs(after[k][i] - before.view[k][i]) < 1e-6, `${k} of the view came back`);
  assert.deepEqual(after.up.map((v) => Math.round(v)), [0, 0, 1]);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.deepEqual(await ev("zrange('Bar:1')"), [8, 16]);
  assert.deepEqual(await st("a.asm.instances[0].pos"), [0, 0, 0]);
  // Esc leaves the tool with nothing changed.
  await page.click("#orientbtn"); await settle(150);
  await page.keyboard.press("Escape"); await settle(150);
  assert.equal(await st("a.tool"), "move");
  assert.doesNotMatch(await page.getAttribute("#orientbtn", "class") ?? "", /\bactive\b/);
});

await step("the same two faces can be held together, parallel, or at an angle", async () => {
  await page.locator("#tree .row.mate", { hasText: "Axis 1" }).hover();
  await page.locator("#tree .row.mate", { hasText: "Axis 1" }).locator(".rowbtn").click(); await quiet();
  await page.evaluate(() => { const a = window.mill.asm; a.selectMate(a.asm.mates[0].id); }); await settle(200);
  await page.click('#matekind [data-kind="angle"]'); await quiet();
  assert.equal(await st("a.asm.mates[0].kind"), "angle");
  assert.equal(await st("a.asm.mates[0].angle"), 90);
  assert.match(await page.textContent("#inspector h3"), /Angle Mate/);
  assert.deepEqual(await st("a.mateErrors"), {});
  // The top of the bar now stands square to the top of the plate.
  assert.ok(Math.abs(await ev("world('Bar:1', [0, 0, 1])[2] - world('Bar:1', [0, 0, 0])[2]")) < 1e-6);
  const ang = page.locator('#inspector input[data-key="angle"]');
  await ang.fill("30"); await ang.press("Enter"); await quiet();
  assert.ok(Math.abs((await ev("world('Bar:1', [0, 0, 1])[2] - world('Bar:1', [0, 0, 0])[2]")) + Math.cos(Math.PI / 6)) < 1e-6);
  await shot("mates-2b-angle");
  await page.click('#matekind [data-kind="parallel"]'); await quiet();
  assert.ok((await ev("world('Bar:1', [0, 0, 1])[2] - world('Bar:1', [0, 0, 0])[2]")) < -0.999999);
  for (let k = 0; k < 4; k++) { await page.keyboard.press("Meta+z"); await quiet(); }
  assert.equal(await st("a.asm.mates.length"), 2);
  assert.equal(await st("a.asm.mates[0].kind"), "flat");
  assert.deepEqual(await st("a.mateErrors"), {});
});

await step("mated parts follow: the plate is moved by typed numbers, and thickened by an edit", async () => {
  await page.locator("#tree .row", { hasText: "Sample Plate:1" }).first().click(); await settle(200);
  const x = page.locator('#inspector input[data-key="p0"]');
  await x.fill("10"); await x.press("Enter"); await quiet();
  const hole = await ev("world('Bar:1', [10, 0, 4])");
  assert.ok(Math.abs(hole[0] - 33) < 1e-5 && Math.abs(hole[1] - 13) < 1e-5, `the bar went along: ${hole}`);
  // Edit the plate in place: 12 thick instead of 8. The bar rides up on the new top face.
  await page.locator("#tree .row", { hasText: "Sample Plate:1" }).first().dblclick();
  await page.waitForFunction(() => window.mill.asm.editing && window.mill.state.result?.volume > 0, null, { timeout: 30000 }); await quiet();
  await page.evaluate(() => { const m = window.mill; m.edit(() => { m.state.doc.params.find((p) => p.name === "thick").expr = "12"; }); });
  await page.waitForFunction(() => Math.abs(window.mill.state.result.bbox.max[2] - 22) < 1e-6, null, { timeout: 30000 }); await quiet();
  await page.click('#tools [data-tool="Assembly"]');
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length >= 2, null, { timeout: 30000 }); await quiet(); await settle(600);
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.deepEqual(await ev("zrange('Bar:1')"), [12, 20]);
  await shot("mates-3-follow");
});

await step("mates survive the file, and deleting a part deletes its mates", async () => {
  const text = await st("a.text()");
  page.once("dialog", (d) => d.accept()); // the assembly has unsaved changes: the app asks before another file replaces it
  await page.evaluate(() => { window.mill.asm.marker = "before"; });
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), text);
  await page.waitForFunction(() => window.mill.asm.asm.name === "Assembly" && window.mill.asm.undoStack.length === 0, null, { timeout: 30000 });
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row.mate").length === 2, null, { timeout: 30000 }); await quiet();
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.deepEqual(await ev("zrange('Bar:1')"), [12, 20]);
  await page.locator("#tree .row.mate", { hasText: "Axis 1" }).hover();
  await page.locator("#tree .row.mate", { hasText: "Axis 1" }).locator(".rowbtn").click(); await quiet();
  assert.equal(await st("a.asm.mates.length"), 1);
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[1].id); });
  await page.keyboard.press("Delete"); await quiet();
  assert.equal(await st("a.asm.mates.length"), 0);
  assert.equal(await page.locator("#tree .row.mate").count(), 0);
});

// Two gears, a wheel 40 across and a pinion 20 across, each with a bore.
const disc = (name, r) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r }, { type: "circle", x: 0, y: 0, r: 3 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 6, op: "add" },
] });
// A point on the rim of a placed disc, on the side that faces the camera, on screen.
const rim = (name, r) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; ${HELP}
  const c = m.viewer.camera.position.clone().sub(m.viewer.controls.target);
  const i = inst(${JSON.stringify(name)}); const [x, y, z, w] = i.quat; const local = rot([-x, -y, -z, w], [c.x, c.y, c.z]);
  const k = ${r} / Math.hypot(local[0], local[1]);
  const q = m.viewer.project(world(${JSON.stringify(name)}, [local[0] * k, local[1] * k, 3])); const b = m.viewer.dom.getBoundingClientRect(); return [b.left + q[0], b.top + q[1]]; })()`);
const turnZ = (name) => ev(`(() => { const x = rot(inst(${JSON.stringify(name)}).quat, [1, 0, 0]); return +(Math.atan2(x[1], x[0]) * 180 / Math.PI).toFixed(6); })()`);

await step("a gear mate from the Mate tool: turning the wheel turns the pinion the other way, twice as fast", async () => {
  await page.evaluate((d) => window.mill.asm.addFile("wheel.mill", JSON.stringify(d)), disc("Wheel", 20));
  await page.evaluate((d) => window.mill.asm.addFile("pinion.mill", JSON.stringify(d)), disc("Pinion", 10));
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 3, null, { timeout: 30000 }); await quiet();
  await page.evaluate(() => window.mill.viewer.fit(false)); await quiet();
  await page.click('#tools [data-tool="Mate"]'); await settle(200);
  if (!(await page.locator('#inspector [data-key="mate-more"]').evaluate((d) => d.open))) await page.click('#inspector [data-key="mate-more"] summary');
  await page.click('#inspector #matemode [data-mode="gears"]'); await settle(200);
  assert.match(await page.textContent("#hint"), /Gear mate: click a round face of one gear/);
  const before = await st("a.asm.instances.map((i) => [...i.pos, ...i.quat])");
  const w = await rim("Wheel:1", 20);
  await page.mouse.click(w[0], w[1]); await settle(300);
  assert.match(await page.textContent("#hint"), /round face of the gear on the other part/);
  const p = await rim("Pinion:1", 10);
  await page.mouse.click(p[0], p[1]); await quiet();
  assert.equal(await st("a.asm.mates.length"), 1);
  assert.deepEqual(await st("[a.asm.mates[0].kind, a.asm.mates[0].name, a.asm.mates[0].ratio]"), ["gear", "Gear 1", 2]);
  assert.deepEqual(await st("a.asm.instances.map((i) => [...i.pos, ...i.quat])"), before, "nothing moves when the gear mate is made");
  assert.match(await page.textContent("#inspector h3"), /Gear Mate/);
  assert.equal(await page.inputValue('#inspector input[data-key="ratio"]'), "2");
  await page.keyboard.press("Escape"); await settle(200);
  // The wheel turned by a typed number: the pinion follows on its own center line.
  await page.locator("#tree .row", { hasText: "Wheel:1" }).first().click(); await settle(200);
  const pinionAt = await st("[...a.asm.instances.find((i) => i.name === 'Pinion:1').pos]");
  const tz = page.locator('#inspector input[data-key="a2"]');
  await tz.fill("30"); await tz.press("Enter"); await quiet();
  assert.equal(await turnZ("Wheel:1"), 30);
  assert.equal(await turnZ("Pinion:1"), -60);
  const at = await st("a.asm.instances.find((i) => i.name === 'Pinion:1').pos");
  assert.ok(at.every((v, k) => Math.abs(v - pinionAt[k]) < 1e-6), `the pinion turns in place: ${at}`);
  assert.deepEqual(await st("a.mateErrors"), {});
  await shot("mates-4-gears");
  // A new ratio, then Reverse: the pinion turns the same way as the wheel. Undo goes back step by step.
  await page.locator("#tree .row.mate", { hasText: "Gear 1" }).click(); await settle(200);
  const ratio = page.locator('#inspector input[data-key="ratio"]');
  await ratio.fill("0.5"); await ratio.press("Enter"); await quiet();
  assert.equal(await turnZ("Pinion:1"), -15);
  await page.locator('#inspector input[data-key="flip"]').check(); await quiet();
  assert.equal(await turnZ("Pinion:1"), 15);
  await page.keyboard.press("Meta+z"); await quiet();
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await turnZ("Pinion:1"), -60);
});

await step("a hinge from the Mate tool: the pinion comes onto the center line of the wheel and may turn", async () => {
  await page.keyboard.press("Escape"); await settle(200);
  await page.click('#tools [data-tool="Mate"]'); await settle(200);
  if (!(await page.locator('#inspector [data-key="mate-more"]').evaluate((d) => d.open))) await page.click('#inspector [data-key="mate-more"] summary');
  await page.click('#inspector #matemode [data-mode="hinge"]'); await settle(200);
  assert.match(await page.textContent("#hint"), /Hinge mate: click a round face/);
  const p = await rim("Pinion:1", 10);
  await page.mouse.click(p[0], p[1]); await settle(300);
  assert.match(await page.textContent("#hint"), /round face of the other part/);
  const w = await rim("Wheel:1", 20);
  await page.mouse.click(w[0], w[1]); await quiet();
  assert.equal(await st("a.asm.mates.filter((m) => m.kind === 'hinge').length"), 1);
  assert.equal(await st("a.asm.mates.find((m) => m.kind === 'hinge').name"), "Hinge 1");
  assert.deepEqual(await st("a.mateErrors"), {});
  assert.match(await page.textContent("#toast"), /Hinge mate: Pinion:1 to Wheel:1/);
  assert.match(await page.textContent("#inspector h3"), /Hinge Mate/);
  assert.ok(await page.locator("#tree .row.mate.selected", { hasText: "Hinge 1: Pinion:1 to Wheel:1" }).count());
  const a = await ev("world('Pinion:1', [0, 0, 0])");
  const b = await ev("world('Wheel:1', [0, 0, 0])");
  assert.ok(Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5, `one center line: ${a} and ${b}`);
  assert.ok(Math.abs(a[2] - b[2]) < 1e-5, `the faces are level: ${a} and ${b}`);
  // The hinge survives a turn of the pinion by typed numbers.
  await page.evaluate(() => window.mill.asm.setTool("move")); await settle(200);
  await page.locator("#tree .row", { hasText: "Pinion:1" }).first().click(); await settle(200);
  const tz = page.locator('#inspector input[data-key="a2"]');
  await tz.fill("77"); await tz.press("Enter"); await quiet();
  assert.deepEqual(await st("a.mateErrors"), {});
  await shot("mates-5-hinge");
});

await step("limits on the hinge: the turn is counted from where the parts stand, and stops at Max", async () => {
  await page.locator("#tree .row.mate", { hasText: "Hinge 1" }).first().click(); await settle(200);
  await page.check('#inspector input[data-key="limits"]'); await quiet();
  const hinge = await st("a.asm.mates.find((m) => m.kind === 'hinge')");
  assert.deepEqual([hinge.min, hinge.max, !!hinge.ref], [0, 90, true]);
  assert.match(await page.textContent('#inspector [data-key="mate-now"]'), /Turned 0° now/);
  const max = page.locator('#inspector input[data-key="max"]');
  await max.fill("30"); await max.press("Enter"); await quiet();
  // Turned 60 degrees by typed numbers, past Max (or below Min, for a center line that points the other way).
  await page.evaluate(() => window.mill.asm.setTool("move")); await settle(200);
  await page.locator("#tree .row", { hasText: "Pinion:1" }).first().click(); await settle(200);
  const tz = page.locator('#inspector input[data-key="a2"]');
  await tz.fill("137"); await tz.press("Enter"); await quiet();
  assert.deepEqual(await st("a.mateErrors"), {});
  await page.locator("#tree .row.mate", { hasText: "Hinge 1" }).first().click(); await settle(200);
  const turned = Number((await page.textContent('#inspector [data-key="mate-now"]')).match(/-?[\d.]+/)[0]);
  assert.ok(Math.abs(turned) < 1e-3 || Math.abs(turned - 30) < 1e-3, `the turn stops at an end: ${turned}`);
  await shot("mates-6-hinge-limits");
});

await finish();
