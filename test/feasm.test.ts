// Analysis of parts joined together: faces bonded between meshes that do not match, rigid bodies, springs and parts
// of different materials, checked against beam theory, the bimetal strip and Fourier's law.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { FaceMeta } from "../src/engine.ts";
import type { Feature } from "../src/model.ts";
import { feAsmInput, feAsmSolve } from "../src/fekernel.ts";
import type { AsmPartStudy, AsmStudy } from "../src/fekernel.ts";
import { findGmsh, meshWithGmsh } from "../src/gmsh.ts";
import { solveFE, solveModes, surfaceNodes, triShape } from "../src/fe.ts";
import type { FEMesh, FESetup } from "../src/fe.ts";
import { solveHeat } from "../src/feheat.ts";
import { bondParts, boundaryOf, nodeParts, projectOnTri6 } from "../src/fecontact.ts";
import type { RigidBody } from "../src/felinks.ts";
import type { V3 } from "../src/model.ts";
import { boxMesh, twoParts } from "./femesh.ts";

before(async () => {
  await initKernel();
});

const [L, W, H] = [200, 20, 10];
const E = 200e3;
const nu = 0.3;
const I = (W * H ** 3) / 12;
const G = E / (2 * (1 + nu));
const KAPPA = 5 / 6;
const STEEL = { E, nu, density: 7.85 };
const timoshenko = (F: number) => (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * G * W * H);

/** The ties that bond the two parts of a model where they touch. */
function bond(mesh: FEMesh) {
  const b = boundaryOf(mesh, nodeParts(mesh), 2);
  return bondParts(mesh, { nodes: b.nodes[0], tris: b.tris[0] }, { nodes: b.nodes[1], tris: b.tris[1] }, 0.01, 5);
}

/** A rigid body that carries the nodes of the given surfaces, with its reference point at `ref`. */
function body(mesh: FEMesh, surfaces: number[], ref: V3, mass = 0, held = false): RigidBody {
  return { ref, nodes: [...surfaceNodes(mesh, new Set(surfaces))], mass, held };
}

/**
 * The lower frequency (Hz) of a mass m with inertia J (about its center, a past the end) on the end of a weightless
 * cantilever bending in z: the end moves w and turns θ, the center moves w + a θ.
 */
function tipFrequency(m: number, J: number, a: number): number {
  // The flexibility of the end: [w θ] = C [F M], with the shear in the motion; K = C⁻¹.
  const c11 = L ** 3 / (3 * E * I) + L / (KAPPA * G * W * H), c12 = (L * L) / (2 * E * I), c22 = L / (E * I);
  const det = c11 * c22 - c12 * c12;
  const [k11, k12, k22] = [c22 / det, -c12 / det, c11 / det];
  const [m11, m12, m22] = [m, m * a, m * a * a + J];
  // det(K − λ M) = 0: a λ² + b λ + c = 0.
  const qa = m11 * m22 - m12 * m12, qb = -(k11 * m22 + k22 * m11 - 2 * k12 * m12), qc = k11 * k22 - k12 * k12;
  // A point mass (J = 0) has one finite root.
  const lambda = Math.abs(qa) < 1e-12 * m11 * m22 + 1e-300 ? -qc / qb : (-qb - Math.sqrt(qb * qb - 4 * qa * qc)) / (2 * qa);
  return Math.sqrt(lambda) / (2 * Math.PI);
}

// The solver stops at a relative residual of 1e-6 (fe.ts); the residual summed over the free unknowns, the imbalance,
// can be a few times that.
const balanced = (r: { reaction: V3; load: V3 }, scale: number) => {
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(r.reaction[c] + r.load[c]) < 1e-5 * scale, `balance ${r.reaction} ${r.load}`);
};

test("the point of a curved 6-node triangle closest to a point on it is found exactly", () => {
  const nodes = Float64Array.from([0, 0, 0, 10, 0, 0, 0, 10, 0, 5, -0.5, 1, 5, 5, 2, -0.3, 5, 1]);
  const tris = Int32Array.from([0, 1, 2, 3, 4, 5]);
  const N = new Float64Array(6);
  const dN = new Float64Array(12);
  triShape(0.2, 0.3, N, dN);
  const p: V3 = [0, 0, 0];
  for (let k = 0; k < 6; k++) for (let c = 0; c < 3; c++) p[c] += N[k] * nodes[k * 3 + c];
  const hit = projectOnTri6(nodes, tris, 0, p);
  assert.ok(Math.abs(hit.u - 0.2) < 1e-9 && Math.abs(hit.v - 0.3) < 1e-9, `(${hit.u}, ${hit.v})`);
  assert.ok(hit.d < 1e-9);
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(hit.N[k] - N[k]) < 1e-9);
});

