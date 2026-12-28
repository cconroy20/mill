// The Claude box in the app, with canned answers in place of Claude: open the box, send a request, see the part,
// undo, and see a failure reported without a change to the part; the size of the box, and its edges dragged.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, desktop, makeStep, st, makeWaitBuild, boot, finish } from "./ui.mjs";

const step = makeStep("assist-");
const waitBuild = makeWaitBuild(700);
// The short line of the answer that makes the cube: the features added, and the name Claude gave the part.
const BRIEF_CUBE = "Sketch 1, Extrude 1 and Chamfer 1 added; renamed Cube";
const cube = [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 50.8, h: 50.8 }] },
  { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 50.8, op: "add" },
];
const answer = (o) => "```json\n" + JSON.stringify(o) + "\n```";
const setAnswers = (list) => page.evaluate((list) => { window.__asked = []; let k = 0; window.mill.assist.setAsk(async (sys, prompt) => { window.__asked.push(prompt); await new Promise((r) => setTimeout(r, 150)); return list[Math.min(k++, list.length - 1)]; }); }, list);
const send = async (text) => { await page.locator("#assist-input").fill(text); await page.keyboard.press("Enter"); await page.waitForFunction(() => !document.querySelector("#assist").classList.contains("busy"), null, { timeout: 30000 }); await waitBuild(); };

await boot();
await settle(500);

await step("in the browser the box says where Claude is available", async () => {
  await page.click("#assistbtn"); await settle(150);
  assert.ok(await page.locator("#assist").isVisible());
  // The desktop app says that requests use the Claude Code sign-in; the box of the test has its own answers set below.
  assert.match(await page.textContent("#assist-note"), desktop ? /Claude Code sign-in/ : /desktop app/);
  await page.keyboard.press("Escape"); await settle(100);
  assert.ok(!(await page.locator("#assist").isVisible()));
});

await step("a request makes the part in one undo step", async () => {
  await setAnswers([answer({ note: "Made a 50.8 mm cube with 3 mm chamfers on all 12 edges.", name: "Cube", features: [...cube, { id: "c1", name: "Chamfer 1", type: "chamfer", distance: 3, edges: "all" }] })]);
  await page.click("#assistbtn"); await settle(150);
  await send("start with a 2 inch cube with chamfered edges");
  assert.equal(await st("s.doc.features.length"), 3);
  assert.equal(await st("s.result.faces.length"), 26);
  assert.deepEqual(await st("s.result.errors"), {});
  assert.match(await page.textContent("#assist-note .assist-more"), /50\.8 mm cube/);
  // The short line says what changed in the part; the arrow opens what Claude said.
  assert.equal(await page.textContent("#assist-note .assist-brief-text"), BRIEF_CUBE);
  assert.equal(await page.textContent("#assist-note .assist-done"), "Done", "the end of the work is plain to see");
  assert.equal(await page.inputValue("#assist-input"), "");
  assert.equal(await page.locator("#tree .row").count(), 2, "the profile is listed inside the extrude");
  assert.match(await page.evaluate(() => window.__asked[0]), /The part is empty\.[\s\S]*Request: start with a 2 inch cube/);
  await shot("assist-1-cube");
  await page.evaluate(() => window.mill.actions.undo()); await waitBuild();
  assert.equal(await st("s.doc.features.length"), 0);
  await page.evaluate(() => window.mill.actions.redo()); await waitBuild();
  assert.equal(await st("s.doc.features.length"), 3);
});

await step("a follow-up request sees the part and edits the part", async () => {
  const given = JSON.parse(await page.evaluate(() => JSON.stringify(window.mill.state.doc.features)));
  const next = [given[0], given[1], { ...given[2], distance: 5, edges: given[2].edges.map((_, k) => ({ keep: `c1:${k}` })) }];
  await setAnswers([answer({ note: "The chamfers are now 5 mm.", features: next })]);
  await send("make the chamfers 5 mm");
  assert.equal(await st("s.doc.features[2].distance"), 5);
  assert.equal(await st("s.doc.features[2].edges.length"), 12);
  assert.match(await page.evaluate(() => window.__asked[0]), /"keep":"c1:0"/);
  // The conversation goes with the request: the first request and the answer, then the part as it is now.
  assert.match(await page.evaluate(() => window.__asked[0]), /^The conversation so far, oldest first:\nUser: start with a 2 inch cube with chamfered edges\nYou answered: Made a 50\.8 mm cube with 3 mm chamfers on all 12 edges\.\n\nThe user may have changed or undone things since\. What follows is the state now\.\n\nThe part now:/);
  // The box shows the first exchange above the input, then the last request, with the answer as the note.
  assert.deepEqual(await page.$$eval("#assist-past .assist-you, #assist-past .assist-brief-text", (els) => els.map((e) => e.textContent)), ["start with a 2 inch cube with chamfered edges", BRIEF_CUBE, "make the chamfers 5 mm"]);
  assert.equal(await page.textContent("#assist-past .assist-more"), "Made a 50.8 mm cube with 3 mm chamfers on all 12 edges.");
  assert.equal(await page.textContent("#assist-note .assist-brief-text"), "Chamfer 1 changed");
  assert.equal(await page.textContent("#assist-note .assist-more"), "The chamfers are now 5 mm.");
});

