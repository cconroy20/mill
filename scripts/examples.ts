// Writes the examples that ship with the app (File > Open Example): a machined motor bracket (public/examples/bracket.mill)
// and a single-cylinder crank engine (public/examples/engine.millasm), whose crank, connecting rod and piston are held by
// hinge and axis mates, so that turning the crankshaft drives the piston. Every part is made of native features, so
// every piece can be edited. Run with: node scripts/examples.ts
import fs from "node:fs";
import { initKernel } from "../test/setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { defaultHole } from "../src/holes.ts";
import { faceFrame, toLocal } from "../src/model.ts";
import type { EdgeSig, FaceSig, Feature, HoleKind, Param, PartDocument, V2, V3 } from "../src/model.ts";
import { applyParams } from "../src/params.ts";
import { addInstance, addPart, emptyAssembly } from "../src/assembly.ts";
import type { AsmInstance, AssemblyDocument } from "../src/assembly.ts";
import { hardwareDoc, hardwareFamily, hardwareSeat } from "../src/hardware.ts";
import type { Mate, MateEnd, MateGeom } from "../src/mates.ts";
import { findMateFace, solveMates } from "../src/mates.ts";
import { ALL_MATERIALS } from "../src/materials.ts";

await initKernel();
const eng = new Engine();
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;
const esig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
const fsig = (f: FaceMeta): FaceSig => ({ c: f.c, n: f.n, name: f.name });
const material = (name: string) => {
  const m = ALL_MATERIALS.find((q) => q.name === name);
  if (!m) throw new Error(`no material ${name}`);
  return { name: m.name, density: m.density };
};

