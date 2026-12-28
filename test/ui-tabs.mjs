// Tabs: several parts and assemblies open at once, each with its own undo history, file and view.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, url, makeStep, makeSt, nearRel, boot, finish } from "./ui.mjs";

const step = makeStep("tabs-");
const st = makeSt("s", "a");
const quiet = async () => { await page.evaluate(() => window.mill.tabs.settled()); await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const tabsNow = () => st("m.tabs.list().map((t) => (t.active ? '*' : '') + t.kind + ':' + t.name)");
const near = nearRel(2e-3);
let asked = 0;
page.on("dialog", (d) => { asked++; void d.accept(); });
// The question asked before unsaved changes are lost, in a box over the window: the text, and the buttons from left to right.
const question = async () => {
  await page.waitForSelector("#askdlg", { timeout: 10000 });
  return page.evaluate(() => [...document.querySelectorAll("#askdlg p, #askdlg button")].map((e) => e.textContent).join(" | "));
};
const answer = async (label) => { await question(); asked++; await page.click(`#askdlg button:text-is("${label}")`); };

await boot();
const plate = fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8");

await step("one tab at the start; a file opens into the empty tab, a second part opens beside", async () => {
  assert.deepEqual(await tabsNow(), ["*part:Untitled"]);
  assert.equal(await page.locator("#tabs .tab").count(), 1);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate); await quiet();
  assert.deepEqual(await tabsNow(), ["*part:Sample Plate"]); // the empty tab was used
  await page.click("#tabs .tabadd"); await quiet();
  assert.deepEqual(await tabsNow(), ["part:Sample Plate", "*part:Untitled"]);
  assert.equal(await st("s.doc.features.length"), 0);
  assert.equal(asked, 0); // no question: nothing is replaced
});

await step("a shape goes into the empty tab; each tab keeps its part, its undo steps and its view", async () => {
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.selectOption('#inspector select[data-key="shape-kind"]', "cylinder"); await settle(150);
  await page.click('#inspector [data-key="shape-make"]'); await quiet();
  assert.deepEqual(await tabsNow(), ["part:Sample Plate", "*part:Cylinder"]);
  // Change the cylinder (one undo step), and look at the part from the front.
  await page.evaluate(() => window.mill.params.toggle(true)); await settle(150); // the Parameters panel (View > Parameters)
  const f = page.locator("#params input").nth(1);
  await f.fill("40"); await f.press("Enter");
  await page.waitForFunction(() => Math.abs(window.mill.state.result.volume - Math.PI * 400 * 30) < 1, null, { timeout: 30000 });
  await page.click("#viewbtns >> text=Front"); await quiet();
  assert.equal(await st("s.undo.length"), 1);
  // Over to the plate: the plate is whole, with no undo steps, in its own view.
  await page.click("#tabs .tab >> nth=0"); await quiet();
  assert.deepEqual(await tabsNow(), ["*part:Sample Plate", "part:Cylinder"]);
  assert.equal(await page.inputValue("#docname"), "Sample Plate");
  assert.equal(await st("s.doc.features.length"), 13);
  assert.equal(await st("s.undo.length"), 0);
  near(await st("s.result.volume"), 18713.5, 1e-3);
  const plateView = await st("m.viewer.getView().dir");
  // Back to the cylinder: the change, the undo step and the front view are all there.
  await page.click("#tabs .tab >> nth=1"); await quiet();
  near(await st("s.result.volume"), Math.PI * 400 * 30);
  assert.equal(await st("s.undo.length"), 1);
  const cylView = await st("m.viewer.getView().dir");
  assert.ok(Math.abs(cylView[0] - plateView[0]) + Math.abs(cylView[1] - plateView[1]) > 0.2, "each tab keeps its own view");
  await page.keyboard.press("Meta+z");
  await page.waitForFunction(() => Math.abs(window.mill.state.result.volume - Math.PI * 100 * 30) < 1, null, { timeout: 30000 });
  await page.keyboard.press("Meta+Shift+z");
  await page.waitForFunction(() => Math.abs(window.mill.state.result.volume - Math.PI * 400 * 30) < 1, null, { timeout: 30000 });
  await shot("tabs-1-two-parts");
});

