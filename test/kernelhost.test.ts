// The requests the kernel answers for a whole assembly: a part whose build is not held is an error, not a part left out.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { answer } from "../src/kernelhost.ts";
import { CHOOSE_LIMIT } from "../src/drawing.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
  // The views of a new drawing are chosen in full, with no time limit, so a busy machine draws the same sheets.
  CHOOSE_LIMIT.ms = Infinity;
});

const block: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
];
const ready = Promise.resolve();
const at = (id: string, key: string, x: number) => ({ id, name: id, key, pos: [x, 0, 0], quat: [0, 0, 0, 1] });

test("the overlap check uses the parts built for it, and refuses a part whose build the kernel no longer holds", async () => {
  const built = await answer(ready, { id: 1, type: "buildPart", payload: { key: "p1", features: block, body: true } });
  assert.equal(built.reply.ok, true);
  const ok = await answer(ready, { id: 2, type: "asmOverlaps", payload: { items: [at("a", "p1", 0), at("b", "p1", 5)] } });
  assert.equal(ok.reply.ok, true);
  assert.equal(ok.reply.result.length, 1);
  const lost = await answer(ready, { id: 3, type: "asmOverlaps", payload: { items: [at("a", "p1", 0), at("b", "gone", 5)] } });
  assert.equal(lost.reply.ok, false);
  assert.match(lost.reply.error!, /2 different parts, more than the [\d,]+ the kernel holds at once/);
  await answer(ready, { id: 4, type: "forgetParts", payload: { keys: ["p1"] } });
});

test("an assembly drawing carries the drawing of each part asked for after its own sheets, in the PDF and in the DXF", async () => {
  const plate: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 6, op: "add" },
  ];
  for (const [id, key, features] of [[5, "pa", block], [6, "pb", plate]] as const) assert.equal((await answer(ready, { id, type: "buildPart", payload: { key, features, body: true } })).reply.ok, true);
  const items = [at("a", "pa", 0), at("b", "pb", 40)];
  const meta = { name: "Pair", assembly: { rows: [{ item: 1, name: "Block", qty: 1, material: "" }, { item: 2, name: "Plate", qty: 1, material: "" }], itemOf: { pa: 1, pb: 2 } } };
  const parts = [
    { key: "pa", meta: { name: "Block" }, settings: { number: "MA-0001", quantity: "2" } },
    { key: "pb", meta: { name: "Plate" } },
  ];
  const texts = (sheet: any) => sheet.prims.filter((p: any) => p.t === "text").map((p: any) => p.s);
  // One part at a time for the preview: its own title block, with the part number and the count.
  const one = await answer(ready, { id: 7, type: "asmPartSheet", payload: { part: parts[0] } });
  assert.equal(one.reply.ok, true, one.reply.error);
  const words = texts(one.reply.result);
  for (const want of ["BLOCK", "MA-0001", "2"]) assert.ok(words.includes(want), `the title block shows ${want}`);
  assert.ok(!words.includes("ASSEMBLY"), "a part drawing, not the assembly");
  // A part with no settings takes those of a new drawing, which choose the views: the plate needs only front and top.
  const plateSheet = (await answer(ready, { id: 8, type: "asmPartSheet", payload: { part: parts[1] } })).reply.result;
  assert.deepEqual(Object.entries(plateSheet.views).filter(([, on]) => on).map(([k]) => k), ["front", "top", "iso"]);
  const pdf = await answer(ready, { id: 9, type: "asmDrawing", payload: { items, meta, format: "pdf", parts } });
  assert.equal(pdf.reply.ok, true, pdf.reply.error);
  const text = Buffer.from(pdf.reply.result).toString("latin1");
  assert.equal(text.match(/\/Type\s*\/Page\b/g)?.length, 3, "the assembly, then a page for each part");
  assert.ok(text.indexOf("(ASSEMBLY) Tj") < text.indexOf("(MA-0001) Tj"), "the assembly comes first");
  const alone = await answer(ready, { id: 10, type: "asmDrawing", payload: { items, meta, format: "pdf" } });
  assert.equal(Buffer.from(alone.reply.result).toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 1, "no parts asked for, no part pages");
  const dxf = await answer(ready, { id: 11, type: "asmDrawing", payload: { items, meta, format: "dxf", parts } });
  assert.equal(dxf.reply.ok, true, dxf.reply.error);
  assert.match(dxf.reply.result, /MA-0001/);
  // The check of the drawing of a part: a plain plate is fully called out.
  const check = await answer(ready, { id: 14, type: "asmPartCheck", payload: { part: parts[1] } });
  assert.equal(check.reply.ok, true, check.reply.error);
  assert.deepEqual(check.reply.result.rows, []);
  // A part whose build the kernel does not hold cannot be drawn.
  const lost = await answer(ready, { id: 12, type: "asmPartSheet", payload: { part: { key: "gone", meta: { name: "Gone" } } } });
  assert.equal(lost.reply.ok, false);
  assert.match(lost.reply.error!, /Gone has no solid to draw/);
  await answer(ready, { id: 13, type: "forgetParts", payload: { keys: ["pa", "pb"] } });
});

test("a part sheet with a turn draws the part turned about the origin, with its holes found on the turned solid", async () => {
  // A plate with a hole, drawn standing on the XZ plane. Laid flat by the turn, its drawing is that of the same plate
  // drawn lying on the XY plane.
  const plate = (plane: "XY" | "XZ", y: number): Feature[] => [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: plane }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: 10, y, r: 3 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 6, op: "add" },
  ];
  for (const [id, key, features] of [[20, "pc", plate("XZ", 5)], [21, "pd", plate("XY", -5)]] as const) assert.equal((await answer(ready, { id, type: "buildPart", payload: { key, features, body: true } })).reply.ok, true);
  const words = async (id: number, part: object) => {
    const r = await answer(ready, { id, type: "asmPartSheet", payload: { part } });
    assert.equal(r.reply.ok, true, r.reply.error);
    return r.reply.result.prims.filter((p: any) => p.t === "text").map((p: any) => p.s);
  };
  const part = { key: "pc", meta: { name: "Plate" }, turn: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] };
  const lying = await words(22, { key: "pd", meta: { name: "Plate" } });
  assert.deepEqual(await words(23, part), lying);
  assert.notDeepEqual(await words(24, { key: "pc", meta: { name: "Plate" } }), lying, "without the turn, the plate stands");
  // The hole is called out on the turned drawing.
  const check = await answer(ready, { id: 25, type: "asmPartCheck", payload: { part } });
  assert.equal(check.reply.ok, true, check.reply.error);
  assert.deepEqual(check.reply.result.rows, []);
  await answer(ready, { id: 26, type: "forgetParts", payload: { keys: ["pc", "pd"] } });
});
