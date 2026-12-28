// Headless geometry checks. Run with: npm test
import { test, before } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { K, R } from "../src/kernel/index.ts";
import { initKernel } from "./setup.ts";
import { Engine, FULL_ROUND, meshBox, topoOf } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { EdgeSig, Feature, FaceSig, Profile, PlaneRef } from "../src/model.ts";
import { withFrameX } from "../src/model.ts";

before(async () => {
  await initKernel();
});

const XY: PlaneRef = { kind: "base", name: "XY" };
const sig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj });
const fsig = (f: FaceMeta): FaceSig => ({ c: f.c, n: f.n });
const sketch = (id: string, plane: PlaneRef, profiles: Profile[]): Feature => ({
  id,
  type: "sketch",
  name: id,
  plane,
  profiles,
});
const extrude = (id: string, sk: string, distance: number, op: "add" | "cut" = "add", extra = {}): Feature => ({
  id,
  type: "extrude",
  name: id,
  sketch: sk,
  distance,
  op,
  ...extra,
});
const box = (w = 40, h = 20, d = 10): Feature[] => [
  sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w, h }]),
  extrude("e1", "s1", d),
];

function close(actual: number, expected: number, rel = 1e-9, label = ""): void {
  const err = Math.abs(actual - expected) / Math.max(1, Math.abs(expected));
  assert.ok(err < rel, `${label} expected ${expected}, got ${actual} (rel err ${err.toExponential(2)})`);
}

/** Checks applied to every build: valid solid, no errors, closed and correctly wound mesh. */
function healthy(r: BuildResult, label = ""): void {
  assert.deepEqual(r.errors, {}, `${label} build errors`);
  assert.ok(r.valid, `${label} solid fails the kernel validity check`);
  assert.ok(r.mesh, `${label} no mesh`);
  const m = checkMesh(r.mesh!);
  assert.equal(m.hasNaN, false, `${label} NaN in mesh`);
  assert.equal(m.indexOutOfRange, false, `${label} index out of range`);
  assert.equal(m.openEdges, 0, `${label} mesh is not watertight`);
  assert.equal(m.inconsistentEdges, 0, `${label} inconsistent winding`);
  assert.equal(m.degenerateTriangles, 0, `${label} degenerate triangles`);
  assert.equal(m.nonUnitNormals, 0, `${label} non-unit normals`);
  assert.ok(m.maxNormalDeviationDeg < 30, `${label} normals deviate ${m.maxNormalDeviationDeg.toFixed(1)} deg`);
  // The faceted mesh encloses the exact volume to within the tessellation tolerance.
  close(m.volume, r.volume, 5e-3, `${label} mesh volume`);
  close(m.area, r.area, 5e-3, `${label} mesh area`);
  // Each face and edge of the solid appears in the mesh under the same id.
  const faceIds = new Set(r.faces.map((f) => f.id));
  for (const g of r.mesh!.faceGroups) assert.ok(faceIds.has(g.faceId), `${label} mesh face id unknown`);
  assert.equal(r.mesh!.faceGroups.length, r.faces.length, `${label} face count`);
  const edgeIds = new Set(r.edges.map((e) => e.id));
  for (const g of r.mesh!.edgeGroups) assert.ok(edgeIds.has(g.edgeId), `${label} mesh edge id unknown`);
}

test("box: volume, area, bounding box, center of mass", () => {
  const eng = new Engine();
  const r = eng.rebuild(box());
  healthy(r);
  close(r.volume, 8000);
  close(r.area, 2 * (800 + 400 + 200));
  assert.deepEqual(r.bbox!.min.map((v) => +v.toFixed(6)), [-20, -10, 0]);
  assert.deepEqual(r.bbox!.max.map((v) => +v.toFixed(6)), [20, 10, 10]);
  close(r.centerOfMass![2], 5);
  assert.equal(r.faces.length, 6);
  assert.equal(r.edges.length, 12);
  assert.equal(r.edges.filter((e) => e.seam).length, 0);
  eng.dispose();
});

test("the validity check runs on both kernels: a box passes, a box missing a face does not", () => {
  const eng = new Engine();
  eng.rebuild(box());
  // On the WebAssembly kernel the check once threw on every shape, and a throw counted as valid.
  assert.equal(K.isValid(eng.body), true);
  const open = R.makeSolid(topoOf(eng.body).faces.slice(0, 5).map((f: any) => f.clone()));
  assert.equal(K.isValid(open), false);
  eng.dispose();
});

test("cylinder: volume and area", () => {
  const eng = new Engine();
  const r = eng.rebuild([sketch("s", XY, [{ type: "circle", x: 3, y: -2, r: 7 }]), extrude("e", "s", 25)]);
  healthy(r);
  close(r.volume, Math.PI * 49 * 25);
  close(r.area, 2 * Math.PI * 49 + 2 * Math.PI * 7 * 25);
  // Two circular rims plus the seam of the cylinder, which is not a pickable edge.
  assert.equal(r.edges.length, 3);
  assert.equal(r.edges.filter((e) => e.seam).length, 1);
  eng.dispose();
});

test("base planes: XZ and YZ extrude along their normals", () => {
  const eng = new Engine();
  let r = eng.rebuild([
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "rect", x: 0, y: 5, w: 10, h: 10 }]),
    extrude("e", "s", 4),
  ]);
  healthy(r);
  assert.deepEqual(r.bbox!.min.map((v) => +v.toFixed(6)), [-5, -4, 0]);
  assert.deepEqual(r.bbox!.max.map((v) => +v.toFixed(6)), [5, 0, 10]);
  r = eng.rebuild([
    sketch("s", { kind: "base", name: "YZ" }, [{ type: "rect", x: 0, y: 5, w: 10, h: 10 }]),
    extrude("e", "s", 4, "add", { symmetric: true }),
  ]);
  healthy(r);
  assert.deepEqual(r.bbox!.min.map((v) => +v.toFixed(6)), [-2, -5, 0]);
  assert.deepEqual(r.bbox!.max.map((v) => +v.toFixed(6)), [2, 5, 10]);
  eng.dispose();
});

test("nested profiles become holes; islands are kept", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    sketch("s", XY, [
      { type: "rect", x: 0, y: 0, w: 60, h: 40 },
      { type: "circle", x: 0, y: 0, r: 15 },
      { type: "rect", x: 0, y: 0, w: 6, h: 6 },
      { type: "circle", x: 24, y: 14, r: 3 },
    ]),
    extrude("e", "s", 5),
  ]);
  healthy(r);
  close(r.volume, (2400 - Math.PI * 225 + 36 - Math.PI * 9) * 5);
  eng.dispose();
});

test("a shape that crosses the outline of a larger one is joined to it; a shape that touches the outline from inside is a hole", () => {
  const build = (profiles: Profile[]) => {
    const eng = new Engine();
    const r = eng.rebuild([sketch("s", XY, profiles), extrude("e", "s", 1)]);
    eng.dispose();
    return r;
  };
  const square: Profile = { type: "rect", x: 0, y: 0, w: 20, h: 20 };
  // The first point of the small rectangle lies inside the square, and most of it lies outside.
  close(build([square, { type: "rect", x: 15, y: 5, w: 12, h: 6 }]).volume, 400 + 72 - 6);
  close(build([square, { type: "circle", x: 0, y: 10, r: 3 }]).volume, 400 + (Math.PI * 9) / 2);
  close(build([square, { type: "circle", x: -5, y: 0, r: 5 }]).volume, 400 - Math.PI * 25, 1e-6);
  // A tangent hole at the top, and a circle inscribed in the square: the native kernel cuts both; the WebAssembly
  // kernel may fail, and then says so in place of leaving the hole out.
  for (const [c, r] of [[[0, 5], 5], [[0, 0], 10]] as [[number, number], number][]) {
    const res = build([square, { type: "circle", x: c[0], y: c[1], r }]);
    if (Object.keys(res.errors).length) assert.match(res.errors.e, /touches the surrounding outline/);
    else close(res.volume, 400 - Math.PI * r * r, 1e-6);
  }
});

test("an outline that crosses itself is an error; corners and fillets that only meet are not", () => {
  const build = (profiles: Profile[]) => {
    const eng = new Engine();
    const r = eng.rebuild([sketch("s", XY, profiles), extrude("e", "s", 1)]);
    eng.dispose();
    return r;
  };
  const crossed = /edges that cross/;
  // A bowtie, a rectangle with a corner pulled down across the bottom edge, and a half circle bowed in across the
  // opposite edge of a strip narrower than the radius.
  assert.match(build([{ type: "poly", pts: [[0, 0], [10, 10], [10, 0], [0, 10]] }]).errors.e, crossed);
  assert.match(build([{ type: "poly", pts: [[0, 0], [20, 0], [20, 10], [5, -5], [0, 10]] }]).errors.e, crossed);
  assert.match(build([{ type: "poly", pts: [[0, 0], [4, 0], [4, 10], [0, 10]], bulge: [0, -1, 0, 0] }]).errors.e, crossed);
  // A loop of a path crosses itself the same way: the segments cross without sharing a point.
  const P = (id: number, x: number, y: number) => ({ id, x, y });
  const bow: Profile = { type: "path", next: 9, pts: [P(1, 0, 0), P(2, 10, 10), P(3, 10, 0), P(4, 0, 10)], segs: [{ id: 5, a: 1, b: 2 }, { id: 6, a: 2, b: 3 }, { id: 7, a: 3, b: 4 }, { id: 8, a: 4, b: 1 }] };
  assert.match(build([bow]).errors.e, crossed);
  // Fillets that take the whole of each edge make a circle; a tangent arc ends a slot; an L has an inside corner.
  const round = build([{ type: "poly", pts: [[0, 0], [10, 0], [10, 10], [0, 10]], fillet: [5, 5, 5, 5] }]);
  assert.deepEqual(round.errors, {});
  close(round.volume, Math.PI * 25, 1e-6);
  assert.deepEqual(build([{ type: "poly", pts: [[0, 0], [10, 0], [10, 4], [0, 4]], bulge: [0, 1, 0, 1] }]).errors, {});
  assert.deepEqual(build([{ type: "poly", pts: [[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]] }]).errors, {});
});

test("polygon and slot profiles", () => {
  const eng = new Engine();
  let r = eng.rebuild([
    sketch("s", XY, [{ type: "poly", pts: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 25], [0, 25]] }]),
    extrude("e", "s", 8),
  ]);
  healthy(r);
  close(r.volume, (300 + 150) * 8);
  r = eng.rebuild([
    sketch("s", XY, [{ type: "slot", x1: -10, y1: 0, x2: 10, y2: 5, r: 4 }]),
    extrude("e", "s", 3),
  ]);
  healthy(r);
  close(r.volume, (Math.PI * 16 + 8 * Math.hypot(20, 5)) * 3);
  r = eng.rebuild([
    sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 20, h: 10, rot: 30 }]),
    extrude("e", "s", 3),
  ]);
  healthy(r);
  close(r.volume, 600);
  const ex = (20 * Math.cos(Math.PI / 6) + 10 * Math.sin(Math.PI / 6)) / 2;
  close(r.bbox!.max[0], ex, 1e-6);
  // Rounded rectangle, also rotated.
  r = eng.rebuild([
    sketch("s", XY, [{ type: "rect", x: 5, y: 0, w: 30, h: 20, cr: 4, rot: 20 }]),
    extrude("e", "s", 3),
  ]);
  healthy(r);
  close(r.volume, (600 - (4 - Math.PI) * 16) * 3);
  assert.equal(r.faces.filter((f) => f.type === "CYLINDRE").length, 4);
  eng.dispose();
});

test("blind and through cuts on a face", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push(sketch("s2", { kind: "face", sig: fsig(top) }, [{ type: "circle", x: 5, y: 2, r: 4 }]));
  feats.push(extrude("c", "s2", 3, "cut"));
  r = eng.rebuild(feats);
  healthy(r, "blind");
  close(r.volume, 8000 - Math.PI * 16 * 3);
  (feats[3] as any).throughAll = true;
  r = eng.rebuild(feats);
  healthy(r, "through");
  close(r.volume, 8000 - Math.PI * 16 * 10);
  // Cylinder axis sits at the sketch position.
  const cyl = r.faces.find((f) => f.type === "CYLINDRE")!;
  assert.ok(cyl, "cylindrical face present");
  eng.dispose();
});

test("boss on a side face; sketch frame is upright", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const right = r.faces.find((f) => f.n[0] > 0.9)!;
  feats.push(sketch("s2", { kind: "face", sig: fsig(right) }, [{ type: "rect", x: 0, y: 5, w: 6, h: 4 }]));
  feats.push(extrude("b", "s2", 7));
  r = eng.rebuild(feats);
  healthy(r);
  close(r.volume, 8000 + 6 * 4 * 7);
  close(r.bbox!.max[0], 27);
  const fr = r.frames["s2"];
  close(fr.y[2], 1); // sketch y is world z on a vertical face
  close(fr.o[0], 20);
  // The boss spans z = 3..7 and y = -3..3.
  const bossTop = r.faces.find((f) => f.n[0] > 0.9 && Math.abs(f.c[0] - 27) < 1e-6)!;
  close(bossTop.c[2], 5);
  close(bossTop.c[1], 0);
  eng.dispose();
});

test("fillet and chamfer: exact volumes", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const vertical = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9);
  assert.equal(vertical.length, 4);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 3, edges: vertical.map(sig) });
  r = eng.rebuild(feats);
  healthy(r, "fillet");
  close(r.volume, 8000 - (4 - Math.PI) * 9 * 10);
  assert.equal(r.faces.filter((f) => f.type === "CYLINDRE").length, 4);

  feats.pop();
  feats.push({ id: "c", type: "chamfer", name: "c", distance: 2, edges: vertical.map(sig) });
  r = eng.rebuild(feats);
  healthy(r, "chamfer");
  close(r.volume, 8000 - 4 * 0.5 * 2 * 2 * 10);
  eng.dispose();
});

