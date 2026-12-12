// Configurations: a part with a length parameter and a hole, in a Default and a Long configuration; switching writes
// the values and the suppression into the document, edits go to the configuration in use, and the build follows.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { addConfig, removeConfig, syncConfig, useConfig, withConfig } from "../src/configs.ts";
import { applyParams, renameParam } from "../src/params.ts";
import type { PartDocument } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const part = (): PartDocument => {
  const doc: PartDocument = { format: "mill-part", version: 1, name: "Bar", units: "mm", params: [{ name: "L", expr: "40" }], features: [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 40, op: "add", exprs: { distance: "L" } },
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: 0, y: 20, r: 2 }] },
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 20, op: "cut", symmetric: true },
  ] } as PartDocument;
  applyParams(doc);
  return doc;
};

test("Default keeps the values as they were; a new configuration takes edits; switching back restores", () => {
  const doc = part();
  const long = addConfig(doc, "Long");
  assert.deepEqual(doc.configs!.map((c) => c.name), ["Default", "Long"]);
  assert.equal(doc.config, long.id);
  // An edit in Long: L = 80 and the hole suppressed.
  doc.params![0].expr = "80";
  doc.features[3].suppressed = true;
  syncConfig(doc);
  applyParams(doc);
  assert.equal((doc.features[1] as any).distance, 80);
  const def = doc.configs![0];
  useConfig(doc, def.id);
  assert.equal(doc.params![0].expr, "40");
  assert.equal((doc.features[1] as any).distance, 40);
  assert.equal(doc.features[3].suppressed, undefined);
  useConfig(doc, long.id);
  assert.equal((doc.features[1] as any).distance, 80);
  assert.equal(doc.features[3].suppressed, true);
});

test("the two configurations build to two different solids; withConfig leaves the document as it is", () => {
  const doc = part();
  const def = doc.configs?.[0];
  assert.equal(def, undefined);
  addConfig(doc, "Long");
  doc.params![0].expr = "80";
  doc.features[3].suppressed = true;
  syncConfig(doc);
  applyParams(doc);
  const short = withConfig(doc, doc.configs![0].id);
  assert.equal(doc.params![0].expr, "80", "the document keeps its configuration");
  const a = new Engine().rebuild(doc.features);
  const b = new Engine().rebuild(short.features);
  assert.ok(Math.abs(a.volume - 8000) < 1e-6);
  assert.ok(Math.abs(b.volume - (4000 - Math.PI * 4 * 10)) < 1e-6);
});

test("a feature added later shows in every configuration; removing the configuration in use falls back to the first", () => {
  const doc = part();
  const long = addConfig(doc, "Long");
  doc.features.push({ id: "m", type: "mirror", name: "m", plane: "XY" });
  syncConfig(doc);
  useConfig(doc, doc.configs![0].id);
  assert.equal(doc.features.at(-1)!.suppressed, undefined);
  useConfig(doc, long.id);
  removeConfig(doc, long.id);
  assert.equal(doc.config, doc.configs![0].id);
  removeConfig(doc, doc.configs![0].id);
  assert.equal(doc.configs, undefined);
  assert.equal(doc.config, undefined);
});

test("in an assembly, a placement takes a configuration: alone it switches the part, else it gets a part of its own", async () => {
  const { emptyAssembly, addPart, addInstance, setPlacementConfig } = await import("../src/assembly.ts");
  const doc = part();
  const long = addConfig(doc, "Long");
  doc.params![0].expr = "80";
  syncConfig(doc);
  applyParams(doc);
  const def = doc.configs![0];
  const asm = emptyAssembly();
  const a = addPart(asm, doc);
  // One placement: the part switches as a whole.
  assert.equal(setPlacementConfig(asm, a.id, def.id), true);
  assert.equal(asm.parts.length, 1);
  assert.equal((asm.parts[0].doc.features[1] as any).distance, 40);
  // A second placement asks for Long: a part of its own, named for the configuration.
  const b = addInstance(asm, asm.parts[0].id);
  assert.equal(setPlacementConfig(asm, b.id, long.id), true);
  assert.equal(asm.parts.length, 2);
  const made = asm.parts[1];
  assert.equal(made.name, "Bar (Long)");
  assert.equal(made.variantOf, asm.parts[0].id);
  assert.equal((made.doc.features[1] as any).distance, 80);
  assert.equal(b.name, "Bar (Long):1");
  // The first placement asks for Long as well: it joins that part, and no third part is made.
  assert.equal(setPlacementConfig(asm, a.id, long.id), true);
  assert.equal(a.part, made.id);
  assert.deepEqual(asm.parts.map((p) => p.name), ["Bar (Long)"], "the part left with no placement leaves the assembly");
  assert.equal(setPlacementConfig(asm, a.id, long.id), false, "nothing to change");
});

test("a renamed parameter keeps its value in the configuration not in use, and switching back still works", () => {
  const doc = part();
  doc.params!.push({ name: "H", expr: "L / 2" });
  applyParams(doc);
  const long = addConfig(doc, "Long");
  doc.params![0].expr = "80";
  syncConfig(doc);
  applyParams(doc);
  // In Long, L becomes Len; Default still holds 40 for the same parameter, and H uses the new name in both.
  renameParam(doc, "L", "Len");
  doc.params![0].name = "Len";
  syncConfig(doc);
  const def = doc.configs![0];
  assert.deepEqual(def.params, { Len: "40", H: "Len / 2" });
  assert.deepEqual(long.params, { Len: "80", H: "Len / 2" });
  useConfig(doc, def.id);
  assert.equal(doc.params![0].expr, "40");
  assert.equal((doc.features[1] as any).distance, 40);
  assert.equal((doc.features[1] as any).exprs.distance, "Len");
});
