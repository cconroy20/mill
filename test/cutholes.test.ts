// Cuts of circles made into Hole features (src/cutholes.ts): which cuts become holes, the part kept face for face,
// and the cuts that stay cuts.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { FaceSig, Feature, Frame, HoleFeature, SketchFeature } from "../src/model.ts";
import { add, baseFrame, faceFrame } from "../src/model.ts";
import { applyCutHoles, identifyHoles, planCutHoles, sameSolid } from "../src/cutholes.ts";
import { defaultHole, holeCallout, holeVolume } from "../src/holes.ts";

before(async () => {
  await initKernel();
});

const TOP: FaceSig = { c: [0, 0, 20], n: [0, 0, 1] };
const frameOf = (sk: SketchFeature): Frame | null =>
  sk.plane.kind === "face" ? faceFrame(sk.plane.sig) : sk.plane.kind === "base" ? baseFrame(sk.plane.name, sk.plane.offset ?? 0) : null;

/** A 60 x 40 x 20 block, bottom at z = 0, with cuts of circles. */
const part = (): Feature[] => [
  { id: "s1", type: "sketch", name: "s1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e1", type: "extrude", name: "Base", sketch: "s1", distance: 20, op: "add" },
  // Two M4 clearance holes and an M4 tap drill, 8 deep, from the top face.
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "face", sig: TOP }, profiles: [{ type: "circle", x: -20, y: 10, r: 2.25 }, { type: "circle", x: 0, y: -8, r: 2.25 }, { type: "circle", x: 22, y: 5, r: 1.65 }] },
  { id: "c2", type: "extrude", name: "Cut 2", sketch: "s2", distance: 8, op: "cut" },
  // From the plane of the bottom face up through the block.
  { id: "s3", type: "sketch", name: "s3", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 15, y: -10, r: 3 }] },
  { id: "c3", type: "extrude", name: "Cut 3", sketch: "s3", distance: 1, op: "cut", flip: true, throughAll: true },
  // A ring: a groove, not a hole.
  { id: "s4", type: "sketch", name: "s4", plane: { kind: "face", sig: TOP }, profiles: [{ type: "circle", x: -15, y: -10, r: 5 }, { type: "circle", x: -15, y: -10, r: 3 }] },
  { id: "c4", type: "extrude", name: "Cut 4", sketch: "s4", distance: 3, op: "cut" },
];

const holesOf = (list: Feature[]) => list.filter((g): g is HoleFeature => g.type === "hole");

test("the cuts of separate circles become holes; a ring and a circle wider than any clearance hole stay cuts", () => {
  const list = part();
  list.push(
    { id: "s5", type: "sketch", name: "s5", plane: { kind: "face", sig: { c: [0, 0, 0], n: [0, 0, -1] } }, profiles: [{ type: "circle", x: 0, y: 0, r: 14 }] },
    { id: "c5", type: "extrude", name: "Cut 5", sketch: "s5", distance: 2, op: "cut" },
  );
  const skipped: { cut: string; why: string }[] = [];
  const plans = planCutHoles(list, frameOf, false, skipped);
  assert.deepEqual(plans.map((p) => p.cut), ["c2", "c3"]);
  assert.deepEqual(skipped, [{ cut: "c4", why: "overlap" }, { cut: "c5", why: "wide" }]);
  // One Hole for each diameter: the two clearance holes of an M4 screw, and the tap drill, which keeps its diameter.
  const [clear, tap] = plans[0].holes;
  assert.deepEqual([clear.diameter, clear.size, clear.fit, clear.custom, clear.positions], [4.5, "M4", "normal", undefined, [[-20, 10], [0, -8]]]);
  assert.deepEqual([tap.diameter, tap.size, tap.custom, tap.positions], [3.3, "M4", true, [[22, 5]]]);
  for (const h of plans[0].holes) assert.deepEqual([h.face, h.fromPlane, h.throughAll, h.depth, h.flatBottom], [TOP, undefined, false, 8, true]);
  // The cut from a plane: the hole starts on the plane and runs against its outward normal, which faces down.
  const [through] = plans[1].holes;
  assert.deepEqual([through.face.n, through.fromPlane, through.throughAll, through.flatBottom, through.positions], [[0, 0, -1], true, true, undefined, [[15, 10]]]);
});

