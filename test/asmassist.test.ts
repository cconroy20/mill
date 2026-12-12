// The Claude box in an assembly, without a window: the checks of an answer, the summary of the placements, and the
// positions worked out from boxes (place, align, turn, circle).
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignOffset, assemblySummary, assemblySystemPrompt, boxOfAll, briefPhrase, circleStep, frameText, parseAsmReply, partDetails, placeOffset, turnAbout } from "../src/asmassist.ts";
import type { PartDetail } from "../src/asmassist.ts";
import { axisQuat } from "../src/assembly.ts";
import type { Box } from "../src/assembly.ts";

const box = (min: number[], max: number[]): Box => ({ min: min as [number, number, number], max: max as [number, number, number] });
const near = (a: number[], b: number[], tol = 1e-9) => assert.ok(a.every((v, k) => Math.abs(v - b[k]) < tol), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

test("place: against each side of a box, with a gap, centered on the side or not", () => {
  const plate = box([-20, -15, 0], [20, 15, 5]);
  const post = box([7, -3, 10], [13, 3, 30]); // 6 x 6 x 20, off to one side
  // On top: the bottom of the post at z = 5, the post centered over the plate.
  near(placeOffset(post, plate, "top"), [-10, 0, -5]);
  near(placeOffset(post, plate, "top", 2), [-10, 0, -3]);
  // Not centered: only z changes.
  near(placeOffset(post, plate, "top", 0, false), [0, 0, -5]);
  // Under: the top of the post at z = 0 - gap.
  near(placeOffset(post, plate, "bottom", 1), [-10, 0, -31]);
  // Right and left: x of the post against x = 20 and x = -20; z centered on the plate.
  near(placeOffset(post, plate, "right"), [13, 0, -17.5]);
  near(placeOffset(post, plate, "left"), [-33, 0, -17.5]);
  // Back is +y, front is -y.
  near(placeOffset(post, plate, "back"), [-10, 18, -17.5]);
  near(placeOffset(post, plate, "front"), [-10, -18, -17.5]);
});

test("align: low end, middle or high end along one axis", () => {
  const a = box([0, 0, 0], [10, 10, 10]);
  const b = box([50, -5, 3], [70, 5, 4]);
  near(alignOffset(a, b, "x", "min"), [50, 0, 0]);
  near(alignOffset(a, b, "x", "max"), [60, 0, 0]);
  near(alignOffset(a, b, "x"), [55, 0, 0]);
  near(alignOffset(a, b, "z", "max"), [0, 0, -6]);
});

test("turn about a center: the position swings round, and the part turns with it", () => {
  // A quarter turn about z through (10, 0, 0) takes a point at (20, 0, 5) to (10, 10, 5).
  const t = turnAbout([20, 0, 5], [0, 0, 0, 1], [10, 0, 0], "z", 90);
  near(t.pos, [10, 10, 5]);
  near(t.quat, [0, 0, Math.SQRT1_2, Math.SQRT1_2], 1e-12);
  // Six around a full circle are 60 degrees apart; four over 90 degrees are 30 apart (the last at 90).
  assert.equal(circleStep(6, 360), 60);
  assert.equal(circleStep(4, 90), 30);
  assert.equal(circleStep(4, -360), -90);
});

test("the box around several boxes leaves out parts that are not built", () => {
  assert.equal(boxOfAll([null, null]), null);
  const b = boxOfAll([box([0, 0, 0], [1, 1, 1]), null, box([-2, 0, 3], [0, 4, 5])])!;
  near([...b.min, ...b.max], [-2, 0, 0, 1, 4, 5]);
});

test("an answer is checked: new actions with their numbers, and the actions Mill does not have", () => {
  const r = parseAsmReply(JSON.stringify({ note: "ok", actions: [
    { do: "add", shape: "block", sizes: { width: 40, depth: 30, height: 6 } },
    { do: "place", where: { new: true }, against: { name: "post" }, side: "bottom" },
    { do: "circle", where: { selected: true }, count: 6, axis: "z", around: { name: "flange" } },
    { do: "copy", where: { placement: "Post:2" }, copies: 3, step: [20, 0, 0] },
    { do: "move", where: { name: "motor" }, by: [0, 0, 20] },
    { do: "rotate", where: {}, axis: "x", angle: 90 },
    { do: "align", where: { name: "a" }, with: { name: "b" }, axis: "y", edge: "max" },
    { do: "addHardware", kind: "shcs", size: "M3", length: 10 },
    { do: "holes", where: { name: "lid" }, with: { name: "base" }, tolerance: 0.05 },
    { do: "holes", where: {} },
  ] }));
  assert.equal(r.actions.length, 10);
  const bad = (a: object, re: RegExp) => assert.throws(() => parseAsmReply(JSON.stringify({ note: "", actions: [a] })), re);
  bad({ do: "mate", where: {} }, /an action Mill does not have: "mate"/);
  bad({ do: "move", where: {} }, /move action needs either by or to/);
  bad({ do: "move", where: {}, by: [1, 2], to: [0, 0, 0] }, /move action needs either by or to/);
  bad({ do: "place", where: {}, against: {}, side: "above" }, /needs a side/);
  bad({ do: "circle", where: {}, count: 1, axis: "z" }, /count of 2 or more/);
  bad({ do: "rotate", where: {}, axis: "w", angle: 90 }, /axis x, y or z/);
  bad({ do: "copy", where: {}, copies: 2.5 }, /whole number of copies/);
  bad({ do: "copy", where: {}, copies: 600000 }, /at most 500,000/);
  bad({ do: "add" }, /names no shape/);
  bad({ do: "holes", where: {}, tolerance: 0 }, /holes action needs a tolerance in millimeters, above 0/);
});

test("the summary gives the box of the assembly, the selection and each placement; the instructions list shapes and hardware", () => {
  const text = assemblySummary("rig", [{ id: "p", name: "Post", placed: 2, material: null, finish: null, kind: "made", size: [6, 6, 20] }], [], 0, [
    { name: "Post:1", part: "Post", box: box([7, -3, 5], [13, 3, 25]), hidden: false, selected: true },
    { name: "Post:2", part: "Post", box: box([-13, -3, 5], [-7, 3, 25]), hidden: false, selected: false },
  ]);
  assert.match(text, /Box of the assembly \(shown parts\), mm: -13\.0 -3\.00 5\.00 to 13\.0 3\.00 25\.0\./);
  assert.match(text, /Selected: Post:1, box 7\.00 -3\.00 5\.00 to 13\.0 3\.00 25\.0\./);
  assert.match(text, /Post:2 \| Post \| -13\.0 -3\.00 5\.00 to -7\.00 3\.00 25\.0\n?/);
  const sys = assemblySystemPrompt(["Aluminum 6061-T6"]);
  assert.match(sys, /block \(width, depth, height, corner\)/);
  assert.match(sys, /shcs = Socket head cap screw ISO 4762 \(M1\.6/);
  assert.match(sys, /"do":"place"/);
  assert.match(sys, /"do":"holes","where":W,"with":W2/);
});

test("the phrases of the short line: one placement named, more counted", () => {
  const one = new Map([["a", "Lid:1"]]);
  const three = new Map([["a", "Post:1"], ["b", "Post:2"], ["c", "Post:3"]]);
  assert.equal(briefPhrase("moved", one), "Lid:1 moved");
  assert.equal(briefPhrase("hidden", three), "3 parts hidden");
  assert.equal(briefPhrase("added", one), "1 part added");
  assert.equal(briefPhrase("copied", three), "3 copies made");
  assert.equal(briefPhrase("only", three), "only 3 parts shown");
  assert.equal(briefPhrase("showAll", new Map()), "all parts shown");
  assert.equal(briefPhrase("material", three), "material set");
  assert.equal(briefPhrase("hidden", new Map()), "no part hidden");
});

test("an answer after tool use: the JSON in a fence wins over braces in the words before; a STEP file needs a path", () => {
  const text = 'I read the page {with braces} and saved the file.\n```json\n{"note":"Added the bracket.","actions":[{"do":"addFile","path":"/tmp/bracket.step"}]}\n```';
  const r = parseAsmReply(text);
  assert.equal(r.note, "Added the bracket.");
  assert.deepEqual(r.actions, [{ do: "addFile", path: "/tmp/bracket.step" }]);
  assert.throws(() => parseAsmReply('{"note":"","actions":[{"do":"addFile"}]}'), /needs the path of a STEP file/);
  // The instructions tell Claude about the tools and the action.
  const sys = assemblySystemPrompt(["Aluminum 6061-T6"]);
  assert.match(sys, /You run in Claude Code with its tools/);
  assert.match(sys, /"do":"addFile"/);
});

test("changePart: the part, the complete feature list and the optional fields are checked; Mill's own fields are dropped", () => {
  const r = parseAsmReply('{"note":"","actions":[{"do":"changePart","part":"Plate","features":[],"placement":"Plate:2","name":"Thin plate","doc":{},"from":{},"partId":"x"}]}');
  assert.deepEqual(r.actions, [{ do: "changePart", part: "Plate", features: [], placement: "Plate:2", name: "Thin plate" }]);
  assert.throws(() => parseAsmReply('{"note":"","actions":[{"do":"changePart","features":[]}]}'), /needs the name of a part/);
  assert.throws(() => parseAsmReply('{"note":"","actions":[{"do":"changePart","part":"Plate"}]}'), /needs the complete feature list/);
  assert.throws(() => parseAsmReply('{"note":"","actions":[{"do":"changePart","part":"Plate","features":[],"params":[{"name":"t"}]}]}'), /params as a list/);
  assert.match(assemblySystemPrompt([]), /"do":"changePart"/);
  assert.match(assemblySystemPrompt([]), /between <file-data> and <\/file-data> tags/);
});

test("where a placement puts a part: not turned, quarter turns by axis names, other turns as directions", () => {
  assert.equal(frameText([0, 0, 0], [0, 0, 0, 1]), "origin at 0.00 0.00 0.00, not turned");
  assert.equal(frameText([10, -25, 150], axisQuat([0, 0, 1], 90)), "origin at 10.0 -25.0 150, turned: part +x along assembly +y, part +y along -x, part +z along +z");
  assert.equal(frameText([0, 0, 0], axisQuat([1, 0, 0], 180)), "origin at 0.00 0.00 0.00, turned: part +x along assembly +x, part +y along -y, part +z along -z");
  assert.equal(frameText([0, 0, 0], axisQuat([0, 0, 1], 30)), "origin at 0.00 0.00 0.00, turned: part +x along assembly [0.866, 0.5, 0], part +y along [-0.5, 0.866, 0], part +z along +z");
});

test("the feature lists of the parts: in the order given until the budget is spent; the rest are named and never described", () => {
  const made: string[] = [];
  const item = (name: string, size: number) => ({
    name,
    detail: (): PartDetail => {
      made.push(name);
      return { name, kind: "made", text: "x".repeat(size), box: null, placements: Array.from({ length: 10 }, (_, k) => ({ name: `${name}:${k + 1}`, pos: [0, 0, 0], quat: [0, 0, 0, 1] })) };
    },
  });
  const { text, shown } = partDetails([item("A", 500), item("B", 500), item("C", 10), item("D", 10)], 2000);
  assert.deepEqual([...shown], ["A", "B"]);
  assert.deepEqual(made, ["A", "B", "C"], "D is never described");
  assert.match(text, /A:8: origin/);
  assert.doesNotMatch(text, /A:9:/);
  assert.match(text, /and 2 more placements/);
  assert.match(text, /left out, as too many to send: C, D\./);
  // The first part goes whatever its size.
  assert.deepEqual([...partDetails([item("Big", 5000)], 100).shown], ["Big"]);
});