/** A part built one feature at a time, so that each feature can find the faces and edges the ones before it made. */
class Part {
  doc: PartDocument;
  r!: BuildResult;
  private n = 0;
  constructor(name: string, params: Param[] = [], extra: Partial<PartDocument> = {}) {
    this.doc = { format: "mill-part", version: 1, name, units: "mm", ...(params.length ? { params } : {}), features: [], ...extra };
  }
  id(prefix: string): string {
    return `${prefix}${++this.n}`;
  }
  add(f: Feature): this {
    this.doc.features.push(f);
    applyParams(this.doc);
    this.r = eng.rebuild(this.doc.features);
    if (this.r.errors[f.id]) throw new Error(`${this.doc.name}, ${f.name}: ${this.r.errors[f.id]}`);
    return this;
  }
  /** A sketch of profiles and the extrude of it; returns the id of the extrude. */
  extrude(name: string, plane: any, profiles: any[], more: Record<string, unknown>): string {
    const sk = this.id("sk");
    this.add({ id: sk, type: "sketch", name: `${name} profile`, plane, profiles } as Feature);
    const ex = this.id("ex");
    this.add({ id: ex, type: "extrude", name, sketch: sk, op: "add", ...more } as Feature);
    return ex;
  }
  revolve(name: string, pts: V2[], op: "add" | "cut" = "add"): string {
    const sk = this.id("sk");
    this.add({ id: sk, type: "sketch", name: `${name} profile`, plane: { kind: "base", name: "XZ" }, profiles: [{ type: "poly", pts }] } as Feature);
    const rv = this.id("rv");
    this.add({ id: rv, type: "revolve", name, sketch: sk, axis: "y", angle: 360, op } as Feature);
    return rv;
  }
  /** The flat face whose outward normal is n and whose plane passes through p; the largest if several. */
  flat(n: V3, p: V3, near3?: V3): FaceMeta {
    const off = n[0] * p[0] + n[1] * p[1] + n[2] * p[2];
    const fs = this.r.faces.filter((f) => f.planar && f.n[0] * n[0] + f.n[1] * n[1] + f.n[2] * n[2] > 0.999 && near(f.c[0] * n[0] + f.c[1] * n[1] + f.c[2] * n[2], off, 1e-4));
    if (near3) fs.sort((a, b) => dist(a.c, near3) - dist(b.c, near3));
    else fs.sort((a, b) => b.area - a.area);
    if (!fs.length) throw new Error(`${this.doc.name}: no flat face ${n} at ${p}`);
    return fs[0];
  }
  /** The round face of radius r whose center line runs along d through p, nearest the point `at` along the line. */
  round(r: number, d: V3, p: V3, at?: V3): FaceMeta {
    const fs = this.r.faces.filter((f) => f.axis && near(f.axis.r, r, 1e-4) && Math.abs(dot(f.axis.d, d)) > 0.999 && lineDist(f.axis.p, f.axis.d, p) < 1e-4);
    if (at) fs.sort((a, b) => dist(a.c, at) - dist(b.c, at));
    else fs.sort((a, b) => b.area - a.area);
    if (!fs.length) throw new Error(`${this.doc.name}: no round face r ${r} along ${d} through ${p}`);
    return fs[0];
  }
  /** Profile coordinates on a face of the part for points given in part coordinates. */
  local(face: FaceMeta, ps: V3[]): V2[] {
    const fr = faceFrame(fsig(face));
    return ps.map((p) => toLocal(fr, p));
  }
  hole(name: string, face: FaceMeta, ps: V3[], kind: HoleKind, size: string, more: Record<string, unknown> = {}): string {
    const id = this.id("ho");
    this.add({ id, type: "hole", name, face: fsig(face), positions: this.local(face, ps), ...defaultHole(kind, "iso", size, "normal"), throughAll: true, ...more } as Feature);
    return id;
  }
  fillet(name: string, radius: number, edges: EdgeMeta[], expr?: string): string {
    if (!edges.length) throw new Error(`${this.doc.name}, ${name}: no edges`);
    const id = this.id("fl");
    this.add({ id, type: "fillet", name, radius, edges: edges.map(esig), ...(expr ? { exprs: { radius: expr } } : {}) } as Feature);
    return id;
  }
  chamfer(name: string, distance: number, edges: EdgeMeta[]): string {
    if (!edges.length) throw new Error(`${this.doc.name}, ${name}: no edges`);
    const id = this.id("ch");
    this.add({ id, type: "chamfer", name, distance, edges: edges.map(esig) } as Feature);
    return id;
  }
  /** Circular edges of radius r about an axis along d through p, at the place `at` along the axis (any if absent). */
  circles(r: number, d: V3, p: V3, at?: number): EdgeMeta[] {
    return this.r.edges.filter((e) => e.type === "CIRCLE" && near(e.len, 2 * Math.PI * r, 1e-3) && (lineDist(p, d, e.m) < 1e-3 || near(lineDist(p, d, e.m), r, 1e-3)) && (at === undefined || near(dot(e.m, d), at, 1e-3)));
  }
  done(): PartDocument {
    if (!this.r.valid || Object.keys(this.r.errors).length) throw new Error(`${this.doc.name} did not build cleanly`);
    return this.doc;
  }
}
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function lineDist(p: V3, d: V3, q: V3): number {
  const v: V3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const t = dot(v, d);
  return Math.hypot(v[0] - d[0] * t, v[1] - d[1] * t, v[2] - d[2] * t);
}
// Base planes: a profile on XZ has its x along X and its y along Z, and lies at Y = -offset.
const XY = (offset = 0) => ({ kind: "base", name: "XY", ...(offset ? { offset } : {}) });
const XZ = (y = 0) => ({ kind: "base", name: "XZ", ...(y ? { offset: -y } : {}) });
const onFace = (f: FaceMeta) => ({ kind: "face", sig: fsig(f) });
const X: V3 = [1, 0, 0];
const Y: V3 = [0, 1, 0];
const Z: V3 = [0, 0, 1];
const O: V3 = [0, 0, 0];
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];

