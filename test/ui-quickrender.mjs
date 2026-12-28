// The quick render: no edge lines, grid or axes; the look of the material and of the finish; a shadow on the floor; parts of an assembly.
import assert from "node:assert/strict";
import { page, shot, settle, url, makeStep, makeSt, boot, finish } from "./ui.mjs";

const step = makeStep("quickrender-", 5);
const st = makeSt("s", "v", "a");
const quiet = async () => { await page.waitForFunction(() => window.mill.state.result && !window.mill.viewer.animating, null, { timeout: 20000 }); await settle(500); };
const XY = { kind: "base", name: "XY" };
const part = (extra = {}) => ({ format: "mill-part", version: 1, name: "block", units: "mm", ...extra, features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 30, op: "add" },
] });
const load = async (extra) => { await page.evaluate((d) => window.mill.setDocument(d), part(extra)); await quiet(); };
// Mean color of the top face of the block, and the number of faint pixels (a shadow on the floor) in the picture.
const look = () => page.evaluate(() => {
  const v = window.mill.viewer; const { width, data } = v.readPixels(); const dpr = width / v.dom.clientWidth;
  const p = v.project([0, 0, 30]); const cx = Math.round(p[0] * dpr), cy = Math.round(p[1] * dpr);
  const m = [0, 0, 0]; let n = 0;
  for (let y = cy - 8; y <= cy + 8; y++) for (let x = cx - 8; x <= cx + 8; x++) { const i = (y * width + x) * 4; m[0] += data[i]; m[1] += data[i + 1]; m[2] += data[i + 2]; n++; }
  let faint = 0, solid = 0;
  for (let i = 3; i < data.length; i += 4) { if (data[i] > 200) solid++; else if (data[i] > 20) faint++; }
  return { rgb: m.map((c) => c / n), faint, solid };
});

await boot();

await step("Render takes the edge lines, the grid and the axes away, and the button brings them back", async () => {
  await load();
  assert.equal(await st("!!v.edgeLines && v.furniture.visible && !v.ground.visible"), true);
  await page.click("#renderbtn"); await settle(300);
  assert.equal(await st("m.quickRender.on()"), true);
  assert.equal(await st("v.edgeLines"), null);
  assert.equal(await st("v.furniture.visible"), false);
  assert.equal(await st("v.ground.visible && v.keyLight.visible && v.mesh.castShadow"), true);
  assert.match(await page.getAttribute("#renderbtn", "class"), /\bon\b/);
  assert.doesNotMatch(await page.getAttribute("#renderbtn", "title"), /Sketch/);
  await shot("quickrender-plain");
  await page.click("#renderbtn"); await settle(300);
  assert.equal(await st("!!v.edgeLines && v.furniture.visible && !v.ground.visible && !v.keyLight.visible"), true);
});

await step("the model casts a shadow on the floor in the Render view only", async () => {
  await page.evaluate(() => window.mill.viewer.view("iso", false)); await settle(200);
  await page.evaluate(() => window.mill.viewer.setFurniture(false));
  const work = await look();
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(300);
  const render = await look();
  assert.ok(work.faint < 0.02 * work.solid, `faint pixels in the working view: ${work.faint}`);
  assert.ok(render.faint > 0.1 * render.solid, `shadow pixels ${render.faint} against ${render.solid} of the part`);
  await page.evaluate(() => window.mill.viewer.setFurniture(true));
});

