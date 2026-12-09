// The Orient that lays a part opened from a file on its ground (src/ground.ts). Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { groundOf } from "../src/ground.ts";
import { resolveFace, resolvePlane } from "../src/match.ts";
import type { Feature, PlaneRef, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const sketch = (id: string, plane: PlaneRef, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane, profiles });
const extrude = (id: string, sk: string, distance: number, op: "add" | "cut" = "add", extra = {}): Feature => ({ id, type: "extrude", name: id, sketch: sk, distance, op, ...extra });

/** groundOf on the part, and the part again with the Orient it gives. */
async function grounded(doc: Feature[]) {
  const e = new Engine();
  await e.prepare(doc);
  const before = e.rebuild(doc);
  const g = groundOf(before);
  let after = null;
  if (g) {
    const all = [...doc, { id: "or", type: "orient", name: "Orient", face: g.face, spin: g.spin } as Feature];
    await e.prepare(all);
    after = e.rebuild(all);
  }
  e.dispose();
  return { before, g, after };
}

const size = (b: { min: number[]; max: number[] }) => b.max.map((x, k) => x - b.min[k]);

test("a part that rests on its bottom gets no Orient", async () => {
  const { g } = await grounded([sketch("s", { kind: "base", name: "XY" }, [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }]), extrude("e", "s", 12)]);
  assert.equal(g, null);
});

test("a plate standing on edge is laid on a broad face, the long side along x", async () => {
  // Drawn on the YZ plane: 80 along y, 50 along z, 12 thick along x.
  const { before, g, after } = await grounded([sketch("s", { kind: "base", name: "YZ" }, [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }]), extrude("e", "s", 12)]);
  assert.ok(g);
  assert.equal(Math.abs(g.face.n[0]), 1);
  // Turned onto that face, the plate has the long side along y; the spin puts the long side along x.
  assert.equal(g.spin, 90);
  assert.deepEqual(after!.errors, {});
  assert.ok(Math.abs(after!.volume - before.volume) < 1e-6 * before.volume);
  const [dx, dy, dz] = size(after!.bbox!);
  assert.ok(Math.abs(dx - 80) < 1e-6 && Math.abs(dy - 50) < 1e-6 && Math.abs(dz - 12) < 1e-6, `${dx} ${dy} ${dz}`);
  assert.ok(Math.abs(after!.bbox!.min[2]) < 1e-9);
  assert.equal(groundOf(after!), null);
});

test("a long side that lies along x after the part is laid down is not turned", async () => {
  // Drawn on the YZ plane: 30 along y, 90 along z, 6 thick along x. Laid on the broad face, the long side lies along x.
  const { g, after } = await grounded([sketch("s", { kind: "base", name: "YZ" }, [{ type: "rect", x: 0, y: 0, w: 30, h: 90 }]), extrude("e", "s", 6)]);
  assert.ok(g);
  assert.equal(g.spin, 0);
  assert.deepEqual(after!.errors, {});
  const [dx, dy, dz] = size(after!.bbox!);
  assert.ok(Math.abs(dx - 90) < 1e-6 && Math.abs(dy - 30) < 1e-6 && Math.abs(dz - 6) < 1e-6, `${dx} ${dy} ${dz}`);
});

test("of two planes with the same footprint, the part rests on the one nearer the center of mass", async () => {
  // A block 60 x 40 x 20 on XY with a slot across the bottom: the bottom is two faces of 60 x 15 with the footprint
  // of the top, and the slot lifts the center of mass, so the part is laid on its top.
  const { g, after } = await grounded([
    sketch("s", { kind: "base", name: "XY" }, [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }]),
    extrude("e", "s", 20),
    sketch("c", { kind: "base", name: "XZ" }, [{ type: "rect", x: 0, y: 2.5, w: 70, h: 5 }]),
    extrude("k", "c", 10, "cut", { symmetric: true }),
  ]);
  assert.ok(g);
  assert.deepEqual(g.face.n, [0, 0, 1]);
  assert.deepEqual(after!.errors, {});
  assert.ok(Math.abs(after!.bbox!.min[2]) < 1e-9);
});