// ---------------------------------------------------------------------------------------------------------------
// The example part: an aluminum bracket that holds a NEMA 17 stepper motor square to a base. The base plate and the
// upright are rectangles whose sizes are parameters; the motor face has the 22 mm pilot bore and the four M3 holes on
// a 31 mm square; slots in the base let the bracket slide to tension a belt; two gussets stiffen the upright.
// ---------------------------------------------------------------------------------------------------------------
function bracket(): PartDocument {
  const p = new Part(
    "Motor Bracket",
    [
      { name: "width", expr: "60", note: "width of the bracket along Y" },
      { name: "depth", expr: "56", note: "depth of the base plate along X" },
      { name: "height", expr: "62", note: "height of the upright" },
      { name: "thick", expr: "6", note: "thickness of the plate and the upright" },
      { name: "motor_z", expr: "35", note: "height of the motor axis above the bottom" },
      { name: "pilot_d", expr: "22.5", note: "pilot bore for the boss of a NEMA 17 motor" },
      { name: "gusset_t", expr: "5", note: "thickness of the gussets" },
    ],
    { material: material("Aluminum 6061-T6"), finish: "black", description: "NEMA 17 motor bracket, 6061-T6, black anodized" },
  );
  // The L: a base plate along +X and an upright at X = 0..6, both extruded symmetrically to the width.
  p.extrude("Base plate", XZ(), [{ type: "rect", x: 28, y: 3, w: 56, h: 6, exprs: { x: "depth / 2", y: "thick / 2", w: "depth", h: "thick" } }], { distance: 60, symmetric: true, exprs: { distance: "width" } });
  p.extrude("Upright", XZ(), [{ type: "rect", x: 3, y: 31, w: 6, h: 62, exprs: { x: "thick / 2", y: "height / 2", w: "thick", h: "height" } }], { distance: 60, symmetric: true, exprs: { distance: "width" } });
  // A round in the inside corner, where the upright meets the plate.
  p.fillet("Inside corner", 4, p.r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[1]) > 0.99 && near(e.m[0], 6) && near(e.m[2], 6)));

  // The motor face is the outside of the upright (X = 0): the pilot bore through it and the four M3 holes on the 31 mm square.
  const motorZ = 35;
  const out = p.flat(neg(X), O);
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Pilot bore profile", plane: onFace(out), profiles: [{ type: "circle", ...xy(p.local(out, [[0, 0, motorZ]])[0]), r: 11.25, exprs: { r: "pilot_d / 2" } }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Pilot bore", sketch: sk, distance: 6, op: "cut", throughAll: true } as Feature);
  // The screws go in from the inside face into the motor: counterbored so the heads sit below the face.
  const inner = p.flat(X, [6, 0, 0], [6, 0, motorZ]);
  const s = 15.5;
  p.hole("Motor screw holes", inner, [[6, s, motorZ + s], [6, -s, motorZ + s], [6, -s, motorZ - s], [6, s, motorZ - s]], "counterbore", "M3");

  // Two M5 slots in the base plate, along X, so the motor can slide to tension a belt.
  const top = p.flat(Z, [0, 0, 6], [40, 0, 6]);
  const sk2 = p.id("sk");
  const slot = (y: number) => {
    const [a, b] = p.local(top, [[26, y, 6], [44, y, 6]]);
    return { type: "slot", x1: a[0], y1: a[1], x2: b[0], y2: b[1], r: 2.75 };
  };
  p.add({ id: sk2, type: "sketch", name: "Slots profile", plane: onFace(top), profiles: [slot(18), slot(-18)] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Slots", sketch: sk2, distance: 6, op: "cut", throughAll: true } as Feature);

  // Gussets at both edges: a triangle in the XZ plane, extruded about its plane to the gusset thickness.
  const gusset: V2[] = [[6, 6], [34, 6], [6, 44]];
  const g1 = p.extrude("Gusset", XZ(27.5), [{ type: "poly", pts: gusset }], { distance: 5, symmetric: true, exprs: { distance: "gusset_t" } });
  p.add({ id: p.id("mi"), type: "mirror", name: "Gusset mirror", source: g1, plane: "XZ" } as unknown as Feature);

  // Rounds on the outside corners of the plate and on the top corners of the upright.
  p.fillet("Plate corners", 6, p.r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[2]) > 0.99 && near(e.m[0], 56) && near(Math.abs(e.m[1]), 30)));
  p.fillet("Upright corners", 6, p.r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[0]) > 0.99 && near(e.m[2], 62) && near(Math.abs(e.m[1]), 30)));
  // A bevel on the motor side of the pilot bore.
  p.chamfer("Pilot chamfer", 0.8, p.circles(11.25, X, [0, 0, motorZ], 0));
  return p.done();
}
function xy(v: V2): { x: number; y: number } {
  return { x: v[0], y: v[1] };
}

