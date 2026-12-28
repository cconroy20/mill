// What is under the pointer: the edge that wins near a face, a hover that follows a view moving under a still
// pointer, the pointer leaving the view, and in an assembly a pick that sees the parts as drawn at rest, through
// the section view too.
import assert from "node:assert/strict";
import { page, settle, url, makeStep, makeSt, finish } from "./ui.mjs";

const step = makeStep("pick-", 5);
const st = makeSt("v", "a");
// The point on screen of a point of the model.
const screenOf = (p) => page.evaluate((p) => {
  const v = window.mill.viewer;
  v.camera.updateMatrixWorld();
  const q = new v.camera.position.constructor(...p).project(v.camera);
  const r = v.renderer.domElement.getBoundingClientRect();
  return [r.left + ((q.x + 1) / 2) * r.width, r.top + ((1 - q.y) / 2) * r.height];
}, p);
// A view at a given number of pixels to the millimeter.
const look = (dir, target, pxPerMm, up = [0, 0, 1]) => page.evaluate(([dir, target, px, up]) => {
  const v = window.mill.viewer;
  const zoom = (px * (v.camera.top - v.camera.bottom)) / v.renderer.domElement.clientHeight;
  v.setView({ dir, target, zoom, up }, false);
}, [dir, target, pxPerMm, up]);
// The hover is set by a frame after the pointer or the view moves; a busy machine draws it late, so wait for the value.
const hoverIs = (kind) => page.waitForFunction((k) => (window.mill.viewer.hover?.kind ?? null) === k, kind, { timeout: 5000 }).catch(() => {});
const XY = { kind: "base", name: "XY" };

await page.goto(url); await page.evaluate(() => { localStorage.clear(); localStorage.setItem("mill-batch-from", "4"); }); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

// ---------- the part window ----------
await page.evaluate((doc) => window.mill.setDocument(doc), { format: "mill-part", version: 1, name: "Block", units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" }] });
await page.waitForFunction(() => window.mill.viewer.faceMeta && [...window.mill.viewer.faces?.values?.() ?? []].length === 6, null, { timeout: 60000 });
await settle(500);

await step("an edge hidden behind the part does not keep the pointer from the edge in view beside the hidden edge", async () => {
  // Looking down at 30 degrees from the +y side: the far bottom edge (y = -20, z = 0) is hidden behind the top face
  // and shows on screen 2.5 mm inside the far top edge (y = -20, z = 5). At 2 pixels to the millimeter, a pointer
  // 0.5 mm off the hidden edge is 1 pixel from the hidden edge and 4 from the edge in view.
  const s = Math.sin(Math.PI / 6), c = Math.cos(Math.PI / 6);
  await look([0, s, c], [0, 0, 2.5], 2);
  await settle(200);
  assert.ok(Math.abs((await st("v.pixelsPerUnit()")) - 2) < 1e-6);
  const up = [0, -c, s]; // up on screen, in the model
  const [x, y] = await screenOf([0, -20 + 0.5 * up[1], 0.5 * up[2]]);
  const p = await st(`v.pick(${x}, ${y}, { faces: true, edges: true })`);
  assert.equal(p?.kind, "edge", `picked ${JSON.stringify(p)}`);
  assert.deepEqual((await st(`v.edgeMeta(${p.id}).m`)).map((q) => Math.round(q * 1000) / 1000), [0, -20, 5]);
  // The hover shows the same edge.
  await page.mouse.move(x, y); await settle(150);
  assert.deepEqual(await st("v.hover"), { kind: "edge", id: p.id });
});

await step("the hover follows a view that moves under a still pointer, and leaves with the pointer", async () => {
  await look([0, 0.001, 1], [0, 0, 2.5], 4);
  await settle(200);
  const [x, y] = await screenOf([0, 0, 5]);
  await page.mouse.move(x, y); await settle(150);
  await hoverIs("face");
  assert.equal((await st("v.hover"))?.kind, "face");
  // The view moves 200 mm aside with the pointer still: nothing is under the pointer now.
  await look([0, 0.001, 1], [200, 0, 2.5], 4);
  await settle(150); await hoverIs(null);
  assert.equal(await st("v.hover"), null, "the hover of the face before the view moved stays lit");
  await look([0, 0.001, 1], [0, 0, 2.5], 4);
  await settle(150); await hoverIs("face");
  assert.equal((await st("v.hover"))?.kind, "face", "the face is under the pointer again");
  // Off the view.
  await page.mouse.move(5, 400); await settle(150); await hoverIs(null);
  assert.equal(await st("v.hover"), null);
});

// ---------- an assembly drawn in batches ----------
const plate = { format: "mill-part", version: 1, name: "Plate", units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: 0, y: 0, r: 10 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" }] };
const Q = [0, 0, 0, 1];
const row = { format: "mill-assembly", version: 1, name: "row", units: "mm", parts: [{ id: "pP", name: "Plate", doc: plate }],
  instances: [
    ...[0, 100, 200, 300].map((x, k) => ({ id: `p${k}`, part: "pP", name: `Plate:${k + 1}`, pos: [x, 0, 0], quat: Q })),
    { id: "up", part: "pP", name: "Plate:5", pos: [0, 0, 100], quat: Q },
  ] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "row.millasm", text, path: null }), JSON.stringify(row));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.built.size === 1 && window.mill.viewer.placed.size === 5, null, { timeout: 60000 });
await settle(600);

