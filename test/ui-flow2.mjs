// Second interaction test: shell, pattern, mirror, revolve, errors, suppress, delete.
import assert from "node:assert/strict";
import { page, shot, settle, errors, st, skPt, worldPt, click, idle, waitRebuild as waitBuild, nearRel, boot, finish, results } from "./ui.mjs";
// The local step keeps its own failure message; the results list is the shared one that finish() prints.
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail2-${name.replace(/\W+/g, "_")}`); }
};
const near = nearRel(1e-6, true);
const load = async (features) => { await page.evaluate((features) => window.mill.setDocument({ format: "mill-part", version: 1, name: "flow2", units: "mm", features }), features); await page.waitForFunction(() => window.mill.state.result && !window.mill.viewer.animating, null, { timeout: 20000 }); await settle(400); };
const typeField = async (key, text) => { await page.click(`input[data-key="${key}"]`); await page.keyboard.press("Meta+a"); await page.keyboard.type(text); await page.keyboard.press("Enter"); await waitBuild(); };
const XY = { kind: "base", name: "XY" };
const block = [
  { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 20, op: "add" },
];

await boot();

await step("shell: select the top face, click Shell, set the wall", async () => {
  await load(block);
  await click(await worldPt([10, 5, 20]));
  await page.click('[data-tool="Shell"]'); await waitBuild();
  assert.equal(await st("s.doc.features[2].type"), "shell");
  assert.equal(await st("s.doc.features[2].faces.length"), 1);
  await typeField("thickness", "3");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 60 * 40 * 20 - 54 * 34 * 17, 1e-6);
  await settle(300); await shot("50-shell");
});

await step("shell with nothing selected enters face picking", async () => {
  await load(block);
  await page.click('[data-tool="Shell"]'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  assert.ok(await st("s.result.errors[s.doc.features[2].id] === undefined"), "no error shown while rolled back");
  await click(await worldPt([10, 5, 20])); await waitBuild();
  assert.equal(await st("s.doc.features[2].faces.length"), 1);
  await page.keyboard.press("Enter"); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  near(await st("s.result.volume"), 60 * 40 * 20 - 56 * 36 * 18, 1e-6);
});

await step("pattern a cut: linear then circular", async () => {
  await load([
    { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 40 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
    { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "face", sig: { c: [0, 0, 8], n: [0, 0, 1] } }, profiles: [{ type: "circle", x: 28, y: 0, r: 4 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "s2", distance: 8, op: "cut", throughAll: true },
  ]);
  near(await st("s.result.volume"), (Math.PI * 1600 - Math.PI * 16) * 8, 1e-6);
  await page.click('.row[data-id="c"]');
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  assert.equal(await st("s.doc.features[4].type"), "pattern");
  assert.equal(await st("s.doc.features[4].source"), "c");
  await page.click(".seg >> text=Circular"); await waitBuild();
  await typeField("count", "6");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), (Math.PI * 1600 - 6 * Math.PI * 16) * 8, 1e-6);
  await settle(300); await shot("51-pattern");
});

await step("pattern a cut over a grid: Rows along adds a second direction, None takes it away", async () => {
  await load([
    { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
    { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "face", sig: { c: [0, 0, 8], n: [0, 0, 1] } }, profiles: [{ type: "circle", x: -30, y: -15, r: 3 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "s2", distance: 8, op: "cut", throughAll: true },
  ]);
  await page.click('.row[data-id="c"]');
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  const field = (label) => page.locator("#inspector .field", { has: page.locator("label", { hasText: label }) });
  assert.equal(await field("Rows along").locator("button.on").textContent(), "None");
  await field("Rows along").locator("button", { hasText: /^Y$/ }).click(); await waitBuild();
  assert.equal(await st("s.doc.features[4].axis2"), "y");
  assert.equal(await st("s.doc.features[4].count2"), 2);
  await typeField("spacing2", "30");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), (6000 - 6 * Math.PI * 9) * 8, 1e-6);
  await settle(300); await shot("51-pattern-grid");
  await field("Rows along").locator("button", { hasText: "None" }).click(); await waitBuild();
  assert.equal(await st("s.doc.features[4].count2"), undefined);
  near(await st("s.result.volume"), (6000 - 3 * Math.PI * 9) * 8, 1e-6);
});

await step("pattern a cut to the circles of a sketch: Type Sketch picks the sketch of places", async () => {
  await load([
    { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 8, op: "add" },
    { id: "sp", type: "sketch", name: "Places", plane: XY, profiles: [{ type: "circle", x: -30, y: -15, r: 1 }, { type: "circle", x: 0, y: 10, r: 1 }, { type: "circle", x: 25, y: -5, r: 1 }] },
    { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "face", sig: { c: [0, 0, 8], n: [0, 0, 1] } }, profiles: [{ type: "circle", x: -30, y: -15, r: 3 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "s2", distance: 8, op: "cut", throughAll: true },
  ]);
  await page.click('.row[data-id="c"]');
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  await page.click('#inspector .seg button:text-is("Sketch")'); await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.type === 'pattern').sketch"), "sp");
  assert.equal(await page.locator('#inspector select[data-key="pattern-sketch"]').inputValue(), "sp");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), (6000 - 3 * Math.PI * 9) * 8, 1e-6);
  await settle(300); await shot("51-pattern-sketch");
});

await step("pattern a boss with its fillet: the Pattern tool on the fillet repeats both, and the checks choose the features", async () => {
  const base = [
    { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" },
    { id: "s2", type: "sketch", name: "Sketch 2", plane: { kind: "base", name: "XY", offset: 5 }, profiles: [{ type: "circle", x: -30, y: 0, r: 6 }] },
    { id: "b", type: "extrude", name: "Boss", sketch: "s2", distance: 10, op: "add" },
  ];
  await load(base);
  const rim = await page.evaluate(() => {
    const e = window.mill.state.result.edges.find((e) => e.type === "CIRCLE" && Math.abs(e.m[2] - 15) < 1e-6);
    return { m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj };
  });
  await load([...base, { id: "f", type: "fillet", name: "Fillet 1", radius: 2, edges: [rim] }]);
  const plain = await st("s.result.volume");
  const boss = Math.PI * 36 * 10;
  const lost = plain - (6000 * 1 * 5 + boss);
  await page.click('.row[data-id="f"]');
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  assert.deepEqual(await st("s.doc.features[5].sources"), ["b", "f"]);
  assert.equal(await st("s.doc.features[5].source"), "b");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 30000 + 3 * (boss + lost), 1e-6);
  // Take the fillet off the list: the copies are sharp, and the document is back to one source.
  await page.click('#inspector input[data-key="pattern-source-f"]'); await waitBuild();
  assert.equal(await st("s.doc.features[5].sources"), undefined);
  near(await st("s.result.volume"), 30000 + 3 * boss + lost, 1e-6);
  // The last source cannot be unchecked.
  await page.click('#inspector input[data-key="pattern-source-b"]'); await waitBuild();
  assert.equal(await st("s.doc.features[5].source"), "b");
  assert.equal(await page.locator('#inspector input[data-key="pattern-source-b"]').isChecked(), true);
  // A fillet alone gives a clear error.
  await page.click('#inspector input[data-key="pattern-source-f"]'); await waitBuild();
  await page.click('#inspector input[data-key="pattern-source-b"]'); await waitBuild();
  assert.equal(await st("s.doc.features[5].source"), "f");
  assert.equal(await st("s.doc.features[5].sources"), undefined);
  assert.match(JSON.stringify(await st("s.result.errors")), /must also hold the feature that makes their edges/);
  await settle(300); await shot("51-pattern-fillet");
});

await step("mirror", async () => {
  await load([
    { id: "s", type: "sketch", name: "Sketch 1", plane: XY, profiles: [{ type: "rect", x: 20, y: 0, w: 40, h: 30 }, { type: "circle", x: 28, y: 0, r: 6 }] },
    { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 10, op: "add" },
  ]);
  await page.click('[data-tool="Mirror"]'); await waitBuild();
  near(await st("s.result.volume"), 2 * (1200 - Math.PI * 36) * 10, 1e-6);
  near(await st("s.result.bbox.min[0]"), -40);
});

await step("Escape just after a tool made a feature takes the feature back; after a change, Escape keeps the feature", async () => {
  const types = () => st("s.doc.features.map(f => f.type)");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape"); await waitBuild();
  assert.deepEqual(await types(), ["sketch", "extrude"]);
  assert.match(await page.textContent("#toast"), /Mirror.* was not kept/);
  near(await st("s.result.bbox.min[0]"), 0);
  // Shell with no face picked leaves nothing behind.
  await page.click('[data-tool="Shell"]'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  await page.keyboard.press("Escape"); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.deepEqual(await types(), ["sketch", "extrude"]);
  assert.match(await page.textContent("#toast"), /Shell.* was not kept: no faces were chosen/);
  // A pattern that was changed stays when Escape is pressed.
  await page.click('[data-tool="Pattern"]'); await waitBuild();
  await typeField("count", "2");
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Escape"); await waitBuild();
  assert.deepEqual(await types(), ["sketch", "extrude", "pattern"]);
  assert.equal(await st("s.selFeature"), null);
});

await step("revolve from the toolbar: pick plane, draw, finish", async () => {
  await load([]);
  await page.click('[data-tool="Revolve"]');
  assert.equal(await st("s.mode.kind"), "pickPlane");
  await click(await worldPt([-30, 0, 30])); // the XZ (front) plane
  assert.equal(await st("s.mode.kind"), "sketch");
  assert.equal(await st("s.mode.plane.name"), "XZ");
  await idle();
  await click(await skPt(10, 0)); await click(await skPt(25, 30));
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Enter"); await waitBuild(); await idle();
  assert.deepEqual(await st("s.doc.features.map(f => f.type)"), ["sketch", "revolve"]);
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), Math.PI * (625 - 100) * 30, 1e-6);
  await typeField("angle", "180");
  near(await st("s.result.volume"), Math.PI * (625 - 100) * 30 / 2, 1e-6);
  await settle(500); await shot("52-revolve");
});

await step("errors show in the tree and inspector; the part stays visible", async () => {
  await load(block);
  await click(await worldPt([30, -20, 10]));
  assert.equal(await st("s.sel[0].kind"), "edge");
  await page.keyboard.press("f"); await waitBuild();
  await page.waitForFunction(() => document.activeElement?.getAttribute("data-key") === "radius", null, { timeout: 3000 });
  await page.keyboard.type("500"); await page.keyboard.press("Enter"); await waitBuild();
  assert.ok(await st("!!s.result.errors[s.doc.features[2].id]"));
  assert.ok(await page.locator(".row.error").count() === 1);
  assert.ok((await page.textContent("#insp-error")).length > 5);
  near(await st("s.result.volume"), 48000);
  await shot("53-error");
  await typeField("radius", "4");
  assert.deepEqual(await st("s.result.errors"), {});
  assert.equal(await page.locator(".row.error").count(), 0);
});

await step("suppress, unsuppress, rename and delete from the interface", async () => {
  const v = await st("s.result.volume");
  await page.click("text=Suppress"); await waitBuild();
  near(await st("s.result.volume"), 48000);
  await page.click("text=Unsuppress"); await waitBuild();
  near(await st("s.result.volume"), v);
  await page.fill('#inspector input.wide', "Edge round"); await page.keyboard.press("Enter");
  assert.equal(await st("s.doc.features[2].name"), "Edge round");
  assert.match(await page.textContent("#tree"), /Edge round/);
  await page.click("#inspector >> text=Delete"); await waitBuild();
  assert.equal(await st("s.doc.features.length"), 2);
  // Deleting an extrude keeps its sketch for reuse.
  await page.click('.row[data-id="e"]'); await page.keyboard.press("Backspace"); await waitBuild();
  assert.deepEqual(await st("s.doc.features.map(f => f.type)"), ["sketch"]);
  // Deleting a sketch removes the features built on it.
  await page.keyboard.press("Meta+z"); await waitBuild();
  await page.click('.row[data-id="e"] .chev'); // the sketch is listed inside the extrude
  await page.click('.row[data-id="s"]'); await page.keyboard.press("Backspace"); await waitBuild();
  assert.equal(await st("s.doc.features.length"), 0);
});

await step("standard views and fit", async () => {
  await load(block);
  for (const [key, dir] of [["1", [0, -1, 0]], ["2", [0, 0, 1]], ["3", [1, 0, 0]], ["0", null]]) {
    await page.keyboard.press(key); await settle(200); await idle();
    if (dir) { const d = await st("m.viewer.getView().dir"); assert.ok(d[0] * dir[0] + d[1] * dir[1] + d[2] * dir[2] > 0.999, `view ${key}: ${d}`); }
  }
  // Fit: the part spans a sensible fraction of the viewport.
  const span = await page.evaluate(() => { const v = window.mill.viewer; const a = v.project([-30, -20, 0]); const b = v.project([30, 20, 20]); return Math.hypot(a[0] - b[0], a[1] - b[1]) / v.dom.clientWidth; });
  assert.ok(span > 0.25 && span < 0.9, `span ${span}`);
});

await step("a part saved without reference names gains the names when opened", async () => {
  await page.evaluate(() => {
    const m = window.mill; const r = m.state.result;
    const e = r.edges.find((q) => !q.seam && q.type === "LINE" && Math.abs(q.d[2]) > 0.99);
    const d = JSON.parse(JSON.stringify(m.state.doc));
    d.features = d.features.filter((f) => f.type === "sketch" || f.type === "extrude").slice(0, 2);
    window.__old = { m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj };
    d.features.push({ id: "fold", type: "fillet", name: "Fillet old", radius: 1, edges: [window.__old] });
    m.setDocument(d);
  });
  await page.waitForFunction(() => window.mill.state.doc.features.find((f) => f.id === "fold")?.edges[0].name, null, { timeout: 20000 });
  const st = await page.evaluate(() => ({ name: window.mill.state.doc.features.find((f) => f.id === "fold").edges[0].name, errors: window.mill.state.result.errors, saved: JSON.parse(localStorage.getItem("mill.autosave.v1")).features.find((f) => f.id === "fold").edges[0].name }));
  assert.match(st.name, /\|/);
  assert.equal(st.saved, st.name, "the upgraded reference is saved");
});

await step("a chamfer at an angle: Angle and Flip side in the panel", async () => {
  await page.evaluate((fs) => window.mill.setDocument({ format: "mill-part", version: 1, name: "chamfer", units: "mm", features: fs }), block);
  await waitBuild();
  // The long top edge on the +y side, chamfered 2 mm.
  await page.evaluate(() => {
    const m = window.mill;
    const e = m.state.result.edges.find((q) => q.type === "LINE" && Math.abs(q.d[0]) > 0.9 && Math.abs(q.m[1] - 20) < 1e-6 && Math.abs(q.m[2] - 20) < 1e-6);
    m.edit(() => m.state.doc.features.push({ id: "ch", type: "chamfer", name: "Chamfer 1", distance: 2, edges: [{ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name }] }));
    m.actions.selectFeature("ch");
  });
  await waitBuild();
  const v0 = await st("s.result.volume");
  assert.equal(await page.locator('#inspector label.check:has-text("Flip side")').count(), 0, "no Flip side at 45 degrees");
  await typeField("angle", "30");
  assert.equal(await st("s.doc.features.find((f) => f.id === 'ch').angle"), 30);
  const v30 = await st("s.result.volume");
  const tan30 = Math.tan(Math.PI / 6);
  assert.ok(Math.abs(v30 - (v0 + 0.5 * 2 * 2 * 60 - 0.5 * 2 * 2 * tan30 * 60)) < 1e-6 * v0, `volume ${v30}`);
  await page.locator('#inspector label.check:has-text("Flip side") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.id === 'ch').flip"), true);
  assert.deepEqual(await st("s.result.errors"), {});
  // Flipped, the same volume comes off, from the other face.
  assert.ok(Math.abs((await st("s.result.volume")) - v30) < 1e-6 * v0);
  const top = await st("s.result.faces.find((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - 20) < 1e-6).area");
  assert.ok(Math.abs(top - 60 * (40 - 2 * tan30)) < 1e-6 * top, `top area ${top}`);
  await shot("flow2-chamfer-angle");
});

await step("a chamfer at an angle: Flip Edges turns the edge of a face clicked", async () => {
  await page.evaluate((fs) => window.mill.setDocument({ format: "mill-part", version: 1, name: "chamfer", units: "mm", features: fs }), block);
  await waitBuild();
  // The top and bottom edges on the +y side, at 30 degrees: the face that looks most nearly up is the top face at the
  // top edge and the side face at the bottom edge.
  await page.evaluate(() => {
    const m = window.mill;
    const at = (z) => m.state.result.edges.find((q) => q.type === "LINE" && Math.abs(q.d[0]) > 0.9 && Math.abs(q.m[1] - 20) < 1e-6 && Math.abs(q.m[2] - z) < 1e-6);
    const sig = (e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
    m.edit(() => m.state.doc.features.push({ id: "ch", type: "chamfer", name: "Chamfer 1", distance: 2, angle: 30, edges: [sig(at(20)), sig(at(0))] }));
    m.actions.selectFeature("ch");
  });
  await waitBuild();
  const flat = (z) => st(`s.result.faces.find((f) => f.planar && Math.abs(Math.abs(f.n[2]) - 1) < 1e-6 && Math.abs(f.c[2] - ${z}) < 1e-6).area`);
  const tan30 = Math.tan(Math.PI / 6);
  near(await flat(20), 60 * 38, 1e-6);
  near(await flat(0), 60 * (40 - 2 * tan30), 1e-6);
  await page.click('#inspector button[data-key="flip-edges"]'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  assert.equal(await st("s.mode.slot"), "flip");
  // Seen from below on the +y side, the middle of the face along the bottom edge.
  await page.evaluate(() => window.mill.viewer.setView({ dir: [0.2, 1, -0.6], target: [0, 0, 10], zoom: window.mill.viewer.camera.zoom }, false));
  await settle(300);
  await click(await worldPt([10, 20 - tan30, 1])); await waitBuild();
  assert.deepEqual(await st("s.doc.features.find((f) => f.id === 'ch').flipEdges"), [1]);
  assert.deepEqual(await st("s.result.errors"), {});
  near(await flat(0), 60 * 38, 1e-6);
  near(await flat(20), 60 * 38, 1e-6);
  assert.equal(await st("s.sel.length"), 1, "the face of the turned edge is shown picked");
  assert.match(await page.locator("#inspector").innerText(), /1 edge takes the distance along the other face/);
  await shot("flow2-chamfer-flip-edges");
  // A second click turns the edge back.
  await click(await worldPt([10, 20 - 1, 2 * tan30 / 2])); await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.id === 'ch').flipEdges"), undefined);
  near(await flat(0), 60 * (40 - 2 * tan30), 1e-6);
  await page.keyboard.press("Enter"); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  // The bottom edge turned again, then the top edge taken out of the list: the bottom edge, now first, stays turned.
  await page.evaluate(() => window.mill.edit(() => (window.mill.state.doc.features.find((f) => f.id === "ch").flipEdges = [1])));
  await waitBuild();
  await page.click('#inspector button:has-text("Change")'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  await page.evaluate(() => window.mill.viewer.setView({ dir: [0.2, 1, 0.6], target: [0, 0, 10], zoom: window.mill.viewer.camera.zoom }, false));
  await settle(300);
  await click(await worldPt([10, 20, 20])); await waitBuild();
  assert.equal(await st("s.doc.features.find((f) => f.id === 'ch').edges.length"), 1);
  assert.deepEqual(await st("s.doc.features.find((f) => f.id === 'ch').flipEdges"), [0]);
  await page.keyboard.press("Enter"); await waitBuild();
  near(await flat(0), 60 * 38, 1e-6);
});

await step("draft (the Tools menu): pick two side faces, set the angle, pick a face as the neutral plane, flip", async () => {
  await load(block);
  await page.evaluate(() => window.mill.actions.runCommand("draft")); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  // The front (-y) and right (+x) walls.
  await click(await worldPt([0, -20, 10])); await waitBuild();
  await click(await worldPt([30, 0, 10])); await waitBuild();
  assert.equal(await st("s.doc.features[2].faces.length"), 2);
  await page.keyboard.press("Enter"); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  await typeField("angle", "5");
  assert.deepEqual(await st("s.result.errors"), {});
  // About the XY plane, pulled up: the two walls lean in by z tan 5 at height z.
  const a = Math.tan((5 * Math.PI) / 180);
  near(await st("s.result.volume"), 2400 * 20 - 100 * a * 200 + (a * a * 8000) / 3, 1e-6);
  // The top face as the neutral plane: the walls keep their top edges and the part widens below.
  await page.click('#inspector .field:has(label:text-is("Neutral plane")) button.pick'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickDatum");
  await click(await worldPt([10, 5, 20])); await waitBuild();
  assert.equal(await st("s.doc.features[2].neutral.kind"), "face");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), 2400 * 20 + 100 * a * 200 + (a * a * 8000) / 3, 1e-6);
  await page.locator('#inspector label.check:has-text("Flip direction") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features[2].flip"), true);
  near(await st("s.result.volume"), 2400 * 20 - 100 * a * 200 + (a * a * 8000) / 3, 1e-6);
  await shot("flow2-draft");
});

await step("move/copy (the Tools menu): shift the part, then keep it and add two moved copies", async () => {
  await load(block);
  await page.evaluate(() => window.mill.actions.runCommand("move")); await waitBuild();
  assert.equal(await st("s.doc.features[2].type"), "move");
  await typeField("dx", "100");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.bbox.min[0]"), 70, 1e-9);
  near(await st("s.result.volume"), 48000, 1e-6);
  await page.locator('#inspector label.check:has-text("Copy") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features[2].copy"), true);
  near(await st("s.result.volume"), 96000, 1e-6);
  await typeField("count", "2");
  near(await st("s.result.volume"), 144000, 1e-6);
  near(await st("s.result.bbox.max[0]"), 230, 1e-9);
  await shot("flow2-move");
});

await step("the end of a cut: Distance, Through all, Up to next (through the first plate, stopping in the gap)", async () => {
  const plate = (id, z) => [
    { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY", offset: z }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: `${id}e`, type: "extrude", name: `${id}e`, sketch: `${id}s`, distance: 10, op: "add" },
  ];
  await load([
    ...plate("a", 0), ...plate("b", 20),
    { id: "cs", type: "sketch", name: "cs", plane: { kind: "base", name: "XY", offset: 30 }, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "cs", distance: 4, op: "cut" },
  ]);
  await page.evaluate(() => window.mill.actions.selectFeature("c")); await settle(200);
  const v0 = 48000, hole = Math.PI * 25;
  near(await st("s.result.volume"), v0 - 4 * hole, 1e-6);
  const seg = (name) => page.click(`#inspector .seg button:text-is("${name}")`);
  await seg("Through all"); await waitBuild();
  near(await st("s.result.volume"), v0 - 20 * hole, 1e-6);
  assert.equal(await page.locator('#inspector input[data-key="distance"]').count(), 0, "no distance through all");
  await seg("Up to next"); await waitBuild();
  assert.deepEqual(await st("[s.doc.features[5].throughAll, s.doc.features[5].upToNext]"), [true, true]);
  near(await st("s.result.volume"), v0 - 10 * hole, 1e-6);
  assert.equal(await page.locator('#inspector label.check:has-text("Symmetric")').count(), 0, "no symmetric up to next");
  await seg("Distance"); await waitBuild();
  assert.deepEqual(await st("[s.doc.features[5].throughAll, s.doc.features[5].upToNext]"), [undefined, undefined]);
  near(await st("s.result.volume"), v0 - 4 * hole, 1e-6);
  await shot("flow2-uptonext");
});

