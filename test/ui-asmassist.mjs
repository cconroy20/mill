// The Claude box in an assembly: Claude sees a summary of the assembly and answers with actions from a fixed set,
// which Mill applies as one undo step; counts and masses are worked out by Mill. Claude is replaced by set answers.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-asmassist-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; const a = m.asm; return ${expr}; })()`);
const XY = { kind: "base", name: "XY" };
const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
] });
const Q = [0, 0, 0, 1];
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  groups: [{ id: "g1", name: "Stage" }, { id: "g2", name: "Posts", parent: "g1" }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true, group: "g1" },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q, group: "g2" },
    { id: "c", part: "pB", name: "Post:2", pos: [-10, 0, 5], quat: Q, group: "g2" },
    { id: "d", part: "pB", name: "Post:3", pos: [60, 0, 0], quat: Q },
    { id: "e", part: "pA", name: "Plate:2", pos: [0, 60, 0], quat: Q },
  ] };
const answer = (obj) => page.evaluate((text) => { window.__asked = []; window.mill.assist.setAsk(async (system, prompt) => { window.__asked.push({ system, prompt }); await new Promise((r) => setTimeout(r, 100)); return text; }); }, typeof obj === "string" ? obj : JSON.stringify(obj));
const ask = async (request) => {
  if (!(await page.isVisible("#assist-input"))) await page.click("#assistbtn");
  await page.fill("#assist-input", request);
  await page.click("#assist-send");
  await page.waitForFunction(() => !document.querySelector("#assist").classList.contains("busy"), null, { timeout: 30000 });
  await settle(300);
  // The full text of the answer (behind the arrow), or the short line when the short line says it all.
  return page.evaluate(() => { const n = document.getElementById("assist-note"); return (n.querySelector(".assist-more") ?? n.querySelector(".assist-brief-text") ?? n).textContent; });
};
const brief = () => page.textContent("#assist-note .assist-brief-text");

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.built.size === 2 && window.mill.viewer.placed.size === 5, null, { timeout: 60000 });
await settle(400);

await step("the Claude button is shown in an assembly, and Claude gets a summary of the parts", async () => {
  assert.equal(await page.isVisible("#assistbtn"), true);
  await page.click("#assistbtn");
  assert.match(await page.getAttribute("#assist-input", "placeholder"), /hide all the hardware/);
  await answer({ note: "Hid the posts.", actions: [{ do: "hide", where: { name: "post" } }] });
  assert.equal(await ask("hide the posts"), "Hid the posts.");
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.hidden).map((i) => i.id)"), ["b", "c", "d"]);
  // The box shows a short line of what was done; the arrow opens what Claude said.
  assert.equal(await brief(), "3 parts hidden");
  assert.equal(await page.isVisible("#assist-note .assist-more"), false);
  await page.click("#assist-note .assist-arrow");
  assert.equal(await page.isVisible("#assist-note .assist-more"), true);
  const asked = await page.evaluate(() => window.__asked[0]);
  assert.match(asked.prompt, /Assembly "rig": 5 placed parts/);
  assert.match(asked.prompt, /- Stage: 3/);
  assert.match(asked.prompt, /Post \| 3 \| none \| machined \| - \| 6\.00 6\.00 20\.0/);
  assert.match(asked.prompt, /Request: hide the posts/);
  assert.match(asked.system, /"do":"only"/);
  // One undo step brings the posts back.
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.mill.asm.undo());
  await settle(300);
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
});

await step("a material for the parts picked by a rule, and the mass worked out by Mill", async () => {
  await page.click("#assistbtn");
  await answer({ note: "The plates are aluminum now.", actions: [{ do: "material", where: { name: "plate" }, material: "Aluminum 6061-T6" }, { do: "mass", where: { name: "plate" }, label: "The plates" }] });
  const note = await ask("make the plates 6061 aluminum and tell me their mass");
  assert.deepEqual(await st("a.asm.parts.map((p) => p.doc.material?.name ?? null)"), ["Aluminum 6061-T6", null]);
  // Two plates of 40 x 30 x 5 mm at 2.7 g/cm^3: 32.4 g.
  assert.match(note, /^The plates are aluminum now\. The plates: 32\.4 g\.$/);
  assert.equal(await brief(), "Material set; the plates: 32.4 g");
});

