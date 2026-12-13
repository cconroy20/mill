// Threads: a cosmetic thread leaves the solid alone and reaches the drawing; a modeled thread cuts a helical groove.
// Run with: node --test test/threads.test.ts
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, FaceMeta } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { FaceSig, Feature } from "../src/model.ts";
import { THREAD_GROUPS, defaultThreadClass, nearestThread, threadCallout, threadGrooveArea, threadNotes } from "../src/threads.ts";
import { threadSpec } from "../src/holes.ts";
import { drawingSheet } from "../src/drawing.ts";
import type { Prim } from "../src/dxf.ts";
import { SYSTEM, runAssist } from "../src/assist.ts";
import type { PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const fsig = (f: FaceMeta): FaceSig => ({ c: f.c, n: f.n, name: f.name, ...(f.planar ? {} : { t: f.type }) });
// A shaft 6 mm across and 20 mm long along z, standing on the XY plane.
const shaft = (r = 3, len = 20): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: len, op: "add" },
];
// A block with a bore 6 mm across, 12 mm deep.
const bored = (): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 12 }, profiles: [{ type: "circle", x: 0, y: 0, r: 2.5 }] },
  { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 12, op: "cut", throughAll: true },
];
const round = (r: BuildResult): FaceMeta => r.faces.find((f) => f.axis)!;
const thread = (face: FaceMeta, more: object = {}): Feature => ({ id: "th", type: "thread", name: "Thread 1", face: fsig(face), thread: "M6x1", length: 15, ...more }) as Feature;
function healthy(r: BuildResult): void {
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid, "valid solid");
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
}

test("the thread tables: series, designations the drawing reads, classes", () => {
  assert.deepEqual(THREAD_GROUPS.map((g) => g.id), ["metric", "metricfine", "unc", "unf"]);
  for (const g of THREAD_GROUPS) {
    assert.ok(g.names.length > 5, g.id);
    for (const n of g.names) assert.ok(threadSpec(n), `${n} is read`);
  }
  assert.ok(THREAD_GROUPS[0].names.includes("M6x1") && THREAD_GROUPS[1].names.includes("M10x1.25") && THREAD_GROUPS[2].names.includes("1/4-20 UNC") && THREAD_GROUPS[3].names.includes("1/4-28 UNF"));
  assert.equal(defaultThreadClass("M6x1", true), "6g");
  assert.equal(defaultThreadClass("M6x1", false), "6H");
  assert.equal(defaultThreadClass("1/4-20 UNC", true), "2A");
  assert.equal(threadCallout({ thread: "M6x1", tclass: undefined }, true), "M6X1 - 6G");
  assert.equal(threadCallout({ thread: "1/4-20 UNC", tclass: "3A" }, true), "1/4-20 UNC - 3A");
  assert.equal(threadCallout({ thread: "M6x1", tclass: "" }, true), "M6X1");
  assert.equal(nearestThread(6), "M6x1");
  assert.equal(nearestThread(6.35), "1/4-20 UNC");
});

test("a cosmetic thread leaves the solid alone and reports where it runs", () => {
  const eng = new Engine();
  const plain = eng.rebuild(shaft());
  const r = eng.rebuild([...shaft(), thread(round(plain), { length: 8 })]);
  healthy(r);
  assert.ok(Math.abs(r.volume - plain.volume) < 1e-9, "the solid does not change");
  const g = r.threads!.th;
  assert.ok(g.external);
  assert.ok(Math.abs(g.r - 3) < 1e-9 && Math.abs(g.span - 20) < 1e-6);
  // The thread starts at the top of the shaft and runs 8 mm down.
  assert.ok(Math.abs(g.p0[2] - 20) < 1e-6 && Math.abs(g.p1[2] - 12) < 1e-6, JSON.stringify(g));
  // From the other end, and the whole face at length 0.
  const low = eng.rebuild([...shaft(), thread(round(plain), { length: 8, fromEnd: true })]).threads!.th;
  assert.ok(Math.abs(low.p0[2]) < 1e-6 && Math.abs(low.p1[2] - 8) < 1e-6);
  const full = eng.rebuild([...shaft(), thread(round(plain), { length: 0 })]).threads!.th;
  assert.ok(Math.abs(full.p1[2]) < 1e-6);
  // A thread of another size, a name the program does not read and a flat face are refused, and the part survives.
  const big = eng.rebuild([...shaft(), thread(round(plain), { thread: "M12x1.75" })]);
  assert.match(big.errors.th, /across/);
  assert.match(eng.rebuild([...shaft(), thread(round(plain), { thread: "Q9" })]).errors.th, /not a thread/);
  const flat = plain.faces.find((f) => f.planar)!;
  assert.match(eng.rebuild([...shaft(), thread(flat)]).errors.th, /cylinder/);
  assert.ok(Math.abs(big.volume - plain.volume) < 1e-9);
  eng.dispose();
});

test("a thread in a bore is internal", () => {
  const eng = new Engine();
  const plain = eng.rebuild(bored());
  const r = eng.rebuild([...bored(), thread(round(plain), { thread: "M6x1", length: 8 })]);
  healthy(r);
  assert.equal(r.threads!.th.external, false);
  assert.ok(Math.abs(r.volume - plain.volume) < 1e-9);
  eng.dispose();
});