test("a bottom of concentric faces, which no face reference tells apart, is found as a plane", async () => {
  // A disk (radius 30, 10 thick, drawn on XZ) with a ring groove in each face: each face of the disk is a center disk
  // and an outer ring, in one plane and with the same center.
  const ring: Profile[] = [{ type: "circle", x: 0, y: 0, r: 20 }, { type: "circle", x: 0, y: 0, r: 10 }];
  const doc = [
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "circle", x: 0, y: 0, r: 30 }]),
    extrude("e", "s", 10, "add", { symmetric: true }),
    sketch("a", { kind: "base", name: "XZ", offset: 5 }, ring),
    extrude("ca", "a", 4, "cut", { symmetric: true }),
    sketch("b", { kind: "base", name: "XZ", offset: -5 }, ring),
    extrude("cb", "b", 4, "cut", { symmetric: true }),
  ];
  // The part comes in from a STEP file, as a solid whose faces carry no names.
  const src = new Engine();
  await src.prepare(doc);
  src.rebuild(doc);
  const data = await src.exportSTEP().text();
  src.dispose();
  const { before, g, after } = await grounded([{ id: "i", type: "import", name: "Import", format: "step", data } as Feature]);
  assert.ok(g);
  assert.equal(Math.abs(g.face.n[1]), 1);
  const diag = Math.hypot(...size(before.bbox!));
  assert.equal(resolveFace(before.faces, g.face, diag).how, "ambiguous");
  assert.equal(resolvePlane(before.faces, g.face, diag).how, "signature");
  assert.deepEqual(after!.errors, {});
  const [dx, dy, dz] = size(after!.bbox!);
  assert.ok(Math.abs(dx - 60) < 1e-3 && Math.abs(dy - 60) < 1e-3 && Math.abs(dz - 10) < 1e-6, `${dx} ${dy} ${dz}`);
  assert.ok(Math.abs(after!.bbox!.min[2]) < 1e-9);
});

test("a part on small feet stands on the feet, though a face elsewhere has more area", async () => {
  // A column 20 x 20 x 100 on a cross of arms, with a pad under the end of each arm. The top of the column (400 mm²)
  // has more flat area than the four pads together (144 mm²); the pads give the steadier footing.
  const XY = { kind: "base", name: "XY" } as const;
  const doc: Feature[] = [
    sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }]),
    extrude("e1", "s1", 100),
    sketch("s2", XY, [{ type: "rect", x: 0, y: 0, w: 84, h: 6 }]),
    extrude("e2", "s2", 4),
    sketch("s3", XY, [{ type: "rect", x: 0, y: 0, w: 6, h: 84 }]),
    extrude("e3", "s3", 4),
    sketch("s4", XY, [39, -39].flatMap((d) => [{ type: "rect", x: d, y: 0, w: 6, h: 6 }, { type: "rect", x: 0, y: d, w: 6, h: 6 }] as Profile[])),
    extrude("e4", "s4", 3, "add", { flip: true }),
  ];
  const upright = await grounded(doc);
  assert.deepEqual(upright.before.errors, {});
  assert.equal(upright.g, null);
  // Stood on the top of the column, the part is turned back onto the pads.
  const onHead: Feature = { id: "oh", type: "orient", name: "oh", face: { c: [0, 0, 100], n: [0, 0, 1] }, spin: 0 };
  const { g, after } = await grounded([...doc, onHead]);
  assert.ok(g, "an Orient for the part stood on its head");
  assert.deepEqual(after!.errors, {});
  assert.ok(Math.abs(after!.bbox!.min[2]) < 1e-6);
  // The pads are at the bottom: the smallest cross-section of the part is at the top.
  const top = after!.faces!.filter((f) => f.planar && f.n[2] > 0.999).sort((a, b) => b.c[2] - a.c[2])[0];
  assert.ok(Math.abs(top.area - 400) < 1e-6, `the top face has area ${top.area}`);
});