// ---------------------------------------------------------------------------------------------------------------
// The example assembly: a single-cylinder engine. The crankshaft turns in two bearing blocks on a base plate; a deck
// across the tops of the blocks carries a finned cylinder; the connecting rod joins the crank pin to the wrist pin of the
// piston. World frame: Z up, the crank axis along Y at Z = 60, the piston sliding along Z.
// ---------------------------------------------------------------------------------------------------------------
const CRANK_Z = 60; // height of the crank axis above the top of the base
const THROW = 15; // crank radius
const ROD = 60; // center distance of the connecting rod
const BLOCK_Y = 30; // the bearing blocks stand at Y = +-30
const BLOCK_T = 14; // thickness of a block along Y
const BLOCK_TOP = 84;
const DECK_T = 10;
const CYL_Z = BLOCK_TOP + DECK_T; // bottom of the cylinder flange

function basePlate(): PartDocument {
  const p = new Part("Base", [], { material: material("Aluminum 6061-T6"), description: "Base plate" });
  p.extrude("Plate", XY(), [{ type: "rect", x: 0, y: 0, w: 150, h: 110, cr: 8 }], { distance: 10 });
  const top = p.flat(Z, [0, 0, 10]);
  // Tapped M5 holes for the bearing blocks, and four counterbored M6 holes at the corners to bolt the engine down.
  p.hole("Block holes", top, [23, -23].flatMap((x) => [BLOCK_Y, -BLOCK_Y].map((y): V3 => [x, y, 10])), "tapped", "M5");
  p.hole("Mounting holes", top, [[64, 44, 10], [-64, 44, 10], [-64, -44, 10], [64, -44, 10]], "counterbore", "M6");
  p.chamfer("Top edge", 1, p.r.edges.filter((e) => near(e.m[2], 10) && (e.type === "LINE" ? near(Math.abs(e.m[0]), 75) || near(Math.abs(e.m[1]), 55) : near(e.len, 4 * Math.PI, 1e-3))));
  return p.done();
}

function bearingBlock(): PartDocument {
  const p = new Part("Bearing Block", [], { material: material("Aluminum 6061-T6"), description: "Main bearing block" });
  // A foot and a column, in the XZ plane, extruded about the plane to the thickness of the block.
  p.extrude("Foot", XZ(), [{ type: "rect", x: 0, y: 5, w: 60, h: 10 }], { distance: BLOCK_T, symmetric: true });
  p.extrude("Column", XZ(), [{ type: "rect", x: 0, y: BLOCK_TOP / 2, w: 32, h: BLOCK_TOP }], { distance: BLOCK_T, symmetric: true });
  p.fillet("Foot rounds", 6, p.r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[1]) > 0.99 && near(Math.abs(e.m[0]), 16) && near(e.m[2], 10)));
  // The bore for the crankshaft, with a bevel at both ends.
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Bore profile", plane: XZ(), profiles: [{ type: "circle", x: 0, y: CRANK_Z, r: 5 }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Bore", sketch: sk, distance: 30, op: "cut", symmetric: true } as Feature);
  p.chamfer("Bore chamfers", 0.5, p.circles(5, Y, [0, 0, CRANK_Z]));
  const foot = p.flat(Z, [0, 0, 10], [23, 0, 10]);
  p.hole("Foot holes", foot, [[23, 0, 10], [-23, 0, 10]], "counterbore", "M5");
  const top = p.flat(Z, [0, 0, BLOCK_TOP]);
  p.hole("Deck holes", top, [[9, 0, BLOCK_TOP], [-9, 0, BLOCK_TOP]], "tapped", "M4", { throughAll: false, depth: 10, threadDepth: 8 });
  return p.done();
}

function deck(): PartDocument {
  const p = new Part("Deck", [], { material: material("Aluminum 6061-T6"), description: "Cylinder deck" });
  p.extrude("Plate", XY(), [{ type: "rect", x: 0, y: 0, w: 64, h: 2 * (BLOCK_Y + BLOCK_T / 2), cr: 4 }], { distance: DECK_T });
  // The opening the connecting rod swings through.
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Opening profile", plane: XY(), profiles: [{ type: "circle", x: 0, y: 0, r: 17 }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Opening", sketch: sk, distance: 30, op: "cut", symmetric: true } as Feature);
  const top = p.flat(Z, [0, 0, DECK_T]);
  p.hole("Block screw holes", top, [9, -9].flatMap((x) => [BLOCK_Y, -BLOCK_Y].map((y): V3 => [x, y, DECK_T])), "counterbore", "M4");
  p.hole("Cylinder holes", top, [18, -18].flatMap((x) => [18, -18].map((y): V3 => [x, y, DECK_T])), "tapped", "M4");
  return p.done();
}

