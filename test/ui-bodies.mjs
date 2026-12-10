// Parts of more than one body: the Bodies list in the left panel (names, rename, highlight), New body on an add,
// the Bodies picker on a cut, Mirror of bodies, Combine and Delete Bodies (Tools menu commands). Screenshots go to PREVIEW_DIR if set.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const out = process.env.PREVIEW_DIR;
const snap = async (name) => { if (out) await page.screenshot({ path: `${out}/${name}.png` }); };
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 14).join(" | ")}`); await shot(`fail-bodies-${name.replace(/\W+/g, "_")}`); }
};
const XY = { kind: "base", name: "XY" };
const block = (id, cx, w, more = {}) => [
  { id: `${id}s`, type: "sketch", name: `Profile ${id}`, plane: XY, profiles: [{ type: "rect", x: cx, y: 10, w, h: 20 }] },
  { id, type: "extrude", name: `Extrude ${id}`, sketch: `${id}s`, distance: 10, op: "add", ...more },
];
// Block a (40 x 20 x 10), block b overlapping its right half, and block c apart: three bodies. A hole-size cut through all.
const doc = [
  ...block("a", 20, 40),
  ...block("b", 40, 40, { newBody: true }),
  ...block("c", 100, 20, { newBody: true }),
  { id: "ks", type: "sketch", name: "Profile cut", plane: XY, profiles: [{ type: "circle", x: 30, y: 10, r: 4 }] },
  { id: "k", type: "extrude", name: "Cut 1", sketch: "ks", distance: 10, op: "cut", throughAll: true, symmetric: true },
];
const mill = (fn, arg) => page.evaluate(fn, arg);
const waitBuild = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(700); };
const rebuilt = async (fn, arg) => {
  await page.evaluate(() => { window.__r = window.mill.state.result; });
  await page.evaluate(fn, arg);
  await page.waitForFunction(() => window.mill.state.result !== window.__r, null, { timeout: 30000 });
  await waitBuild();
};
const bodyIds = () => mill(() => (window.mill.state.result.bodies ?? []).map((b) => b.id));
const feat = (id) => mill((id) => JSON.parse(JSON.stringify(window.mill.state.doc.features.find((g) => g.id === id))), id);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await rebuilt((features) => window.mill.setDocument({ format: "mill-part", version: 1, name: "bodies", units: "mm", features }), doc);
await mill(() => window.mill.viewer.view("iso")); await waitBuild();

await step("the panel lists three bodies with default names", async () => {
  assert.deepEqual(await bodyIds(), ["a", "b", "c"]);
  assert.deepEqual(await page.locator("#bodies .row .name").allTextContents(), ["Body 1", "Body 2", "Body 3"]);
  await page.locator('#bodies .row[data-body="b"]').hover(); await settle(300);
  await snap("01-part-panel");
});

await step("a part of one body shows no list", async () => {
  await rebuilt((features) => window.mill.setDocument({ format: "mill-part", version: 1, name: "one", units: "mm", features }), doc.slice(0, 2));
  assert.equal(await page.locator("#bodies").isVisible(), false);
  await rebuilt((features) => window.mill.setDocument({ format: "mill-part", version: 1, name: "bodies", units: "mm", features }), doc);
  assert.equal(await page.locator("#bodies").isVisible(), true);
});

await step("double-click renames a body and the name is kept in the document", async () => {
  await page.locator('#bodies .row[data-body="b"]').dblclick(); await settle(200);
  await snap("02-rename");
  await page.keyboard.type("Bracket"); await page.keyboard.press("Enter"); await settle(700);
  assert.deepEqual(await page.locator("#bodies .row .name").allTextContents(), ["Body 1", "Bracket", "Body 3"]);
  assert.equal(await mill(() => window.mill.state.doc.bodyNames.b), "Bracket");
  await page.locator('#bodies .row[data-body="c"]').click(); await settle(300);
  await snap("03-body-picked");
});

await step("an add has New body, which turns it into a body of its own", async () => {
  await mill(() => window.mill.actions.selectFeature("b")); await waitBuild();
  assert.ok(await page.locator("#inspector label.check", { hasText: "New body" }).locator("input").isChecked());
  await snap("04-extrude-new-body");
  await page.locator("#inspector label.check", { hasText: "New body" }).locator("input").uncheck(); await waitBuild();
  assert.equal((await feat("b")).newBody, undefined);
  assert.deepEqual(await bodyIds(), ["a", "c"], "b now joins a");
  await snap("05-extrude-joined");
  await page.locator("#inspector label.check", { hasText: "New body" }).locator("input").check(); await waitBuild();
  assert.deepEqual(await bodyIds(), ["a", "b", "c"]);
});

await step("the first solid has no New body", async () => {
  await mill(() => window.mill.actions.selectFeature("a")); await waitBuild();
  assert.equal(await page.locator("#inspector label.check", { hasText: "New body" }).count(), 0);
});

await step("a cut has a Bodies picker, all bodies ticked", async () => {
  await mill(() => window.mill.actions.selectFeature("k")); await waitBuild();
  const boxes = page.locator("#inspector .bodychecks label.check");
  assert.deepEqual(await boxes.allTextContents(), ["Body 1", "Bracket", "Body 3"]);
  assert.equal(await boxes.locator("input:checked").count(), 3);
  await snap("06-cut-bodies-all");
  await boxes.nth(0).locator("input").uncheck(); await waitBuild();
  assert.deepEqual((await feat("k")).bodies, ["b", "c"]);
  await page.locator("#inspector .bodychecks label.check").nth(2).locator("input").uncheck(); await waitBuild();
  assert.deepEqual((await feat("k")).bodies, ["b"]);
  await snap("07-cut-bodies-chosen");
  await page.locator("#inspector .bodychecks label.check").nth(0).locator("input").check();
  await page.locator("#inspector .bodychecks label.check").nth(2).locator("input").check(); await waitBuild();
  assert.equal((await feat("k")).bodies, undefined, "all ticked means every body");
});

await step("Mirror can copy chosen bodies", async () => {
  await rebuilt(() => window.mill.actions.toolMirror());
  await settle(300);
  // Picked bodies is a choice of the Mirror menu, beside the whole part and the single features.
  assert.ok(await page.locator('#inspector [data-key="mirror-source"] option', { hasText: "Picked bodies" }).count());
  await snap("08-mirror-part");
  await page.selectOption('#inspector [data-key="mirror-source"]', { label: "Picked bodies" }); await waitBuild();
  const f = await mill(() => window.mill.state.doc.features.at(-1));
  assert.deepEqual(f.bodies, ["a"]);
  assert.equal((await bodyIds()).length, 4);
  await page.locator("#inspector .bodychecks label.check").nth(2).locator("input").check(); await waitBuild();
  assert.equal((await bodyIds()).length, 5);
  await snap("09-mirror-bodies");
});

await step("Combine adds one body to another", async () => {
  await rebuilt(() => window.mill.runCommand("combine"));
  await settle(300);
  const f = await mill(() => window.mill.state.doc.features.at(-1));
  assert.equal(f.type, "combine");
  await snap("10-combine-add");
  await page.locator("#inspector .seg button", { hasText: "Subtract" }).click(); await waitBuild();
  await snap("11-combine-subtract");
  const before = (await bodyIds()).length;
  assert.equal(before, 4, "one tool body is used up");
  await page.locator("#inspector .seg button", { hasText: "Common" }).click(); await waitBuild();
  assert.equal((await mill(() => window.mill.state.doc.features.at(-1))).op, "common");
});

await step("Delete Bodies removes the picked bodies, or keeps them", async () => {
  const n = (await bodyIds()).length;
  await rebuilt(() => window.mill.runCommand("deletebodies"));
  await settle(300);
  const f = await mill(() => window.mill.state.doc.features.at(-1));
  assert.equal(f.type, "deletebodies");
  assert.equal((await bodyIds()).length, n - 1);
  assert.equal(await page.locator("#inspector .bodychecks label.check").count(), n);
  await snap("12-delete-bodies");
  await page.locator("#inspector .seg button", { hasText: "Keep" }).click(); await waitBuild();
  assert.equal((await bodyIds()).length, 0, "one body left: no list");
  assert.equal((await mill(() => window.mill.state.doc.features.at(-1))).keep, true);
  await page.locator("#inspector .seg button", { hasText: "Delete" }).first().click(); await waitBuild();
  assert.equal((await bodyIds()).length, n - 1);
});

await step("Combine is not a button of the top bar", async () => {
  assert.equal(await page.locator('#tools [data-tool="Combine"]').count(), 0);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
