// DXF export checks. Run with: npm test
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { facePrims, joinCircles, projectionPrims, projectionToDXF, sketchToDXF, writeDXF, faceToDXF } from "../src/dxf.ts";
import { parseDXF, parseDXFSheet } from "./dxfread.ts";
import type { Prim } from "../src/dxf.ts";
import type { Feature } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const close = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `expected ${b}, got ${a}`);

/** Total length of a set of primitives. */
function length(prims: Prim[]): number {
  let s = 0;
  for (const p of prims) {
    if (p.t === "line") s += Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]);
    else if (p.t === "circle") s += 2 * Math.PI * p.r;
    else if (p.t === "arc") s += (((p.a1 - p.a0) % 360 + 360) % 360) * (Math.PI / 180) * p.r;
    else {
      const m = p.closed ? p.pts.length : p.pts.length - 1;
      for (let i = 0; i < m; i++) {
        const a = p.pts[i];
        const b = p.pts[(i + 1) % p.pts.length];
        s += Math.hypot(b[0] - a[0], b[1] - a[1]);
      }
    }
  }
  return s;
}

/** End points of open primitives; in a closed outline each point occurs an even number of times. */
function danglingEnds(prims: Prim[]): number {
  const count = new Map<string, number>();
  const hit = (p: [number, number]) => {
    const k = `${p[0].toFixed(4)},${p[1].toFixed(4)}`.replace(/-0\.0000/g, "0.0000");
    count.set(k, (count.get(k) ?? 0) + 1);
  };
  for (const p of prims) {
    if (p.t === "line") {
      hit(p.a);
      hit(p.b);
    } else if (p.t === "arc") {
      const r = Math.PI / 180;
      hit([p.c[0] + p.r * Math.cos(p.a0 * r), p.c[1] + p.r * Math.sin(p.a0 * r)]);
      hit([p.c[0] + p.r * Math.cos(p.a1 * r), p.c[1] + p.r * Math.sin(p.a1 * r)]);
    } else if (p.t === "poly" && !p.closed) {
      hit(p.pts[0]);
      hit(p.pts[p.pts.length - 1]);
    }
  }
  let odd = 0;
  count.forEach((n) => {
    if (n % 2) odd++;
  });
  return odd;
}

test("writer and parser round trip", () => {
  const prims: Prim[] = [
    { t: "line", a: [0, 0], b: [10.5, -3.25] },
    { t: "circle", c: [1, 2], r: 3.5 },
    { t: "arc", c: [0, 0], r: 5, a0: 350, a1: 20 },
    { t: "poly", pts: [[0, 0], [1, 0], [1, 1]], closed: true },
    { t: "line", a: [0, 0], b: [1, 1], layer: "HIDDEN" },
  ];
  const text = writeDXF(prims);
  assert.ok(text.startsWith("0\nSECTION\n2\nHEADER"));
  assert.ok(text.trimEnd().endsWith("0\nEOF"));
  const back = parseDXF(text);
  assert.equal(back.length, prims.length);
  assert.deepEqual(back.map((p) => p.t), prims.map((p) => p.t));
  close(length(back), length(prims));
  assert.equal(back[4].layer, "HIDDEN");
  // Group codes and values alternate, so the file has an even number of lines.
  assert.equal(text.trimEnd().split("\n").length % 2, 0);
});

test("sheet text: the DXF height is the height of the capitals, and characters beyond ASCII survive", async () => {
  const s = "Ø6 ±0.1 Ra 0.8 µm – 90°";
  const dxf = writeDXF([{ t: "text", p: [10, 20], h: 3.5, s, align: "c" }]);
  const lines = dxf.split("\n");
  const at = lines.indexOf("TEXT");
  const field = (code: number) => { for (let k = at + 1; k < lines.length - 1; k += 2) if (lines[k] === String(code)) return lines[k + 1]; return null; };
  assert.equal(Number(field(40)), 2.513, "3.5 mm Helvetica has capitals 2.513 mm high");
  assert.equal(field(1), "%%c6 %%p0.1 Ra 0.8 \\U+00B5m \\U+2013 90%%d");
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(dxf), "the file is plain ASCII");
  const back = parseDXFSheet(dxf).find((p) => p.t === "text") as { h: number; s: string };
  assert.ok(Math.abs(back.h - 3.5) < 1e-6);
  assert.equal(back.s, s);
  // The PDF keeps the micro sign and the dash in its font; a character the font lacks is a "?".
  const { writePDFPages } = await import("../src/pdf.ts");
  const pdf = new TextDecoder("latin1").decode(writePDFPages([{ width: 100, height: 100, prims: [{ t: "text", p: [10, 10], h: 3.5, s: "0.8 µm – ⌀6 ≤ 1" }] }] as any));
  assert.match(pdf, /\(0\.8 \\265m \\226 \\3306 \? 1\) Tj/);
});

