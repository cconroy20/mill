// Dimensions and constraints on the sketch canvas: every pick-to-kind rule, label dragging, constraint tools,
// dragging under constraints, the freedom readout and undo. Real mouse events throughout.
import assert from "node:assert/strict";
import { page, shot, settle, makeStep, st, skPt, worldPt, makeClick, nearRel, boot, finish } from "./ui.mjs";

const step = makeStep("constraints-");
const move = async (p) => { await page.mouse.move(p[0], p[1]); await settle(60); };
const click = makeClick(110);
const drag = async (a, b) => { await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 }); await page.mouse.move(b[0], b[1], { steps: 4 }); await page.mouse.up(); await settle(150); };
const near = nearRel(1e-6, true);
const blur = () => page.evaluate(() => document.activeElement?.blur());
const key = async (k) => { await blur(); await page.keyboard.press(k); await settle(60); };
const enterValue = async (text) => { await page.waitForSelector(".sk-dimfield"); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await settle(200); };
const dims = () => st("m.sketcher.dims");
const prof = (i) => st(`m.sketcher.profiles[${i}]`);
const drawCircle = async (cx, cy, r) => { await key("c"); await drag(await skPt(cx, cy), await skPt(cx + r, cy)); await blur(); };
const drawRect = async (x0, y0, x1, y1) => { await key("r"); await click(await skPt(x0, y0)); await click(await skPt(x1, y1)); await blur(); };
const status = () => page.evaluate(() => window.mill.sketcher.freedomText);

const newSketch = async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
};
const cancelSketch = async () => { await page.locator('#banner [data-tool="Cancel"]').click(); await settle(300); };

await boot();
await settle(500);

// ---------------- scenario 1: smart dimensions ----------------
await step("draw a plate, two holes and a triangle", async () => {
  await newSketch();
  await drawRect(-40, -25, 40, 25);
  await drawCircle(-15, 10, 5);
  await drawCircle(20, 5, 5);
  await key("l");
  for (const [x, y] of [[-30, -20], [5, -20], [-10, -5]]) await click(await skPt(x, y));
  await page.keyboard.press("Enter"); await settle(150);
  await key("v");
  assert.equal(await st("m.sketcher.profiles.length"), 4);
});

await step("aligned dimension between two holes follows the pointer side", async () => {
  await key("d");
  const A = await skPt(-15, 10), B = await skPt(20, 5);
  await click(A); await click(B);
  const m = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]; const u = [B[0] - A[0], B[1] - A[1]]; const l = Math.hypot(...u);
  // The pair is nearly horizontal: Shift forces the aligned distance wherever the pointer is.
  await page.keyboard.down("Shift");
  const P = [m[0] - (u[1] / l) * -70, m[1] - (u[0] / l) * 70];
  await move(P); await move([P[0] + 1, P[1]]);
  await shot("constraints-1-aligned-preview");
  await page.mouse.click(P[0] + 1, P[1]); await page.keyboard.up("Shift"); await settle(150);
  near(Number(await page.inputValue(".sk-dimfield")), Math.hypot(35, 5), 1e-3);
  await enterValue("40");
  const d = (await dims())[0];
  assert.equal(d.kind, "dist");
  near(d.value, 40);
  assert.ok(d.offset && d.offset.length === 2, "offset stored");
  const a = await prof(1), b = await prof(2);
  near(Math.hypot(b.x - a.x, b.y - a.y), 40, 1e-6);
});

const ppu = () => page.evaluate(() => window.mill.viewer.pixelsPerUnit());
const rimPt = async (i, deg) => { const p = await prof(i); const k = await ppu(); const c = await skPt(p.x, p.y); const a = deg * Math.PI / 180; return [c[0] + Math.cos(a) * p.r * k, c[1] - Math.sin(a) * p.r * k]; };
const cpt = async (i) => { const p = await prof(i); return skPt(p.x, p.y); };

await step("a dimension from a rectangle corner (horizontal, pointer below the pair)", async () => {
  await key("d");
  const c0 = await skPt(-40, -25), A = await cpt(1);
  await click(c0); await click(A);
  const P = [(c0[0] + A[0]) / 2, Math.max(c0[1], A[1]) + 55];
  await move(P); await page.mouse.click(P[0], P[1]); await settle(150);
  near(Number(await page.inputValue(".sk-dimfield")), (await prof(1)).x + 40, 1e-6);
  await page.keyboard.press("Enter"); await settle(200);
  const d = (await dims())[1];
  assert.equal(d.kind, "dx");
  assert.deepEqual(d.a, { kind: "profile", index: 0, at: "c0" });
  assert.deepEqual(d.b, { kind: "profile", index: 1, at: "center" });
});