test("a cantilever of two halves bonded across meshes that do not match bends as one beam", () => {
  const mesh = twoParts(boxMesh(100, W, H, 20, 4, 2), boxMesh(100, W, H, 15, 3, 3), [100, 0, 0]);
  const ties = bond(mesh);
  // The finer face (7 × 7 nodes) follows the coarser one (9 × 5).
  assert.equal(ties.length, 49);
  const F = 100;
  const r = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1], loads: [{ surfaces: [12], force: [0, 0, -F] }], probes: [[12]], parts: [STEEL, STEEL], links: { ties } });
  const tip = -r.probes[0].displacement[2];
  assert.ok(Math.abs(tip / timoshenko(F) - 1) < 0.015, `tip ${tip} vs ${timoshenko(F)}`);
  balanced(r, F);
  assert.ok(r.iterations < 200, `${r.iterations} steps`);
});

test("a rigid mass at the end of a cantilever bends the beam as its weight and moment give", () => {
  const mesh = boxMesh(L, W, H, 40, 4, 2);
  // 10 kg with its center 50 mm past the end of a weightless beam.
  const [m, a, g] = [0.01, 50, 9806.65];
  const tipMass = body(mesh, [2], [L + a, W / 2, H / 2], m);
  const r = solveFE(mesh, { E, nu, density: 0, gravity: [0, 0, -g], fixed: [1], loads: [], probes: [[2]], links: { rigid: [tipMass] } });
  const F = m * g;
  const M = F * a;
  const tip = timoshenko(F) + (M * L * L) / (2 * E * I);
  const turn = (F * L * L) / (2 * E * I) + (M * L) / (E * I);
  assert.ok(Math.abs(-r.probes[0].displacement[2] / tip - 1) < 0.02, `tip ${-r.probes[0].displacement[2]} vs ${tip}`);
  assert.ok(Math.abs(r.probes[0].rotation[1] / turn - 1) < 0.02, `turn ${r.probes[0].rotation[1]} vs ${turn}`);
  // The center of the mass moves with the end of the beam, and drops further by the turn times its distance.
  const fall = -r.rigid[0].displacement[2];
  assert.ok(Math.abs(fall - (-r.probes[0].displacement[2] + r.rigid[0].rotation[1] * a)) < 1e-3 * fall, `center ${fall}`);
  assert.ok(Math.abs(r.mass - 10) < 1e-9);
  balanced(r, F);
});

test("a rigid mass with inertia on the end of a light cantilever swings as a mass on the end of a weightless beam", () => {
  const mesh = boxMesh(L, W, H, 40, 4, 2);
  // 1 kg with its center 25 mm past the end, and the inertia of a 100 mm cube; the beam weighs 3 g.
  const [m, a] = [0.001, 25];
  const J = (m * (100 * 100 + 100 * 100)) / 12;
  const tip = { ...body(mesh, [2], [L + a, W / 2, H / 2], m), inertia: [J, 0, 0, 0, J, 0, 0, 0, J] };
  const r = solveModes(mesh, { E, nu, density: 0.0785, gravity: null, fixed: [1], loads: [], probes: [[2]], links: { rigid: [tip] } }, 2);
  const f = tipFrequency(m, J, a);
  assert.ok(Math.abs(r.modes[0].frequency / f - 1) < 0.01, `${r.modes[0].frequency} vs ${f}`);
  // The inertia counts: without it the mass swings faster.
  const point = solveModes(mesh, { E, nu, density: 0.0785, gravity: null, fixed: [1], loads: [], probes: [[2]], links: { rigid: [{ ...tip, inertia: undefined }] } }, 1);
  assert.ok(Math.abs(point.modes[0].frequency / tipFrequency(m, 0, a) - 1) < 0.01, `${point.modes[0].frequency} vs ${tipFrequency(m, 0, a)}`);
  const ratio = tipFrequency(m, 0, a) / f;
  assert.ok(ratio > 1.01 && Math.abs(point.modes[0].frequency / r.modes[0].frequency / ratio - 1) < 0.002, `ratio ${point.modes[0].frequency / r.modes[0].frequency} vs ${ratio}`);
  // The mass moves in the first mode; the body's motion is reported with the mode.
  assert.ok(r.modes[0].share[2] > 0.9, `share ${r.modes[0].share}`);
  assert.ok(Math.abs(r.modes[0].rigid[0].rotation[1]) > 0);
  assert.ok(Math.abs(r.mass - 1.00314) < 1e-6, `mass ${r.mass}`);
});

