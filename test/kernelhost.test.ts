// The requests the kernel answers for a whole assembly: a part whose build is not held is an error, not a part left out.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { answer } from "../src/kernelhost.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const block: Feature[] = [
  { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
];
const ready = Promise.resolve();
const at = (id: string, key: string, x: number) => ({ id, name: id, key, pos: [x, 0, 0], quat: [0, 0, 0, 1] });

test("the overlap check uses the parts built for it, and refuses a part whose build the kernel no longer holds", async () => {
  const built = await answer(ready, { id: 1, type: "buildPart", payload: { key: "p1", features: block, body: true } });
  assert.equal(built.reply.ok, true);
  const ok = await answer(ready, { id: 2, type: "asmOverlaps", payload: { items: [at("a", "p1", 0), at("b", "p1", 5)] } });
  assert.equal(ok.reply.ok, true);
  assert.equal(ok.reply.result.length, 1);
  const lost = await answer(ready, { id: 3, type: "asmOverlaps", payload: { items: [at("a", "p1", 0), at("b", "gone", 5)] } });
  assert.equal(lost.reply.ok, false);
  assert.match(lost.reply.error!, /2 different parts, more than the [\d,]+ the kernel holds at once/);
  await answer(ready, { id: 4, type: "forgetParts", payload: { keys: ["p1"] } });
});