test("the holes rebuild the part face for face, in the place of the cuts and their profiles", async () => {
  const eng = new Engine();
  const list = part();
  const r0 = eng.rebuild(list);
  assert.deepEqual(r0.errors, {});
  const out = await identifyHoles(list, r0, frameOf, async (l) => eng.rebuild(l));
  assert.deepEqual(out.made.map((m) => m.cut), ["c2", "c3"]);
  assert.deepEqual(out.kept, []);
  assert.deepEqual(out.list.map((g) => g.name), ["s1", "Base", "Hole 1", "Hole 2", "Hole 3", "s4", "Cut 4"]);
  assert.deepEqual(out.result.errors, {});
  assert.ok(sameSolid(r0, out.result));
  assert.equal(list.length, 8, "the list given is not changed");
  eng.dispose();
});

test("a hole that lands elsewhere fails the face match although the volume is the same, and its cut stays a cut", async () => {
  const eng = new Engine();
  const list = part();
  const r0 = eng.rebuild(list);
  const plans = planCutHoles(list, frameOf);
  plans[0].holes[0].positions[0][0] += 1;
  const moved = eng.rebuild(applyCutHoles(list, [plans[0]]));
  assert.ok(Math.abs(moved.volume - r0.volume) < 1e-6 * r0.volume);
  assert.ok(!sameSolid(r0, moved));
  // A profile frame 1 mm off: that cut stays a cut, and the other cut still becomes holes.
  const off = (sk: SketchFeature): Frame | null => {
    const f = frameOf(sk);
    return f && sk.id === "s3" ? { ...f, o: add(f.o, [1, 0, 0]) } : f;
  };
  const out = await identifyHoles(list, r0, off, async (l) => eng.rebuild(l));
  assert.deepEqual(out.made.map((m) => m.cut), ["c2"]);
  assert.deepEqual(out.kept, ["c3"]);
  assert.ok(sameSolid(r0, out.result));
  eng.dispose();
});

test("a pattern of a cut repeats its hole; a name of the cut that a hole does not make keeps the cut a cut", async () => {
  const odd = [...part(), { id: "k1", type: "chamfer", name: "Chamfer", distance: 0.5, edges: [{ name: "c2.s0.0|e1.end|e1.s0.1" }] } as unknown as Feature];
  const skipped: { cut: string; why: string }[] = [];
  assert.deepEqual(planCutHoles(odd, frameOf, false, skipped).map((p) => p.cut), ["c3"]);
  assert.deepEqual(skipped.find((s) => s.cut === "c2"), { cut: "c2", why: "names a hole does not make, in chamfer" });
  const eng = new Engine();
  const list: Feature[] = [...part(), { id: "p1", type: "pattern", name: "Pattern", source: "c3", kind: "linear", axis: "y", count: 2, spacing: 15 }];
  const r0 = eng.rebuild(list);
  assert.deepEqual(r0.errors, {});
  const out = await identifyHoles(list, r0, frameOf, async (l) => eng.rebuild(l));
  assert.deepEqual(out.made.map((m) => m.cut), ["c2", "c3"]);
  const hole = holesOf(out.list).find((h) => h.fromPlane)!;
  assert.equal(out.list.find((g) => g.id === "p1")?.type === "pattern" && (out.list.find((g) => g.id === "p1") as { source: string }).source, hole.id);
  assert.ok(sameSolid(r0, out.result));
  eng.dispose();
});

