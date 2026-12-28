// The sheet metal model: panels joined by bends, the folded solid and the flat pattern both made from it.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import { R } from "../src/kernel/index.ts";
import type { Prim } from "../src/dxf.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = nearRel(1e-6);
const chain = (pts: [number, number][]): Profile => ({
  type: "path",
  pts: pts.map(([x, y], i) => ({ id: i + 1, x, y })),
  segs: pts.slice(1).map((_, i) => ({ id: 100 + i, a: i + 1, b: i + 2 })),
  next: 200,
});
const sketch = (profiles: Profile[], plane: "XY" | "XZ" | "YZ" = "XY", id = "s"): Feature => ({ id, type: "sketch", name: id, plane: { kind: "base", name: plane }, profiles });
const sheet = (o: Partial<Extract<Feature, { type: "sheet" }>> = {}): Feature => ({ id: "sm", type: "sheet", name: "Sheet 1", sketch: "s", thickness: 2, radius: 2, width: 20, kFactor: 0.5, ...o });
const edge = (m: [number, number, number], d: [number, number, number], len: number) => ({ m, d, type: "LINE", len });
const plate = (): Feature[] => [sketch([{ type: "rect", x: 0, y: 0, w: 80, h: 40 }]), sheet()];
const flange = (o: Partial<Extract<Feature, { type: "edgeflange" }>> = {}): Feature => ({ id: "ef", type: "edgeflange", name: "Edge Flange 1", edge: edge([40, 0, 2], [0, 1, 0], 40), angle: 90, length: 20, position: "inside", ...o });
const quarter = (Math.PI / 2) * (2 + 0.5 * 2);

function build(features: Feature[]) {
  const eng = new Engine();
  const r = eng.rebuild(features);
  return { eng, r };
}

test("the model of a bent L builds the solid of the old Sheet feature, and the same flat pattern", () => {
  const L = chain([[0, 0], [50, 0], [50, 30]]);
  const { eng, r } = build([sketch([L]), sheet()]);
  assert.deepEqual(r.errors, {});
  const model = (eng as any).cache[1].model;
  const solid = (eng as any).buildSheetSolid(model, "x");
  near(R.measureVolume(solid.shape), r.volume, 1e-6);
  const [lo, hi] = solid.shape.boundingBox.bounds;
  near(hi[0], 50);
  near(hi[1], 30);
  near(lo[0], 0, 1e-6);
  const old = eng.flatPattern();
  const fresh = eng.flatPatternModel();
  near(fresh.w, old.w);
  near(fresh.h, old.h);
  assert.deepEqual(fresh.bends, old.bends);
  near(fresh.w, 80 - (8 - quarter));
  solid.shape.delete?.();
  eng.dispose();
});

