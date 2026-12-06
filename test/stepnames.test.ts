// Part names read from the text of a STEP file and matched to solids by face count and number of placements.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { nameSolids, stepSolids } from "../src/stepnames.ts";

// A small made-up assembly: one plate (6 faces), and a screw (3 faces) placed twice.
const file = `ISO-10303-21;
DATA;
#1 = PRODUCT ( 'Rig', 'Rig', '', ( #90 ) ) ;
#2 = PRODUCT ( 'Base Plate_Default<As Machined>', 'x', '', ( #90 ) ) ;
#3 = PRODUCT ( 'Screw; M6 ''short'' \\X2\\00D8\\X0\\6', 'x', '', ( #90 ) ) ;
#11 = PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE ( 'ANY', '', #1, .NOT_KNOWN. ) ;
#12 = PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE ( 'ANY', '', #2, .NOT_KNOWN. ) ;
#13 = PRODUCT_DEFINITION_FORMATION ( 'ANY', '', #3 ) ;
#21 = PRODUCT_DEFINITION ( 'UNKNOWN', '', #11, #91 ) ;
#22 = PRODUCT_DEFINITION ( 'UNKNOWN', '', #12, #91 ) ;
#23 = PRODUCT_DEFINITION ( 'UNKNOWN', '', #13, #91 ) ;
#31 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #21 ) ;
#32 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #22 ) ;
#33 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #23 ) ;
#41 = SHAPE_DEFINITION_REPRESENTATION ( #31, #51 ) ;
#42 = SHAPE_DEFINITION_REPRESENTATION ( #32, #52 ) ;
#43 = SHAPE_DEFINITION_REPRESENTATION ( #33, #63 ) ;
#51 = SHAPE_REPRESENTATION ( 'Rig', ( #95 ), #96 ) ;
#52 = SHAPE_REPRESENTATION ( 'Base Plate', ( #95 ), #96 ) ;
#62 = ADVANCED_BREP_SHAPE_REPRESENTATION ( 'Base Plate', ( #72 ),
   #96 ) ;
#63 = ADVANCED_BREP_SHAPE_REPRESENTATION ( 'Screw', ( #73, #95 ), #96 ) ;
#65 = SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE', 'NONE', #52, #62 ) ;
#72 = MANIFOLD_SOLID_BREP ( 'Cut-Extrude2', #82 ) ;
#73 = MANIFOLD_SOLID_BREP ( 'Revolve1', #83 ) ;
#82 = CLOSED_SHELL ( 'NONE', ( #101, #102, #103, #104, #105, #106 ) ) ;
#83 = CLOSED_SHELL ( 'NONE', ( #111, #112, #113 ) ) ;
#201 = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO1', ' ', ' ', #21, #22, $ ) ;
#202 = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO2', ' ', ' ', #21, #23, $ ) ;
#203 = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO3', ' ', ' ', #21, #23, $ ) ;
#204 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE', #201 ) ;
ENDSEC;
END-ISO-10303-21;
`;

test("solids are read with their product, face count and number of placements", () => {
  const found = stepSolids(file);
  assert.deepEqual(found, [
    { product: "Base Plate_Default<As Machined>", solid: "Cut-Extrude2", faces: 6, uses: 1 },
    { product: "Screw; M6 'short' Ø6", solid: "Revolve1", faces: 3, uses: 2 },
  ]);
  assert.deepEqual(stepSolids("ISO-10303-21;\nDATA;\n#1 = CARTESIAN_POINT('', (0., 0., 0.));\nENDSEC;"), []);
});

test("names go to the solids that fit, and stay empty where the fit is not single", () => {
  const found = stepSolids(file);
  assert.deepEqual(nameSolids(found, [{ faces: 3, uses: 2 }, { faces: 6, uses: 1 }, { faces: 9, uses: 1 }]), ["Screw; M6 'short' Ø6", "Base Plate", null]);
  // Two products with the same counts cannot be told apart; two solids of one product are numbered.
  const twins = [...found, { product: "Other", solid: "", faces: 6, uses: 1 }];
  assert.deepEqual(nameSolids(twins, [{ faces: 6, uses: 1 }]), [null]);
  const bodies = [{ product: "Frame", solid: "a", faces: 10, uses: 1 }, { product: "Frame", solid: "b", faces: 20, uses: 1 }];
  assert.deepEqual(nameSolids(bodies, [{ faces: 20, uses: 1 }, { faces: 10, uses: 1 }]), ["Frame body 1", "Frame body 2"]);
});

// An optional STEP assembly from another CAD program, for the tests on a real file: set MILL_TEST_STEP_ASSEMBLY to its path.
const real = process.env.MILL_TEST_STEP_ASSEMBLY ?? "";
test("a real STEP assembly: the products and their solids", { skip: !real || !fs.existsSync(real) }, () => {
  const t = performance.now();
  const found = stepSolids(fs.readFileSync(real, "utf8"));
  console.log(`   ${(performance.now() - t).toFixed(0)} ms:`, found.map((f) => `${f.product} / ${f.solid}: ${f.faces} faces, used ${f.uses}`).join(" | "));
  assert.ok(found.length > 0);
  assert.ok(found.every((f) => f.product && f.faces > 0 && f.uses >= 1));
});
