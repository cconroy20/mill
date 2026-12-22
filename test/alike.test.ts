// Parts of one shape: the same solid turned and moved is found alike, a part and its mirror image are not unless the
// part is its own mirror image, and the key keeps parts of other materials or part numbers apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { alikeParts, mirroredName, sameShape, shapeSig } from "../src/alike.ts";

type P = [number, number, number];

/** A mesh of boxes, each from its corner `at` with sizes `d`, outward triangles. */
function boxes(list: { at: P; d: P }[], place: (p: P) => P = (p) => p) {
  const positions: number[] = [];
  const indices: number[] = [];
  const quads = [
    [0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5],
  ];
  let flip = false;
  for (const { at, d } of list) {
    const base = positions.length / 3;
    for (let k = 0; k < 8; k++) positions.push(...place([at[0] + (k & 1 ? d[0] : 0), at[1] + (k & 2 ? d[1] : 0), at[2] + (k & 4 ? d[2] : 0)]));
    for (const [a, b, c, e] of quads) indices.push(base + a, base + b, base + c, base + a, base + c, base + e);
  }
  // A reflection turns the triangles inside out; put them back the right way.
  const t = place([0, 0, 0]), x = place([1, 0, 0]), y = place([0, 1, 0]), z = place([0, 0, 1]);
  const u = x.map((v, k) => v - t[k]), v = y.map((w, k) => w - t[k]), w = z.map((s, k) => s - t[k]);
  flip = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]) < 0;
  if (flip) for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices), faceGroups: Array.from({ length: 6 * list.length }, (_, k) => ({ start: k, count: 1, faceId: k })) };
}

/** A turn about an oblique axis and a move. */
function turned(p: P): P {
  const [a, b] = [0.7, 1.9];
  const [x, y, z] = [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a), p[2]];
  return [x + 40, y * Math.cos(b) - z * Math.sin(b) - 12, y * Math.sin(b) + z * Math.cos(b) + 7];
}
const mirrored = (p: P): P => [-p[0], p[1], p[2]];

// Three boxes of different sizes on three axes: a shape with a handedness.
const chiral = [
  { at: [0, 0, 0] as P, d: [30, 8, 5] as P },
  { at: [0, 12, 0] as P, d: [6, 20, 4] as P },
  { at: [3, 0, 9] as P, d: [5, 7, 14] as P },
];
// A plate with a slot off to one side: a plane of symmetry.
const plate = [
  { at: [0, 0, 0] as P, d: [40, 25, 6] as P },
  { at: [5, 30, 0] as P, d: [10, 4, 6] as P },
];

test("a part turned and moved is of one shape with the part", () => {
  const a = shapeSig(boxes(chiral))!, b = shapeSig(boxes(chiral, turned))!;
  assert.ok(a.hand !== 0);
  assert.ok(sameShape(a, b));
});

test("the mirror image of a part with a handedness is another shape; that of a symmetric part is the same", () => {
  const a = shapeSig(boxes(chiral))!, m = shapeSig(boxes(chiral, (p) => turned(mirrored(p))))!;
  assert.equal(m.hand, -a.hand);
  assert.ok(!sameShape(a, m));
  assert.ok(sameShape(shapeSig(boxes(plate))!, shapeSig(boxes(plate, (p) => turned(mirrored(p))))!));
});

test("a part a little longer is another shape", () => {
  const longer = chiral.map((b, k) => (k === 0 ? { ...b, d: [30.2, 8, 5] as P } : b));
  assert.ok(!sameShape(shapeSig(boxes(chiral))!, shapeSig(boxes(longer))!));
});

test("parts stand for the first of their shape and key; a mirrored copy by name yields to the original", () => {
  const sig = shapeSig(boxes(plate));
  const other = shapeSig(boxes(chiral));
  const map = alikeParts([
    { id: "m", sig, key: "", rank: 1 },
    { id: "a", sig, key: "" },
    { id: "b", sig: shapeSig(boxes(plate, turned)), key: "" },
    { id: "steel", sig, key: "Steel" },
    { id: "c", sig: other, key: "" },
    { id: "none", sig: null, key: "" },
  ]);
  assert.deepEqual(Object.fromEntries(map), { a: "a", m: "a", b: "a", steel: "steel", c: "c", none: "none" });
  assert.ok(mirroredName("ISO 4014_SCALED_id4019_X-1_Y1_Z1"));
  assert.ok(!mirroredName("ISO 4014"));
});