await step("a pick while the view still counts as moving sees the parts as drawn at rest: a hole is a hole", async () => {
  assert.equal(await st("[...v.placed.values()].every((o) => !!o.batch)"), true, "the copies are drawn as one batch");
  // About 40 pixels across a plate: drawn whole at rest, as a box while the view moves.
  await look([0, -0.001, 1], [150, 0, 2.5], 0.55);
  await settle(500);
  const [hx, hy] = await screenOf([100, 0, 2.5]); // the middle of the hole of Plate:2
  const [bx, by] = await screenOf([120, 0, 5]); // the plate of Plate:2 beside the hole
  assert.equal(await st(`v.pickPlaced(${hx}, ${hy})`), null, "at rest the pointer looks through the hole");
  assert.equal((await st(`v.pickPlaced(${bx}, ${by})`))?.id, "p1");
  await page.evaluate(() => { window.mill.viewer.movingUntil = performance.now() + 60000; });
  assert.equal(await st(`v.pickPlaced(${hx}, ${hy})`), null, "while the view counts as moving, the hole is picked as the box of the plate");
  const body = await st(`v.pickPlaced(${bx}, ${by})`);
  assert.equal(body?.id, "p1");
  assert.ok(body.tri >= 0, "the face under the pointer is known while the view counts as moving");
  assert.equal(await st("[...v.placed.values()][0].batch.tier"), "box", "the view still draws boxes while moving");
  await page.evaluate(() => { window.mill.viewer.movingUntil = 0; });
  // A click in the hole, with the hand moving the pointer a pixel or two (the view turns a little): nothing is selected.
  await page.evaluate(() => window.mill.asm.select(null));
  await page.mouse.move(hx, hy);
  await page.mouse.down(); await page.mouse.move(hx + 2, hy + 1, { steps: 2 }); await page.mouse.up();
  await settle(200);
  assert.equal(await st("a.selected"), null, "a click in the hole selected the plate");
});

await step("the hover follows the view in an assembly, and the pointer leaving the view clears the hover", async () => {
  await look([0, -0.001, 1], [150, 0, 2.5], 1.5);
  await settle(400);
  const [x, y] = await screenOf([220, 0, 5]);
  await page.mouse.move(x, y); await settle(200);
  // A busy machine draws the hover a moment late.
  await page.waitForFunction(() => window.mill.viewer.asmHover === "p2", null, { timeout: 5000 }).catch(() => {});
  assert.equal(await st("v.asmHover"), "p2");
  // The view moves 100 mm along x under the still pointer: Plate:4 is under the pointer now.
  await look([0, -0.001, 1], [250, 0, 2.5], 1.5);
  await settle(200);
  await page.waitForFunction(() => window.mill.viewer.asmHover === "p3", null, { timeout: 5000 }).catch(() => {});
  assert.equal(await st("v.asmHover"), "p3");
  await page.mouse.move(5, 400); await settle(150);
  assert.equal(await st("v.asmHover"), null);
});

await step("in the section view, a part cut away does not hide the part behind the cut", async () => {
  await page.evaluate(() => window.mill.viewer.setSection({ axis: "z", offset: 50, flip: false }));
  if (!(await st("v.isClipped([0, 0, 100])"))) await page.evaluate(() => window.mill.viewer.setSection({ axis: "z", offset: 50, flip: true }));
  assert.equal(await st("v.isClipped([0, 0, 100])"), true, "Plate:5, above the cut, is cut away");
  await look([0, -0.001, 1], [0, 0, 2.5], 3);
  await settle(400);
  const [x, y] = await screenOf([20, 0, 5]); // Plate:5 above Plate:1, beside the hole
  assert.equal((await st(`v.pickPlaced(${x}, ${y})`))?.id, "p0");
  await page.evaluate(() => window.mill.viewer.setSection(null));
  await settle(200);
  assert.equal((await st(`v.pickPlaced(${x}, ${y})`))?.id, "up", "without the section, the upper plate is in front");
});

await step("a part drawn far in front of the camera is picked: the ray starts at the near plane, not at the camera", async () => {
  // The camera stands 1 m in front of the point the view turns about; Plate:5, 3 m up, lies between the camera and
  // the near plane of the view. three.js starts the ray of an orthographic camera at the camera, past Plate:5.
  await page.evaluate(() => window.mill.viewer.movePlaced("up", [0, 0, 3000], [0, 0, 0, 1]));
  await look([0, -0.001, 1], [0, 0, 2.5], 3);
  await settle(400);
  assert.ok(await st("v.camera.position.z < 3000"), "the camera is below Plate:5");
  const [x, y] = await screenOf([20, 0, 5]);
  assert.equal((await st(`v.pickPlaced(${x}, ${y})`))?.id, "up");
  await page.mouse.move(x, y);
  await page.waitForFunction(() => window.mill.viewer.asmHover === "up", null, { timeout: 3000 });
  await page.evaluate(() => window.mill.viewer.movePlaced("up", [0, 0, 100], [0, 0, 0, 1]));
});

await step("a part far behind the point the view turns about is still drawn: the depth range covers the model", async () => {
  // The camera stands 1 m above the point of a top view; Plate:5 goes 8 m below, out of a depth range of 5 m.
  await page.evaluate(() => window.mill.viewer.movePlaced("up", [0, 200, -8000], [0, 0, 0, 1]));
  await look([0, -0.001, 1], [0, 0, 2.5], 3);
  await settle(400);
  const z = await st("(() => { v.camera.updateMatrixWorld(); return new v.camera.position.constructor(0, 200, -7995).project(v.camera).z; })()");
  assert.ok(z > -1 && z < 1, `Plate:5 inside the depth range of the view (z ${z})`);
  // A small model keeps the depth range of 5 m either side of the camera.
  await page.evaluate(() => window.mill.viewer.movePlaced("up", [0, 0, 100], [0, 0, 0, 1]));
  assert.ok(await st("v.camera.near <= -5000 && v.camera.far >= 5000"));
});

await finish({ style: "colon" });
