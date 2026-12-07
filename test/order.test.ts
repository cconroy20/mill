// Feature reordering rules. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { canMove, moveFeature, dependencies, featureBlocks, moveBlock } from "../src/order.ts";

const f = (id: string, type: string, extra = {}) => ({ id, name: id, type, ...extra });
// import, sketch a, extrude a, sketch b, extrude b, pattern of extrude a, fillet
const list = [
  f("imp", "import"),
  f("sa", "sketch"),
  f("ea", "extrude", { sketch: "sa" }),
  f("sb", "sketch"),
  f("eb", "extrude", { sketch: "sb" }),
  f("pa", "pattern", { source: "ea" }),
  f("fil", "fillet"),
];
const ids = (l: { id: string }[]) => l.map((x) => x.id).join(",");

test("dependencies lists sketch and source ids only", () => {
  assert.deepEqual(dependencies(list[2]), ["sa"]);
  assert.deepEqual(dependencies(list[5]), ["ea"]);
  assert.deepEqual(dependencies(list[0]), []);
  assert.deepEqual(dependencies(list[6]), []);
});

test("moveFeature puts the feature at the target index and does not mutate", () => {
  const out = moveFeature(list, 0, 3);
  assert.equal(ids(out), "sa,ea,sb,imp,eb,pa,fil");
  assert.equal(ids(list), "imp,sa,ea,sb,eb,pa,fil");
  assert.equal(ids(moveFeature(list, 6, 0)), "fil,imp,sa,ea,sb,eb,pa");
});

test("an import moves freely", () => {
  for (let to = 0; to < list.length; to++) assert.ok(canMove(list, 0, to).ok, `to ${to}`);
});

test("a no-op move is allowed", () => {
  assert.ok(canMove(list, 2, 2).ok);
});

test("an extrude may not move before its sketch", () => {
  const r = canMove(list, 2, 1);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /sa/);
  assert.ok(canMove(list, 2, 3).ok, "moving later is fine");
});

test("a sketch may not move after its extrude", () => {
  assert.equal(canMove(list, 1, 2).ok, false);
  assert.equal(canMove(list, 1, 5).ok, false);
  assert.ok(canMove(list, 1, 0).ok);
});

test("a pattern may not move before its source", () => {
  assert.equal(canMove(list, 5, 2).ok, false);
  assert.equal(canMove(list, 5, 1).ok, false);
  assert.ok(canMove(list, 5, 3).ok);
});

test("a source may not move after its pattern", () => {
  assert.equal(canMove(list, 2, 5).ok, false);
  assert.equal(canMove(list, 2, 6).ok, false);
});

test("a sketch and its extrude may swap places with unrelated features", () => {
  // sb can move before ea (sa, sb, ea would break nothing for sb), eb stays after sb.
  assert.ok(canMove(list, 3, 2).ok);
  assert.equal(ids(moveFeature(list, 3, 2)), "imp,sa,sb,ea,eb,pa,fil");
});

test("fillets and sketches on faces move freely", () => {
  assert.ok(canMove(list, 6, 0).ok);
  assert.ok(canMove(list, 6, 3).ok);
});

test("out-of-range indexes are refused", () => {
  assert.equal(canMove(list, -1, 2).ok, false);
  assert.equal(canMove(list, 2, 7).ok, false);
});

test("featureBlocks lists each profile inside the first feature built from it", () => {
  const l = [
    f("s1", "sketch"),
    f("e1", "extrude", { sketch: "s1" }),
    f("p", "sketch"), // the path of the sweep, drawn early
    f("free", "sketch"), // used by nothing
    f("fil", "fillet"),
    f("s2", "sketch"),
    f("sw", "sweep", { sketch: "s2", path: "p" }),
    f("r1", "revolve", { sketch: "s1" }), // s1 stays inside e1
  ];
  const blocks = featureBlocks(l);
  assert.deepEqual(
    blocks.map((b) => [l[b.lead].id, b.kids.map((i) => l[i].id).join("+"), b.start]),
    [["e1", "s1", 0], ["free", "", 3], ["fil", "", 4], ["sw", "p+s2", 5], ["r1", "", 7]],
  );
});

test("moveBlock moves a feature with its profiles and refuses a move ahead of a source", () => {
  const l = [f("s1", "sketch"), f("e1", "extrude", { sketch: "s1" }), f("s2", "sketch"), f("e2", "extrude", { sketch: "s2" }), f("pa", "pattern", { source: "e1" })];
  assert.equal(ids(moveBlock(l, [2, 3], 0).list), "s2,e2,s1,e1,pa");
  assert.equal(ids(moveBlock(l, [0, 1], 4).list), "s2,e2,s1,e1,pa");
  assert.equal(moveBlock(l, [0, 1], 5).ok, false, "not after the pattern built from it");
  assert.equal(ids(moveBlock(l, [2, 3], 2).list), ids(l), "onto itself");
  const bad = moveBlock(l, [4], 0);
  assert.equal(bad.ok, false);
  assert.match(bad.reason!, /pa is built from e1/);
  assert.equal(ids(bad.list), ids(l));
  // A profile drawn far ahead of its feature joins the feature when the feature moves.
  const far = [f("s1", "sketch"), f("fil", "fillet"), f("e1", "extrude", { sketch: "s1" })];
  assert.equal(ids(moveBlock(far, [0, 2], 1).list), "s1,e1,fil");
});
