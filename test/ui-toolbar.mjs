// The top bar at every window width: the three groups stay inside the window and clear of each other, and the tool labels show as far as the bar has room for them, those of the tools used least going first.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-toolbar-${name.replace(/\W+/g, "_")}`); }
};
const probe = () => page.evaluate(() => {
  const bar = document.getElementById("topbar");
  const [b] = [...bar.children].map((p) => p.getBoundingClientRect());
  const tools = [...document.querySelectorAll("#tools .tb, #history .tb")].map((t) => t.getBoundingClientRect());
  const spans = [...document.querySelectorAll("#tools .tb span")];
  const shown = spans.filter((s) => getComputedStyle(s).display !== "none").map((s) => s.textContent);
  return { right: b.right, left: b.left, pills: bar.children.length, inside: tools.every((t) => t.left >= b.left - 0.5 && t.right <= b.right + 0.5), labels: shown.length === spans.length, shown };
});
const sweep = async (widths) => {
  const seen = [];
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 880 }); await settle(200);
    // On a busy machine the fit can land a moment after the resize: give the bar up to two seconds, then judge.
    // The bar starts right of the left panel, so its own scroll width fits at once: wait on the right end of the tools.
    await page.waitForFunction((w) => document.getElementById("topbar").children[0].getBoundingClientRect().right <= w + 0.5, w, { timeout: 2000 }).catch(() => {});
    const p = await probe();
    assert.ok(p.right <= w + 0.5 && p.left >= 0, `at ${w} px the bar ends at ${p.right}`);
    // The file group stands in the row of tabs: the top bar holds the tools alone.
    assert.equal(p.pills, 1);
    assert.ok(p.inside, `at ${w} px a tool sits outside the tool group`);
    seen.push(p);
  }
  return seen;
};
const WIDTHS = [1000, 1100, 1300, 1440, 1512, 1600, 1700, 1800, 1900, 2000, 2200, 2560];

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await settle(1500);

await step("part tools: inside the window at every width, with all the labels on a wide window and those of the main tools on a middling one", async () => {
  const seen = await sweep(WIDTHS);
  assert.equal(seen[seen.length - 1].labels, true);
  // With the name moved to the left panel and a closer setting, all the labels show from a window of approximately 1700 px.
  const first = WIDTHS[seen.findIndex((p) => p.labels)];
  assert.ok(first <= 1700, `all the labels first show at ${first} px`);
  // A narrower window loses labels and never gains them back.
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].shown.length >= seen[i - 1].shown.length, `${WIDTHS[i]} px shows fewer labels than ${WIDTHS[i - 1]} px`);
  // The labels of the main tools stay down to a window of 1100 px; the tools used least lose theirs first.
  for (const [w, p] of WIDTHS.map((w, i) => [w, seen[i]])) {
    if (w >= 1100) for (const name of ["Profile", "Extrude", "Fillet", "Hole"]) assert.ok(p.shown.includes(name), `${name} has no label at ${w} px`);
    if (p.shown.includes("Orient")) assert.ok(p.shown.includes("Revolve"), `at ${w} px Orient keeps its label and Revolve loses its own`);
  }
  // Undo and redo head the tool group; the name heads the left panel.
  assert.ok(await page.evaluate(() => document.getElementById("history").parentElement === document.getElementById("tools").parentElement && document.getElementById("docname").parentElement.id === "left"));
  await page.setViewportSize({ width: 2000, height: 880 }); await settle(200);
  await shot("toolbar-1-part-wide");
});

await step("a new fillet with no edges is not kept, and the message stands clear of the view buttons", async () => {
  await page.setViewportSize({ width: 1440, height: 860 }); await settle(300);
  const before = await page.evaluate(() => window.mill.state.doc.features.length);
  await page.click('#tools [data-tool="Fillet"]'); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "pickRefs");
  await page.keyboard.press("Escape"); await settle(500);
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.length), before);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
  assert.match(await page.textContent("#toast"), /was not kept: no edges were chosen/);
  const clear = await page.evaluate(() => { const t = document.getElementById("toast").getBoundingClientRect(); const v = document.getElementById("viewbtns").getBoundingClientRect(); return t.bottom <= v.top; });
  assert.ok(clear, "the message covers the view buttons");
  // Extrude with no profile says why a plane is asked for.
  await page.click('#tools [data-tool="Extrude"]'); await settle(300);
  assert.match(await page.textContent("#banner"), /Extrude starts with a profile/);
  await page.keyboard.press("Escape"); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
});

await step("a slider under a number gives a live preview and one undo step; a number set by a parameter is locked", async () => {
  await page.setViewportSize({ width: 1512, height: 860 }); await settle(300);
  await page.click('#tree .row:has-text("Fillet 1")'); await settle(400);
  const sl = page.locator('#inspector input[data-key="radius-slider"]');
  assert.equal(await sl.count(), 1);
  assert.equal(await sl.isDisabled(), false);
  const before = await page.evaluate(() => ({ v: window.mill.state.result.volume, u: window.mill.state.undo.length }));
  const bb = await sl.boundingBox();
  await page.mouse.move(bb.x + bb.width * 0.4, bb.y + bb.height / 2); await page.mouse.down();
  for (const f of [0.5, 0.6, 0.7]) { await page.mouse.move(bb.x + bb.width * f, bb.y + bb.height / 2); await settle(150); }
  await page.mouse.up();
  await page.waitForFunction((v) => Math.abs(window.mill.state.result.volume - v) > 1, before.v, { timeout: 20000 });
  const after = await page.evaluate(() => ({ r: window.mill.state.doc.features.find((f) => f.id === "fl1").radius, u: window.mill.state.undo.length, field: document.querySelector('#inspector input[data-key="radius"]').value }));
  assert.ok(after.r > 5.5, `the radius grew: ${after.r}`);
  assert.equal(after.u, before.u + 1); // one drag, one undo step
  assert.equal(Number(after.field), after.r);
  await page.keyboard.press("Escape"); await page.keyboard.press("Meta+z"); await settle(600);
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.find((f) => f.id === "fl1").radius), 5);
  // The distance of Extrude 1 is the parameter "thick": the slider is there, and locked, with the reason in its tip.
  await page.click('#tree .row:has-text("Extrude 1")'); await settle(400);
  const locked = page.locator('#inspector input[data-key="distance-slider"]');
  assert.equal(await locked.isDisabled(), true);
  assert.match(await locked.getAttribute("title"), /comes from the expression "thick"/);
  await page.keyboard.press("Escape"); await settle(200);
});

