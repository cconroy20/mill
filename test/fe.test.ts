// Analysis by finite elements: the elements, the solver and the reading of gmsh's mesh, checked against beam theory.
// The test through gmsh is skipped where gmsh is not installed.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { R } from "../src/kernel/index.ts";
import { Engine } from "../src/engine.ts";
import type { Feature } from "../src/model.ts";
import { MODE_SCALE, readMsh, rigidFit, solveFE, solveModes, TET_RULE5 } from "../src/fe.ts";
import { symmetricEigen } from "../src/feeigen.ts";
import { solveHeat } from "../src/feheat.ts";
import { boxMesh } from "./femesh.ts";
import { feInput, feSolve } from "../src/fekernel.ts";
import { findGmsh, meshWithGmsh } from "../src/gmsh.ts";
import { rampColor } from "../src/feui.ts";
import type { V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

// A steel cantilever 200 × 20 × 10 mm, held at x = 0.
const [L, W, H] = [200, 20, 10];
const E = 200e3;
const nu = 0.3;
const I = (W * H ** 3) / 12;
const G = E / (2 * (1 + nu));
const KAPPA = 5 / 6;

test("the tip of a cantilever under an end load moves as Timoshenko's beam theory gives", () => {
  const F = 100;
  const r = solveFE(boxMesh(L, W, H, 40, 4, 2), { E, nu, density: 7.85, gravity: null, fixed: [1], loads: [{ surfaces: [2], force: [0, 0, -F] }], probes: [[2]] });
  const beam = (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * G * W * H);
  const tip = -r.probes[0].displacement[2];
  assert.ok(Math.abs(tip / beam - 1) < 0.015, `tip ${tip} vs ${beam}`);
  // The end turns by F L² / 2EI about y (plus a small part from the shear and the end effects).
  const slope = (F * L * L) / (2 * E * I);
  assert.ok(Math.abs(r.probes[0].rotation[1] / slope - 1) < 0.02, `slope ${r.probes[0].rotation[1]} vs ${slope}`);
  // The supports carry the load.
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(r.reaction[c] + r.load[c]) < 1e-6 * F, `balance ${r.reaction} ${r.load}`);
  assert.ok(Math.abs(r.load[2] + F) < 1e-9);
  assert.ok(r.iterations < 200, `${r.iterations} steps`);
  assert.ok(r.maxDisplacement.value >= tip);
});

test("a cantilever sags under its own weight as beam theory gives, and the supports carry its weight", () => {
  const rho = 7.85;
  const g: V3 = [0, 0, -9810];
  const r = solveFE(boxMesh(L, W, H, 40, 4, 2), { E, nu, density: rho, gravity: g, fixed: [1], loads: [], probes: [[2]] });
  const q = rho * 1e-9 * 9810 * W * H; // N/mm
  const beam = (q * L ** 4) / (8 * E * I) + (q * L * L) / (2 * KAPPA * G * W * H);
  const tip = -r.probes[0].displacement[2];
  assert.ok(Math.abs(tip / beam - 1) < 0.02, `tip ${tip} vs ${beam}`);
  assert.ok(Math.abs(r.mass - rho * L * W * H * 1e-6) < 1e-9, `mass ${r.mass}`);
  assert.ok(Math.abs(r.reaction[2] - q * L) < 1e-6 * q * L, `reaction ${r.reaction[2]} vs ${q * L}`);
});

test("the rule of the mass integrates polynomials of degree 5 exactly over the tetrahedron", () => {
  const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1));
  assert.equal(TET_RULE5.length, 14);
  for (let deg = 0; deg <= 5; deg++)
    for (let a = 0; a <= deg; a++)
      for (let b = 0; a + b <= deg; b++) {
        const c = deg - a - b;
        const exact = (fact(a) * fact(b) * fact(c)) / fact(deg + 3);
        const q = TET_RULE5.reduce((sum, { p, w }) => sum + w * p[0] ** a * p[1] ** b * p[2] ** c, 0);
        assert.ok(Math.abs(q / exact - 1) < 1e-12, `x^${a} y^${b} z^${c}: ${q} vs ${exact}`);
      }
});