test("the drawing names the thread and draws its minor diameter", () => {
  const eng = new Engine();
  const plain = eng.rebuild(shaft());
  const r = eng.rebuild([...shaft(), thread(round(plain), { length: 8 })]);
  const feats = [...shaft(), thread(round(plain), { length: 8 })];
  const { holes, threads } = threadNotes(feats, r.threads);
  assert.equal(holes.length, 1);
  assert.deepEqual(holes[0].lines, ["M6X1 - 6G", "LENGTH 8"]);
  assert.equal(threads.length, 1);
  const spec = threadSpec("M6x1")!;
  assert.ok(Math.abs(threads[0].minor - spec.minor) < 1e-9);
  const sheet = drawingSheet(eng.body, { name: "t", date: "x", holes, threads });
  assert.equal(sheet.dims.find((d) => d.key.startsWith("dia:"))?.text, "M6X1 - 6G");
  assert.ok(sheet.prims.some((p) => p.t === "text" && p.s === "LENGTH 8"), "the length is the second line of the callout");
  // The side views have thin lines of the minor diameter, 8 mm long on the sheet scale; the end view a partial circle.
  const s = sheet.scale;
  const lines = sheet.prims.filter((p): p is Extract<Prim, { t: "line" }> => p.t === "line" && p.layer === "DIMENSIONS" && Math.abs(Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) - 8 * s) < 1e-6);
  // The front and right views look across the axis, so each has a pair.
  assert.equal(lines.length, 4, "two thin lines along the thread in each of two views");
  const apart = (p: (typeof lines)[number], q: (typeof lines)[number]) => Math.abs(p.a[0] - q.a[0]) + Math.abs(p.a[1] - q.a[1]);
  for (const l of lines) assert.ok(lines.some((q) => Math.abs(apart(l, q) - spec.minor * s) < 1e-6), "the lines stand a minor diameter apart");
  const arcs = sheet.prims.filter((p) => p.t === "arc" && p.layer === "DIMENSIONS" && Math.abs(p.r - (spec.minor / 2) * s) < 1e-6);
  assert.equal(arcs.length, 1, "the minor diameter in the end view");
  // A suppressed feature draws nothing.
  const none = threadNotes([{ ...feats[2], suppressed: true } as any], r.threads);
  assert.equal(none.holes.length + none.threads.length, 0);
  eng.dispose();
});

test("a modeled thread cuts a groove whose volume follows the profile", () => {
  const spec = threadSpec("M6x1")!;
  const { area, radius } = threadGrooveArea(spec.major, spec.minor, spec.pitch, true);
  const eng = new Engine();
  const plain = eng.rebuild(shaft());
  for (const [left, len] of [[false, 8], [true, 5]] as const) {
    const t0 = performance.now();
    const r = eng.rebuild([...shaft(), thread(round(plain), { modeled: true, length: len, leftHand: left })]);
    const ms = performance.now() - t0;
    healthy(r);
    // Pappus: the groove is a ring of area `area` at the radius of its centroid, once for each pitch of the length.
    // The groove enters through the end of the shaft, which clips it, and stops flat at the length: 7P/16 short of it.
    const expected = (area * 2 * Math.PI * radius * (len - (7 * spec.pitch) / 16)) / spec.pitch;
    const removed = plain.volume - r.volume;
    console.log(`M6x1 x ${len} ${left ? "left" : "right"}: removed ${removed.toFixed(2)} mm3 against ${expected.toFixed(2)}, ${ms.toFixed(0)} ms`);
    assert.ok(Math.abs(removed - expected) < 0.02 * expected, `removed ${removed}, expected ${expected}`);
    // The groove stays between the minor diameter and the major diameter.
    assert.ok(r.bbox!.max[0] <= 3 + 1e-6 && r.bbox!.max[2] - r.bbox!.min[2] > 19.99);
  }
  eng.dispose();
});

test("a modeled thread in a bore adds the groove outside the bore", () => {
  const spec = threadSpec("M6x1")!;
  const { area, radius } = threadGrooveArea(spec.major, spec.minor, spec.pitch, false, 2.5);
  const eng = new Engine();
  const plain = eng.rebuild(bored());
  const r = eng.rebuild([...bored(), thread(round(plain), { modeled: true, length: 8 })]);
  healthy(r);
  const expected = (area * 2 * Math.PI * radius * (8 - (7 * spec.pitch) / 16)) / spec.pitch;
  assert.ok(Math.abs(plain.volume - r.volume - expected) < 0.04 * expected, `cut ${plain.volume - r.volume}, expected ${expected}`);
  eng.dispose();
});

test("the assistant reads a thread feature with a round face selector", async () => {
  assert.match(SYSTEM, /thread: \{"id","name","type":"thread"/);
  assert.match(SYSTEM, /M10x1\.25/);
  const eng = new Engine();
  const doc: PartDocument = { format: "mill-part", version: 1, name: "Pin", units: "mm", features: [] };
  const feats = [...shaft(), { id: "th", name: "Thread", type: "thread", face: { round: true, near: [3, 0, 10] }, thread: "M6x1", length: 8 }];
  const ask = async () => "```json\n" + JSON.stringify({ note: "ok", features: feats }) + "\n```";
  const r = await runAssist("thread the pin", doc, { ask, build: async (f: Feature[]) => eng.rebuild(f) } as any);
  assert.ok(r.ok, r.note);
  const th = r.doc!.features.find((f) => f.type === "thread") as any;
  assert.equal(th.face.t, "CYLINDRE");
  assert.ok(eng.rebuild(r.doc!.features).threads!.th.external);
  // A bad designation is refused.
  const bad = [...shaft(), { id: "th", name: "Thread", type: "thread", face: { round: true }, thread: "Q9", length: 8 }];
  const r2 = await runAssist("thread the pin", doc, { ask: async () => "```json\n" + JSON.stringify({ note: "ok", features: bad }) + "\n```", build: async (f: Feature[]) => eng.rebuild(f) } as any);
  assert.ok(!r2.ok);
  eng.dispose();
});
