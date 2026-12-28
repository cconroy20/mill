// The 3D Print panel: the face on the bed, the checks, the preview, and the exported file as laid on the bed.
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import { page, shot, settle, url, desktop, makeStep, makeSt, boot, finish } from "./ui.mjs";

const step = makeStep("print-", 5);
const st = makeSt("s", "v");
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

/** The model file of a 3MF package, stored or compressed by deflate. */
const model3mf = (buf) => {
  for (let o = 0; o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50; ) {
    const method = buf.readUInt16LE(o + 8), size = buf.readUInt32LE(o + 18), nameLen = buf.readUInt16LE(o + 26), extra = buf.readUInt16LE(o + 28);
    const name = buf.toString("latin1", o + 30, o + 30 + nameLen);
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size);
    if (name === "3D/3dmodel.model") return (method === 8 ? zlib.inflateRawSync(data) : data).toString("latin1");
    o += 30 + nameLen + extra + size;
  }
  throw new Error("no model in the 3MF file");
};

/** The volume of each object of a 3MF file, by name, from its triangles. */
const vol3mf = (text) => {
  const out = {};
  for (const m of text.matchAll(/<object id="\d+" type="model" name="([^"]+)"><mesh><vertices>([\s\S]*?)<\/vertices><triangles>([\s\S]*?)<\/triangles>/g)) {
    const v = [...m[2].matchAll(/x="([^"]+)" y="([^"]+)" z="([^"]+)"/g)].map((q) => [Number(q[1]), Number(q[2]), Number(q[3])]);
    let vol = 0;
    for (const t of m[3].matchAll(/v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)) {
      const [a, b, c] = [v[t[1]], v[t[2]], v[t[3]]];
      vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    out[m[1]] = vol;
  }
  return out;
};

await boot();
await page.evaluate((d) => window.mill.setDocument(d), tee); await built(); await settle(400);

await step("the panel opens from Export, suggests the face for the bed, and reports the checks", async () => {
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(600);
  assert.equal(await page.isVisible("#printpanel"), true);
  assert.equal(await st("m.print.open() && v.printPreview"), true);
  const ways = await page.evaluate(() => [...document.querySelectorAll('#printpanel select[data-key="print-bed"] option')].map((o) => o.textContent));
  assert.equal(ways.length, 6);
  assert.equal(ways[0], "Bottom (as modeled): no support");
  assert.match(ways[ways.length - 1], /^Top: support 15 cm²$/);
  assert.equal(await page.inputValue('#printpanel select[data-key="print-printer"]'), "h2d");
  assert.match(await line("size"), /Size on the bed 40 × 40 × 25 mm: inside the 350 × 320 × 325 mm of the Bambu Lab H2D/);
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
  if (!(await page.locator('#printpanel [data-key="print-limits"]').evaluate((d) => d.open))) await page.click('#printpanel [data-key="print-limits"] summary');
  const wall = page.locator('#printpanel input[data-key="print-minWall"]');
  await wall.fill("6"); await wall.press("Enter");
  await page.waitForFunction(() => /below the limit/.test(document.querySelector('#printpanel [data-key="print-walls"]')?.textContent ?? ""), null, { timeout: 20000 });
  assert.match(await line("walls"), /Thinnest wall 5 mm, below the limit of 6 mm \(blue\)/);
  await wall.fill("0.8"); await wall.press("Enter"); await settle(400);
  // The smaller printer still holds the part.
  await page.selectOption('#printpanel select[data-key="print-printer"]', "a1mini"); await settle(200);
  assert.match(await line("size"), /inside the 180 × 180 × 180 mm of the Bambu Lab A1 mini/);
  // The steps that follow print on the P1S.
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
  // The steep edges on the bed, the four top edges of the post, take the chamfer of 0.4 mm: a triangle of 0.08 mm²
  // along the 40 mm of the outline, less the four corners counted twice.
  const chamfered = 10000 - (0.08 * 40 - (4 * 0.4 ** 3) / 3);
  assert.ok(Math.abs(m.vol - chamfered) < 0.05, `volume ${m.vol}`);
  assert.match(await page.textContent('#printpanel [data-key="print-changes-bed"]'), /^4 steep edges: a chamfer of 0\.4 mm$/);
  assert.equal(await st("s.result.volume"), 10000, "the part as designed keeps its edges");
  assert.match(await page.textContent("#toast"), /Saved tee\.stl for the Bambu Lab P1S: .* triangles, laid with the top on the bed, 1 change for printing$/);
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
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  assert.match(await page.textContent('#inspector [data-key="aprint-count"]'), /^3 printed parts \(2 distinct\) go on plates, each laid on the face that needs the least support\. Left out: 1 piece of hardware\.$/);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#inspector [data-key="aprint-export"]')]);
  assert.equal(dl.suggestedFilename(), "rig-print.3mf");
  const text = fs.readFileSync(await dl.path()).toString("latin1");
  assert.deepEqual([...text.matchAll(/<object id="\d+" type="model" name="([^"]+)"/g)].map((m) => m[1]), ["Tee", "Block"]);
  const items = [...text.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)].map((m) => [Number(m[1]), m[2].split(" ").map(Number)]);
  assert.deepEqual(items.map((i) => i[0]).sort(), [1, 2, 2]);
  // Each copy has its own place on the bed, inside the 256 mm plate.
  const spots = items.map((i) => `${i[1][9]},${i[1][10]}`);
  assert.equal(new Set(spots).size, 3);
  for (const [, m] of items) assert.ok(m[9] >= 6 && m[9] <= 250 && m[10] >= 6 && m[10] <= 250 && m[11] === 0);
  assert.match(await page.textContent("#toast"), /Saved rig-print\.3mf for the Bambu Lab P1S: 3 printed parts \(2 distinct\) on 1 plate\. Left out: 1 piece of hardware\. Changes for printing: 2\.$/);
  // The panel lists what the export changed: the steep edges on the bed of each part.
  assert.deepEqual(await page.$$eval('#inspector [data-key="aprint-made"] .printchange', (els) => els.map((e) => e.textContent)), ["Tee, 4 steep edges: a chamfer of 0.4 mm", "Block, 4 steep edges: a chamfer of 0.4 mm"]);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.isVisible('#inspector [data-key="aprint-export"]'), false);
});