await step("counts by sub-assembly, and parts picked by a sub-assembly at any depth", async () => {
  await answer({ note: "", actions: [{ do: "count", where: { group: "stage" }, label: "In Stage" }, { do: "count", where: { group: "posts", name: "post" }, label: "Posts in Posts" }] });
  assert.equal(await ask("how many parts are in the stage"), "In Stage: 3 placed, 2 distinct. Posts in Posts: 2 placed, 1 distinct.");
});

await step("a selection becomes one set in the panel, for a material and a finish", async () => {
  await answer({ note: "Selected the posts of the stage.", actions: [{ do: "select", where: { group: "Posts" } }] });
  await ask("select the posts in the stage");
  assert.equal(await st("a.selectedGroup"), "@found");
  assert.deepEqual(await st("[...v.asmSelected].sort()"), ["b", "c"]);
  assert.equal(await page.textContent("#inspector h3"), "Parts Found");
  assert.match(await page.textContent('#inspector [data-key="found-why"]'), /select the posts in the stage/);
  assert.match(await page.textContent('#inspector [data-key="group-count"]'), /2 placed parts, 1 distinct/);
  await page.keyboard.press("Escape");
});

await step("only, show all, color and delete; an action Mill does not have is refused", async () => {
  await answer({ note: "", actions: [{ do: "only", where: { name: "plate" } }] });
  await ask("show only the plates");
  assert.deepEqual(await st("a.asm.instances.filter((i) => !i.hidden).map((i) => i.id)"), ["a", "e"]);
  await answer({ note: "", actions: [{ do: "showAll" }, { do: "color", where: { name: "Plate", minSize: 30 }, color: "#a63a24" }] });
  await ask("show everything and color the plates");
  assert.equal(await st("a.asm.instances.filter((i) => i.hidden).length"), 0);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.color === '#a63a24').map((i) => i.id)"), ["a", "e"]);
  await answer({ note: "", actions: [{ do: "delete", where: { name: "post", group: "posts" } }] });
  await ask("delete the posts of the stage");
  assert.deepEqual(await st("a.asm.instances.map((i) => i.id)"), ["a", "d", "e"]);
  await answer({ note: "", actions: [{ do: "explode" }] });
  assert.match(await ask("explode it"), /an action Mill does not have/);
  assert.deepEqual(await st("a.asm.instances.map((i) => i.id)"), ["a", "d", "e"]);
});

// The placements left: Plate:1 (a) at the origin, Post:3 (d) at x = 60, Plate:2 (e) at y = 60. A plate is 40 x 30 x 5 mm
// standing on z = 0 about its origin; a post is 6 x 6 x 20 mm.
const boxOf = (expr) => st(`(() => { const i = ${expr}; const b = a.placedBoxOf(i); return b && [...b.min, ...b.max].map((v) => +v.toFixed(6)); })()`);
const posOf = (name) => st(`a.asm.instances.find((i) => i.name === ${JSON.stringify(name)}).pos.map((v) => +v.toFixed(6))`);

await step("a shape and a screw are added, and the new block is placed on top of a plate by its box; one undo takes the answer back", async () => {
  await answer({ note: "Added a spacer on the plate and a screw.", actions: [
    { do: "add", shape: "block", sizes: { width: 10, depth: 10, height: 4 }, name: "Spacer" },
    { do: "place", where: { new: true }, against: { placement: "Plate:1" }, side: "top" },
    { do: "addHardware", kind: "shcs", size: "M3", length: 10 },
  ] });
  const before = await st("a.asm.instances.length");
  assert.equal(await ask("put a 10 mm spacer 4 mm thick on the first plate, and add an M3 x 10 screw"), "Added a spacer on the plate and a screw.");
  assert.match(await brief(), /^2 parts added; Spacer:\d+ moved$/);
  assert.deepEqual(await st("a.asm.parts.map((p) => p.name).slice(-2)"), ["Spacer", "Socket head cap screw ISO 4762 M3 x 10"]);
  assert.equal(await st("a.asm.instances.length"), before + 2);
  assert.deepEqual(await boxOf("a.asm.instances.find((i) => i.name.startsWith('Spacer'))"), [-5, -5, 5, 5, 5, 9], "on top of the plate, in the middle");
  // The summary sent with the request gives the boxes of the placements.
  const asked = await page.evaluate(() => window.__asked[0]);
  assert.match(asked.prompt, /Plate:1 \| Plate \| -20\.0 -15\.0 0\.00 to 20\.0 15\.0 5\.00/);
  assert.match(asked.prompt, /Selected: nothing\./);
  assert.match(asked.system, /"do":"place"/);
  await page.evaluate(() => window.mill.asm.undo()); await settle(500);
  assert.equal(await st("a.asm.instances.length"), before, "one undo step for the whole answer");
  assert.equal(await st("a.asm.parts.some((p) => p.name === 'Spacer')"), false);
});