await step("the material sets the color and the sheen", async () => {
  await load({ material: { name: "Brass 360", density: 8.5 } });
  const brass = await look();
  assert.ok(brass.rgb[0] > brass.rgb[2] + 40, `brass is yellow: ${brass.rgb.map(Math.round)}`);
  assert.ok(await st("v.mesh.material.metalness") > 0.7);
  await load({ material: { name: "Acetal homopolymer (Delrin 150)", density: 1.42 } });
  const delrin = await look();
  assert.ok(Math.min(...delrin.rgb) > 200, `Delrin is white: ${delrin.rgb.map(Math.round)}`);
  assert.equal(await st("v.mesh.material.metalness"), 0);
  await load({ material: { name: "N-BK7", density: 2.51 } });
  assert.ok(await st("v.mesh.material.transparent && v.mesh.material.opacity") < 0.6, "glass is clear");
  assert.equal(await st("v.mesh.castShadow"), true, "glass casts a pale shadow");
  // A material outside the library is matched by its name.
  await load({ material: { name: "Aluminum 6101", density: 2.7 } });
  assert.ok(await st("v.mesh.material.metalness") > 0.7);
  await shot("quickrender-aluminum");
});

await step("glass casts a pale shadow: a fraction of the shadow of an opaque part", async () => {
  // The darkest shadow on the floor, with the part itself left out of the picture (the shadow map keeps the part).
  const floor = () => page.evaluate(() => {
    const v = window.mill.viewer;
    v.mesh.visible = false;
    const { data } = v.readPixels();
    v.mesh.visible = true;
    let max = 0;
    for (let i = 3; i < data.length; i += 4) max = Math.max(max, data[i]);
    return max;
  });
  await load({ material: { name: "Aluminum 6061-T6", density: 2.7 } });
  assert.equal(await st("v.mesh.castShadow && !v.glassLight.visible && v.mesh.layers.isEnabled(3)"), true);
  const solid = await floor();
  await load({ material: { name: "N-BK7", density: 2.51 } });
  assert.equal(await st("v.mesh.castShadow && v.glassLight.visible && !v.mesh.layers.isEnabled(3)"), true);
  const glass = await floor();
  assert.ok(solid > 40, `the shadow of aluminum: ${solid}`);
  assert.ok(glass > 0.15 * solid && glass < 0.5 * solid, `the shadow of glass ${glass} is pale against ${solid}`);
  await shot("quickrender-glass-shadow");
});

