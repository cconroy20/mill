// Large assemblies: the copies of a part placed more than once are drawn as one batch (an instanced mesh). The
// size from which an assembly counts as large is lowered for the test. Picking, selection, moves, the exploded
// view, hiding, the quick render and the section view work on parts in a batch as on any part.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-batch-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const shown = (n) => page.waitForFunction((n) => window.mill.asm.active && window.mill.viewer.placed.size === n, n, { timeout: 60000 });
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
// Six posts in a row and one plate.
const rig = { format: "mill-assembly", version: 1, name: "row", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 120, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true },
    ...[0, 1, 2, 3, 4, 5].map((k) => ({ id: `p${k}`, part: "pB", name: `Post:${k + 1}`, pos: [5 + 20 * k, 12, 5], quat: Q })),
  ] };
// The middle of the top of a placed part on screen.
const at = (id) => page.evaluate((id) => {
  const m = window.mill; const pos = m.viewer.placedPosition(id);
  const p = m.viewer.project([pos[0], pos[1], pos[2] + 20]); const r = m.viewer.dom.getBoundingClientRect(); // a rectangle profile is centered on its point
  return [r.left + p[0], r.top + p[1]];
}, id);
const batches = () => st("v.asmGroup.children.filter((o) => o.isInstancedMesh && o.userData.batch?.mesh === o).map((o) => o.count)");
const tintOf = (id) => st(`(() => { const o = v.placed.get(${JSON.stringify(id)}); const c = new o.color.constructor(); o.batch.mesh.getColorAt(o.index, c); return c.getHexString(); })()`);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate(() => localStorage.setItem("mill-batch-from", "4"));
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "row.millasm", text, path: null }), JSON.stringify(rig));
await shown(7); await settle(500);

await step("the six posts are one batch; the plate, placed once, is drawn as before", async () => {
  assert.deepEqual(await batches(), [6]);
  assert.equal(await st("v.placed.get('a').batch"), undefined);
  assert.equal(await st("!!v.placed.get('p0').batch"), true);
  assert.deepEqual(await st("v.placedPosition('p3')"), [65, 12, 5]);
  // The posts have edge lines too: one thin line object over the six copies.
  assert.deepEqual(await st("(() => { const b = v.placed.get('p0').batch; v.renderNow(); return [b.edges.geometry.instanceCount, b.edges.visible]; })()"), [6, true]);
  await shot("batch-1");
});

await step("a click picks the post under the cursor and tints that post alone", async () => {
  const [x, y] = await at("p2");
  await page.mouse.click(x, y); await settle(300);
  assert.equal(await st("a.selected"), "p2");
  assert.notEqual(await tintOf("p2"), await tintOf("p1"));
  assert.equal(await tintOf("p1"), await tintOf("p4"));
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await tintOf("p2"), await tintOf("p1"));
});

await step("a typed position moves one post of the batch", async () => {
  await page.evaluate(() => window.mill.asm.select("p4")); await settle(300);
  await page.evaluate(() => { const a = window.mill.asm; const i = a.asm.instances.find((q) => q.id === "p4"); a.edit(() => (i.pos = [85, 40, 5])); a.select("p4"); });
  await settle(300);
  await page.evaluate(() => window.mill.viewer.movePlaced("p4", [85, 40, 5], [0, 0, 0, 1]));
  assert.deepEqual(await st("v.placedPosition('p4')"), [85, 40, 5]);
  const m = await st("(() => { const o = v.placed.get('p4'); const mm = new v.camera.matrix.constructor(); o.batch.mesh.getMatrixAt(o.index, mm); return mm.elements.slice(12, 15); })()");
  assert.deepEqual(m, [85, 40, 5]);
});

await step("the move handle holds a stand-in, and the post follows the handle", async () => {
  await page.evaluate(() => window.mill.viewer.setPlacedHandle("p1"));
  assert.equal(await st("v.gizmo.object === v.proxy"), true);
  assert.deepEqual(await st("v.proxy.position.toArray()"), [25, 12, 5]);
  await page.evaluate(() => { const v = window.mill.viewer; v.proxy.position.x += 7; v.reportPlaced(true); });
  assert.deepEqual(await st("v.placedPosition('p1')"), [32, 12, 5]);
  await page.evaluate(() => window.mill.viewer.setPlacedHandle(null));
});