await step("copies of the selected part in a row, and copies around the middle of a plate", async () => {
  await page.evaluate(() => window.mill.asm.select("d"));
  await answer({ note: "", actions: [{ do: "copy", where: { selected: true }, copies: 2, step: [0, 10, 0] }] });
  await ask("two more of this one, 10 mm apart along Y");
  const posts = () => st("a.asm.instances.filter((i) => i.part === 'pB').map((i) => i.pos.map((v) => +v.toFixed(6)))");
  assert.deepEqual(await posts(), [[60, 0, 0], [60, 10, 0], [60, 20, 0]]);
  await page.evaluate(() => window.mill.asm.undo()); await settle(300);
  await answer({ note: "", actions: [{ do: "circle", where: { placement: "Post:3" }, count: 4, axis: "z", around: { placement: "Plate:1" } }] });
  await ask("four of the post around the first plate");
  const got = (await posts()).map((p) => p.map((v) => Math.round(v)));
  assert.deepEqual(got, [[60, 0, 0], [0, 60, 0], [-60, 0, 0], [0, -60, 0]]);
  assert.deepEqual(await st("a.asm.instances.filter((i) => i.part === 'pB').map((i) => Math.round(i.quat[3] * 1000))"), [1000, 707, 0, -707], "each copy turned with the circle");
  await page.evaluate(() => window.mill.asm.undo()); await settle(300);
});

await step("move by a distance and to a point, turn, and align; a rule that picks nothing is reported", async () => {
  await answer({ note: "", actions: [{ do: "move", where: { placement: "Post:3" }, by: [0, 0, 10] }, { do: "move", where: { placement: "Plate:2" }, to: [0, 0, 50] }] });
  await ask("lift the post 10 mm and put the second plate 50 mm above the origin");
  assert.deepEqual(await posOf("Post:3"), [60, 0, 10]);
  assert.deepEqual(await boxOf("a.asm.instances.find((i) => i.name === 'Plate:2')"), [-20, -15, 47.5, 20, 15, 52.5], "the middle of the plate at the point");
  await answer({ note: "", actions: [{ do: "rotate", where: { placement: "Post:3" }, axis: "x", angle: 90 }] });
  await ask("lay the post down");
  // Turned about the middle of the post: 6 x 20 x 6 now, the middle where the middle was (60, 0, 20).
  assert.deepEqual(await boxOf("a.asm.instances.find((i) => i.name === 'Post:3')"), [57, -10, 17, 63, 10, 23]);
  await answer({ note: "", actions: [{ do: "align", where: { placement: "Post:3" }, with: { placement: "Plate:1" }, axis: "x", edge: "min" }] });
  await ask("line the post up with the left end of the plate");
  assert.equal((await boxOf("a.asm.instances.find((i) => i.name === 'Post:3')"))[0], -20);
  await answer({ note: "Moved.", actions: [{ do: "move", where: { name: "gearbox" }, by: [1, 0, 0] }] });
  assert.equal(await ask("move the gearbox"), "Moved. No part matched the move action.");
  assert.equal(await brief(), "Not done");
  await answer({ note: "", actions: [{ do: "move", where: {}, by: [1, 2] }] });
  assert.match(await ask("move everything"), /move action needs either by or to/);
});