await step("a part with holes on their side, tapped holes and a fillet on the bed: the changes are listed and shown", async () => {
  const block = [
    { id: "s", type: "sketch", name: "Profile 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 20, op: "add" },
  ];
  const bracket = { format: "mill-part", version: 1, name: "bracket", units: "mm", features: [...block,
    { id: "h1", type: "hole", name: "Hole 1", face: { c: [30, 0, 10], n: [1, 0, 0] }, positions: [[0, 10]], kind: "simple", standard: "iso", size: "M6", fit: "normal", diameter: 6.6, throughAll: true, depth: 15 },
    { id: "h2", type: "hole", name: "Hole 2", face: { c: [0, 0, 20], n: [0, 0, 1] }, positions: [[-20, 12], [20, 12]], kind: "tapped", standard: "iso", size: "M3", fit: "normal", diameter: 2.5, throughAll: false, depth: 7.5, threadDepth: 6, thread: "M3x0.5" },
  ] };
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "bracket.mill", text, path: null }), JSON.stringify(bracket));
  await page.waitForFunction(() => { const r = window.mill.state.result; return !window.mill.asm.active && window.mill.state.doc.name === "bracket" && r?.bbox && r.bbox.max[0] - r.bbox.min[0] > 59.9 && r.faces.some((f) => f.type === "CYLINDRE"); }, null, { timeout: 30000 }); await settle(400);
  // The bottom edges, rounded.
  const bottom = await page.evaluate(() => window.mill.state.result.edges.filter((e) => !e.seam && Math.abs(e.m[2]) < 1e-6).map((e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name })));
  assert.equal(bottom.length, 4);
  await page.evaluate((edges) => window.mill.setDocument({ ...window.mill.state.doc, features: [...window.mill.state.doc.features, { id: "f1", type: "fillet", name: "Fillet 1", radius: 2, edges }] }), bottom); await built(); await settle(400);
  const designed = await st("s.result.volume");
  await page.evaluate(() => window.mill.print.toggle(true)); await settle(300);
  // Laid on the bottom, with the rounded edges on the bed.
  const ways = await page.evaluate(() => [...document.querySelectorAll('#printpanel select[data-key="print-bed"] option')].map((o) => o.textContent));
  await page.selectOption('#printpanel select[data-key="print-bed"]', String(ways.findIndex((w) => w.startsWith("Bottom"))));
  await page.waitForSelector('#printpanel [data-key="print-changes-insert"] .printchange:not(:has(.dots))', { timeout: 30000 }); await settle(300);
  const list = (g) => page.$$eval(`#printpanel [data-key="print-changes-${g}"] .printchange`, (els) => els.map((e) => e.textContent));
  assert.deepEqual(await list("teardrop"), ["Hole 1: 1 hole, ⌀6.6 mm"]);
  assert.deepEqual(await list("bed"), ["Fillet 1: 4 rounded edges of 2 mm become 45° chamfers"]);
  assert.deepEqual(await list("insert"), ["Hole 2: M3, ⌀4 mm, 7.5 mm deep (2 holes)"]);
  // The view shows the part as changed; the part as designed is untouched.
  const shownVol = await st("v.lastResult.volume");
  assert.ok(shownVol < designed - 1, `the changed part in view: ${shownVol} against ${designed}`);
  assert.equal(await st("s.result.volume"), designed);
  assert.equal(await st("s.doc.features.find((f) => f.id === 'h2').kind"), "tapped");
  await shot("print-3-changes");
  // Without teardrops the list of that change goes, and the part in view has round holes again.
  await page.click('#printpanel [data-key="print-teardrop"]');
  await page.waitForFunction((was) => Math.abs(window.mill.viewer.lastResult.volume - was) > 1, shownVol, { timeout: 30000 }); await settle(300);
  assert.equal(await page.$('#printpanel [data-key="print-changes-teardrop"]'), null);
  const roundVol = await st("v.lastResult.volume");
  // A teardrop on the M6 hole adds 0.043 r² along the 60 mm of the hole.
  const extra = 3.3 * 3.3 * (2 * Math.SQRT2 - 2.5 - (Math.PI / 2 - 1) / 2) * 60;
  assert.ok(Math.abs(roundVol - shownVol - extra) < 0.05, `teardrop ${roundVol - shownVol} against ${extra}`);
  // The file holds the part as shown.
  await page.click('#printformat [data-v="stl"]'); await settle(200);
  const f = stl((await grab()).data);
  assert.ok(Math.abs(f.vol - roundVol) < 0.01 * roundVol, `file ${f.vol} against ${roundVol}`);
  assert.match(await page.textContent("#toast"), /laid with the bottom on the bed, 2 changes for printing$/);
  await page.click('#printpanel [data-key="print-teardrop"]'); await settle(300);
  await page.keyboard.press("Escape"); await settle(300);
  assert.equal(await st("v.lastResult === s.result"), true, "the part as designed is back in view");
});

