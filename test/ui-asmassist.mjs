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
  return page.textContent("#assist-note");
};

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

console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