await step("the box keeps the conversation: Claude sees the last 12 exchanges, the box shows them all, and Clear starts over", async () => {
  await answer({ note: "Counted.", actions: [{ do: "count", where: { name: "post" }, label: "Posts" }] });
  assert.equal(await ask("how many posts now"), "Counted. Posts: 1 placed, 1 distinct.");
  const prompt = await page.evaluate(() => window.__asked[0].prompt);
  assert.match(prompt, /^The conversation so far, oldest first \(the last 12 of 16\):\n/);
  assert.match(prompt, /User: lift the post 10 mm and put the second plate 50 mm above the origin\nYou answered: \{"note":"","actions":\[\{"do":"move","where":\{"placement":"Post:3"\},"by":\[0,0,10\]\}/);
  assert.match(prompt, /User: move the gearbox\nYou answered: .*\nMill reported: Moved\. No part matched the move action\./);
  assert.match(prompt, /User: move everything\nYou answered: .*\nMill could not use the answer: Claude's move action needs either by or to/);
  // The state of the assembly comes as file data, in tags that mark it as data.
  assert.match(prompt, /What follows is the state now\.\n\n<file-data>\nAssembly "rig"/);
  assert.ok(!prompt.includes("User: hide the posts"), "the first exchanges are past the last 12");
  // The box shows every exchange, the first one too, with the last request at the bottom.
  const you = await page.$$eval("#assist-past .assist-you", (els) => els.map((e) => e.textContent));
  assert.equal(you.length, 17);
  assert.equal(you[0], "hide the posts");
  assert.equal(you.at(-1), "how many posts now");
  // Clear: nothing shown, and the next request goes on its own.
  await page.click("#assist-clear");
  assert.equal(await page.$$eval("#assist-past > *", (els) => els.length), 0);
  assert.equal(await page.isVisible("#assist-clear"), false);
  await answer({ note: "", actions: [{ do: "count", where: { name: "plate" }, label: "Plates" }] });
  await ask("how many plates");
  assert.match(await page.evaluate(() => window.__asked[0].prompt), /^<file-data>\nAssembly "rig"/);
});

// Two drilled plates, one on the other, and a pin: Mill finds the holes and the pin from the built parts.
const drilled = (name, holes) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, ...holes.map(([x, y]) => ({ type: "circle", x, y, r: 1.7 }))] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
] });
const corners = [[-20, -10], [20, -10], [-20, 10], [20, 10]];
const stack = { format: "mill-assembly", version: 1, name: "stack", units: "mm",
  parts: [
    { id: "pBase", name: "Base", doc: drilled("Base", corners) },
    { id: "pLid", name: "Lid", doc: drilled("Lid", corners) },
    { id: "pPin", name: "Pin", doc: { format: "mill-part", version: 1, name: "Pin", units: "mm", features: [
      { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 1.5 }] },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" }] } },
  ],
  instances: [
    { id: "base", part: "pBase", name: "Base:1", pos: [0, 0, 0], quat: Q },
    { id: "lid", part: "pLid", name: "Lid:1", pos: [0.25, -0.1, 5], quat: Q },
    { id: "pin", part: "pPin", name: "Pin:1", pos: [-20, -10, -2], quat: Q },
  ] };

await step("Mill tells which holes line up between two parts, by how much the others are off, and the move that lines them up", async () => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "stack.millasm", text, path: null }), JSON.stringify(stack));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "stack" && window.mill.asm.built.size === 3, null, { timeout: 60000 });
  await settle(400);
  const undo = await st("a.undoStack.length");
  await answer({ note: "Checking the holes.", actions: [{ do: "holes", where: { placement: "Lid:1" }, with: { placement: "Base:1" } }] });
  const note = await ask("do the holes of the lid line up with the base?");
  assert.equal(note, "Checking the holes. Holes of Lid:1 with Base:1: 0 of 4 line up within 0.010 mm. 4 are off. 4 holes of Lid:1 are each 0.269 mm off the holes of Base:1; moving Lid:1 by [-0.25, 0.1, 0] would line up all 4.");
  assert.equal(await brief(), "Holes checked: 0 of 4 line up");
  assert.equal(await st("a.undoStack.length"), undo, "a check changes nothing");
  assert.match(await page.evaluate(() => window.__asked[0].system), /"do":"holes"/);
  // The pin against every other part: the pin is in line with a hole.
  await answer({ note: "", actions: [{ do: "holes", where: { name: "pin" }, label: "The pin" }] });
  assert.match(await ask("is the pin in a hole?"), /^The pin: 1 of 1 line up within 0\.010 mm \(1 pin Ø3\.00 with hole Ø3\.40\)\.$/);
  // The move Mill gave lines the lid up.
  await answer({ note: "", actions: [{ do: "move", where: { placement: "Lid:1" }, by: [-0.25, 0.1, 0] }, { do: "holes", where: { placement: "Lid:1" }, with: { placement: "Base:1" }, label: "After" }] });
  assert.match(await ask("line the lid up"), /^After: 4 of 4 line up within 0\.010 mm \(4 hole Ø3\.40 with hole Ø3\.40\)\.$/);
  // A rule that picks nothing, and a tolerance that is not a length.
  await answer({ note: "", actions: [{ do: "holes", where: { name: "gearbox" } }] });
  assert.equal(await ask("check the gearbox holes"), "No part matched the holes action.");
  await answer({ note: "", actions: [{ do: "holes", where: {}, tolerance: -1 }] });
  assert.match(await ask("check everything"), /holes action needs a tolerance in millimeters/);
});

