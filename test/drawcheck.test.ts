// Drawing check: the inventory of the part's faces and features, the gaps a layout leaves, the fix for each; the
// view that draws a level solid gets its dimension; callout leaders keep clear of each other. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { holeNotes, chamferNotes } from "../src/holes.ts";
import { drawingCheck, drawingSheet, textBox } from "../src/drawing.ts";
import type { PartMeta } from "../src/drawing.ts";
import { inventory } from "../src/drawcheck.ts";
import { primSegments } from "../src/dxf.ts";
import type { SheetPrim } from "../src/dxf.ts";
import type { V2 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const XY = (offset = 0) => ({ kind: "base", name: "XY", offset });
const plate = (extra: any[] = [], profiles: any[] = []) => [
  { id: "s", type: "sketch", name: "s", plane: XY(), profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50 }, ...profiles] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ...extra,
];
const PARTS: Record<string, any[]> = {
  holes: plate([], [...[[10, 10], [70, 10], [10, 40], [70, 40]].map(([x, y]) => ({ type: "circle", x, y, r: 3 })), { type: "circle", x: 40, y: 25, r: 6 }]),
  pocket: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(12), profiles: [{ type: "rect", x: 35, y: 25, w: 30, h: 20 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 5, op: "cut" },
  ]),
  rounded: [
    { id: "s", type: "sketch", name: "s", plane: XY(), profiles: [{ type: "rect", x: 40, y: 25, w: 80, h: 50, cr: 8 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ],
  boss: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(12), profiles: [{ type: "circle", x: 25, y: 25, r: 8 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 10, op: "add" },
  ]),
  counterbore: [
    { id: "s", type: "sketch", name: "s", plane: XY(), profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
    { id: "h", type: "hole", name: "Hole 1", face: { c: [0, 0, 12], n: [0, 0, 1] }, positions: [[-20, 0], [20, 0]], kind: "counterbore", standard: "iso", size: "M5", fit: "normal", diameter: 5.5, throughAll: true, depth: 10, cboreDia: 10, cboreDepth: 5 },
  ],
  chamfered: [
    { id: "s", type: "sketch", name: "s", plane: XY(), profiles: [{ type: "poly", pts: [[0, 0], [80, 0], [80, 44], [74, 50], [0, 50]] }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" },
  ],
  sidehole: plate([
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "circle", x: 30, y: 6, r: 2.5 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 200, op: "cut", symmetric: true },
  ]),
  // Text cut 0.5 mm into the top face, and text standing 1 mm proud of the top face.
  engraved: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(12), profiles: [{ type: "text", text: "AB-7", x: 40, y: 25, size: 6, rot: 30 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 0.5, op: "cut" },
  ]),
  raised: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(12), profiles: [{ type: "text", text: "AB-7", x: 40, y: 25, size: 6 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 1, op: "add" },
  ]),
  // A blind hole drilled into the back face: the front view draws the hole only dashed.
  backhole: plate([
    { id: "s2", type: "sketch", name: "s2", plane: { kind: "base", name: "XZ", offset: -50 }, profiles: [{ type: "circle", x: 20, y: 6, r: 2 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 20, op: "cut", symmetric: true },
  ]),
  // A blind hole drilled into the bottom face: the top view draws the hole only dashed.
  bottomhole: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(), profiles: [{ type: "circle", x: 20, y: 15, r: 2 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 10, op: "cut", symmetric: true },
  ]),
  // A step along the back edge: dashed in the front view, solid in the back and side views.
  backstep: plate([
    { id: "s2", type: "sketch", name: "s2", plane: XY(12), profiles: [{ type: "rect", x: 40, y: 45, w: 90, h: 10 }] },
    { id: "e2", type: "extrude", name: "e2", sketch: "s2", distance: 4, op: "cut" },
  ]),
};

function build(name: string) {
  const feats = PARTS[name];
  const eng = new Engine();
  assert.deepEqual(eng.rebuild(feats as any).errors, {}, name);
  const inv = inventory(eng.body, eng.recognizeHoles(), eng.texts);
  const meta: PartMeta = { name, date: "x", holes: holeNotes(feats as any), chamfers: chamferNotes(feats as any), ...(eng.texts.length ? { texts: eng.texts } : {}) };
  return { eng, inv, meta };
}

test("inventory: the flat faces, holes and rounds of a plate", () => {
  const { eng, inv } = build("holes");
  const levels = inv.levels.filter((l) => l.hole === undefined).map((l) => `${"xyz"[l.axis]}${Math.round(l.at)}`).sort();
  assert.deepEqual(levels, ["x0", "x80", "y0", "y50", "z0", "z12"]);
  const holes = inv.rounds.filter((f) => f.kind === "hole" && f.axis === 2 && f.through);
  assert.deepEqual(holes.map((f) => 2 * f.r).sort((a, b) => a - b), [6, 6, 6, 6, 12]);
  assert.equal(inv.other, 0);
  eng.dispose();
});

test("check: every face and feature of the test parts is called out with the default views", () => {
  for (const name of ["holes", "pocket", "rounded", "boss", "counterbore", "chamfered", "sidehole", "engraved", "raised"]) {
    const { eng, inv, meta } = build(name);
    const r = drawingCheck(eng.body, meta, {}, inv);
    assert.deepEqual(r.rows, [], `${name}: ${JSON.stringify(r.rows)}`);
    eng.dispose();
  }
});

test("text: a note gives the text, and the letters take no dimensions", () => {
  const plain = build("holes");
  const keys = (sheet: ReturnType<typeof drawingSheet>) => sheet.dims.map((d) => d.key).sort();
  const base = keys(drawingSheet(plain.eng.body, { name: "p", date: "x" }, {}, inventory(plain.eng.body, [])));
  plain.eng.dispose();
  for (const [name, note] of [["engraved", ['ENGRAVE "AB-7"', "6 HIGH CHARACTERS 0.5 DEEP"]], ["raised", ['RAISE "AB-7" 1', "6 HIGH CHARACTERS"]]] as const) {
    const { eng, inv, meta } = build(name);
    assert.equal(eng.texts.length, 1, name);
    // The faces of the letters are not features of the part: no level at the floor or top of the letters, no radii.
    assert.deepEqual(inv.radii, [], name);
    assert.ok(!inv.levels.some((l) => l.axis === 2 && Math.abs(l.at - 12) > 1e-6 && Math.abs(l.at) > 1e-6 && Math.abs(l.at - 13) > 1e-6), `${name}: ${JSON.stringify(inv.levels)}`);
    const sheet = drawingSheet(eng.body, meta, {}, inv);
    const got = keys(sheet);
    assert.deepEqual(got.filter((k) => k !== "text:e2" && !k.startsWith("pos:") && !k.startsWith("dia:")), base.filter((k) => !k.startsWith("pos:") && !k.startsWith("dia:")), name);
    assert.ok(got.includes("text:e2"), `${name}: ${got.join(" ")}`);
    const words = sheet.prims.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text" && (p as { key?: string }).key === "text:e2").map((p) => p.s);
    assert.deepEqual(words, note, name);
    eng.dispose();
  }
});

test("check: a hole the front view draws dashed needs the back view, and the fix turns it on", () => {
  const { eng, inv, meta } = build("backhole");
  const r = drawingCheck(eng.body, meta, {}, inv);
  const texts = r.rows.map((q) => q.text);
  assert.ok(texts.some((t) => t.includes("Ø4") && t.endsWith("no size callout")), JSON.stringify(texts));
  assert.ok(texts.some((t) => t.endsWith("position not given")), JSON.stringify(texts));
  for (const q of r.rows) assert.deepEqual(q.fix, { label: "Turn On Back", views: { back: true } });
  assert.deepEqual(drawingCheck(eng.body, meta, { views: { back: true } } as any, inv).rows, []);
  eng.dispose();
});

test("check: a hole drilled into the bottom face needs the bottom view, and the fix turns it on", () => {
  const { eng, inv, meta } = build("bottomhole");
  const r = drawingCheck(eng.body, meta, {}, inv);
  const texts = r.rows.map((q) => q.text);
  assert.ok(texts.some((t) => t.includes("Ø4") && t.endsWith("no size callout")), JSON.stringify(texts));
  for (const q of r.rows) assert.deepEqual(q.fix, { label: "Turn On Bottom", views: { bottom: true } });
  assert.deepEqual(drawingCheck(eng.body, meta, { views: { bottom: true } } as any, inv).rows, []);
  eng.dispose();
});

test("check: a hidden callout or dimension is a gap whose fix shows it again", () => {
  const { eng, inv, meta } = build("holes");
  const r = drawingCheck(eng.body, meta, { overrides: { "overall:x": { hidden: true } } } as any, inv);
  assert.equal(r.rows.length, 1, JSON.stringify(r.rows));
  assert.match(r.rows[0].text, /^Overall width \(x\)/);
  assert.deepEqual(r.rows[0].fix, { label: "Show", show: "overall:x" });
  const k = drawingSheet(eng.body, meta, {}, inv).dims.find((d) => d.key.startsWith("dia:") && d.text.includes("4X"))!.key;
  const r2 = drawingCheck(eng.body, meta, { overrides: { [k]: { hidden: true } } } as any, inv);
  assert.ok(r2.rows.some((q) => q.text.endsWith("no size callout") && q.fix?.show === k), JSON.stringify(r2.rows));
  eng.dispose();
});

test("a level is dimensioned in a view that draws it solid before one that draws it dashed", () => {
  const { eng, inv, meta } = build("backstep");
  const where = (st: any) => {
    const sh = drawingSheet(eng.body, meta, st, inv);
    return sh.dims.filter((d) => /^(step|pocket):z:8$/.test(d.key)).map((d) => `${d.key}@${d.grp}`);
  };
  // The front view draws the step dashed; the right view draws the step in profile.
  assert.deepEqual(where({}), ["step:z:8@view:right"]);
  // Without the right view, the back view draws the step solid.
  assert.deepEqual(where({ views: { front: true, top: true, right: false, back: true, left: false, iso: true } }), ["step:z:8@view:back"]);
  // With neither, the front view gives the depth from its dashed line.
  assert.deepEqual(where({ views: { front: true, top: true, right: false, back: false, left: false, iso: true } }), ["pocket:z:8@view:front"]);
  eng.dispose();
});

test("callout leaders do not cross each other, and callout text stays off every dimension line", () => {
  const segs = (ps: SheetPrim[]) => ps.flatMap((p) => (p.t === "line" || p.t === "poly" ? primSegments(p) : []));
  const o = (p: V2, q: V2, r: V2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const cross = (a: [V2, V2], b: [V2, V2]) => o(b[0], b[1], a[0]) * o(b[0], b[1], a[1]) < 0 && o(a[0], a[1], b[0]) * o(a[0], a[1], b[1]) < 0;
  const isCall = (k?: string) => !!k && /^(dia|rad|chamfer):/.test(k);
  const doc = JSON.parse(readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
  const cases: [string, any[]][] = [["default part", doc.features], ...["holes", "counterbore", "boss", "backhole"].map((n) => [n, PARTS[n]] as [string, any[]])];
  for (const [name, feats] of cases) {
    const eng = new Engine();
    assert.deepEqual(eng.rebuild(feats as any).errors, {});
    const inv = inventory(eng.body, eng.recognizeHoles());
    const meta: PartMeta = { name, date: "x", holes: holeNotes(feats as any), chamfers: chamferNotes(feats as any) };
    for (const st of [{}, { views: { front: true, top: true, right: true, left: true, back: true, iso: true } }]) {
      const sh = drawingSheet(eng.body, meta, st as any, inv);
      const keys = [...new Set(sh.prims.map((p) => p.key).filter(isCall))] as string[];
      for (const k of keys) {
        const mine = sh.prims.filter((p) => p.key === k);
        for (const other of keys) {
          if (other <= k) continue;
          const theirs = segs(sh.prims.filter((p) => p.key === other));
          for (const a of segs(mine)) for (const b of theirs) assert.ok(!cross(a, b), `${name}: the leaders of ${k} and ${other} cross`);
        }
        const lines = segs(sh.prims.filter((p) => p.layer === "DIMENSIONS" && p.key !== k));
        for (const t of mine.filter((p): p is Extract<SheetPrim, { t: "text" }> => p.t === "text")) {
          const b = textBox(t);
          for (const [p, q] of lines) {
            const inside = (v: V2) => v[0] > b.x0 + 0.3 && v[0] < b.x1 - 0.3 && v[1] > b.y0 + 0.3 && v[1] < b.y1 - 0.3;
            const mid: V2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
            assert.ok(!inside(p) && !inside(q) && !inside(mid), `${name}: "${t.s}" sits on a dimension line`);
          }
        }
      }
    }
    eng.dispose();
  }
});

test("check: each item not called out comes with a fix or with what to try by hand", () => {
  for (const [name, st] of [["backhole", {}], ["bottomhole", {}], ["holes", { sheet: "A", scale: 20 }], ["sidehole", { views: { front: false, top: true, right: false, left: false, back: false, bottom: false, iso: false } }]] as const) {
    const { eng, inv, meta } = build(name);
    const r = drawingCheck(eng.body, meta, st as any, inv);
    for (const q of r.rows) assert.ok(q.fix || q.hint, `${name}: ${JSON.stringify(q)}`);
    eng.dispose();
  }
});