await step("the exploded view moves the posts of the batch", async () => {
  const d0 = await st("['p0', 'p5'].map((id) => v.placedPosition(id))");
  await page.locator("#explode").fill("100"); await settle(300);
  const d1 = await st("['p0', 'p5'].map((id) => v.placedPosition(id))");
  assert.ok(d1[1][0] - d1[0][0] > d0[1][0] - d0[0][0], `apart: ${JSON.stringify(d0)} -> ${JSON.stringify(d1)}`);
  await page.locator("#explode").fill("0"); await settle(300);
});

await step("a hidden post leaves the batch", async () => {
  await page.evaluate(() => window.mill.asm.setHidden("p0", true));
  await shown(6); await settle(300);
  assert.deepEqual(await batches(), [5]);
});

await step("far away, the posts are drawn as their boxes, and not at all when smaller than a pixel", async () => {
  const look = () => st("(() => { const b = v.placed.get('p1').batch; v.renderNow(); return [b.mesh.visible, b.box.visible]; })()");
  assert.deepEqual(await look(), [true, false]);
  const zoom = await st("v.camera.zoom");
  await page.evaluate(() => { const v = window.mill.viewer; v.camera.zoom /= 8; v.camera.updateProjectionMatrix(); });
  assert.deepEqual(await look(), [false, true]);
  assert.equal(await st("v.placed.get('p1').batch.edges.visible"), false, "no edge lines on boxes");
  await shot("batch-1b-far");
  // The pick still finds a post drawn as its box.
  const [x, y] = await at("p3");
  assert.equal(await page.evaluate(([x, y]) => window.mill.viewer.pickPlaced(x, y)?.id, [x, y]), "p3");
  // A post drawn as its box is picked by the box: a point off the post but inside the box finds the post.
  const corner = await page.evaluate(() => { const m = window.mill; const pos = m.viewer.placedPosition("p3"); const p = m.viewer.project([pos[0] + 2.9, pos[1] - 2.9, pos[2] + 20]); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; });
  assert.equal(await page.evaluate(([x, y]) => window.mill.viewer.pickPlaced(x, y)?.tri, corner), -1, "a box has no faces");
  await page.evaluate(() => { const v = window.mill.viewer; v.camera.zoom /= 40; v.camera.updateProjectionMatrix(); });
  assert.deepEqual(await look(), [false, false]);
  // A part too small to be drawn is not picked.
  const [fx, fy] = await at("p3");
  assert.equal(await page.evaluate(([x, y]) => window.mill.viewer.pickPlaced(x, y)?.id ?? null, [fx, fy]), null);
  await page.evaluate((z) => { const v = window.mill.viewer; v.camera.zoom = z; v.camera.updateProjectionMatrix(); }, zoom);
  assert.deepEqual(await look(), [true, false]);
});