test("a rigid body held fixed holds the beam as the held face does, and carries its own weight", () => {
  const mesh = boxMesh(L, W, H, 40, 4, 2);
  const F = 100;
  const face = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1], loads: [{ surfaces: [2], force: [0, 0, -F] }], probes: [[2]] });
  const base = body(mesh, [1], [-20, W / 2, H / 2], 0.005, true);
  const r = solveFE(mesh, { ...STEEL, density: 0, gravity: [0, 0, -9806.65], fixed: [], loads: [{ surfaces: [2], force: [0, 0, -F] }], probes: [[2]], links: { rigid: [base] } });
  assert.ok(Math.abs(r.probes[0].displacement[2] / face.probes[0].displacement[2] - 1) < 1e-6);
  assert.deepEqual(r.rigid[0].displacement, [0, 0, 0]);
  balanced(r, F);
  assert.ok(Math.abs(r.reaction[2] - (F + 0.005 * 9806.65)) < 1e-6 * F);
});

test("a rigid end on a fine mesh, joined to hundreds of nodes, bends the beam as a load on the end face does", () => {
  // The body carries the 289 nodes of the end face: a dense node of the multigrid, with an aggregate of its own.
  const [l, w, hh] = [200, 20, 20];
  const mesh = boxMesh(l, w, hh, 20, 8, 8);
  const F = 1000;
  const face = solveFE(mesh, { E, nu, density: 0, gravity: null, fixed: [1], loads: [{ surfaces: [2], force: [0, 0, -F] }], probes: [[2]] });
  const end = body(mesh, [2], [l, w / 2, hh / 2]);
  const r = solveFE(mesh, { E, nu, density: 0, gravity: null, fixed: [1], loads: [], rigidLoads: [{ body: 0, at: [l, w / 2, hh / 2], force: [0, 0, -F] }], probes: [[2]], links: { rigid: [end] } });
  assert.ok(end.nodes.length > 250);
  assert.ok(Math.abs(r.probes[0].displacement[2] / face.probes[0].displacement[2] - 1) < 2e-3, `tip ${r.probes[0].displacement[2]} vs ${face.probes[0].displacement[2]}`);
  assert.ok(r.complexity < 1.05 * face.complexity, `complexity ${r.complexity} vs ${face.complexity}`);
  balanced(r, F);
});

test("a spring to the ground under the end of a cantilever takes its share of the load", () => {
  const mesh = boxMesh(L, W, H, 40, 4, 2);
  const F = 100;
  const end: V3 = [L, W / 2, H / 2];
  const load = [{ body: 0, force: [0, 0, -F] as V3, at: end }];
  const free = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1], loads: [], probes: [[2]], links: { rigid: [body(mesh, [2], end)] }, rigidLoads: load });
  const c = -free.rigid[0].displacement[2] / F;
  const k = 1 / c; // as stiff as the beam: the spring takes half
  const spring = { a: 0, b: -1, at: end, axis: [0, 0, 1] as V3, axial: k, shear: 0 };
  const r = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1], loads: [], probes: [[2]], links: { rigid: [body(mesh, [2], end)], springs: [spring] }, rigidLoads: load });
  const drop = -r.rigid[0].displacement[2];
  assert.ok(Math.abs(drop / ((c * F) / 2) - 1) < 1e-5, `drop ${drop} vs ${(c * F) / 2}`);
  balanced(r, F);
});

