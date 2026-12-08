// The hardware library: every size of every family builds, with the volume and the extent the tables give.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { HARDWARE, hardwareDims, hardwareDoc, hardwareFamily, hardwareName, hardwareSeat, sizeForBore } from "../src/hardware.ts";
import { addPart, emptyAssembly } from "../src/assembly.ts";

before(async () => {
  await initKernel();
});

const build = (doc: ReturnType<typeof hardwareDoc>) => {
  const e = new Engine();
  const r = e.rebuild(doc.features);
  assert.deepEqual(r.errors, {}, doc.name);
  const [lo, hi] = e.body.boundingBox.bounds as [number[], number[]];
  return { r, lo, hi };
};
const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
const hexArea = (s: number) => (Math.sqrt(3) / 2) * s * s;

test("an M6 x 20 socket head cap screw has the head, shank and socket of ISO 4762", () => {
  const doc = hardwareDoc("shcs", "M6", 20);
  assert.equal(doc.name, "Socket head cap screw ISO 4762 M6 x 20");
  assert.equal(doc.material?.name, "Steel 4140");
  const { r, lo, hi } = build(doc);
  near(lo[2], -20); near(hi[2], 6); // bearing face of the head at z = 0
  near(hi[0] - lo[0], 10, 2e-3); // head diameter
  near(r.volume, Math.PI * 9 * 20 + Math.PI * 25 * 6 - hexArea(5) * 3);
});

test("a nut, a washer and a pin have the volumes of their tables", () => {
  let b = build(hardwareDoc("nut", "M8"));
  near(b.r.volume, (hexArea(13) - Math.PI * 16) * 6.8);
  near(b.hi[2] - b.lo[2], 6.8);
  near(b.hi[1] - b.lo[1], 13, 2e-3); // across flats along Y
  b = build(hardwareDoc("washer", "M5"));
  near(b.r.volume, Math.PI * (25 - 2.65 * 2.65) * 1.0);
  b = build(hardwareDoc("pin", "6", 16));
  // A 6 mm pin with two 1.2 mm chamfers: the cylinder less two rings of triangular section.
  const c = 1.2, R = 3;
  const frustum = (Math.PI * c * (R * R + R * (R - c) + (R - c) * (R - c))) / 3;
  near(b.r.volume, Math.PI * R * R * (16 - 2 * c) + 2 * frustum);
  near(b.hi[2] - b.lo[2], 16);
});

test("every size of every family builds into one solid", () => {
  let n = 0;
  for (const f of HARDWARE) {
    for (const size of f.sizes) {
      const doc = hardwareDoc(f.kind, size, f.lengths ? 10 : undefined);
      const { r } = build(doc);
      assert.ok(r.volume > 0, doc.name);
      assert.ok(hardwareDims(f.kind, size).length >= 2);
      n++;
    }
  }
  console.log(`   ${n} sizes in ${HARDWARE.length} families`);
});

test("names, wrong input, and the same hardware added twice", () => {
  assert.equal(hardwareName("pin", "2.5", 8), "Dowel pin ISO 8734 2.5 x 8");
  assert.equal(hardwareName("washer", "M3"), "Plain washer ISO 7089 M3");
  assert.throws(() => hardwareDoc("shcs", "M7", 10), /no size M7/);
  assert.throws(() => hardwareDoc("shcs", "M6"), /enter a length/);
  assert.throws(() => hardwareDoc("pin", "6", -2), /enter a length/);
  // A very short pin still builds: the chamfers shrink.
  assert.ok(build(hardwareDoc("pin", "20", 3)).r.volume > 0);
  const asm = emptyAssembly();
  addPart(asm, hardwareDoc("shcs", "M4", 12), { source: "ISO 4762" });
  addPart(asm, hardwareDoc("shcs", "M4", 12), { source: "ISO 4762" });
  addPart(asm, hardwareDoc("shcs", "M4", 16), { source: "ISO 4762" });
  assert.equal(asm.parts.length, 2);
  assert.equal(asm.instances.length, 3);
});