await step("a new assembly opens in a third tab with a copy of the part; Add Part offers the parts in the other tabs", async () => {
  await page.click("#tabs .tab >> nth=0"); await quiet();
  await page.evaluate(() => window.mill.runCommand("new-assembly"));
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 }); await quiet();
  assert.deepEqual(await tabsNow(), ["part:Sample Plate", "*assembly:Assembly", "part:Cylinder"]);
  assert.equal(await page.locator("#tabs .tab.active .tabdot").count(), 0, "a new assembly has no changes to save");
  await page.click('#tools [data-tool="Add Part"]'); await settle(200);
  const items = await page.$$eval("#menu button span", (b) => b.map((x) => x.textContent));
  assert.deepEqual(items, ["From a file…", "By part number…", "Sample Plate", "Cylinder"]);
  await page.click('#menu button:has-text("Cylinder")');
  await page.waitForFunction(() => window.mill.asm.asm?.instances.length === 2, null, { timeout: 30000 }); await quiet();
  assert.equal(await st("a.asm.parts[1].name"), "Cylinder");
  assert.equal(await page.locator("#tabs .tab.active .tabdot").count(), 1, "a part added is a change");
  // The copy in the assembly has the changed diameter of the tab.
  near(await st("a.built.get(a.asm.instances[1].part).result.volume"), Math.PI * 400 * 30);
  await shot("tabs-2-assembly");
});

await step("an assembly keeps its parts, mates of undo and view across a switch; the part tab is untouched by the assembly", async () => {
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 1);
  await page.click("#tabs .tab >> nth=2"); await quiet();
  assert.equal(await st("a.active"), false);
  assert.equal(await page.textContent("#left .panel-title"), "Features");
  near(await st("s.result.volume"), Math.PI * 400 * 30);
  await page.click("#tabs .tab >> nth=1"); await quiet();
  await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
  assert.equal(await st("a.asm.instances.length"), 1);
  await page.keyboard.press("Meta+Shift+z"); await quiet();
  assert.equal(await st("a.asm.instances.length"), 2); // the undo history came back with the tab
  // A part edited inside the assembly is settled before the tab is left.
  await st("a.editPart(a.asm.instances[1].id)"); await quiet();
  await page.click("#tabs .tab >> nth=0"); await quiet();
  assert.equal(await page.inputValue("#docname"), "Sample Plate");
  assert.equal(await st("a.active"), false);
});

await step("coming back to an assembly builds no part again; a part changed meanwhile is the only one built", async () => {
  // Count the parts handed to the kernel from here on.
  await page.evaluate(() => { const k = window.mill.kernel; window.builds = []; const real = k.buildPart.bind(k); k.buildPart = (key, features) => { window.builds.push(key); return real(key, features); }; });
  await page.click("#tabs .tab >> nth=1"); await quiet();
  await page.waitForFunction(() => window.mill.asm.active && window.mill.viewer.placed.size === window.mill.asm.asm.instances.length, null, { timeout: 30000 });
  assert.deepEqual(await page.evaluate(() => window.builds), [], "nothing is built on the way back");
  assert.equal(await st("a.asm.instances.length"), 2);
  assert.ok(await st("[...a.built.values()].every((b) => b.result.mesh)"));
  // Away and back once more, then a change to one part: that part alone is built.
  await page.click("#tabs .tab >> nth=0"); await quiet();
  await page.click("#tabs .tab >> nth=1"); await quiet();
  await page.waitForFunction(() => window.mill.asm.active && window.mill.viewer.placed.size === 2, null, { timeout: 30000 });
  assert.deepEqual(await page.evaluate(() => window.builds), []);
  const second = await st("a.asm.instances[1].part");
  await st("a.editPart(a.asm.instances[1].id)"); await quiet();
  await page.evaluate(() => window.mill.edit(() => { const f = window.mill.state.doc.features.find((q) => q.type === "extrude"); f.name += " changed"; })); await quiet();
  await st("a.finishEdit()"); await quiet();
  assert.deepEqual(await page.evaluate(() => [...new Set(window.builds)]), [second]);
  await page.keyboard.press("Meta+z"); await quiet();
  await page.click("#tabs .tab >> nth=0"); await quiet();
});