test("sketch DXF: rectangle, circle and slot", () => {
  const prims = parseDXF(
    sketchToDXF([
      { type: "rect", x: 0, y: 0, w: 40, h: 20 },
      { type: "circle", x: 5, y: 5, r: 3 },
      { type: "slot", x1: -10, y1: 0, x2: 10, y2: 0, r: 2 },
    ]),
  );
  close(length(prims), 120 + 6 * Math.PI + 40 + 4 * Math.PI);
  assert.equal(danglingEnds(prims), 0);
  const rounded = parseDXF(sketchToDXF([{ type: "rect", x: 3, y: -2, w: 40, h: 20, cr: 5, rot: 30 }]));
  close(length(rounded), 2 * (30 + 10) + 2 * Math.PI * 5, 1e-5);
  assert.equal(danglingEnds(rounded), 0);
  assert.equal(rounded.filter((p) => p.t === "arc").length, 4);
});

test("face DXF: plate with hole, slot and filleted corners", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    {
      id: "s",
      type: "sketch",
      name: "s",
      plane: { kind: "base", name: "XY" },
      profiles: [
        { type: "rect", x: 0, y: 0, w: 80, h: 50 },
        { type: "circle", x: -20, y: 0, r: 6 },
        { type: "slot", x1: 10, y1: -5, x2: 25, y2: 10, r: 4 },
      ],
    },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 6, op: "add" },
  ];
  let r = eng.rebuild(feats);
  const vertical = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9);
  assert.equal(vertical.length, 8); // 4 corners + 4 tangent edges of the slot
  feats.push({
    id: "f",
    type: "fillet",
    name: "f",
    radius: 5,
    edges: vertical
      .filter((e) => Math.abs(Math.abs(e.m[0]) - 40) < 1e-6)
      .map((e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj })),
  });
  r = eng.rebuild(feats);
  assert.deepEqual(r.errors, {});
  const top = r.faces.find((f) => f.planar && f.n[2] > 0.9)!;
  const prims = facePrims(eng.body, top.id);
  const kinds = prims.map((p) => p.t).sort();
  // 4 straight sides + 2 slot sides, 4 corner arcs + 2 slot arcs, 1 circle: all exact entities.
  assert.equal(kinds.filter((k) => k === "line").length, 6);
  assert.equal(kinds.filter((k) => k === "arc").length, 6);
  assert.equal(kinds.filter((k) => k === "circle").length, 1);
  assert.equal(kinds.filter((k) => k === "poly").length, 0);
  const slotLen = Math.hypot(15, 15);
  const expected = 2 * (70 + 40) + 2 * Math.PI * 5 + 2 * Math.PI * 6 + 2 * slotLen + 2 * Math.PI * 4;
  close(length(prims), expected, 1e-6);
  assert.equal(danglingEnds(prims), 0, "outline is closed");
  // Coordinates are in the face frame, which for the top face is world x, y.
  const circle = prims.find((p) => p.t === "circle") as any;
  close(circle.c[0], -20);
  close(circle.c[1], 0);
  // The file parses back to the same outline.
  const back = parseDXF(faceToDXF(eng.body, top.id));
  close(length(back), expected, 1e-4);
  // A curved face is refused.
  const cyl = r.faces.find((f) => f.type === "CYLINDRE")!;
  assert.throws(() => facePrims(eng.body, cyl.id), /flat face/);
  eng.dispose();
});