test("the eigenvalues of a small symmetric matrix by Jacobi rotations", () => {
  const A = Float64Array.from([4, 1, 2, 1, 3, 0, 2, 0, 5]);
  const { values, vectors } = symmetricEigen(A, 3);
  for (let k = 0; k < 3; k++) {
    const v = [0, 1, 2].map((i) => vectors[i * 3 + k]);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(A[i * 3] * v[0] + A[i * 3 + 1] * v[1] + A[i * 3 + 2] * v[2] - values[k] * v[i]) < 1e-12);
  }
  assert.ok(values[0] <= values[1] && values[1] <= values[2]);
  assert.ok(Math.abs(values[0] + values[1] + values[2] - 12) < 1e-12, "the trace");
});

test("a cantilever vibrates at the frequencies of beam theory, and its first mode moves 61% of its mass", () => {
  const rho = 7.85;
  const r = solveModes(boxMesh(L, W, H, 40, 4, 2), { E, nu, density: rho, gravity: null, fixed: [1], loads: [], probes: [[2]] }, 4);
  // Euler–Bernoulli: f = (β L)² / 2π √(E I / ρ A L⁴), β L = 1.8751 and 4.6941; across the width the stiffness is 4 times.
  const f1 = (1.8751 ** 2 / (2 * Math.PI)) * Math.sqrt((E * I) / (rho * 1e-9 * W * H * L ** 4));
  const f = r.modes.map((m) => m.frequency);
  assert.ok(r.converged, "the modes converged");
  assert.ok(Math.abs(f[0] / f1 - 1) < 0.01, `first ${f[0]} vs ${f1}`);
  assert.ok(Math.abs(f[1] / (2 * f1) - 1) < 0.015, `across ${f[1]} vs ${2 * f1}`);
  // The second bending mode, less a little for the shear and the turning of the sections (Timoshenko).
  const f3 = f1 * (4.6941 / 1.8751) ** 2;
  assert.ok(f[2] < f3 && f[2] > 0.97 * f3, `second bending ${f[2]} vs ${f3}`);
  // The effective mass: 61.3% of a cantilever in its first mode, along the motion only.
  assert.ok(Math.abs(r.modes[0].share[2] - 0.613) < 0.01, `share ${r.modes[0].share}`);
  assert.ok(r.modes[0].share[0] < 1e-6 && r.modes[0].share[1] < 1e-6);
  assert.ok(Math.abs(r.modes[1].share[1] - 0.613) < 0.01, `share ${r.modes[1].share}`);
  const sum = [0, 1, 2].map((c) => r.modes.reduce((x, m) => x + m.share[c], 0));
  assert.ok(sum.every((x) => x <= 1 + 1e-9), `sum of the shares ${sum}`);
  // The shapes are scaled to the largest motion: the free end moves that much in the first mode.
  assert.ok(Math.abs(Math.hypot(...r.modes[0].probes[0].displacement) - MODE_SCALE) < 0.02 * MODE_SCALE);
  assert.equal(r.surface.modes!.length, 4);
  assert.ok(Math.abs(r.mass - rho * L * W * H * 1e-6) < 1e-9);
});

test("a rigid motion is recovered exactly from the motion of points", () => {
  const d: V3 = [0.01, -0.02, 0.005];
  const th: V3 = [1e-5, -2e-5, 3e-5];
  const pts: { p: V3; d: V3; w: number }[] = [];
  for (const p of [[0, 0, 0], [10, 0, 0], [0, 7, 0], [3, 4, 9], [-5, 2, 1]] as V3[]) {
    const c: V3 = [th[1] * p[2] - th[2] * p[1], th[2] * p[0] - th[0] * p[2], th[0] * p[1] - th[1] * p[0]];
    pts.push({ p, d: [d[0] + c[0], d[1] + c[1], d[2] + c[2]], w: 1 });
  }
  const f = rigidFit(pts);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(f.rotation[k] - th[k]) < 1e-12, `rotation ${f.rotation}`);
  // The displacement is that of the weighted center of the points.
  const c = f.center;
  const at = [d[0] + th[1] * c[2] - th[2] * c[1], d[1] + th[2] * c[0] - th[0] * c[2], d[2] + th[0] * c[1] - th[1] * c[0]];
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(f.displacement[k] - at[k]) < 1e-12, `displacement ${f.displacement}`);
  assert.ok(f.residual < 1e-12);
});

test("a study with no face held is refused", () => {
  assert.throws(() => solveFE(boxMesh(L, W, H, 4, 1, 1), { E, nu, density: 1, gravity: null, fixed: [], loads: [{ surfaces: [2], force: [0, 0, -1] }], probes: [] }), /no face is held/);
});

