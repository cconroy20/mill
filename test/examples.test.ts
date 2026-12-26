// The examples that ship with the app (File > Open Example, built by scripts/examples.ts): every part builds cleanly from
// native features, the bracket follows its parameters, and turning the crankshaft of the engine drives the piston.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { PartDocument, V3 } from "../src/model.ts";
import { applyParams } from "../src/params.ts";
import { axisQuat, mulQuat, parseAssembly, rotate } from "../src/assembly.ts";
import type { AsmInstance, AssemblyDocument } from "../src/assembly.ts";
import { findMateFace, solveMates } from "../src/mates.ts";
import type { Mate, MateEnd, MateGeom } from "../src/mates.ts";
import { EXAMPLES } from "../src/examples.ts";

before(async () => {
  await initKernel();
});

const read = (file: string): string => fs.readFileSync(new URL(`../public/examples/${file}`, import.meta.url), "utf8");
const size = (r: BuildResult) => r.bbox!.max.map((v, i) => +(v - r.bbox!.min[i]).toFixed(6));

test("every example in the menu is a file in public/examples", () => {
  assert.ok(EXAMPLES.length >= 2);
  for (const e of EXAMPLES) assert.ok(read(e.file).length > 1000, e.file);
  // The desktop app's File > Open Example keeps its own copy of the list.
  const main = fs.readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
  for (const e of EXAMPLES) assert.ok(main.includes(`["${e.label}", "${e.file}"]`), `electron/main.cjs lists ${e.file}`);
});

test("the bracket has only native features, builds cleanly and follows its parameters", () => {
  const doc: PartDocument = JSON.parse(read("bracket.mill"));
  assert.ok(!doc.features.some((f) => f.type === "import"));
  assert.ok(new Set(doc.features.map((f) => f.type)).size >= 6, "several kinds of feature");
  const r = new Engine().rebuild(doc.features);
  assert.deepEqual(r.errors, {});
  assert.ok(r.valid);
  assert.equal(checkMesh(r.mesh!).openEdges, 0);
  assert.deepEqual(size(r), [56, 60, 62]);
  for (const [name, expr] of [["width", "70"], ["height", "70"], ["thick", "8"], ["pilot_d", "24"]]) doc.params!.find((p) => p.name === name)!.expr = expr;
  assert.deepEqual(applyParams(doc).problems, []);
  const r2 = new Engine().rebuild(doc.features);
  assert.deepEqual(r2.errors, {});
  assert.ok(r2.valid);
  assert.deepEqual(size(r2), [56, 70, 70]);
});

// The engine, its parts built once for the tests below.
let engine: { asm: AssemblyDocument; built: Map<string, BuildResult> } | null = null;
function loadEngine() {
  if (engine) return { asm: structuredClone(engine.asm), built: engine.built };
  const asm = parseAssembly(read("engine.millasm"));
  const eng = new Engine();
  const built = new Map(asm.parts.map((p) => [p.id, eng.rebuild(p.doc.features)]));
  engine = { asm, built };
  return { asm: structuredClone(asm), built };
}
// As the assembly window finds the geometry of the face of a mate (AssemblyUI.geomOf).
const geomOf = (asm: AssemblyDocument, built: Map<string, BuildResult>) => (e: MateEnd, kind: Mate["kind"]): MateGeom | null => {
  const inst = asm.instances.find((i) => i.id === e.inst);
  const f = inst && findMateFace(built.get(inst.part)!.faces, e.face);
  if (!f) return null;
  if (f.planar) return { kind: "plane", p: f.c, n: f.n };
  const { p, d, r } = f.axis!;
  const along = (f.c[0] - p[0]) * d[0] + (f.c[1] - p[1]) * d[1] + (f.c[2] - p[2]) * d[2];
  return { kind: "axis", p: kind === "hinge" ? [p[0] + d[0] * along, p[1] + d[1] * along, p[2] + d[2] * along] : p, d, r };
};
const byName = (asm: AssemblyDocument, name: string): AsmInstance => asm.instances.find((i) => asm.parts.find((p) => p.id === i.part)!.name === name)!;

test("the engine: every part builds cleanly and every mate holds where the parts are placed", () => {
  const { asm, built } = loadEngine();
  for (const p of asm.parts) {
    const r = built.get(p.id)!;
    assert.deepEqual(r.errors, {}, p.name);
    assert.ok(r.valid, p.name);
    assert.ok(!p.doc.features.some((f) => f.type === "import"), p.name);
  }
  assert.ok(asm.instances.filter((i) => i.fixed).length === 1, "one fixed part, the base");
  assert.ok(asm.mates!.some((m) => m.kind === "hinge"));
  const r = solveMates(asm.instances, asm.mates!, geomOf(asm, built), 100);
  assert.deepEqual(r.errors, {});
  assert.deepEqual(r.moved, []);
});

test("the engine: a turn of the crankshaft drives the connecting rod and the piston, and the frame stays put", () => {
  const { asm, built } = loadEngine();
  const crank = byName(asm, "Crankshaft");
  const piston = byName(asm, "Piston");
  const frame = asm.instances.filter((i) => !["Crankshaft", "Connecting Rod", "Piston", "Dowel pin ISO 8734 6 x 28"].includes(asm.parts.find((p) => p.id === i.part)!.name));
  const still = JSON.stringify(frame.map((i) => [i.pos, i.quat]));
  const geom = geomOf(asm, built);
  // Crank radius 15 and rod 60: the height of the wrist pin above the crank axis at each crank angle.
  const r = 15;
  const l = 60;
  const z0 = crank.pos[2];
  // A whole turn of the turn handle about the crank axis (the Y axis of the crankshaft), in its steps of 15 degrees. As
  // a drag does, each step sets the turn of the crankshaft from where the drag began and solves the mates.
  const start = [...crank.quat] as typeof crank.quat;
  let last = 0;
  for (let deg = 15; deg <= 360; deg += 15) {
    crank.quat = mulQuat(axisQuat(rotate(start, [0, 1, 0]), deg), start);
    const res = solveMates(asm.instances, asm.mates!, geom, 100, crank.id);
    assert.deepEqual(res.errors, {});
    // The crank keeps most of the turn: the rod and the piston follow it rather than turn it back.
    const turned = crankAngle(crank);
    const lag = ((((deg * Math.PI) / 180 - turned) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    assert.ok(Math.abs(lag) < (3 * Math.PI) / 180, `at ${deg} degrees the crank is ${(lag * 180) / Math.PI} degrees behind`);
    const want = z0 + r * Math.cos(turned) + Math.sqrt(l * l - (r * Math.sin(turned)) ** 2);
    assert.ok(Math.abs(piston.pos[2] - want) < 1e-3, `at ${deg} degrees the piston is at ${piston.pos[2]}, wanted ${want}`);
    assert.ok(Math.hypot(piston.pos[0], piston.pos[1]) < 1e-6, "the piston stays on the axis of the bore");
    last = piston.pos[2];
  }
  assert.ok(Math.abs(last - (z0 + r + l)) < 0.5, "a whole turn brings the piston back to the top");
  assert.equal(JSON.stringify(frame.map((i) => [i.pos, i.quat])), still);
});

/** The angle of the crank pin from the top, about the crank axis (radians). */
function crankAngle(crank: AsmInstance): number {
  const pin: V3 = rotate(crank.quat, [0, 0, 15]);
  return Math.atan2(pin[0], pin[2]);
}