test("M16 and M20 sizes of the four metric families", () => {
  // M20 x 40 screw: head 30 x 20, socket 17 across flats and 10 deep (ISO 4762).
  let b = build(hardwareDoc("shcs", "M20", 40));
  near(b.r.volume, Math.PI * 100 * 40 + Math.PI * 225 * 20 - hexArea(17) * 10);
  near(b.hi[2], 20); near(b.lo[2], -40);
  // M16 nut: 24 across flats, 14.8 thick (ISO 4032:2023).
  b = build(hardwareDoc("nut", "M16"));
  near(b.r.volume, (hexArea(24) - Math.PI * 64) * 14.8);
  // M20 washer: 21 inside, 37 outside, 3 thick.
  b = build(hardwareDoc("washer", "M20"));
  near(b.r.volume, Math.PI * (18.5 * 18.5 - 10.5 * 10.5) * 3);
  b = build(hardwareDoc("pin", "20", 30));
  near(b.hi[2] - b.lo[2], 30);
});

test("an inch socket head cap screw takes its table in inches and its length in millimeters", () => {
  const doc = hardwareDoc("shcs_in", "1/4-20", 25.4);
  assert.equal(doc.name, "Inch socket head cap screw ASME B18.3 1/4-20 x 1");
  const { r, lo, hi } = build(doc);
  // 1/4-20: head 0.375 in diameter and 0.25 in high, body 0.25 in, hex socket 0.188 in across flats and 0.120 in deep.
  const IN = 25.4;
  near(hi[2], 0.25 * IN); near(lo[2], -1 * IN);
  near(hi[0] - lo[0], 0.375 * IN, 2e-3);
  near(r.volume, Math.PI * (0.125 * IN) ** 2 * IN + Math.PI * (0.1875 * IN) ** 2 * 0.25 * IN - hexArea(0.188 * IN) * 0.12 * IN);
  assert.deepEqual(hardwareDims("shcs_in", "1/4-20")[0], ["Head diameter", 9.525]);
  assert.equal(hardwareName("shcs_in", "#8-32", 31.75), "Inch socket head cap screw ASME B18.3 #8-32 x 1.25");
});

test("inch screws come in coarse and fine threads, #0 to 1 1/2, and the larger metric cap screws", () => {
  const IN = 25.4;
  const shcs = hardwareFamily("shcs_in").sizes;
  for (const z of ["#0-80", "#4-40", "#4-48", "#10-24", "#10-32", "1/4-28", "9/16-18", "1-8", "1-12", "1 1/2-6", "1 1/2-12"]) assert.ok(shcs.includes(z), z);
  assert.ok(!shcs.includes("#0-0") && !shcs.includes("1-14"));
  // A coarse and a fine thread of one size share the head (Unbrako p. 6: #10 head 0.312, socket 5/32).
  assert.deepEqual(hardwareDims("shcs_in", "#10-32"), hardwareDims("shcs_in", "#10-24"));
  assert.deepEqual(hardwareDims("shcs_in", "#10-32")[0], ["Head diameter", 7.9248]);
  // A bore takes the coarse thread of the largest size that passes.
  assert.equal(sizeForBore("shcs_in", 0.19 * IN), "#10-24");
  assert.equal(sizeForBore("shcs_in", 0.221 * IN), "#10-24");
  assert.equal(hardwareName("bhcs_in", "#10-32", 0.5 * IN), "Inch button head socket screw ASME B18.3 #10-32 x 0.5");
  assert.equal(hardwareName("fhcs_in", "1/4-28", 0.75 * IN), "Inch flat head socket screw ASME B18.3 1/4-28 x 0.75");
  assert.deepEqual(hardwareFamily("shcs").sizes.slice(-7), ["M12", "M14", "M16", "M20", "M24", "M30", "M36"]);
  // M30 x 60 (ISO 4762:1997): head 45 x 30, socket 22 across flats and 15.5 deep.
  const { r, hi } = build(hardwareDoc("shcs", "M30", 60));
  near(hi[2], 30);
  near(r.volume, Math.PI * 225 * 60 + Math.PI * 22.5 * 22.5 * 30 - hexArea(22) * 15.5);
});

