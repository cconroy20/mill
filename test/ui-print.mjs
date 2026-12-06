// The 3D Print panel: the face on the bed, the checks, the preview, and the exported file as laid on the bed.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-print-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; const v = m.viewer; return ${expr}; })()`);
const built = () => page.waitForFunction(() => window.mill.state.result?.mesh && !window.mill.viewer.animating, null, { timeout: 30000 });
const line = (key) => page.textContent(`#printpanel [data-key="print-${key}"]`);
const XY = { kind: "base", name: "XY" };
// A plate 40 x 40 x 5 with a post 10 x 10 x 20 on top, in PLA.
const tee = { format: "mill-part", version: 1, name: "tee", units: "mm", material: { name: "PLA (Prusament)", density: 1.24 }, features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 5 }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 20, op: "add" },
] };
const grab = async () => {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#printpanel [data-key="print-export"]')]);
  return { name: dl.suggestedFilename(), data: fs.readFileSync(await dl.path()) };
};
/** The corners of the box around the triangles of a binary STL file, and the volume inside the triangles. */
const stl = (buf) => {
  const n = buf.readUInt32LE(80);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let vol = 0;
  for (let t = 0; t < n; t++) {
    const p = [];
    for (let k = 0; k < 3; k++) { const o = 84 + 50 * t + 12 + 12 * k; p.push([buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)]); }
    for (const q of p) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
    vol += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1]) - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0]) + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
  }
  return { n, lo, hi, vol };
};

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((d) => window.mill.setDocument(d), tee); await built(); await settle(400);

await step("the panel opens from Export, suggests the face for the bed, and reports the checks", async () => {
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(600);
  assert.equal(await page.isVisible("#printpanel"), true);
  assert.equal(await st("m.print.open() && v.printPreview"), true);
  const ways = await page.evaluate(() => [...document.querySelectorAll('#printpanel select[data-key="print-bed"] option')].map((o) => o.textContent));
  assert.equal(ways.length, 6);
  assert.equal(ways[0], "Bottom (as modeled): no support");
  assert.match(ways[ways.length - 1], /^Top: support 15 cm²$/);
  assert.equal(await page.inputValue('#printpanel select[data-key="print-printer"]'), "p1s");
  assert.match(await line("size"), /Size on the bed 40 × 40 × 25 mm: inside the 256 × 256 × 250 mm of the Bambu Lab P1S/);
  assert.match(await line("support"), /No surface needs support/);
  await page.waitForFunction(() => /Thinnest wall/.test(document.querySelector('#printpanel [data-key="print-walls"]')?.textContent ?? ""), null, { timeout: 20000 });
  assert.match(await line("walls"), /Thinnest wall 5 mm$/);
  await page.waitForSelector('#printpanel [data-key="print-holes"]', { timeout: 20000 });
  assert.match(await line("holes"), /No round holes/);
  assert.match(await line("mass"), /Volume 10 cm³: at most 12\.4 g of PLA \(Prusament\), if printed solid/);
  assert.doesNotMatch(await page.textContent("#printpanel"), /Sketch/);
  // The grid gives way to the bed.
  assert.equal(await st("v.furniture.visible"), false);
  assert.equal(await st("v.printGroup.children.length"), 3); // the plate, its grid and its outline
  await shot("print-1-panel");
});

await step("another face on the bed: the surfaces that need support turn orange, and the limits can be changed", async () => {
  const orange = () => st("(() => { const c = v.mesh.geometry.getAttribute('color').array; let n = 0; for (let i = 0; i < c.length; i += 3) if (Math.abs(c[i] - 0.745) < 0.03 && c[i + 2] < 0.02) n++; return n; })()");
  assert.equal(await orange(), 0);
  const ways = await page.evaluate(() => [...document.querySelectorAll('#printpanel select[data-key="print-bed"] option')].map((o) => o.textContent));
  await page.selectOption('#printpanel select[data-key="print-bed"]', String(ways.length - 1)); await settle(300);
  assert.match(await line("support"), /15 cm² of surface needs support \(orange\)/);
  assert.match(await page.getAttribute('#printpanel [data-key="print-support"]', "class"), /warn/);
  assert.ok((await orange()) > 0, "orange vertices on the hanging plate");
  assert.match(await page.textContent("#printpanel"), /The bottom on the bed needs the least support/);
  await shot("print-2-overhang");
  // A wall limit above the plate thickness marks the plate.
  const wall = page.locator('#printpanel input[data-key="print-minWall"]');
  await wall.fill("6"); await wall.press("Enter");
  await page.waitForFunction(() => /below the limit/.test(document.querySelector('#printpanel [data-key="print-walls"]')?.textContent ?? ""), null, { timeout: 20000 });
  assert.match(await line("walls"), /Thinnest wall 5 mm, below the limit of 6 mm \(blue\)/);
  await wall.fill("0.8"); await wall.press("Enter"); await settle(400);
  // The smaller printer still holds the part.
  await page.selectOption('#printpanel select[data-key="print-printer"]', "a1mini"); await settle(200);
  assert.match(await line("size"), /inside the 180 × 180 × 180 mm of the Bambu Lab A1 mini/);
  await page.selectOption('#printpanel select[data-key="print-printer"]', "p1s"); await settle(200);
});

