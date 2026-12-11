// Identify as Hole: a cut of circles becomes a Hole feature, with a screw size, in the place of the cut. Tools >
// Identify Holes does so for every cut of circles in the part at once, and for the round holes of an imported solid.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-identifyhole-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(900); };
const XY10 = { kind: "base", name: "XY", offset: 10 };
const plate = [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 10, op: "add" },
  // Two clearance holes for M5 screws (5.5 mm, the normal fit), through.
  { id: "s2", type: "sketch", name: "Profile 2", plane: XY10, profiles: [{ type: "circle", x: -20, y: 0, r: 2.75 }, { type: "circle", x: 20, y: 0, r: 2.75 }] },
  { id: "c2", type: "extrude", name: "Cut 1", sketch: "s2", distance: 10, op: "cut", throughAll: true },
  // A blind hole of 4.2 mm, the tap drill of M5, 6 deep.
  { id: "s3", type: "sketch", name: "Profile 3", plane: XY10, profiles: [{ type: "circle", x: 0, y: 12, r: 2.1 }] },
  { id: "c3", type: "extrude", name: "Cut 2", sketch: "s3", distance: 6, op: "cut" },
  // A slot, which stays a cut.
  { id: "s4", type: "sketch", name: "Profile 4", plane: XY10, profiles: [{ type: "rect", x: 0, y: -15, w: 20, h: 4 }] },
  { id: "c4", type: "extrude", name: "Cut 3", sketch: "s4", distance: 2, op: "cut" },
];
const open = async (features) => {
  await page.evaluate((fs) => window.mill.setDocument({ format: "mill-part", version: 1, name: "plate", units: "mm", features: fs }), features);
  await waitBuild();
};
const identify = async (id) => {
  await page.evaluate((i) => window.mill.actions.selectFeature(i), id); await settle(300);
  await page.click("#identifyhole"); await waitBuild();
};

await page.goto(url);
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("a through cut of two 5.5 mm circles becomes one M5 clearance hole feature in the place of the cut", async () => {
  await open(plate);
  const before = await st("s.result.volume");
  await identify("c2");
  assert.deepEqual(await st("s.doc.features.map((f) => f.type)"), ["sketch", "extrude", "hole", "sketch", "extrude", "sketch", "extrude"]);
  const h = await st("s.doc.features[2]");
  assert.equal(h.kind, "simple");
  assert.equal(h.standard, "iso");
  assert.equal(h.size, "M5");
  assert.equal(h.fit, "normal");
  assert.equal(h.custom, undefined);
  assert.equal(h.throughAll, true);
  assert.equal(h.diameter, 5.5);
  assert.deepEqual(h.positions.map((q) => q.map((v) => +v.toFixed(6))), [[-20, 0], [20, 0]]);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before);
  assert.equal(await st("s.selFeature"), h.id);
  assert.match(await page.textContent("#toast"), /Cut 1 is now Hole 1/);
  await shot("identifyhole-1-through");
});

await step("a blind 4.2 mm cut keeps the diameter, takes the M5 size and keeps the flat bottom; Undo brings the cut back", async () => {
  const before = await st("s.result.volume");
  await identify("c3");
  const h = await st("s.doc.features.find((f) => f.type === 'hole' && !f.throughAll)");
  assert.equal(h.size, "M5");
  assert.equal(h.custom, true);
  assert.equal(h.diameter, 4.2);
  assert.equal(h.depth, 6);
  assert.equal(h.flatBottom, true);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before, "the same volume");
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.features.some((f) => f.id === 'c3')"), true);
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before);
});

await step("a cut of other shapes stays a cut and says why", async () => {
  await identify("c4");
  assert.equal(await st("s.doc.features.some((f) => f.id === 'c4')"), true);
  assert.match(await page.textContent("#toast"), /Only a cut of circles can become a hole/);
});

await step("on a part laid on its side by an Orient, the hole lands where the cut was", async () => {
  const side = { c: [0, -25, 5], n: [0, -1, 0] };
  await open([...plate, { id: "o", type: "orient", name: "Orient 1", face: side, spin: 0 }]);
  const before = await st("s.result.volume");
  const box = await st("s.result.bbox");
  await identify("c2");
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before);
  assert.deepEqual(await st("s.result.bbox"), box);
  const h = await st("s.doc.features.find((f) => f.type === 'hole')");
  assert.deepEqual(h.face.n.map((v) => Math.round(v)), [0, 0, 1]);
  assert.deepEqual(h.positions.map((q) => q.map((v) => +v.toFixed(6))), [[-20, 0], [20, 0]]);
});

