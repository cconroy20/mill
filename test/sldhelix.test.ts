// SolidWorks helices (src/sldprt/tree.ts readHelix, src/sldprt/helix.ts chainHelices) on synthetic data: the record of
// a helix, and the joining of helices into one chain, as a spring of closed ends and active coils.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chainHelices } from "../src/sldprt/helix.ts";
import type { HelixPiece } from "../src/sldprt/helix.ts";
import { readHelix } from "../src/sldprt/tree.ts";

/** The bytes of a helix record's numbers, after some leading bytes that are not them. */
function record(o: { start: number; reverse: boolean; height: number; pitch: number; turns: number; taper: number }, lead = 37): Uint8Array {
  const b = new Uint8Array(lead + 10 + 56);
  for (let k = 0; k < lead; k++) b[k] = (k * 73 + 11) & 0xff || 1;
  b[lead] = 6;
  const dv = new DataView(b.buffer);
  const A = lead + 10;
  dv.setFloat64(A, o.start, true);
  dv.setUint32(A + 8, o.reverse ? 0 : 1, true);
  dv.setUint32(A + 12, o.reverse ? 1 : 0, true);
  [o.height, o.pitch, o.turns, o.taper].forEach((v, k) => dv.setFloat64(A + 16 + 8 * k, v, true));
  return b;
}

test("readHelix: the numbers of a helix record, whichever way it rises", () => {
  const up = readHelix(record({ start: Math.PI / 2, reverse: false, height: 0.0012, pitch: 0.0003, turns: 4, taper: 0 }), 0, 200);
  assert.ok(up);
  assert.equal(up.reverse, false);
  assert.equal(up.turns, 4);
  assert.equal(up.pitch, 0.0003);
  assert.ok(Math.abs(up.start - Math.PI / 2) < 1e-12);
  assert.equal(up.wire, null);
  const down = readHelix(record({ start: 0, reverse: true, height: 0.0095, pitch: 0.0008, turns: 12, taper: -0.0311 }, 5), 0, 200);
  assert.ok(down);
  assert.equal(down.reverse, true);
  assert.equal(down.start, 0);
  assert.ok(Math.abs(down.taper + 0.0311) < 1e-12);
});

test("readHelix: no record where the flags are not one and zero, or the pitch is not positive", () => {
  const bad = record({ start: 0, reverse: false, height: 0.001, pitch: 0.001, turns: 1, taper: 0 });
  new DataView(bad.buffer).setUint32(37 + 10 + 12, 1, true);
  assert.equal(readHelix(bad, 0, bad.length), null);
  assert.equal(readHelix(record({ start: 0, reverse: false, height: 0.001, pitch: 0, turns: 1, taper: 0 }), 0, 200), null);
});

/** A right-hand helix piece about the z axis from z0 rising up (or down) by pitch * turns, starting at angle `a0`. */
function piece(id: number, z0: number, up: boolean, pitch: number, turns: number, r = 0.7, a0 = 0, hand: 1 | -1 = 1): HelixPiece {
  const h = pitch * turns;
  const sgn = up ? 1 : -1;
  const a1 = a0 + hand * sgn * turns * 2 * Math.PI;
  return {
    id,
    start: [r * Math.cos(a0), r * Math.sin(a0), z0],
    end: [r * Math.cos(a1), r * Math.sin(a1), z0 + sgn * h],
    axis: [0, 0, sgn],
    center: [0, 0, z0],
    hand,
    pitch,
    turns,
  };
}

// The composite curve of a spring: the top closed end, the active coils and the bottom closed end, each helix with its
// own start and direction, listed from the top down.
const top = piece(1, 0.6, true, 0.15, 1);
const body = piece(2, 0.6, false, 0.3, 4);
const bottom = piece(3, -0.6, false, 0.15, 1);

test("chainHelices: the helices of a spring join into one helix from the end nearest the profile", () => {
  const c = chainHelices([top, body, bottom], [0.7, 0, 0.75]);
  assert.equal(typeof c, "object");
  if (typeof c === "string") return;
  assert.deepEqual(c.order, [{ id: 1, forward: false }, { id: 2, forward: true }, { id: 3, forward: true }]);
  assert.deepEqual(c.sections, [{ pitch: 0.15, turns: 1 }, { pitch: 0.3, turns: 4 }, { pitch: 0.15, turns: 1 }]);
  assert.equal(c.hand, 1);
  assert.ok(Math.abs(c.axis[2] + 1) < 1e-12, "it rises downward from the top");
  assert.ok(Math.abs(c.start[2] - 0.75) < 1e-12);
  assert.ok(Math.abs(c.radius - 0.7) < 1e-12);
  assert.ok(Math.abs(c.slope) < 1e-12);
  // The other end, when the profile lies there.
  const d = chainHelices([top, body, bottom], [0.7, 0, -0.75]);
  assert.ok(typeof d === "object" && Math.abs(d.start[2] + 0.75) < 1e-12 && d.axis[2] > 0.999);
  assert.deepEqual(typeof d === "object" ? d.order.map((o) => o.id) : [], [3, 2, 1]);
});

test("chainHelices: reasons for helices that are not one helix of Mill", () => {
  assert.match(String(chainHelices([top, body, { ...bottom, hand: -1 }], null)), /turn the same way/);
  assert.match(String(chainHelices([top, body, { ...bottom, center: [0.2, 0, -0.6] }], null)), /one axis/);
  assert.match(String(chainHelices([top, bottom], null)), /one chain/);
  // A piece that turns back: its far end up where the next starts.
  const back = piece(4, 0.6, true, 0.3, 4);
  assert.match(String(chainHelices([top, back], null)), /one chain|rise the same way/);
  // A pitch that varies: the rise is not pitch times turns.
  assert.match(String(chainHelices([top, { ...body, pitch: 0.2 }, bottom], null)), /varies/);
  assert.match(String(chainHelices([], null)), /no helix/);
});

test("chainHelices: a single helix is its own chain, with a taper", () => {
  const p = piece(7, 0, true, 0.5, 3, 2);
  // The radius grows by 0.1 per unit of rise: the end lies out at radius 2 + 0.15.
  const grown: HelixPiece = { ...p, end: [2.15 * Math.cos(3 * 2 * Math.PI), 2.15 * Math.sin(3 * 2 * Math.PI), 1.5] };
  const c = chainHelices([grown], null);
  assert.equal(typeof c, "object");
  if (typeof c === "string") return;
  assert.ok(Math.abs(c.slope - 0.1) < 1e-9);
  assert.equal(c.sections.length, 1);
});