test("an edge flange on a plate: the folded volume is the flat area times the thickness", () => {
  const { eng, r } = build([...plate(), flange()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  // Position inside: the bend starts (r + t) in from the end. Flat: 76 + strip + wall (20 - 4) over 40.
  near(r.volume, 40 * (76 + quarter + 16) * 2, 1e-6);
  near(r.bbox!.max[0], 40);
  near(r.bbox!.max[2], 20);
  const flat = eng.flatPattern();
  near(flat.w, 76 + quarter + 16);
  near(flat.h, 40);
  assert.deepEqual(flat.bends, [{ angle: 90, up: true, r: 2 }]);
  eng.dispose();
});

test("the position of an edge flange moves the bend: outside and bend outside", () => {
  const outside = build([...plate(), flange({ position: "outside" })]);
  assert.deepEqual(outside.r.errors, {});
  near(outside.r.volume, 40 * (78 + quarter + 16) * 2, 1e-6);
  outside.eng.dispose();
  const bend = build([...plate(), flange({ position: "bend" })]);
  assert.deepEqual(bend.r.errors, {});
  near(bend.r.volume, 40 * (80 + quarter + 16) * 2, 1e-6);
  bend.eng.dispose();
  const short = build([...plate(), flange({ length: 3 })]);
  assert.match(short.r.errors.ef, /too short/);
  short.eng.dispose();
});

test("a flange narrower than its edge gets a relief at each end that has material beside it", () => {
  const { eng, r } = build([...plate(), flange({ start: 10, end: 10 })]);
  assert.deepEqual(r.errors, {});
  // Panel 3200 less the strip taken by the bend (4 x 20) and two reliefs (2 wide, from 2 behind the bend to the end).
  const area = 3200 - 4 * 20 - 2 * (2 * 6) + quarter * 20 + 16 * 20;
  near(r.volume, area * 2, 1e-6);
  const flat = eng.flatPattern();
  near(flat.h, 40);
  eng.dispose();
  // A flange the whole width of the edge needs none.
  const full = build([...plate(), flange()]);
  near(full.r.volume, 40 * (76 + quarter + 16) * 2, 1e-6);
  full.eng.dispose();
});

test("a sketched bend folds the part of a plate beyond a line", () => {
  const line = chain([[0, -30], [0, 30]]);
  const { eng, r } = build([...plate(), sketch([line], "XY", "l"), { id: "sb", type: "sketchbend", name: "Sketched Bend 1", sketch: "l", angle: 90, side: -1 }]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  near(r.volume, 80 * 40 * 2, 1e-6);
  const flat = eng.flatPattern();
  near(flat.w, 80);
  near(flat.h, 40);
  assert.equal(flat.bends.length, 1);
  assert.ok(r.bbox!.max[2] > 30, "the moving part stands up");
  eng.dispose();
});

test("a cut across a bend is a cut in the flat panels and in the bend", () => {
  const L = chain([[0, 0], [50, 0], [50, 30]]);
  // A rectangle on the first wall, from x = 40 to 52 and the whole width: it runs onto the bend.
  const cut = sketch([{ type: "rect", x: 46, y: 10, w: 12, h: 4 }], "XZ", "c");
  const { eng, r } = build([sketch([L]), sheet(), cut, { id: "sc", type: "sheetcut", name: "Sheet Cut 1", sketch: "c" }]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  // The cut takes 12 x 4 of the flat sheet: 6 of its length is panel, 6 is bend strip (which is 6.28 long).
  const whole = build([sketch([L]), sheet()]);
  const lost = whole.r.volume - r.volume;
  near(lost, 12 * 4 * 2, 1e-2);
  whole.eng.dispose();
  const flat = eng.flatPattern();
  const outline = flat.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "OUTLINE");
  assert.ok(outline.length > 4, "the cut shows in the outline");
  assert.equal(flat.bends.length, 1);
  eng.dispose();
});

test("a round hole in a panel shows in the flat pattern", () => {
  const hole = sketch([{ type: "circle", x: 10, y: 5, r: 3 }], "XY", "h");
  const { eng, r } = build([...plate(), flange(), hole, { id: "sc", type: "sheetcut", name: "Sheet Cut 1", sketch: "h" }]);
  assert.deepEqual(r.errors, {});
  const flat = eng.flatPattern();
  const c = flat.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle");
  assert.equal(c.length, 1);
  near(c[0].r, 3);
  eng.dispose();
});

test("a sheet feature after a feature that changed the solid is refused with the reason", () => {
  const { eng, r } = build([...plate(), { id: "e", type: "extrude", name: "Boss", sketch: "s", distance: 1, op: "add" } as Feature, flange()]);
  assert.match(r.errors.ef, /changed the solid/);
  eng.dispose();
});

test("a hole drilled in a flange enters the flat at the hand-computed place, and a counterbore goes in at its through diameter", () => {
  // The flange wall of the plate stands at x = 38 to 40 from z = 0 to 20; its outer face is the plane x = 40.
  // The hole is at y = 5, z = 12 on that face. The face frame has y along +z and x along +y.
  const hole = (id: string, extra: object = {}): Feature =>
    ({ id, type: "hole", name: "Hole 1", face: { c: [40, 0, 10], n: [1, 0, 0] }, positions: [[5, 12]], kind: "simple", standard: "iso", size: "M4", fit: "normal", diameter: 4.5, throughAll: true, depth: 10, ...extra }) as Feature;
  const { eng, r } = build([...plate(), flange(), hole("h")]);
  assert.deepEqual(r.errors, {});
  const flat = eng.flatPattern();
  const c = flat.prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle");
  assert.equal(c.length, 1);
  near(c[0].r, 2.25);
  // Flat: plate from -40, the panel to 36, the strip, then the flange straight from z = 4; shifted so the sheet starts at 0.
  near(c[0].c[0], 76 + quarter + (12 - 4));
  near(c[0].c[1], 25);
  eng.dispose();
  const cb = build([...plate(), flange(), hole("h", { kind: "counterbore", cboreDia: 8, cboreDepth: 1 })]);
  assert.deepEqual(cb.r.errors, {});
  const cf = cb.eng.flatPattern().prims.filter((p): p is Extract<Prim, { t: "circle" }> => p.t === "circle");
  assert.equal(cf.length, 1);
  near(cf[0].r, 2.25);
  cb.eng.dispose();
});

test("a cut square to a panel through the sheet enters the flat; a slanted cut makes the flat pattern refuse", () => {
  const square = build([...plate(), flange(), sketch([{ type: "circle", x: 10, y: 5, r: 3 }], "XY", "q"), { id: "xc", type: "extrude", name: "Cut 1", sketch: "q", distance: 2, op: "cut", throughAll: true, symmetric: true } as Feature]);
  assert.deepEqual(square.r.errors, {});
  assert.equal(square.eng.flatPattern().prims.filter((p) => p.t === "circle").length, 1);
  square.eng.dispose();
  // A cut from the side runs along the plate, not through it.
  const side = build([...plate(), flange(), sketch([{ type: "rect", x: 0, y: 1, w: 10, h: 1 }], "XZ", "w"), { id: "sc", type: "extrude", name: "Cut 1", sketch: "w", distance: 5, op: "cut", throughAll: true, symmetric: true } as Feature]);
  assert.deepEqual(side.r.errors, {});
  assert.throws(() => side.eng.flatPattern(), /cannot follow Cut 1/);
  assert.throws(() => side.eng.flatResult(), /cannot follow Cut 1/);
  side.eng.dispose();
  // A blind cut that leaves the far face is not through the sheet.
  const blind = build([...plate(), sketch([{ type: "circle", x: 0, y: 0, r: 3 }], "XY", "b"), { id: "bc", type: "extrude", name: "Pocket", sketch: "b", distance: 0.5, op: "cut" } as Feature]);
  assert.throws(() => blind.eng.flatPattern(), /cannot follow Pocket/);
  blind.eng.dispose();
});

test("a corner where two flanges meet: both stop short of the corner, with a relief in the panel", () => {
  // The first flange took the strip x = 36 to 40 from the edge, so the edge left to the second is 76 long.
  const second = flange({ id: "ef2", name: "Edge Flange 2", edge: edge([-2, 20, 2], [1, 0, 0], 76) });
  const corner = (o: object = {}): Feature => ({ id: "co", type: "corner", name: "Corner 1", a: "ef", b: "ef2", relief: "rect", close: "gap", gap: 1, ...o }) as Feature;
  // The second flange ends where the first begins (4 from the corner of the panel); the gap of 1 trims 1 more. The first
  // is shortened by the bend zone of the second (4) and the gap (1). A square relief of 2 at the corner of the bend lines.
  const { eng, r } = build([...plate(), flange(), second, corner()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  near(r.volume, (2756 + 110 * quarter + 16 * 110) * 2, 1e-5);
  assert.equal(eng.flatPattern().bends.length, 2);
  eng.dispose();
  // A tear takes no relief; with overlap only the second flange stops short.
  const tear = build([...plate(), flange(), second, corner({ relief: "tear" })]);
  near(tear.r.volume, (2760 + 110 * quarter + 16 * 110) * 2, 1e-5);
  tear.eng.dispose();
  const over = build([...plate(), flange(), second, corner({ close: "overlap", relief: "tear" })]);
  assert.deepEqual(over.r.errors, {});
  // A: 40 long (to the corner), B: 75 long.
  near(over.r.volume, (3200 - 4 * 40 - 4 * 75 + (quarter + 16) * 115) * 2, 1e-5);
  over.eng.dispose();
  // Flanges on opposite edges do not meet.
  const opposite = flange({ id: "ef3", name: "Edge Flange 3", edge: edge([-40, 0, 2], [0, 1, 0], 40) });
  const bad = build([...plate(), flange(), opposite, corner({ b: "ef3" })]);
  assert.match(bad.r.errors.co, /parallel edges/);
  bad.eng.dispose();
});

test("a closed corner runs both flanges on until they meet, as a miter flange along the two edges does", () => {
  const second = (o: object = {}): Feature => flange({ id: "ef2", name: "Edge Flange 2", edge: edge([-2, 20, 2], [1, 0, 0], 76), ...o });
  const corner = (o: object = {}): Feature => ({ id: "co", type: "corner", name: "Corner 1", a: "ef", b: "ef2", relief: "tear", close: "closed", gap: 0, ...o }) as Feature;
  const ref = build([...plate(), miter()]);
  assert.deepEqual(ref.r.errors, {});
  const { eng, r } = build([...plate(), flange(), second(), corner()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  near(r.volume, ref.r.volume, 1e-6);
  near(r.bbox!.max[0], 40);
  near(r.bbox!.max[1], 20);
  // The flat holds the same seam as the miter flange's.
  const flatVolume = (e: Engine): number => {
    const flat = (e as any).buildSheetSolid((e as any).cache.at(-1).model, "x", true);
    const v = R.measureVolume(flat.shape);
    flat.shape.delete?.();
    return v;
  };
  near(flatVolume(eng), flatVolume(ref.eng), 1e-6);
  eng.dispose();
  // A second flange that stops 10 short of the corner, with a bend relief there: the corner runs it on and fills the relief in.
  const short = build([...plate(), flange(), second({ start: 10 }), corner()]);
  assert.deepEqual(short.r.errors, {});
  near(short.r.volume, ref.r.volume, 1e-6);
  short.eng.dispose();
  // A gap parts the two mitered ends: each flange loses a slab gap/2 thick at its end.
  const gap = build([...plate(), flange(), second(), corner({ gap: 1 })]);
  assert.deepEqual(gap.r.errors, {});
  assert.ok(gap.r.volume < ref.r.volume - 1);
  gap.eng.dispose();
  ref.eng.dispose();
});

test("the sheet check: shop limits only where set, overlaps in the flat, and flanges that fold into the part", async () => {
  const hole = sketch([{ type: "circle", x: 33, y: 0, r: 1.5 }], "XY", "h");
  const cut: Feature = { id: "sc", type: "sheetcut", name: "Sheet Cut 1", sketch: "h" };
  // No limits set: the Protolabs values apply. A flange 16 long and a hole at the middle of the plate pass.
  const middle = sketch([{ type: "circle", x: 0, y: 0, r: 1.5 }], "XY", "h");
  const quiet = build([...plate(), flange(), middle, cut]);
  assert.deepEqual(quiet.eng.sheetCheck(), []);
  quiet.eng.dispose();
  // The same hole 1.5 mm from the bend tangent line fails the default of k t + r (2 mm plate, r 2: 2.75 x 2 + 2 = 7.5 mm for an unknown material).
  const near = build([...plate(), flange(), hole, cut]);
  assert.match(near.eng.sheetCheck().join(" | "), /1\.5 mm from the bend of Edge Flange 1, less than 7\.5 mm/);
  assert.match(near.eng.sheetCheck("Aluminum 6061-T6").join(" | "), /less than 7 mm/);
  near.eng.dispose();
  // A hole narrower than the thickness, and a hole too close to the edge of the sheet (3.175 mm for a 2 mm sheet).
  const tiny = build([...plate(), sketch([{ type: "circle", x: 0, y: 0, r: 0.8 }, { type: "circle", x: -37, y: 0, r: 1.5 }], "XY", "h"), cut]);
  const tinyIssues = tiny.eng.sheetCheck().join(" | ");
  assert.match(tinyIssues, /1\.6 mm across, narrower than 2 mm/);
  assert.match(tinyIssues, /1\.5 mm from the edge of the sheet, less than 3\.18 mm/);
  tiny.eng.dispose();
  // Limits: the flange is 16 long past its bend; the hole edge is 1.5 mm from the bend.
  const limited = build([sketch([{ type: "rect", x: 0, y: 0, w: 80, h: 40 }]), sheet({ limits: { minFlange: 20, holeToBend: 5 } }), flange(), hole, cut]);
  const issues = limited.eng.sheetCheck();
  assert.equal(issues.length, 2, issues.join(" | "));
  assert.match(issues.join(" "), /Edge Flange 1 is 16 mm long/);
  assert.match(issues.join(" "), /1\.5 mm from the bend/);
  limited.eng.dispose();
  // A flange that folds back at 175 degrees from the far edge runs into the wall of the first flange.
  const far = flange({ id: "ef2", name: "Edge Flange 2", edge: edge([-40, 0, 2], [0, 1, 0], 40), angle: 175, length: 200, position: "bend" });
  const crowded = build([...plate(), flange(), far]);
  assert.deepEqual(crowded.r.errors, {});
  assert.match(crowded.eng.sheetCheck().join(" | "), /folds into the part/);
  crowded.eng.dispose();
  // Two parts that overlap in the flat: a panel put over the flange.
  const { checkModel } = await import("../src/sheetcheck.ts");
  const ok = build([...plate(), flange()]);
  const model = structuredClone((ok.eng as any).cache.at(-1).model);
  assert.deepEqual(checkModel(model, {}, (id: string) => id), []);
  model.panels.push({ id: "x.w9", shapes: [{ type: "rect", x: 60, y: 0, w: 10, h: 10 }], clips: [] });
  assert.match(checkModel(model, {}, (id: string) => id).map((q) => q.text).join(" "), /overlap in the flat/);
  ok.eng.dispose();
});

test("a jog carries the part beyond a line the offset up, with two bends", () => {
  const line = chain([[0, -30], [0, 30]]);
  const { eng, r } = build([...plate(), sketch([line], "XY", "l"), { id: "jg", type: "jog", name: "Jog 1", sketch: "l", angle: 90, side: -1, offset: 10 } as Feature]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  near(r.volume, 80 * 40 * 2, 1e-6);
  near(r.bbox!.max[2], 12);
  assert.equal(eng.flatPattern().bends.length, 2);
  eng.dispose();
  // The two bends need 6 mm of rise in themselves.
  const small = build([...plate(), sketch([line], "XY", "l"), { id: "jg", type: "jog", name: "Jog 1", sketch: "l", angle: 90, side: -1, offset: 5 } as Feature]);
  assert.match(small.r.errors.jg, /must be more than 6 mm/);
  small.eng.dispose();
});

test("a closed hem folds the edge back flat; an open hem has a bend radius of half the gap", () => {
  const hem = (o: object = {}): Feature => ({ id: "hm", type: "hem", name: "Hem 1", edge: edge([40, 0, 2], [0, 1, 0], 40), kind: "closed", length: 8, gap: 1, ...o }) as Feature;
  const closed = build([...plate(), hem()]);
  assert.deepEqual(closed.r.errors, {});
  assert.ok(closed.r.valid);
  // Bend radius 0.2 (a tenth of the thickness): the bend starts r + t = 2.2 in from the end.
  const len = Math.PI * (0.2 + 0.5 * 2);
  near(closed.r.volume, 40 * (77.8 + len + 8) * 2, 1e-5);
  const flat = closed.eng.flatPattern();
  assert.deepEqual(flat.bends, [{ angle: 180, up: true, r: 0.2 }]);
  closed.eng.dispose();
  const open = build([...plate(), hem({ kind: "open", gap: 2 })]);
  assert.deepEqual(open.r.errors, {});
  assert.deepEqual(open.eng.flatPattern().bends, [{ angle: 180, up: true, r: 1 }]);
  open.eng.dispose();
});

test("the flat pattern as a view of the part drawing: the outline, the bend lines with their notes, the sizes for reference, and FLAT PATTERN with its scale and the thickness", async () => {
  const { drawingSheet } = await import("../src/drawing.ts");
  const { inventoryOf } = await import("../src/drawcheck.ts");
  const { eng } = build([...plate(), flange()]);
  const fp = eng.flatPattern();
  const body = eng.shownBody;
  const inv = inventoryOf(body, () => eng.recognizeHoles(), eng.texts);
  const draw = (settings = {}) => drawingSheet(body, { name: "tray", flat: fp }, settings, inv);
  const sheet = draw();
  assert.equal(sheet.flat?.shown, true);
  const ks = sheet.flat!.scale!;
  const flat = sheet.prims.filter((p) => (p as { grp?: string }).grp === "flat");
  const texts = flat.flatMap((p) => (p.t === "text" ? [p.s] : []));
  for (const want of ["FLAT PATTERN", `SCALE ${sheet.flat!.scale! >= 1 ? `${Number(ks.toPrecision(3))}:1` : `1:${Number((1 / ks).toPrecision(3))}`}`, "THICKNESS 2", "UP 90° R2"]) assert.ok(texts.includes(want), `${want} in ${texts.join("|")}`);
  // The outline at the scale of the view, the bend line dashed across it.
  const xs = flat.filter((p) => p.layer === "VISIBLE" && p.t === "line").flatMap((p) => (p.t === "line" ? [p.a[0], p.b[0]] : []));
  near(Math.max(...xs) - Math.min(...xs), fp.w * ks, 1e-9);
  assert.ok(flat.filter((p) => p.layer === "CENTER").length > 3, "the bend line, dashed");
  // The overall sizes and the place of the bend line, for reference.
  const dims = sheet.dims.filter((d) => d.key.startsWith("flat:"));
  assert.deepEqual(dims.map((d) => d.key).sort(), ["flat:h", "flat:w", "flat:x1"]);
  assert.ok(dims.every((d) => /^\(.*\)$/.test(d.text)), dims.map((d) => d.text).join(" "));
  // A size hidden by hand is listed with the hidden dimensions; the view hidden leaves the sheet.
  const less = draw({ overrides: { "flat:w": { hidden: true } } });
  assert.ok(!less.dims.some((d) => d.key === "flat:w") && less.hiddenDims.some((d) => d.key === "flat:w"));
  const none = draw({ flat: { hidden: true } });
  assert.equal(none.flat?.shown, false);
  assert.ok(!none.prims.some((p) => (p as { grp?: string }).grp === "flat"));
  // A scale set by hand, and a sheet of its own.
  assert.equal(draw({ flat: { scale: 0.5 } }).flat?.scale, 0.5);
  // A note longer than its bend line at the scale of the view goes on past the end of the line, outside the outline.
  const noteOf = (sh: ReturnType<typeof draw>) => sh.prims.find((p) => p.t === "text" && p.s === "UP 90° R2")!;
  const topOf = (sh: ReturnType<typeof draw>) => Math.max(...sh.prims.filter((p) => (p as { grp?: string }).grp === "flat" && p.layer === "VISIBLE" && p.t === "line").flatMap((p) => (p.t === "line" ? [p.a[1], p.b[1]] : [])));
  const inside = noteOf(sheet);
  assert.ok(inside.t === "text" && inside.align === "c" && inside.p[1] < topOf(sheet));
  const small = draw({ flat: { scale: 0.25 } });
  const out = noteOf(small);
  assert.ok(out.t === "text" && out.align === "l" && out.p[1] > topOf(small), JSON.stringify(out));
  const two = draw({ sheetCount: 2, flat: { sheet: 2 } });
  assert.equal(two.flat?.sheet, 2);
  assert.ok(two.more?.[0].prims.some((p) => (p as { grp?: string }).grp === "flat") && !two.prims.some((p) => (p as { grp?: string }).grp === "flat"));
  // A part with no flat pattern says why.
  const why = drawingSheet(body, { name: "tray", flatError: "The flat pattern cannot follow Cut 1" }, undefined, inv);
  assert.deepEqual(why.flat, { shown: false, error: "The flat pattern cannot follow Cut 1" });
  eng.dispose();
});

test("the Protolabs table: k by thickness and material class, between rows the larger k, unknown material the largest", async () => {
  const { kFactor, materialClass, protolabsReach, protolabsEdge } = await import("../src/sheetlimits.ts");
  const mm = (inch: number) => inch * 25.4;
  assert.equal(materialClass("Aluminum 6061-T6"), "aluminum");
  assert.equal(materialClass("Copper C110"), "aluminum");
  assert.equal(materialClass("Brass 360"), "aluminum");
  assert.equal(materialClass("Steel 1018"), "steel");
  assert.equal(materialClass("Stainless 304"), "stainless");
  assert.equal(materialClass("Titanium Grade 2 (CP)"), undefined);
  assert.equal(materialClass(undefined), undefined);
  // In a row.
  assert.equal(kFactor(mm(0.03), "Aluminum 6061-T6"), 3.0);
  assert.equal(kFactor(mm(0.03), "Steel 1018"), 3.5);
  assert.equal(kFactor(mm(0.075), "Stainless 304"), 2.75);
  assert.equal(kFactor(mm(0.125), "Steel 1018"), 2.5);
  assert.equal(kFactor(mm(0.2), "Stainless 304"), 4.0);
  // Below the first row and above the last.
  assert.equal(kFactor(mm(0.01), "Steel 1018"), 3.5);
  assert.equal(kFactor(mm(0.5), "Aluminum 6061-T6"), 3.0);
  // Between rows: the larger of the two neighbors. Aluminum .055 in is between 3.0 and 2.5; .095 between 2.5 and 2.5; .15 between 2.5 and 3.0.
  assert.equal(kFactor(mm(0.055), "Aluminum 6061-T6"), 3.0);
  assert.equal(kFactor(mm(0.095), "Aluminum 6061-T6"), 2.5);
  assert.equal(kFactor(mm(0.15), "Aluminum 6061-T6"), 3.0);
  assert.equal(kFactor(mm(0.15), "Stainless 304"), 4.0);
  // Unknown material or none: the largest k of the row.
  assert.equal(kFactor(mm(0.03)), 3.5);
  assert.equal(kFactor(mm(0.075), "Titanium Grade 2 (CP)"), 2.75);
  assert.equal(kFactor(mm(0.2)), 4.0);
  assert.equal(kFactor(mm(0.055)), 3.5);
  // The reach and the edge distance.
  near(protolabsReach(2, 2, "Aluminum 6061-T6"), 7);
  near(protolabsReach(2, 2), 7.5);
  assert.equal(protolabsEdge(0.914), 1.574);
  assert.equal(protolabsEdge(1), 3.175);
});

const miter = (o: Partial<Extract<Feature, { type: "miterflange" }>> = {}): Feature => ({
  id: "mf",
  type: "miterflange",
  name: "Miter Flange 1",
  edges: [edge([40, 0, 2], [0, 1, 0], 40), edge([0, 20, 2], [1, 0, 0], 80)],
  angle: 90,
  length: 20,
  position: "inside",
  ...o,
});

test("a miter flange along two edges: the walls meet at the corner, the flat holds the seam", () => {
  const { eng, r } = build([...plate(), miter()]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  // The outer faces of the walls are flush with the ends of the plate, and the two walls meet at the corner (40, 20).
  near(r.bbox!.max[0], 40);
  near(r.bbox!.max[1], 20);
  near(r.bbox!.max[2], 20);
  // Hand count of the flat, in mm^2: the plate (80 x 40) less the two bands, 4 deep inside the plate (464, overlapping in a 4 x 4 square); the walls, 16 long, at the
  // neutral surface 1 mm in from each end of the plate: 39 and 79 long; the strips 40 + o(z) and 80 + o(z) long with o(z) = 3 sin(z/3) - 4.
  const strip = (len: number) => len * quarter + 9 - 4 * quarter;
  const area = 3200 - 464 + 16 * 39 + 16 * 79 + strip(40) + strip(80);
  const model = (eng as any).cache.at(-1).model;
  const flat = (eng as any).buildSheetSolid(model, "x", true);
  near(R.measureVolume(flat.shape), area * 2, 2e-4);
  flat.shape.delete?.();
  // The folded solid has the same volume to the order of the bevel of the miter.
  near(r.volume, area * 2, 2e-3);
  assert.deepEqual(eng.sheetCheck(), []);
  // Two bends in the flat, each a line with its end at the seam.
  assert.equal(eng.flatPatternModel().bends.length, 2);
  eng.dispose();
});

test("a miter flange round a closed outline, and at another angle", () => {
  const four = [edge([40, 0, 2], [0, 1, 0], 40), edge([0, 20, 2], [1, 0, 0], 80), edge([-40, 0, 2], [0, 1, 0], 40), edge([0, -20, 2], [1, 0, 0], 80)];
  const box = build([...plate(), miter({ edges: four })]);
  assert.deepEqual(box.r.errors, {});
  assert.ok(box.r.valid);
  assert.equal(checkMesh(box.r.mesh!).openEdges, 0);
  near(box.r.bbox!.max[0], 40);
  near(box.r.bbox!.min[1], -20);
  assert.deepEqual(box.eng.sheetCheck(), []);
  const model = (box.eng as any).cache.at(-1).model;
  const flat = (box.eng as any).buildSheetSolid(model, "x", true);
  near(box.r.volume, R.measureVolume(flat.shape), 3e-3);
  flat.shape.delete?.();
  box.eng.dispose();
  // A flange that leans: the seam in the wall is slanted.
  const lean = build([...plate(), miter({ angle: 60, length: 30 })]);
  assert.deepEqual(lean.r.errors, {});
  assert.ok(lean.r.valid);
  assert.equal(checkMesh(lean.r.mesh!).openEdges, 0);
  const lm = (lean.eng as any).cache.at(-1).model;
  const lflat = (lean.eng as any).buildSheetSolid(lm, "x", true);
  near(lean.r.volume, R.measureVolume(lflat.shape), 6e-3);
  lflat.shape.delete?.();
  assert.deepEqual(lean.eng.sheetCheck(), []);
  lean.eng.dispose();
  // Edges picked in any order make the same flange.
  const shuffled = build([...plate(), miter({ edges: [four[2], four[0], four[3], four[1]] })]);
  assert.deepEqual(shuffled.r.errors, {});
  near(shuffled.r.volume, box.r.volume, 1e-9);
  shuffled.eng.dispose();
  const reversed = build([...plate(), miter({ edges: [four[1], four[0]] })]);
  const forward = build([...plate(), miter()]);
  assert.deepEqual(reversed.r.errors, {});
  near(reversed.r.volume, forward.r.volume, 1e-9);
  reversed.eng.dispose();
  forward.eng.dispose();
  // Edges that do not make one chain.
  const apart = build([...plate(), miter({ edges: [four[0], four[2]] })]);
  assert.match(apart.r.errors.mf, /not one chain/);
  apart.eng.dispose();
});

test("a miter flange at a reflex corner is refused: the flat shapes of the two flanges would overlap", () => {
  const L = sketch([{ type: "poly", pts: [[-30, -30], [30, -30], [30, 0], [0, 0], [0, 30], [-30, 30]] }]);
  const edges = [edge([15, 0, 2], [-1, 0, 0], 30), edge([0, 15, 2], [0, 1, 0], 30)];
  const { eng, r } = build([L, sheet(), miter({ edges })]);
  assert.match(r.errors.mf, /reflex corner/);
  eng.dispose();
});
