// The thruster of Window > Make a Part, as the tutorial builds the part (fixtures/thruster.mill, saved from the app at
// the start of the last chapter). Each feature of the tutorial must rebuild on each kernel, and the wall thickness t
// must drive the part as in the tutorial.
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

const load = (): PartDocument => JSON.parse(fs.readFileSync(new URL("./fixtures/thruster.mill", import.meta.url), "utf8"));
const size = (r: ReturnType<Engine["rebuild"]>) => r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(4));

test("the thruster of Make a Part rebuilds as one valid, closed solid, 100 x 148 x 185 mm", () => {
  const doc = load();
  assert.deepEqual(
    doc.features.filter((f) => f.type !== "sketch").map((f) => f.type),
    ["revolve", "shell", "extrude", "pushpull", "fillet", "chamfer", "hole", "pattern", "plane", "loft", "hole", "revolve", "sweep", "mirror", "extrude"],
  );
  const r = new Engine().rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  assert.deepEqual(size(r), [100, 148, 185]);
  // 260,958 mm³ from the browser (WebAssembly) when the fixture was saved.
  assert.ok(Math.abs(r.volume - 260958) < 0.005 * 260958, `volume ${r.volume}`);
});

test("t = 2.5 thins the walls of the thruster, and the features built on the walls follow", () => {
  const doc = load();
  doc.params!.find((p) => p.name === "t")!.expr = "2.5";
  assert.deepEqual(applyParams(doc).problems, []);
  const r = new Engine().rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.deepEqual(size(r), [100, 148, 185]);
  // 248,553 mm³ in the browser at t = 2.5.
  assert.ok(Math.abs(r.volume - 248553) < 0.005 * 248553, `volume ${r.volume}`);
});