test("readMsh takes second-order tetrahedra and refuses first-order ones", () => {
  const msh = (type: number, nodes: number) => {
    const pts = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0, 0], [0.5, 0.5, 0], [0, 0.5, 0], [0, 0, 0.5], [0, 0.5, 0.5], [0.5, 0, 0.5]];
    return ["$MeshFormat", "2.2 0 8", "$EndMeshFormat", "$Nodes", String(nodes), ...pts.slice(0, nodes).map((p, i) => `${i + 1} ${p.join(" ")}`), "$EndNodes", "$Elements", "1", `1 ${type} 2 1 1 ${Array.from({ length: nodes }, (_, i) => i + 1).join(" ")}`, "$EndElements", ""].join("\n");
  };
  const m = readMsh(msh(11, 10));
  assert.equal(m.tets.length, 10);
  assert.equal(m.nodes.length, 30);
  assert.throws(() => readMsh(msh(4, 4)), /first-order|second-order/i);
});

test("the color map of the results rises in lightness from end to end", () => {
  const lstar = ([r, g, b]: [number, number, number]) => {
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
  };
  let last = -1;
  for (let i = 0; i <= 100; i++) {
    const l = lstar(rampColor(i / 100));
    assert.ok(l > last, `L* ${l} at ${i / 100}`);
    last = l;
  }
});

// An aluminum bar 200 × 10 × 10 mm for the heat tests.
const AL = { k: 167, E: 68.9e3, nu: 0.33, alpha: 23.6e-6 };
const bar = () => boxMesh(L, 10, 10, 40, 2, 2);

test("heat put into one end of a bar crosses the bar as Fourier's law gives", () => {
  const P = 5;
  const r = solveHeat(bar(), { conductivity: AL.k, fixed: [{ surfaces: [1], T: 20 }], heat: [{ surfaces: [2], power: P }], cooled: [], probes: [[2]] });
  const end = 20 + (P * (L / 1000)) / (AL.k * 1e-4);
  assert.ok(Math.abs(r.probes[0] - end) < 1e-6 * end, `end ${r.probes[0]} vs ${end}`);
  assert.ok(Math.abs(r.max.value - end) < 1e-6 * end);
  assert.ok(Math.abs(r.heatOutFixed[0] - P) < 1e-6 * P, `heat out ${r.heatOutFixed[0]}`);
});

test("a bar cooled along its sides falls off in temperature as the fin equation gives", () => {
  const [T0, air, h] = [100, 20, 10];
  const r = solveHeat(bar(), { conductivity: AL.k, fixed: [{ surfaces: [1], T: T0 }], heat: [], cooled: [{ surfaces: [3, 4, 5, 6], h, T: air }], probes: [[2]] });
  // The fin with an insulated tip: θ(L)/θ(0) = 1/cosh(mL), heat through the base √(hPkA) θ(0) tanh(mL), in SI units.
  const [P, A] = [0.04, 1e-4];
  const m = Math.sqrt((h * P) / (AL.k * A));
  const tip = air + (T0 - air) / Math.cosh(m * (L / 1000));
  const q = Math.sqrt(h * P * AL.k * A) * (T0 - air) * Math.tanh(m * (L / 1000));
  assert.ok(Math.abs(r.probes[0] - tip) < 0.002 * (T0 - air), `tip ${r.probes[0]} vs ${tip}`);
  assert.ok(Math.abs(-r.heatOutFixed[0] - q) < 0.003 * q, `base ${-r.heatOutFixed[0]} vs ${q}`);
  // The heat that enters at the base leaves through the sides.
  assert.ok(Math.abs(r.heatOutFixed[0] + r.heatOutCooled[0]) < 1e-6 * q, `balance ${r.heatOutFixed[0]} ${r.heatOutCooled[0]}`);
});

test("a bar held at one end and warmed evenly grows by α ΔT L", () => {
  const mesh = bar();
  const heat = solveHeat(mesh, { conductivity: AL.k, fixed: [{ surfaces: [1], T: 30 }], heat: [], cooled: [], probes: [] });
  const r = solveFE(mesh, { E: AL.E, nu: AL.nu, density: 2.7, gravity: null, fixed: [1], loads: [], probes: [[2]], thermal: { T: heat.T, alpha: AL.alpha, ref: 20 } });
  const grow = AL.alpha * 10 * L;
  assert.ok(Math.abs(r.probes[0].displacement[0] / grow - 1) < 0.01, `growth ${r.probes[0].displacement[0]} vs ${grow}`);
  // A free expansion is not resisted: the supports carry no net force (the thermal stress across the bar is ~5 kN),
  // down to the solver's relative residual of 1e-6 of that force.
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(r.reaction[c]) < 5e-3, `reaction ${r.reaction}`);
});

