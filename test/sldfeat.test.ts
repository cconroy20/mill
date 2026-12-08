// SolidWorks parts read as Mill features (src/sldprt/features.ts): three NIST parts, two that rebuild the solid
// stored in the file and one that stops at a draft, which Mill does not make.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import { importFeatures, MATCH, profilesOf } from "../src/sldprt/features.ts";
import { frameOf } from "../src/model.ts";
import type { SwSketch } from "../src/sldprt/tree.ts";

const dir = new URL("./fixtures/sldprt/", import.meta.url);
const part = (name: string) => new Uint8Array(readFileSync(new URL(name, dir)));

test("ftc_11 opens as a profile and a revolve that rebuild the stored solid", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_11_asme1_rb_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.equal(r.failed, undefined);
  assert.deepEqual(r.features.map((f) => f.type), ["sketch", "revolve"]);
  assert.ok(Math.abs(r.target - 5129.39) < 0.01, `target ${r.target}`);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference}`);
  // The features alone, built again as a document opens them, give the same volume.
  const eng = new Engine();
  await eng.prepare(r.features);
  const b = eng.rebuild(r.features, { mesh: false });
  assert.equal(Object.keys(b.errors).length, 0, JSON.stringify(b.errors));
  assert.ok(Math.abs(R.measureVolume(eng.body) - r.target) < MATCH * r.target);
  eng.dispose();
});

test("ctc_01 opens as 14 features: extrudes, cuts, holes and fillets", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_01_asme1_rd_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.equal(r.features.length, 14);
  const kinds = new Set(r.features.map((f) => f.type));
  for (const k of ["sketch", "extrude", "hole", "fillet"]) assert.ok(kinds.has(k as any), `no ${k} in ${[...kinds]}`);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference} of ${r.target}`);
});

test("ctc_05 stops at its draft, and the features before the draft are kept", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_05_asme1_rd_sw1802.SLDPRT"));
  assert.equal(r.ok, false);
  assert.equal(r.failed?.name, "Draft2");
  assert.match(r.failed!.reason, /does not read this kind of feature/);
  assert.ok(r.features.length > 0);
});

test("a file with no feature tree gives a reason, never a crash", async () => {
  await initKernel();
  const r = await importFeatures(new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\n"));
  assert.equal(r.ok, false);
  assert.ok(r.failed?.reason);
  assert.equal(r.features.length, 0);
});

// A square as SolidWorks can store one: two point records at one corner, a line drawn twice, and a circle marked as
// stale whose point indices are out of date. The outline is the square alone.
test("a profile reads past split corners, doubled lines and stale entities", () => {
  const sk: SwSketch = {
    name: "Sketch1",
    id: 1,
    points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
    segments: [
      { kind: "line", id: 1, a: 0, b: 1, construction: false },
      { kind: "line", id: 2, a: 1, b: 2, construction: false },
      { kind: "line", id: 3, a: 2, b: 3, construction: false },
      { kind: "line", id: 4, a: 3, b: 4, construction: false },
      { kind: "line", id: 5, a: 2, b: 1, construction: false },
      { kind: "arc", id: 6, a: 7, b: 7, c: 6, ccw: true, construction: false, stale: true },
    ],
    on: null,
  };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const { profiles, sides } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([1, 2, 3, 4]));
  assert.equal(profiles.length, 1);
  const p = profiles[0] as any;
  assert.equal(p.type, "path");
  assert.equal(p.segs.length, 4);
  assert.equal(p.pts.length, 4);
  assert.deepEqual([...sides.keys()].sort(), [1, 2, 3, 4]);
});