await step("a machined metal shows tool marks: arcs on a top or bottom, level lines on walls, rings on round faces, none on fillets or on other finishes", async () => {
  // A plate with a round boss and a fillet at the foot of the boss.
  const fs = await import("node:fs");
  const plate = JSON.parse(fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
  await page.evaluate((d) => window.mill.setDocument(d), { ...plate, material: { name: "Aluminum 6061-T6", density: 2.7 } }); await quiet();
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(400);
  assert.equal(await st("v.mesh.material.type"), "MeshPhysicalMaterial");
  assert.ok(await st("v.mesh.material.anisotropy") > 0.3);
  // Which faces carry marks, and which way a highlight stretches on each.
  const marks = await page.evaluate(() => {
    const m = window.mill; const g = m.viewer.mesh.geometry; const on = g.getAttribute("markOn").array; const t = g.getAttribute("tangent").array;
    const md = m.state.result.mesh; const out = { flat: 0, flatOn: 0, wall: 0, wallOn: 0, round: 0, roundOn: 0, other: 0, otherOn: 0, roundAlongAxis: true, flatInFace: true, wallLevel: true };
    for (const grp of md.faceGroups) {
      const f = m.state.result.faces.find((q) => q.id === grp.faceId); const v = md.indices[grp.start];
      const kind = f.planar ? (Math.abs(f.n[2]) > 0.999 ? "flat" : "wall") : f.axis ? "round" : "other";
      out[kind]++; if (on[v] === (kind === "flat" ? 2 : 1)) out[kind + "On"]++;
      const d = [t[4 * v], t[4 * v + 1], t[4 * v + 2]];
      if (kind === "round" && Math.abs(Math.abs(d[0] * f.axis.d[0] + d[1] * f.axis.d[1] + d[2] * f.axis.d[2]) - 1) > 1e-6) out.roundAlongAxis = false;
      if ((kind === "flat" || kind === "wall") && Math.abs(d[0] * f.n[0] + d[1] * f.n[1] + d[2] * f.n[2]) > 1e-6) out.flatInFace = false;
      // On a wall the lines run level: across them is the steepest direction in the face, square to the level one.
      if (kind === "wall" && Math.abs(d[0] * -f.n[1] + d[1] * f.n[0]) > 1e-6) out.wallLevel = false;
    }
    return out;
  });
  assert.ok(marks.flat > 0 && marks.flatOn === marks.flat, JSON.stringify(marks));
  assert.ok(marks.wall > 3 && marks.wallOn === marks.wall && marks.wallLevel, JSON.stringify(marks));
  assert.ok(marks.round > 3 && marks.roundOn === marks.round, JSON.stringify(marks));
  assert.ok(marks.other > 0 && marks.otherOn === 0, `fillets carry no marks: ${JSON.stringify(marks)}`);
  assert.equal(marks.roundAlongAxis && marks.flatInFace, true);
  await shot("quickrender-marks");
  // Other finishes and other materials have none.
  await page.evaluate((d) => window.mill.setDocument(d), { ...plate, material: { name: "Aluminum 6061-T6", density: 2.7 }, finish: "matte" }); await quiet();
  assert.equal(await st("v.mesh.material.type"), "MeshStandardMaterial");
  await page.evaluate((d) => window.mill.setDocument(d), { ...plate, material: { name: "Acetal homopolymer (Delrin 150)", density: 1.42 } }); await quiet();
  assert.equal(await st("v.mesh.material.type"), "MeshStandardMaterial");
  // The working view is as before.
  await page.evaluate(() => window.mill.quickRender.toggle(false)); await settle(300);
  assert.equal(await st("v.mesh.material.type"), "MeshStandardMaterial");
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(300);
});

await step("the finish menu changes the sheen, is stored with the part, and can be undone", async () => {
  await load({ material: { name: "Aluminum 6061-T6", density: 2.7 } });
  const machined = await st("v.mesh.material.roughness");
  await page.evaluate(() => window.mill.quickRender.toggle(false));
  await page.selectOption('select[data-key="finish"]', "polished"); await quiet();
  assert.equal(await st("s.doc.finish"), "polished");
  assert.equal(await st("m.quickRender.on()"), true, "choosing a finish opens the Render view");
  assert.ok(await st("v.mesh.material.roughness") < 0.15);
  await page.selectOption('select[data-key="finish"]', "matte"); await quiet();
  // A matte metal is still a metal: fully metallic, with the reflections blurred.
  assert.ok(await st("v.mesh.material.roughness") >= 0.6);
  assert.equal(await st("v.mesh.material.metalness"), 1);
  await page.selectOption('select[data-key="finish"]', "black"); await quiet();
  const black = await look();
  assert.ok(Math.max(...black.rgb) < 110, `black anodized: ${black.rgb.map(Math.round)}`);
  await shot("quickrender-black");
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("s.doc.finish"), "matte");
  await page.selectOption('select[data-key="finish"]', "machined"); await quiet();
  assert.equal(await st("s.doc.finish"), undefined);
  assert.equal(await st("v.mesh.material.roughness"), machined);
});