test("a chamfer at an angle: the distance runs along the upper face, or along the other face flipped", () => {
  const eng = new Engine();
  const feats = box(40, 20, 6);
  const r = eng.rebuild(feats);
  const yMax = Math.max(...r.edges.map((e) => e.m[1]));
  const zMax = Math.max(...r.edges.map((e) => e.m[2]));
  // The long top edge on the +y side: the top face looks up, the side face looks along +y.
  const edge = r.edges.find((e) => e.type === "LINE" && Math.abs(e.d[0]) > 0.9 && Math.abs(e.m[1] - yMax) < 1e-6 && Math.abs(e.m[2] - zMax) < 1e-6)!;
  const tan30 = Math.tan(Math.PI / 6);
  for (const flip of [false, true]) {
    const c = eng.rebuild([...feats, { id: "c", type: "chamfer", name: "c", distance: 2, angle: 30, ...(flip ? { flip } : {}), edges: [sig(edge)] }]);
    healthy(c, "angled chamfer");
    close(c.volume, r.volume - 0.5 * 2 * 2 * tan30 * 40);
    // The top face loses the distance across its width, or the other leg (2 tan 30) when flipped.
    const top = c.faces.find((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - zMax) < 1e-6)!;
    close(top.area, 40 * (20 - (flip ? 2 * tan30 : 2)));
  }
  // At 45 degrees the angle changes nothing.
  const even = eng.rebuild([...feats, { id: "c", type: "chamfer", name: "c", distance: 2, angle: 45, edges: [sig(edge)] }]);
  close(even.volume, r.volume - 0.5 * 2 * 2 * 40);
  const bad = eng.rebuild([...feats, { id: "c", type: "chamfer", name: "c", distance: 2, angle: 90, edges: [sig(edge)] }]);
  assert.match(bad.errors.c, /between 0 and 90/);
  eng.dispose();
});

test("each edge of a chamfer at an angle can take the distance along the other face", () => {
  const eng = new Engine();
  const feats = box(40, 20, 6);
  const r = eng.rebuild(feats);
  const yMax = Math.max(...r.edges.map((e) => e.m[1]));
  const [zMin, zMax] = [Math.min(...r.edges.map((e) => e.m[2])), Math.max(...r.edges.map((e) => e.m[2]))];
  const along = (z: number) => r.edges.find((e) => e.type === "LINE" && Math.abs(e.d[0]) > 0.9 && Math.abs(e.m[1] - yMax) < 1e-6 && Math.abs(e.m[2] - z) < 1e-6)!;
  // The top and bottom edges on the +y side. The face that looks most nearly up is the top face at the top edge and
  // the side face at the bottom edge, so one rule chamfers the two edges unlike.
  const edges = [sig(along(zMax)), sig(along(zMin))];
  const short = 2 * Math.tan(Math.PI / 6);
  const widths = (extra: object): [number, number] => {
    const c = eng.rebuild([...feats, { id: "c", type: "chamfer", name: "c", distance: 2, angle: 30, edges, ...extra } as Feature]);
    healthy(c, "angled chamfer");
    close(c.volume, r.volume - 2 * 0.5 * 2 * short * 40);
    const flat = (z: number) => c.faces.find((f) => f.planar && Math.abs(Math.abs(f.n[2]) - 1) < 1e-6 && Math.abs(f.c[2] - z) < 1e-6)!.area / 40;
    return [20 - flat(zMax), 20 - flat(zMin)];
  };
  // The width each chamfer takes from the top face and from the bottom face.
  const [top, bottom] = widths({});
  close(top, 2);
  close(bottom, short);
  const alike = widths({ flipEdges: [1] });
  close(alike[0], 2);
  close(alike[1], 2);
  // Flip side turns each edge, the flipped edge too.
  const turned = widths({ flip: true, flipEdges: [1] });
  close(turned[0], short);
  close(turned[1], short);
  eng.dispose();
});

test("a draft tilts the side faces about the neutral plane, narrowing the part toward the pull", () => {
  const eng = new Engine();
  const feats = box(60, 40, 20);
  const r = eng.rebuild(feats);
  const sides = r.faces.filter((f) => f.planar && Math.abs(f.n[2]) < 1e-9).map((f): FaceSig => ({ c: f.c, n: f.n, ...(f.name ? { name: f.name } : {}) }));
  assert.equal(sides.length, 4);
  const t = 20 * Math.tan((5 * Math.PI) / 180);
  // A prismatoid: h/6 (bottom + 4 middle + top).
  const narrowed = (20 / 6) * (60 * 40 + 4 * (60 - t) * (40 - t) + (60 - 2 * t) * (40 - 2 * t));
  const widened = (20 / 6) * (60 * 40 + 4 * (60 + t) * (40 + t) + (60 + 2 * t) * (40 + 2 * t));
  for (const flip of [false, true]) {
    const d = eng.rebuild([...feats, { id: "d", type: "draft", name: "d", faces: sides, neutral: { kind: "base", name: "XY" }, angle: 5, ...(flip ? { flip } : {}) }]);
    healthy(d, "draft");
    close(d.volume, flip ? widened : narrowed);
    // The bottom stays as it was; the top shrinks (or grows, pulled the other way).
    const top = d.faces.find((f) => f.planar && f.n[2] > 0.99)!;
    close(top.area, flip ? (60 + 2 * t) * (40 + 2 * t) : (60 - 2 * t) * (40 - 2 * t));
    // The side faces keep their names.
    for (const s of sides) assert.ok(d.faces.some((f) => f.name === s.name), `side ${s.name} kept its name`);
  }
  const bad = eng.rebuild([...feats, { id: "d", type: "draft", name: "d", faces: sides, neutral: { kind: "base", name: "XY" }, angle: 90 }]);
  assert.match(bad.errors.d, /between 0 and 90/);
  eng.dispose();
});

test("up to next: a cut or a hole goes through the first plate it meets and stops in the gap; through all goes on", () => {
  const eng = new Engine();
  // Two plates 60 x 40 x 10, at z 0..10 and z 20..30, with a gap between them.
  const plate = (id: string, z: number): Feature[] => [
    { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY", offset: z }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
    { id: `${id}e`, type: "extrude", name: `${id}e`, sketch: `${id}s`, distance: 10, op: "add" },
  ];
  const plates = [...plate("a", 0), ...plate("b", 20)];
  const v0 = 2 * 60 * 40 * 10;
  const hole = Math.PI * 25 * 10; // a circle of radius 5 through one plate
  const cut = (extra: Partial<Feature>): Feature[] => [
    ...plates,
    { id: "cs", type: "sketch", name: "cs", plane: { kind: "base", name: "XY", offset: 30 }, profiles: [{ type: "circle", x: 10, y: 0, r: 5 }, { type: "circle", x: -10, y: 0, r: 5 }] },
    { id: "c", type: "extrude", name: "c", sketch: "cs", distance: 1, op: "cut", throughAll: true, ...extra } as Feature,
  ];
  let r = eng.rebuild(cut({}));
  healthy(r, "through all");
  close(r.volume, v0 - 4 * hole, 1e-6);
  r = eng.rebuild(cut({ upToNext: true }));
  healthy(r, "up to next");
  close(r.volume, v0 - 2 * hole, 1e-6);
  // The walls of the cut keep the names of the profile's circles.
  assert.ok(r.faces.some((f) => f.name?.startsWith("c.")), "the walls of the cut are named for the cut");
  // A profile in the air above the part: the cut goes through the first plate it reaches.
  const air = cut({ upToNext: true });
  (air[4] as any).plane = { kind: "base", name: "XY", offset: 40 };
  r = eng.rebuild(air);
  healthy(r, "from the air");
  close(r.volume, v0 - 2 * hole, 1e-6);
  // One plate only: up to next cuts as through all does.
  r = eng.rebuild([...plate("a", 0), { ...cut({ upToNext: true })[4], plane: { kind: "base", name: "XY", offset: 10 } } as Feature, cut({ upToNext: true })[5]]);
  healthy(r, "one plate");
  close(r.volume, 60 * 40 * 10 - 2 * hole, 1e-6);
  // A hole from the top face.
  const holes = (extra: object): Feature[] => [
    ...plates,
    { id: "h", type: "hole", name: "h", face: { c: [0, 0, 30], n: [0, 0, 1] }, positions: [[10, 0]], kind: "simple", standard: "iso", size: "M5", fit: "normal", diameter: 6, throughAll: true, depth: 5, custom: true, ...extra } as Feature,
  ];
  const drill = Math.PI * 9 * 10;
  r = eng.rebuild(holes({}));
  healthy(r, "hole through all");
  close(r.volume, v0 - 2 * drill, 1e-6);
  r = eng.rebuild(holes({ upToNext: true }));
  healthy(r, "hole up to next");
  close(r.volume, v0 - drill, 1e-6);
  // A pattern or a mirror of a cut up to next: each copy goes through the first plate at its own place. Here the top
  // plate steps down 5 at x = 0, so the moved tool alone would cut only half of the lower step.
  const block = (id: string, x: number, w: number, z: number): Feature[] => [
    { id: `${id}s`, type: "sketch", name: `${id}s`, plane: { kind: "base", name: "XY", offset: z }, profiles: [{ type: "rect", x, y: 0, w, h: 40 }] },
    { id: `${id}e`, type: "extrude", name: `${id}e`, sketch: `${id}s`, distance: 10, op: "add" },
  ];
  const stepped: Feature[] = [
    ...block("p", 0, 60, 0), ...block("l", -15, 30, 20), ...block("q", 15, 30, 15),
    { id: "cs", type: "sketch", name: "cs", plane: { kind: "base", name: "XY", offset: 40 }, profiles: [{ type: "circle", x: -10, y: 0, r: 5 }] },
    { id: "c", type: "extrude", name: "c", sketch: "cs", distance: 1, op: "cut", throughAll: true, upToNext: true },
  ];
  const vs = 24000 + 12000 + 12000;
  r = eng.rebuild(stepped);
  healthy(r, "stepped");
  close(r.volume, vs - hole, 1e-6);
  r = eng.rebuild([...stepped, { id: "pt", type: "pattern", name: "pt", source: "c", kind: "linear", axis: "x", count: 2, spacing: 20 } as Feature]);
  healthy(r, "pattern up to next");
  close(r.volume, vs - 2 * hole, 1e-6);
  r = eng.rebuild([...stepped, { id: "mr", type: "mirror", name: "mr", plane: "YZ", source: "c" } as Feature]);
  healthy(r, "mirror up to next");
  close(r.volume, vs - 2 * hole, 1e-6);
  // Over the same material, a copy is the moved tool and keeps the names of the original's walls.
  r = eng.rebuild([...cut({ upToNext: true }).slice(0, 4), { ...cut({ upToNext: true })[4], profiles: [{ type: "circle", x: -10, y: 0, r: 5 }] } as Feature, cut({ upToNext: true })[5], { id: "pt", type: "pattern", name: "pt", source: "c", kind: "linear", axis: "x", count: 2, spacing: 20 } as Feature]);
  healthy(r, "pattern over the same plate");
  close(r.volume, v0 - 2 * hole, 1e-6);
  assert.ok(r.faces.some((f) => f.name?.startsWith("c.") && f.name.includes("@1")), "the copy's walls keep the names of the original's");
});

test("up to face: an add or a cut ends on the surface of a picked face, planar or curved, extended past its edges", () => {
  const eng = new Engine();
  const XZ: PlaneRef = { kind: "base", name: "XZ" };
  const air = (z: number, profiles: Profile[]): Feature => sketch("bs", { kind: "base", name: "XY", offset: z }, profiles);
  // A wedge: x -20..20, y -20..0, its top slanted, z = 15 + x/4 (10 at the left, 20 at the right).
  const wedge: Feature[] = [
    sketch("ws", XZ, [{ type: "poly", pts: [[-20, 0], [20, 0], [20, 20], [-20, 10]] } as Profile]),
    extrude("we", "ws", 20),
  ];
  let r = eng.rebuild(wedge);
  healthy(r, "wedge");
  close(r.volume, 12000, 1e-9, "wedge volume");
  const slant = r.faces.find((f) => f.planar && f.n[2] > 0.5 && f.n[2] < 0.99)!;
  assert.ok(slant, "the slanted face");
  // A boss from a profile in the air, flipped down onto the slanted face: the prism under a plane.
  const boss = (extra: object = {}): Feature[] => [...wedge, air(40, [{ type: "circle", x: 0, y: -10, r: 3 }]), extrude("b", "bs", 1, "add", { upToFace: true, flip: true, upTo: fsig(slant), ...extra })];
  r = eng.rebuild(boss());
  healthy(r, "boss up to a slanted face");
  close(r.volume, 12000 + Math.PI * 9 * (40 - 15), 1e-7, "boss volume");
  // The face is found again from its name after an edit upstream.
  r = eng.rebuild([{ ...wedge[0], profiles: [{ type: "poly", pts: [[-20, 0], [20, 0], [20, 20], [-20, 10]] } as Profile] } as Feature, ...boss().slice(1)]);
  healthy(r, "rebuilt");
  // A face the profile never reaches: the face lies behind the profile.
  r = eng.rebuild(boss({ flip: false }));
  assert.match(r.errors.b ?? "", /does not reach the face/);
  // No face picked yet.
  r = eng.rebuild(boss({ upTo: undefined }));
  assert.match(r.errors.b ?? "", /Pick the face/);
  // A parallel face: the same as the blind extrusion of that depth.
  const slab = box(40, 20, 10);
  const top = eng.rebuild(slab).faces.find((f) => f.planar && f.n[2] > 0.99)!;
  const up = (extra: object): Feature[] => [...slab, air(30, [{ type: "circle", x: 0, y: 0, r: 4 }]), extrude("b", "bs", 20, "add", { flip: true, ...extra })];
  const blind = eng.rebuild(up({}));
  const face = eng.rebuild(up({ upToFace: true, upTo: fsig(top) }));
  healthy(face, "up to a parallel face");
  close(face.volume, blind.volume, 1e-9, "parallel equals blind");
  close(face.bbox!.max[2], blind.bbox!.max[2], 1e-9, "same height");
  // A profile of two separate shapes: both pieces end on the face.
  const two = (extra: object): Feature[] => [...slab, air(30, [{ type: "circle", x: -10, y: 0, r: 4 }, { type: "circle", x: 10, y: 0, r: 4 }]), extrude("b", "bs", 20, "add", { flip: true, ...extra })];
  const twoBlind = eng.rebuild(two({}));
  const twoFace = eng.rebuild(two({ upToFace: true, upTo: fsig(top) }));
  healthy(twoFace, "two shapes up to a face");
  close(twoFace.volume, twoBlind.volume, 1e-9, "two shapes equal blind");
  // A pattern of the boss: the copy ends on the same face and keeps the names of the original's walls, marked @1.
  r = eng.rebuild([...slab, air(30, [{ type: "circle", x: -10, y: 0, r: 4 }]), extrude("b", "bs", 1, "add", { flip: true, upToFace: true, upTo: fsig(top) }), { id: "pt", type: "pattern", name: "pt", source: "b", kind: "linear", axis: "x", count: 2, spacing: 12 } as Feature]);
  healthy(r, "pattern of a boss up to a face");
  close(r.volume, 8000 + 2 * Math.PI * 16 * 20, 1e-9, "two bosses");
  assert.ok(r.faces.some((f) => f.name?.startsWith("b.") && f.name.includes("@1")), "the copy keeps the names of the original's walls");
  // A pocket ending on the extended plane of a lower step: a flat floor at that height, named as the end cap.
  const steps: Feature[] = [
    sketch("ls", XY, [{ type: "rect", x: -10, y: 0, w: 20, h: 20 }]), extrude("le", "ls", 10),
    sketch("hs", XY, [{ type: "rect", x: 10, y: 0, w: 20, h: 20 }]), extrude("he", "hs", 20),
  ];
  const low = eng.rebuild(steps).faces.find((f) => f.planar && f.n[2] > 0.99 && Math.abs(f.c[2] - 10) < 1e-6)!;
  r = eng.rebuild([...steps, air(20, [{ type: "circle", x: 10, y: 0, r: 3 }]), extrude("c", "bs", 1, "cut", { upToFace: true, upTo: fsig(low) })]);
  healthy(r, "pocket up to a step");
  close(r.volume, 20 * 20 * 10 + 20 * 20 * 20 - Math.PI * 9 * 10, 1e-9, "pocket volume");
  assert.ok(r.faces.some((f) => f.name === "c.end" && Math.abs(f.c[2] - 10) < 1e-6), "the floor of the pocket takes the cap name");
  // A cut from the top down to a cylindrical bore: the surface is the bore's, extended along its axis.
  const bore: Feature[] = [
    ...box(40, 40, 20),
    sketch("rs", XZ, [{ type: "circle", x: 0, y: 8, r: 5 }]),
    extrude("re", "rs", 50, "cut", { symmetric: true }),
  ];
  r = eng.rebuild(bore);
  healthy(r, "bore");
  const wall = r.faces.find((f) => f.type === "CYLINDRE")!;
  const v0 = r.volume;
  const cutTo = (extra: object = {}, rad = 2): Feature[] => [...bore, air(20, [{ type: "circle", x: 0, y: 0, r: rad }]), extrude("c", "bs", 1, "cut", { upToFace: true, upTo: { ...fsig(wall), t: wall.type }, ...extra })];
  // The tool runs from z = 20 down to the top of the bore, z = 8 + sqrt(25 - x^2); integrate over the disk.
  const under = (cx: number, rad: number): number => {
    let sum = 0;
    const N = 400;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const x = -rad + (2 * rad * (i + 0.5)) / N;
      const y = -rad + (2 * rad * (j + 0.5)) / N;
      if (x * x + y * y <= rad * rad) sum += (20 - (8 + Math.sqrt(25 - (x + cx) * (x + cx)))) * ((2 * rad) ** 2 / (N * N));
    }
    return sum;
  };
  r = eng.rebuild(cutTo());
  healthy(r, "cut up to a cylinder");
  close(v0 - r.volume, under(0, 2), 2e-4, "cut volume");
  // A pattern of the cut: each copy ends on the same bore.
  r = eng.rebuild([...cutTo({}, 1), { id: "pt", type: "pattern", name: "pt", source: "c", kind: "linear", axis: "x", count: 2, spacing: 2.5 } as Feature]);
  healthy(r, "pattern up to a face");
  close(v0 - r.volume, under(0, 1) + under(2.5, 1), 5e-4, "two copies");
  // A cut up to a face the profile does not reach: no error from the kernel, a clear one.
  r = eng.rebuild(cutTo({ flip: true }));
  assert.match(r.errors.c ?? "", /does not reach the face/);
  eng.dispose();
});

