// The material library: each entry gives its magnetism, and the bill of materials reads the magnetism from the library.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_MATERIALS, MAGNETISM_LABEL, MATERIAL_LIBRARY, passesMagnetFilter } from "../src/materials.ts";

test("each material of the library is magnetic, slightly magnetic or nonmagnetic", () => {
  for (const m of ALL_MATERIALS) assert.ok(m.magnetic in MAGNETISM_LABEL, `${m.name}: ${m.magnetic}`);
  const of = (category: string) => new Set(MATERIAL_LIBRARY.find((c) => c.category === category)!.materials.map((m) => m.magnetic));
  assert.deepEqual(of("Steel"), new Set(["yes"]));
  for (const c of ["Aluminum", "Titanium", "Glass and glass-ceramics", "Ceramics", "Plastics", "3D printing", "Elastomers"]) assert.deepEqual(of(c), new Set(["no"]), c);
  const mag = (name: string) => ALL_MATERIALS.find((m) => m.name === name)!.magnetic;
  assert.equal(mag("Stainless 304"), "no");
  assert.match(ALL_MATERIALS.find((m) => m.name === "Stainless 304")!.magneticNote ?? "", /cold work/);
  assert.equal(mag("Monel 400"), "slightly");
  assert.equal(mag("Stainless 17-4 PH (H900)"), "yes");
});

test("the magnet filter of the material menus: magnetic takes the slightly magnetic materials, nonmagnetic leaves them out", () => {
  const by = (name: string) => ALL_MATERIALS.find((m) => m.name === name)!;
  for (const m of ALL_MATERIALS) {
    assert.ok(passesMagnetFilter(m, "all"), m.name);
    assert.notEqual(passesMagnetFilter(m, "magnetic"), passesMagnetFilter(m, "nonmagnetic"), m.name);
  }
  assert.ok(passesMagnetFilter(by("Steel 4140"), "magnetic"));
  assert.ok(passesMagnetFilter(by("Monel 400"), "magnetic"));
  assert.ok(!passesMagnetFilter(by("Monel 400"), "nonmagnetic"));
  assert.ok(passesMagnetFilter(by("Stainless 304"), "nonmagnetic"));
  assert.ok(!passesMagnetFilter(by("Stainless 304"), "magnetic"));
});