test("a spring between the ends of two cantilevers shares the load as the compliances give", () => {
  const one = boxMesh(L, W, H, 40, 4, 2);
  const F = 100;
  const endA: V3 = [L, W / 2, H / 2];
  const endB: V3 = [L, W / 2, H / 2 + 30];
  const alone = solveFE(one, { ...STEEL, gravity: null, fixed: [1], loads: [], probes: [], links: { rigid: [body(one, [2], endA)] }, rigidLoads: [{ body: 0, force: [0, 0, -F], at: endA }] });
  const c = -alone.rigid[0].displacement[2] / F;
  // The second beam 30 mm above the first; the spring between the two ends, in line with both.
  const mesh = twoParts(one, one, [0, 0, 30]);
  const k = 125;
  const springs = [{ a: 0, b: 1, at: [L, W / 2, 20] as V3, axis: [0, 0, 1] as V3, axial: k, shear: 0 }];
  const rigid = [body(mesh, [2], endA), body(mesh, [12], endB)];
  const r = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1, 11], loads: [], probes: [], parts: [STEEL, STEEL], links: { rigid, springs }, rigidLoads: [{ body: 0, force: [0, 0, -F], at: endA }] });
  const stretch = (c * F) / (1 + 2 * c * k);
  const [dA, dB] = [-r.rigid[0].displacement[2], -r.rigid[1].displacement[2]];
  assert.ok(Math.abs((dA - dB) / stretch - 1) < 1e-4, `stretch ${dA - dB} vs ${stretch}`);
  assert.ok(Math.abs(dB / (c * k * stretch) - 1) < 1e-4, `upper beam ${dB} vs ${c * k * stretch}`);
  balanced(r, F);
});

test("a strip of steel bonded to a strip of aluminum and warmed bends as Timoshenko's bimetal strip", () => {
  // Steel below (z 0 to 5), aluminum above (z 5 to 10), meshed apart; the same Poisson ratio in both.
  const mesh = twoParts(boxMesh(L, 10, 5, 40, 2, 2), boxMesh(L, 10, 5, 30, 3, 2), [0, 0, 5]);
  const ties = bond(mesh);
  const steel = { E: 200e3, nu: 0.3, density: 7.85, alpha: 12e-6 };
  const al = { E: 68.9e3, nu: 0.3, density: 2.7, alpha: 23.6e-6 };
  const T = new Float64Array(mesh.nodes.length / 3).fill(30);
  const r = solveFE(mesh, { ...STEEL, gravity: null, fixed: [1, 11], loads: [], probes: [[2, 12]], parts: [steel, al], links: { ties }, thermal: { T, alpha: 0, ref: 20 } });
  // Equal layers: κ = 24 Δα ΔT / (h (14 + n + 1/n)), n = E₁/E₂.
  const n = steel.E / al.E;
  const kappa = (24 * (al.alpha - steel.alpha) * 10) / (10 * (14 + n + 1 / n));
  // The aluminum grows more, so the end turns down.
  const tip = -(kappa * L * L) / 2;
  assert.ok(Math.abs(r.probes[0].displacement[2] / tip - 1) < 0.03, `tip ${r.probes[0].displacement[2]} vs ${tip}`);
  assert.ok(Math.abs(r.probes[0].rotation[1] / (kappa * L) - 1) < 0.03, `turn ${r.probes[0].rotation[1]} vs ${kappa * L}`);
  // A free bending is not resisted: no net reaction, down to the solver's relative residual of 1e-6 of the ~1 kN
  // thermal force in each layer.
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(r.reaction[c]) < 1e-3, `reaction ${r.reaction}`);
});

test("heat crosses two bars of different metals bonded end to end as Fourier's law gives", () => {
  const mesh = twoParts(boxMesh(100, 10, 10, 20, 2, 2), boxMesh(100, 10, 10, 15, 3, 3), [100, 0, 0]);
  const ties = bond(mesh);
  const P = 5;
  const [kA, kB] = [167, 51.9];
  const r = solveHeat(mesh, { conductivity: 1, fixed: [{ surfaces: [1], T: 20 }], heat: [{ surfaces: [12], power: P }], cooled: [], probes: [[2], [12]], parts: [{ conductivity: kA }, { conductivity: kB }], links: { ties } });
  const joint = 20 + (P * 0.1) / (kA * 1e-4);
  const end = joint + (P * 0.1) / (kB * 1e-4);
  assert.ok(Math.abs(r.probes[0] - joint) < 1e-5 * end, `joint ${r.probes[0]} vs ${joint}`);
  // A bond of nodes to faces passes on the heat in full, but not quite evenly over the joint: the far end comes out
  // ≈0.01 K warmer than Fourier's law gives (as from a contact resistance of 2 × 10⁻⁷ m² K/W).
  assert.ok(Math.abs(r.probes[1] - end) < 1e-3 * (end - 20), `end ${r.probes[1]} vs ${end}`);
  assert.ok(Math.abs(r.heatOutFixed[0] - P) < 1e-6 * P, `heat out ${r.heatOutFixed[0]}`);
});

