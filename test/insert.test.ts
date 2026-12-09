// Hardware into holes: the seat a head finds in the holes of the Sample Plate, and holes that match a picked hole.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { FaceMeta } from "../src/engine.ts";
import { holesLike, seatInHole } from "../src/insert.ts";
import { hardwareSeat, sizeForBore } from "../src/hardware.ts";
import type { PartDocument } from "../src/model.ts";

let faces: FaceMeta[];
before(async () => {
  await initKernel();
  const doc = JSON.parse(fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8")) as PartDocument;
  const e = new Engine();
  const r = e.rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  faces = r.faces;
});
const near = (a: number, b: number, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
// The plate is 8 thick with four counterbored M4 holes at (+-23, +-13) and a 10 mm bore through an 18 mm boss that rises to z = 18.
const round = (x: number, y: number, r?: number) => faces.filter((f) => f.axis && Math.abs(f.axis.d[2]) > 0.999 && Math.hypot(f.axis.p[0] - x, f.axis.p[1] - y) < 1e-3 && (r === undefined || Math.abs(f.axis.r - r) < 1e-3));

test("a counterbored hole: a head that fits goes down to the floor of the counterbore, a wide head stays on top", () => {
  const all = round(23, 13);
  assert.equal(all.length, 2);
  const [bore, cbore] = [...all].sort((a, b) => a.axis!.r - b.axis!.r);
  const head = hardwareSeat("shcs", "M4").head; // 7 mm
  assert.ok(2 * cbore.axis!.r >= head, `the counterbore takes the head: ${2 * cbore.axis!.r}`);
  const floorZ = Math.max(bore.c[2] * 2 - 0, 0); // the bore runs from z = 0 up to the floor, so the floor is at twice its mid height
  for (const picked of [bore, cbore]) {
    const s = seatInHole(faces, picked, [0.3, 0.2, 1], head)!;
    assert.ok(s, "a seat is found");
    assert.equal(s.bore.id, bore.id);
    near(s.diameter, 2 * bore.axis!.r);
    assert.deepEqual(s.out, [0, 0, 1]);
    near(s.point[2], floorZ); near(s.point[0], 23); near(s.point[1], 13);
    assert.ok(s.face.planar && s.face.n[2] > 0.999);
    assert.ok(s.point[2] > 0.5 && s.point[2] < 7.5, `the floor lies inside the plate: ${s.point[2]}`);
  }
  // A head wider than the counterbore rests on the top of the plate.
  const wide = seatInHole(faces, bore, [0, 0, 1], 2 * cbore.axis!.r + 2)!;
  near(wide.point[2], 8);
  // From below, the head meets the underside of the plate.
  const under = seatInHole(faces, cbore, [0.1, 0, -1], head)!;
  near(under.out[2], -1);
  near(under.point[2], 0);
  assert.ok(under.face.n[2] < -0.999);
});

test("the bore through the boss: the seat is the top of the boss from above and the underside from below", () => {
  const [bore] = round(0, 0, 5);
  assert.ok(bore, "the 10 mm bore");
  const top = seatInHole(faces, bore, [0, 0, 1], 16)!;
  near(top.point[2], 18);
  near(top.diameter, 10);
  const bottom = seatInHole(faces, bore, [0, 0, -1], 16)!;
  near(bottom.point[2], 0);
  // A pin that fills the bore ends level with the top of the boss.
  assert.equal(sizeForBore("pin", top.diameter), "10");
  near(seatInHole(faces, bore, [0, 0, 1], hardwareSeat("pin", "10", 20).head)!.point[2], 18);
});

test("holes like the picked one: the four corner holes, and the size of screw for the bore", () => {
  const bore = round(23, 13).sort((a, b) => a.axis!.r - b.axis!.r)[0];
  const like = holesLike(faces, bore);
  assert.equal(like.length, 4);
  assert.equal(like[0].id, bore.id);
  assert.deepEqual(like.map((f) => `${Math.round(f.axis!.p[0])},${Math.round(f.axis!.p[1])}`).sort(), ["-23,-13", "-23,13", "23,-13", "23,13"]);
  // The bore of the boss has no twin.
  assert.equal(holesLike(faces, round(0, 0, 5)[0]).length, 1);
  assert.equal(sizeForBore("shcs", 2 * bore.axis!.r), "M4"); // an M4 clearance hole
  assert.equal(sizeForBore("shcs", 1.2), null);
  assert.equal(sizeForBore("washer", 6.6), "M6");
});

test("every family has a seat: a bearing face, a round face and a diameter that passes a bore", async () => {
  const { HARDWARE, hardwareDoc, hardwareDiameter } = await import("../src/hardware.ts");
  for (const f of HARDWARE) {
    for (const size of [f.sizes[0], f.sizes[f.sizes.length - 1]]) {
      const hs = hardwareSeat(f.kind, size, 30);
      const e = new Engine();
      const r = e.rebuild(hardwareDoc(f.kind, size, f.lengths || f.kind === "fhcs" ? 30 : undefined).features);
      assert.deepEqual(r.errors, {}, `${f.kind} ${size}`);
      // The built part has the flat face and the round face that the insert tool mates.
      const flat = r.faces.filter((q) => q.planar && q.n[2] * hs.plane.n[2] > 0.999 && Math.abs(q.c[2] - hs.plane.p[2]) < 1e-6);
      const round = r.faces.filter((q) => q.axis && Math.abs(q.axis.r - hs.round) < 1e-6 && Math.abs(q.axis.d[2]) > 0.999);
      assert.ok(flat.length >= 1, `${f.kind} ${size}: bearing face`);
      assert.ok(round.length >= 1, `${f.kind} ${size}: round face of radius ${hs.round}`);
      assert.ok(hs.head > hardwareDiameter(f.kind, size) - 1e-9, `${f.kind} ${size}: head wider than the shank`);
      // A bore gives the diameter only. Inch sizes come in a coarse and a fine thread of one diameter: the bore takes
      // the first of the family, the coarse thread (1 1/2-6 for 1 1/2-12), or the fine one where there is no coarse.
      const d = hardwareDiameter(f.kind, size);
      assert.equal(sizeForBore(f.kind, d), f.sizes.find((z) => hardwareDiameter(f.kind, z) === d), `${f.kind} ${size}`);
    }
  }
});

test("half faces of an imported hole count as one hole with the full length", () => {
  // Two half cylinders of radius 3 and length 10 about the Z axis, with the flat faces at both ends.
  const r = 3, h = 10, off = (2 * r) / Math.PI, area = Math.PI * r * h;
  const half = (id: number, side: number): FaceMeta => ({ id, c: [side * off, 0, 5], n: [side, 0, 0], planar: false, type: "CYLINDRE", area, axis: { p: [0, 0, 0], d: [0, 0, 1], r } }) as FaceMeta;
  const flat = (id: number, z: number, nz: number): FaceMeta => ({ id, c: [8, 0, z], n: [0, 0, nz], planar: true, type: "PLANE", area: 400 }) as FaceMeta;
  const fs2 = [half(1, 1), half(2, -1), flat(3, 10, 1), flat(4, 0, -1)];
  const s = seatInHole(fs2, fs2[0], [0, 0, 1], 9)!;
  near(s.point[2], 10);
  assert.equal(s.face.id, 3);
  assert.equal(holesLike(fs2, fs2[0]).length, 1);
});
