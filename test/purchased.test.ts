// Purchased parts by name, and else by count and size.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PURCHASE_DEFAULTS, parsePrefixes, purchasedByName, purchasedKind } from "../src/purchased.ts";

test("names that say what a bought part is", () => {
  for (const name of ["Socket head cap screw", "HEX_NUT_M5", "Washer 1/4", "METRIC_HELICAL_INSERT_M6X1", "dowel pin 3 x 12", "SHCS-M4", "M4x12", "M2.5 X 8 pan head", "ISO 4762 M3x10", "DIN912-M6", "NAS1352C3-8", "91251A540", "ACME_93395A357_-0", "O-ring 2-012", "Ball bearing 608"]) {
    assert.ok(purchasedByName(name, []), name);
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

test("failing the name, a small part placed many times is hardware", () => {
  const r = PURCHASE_DEFAULTS;
  assert.equal(purchasedKind("Screw", 1, null, r), "name");
  assert.equal(purchasedKind("Part 7", r.minCount, [4, 4, 12], r), "count");
  assert.equal(purchasedKind("Part 7", r.minCount - 1, [4, 4, 12], r), null, "placed too few times");
  assert.equal(purchasedKind("Part 7", 100, [4, 4, r.maxSize + 1], r), null, "too large");
  assert.equal(purchasedKind("Part 7", 100, null, r), null, "size not known");
});