test("a part that nothing holds is named in the refusal", () => {
  const mesh = twoParts(boxMesh(100, W, H, 4, 1, 1), boxMesh(100, W, H, 4, 1, 1), [150, 0, 0]);
  const setup: FESetup = { ...STEEL, gravity: null, fixed: [1], loads: [{ surfaces: [12], force: [0, 0, -1] }], probes: [], parts: [STEEL, STEEL], names: { parts: ["Base", "Arm"], rigid: [] } };
  assert.throws(() => solveFE(mesh, setup), /nothing holds Arm\. Hold a face of the part or of a part that touches the part, or leave the part out/);
  // With the placements given, the error names the placement of the loose part, for the remedy offered with it.
  assert.throws(() => solveFE(mesh, { ...setup, names: { ...setup.names!, places: { parts: [3, 7], rigid: [] } } }), (err: any) => err.loose?.join() === "7");
  // A rigid body that carries both ends joins the two.
  const rigid = [{ ref: [125, W / 2, H / 2] as V3, nodes: [...surfaceNodes(mesh, new Set([2, 11]))], mass: 0, held: false }];
  const r = solveFE(mesh, { ...setup, links: { rigid } });
  assert.ok(r.probes.length === 0 && Number.isFinite(r.maxDisplacement.value));
});

// ---------- assemblies through gmsh ----------

/** A block drawn as in the app, x from 0 to l, y from 0 to w, z from 0 to h: its solid and its faces. */
function block(l: number, w: number, h: number) {
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: l / 2, y: w / 2, w: l, h: w }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: h, op: "add" },
  ];
  const eng = new Engine();
  const built = eng.rebuild(feats);
  assert.deepEqual(built.errors, {});
  return { body: eng.body, faces: built.faces };
}
/** The flat face of a block whose normal points along `n` (an axis, ±1) at the coordinate x along that axis. */
const faceAt = (faces: FaceMeta[], axis: number, x: number, sign: number) => faces.find((f) => f.planar && Math.abs(f.c[axis] - x) < 1e-6 && Math.abs(f.n[axis] - sign) < 1e-9)!;

/** The parts of a study: the BREP of each block and the place of each face asked for. */
function asmParts(blocks: { name: string; b: ReturnType<typeof block>; faces: FaceMeta[]; part: Omit<AsmPartStudy, "key" | "name" | "brep"> }[]): { parts: AsmPartStudy[]; places: number[][] } {
  const got = feAsmInput(
    blocks.map((x, k) => ({ key: String(k), name: x.name, faces: x.faces })),
    (key) => blocks[Number(key)].b.body,
  );
  return { parts: blocks.map((x, k) => ({ key: String(k), name: x.name, brep: got[k].brep, ...x.part })), places: got.map((g) => g.places) };
}

const STEEL_PART = { role: "solid" as const, E, nu, density: 7.85, size: 4, conductivity: 51.9, expansion: 12 };
const ID = [0, 0, 0, 1] as [number, number, number, number];

test("an assembly: one bar placed twice end to end, bonded where the two touch, bends as one beam", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  const bar = block(100, W, H);
  const ends = [faceAt(bar.faces, 0, 0, -1), faceAt(bar.faces, 0, 100, 1)];
  const { parts, places } = asmParts([{ name: "Bar", b: bar, faces: ends, part: STEEL_PART }]);
  const F = 100;
  const study: AsmStudy = {
    parts,
    placements: [
      { name: "Bar 1", part: 0, pos: [0, 0, 0], quat: ID },
      { name: "Bar 2", part: 0, pos: [100, 0, 0], quat: ID },
    ],
    gap: 0.02,
    gravity: null,
    fixed: [{ at: 0, face: places[0][0] }],
    loads: [{ faces: [{ at: 1, face: places[0][1] }], force: [0, 0, -F] }],
    probes: [[{ at: 1, face: places[0][1] }]],
  };
  const r = await feAsmSolve(study, meshWithGmsh);
  assert.equal(r.model.solids, 2);
  assert.ok(r.model.bonded > 20, `${r.model.bonded} nodes bonded`);
  const tip = -r.mech!.probes[0].displacement[2];
  assert.ok(Math.abs(tip / timoshenko(F) - 1) < 0.02, `tip ${tip} vs ${timoshenko(F)}`);
  balanced(r.mech!, F);
  // Without the bond the second bar would float free.
  await assert.rejects(feAsmSolve({ ...study, placements: [study.placements[0], { ...study.placements[1], pos: [101, 0, 0] }] }, meshWithGmsh), (err: any) => /nothing holds Bar 2/.test(err.message) && err.loose?.join() === "1");
});

