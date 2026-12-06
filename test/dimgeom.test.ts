import test from "node:test";
import assert from "node:assert/strict";
import { pointerKind, labelDefault, dimGeometry, angleFrame, mirrorAxis } from "../src/dimgeom.ts";
import type { Profile, SketchDim } from "../src/model.ts";

test("pointerKind: band above gives dx, beside gives dy, perpendicular of a slanted pair gives dist", () => {
  const A: [number, number] = [100, 300];
  const B: [number, number] = [200, 200]; // slanted 45 degrees
  assert.equal(pointerKind(A, B, [150, 100], false), "dx"); // above the pair
  assert.equal(pointerKind(A, B, [30, 250], false), "dy"); // beside it
  assert.equal(pointerKind(A, B, [210, 290], false), "dist"); // on the perpendicular through the middle
  assert.equal(pointerKind(A, B, [150, 100], true), "dist"); // Shift forces aligned
  assert.equal(pointerKind([0, 100], [200, 100], [100, 40], false), "dx"); // nearly horizontal: never aligned
});

test("mirrorAxis picks the sketch axis between the points", () => {
  assert.equal(mirrorAxis([-10, 5], [12, 5]), "x");
  assert.equal(mirrorAxis([5, -10], [5, 12]), "y");
});

const prof: Profile[] = [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }, { type: "circle", x: 30, y: 5, r: 2 }];
const dim = (f: Partial<SketchDim>): SketchDim => ({ id: "d", a: { kind: "origin" }, b: { kind: "origin" }, axis: "x", value: 0, ...f });

test("label follows the stored offset for every kind and the lines follow the label", () => {
  const d = dim({ kind: "dist", a: { kind: "profile", index: 0, at: "c1" }, b: { kind: "profile", index: 1, at: "center" } });
  const def = labelDefault(prof, d, 1, 0)!;
  const L: [number, number] = [def[0] + 3, def[1] - 7];
  const g = dimGeometry(prof, d, L, 4)!;
  assert.deepEqual(g.label, L);
  assert.ok(g.tips && g.ext.length === 2);
  const p = dimGeometry(prof, dim({ kind: "pline", la: { index: 0, edge: 0 }, b: { kind: "profile", index: 1, at: "center" } }), [35, -3], 4)!;
  assert.ok(p.tips);
});

test("angle frame sweeps from the first line to the second", () => {
  const f = angleFrame(prof, { la: { index: 0, edge: 0 }, lb: { index: 0, edge: 1 } })!;
  assert.ok(Math.abs(f.sweep - Math.PI / 2) < 1e-9);
  assert.deepEqual(f.c, [10, -5]);
});