await step("the end of an extrude: Up to face (choose it, pick a face in the view, the cut ends on that face's plane; undo)", async () => {
  await load([
    { id: "ls", type: "sketch", name: "ls", plane: XY, profiles: [{ type: "rect", x: -10, y: 0, w: 20, h: 20 }] },
    { id: "le", type: "extrude", name: "le", sketch: "ls", distance: 10, op: "add" },
    { id: "hs", type: "sketch", name: "hs", plane: XY, profiles: [{ type: "rect", x: 10, y: 0, w: 20, h: 20 }] },
    { id: "he", type: "extrude", name: "he", sketch: "hs", distance: 20, op: "add" },
    { id: "cs", type: "sketch", name: "cs", plane: { kind: "base", name: "XY", offset: 20 }, profiles: [{ type: "circle", x: 10, y: 0, r: 3 }] },
    { id: "c", type: "extrude", name: "Cut 1", sketch: "cs", distance: 4, op: "cut" },
  ]);
  await page.evaluate(() => window.mill.actions.selectFeature("c")); await settle(200);
  const v0 = 12000, hole = Math.PI * 9;
  near(await st("s.result.volume"), v0 - 4 * hole, 1e-6);
  await page.click('#inspector .seg button:text-is("Up to face")'); await waitBuild();
  assert.equal(await st("s.doc.features[5].upToFace"), true);
  assert.equal(await page.locator('#inspector input[data-key="distance"]').count(), 0, "no distance up to a face");
  assert.equal(await page.locator('#inspector label.check:has-text("Symmetric")').count(), 0, "no symmetric up to a face");
  assert.ok(await st("s.result.errors.c"), "no face yet: an error asks for one");
  await page.click('#inspector [data-key="upto-face"] button'); await waitBuild();
  assert.equal(await st("s.mode.kind"), "pickRefs");
  // A point of the low step that the high step does not hide from the view.
  let spot = null;
  for (const w of [[-10, 3, 10], [-18, 0, 10], [-5, -8, 10], [-15, 8, 10]]) {
    const p = await worldPt(w);
    const hit = await page.evaluate(([x, y]) => window.mill.viewer.surfaceAt(x, y), p);
    if (hit && Math.abs(hit[2] - 10) < 0.5 && hit[0] < -1) { spot = p; break; }
  }
  assert.ok(spot, "a point of the low top face is in view");
  await click(spot); await waitBuild();
  assert.equal(await st("s.mode.kind"), "idle");
  assert.ok(await st("!!s.doc.features[5].upTo"), "the face is stored");
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), v0 - 10 * hole, 1e-6);
  await page.click('#inspector .seg button:text-is("Distance")'); await waitBuild();
  near(await st("s.result.volume"), v0 - 4 * hole, 1e-6);
  await page.keyboard.press("Meta+z"); await waitBuild();
  assert.equal(await st("s.doc.features[5].upToFace"), true);
  near(await st("s.result.volume"), v0 - 10 * hole, 1e-6);
  await shot("flow2-uptoface");
});