test("an assembly: a rigid block on the end of a bar carries the load put on its far face", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  const bar = block(L, W, H);
  const tipBlock = block(20, W, H);
  const far = faceAt(tipBlock.faces, 0, 20, 1);
  const { parts, places } = asmParts([
    { name: "Bar", b: bar, faces: [faceAt(bar.faces, 0, 0, -1)], part: STEEL_PART },
    { name: "Weight", b: tipBlock, faces: [far], part: { role: "rigid", mass: 10 } },
  ]);
  const F = 100;
  const r = await feAsmSolve(
    {
      parts,
      placements: [
        { name: "Bar", part: 0, pos: [0, 0, 0], quat: ID },
        { name: "Weight", part: 1, pos: [L, 0, 0], quat: ID },
      ],
      gap: 0.02,
      gravity: null,
      fixed: [{ at: 0, face: places[0][0] }],
      loads: [{ faces: [{ at: 1, face: places[1][0] }], force: [0, 0, -F] }],
      probes: [[{ at: 1, face: places[1][0] }]],
    },
    meshWithGmsh,
  );
  assert.equal(r.model.bodies, 1);
  const a = 20;
  const end = timoshenko(F) + (F * a * L * L) / (2 * E * I);
  const turn = (F * L * L) / (2 * E * I) + (F * a * L) / (E * I);
  const p = r.mech!.probes[0];
  assert.ok(Math.abs(p.rotation[1] / turn - 1) < 0.02, `turn ${p.rotation[1]} vs ${turn}`);
  // The far face drops by the end of the bar plus the turn times its distance.
  assert.ok(Math.abs(-p.displacement[2] / (end + turn * a) - 1) < 0.02, `far face ${-p.displacement[2]} vs ${end + turn * a}`);
  assert.deepEqual(p.center.map((x) => Math.round(x * 1e6) / 1e6), [L + a, W / 2, H / 2]);
  balanced(r.mech!, F);
  // The rigid block shows in the results, moved as the body moves, with no stress.
  const s = r.surface;
  assert.ok(s.plain!.some((x) => x === 1) && s.plain!.some((x) => x === 0));
});

test("an assembly: a rigid block on the end of a bar swings with the inertia of its shape", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  const bar = block(L, W, H);
  const tipBlock = block(20, W, H);
  const far = faceAt(tipBlock.faces, 0, 20, 1);
  const { parts, places } = asmParts([
    { name: "Bar", b: bar, faces: [faceAt(bar.faces, 0, 0, -1)], part: STEEL_PART },
    { name: "Weight", b: tipBlock, faces: [far], part: { role: "rigid", mass: 10 } },
  ]);
  const r = await feAsmSolve(
    {
      parts,
      placements: [
        { name: "Bar", part: 0, pos: [0, 0, 0], quat: ID },
        { name: "Weight", part: 1, pos: [L, 0, 0], quat: ID },
      ],
      gap: 0.02,
      gravity: null,
      fixed: [{ at: 0, face: places[0][0] }],
      loads: [],
      probes: [[{ at: 1, face: places[1][0] }]],
      modes: 3,
    },
    meshWithGmsh,
  );
  assert.equal(r.mech, null);
  const modes = r.modes!.modes;
  // 10 kg, 20 mm long and 10 mm high, its center 10 mm past the end of the bar; the bar's own 0.3 kg lowers the
  // frequency by ≈ 0.4%.
  const m = 0.01;
  const J = (m * (20 * 20 + 10 * 10)) / 12;
  const f = tipFrequency(m, J, 10);
  assert.ok(Math.abs(modes[0].frequency / f - 1) < 0.015, `${modes[0].frequency} vs ${f}`);
  // The probe on the block's far face moves with the block; the largest motion is 1 µm, at the block.
  const p = modes[0].probes[0];
  assert.ok(Math.abs(p.displacement[2]) > 0.9e-3 && Math.hypot(...p.displacement) <= 1e-3 + 1e-12, `probe ${p.displacement}`);
  // The display holds each mode, the block's facets moved with the body.
  assert.equal(r.surface.modes!.length, 3);
  const u = r.surface.modes![0];
  let top = 0;
  for (let v = 0; v < u.length; v += 3) top = Math.max(top, Math.hypot(u[v], u[v + 1], u[v + 2]));
  assert.ok(Math.abs(top - 1e-3) < 1e-9, `largest motion ${top}`);
});