test("a bar warmer on top than below bends as a free beam with curvature α ΔT / H", () => {
  const H10 = 10;
  const mesh = bar();
  const heat = solveHeat(mesh, { conductivity: AL.k, fixed: [{ surfaces: [5], T: 15 }, { surfaces: [6], T: 25 }], heat: [], cooled: [], probes: [] });
  const r = solveFE(mesh, { E: AL.E, nu: AL.nu, density: 2.7, gravity: null, fixed: [1], loads: [], probes: [[2]], thermal: { T: heat.T, alpha: AL.alpha, ref: 20 } });
  // The warmer top grows, so the tip turns down.
  const tip = -(AL.alpha * 10 * L * L) / (2 * H10);
  assert.ok(Math.abs(r.probes[0].displacement[2] / tip - 1) < 0.02, `tip ${r.probes[0].displacement[2]} vs ${tip}`);
  // The end turns by κ L about y.
  const turn = (AL.alpha * 10 * L) / H10;
  assert.ok(Math.abs(r.probes[0].rotation[1] / turn - 1) < 0.02, `turn ${r.probes[0].rotation[1]} vs ${turn}`);
});

test("a bar through gmsh: the faces are found in the mesh and the tip moves as beam theory gives", async (t) => {
  if (!(await findGmsh())) return t.skip("gmsh is not installed");
  // A bar drawn and extruded as in the app: x from 0 to L, y from 0 to W, z from 0 to H.
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: L / 2, y: W / 2, w: L, h: W }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: H, op: "add" },
  ];
  const eng = new Engine();
  const built = eng.rebuild(feats);
  assert.deepEqual(built.errors, {});
  const body = eng.shownBody;
  const center = (f: any) => {
    const b = f.boundingBox.bounds;
    return b[0].map((x: number, i: number) => (x + b[1][i]) / 2);
  };
  // The faces keep their order through the BREP text.
  assert.deepEqual(R.deserializeShape(body.serialize()).faces.map(center), body.faces.map(center));
  const end = (x: number) => built.faces.find((f) => f.planar && Math.abs(f.c[0] - x) < 1e-6 && Math.abs(Math.abs(f.n[0]) - 1) < 1e-9)!.id;
  const { brep, places } = feInput(body, [end(0), end(L)]);
  const F = 100;
  const r = await feSolve({ brep, size: 4, E, nu, density: 7.85, gravity: null, fixed: [places[0]], loads: [{ faces: [places[1]], force: [0, 0, -F] }], probes: [[places[1]]] }, meshWithGmsh);
  const m = r.mech!;
  const beam = (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * G * W * H);
  const tip = -m.probes[0].displacement[2];
  assert.ok(Math.abs(tip / beam - 1) < 0.015, `tip ${tip} vs ${beam}`);
  assert.ok(Math.abs(m.reaction[2] - F) < 1e-6 * F);
  assert.equal(r.size, 4);
  assert.equal(r.heat, null);
  assert.equal(r.surface.indices.length % 3, 0);
  assert.equal(r.surface.displacement!.length, r.surface.positions.length);

  // The same bar as a fin: one end at 100 °C, the other faces cooled by air at 20 °C (the tip too).
  const k = 51.9;
  const h = 10;
  const fin = await feSolve(
    { brep, size: 4, E, nu, density: 7.85, gravity: null, fixed: [], loads: [], probes: [[places[1]]], heat: { conductivity: k, expansion: 12, ref: 20, temps: [{ faces: [places[0]], T: 100 }], heats: [], cools: [], coolRest: { h, T: 20 } } },
    meshWithGmsh,
  );
  assert.equal(fin.mech, null);
  const mL = Math.sqrt((h * 2 * (W + H) * 1e-3) / (k * W * H * 1e-6)) * (L / 1000);
  const hmk = (h * (L / 1000)) / (k * mL); // h / (m k)
  const finTip = 20 + 80 / (Math.cosh(mL) + hmk * Math.sinh(mL));
  assert.ok(Math.abs(fin.heat!.probes[0] - finTip) < 0.005 * 80, `fin tip ${fin.heat!.probes[0]} vs ${finTip}`);
  assert.ok(Math.abs(fin.heat!.heatOutFixed[0] + fin.heat!.heatOutCooled[0]) < 1e-6, "the heat balances");
  assert.equal(fin.surface.temperature!.length, fin.surface.positions.length / 3);
});