await step("Picture saves the rendered view with a transparent background, trimmed to the model", async () => {
  await load({ material: { name: "Aluminum 6061-T6", density: 2.7 } });
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(400);
  // The entry opens a panel in the middle of the window: the width, and the shadow on the ground (Render view).
  await page.click('[data-tool="Export"]'); await page.click('#menu >> text="Picture"'); await settle(200);
  assert.equal(await page.inputValue('#menu [data-key="picture-width"]'), "3000");
  assert.equal(await page.isChecked('#menu [data-key="picture-shadow"]'), true, "as the Shadow button");
  const mid = await page.evaluate(() => { const r = document.querySelector("#menu").getBoundingClientRect(); return [Math.abs(r.left + r.width / 2 - innerWidth / 2), Math.abs(r.top + r.height / 2 - innerHeight / 2)]; });
  assert.ok(mid[0] < 2 && mid[1] < 2, `the panel is in the middle: ${mid}`);
  await page.fill('#menu [data-key="picture-width"]', "1920");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#menu [data-key="picture-save"]')]);
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-picture-width")), "1920");
  assert.equal(dl.suggestedFilename(), "block.png");
  const fs = await import("node:fs");
  const png = fs.readFileSync(await dl.path());
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.equal(w, 1920, "the width asked");
  assert.ok(h > 600, `picture ${w} x ${h}`);
  assert.equal(png[25], 6, "color with alpha");
  // The desktop app names the folder the dialog chose; the harness answers with a folder of its own.
  assert.match(await page.textContent("#toast"), /^block\.png saved at (Downloads|\S*\/saves\/\d+)$/);
  // The picture itself: clear corners, the part in the middle, the soft shadow in between, and no grid.
  const px = await page.evaluate(async () => {
    const blob = await window.mill.viewer.picture(1600);
    const img = await createImageBitmap(blob);
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const a = (x, y) => d[4 * (Math.round(y) * c.width + Math.round(x)) + 3];
    let solid = 0, faint = 0, clear = 0;
    for (let i = 3; i < d.length; i += 4) { if (d[i] > 250) solid++; else if (d[i] > 8) faint++; else clear++; }
    return { w: c.width, h: c.height, corner: a(0, 0), corner2: a(c.width - 1, 0), middle: a(c.width / 2, c.height / 2), solid, faint, clear };
  });
  assert.equal(px.corner, 0);
  assert.equal(px.corner2, 0);
  assert.equal(px.middle, 255);
  assert.ok(px.solid > 0.2 * px.w * px.h, "the part fills a good share of the trimmed picture");
  assert.ok(px.faint > 0.01 * px.w * px.h, "the shadow is in the picture, partly clear");
  assert.ok(px.clear > 0.05 * px.w * px.h);
  // The box leaves out the shadow on the ground: the picture is the part, trimmed closer. The width is kept.
  await page.click('[data-tool="Export"]'); await page.click('#menu >> text="Picture"'); await settle(200);
  assert.equal(await page.inputValue('#menu [data-key="picture-width"]'), "1920");
  await page.click('#menu [data-key="picture-shadow"]');
  await page.focus('#menu [data-key="picture-width"]');
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Enter")]);
  assert.equal(dl2.suggestedFilename(), "block.png");
  const fs2 = await import("node:fs");
  assert.equal(fs2.readFileSync(await dl2.path()).readUInt32BE(16), 1920, "the width kept");
  const bare = await page.evaluate(async () => {
    const img = await createImageBitmap(await window.mill.viewer.picture(1600, false));
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let solid = 0, faint = 0;
    for (let i = 3; i < d.length; i += 4) { if (d[i] > 250) solid++; else if (d[i] > 8) faint++; }
    return { w: c.width, h: c.height, solid, faint };
  });
  assert.ok(bare.faint < 0.1 * px.faint, `partly clear pixels without the shadow ${bare.faint}, with ${px.faint}`);
  // Both are 1600 pixels wide; without the shadow the picture is trimmed closer, so the part fills more of it.
  assert.deepEqual([px.w, bare.w], [1600, 1600]);
  assert.ok(bare.solid / (bare.w * bare.h) > px.solid / (px.w * px.h), "trimmed to the part");
  assert.equal(await st("v.ground.visible"), true);
  // The Render panel at the right holds the lighting: a set-up, its turn and its color temperature.
  assert.equal(await page.locator("#renderpanel:visible").count(), 1, "the Render panel shows with Render");
  await page.click('#renderpanel [data-v="daylight"]'); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.viewer.lighting.preset), "daylight");
  await page.locator('#renderpanel [data-key="light-kelvin"]').fill("3500"); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.viewer.lighting.kelvin), 3500);
  assert.ok(await page.evaluate(() => { const c = window.mill.viewer.keyLight.color; return c.r > c.b; }), "a warm key light");
  await page.locator('#renderpanel [data-key="light-kelvin"]').dblclick(); await page.click('#renderpanel [data-v="studio"]'); await settle(300);
  const ex0 = await page.evaluate(() => window.mill.viewer.renderer.toneMappingExposure);
  await page.locator('#renderpanel [data-key="light-ev"]').fill("1"); await settle(300);
  assert.ok(Math.abs((await page.evaluate(() => window.mill.viewer.renderer.toneMappingExposure)) - 2 * ex0) < 1e-6, "one stop doubles the exposure");
  assert.equal(await page.textContent('#renderpanel [data-key="light-ev"] + .rp-value'), "+1.0");
  await page.locator('#renderpanel [data-key="light-ev"]').dblclick(); await settle(200);
  assert.deepEqual(await page.evaluate(() => window.mill.viewer.lighting), { preset: "studio", turn: 0, kelvin: 6500, ev: 0 });
  // The shadow box of the panel takes the shadow out of the view; the picture follows, and one Picture entry is left.
  assert.equal(await page.locator("#shadowbtn:checked:visible").count(), 1);
  await page.click("#shadowbtn"); await settle(300);
  assert.equal(await st("v.ground.visible"), false);
  assert.equal(await st("v.mesh.castShadow"), true, "the part still shades itself");
  assert.equal(await page.locator("#shadowbtn:checked").count(), 0);
  const off = await page.evaluate(async () => {
    const img = await createImageBitmap(await window.mill.viewer.picture(1600));
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let faint = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8 && d[i] <= 250) faint++;
    return { w: c.width, h: c.height, faint };
  });
  assert.deepEqual([off.w, off.h], [bare.w, bare.h]);
  assert.ok(off.faint < 0.1 * px.faint);
  await page.click('[data-tool="Export"]'); await settle(200);
  assert.deepEqual(await page.locator("#menu button span", { hasText: "Picture" }).allTextContents(), ["Picture"]);
  await page.click('#menu >> text="Picture"'); await settle(200);
  assert.equal(await page.isChecked('#menu [data-key="picture-shadow"]'), false, "the box starts as the Shadow button");
  await page.keyboard.press("Escape"); await settle(150);
  // The choice is kept for the next session; the button puts the shadow back.
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-shadow")), "0");
  await page.click("#shadowbtn"); await settle(300);
  assert.equal(await st("v.ground.visible"), true);
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-shadow")), "1");
  // The view is as before: the same size, the grid still hidden only because Render is on.
  assert.equal(await st("v.renderer.getPixelRatio()"), 2);
  assert.equal(await st("m.quickRender.on() && !v.furniture.visible"), true);
  await page.evaluate(() => window.mill.quickRender.toggle(false)); await settle(300);
  assert.equal(await page.locator("#renderpanel").count(), 0, "the Render panel shows with Render only");
  assert.equal(await st("v.furniture.visible"), true);
  // In the working view the picture has the part with its edge lines and no grid.
  const lineWidths = () => st("v.lineMaterials.map((m) => m.linewidth)");
  const widthsBefore = await lineWidths();
  const work = await page.evaluate(async () => { const b = await window.mill.viewer.picture(1200); const img = await createImageBitmap(b); return [img.width, img.height]; });
  assert.equal(work[0], 1200);
  assert.deepEqual(await lineWidths(), widthsBefore, "the edges on screen are as before the picture");
  // A width far beyond the graphics card is drawn as wide as the card allows.
  const wide = await page.evaluate(async () => { const b = await window.mill.viewer.picture(1e6, false); const img = await createImageBitmap(b); return [img.width, window.mill.viewer.largestPicture]; });
  assert.ok(wide[0] <= wide[1] && wide[0] > 2000, `widest ${wide[0]} of ${wide[1]}`);
  assert.equal(await st("v.furniture.visible"), true);
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(300);
});