await step("an assembly loosens a round fit between printed parts: the hole is cut larger in the file", async () => {
  const Q = [0, 0, 0, 1];
  const plate = { format: "mill-part", version: 1, name: "Plate", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 30 }, { type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 8, op: "add" } ] };
  const pin = { format: "mill-part", version: 1, name: "Pin", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 20, op: "add" } ] };
  const fit = { format: "mill-assembly", version: 1, name: "fit", units: "mm",
    parts: [{ id: "pP", name: "Plate", doc: plate }, { id: "pQ", name: "Pin", doc: pin }],
    instances: [
      { id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true },
      { id: "b", part: "pQ", name: "Pin:1", pos: [0, 0, -6], quat: Q },
    ] };
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "fit.millasm", text, path: null }), JSON.stringify(fit));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "fit" && window.mill.viewer.placed.size === 2, null, { timeout: 60000 }); await settle(500);
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  assert.deepEqual(await page.$$eval('#inspector [data-key="aprint-fitlist"] .printchange', (els) => els.map((e) => e.textContent)), ["Pin:1 in Plate:1: hole of Plate:1 ⌀10 → ⌀11 mm"]);
  await shot("print-4-fits");
  // Without the chamfers on the bed, the volumes have a closed form.
  await page.click('#inspector [data-key="aprint-bedEdges"]'); await settle(200);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#inspector [data-key="aprint-export"]')]);
  const vols = vol3mf(fs.readFileSync(await dl.path()).toString("latin1"));
  const want = 30 * 30 * 8 - Math.PI * 5.5 * 5.5 * 8;
  assert.ok(Math.abs(vols.Plate - want) < 1, `plate ${vols.Plate} against ${want}`);
  assert.ok(Math.abs(vols.Pin - Math.PI * 25 * 20) < 1, `pin ${vols.Pin}`);
  assert.match(await page.textContent("#toast"), /Round fits loosened: 1\.$/);
  await page.click('#inspector [data-key="aprint-bedEdges"]'); await settle(200);
  // A gap the fit already has finds nothing to loosen.
  const gap = page.locator('#inspector input[data-key="aprint-gap"]');
  await gap.fill("0"); await gap.press("Enter"); await settle(300);
  assert.match(await page.textContent('#inspector [data-key="aprint-fitlist"]'), /No round fit is tighter than the gap/);
  await gap.fill("0.5"); await gap.press("Enter"); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
});

