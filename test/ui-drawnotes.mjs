// Drawing dialog: annotations placed by hand (surface finish, datum feature symbols, feature control frames, flag
// notes, the general finish) and the hole table.
import assert from "node:assert/strict";
import fs from "node:fs";
import { page, shot, settle, makeStep, boot, finish } from "./ui.mjs";

fs.mkdirSync("test/shots", { recursive: true });
const step = makeStep("drawnotes-", 4);
const XY = { kind: "base", name: "XY" };
const doc = [
  { id: "s1", type: "sketch", name: "Sketch 1", plane: XY, profiles: [
    { type: "rect", x: 40, y: 25, w: 80, h: 50 },
    ...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })),
    { type: "circle", x: 40, y: 25, r: 6 } ] },
  { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 12, op: "add" },
];
const waitPreview = async () => { await settle(250); await page.waitForFunction(() => document.querySelector("#drawprev svg") && !document.querySelector("#drawstatus")?.textContent.startsWith("Updating"), null, { timeout: 30000 }); };
const svgText = () => page.evaluate(() => [...document.querySelectorAll("#drawprev svg text")].map((t) => t.textContent));
const stored = () => page.evaluate(() => JSON.parse(JSON.stringify(window.mill.state.doc.drawing ?? null)));
const grab = async (button) => {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click(button)]);
  return { name: dl.suggestedFilename(), data: fs.readFileSync(await dl.path()) };
};
/** The screen point of a point (u, v) of a view, in the coordinates of the view. */
const screenOf = (view, u, v) => page.evaluate(([name, uu, vv]) => {
  const prev = document.querySelector("#drawprev");
  const f = prev.sheet.frames.find((q) => q.name === name);
  const x = (uu - f.u0) * f.s + f.x;
  const y = (vv - f.v0) * f.s + f.y;
  const svg = prev.querySelector("svg");
  const p = new DOMPoint(x, prev.sheet.h - y).matrixTransform(svg.getScreenCTM());
  return { x: p.x, y: p.y };
}, [view, u, v]);
const clickAt = async (view, u, v) => { const p = await screenOf(view, u, v); await page.mouse.click(p.x, p.y); await waitPreview(); };

await boot();
await page.evaluate((features) => { window.__r = window.mill.state.result; window.mill.setDocument({ format: "mill-part", version: 1, name: "Mounting block", units: "mm", features }); }, doc);
await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__r, null, { timeout: 30000 });
await settle(800);
await page.click('[data-tool="Export"]');
await page.click("#menu >> text=Drawing");
await page.waitForSelector("#drawdlg");
await waitPreview();

await step("a surface finish symbol goes on an edge by a click and takes its value", async () => {
  await page.click("#dd-finishadd");
  assert.ok(/Click an edge/.test(await page.innerText("#drawstatus")));
  await clickAt("front", 20, 12);
  const d = await stored();
  assert.equal(d.finishes.length, 1);
  assert.equal(d.finishes[0].target.view, "front");
  assert.ok(Math.abs(d.finishes[0].target.v - 12) < 0.1 && d.finishes[0].target.n[1] > 0.9, JSON.stringify(d.finishes[0].target));
  assert.equal(await page.locator('#drawprev .handle[data-grp="finish:0"]').count(), 1);
  await page.fill("#dd-fin0ra", "1.6"); await waitPreview();
  assert.ok((await svgText()).includes("1.6"));
  await page.selectOption("#dd-fin0lay", "=");
  await page.fill("#dd-fin0al", "0.5"); await waitPreview();
  assert.ok((await svgText()).includes("0.5"));
  await shot("drawnotes-1-finish");
});