test("projection DXF: top view of a plate with a hole", () => {
  const eng = new Engine();
  eng.rebuild([
    {
      id: "s",
      type: "sketch",
      name: "s",
      plane: { kind: "base", name: "XY" },
      profiles: [
        { type: "rect", x: 0, y: 0, w: 40, h: 20 },
        { type: "circle", x: 0, y: 0, r: 5 },
      ],
    },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ]);
  const top = projectionPrims(eng.body, "top");
  const vis = top.filter((p) => p.layer === "OUTLINE");
  close(length(vis), 120 + 10 * Math.PI, 1e-6);
  assert.equal(vis.filter((p) => p.t === "circle").length, 1, "hole projects to a true circle");
  const front = projectionPrims(eng.body, "front");
  const hidden = front.filter((p) => p.layer === "HIDDEN");
  // The hole shows as two hidden vertical lines in the front view.
  close(length(hidden), 20, 0.05);
  close(length(front.filter((p) => p.layer === "OUTLINE")), 100, 0.05);
  eng.dispose();
});

test("projection DXF: top, front and right views have the true handedness", () => {
  // A 60 x 40 x 20 block centered on the origin in x and y, with one hole along each axis,
  // each placed off center so a mirrored view would put the circle on the wrong side.
  const eng = new Engine();
  eng.rebuild([
    { id: "s1", name: "S", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }, { type: "circle", x: 20, y: 10, r: 3 }] },
    { id: "e1", name: "E", type: "extrude", sketch: "s1", distance: 20, op: "add" },
    { id: "s2", name: "S", type: "sketch", plane: { kind: "base", name: "XZ" }, profiles: [{ type: "circle", x: 20, y: 5, r: 2 }] },
    { id: "c2", name: "C", type: "extrude", sketch: "s2", distance: 100, op: "cut", symmetric: true },
    { id: "s3", name: "S", type: "sketch", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "circle", x: 12, y: 5, r: 1.5 }] },
    { id: "c3", name: "C", type: "extrude", sketch: "s3", distance: 200, op: "cut", symmetric: true },
  ] as Feature[]);
  const circle = (view: string, r: number) => {
    const c = parseDXF(projectionToDXF(eng.body, view)).find((e: any) => e.t === "circle" && e.layer !== "HIDDEN" && Math.abs(e.r - r) < 1e-6) as any;
    assert.ok(c, `${view}: circle of radius ${r}`);
    return c.c as [number, number];
  };
  // Top view: looking down -z, x to the right and y up.
  const top = circle("top", 3);
  assert.ok(Math.abs(top[0] - 20) < 1e-6 && Math.abs(top[1] - 10) < 1e-6, `top ${top}`);
  // Front view: looking along +y, x to the right and z up.
  const front = circle("front", 2);
  assert.ok(Math.abs(front[0] - 20) < 1e-6 && Math.abs(front[1] - 5) < 1e-6, `front ${front}`);
  // Right view: looking along -x from the +x side, y to the right and z up.
  const right = circle("right", 1.5);
  assert.ok(Math.abs(right[0] - 12) < 1e-6 && Math.abs(right[1] - 5) < 1e-6, `right ${right}`);
});

test("arcs of one circle that go all the way round join into the circle; a half circle stays an arc", () => {
  const halves: Prim[] = [
    { t: "arc", c: [5, 2], r: 1, a0: 180, a1: 0, layer: "OUTLINE" },
    { t: "arc", c: [5, 2], r: 1, a0: 0, a1: -180, layer: "OUTLINE" },
    { t: "arc", c: [9, 2], r: 1, a0: 0, a1: 180, layer: "OUTLINE" },
    { t: "line", a: [0, 0], b: [1, 0], layer: "OUTLINE" },
  ];
  const out = joinCircles(halves);
  assert.deepEqual(out.filter((p) => p.t === "circle").map((p) => (p as any).c), [[5, 2]]);
  assert.equal(out.filter((p) => p.t === "arc").length, 1);
  assert.equal(out.filter((p) => p.t === "line").length, 1);
  // Three arcs with a gap between two of them stay arcs.
  const gap: Prim[] = [0, 100, 200].map((a) => ({ t: "arc", c: [0, 0], r: 2, a0: a, a1: a + 90, layer: "OUTLINE" }));
  assert.equal(joinCircles(gap).filter((p) => p.t === "circle").length, 0);
});