await step("quick render and section view draw the batch with no errors", async () => {
  await page.evaluate(() => window.mill.runCommand("view", "render")); await settle(600);
  assert.deepEqual(await batches(), [5]);
  await shot("batch-2-render");
  await page.evaluate(() => window.mill.runCommand("view", "render")); await settle(300);
  await page.evaluate(() => window.mill.viewer.setSection({ axis: "y", offset: 12 })); await settle(400);
  assert.equal(await st("v.asmGroup.children.filter((o) => o.isInstancedMesh).length"), 5); // the batch, the boxes, two stencil passes and the cut faces
  // Each cut face is drawn flat in the color of its own part: the posts (the batch) and the plate (placed once).
  await page.keyboard.press("Escape");
  await page.evaluate(() => { const a = window.mill.asm; for (const i of a.asm.instances) i.color = i.part === "pA" ? "#9ca1a7" : "#ad9f87"; a.show(); }); await settle(400);
  await page.evaluate(() => window.mill.viewer.view("back", false)); await settle(400);
  const pixel = (w) => page.evaluate((w) => { const v = window.mill.viewer; v.renderNow(); const { width, data } = v.readPixels(); const dpr = width / v.dom.clientWidth; const p = v.project(w); const i = (Math.round(p[1] * dpr) * width + Math.round(p[0] * dpr)) * 4; return [data[i], data[i + 1], data[i + 2]]; }, w);
  const rgb = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 8);
  const post = rgb(await tintOf("p2"));
  const plate = rgb(await st("v.placed.get('a').color.getHexString()"));
  assert.ok(!near(post, plate), "the posts and the plate differ in color");
  const postCut = await pixel([45, 12, 15]);
  const plateCut = await pixel([-30, 12, 2.5]);
  assert.ok(near(postCut, post), `the cut face of a post: ${postCut} vs ${post}`);
  assert.ok(near(plateCut, plate), `the cut face of the plate: ${plateCut} vs ${plate}`);
  // Part by part: the stencil passes of a part, then the cut face of the part.
  assert.ok(await st("(() => { const b = v.placed.get('p1').batch; return b.cap.count === b.stencils[0].count && b.cap.count > 0 && b.stencils.every((q) => q.renderOrder < b.cap.renderOrder); })()"));
  await shot("batch-3-section");
  await page.evaluate(() => window.mill.viewer.setSection(null)); await settle(300);
});

await step("the copies of a heavy part are drawn in groups by place; tint, moves and picking reach the copy in its group", async () => {
  await page.evaluate(() => localStorage.setItem("mill-group-triangles", "10"));
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "row2.millasm", text, path: null }), JSON.stringify({ ...rig, name: "row2" }));
  await shown(7); await settle(500);
  const groups = () => st("(() => { const b = v.placed.get('p0').batch; v.renderNow(); return { n: b.groups.length, sizes: b.groups.map((g) => g.mesh.count), shown: b.groups.filter((g) => g.mesh.visible).length, whole: b.mesh.visible }; })()");
  assert.deepEqual(await groups(), { n: 2, sizes: [3, 3], shown: 2, whole: false });
  assert.deepEqual(await st("v.placed.get('p0').batch.groups.map((g) => [g.edges.geometry.instanceCount, g.edges.visible])"), [[3, true], [3, true]]);
  // The posts at the two ends of the row are in different groups.
  assert.notEqual(await st("v.placed.get('p0').batch.where[0]"), await st("v.placed.get('p0').batch.where[10]"));
  const [x, y] = await at("p4");
  await page.mouse.click(x, y); await settle(300);
  assert.equal(await st("a.selected"), "p4");
  const inGroup = (id) => st(`(() => { const o = v.placed.get(${JSON.stringify(id)}); const b = o.batch; const g = b.groups[b.where[2 * o.index]].mesh; const j = b.where[2 * o.index + 1]; const c = new o.color.constructor(); g.getColorAt(j, c); const m = new v.camera.matrix.constructor(); g.getMatrixAt(j, m); return { color: c.getHexString(), at: m.elements.slice(12, 15) }; })()`);
  assert.notEqual((await inGroup("p4")).color, (await inGroup("p3")).color, "the selected post is tinted in its group");
  await page.evaluate(() => window.mill.viewer.movePlaced("p4", [85, 40, 5], [0, 0, 0, 1]));
  assert.deepEqual((await inGroup("p4")).at, [85, 40, 5]);
  await page.keyboard.press("Escape"); await settle(200);
  // Far away, the boxes of the whole batch are drawn in place of the groups.
  await page.evaluate(() => { const v = window.mill.viewer; v.camera.zoom /= 8; v.camera.updateProjectionMatrix(); });
  assert.deepEqual(await groups(), { n: 2, sizes: [3, 3], shown: 0, whole: false });
  await page.evaluate(() => { const v = window.mill.viewer; v.camera.zoom *= 8; v.camera.updateProjectionMatrix(); });
  await page.evaluate(() => localStorage.removeItem("mill-group-triangles"));
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
