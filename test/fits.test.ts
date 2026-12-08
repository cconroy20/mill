// ISO fit classes: the transcribed tolerance grades follow the ISO 286 formula, and a few limits come out as the
// tables give them, including at the ends of the size ranges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fitDeviations } from "../src/fits.ts";

const dev = (size: number, cls: string) => {
  const d = fitDeviations(size, cls);
  assert.equal(typeof d, "object", String(d));
  const r = d as { upper: number; lower: number };
  return [Math.round(r.upper * 1000), Math.round(r.lower * 1000)];
};

test("the tolerance grades follow i = 0.45 D^(1/3) + 0.001 D within rounding", () => {
  // ISO 286-1: IT5 = 7i, IT6 = 10i, IT7 = 16i, IT8 = 25i, IT9 = 40i, IT10 = 64i, IT11 = 100i, with D the geometric
  // mean of the range (from 1 mm for the first). A misread table entry stands out against this by far more than the
  // rounding of the table, which is coarsest in the first range.
  const steps = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
  const k: Record<number, number> = { 5: 7, 6: 10, 7: 16, 8: 25, 9: 40, 10: 64, 11: 100 };
  steps.forEach((top, j) => {
    const lo = j ? steps[j - 1] : 1;
    const D = Math.sqrt(lo * top);
    const i = 0.45 * Math.cbrt(D) + 0.001 * D;
    for (const g of [5, 6, 7, 8, 9, 10, 11]) {
      const [up, low] = dev(top, `H${g}`);
      assert.equal(low, 0);
      const want = k[g] * i;
      assert.ok(Math.abs(up - want) / want < (j ? 0.13 : 0.2), `IT${g} up to ${top} mm: ${up} against ${want.toFixed(1)}`);
    }
  });
});

test("limits of common classes, and the size that ends a range belongs to it", () => {
  assert.deepEqual(dev(10, "H7"), [15, 0]);
  assert.deepEqual(dev(10, "g6"), [-5, -14]);
  assert.deepEqual(dev(10.001, "H7"), [18, 0]);
  assert.deepEqual(dev(25, "k6"), [15, 2]);
  assert.deepEqual(dev(50, "f7"), [-25, -50]);
  assert.deepEqual(dev(40, "h9"), [0, -62]);
  assert.deepEqual(dev(10, "js7"), [7, -7]); // IT7 = 15, rounded down to an even number
  assert.deepEqual(fitDeviations(10, "js6"), { upper: 0.0045, lower: -0.0045 }); // js5 and js6 keep the half
  assert.deepEqual(dev(30, "k8"), [33, 0]); // k is 0 above IT7
  assert.match(String(fitDeviations(10, "Z9")), /not a fit class/);
  assert.match(String(fitDeviations(600, "H7")), /up to 500 mm/);
});