function cylinder(): PartDocument {
  const p = new Part("Cylinder", [], { material: material("Aluminum A356-T6 (cast)"), description: "Finned cylinder with head" });
  p.extrude("Flange", XY(), [{ type: "rect", x: 0, y: 0, w: 50, h: 50, cr: 5 }], { distance: 8 });
  // The barrel, its cooling fins and the closed head, turned about Z, with the bore inside.
  const pts: V2[] = [[15, 0], [20, 0]];
  for (let z = 14; z <= 56; z += 6) pts.push([20, z], [26, z], [26, z + 2.5], [20, z + 2.5]);
  pts.push([20, 63], [24, 63], [24, 70], [0, 70], [0, 64], [15, 64]);
  p.revolve("Barrel", pts);
  // The bore through the flange.
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Bore profile", plane: XY(), profiles: [{ type: "circle", x: 0, y: 0, r: 15 }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Bore", sketch: sk, distance: 16, op: "cut", symmetric: true } as Feature);
  const flange = p.flat(Z, [0, 0, 8], [18, 18, 8]);
  p.hole("Flange holes", flange, [18, -18].flatMap((x) => [18, -18].map((y): V3 => [x, y, 8])), "counterbore", "M4");
  // A boss on the head with a tapped M10 hole, as for a spark plug.
  const head = p.flat(Z, [0, 0, 70]);
  p.extrude("Plug boss", onFace(head), [{ type: "circle", x: 0, y: 0, r: 8 }], { distance: 5 });
  p.hole("Plug hole", p.flat(Z, [0, 0, 75]), [[0, 0, 75]], "tapped", "M10", { throughAll: false, depth: 12, threadDepth: 10 });
  p.chamfer("Boss chamfer", 0.8, p.circles(8, Z, O, 75));
  return p.done();
}

function crankshaft(): PartDocument {
  const p = new Part("Crankshaft", [], { material: material("Steel 1045"), description: "Crankshaft with flywheel" });
  // Everything is a round along Y: the shaft, two crank webs, the crank pin between them (above the axis, at top dead
  // center), a collar and the flywheel.
  const disk = (name: string, z: number, y: number, r: number, len: number) => p.extrude(name, XZ(y), [{ type: "circle", x: 0, y: z, r }], { distance: len, symmetric: true });
  disk("Shaft", 0, -2, 5, 116); // Y = -60 .. 56
  disk("Web", 0, 8, 20, 6);
  disk("Web", 0, -8, 20, 6);
  disk("Crank pin", THROW, 0, 4, 10);
  disk("Collar", 0, 46, 8, 4);
  disk("Hub", 0, -46, 10, 4);
  disk("Flywheel", 0, -54, 45, 12);
  // Six windows in the flywheel between the hub and the rim.
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Window profile", plane: XZ(-54), profiles: [{ type: "circle", x: 0, y: 26, r: 10 }] } as Feature);
  const win = p.id("ex");
  p.add({ id: win, type: "extrude", name: "Window", sketch: sk, distance: 20, op: "cut", symmetric: true } as Feature);
  p.add({ id: p.id("pt"), type: "pattern", name: "Windows", source: win, kind: "circular", axis: "y", count: 6, spacing: 360 } as Feature);
  p.chamfer("Rim chamfers", 1.5, p.circles(45, Y, O));
  p.chamfer("Shaft ends", 0.5, [...p.circles(5, Y, O, 56), ...p.circles(5, Y, O, -60)]);
  return p.done();
}