await step("Picture on a color: the box Transparent background off shows the color, and the picture is opaque", async () => {
  await page.click('[data-tool="Export"]'); await page.click('#menu >> text="Picture"'); await settle(200);
  // Transparent at first, with no color asked for.
  assert.equal(await page.isChecked('#menu [data-key="picture-transparent"]'), true);
  assert.equal(await page.isVisible('#menu [data-key="picture-background"]'), false);
  await page.click('#menu [data-key="picture-transparent"]');
  assert.equal(await page.isVisible('#menu [data-key="picture-background"]'), true, "the color shows with the box off");
  await page.fill('#menu [data-key="picture-background"]', "#203a60");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#menu [data-key="picture-save"]')]);
  const fs = await import("node:fs");
  const bytes = [...fs.readFileSync(await dl.path())];
  const px = await page.evaluate(async (bytes) => {
    const img = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let clear = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) clear++;
    return { corner: [...d.subarray(0, 4)], clear };
  }, bytes);
  assert.deepEqual(px.corner, [0x20, 0x3a, 0x60, 255], "the corner is the color");
  assert.equal(px.clear, 0, "no pixel is see-through");
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem("mill-picture-transparent"), localStorage.getItem("mill-picture-background")]), ["0", "#203a60"]);
  // The choice is kept for the next picture; the box on again gives a transparent picture.
  await page.click('[data-tool="Export"]'); await page.click('#menu >> text="Picture"'); await settle(200);
  assert.equal(await page.isChecked('#menu [data-key="picture-transparent"]'), false);
  assert.equal(await page.inputValue('#menu [data-key="picture-background"]'), "#203a60");
  await page.click('#menu [data-key="picture-transparent"]');
  assert.equal(await page.isVisible('#menu [data-key="picture-background"]'), false);
  await Promise.all([page.waitForEvent("download"), page.click('#menu [data-key="picture-save"]')]);
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-picture-transparent")), "1");
});