test("offset from a face: the end of an up to face lies a set distance from the surface and follows its shape", () => {
  const eng = new Engine();
  const air = (z: number, profiles: Profile[]): Feature => sketch("bs", { kind: "base", name: "XY", offset: z }, profiles);
  // A flat face: a boss from z = 30 down to the top of the slab (z = 10) stops 2 mm short with a positive offset; a
  // pocket runs 2 mm into the slab with a negative one.
  const slab = box(40, 20, 10);
  const top = eng.rebuild(slab).faces.find((f) => f.planar && f.n[2] > 0.99)!;
  const down = (op: "add" | "cut", offset: number): Feature[] => [...slab, air(30, [{ type: "circle", x: 0, y: 0, r: 4 }]), extrude("b", "bs", 1, op, { ...(op === "add" ? { flip: true } : {}), upToFace: true, upTo: fsig(top), offset })];
  let r = eng.rebuild(down("add", 2));
  healthy(r, "boss short of a face");
  close(r.volume, 8000 + Math.PI * 16 * 18, 1e-9, "boss volume");
  r = eng.rebuild(down("cut", -2));
  healthy(r, "pocket past a face");
  close(r.volume, 8000 - Math.PI * 16 * 2, 1e-9, "pocket volume");
  assert.ok(r.faces.some((f) => f.name === "b.end" && Math.abs(f.c[2] - 8) < 1e-6), "the floor of the pocket takes the cap name");
  // A round face, as on a knurled head: a strip on a plane that touches a rod of radius 10 along x, cut down to 0.5 mm
  // under the round face. The groove keeps its depth across the rod: its floor is the cylinder of radius 9.5.
  const rod: Feature[] = [sketch("rs", { kind: "base", name: "YZ" }, [{ type: "circle", x: 0, y: 0, r: 10 }]), extrude("re", "rs", 40, "add", { symmetric: true })];
  r = eng.rebuild(rod);
  const wall = r.faces.find((f) => f.type === "CYLINDRE")!;
  const v0 = r.volume;
  const disk = (R: number, a: number) => a * Math.sqrt(R * R - a * a) + R * R * Math.asin(a / R); // the width of a circle of radius R integrated over |y| < a
  const groove = 2 * (disk(10, 4) - disk(9.5, 4));
  const knurl = (z: number, extra: Feature[] = []): Feature[] => [...rod, air(z, [{ type: "rect", x: 0, y: 0, w: 2, h: 8 }]), extrude("c", "bs", 1, "cut", { upToFace: true, upTo: { ...fsig(wall), t: wall.type }, offset: -0.5 }), ...extra];
  for (const z of [10, 11]) {
    r = eng.rebuild(knurl(z));
    healthy(r, `groove from z = ${z}`);
    close(v0 - r.volume, groove, 1e-6, `groove volume from z = ${z}`);
  }
  // Short of the round face, from the plane that touches the rod: the profile lies inside the surface moved out, and
  // the cut would run through the rod to the far side of that surface. Refused.
  r = eng.rebuild(knurl(10).map((f) => (f.id === "c" ? { ...f, offset: 0.5 } : f)));
  assert.match(r.errors.c ?? "", /closer to the face than the offset/);
  // A pattern of the groove: each copy ends on the same offset surface.
  r = eng.rebuild(knurl(10, [{ id: "pt", type: "pattern", name: "pt", source: "c", kind: "linear", axis: "x", count: 2, spacing: 2.5 } as Feature]));
  healthy(r, "pattern of the groove");
  close(v0 - r.volume, 2 * groove, 1e-6, "two grooves");
  eng.dispose();
});

test("crossing grooves whose floors lie on one cylinder: a floor merged across the seam of the cylinder leaves a valid solid", () => {
  // A knurl on a head of radius R: a slanted groove 0.127 mm under the round face, its mirror, and a copy of each a
  // quarter turn about the axis. The floors of the grooves lie on one cylinder. With the copies at -90 degrees the
  // floors of the two copies merge across the seam of that cylinder, a merge that can leave the solid open; at +90
  // degrees they merge away from the seam. The two parts are mirror images, with the same volume.
  const eng = new Engine();
  const R = 5.7546875;
  const head: Feature[] = [sketch("hs", { kind: "base", name: "XY", offset: 4.365625 }, [{ type: "circle", x: 0, y: 0, r: R }]), extrude("he", "hs", 3.96875)];
  const wall = eng.rebuild(head).faces.find((f) => f.type === "CYLINDRE")!;
  const strip: Profile = { type: "poly", pts: [[1.5402086976177518, 8.296256305840428], [1.438636749609082, 8.372493694159568], [-1.5402086976177534, 4.4037436941595685], [-1.4386367496090817, 4.327506305840426]] };
  const knurl = (turn: number): Feature[] => [
    ...head,
    sketch("ks", { kind: "base", name: "XZ", offset: -R }, [strip]),
    extrude("k", "ks", 1, "cut", { upToFace: true, upTo: { ...fsig(wall), t: wall.type }, offset: -0.127, flip: true }),
    { id: "m", name: "m", type: "mirror", plane: "YZ", source: "k" } as Feature,
    { id: "p1", name: "p1", type: "pattern", source: "k", kind: "circular", axis: "z", count: 2, spacing: turn } as Feature,
    { id: "p2", name: "p2", type: "pattern", source: "m", kind: "circular", axis: "z", count: 2, spacing: turn } as Feature,
  ];
  const across = eng.rebuild(knurl(-90));
  healthy(across, "copies across the seam");
  const away = eng.rebuild(knurl(90));
  healthy(away, "copies away from the seam");
  close(across.volume, away.volume, 1e-8, "the two knurls");
  eng.dispose();
});

test("up to next for an add: the boss grows from its profile until it meets the part, a slanted face or a cylinder", () => {
  const eng = new Engine();
  const XZ: PlaneRef = { kind: "base", name: "XZ" };
  const air = (z: number, profiles: Profile[]): Feature => sketch("bs", { kind: "base", name: "XY", offset: z }, profiles);
  // The wedge of the up to face test: x -20..20, y -20..0, its top slanted, z = 15 + x/4.
  const wedge: Feature[] = [
    sketch("ws", XZ, [{ type: "poly", pts: [[-20, 0], [20, 0], [20, 20], [-20, 10]] } as Profile]),
    extrude("we", "ws", 20),
  ];
  const boss = (profiles: Profile[], extra: object = {}): Feature[] => [...wedge, air(40, profiles), extrude("b", "bs", 1, "add", { upToNext: true, flip: true, ...extra })];
  let r = eng.rebuild(boss([{ type: "circle", x: 0, y: -10, r: 3 }]));
  healthy(r, "boss up to next");
  close(r.volume, 12000 + Math.PI * 9 * (40 - 15), 1e-7, "boss volume");
  assert.ok(r.faces.some((f) => f.name?.startsWith("b.")), "the walls of the boss are named");
  // Rolled back to before the boss, the part is the wedge alone.
  assert.equal(r.errors.b, undefined);
  // The same boss when the distance field says something else: the distance does not apply.
  r = eng.rebuild(boss([{ type: "circle", x: 0, y: -10, r: 3 }], { distance: 2 }));
  close(r.volume, 12000 + Math.PI * 9 * 25, 1e-7, "distance ignored");
  // Symmetric does not apply either: the boss grows one way from the profile.
  r = eng.rebuild(boss([{ type: "circle", x: 0, y: -10, r: 3 }], { symmetric: true }));
  close(r.volume, 12000 + Math.PI * 9 * 25, 1e-7, "symmetric ignored");
  // A profile of two shapes: each grows to the slant at its own height.
  r = eng.rebuild(boss([{ type: "circle", x: -10, y: -10, r: 2 }, { type: "circle", x: 10, y: -10, r: 2 }]));
  healthy(r, "two shapes");
  close(r.volume, 12000 + Math.PI * 4 * ((40 - 12.5) + (40 - 17.5)), 1e-7, "two bosses");
  // The profile faces away from the part: the plain error.
  r = eng.rebuild(boss([{ type: "circle", x: 0, y: -10, r: 3 }], { flip: false }));
  assert.match(r.errors.b ?? "", /does not reach the part/);
  // The profile beside the part: the prism runs past without a touch.
  r = eng.rebuild(boss([{ type: "circle", x: 100, y: -10, r: 3 }]));
  assert.match(r.errors.b ?? "", /does not reach the part/);
  // A profile that starts inside the part has no gap to fill.
  r = eng.rebuild([...wedge, sketch("bs", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: 0, y: -10, r: 3 }]), extrude("b", "bs", 1, "add", { upToNext: true })]);
  assert.match(r.errors.b ?? "", /does not reach the part/);
  // Nothing to grow to.
  r = eng.rebuild([air(10, [{ type: "circle", x: 0, y: 0, r: 3 }]), extrude("b", "bs", 1, "add", { upToNext: true })]);
  assert.match(r.errors.b ?? "", /no part/);
  // A boss from above onto a cylinder lying along y (radius 10, axis at z = 0): the prism under a curved face.
  const rod: Feature[] = [sketch("rs", XZ, [{ type: "circle", x: 0, y: 0, r: 10 }]), extrude("re", "rs", 20)];
  r = eng.rebuild([...rod, air(30, [{ type: "poly", pts: [[-2, -15], [2, -15], [2, -5], [-2, -5]] } as Profile]), extrude("b", "bs", 1, "add", { upToNext: true, flip: true })]);
  healthy(r, "boss onto a cylinder");
  const area = 4 * 30 - 2 * (Math.sqrt(96) + 50 * Math.asin(0.2));
  close(r.volume, Math.PI * 100 * 20 + 10 * area, 1e-7, "boss on a cylinder volume");
  // A pattern and a mirror of the boss: each copy grows to the slant at its own place.
  const one = boss([{ type: "circle", x: -10, y: -10, r: 2 }]);
  r = eng.rebuild([...one, { id: "pt", type: "pattern", name: "pt", source: "b", kind: "linear", axis: "x", count: 2, spacing: 12 } as Feature]);
  healthy(r, "pattern of a boss up to next");
  close(r.volume, 12000 + Math.PI * 4 * ((40 - 12.5) + (40 - 15.5)), 1e-7, "pattern volume");
  assert.ok(r.faces.some((f) => f.name?.startsWith("b.") && f.name.includes("@1")), "the copy keeps the names of the original's walls");
  r = eng.rebuild([...one, { id: "mr", type: "mirror", name: "mr", plane: "YZ", source: "b" } as Feature]);
  healthy(r, "mirror of a boss up to next");
  close(r.volume, 12000 + Math.PI * 4 * ((40 - 12.5) + (40 - 17.5)), 1e-7, "mirror volume");
});