await step("in the browser, a STEP file on disk is not added, and the box says so", async () => {
  const n = await st("a.asm.instances.length");
  await answer({ note: "Added the bracket.", actions: [{ do: "addFile", path: "/tmp/bracket.step" }] });
  const text = await ask("add the bracket from the web");
  assert.match(text, /works in the desktop app/);
  assert.equal(await brief(), "Not done");
  assert.equal(await st("a.asm.instances.length"), n);
});

// ---------- changing parts ----------

const plateFeatures = (t, extra = []) => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 30 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: t, op: "add" }, ...extra];
const postFeatures = (len) => [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 6, h: 6 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: len, op: "add" }];
const TURN = [0, 0, Math.SQRT1_2, Math.SQRT1_2]; // a quarter turn about z
const shop = { format: "mill-assembly", version: 1, name: "shop", units: "mm",
  parts: [{ id: "pA", name: "Plate", doc: block("Plate", 40, 30, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
  instances: [
    { id: "a", part: "pA", name: "Plate:1", pos: [0, 0, 0], quat: Q, fixed: true },
    { id: "e", part: "pA", name: "Plate:2", pos: [0, 60, 0], quat: TURN },
    { id: "b", part: "pB", name: "Post:1", pos: [10, 0, 5], quat: Q },
    { id: "c", part: "pB", name: "Post:2", pos: [-10, 0, 5], quat: Q },
  ] };
// Set answers in turn, one for each request to Claude (the last again when they run out).
const answers = (list) => page.evaluate((texts) => { window.__asked = []; let k = 0; window.mill.assist.setAsk(async (system, prompt) => { window.__asked.push({ system, prompt }); await new Promise((r) => setTimeout(r, 100)); return texts[Math.min(k++, texts.length - 1)]; }); }, list.map((o) => JSON.stringify(o)));
const height = (partId) => st(`(() => { const b = a.built.get(${JSON.stringify(partId)})?.result.bbox; return b ? +(b.max[2] - b.min[2]).toFixed(3) : null; })()`);

await step("Claude is given the feature list of each part, with where each placement puts the part", async () => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "shop.millasm", text, path: null }), JSON.stringify(shop));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.name === "shop" && window.mill.asm.built.size === 2, null, { timeout: 60000 });
  await settle(400);
  await answer({ note: "Two parts.", actions: [] });
  await ask("what are the parts?");
  const { system, prompt } = await page.evaluate(() => window.__asked[0]);
  assert.match(system, /"do":"changePart"/);
  assert.match(system, /pushpull: /, "the feature reference of the part window");
  assert.doesNotMatch(system, /opens the part with Edit Part/);
  assert.match(prompt, /Feature lists of the parts/);
  assert.match(prompt, /Part "Plate" \(made; box in its own frame, mm: -20\.0 -15\.0 0\.00 to 20\.0 15\.0 5\.00\)/);
  assert.match(prompt, /Plate:1: origin at 0\.00 0\.00 0\.00, not turned/);
  assert.match(prompt, /Plate:2: origin at 0\.00 60\.0 0\.00, turned: part \+x along assembly \+y, part \+y along -x, part \+z along \+z/);
  assert.match(prompt, /"type":"extrude","name":"e","sketch":"s","distance":5/);
});

