// The turn of a circular pattern, found from the copy faces in the stored solid (src/sldprt/turn.ts), and the numbers
// the record of a circular pattern holds (circularParams in src/sldprt/features.ts). No kernel needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { circularParams } from "../src/sldprt/features.ts";
import { millSpacing, stepAngles, turnOfPairs, turnsOfPairs } from "../src/sldprt/turn.ts";
import type { FacePair } from "../src/sldprt/turn.ts";
import type { SolidFace } from "../src/sldprt/faces.ts";

const face = (f: Partial<SolidFace>): SolidFace => ({ id: 0, names: [], raw: [], type: "PLANE", nb: [], ...f });
const near = (a: number[], b: number[], tol = 1e-6): void => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < tol, `${a} vs ${b}`));

// A hole and two copies, a pattern of 3 turned by 45 degrees about the y axis through (50.8, y, 12.7): the numbers of
// the hole that a NIST part patterns.
const hole = (p: [number, number, number]) => face({ type: "CYLINDER", p, a: [0, 1, 0], r: 1.984 });

test("a pattern of a hole: the axis is found from the positions of the copies", () => {
  const exact: FacePair[] = [1, 2].map((k) => {
    const a = (-k * Math.PI) / 4;
    const rel: [number, number] = [0, -27.94];
    const x = 50.8 + rel[0] * Math.cos(a) + rel[1] * Math.sin(a);
    const z = 12.7 - rel[0] * Math.sin(a) + rel[1] * Math.cos(a);
    return { k, copy: hole([x, 3.038, z]), source: hole([50.8, 3.038, -15.24]) };
  });
  const t = turnOfPairs(exact, 1, -Math.PI / 4);
  assert.ok(t);
  assert.equal(t.axis, 1);
  near(t.q, [50.8, 0, 12.7]);
  // The other senses and the other axes do not fit.
  assert.equal(turnOfPairs(exact, 1, Math.PI / 4), null);
  assert.equal(turnOfPairs(exact, 0, -Math.PI / 4), null);
  assert.equal(turnOfPairs(exact, 2, -Math.PI / 4), null);
  // Among the steps that the record could mean, the angle read from the record and its multiples, one turn fits.
  const turns = turnsOfPairs(exact, stepAngles([Math.PI / 4, (3 * Math.PI) / 4], 3));
  assert.equal(turns.length, 1);
  assert.equal(turns[0].axis, 1);
  assert.ok(Math.abs(turns[0].theta + Math.PI / 4) < 1e-12);
});

test("planes and round faces together fix a turn about an axis through the origin", () => {
  const theta = (2 * Math.PI) / 8;
  const pairs: FacePair[] = [];
  for (const k of [1, 3, 7]) {
    const a = k * theta, c = Math.cos(a), s = Math.sin(a);
    // A flat face with its normal in the xy plane, 10 mm from the axis, and a round face with its axis along z.
    pairs.push({ k, source: face({ type: "PLANE", n: [1, 0, 0], p: [10, 0, 5] }), copy: face({ type: "PLANE", n: [c, s, 0], p: [10 * c, 10 * s, 5] }) });
    pairs.push({ k, source: face({ type: "CYLINDER", a: [0, 0, 1], p: [20, 0, 0], r: 2 }), copy: face({ type: "CYLINDER", a: [0, 0, 1], p: [20 * c, 20 * s, 0], r: 2 }) });
  }
  const t = turnOfPairs(pairs, 2, theta);
  assert.ok(t);
  near(t.q, [0, 0, 0]);
  // A plane alone, square to the axis, leaves the place of the axis open.
  const flat: FacePair[] = [{ k: 1, source: face({ type: "PLANE", n: [0, 0, 1], p: [0, 0, 5] }), copy: face({ type: "PLANE", n: [0, 0, 1], p: [3, 4, 5] }) }];
  assert.equal(turnOfPairs(flat, 2, theta), null);
});

test("the Mill spacing of a step: the total angle, 360 for a full turn", () => {
  assert.equal(millSpacing((2 * Math.PI) / 36, 36), 360);
  assert.equal(millSpacing(-(2 * Math.PI) / 6, 6), -360);
  assert.ok(Math.abs(millSpacing(-Math.PI / 4, 3) + 90) < 1e-9);
  assert.ok(Math.abs(millSpacing(Math.PI / 12, 50) - 735) < 1e-9);
});

test("the numbers of a circular pattern record: the angles and the count that hides in a double", () => {
  // CirPattern1 of the NIST part ftc_09: three instances 45 degrees apart; the third dimension is 135 degrees.
  const { count, angles } = circularParams({ D1: -1.7573882009934373e159, D2: 0.78539816339745, D3: 2.35619449019235 });
  assert.equal(count, 3);
  near(angles, [0.78539816339745, 2.35619449019235]);
  // No integer among the dimensions: the count is left to the copies in the part.
  assert.equal(circularParams({ D5: 0.26179938779915 }).count, undefined);
});

test("an axis off the origin is the crossing of two base planes moved to it", async () => {
  const { initKernel } = await import("./setup.ts");
  const { Engine } = await import("../src/engine.ts");
  const { axisPlanes } = await import("../src/sldprt/turn.ts");
  await initKernel();
  assert.equal(axisPlanes({ axis: 2, q: [0, 0, 0], theta: 1 }), null);
  const block = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 20, y: 10, w: 40, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ] as const;
  for (const [axis, q] of [[2, [12, -7, 0]], [1, [5, 0, 9]], [0, [0, 3, -4]]] as const) {
    const planes = axisPlanes({ axis, q: [...q], theta: 1 })!;
    const eng = new Engine();
    const r = eng.rebuild([...block, { id: "ax", type: "axis", name: "ax", on: { kind: "planes", ...planes } }] as never);
    assert.deepEqual(r.errors, {});
    const line = r.axes.ax;
    assert.ok(Math.abs(Math.abs(line.d[axis]) - 1) < 1e-9, `direction ${line.d}`);
    // The point of the line is the one given, up to a slide along the axis.
    for (let i = 0; i < 3; i++) if (i !== axis) assert.ok(Math.abs(line.p[i] - q[i]) < 1e-9, `point ${line.p}`);
  }
});
