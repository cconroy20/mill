// Named parameters and the expression evaluator.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evalNumber, exprNames } from "../src/util.ts";
import { applyParams, evalParams, nameProblem, paramUses, renameParam } from "../src/params.ts";
import type { PartDocument } from "../src/model.ts";

const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `expected ${b}, got ${a}`);

test("expressions: arithmetic, units, functions, names", () => {
  near(evalNumber("25.4*2"), 50.8);
  near(evalNumber("1in + 2 mm"), 27.4);
  near(evalNumber("2^3"), 8);
  near(evalNumber("sqrt(16) + abs(-2)"), 6);
  near(evalNumber("sin(30)"), 0.5);
  near(evalNumber("atan(1)"), 45);
  near(evalNumber("2*pi"), 2 * Math.PI);
  near(evalNumber("max(3, 7) - min(3, 7)"), 4);
  near(evalNumber("t*2 + Gap", { t: 6, gap: 1.5 }), 13.5);
  near(evalNumber("= t / 2", { T: 6 }), 3);
  near(evalNumber("1e3"), 1000);
  near(evalNumber("width - 2 in", { width: 100 }), 100 - 50.8);
  near(evalNumber("m1 + 1", { m1: 4 }), 5); // a name that starts like a unit
});

test("expressions that must be refused", () => {
  for (const bad of ["", "abc", "2t", "t +", "alert(1)", "constructor", "v[0]", "f[0](1)", "this", "1;2", "a.b", "`x`", "sqrt", "t t"]) {
    assert.equal(evalNumber(bad, { t: 1, a: 1, b: 2 }), null, `"${bad}"`);
  }
});

test("names used by an expression", () => {
  assert.deepEqual(exprNames("2 * T + sqrt(gap) - 3 mm + pi"), ["t", "gap"]);
  assert.deepEqual(exprNames("25.4"), []);
});

test("parameters evaluate in any order and report cycles and unknown names", () => {
  const r = evalParams([
    { name: "pitch", expr: "2 * t + gap" },
    { name: "t", expr: "6" },
    { name: "gap", expr: "t / 4" },
    { name: "a", expr: "b + 1" },
    { name: "b", expr: "a + 1" },
    { name: "c", expr: "nope * 2" },
    { name: "in", expr: "3" },
    { name: "T", expr: "9" },
  ]);
  near(r.values.t, 6);
  near(r.values.gap, 1.5);
  near(r.values.pitch, 13.5);
  assert.equal(r.errors[3], "Depends on itself");
  assert.equal(r.errors[4], "Depends on itself");
  assert.match(r.errors[5], /not a parameter/);
  assert.match(r.errors[6], /unit or a function/);
  assert.match(r.errors[7], /already used/);
  assert.equal(nameProblem("2x"), "A name starts with a letter and holds letters, digits and underscores");
  assert.equal(nameProblem("wall_t", ["t"]), null);
});

const doc = (): PartDocument => ({
  format: "mill-part", version: 1, name: "p", units: "mm",
  params: [{ name: "t", expr: "6" }, { name: "w", expr: "10 * t" }],
  features: [
    { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: 0, y: 0, r: 3 }],
      dims: [{ id: "d1", kind: "dx", a: { kind: "profile", index: 0, at: "c0" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 1, expr: "w / 4" }] },
    { id: "e1", type: "extrude", name: "Extrude 1", sketch: "s1", distance: 1, op: "add", exprs: { distance: "t" } },
    { id: "f1", type: "fillet", name: "Fillet 1", radius: 2, edges: [], exprs: { radius: "missing / 2" } },
  ],
});

test("applyParams writes numbers into features and sketch dimensions", () => {
  const d = doc();
  const { problems } = applyParams(d);
  assert.equal((d.features[1] as any).distance, 6);
  assert.equal((d.features[0] as any).dims[0].value, 15);
  assert.equal((d.features[2] as any).radius, 2, "a broken expression leaves the number alone");
  assert.deepEqual(problems, [{ feature: "f1", key: "radius", expr: "missing / 2" }]);
  d.params![0].expr = "8";
  applyParams(d);
  assert.equal((d.features[1] as any).distance, 8);
  assert.equal((d.features[0] as any).dims[0].value, 20);
});

test("renaming a parameter rewrites every use, and uses are counted", () => {
  const d = doc();
  assert.equal(paramUses(d, "t"), 2); // parameter w and the extrude distance
  assert.equal(paramUses(d, "w"), 1);
  renameParam(d, "t", "thick");
  d.params![0].name = "thick";
  assert.equal(d.params![1].expr, "10 * thick");
  assert.equal((d.features[1] as any).exprs.distance, "thick");
  applyParams(d);
  assert.equal((d.features[1] as any).distance, 6);
  // A name inside a longer name is left alone.
  const e = doc();
  e.params!.push({ name: "tt", expr: "t + 1" });
  renameParam(e, "t", "x");
  assert.equal(e.params![2].expr, "x + 1");
  assert.equal(e.params![2].name, "tt");
});

test("a parameter behind a sketch dimension or a shape field moves the shapes", () => {
  const doc: PartDocument = {
    format: "mill-part", version: 1, name: "p", units: "mm",
    params: [{ name: "inset", expr: "15" }, { name: "w", expr: "60" }, { name: "hole", expr: "6" }],
    features: [
      { id: "s1", type: "sketch", name: "Sketch 1", plane: { kind: "base", name: "XY" },
        profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40, exprs: { w: "w" } }, { type: "circle", x: -15, y: 0, r: 3, exprs: { d: "hole" } }],
        dims: [
          { id: "d1", kind: "dx", a: { kind: "profile", index: 0, at: "c0" }, b: { kind: "profile", index: 1, at: "center" }, axis: "x", value: 15, expr: "inset" },
          { id: "fx", kind: "fix", a: { kind: "profile", index: 0, at: "center" }, b: { kind: "origin" }, axis: "x", value: 0 },
        ] },
    ],
  } as PartDocument;
  const sk = () => doc.features[0] as Extract<PartDocument["features"][number], { type: "sketch" }>;
  assert.equal(applyParams(doc).problems.length, 0);
  near((sk().profiles[1] as any).x, -15);
  doc.params![0].expr = "9";
  applyParams(doc);
  near(sk().dims![0].value, 9);
  near((sk().profiles[1] as any).x, -21); // the hole follows the dimension
  doc.params![1].expr = "80";
  doc.params![2].expr = "10";
  applyParams(doc);
  near((sk().profiles[0] as any).w, 80);
  near((sk().profiles[1] as any).r, 5);
  near((sk().profiles[1] as any).x, -40 + 9); // still 9 from the left edge of the wider plate
  assert.equal(paramUses(doc, "w"), 1);
  renameParam(doc, "hole", "bore");
  assert.equal(sk().profiles[1].exprs!.d, "bore");
});

test("a hole field holds an expression", () => {
  const doc = {
    format: "mill-part", version: 1, name: "p", units: "mm", params: [{ name: "bore", expr: "5" }],
    features: [{ id: "h1", type: "hole", name: "Hole 1", diameter: 4, depth: 10, exprs: { diameter: "bore + 0.5", depth: "2 * bore" } }],
  } as unknown as PartDocument;
  assert.equal(applyParams(doc).problems.length, 0);
  near((doc.features[0] as any).diameter, 5.5);
  near((doc.features[0] as any).depth, 10);
});