await step("Claude changes a part: every placement shows the change, with a material set in the same answer, as one undo step", async () => {
  const undo = await st("a.undoStack.length");
  await answer({ note: "Made the plate 8 mm thick, in aluminum.", actions: [{ do: "material", where: { name: "plate" }, material: "Aluminum 6061-T6" }, { do: "changePart", part: "Plate", features: plateFeatures(8) }] });
  await ask("make the plate 8 mm thick aluminum");
  assert.match(await brief(), /Plate changed/);
  assert.equal(await page.textContent("#assist-note .assist-done"), "Done");
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.features[1].distance"), 8);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.material?.name"), "Aluminum 6061-T6");
  assert.equal(await height("pA"), 8);
  assert.equal(await st("a.undoStack.length"), undo + 1);
  await page.evaluate(() => window.mill.asm.undo());
  await settle(400);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.features[1].distance"), 5);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.material"), undefined);
  assert.equal(await height("pA"), 5);
});

await step("one placement changes alone, with a part of its own", async () => {
  await answer({ note: "Made Post:2 30 mm long.", actions: [{ do: "changePart", part: "Post", placement: "Post:2", features: postFeatures(30) }] });
  await ask("make the second post 30 mm long");
  assert.equal(await brief(), "Post (2) changed");
  const parts = await st("a.asm.parts.map((p) => p.name)");
  assert.deepEqual(parts, ["Plate", "Post", "Post (2)"]);
  assert.equal(await st("a.asm.instances.find((i) => i.id === 'c').name"), "Post (2):1");
  assert.equal(await st("a.asm.instances.find((i) => i.id === 'b').part"), "pB");
  assert.equal(await height("pB"), 20);
  assert.equal(await height(await st("a.asm.instances.find((i) => i.id === 'c').part")), 30);
  await page.evaluate(() => window.mill.asm.undo());
  await settle(400);
  assert.deepEqual(await st("a.asm.parts.map((p) => p.name)"), ["Plate", "Post"]);
  assert.equal(await st("a.asm.instances.find((i) => i.id === 'c').name"), "Post:2");
});

await step("a changed part that does not build goes back to Claude with the problem, and the corrected answer is applied", async () => {
  await answers([
    { note: "Rounded the plate.", actions: [{ do: "changePart", part: "Plate", features: plateFeatures(5, [{ id: "f", type: "fillet", name: "Fillet 1", radius: 40, edges: "all" }]) }] },
    { note: "Rounded the corners of the plate.", actions: [{ do: "changePart", part: "Plate", features: plateFeatures(5, [{ id: "f", type: "fillet", name: "Fillet 1", radius: 3, edges: [{ parallel: "z" }] }]) }] },
  ]);
  await ask("round the corners of the plate");
  assert.equal(await page.evaluate(() => window.__asked.length), 2);
  assert.match(await page.evaluate(() => window.__asked[1].prompt), /That answer does not work: changePart of Plate: feature "f"/);
  assert.equal(await brief(), "Plate changed");
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.features[2].radius"), 3);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.features[2].edges.length"), 4, "the selector became four stored edges");
  await page.evaluate(() => window.mill.asm.undo());
  await settle(400);
  // A part the summary did not give: three tries, then nothing done.
  await answer({ note: "", actions: [{ do: "changePart", part: "Gear", features: [] }] });
  assert.match(await ask("make the gear larger"), /no part named "Gear"/);
  assert.equal(await page.evaluate(() => window.__asked.length), 3);
  assert.equal(await brief(), "Not done");
  assert.equal(await page.locator("#assist-note .assist-done").count(), 0);
});

await step("a part the user changed while Claude worked is left as the user made it", async () => {
  const text = JSON.stringify({ note: "", actions: [{ do: "changePart", part: "Plate", features: plateFeatures(9) }] });
  await page.evaluate((text) => { window.__asked = []; window.mill.assist.setAsk(async (system, prompt) => { window.__asked.push({ system, prompt }); const p = window.mill.asm.asm.parts.find((q) => q.id === "pA"); p.doc = { ...p.doc, material: { name: "Brass", density: 8.5 } }; return text; }); }, text);
  assert.match(await ask("make the plate 9 mm thick"), /Plate changed while Claude was working/);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.features[1].distance"), 5);
  assert.equal(await st("a.asm.parts.find((p) => p.id === 'pA').doc.material.name"), "Brass");
});

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