function connectingRod(): PartDocument {
  const p = new Part("Connecting Rod", [], { material: material("Aluminum 7075-T6"), description: "Connecting rod" });
  // In the XZ plane, the big end at the origin and the small end ROD above it, 8 mm thick about the plane.
  p.extrude("Big end", XZ(), [{ type: "circle", x: 0, y: 0, r: 9 }], { distance: 8, symmetric: true });
  p.extrude("Small end", XZ(), [{ type: "circle", x: 0, y: ROD, r: 7 }], { distance: 8, symmetric: true });
  p.extrude("Shank", XZ(), [{ type: "poly", pts: [[-5, 0], [5, 0], [3.5, ROD], [-3.5, ROD]] }], { distance: 8, symmetric: true });
  p.fillet("Shank rounds", 6, p.r.edges.filter((e) => e.type === "LINE" && Math.abs(e.d[1]) > 0.99 && !e.seam));
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Bores profile", plane: XZ(), profiles: [{ type: "circle", x: 0, y: 0, r: 4 }, { type: "circle", x: 0, y: ROD, r: 3 }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Bores", sketch: sk, distance: 20, op: "cut", symmetric: true } as Feature);
  return p.done();
}

function piston(): PartDocument {
  const p = new Part("Piston", [], { material: material("Aluminum A356-T6 (cast)"), description: "Piston" });
  // Turned about Z: the skirt, two ring grooves and the crown, hollow underneath; the wrist pin axis is the Y axis.
  const r = 14.9;
  p.revolve("Body", [[11, -10], [r, -10], [r, 5], [r - 1, 5], [r - 1, 6.2], [r, 6.2], [r, 9], [r - 1, 9], [r - 1, 10.2], [r, 10.2], [r, 14], [0, 14], [0, 8], [11, 8]]);
  const sk = p.id("sk");
  p.add({ id: sk, type: "sketch", name: "Pin bore profile", plane: XZ(), profiles: [{ type: "circle", x: 0, y: 0, r: 3 }] } as Feature);
  p.add({ id: p.id("ex"), type: "extrude", name: "Pin bore", sketch: sk, distance: 40, op: "cut", symmetric: true } as Feature);
  p.chamfer("Crown chamfer", 0.6, p.circles(r, Z, O, 14));
  return p.done();
}

/** One end of a mate: a face of a placed part, as the mate keeps it. */
const end = (inst: AsmInstance, f: FaceMeta): MateEnd => ({ inst: inst.id, face: { name: f.name, type: f.type, c: f.c, n: f.n } });

/** The bore of a clearance hole of the standard size and fit, or the tap drill of a tapped hole (radius). */
const bore = (kind: HoleKind, size: string): number => defaultHole(kind, "iso", size, "normal").diameter / 2;
const cboreDepth = (size: string): number => defaultHole("counterbore", "iso", size, "normal").cboreDepth!;

/** The geometry of a mate's face, found as the assembly window finds it (AssemblyUI.geomOf in asmui.ts). */
export function geomFinder(asm: AssemblyDocument, built: Map<string, BuildResult>) {
  return (e: MateEnd, kind: Mate["kind"]): MateGeom | null => {
    const inst = asm.instances.find((i) => i.id === e.inst);
    const f = inst && findMateFace(built.get(inst.part)?.faces ?? [], e.face);
    if (!f) return null;
    if (f.planar) return { kind: "plane", p: f.c, n: f.n };
    if (!f.axis) return null;
    const { p, d } = f.axis;
    const along = (f.c[0] - p[0]) * d[0] + (f.c[1] - p[1]) * d[1] + (f.c[2] - p[2]) * d[2];
    const at: V3 = kind === "hinge" ? [p[0] + d[0] * along, p[1] + d[1] * along, p[2] + d[2] * along] : p;
    return { kind: "axis", p: at, d, r: f.axis.r };
  };
}

