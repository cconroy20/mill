// Parts of more than one body: an add with New body, an add that meets no body, an add that joins two bodies, a cut
// kept to one body, Combine (add, cut, common), a mirror of whole bodies, a fillet on the second body, and a move of
// the whole part. A part of one body reports no body list.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { EdgeMeta } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import type { EdgeSig, Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const sig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });

/** A block from (x0, y0, 0) to (x1, y1, h), drawn on XY: a profile and an extrude. */
const block = (id: string, x0: number, y0: number, x1: number, y1: number, h: number, more: Partial<Feature> = {}): Feature[] => [
  { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 }] },
  { id, type: "extrude", name: id, sketch: `${id}s`, distance: h, op: "add", ...more } as Feature,
];

/** A round hole of radius r through everything at (x, y), drawn on XY and cut both ways. */
const hole = (id: string, x: number, y: number, r: number, more: Partial<Feature> = {}): Feature[] => [
  { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x, y, r }] },
  { id, type: "extrude", name: id, sketch: `${id}s`, distance: 10, op: "cut", throughAll: true, symmetric: true, ...more } as Feature,
];

const volumes = (eng: Engine): Record<string, number> => Object.fromEntries(eng.bodyList.map((b) => [b.id, R.measureVolume(b.shape)]));

// Block A is 40 x 20 x 10 at the origin; block B, 40 x 20 x 10, overlaps the right half of A.
const A = block("a", 0, 0, 40, 20, 10);
const B = block("b", 20, 0, 60, 20, 10, { newBody: true });

test("a part of one body lists no bodies", () => {
  const r = new Engine().rebuild(A);
  assert.deepEqual(r.errors, {});
  assert.equal(r.bodies, undefined);
  near(r.volume, 8000);
});

test("an add with New body stays a body of its own where it overlaps the first", () => {
  const eng = new Engine();
  const r = eng.rebuild([...A, ...B]);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.bodies!.map((b) => b.id), ["a", "b"]);
  // Each body keeps all six faces, and the part shows both sets.
  assert.deepEqual(r.bodies!.map((b) => b.faces.length), [6, 6]);
  assert.equal(r.faces.length, 12);
  const v = volumes(eng);
  near(v.a, 8000);
  near(v.b, 8000);
  // The mass of the part counts the overlap once.
  near(r.volume, 12000);
  near(r.bbox!.max[0], 60);
});

test("an add that meets no body starts one, and an add that meets two joins them", () => {
  const eng = new Engine();
  const apart = [...A, ...block("c", 50, 0, 70, 20, 10)];
  const r1 = eng.rebuild(apart);
  assert.deepEqual(r1.errors, {});
  assert.deepEqual(r1.bodies!.map((b) => b.id), ["a", "c"]);
  near(r1.volume, 8000 + 4000);
  const r2 = eng.rebuild([...apart, ...block("d", 30, 0, 60, 20, 10)]);
  assert.deepEqual(r2.errors, {});
  assert.equal(r2.bodies, undefined);
  assert.deepEqual(eng.bodyList.map((b) => b.id), ["a"]);
  near(r2.volume, 70 * 20 * 10);
});

test("a cut kept to one body leaves the other whole", () => {
  const eng = new Engine();
  const area = Math.PI * 9;
  const scoped = eng.rebuild([...A, ...B, ...hole("h", 30, 10, 3, { bodies: ["b"] })]);
  assert.deepEqual(scoped.errors, {});
  const v = volumes(eng);
  near(v.a, 8000);
  near(v.b, 8000 - area * 10);
  // Body A still fills the hole in B, so the part loses nothing.
  near(scoped.volume, 12000);
  const all = eng.rebuild([...A, ...B, ...hole("h", 30, 10, 3)]);
  assert.deepEqual(all.errors, {});
  near(all.volume, 12000 - area * 10);
});

test("a cut that takes a whole body leaves the part one body", () => {
  const eng = new Engine();
  const r = eng.rebuild([...A, ...block("c", 50, 0, 70, 20, 10), ...hole("h", 60, 10, 30, { bodies: ["c"] })]);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(eng.bodyList.map((b) => b.id), ["a"]);
  near(r.volume, 8000);
});

test("Combine adds, cuts and keeps the common part of two bodies", () => {
  const eng = new Engine();
  const combine = (op: "add" | "cut" | "common"): Feature => ({ id: "k", type: "combine", name: "Combine 1", op, target: "a", tools: ["b"] });
  const add = eng.rebuild([...A, ...B, combine("add")]);
  assert.deepEqual(add.errors, {});
  assert.deepEqual(eng.bodyList.map((b) => b.id), ["a"]);
  near(add.volume, 12000);
  const cut = eng.rebuild([...A, ...B, combine("cut")]);
  assert.deepEqual(cut.errors, {});
  near(cut.volume, 4000);
  near(cut.bbox!.max[0], 20);
  const common = eng.rebuild([...A, ...B, combine("common")]);
  assert.deepEqual(common.errors, {});
  near(common.volume, 4000);
  near(common.bbox!.min[0], 20);
  near(common.bbox!.max[0], 40);
  // The faces of the common part keep the names of the blocks they came from.
  assert.ok(common.faces.every((f) => f.name && /^(a|b)\./.test(f.name)), common.faces.map((f) => f.name).join(" "));
  const self = eng.rebuild([...A, ...B, { id: "k", type: "combine", name: "Combine 1", op: "add", target: "a", tools: ["a"] }]);
  assert.match(self.errors.k, /itself/);
});