test("a chamfer on the rim of a hole and a profile on the floor of a hole name the faces of the holes", async () => {
  const eng = new Engine();
  const base = part();
  // The ring groove splits the top face in two, so the top face around the hole is e1.end#1.
  const rim = eng.rebuild(base).edges.find((e) => e.name === "c2.s0.0|e1.end#1")!;
  assert.ok(rim, "the rim of the first hole");
  const list: Feature[] = [
    ...base,
    { id: "k1", type: "chamfer", name: "Chamfer", distance: 0.5, edges: [{ m: rim.m, d: rim.d, type: rim.type, len: rim.len, adj: rim.adj, name: rim.name }] },
    // A pilot hole from the floor of the tap drill, the third circle of the cut and the third floor by place.
    { id: "s9", type: "sketch", name: "s9", plane: { kind: "face", sig: { c: [22, 5, 12], n: [0, 0, 1], name: "c2.end#2" } }, profiles: [{ type: "circle", x: 22, y: 5, r: 0.8 }] },
    { id: "c9", type: "extrude", name: "Pilot", sketch: "s9", distance: 2, op: "cut" },
  ];
  const r0 = eng.rebuild(list);
  assert.deepEqual(r0.errors, {});
  const out = await identifyHoles(list, r0, frameOf, async (l) => eng.rebuild(l));
  assert.deepEqual(out.made.map((m) => m.cut).sort(), ["c2", "c3", "c9"]);
  assert.deepEqual(out.kept, []);
  const [clear, tap] = holesOf(out.list);
  const chamfer = out.list.find((g) => g.id === "k1") as unknown as { edges: { name: string }[] };
  assert.equal(chamfer.edges[0].name, `e1.end#1|${clear.id}.h0.1`);
  const pilot = holesOf(out.list).find((h) => h.diameter === 1.6)!;
  assert.equal(pilot.face.name, `${tap.id}.h0.2`);
  assert.deepEqual(out.result.errors, {});
  assert.ok(sameSolid(r0, out.result));
  eng.dispose();
});

test("a blind cut that comes out of the part becomes a through hole; one that passes through two slabs stays blind", async () => {
  const FRONT: FaceSig = { c: [0, -20, 10], n: [0, -1, 0] };
  const list: Feature[] = [
    ...part().slice(0, 2),
    // A slot through the block from the front, which leaves a slab above (z 10 to 20) and one below (z 0 to 5).
    { id: "s6", type: "sketch", name: "s6", plane: { kind: "face", sig: FRONT }, profiles: [{ type: "rect", x: -5, y: 7.5, w: 50, h: 5 }] },
    { id: "c6", type: "extrude", name: "Slot", sketch: "s6", distance: 1, op: "cut", throughAll: true },
    // 25 deep in a block 20 thick, beside the slot: out at the bottom.
    { id: "s7", type: "sketch", name: "s7", plane: { kind: "face", sig: TOP }, profiles: [{ type: "circle", x: 25, y: 10, r: 1.65 }] },
    { id: "c7", type: "extrude", name: "Out", sketch: "s7", distance: 25, op: "cut" },
    // 22 deep over the slot: through both slabs, which a hole up to next would not be.
    { id: "s8", type: "sketch", name: "s8", plane: { kind: "face", sig: TOP }, profiles: [{ type: "circle", x: 0, y: 0, r: 2.25 }] },
    { id: "c8", type: "extrude", name: "Both", sketch: "s8", distance: 22, op: "cut" },
  ];
  const eng = new Engine();
  const r0 = eng.rebuild(list);
  assert.deepEqual(r0.errors, {});
  const out = await identifyHoles(list, r0, frameOf, async (l) => eng.rebuild(l));
  assert.deepEqual(out.made.map((m) => m.cut), ["c7", "c8"]);
  const [a, b] = holesOf(out.list);
  assert.deepEqual([a.throughAll, a.upToNext, a.flatBottom], [true, true, undefined]);
  assert.deepEqual([b.throughAll, b.upToNext, b.flatBottom, b.depth], [false, undefined, true, 22]);
  assert.ok(sameSolid(r0, out.result));
  eng.dispose();
});

test("a blind hole with a flat bottom has no drill point, and its callout says so", () => {
  const h = { id: "h1", type: "hole", name: "Hole 1", face: TOP, positions: [[0, 0], [10, 5]], ...defaultHole("simple", "iso", "M4", "normal"), throughAll: false, depth: 6, flatBottom: true } as HoleFeature;
  assert.ok(Math.abs(holeVolume(h, 99) - Math.PI * 2.25 ** 2 * 6) < 1e-9);
  assert.deepEqual(holeCallout(h), ["Ø4.5 ↧ 6 FLAT BTM"]);
  const eng = new Engine();
  const r = eng.rebuild([...part().slice(0, 2), h]);
  assert.deepEqual(r.errors, {});
  assert.ok(Math.abs(r.volume - (48000 - 2 * Math.PI * 2.25 ** 2 * 6)) < 1e-6 * 48000);
  eng.dispose();
});