await step("a profile drawn while Render is on shows the working part, and the render returns after", async () => {
  // The second profile of a part: the body made before the profile stays on screen as a ghost.
  const two = part({ material: { name: "Aluminum 6061-T6", density: 2.7 } });
  two.features.push({ id: "s2", type: "sketch", name: "s2", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 10 }] }, { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 50, op: "add" });
  await page.evaluate((d) => window.mill.setDocument(d), two); await quiet();
  await page.evaluate(() => window.mill.actions.editSketch("s2")); await settle(800);
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.deepEqual(await st("[!!v.edgeLines, v.keyLight.visible, v.ghost]"), [true, false, true]);
  await page.keyboard.press("Enter"); await quiet();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.deepEqual(await st("[v.edgeLines === null, v.keyLight.visible, v.ghost]"), [true, true, false]);
});

await step("the Render panel sets the material, the finish and a color of the part, which the part keeps", async () => {
  await load();
  await page.evaluate(() => window.mill.quickRender.toggle(true)); await settle(400);
  assert.equal(await page.textContent("#renderpanel .rp-target"), "block");
  await page.selectOption('#renderpanel [data-key="render-material"]', "Aluminum 6061-T6"); await quiet();
  assert.deepEqual(await st("s.doc.material"), { name: "Aluminum 6061-T6", density: 2.7 });
  await page.selectOption('#renderpanel [data-key="render-finish"]', "painted"); await quiet();
  assert.equal(await st("s.doc.finish"), "painted");
  assert.equal(await st("v.mesh.material.metalness"), 0, "paint hides the metal");
  assert.equal(await page.textContent("#renderpanel .rp-muted"), "from material");
  await page.locator('#renderpanel [data-key="render-color"]').fill("#3366cc"); await quiet();
  assert.equal(await st("s.doc.color"), "#3366cc");
  assert.equal(await st("'#' + v.baseColor.getHexString()"), "#3366cc");
  assert.equal(await page.isVisible('#renderpanel [data-key="render-color-reset"]'), true);
  // The left panel shows the same material and finish.
  assert.equal(await page.inputValue('select[data-key="finish"]'), "painted");
  await page.click('#renderpanel [data-key="render-color-reset"]'); await quiet();
  assert.equal(await st("s.doc.color"), undefined);
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("s.doc.color"), "#3366cc", "one undo step each");
  assert.equal(await page.inputValue('#renderpanel [data-key="render-color"]'), "#3366cc", "the panel follows an undo");
  await load({ material: { name: "Aluminum 6061-T6", density: 2.7 } });
});