test("a second direction up to next: the boss runs its distance one way and grows the other way until it meets the part", () => {
  const eng = new Engine();
  const XZ: PlaneRef = { kind: "base", name: "XZ" };
  // The wedge of the test above (top z = 15 + x/4) and a circle 3 mm across at z = 40 over the middle of the slant.
  const wedge: Feature[] = [
    sketch("ws", XZ, [{ type: "poly", pts: [[-20, 0], [20, 0], [20, 20], [-20, 10]] } as Profile]),
    extrude("we", "ws", 20),
  ];
  const at = (x: number): Feature => sketch("bs", { kind: "base", name: "XY", offset: 40 }, [{ type: "circle", x, y: -10, r: 3 }]);
  let r = eng.rebuild([...wedge, at(0), extrude("b", "bs", 5, "add", { distance2: 1, upToNext2: true })]);
  healthy(r, "second direction up to next");
  // 5 mm up from the profile and down to the slant, 15 mm high under the center of the circle (the mean over the circle).
  close(r.volume, 12000 + Math.PI * 9 * (45 - 15), 1e-7, "boss volume");
  assert.equal(r.faces.filter((f) => f.name === "b.end").length, 1);
  close(r.faces.find((f) => f.name === "b.end")!.c[2], 45);
  assert.ok(r.faces.some((f) => f.name?.startsWith("b.s0")), "the wall of the boss is named");
  // Distance 2 does not apply.
  r = eng.rebuild([...wedge, at(0), extrude("b", "bs", 5, "add", { distance2: 7, upToNext2: true })]);
  close(r.volume, 12000 + Math.PI * 9 * 30, 1e-7, "distance 2 ignored");
  // Off the part, the second direction meets nothing.
  r = eng.rebuild([...wedge, at(100), extrude("b", "bs", 5, "add", { distance2: 1, upToNext2: true })]);
  assert.match(r.errors.b ?? "", /does not reach the part/);
  // A mirror copies the grown boss: the copy at x = 0 mirrored in YZ lands on itself, so a boss at x = -10 is used.
  r = eng.rebuild([...wedge, at(-10), extrude("b", "bs", 5, "add", { distance2: 1, upToNext2: true }), { id: "mr", type: "mirror", name: "mr", plane: "YZ", source: "b" } as Feature]);
  healthy(r, "mirror of the boss");
  close(r.volume, 12000 + Math.PI * 9 * ((45 - 12.5) + (45 - 17.5)), 1e-7, "mirror volume");
  eng.dispose();
});

test("a move turns the part about a line and shifts it; a copy keeps the part and adds moved copies", () => {
  const eng = new Engine();
  const feats = box(40, 20, 10); // x -20..20, y -10..10, z 0..10
  const near3 = (a: number[], b: number[], label: string) => a.forEach((v, i) => close(v, b[i], 1e-9, `${label}[${i}]`));
  // A shift alone.
  let r = eng.rebuild([...feats, { id: "m", type: "move", name: "m", dx: 5, dy: -3, dz: 7, angle: 0, axis: "z" }]);
  healthy(r, "shift");
  near3(r.bbox!.min, [-15, -13, 7], "shift min");
  near3(r.bbox!.max, [25, 7, 17], "shift max");
  close(r.volume, 8000);
  // Names stay with the faces, and the profile's frame moves with the part.
  const before = eng.rebuild(feats);
  for (const f of before.faces) if (f.name) assert.ok(r.faces.some((g) => g.name === f.name), `face ${f.name} kept its name`);
  near3(r.frames.s1.o, [5, -3, 7], "frame");
  // A quarter turn about z through (20, 10, 0), the corner of the box, then a shift up.
  r = eng.rebuild([...feats, { id: "m", type: "move", name: "m", dx: 0, dy: 0, dz: 1, angle: 90, axis: "z", at: [20, 10, 0] }]);
  healthy(r, "turn");
  // (x, y) goes to (30 - y, x - 10).
  near3(r.bbox!.min, [20, -30, 1], "turn min");
  near3(r.bbox!.max, [40, 10, 11], "turn max");
  // A reference axis along x at z = 10, y = -10 (the top front edge; the XZ plane faces -y): half a turn puts the
  // box above the line, in front of the part's old place.
  r = eng.rebuild([
    ...feats,
    { id: "ax", type: "axis", name: "ax", on: { kind: "planes", a: { kind: "base", name: "XY", offset: 10 }, b: { kind: "base", name: "XZ", offset: 10 } } },
    { id: "m", type: "move", name: "m", dx: 0, dy: 0, dz: 0, angle: 180, axis: "z", datum: "ax" },
  ] as Feature[]);
  healthy(r, "datum");
  near3(r.bbox!.min, [-20, -30, 10], "datum min");
  near3(r.bbox!.max, [20, -10, 20], "datum max");
  // Two copies 50 mm apart along x: three boxes, the copies named apart.
  r = eng.rebuild([...feats, { id: "m", type: "move", name: "m", dx: 50, dy: 0, dz: 0, angle: 0, axis: "z", copy: true, count: 2 }]);
  healthy(r, "copy");
  close(r.volume, 3 * 8000);
  near3(r.bbox!.max, [120, 10, 10], "copy max");
  assert.ok(r.faces.some((f) => f.name?.endsWith("~c1")) && r.faces.some((f) => f.name?.endsWith("~c2")), "copies named ~c1 and ~c2");
  near3(r.frames.s1.o, [0, 0, 0], "a copy leaves the profile frame in place");
  // Copies that overlap the part join it.
  r = eng.rebuild([...feats, { id: "m", type: "move", name: "m", dx: 20, dy: 0, dz: 0, angle: 0, axis: "z", copy: true, count: 1 }]);
  close(r.volume, 60 * 20 * 10);
  const bad = eng.rebuild([...feats, { id: "m", type: "move", name: "m", dx: 20, dy: 0, dz: 0, angle: 0, axis: "z", copy: true, count: 0 }]);
  assert.match(bad.errors.m, /whole number from 1 to 100/);
  eng.dispose();
});

// Two blends of 3 mm on the two long edges of one 6 mm side meet at mid-height and take the whole side face.
test("a fillet or chamfer as wide as the face next to the edges (a full round) builds", () => {
  for (const type of ["fillet", "chamfer"] as const) {
    const eng = new Engine();
    const feats = box(40, 20, 6);
    let r = eng.rebuild(feats);
    const yMax = Math.max(...r.edges.map((e) => e.m[1]));
    const along = r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[0]) > 0.9 && Math.abs(e.m[1] - yMax) < 1e-6);
    assert.equal(along.length, 2);
    feats.push(type === "fillet" ? { id: "f", type, name: "f", radius: 3, edges: along.map(sig) } : { id: "f", type, name: "f", distance: 3, edges: along.map(sig) });
    r = eng.rebuild(feats);
    healthy(r, type);
    // Built smaller by FULL_ROUND, which leaves a strip of the face between the two blends.
    const s = 3 - FULL_ROUND;
    close(r.volume, 4800 - 40 * 2 * s * s * (type === "fillet" ? 1 - Math.PI / 4 : 0.5), 1e-7, type);
    assert.deepEqual(r.short, { f: FULL_ROUND }, "the result says how much smaller the blend was built");
    eng.dispose();
  }
});

// A 2 mm fillet at the foot of a pad 1.5 mm tall runs past the top of the pad, which the kernel cannot build: the
// corner is filled and the fill trimmed at the top of the pad. Its section is the 2 mm square less the quarter circle,
// less the sliver above the pad: 4 - pi - (1 - (0.25 sqrt(3.75) + 2 asin(0.25))).
test("a fillet taller than the face it starts on fills the corner and stops where the face ends", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    ...box(40, 20, 10),
    sketch("s2", { kind: "face", sig: { c: [0, 0, 10], n: [0, 0, 1] } }, [{ type: "rect", x: 0, y: 0, w: 10, h: 6 }]),
    extrude("e2", "s2", 1.5),
  ];
  let r = eng.rebuild(feats);
  healthy(r, "pad");
  const foot = r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[1]) > 0.9 && Math.abs(e.m[0] - 5) < 1e-6 && Math.abs(e.m[2] - 10) < 1e-6);
  assert.equal(foot.length, 1);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 2, edges: foot.map(sig) });
  r = eng.rebuild(feats);
  healthy(r, "fillet");
  const section = 4 - Math.PI - (1 - (0.25 * Math.sqrt(3.75) + 2 * Math.asin(0.25)));
  close(r.volume, 8000 + 90 + 6 * section, 1e-7, "volume");
  // The round face is named after the edge, as a fillet that the kernel builds.
  assert.ok(r.faces.some((f) => f.type === "CYLINDRE" && f.name?.startsWith("f.f:")), "the round face is named for the fillet");
  assert.ok(r.faces.some((f) => f.planar && f.name?.startsWith("f.cap:")), "the flat face where the fillet stops is named");
  assert.ok(r.faces.every((f) => f.name), "every face has a name");
  eng.dispose();
});

test("fillet of all top edges (chain with corners)", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const topEdges = r.edges.filter((e) => Math.abs(e.m[2] - 10) < 1e-6);
  assert.equal(topEdges.length, 4);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 2, edges: topEdges.map(sig) });
  r = eng.rebuild(feats);
  healthy(r);
  assert.ok(r.volume < 8000 && r.volume > 7900);
  eng.dispose();
});

test("shell with an open top", () => {
  const eng = new Engine();
  const feats = box(40, 20, 10);
  let r = eng.rebuild(feats);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push({ id: "sh", type: "shell", name: "sh", thickness: 2, faces: [fsig(top)] });
  r = eng.rebuild(feats);
  healthy(r);
  close(r.volume, 8000 - 36 * 16 * 8, 1e-6);
  eng.dispose();
});

test("revolve: full and partial", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "rect", x: 15, y: 5, w: 10, h: 10 }]),
    { id: "r", type: "revolve", name: "r", sketch: "s", axis: "y", angle: 360, op: "add" },
  ];
  let r = eng.rebuild(feats);
  healthy(r, "full");
  close(r.volume, Math.PI * (400 - 100) * 10);
  (feats[1] as any).angle = 90;
  r = eng.rebuild(feats);
  healthy(r, "quarter");
  close(r.volume, (Math.PI * (400 - 100) * 10) / 4);
  eng.dispose();
});

test("revolve about a tilted axis: the axis turned within the profile plane", () => {
  const eng = new Engine();
  // The x axis turned 90 degrees runs along profile y; its offset then runs along -x, so -5 puts the axis at x = 5.
  const feats: Feature[] = [
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "rect", x: 15, y: 5, w: 10, h: 10 }]),
    { id: "r", type: "revolve", name: "r", sketch: "s", axis: "x", tilt: 90, offset: -5, angle: 360, op: "add" },
  ];
  const r = eng.rebuild(feats);
  healthy(r, "tilt 90");
  close(r.volume, 2 * Math.PI * 10 * 100);
  // A 6 x 6 square centered at (15, 5), about the line through the origin at 45 degrees: its center is 10 / sqrt(2) from it.
  const feats2: Feature[] = [
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "rect", x: 15, y: 5, w: 6, h: 6 }]),
    { id: "r", type: "revolve", name: "r", sketch: "s", axis: "x", tilt: 45, angle: 360, op: "add" },
  ];
  const r2 = eng.rebuild(feats2);
  healthy(r2, "tilt 45");
  close(r2.volume, 2 * Math.PI * (10 / Math.SQRT2) * 36);
  // The side faces keep the names of the profile segments.
  const named = new Set(r2.faces.map((f: any) => f.name).filter((n: any) => /^r\./.test(n ?? "")));
  assert.ok(named.size >= 3, `named faces ${[...named]}`);
});

