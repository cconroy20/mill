// The mesh measures of the helix check (src/sldprt/meshgap.ts, helixCheck in src/sldprt/features.ts) on known shapes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { R } from "../src/kernel/index.ts";
import { helixCheck } from "../src/sldprt/features.ts";
import { MeshTree, meshVolume, pointTriangleDist2 } from "../src/sldprt/meshgap.ts";

await initKernel();

/** The twelve triangles of an axis-aligned box. */
function boxMesh(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const positions = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { positions, indices };
}

test("pointTriangleDist2: over the face, past an edge and past a corner", () => {
  const t = [0, 0, 0, 1, 0, 0, 0, 1, 0] as const;
  assert.ok(Math.abs(pointTriangleDist2(0.25, 0.25, 2, ...t) - 4) < 1e-12);
  assert.ok(Math.abs(pointTriangleDist2(0.5, -1, 0, ...t) - 1) < 1e-12);
  assert.ok(Math.abs(pointTriangleDist2(2, 2, 0, ...t) - 4.5) < 1e-12);
  assert.ok(Math.abs(pointTriangleDist2(-1, -1, 0, ...t) - 2) < 1e-12);
});

test("MeshTree and meshVolume: distance to a box, and its volume, whichever way the triangles turn", () => {
  const m = boxMesh(0, 0, 0, 2, 3, 4);
  const tree = new MeshTree(m);
  assert.ok(Math.abs(tree.distance(1, 1, 5) - 1) < 1e-12);
  assert.ok(Math.abs(tree.distance(1, 1, 1) - 1) < 1e-12);
  assert.ok(Math.abs(tree.distance(5, 7, 8) - Math.hypot(3, 4, 4)) < 1e-12);
  assert.ok(Math.abs(meshVolume(m) - 24) < 1e-12);
  assert.ok(Math.abs(meshVolume({ positions: m.positions, indices: m.indices.slice().reverse() }) - 24) < 1e-12);
  assert.equal(new MeshTree({ positions: [], indices: [] }).distance(0, 0, 0), Infinity);
});

test("helixCheck: a box matches a copy of itself, and not one moved by 0.05 mm or grown by 0.2%", () => {
  const cyl = (r: number, h: number, x = 0) => R.makeBox([x - r, -r, 0], [x + r, r, h]);
  const a = cyl(5, 20);
  assert.ok(helixCheck(a, cyl(5, 20), 1e-3 * 2000).ok);
  const moved = helixCheck(a, cyl(5, 20, 0.05), 1e-3 * 2000);
  assert.ok(!moved.ok);
  assert.ok(moved.maxDist > 0.04);
  const grown = helixCheck(a, cyl(5, 20.04), 1e-4 * 2000);
  assert.ok(!grown.ok);
});