await step("in an assembly the colors of the render come from the materials, which can be set from the Part Info panel", async () => {
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 1, null, { timeout: 30000 });
  await page.evaluate((d) => window.mill.asm.addDocument(d), { ...part(), name: "plain" });
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 2 && window.mill.viewer.placed.size === 2, null, { timeout: 30000 });
  await settle(700);
  assert.equal(await st("m.quickRender.on()"), true);
  const placed = await st("[...v.placed.values()].map((o) => ({ lines: !!o.lines, color: '#' + o.color.getHexString(), metal: o.mesh.material.metalness, shadow: o.mesh.castShadow }))");
  assert.equal(placed.every((p) => !p.lines && p.shadow), true);
  const colors = await st("a.asm.instances.map((i) => i.color)");
  assert.notEqual(placed[0].color, colors[0], "the aluminum part is drawn as aluminum");
  assert.ok(placed[0].metal > 0.7);
  // The palette colors are for the working view: a part with no material is drawn as a made part of an
  // instrument in the render, bead-blasted aluminum.
  assert.equal(placed[1].color, "#969a9d");
  assert.notEqual(placed[1].color, colors[1]);
  await shot("quickrender-assembly");
  // In the Render view a click selects the part for the Render panel, and Part Info stays shut; the Part Info
  // button opens the panel. The material of a part is set there, with no need to open the part.
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[1].id); }); await settle(300);
  assert.equal(await page.isVisible("#inspector"), false);
  assert.equal(await page.textContent("#renderpanel .rp-target"), "plain");
  await page.click('button[data-tool="Part Info"]'); await settle(300);
  assert.equal(await page.isVisible("#inspector"), true);
  await page.selectOption('#inspector select[data-key="material"]', "Brass 360"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.material.name"), "Brass 360");
  assert.equal(await st("'#' + [...v.placed.values()][1].color.getHexString()"), "#c9a64f");
  await page.selectOption('#inspector select[data-key="finish"]', "black"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.finish"), "black");
  assert.equal(await st("'#' + [...v.placed.values()][1].color.getHexString()"), "#1d1e21");
  await page.keyboard.press("Meta+z"); await settle(500);
  await page.keyboard.press("Meta+z"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.material"), undefined);
  assert.equal(await st("'#' + [...v.placed.values()][1].color.getHexString()"), "#969a9d");
  // The Render panel, beside the inspector, sets the look of the part selected; the part keeps it.
  assert.equal(await page.isVisible("#renderpanel"), true);
  assert.equal(await page.textContent("#renderpanel .rp-target"), "plain");
  await page.selectOption('#renderpanel [data-key="render-material"]', "Brass 360"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.material.name"), "Brass 360");
  await page.locator('#renderpanel [data-key="render-color"]').fill("#aa3322"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.color"), "#aa3322");
  assert.equal(await st("'#' + [...v.placed.values()][1].color.getHexString()"), "#aa3322");
  await page.keyboard.press("Meta+z"); await settle(500);
  await page.keyboard.press("Meta+z"); await settle(500);
  assert.equal(await st("a.asm.parts[1].doc.material"), undefined);
  await page.evaluate(() => window.mill.asm.select(null)); await settle(200);
  assert.match(await page.textContent("#renderpanel"), /Select a part/);
  // Part Info, opened in this Render, is shut again in the next one; the working view shows it as before.
  await page.click("#renderbtn"); await settle(400);
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[1].id); }); await settle(300);
  assert.equal(await page.isVisible("#inspector"), true);
  await page.click("#renderbtn"); await settle(400);
  assert.equal(await page.isVisible("#inspector"), false);
  await page.click("#renderbtn"); await settle(400);
  await page.evaluate(() => window.mill.asm.select(null)); await settle(200);
  const back = await st("[...v.placed.values()].map((o) => ({ lines: !!o.lines, color: '#' + o.color.getHexString() }))");
  assert.equal(back.every((p) => p.lines), true);
  assert.deepEqual(back.map((p) => p.color), colors);
  // The looks of the Colors menu: Clay draws every part in one gray, in the working view and in the render (a darker
  // gray there, under the bright studio light); By kind draws a made part in a shade of aluminum. The colors of the
  // parts are kept: a palette brings them back.
  await page.click("#colorsbtn"); await settle(150); await page.click('#menu button[data-palette="Clay"]'); await settle(400);
  assert.equal(await st("a.asm.colorMode"), "clay");
  assert.deepEqual(await st("[...v.placed.values()].map((o) => '#' + o.color.getHexString())"), ["#cfccc6", "#cfccc6"]);
  await page.click("#renderbtn"); await settle(400);
  assert.deepEqual(await st("[...v.placed.values()].map((o) => '#' + o.color.getHexString())"), ["#8a8680", "#8a8680"]);
  await page.click("#renderbtn"); await settle(400);
  await page.click("#colorsbtn"); await settle(150); await page.click('#menu button[data-palette="By kind"]'); await settle(400);
  assert.ok(["#c8ccd1", "#b8bdc3", "#d3d6da"].includes(await st("'#' + [...v.placed.values()][1].color.getHexString()")), "a shade of aluminum");
  // One color opens a grid of the colors of all the palettes; a chip draws all the parts in that color, and the parts
  // keep their own colors. The arrow goes back to the list.
  await page.click("#colorsbtn"); await settle(150);
  await page.click('#menu button[data-palette="One color"]'); await settle(150);
  assert.equal(await page.isHidden("#menu"), false);
  assert.equal(await page.locator("#menu [data-one-color]").count(), 8 * (await page.locator("#menu .onerow").count()));
  assert.equal(await page.locator('#menu input[type="color"]').count(), 1);
  await page.click("#menu .oneback"); await settle(150);
  assert.ok(await page.locator('#menu button[data-palette="Metal"]').count());
  await page.click('#menu button[data-palette="One color"]'); await settle(150);
  const one = await page.locator("#menu [data-one-color]").nth(13).getAttribute("data-one-color");
  await page.locator("#menu [data-one-color]").nth(13).click(); await settle(400);
  assert.equal(await page.isHidden("#menu"), true);
  assert.equal(await st("a.asm.colorMode"), "one");
  assert.deepEqual(await st("[...v.placed.values()].map((o) => '#' + o.color.getHexString())"), [one, one]);
  await page.click("#colorsbtn"); await settle(150);
  assert.equal(await page.textContent("#menu button.on span"), "One color");
  await page.click('#menu button[data-palette="One color"]'); await settle(150);
  assert.match(await page.getAttribute(`#menu [data-one-color="${one}"]`, "class"), /\bon\b/);
  await page.keyboard.press("Escape"); await settle(100);
  await page.click("#colorsbtn"); await settle(150); await page.click('#menu button[data-palette="Metal"]'); await settle(400);
  assert.equal(await st("a.asm.colorMode"), undefined);
  assert.equal(await st("a.asm.oneColor"), undefined);
  assert.deepEqual(await st("[...v.placed.values()].map((o) => '#' + o.color.getHexString())"), colors);
});

await finish({ style: "colon" });
