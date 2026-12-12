// Copies of a sketch shape: offset (outward and inward, sharp corners kept sharp, arcs and fillets following),
// mirror (about an axis or any line, arcs turned the other way), and linear and circular patterns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mirrorProfile, offsetProfile, patternProfiles } from "../src/sketchops.ts";
import { profileArea } from "../src/model.ts";
import type { Profile, V2 } from "../src/model.ts";

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
const nearPts = (a: V2[], b: V2[]) => {
  assert.equal(a.length, b.length);
  a.forEach((p, k) => (near(p[0], b[k][0]), near(p[1], b[k][1])));
};

test("circles, slots and rectangles grow and shrink; too far inward is refused", () => {
  assert.deepEqual(offsetProfile({ type: "circle", x: 1, y: 2, r: 5 }, 2), { type: "circle", x: 1, y: 2, r: 7 });
  assert.deepEqual(offsetProfile({ type: "slot", x1: 0, y1: 0, x2: 10, y2: 0, r: 3 }, -1), { type: "slot", x1: 0, y1: 0, x2: 10, y2: 0, r: 2 });
  assert.equal(typeof offsetProfile({ type: "circle", x: 0, y: 0, r: 2 }, -2), "string");
  // A sharp rectangle stays sharp; a rounded one keeps its corners round, the radius following the offset.
  assert.deepEqual(offsetProfile({ type: "rect", x: 0, y: 0, w: 20, h: 10, rot: 15 }, 1), { type: "rect", x: 0, y: 0, w: 22, h: 12, rot: 15 });
  assert.deepEqual(offsetProfile({ type: "rect", x: 0, y: 0, w: 20, h: 10, cr: 2 }, 1), { type: "rect", x: 0, y: 0, w: 22, h: 12, cr: 3 });
  assert.deepEqual(offsetProfile({ type: "rect", x: 0, y: 0, w: 20, h: 10, cr: 2 }, -3), { type: "rect", x: 0, y: 0, w: 14, h: 4 });
  // The expressions of the original are not carried over.
  const o = offsetProfile({ type: "circle", x: 0, y: 0, r: 5, exprs: { r: "D / 2" } }, 1) as Profile;
  assert.equal(o.exprs, undefined);
});

test("an L-shaped outline: corners meet sharp, the inside corner moves in step, either way round", () => {
  const L: V2[] = [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]];
  const out = offsetProfile({ type: "poly", pts: L }, 1) as Extract<Profile, { type: "poly" }>;
  nearPts(out.pts, [[-1, -1], [21, -1], [21, 11], [11, 11], [11, 21], [-1, 21]]);
  // The same outline drawn clockwise gives the same result.
  const cw = offsetProfile({ type: "poly", pts: [...L].reverse() }, 1) as Extract<Profile, { type: "poly" }>;
  nearPts(cw.pts, [[-1, 21], [11, 21], [11, 11], [21, 11], [21, -1], [-1, -1]]);
  const inner = offsetProfile({ type: "poly", pts: L }, -2) as Extract<Profile, { type: "poly" }>;
  nearPts(inner.pts, [[2, 2], [18, 2], [18, 8], [8, 8], [8, 18], [2, 18]]);
});

test("an inward offset past half the width is refused, not turned inside out", () => {
  const strip: V2[] = [[0, 0], [10, 0], [10, 4], [0, 4]];
  // Width 4: an offset of -1.9 leaves a strip 0.2 wide; -2 and -3 would turn the short edges end for end.
  const ok = offsetProfile({ type: "poly", pts: strip }, -1.9) as Extract<Profile, { type: "poly" }>;
  nearPts(ok.pts, [[1.9, 1.9], [8.1, 1.9], [8.1, 2.1], [1.9, 2.1]]);
  for (const d of [-2, -3]) assert.equal(typeof offsetProfile({ type: "poly", pts: strip }, d), "string");
  assert.equal(typeof offsetProfile({ type: "poly", pts: [...strip].reverse() }, -3), "string");
  // A square shrunk past nothing turns both ways at once, so the area keeps its sign; the edges still catch it.
  assert.equal(typeof offsetProfile({ type: "poly", pts: [[0, 0], [4, 0], [4, 4], [0, 4]] }, -3), "string");
  // A triangle whose long side is a shallow arc bowing in: too far in, the arc and the lines cross over.
  assert.equal(typeof offsetProfile({ type: "poly", pts: [[0, 0], [10, 0], [5, 3]], bulge: [-0.2, 0, 0] }, -4), "string");
});

