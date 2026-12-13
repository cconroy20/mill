// Insert DXF in the sketch tools: choose a file, set the unit, scale and position in the panel, insert the shapes at
// the origin of the sketch, move them as a set, and finish the profile to a solid.
import assert from "node:assert/strict";
import { page, shot, settle, st, worldPt, makeClick, nearRel, makeStep, boot, finish } from "./ui.mjs";

const step = makeStep("dxfinsert-");
const click = makeClick(110);
const near = nearRel(1e-6, true);
const typeInto = async (sel, text) => { await page.click(sel); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Tab"); await settle(100); };
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(600); };
const dxf = `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n` +
  `0\nLWPOLYLINE\n8\n0\n90\n4\n70\n1\n10\n0\n20\n0\n10\n30\n20\n0\n42\n1\n10\n30\n20\n20\n10\n0\n20\n20\n` +
  `0\nCIRCLE\n8\n0\n10\n10\n20\n10\n40\n3\n` +
  `0\nELLIPSE\n8\n0\n10\n60\n20\n0\n11\n8\n21\n0\n40\n0.5\n41\n0\n42\n6.283185307179586\n` +
  `0\nENDSEC\n0\nEOF\n`;
const bounds = () => st(`(() => { const xs = []; const ys = []; for (const p of m.sketcher.profiles) { if (p.type === "circle") { xs.push(p.x - p.r, p.x + p.r); ys.push(p.y - p.r, p.y + p.r); } else for (const q of p.pts ?? []) { xs.push(Array.isArray(q) ? q[0] : q.x); ys.push(Array.isArray(q) ? q[1] : q.y); } } return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; })()`);

await boot();
await settle(500);

await step("Insert DXF in a profile brings the shapes in at the origin, scaled", async () => {
  await page.click('[data-tool="Profile"]');
  await click(await worldPt([30, -45, 0]));
  await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(200);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click('#banner [data-tool="Insert DXF"]')]);
  await chooser.setFiles({ name: "plate.dxf", mimeType: "image/vnd.dxf", buffer: Buffer.from(dxf) });
  await page.waitForSelector('#menu [data-key="dxf-insert"]');
  assert.equal(await page.locator('#menu [data-key="dxf-unit"] option').count(), 6);
  await typeInto('#menu [data-key="dxf-scale"]', "2");
  await shot("dxfinsert-1-panel");
  await page.click('#menu [data-key="dxf-insert"]'); await settle(300);
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  const types = await st("m.sketcher.profiles.map((p) => p.type).sort().join()");
  assert.equal(types, "circle,path,poly");
  const [x0, y0, x1, y1] = await bounds();
  // The plate is 30 by 20 with a half disk of radius 10 on the right, doubled; the ellipse sits at x = 120 with radius 16.
  near(x0, 0, 1e-6); near(y0, -8, 1e-4); near(x1, 136, 1e-3);
  assert.equal(await page.textContent('#menu [data-key="dxf-insert"]'), "Move");
  const ell = await st("m.sketcher.profiles.find((p) => p.type === 'path')");
  assert.equal(ell.segs.length, 4);
  assert.ok(ell.segs.every((s) => s.spline && s.spline.weights), "the ellipse is exact spline pieces");
  await shot("dxfinsert-2-inserted");
});

await step("Move puts the inserted shapes at another position as one undo step", async () => {
  await typeInto('#menu [data-key="dxf-x"]', "10");
  await typeInto('#menu [data-key="dxf-y"]', "-5");
  await page.click('#menu [data-key="dxf-insert"]'); await settle(300);
  let [x0, y0] = await bounds();
  near(x0, 10, 1e-6); near(y0, -13, 1e-4);
  assert.equal(await st("m.sketcher.profiles.length"), 3);
  await page.click('#menu [data-key="dxf-done"]'); await settle(100);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Meta+z"); await settle(200);
  [x0] = await bounds();
  near(x0, 0, 1e-6);
  await page.keyboard.press("Meta+z"); await settle(200);
  assert.equal(await st("m.sketcher.profiles.length"), 0);
  await page.keyboard.press("Meta+Shift+z"); await settle(200);
  assert.equal(await st("m.sketcher.profiles.length"), 3);
});

await step("finishing the profile and extruding builds the solid", async () => {
  await page.locator('#banner [data-tool="Finish"]').click(); await waitBuild();
  const ext = await st("s.doc.features.find((f) => f.type === 'extrude')");
  assert.ok(ext, "finishing the profile made an extrude");
  assert.deepEqual(await st("s.result.errors"), {});
  // Scale 2: a plate of 60 by 40 and a half disk of radius 20, a hole of radius 6, and a separate ellipse of radii 16 and 8.
  const area = 60 * 40 + (Math.PI * 400) / 2 - Math.PI * 36 + Math.PI * 16 * 8;
  near(await st("s.result.volume"), area * ext.distance, 2e-3);
  await shot("dxfinsert-3-solid");
});

await finish();
