// The fuzzy argument of the boolean: both kernels take it, the plain boolean stays the default, and a fuzzy value of
// 1e-4 mm leaves the result of ordinary solids as it was. (No pair of synthetic solids that the plain boolean refuses
// and the fuzzy one combines was found, so this tests the plumbing alone.) Run with MILL_KERNEL=native or wasm.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { K, R } from "../src/kernel/index.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const block = (x: number): Feature[] => [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x, y: 10, w: 40, h: 20 }] },
  { id: "a", type: "extrude", name: "a", sketch: "s", distance: 10, op: "add" } as Feature,
];
const shapeOf = (x: number) => {
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(block(x)).errors, {});
  return eng.bodyList[0].shape;
};

test("a fuzzy value of 1e-4 mm leaves the fuse of two blocks that share a face as the plain fuse made it", () => {
  const a = shapeOf(20), b = shapeOf(60);
  const plain = K.boolean(a, b, "add");
  const fuzzy = K.boolean(a, b, "add", 1e-4);
  const none = K.boolean(a, b, "add", 0);
  assert.ok(Math.abs(R.measureVolume(plain.shape) - 16000) < 1e-6);
  assert.ok(Math.abs(R.measureVolume(fuzzy.shape) - 16000) < 1e-4);
  assert.ok(Math.abs(R.measureVolume(none.shape) - 16000) < 1e-6);
});

test("a fuzzy cut of overlapping blocks removes the same volume", () => {
  const a = shapeOf(20), b = shapeOf(40);
  const fuzzy = K.boolean(a, b, "cut", 1e-4);
  assert.ok(Math.abs(R.measureVolume(fuzzy.shape) - 4000) < 1e-4);
});
