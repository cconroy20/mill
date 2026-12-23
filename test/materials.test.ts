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

test("each thermal conductivity in the library is positive and names its source", () => {
  let count = 0;
  for (const m of ALL_MATERIALS) {
    if (m.conductivity === undefined) continue;
    count++;
    assert.ok(m.conductivity > 0, m.name);
    assert.ok((m.thermalSource ?? "").length > 10, `${m.name}: no source for the conductivity`);
  }
  assert.ok(count > 80, `${count} conductivities`);
  const k = (name: string) => ALL_MATERIALS.find((m) => m.name === name)!.conductivity;
  // Copper conducts best of the metals listed; titanium alloy and the stainless steels poorly; glass and plastics barely.
  assert.ok(k("Copper C110")! > k("Aluminum 6061-T6")! && k("Aluminum 6061-T6")! > k("Stainless 304")! && k("Stainless 304")! > k("Ti-6Al-4V (Grade 5)")!);
  assert.ok(k("Fused silica (Corning 7980)")! < 2 && k("G10/FR4")! < 1);
});

test("a Poisson's ratio in the library lies between 0 and 0.5; G10/FR4 has the through-thickness values for a pad", () => {
  for (const m of ALL_MATERIALS) if (m.poisson !== undefined) assert.ok(m.poisson > 0 && m.poisson < 0.5, m.name);
  const g10 = ALL_MATERIALS.find((m) => m.name === "G10/FR4")!;
  assert.equal(g10.modulus, 14);
  assert.equal(g10.poisson, 0.333);
  assert.match(g10.modulusNote ?? "", /through the thickness/);
  assert.match(g10.source, /NBSIR 80-1627/);
});