function engine(): { asm: AssemblyDocument; built: Map<string, BuildResult> } {
  const asm = emptyAssembly("Crank Engine");
  const built = new Map<string, BuildResult>();
  const finders = new Map<string, Part>();
  const place = (doc: PartDocument, pos: V3, source?: string): AsmInstance => {
    const inst = addPart(asm, doc, { pos, ...(source ? { source } : {}) });
    if (!built.has(inst.part)) built.set(inst.part, eng.rebuild(doc.features));
    return inst;
  };
  const again = (of: AsmInstance, pos: V3): AsmInstance => addInstance(asm, of.part, pos);
  // The face finders of the Part class, over the built part of a placement (in the coordinates of the part).
  const faces = (inst: AsmInstance): Part => {
    let f = finders.get(inst.part);
    if (!f) {
      f = new Part("");
      f.r = built.get(inst.part)!;
      finders.set(inst.part, f);
    }
    return f;
  };
  const mates: Mate[] = [];
  const count = new Map<string, number>();
  // Mates of the static parts are numbered by kind, as the assembly window names them; the moving joints have names of their own.
  const mate = (name: string, kind: Mate["kind"], a: MateEnd, b: MateEnd, more: Partial<Mate> = {}) => {
    const n = (count.get(name) ?? 0) + 1;
    count.set(name, n);
    mates.push({ id: `mt_${mates.length + 1}`, name: name === "Flat" || name === "Axis" ? `${name} ${n}` : name, kind, a, b, ...more });
  };

  // ---- the frame: base, two bearing blocks, deck and cylinder, each held by a flat mate and the axes of two holes ----
  const base = place(basePlate(), [0, 0, -10]);
  base.fixed = true;
  const blockA = place(bearingBlock(), [0, -BLOCK_Y, 0]);
  const blockB = again(blockA, [0, BLOCK_Y, 0]);
  const dk = place(deck(), [0, 0, BLOCK_TOP]);
  const cyl = place(cylinder(), [0, 0, CYL_Z]);
  const fb = faces(base), fa = faces(blockA), fd = faces(dk), fc = faces(cyl);
  for (const blk of [blockA, blockB]) {
    const y = blk.pos[1];
    mate("Flat", "flat", end(blk, fa.flat(neg(Z), O)), end(base, fb.flat(Z, [0, 0, 10])));
    for (const x of [23, -23]) mate("Axis", "axis", end(blk, fa.round(bore("counterbore", "M5"), Z, [x, 0, 0])), end(base, fb.round(bore("tapped", "M5"), Z, [x, y, 0])));
  }
  mate("Flat", "flat", end(dk, fd.flat(neg(Z), O)), end(blockA, fa.flat(Z, [0, 0, BLOCK_TOP])));
  mate("Axis", "axis", end(dk, fd.round(bore("counterbore", "M4"), Z, [9, -BLOCK_Y, 0])), end(blockA, fa.round(bore("tapped", "M4"), Z, [9, 0, 0])));
  mate("Axis", "axis", end(dk, fd.round(bore("counterbore", "M4"), Z, [-9, BLOCK_Y, 0])), end(blockB, fa.round(bore("tapped", "M4"), Z, [-9, 0, 0])));
  mate("Flat", "flat", end(cyl, fc.flat(neg(Z), O)), end(dk, fd.flat(Z, [0, 0, DECK_T])));
  mate("Axis", "axis", end(cyl, fc.round(bore("counterbore", "M4"), Z, [18, 18, 0])), end(dk, fd.round(bore("tapped", "M4"), Z, [18, 18, 0])));
  mate("Axis", "axis", end(cyl, fc.round(bore("counterbore", "M4"), Z, [-18, -18, 0])), end(dk, fd.round(bore("tapped", "M4"), Z, [-18, -18, 0])));

  // ---- the moving parts, at top dead center: the crank pin straight above the crank axis ----
  const crank = place(crankshaft(), [0, 0, CRANK_Z]);
  const rod = place(connectingRod(), [0, 0, CRANK_Z + THROW]);
  const pinZ = CRANK_Z + THROW + ROD;
  const pst = place(piston(), [0, 0, pinZ]);
  // The wrist pin, a 6 x 28 dowel pin. Its own axis is Z, from 0 to its length: a quarter turn about X lays it along -Y.
  const wrist = place(hardwareDoc("pin", "6", 28), [0, 14, pinZ], hardwareFamily("pin").standard);
  wrist.quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const fk = faces(crank), fr = faces(rod), fp = faces(pst), fw = faces(wrist);
  // The crankshaft turns in the bearing blocks: a hinge in the first block, which also holds the shaft along its axis,
  // and an axis mate in the second. The journal face runs from the hub of the flywheel to a web, so its middle is not the middle of
  // the block: the hinge keeps the two middles that far apart.
  const journal = fk.round(5, Y, O, [0, -28, 0]);
  const boreA = fa.round(5, Y, [0, 0, CRANK_Z]);
  mate("Main bearing", "hinge", end(crank, journal), end(blockA, boreA), { offset: blockA.pos[1] + boreA.c[1] - (crank.pos[1] + journal.c[1]) });
  mate("Outer bearing", "axis", end(crank, fk.round(5, Y, O, [0, 28, 0])), end(blockB, boreA));
  // The big end of the rod turns on the crank pin and the small end on the wrist pin.
  mate("Big end", "hinge", end(rod, fr.round(4, Y, O)), end(crank, fk.round(4, Y, [0, 0, THROW])));
  mate("Small end", "hinge", end(rod, fr.round(3, Y, [0, 0, ROD])), end(wrist, fw.round(3, Z, O)));
  // The piston rides on the wrist pin and slides in the bore of the cylinder.
  mate("Wrist pin", "axis", end(pst, fp.round(3, Y, O, [0, 12, 0])), end(wrist, fw.round(3, Z, O)));
  mate("Piston in bore", "axis", end(pst, fp.round(14.9, Z, O)), end(cyl, fc.round(15, Z, O, [0, 0, 30])));

  // ---- the screws: socket head cap screws in the counterbores, each held by its axis and its seat ----
  const screws = (host: AsmInstance, size: string, length: number, at: V2[], top: number) => {
    const doc = hardwareDoc("shcs", size, length);
    const seat = hardwareSeat("shcs", size, length);
    const hf = faces(host);
    let first: AsmInstance | null = null;
    at.forEach(([x, y], k) => {
      const z = top - cboreDepth(size); // the floor of the counterbore, in the host
      const pos: V3 = [host.pos[0] + x, host.pos[1] + y, host.pos[2] + z];
      const s = first ? again(first, pos) : place(doc, pos, hardwareFamily("shcs").standard);
      first ??= s;
      const sf = faces(s);
      const shank = sf.r.faces.filter((f) => f.axis && near(f.axis.r, seat.round) && Math.abs(f.axis.d[2]) > 0.999).sort((a, b) => b.area - a.area)[0];
      const under = sf.r.faces.filter((f) => f.planar && f.n[2] < -0.999 && near(f.c[2], 0)).sort((a, b) => b.area - a.area)[0];
      mate("Axis", "axis", end(s, shank), end(host, hf.round(bore("counterbore", size), Z, [x, y, 0])));
      mate("Flat", "flat", end(s, under), end(host, hf.flat(Z, [x, y, z], [x, y, z])));
    });
  };
  screws(blockA, "M5", 12, [[23, 0], [-23, 0]], 10);
  screws(blockB, "M5", 12, [[23, 0], [-23, 0]], 10);
  screws(dk, "M4", 12, [9, -9].flatMap((x) => [BLOCK_Y, -BLOCK_Y].map((y): V2 => [x, y])), DECK_T);
  screws(cyl, "M4", 10, [18, -18].flatMap((x) => [18, -18].map((y): V2 => [x, y])), 8);
  asm.mates = mates;
  return { asm, built };
}

