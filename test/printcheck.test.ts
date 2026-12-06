// Checks before 3D printing: the area that needs support, the best face for the bed, the bed frame, wall thickness, hole clearance.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { bedChoices, bedFrame, fitsBed, onBed, overhangArea, wallCheck, withHoleClearance } from "../src/printcheck.ts";
import { PRINTERS, PRINT_DEFAULTS } from "../src/printers.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const XY = { kind: "base", name: "XY" };
const build = async (features: Feature[]) => {
  const eng = new Engine();
  await eng.prepare(features);
  const r = eng.rebuild(features);
  assert.deepEqual(r.errors, {});
  return r;
};
const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `expected ${b}, got ${a}`);
// A plate 40 x 40 x 5 with a post 10 x 10 x 20 on top: a T seen from the side.
const tee = [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" },
  { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XY", offset: 5 }, profiles: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] },
  { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 20, op: "add" },
] as Feature[];

test("the area that needs support depends on which way the part is laid", async () => {
  const r = await build(tee);
  const mesh = r.mesh!;
  // As modeled, the plate lies on the bed and nothing hangs.
  near(overhangArea(mesh, [0, 0, -1], 30), 0);
  // Upside down, the part stands on the top of the post and the plate hangs: 40 x 40 less the post.
  near(overhangArea(mesh, [0, 0, 1], 30), 1600 - 100);
  // On an edge of the plate, one side of the post faces the bed from above: 10 x 20.
  near(overhangArea(mesh, [1, 0, 0], 30), 200);
  // A vertical wall leans 90 degrees from the horizontal and needs no support at any setting below that.
  near(overhangArea(mesh, [0, 0, -1], 80), 0);
});

test("the choices for the bed are in order of merit, with the part as modeled first here", async () => {
  const r = await build(tee);
  const choices = bedChoices(r.mesh!, r.faces, PRINT_DEFAULTS.supportAngle);
  // Six flat directions: the bottom, the top of the post, and the four edges of the plate.
  assert.equal(choices.length, 6);
  const best = choices[0];
  assert.deepEqual(best.down.map((v) => Math.round(v) + 0), [0, 0, -1]);
  assert.equal(best.asModeled, true);
  near(best.overhang, 0);
  near(best.contact, 1600);
  near(best.height, 25);
  assert.ok(best.face !== undefined && r.faces.find((f) => f.id === best.face)!.n[2] < -0.99);
  // The worst is the part stood on the post.
  const worst = choices[choices.length - 1];
  assert.deepEqual(worst.down.map((v) => Math.round(v) + 0), [0, 0, 1]);
  near(worst.contact, 100);
  // The top face of the plate is flat but cannot rest on the bed (the post is in the way): the top of the post stands for that direction.
  assert.equal(choices.filter((c) => Math.round(c.down[2]) === 1).length, 1);
});

test("the part laid on the bed: long side along X, lowest point on the bed, in the middle of the bed", async () => {
  const r = await build(tee);
  const bed = PRINTERS.find((p) => p.id === "p1s")!.bed;
  assert.deepEqual(bed, [256, 256, 250]);
  const frame = bedFrame(r.mesh!, [1, 0, 0], [bed[0], bed[1]]);
  assert.deepEqual(frame.size.map((v) => +v.toFixed(6)), [40, 25, 40]);
  const laid = onBed(r.mesh!, frame);
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < laid.positions.length; i += 3) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], laid.positions[i + a]); hi[a] = Math.max(hi[a], laid.positions[i + a]); }
  near(lo[2], 0, 1e-5);
  near((lo[0] + hi[0]) / 2, 128, 1e-5);
  near((lo[1] + hi[1]) / 2, 128, 1e-5);
  near(hi[2] - lo[2], 40, 1e-5);
  // Turned, not mirrored: the frame is right-handed.
  const [x, y, z] = [frame.x, frame.y, frame.z];
  near(x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0]) + x[2] * (y[0] * z[1] - y[1] * z[0]), 1);
  assert.equal(fitsBed(frame.size, bed), true);
  assert.equal(fitsBed([300, 100, 50], bed), false);
  assert.equal(fitsBed([100, 250, 50], bed), true);
  assert.equal(fitsBed([100, 100, 251], bed), false);
  assert.equal(fitsBed([200, 200, 100], PRINTERS.find((p) => p.id === "a1mini")!.bed), false);
});

test("wall thickness: a tube with half-millimeter walls is found thin, a solid block is not", async () => {
  const tube = await build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }, { type: "rect", x: 0, y: 0, w: 19, h: 19 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ] as Feature[]);
  const w = wallCheck(tube.mesh!, PRINT_DEFAULTS.minWall);
  near(w.thinnest, 0.5, 1e-3);
  assert.ok(w.faces.length >= 8, `faces with a thin wall behind: ${w.faces.length}`);
  assert.ok(w.samples > 0);
  const block = await build([
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ] as Feature[]);
  const b = wallCheck(block.mesh!, PRINT_DEFAULTS.minWall);
  near(b.thinnest, 10, 1e-3);
  assert.deepEqual(b.faces, []);
});

test("hole clearance grows the holes of the Hole tool and nothing else", () => {
  const features = [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 2.5 }] },
    { id: "h", type: "hole", name: "h", face: {}, positions: [[0, 0]], kind: "counterbore", standard: "iso", size: "M4", fit: "normal", diameter: 4.5, throughAll: true, depth: 0, cboreDia: 8, cboreDepth: 4.4, exprs: { diameter: "d", depth: "t" } },
  ] as unknown as Feature[];
  assert.equal(withHoleClearance(features, 0), features);
  const grown = withHoleClearance(features, 0.2);
  assert.equal(grown[0], features[0]);
  const h = grown[1] as any;
  near(h.diameter, 4.7);
  near(h.cboreDia, 8.2);
  assert.equal(h.cboreDepth, 4.4);
  assert.equal(h.custom, true);
  assert.deepEqual(h.exprs, { depth: "t" });
  assert.equal((features[1] as any).diameter, 4.5, "the part itself is unchanged");
});