test("revolve about an offset axis: a square off the moved axis gives the volume of a ring", () => {
  const eng = new Engine();
  // A 10 x 10 square centered at (15, 5), turned about the profile y axis moved to x = 5: its center is R = 10 from the
  // axis, so the volume is 2 pi R A with A = 100.
  const feats: Feature[] = [
    sketch("s", { kind: "base", name: "XZ" }, [{ type: "rect", x: 15, y: 5, w: 10, h: 10 }]),
    { id: "r", type: "revolve", name: "r", sketch: "s", axis: "y", offset: 5, angle: 360, op: "add" },
  ];
  const r = eng.rebuild(feats);
  healthy(r, "offset");
  close(r.volume, 2 * Math.PI * 10 * 100);
  // The x axis moved to y = -5 (along profile y): the center at y = 5 is again 10 from it.
  (feats[1] as any).axis = "x";
  (feats[1] as any).offset = -5;
  const r2 = eng.rebuild(feats);
  healthy(r2, "offset x");
  close(r2.volume, 2 * Math.PI * 10 * 100);
  // The faces of the tool keep the names of the profile segments: four distinct side faces.
  const named = new Set(r2.faces.map((f: any) => f.name).filter((n: any) => /^r\./.test(n ?? "")));
  assert.equal(named.size, 4);
  eng.dispose();
});

test("linear and circular patterns of a cut", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]),
    extrude("e1", "s1", 5),
    sketch("s2", XY, [{ type: "circle", x: 30, y: 0, r: 4 }]),
    extrude("c", "s2", 5, "add"),
  ];
  // Cut upward from the XY plane through the plate: use an "add" tool flipped into a cut.
  feats[3] = { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 5, op: "cut", flip: true };
  let r = eng.rebuild(feats);
  healthy(r, "one hole");
  close(r.volume, 50000 - Math.PI * 16 * 5);
  feats.push({ id: "p", type: "pattern", name: "p", source: "c", kind: "circular", axis: "z", count: 6, spacing: 360 });
  r = eng.rebuild(feats);
  healthy(r, "circular");
  close(r.volume, 50000 - 6 * Math.PI * 16 * 5);
  assert.equal(r.faces.filter((f) => f.type === "CYLINDRE").length, 6);
  feats[4] = { id: "p", type: "pattern", name: "p", source: "c", kind: "linear", axis: "x", count: 4, spacing: -20 };
  r = eng.rebuild(feats);
  healthy(r, "linear");
  close(r.volume, 50000 - 4 * Math.PI * 16 * 5);
  eng.dispose();
});

test("a grid pattern of a cut: copies along two directions, with the limits on its size and directions", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]),
    extrude("e1", "s1", 5),
    sketch("s2", XY, [{ type: "circle", x: -30, y: -30, r: 4 }]),
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 5, op: "cut", flip: true },
    { id: "p", type: "pattern", name: "p", source: "c", kind: "linear", axis: "x", count: 3, spacing: 20, axis2: "y", count2: 2, spacing2: 15 },
  ];
  let r = eng.rebuild(feats);
  healthy(r, "grid");
  close(r.volume, 50000 - 6 * Math.PI * 16 * 5);
  const holes = r.faces.filter((f) => f.type === "CYLINDRE");
  assert.equal(holes.length, 6);
  // One hole at each point of the grid: x at -30, -10 and 10, y at -30 and -15.
  const centers = holes.map((f) => `${Math.round(f.c[0])},${Math.round(f.c[1])}`).sort();
  assert.deepEqual(centers, ["-10,-15", "-10,-30", "-30,-15", "-30,-30", "10,-15", "10,-30"]);
  // A second count of 1 leaves one row.
  feats[4] = { ...(feats[4] as any), count2: 1 };
  r = eng.rebuild(feats);
  healthy(r, "one row");
  close(r.volume, 50000 - 3 * Math.PI * 16 * 5);
  // More than 200 copies in all, and two parallel directions, are refused.
  feats[4] = { ...(feats[4] as any), count: 20, count2: 11, spacing: 1, spacing2: 1 };
  assert.match(eng.rebuild(feats).errors.p ?? "", /limited to 200 copies/);
  feats[4] = { ...(feats[4] as any), count: 3, count2: 2, spacing: 20, spacing2: 15, axis2: "x" };
  assert.match(eng.rebuild(feats).errors.p ?? "", /parallel/);
  eng.dispose();
});

test("a sketch pattern of a cut: a copy at the center of each circle of a sketch, none at the original", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]),
    extrude("e1", "s1", 5),
    sketch("s2", XY, [{ type: "circle", x: -30, y: -30, r: 4 }]),
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 5, op: "cut", flip: true },
    // The places: one circle on the original, two more, and a construction circle; a line does not count.
    sketch("sp", { kind: "base", name: "XY", offset: 5 }, [
      { type: "circle", x: -30, y: -30, r: 1 },
      { type: "circle", x: 0, y: 0, r: 1 },
      { type: "circle", x: 20, y: 30, r: 2 },
      { type: "circle", x: 30, y: -20, r: 1, construction: true },
      { type: "poly", pts: [[0, 0], [10, 10]] },
    ]),
    { id: "p", type: "pattern", name: "p", source: "c", kind: "sketch", sketch: "sp", axis: "x", count: 2, spacing: 20 },
  ];
  let r = eng.rebuild(feats);
  healthy(r, "sketch pattern");
  close(r.volume, 50000 - 4 * Math.PI * 16 * 5);
  const centers = r.faces.filter((f) => f.type === "CYLINDRE").map((f) => `${Math.round(f.c[0])},${Math.round(f.c[1])}`).sort();
  assert.deepEqual(centers, ["-30,-30", "0,0", "20,30", "30,-20"]);
  // A pattern that names no sketch, or a sketch with no circles, says so.
  feats[5] = { ...(feats[5] as any), sketch: undefined };
  assert.match(eng.rebuild(feats).errors.p ?? "", /Choose the sketch/);
  feats[5] = { ...(feats[5] as any), sketch: "s1" };
  assert.match(eng.rebuild(feats).errors.p ?? "", /no circles/);
  eng.dispose();
});

/** A plate with a boss of radius 6 and height 10 at (-30, 0), a hole of radius 2 through the boss, and the circular edges of the boss at z. */
function bossPart(): { feats: Feature[]; edgesAt: (r: BuildResult, z: number, radius: number) => EdgeSig[] } {
  const feats: Feature[] = [
    sketch("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]),
    extrude("e1", "s1", 5),
    sketch("s2", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: -30, y: 0, r: 6 }]),
    extrude("b", "s2", 10),
  ];
  const edgesAt = (r: BuildResult, z: number, radius: number): EdgeSig[] =>
    r.edges.filter((e) => e.type === "CIRCLE" && Math.abs(e.m[2] - z) < 1e-6 && Math.abs(e.len - 2 * Math.PI * radius) < 1e-6).map(sig);
  return { feats, edgesAt };
}

test("a pattern of several features: a boss and the hole in it are repeated together", () => {
  const eng = new Engine();
  const { feats } = bossPart();
  feats.push(sketch("s3", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: -30, y: 0, r: 2 }]));
  feats.push({ ...extrude("c", "s3", 10, "cut", { flip: true }) });
  let r = eng.rebuild(feats);
  healthy(r, "boss with a hole");
  const one = Math.PI * (36 - 4) * 10;
  close(r.volume, 50000 + one, 1e-9, "one boss");
  // The boss alone, repeated: copies of the boss without its hole.
  const pattern = { id: "p", type: "pattern", name: "p", source: "b", kind: "linear", axis: "x", count: 3, spacing: 25 } as const;
  r = eng.rebuild([...feats, { ...pattern }]);
  healthy(r, "boss only");
  close(r.volume, 50000 + one + 2 * Math.PI * 36 * 10, 1e-9, "boss only volume");
  // The boss and its hole: three bosses with a hole each.
  r = eng.rebuild([...feats, { ...pattern, sources: ["b", "c"] }]);
  healthy(r, "boss and hole");
  close(r.volume, 50000 + 3 * one, 1e-9, "boss and hole volume");
  assert.equal(r.faces.filter((f) => f.type === "CYLINDRE").length, 6);
  // The order of the list of sources does not matter: the features are repeated in the order of the part.
  r = eng.rebuild([...feats, { ...pattern, source: "c", sources: ["c", "b"] }]);
  healthy(r, "sources out of order");
  close(r.volume, 50000 + 3 * one, 1e-9, "sources out of order volume");
  // A circular pattern and a grid take several sources too.
  r = eng.rebuild([...feats, { id: "p", type: "pattern", name: "p", source: "b", sources: ["b", "c"], kind: "circular", axis: "z", count: 4, spacing: 360 } as Feature]);
  healthy(r, "circular");
  close(r.volume, 50000 + 4 * one, 1e-9, "circular volume");
  r = eng.rebuild([...feats, { ...pattern, sources: ["b", "c"], count: 2, count2: 2, axis2: "y", spacing2: 30 } as Feature]);
  healthy(r, "grid");
  close(r.volume, 50000 + 4 * one, 1e-9, "grid volume");
  // A source that makes no tool body is refused with its name.
  r = eng.rebuild([...feats, { ...pattern, sources: ["b", "s3"] }]);
  assert.match(r.errors.p ?? "", /cannot repeat s3/);
  eng.dispose();
});

test("a pattern of a boss and the fillet or chamfer on its edges: each copy is rounded", () => {
  const eng = new Engine();
  const { feats, edgesAt } = bossPart();
  let r = eng.rebuild(feats);
  const top = edgesAt(r, 15, 6);
  const foot = edgesAt(r, 5, 6);
  assert.equal(top.length, 1);
  assert.equal(foot.length, 1);
  const rounded = (extra: Feature[]): number => {
    const q = eng.rebuild([...feats, ...extra]);
    healthy(q, "one rounded boss");
    return q.volume;
  };
  const pattern = { id: "p", type: "pattern", name: "p", source: "b", kind: "linear", axis: "x", count: 3, spacing: 25 } as const;
  const cases: [string, Feature, number][] = [
    ["fillet of the rim", { id: "f", type: "fillet", name: "f", radius: 2, edges: top }, 0],
    ["chamfer of the rim", { id: "f", type: "chamfer", name: "f", distance: 1.5, edges: top }, 0],
    ["fillet of the foot, where the boss meets the plate", { id: "f", type: "fillet", name: "f", radius: 1.5, edges: foot }, 0],
    ["fillet of the rim and the foot", { id: "f", type: "fillet", name: "f", radius: 1.5, edges: [...top, ...foot] }, 0],
  ];
  for (const [label, fe] of cases) {
    const single = rounded([fe]);
    const lost = single - (50000 + Math.PI * 36 * 10);
    // Three bosses, each rounded as the first is: the volume of a plain boss changes by the same amount for each.
    r = eng.rebuild([...feats, fe, { ...pattern, sources: ["b", "f"] } as Feature]);
    healthy(r, label);
    close(r.volume, 50000 + 3 * Math.PI * 36 * 10 + 3 * lost, 1e-9, label);
    // The same on a circular pattern and on a pattern to the circles of a sketch.
    r = eng.rebuild([...feats, fe, { ...pattern, sources: ["b", "f"], kind: "circular", axis: "z", count: 4, spacing: 360 } as Feature]);
    healthy(r, `${label}, circular`);
    close(r.volume, 50000 + 4 * Math.PI * 36 * 10 + 4 * lost, 1e-9, `${label}, circular`);
  }
  // Without the fillet in the sources the copies stay sharp.
  r = eng.rebuild([...feats, cases[0][1], { ...pattern } as Feature]);
  healthy(r, "boss alone");
  const lost = rounded([cases[0][1]]) - (50000 + Math.PI * 36 * 10);
  close(r.volume, 50000 + 3 * Math.PI * 36 * 10 + lost, 1e-9, "only the original is rounded");
  // The fillet comes after a hole in the boss: all three are repeated together.
  const withHole = [...feats, sketch("s3", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: -30, y: 0, r: 2 }]), extrude("c", "s3", 10, "cut", { flip: true })];
  r = eng.rebuild(withHole);
  const rim = edgesAt(r, 15, 6);
  const f3: Feature = { id: "f", type: "fillet", name: "f", radius: 1, edges: rim };
  r = eng.rebuild([...withHole, f3]);
  healthy(r, "rounded boss with a hole");
  const kept = r.volume - 50000;
  r = eng.rebuild([...withHole, f3, { ...pattern, sources: ["b", "c", "f"] } as Feature]);
  healthy(r, "boss, hole and fillet");
  close(r.volume, 50000 + 3 * kept, 1e-9, "boss, hole and fillet volume");
  // A sketch pattern.
  const places = sketch("sp", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: -30, y: 0, r: 1 }, { type: "circle", x: 0, y: 20, r: 1 }, { type: "circle", x: 30, y: -20, r: 1 }]);
  r = eng.rebuild([...withHole, f3, places, { id: "p", type: "pattern", name: "p", source: "b", sources: ["b", "c", "f"], kind: "sketch", sketch: "sp", axis: "x", count: 2, spacing: 20 } as Feature]);
  healthy(r, "sketch pattern of boss, hole and fillet");
  close(r.volume, 50000 + 3 * kept, 1e-9, "sketch pattern volume");
  eng.dispose();
});