test("a mirror of a body makes a body of its own", () => {
  const eng = new Engine();
  const r = eng.rebuild([...A, ...block("c", 50, 0, 70, 20, 10), { id: "m", type: "mirror", name: "Mirror 1", plane: "YZ", bodies: ["c"] }]);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.bodies!.map((b) => b.id), ["a", "c", "m:c"]);
  near(r.volume, 8000 + 4000 + 4000);
  near(r.bbox!.min[0], -70);
  // The image faces carry the names of the faces they mirror.
  assert.ok(r.faces.some((f) => f.name?.startsWith("c.") && f.name.endsWith("~m")));
});

test("a fillet on an edge of the second body rounds that body alone", () => {
  const eng = new Engine();
  const base = [...A, ...block("c", 50, 0, 70, 20, 10)];
  const r0 = eng.rebuild(base);
  // The top edge of body C along y at x = 70.
  const edge = r0.edges.find((e) => e.type === "LINE" && Math.abs(e.m[0] - 70) < 1e-9 && Math.abs(e.m[2] - 10) < 1e-9)!;
  assert.ok(edge);
  const r = eng.rebuild([...base, { id: "f", type: "fillet", name: "Fillet 1", radius: 2, edges: [sig(edge)] }]);
  assert.deepEqual(r.errors, {});
  const v = volumes(eng);
  near(v.a, 8000);
  near(v.c, 4000 - (4 - Math.PI) * 20, 1e-5);
});

test("a move and an orient carry every body", () => {
  const eng = new Engine();
  const moved = eng.rebuild([...A, ...block("c", 50, 0, 70, 20, 10), { id: "mv", type: "move", name: "Move 1", dx: 5, dy: 0, dz: 0, angle: 0, axis: "z" } as Feature]);
  assert.deepEqual(moved.errors, {});
  assert.equal(moved.bodies!.length, 2);
  near(moved.bbox!.min[0], 5);
  near(moved.bbox!.max[0], 75);
  const oriented = eng.rebuild([...A, ...block("c", 50, 0, 70, 20, 10), { id: "o", type: "orient", name: "Orient 1", spin: 0 } as Feature]);
  assert.deepEqual(oriented.errors, {});
  assert.equal(oriented.bodies!.length, 2);
  // Centered on the z axis as one part, not body by body.
  near(oriented.bbox!.min[0], -35);
  near(oriented.bbox!.max[0], 35);
  near(oriented.volume, 12000);
});

/** One extrude of two rectangles apart: x 0-10 and x 30-40, y 0-10, 5 high. */
const pair = (id: string, x0: number, h: number, more: Partial<Feature> = {}): Feature[] => [
  { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: x0 + 5, y: 5, w: 10, h: 10 }, { type: "rect", x: x0 + 35, y: 5, w: 10, h: 10 }] },
  { id, type: "extrude", name: id, sketch: `${id}s`, distance: h, op: "add", ...more } as Feature,
];

test("one add of separate solids makes a body of each", () => {
  const eng = new Engine();
  const r = eng.rebuild(pair("p", 0, 5));
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.bodies!.map((b) => b.id), ["p", "p:2"]);
  near(r.volume, 1000);
  const v = volumes(eng);
  near(v.p, 500);
  near(v["p:2"], 500);
});

test("a later add of separate solids joins the body each touches and makes a body of the one that touches none", () => {
  // Block A (x 0-20, 5 high); the pair is 8 high: one rectangle stands on A, the other (x 55-65) apart.
  const eng = new Engine();
  const feats: Feature[] = [
    ...block("a", 0, 0, 20, 10, 5),
    { id: "qs", type: "sketch", name: "qs", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 10, y: 5, w: 10, h: 10 }, { type: "rect", x: 60, y: 5, w: 10, h: 10 }] },
    { id: "q", type: "extrude", name: "q", sketch: "qs", distance: 8, op: "add" } as Feature,
  ];
  const r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  assert.equal(r.bodies!.length, 2);
  const v = volumes(eng);
  const sorted = Object.values(v).sort((x, y) => x - y);
  near(sorted[0], 800);
  near(sorted[1], 1300);
});

test("Delete Bodies removes the picked bodies, or with keep all the others", () => {
  const eng = new Engine();
  const base = [...block("a", 0, 0, 10, 10, 5), ...block("b", 20, 0, 30, 10, 5, { newBody: true }), ...block("c", 40, 0, 50, 10, 5, { newBody: true })];
  let r = eng.rebuild([...base, { id: "d", type: "deletebodies", name: "d", bodies: ["b"] } as Feature]);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.bodies!.map((b) => b.id), ["a", "c"]);
  near(r.volume, 1000);
  r = eng.rebuild([...base, { id: "d", type: "deletebodies", name: "d", bodies: ["b"], keep: true } as Feature]);
  assert.deepEqual(r.errors, {});
  assert.equal(r.bodies, undefined);
  near(r.volume, 500);
  // A later cut sees only the bodies left.
  r = eng.rebuild([...base, { id: "d", type: "deletebodies", name: "d", bodies: ["a", "c"] } as Feature, ...hole("k", 25, 5, 2)]);
  assert.deepEqual(r.errors, {});
  assert.ok(r.volume < 500);
});

test("Delete Bodies reports a missing body, an empty pick and the removal of every body", () => {
  const eng = new Engine();
  const base = [...block("a", 0, 0, 10, 10, 5), ...block("b", 20, 0, 30, 10, 5, { newBody: true })];
  const err = (f: Partial<Feature>): string => Object.values(eng.rebuild([...base, { id: "d", type: "deletebodies", name: "d", ...f } as Feature]).errors).join("|");
  assert.match(err({ bodies: ["zz"] }), /no longer there/);
  assert.match(err({ bodies: [] }), /Pick the bodies/);
  assert.match(err({ bodies: ["a", "b"] }), /at least one body/);
  assert.match(err({ bodies: ["zz"], keep: true } as Partial<Feature>), /no longer there/);
});
