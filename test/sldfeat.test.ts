// SolidWorks parts read as Mill features (src/sldprt/features.ts): three NIST parts, two that rebuild the solid
// stored in the file and one that stops at a draft, which Mill does not make.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import { importFeatures, MATCH } from "../src/sldprt/features.ts";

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