await step("a distance from a polygon edge to a point (pline)", async () => {
  const e = await skPt(0.5, -15.5), B = await cpt(2);
  await click(e); await click(B);
  const P = [B[0] + 60, B[1] + 20];
  await move(P); await shot("constraints-2-pline-preview"); await page.mouse.click(P[0], P[1]); await settle(150);
  await page.keyboard.press("Enter"); await settle(200);
  const d = (await dims())[2];
  assert.equal(d.kind, "pline");
  assert.deepEqual(d.la, { index: 3, edge: 1 });
  assert.equal(d.b.index, 2);
  assert.ok(d.value > 1);
});

await step("an angle between two lines", async () => {
  const L1 = await skPt(30, -25), L2 = await skPt(-5.5, -9.5);
  await click(L1); await click(L2);
  const P = [L2[0] - 80, L2[1] - 35];
  await move(P); await shot("constraints-3-angle-preview"); await page.mouse.click(P[0], P[1]); await settle(150);
  await enterValue("120");
  const d = (await dims())[3];
  assert.equal(d.kind, "angle");
  assert.deepEqual(d.la, { index: 0, edge: 0 });
  assert.deepEqual(d.lb, { index: 3, edge: 1 });
  near(await st(`m.sketcher.values["${d.id}"]`), 120, 1e-4);
  assert.equal(await st("m.sketcher.problems.size"), 0);
});

await step("clicking a rim edits the radius, with Shift the diameter", async () => {
  await click(await rimPt(1, 135));
  near(Number(await page.inputValue(".sk-dimfield")), 5, 1e-6);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("6"); await page.keyboard.press("Enter"); await settle(200);
  near((await prof(1)).r, 6);
  await page.keyboard.down("Shift");
  const q = await rimPt(2, 45); await page.mouse.move(q[0], q[1]); await settle(60); await page.mouse.click(q[0], q[1]); await page.keyboard.up("Shift"); await settle(150);
  near(Number(await page.inputValue(".sk-dimfield")), 10, 1e-6);
  await page.keyboard.press("Meta+a"); await page.keyboard.type("14"); await page.keyboard.press("Enter"); await settle(200);
  near((await prof(2)).r, 7);
  assert.equal((await dims()).length, 4, "no dimension is stored for a radius");
  await page.mouse.move(700, 700); await settle(100);
  await shot("constraints-4-all-dims");
});

await step("dragging a label stores the offset in one undo step", async () => {
  const before = (await dims())[0].offset;
  const nUndo = await st("s.mode.undo.length");
  const box = await page.locator('[data-dim]').first().boundingBox();
  const c = [box.x + box.width / 2, box.y + box.height / 2];
  await drag(c, [c[0] + 30, c[1] - 45]);
  const after = (await dims())[0].offset;
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) > 1, "offset changed");
  assert.equal(await st("s.mode.undo.length"), nUndo + 1);
  const box2 = await page.locator('[data-dim]').first().boundingBox();
  assert.ok(Math.abs(box2.y - box.y) > 20, "label moved on screen");
  await page.keyboard.press("Meta+z"); await settle(120);
  assert.deepEqual((await dims())[0].offset, before);
  await page.keyboard.press("Meta+Shift+z"); await settle(120);
  assert.deepEqual((await dims())[0].offset, after);
});

await step("Escape and the Cancel button leave the dimension sketch", async () => {
  await page.keyboard.press("Escape"); await settle(100);
  await cancelSketch();
  assert.equal(await st("s.mode.kind"), "idle");
});

