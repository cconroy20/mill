// Holes that line up: the holes and pins of a part from its round faces and mesh, the pairing of the lines of two
// sets of placements, and the report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lineReport, pairLines, placeLine, roundLines } from "../src/lineup.ts";
import type { Placed, RoundFace, RoundLine } from "../src/lineup.ts";
import { axisQuat } from "../src/assembly.ts";
import type { V3 } from "../src/model.ts";

/** A round face along z through (cx, cy), from z0 to z1, over the angles from..to; normals into the hole or out of a pin. */
interface Piece { id: number; c: [number, number]; r: number; z0: number; z1: number; inward: boolean; from?: number; to?: number; n?: number }

function meshOf(pieces: Piece[]): { faces: RoundFace[]; mesh: { positions: number[]; normals: number[]; indices: number[]; faceGroups: { start: number; count: number; faceId: number }[] } } {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const faceGroups: { start: number; count: number; faceId: number }[] = [];
  const faces: RoundFace[] = [];
  for (const q of pieces) {
    const n = q.n ?? 24;
    const from = q.from ?? 0;
    const to = q.to ?? 2 * Math.PI;
    const base = positions.length / 3;
    const start = indices.length;
    for (let k = 0; k <= n; k++) {
      const a = from + ((to - from) * k) / n;
      const s = q.inward ? -1 : 1;
      for (const z of [q.z0, q.z1]) {
        positions.push(q.c[0] + q.r * Math.cos(a), q.c[1] + q.r * Math.sin(a), z);
        normals.push(s * Math.cos(a), s * Math.sin(a), 0);
      }
    }
    for (let k = 0; k < n; k++) {
      const v = base + 2 * k;
      indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
    faceGroups.push({ start, count: indices.length - start, faceId: q.id });
    faces.push({ id: q.id, axis: { p: [q.c[0], q.c[1], 0], d: [0, 0, 1], r: q.r } });
  }
  // A flat face with no axis, as a part has, to be passed over.
  faces.push({ id: 999 });
  return { faces, mesh: { positions, normals, indices, faceGroups } };
}

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

test("a hole, a hole in two halves, a counterbore and a pin are found; a rounded corner is not", () => {
  const { faces, mesh } = meshOf([
    { id: 1, c: [0, 0], r: 1.7, z0: 0, z1: 5, inward: true },
    // One hole in two half faces (an imported solid).
    { id: 2, c: [20, 0], r: 1.7, z0: 0, z1: 5, inward: true, from: 0, to: Math.PI },
    { id: 3, c: [20, 0], r: 1.7, z0: 0, z1: 5, inward: true, from: Math.PI, to: 2 * Math.PI },
    // A counterbore: a wide bore over a narrow one on one line.
    { id: 4, c: [40, 0], r: 1.7, z0: 0, z1: 2, inward: true },
    { id: 5, c: [40, 0], r: 3, z0: 2, z1: 5, inward: true },
    // A rounded inside corner: a quarter of a circle.
    { id: 6, c: [60, 0], r: 2, z0: 0, z1: 5, inward: true, from: 0, to: Math.PI / 2 },
    // A boss standing up from the plate.
    { id: 7, c: [80, 0], r: 4, z0: 5, z1: 12, inward: false },
  ]);
  const lines = roundLines(faces, mesh);
  assert.equal(lines.length, 4, JSON.stringify(lines.map((l) => [l.kind, l.p])));
  const at = (x: number) => lines.find((l) => Math.abs(l.p[0] - x) < 1e-9)!;
  assert.equal(at(0).kind, "hole");
  near(at(0).dia, 3.4);
  near(at(0).t1 - at(0).t0, 5);
  assert.equal(at(20).kind, "hole");
  near(at(20).dia, 3.4);
  near(at(40).dia, 3.4);
  near(at(40).wide, 6);
  near(at(40).t1 - at(40).t0, 5);
  assert.equal(at(60), undefined);
  assert.equal(at(80).kind, "pin");
  near(at(80).dia, 8);
  // No mesh, no lines.
  assert.deepEqual(roundLines(faces, null), []);
});

test("a tube has a hole and a pin on one center line", () => {
  const { faces, mesh } = meshOf([
    { id: 1, c: [0, 0], r: 4, z0: 0, z1: 30, inward: true },
    { id: 2, c: [0, 0], r: 5, z0: 0, z1: 30, inward: false },
  ]);
  const lines = roundLines(faces, mesh);
  assert.deepEqual(lines.map((l) => [l.kind, +l.dia.toFixed(6)]).sort(), [["hole", 8], ["pin", 10]]);
});

test("a line is carried into the assembly by the placement", () => {
  const l: RoundLine = { kind: "hole", p: [10, 0, 0], d: [0, 0, 1], t0: 0, t1: 5, dia: 3.4, wide: 3.4 };
  // A quarter turn about x takes z to -y.
  const w = placeLine(l, [0, 0, 100], axisQuat([1, 0, 0], 90));
  near(w.p[0], 10);
  near(w.p[2], 100);
  near(w.d[1], -1);
});

const hole = (x: number, y: number, z0 = 0, z1 = 5, dia = 3.4): RoundLine => ({ kind: "hole", p: [x, y, z0], d: [0, 0, 1], t0: 0, t1: z1 - z0, dia, wide: dia });
const on = (id: string, lines: RoundLine[]): Placed[] => lines.map((line) => ({ id, name: id, line }));

test("each hole is paired with the parallel hole that lines up, or the nearest that is off, or none", () => {
  const a = on("Plate:1", [hole(0, 0), hole(20, 0), hole(60, 0)]);
  const b = on("Plate:2", [hole(0, 0, 5, 10), hole(20.25, 0, 5, 10), hole(60, 30, 5, 10)]);
  const pairs = pairLines(a, b, 0.01);
  assert.equal(pairs.length, 3);
  const [p0, p1, p2] = pairs;
  assert.equal(p0.b?.line.p[0], 0);
  near(p0.offset, 0);
  near(p0.gap, 0);
  near(p1.offset, 0.25);
  assert.deepEqual(p1.shift.map((v) => +v.toFixed(9)), [0.25, 0, 0]);
  assert.equal(p2.b, null);
  const text = lineReport(pairs, 0.01, "Holes of Plate:1 with Plate:2");
  assert.match(text, /^Holes of Plate:1 with Plate:2: 1 of 3 line up within 0\.010 mm \(1 hole Ø3\.40 with hole Ø3\.40\)\./);
  // One hole lines up and one is off: the two plates space their holes differently, and no move is offered.
  assert.match(text, /The hole Ø3\.40 of Plate:1 at \[20, 0, 2\.5\] is 0\.250 mm off the hole of Plate:2, which lies \[0\.25, 0, 0\] away\. Plate:1 and Plate:2 do not space their holes alike: 1 lines up and 1 does not, so no one move of Plate:1 lines up both\./);
  assert.ok(!text.includes("moving"));
  assert.match(text, /1 has no hole or pin in line: Plate:1 hole Ø3\.40 at \[60, 0, 2\.5\] along z\./);
});

test("holes off by one move are reported together, with the move", () => {
  const xs = [0, 20, 40, 60];
  const pairs = pairLines(on("Bracket:1", xs.map((x) => hole(x, 0))), on("Plate:1", xs.map((x) => hole(x + 0.1, -0.2, 5, 10))), 0.01);
  const text = lineReport(pairs, 0.01, "Holes");
  assert.match(text, /0 of 4 line up/);
  assert.match(text, /4 are off\. 4 holes of Bracket:1 are each 0\.224 mm off the holes of Plate:1; moving Bracket:1 by \[0\.1, -0\.2, 0\] would line up all 4\./);
});

test("the partner that lines up nearest along the line wins; a pair in one set is reported once", () => {
  // Three plates stacked: the hole of the bottom plate pairs with the middle plate, not the top.
  const bottom = on("Bottom", [hole(0, 0, 0, 5)]);
  const middle = on("Middle", [hole(0, 0, 5, 10)]);
  const top = on("Top", [hole(0, 0, 20, 25)]);
  const [p] = pairLines(bottom, [...top, ...middle], 0.01);
  assert.equal(p.b?.name, "Middle");
  // Every plate against every other: two pairs (bottom with middle, top with middle), each once.
  const all = [...bottom, ...middle, ...top];
  const pairs = pairLines(all, all, 0.01);
  assert.deepEqual(pairs.map((q) => [q.a.name, q.b?.name].sort().join("+")).sort(), ["Bottom+Middle", "Middle+Top"]);
  // A hole well off to the side is not a partner at all (the two do not overlap seen along the line).
  assert.equal(pairLines(bottom, on("Far", [hole(10, 0, 5, 10)]), 0.01)[0].b, null);
  // A part is never paired with itself.
  assert.equal(pairLines(bottom, bottom, 0.01)[0].b, null);
});

test("a tilted hole is not lined up, and the tilt is reported", () => {
  const t = (2 * Math.PI) / 180 / 4; // half a degree
  const tilted: RoundLine = { ...hole(0, 0, 5, 10), d: [Math.sin(t), 0, Math.cos(t)] as V3 };
  const pairs = pairLines(on("A", [hole(0, 0)]), on("B", [tilted]), 0.01);
  assert.ok(pairs[0].b);
  near(pairs[0].angle, 0.5, 1e-6);
  assert.match(lineReport(pairs, 0.01, "Holes"), /tilted 0\.50°/);
});

test("pairing tens of thousands of holes is quick", () => {
  const grid = (dx: number): RoundLine[] => {
    const out: RoundLine[] = [];
    for (let i = 0; i < 150; i++) for (let j = 0; j < 150; j++) out.push(hole(i * 10 + dx, j * 10));
    return out;
  };
  const t0 = performance.now();
  const pairs = pairLines(on("A", grid(0)), on("B", grid(0.05)), 0.01);
  assert.equal(pairs.length, 22500);
  assert.ok(pairs.every((q) => q.b && Math.abs(q.offset - 0.05) < 1e-9));
  assert.ok(performance.now() - t0 < 2000, `${performance.now() - t0} ms`);
});

test("no holes at all", () => {
  assert.match(lineReport([], 0.01, "Holes of Plate:1"), /Mill found no holes or pins/);
});