await step("a scaled model: hardware and parts too small are left out and drawn faint, a thin plate is thickened, one piece or a piece for each sub-assembly, loose parts tied", async () => {
  const Q = [0, 0, 0, 1];
  const solid = (name, profile, distance) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [profile] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance, op: "add" } ] });
  const model = { format: "mill-assembly", version: 1, name: "bench", units: "mm",
    parts: [
      { id: "pP", name: "Plate", doc: solid("Plate", { type: "rect", x: 0, y: 0, w: 200, h: 100 }, 3) },
      { id: "pB", name: "Block", doc: solid("Block", { type: "rect", x: 0, y: 0, w: 100, h: 80 }, 60) },
      { id: "pN", name: "Pin", doc: solid("Pin", { type: "circle", x: 0, y: 0, r: 2 }, 10) },
      { id: "pS", name: "Screw", doc: solid("Screw", { type: "circle", x: 0, y: 0, r: 3 }, 20), source: "ISO 4762" },
    ],
    groups: [{ id: "g1", name: "Base" }, { id: "g2", name: "Drive" }],
    instances: [
      { id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true, group: "g1" },
      { id: "b", part: "pB", name: "Block:1", pos: [0, 0, 3], quat: Q, group: "g1" },
      { id: "c", part: "pS", name: "Screw:1", pos: [10, 10, 63], quat: Q, group: "g1" },
      { id: "d", part: "pN", name: "Pin:1", pos: [50, 50, 63], quat: Q, group: "g1" },
      { id: "e", part: "pB", name: "Block:2", pos: [300, 0, 0], quat: Q, group: "g2" },
      // A cover 7 mm above the block, held by the screw: without the screw the cover floats free.
      { id: "f", part: "pP", name: "Plate:2", pos: [0, 0, 70], quat: Q, group: "g1" },
    ] };
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "bench.millasm", text, path: null }), JSON.stringify(model));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "bench" && window.mill.viewer.placed.size === 6, null, { timeout: 60000 }); await settle(500);
  // Workers find the hulls of the four parts in sub-assemblies after the build, for the outlines of a scaled model.
  await page.waitForFunction(() => ["pP", "pB", "pN", "pS"].every((id) => { const a = window.mill.asm, h = a.hullsCache.get(id); return h?.stamp === a.built.get(id)?.stamp && h.corners?.length >= 24; }), null, { timeout: 20000 });
  const faint = () => page.evaluate(() => { let n = 0; window.mill.viewer.asmGroup.traverse((o) => { if (o.userData?.faint) n++; }); return n; });
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  await page.click('#inspector [data-key="aprint-mode-model"]'); await settle(300);
  // The model prints as one piece by default, small enough for the whole of the assembly to fit the bed.
  assert.match(await page.textContent('#inspector [data-key="aprint-model"]'), /^At 1:1\.9 the model measures .* mm, in one piece,/);
  await page.selectOption('#inspector [data-key="aprint-pieces"]', "groups"); await settle(300);
  // A piece for each sub-assembly, fit to the bed: a model this small prints at full size.
  assert.match(await page.textContent('#inspector [data-key="aprint-model"]'), /^At 1:1 the model measures 450 × 102 × 73 mm, in 2 pieces, with 5 parts\. Left out: 1 piece of hardware\.$/);
  await page.click('#inspector [data-key="aprint-fit"]'); await settle(200);
  const ratio = page.locator('#inspector input[data-key="aprint-ratio"]');
  await ratio.fill("10"); await ratio.press("Enter"); await settle(300);
  assert.match(await page.textContent('#inspector [data-key="aprint-model"]'), /^At 1:10 the model measures 45 × 10 × 7 mm, in 2 pieces, with 4 parts\. Left out: 1 part shorter than 2 mm and 1 piece of hardware\. 2 thin parts are thickened to 0\.8 mm\.$/);
  assert.deepEqual(await page.$$eval('#inspector [data-key="aprint-piecelist"] .printchange', (els) => els.map((e) => e.textContent)), ["Base: 20 × 10 × 7 mm, 3 parts", "Drive: 10 × 8 × 6 mm, 1 part"]);
  // A scale bar at most half the width of the bed (128 mm of the P1S): 1 m at 1:10 is 100 mm.
  assert.equal(await page.textContent('#inspector [data-key="aprint-barnote"]'), "The bar stands for 1 m and is 100 mm long at 1:10.");
  assert.equal(await page.isChecked('#inspector [data-key="aprint-skin"]'), true);
  // The screw and the pin are drawn faint while the panel shows the model.
  assert.equal(await faint(), 2);
  await shot("print-5-model");
  const exportModel = async () => {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#inspector [data-key="aprint-export"]')]);
    assert.equal(dl.suggestedFilename(), "bench-model-1to10.3mf");
    const text = model3mf(fs.readFileSync(await dl.path()));
    return { names: [...text.matchAll(/<object id="\d+" type="model" name="([^"]+)"/g)].map((m) => m[1]), vols: vol3mf(text), toast: await page.textContent("#toast") };
  };
  // One note of work while the model is made, with the piece in hand, in dots that count up.
  await page.evaluate(() => {
    window.__notes = [];
    const t = document.querySelector("#toast");
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) window.__notes.push(n.textContent);
      if (t.textContent.startsWith("Making the model") && !t.classList.contains("dots")) window.__notes.push("no dots");
    }).observe(t, { childList: true });
  });
  // The screw, hardware left out of the model by itself, stays where the screw holds the cover to the block. The pin
  // stands in the cover beside the block and joins nothing: the pin goes.
  let out = await exportModel();
  const notes = await page.evaluate(() => window.__notes);
  for (const t of ["Making the model", "Making the model: piece 1 of 2", "Making the model: piece 2 of 2", "Making the model: writing the file"]) assert.ok(notes.includes(t), `${t} in ${JSON.stringify(notes)}`);
  const made = notes.slice(0, notes.lastIndexOf("Making the model: writing the file") + 1);
  assert.ok(made.every((t) => /^Making the model(: (meshing part \d+ of \d+|piece [12] of 2|writing the file))?$/.test(t)), JSON.stringify(notes));
  assert.deepEqual(out.names, ["Base", "Drive", "Scale bar, 1 m at 1:10"]);
  // The block, the two plates thickened to 0.8 mm, and the screw, thickened to 0.8 mm across, at 1:10.
  const plates = 10 * 8 * 6 + 2 * 20 * 10 * 0.8;
  assert.ok(out.vols.Base > plates + 0.5 && out.vols.Base < plates + 2, `base ${out.vols.Base}`);
  assert.match(out.toast, /Saved bench-model-1to10\.3mf for the Bambu Lab P1S: 2 pieces at 1:10 on 1 plate, with 5 parts\. Left out: 1 part\. One small part or piece of hardware stays in the model to join others\. A scale bar of 1 m prints with the pieces\.$/);
  // Without the joining parts the cover floats free of the rest of its sub-assembly, 0.45 mm above the block at 1:10:
  // rods tie the cover to the block.
  await page.click('#inspector [data-key="aprint-joiners"]'); await settle(300);
  out = await exportModel();
  assert.deepEqual(out.names, ["Base", "Drive", "Scale bar, 1 m at 1:10"]);
  assert.match(out.toast, /: 2 pieces at 1:10 on 1 plate, with 4 parts\. Left out: 2 parts\. One part that would print apart is tied to the rest by [1-4] rods?\. A scale bar/);
  // Without the rods the cover is a piece of its own.
  await page.click('#inspector [data-key="aprint-tie"]'); await settle(300);
  out = await exportModel();
  assert.deepEqual(out.names, ["Base", "Base, loose: Plate:2", "Drive", "Scale bar, 1 m at 1:10"]);
  // The shells of a piece are summed as they stand: the block, and the plate thickened to 0.8 mm, at 1:10.
  assert.ok(Math.abs(out.vols.Base - (10 * 8 * 6 + 20 * 10 * 0.8)) < 0.01, `base ${out.vols.Base}`);
  assert.ok(Math.abs(out.vols["Base, loose: Plate:2"] - 20 * 10 * 0.8) < 0.01, `cover ${out.vols["Base, loose: Plate:2"]}`);
  assert.ok(Math.abs(out.vols.Drive - 10 * 8 * 6) < 0.01, `drive ${out.vols.Drive}`);
  assert.match(out.toast, /Saved bench-model-1to10\.3mf for the Bambu Lab P1S: 3 pieces at 1:10 on 1 plate, with 4 parts\. Left out: 2 parts\. One loose piece, free of the rest, prints separately\. A scale bar of 1 m prints with the pieces\.$/);
  assert.deepEqual(await page.$$eval('#inspector [data-key="aprint-madepieces"] .printchange', (els) => els.map((e) => e.textContent)), ["Base: 20 × 10 × 7 mm on the bed", "Base, loose: Plate:2: 20 × 10 × 1 mm on the bed", "Drive: 10 × 8 × 6 mm on the bed", "Scale bar, 1 m at 1:10: 116 × 19 × 3 mm on the bed"]);
  // The cover sits 0.45 mm above the block at 1:10, wider than the 0.4 mm default: bars cross a gap up to 0.5 mm.
  const gap = page.locator('#inspector input[data-key="aprint-gap"]');
  await gap.fill("0.5"); await gap.press("Enter"); await settle(300);
  out = await exportModel();
  assert.deepEqual(out.names, ["Base", "Drive", "Scale bar, 1 m at 1:10"]);
  assert.match(out.toast, /with 4 parts\. Left out: 2 parts\. [2-8] bars bridge narrow gaps between parts\. A scale bar of 1 m prints with the pieces\.$/);
  // Helpers on other cores (workers started by the model's worker) share the work of each piece, here even of a small
  // piece: the file is the same as the one made without them.
  const modelText = async () => {
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click('#inspector [data-key="aprint-export"]')]);
    return model3mf(fs.readFileSync(await dl.path()));
  };
  await page.evaluate(() => localStorage.setItem("mill-model-helpers", "0"));
  const home = await modelText();
  const helpers = [];
  const seen = (w) => { if (/modelhelper/.test(w.url())) helpers.push(w.url()); };
  page.on("worker", seen);
  await page.evaluate(() => { localStorage.setItem("mill-model-helpers", "2"); localStorage.setItem("mill-parallel-from", "0"); });
  const shared = await modelText();
  page.off("worker", seen);
  await page.evaluate(() => { localStorage.removeItem("mill-model-helpers"); localStorage.removeItem("mill-parallel-from"); });
  assert.ok(shared === home, `the file with helpers differs: ${shared.length} and ${home.length} characters`);
  // The desktop app runs its helpers as processes, not as workers (electron-model.mjs covers them).
  if (!desktop) assert.equal(helpers.length, 2, `helpers started: ${JSON.stringify(helpers)}`);
  // The settings go back to the defaults for the steps that follow.
  await page.click('#inspector [data-key="aprint-joiners"]'); await settle(300);
  await page.click('#inspector [data-key="aprint-tie"]'); await settle(300);
  await gap.fill("0.4"); await gap.press("Enter"); await settle(300);
  // As one piece at 1:10, the second block stands 10 mm from the end of the plate: rods tie the block to the plate.
  await page.selectOption('#inspector [data-key="aprint-pieces"]', "whole"); await settle(300);
  out = await exportModel();
  assert.deepEqual(out.names, ["bench", "Scale bar, 1 m at 1:10"]);
  assert.match(out.toast, /: 1 piece at 1:10 on 1 plate, .* One part that would print apart is tied to the rest by [1-4] rods?\. A scale bar/);
  // Back to the printed parts: nothing is faint.
  await page.click('#inspector [data-key="aprint-mode-parts"]'); await settle(300);
  assert.equal(await faint(), 0);
  assert.match(await page.textContent('#inspector [data-key="aprint-count"]'), /^5 printed parts/);
  // The panel opens again as it was left, and closing it brings the faint parts back to full strength.
  await page.click('#inspector [data-key="aprint-mode-model"]'); await settle(300);
  assert.equal(await faint(), 2);
  await page.keyboard.press("Escape"); await settle(300);
  assert.equal(await faint(), 0);
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  assert.equal(await page.isVisible('#inspector [data-key="aprint-model"]'), true);
  await page.click('#inspector [data-key="aprint-mode-parts"]'); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
});