await step("Tools > Identify Holes makes every cut of circles into holes in one step, and a slot stays a cut", async () => {
  await open(plate);
  const before = await st("s.result.volume");
  await page.evaluate(() => window.mill.runCommand("identify-holes")); await waitBuild();
  await page.waitForFunction(() => /now holes/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 30000 });
  assert.deepEqual(await st("s.doc.features.map((f) => f.name)"), ["Profile 1", "Extrude 1", "Hole 1", "Hole 2", "Profile 4", "Cut 3"]);
  assert.match(await page.textContent("#toast"), /Cut 1, Cut 2 are now holes/);
  const [a, b] = await st("s.doc.features.filter((f) => f.type === 'hole')");
  assert.deepEqual([a.size, a.fit, a.throughAll, a.fromPlane, a.flatBottom], ["M5", "normal", true, true, undefined]);
  assert.deepEqual([b.diameter, b.depth, b.flatBottom, b.custom], [4.2, 6, true, true]);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before);
  await shot("identifyhole-5-all");
  // One Undo brings back both cuts and their profiles.
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map((f) => f.id)"), plate.map((f) => f.id));
});

await step("the Hole panel turns the flat bottom off, and the hole then ends in a drill point", async () => {
  await page.evaluate(() => window.mill.runCommand("identify-holes")); await waitBuild();
  await page.waitForFunction(() => /now holes/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 30000 });
  const before = await st("s.result.volume");
  const id = await st("s.doc.features.find((f) => f.type === 'hole' && !f.throughAll).id");
  await page.evaluate((i) => window.mill.actions.selectFeature(i), id); await settle(300);
  const box = page.locator("label.check", { hasText: "Flat bottom" });
  assert.equal(await box.locator("input").isChecked(), true);
  await box.locator("input").uncheck(); await waitBuild();
  const point = (Math.PI / 3) * 2.1 ** 2 * (2.1 / Math.tan((59 * Math.PI) / 180));
  assert.ok(Math.abs(before - (await st("s.result.volume")) - point) < 1e-3, "the drill point");
  assert.equal(await st(`s.doc.features.find((f) => f.id === "${id}").flatBottom`), undefined);
  await shot("identifyhole-6-point");
});

await step("on a part laid on its side by an Orient, Identify Holes keeps the part where it is", async () => {
  const side = { c: [0, -25, 5], n: [0, -1, 0] };
  await open([...plate, { id: "o", type: "orient", name: "Orient 1", face: side, spin: 0 }]);
  const before = await st("s.result.volume");
  const box = await st("s.result.bbox");
  await page.evaluate(() => window.mill.runCommand("identify-holes")); await waitBuild();
  await page.waitForFunction(() => /now holes/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 30000 });
  assert.equal(await st("s.doc.features.filter((f) => f.type === 'hole').length"), 2);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - before) < 1e-6 * before);
  assert.deepEqual(await st("s.result.bbox"), box);
});

await step("a STEP solid opens with its round holes as Hole features, and the part keeps its shape", async () => {
  await open(plate);
  const vol = await st("s.result.volume");
  const text = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
  // Onto an empty part, the file opens as a part of its own (onto a part in view, the file would join that part).
  await open([]);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.step", text, path: null }), text);
  await page.waitForFunction(() => /^Imported plate\.step/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 60000 });
  await waitBuild();
  assert.match(await page.textContent("#toast"), /3 holes of the solid are now Hole features/);
  const holes = await st("s.doc.features.filter((f) => f.type === 'hole').map((f) => [f.positions.length, f.throughAll, !!f.flatBottom, f.diameter])");
  assert.deepEqual(holes.sort(), [[1, false, true, 4.2], [2, true, false, 5.5]]);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.ok(Math.abs((await st("s.result.volume")) - vol) < 1e-4 * vol, "the part keeps its volume");
  // The holes belong to the opened part: Undo has nothing to take back.
  assert.equal(await st("s.undo.length"), 0);
  await shot("identifyhole-7-step");
  // Tools > Identify Holes on an imported solid in view: one step of Undo.
  await open([{ id: "im", type: "import", name: "Import plate", format: "step", data: text }]);
  await page.evaluate(() => window.mill.runCommand("identify-holes")); await waitBuild();
  await page.waitForFunction(() => /holes of the solid are now Hole features/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 60000 });
  assert.equal(await st("s.doc.features.filter((f) => f.type === 'hole').length"), 2);
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map((f) => f.id)"), ["im"]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
