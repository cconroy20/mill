// How a part from another program's file lies on its drawing: as placed, squared with the views by the least turn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { drawingTurn, faceLines, quatTurn, turnText } from "../src/drawturn.ts";
import { axisQuat, mulQuat, rotate } from "../src/assembly.ts";
import type { Quat } from "../src/assembly.ts";
import type { FaceMeta } from "../src/engine.ts";
import type { V3 } from "../src/model.ts";

const flat = (n: V3, area: number): FaceMeta => ({ id: 0, c: [0, 0, 0], n, planar: true, type: "plane", area });
const round = (d: V3, area: number): FaceMeta => ({ id: 0, c: [0, 0, 0], n: [0, 0, 1], planar: false, type: "cylinder", area, axis: { p: [0, 0, 0], d, r: 5 } });
// A plate 80 x 50 x 12 in its own frame, with its broad faces square to Z.
const plate: FaceMeta[] = [flat([0, 0, 1], 4000), flat([0, 0, -1], 4000), flat([1, 0, 0], 600), flat([-1, 0, 0], 600), flat([0, 1, 0], 960), flat([0, -1, 0], 960)];

/** The angle between two rotations, in degrees. */
const angle = (a: Quat, b: Quat) => (360 / Math.PI) * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
const near = (a: V3, b: V3, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;
/** The axis of the sheet that a direction of the part lies along, as a signed index, or null if none. */
const along = (q: Quat, d: V3): string | null => {
  const v = rotate(q, d);
  for (let k = 0; k < 3; k++) if (Math.abs(Math.abs(v[k]) - 1) < 1e-9) return (v[k] > 0 ? "+" : "-") + "xyz"[k];
  return null;
};

test("a part placed square is drawn as placed: a plate standing on its edge stays standing", () => {
  const standing = axisQuat([1, 0, 0], 90);
  const t = drawingTurn(standing, plate)!;
  assert.ok(t, "the turn of the placement");
  assert.equal(along(t, [0, 0, 1]), along(standing, [0, 0, 1]));
  assert.equal(along(t, [1, 0, 0]), "+x");
  assert.equal(drawingTurn([0, 0, 0, 1], plate), null, "a part placed in its own frame is drawn in that frame");
});

test("given its extents, a part is drawn with its long side across the sheet and its thin side into it", () => {
  // The plate's extents along a direction of its own frame: 80 along x, 50 along y, 12 along z.
  const extent = (d: V3) => 80 * Math.abs(d[0]) + 50 * Math.abs(d[1]) + 12 * Math.abs(d[2]);
  // Stood on its short end in the assembly, long side up: drawn lying along x, broad face toward the front view.
  const upright = mulQuat(axisQuat([0, 1, 0], 90), axisQuat([1, 0, 0], 90));
  for (const at of [upright, axisQuat([1, 0, 0], 90), [0, 0, 0, 1] as Quat]) {
    const t = drawingTurn(at, plate, extent) ?? ([0, 0, 0, 1] as Quat);
    assert.match(along(t, [1, 0, 0])!, /x$/, "the long side across the sheet");
    assert.match(along(t, [0, 0, 1])!, /y$/, "the thin side into the sheet");
  }
});

test("a part placed at a slant turns by the least angle onto the views", () => {
  // Tipped 10 degrees and spun 60: the drawing lays the plate flat and spins the long side onto Y.
  const slant = mulQuat(axisQuat([1, 0, 0], 10), axisQuat([0, 0, 1], 60));
  const t = drawingTurn(slant, plate)!;
  assert.equal(along(t, [0, 0, 1]), "+z");
  assert.equal(along(t, [1, 0, 0]), "+y");
  // Spun 30: the nearest position is the part's own frame.
  assert.equal(drawingTurn(mulQuat(axisQuat([0, 1, 0], -8), axisQuat([0, 0, 1], 30)), plate), null);
});

test("a small sloped face does not square the part: the main faces do", () => {
  const wedge = [...plate, flat([0, Math.SQRT1_2, Math.SQRT1_2], 500)];
  // Tipped 50 degrees, the slope lies within 5 degrees of flat, and the plate stands nearest to square on its edge.
  const t = drawingTurn(axisQuat([1, 0, 0], 50), wedge)!;
  assert.equal(along(t, [0, 0, 1]), "-y");
  assert.equal(along(t, [0, Math.SQRT1_2, Math.SQRT1_2]), null);
});

test("a round part with no face square to its axis lays the axis on the nearest axis of the sheet", () => {
  const shaft = [round([1, 0, 0], 3000), flat([1, 0, 0], 80), flat([-1, 0, 0], 80)];
  const at = mulQuat(axisQuat([0, 1, 0], 7), axisQuat([1, 0, 0], 25));
  const t = drawingTurn(at, shaft)!;
  assert.equal(along(t, [1, 0, 0]), "+x");
  // The least turn takes back the 7 degrees of tip and keeps the spin of the placement about the axis.
  assert.ok(Math.abs(angle(t, at) - 7) < 1e-6, String(angle(t, at)));
});

test("a part with no flat or round face is drawn as it sits", () => {
  const at = axisQuat([1, 1, 0], 33);
  assert.ok(angle(drawingTurn(at, [{ id: 0, c: [0, 0, 0], n: [0, 0, 1], planar: false, type: "bspline", area: 100 }])!, at) < 1e-6);
});

test("the turn as an axis and an angle, and a text turned with the part", () => {
  const q = axisQuat([0, 0, 1], 90);
  const { axis, deg } = quatTurn(q);
  assert.ok(near(axis, [0, 0, 1]) && Math.abs(deg - 90) < 1e-9);
  const t = turnText({ id: "e", text: "A", size: 5, depth: 1, op: "cut", n: [0, 0, 1], boxes: [{ o: [10, 0, 0], e: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }] }, q);
  assert.ok(near(t.boxes[0].o, [0, 10, 0]) && near(t.boxes[0].e[0], [0, 1, 0]) && near(t.n, [0, 0, 1]));
});

test("faces in nearly one direction count as one line, and thousands of small faces are grouped quickly", () => {
  // The broad faces in two halves, with normals on either side of the edge of a cell of the grouping and opposite in sign.
  const tilt = (x: number): V3 => [x, 0, Math.sqrt(1 - x * x)];
  const split = [flat(tilt(0.0049999), 2000), flat(tilt(0.0050001).map((x) => -x) as V3, 2000), flat([0, 1, 0], 960), flat([1, 0, 0], 600)];
  assert.deepEqual(faceLines(split).map((l) => l.area), [4000, 960, 600]);
  // A solid from a mesh: 30,000 small faces in scattered directions, with the plate.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const scattered = Array.from({ length: 30000 }, () => flat([rand(), rand(), rand()].map((x) => x + 1e-9) as V3, 0.01));
  const t0 = performance.now();
  drawingTurn(axisQuat([1, 0, 0], 10), scattered);
  assert.ok(performance.now() - t0 < 4000, `${performance.now() - t0} ms`);
  const t = drawingTurn(mulQuat(axisQuat([1, 0, 0], 10), axisQuat([0, 0, 1], 60)), [...plate, ...scattered])!;
  assert.equal(along(t, [0, 0, 1]), "+z");
  assert.equal(along(t, [1, 0, 0]), "+y");
});