await step("a scaled model of a large assembly: the copies a model leaves out leave their batch to be drawn faint, and come back", async () => {
  const Q = [0, 0, 0, 1];
  const solid = (name, profile, distance) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [profile] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance, op: "add" } ] });
  // Batches from 4 placed parts on, as in an assembly of many thousands.
  await page.evaluate(() => localStorage.setItem("mill-batch-from", "4"));
  const model = { format: "mill-assembly", version: 1, name: "copies", units: "mm",
    parts: [
      { id: "pP", name: "Plate", doc: solid("Plate", { type: "rect", x: 0, y: 0, w: 200, h: 100 }, 3) },
      { id: "pB", name: "Block", doc: solid("Block", { type: "rect", x: 0, y: 0, w: 40, h: 40 }, 30) },
      { id: "pN", name: "Pin", doc: solid("Pin", { type: "circle", x: 0, y: 0, r: 2 }, 10) },
    ],
    instances: [
      { id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true },
      ...[0, 1, 2].map((k) => ({ id: `b${k}`, part: "pB", name: `Block:${k + 1}`, pos: [-60 + 60 * k, 0, 3], quat: Q })),
      // The fourth pin is faint by the choice of the user.
      ...[0, 1, 2, 3].map((k) => ({ id: `n${k}`, part: "pN", name: `Pin:${k + 1}`, pos: [-60 + 40 * k, 30, 3], quat: Q, ...(k === 3 ? { faint: true } : {}) })),
    ] };
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "copies.millasm", text, path: null }), JSON.stringify(model));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "copies" && window.mill.viewer.placed.size === 8, null, { timeout: 60000 }); await settle(500);
  const view = () => page.evaluate(() => {
    const v = window.mill.viewer;
    // A faint part of a large assembly has a box too, drawn while the part is small on screen.
    const ghosts = new Set();
    v.asmGroup.traverse((o) => { if (o.userData?.faint) ghosts.add(o.userData.placedId); });
    const faint = ghosts.size;
    const batches = v.asmGroup.children.filter((o) => o.userData.batch && o === o.userData.batch.mesh).map((o) => o.userData.batch.ids.join(" ")).sort();
    return { faint, batches, placed: v.placed.size, pin: v.placedPosition("n1"), faintBox: !!v.placed.get("n3").box?.userData.faint };
  });
  const parts = { faint: 1, batches: ["b0 b1 b2", "n0 n1 n2"], placed: 8, pin: [-20, 30, 3], faintBox: true };
  assert.deepEqual(await view(), parts);
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  await page.click('#inspector [data-key="aprint-mode-model"]'); await settle(300);
  // At 1:10 the pins are 1 mm long: all four are left out, drawn faint, each by itself.
  assert.match(await page.textContent('#inspector [data-key="aprint-model"]'), /^At 1:10 .* with 4 parts\. Left out: 4 parts shorter than 2 mm\./);
  assert.deepEqual(await view(), { ...parts, faint: 4, batches: ["b0 b1 b2"] });
  // Back to the printed parts: the pins are a batch again, and the fourth pin stays faint.
  await page.click('#inspector [data-key="aprint-mode-parts"]'); await settle(300);
  assert.deepEqual(await view(), parts);
  await page.click('#inspector [data-key="aprint-mode-model"]'); await settle(300);
  assert.equal((await view()).faint, 4);
  await page.keyboard.press("Escape"); await settle(300);
  assert.deepEqual(await view(), parts);
  await page.click('[data-tool="Export"]'); await page.click("#menu >> text=For 3D Printing"); await settle(400);
  await page.click('#inspector [data-key="aprint-mode-parts"]'); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
  await page.evaluate(() => localStorage.removeItem("mill-batch-from"));
});

await finish({ style: "colon" });
