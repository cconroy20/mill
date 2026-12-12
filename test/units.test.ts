// Display units: lengths shown in inches, bare numbers typed in inches, units and parameter names taken as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evalLength, fmtLen, fmtLenUnit, setLengthUnit } from "../src/util.ts";

const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `expected ${b}, got ${a}`);

test("millimeters: nothing changes", () => {
  setLengthUnit("mm");
  near(evalLength("2"), 2);
  near(evalLength("2 in"), 50.8);
  assert.equal(fmtLen(50.8), "50.8");
  assert.equal(fmtLenUnit(6.35), "6.35 mm");
});

test("inches: bare numbers are inches, units and names are taken as written", () => {
  setLengthUnit("in");
  near(evalLength("2"), 50.8);
  near(evalLength("1/2 + 0.25"), 19.05);
  near(evalLength("2 in"), 50.8);
  near(evalLength("12 mm"), 12);
  near(evalLength("2 * t", { t: 6 }), 12);
  near(evalLength("= 3"), 76.2);
  near(evalLength("1/2"), 12.7);
  near(evalLength("1 1/2"), 38.1);
  near(evalLength("1/2 in"), 12.7);
  near(evalLength("10/2 mm"), 5);
  assert.equal(evalLength("1,5"), null);
  assert.equal(evalLength("abc"), null);
  assert.equal(fmtLen(50.8), "2");
  assert.equal(fmtLen(6.35, 3), "0.25");
  assert.equal(fmtLenUnit(1), "0.0394 in");
  setLengthUnit("mm");
});