await step("an answer that does not build is reported and the part stays as before", async () => {
  await setAnswers([answer({ note: "x", features: [...cube, { id: "f9", name: "Fillet 9", type: "fillet", radius: 40, edges: "all" }] })]);
  const before = await st("JSON.stringify(s.doc.features)");
  await send("round every edge by 40 mm");
  assert.equal(await st("JSON.stringify(s.doc.features)"), before);
  assert.match(await page.textContent("#assist-note .assist-more"), /could not make a part that builds/);
  assert.equal(await page.textContent("#assist-note .assist-brief-text"), "Not done");
  assert.equal(await page.evaluate(() => window.__asked.length), 3);
  assert.equal(await st("s.result.faces.length"), 26, "the real part is built again");
  assert.equal(await page.inputValue("#assist-input"), "round every edge by 40 mm");
  assert.equal(await page.locator("#assist-note .assist-done").count(), 0, "a request not done does not say Done");
  await shot("assist-2-failed");
});

await step("the box is at most a third of the view; its edges drag it taller or narrower, and a double click restores it", async () => {
  const rect = () => page.evaluate(() => { const r = document.getElementById("assist").getBoundingClientRect(); const v = document.getElementById("viewport").getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, height: r.height, width: r.width, view: v.height }; });
  // A long conversation: the box stops at a third of the view, the conversation scrolls, and the input stays in view.
  await page.evaluate(() => document.getElementById("assist-past").append(Object.assign(document.createElement("div"), { id: "tall", style: "height: 2000px" })));
  const r0 = await rect();
  assert.ok(r0.height <= r0.view / 3 + 1, `height ${r0.height} of ${r0.view}`);
  assert.ok(await page.evaluate(() => { const t = document.getElementById("assist-talk"); return t.scrollHeight > t.clientHeight; }), "the conversation scrolls");
  assert.ok(await page.locator("#assist-input").isVisible());
  // The top edge, dragged up 150 px: the box is 150 px taller, its bottom where it was.
  await page.mouse.move(r0.left + r0.width / 2, r0.top);
  await page.mouse.down();
  await page.mouse.move(r0.left + r0.width / 2, r0.top - 75);
  await page.mouse.move(r0.left + r0.width / 2, r0.top - 150);
  await page.mouse.up();
  const r1 = await rect();
  assert.ok(Math.abs(r1.height - (r0.height + 150)) <= 1, `height ${r1.height}`);
  assert.ok(Math.abs(r1.bottom - r0.bottom) <= 1);
  // The left edge, dragged right 200 px: the box is 200 px narrower, its right edge where it was.
  await page.mouse.move(r1.left, r1.top + r1.height / 2);
  await page.mouse.down();
  await page.mouse.move(r1.left + 200, r1.top + r1.height / 2);
  await page.mouse.up();
  const r2 = await rect();
  assert.ok(Math.abs(r2.width - (r1.width - 200)) <= 1, `width ${r2.width}`);
  assert.ok(Math.abs(r2.right - r1.right) <= 1);
  assert.deepEqual(JSON.parse(await page.evaluate(() => localStorage.getItem("mill-assist-size"))), { height: Math.round(r1.height), width: Math.round(r2.width) });
  await shot("assist-3-sized");
  // A double click on the top edge goes back to the size the box starts at.
  await page.mouse.dblclick(r2.left + r2.width / 2, r2.top);
  const r3 = await rect();
  assert.ok(Math.abs(r3.height - r0.height) <= 1 && Math.abs(r3.width - r0.width) <= 1, `back to ${r3.width} x ${r3.height}`);
  assert.equal(await page.evaluate(() => localStorage.getItem("mill-assist-size")), null);
  await page.evaluate(() => document.getElementById("tall").remove());
});

await finish();
