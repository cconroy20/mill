// Purchased parts in two kinds: hardware (the many small bought pieces) and other purchased parts (bought components).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PURCHASE_DEFAULTS, fastenerByName, hardwareSize, parsePrefixes, purchasedByName, purchasedKind } from "../src/purchased.ts";

const R = PURCHASE_DEFAULTS;

test("names that say what a bought part is", () => {
  for (const name of ["Socket head cap screw", "HEX_NUT_M5", "Washer 1/4", "METRIC_HELICAL_INSERT_M6X1", "dowel pin 3 x 12", "SHCS-M4", "M4x12", "M2.5 X 8 pan head", "ISO 4762 M3x10", "DIN912-M6", "NAS1352C3-8", "O-ring 2-012"]) {
    assert.ok(fastenerByName(name), name);
    assert.ok(purchasedByName(name, []), name);
  }
  // Bought, but not by name a fastener: size decides between hardware and another purchased part.
  for (const name of ["91251A540", "ACME_93395A357_-0", "Ball bearing 608", "Compression spring"]) {
    assert.ok(purchasedByName(name, []), name);
    assert.ok(!fastenerByName(name), name);
  }
  // Words inside longer words, part numbers of made parts, and sizes without a thread do not count.
  for (const name of ["Spindle", "Insertion plate", "Bracket", "Nutation damper", "Base plate 2", "PLATE_0412T", "M12 adapter ring", "Cover_Default<As Machined>"]) {
    assert.ok(!purchasedByName(name, []), name);
  }
});

test("prefixes the user gives: at the start of the name, or after a character that is not a letter or digit", () => {
  const prefixes = parsePrefixes(" ACME_, xyz-  ");
  assert.deepEqual(prefixes, ["ACME_", "xyz-"]);
  assert.ok(purchasedByName("ACME_7Q123_1185-04", prefixes));
  assert.ok(purchasedByName("acme_7q123", prefixes));
  assert.ok(purchasedByName("-8^ACME_5GT_964610_-8", prefixes));
  assert.ok(purchasedByName("Copy of ACME_5GT_964610", prefixes));
  assert.ok(purchasedByName("XYZ-55", prefixes));
  assert.ok(!purchasedByName("ACME000046T_-1", prefixes), "a made part of the same company");
  assert.ok(!purchasedByName("BIGACME_1", prefixes), "inside a word");
  assert.deepEqual(parsePrefixes(""), []);
});

test("hardware by size: small, or shaped like a screw; a large bought part is a component", () => {
  assert.ok(hardwareSize([6, 6, 4], R), "an insert");
  assert.ok(hardwareSize([10, 10, 60], R), "an M6 x 60 cap screw: narrow and not too long");
  assert.ok(!hardwareSize([15, 18, 450], R), "a rail: narrow, but long");
  assert.ok(!hardwareSize([60, 60, 90], R), "a motor");
  assert.ok(!hardwareSize([40, 40, 12], R), "a large bearing");
});

test("the verdict: bought or not, hardware or another purchased part, and why", () => {
  const prefixes = { ...R, prefixes: ["ACME_"] };
  assert.deepEqual(purchasedKind("Screw", 1, null, R), { hardware: true, by: "name" }, "a fastener whatever the size");
  assert.deepEqual(purchasedKind("Screw", 1, [20, 20, 400], R), { hardware: true, by: "name" });
  assert.deepEqual(purchasedKind("ACME_7Q123_1185", 1274, [5, 5, 4], prefixes), { hardware: true, by: "name" }, "a bought insert");
  assert.deepEqual(purchasedKind("ACME_1GHA4_HCR15", 24, [15, 30, 450], prefixes), { hardware: false, by: "name" }, "a bought rail");
  assert.deepEqual(purchasedKind("ACME_motor", 1, null, prefixes), { hardware: false, by: "name" }, "size not known yet");
  assert.deepEqual(purchasedKind("Part 7", R.minCount, [4, 4, 12], R), { hardware: true, by: "count" });
  assert.equal(purchasedKind("Part 7", R.minCount - 1, [4, 4, 12], R), null, "placed too few times");
  assert.equal(purchasedKind("Part 7", 100, [4, 4, R.smallSize + 1], R), null, "too large");
  assert.equal(purchasedKind("Part 7", 100, null, R), null, "size not known");
  // One of 830 small bodies of one product placed 576 times is a piece of that part, not hardware; a screw named as such stays hardware.
  assert.equal(purchasedKind("Part 7 body 12", 576, [4, 4, 12], R, 830), null, "a body of a part of many bodies");
  assert.deepEqual(purchasedKind("Part 7", 576, [4, 4, 12], R, 2), { hardware: true, by: "count" }, "a part of two bodies");
  assert.deepEqual(purchasedKind("Screw M3x8", 576, [3, 3, 8], R, 830), { hardware: true, by: "name" }, "the name decides first");
});

test("names of features and shapes are not fasteners; an alloy with its temper is not a catalog number", async () => {
  const { catalogNumber } = await import("../src/purchased.ts");
  for (const n of ["Bolt Circle Plate", "Pin Fin Heatsink", "Screw boss cover", "Dowel hole pattern"]) assert.equal(purchasedByName(n, []), false, n);
  for (const n of ["Bolt M6", "Dowel pin 4 x 12", "Pin, clevis", "Nut plate"]) assert.equal(fastenerByName(n), true, n);
  assert.equal(catalogNumber("Base plate 6061T651"), null);
  assert.equal(purchasedByName("Base plate 6061T651", []), false);
  assert.equal(catalogNumber("Spacer 91251A540"), "91251A540");
});