test("a pattern says why a source cannot be repeated", () => {
  const eng = new Engine();
  const { feats, edgesAt } = bossPart();
  let r = eng.rebuild(feats);
  const top = edgesAt(r, 15, 6);
  const fillet = (extra = {}): Feature => ({ id: "f", type: "fillet", name: "f", radius: 2, edges: top, ...extra }) as Feature;
  const pattern = (sources: string[]): Feature => ({ id: "p", type: "pattern", name: "p", source: sources[0], sources, kind: "linear", axis: "x", count: 3, spacing: 25 }) as Feature;
  // A fillet alone has no geometry of its own to repeat.
  r = eng.rebuild([...feats, fillet(), pattern(["f"])]);
  assert.match(r.errors.p ?? "", /must also hold the feature that makes their edges/);
  // A fillet of a variable radius.
  r = eng.rebuild([...feats, fillet({ variable: { transition: "smooth", points: [{ at: top[0].m, radius: 1 }] } }), pattern(["b", "f"])]);
  assert.match(r.errors.p ?? "", /variable radius/);
  // An edge of the plate is not on the repeated geometry.
  const plate = r.edges.filter((e) => Math.abs(e.m[2] - 5) < 1e-6 && e.type === "LINE").slice(0, 1).map(sig);
  r = eng.rebuild([...feats, fillet({ edges: plate }), pattern(["b", "f"])]);
  assert.match(r.errors.p ?? "", /not on the geometry the pattern repeats/);
  // A suppressed source.
  r = eng.rebuild([...feats, fillet({ suppressed: true }), pattern(["b", "f"])]);
  assert.match(r.errors.p ?? "", /suppressed/);
  // A fillet that failed.
  r = eng.rebuild([...feats, fillet({ radius: 50 }), pattern(["b", "f"])]);
  assert.match(r.errors.p ?? "", /has an error/);
  // A missing source.
  r = eng.rebuild([...feats, pattern(["b", "gone"])]);
  assert.match(r.errors.p ?? "", /missing/);
  eng.dispose();
});

test("mirror about a base plane", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s", XY, [{ type: "rect", x: 10, y: 0, w: 20, h: 10 }]),
    extrude("e", "s", 5),
    sketch("s2", XY, [{ type: "circle", x: 15, y: 0, r: 2 }]),
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 5, op: "cut", flip: true },
    { id: "m", type: "mirror", name: "m", plane: "YZ" },
  ];
  const r = eng.rebuild(feats);
  healthy(r);
  close(r.volume, 2 * (1000 - Math.PI * 4 * 5));
  close(r.bbox!.min[0], -20);
  eng.dispose();
});

test("mirror of one feature copies its tool alone", () => {
  const eng = new Engine();
  // A bar across the YZ plane with a hole through it at x = 15; mirroring the hole alone makes a second hole at x = -15.
  const feats: Feature[] = [
    sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 40, h: 10 }]),
    extrude("e", "s", 5),
    sketch("s2", XY, [{ type: "circle", x: 15, y: 0, r: 2 }]),
    { id: "c", type: "extrude", name: "c", sketch: "s2", distance: 5, op: "cut", flip: true },
    { id: "m", type: "mirror", name: "m", plane: "YZ", source: "c" },
  ];
  const r = eng.rebuild(feats);
  healthy(r);
  close(r.volume, 2000 - 2 * Math.PI * 4 * 5);
  close(r.bbox!.min[0], -20);
  eng.dispose();
});

test("upstream edits: downstream references are found again", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push(sketch("s2", { kind: "face", sig: fsig(top) }, [{ type: "circle", x: 0, y: 0, r: 4 }]));
  feats.push(extrude("boss", "s2", 6));
  r = eng.rebuild(feats);
  const vertical = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 2, edges: vertical.map(sig) });
  r = eng.rebuild(feats);
  healthy(r, "before edit");
  const expected = (w: number, h: number, d: number) => w * h * d - (4 - Math.PI) * 4 * d + Math.PI * 16 * 6;
  close(r.volume, expected(40, 20, 10));
  // Make the plate taller and wider: the boss stays on the top face, the fillets on the corners.
  (feats[1] as any).distance = 14;
  (feats[0] as any).profiles[0].w = 50;
  r = eng.rebuild(feats);
  healthy(r, "after edit");
  close(r.volume, expected(50, 20, 14));
  close(r.bbox!.max[2], 20);
  eng.dispose();
});

test("corner fillets are not captured by nearby edges of the same length", () => {
  // A slot close to a corner has vertical tangent edges as long as the corner edge.
  // After the plate is widened the old corner position is nearer to the slot than to the new corner.
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s", XY, [
      { type: "rect", x: 0, y: 0, w: 100, h: 24 },
      { type: "slot", x1: 30, y1: -4, x2: 42, y2: -4, r: 4 },
    ]),
    extrude("e", "s", 10),
  ];
  let r = eng.rebuild(feats);
  const corners = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9 && Math.abs(Math.abs(e.m[0]) - 50) < 1e-6);
  assert.equal(corners.length, 4);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 3, edges: corners.map(sig) });
  const slotArea = Math.PI * 16 + 8 * 12;
  const vol = (w: number) => (w * 24 - slotArea) * 10 - (4 - Math.PI) * 9 * 10;
  r = eng.rebuild(feats);
  healthy(r, "before");
  close(r.volume, vol(100));
  (feats[0] as any).profiles[0].w = 160;
  r = eng.rebuild(feats);
  healthy(r, "after");
  close(r.volume, vol(160));
  // Documents saved before edges carried their adjacent faces still resolve by position.
  (feats[0] as any).profiles[0].w = 100;
  (feats[2] as any).edges = corners.map((e) => ({ m: e.m, d: e.d, type: e.type, len: e.len }));
  r = eng.rebuild(feats);
  healthy(r, "legacy");
  close(r.volume, vol(100));
  // A fillet whose edge has disappeared reports an error instead of moving to another edge.
  (feats[2] as any).edges = [{ ...sig(corners[0]), adj: [{ t: "PLANE", n: [0.6, 0.8, 0] }, { t: "PLANE", n: [0, 0, 1] }] }];
  r = eng.rebuild(feats);
  assert.match(r.errors["f"] ?? "", /no longer exists/);
  eng.dispose();
});

test("incremental rebuild equals a rebuild from scratch", () => {
  const feats = box();
  const a = new Engine();
  let r = a.rebuild(feats);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push(sketch("s2", { kind: "face", sig: fsig(top) }, [{ type: "slot", x1: -8, y1: 0, x2: 8, y2: 0, r: 3 }]));
  feats.push(extrude("c", "s2", 4, "cut"));
  a.rebuild(feats);
  (feats[3] as any).distance = 6;
  r = a.rebuild(feats);
  assert.equal(r.rebuiltFrom, 3);
  const b = new Engine();
  const r2 = b.rebuild(feats);
  assert.equal(r2.rebuiltFrom, 0);
  close(r.volume, r2.volume, 1e-12);
  close(r.area, r2.area, 1e-12);
  assert.equal(r.faces.length, r2.faces.length);
  a.dispose();
  b.dispose();
});

test("errors are reported per feature and the part survives", () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const vertical = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 50, edges: vertical.map(sig) });
  r = eng.rebuild(feats);
  assert.ok(r.errors["f"], "oversized fillet reports an error");
  close(r.volume, 8000);
  assert.ok(r.mesh, "previous geometry is still shown");
  // A cut that removes everything is refused.
  feats[2] = sketch("s2", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]);
  feats.push({ id: "c", type: "extrude", name: "c", sketch: "s2", distance: 20, op: "cut", flip: true });
  r = eng.rebuild(feats);
  assert.ok(r.errors["c"], "cut that leaves nothing reports an error");
  close(r.volume, 8000);
  // Suppressed features are skipped.
  r = eng.rebuild([...box(), { ...(feats[3] as any), suppressed: true }]);
  assert.deepEqual(r.errors, {});
  // Missing sketch reference.
  r = eng.rebuild([extrude("e", "nope", 5)]);
  assert.ok(r.errors["e"]);
  assert.equal(r.mesh, null);
  // Bad dimensions.
  r = eng.rebuild([sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 0, h: 5 }]), extrude("e", "s", 5)]);
  assert.ok(r.errors["e"]);
  r = eng.rebuild([sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 5, h: 5 }]), extrude("e", "s", -1)]);
  assert.ok(r.errors["e"]);
  eng.dispose();
});

test("STEP export round trip preserves the solid", async () => {
  const eng = new Engine();
  const feats = box();
  let r = eng.rebuild(feats);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push(sketch("s2", { kind: "face", sig: fsig(top) }, [{ type: "circle", x: 5, y: 2, r: 4 }]));
  feats.push(extrude("c", "s2", 3, "cut", { throughAll: true }));
  r = eng.rebuild(feats);
  const blob = eng.exportSTEP();
  const text = await blob.text();
  assert.ok(text.startsWith("ISO-10303-21"));
  assert.ok(text.includes("MANIFOLD_SOLID_BREP"), "STEP holds a solid, not loose surfaces");
  const back: any = await R.importSTEP(blob);
  close(R.measureVolume(back), r.volume, 1e-9);
  close(R.measureArea(back), r.area, 1e-9);
  eng.dispose();
});

test("STL export is binary and has the right triangle count header", async () => {
  const eng = new Engine();
  eng.rebuild(box());
  const buf = new Uint8Array(await eng.exportSTL().arrayBuffer());
  const n = new DataView(buf.buffer).getUint32(80, true);
  assert.equal(n, 12);
  assert.equal(buf.length, 84 + 50 * n);
  eng.dispose();
});

test("STEP import as a base solid, then edited", async () => {
  // Make a STEP file with one engine, import it into another, and keep modeling.
  const src = new Engine();
  src.rebuild(box(50, 30, 12));
  const step = await src.exportSTEP().text();
  src.dispose();

  const eng = new Engine();
  const feats: Feature[] = [{ id: "im", type: "import", name: "Import", format: "step", data: step }];
  await eng.prepare(feats);
  let r = eng.rebuild(feats);
  healthy(r, "imported");
  close(r.volume, 50 * 30 * 12);
  assert.equal(r.faces.length, 6);
  const top = r.faces.find((f) => f.n[2] > 0.9)!;
  feats.push(sketch("s", { kind: "face", sig: fsig(top) }, [{ type: "circle", x: 0, y: 0, r: 5 }]));
  feats.push(extrude("c", "s", 5, "cut", { throughAll: true }));
  r = eng.rebuild(feats);
  const corners = r.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9);
  assert.equal(corners.length, 4);
  feats.push({ id: "f", type: "fillet", name: "f", radius: 4, edges: corners.map(sig) });
  await eng.prepare(feats);
  r = eng.rebuild(feats);
  healthy(r, "edited import");
  close(r.volume, (1500 - Math.PI * 25 - (4 - Math.PI) * 16) * 12);
  assert.equal(r.rebuiltFrom, 3, "the import itself is reused from the cache");

  // Bad files give a clear error and leave the engine usable.
  const bad: Feature[] = [{ id: "x", type: "import", name: "x", format: "step", data: "not a step file" }];
  await eng.prepare(bad);
  r = eng.rebuild(bad);
  assert.match(r.errors["x"], /not a STEP file/);
  eng.dispose();
});

test("a triangle limit gives a lighter mesh of the same solid", () => {
  const eng = new Engine();
  const feats: Feature[] = [
    sketch("s", { kind: "base", name: "XY" }, [{ type: "circle", x: 0, y: 0, r: 20 }, ...Array.from({ length: 30 }, (_v, k) => ({ type: "circle" as const, x: 14 * Math.cos((k * Math.PI) / 15), y: 14 * Math.sin((k * Math.PI) / 15), r: 1 }))]),
    extrude("e", "s", 10),
  ];
  const fine = eng.rebuild(feats);
  const light = new Engine().rebuild(feats, { maxTriangles: 1500 });
  const tris = (r: typeof fine) => r.mesh!.indices.length / 3;
  assert.ok(tris(fine) > 1500, `the fine mesh has ${tris(fine)} triangles`);
  assert.ok(tris(light) < tris(fine) * 0.7, `lighter: ${tris(light)} against ${tris(fine)}`);
  close(light.volume, fine.volume);
  assert.equal(light.faces.length, fine.faces.length);
  assert.equal(new Engine().rebuild(feats, { maxTriangles: 1e9 }).mesh!.indices.length, fine.mesh!.indices.length);
});

test("a variable-radius fillet: the volume lies between the two constant fillets, and a straight change matches the estimate", () => {
  const eng = new Engine();
  const feats = box(40, 20, 10);
  const r = eng.rebuild(feats);
  const yMax = Math.max(...r.edges.map((e) => e.m[1]));
  const zMax = Math.max(...r.edges.map((e) => e.m[2]));
  const edge = r.edges.find((e) => e.type === "LINE" && Math.abs(e.d[0]) > 0.9 && Math.abs(e.m[1] - yMax) < 1e-6 && Math.abs(e.m[2] - zMax) < 1e-6)!;
  const L = edge.len;
  const end = (s: number): [number, number, number] => [edge.m[0] + (s * L) / 2, edge.m[1], edge.m[2]];
  const fillet = (radius: number, variable?: Extract<Feature, { type: "fillet" }>["variable"]): Feature => ({ id: "f", type: "fillet", name: "f", radius, edges: [sig(edge)], ...(variable ? { variable } : {}) });
  const lost = (f: Feature): number => {
    const b = eng.rebuild([...feats, f]);
    healthy(b, "variable fillet");
    assert.equal(b.errors.f, undefined);
    return r.volume - b.volume;
  };
  const k = 1 - Math.PI / 4;
  const c2 = lost(fillet(2));
  const c5 = lost(fillet(5));
  close(c2, k * 4 * L, 1e-6);
  close(c5, k * 25 * L, 1e-6);
  const points = [
    { at: end(-1), radius: 2 },
    { at: end(1), radius: 5 },
  ];
  const straight = lost(fillet(3, { transition: "straight", points }));
  const smooth = lost(fillet(3, { transition: "smooth", points }));
  for (const v of [straight, smooth]) assert.ok(v > c2 && v < c5, `between the constant fillets: ${v}`);
  // The sections across a straight change are quarter-round to the radius there: the volume is k L (r1^2 + r1 r2 + r2^2) / 3.
  close(straight, (k * L * (4 + 10 + 25)) / 3, 0.02);
  // The smooth change goes as 3 t^2 - 2 t^3, which has the mean square 13/35 against 1/3 for the straight one.
  close(smooth, k * L * (4 + 12 * 0.5 + (9 * 13) / 35), 0.02);
  assert.ok(smooth > straight);
  // The radius at one end only: the other end keeps the radius of the fillet.
  const half = lost(fillet(2, { transition: "straight", points: [points[1]] }));
  close(half, (k * L * (4 + 10 + 25)) / 3, 0.02);
  // A radius along the edge, between the ends: a larger radius in the middle takes more than the straight change.
  const mid = lost(fillet(2, { transition: "smooth", points: [{ at: end(0), radius: 5, along: true }] }));
  assert.ok(mid > c2 && mid < c5);
  // A fillet as wide as the face still builds, a little smaller, with a variable radius.
  const wide = eng.rebuild([...feats, fillet(10, { transition: "straight", points: [{ at: end(1), radius: 10 }] })]);
  assert.equal(wide.errors.f, undefined);
  eng.dispose();
});