await step("the exported file holds the part as laid on the bed, in the middle of the bed", async () => {
  await page.click('#printformat [data-v="stl"]'); await settle(200);
  const f = await grab();
  assert.equal(f.name, "tee.stl");
  const m = stl(f.data);
  // Stood on the top of the post: 25 high, the post at the bed, the plate above.
  assert.ok(Math.abs(m.lo[2]) < 1e-4 && Math.abs(m.hi[2] - 25) < 1e-4, `z from ${m.lo[2]} to ${m.hi[2]}`);
  assert.ok(Math.abs((m.lo[0] + m.hi[0]) / 2 - 128) < 1e-3 && Math.abs((m.lo[1] + m.hi[1]) / 2 - 128) < 1e-3);
  assert.ok(Math.abs(m.vol - 10000) < 1, `volume ${m.vol}`);
  assert.match(await page.textContent("#toast"), /Saved tee\.stl for the Bambu Lab P1S: .* triangles, laid with the top on the bed/);
  // 3MF: millimeters are named in the file.
  await page.click('#printformat [data-v="3mf"]'); await settle(200);
  const g = await grab();
  assert.equal(g.name, "tee.3mf");
  assert.ok(g.data.toString("latin1").includes('unit="millimeter"'));
});

await step("hole clearance makes the holes of the Hole tool larger in the file, and the part stays as designed", async () => {
  const plate = JSON.parse(fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await st("m.print.open()"), false);
  assert.equal(await st("v.printPreview || !v.furniture.visible"), false);
  await page.evaluate((d) => window.mill.setDocument(d), plate); await built(); await settle(400);
  await page.evaluate(() => window.mill.print.toggle(true)); await settle(500);
  await page.click('#printformat [data-v="stl"]'); await settle(200);
  const plain = stl((await grab()).data);
  const before = await st("s.result.volume");
  assert.ok(Math.abs(plain.vol - before) < 0.02 * before, `fine mesh volume ${plain.vol} against ${before}`);
  const c = page.locator('#printpanel input[data-key="print-clearance"]');
  await c.fill("0.4"); await c.press("Enter"); await settle(300);
  const grown = stl((await grab()).data);
  assert.ok(grown.vol < plain.vol - 5, `larger holes remove material: ${plain.vol} -> ${grown.vol}`);
  assert.match(await page.textContent("#toast"), /holes 0\.4 mm larger/);
  assert.equal(await st("s.result.volume"), before, "the part on screen is unchanged");
  assert.equal(await st("s.doc.features.find((f) => f.type === 'hole').custom"), undefined);
  await c.fill("0"); await c.press("Enter"); await settle(200);
});

await step("an assembly exports its printed parts on a plate, each copy placed, with library hardware left out", async () => {
  await page.keyboard.press("Escape"); await settle(200);
  const Q = [0, 0, 0, 1];
  const block = { format: "mill-part", version: 1, name: "Block", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" } ] };
  const pin = { format: "mill-part", version: 1, name: "Screw", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 2 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" } ] };
  const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
    parts: [{ id: "pA", name: "Tee", doc: { ...tee, name: "Tee" } }, { id: "pB", name: "Block", doc: block }, { id: "pC", name: "Screw", doc: pin, source: "ISO 4762" }],
    instances: [
      { id: "a", part: "pA", name: "Tee:1", pos: [0, 0, 0], quat: Q, fixed: true },
      { id: "b", part: "pB", name: "Block:1", pos: [60, 0, 0], quat: Q },
      { id: "c", part: "pB", name: "Block:2", pos: [60, 40, 0], quat: Q },
      { id: "d", part: "pC", name: "Screw:1", pos: [0, 60, 0], quat: Q },
    ] };
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 4 && window.mill.viewer.placed.size === 4, null, { timeout: 60000 }); await settle(500);
  const [dl] = await Promise.all([page.waitForEvent("download"), (async () => { await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); })()]);
  assert.equal(dl.suggestedFilename(), "rig-print.3mf");
  const text = fs.readFileSync(await dl.path()).toString("latin1");
  assert.deepEqual([...text.matchAll(/<object id="\d+" type="model" name="([^"]+)"/g)].map((m) => m[1]), ["Tee", "Block"]);
  const items = [...text.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)].map((m) => [Number(m[1]), m[2].split(" ").map(Number)]);
  assert.deepEqual(items.map((i) => i[0]).sort(), [1, 2, 2]);
  // Each copy has its own place on the bed, inside the 256 mm plate.
  const spots = items.map((i) => `${i[1][9]},${i[1][10]}`);
  assert.equal(new Set(spots).size, 3);
  for (const [, m] of items) assert.ok(m[9] >= 6 && m[9] <= 250 && m[10] >= 6 && m[10] <= 250 && m[11] === 0);
  assert.match(await page.textContent("#toast"), /Saved rig-print\.3mf for the Bambu Lab P1S: 3 printed parts \(2 distinct\) on 1 plate\. Left out: 1 piece of hardware\./);
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
