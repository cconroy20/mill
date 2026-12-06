// The part that ships with the app builds cleanly, and its named parameters drive the shape.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { PartDocument } from "../src/model.ts";
import { applyParams } from "../src/params.ts";

before(async () => {
  await initKernel();
});

const load = (): PartDocument => JSON.parse(fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));

test("the default part has only native features and builds without errors", () => {
  const doc = load();
  assert.ok(!doc.features.some((f) => f.type === "import"));
  assert.ok(new Set(doc.features.map((f) => f.type)).size >= 6, "several kinds of feature");
  const r = new Engine().rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  assert.deepEqual(r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(6)), [60, 40, 18]);
});

test("a change to a parameter of the default part rebuilds every feature", () => {
  const doc = load();
  for (const [name, expr] of [["length", "80"], ["thick", "12"], ["bore_d", "6"]]) doc.params!.find((p) => p.name === name)!.expr = expr;
  assert.deepEqual(applyParams(doc).problems, []);
  const r = new Engine().rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.deepEqual(r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(6)), [80, 40, 22]);
});