test("an extrude with a second depth runs different distances on the two sides of the profile", () => {
  const eng = new Engine();
  // Add: 10 x 10 profile on XY, 6 mm up and 3 mm down is a prism from z = -3 to z = 6.
  const add = [sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }]), extrude("e", "s", 6, "add", { distance2: 3 })];
  let r = eng.rebuild(add);
  healthy(r, "add");
  close(r.volume, 900);
  assert.deepEqual(r.bbox!.min.map((v) => +v.toFixed(6)), [-5, -5, -3]);
  assert.deepEqual(r.bbox!.max.map((v) => +v.toFixed(6)), [5, 5, 6]);
  const start = r.faces.filter((f) => f.name === "e.start");
  const end = r.faces.filter((f) => f.name === "e.end");
  assert.equal(start.length, 1);
  assert.equal(end.length, 1);
  close(start[0].c[2], -3);
  close(end[0].c[2], 6);
  // Flip swaps the sides: 6 mm down and 3 mm up.
  r = eng.rebuild([add[0], extrude("e", "s", 6, "add", { distance2: 3, flip: true })]);
  healthy(r, "add flipped");
  assert.deepEqual([r.bbox!.min[2], r.bbox!.max[2]].map((v) => +v.toFixed(6)), [-6, 3]);
  // A pattern of the add copies both depths.
  r = eng.rebuild([...add, { id: "pt", type: "pattern", name: "pt", source: "e", kind: "linear", axis: "x", count: 2, spacing: 20 } as Feature]);
  healthy(r, "pattern of an add");
  close(r.volume, 1800);
  assert.deepEqual([r.bbox!.min[2], r.bbox!.max[2]].map((v) => +v.toFixed(6)), [-3, 6]);
  assert.ok(r.faces.some((f) => f.name?.startsWith("e.") && f.name.includes("@1")), "the copy keeps the names, marked @1");
  // A mirror copies the second depth too.
  r = eng.rebuild([...add, { id: "mr", type: "mirror", name: "mr", plane: "YZ", source: "e" } as Feature]);
  healthy(r, "mirror of an add");
  close(r.volume, 900);

  // Cut: a 10 mm plate (z 0 to 10), a profile at z = 5, 7 mm up and 3 mm down: a hole from z = 2 up through the top.
  const plate = [sketch("p", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]), extrude("pe", "p", 10)];
  const hole = [
    ...plate,
    sketch("h", { kind: "base", name: "XY", offset: 5 }, [{ type: "circle", x: 0, y: 0, r: 4 }]),
    extrude("c", "h", 7, "cut", { flip: true, distance2: 3 }),
  ];
  r = eng.rebuild(hole);
  healthy(r, "cut");
  close(r.volume, 100000 - Math.PI * 16 * 8);
  const floor = r.faces.filter((f) => f.name === "c.start");
  assert.equal(floor.length, 1);
  close(floor[0].c[2], 2);
  r = eng.rebuild([...hole, { id: "pt", type: "pattern", name: "pt", source: "c", kind: "linear", axis: "x", count: 3, spacing: 20 } as Feature]);
  healthy(r, "pattern of a cut");
  close(r.volume, 100000 - 3 * Math.PI * 16 * 8);
  assert.equal(r.faces.filter((f) => f.type === "CYLINDRE").length, 3);
  assert.ok(r.faces.some((f) => f.name?.startsWith("c.") && f.name.includes("@1")), "the copy keeps the names, marked @1");

  // Refused: a zero depth, a second depth with symmetric, with through all, or with up to face.
  for (const [extra, why] of [
    [{ distance2: 0 }, "zero"],
    [{ distance2: -1 }, "negative"],
    [{ distance2: 2, symmetric: true }, "symmetric"],
    [{ distance2: 2, throughAll: true }, "through all"],
  ] as [object, string][]) {
    r = eng.rebuild([...plate, sketch("h", XY, [{ type: "circle", x: 0, y: 0, r: 4 }]), extrude("c", "h", 3, "cut", { flip: true, ...extra })]);
    assert.ok(r.errors.c, `${why} is refused`);
  }
  eng.dispose();
});

test("an extrude along a direction of its own runs along that line, on the side the normal points to", () => {
  const eng = new Engine();
  // A 10 x 10 profile on XY, 10 mm along (1, 0, 1): a slanted prism of volume 100 x 10 / sqrt(2) between z = 0 and z = 10 / sqrt(2).
  const s = sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }]);
  let r = eng.rebuild([s, extrude("e", "s", 10, "add", { along: [1, 0, 1] })]);
  healthy(r, "slanted add");
  const h = 10 / Math.SQRT2;
  close(r.volume, 100 * h);
  assert.deepEqual([r.bbox!.min[0], r.bbox!.max[0], r.bbox!.max[2]].map((v) => +v.toFixed(6)), [-5, +(5 + h).toFixed(6), +h.toFixed(6)]);
  // The end cap is named at its height above the profile; the sides keep the names of their segments.
  const end = r.faces.filter((f) => f.name === "e.end");
  assert.equal(end.length, 1);
  close(end[0].c[2], h);
  assert.equal(r.faces.filter((f) => f.name?.startsWith("e.") && f.name !== "e.start" && f.name !== "e.end").length, 4);
  // Only the line counts: the opposite vector gives the same prism; Flip direction puts the prism below the plane.
  r = eng.rebuild([s, extrude("e", "s", 10, "add", { along: [-1, 0, -1] })]);
  close(r.volume, 100 * h);
  close(r.bbox!.max[2], h);
  r = eng.rebuild([s, extrude("e", "s", 10, "add", { along: [1, 0, 1], flip: true })]);
  close(r.bbox!.min[2], -h);
  close(r.bbox!.min[0], -5 - h);
  // A cut through all along the line: a slot slanted through a 10 mm plate.
  const plate = [sketch("p", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 100 }]), extrude("pe", "p", 10)];
  r = eng.rebuild([...plate, sketch("h", { kind: "base", name: "XY", offset: 10 }, [{ type: "rect", x: 0, y: 0, w: 4, h: 4 }]), extrude("c", "h", 1, "cut", { throughAll: true, along: [1, 0, 1] })]);
  healthy(r, "slanted cut");
  close(r.volume, 100000 - 16 * 10);
  // A direction in the plane of the profile is refused.
  r = eng.rebuild([s, extrude("e", "s", 10, "add", { along: [1, 0, 0] })]);
  assert.ok(r.errors.e, "a direction in the profile plane is refused");
  eng.dispose();
});

test("an extrude with a taper leans its walls in toward the far end", () => {
  const eng = new Engine();
  const t = Math.tan((8 * Math.PI) / 180);
  const frustum = (a: number, h: number) => {
    const b = a - 2 * h * t;
    return (h / 3) * (a * a + a * b + b * b);
  };
  // A 20 mm square, 12 mm high: a square frustum whose far end is smaller by 2 h tan(8 degrees).
  let r = eng.rebuild([sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }]), extrude("e", "s", 12, "add", { taper: 8 })]);
  healthy(r, "taper");
  close(r.volume, frustum(20, 12), 1e-6);
  // A negative taper widens it, and a cut takes the same frustum from a block.
  r = eng.rebuild([sketch("s", XY, [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }]), extrude("e", "s", 12, "add", { taper: -8 })]);
  healthy(r, "taper out");
  close(r.volume, (12 / 3) * (400 + 20 * (20 + 2 * 12 * t) + (20 + 2 * 12 * t) ** 2), 1e-6);
  // A hole in the profile widens as the walls lean in; a circle gives a cone.
  r = eng.rebuild([sketch("s", XY, [{ type: "circle", x: 0, y: 0, r: 10 }, { type: "circle", x: 0, y: 0, r: 4 }]), extrude("e", "s", 10, "add", { taper: 8 })]);
  healthy(r, "taper with a hole");
  const cone = (r1: number, r2: number) => ((Math.PI * 10) / 3) * (r1 * r1 + r1 * r2 + r2 * r2);
  close(r.volume, cone(10, 10 - 10 * t) - cone(4, 4 + 10 * t), 1e-6);
  // A circle of 1 mm radius or less tapers too, alone or as a hole (the native kernel tapers such a face at a larger size).
  const frustum2 = (h: number, r1: number, r2: number) => ((Math.PI * h) / 3) * (r1 * r1 + r1 * r2 + r2 * r2);
  const t60 = Math.tan(Math.PI / 3);
  r = eng.rebuild([sketch("s", XY, [{ type: "circle", x: 0, y: 0, r: 0.8 }]), extrude("e", "s", 0.4, "add", { taper: 60 })]);
  healthy(r, "taper of a small circle");
  close(r.volume, frustum2(0.4, 0.8, 0.8 - 0.4 * t60), 1e-8);
  r = eng.rebuild([sketch("s", XY, [{ type: "circle", x: 0, y: 0, r: 3 }, { type: "circle", x: 0, y: 0, r: 0.5 }]), extrude("e", "s", 2, "add", { taper: 8 })]);
  healthy(r, "taper with a small hole");
  close(r.volume, frustum2(2, 3, 3 - 2 * t) - frustum2(2, 0.5, 0.5 + 2 * t), 1e-8);
  eng.dispose();
});

test("a cut with Cut outside removes the material outside the profile, drafted or not", () => {
  const eng = new Engine();
  const t = Math.tan((8 * Math.PI) / 180);
  const plate = [sketch("p", XY, [{ type: "rect", x: 0, y: 0, w: 60, h: 60 }]), extrude("pe", "p", 20)];
  const top: PlaneRef = { kind: "base", name: "XY", offset: 20 };
  const square = sketch("h", top, [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }]);
  // The top 8 mm of the plate keeps only the 20 mm square.
  let r = eng.rebuild([...plate, square, extrude("c", "h", 8, "cut", { outside: true })]);
  healthy(r, "outside cut");
  close(r.volume, 72000 - (3600 - 400) * 8, 1e-6);
  // With a draft of 8 degrees the kept block narrows toward the bottom of the cut: a frustum 20 mm wide at the top.
  const b = 20 - 2 * 8 * t;
  const frustum = (8 / 3) * (400 + 20 * b + b * b);
  r = eng.rebuild([...plate, square, extrude("c", "h", 8, "cut", { outside: true, taper: 8 })]);
  healthy(r, "drafted outside cut");
  close(r.volume, 72000 - 3600 * 8 + frustum, 1e-6);
  // Through all cuts away everything outside the square, to the bottom of the plate.
  r = eng.rebuild([...plate, square, extrude("c", "h", 1, "cut", { outside: true, throughAll: true })]);
  healthy(r, "outside cut through all");
  close(r.volume, 400 * 20, 1e-6);
  // Drafted through all, the kept square widens downward (a negative taper) and the plate keeps a frustum 20 mm deep.
  const w = 20 + 2 * 20 * t;
  r = eng.rebuild([...plate, square, extrude("c", "h", 1, "cut", { outside: true, throughAll: true, taper: -8 })]);
  healthy(r, "drafted outside cut through all");
  close(r.volume, (20 / 3) * (400 + 20 * w + w * w), 1e-6);
  eng.dispose();
});

test("a profile on a face keeps its direction when an edit tilts the face past 2.5 degrees", () => {
  const eng = new Engine();
  // A wedge: the outline in the front plane, extruded along -y; the top face slopes about the y axis by the angle.
  const XZ: PlaneRef = { kind: "base", name: "XZ" };
  const wedge = (deg: number): Feature[] => {
    const rise = 40 * Math.tan((deg * Math.PI) / 180);
    return [
      sketch("s1", XZ, [{ type: "poly", pts: [[0, 0], [40, 0], [40, 10], [0, 10 + rise]] }]),
      extrude("e1", "s1", 20),
    ];
  };
  const r2 = eng.rebuild(wedge(2));
  healthy(r2);
  const top = r2.faces.find((f) => f.n[2] > 0.9)!;
  const pad = (s: FaceSig): Feature[] => [sketch("s2", { kind: "face", sig: s }, [{ type: "rect", x: 0, y: 0, w: 4, h: 4 }]), extrude("e2", "s2", 2)];
  // At 2 degrees the frame of the top face takes world x.
  const kept = withFrameX({ c: top.c, n: top.n, name: top.name });
  assert.deepEqual(kept.x, [1, 0, 0]);
  // At 3 degrees, a reference that kept its x axis still points along world x (laid on the face); one saved without
  // the axis turns by a quarter, to world y.
  const r3 = eng.rebuild([...wedge(3), ...pad(kept)]);
  healthy(r3, "kept");
  const x3 = r3.frames.s2.x;
  assert.ok(x3[0] > 0.99 && Math.abs(x3[1]) < 1e-9, `kept x ${x3}`);
  const old = eng.rebuild([...wedge(3), ...pad({ c: top.c, n: top.n, name: top.name })]);
  healthy(old, "old");
  assert.ok(Math.abs(old.frames.s2.x[1] - 1) < 1e-9, `old x ${old.frames.s2.x}`);
  eng.dispose();
});

// ---- Thin extrude and rib ----