const out = new URL("../public/examples/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
const b = bracket();
fs.writeFileSync(new URL("bracket.mill", out), JSON.stringify(b));
{
  const r = eng.rebuild(b.features);
  const size = r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(2));
  console.log(`bracket: ${b.features.length} features, ${size.join(" x ")} mm, ${r.volume.toFixed(0)} mm3`);
}
const { asm, built } = engine();
// Every mate must find the face it was made on, and every mate must hold where the parts were placed.
const geom = geomFinder(asm, built);
for (const m of asm.mates!) {
  for (const e of [m.a, m.b]) {
    const inst = asm.instances.find((i) => i.id === e.inst)!;
    const f = findMateFace(built.get(inst.part)!.faces, e.face);
    if (!f || dist(f.c, e.face.c) > 1e-6) throw new Error(`${m.name}: the face of ${inst.name} is found elsewhere (${f?.name})`);
  }
}
const solved = solveMates(structuredClone(asm.instances), asm.mates!, geom, 100);
if (Object.keys(solved.errors).length) throw new Error(`mates not met: ${JSON.stringify(solved.errors)}`);
if (solved.moved.length) throw new Error(`the mates move parts from where they were placed: ${solved.moved.join(", ")}`);
fs.writeFileSync(new URL("engine.millasm", out), JSON.stringify(asm));
console.log(`engine: ${asm.parts.length} parts, ${asm.instances.length} placements, ${asm.mates!.length} mates`);
