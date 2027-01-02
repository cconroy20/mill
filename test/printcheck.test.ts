// Checks before 3D printing: the area that needs support, the best face for the bed, the bed frame, wall thickness, hole clearance.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { nearRel } from "./near.ts";
import { Engine } from "../src/engine.ts";
import { bedChoices, bedFrame, fitsBed, onBed, overhangArea, packPlates, wallCheck, withHoleClearance } from "../src/printcheck.ts";
import { to3MFPlate } from "../src/meshexport.ts";
import { DEFAULT_PRINTER, PRINTERS, PRINT_DEFAULTS, savedPrinter } from "../src/printers.ts";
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
const near = nearRel(1e-3);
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

test("bed frame: a face tilted from the horizontal lies flat on the bed, and the part keeps its shape and size", async () => {
  const mesh = (await build(tee)).mesh!;
  const volume = (q: ArrayLike<number>) => {
    let v = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [3 * mesh.indices[t], 3 * mesh.indices[t + 1], 3 * mesh.indices[t + 2]];
      v += (q[a] * (q[b + 1] * q[c + 2] - q[b + 2] * q[c + 1]) - q[a + 1] * (q[b] * q[c + 2] - q[b + 2] * q[c]) + q[a + 2] * (q[b] * q[c + 1] - q[b + 1] * q[c])) / 6;
    }
    return v;
  };
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (const up of [1, -1])
    for (const tilt of [0, 1, 5, 15, 25, 26, 45, 90])
      for (const around of [0, 30, 90, 200]) {
        const [t, a] = [(tilt * Math.PI) / 180, (around * Math.PI) / 180];
        const frame = bedFrame(mesh, [Math.sin(t) * Math.cos(a), Math.sin(t) * Math.sin(a), up * Math.cos(t)], [256, 256]);
        const axes = [frame.x, frame.y, frame.z];
        const at = `tilt ${tilt}, around ${around}, up ${up}`;
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) assert.ok(Math.abs(dot(axes[i], axes[j]) - (i === j ? 1 : 0)) < 1e-9, `${at}: axes ${i} and ${j}`);
        const laid = onBed(mesh, frame).positions;
        near(volume(laid), 40 * 40 * 5 + 10 * 10 * 20);
        let lo = Infinity;
        for (let i = 2; i < laid.length; i += 3) lo = Math.min(lo, laid[i]);
        assert.ok(Math.abs(lo) < 1e-3, `${at}: the lowest point is at ${lo}`);
      }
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

test("pieces are laid on plates in rows, turned where that is the only way to fit, with a new plate when one is full", () => {
  const bed: [number, number] = [100, 100];
  // Four pieces of 40 x 40 on a 100 mm bed with 6 mm gaps: two to a row, two rows.
  const four = packPlates([[40, 40], [40, 40], [40, 40], [40, 40]], bed);
  assert.deepEqual(four.map((p) => [p.plate, p.x, p.y]), [[0, 6, 6], [0, 52, 6], [0, 6, 52], [0, 52, 52]]);
  // A fifth goes to a second plate.
  assert.equal(packPlates([[40, 40], [40, 40], [40, 40], [40, 40], [40, 40]], bed)[4].plate, 1);
  // No two pieces on one plate overlap, and none leaves the bed.
  const sizes: [number, number][] = [[60, 20], [30, 30], [50, 10], [20, 20], [70, 30], [10, 10], [45, 45]];
  const spots = packPlates(sizes, bed);
  const boxes = spots.map((p, k) => ({ plate: p.plate, x0: p.x, y0: p.y, x1: p.x + (p.turned ? sizes[k][1] : sizes[k][0]), y1: p.y + (p.turned ? sizes[k][0] : sizes[k][1]) }));
  for (const b of boxes) assert.ok(b.x0 >= 6 - 1e-9 && b.y0 >= 6 - 1e-9 && b.x1 <= 94 + 1e-9 && b.y1 <= 94 + 1e-9, JSON.stringify(b));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    assert.ok(a.plate !== b.plate || a.x1 <= b.x0 + 1e-9 || b.x1 <= a.x0 + 1e-9 || a.y1 <= b.y0 + 1e-9 || b.y1 <= a.y0 + 1e-9, `pieces ${i} and ${j} overlap`);
  }
  // A long piece that fits only along Y is turned; a piece too large either way gets a plate of its own and a mark.
  const odd = packPlates([[20, 85], [300, 20]], [50, 100]);
  assert.equal(odd[0].turned, false, "20 x 85 fits a 50 x 100 bed as given");
  assert.equal(packPlates([[85, 20]], [50, 100])[0].turned, true);
  assert.equal(odd[1].tooLarge, true);
  assert.notEqual(odd[1].plate, odd[0].plate);
});

test("a plate file holds each distinct part once and places each copy", () => {
  const tri = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 5, 0, 0, 0, 3]), normals: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 0, 2, 3]) };
  const data = to3MFPlate([{ name: "Wedge <A>", mesh: tri, size: [10, 5] }], [{ object: 0, x: 6, y: 6 }, { object: 0, x: 30, y: 6, turned: true }], "plate");
  const text = Buffer.from(data).toString("latin1");
  assert.ok(text.includes('unit="millimeter"'));
  assert.equal((text.match(/<object /g) ?? []).length, 1);
  // The name is kept, with the characters XML reserves written as entities.
  assert.ok(text.includes('name="Wedge &lt;A&gt;"'));
  assert.deepEqual([...text.matchAll(/<item objectid="(\d+)" transform="([^"]+)"/g)].map((m) => [m[1], m[2]]), [["1", "1 0 0 0 1 0 0 0 1 6 6 0"], ["1", "0 1 0 -1 0 0 0 0 1 35 6 0"]]);
  // The turned copy: the corner (10, 5) of the piece goes to (35 - 5, 6 + 10) = (30, 16), inside the box that starts at (30, 6).
  const m = "0 1 0 -1 0 0 0 0 1 35 6 0".split(" ").map(Number);
  const at = (x: number, y: number) => [x * m[0] + y * m[3] + m[9], x * m[1] + y * m[4] + m[10]];
  assert.deepEqual(at(10, 5), [30, 16]);
  assert.deepEqual(at(0, 0), [35, 6]);
});

test("the panel starts on the H2D; settings saved before version 2 hold the P1S as the default of that time, not as a choice", () => {
  assert.equal(DEFAULT_PRINTER, "h2d");
  assert.deepEqual(PRINTERS.find((p) => p.id === DEFAULT_PRINTER)!.bed, [350, 320, 325]);
  assert.equal(savedPrinter(undefined, undefined), "h2d");
  assert.equal(savedPrinter("p1s", undefined), "h2d");
  assert.equal(savedPrinter("p1s", 2), "p1s");
  assert.equal(savedPrinter("a1mini", undefined), "a1mini");
  assert.equal(savedPrinter("nonesuch", 2), "h2d");
});