await step("Ctrl+Tab goes round the tabs; closing asks only where changes would be lost; the last tab leaves an empty part", async () => {
  await page.keyboard.press("Control+Tab"); await quiet();
  assert.equal((await tabsNow()).findIndex((t) => t.startsWith("*")), 1);
  await page.keyboard.press("Control+Shift+Tab"); await quiet();
  assert.equal((await tabsNow()).findIndex((t) => t.startsWith("*")), 0);
  // The plate has no changes: no question.
  asked = 0;
  await page.click("#tabs .tab.active .tabclose"); await quiet();
  assert.equal(asked, 0);
  assert.equal(await page.locator("#askdlg").count(), 0);
  assert.deepEqual(await tabsNow(), ["*assembly:Assembly", "part:Cylinder"]);
  // The assembly has changes: the question offers Cancel, Discard and Save. Cancel and Escape keep the tab; Discard closes the tab.
  await page.click("#tabs .tab.active .tabclose");
  assert.equal(await question(), "There are unsaved changes. | Assembly has changes that are not saved to a file. | Cancel | Discard | Save");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Save", "Save is the button Enter presses");
  await settle(300); await shot("tabs-3-unsaved");
  await answer("Cancel"); await quiet();
  assert.deepEqual(await tabsNow(), ["*assembly:Assembly", "part:Cylinder"]);
  const placed = await st("a.asm.instances.length");
  await page.click("#tabs .tab.active .tabclose"); await question();
  await page.keyboard.press("Meta+z"); // the shortcuts of the app wait while the question is open
  assert.equal(await st("a.asm.instances.length"), placed);
  await page.keyboard.press("Escape"); await quiet();
  assert.equal(await page.locator("#askdlg").count(), 0);
  assert.deepEqual(await tabsNow(), ["*assembly:Assembly", "part:Cylinder"]);
  await page.click("#tabs .tab.active .tabclose");
  await answer("Discard"); await quiet();
  assert.deepEqual(await tabsNow(), ["*part:Cylinder"]);
  assert.equal(await st("a.active"), false);
  near(await st("s.result.volume"), Math.PI * 400 * 30);
  // Save writes the changed cylinder to a file, then closes the tab; one empty part is left.
  await page.click("#tabs .tab.active .tabclose");
  const [file] = await Promise.all([page.waitForEvent("download"), answer("Save")]);
  await quiet();
  assert.equal(file.suggestedFilename(), "Cylinder.mill");
  const saved = JSON.parse(fs.readFileSync(await file.path(), "utf8"));
  assert.equal(saved.name, "Cylinder");
  assert.deepEqual(await tabsNow(), ["*part:Untitled"]);
  assert.equal(await st("s.doc.features.length"), 0);
});

await step("a tab that is not in view closes without coming into view", async () => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate); await quiet();
  await page.click("#tabs .tabadd"); await quiet();
  assert.deepEqual(await tabsNow(), ["part:Sample Plate", "*part:Untitled"]);
  await page.hover("#tabs .tab >> nth=0");
  await page.click("#tabs .tab >> nth=0 >> .tabclose"); await quiet();
  assert.deepEqual(await tabsNow(), ["*part:Untitled"]);
});

await step("a tab set aside with changes comes into view to be saved, then closes", async () => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate); await quiet();
  await page.evaluate(() => window.mill.edit(() => { const f = window.mill.state.doc.features.find((q) => q.type === "extrude"); f.name += " changed"; })); await quiet();
  await page.click("#tabs .tabadd"); await quiet();
  assert.deepEqual(await tabsNow(), ["part:Sample Plate", "*part:Untitled"]);
  await page.hover("#tabs .tab >> nth=0");
  await page.click("#tabs .tab >> nth=0 >> .tabclose");
  assert.match(await question(), /^There are unsaved changes\. \| Sample Plate has changes/);
  const [file] = await Promise.all([page.waitForEvent("download"), answer("Save")]);
  await quiet();
  assert.equal(file.suggestedFilename(), "Sample Plate.mill");
  assert.ok(JSON.parse(fs.readFileSync(await file.path(), "utf8")).features.some((f) => / changed$/.test(f.name)));
  assert.deepEqual(await tabsNow(), ["*part:Untitled"]);
});

await step("a part tab that comes back shows its part at once, also when the tab in view closes; the build follows", async () => {
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate); await quiet();
  const plateVol = await st("s.result.volume");
  await page.click("#tabs .tabadd"); await quiet();
  await page.click('#tools [data-tool="Shapes"]'); await settle(200);
  await page.click('#inspector [data-key="shape-make"]'); await quiet();
  const shapeVol = await st("s.result.volume");
  assert.deepEqual((await tabsNow()).map((t) => t.startsWith("*")), [false, true]);
  // Each build now takes two seconds: what the view shows at once is the last build the tab kept.
  await page.evaluate(() => { const k = window.mill.kernel; window.realRebuild = k.rebuild; k.rebuild = (...a) => new Promise((r) => setTimeout(r, 2000)).then(() => window.realRebuild.apply(k, a)); });
  await page.click("#tabs .tab >> nth=0"); await settle(150);
  near(await st("m.viewer.lastResult.volume"), plateVol);
  near(await st("s.result.volume"), plateVol);
  await page.click("#tabs .tab.active .tabclose"); await settle(150);
  assert.equal((await tabsNow()).length, 1);
  near(await st("m.viewer.lastResult.volume"), shapeVol);
  await quiet();
  await page.evaluate(() => { window.mill.kernel.rebuild = window.realRebuild; });
  near(await st("m.viewer.lastResult.volume"), shapeVol);
  // A part opened from a file clears the view of the part before it at once, and shows once built.
  await page.evaluate(() => { const k = window.mill.kernel; k.rebuild = (...a) => new Promise((r) => setTimeout(r, 2000)).then(() => window.realRebuild.apply(k, a)); });
  await page.evaluate((text) => void window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate); await settle(300);
  assert.equal(await st("m.viewer.lastResult"), null);
  await quiet(); await page.waitForFunction(() => window.mill.state.result?.mesh, null, { timeout: 30000 });
  await page.evaluate(() => { window.mill.kernel.rebuild = window.realRebuild; });
  near(await st("m.viewer.lastResult.volume"), plateVol);
});

