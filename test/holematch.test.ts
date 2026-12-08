// Holes to match the neighbors of a part: a plate on a base with four tapped M4 holes takes four M4 clearance holes
// on its bottom face, at the same places; a base with clearance holes gives tapped holes; a part placed turned and a
// screw through the plate are handled; places where the plate has no material, or already has a hole, are left out.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { roundLines } from "../src/lineup.ts";
import { matchHoles, specFor } from "../src/holematch.ts";
import { axisQuat } from "../src/assembly.ts";
import { defaultHole } from "../src/holes.ts";
import type { Feature, HoleFeature, V2, V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
const box = (w: number, d: number, h: number, id = "b"): Feature[] => [
  { id: `${id}s`, type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: w / 2, y: d / 2, w, h: d }] },
  { id: `${id}e`, type: "extrude", name: "e", sketch: `${id}s`, distance: h, op: "add" },
];
const hole = (kind: "tapped" | "simple", top: number, positions: V2[]): HoleFeature => ({
  id: "h", type: "hole", name: "Hole 1", face: { c: [30, 20, top], n: [0, 0, 1] }, positions, ...defaultHole(kind, "iso", "M4", "normal"),
} as HoleFeature);
const CORNERS: V2[] = [[10, 10], [50, 10], [10, 30], [50, 30]];

function built(features: Feature[]) {
  const r = new Engine().rebuild(features);
  assert.deepEqual(r.errors, {});
  return r;
}

test("a plate on a base with tapped M4 holes takes M4 clearance holes on its bottom face, and the holes line up", () => {
  const base = built([...box(60, 40, 10), hole("tapped", 10, CORNERS)]);
  const plate = box(60, 40, 5, "p");
  const pr = built(plate);
  const at: V3 = [0, 0, 10];
  const found = matchHoles(
    { faces: pr.faces, mesh: pr.mesh!, pos: at, quat: [0, 0, 0, 1], own: roundLines(pr.faces, pr.mesh) },
    [{ id: "base", pos: [0, 0, 0], quat: [0, 0, 0, 1], lines: roundLines(base.faces, base.mesh) }],
  );
  assert.equal(found.length, 1);
  const m = found[0];
  assert.deepEqual(m.spec, { kind: "simple", standard: "iso", size: "M4", fit: "normal" });
  assert.equal(m.face.n[2], -1, "the bottom face of the plate");
  assert.equal(m.positions.length, 4);
  // Built into the plate, the holes stand over the holes of the base.
  const s = m.spec as { kind: "simple"; standard: "iso"; size: string; fit: "normal" };
  const h: HoleFeature = { id: "m", type: "hole", name: "Hole 1", face: m.face, positions: m.positions, ...defaultHole(s.kind, s.standard, s.size, s.fit) } as HoleFeature;
  const done = built([...plate, h]);
  const lines = roundLines(done.faces, done.mesh).filter((l) => l.kind === "hole");
  assert.equal(lines.length, 4);
  for (const [x, y] of CORNERS) assert.ok(lines.some((l) => Math.abs(l.p[0] - x) < 1e-6 && Math.abs(l.p[1] - y) < 1e-6 && Math.abs(l.dia - 4.5) < 1e-6), `a hole at ${x}, ${y}`);
  // Matched again, the plate needs nothing more.
  const again = matchHoles(
    { faces: done.faces, mesh: done.mesh!, pos: at, quat: [0, 0, 0, 1], own: roundLines(done.faces, done.mesh) },
    [{ id: "base", pos: [0, 0, 0], quat: [0, 0, 0, 1], lines: roundLines(base.faces, base.mesh) }],
  );
  assert.equal(again.length, 0);
});

test("clearance holes of the base give tapped holes; a plate turned over and moved still finds the places", () => {
  const base = built([...box(60, 40, 10), hole("simple", 10, CORNERS)]);
  const pr = built(box(60, 40, 5, "p"));
  // The plate turned half a turn about x: its top face (z = 5) now faces down, so the plate sits at z from 10 to 15
  // with its own y running the other way.
  const quat = axisQuat([1, 0, 0], 180);
  const found = matchHoles(
    { faces: pr.faces, mesh: pr.mesh!, pos: [0, 40, 15], quat, own: [] },
    [{ id: "base", pos: [0, 0, 0], quat: [0, 0, 0, 1], lines: roundLines(base.faces, base.mesh) }],
  );
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].spec, { kind: "tapped", standard: "iso", size: "M4", fit: "normal" });
  near(found[0].face.c[2], 5);
  assert.equal(found[0].positions.length, 4);
});

test("a hole outside the plate, a plate held 3 mm off, and a screw through the plate", () => {
  const base = built([...box(60, 40, 10), hole("tapped", 10, CORNERS)]);
  // A plate half as wide: only the two holes at x = 10 lie under the plate.
  const pr = built(box(30, 40, 5, "p"));
  const nb = [{ id: "base", pos: [0, 0, 0] as V3, quat: [0, 0, 0, 1] as [number, number, number, number], lines: roundLines(base.faces, base.mesh) }];
  const half = matchHoles({ faces: pr.faces, mesh: pr.mesh!, pos: [0, 0, 10], quat: [0, 0, 0, 1], own: [] }, nb);
  assert.equal(half[0].positions.length, 2);
  const off = matchHoles({ faces: pr.faces, mesh: pr.mesh!, pos: [0, 0, 13], quat: [0, 0, 0, 1], own: [] }, nb);
  assert.equal(off.length, 0);
  // A pin of 4 mm (a screw shank) standing through the plate: a clearance hole for M4.
  const screw = { kind: "pin" as const, p: [15, 20, 0] as V3, d: [0, 0, 1] as V3, t0: 2, t1: 20, dia: 4, wide: 7 };
  const through = matchHoles({ faces: pr.faces, mesh: pr.mesh!, pos: [0, 0, 10], quat: [0, 0, 0, 1], own: [] }, [{ id: "screw", pos: [0, 0, 0], quat: [0, 0, 0, 1], lines: [screw] }]);
  assert.equal(through.length, 1);
  assert.deepEqual(through[0].spec, { kind: "simple", standard: "iso", size: "M4", fit: "normal" });
});

test("a bore of no standard size asks for a plain hole of the same diameter", () => {
  assert.deepEqual(specFor({ kind: "hole", p: [0, 0, 0], d: [0, 0, 1], t0: 0, t1: 5, dia: 7.77, wide: 7.77 }), { kind: "simple", diameter: 7.77 });
  // A 2 mm dowel hole is metric, though the tap drill of #3-48 (0.0785 in, 1.994 mm) is within the tolerance; a bore
  // at the inch tap drill itself is the tapped #3-48 hole.
  const bore = (dia: number) => specFor({ kind: "hole", p: [0, 0, 0], d: [0, 0, 1], t0: 0, t1: 5, dia, wide: dia });
  assert.deepEqual(bore(2), { kind: "simple", diameter: 2 });
  assert.deepEqual(bore(0.0785 * 25.4), { kind: "simple", standard: "inch", size: "3-48", fit: "normal" });
  assert.deepEqual(bore(0.159 * 25.4), { kind: "simple", standard: "inch", size: "10-32", fit: "normal" });
});