test("arcs keep their centers, and fillets grow at outside corners and shrink at inside ones", () => {
  // A square with its right side a half circle bowing out (counterclockwise outline).
  const d = offsetProfile({ type: "poly", pts: [[0, 0], [10, 0], [10, 10], [0, 10]], bulge: [0, 1, 0, 0] }, 1) as Extract<Profile, { type: "poly" }>;
  nearPts(d.pts, [[-1, -1], [10, -1], [10, 11], [-1, 11]]);
  near(d.bulge![1], 1);
  near(profileArea(d), 12 * 11 + (Math.PI * 36) / 2, 1e-3);
  // A half circle bowing into the outline from its top edge: offset inward, the bump grows to radius 6 about the
  // same center and meets the top edges, now at y = 19, at x = 15 +- sqrt(35).
  const pocket = offsetProfile({ type: "poly", pts: [[0, 0], [30, 0], [30, 20], [20, 20], [10, 20], [0, 20]], bulge: [0, 0, 0, -1, 0, 0] }, -1) as Extract<Profile, { type: "poly" }>;
  const w = Math.sqrt(35);
  nearPts(pocket.pts, [[1, 1], [29, 1], [29, 19], [15 + w, 19], [15 - w, 19], [1, 19]]);
  near(pocket.bulge![3], Math.tan(-(Math.PI - 2 * Math.atan(1 / w)) / 4));
  // Fillets: 2 at every corner of a square, offset out by 1 is 3; in by 3 leaves sharp corners.
  const sq = { type: "poly" as const, pts: [[0, 0], [10, 0], [10, 10], [0, 10]] as V2[], fillet: [2, 2, 2, 2] };
  assert.deepEqual((offsetProfile(sq, 1) as Extract<Profile, { type: "poly" }>).fillet, [3, 3, 3, 3]);
  assert.equal((offsetProfile(sq, -3) as Extract<Profile, { type: "poly" }>).fillet, undefined);
});

test("mirror: about the Y axis, about a slanted line, and arcs turned the other way", () => {
  const r = mirrorProfile({ type: "rect", x: 10, y: 5, w: 8, h: 4, rot: 30 }, [0, 0], [0, 1]) as Extract<Profile, { type: "rect" }>;
  near(r.x, -10);
  near(r.y, 5);
  near(r.rot!, -30);
  const c = mirrorProfile({ type: "circle", x: 3, y: 0, r: 1 }, [0, 0], [1, 1]) as Extract<Profile, { type: "circle" }>;
  near(c.x, 0);
  near(c.y, 3);
  const poly: Profile = { type: "poly", pts: [[0, 0], [10, 0], [10, 10], [0, 10]], bulge: [0, 1, 0, 0] };
  const m = mirrorProfile(poly, [-5, 0], [-5, 1]) as Extract<Profile, { type: "poly" }>;
  nearPts(m.pts, [[-10, 0], [-20, 0], [-20, 10], [-10, 10]]);
  assert.deepEqual(m.bulge, [0, -1, 0, 0]);
  near(Math.abs(profileArea(m)), Math.abs(profileArea(poly)));
});

test("patterns: a row of copies, a full circle of copies, and copies spread over an angle", () => {
  const row = patternProfiles({ type: "circle", x: 0, y: 0, r: 1 }, { kind: "linear", count: 3, dx: 10, dy: 2 });
  assert.deepEqual(row.map((p) => [(p as { x: number }).x, (p as { y: number }).y]), [[10, 2], [20, 4]]);
  const ring = patternProfiles({ type: "circle", x: 10, y: 0, r: 1 }, { kind: "circular", count: 4, center: [0, 0], angle: 360 }) as Extract<Profile, { type: "circle" }>[];
  nearPts(ring.map((p) => [p.x, p.y]), [[0, 10], [-10, 0], [0, -10]]);
  const fan = patternProfiles({ type: "rect", x: 10, y: 0, w: 2, h: 1 }, { kind: "circular", count: 3, center: [0, 0], angle: 90 }) as Extract<Profile, { type: "rect" }>[];
  near(fan[0].rot!, 45);
  near(fan[1].x, 0);
  near(fan[1].y, 10);
  near(fan[1].rot!, 90);
  assert.equal(patternProfiles({ type: "circle", x: 0, y: 0, r: 1 }, { kind: "linear", count: 1, dx: 5, dy: 0 }).length, 0);
});