// ---------------- scenario 2: constraint tools ----------------
await step("coincident, horizontal, equal and symmetric through the tools", async () => {
  await newSketch();
  await drawRect(-40, -25, 40, 25);
  await drawCircle(-20, 10, 5);
  await drawCircle(20, 5, 7);
  await drawCircle(-10, -12, 3);
  await drawCircle(12, -12, 3);
  await drawCircle(30, -18, 2);
  await key("l");
  for (const [x, y] of [[22, -23], [36, -23], [30, -8]]) await click(await skPt(x, y));
  await page.keyboard.press("Enter"); await settle(150);
  assert.equal(await st("m.sketcher.profiles.length"), 7);
  // The Constrain popover offers the tools and the keys work too.
  await page.getByTitle(/^Constraints:/).click(); await settle(150);
  await shot("constraints-5-popover");
  await page.getByTitle("Coincident (I)").click(); await settle(100);
  assert.equal(await st("m.sketcher.tool"), "coincident");
  await click(await skPt(40, 0)); await click(await cpt(5));
  let d = await dims();
  assert.equal(d.length, 1); assert.equal(d[0].kind, "coincident"); assert.equal(d[0].a.at, "e1");
  near((await prof(5)).x, 40); near((await prof(5)).y, 0);

  await key("h"); await click(await cpt(1)); await click(await cpt(2));
  near((await prof(2)).y, 10);

  await key("e"); await click(await rimPt(1, 135)); await click(await rimPt(2, 45));
  d = await dims();
  assert.equal(d[2].kind, "equal"); assert.deepEqual(d[2].sa, { index: 1, prop: "r" });
  near((await prof(2)).r, 5);

  await key("m"); await click(await cpt(3)); await click(await cpt(4));
  d = await dims();
  assert.equal(d[3].kind, "symmetric"); assert.equal(d[3].axis, "x");
  near((await prof(4)).x, 10); near((await prof(4)).y, -12);
  assert.equal(await st("m.sketcher.problems.size"), 0);
  await shot("constraints-6-badges");
});

await step("dragging a shape keeps its followers on their constraints", async () => {
  await key("v");
  const from = await cpt(1);
  await drag(from, [from[0], from[1] - 36]);
  const a = await prof(1), b = await prof(2);
  assert.ok(a.y > 11, `circle moved up (${a.y})`);
  near(b.y, a.y, 1e-6);
  near((await prof(5)).x, 40);
});

await step("parallel, perpendicular and tangent", async () => {
  await key("p"); await click(await skPt(-20, -25)); await click(await skPt(29, -23));
  await key("n"); await click(await skPt(-40, -12)); await click(await skPt(26, -23));
  await key("g"); await click(await skPt(-28, 25)); await click(await rimPt(1, 160));
  const d = await dims();
  assert.deepEqual(d.slice(4).map((x) => x.kind), ["parallel", "perpendicular", "tangent"]);
  near((await prof(1)).y, 20, 1e-6);
  near((await prof(2)).y, 20, 1e-6);
  assert.equal(await st("m.sketcher.problems.size"), 0);
  await shot("constraints-7-more");
});

await step("fix toggles with a second click and a fixed shape refuses to move", async () => {
  await key("f"); await click(await skPt(0, -20));
  let d = await dims();
  assert.equal(d.filter((x) => x.kind === "fix").length, 1);
  await click(await skPt(0, -20));
  assert.equal((await dims()).filter((x) => x.kind === "fix").length, 0);
  await click(await skPt(0, -20));
  assert.equal((await dims()).filter((x) => x.kind === "fix").length, 1);
  await key("v");
  const before = await prof(0);
  await drag(await skPt(0, -20), await skPt(10, -20));
  near((await prof(0)).x, before.x);
});

await step("undo removes the last constraint", async () => {
  const n = (await dims()).length;
  await page.keyboard.press("Meta+z"); await settle(120);
  assert.equal((await dims()).length, n - 1);
  await page.keyboard.press("Meta+Shift+z"); await settle(120);
  assert.equal((await dims()).length, n);
  await cancelSketch();
});

await step("midpoint, concentric and collinear through the Constrain menu", async () => {
  await newSketch();
  await drawRect(-40, 10, -10, 25);
  await drawCircle(0, -5, 4);
  await drawCircle(-25, -15, 3);
  await drawCircle(0, -18, 3);
  await drawRect(10, -25, 40, -10);
  assert.equal(await st("m.sketcher.profiles.length"), 5);
  await page.getByTitle(/^Constraints:/).click(); await settle(150);
  // Midpoint has a key; the line comes first and the point second.
  await key("z");
  assert.equal(await st("m.sketcher.tool"), "midpoint");
  await click(await skPt(-10, 22)); await click(await cpt(1));
  let d = await dims();
  assert.equal(d.length, 1); assert.equal(d[0].kind, "midpoint");
  near((await prof(1)).x, -10); near((await prof(1)).y, 17.5);
  // Concentric and collinear are reached from the menu.
  const menu = async (title) => { if (!(await page.getByTitle(title, { exact: true }).count())) { await page.getByTitle(/^Constraints:/).click(); await settle(150); } await page.getByTitle(title, { exact: true }).click(); await settle(100); };
  await menu("Concentric");
  assert.equal(await st("m.sketcher.tool"), "concentric");
  await click(await rimPt(3, 90)); await click(await rimPt(2, 90));
  d = await dims();
  assert.equal(d[1].kind, "concentric");
  near((await prof(2)).x, 0); near((await prof(2)).y, -18);
  await menu("Collinear");
  assert.equal(await st("m.sketcher.tool"), "collinear");
  await click(await skPt(-25, 10)); await click(await skPt(25, -25));
  d = await dims();
  assert.deepEqual(d.map((x) => x.kind), ["midpoint", "concentric", "collinear"]);
  const b = await prof(4);
  near(b.y - b.h / 2, 10, 1e-6); near(b.rot ?? 0, 0, 1e-6);
  assert.equal(await st("m.sketcher.problems.size"), 0);
  await shot("constraints-9-midpoint-concentric-collinear");
  await key("v");
  // Dragging the rectangle that the midpoint and the collinear line refer to carries the circle and the other rectangle along.
  const before = await prof(0);
  const from = await skPt(-30, 20);
  await drag(from, [from[0], from[1] - 40]);
  const A = await prof(0);
  assert.ok(Math.abs(A.y - before.y) > 1, `the reference rectangle moved (${before.y} to ${A.y})`);
  near((await prof(1)).y, A.y, 1e-6);
  near((await prof(4)).y - (await prof(4)).h / 2, A.y - A.h / 2, 1e-6);
  await page.keyboard.press("Meta+z"); await settle(120);
  await page.keyboard.press("Meta+z"); await settle(120);
  assert.equal((await dims()).length, 2);
  await cancelSketch();
});