await step("Push/Pull with no face asks for one; Loft clicked too early explains what is missing; a blocked tool says why", async () => {
  await page.click('#tools [data-tool="Push/Pull"]'); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "holePick");
  assert.match(await page.textContent("#banner"), /Push\/Pull: click the flat face to move/);
  assert.ok(await page.evaluate(() => document.querySelector('#tools [data-tool="Push/Pull"]').classList.contains("active")));
  assert.match(await page.getAttribute('#tools [data-tool="Fillet"]', "title"), /Not available now: finish or cancel the current step first/);
  const pt = await page.evaluate(() => { const r = window.mill.viewer.dom.getBoundingClientRect(); const [x, y] = window.mill.viewer.project([20, 10, 8]); return { x: r.left + x, y: r.top + y }; });
  await page.mouse.click(pt.x, pt.y); await settle(600);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.at(-1).type), "pushpull");
  assert.equal(await page.locator('#inspector input[data-key="distance-slider"]').count(), 1);
  await page.keyboard.press("Meta+z"); await settle(500);
  // Esc leaves the face prompt with nothing added.
  await page.click('#tools [data-tool="Push/Pull"]'); await settle(200);
  await page.keyboard.press("Escape"); await settle(200);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "idle");
  const n = await page.evaluate(() => window.mill.state.doc.features.length);
  await page.click('#tools [data-tool="Loft"]'); await settle(300);
  assert.match(await page.textContent("#inspector"), /A loft is one solid through two or more profiles/);
  assert.match(await page.textContent('#inspector [data-key="guide-now"]'), /no profile a loft can use yet/);
  assert.equal(await page.evaluate(() => window.mill.state.doc.features.length), n);
  // The button of the panel starts a profile for the loft. Loft stays lit, and the prompt names the loft.
  await page.click('#inspector [data-key="guide-profile"]'); await settle(300);
  assert.equal(await page.evaluate(() => window.mill.state.mode.kind), "pickPlane");
  assert.equal(await page.evaluate(() => window.mill.state.mode.then), "loft");
  assert.ok(await page.evaluate(() => document.querySelector('#tools [data-tool="Loft"]').classList.contains("active") && !document.querySelector('#tools [data-tool="Profile"]').classList.contains("active")));
  assert.match(await page.textContent("#banner"), /A profile for the loft/);
  await page.keyboard.press("Escape"); await settle(200);
  // Extrude asking for a plane lights Extrude, not Profile.
  await page.click('#tools [data-tool="Extrude"]'); await settle(300);
  assert.ok(await page.evaluate(() => document.querySelector('#tools [data-tool="Extrude"]').classList.contains("active") && !document.querySelector('#tools [data-tool="Profile"]').classList.contains("active")));
  await page.keyboard.press("Escape"); await settle(200);
});

await step("while a profile is drawn the drawing tools stand in the top bar, and go back when the profile is left", async () => {
  await page.dblclick('#tree .row:has-text("Extrude 2")'); await settle(900); // edits Profile 2, listed inside Extrude 2
  assert.ok(await page.evaluate(() => document.getElementById("banner").parentElement === document.getElementById("tools").parentElement));
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("tools")).display), "none");
  assert.ok(await page.locator('#banner [data-tool="Circle"]').isVisible());
  for (const w of [1000, 1300, 1512, 2000, 2560]) {
    await page.setViewportSize({ width: w, height: 860 }); await settle(500);
    const ok = await page.evaluate(() => { const bar = document.getElementById("topbar"); const kids = [...bar.children].filter((c) => !c.hidden).map((c) => c.getBoundingClientRect()); return kids.every((r) => r.left >= 0 && r.right <= innerWidth + 0.5) && (kids.length < 2 || kids[1].left - kids[0].right >= 9.5); });
    assert.ok(ok, `at ${w} px the drawing tools run out of the bar`);
  }
  assert.ok(await page.locator('#banner [data-tool="Circle"] span').isVisible(), "labels on a wide window");
  await page.setViewportSize({ width: 1512, height: 860 }); await settle(250);
  await page.click("#sketch-cancel"); await settle(700);
  assert.equal(await page.evaluate(() => document.getElementById("banner").parentElement.id), "viewport");
  assert.notEqual(await page.evaluate(() => getComputedStyle(document.getElementById("tools")).display), "none");
});

await step("assembly tools: the same", async () => {
  await page.setViewportSize({ width: 1400, height: 880 });
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 }); await settle(500);
  const seen = await sweep(WIDTHS);
  assert.equal(seen[0].labels, false);
  assert.equal(seen[seen.length - 1].labels, true);
  await shot("toolbar-2-assembly-wide");
});

await step("a profile being drawn: the bar still fits", async () => {
  await page.setViewportSize({ width: 1400, height: 880 });
  await page.evaluate(() => window.mill.asm.editPart(window.mill.asm.asm.instances[0].id)); await settle(800);
  await sweep([1100, 1500, 1900, 2560]);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
