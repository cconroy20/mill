// Materials from a parts list: a CSV saved by SolidWorks gives the parts of an assembly their materials in one undo
// step, and the panel shows what matched.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-partslist-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const a = m.asm; return ${expr}; })()`);
const quiet = async () => { await page.waitForFunction(() => !window.mill.viewer.animating, null, { timeout: 10000 }); await settle(500); };
const disc = (name, r) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: 5, op: "add" },
] });
const materialOf = (name) => st(`a.asm.parts.find((p) => p.name === ${JSON.stringify(name)}).doc.material?.name ?? null`);

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((text) => window.mill.setDocument(JSON.parse(text)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await quiet();
await page.evaluate(() => window.mill.runCommand("new-assembly"));
await page.waitForFunction(() => window.mill.asm.active && document.querySelectorAll("#tree .row").length === 1, null, { timeout: 30000 });
for (const [file, doc] of [["BR-100.mill", disc("BR-100", 20)], ["SH-200.mill", disc("SH-200 (Default)", 5)], ["KN-300.mill", disc("KN-300", 8)]]) {
  await page.evaluate(([f, d]) => window.mill.asm.addFile(f, JSON.stringify(d)), [file, doc]);
}
await page.waitForFunction(() => window.mill.asm.asm.instances.length === 4, null, { timeout: 30000 }); await quiet();

const CSV = [
  "Bill of Materials,,,,",
  "ITEM NO.,PART NUMBER,DESCRIPTION,MATERIAL,QTY.",
  '1,BR-100,Base,"6061-T6 (SS)",1',
  "2,SH-200,Shaft,Plain Carbon Steel,1",
  "3,KN-300,Knob,Unobtainium,1",
  "4,CV-400,Cover,ABS,1",
].join("\r\n");

await step("the Parts List panel offers Read Materials", async () => {
  await page.click('#tools [data-tool="Parts List"]'); await settle(200);
  assert.equal(await page.locator('#inspector [data-key="read-materials"]').count(), 1);
});

await step("a SolidWorks parts list gives the parts materials; the panel lists the nearest, the unknown and the unmatched", async () => {
  const undo = await st("a.undoStack.length");
  assert.equal(await st(`a.importPartsList("assembly.csv", ${JSON.stringify(CSV)})`), null);
  await quiet();
  assert.equal(await materialOf("BR-100"), "Aluminum 6061-T6");
  assert.equal(await materialOf("SH-200 (Default)"), "Steel 1018");
  assert.equal(await materialOf("KN-300"), null);
  assert.equal(await st("a.undoStack.length"), undo + 1);
  assert.match(await page.textContent("#inspector h3"), /Materials from Parts List/);
  assert.match(await page.textContent('#inspector [data-key="list-summary"]'), /assembly\.csv: 2 parts take a material from the list\./);
  assert.match(await page.textContent('#inspector [data-key="list-nearest"]'), /Plain Carbon Steel\s*Steel 1018/);
  assert.match(await page.textContent('#inspector [data-key="list-unknown"]'), /Unobtainium\s*KN-300/);
  assert.match(await page.textContent('#inspector [data-key="list-unmatched"]'), /1 row matches no part of the assembly: CV-400\./);
  assert.match(await page.textContent('#inspector [data-key="list-missing"]'), /1 part is not in the list: Sample Plate\./);
  await shot("partslist-1-report");
  // The mass of the assembly now counts the two parts.
  assert.match(await page.textContent("#partinfo"), /Mass/);
});

await step("one undo takes all of the materials back; a file with no Material column is refused", async () => {
  await page.keyboard.press("Meta+z"); await quiet();
  assert.equal(await materialOf("BR-100"), null);
  assert.equal(await materialOf("SH-200 (Default)"), null);
  assert.match(await st(`a.importPartsList("other.csv", "PART NUMBER,QTY\\nBR-100,1")`), /no column headed Material/);
  // A part selected closes the report.
  await st(`a.importPartsList("assembly.csv", ${JSON.stringify(CSV)})`); await quiet();
  await page.evaluate(() => { const a = window.mill.asm; a.select(a.asm.instances[1].id); }); await settle(200);
  assert.doesNotMatch(await page.textContent("#inspector"), /Materials from Parts List/);
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