test("an assembly: a rubber block under the end of a bar, with nothing below it, joins the bar to the ground", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  const bar = block(L, W, H);
  const pad = block(20, W, H);
  const { parts, places } = asmParts([
    { name: "Bar", b: bar, faces: [faceAt(bar.faces, 0, 0, -1), faceAt(bar.faces, 0, L, 1)], part: STEEL_PART },
    { name: "Pad", b: pad, faces: [], part: { role: "spring", axial: 500, shear: 50 } },
  ]);
  const F = 100;
  const study: AsmStudy = {
    parts,
    placements: [
      { name: "Bar", part: 0, pos: [0, 0, 0], quat: ID },
      { name: "Pad", part: 1, pos: [L - 20, 0, -H], quat: ID },
    ],
    gap: 0.02,
    gravity: null,
    fixed: [{ at: 0, face: places[0][0] }],
    loads: [{ faces: [{ at: 0, face: places[0][1] }], force: [0, 0, -F] }],
    probes: [[{ at: 0, face: places[0][1] }]],
  };
  const r = await feAsmSolve(study, meshWithGmsh);
  assert.equal(r.springs.length, 1);
  assert.ok(r.springs[0].ground);
  assert.ok(Math.abs(r.springs[0].length - H) < 1e-6, `length ${r.springs[0].length}`);
  // The spring pushes up at the center of the pad (x = 190) by its stiffness times the drop there; the end of the bar
  // then drops as a cantilever under the two forces.
  const drop = -r.mech!.rigid[0].displacement[2];
  const Fs = 500 * drop;
  const a = L - 10;
  const tip = timoshenko(F) - Fs * ((a * a * (3 * L - a)) / (6 * E * I) + a / (KAPPA * G * W * H));
  const got = -r.mech!.probes[0].displacement[2];
  assert.ok(Math.abs(got / tip - 1) < 0.03, `tip ${got} vs ${tip}`);
  balanced(r.mech!, F);
});

test("an assembly: heat crosses an aluminum bar and a steel bar bonded end to end", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  const bar = block(100, 10, 10);
  const ends = [faceAt(bar.faces, 0, 0, -1), faceAt(bar.faces, 0, 100, 1)];
  const al = { ...STEEL_PART, conductivity: 167 };
  const got = feAsmInput([{ key: "a", name: "Bar", faces: ends }], () => bar.body);
  const parts: AsmPartStudy[] = [
    { key: "a", name: "Aluminum bar", brep: got[0].brep, ...al },
    { key: "b", name: "Steel bar", brep: got[0].brep, ...STEEL_PART },
  ];
  const [x0, x1] = got[0].places;
  const P = 5;
  const r = await feAsmSolve(
    {
      parts,
      placements: [
        { name: "Aluminum bar", part: 0, pos: [0, 0, 0], quat: ID },
        { name: "Steel bar", part: 1, pos: [100, 0, 0], quat: ID },
      ],
      gap: 0.02,
      gravity: null,
      fixed: [],
      loads: [],
      probes: [[{ at: 1, face: x1 }]],
      heat: { ref: 20, temps: [{ faces: [{ at: 0, face: x0 }], T: 20 }], heats: [{ faces: [{ at: 1, face: x1 }], power: P }], cools: [] },
    },
    meshWithGmsh,
  );
  assert.equal(r.mech, null);
  const end = 20 + (P * 0.1) / (167 * 1e-4) + (P * 0.1) / (51.9 * 1e-4);
  assert.ok(Math.abs(r.heat!.probes[0] - end) < 1e-3 * (end - 20), `end ${r.heat!.probes[0]} vs ${end}`);
});