await step("the general finish adds its note; the symbols alone add the unit", async () => {
  let notes = (await svgText()).join("|");
  assert.ok(notes.includes("SURFACE TEXTURE VALUES ARE Ra IN µm."), notes);
  await page.fill("#dd-finishgen", "3.2"); await waitPreview();
  notes = (await svgText()).join("|");
  assert.ok(notes.includes("ALL SURFACES Ra 3.2 µm UNLESS NOTED."), notes);
  await page.click('#dd-units [data-v="inch"]'); await waitPreview();
  assert.ok((await svgText()).join("|").includes("µin"));
  await page.click('#dd-units [data-v="mm"]'); await waitPreview();
});

await step("a symbol dragged moves by an offset, and the offset is saved", async () => {
  const hd = page.locator('#drawprev .handle[data-grp="finish:0"]');
  const b = await hd.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 30, y - 20, { steps: 5 }); await page.mouse.up();
  await waitPreview();
  const d = await stored();
  assert.ok(d.finishes[0].off && Math.hypot(...d.finishes[0].off) > 1, JSON.stringify(d.finishes[0]));
});

await step("a datum feature symbol and a feature control frame attach to edges", async () => {
  await page.click("#dd-datumadd");
  await clickAt("front", 0, 6);
  let d = await stored();
  assert.equal(d.gdtMarks.length, 1);
  assert.equal(d.gdtMarks[0].kind, "datum");
  assert.equal(d.gdtMarks[0].letter, "D", "the automatic datums A, B and C are taken");
  await page.selectOption("#dd-gm0letter", "E"); await waitPreview();
  assert.ok((await svgText()).includes("E"));
  await page.click("#dd-frameadd");
  await clickAt("top", 80, 40);
  d = await stored();
  assert.equal(d.gdtMarks[1].kind, "frame");
  await page.selectOption("#dd-gm1char", "perpendicularity");
  await page.fill("#dd-gm1tol", "0.1");
  await page.selectOption("#dd-gm1ref0", "E"); await waitPreview();
  const t = await svgText();
  assert.ok(t.includes("Ø0.1M") === false && t.some((s) => s.startsWith("Ø0.1")), t.join("|"));
  assert.equal(await page.locator('#drawprev .handle[data-grp="gdtm:1"]').count(), 1);
  await shot("drawnotes-2-gdt");
  await page.click("#dd-gmdel0"); await waitPreview();
  d = await stored();
  assert.equal(d.gdtMarks.length, 1);
});

