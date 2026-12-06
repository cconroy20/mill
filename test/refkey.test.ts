// References stored without a name (parts saved before names existed): the engine reports the name each one resolved to.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { refKey } from "../src/refkey.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

test("an unnamed edge and an unnamed face come back with names; named references are left alone", () => {
  const base: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ];
  const r0 = new Engine().rebuild(base);
  const edge = r0.edges!.find((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.99)!;
  const top = r0.faces!.find((f) => f.planar && f.n[2] > 0.99)!;
  const old = { m: edge.m, d: edge.d, type: edge.type, len: edge.len, adj: edge.adj }; // as saved before names
  const feats: Feature[] = [
    ...base,
    { id: "f", type: "fillet", name: "f", radius: 2, edges: [old] },
    { id: "h", type: "shell", name: "h", thickness: 1, faces: [{ c: top.c, n: top.n }] },
  ];
  const r = new Engine().rebuild(feats);
  assert.deepEqual(r.errors, {});
  assert.equal(r.names![refKey(old)], edge.name);
  assert.ok(r.names![refKey({ c: top.c, n: top.n })]);
  // With the names written in, nothing more is reported.
  (feats[2] as any).edges[0].name = r.names![refKey(old)];
  (feats[3] as any).faces[0].name = r.names![refKey({ c: top.c, n: top.n })];
  const r2 = new Engine().rebuild(feats);
  assert.deepEqual(r2.errors, {});
  assert.equal(r2.names, undefined);
});