await step("Direction 2: a second distance on the other side of the profile; exclusive with Symmetric; blind end only", async () => {
  await load(block);
  await page.evaluate(() => window.mill.actions.selectFeature("e")); await settle(200);
  const area = 2400;
  near(await st("s.result.volume"), 20 * area, 1e-6);
  assert.equal(await page.locator('#inspector input[data-key="distance2"]').count(), 0, "no second distance until Direction 2 is on");
  await page.locator('#inspector label.check:has-text("Direction 2") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features[1].distance2"), 20, "the second distance starts equal to the first");
  near(await st("s.result.volume"), 40 * area, 1e-6);
  await typeField("distance2", "5");
  assert.equal(await st("s.doc.features[1].distance2"), 5);
  near(await st("s.result.volume"), 25 * area, 1e-6);
  near(await st("s.result.bbox.min[2]"), -5, 1e-9);
  near(await st("s.result.bbox.max[2]"), 20, 1e-9);
  // Symmetric and Direction 2 exclude each other.
  await page.locator('#inspector label.check:has-text("Symmetric") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features[1].distance2"), undefined);
  assert.equal(await st("s.doc.features[1].symmetric"), true);
  assert.equal(await page.locator('#inspector input[data-key="distance2"]').count(), 0);
  await page.locator('#inspector label.check:has-text("Direction 2") input').check(); await waitBuild();
  assert.equal(await st("s.doc.features[1].symmetric"), undefined);
  assert.equal(await st("s.doc.features[1].distance2"), 20);
  // Through all has no second depth: the box is cleared and the check is gone.
  await page.click('#inspector .seg button:text-is("Up to face")'); await waitBuild();
  assert.equal(await st("s.doc.features[1].distance2"), undefined);
  assert.equal(await page.locator('#inspector label.check:has-text("Direction 2")').count(), 0, "no Direction 2 up to a face");
  await page.click('#inspector .seg button:text-is("Distance")'); await waitBuild();
  assert.equal(await page.locator('#inspector label.check:has-text("Direction 2") input').isChecked(), false);
  await shot("flow2-direction2");
});

await step("the end of an add: Distance, Up to next, Up to face (no Through all; the boss grows down to the plate; no distance or Symmetric)", async () => {
  await load([
    { id: "as", type: "sketch", name: "as", plane: { kind: "base", name: "XY", offset: 0 }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: "ae", type: "extrude", name: "ae", sketch: "as", distance: 10, op: "add" },
    { id: "bs", type: "sketch", name: "bs", plane: { kind: "base", name: "XY", offset: 25 }, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "b", type: "extrude", name: "Extrude 2", sketch: "bs", distance: 5, op: "add", flip: true },
  ]);
  await page.evaluate(() => window.mill.actions.selectFeature("b")); await settle(200);
  const seg = (name) => page.click(`#inspector .seg button:text-is("${name}")`);
  assert.equal(await page.locator('#inspector .seg button:text-is("Through all")').count(), 0, "an add has no Through all");
  assert.equal(await page.locator('#inspector .seg button:text-is("Up to next")').count(), 1);
  assert.equal(await page.locator('#inspector .seg button:text-is("Up to face")').count(), 1);
  const plate = 24000, boss = Math.PI * 25;
  near(await st("s.result.volume"), plate + 5 * boss, 1e-6);
  await seg("Up to next"); await waitBuild();
  assert.deepEqual(await st("[s.doc.features[3].throughAll, s.doc.features[3].upToNext]"), [undefined, true]);
  assert.deepEqual(await st("s.result.errors"), {});
  near(await st("s.result.volume"), plate + 15 * boss, 1e-6);
  assert.equal(await page.locator('#inspector input[data-key="distance"]').count(), 0, "no distance up to next");
  assert.equal(await page.locator('#inspector label.check:has-text("Symmetric")').count(), 0, "no symmetric up to next");
  await page.click('#inspector label.check:has-text("Flip direction") input'); await waitBuild();
  assert.match(await st("s.result.errors.b"), /does not reach the part/, "a profile that faces away from the part says so");
  await page.click('#inspector label.check:has-text("Flip direction") input'); await waitBuild();
  await seg("Distance"); await waitBuild();
  assert.equal(await st("s.doc.features[3].upToNext"), undefined);
  near(await st("s.result.volume"), plate + 5 * boss, 1e-6);
  await shot("flow2-addnext");
});

await step("a drag that starts on the part turns the view about the point under the pointer; off the part, about the middle of the view", async () => {
  await load(block);
  const w = [20, 10, 20]; // on the top face
  const p0 = await worldPt(w);
  const hit = await page.evaluate(([x, y]) => window.mill.viewer.surfaceAt(x, y), p0);
  assert.ok(hit && Math.hypot(hit[0] - w[0], hit[1] - w[1], hit[2] - w[2]) < 0.5, `the point under the pointer: ${hit}`);
  const dir0 = await st("m.viewer.controls.object.position.clone().sub(m.viewer.controls.target).normalize().toArray()");
  await page.mouse.move(p0[0], p0[1]); await page.mouse.down();
  for (let k = 1; k <= 6; k++) {
    await page.mouse.move(p0[0] + 15 * k, p0[1] + 6 * k); await settle(30);
    const p = await worldPt(w);
    assert.ok(Math.hypot(p[0] - p0[0], p[1] - p0[1]) < 1, `the point moved on the screen by ${Math.hypot(p[0] - p0[0], p[1] - p0[1]).toFixed(2)} px`);
  }
  await page.mouse.up(); await idle();
  const dir1 = await st("m.viewer.controls.object.position.clone().sub(m.viewer.controls.target).normalize().toArray()");
  assert.ok(Math.hypot(dir1[0] - dir0[0], dir1[1] - dir0[1], dir1[2] - dir0[2]) > 0.2, "the view turned");
  // Off the part: the middle of the view stays put, as the center of the turn.
  const r = await page.evaluate(() => { const b = window.mill.viewer.dom.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; });
  const e0 = [r[0] + 0.5 * r[2], r[1] + r[3] - 40];
  assert.equal(await page.evaluate(([x, y]) => window.mill.viewer.surfaceAt(x, y), e0), null, "the drag starts off the part");
  const t0 = await st("m.viewer.controls.target.toArray()");
  await page.mouse.move(e0[0], e0[1]); await page.mouse.down();
  await page.mouse.move(e0[0] + 60, e0[1] - 20, { steps: 4 }); await page.mouse.up(); await idle();
  const t1 = await st("m.viewer.controls.target.toArray()");
  assert.ok(Math.hypot(t1[0] - t0[0], t1[1] - t0[1], t1[2] - t0[2]) < 1e-6, "the center of the turn off the part");
  const dir2 = await st("m.viewer.controls.object.position.clone().sub(m.viewer.controls.target).normalize().toArray()");
  assert.ok(Math.hypot(dir2[0] - dir1[0], dir2[1] - dir1[1], dir2[2] - dir1[2]) > 0.1, "the view turned off the part too");
});

await finish({ style: "array" });