await step("a flag note goes beside a callout or on an edge, keyed to a general note, and keeps to its note when the notes change", async () => {
  const gn = (await page.inputValue("#dd-gnotes")).trimEnd();
  const n = gn.split("\n").filter((q) => q.trim()).length;
  await page.fill("#dd-gnotes", `${gn}\nBREAK ALL SHARP EDGES.\nPASSIVATE.`); await waitPreview();
  // A new flag takes the last note; it goes beside the callout of the four holes.
  await page.click("#dd-flagadd");
  assert.match(await page.innerText("#drawstatus"), new RegExp(`flag of note ${n + 2}$`));
  const key = await page.evaluate(() => [...document.querySelectorAll("#drawprev .dim")].find((g) => [...g.querySelectorAll("text")].some((t) => t.textContent === "4X Ø6.0"))?.dataset.key);
  assert.ok(key, "the callout of the holes");
  const box = await page.locator(`#drawprev .dim[data-key="${key}"] polygon`).first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await waitPreview();
  // A second flag on the top edge of the front view, keyed to the note before.
  await page.click("#dd-flagadd");
  await clickAt("front", 30, 12);
  await page.selectOption("#dd-flag1", String(n + 1)); await waitPreview();
  let d = await stored();
  assert.deepEqual(d.flags.map((f) => f.note), [n + 2, n + 1]);
  assert.equal(d.flags[0].target.dim, key);
  assert.equal(d.flags[1].target.view, "front");
  assert.equal(await page.locator('#drawprev .handle[data-grp^="flag:"]').count(), 2);
  assert.match(await page.innerText('.ddlg-flagrow[data-flag="0"]'), /4X Ø6\.0/);
  // The number of each note stands in a triangle on the field and in the list, in place of "3."
  let t = await svgText();
  for (const k of [n + 1, n + 2]) assert.ok(t.filter((q) => q === String(k)).length >= 2, `flag ${k} on the field and in the list: ${t.join("|")}`);
  assert.ok(t.includes("BREAK ALL SHARP EDGES.") && !t.includes(`${n + 1}. BREAK ALL SHARP EDGES.`), "the triangle in place of the number");
  await shot("drawnotes-4-flags");
  // A note put at the head of the list: the flags keep to their notes.
  await page.fill("#dd-gnotes", `DEBURR.\n${await page.inputValue("#dd-gnotes")}`); await waitPreview();
  d = await stored();
  assert.deepEqual(d.flags.map((f) => f.note), [n + 3, n + 2]);
  t = await svgText();
  assert.ok(t.includes("1. DEBURR.") && t.includes("PASSIVATE."), t.join("|"));
  const pdf = (await grab("#dd-pdfbtn")).data.toString("latin1");
  assert.ok(pdf.includes("(PASSIVATE.) Tj") && pdf.includes(`(${n + 3}) Tj`) && !pdf.includes(`(${n + 3}. PASSIVATE.) Tj`), "the PDF draws the flags");
  // Dragged, a flag keeps an offset; Delete takes it away.
  const hd = await page.locator('#drawprev .handle[data-grp="flag:0"]').boundingBox();
  await page.mouse.move(hd.x + hd.width / 2, hd.y + hd.height / 2); await page.mouse.down();
  await page.mouse.move(hd.x + hd.width / 2 + 25, hd.y + hd.height / 2 - 15, { steps: 5 }); await page.mouse.up();
  await waitPreview();
  d = await stored();
  assert.ok(d.flags[0].off && Math.hypot(...d.flags[0].off) > 1, JSON.stringify(d.flags[0]));
  await page.click("#dd-flagdel1"); await waitPreview();
  d = await stored();
  assert.deepEqual(d.flags.map((f) => f.note), [n + 3]);
  assert.ok((await svgText()).includes(`${n + 2}. BREAK ALL SHARP EDGES.`), "a note without a flag takes its number again");
});

await step("the hole table lists the holes, tags them and replaces the callouts and positions", async () => {
  assert.ok((await svgText()).includes("4X Ø6.0") || (await svgText()).some((s) => s.includes("Ø6")));
  await page.check("#dd-holetable"); await waitPreview();
  const t = await svgText();
  assert.ok(t.includes("HOLE TABLE"), t.join("|"));
  for (const tag of ["A1", "B1", "B2", "B3", "B4"]) assert.ok(t.filter((s) => s === tag).length >= 2, `${tag} in the view and the table`);
  assert.equal(await page.locator('#drawprev .dim[data-key="dia:top:6.0"]').count(), 0);
  assert.equal(await page.locator('#drawprev .dim[data-key^="pos:top:"]').count(), 0);
  assert.equal((await stored()).holeTable.origin, "corner");
  await page.selectOption("#dd-htorigin", "center"); await waitPreview();
  assert.ok((await svgText()).includes("-30.00") || (await svgText()).some((s) => s.startsWith("-")), "coordinates from the center");
  await shot("drawnotes-3-holetable");
  const pdf = await grab("#dd-pdfbtn");
  assert.ok(pdf.data.length > 1000 && pdf.name.endsWith(".pdf"));
  const dxf = await grab("#dd-dxfbtn");
  assert.ok(dxf.data.toString().includes("HOLE TABLE"));
});

await step("the annotations are saved with the drawing and the hole table can be turned off", async () => {
  const d = await stored();
  assert.ok(d.finishes.length === 1 && d.gdtMarks.length === 1 && d.flags.length === 1 && d.finishGeneral === "3.2" && d.holeTable);
  await page.uncheck("#dd-holetable"); await waitPreview();
  assert.equal((await stored()).holeTable, undefined);
  assert.ok((await svgText()).some((s) => s.includes("Ø6")), "callouts return");
  await page.click("#dd-close");
});

await finish();
