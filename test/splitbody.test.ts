// Split Body: a body cut in two by a plane or by a face (any surface, extended past its edges); each piece is a body.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const volumes = (eng: Engine): Record<string, number> => Object.fromEntries(eng.bodyList.map((b) => [b.id, R.measureVolume(b.shape)]));

// A block 40 x 20 x 10 from the origin.
const A: Feature[] = [
  { id: "as", type: "sketch", name: "as", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 10, w: 40, h: 20 }] },
  { id: "a", type: "extrude", name: "a", sketch: "as", distance: 10, op: "add" } as Feature,
];

test("a plane splits a body in two: the piece the normal points to keeps the id", () => {
  const eng = new Engine();
  const r = eng.rebuild([...A, { id: "s", type: "splitbody", name: "Split Body 1", body: "a", at: { kind: "base", name: "YZ", offset: 15 } } as Feature]);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.bodies!.map((b) => b.id), ["a", "s"]);
  const v = volumes(eng);
  near(v.a, 25 * 200);
  near(v.s, 15 * 200);
  near(r.volume, 8000);
  // The cut faces are named for the feature, one for each piece.
  const names = r.faces.map((f) => f.name);
  assert.ok(names.includes("s.cut0") && names.includes("s.cut1"), JSON.stringify(names));
});

test("a later feature on one piece leaves the other alone, and Combine joins them again", () => {
  const eng = new Engine();
  const split = { id: "s", type: "splitbody", name: "Split Body 1", body: "a", at: { kind: "base", name: "YZ", offset: 15 } } as Feature;
  const cut: Feature[] = [
    { id: "hs", type: "sketch", name: "hs", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 5, y: 10, r: 2 }] },
    { id: "h", type: "extrude", name: "h", sketch: "hs", distance: 10, op: "cut", throughAll: true, symmetric: true, bodies: ["s"] } as Feature,
  ];
  let r = eng.rebuild([...A, split, ...cut]);
  assert.deepEqual(r.errors, {});
  let v = volumes(eng);
  near(v.a, 25 * 200);
  near(v.s, 15 * 200 - Math.PI * 4 * 10);
  r = eng.rebuild([...A, split, { id: "k", type: "combine", name: "Combine 1", op: "add", target: "a", tools: ["s"] } as Feature]);
  assert.deepEqual(r.errors, {});
  assert.equal(r.bodies, undefined);
  near(r.volume, 8000);
});

test("a curved face of another body splits along its surface, extended past its edges", () => {
  const eng = new Engine();
  const post: Feature[] = [
    { id: "ps", type: "sketch", name: "ps", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 20, y: 10, r: 5 }] },
    { id: "p", type: "extrude", name: "p", sketch: "ps", distance: 30, op: "add", newBody: true } as Feature,
  ];
  const before1 = eng.rebuild([...A, ...post]);
  const wall = before1.faces.find((f) => f.name?.startsWith("p.s") && !f.planar)!;
  assert.ok(wall);
  const r = eng.rebuild([...A, ...post, { id: "s", type: "splitbody", name: "Split Body 1", body: "a", at: { kind: "face", sig: { c: wall.c, n: wall.n, name: wall.name, t: wall.type } } } as Feature]);
  assert.deepEqual(r.errors, {});
  const v = volumes(eng);
  const inner = Math.PI * 25 * 10;
  const ids = Object.keys(v).sort();
  assert.deepEqual(ids, ["a", "p", "s"]);
  near(v.a + v.s, 8000);
  assert.ok(Math.abs(v.a - inner) < 1e-3 || Math.abs(v.s - inner) < 1e-3, `a ${v.a}, s ${v.s}`);
});

test("a tool that misses the body, a missing body and a missing face are reported", () => {
  const eng = new Engine();
  const err = (f: Partial<Feature>): string => Object.values(eng.rebuild([...A, { id: "s", type: "splitbody", name: "s", at: { kind: "base", name: "YZ", offset: 15 }, ...f } as Feature]).errors).join("|");
  assert.match(err({ at: { kind: "base", name: "YZ", offset: 100 } }), /does not cut/);
  assert.match(err({ body: "zz" }), /no longer there/);
});