await step("midpoint and concentric take the arc of an outline", async () => {
  await newSketch();
  // A tab whose right end is a half circle of radius 10 about (10, 0): edge 1 of the outline.
  await st("(m.sketcher.profiles.push({ type: 'poly', pts: [[-30, -10], [10, -10], [10, 10], [-30, 10]], bulge: [0, 1, 0, 0] }), m.sketcher.resolve(), m.sketcher.render(), 1)");
  await drawCircle(-10, 22, 3);
  await drawCircle(-10, -22, 3);
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  await page.getByTitle(/^Constraints:/).click(); await settle(150);
  await key("z");
  assert.equal(await st("m.sketcher.tool"), "midpoint");
  const r = 10 * Math.SQRT1_2;
  await click(await skPt(10 + r, r)); await click(await cpt(1));
  let d = await dims();
  assert.equal(d.length, 1); assert.equal(d[0].kind, "midpoint");
  assert.deepEqual(d[0].la, { index: 0, edge: 1 });
  near((await prof(1)).x, 20); near((await prof(1)).y, 0);
  await shot("constraints-10-arc-midpoint");
  const menu = async (title) => { if (!(await page.getByTitle(title, { exact: true }).count())) { await page.getByTitle(/^Constraints:/).click(); await settle(150); } await page.getByTitle(title, { exact: true }).click(); await settle(100); };
  await menu("Concentric");
  await click(await skPt(10 + r, -r)); await click(await rimPt(2, 45));
  d = await dims();
  assert.equal(d[1].kind, "concentric");
  assert.equal(d[1].a.at, "a1");
  near((await prof(2)).x, 10); near((await prof(2)).y, 0);
  assert.equal(await st("m.sketcher.problems.size"), 0);
  await shot("constraints-11-arc-concentric");
  await cancelSketch();
});

// ---------------- scenario 3: degrees of freedom ----------------
await step("the freedom readout counts down to Fully defined", async () => {
  await newSketch();
  await drawRect(-40, -25, 40, 25);
  await drawCircle(10, 5, 6);
  await key("v");
  assert.equal(await status(), "4 degrees of freedom");
  await key("f"); await click(await skPt(-30, -15));
  assert.equal(await status(), "2 degrees of freedom");
  await key("d");
  const c0 = await skPt(-40, -25), C = await cpt(1);
  await click(c0); await click(C);
  let P = [(c0[0] + C[0]) / 2, Math.max(c0[1], C[1]) + 50];
  await move(P); await page.mouse.click(P[0], P[1]); await settle(150);
  await enterValue("45");
  assert.equal(await status(), "1 degree of freedom");
  await click(c0); await click(C);
  P = [Math.min(c0[0], C[0]) - 60, (c0[1] + C[1]) / 2];
  await move(P); await page.mouse.click(P[0], P[1]); await settle(150);
  await enterValue("30");
  assert.equal(await status(), "Fully defined");
  assert.equal((await dims())[2].kind, "dy");
  near((await prof(1)).x, 5); near((await prof(1)).y, 5);
  assert.equal(await page.locator(".sk-status text").textContent(), "Fully defined");
  await shot("constraints-8-defined");
  await page.keyboard.press("Meta+z"); await settle(120);
  assert.equal(await status(), "1 degree of freedom");
});

await finish();