await step("a build that takes over a second shows its task under the view, with dots that count up", async () => {
  const busy = () => page.evaluate(() => { const el = document.querySelector("#busy"); return el.classList.contains("show") ? el.textContent : null; });
  assert.equal(await busy(), null);
  // Each request reaches the kernel 2.5 s late.
  await page.evaluate(() => { const k = window.mill.kernel; window.realLink = k.link; k.link = k.link.then((l) => ({ ...l, post: (msg) => setTimeout(() => l.post(msg), 2500) }));
    // The helper kernels of the desktop app build the parts of an assembly side by side, so they are late too, one more second each,
    // which spreads the counts of "Built 1 of 4 parts" over time as the one kernel of the browser does.
    window.realHelpers = k.helpers; k.helpers = k.helpers.map((h, i) => ({ ...h, post: (msg) => setTimeout(() => h.post(msg), 2500 + 1000 * (i + 1)) })); });
  await page.evaluate((text) => void window.mill.runCommand("open-document", { name: "plate.mill", text, path: null }), plate);
  await settle(500);
  assert.equal(await busy(), null, "nothing shows for a short wait");
  await page.waitForFunction(() => document.querySelector("#busy.show"), null, { timeout: 3000 });
  assert.equal(await busy(), "Building");
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#busy .dots"), "::after").animationName), "dots");
  await shot("tabs-busy");
  // A note of work in a panel ("Updating the preview") stands in for the task: one message. A note in a hidden
  // panel does not.
  const seen = () => page.evaluate(() => getComputedStyle(document.querySelector("#busy")).visibility);
  await page.evaluate(() => { const n = document.createElement("span"); n.className = "dots"; n.id = "panelnote"; n.textContent = "Updating the preview"; document.querySelector("#inspector").append(n); });
  assert.equal(await seen(), "hidden");
  await page.evaluate(() => { document.querySelector("#panelnote").hidden = true; });
  await page.evaluate(() => { const w = document.createElement("div"); w.hidden = true; w.append(document.querySelector("#panelnote")); document.body.append(w); document.querySelector("#panelnote").hidden = false; });
  assert.equal(await seen(), "visible", "a note inside a hidden panel leaves the task shown");
  await page.evaluate(() => document.querySelector("#panelnote").parentElement.remove());
  assert.equal(await seen(), "visible");
  await page.waitForFunction(() => !document.querySelector("#busy.show"), null, { timeout: 30000 });
  // The count of an assembly's build ends in dots that count up, in place of the task under the view: one message.
  const Q = [0, 0, 0, 1];
  const block = (name, w) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h: 10 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" } ] });
  const asm = { format: "mill-assembly", version: 1, name: "four", units: "mm",
    parts: [1, 2, 3, 4].map((k) => ({ id: `p${k}`, name: `B${k}`, doc: block(`B${k}`, 10 * k) })),
    instances: [1, 2, 3, 4].map((k) => ({ id: `i${k}`, part: `p${k}`, name: `B${k}:1`, pos: [0, 20 * k, 0], quat: Q })) };
  await page.evaluate((text) => void window.mill.runCommand("open-document", { name: "four.millasm", text, path: null }), JSON.stringify(asm));
  await page.waitForFunction(() => /^Built 1 of 4 parts$/.test(document.querySelector("#toast.show")?.textContent ?? ""), null, { timeout: 15000 });
  const note = await page.evaluate(() => { const t = document.querySelector("#toast"); return { dots: t.classList.contains("dots"), anim: getComputedStyle(t, "::after").animationName, busy: document.querySelector("#busy").classList.contains("show") }; });
  assert.deepEqual(note, { dots: true, anim: "dots", busy: false }, "the count has the dots, and the task under the view stays hidden");
  await page.waitForFunction(() => window.mill.asm.built.size === 4 && !document.querySelector("#toast.show"), null, { timeout: 30000 });
  await page.evaluate(() => { window.mill.kernel.link = window.realLink; window.mill.kernel.helpers = window.realHelpers; });
  await quiet();
});

await finish();