test("an inch flat head has an 82 degree cone and an inch button head its dome", () => {
  const IN = 25.4;
  // #10-32 x 1/2 flat head (Unbrako p. 14): head 0.411 to the sharp corner, height 0.127, body 0.190.
  let b = build(hardwareDoc("fhcs_in", "#10-32", 0.5 * IN));
  near(b.hi[2], 0); near(b.lo[2], -0.5 * IN);
  near(b.hi[0] - b.lo[0], 0.411 * IN, 2e-3);
  near(Math.atan((0.411 - 0.19) / 2 / 0.127) * (360 / Math.PI), 82, 2e-3);
  assert.equal(hardwareSeat("fhcs_in", "#10-32").flush, true);
  // 1/4-20 x 1/2 button head (Unbrako p. 15): head 0.437 across and 0.132 high.
  b = build(hardwareDoc("bhcs_in", "1/4-20", 0.5 * IN));
  near(b.hi[0] - b.lo[0], 0.437 * IN, 2e-3);
  near(b.lo[2], -0.5 * IN);
  assert.ok(b.hi[2] < 0.132 * IN && b.hi[2] > 0.1 * IN, "the socket takes the top of the dome");
});

test("a button head screw is a dome on the bearing face", () => {
  // M6 x 16 (ISO 7380-1): head 10.5 x 3.3, socket 4 across flats and 2.08 deep from the top of the dome.
  const doc = hardwareDoc("bhcs", "M6", 16);
  assert.equal(doc.name, "Button head socket screw ISO 7380-1 M6 x 16");
  const { r, lo, hi } = build(doc);
  near(lo[2], -16);
  near(hi[0] - lo[0], 10.5, 2e-3);
  const R = 5.25, k = 3.3, s = 4, t = 2.08;
  const rho = (R * R + k * k) / (2 * k);
  // The socket takes the apex, so the highest material is on the dome at the midpoint of a socket flat.
  near(hi[2], k - rho + Math.sqrt(rho * rho - (s / 2) ** 2), 2e-3);
  const cap = (Math.PI * k * (3 * R * R + k * k)) / 6;
  // The socket removes the part of the hexagonal prism that lies under the dome.
  let removed = 0;
  const nA = 720, nR = 400;
  for (let i = 0; i < nA; i++) {
    const phi = ((i + 0.5) / nA) * (Math.PI / 3); // one sixth of the hexagon
    const rMax = (s / 2) / Math.cos(phi - Math.PI / 6);
    for (let j = 0; j < nR; j++) {
      const rr = ((j + 0.5) / nR) * rMax;
      const drop = k - (k - rho + Math.sqrt(rho * rho - rr * rr));
      removed += Math.max(0, t - drop) * rr * (rMax / nR) * (Math.PI / 3 / nA) * 6;
    }
  }
  near(r.volume, Math.PI * 9 * 16 + cap - removed, 2e-3);
});

test("a countersunk screw has the top of the head at z = 0 and a 90 degree cone", () => {
  // M8 x 20 (ISO 10642): theoretical head 17.92, k 4.96, socket 5 across flats and 3 deep.
  const doc = hardwareDoc("fhcs", "M8", 20);
  assert.equal(doc.name, "Countersunk socket screw ISO 10642 M8 x 20");
  const { r, lo, hi } = build(doc);
  near(hi[2], 0); near(lo[2], -20);
  near(hi[0] - lo[0], 17.92, 2e-3);
  const R = 8.96, rr = 4, k = 4.96;
  const cone = (Math.PI * k * (R * R + R * rr + rr * rr)) / 3;
  near(r.volume, cone + Math.PI * rr * rr * (20 - k) - hexArea(5) * 3);
  // A length at or below the head height leaves a cut-off cone, not an error.
  assert.ok(build(hardwareDoc("fhcs", "M20", 10)).r.volume > 0);
});
