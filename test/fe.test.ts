// Analysis by finite elements: the elements, the solver and the reading of gmsh's mesh, checked against beam theory.
// The test through gmsh is skipped where gmsh is not installed.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { R } from "../src/kernel/index.ts";
import { Engine } from "../src/engine.ts";
import type { Feature } from "../src/model.ts";
import { readMsh, rigidFit, solveFE } from "../src/fe.ts";
import type { FEMesh } from "../src/fe.ts";
import { feInput, feSolve } from "../src/fekernel.ts";
import { findGmsh, meshWithGmsh } from "../src/gmsh.ts";
import { rampColor } from "../src/feui.ts";
import type { V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

/**
 * A structured mesh of quadratic tetrahedra on the box [0, L] × [0, W] × [0, H]: each cell is cut into Kuhn's six
 * tetrahedra. Boundary triangles carry the side they lie on: 1 x = 0, 2 x = L, 3 y = 0, 4 y = W, 5 z = 0, 6 z = H.
 */
function boxMesh(L: number, W: number, H: number, nx: number, ny: number, nz: number): FEMesh {
  const pts: number[] = [];
  const id = (i: number, j: number, k: number) => (k * (ny + 1) + j) * (nx + 1) + i;
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) pts.push((i * L) / nx, (j * W) / ny, (k * H) / nz);
  const P = (n: number) => [pts[n * 3], pts[n * 3 + 1], pts[n * 3 + 2]];
  const corners: number[][] = [];
  const paths = [[1, 2, 4], [1, 4, 2], [2, 1, 4], [2, 4, 1], [4, 1, 2], [4, 2, 1]];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        for (const path of paths) {
          let b = 0;
          const vs = [0];
          for (const s of path) vs.push((b |= s));
          const v = vs.map((m) => id(i + (m & 1), j + ((m >> 1) & 1), k + ((m >> 2) & 1)));
          const [a, p1, p2, p3] = v.map(P);
          const u = [p1, p2, p3].map((q) => q.map((x, t) => x - a[t]));
          const det = u[0][0] * (u[1][1] * u[2][2] - u[1][2] * u[2][1]) - u[0][1] * (u[1][0] * u[2][2] - u[1][2] * u[2][0]) + u[0][2] * (u[1][0] * u[2][1] - u[1][1] * u[2][0]);
          if (det < 0) [v[1], v[2]] = [v[2], v[1]];
          corners.push(v);
        }
  const mids = new Map<string, number>();
  const mid = (a: number, b: number) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    let m = mids.get(key);
    if (m === undefined) {
      m = pts.length / 3;
      for (let t = 0; t < 3; t++) pts.push((pts[a * 3 + t] + pts[b * 3 + t]) / 2);
      mids.set(key, m);
    }
    return m;
  };
  const E = [[0, 1], [1, 2], [0, 2], [0, 3], [2, 3], [1, 3]];
  const tets: number[] = [];
  for (const v of corners) tets.push(...v, ...E.map(([a, b]) => mid(v[a], v[b])));
  const faces = new Map<string, { tri: number[]; count: number }>();
  for (const v of corners)
    for (const f of [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]]) {
      const tri = f.map((x) => v[x]);
      const key = [...tri].sort((a, b) => a - b).join(",");
      const o = faces.get(key);
      if (o) o.count++;
      else faces.set(key, { tri, count: 1 });
    }
  const tris: number[] = [];
  const surf: number[] = [];
  const on = (q: number[][], c: number, x: number) => q.every((p) => Math.abs(p[c] - x) < 1e-9);
  for (const { tri, count } of faces.values()) {
    if (count !== 1) continue;
    const q = tri.map(P);
    const s = on(q, 0, 0) ? 1 : on(q, 0, L) ? 2 : on(q, 1, 0) ? 3 : on(q, 1, W) ? 4 : on(q, 2, 0) ? 5 : 6;
    tris.push(...tri, mid(tri[0], tri[1]), mid(tri[1], tri[2]), mid(tri[2], tri[0]));
    surf.push(s);
  }
  return { nodes: Float64Array.from(pts), tets: Int32Array.from(tets), tris: Int32Array.from(tris), triSurface: Int32Array.from(surf) };
}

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
  const beam = (F * L ** 3) / (3 * E * I) + (F * L) / (KAPPA * G * W * H);
  const tip = -r.probes[0].displacement[2];
  assert.ok(Math.abs(tip / beam - 1) < 0.015, `tip ${tip} vs ${beam}`);
  assert.ok(Math.abs(r.reaction[2] - F) < 1e-6 * F);
  assert.equal(r.size, 4);
  assert.equal(r.surface.indices.length % 3, 0);
  assert.equal(r.surface.displacement.length, r.surface.positions.length);
});