const pt = (id: number, x: number, y: number) => ({ id, x, y });
/** An open chain of one path: points as [x, y], the segments between neighbors, with the bulge of each (0 for a line). */
function chain(points: [number, number][], bulges: number[] = []): Profile {
  return {
    type: "path",
    next: 100,
    pts: points.map(([x, y], k) => pt(k + 1, x, y)),
    segs: points.slice(1).map((_, k) => ({ id: 50 + k, a: k + 1, b: k + 2, ...(bulges[k] ? { bulge: bulges[k] } : {}) })),
  };
}

test("thin extrude of an open line, a chain and an arc: the wall, to either side or centered", () => {
  const eng = new Engine();
  const wall = (profile: Profile, extra: object): BuildResult => eng.rebuild([sketch("s1", XY, [profile]), extrude("e1", "s1", 10, "add", extra)]);
  // A line 40 long: a wall of 40 x 2 x 10 whichever side it takes.
  for (const side of ["one", "other", "mid"]) {
    const r = wall(chain([[0, 0], [40, 0]]), { thin: 2, thinSide: side });
    healthy(r, `line ${side}`);
    close(r.volume, 40 * 2 * 10);
  }
  // One side is to the right of the line as drawn (-y for a line toward +x), the other to the left.
  assert.ok(Math.abs(wall(chain([[0, 0], [40, 0]]), { thin: 2, thinSide: "one" }).bbox!.min[1] + 2) < 1e-6);
  assert.ok(Math.abs(wall(chain([[0, 0], [40, 0]]), { thin: 2, thinSide: "other" }).bbox!.max[1] - 2) < 1e-6);
  // The default is one side.
  close(wall(chain([[0, 0], [40, 0]]), { thin: 2 }).bbox!.min[1], -2);
  // An L of 40 and 30 turns left: the mitered outside corner adds a square of the thickness on the right, the inside
  // corner takes it away on the left.
  for (const [side, area] of [["one", 144], ["other", 136], ["mid", 140]] as [string, number][]) {
    const r = wall(chain([[0, 0], [40, 0], [40, 30]]), { thin: 2, thinSide: side });
    healthy(r, `L ${side}`);
    close(r.volume, area * 10, 1e-9, side);
  }
  // A U of three lines turns twice, once to the left and once to the left again.
  const u = wall(chain([[0, 0], [20, 0], [20, 20], [0, 20]]), { thin: 3, thinSide: "mid" });
  healthy(u, "U");
  close(u.volume, 60 * 3 * 10);
  // A half circle of radius 10, centered 2 thick: the area between radius 9 and 11.
  const arc = wall(chain([[10, 0], [-10, 0]], [1]), { thin: 2, thinSide: "mid" });
  healthy(arc, "arc");
  close(arc.volume, (Math.PI / 2) * (121 - 81) * 10, 1e-9);
  // A line that runs on into a quarter circle of radius 10 (the bulge of a quarter turn is tan(22.5 deg)), the wall on
  // the left, inside the turn: a strip of 20 x 2 and the quarter ring between radius 8 and 10.
  const bend = wall(chain([[0, 0], [20, 0], [30, 10]], [0, Math.tan(Math.PI / 8)]), { thin: 2, thinSide: "other" });
  healthy(bend, "bend");
  close(bend.volume, (40 + 9 * Math.PI) * 10, 1e-9);
  // A line, then an arc that leaves it at an angle: the wall on the right takes a round join, a sector of the wall's
  // thickness about the corner, over the turn between the two.
  const bulge = 0.5;
  const sweep = 4 * Math.atan(bulge);
  const radius = (20 * (1 + bulge * bulge)) / (4 * bulge);
  const turn = Math.PI / 2 - sweep / 2;
  const round = wall(chain([[0, 0], [20, 0], [20, 20]], [0, bulge]), { thin: 2, thinSide: "one" });
  healthy(round, "round join");
  close(round.volume, (40 + (sweep / 2) * ((radius + 2) ** 2 - radius ** 2) + (turn / 2) * 4) * 10, 1e-9);
  // A wall thicker than the radius of its arc is refused.
  assert.match(wall(chain([[10, 0], [-10, 0]], [1]), { thin: 12, thinSide: "other" }).errors.e1 ?? "", /thicker than the radius/);
  // A thin cut removes the wall from a block.
  const cut = eng.rebuild([...box(40, 20, 10), sketch("s2", XY, [chain([[-30, 0], [30, 0]])]), extrude("c", "s2", 10, "cut", { thin: 4, thinSide: "mid", flip: true })]);
  healthy(cut, "cut");
  close(cut.volume, 8000 - 40 * 4 * 10);
  eng.dispose();
});

test("thin extrude of a closed profile makes a tube", () => {
  const eng = new Engine();
  const tube = (profile: Profile, side: string, t = 2): BuildResult => eng.rebuild([sketch("s1", XY, [profile]), extrude("e1", "s1", 10, "add", { thin: t, thinSide: side })]);
  const rect: Profile = { type: "rect", x: 0, y: 0, w: 20, h: 20 };
  close(tube(rect, "one").volume, (24 * 24 - 20 * 20) * 10);
  close(tube(rect, "other").volume, (20 * 20 - 16 * 16) * 10);
  close(tube(rect, "mid").volume, (22 * 22 - 18 * 18) * 10);
  const circle: Profile = { type: "circle", x: 0, y: 0, r: 10 };
  for (const [side, ro, ri] of [["one", 12, 10], ["other", 10, 8], ["mid", 11, 9]] as [string, number, number][]) {
    const r = tube(circle, side);
    healthy(r, `circle ${side}`);
    close(r.volume, Math.PI * (ro * ro - ri * ri) * 10);
  }
  // A rounded rectangle and a slot keep their curves: the area of the offset shape.
  const rounded = tube({ type: "rect", x: 0, y: 0, w: 20, h: 20, cr: 4 }, "other");
  healthy(rounded, "rounded");
  // Inside by 2 of a 20 x 20 square with corner radius 4: the shape of 16 x 16 with corner radius 2.
  const area = (w: number, r: number) => w * w - (4 - Math.PI) * r * r;
  close(rounded.volume, (area(20, 4) - area(16, 2)) * 10, 1e-9);
  const slot = tube({ type: "slot", x1: -10, y1: 0, x2: 10, y2: 0, r: 5 }, "one");
  healthy(slot, "slot");
  close(slot.volume, (20 * 14 + Math.PI * 49 - (20 * 10 + Math.PI * 25)) * 10, 1e-9);
  // A tube of two nested shapes: the walls of each.
  const two = eng.rebuild([sketch("s1", XY, [{ type: "circle", x: 0, y: 0, r: 10 }, { type: "circle", x: 0, y: 0, r: 20 }]), extrude("e1", "s1", 10, "add", { thin: 2, thinSide: "other" })]);
  healthy(two, "nested");
  close(two.volume, Math.PI * (100 - 64 + 400 - 324) * 10);
  // A wall thicker than the smaller dimension of an inside wall, and a taper with a thin wall, are refused.
  assert.match(eng.rebuild([sketch("s1", XY, [chain([[0, 0], [10, 0]])]), extrude("e1", "s1", 10, "add", { thin: -1 })]).errors.e1 ?? "", /positive/);
  assert.match(eng.rebuild([sketch("s1", XY, [chain([[0, 0], [10, 0]])]), extrude("e1", "s1", 10, "add", { thin: 1, taper: 5 })]).errors.e1 ?? "", /taper/);
  // An open profile without a thin wall is still refused.
  assert.match(eng.rebuild([sketch("s1", XY, [chain([[0, 0], [10, 0]])]), extrude("e1", "s1", 10)]).errors.e1 ?? "", /open end/);
  eng.dispose();
});

test("rib: the region between a line and the corner of the part", () => {
  const eng = new Engine();
  // An L of two arms 10 thick and 20 deep, with the inside corner at (10, 10).
  const L: Profile = { type: "poly", pts: [[0, 0], [60, 0], [60, 10], [10, 10], [10, 60], [0, 60]] };
  const base: Feature[] = [sketch("s1", XY, [L]), extrude("e1", "s1", 20)];
  const rib = (profile: Profile, extra: object = {}, offset = 0): BuildResult =>
    eng.rebuild([...base, sketch("s2", { kind: "base", name: "XY", offset }, [profile]), { id: "r", type: "rib", name: "r", sketch: "s2", thickness: 4, side: "one", ...extra } as Feature]);
  const part = eng.rebuild(base).volume;
  // The line from (30, 10) to (10, 30): the triangle of legs 20 and 4 thick.
  const r = rib(chain([[30, 10], [10, 30]]));
  healthy(r, "rib");
  close(r.volume, part + 200 * 4);
  // A shorter line, ending in space, is extended to the faces: the same rib.
  const short = rib(chain([[25, 15], [15, 25]]));
  healthy(short, "short");
  close(short.volume, part + 200 * 4);
  // Centered on a profile plane inside the part, the rib is 2 to each side; on one side it is 4 thick from the plane.
  const mid = rib(chain([[30, 10], [10, 30]]), { side: "mid" }, 10);
  healthy(mid, "mid");
  close(mid.volume, part + 200 * 4);
  assert.ok(Math.abs(mid.bbox!.max[2] - 20) < 1e-6 && Math.abs(mid.bbox!.min[2]) < 1e-6);
  const other = rib(chain([[30, 10], [10, 30]]), { side: "other" }, 10);
  healthy(other, "other");
  close(other.volume, part + 200 * 4);
  // A rib on the end face of the part, with its thickness outside the part, is not closed in by the part.
  assert.match(rib(chain([[30, 10], [10, 30]]), { side: "other" }).errors.r ?? "", /does not meet the part/);
  // The direction can be picked: toward the corner is the left of a line drawn from (30, 10) to (10, 30)?
  const toward = rib(chain([[30, 10], [10, 30]]), { direction: "left" });
  const away = rib(chain([[30, 10], [10, 30]]), { direction: "right" });
  const ok = [toward, away].filter((x) => !x.errors.r);
  assert.equal(ok.length, 1, "one side meets the part");
  close(ok[0].volume, part + 200 * 4);
  assert.match([toward, away].find((x) => x.errors.r)!.errors.r, /does not meet the part on the side picked/);
  // A bent chain: two lines that meet in a corner, both with their ends at the faces, closed in by the corner.
  const bent = rib(chain([[30, 10], [20, 20], [10, 30]]));
  healthy(bent, "bent");
  close(bent.volume, part + 200 * 4);
  // An arc of a quarter turn bowed away from the corner: the triangle and the circular segment of radius 20.
  const bow = rib(chain([[30, 10], [10, 30]], [Math.tan(Math.PI / 8)]));
  healthy(bow, "arc");
  close(bow.volume, part + (200 + 200 * (Math.PI / 2 - 1)) * 4, 1e-9);
  // A line in open space, parallel to an arm and far from the corner, does not meet the part.
  assert.match(rib(chain([[5, 100], [30, 100]])).errors.r ?? "", /does not meet the part/);
  // A rib needs an open chain, and the part to meet.
  assert.match(rib({ type: "rect", x: 20, y: 20, w: 5, h: 5 }).errors.r ?? "", /open line or chain/);
  assert.match(eng.rebuild([sketch("s2", XY, [chain([[0, 0], [10, 0]])]), { id: "r", type: "rib", name: "r", sketch: "s2", thickness: 4 } as Feature]).errors.r ?? "", /no part|no solid/);
  eng.dispose();
});

test("rib across a round pocket: a curved chain", () => {
  const eng = new Engine();
  // A block with a round pocket, and a rib across the corner between the pocket wall and the floor.
  const base: Feature[] = [...box(100, 100, 20), sketch("p", XY, [{ type: "circle", x: 0, y: 0, r: 30 }]), { id: "pk", type: "extrude", name: "pk", sketch: "p", distance: 10, op: "cut", flip: true } as Feature];
  const built = eng.rebuild(base);
  healthy(built, "pocket");
  // A line across the pocket, from wall to wall at y = 10, carried toward the floor of the pocket? The floor is below
  // the sketch plane, so draw in the XZ plane: the line from (-20, -5) to (20, -5), 5 above the floor.
  const rib = eng.rebuild([...base, sketch("s2", { kind: "base", name: "XZ" }, [chain([[-30, 5], [30, 5]])]), { id: "r", type: "rib", name: "r", sketch: "s2", thickness: 4, side: "mid" } as Feature]);
  healthy(rib, "rib");
  close(rib.volume, built.volume + 5 * 4 * 60, 1e-3);
  eng.dispose();
});

test("the box of an imported solid is the box of the solid, not of the control points of its free-form faces", async () => {
  // The spline wall bulges to y = 30.001; the control points of the spline reach y = 30.3 (the quick box of the
  // native kernel).
  const text = readFileSync(new URL("./fixtures/spline-wall.step", import.meta.url), "utf8");
  const doc: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: text } as Feature];
  const eng = new Engine();
  await eng.prepare(doc);
  const r = eng.rebuild(doc);
  assert.deepEqual(r.errors, {});
  close(r.bbox!.max[1], 30.001, 2e-4);
  assert.deepEqual(r.bbox!.min.map((v) => +v.toFixed(6)), [0, 0, 0]);
  close(r.bbox!.max[0], 40, 1e-6);
  close(r.bbox!.max[2], 10, 1e-6);
  eng.dispose();
  // The box of the mesh stays inside the outer box, and an empty mesh gives the outer box.
  const outer = { min: [0, 0, 0] as [number, number, number], max: [10, 10, 10] as [number, number, number] };
  assert.deepEqual(meshBox(new Float32Array([1, 2, 3, 4, -5, 6, 20, 7, 8]), outer), { min: [1, 0, 3], max: [10, 7, 8] });
  assert.deepEqual(meshBox(new Float32Array(0), outer), outer);
});
