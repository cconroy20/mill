// The finite-element analysis on the kernel side (kernelhost.ts): the solid as a BREP file for gmsh, the faces picked
// in the window found among the surfaces of gmsh's mesh, and the solution: the temperature (feheat.ts), then the
// displacement and the stress (fe.ts).
//
// The window knows a face by the id of the face in the solid it shows; the study runs on a kernel of its own, which
// reads the solid back from the BREP file. Writing and reading a BREP keeps the order of the faces, so a face travels
// as its place in the solid's list of faces. Gmsh numbers the faces in its own way: a surface of the mesh belongs to a
// face when points inside its triangles lie on the face.
import { K, R } from "./kernel/index.ts";
import { boundaryForDisplay, MODE_SCALE, readMsh, solveFE, solveModes } from "./fe.ts";
import type { DisplaySurface, FEMesh, FEResult, ModesResult, ProbeResult } from "./fe.ts";
import { meshInertia } from "./massprops.ts";
import { solveHeat } from "./feheat.ts";
import { setThreads } from "./fepool.ts";
import type { HeatResult } from "./feheat.ts";
import { bondParts, boundaryOf, boxesMeet, boxOfPoints, nearSurface, nodeParts, patchOf } from "./fecontact.ts";
import type { Box } from "./fecontact.ts";
import type { RigidBody, Spring, Tie } from "./felinks.ts";
import { faceMeta } from "./engine.ts";
import type { FaceMeta } from "./engine.ts";
import { placed } from "./asmkernel.ts";
import { rotate } from "./assembly.ts";
import type { Quat } from "./assembly.ts";
import type { V3 } from "./model.ts";

/** Settings of the solvers from the advanced section of the panel; each one absent takes its default. */
export interface SolverOptions {
  /** The relative residual at which the solve of loads stops (default 1e-6, fe.ts). */
  tol?: number;
  /** The most steps of the solve of loads or heat (default 2000). */
  maxSteps?: number;
  /** The residual at which the modes stop (default MODES_TOL, fe.ts). */
  modesTol?: number;
  /** The most steps of the eigen-solver (default 400, feeigen.ts). */
  modesSteps?: number;
  /** The threads of the solvers, the main thread included (default: one per core, fepool.ts). */
  threads?: number;
  /** The memory limit of the study's process, GB (default: a third of the memory, 4 to 12 GB; electron/main.cjs). */
  memoryGB?: number;
}

/** A study as the window gives it, the faces by their place in the solid's list of faces. */
export interface FEStudy {
  brep: string;
  /** The largest element, mm. */
  size: number;
  /** Young's modulus, MPa. */
  E: number;
  nu: number;
  /** g/cm³. */
  density: number;
  /** The acceleration of gravity, mm/s², or null for none. */
  gravity: V3 | null;
  fixed: number[];
  loads: { faces: number[]; force: V3 }[];
  probes: number[][];
  /** The heat study, or null for none. With held faces, the temperature also strains the part. */
  heat?: HeatStudy | null;
  /** A study of the modes: the number of the lowest modes to find. Loads, gravity and heat then play no part. */
  modes?: number;
  solver?: SolverOptions;
}

export interface HeatStudy {
  /** W/(m·K). */
  conductivity: number;
  /** Linear thermal expansion, 1e-6 per kelvin. */
  expansion: number;
  /** The temperature at which the part has its drawn shape, °C. */
  ref: number;
  temps: { faces: number[]; T: number }[];
  /** Heat into faces, W. */
  heats: { faces: number[]; power: number }[];
  /** Faces cooled by air at T (°C) with the film coefficient h, W/(m²·K). */
  cools: { faces: number[]; h: number; T: number }[];
  /** The film on the faces that the heat study names nowhere, or null for none (those faces then pass no heat). */
  coolRest?: { h: number; T: number } | null;
}

/** The results of a study: the elastic part, the heat part or the modes (any can be absent) and the boundary for display. */
export interface StudyResult {
  /** The largest element, mm. */
  size: number;
  nodes: number;
  elements: number;
  mech: Omit<FEResult, "surface"> | null;
  heat: HeatResult | null;
  modes?: Omit<ModesResult, "surface"> | null;
  surface: DisplaySurface;
}

/** A program that meshes the solid of a BREP file, with elements of `size` mm down to `min` mm: gmsh in the desktop app (gmsh.ts). */
export type Mesher = (brep: string, size: number, opts?: { min?: number }) => Promise<string>;

/**
 * The smallest element in an assembly, as a share of the largest (a fiftieth for one part, gmsh.ts). Small holes and
 * fillets are meshed coarsely. The stiffness of the parts hardly changes: the lens tilts of a camera hub changed by
 * 1% with half the nodes. A convention of this program.
 */
const ASM_MIN_SHARE = 1 / 5;

/** The solid as a BREP file, and the place of each face id in the solid's list of faces. */
export function feInput(body: any, faceIds: number[]): { brep: string; places: number[] } {
  if (!body) throw new Error("There is no solid to analyze");
  const faces: any[] = body.faces;
  const places = faceIds.map((id) => {
    const at = faces.findIndex((f) => f.hashCode === id);
    if (at < 0) throw new Error("A picked face is no longer part of the solid");
    return at;
  });
  return { brep: body.serialize(), places };
}

/** A point inside each of a few triangles of each surface: the middle of the curved triangle. */
function samples(mesh: FEMesh): Map<number, V3[]> {
  const bySurface = new Map<number, number[]>();
  mesh.triSurface.forEach((s, t) => {
    let list = bySurface.get(s);
    if (!list) bySurface.set(s, (list = []));
    list.push(t);
  });
  const out = new Map<number, V3[]>();
  for (const [s, tris] of bySurface) {
    const pick = [...new Set([tris[0], tris[tris.length >> 1], tris[tris.length - 1]])];
    out.set(
      s,
      pick.map((t) => {
        // The quadratic triangle at its middle: -1/9 of each corner and 4/9 of each edge node.
        const p: V3 = [0, 0, 0];
        for (let k = 0; k < 6; k++) {
          const w = k < 3 ? -1 / 9 : 4 / 9;
          const v = mesh.tris[t * 6 + k] * 3;
          for (let c = 0; c < 3; c++) p[c] += w * mesh.nodes[v + c];
        }
        return p;
      }),
    );
  }
  return out;
}

/** The surfaces of the mesh on each face, by the face's place. A face with no surface is an error. */
export function surfacesOfFaces(body: any, places: number[], mesh: FEMesh, tol: number): Map<number, number[]> {
  const faces: any[] = body.faces;
  const pts = samples(mesh);
  const out = new Map<number, number[]>();
  for (const place of new Set(places)) {
    const face = faces[place];
    if (!face) throw new Error(`The solid has no face ${place + 1}`);
    const [lo, hi] = face.boundingBox.bounds as [V3, V3];
    const inBox = (p: V3) => p.every((x, c) => x >= lo[c] - tol && x <= hi[c] + tol);
    const found: number[] = [];
    for (const [s, ps] of pts) {
      if (!ps.every(inBox)) continue;
      const on = ps.every((p) => {
        const v = K.vertex(p);
        const d = K.distance(face, v);
        v.delete?.();
        return d !== null && d.distance < tol;
      });
      if (on) found.push(s);
    }
    if (!found.length) throw new Error("A picked face was not found in the mesh");
    out.set(place, found);
  }
  return out;
}

/** The stage of a study as the window hears of it: mesh, join, assemble, prepare, heat, solve or modes, with the step of the solver and its residual. */
export interface StudyProgress {
  stage: string;
  step?: number;
  residual?: number;
}

/** The settings of the solvers in the form of the setups of fe.ts, the absent ones left out. */
function solverSetup(o: SolverOptions | undefined): { tol?: number; maxSteps?: number; modesTol?: number; modesSteps?: number } {
  const out: { tol?: number; maxSteps?: number; modesTol?: number; modesSteps?: number } = {};
  if (o?.tol! > 0) out.tol = o!.tol;
  if (o?.maxSteps! >= 1) out.maxSteps = Math.round(o!.maxSteps!);
  if (o?.modesTol! > 0) out.modesTol = o!.modesTol;
  if (o?.modesSteps! >= 1) out.modesSteps = Math.round(o!.modesSteps!);
  return out;
}

/** Mesh the solid of the study and solve. */
export async function feSolve(study: FEStudy, mesher: Mesher, onStep?: (what: string, k?: number, rel?: number) => void): Promise<StudyResult> {
  setThreads(study.solver?.threads);
  const solver = solverSetup(study.solver);
  onStep?.("mesh");
  const body = R.deserializeShape(study.brep);
  try {
    const mesh = readMsh(await mesher(study.brep, study.size));
    const hs = study.heat;
    const thermalFaces = hs ? [...hs.temps.flatMap((t) => t.faces), ...hs.heats.flatMap((h) => h.faces), ...hs.cools.flatMap((c) => c.faces)] : [];
    const places = [...study.fixed, ...study.loads.flatMap((l) => l.faces), ...study.probes.flat(), ...thermalFaces];
    const map = surfacesOfFaces(body, places, mesh, Math.max(1e-4, 0.02 * study.size));
    const of = (faces: number[]) => [...new Set(faces.flatMap((f) => map.get(f)!))];
    const probes = study.probes.map(of);
    if (study.modes) {
      if (!study.fixed.length) throw new Error("Hold a face: the modes are those of the held part");
      const r = solveModes(mesh, { E: study.E, nu: study.nu, density: study.density, gravity: null, fixed: of(study.fixed), loads: [], probes, ...solver }, study.modes, (what, k, rel) => onStep?.(what, k, rel));
      const { surface, ...rest } = r;
      return { size: study.size, nodes: r.nodes, elements: r.elements, mech: null, heat: null, modes: rest, surface };
    }
    let heat: (HeatResult & { T: Float64Array }) | null = null;
    if (hs && (thermalFaces.length || hs.coolRest)) {
      const cooled = hs.cools.map((c) => ({ surfaces: of(c.faces), h: c.h, T: c.T }));
      if (hs.coolRest) {
        const named = new Set(of(thermalFaces));
        const rest = [...new Set(mesh.triSurface)].filter((s) => !named.has(s));
        if (rest.length) cooled.push({ surfaces: rest, h: hs.coolRest.h, T: hs.coolRest.T });
      }
      heat = solveHeat(
        mesh,
        { conductivity: hs.conductivity, fixed: hs.temps.map((t) => ({ surfaces: of(t.faces), T: t.T })), heat: hs.heats.map((h) => ({ surfaces: of(h.faces), power: h.power })), cooled, probes, maxSteps: solver.maxSteps },
        (what, k, rel) => onStep?.(what, k, rel),
      );
    }
    let mech: FEResult | null = null;
    if (study.fixed.length) {
      mech = solveFE(
        mesh,
        {
          E: study.E,
          nu: study.nu,
          density: study.density,
          gravity: study.gravity,
          fixed: of(study.fixed),
          loads: study.loads.map((l) => ({ surfaces: of(l.faces), force: l.force })),
          probes,
          thermal: heat && hs ? { T: heat.T, alpha: hs.expansion * 1e-6, ref: hs.ref } : undefined,
          ...solver,
        },
        (what, k, rel) => onStep?.(what, k, rel),
      );
    }
    if (!mech && !heat) throw new Error("Nothing to solve: hold a face, or give faces a temperature, heat or cooling");
    const surface = mech ? mech.surface : boundaryForDisplay(mesh, null, null, heat!.T);
    let mechOut: Omit<FEResult, "surface"> | null = null;
    if (mech) {
      const { surface: _s, ...rest } = mech;
      mechOut = rest;
    }
    let heatOut: HeatResult | null = null;
    if (heat) {
      const { T: _T, ...rest } = heat;
      heatOut = rest;
    }
    return { size: study.size, nodes: mesh.nodes.length / 3, elements: mesh.tets.length / 10, mech: mechOut, heat: heatOut, surface };
  } finally {
    body.delete?.();
  }
}

// ---------- assemblies ----------
//
// A study of placed parts. Each part has a role: elastic (meshed by gmsh; touching elastic parts are bonded where they
// touch), rigid (a body that moves as a whole, carrying the nodes of the elastic parts it touches; rigid parts that
// touch move as one), or a spring (a joint between the parts on its two sides, such as a rubber mount; with one side
// only, a joint to the ground). A part left out of the study is not sent. Each part is meshed once, in its own axes,
// and the mesh is placed for each placement of the part.

export type AsmRole = "solid" | "rigid" | "spring";

export interface AsmPartStudy {
  key: string;
  name: string;
  brep: string;
  role: AsmRole;
  /** An elastic part: Young's modulus (MPa), Poisson's ratio, the largest element (mm), the conductivity (W/(m·K)) and the expansion (10⁻⁶/K). */
  E?: number;
  nu?: number;
  size?: number;
  conductivity?: number;
  expansion?: number;
  /** g/cm³: the mass of an elastic part, and of a rigid part with no mass given. */
  density?: number;
  /** A rigid part: the mass, kg, in place of the density. */
  mass?: number;
  /** A spring: N/mm along the line between its two sides and across the line. Without these, from E and the shape. */
  axial?: number;
  shear?: number;
}

/** A face of a placement: the placement's index and the face's place in the solid of its part. */
export interface AsmFace {
  at: number;
  face: number;
}

export interface AsmStudy {
  parts: AsmPartStudy[];
  placements: { name: string; part: number; pos: V3; quat: Quat }[];
  /** Parts this close (mm) or closer touch: they are bonded, carried or joined there. */
  gap: number;
  /** Rigid parts this close (mm) or closer move as one body, where the envelopes of bought parts keep a clearance. The gap when not given. */
  rigidGap?: number;
  gravity: V3 | null;
  fixed: AsmFace[];
  loads: { faces: AsmFace[]; force: V3 }[];
  probes: AsmFace[][];
  /** A study of the modes: the number of the lowest modes to find. Loads, gravity and heat then play no part. */
  modes?: number;
  heat?: {
    ref: number;
    temps: { faces: AsmFace[]; T: number }[];
    heats: { faces: AsmFace[]; power: number }[];
    cools: { faces: AsmFace[]; h: number; T: number }[];
    coolRest?: { h: number; T: number } | null;
  } | null;
  solver?: SolverOptions;
}

export interface AsmStudyResult extends StudyResult {
  /** The model as joined: elastic placements, rigid bodies after merging, springs, bonded nodes. */
  model: { solids: number; bodies: number; springs: number; bonded: number };
  /** The stiffness of each spring as used, and the distance between its two sides. */
  springs: { name: string; axial: number; shear: number; length: number; ground: boolean }[];
}

/**
 * The solid of each part as a BREP file, and the place of each picked face in the solid's list of faces. The window
 * knows a face by its metadata in a build that may have run on another kernel (with other ids), so a face is found by
 * its type, center, area and radius.
 */
export function feAsmInput(parts: { key: string; name: string; faces: Pick<FaceMeta, "type" | "c" | "n" | "area" | "axis">[] }[], bodyOf: (key: string) => any): { key: string; brep: string; places: number[] }[] {
  return parts.map(({ key, name, faces }) => {
    const body = bodyOf(key);
    if (!body) throw new Error(`${name} has no solid to analyze`);
    const metas = faceMeta(body);
    const places = faces.map((want) => {
      let best = -1;
      let bestScore = Infinity;
      metas.forEach((f, k) => {
        if (f.type !== want.type) return;
        if (f.type === "PLANE" && f.n[0] * want.n[0] + f.n[1] * want.n[1] + f.n[2] * want.n[2] < 0.999) return;
        const score = Math.hypot(f.c[0] - want.c[0], f.c[1] - want.c[1], f.c[2] - want.c[2]) + Math.abs(Math.sqrt(f.area) - Math.sqrt(want.area)) + Math.abs((f.axis?.r ?? 0) - (want.axis?.r ?? 0));
        if (score < bestScore) {
          bestScore = score;
          best = k;
        }
      });
      if (best < 0) throw new Error(`A picked face of ${name} is no longer part of the solid`);
      return best;
    });
    return { key, brep: body.serialize(), places };
  });
}

/** Run `job` on each item, at most `n` at a time. */
async function eachLimited<T>(items: T[], n: number, job: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await job(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, lane));
}

const addV = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const subV = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dotV = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Mesh the parts of the study, join them and solve. */
export async function feAsmSolve(study: AsmStudy, mesher: Mesher, onStep?: (what: string, k?: number, rel?: number) => void): Promise<AsmStudyResult> {
  setThreads(study.solver?.threads);
  const solver = solverSetup(study.solver);
  const P = study.placements;
  const parts = study.parts;
  const gap = study.gap;
  const bodies: any[] = parts.map((p) => R.deserializeShape(p.brep));
  const shapes: any[] = new Array(P.length).fill(null);
  const faceLists = new Map<number, any[]>();
  const facesOfPart = (pi: number): any[] => {
    let f = faceLists.get(pi);
    if (!f) faceLists.set(pi, (f = bodies[pi].faces as any[]));
    return f!;
  };
  const role = (i: number) => parts[P[i].part].role;
  const world = (i: number, p: V3): V3 => addV(rotate(P[i].quat, p), P[i].pos);
  try {
    // Each elastic part is meshed once, in its own axes, a few parts at a time.
    onStep?.("mesh");
    const solidParts = [...new Set(P.filter((_, i) => role(i) === "solid").map((pl) => pl.part))];
    const meshes = new Map<number, FEMesh>();
    await eachLimited(solidParts, 4, async (pi) => {
      const p = parts[pi];
      const size = p.size ?? 10;
      try {
        // A part whose small features defeat the coarse mesh is meshed as in a study of one part.
        const coarse = await mesher(p.brep, size, { min: size * ASM_MIN_SHARE }).then(readMsh).catch(() => null);
        meshes.set(pi, coarse ?? readMsh(await mesher(p.brep, size)));
      } catch (err: any) {
        throw new Error(`${p.name}: ${String(err?.message ?? err)}`);
      }
    });

    // The faces of the study on each elastic part, as surfaces of the part's mesh. A study of the modes has no heat.
    const hs = study.modes ? null : (study.heat ?? null);
    const allFaces: AsmFace[] = [...study.fixed, ...study.loads.flatMap((l) => l.faces), ...study.probes.flat(), ...(hs ? [...hs.temps, ...hs.heats, ...hs.cools].flatMap((x) => x.faces) : [])];
    const surfMaps = new Map<number, Map<number, number[]>>();
    for (const pi of solidParts) {
      const places = allFaces.filter((f) => P[f.at].part === pi).map((f) => f.face);
      surfMaps.set(pi, places.length ? surfacesOfFaces(bodies[pi], places, meshes.get(pi)!, Math.max(1e-4, 0.02 * (parts[pi].size ?? 10))) : new Map());
    }

    // The placed meshes as one: the nodes moved to their places, the surfaces numbered on from placement to placement.
    const solidAt: number[] = [];
    const solidIndex = new Int32Array(P.length).fill(-1);
    P.forEach((_, i) => {
      if (role(i) === "solid") {
        solidIndex[i] = solidAt.length;
        solidAt.push(i);
      }
    });
    let nn = 0, ne = 0, nt = 0;
    for (const i of solidAt) {
      const m = meshes.get(P[i].part)!;
      nn += m.nodes.length / 3;
      ne += m.tets.length / 10;
      nt += m.triSurface.length;
    }
    const mesh: FEMesh = { nodes: new Float64Array(nn * 3), tets: new Int32Array(ne * 10), tris: new Int32Array(nt * 6), triSurface: new Int32Array(nt), part: new Int32Array(ne) };
    const surfBase: number[] = [];
    {
      let n0 = 0, e0 = 0, t0 = 0, s0 = 0;
      solidAt.forEach((i, k) => {
        const m = meshes.get(P[i].part)!;
        const mn = m.nodes.length / 3;
        for (let v = 0; v < mn; v++) mesh.nodes.set(world(i, [m.nodes[v * 3], m.nodes[v * 3 + 1], m.nodes[v * 3 + 2]]), (n0 + v) * 3);
        for (let q = 0; q < m.tets.length; q++) mesh.tets[e0 * 10 + q] = m.tets[q] + n0;
        mesh.part!.fill(k, e0, e0 + m.tets.length / 10);
        for (let q = 0; q < m.tris.length; q++) mesh.tris[t0 * 6 + q] = m.tris[q] + n0;
        let top = 0;
        for (let q = 0; q < m.triSurface.length; q++) {
          mesh.triSurface[t0 + q] = m.triSurface[q] + s0;
          top = Math.max(top, m.triSurface[q]);
        }
        surfBase.push(s0);
        n0 += mn;
        e0 += m.tets.length / 10;
        t0 += m.triSurface.length;
        s0 += top + 1;
      });
    }
    const surfOf = (f: AsmFace): number[] => {
      const k = solidIndex[f.at];
      return (surfMaps.get(P[f.at].part)!.get(f.face) ?? []).map((s) => s + surfBase[k]);
    };

    // Where the placements touch.
    onStep?.("join");
    const bd = boundaryOf(mesh, nodeParts(mesh), solidAt.length);
    const sizeOf = (i: number) => parts[P[i].part].size ?? 10;
    const boxes: Box[] = P.map((_, i) => {
      if (role(i) === "solid") return boxOfPoints(mesh.nodes, bd.nodes[solidIndex[i]]);
      shapes[i] = placed(bodies[P[i].part], P[i].pos, P[i].quat);
      const [lo, hi] = shapes[i].boundingBox.bounds as [V3, V3];
      return [[...lo], [...hi]] as Box;
    });
    const shapeOf = (i: number): any => (shapes[i] ??= placed(bodies[P[i].part], P[i].pos, P[i].quat));
    const tess = new Map<number, { positions: Float32Array; indices: Uint32Array; groups: { start: number; count: number }[]; tol: number; flat: Uint8Array }>();
    for (let i = 0; i < P.length; i++) {
      if (role(i) === "solid") continue;
      const [lo, hi] = boxes[i];
      const tol = Math.max(1e-3, 2e-4 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
      const m = shapes[i].mesh({ tolerance: tol, angularTolerance: 0.2 });
      // The facets of flat faces lie on the faces.
      const flatFaces = new Set<number>((shapes[i].faces as any[]).filter((f) => f.geomType === "PLANE").map((f) => f.hashCode));
      const flat = new Uint8Array(m.triangles.length / 3);
      for (const g of m.faceGroups as { start: number; count: number; faceId: number }[]) if (flatFaces.has(g.faceId)) flat.fill(1, g.start / 3, (g.start + g.count) / 3);
      tess.set(i, { positions: new Float32Array(m.vertices), indices: new Uint32Array(m.triangles), groups: m.faceGroups, tol, flat });
    }
    const near = (a: V3, shape: any): number => {
      const v = K.vertex(a);
      try {
        const d = K.distance(shape, v);
        return d ? d.distance : Infinity;
      } finally {
        v.delete?.();
      }
    };
    /** The boundary nodes of elastic placement k that lie on the placed solid of placement i. */
    const nodesOn = (i: number, k: number): number[] => {
      const t = tess.get(i)!;
      const cand = nearSurface(mesh.nodes, bd.nodes[k], t.positions, t.indices, gap + t.tol, Math.max(1, sizeOf(solidAt[k])));
      // A facet of a flat face lies on the face, and other facets lie within t.tol of the exact surface: a node near
      // enough to its nearest facet is on the solid without the exact distance (1 µm for the facets' single precision).
      return cand.filter(({ node, tri, d }) => d <= (t.flat[tri] ? gap - 1e-3 : gap - 2 * t.tol) || near([mesh.nodes[node * 3], mesh.nodes[node * 3 + 1], mesh.nodes[node * 3 + 2]], shapes[i]) <= gap).map((c) => c.node);
    };

    /**
     * Where the facets of `t` lie on the solid of placement `j`: the center of those facets and their area, or null for
     * none. A corner outside the box of placement j, grown by the reach (and for an elastic part by its element size,
     * since the box holds only its nodes), is off the solid without the exact distance.
     */
    const facetPatch = (t: { positions: Float32Array; indices: Uint32Array; tol: number }, j: number, reach = gap): { c: V3; area: number } | null => {
      const shape = shapeOf(j);
      const pad = reach + t.tol + (role(j) === "solid" ? sizeOf(j) : 0);
      const [lo, hi] = boxes[j];
      const nv = t.positions.length / 3;
      const onIt = new Int8Array(nv).fill(-1);
      const at = (v: number): V3 => [t.positions[v * 3], t.positions[v * 3 + 1], t.positions[v * 3 + 2]];
      const inBox = (p: V3) => p[0] >= lo[0] - pad && p[0] <= hi[0] + pad && p[1] >= lo[1] - pad && p[1] <= hi[1] + pad && p[2] >= lo[2] - pad && p[2] <= hi[2] + pad;
      const isOn = (v: number) => {
        if (onIt[v] < 0) {
          const p = at(v);
          onIt[v] = inBox(p) && near(p, shape) <= reach + t.tol ? 1 : 0;
        }
        return onIt[v] === 1;
      };
      const c: V3 = [0, 0, 0];
      let area = 0;
      for (let q = 0; q < t.indices.length; q += 3) {
        const [a, b, d] = [t.indices[q], t.indices[q + 1], t.indices[q + 2]];
        if (!isOn(a) || !isOn(b) || !isOn(d)) continue;
        const [pa, pb, pd] = [at(a), at(b), at(d)];
        const A = 0.5 * Math.hypot(...crossV(subV(pb, pa), subV(pd, pa)));
        for (let k = 0; k < 3; k++) c[k] += (A * (pa[k] + pb[k] + pd[k])) / 3;
        area += A;
      }
      return area > 0 ? { c: c.map((x) => x / area) as V3, area } : null;
    };
    // Elastic parts that touch are bonded.
    const ties: Tie[] = [];
    for (let a = 0; a < solidAt.length; a++)
      for (let b = a + 1; b < solidAt.length; b++) {
        if (!boxesMeet(boxes[solidAt[a]], boxes[solidAt[b]], gap)) continue;
        const cell = Math.max(1, Math.min(sizeOf(solidAt[a]), sizeOf(solidAt[b])));
        const bond = bondParts(mesh, { nodes: bd.nodes[a], tris: bd.tris[a] }, { nodes: bd.nodes[b], tris: bd.tris[b] }, gap, cell);
        // Parts that meet only along an edge or at a point are not bonded.
        const slaves = bond.map((t) => t.node);
        if (bond.length && (patchOf(mesh, slaves, bd.tris[a]).area > 0 || patchOf(mesh, slaves, bd.tris[b]).area > 0)) for (const t of bond) ties.push(t);
      }

    // The rigid members: each rigid placement, and a joint of zero mass at each side of a spring that meets elastic
    // parts. Members that touch become one rigid body.
    interface Member {
      mass: number; // t
      center: V3;
      nodes: number[];
      name: string;
      held: boolean;
      /** The inertia about the center (3 × 3 by rows, t·mm², axes of the assembly), for a study of the modes. */
      inertia?: number[];
    }
    const members: Member[] = [];
    const memberOf = new Int32Array(P.length).fill(-1);
    const up: number[] = [];
    const find = (i: number): number => (up[i] === i ? i : (up[i] = find(up[i])));
    const join = (a: number, b: number) => {
      up[find(a)] = find(b);
    };
    const addMember = (m: Member) => {
      up.push(members.length);
      members.push(m);
      return members.length - 1;
    };
    for (let i = 0; i < P.length; i++) {
      if (role(i) !== "rigid") continue;
      const part = parts[P[i].part];
      const props = R.measureShapeVolumeProperties(bodies[P[i].part]);
      const volume = props.volume as number;
      const center = world(i, props.centerOfMass);
      props.delete?.();
      const mass = part.mass !== undefined ? part.mass * 1e-3 : (part.density ?? 0) * volume * 1e-9;
      const nodes: number[] = [];
      solidAt.forEach((s, k) => {
        if (!boxesMeet(boxes[i], boxes[s], gap)) return;
        const on = nodesOn(i, k);
        // An elastic part that meets the rigid part only along an edge or at a point is not carried there.
        if (on.length && (patchOf(mesh, on, bd.tris[k]).area > 0 || facetPatch(tess.get(i)!, s))) for (const n of on) nodes.push(n);
      });
      // The inertia of the shape for the mass of the part, from the facets of the placed solid.
      let inertia: number[] | undefined;
      const t = tess.get(i)!;
      const mi = study.modes ? meshInertia(t.positions, t.indices) : null;
      if (mi && mi.volume > 0) {
        const [xx, yy, zz, xy, xz, yz] = mi.tensor.map((v) => (v * mass) / mi.volume);
        inertia = [xx, xy, xz, xy, yy, yz, xz, yz, zz];
      }
      memberOf[i] = addMember({ mass, center, nodes, name: P[i].name, held: false, inertia });
    }
    const rigidGap = Math.max(gap, study.rigidGap ?? gap);
    for (let i = 0; i < P.length; i++)
      for (let j = i + 1; j < P.length; j++)
        if (memberOf[i] >= 0 && memberOf[j] >= 0 && boxesMeet(boxes[i], boxes[j], rigidGap) && K.distance(shapes[i], shapes[j])!.distance <= rigidGap && (facetPatch(tess.get(i)!, j, rigidGap) || facetPatch(tess.get(j)!, i, rigidGap)))
          join(memberOf[i], memberOf[j]);

    // The sides of each spring: the parts it touches, split in two groups along the line of greatest spread.
    const springSides: { at: number; a: number; b: number; ca: V3; cb: V3 }[] = [];
    for (let s = 0; s < P.length; s++) {
      if (role(s) !== "spring") continue;
      const contacts: { c: V3; w: number; nodes: number[]; member: number }[] = [];
      // A part that meets the spring only along an edge or at a point is not a side of the spring.
      const t = tess.get(s)!;
      solidAt.forEach((i, k) => {
        if (!boxesMeet(boxes[s], boxes[i], gap)) return;
        const nodes = nodesOn(s, k);
        if (!nodes.length) return;
        const own = patchOf(mesh, nodes, bd.tris[k]);
        const pc = facetPatch(t, i) ?? (own.area > 0 ? own : null);
        if (pc) contacts.push({ c: pc.c, w: pc.area, nodes, member: -1 });
      });
      for (let j = 0; j < P.length; j++) {
        if (memberOf[j] < 0 || !boxesMeet(boxes[s], boxes[j], gap)) continue;
        const d = K.distance(shapes[s], shapes[j]);
        if (!d || d.distance > gap) continue;
        const pc = facetPatch(t, j) ?? facetPatch(tess.get(j)!, s);
        if (pc) contacts.push({ c: pc.c, w: pc.area, nodes: [], member: memberOf[j] });
      }
      if (!contacts.length) throw new Error(`The spring ${P[s].name} touches no part of the study`);
      // Split along the line between the two contacts farthest apart.
      let [ia, ib, far] = [0, 0, -1];
      for (let a = 0; a < contacts.length; a++)
        for (let b = a + 1; b < contacts.length; b++) {
          const d = Math.hypot(...subV(contacts[a].c, contacts[b].c));
          if (d > far) [ia, ib, far] = [a, b, d];
        }
      const sideOf = contacts.map((c) => (contacts.length < 2 ? 0 : Math.hypot(...subV(c.c, contacts[ia].c)) <= Math.hypot(...subV(c.c, contacts[ib].c)) ? 0 : 1));
      const sideMember: number[] = [];
      const sideCenter: V3[] = [];
      for (const side of contacts.length < 2 ? [0] : [0, 1]) {
        const list = contacts.filter((_, k) => sideOf[k] === side);
        const w = list.reduce((x, c) => x + c.w, 0);
        const center = list.reduce((x, c) => addV(x, c.c.map((v) => (v * c.w) / w) as V3), [0, 0, 0] as V3);
        const rigidOnly = list.filter((c) => c.member >= 0);
        let m: number;
        if (rigidOnly.length === list.length && rigidOnly.length === 1) m = rigidOnly[0].member;
        else {
          m = addMember({ mass: 0, center, nodes: list.flatMap((c) => c.nodes), name: `the joint of ${P[s].name}`, held: false });
          for (const c of rigidOnly) join(m, c.member);
        }
        sideMember.push(m);
        sideCenter.push(center);
      }
      if (sideMember.length === 1) {
        // One side only: a joint to the ground, along the line from the side to the spring's center.
        const props = R.measureShapeVolumeProperties(bodies[P[s].part]);
        const mid = world(s, props.centerOfMass);
        props.delete?.();
        springSides.push({ at: s, a: sideMember[0], b: -1, ca: sideCenter[0], cb: addV(mid, subV(mid, sideCenter[0])) });
      } else springSides.push({ at: s, a: sideMember[0], b: sideMember[1], ca: sideCenter[0], cb: sideCenter[1] });
    }

    // Faces held on rigid parts hold the rigid body; a spring cannot be held or loaded.
    const onSpring = (f: AsmFace) => role(f.at) === "spring";
    for (const f of [...study.fixed, ...study.loads.flatMap((l) => l.faces)]) if (onSpring(f)) throw new Error(`${P[f.at].name} is a spring: hold or load the part it touches`);
    for (const f of study.fixed) if (memberOf[f.at] >= 0) members[memberOf[f.at]].held = true;

    // The rigid bodies, one for each group of members that touch.
    const bodyOfRoot = new Map<number, number>();
    const groups: number[][] = [];
    members.forEach((_, m) => {
      const r = find(m);
      let b = bodyOfRoot.get(r);
      if (b === undefined) {
        bodyOfRoot.set(r, (b = groups.length));
        groups.push([]);
      }
      groups[b].push(m);
    });
    const bodyOf = (m: number) => bodyOfRoot.get(find(m))!;
    const rigid: RigidBody[] = groups.map((g) => {
      const ms = g.map((m) => members[m]);
      const mass = ms.reduce((x, m) => x + m.mass, 0);
      const ref: V3 = [0, 0, 0];
      for (const m of ms) for (let c = 0; c < 3; c++) ref[c] += (mass > 0 ? m.mass / mass : 1 / ms.length) * m.center[c];
      // The inertia of the group about its center of mass: each member's own, moved by the parallel axis theorem.
      const inertia = new Array(9).fill(0);
      for (const m of ms) {
        const d = subV(m.center, ref);
        const dd = dotV(d, d);
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) inertia[a * 3 + b] += (m.inertia?.[a * 3 + b] ?? 0) + m.mass * ((a === b ? dd : 0) - d[a] * d[b]);
      }
      return { ref, nodes: [...new Set(ms.flatMap((m) => m.nodes))], mass, held: ms.some((m) => m.held), inertia };
    });
    const rigidNames = groups.map((g) => members[g.find((m) => !members[m].name.startsWith("the joint")) ?? g[0]].name);
    const springList: Spring[] = [];
    const springInfo: AsmStudyResult["springs"] = [];
    for (const sp of springSides) {
      const part = parts[P[sp.at].part];
      const a = bodyOf(sp.a);
      const b = sp.b >= 0 ? bodyOf(sp.b) : -1;
      if (a === b) continue; // both sides on one rigid body: the spring joins nothing
      const line = subV(sp.cb, sp.ca);
      const length = Math.hypot(...line);
      if (!(length > 1e-9)) throw new Error(`The two sides of the spring ${P[sp.at].name} meet at one point: its direction is unknown`);
      let axial = part.axial;
      let shear = part.shear;
      if (axial === undefined || shear === undefined) {
        // A block of the spring's material: E A / L along the line, a third of that across (rubber, G ≈ E/3).
        if (!(part.E && part.E > 0)) throw new Error(`Enter the stiffness of the spring ${part.name}, or give the part a material`);
        const props = R.measureShapeVolumeProperties(bodies[P[sp.at].part]);
        const est = (part.E * props.volume) / (length * length);
        props.delete?.();
        axial ??= est;
        shear ??= est / 3;
      }
      springList.push({ a, b, at: sp.b >= 0 ? (sp.ca.map((x, c) => (x + sp.cb[c]) / 2) as V3) : sp.ca, axis: line.map((x) => x / length) as V3, axial, shear });
      springInfo.push({ name: P[sp.at].name, axial, shear, length, ground: b < 0 });
    }

    // The loads: each face takes its share of the force by area; a face of a rigid part puts its share on the body at
    // the face's center.
    const faceArea = (f: AsmFace) => K.faceArea(facesOfPart(P[f.at].part)[f.face]);
    const faceCenter = (f: AsmFace): V3 => {
      const c = facesOfPart(P[f.at].part)[f.face].center;
      const p: V3 = [c.x, c.y, c.z];
      c.delete?.();
      return world(f.at, p);
    };
    const faceNormal = (f: AsmFace): V3 => rotate(P[f.at].quat, K.faceNormal(facesOfPart(P[f.at].part)[f.face]));
    const loads: { surfaces: number[]; force: V3 }[] = [];
    const rigidLoads: { body: number; force: V3; at: V3 }[] = [];
    for (const l of study.loads) {
      const areas = l.faces.map(faceArea);
      const total = areas.reduce((x, y) => x + y, 0);
      l.faces.forEach((f, k) => {
        const share = l.force.map((x) => (x * areas[k]) / total) as V3;
        if (solidIndex[f.at] >= 0) loads.push({ surfaces: surfOf(f), force: share });
        else rigidLoads.push({ body: bodyOf(memberOf[f.at]), force: share, at: faceCenter(f) });
      });
    }
    const fixed = [...new Set(study.fixed.filter((f) => solidIndex[f.at] >= 0).flatMap(surfOf))];
    // A probe on an elastic part: the motion fitted to the face; on a rigid part, the body's motion at the face.
    const probeOn = study.probes.map((faces) => {
      const r = faces.find((f) => solidIndex[f.at] < 0);
      if (r && onSpring(r)) throw new Error(`${P[r.at].name} is a spring: probe the part it touches`);
      return r ? { body: bodyOf(memberOf[r.at]), center: faceCenter(r), normal: faceNormal(r) } : null;
    });
    const solidProbes = study.probes.filter((_, k) => !probeOn[k]).map((faces) => [...new Set(faces.flatMap(surfOf))]);

    // Heat: in the elastic parts only.
    const bodyPlaces: number[][] = groups.map(() => []);
    P.forEach((_, i) => {
      if (memberOf[i] >= 0) bodyPlaces[bodyOf(memberOf[i])].push(i);
    });
    const names = { parts: solidAt.map((i) => P[i].name), rigid: rigidNames, places: { parts: solidAt, rigid: bodyPlaces } };
    let heat: (HeatResult & { T: Float64Array }) | null = null;
    if (hs && (hs.temps.length || hs.heats.length || hs.cools.length || hs.coolRest)) {
      onStep?.("heat");
      if (!solidAt.length) throw new Error("The heat study needs elastic parts");
      for (const x of [...hs.temps, ...hs.heats, ...hs.cools]) for (const f of x.faces) if (solidIndex[f.at] < 0) throw new Error(`${P[f.at].name} is not elastic: the heat study runs in the elastic parts`);
      const of = (faces: AsmFace[]) => [...new Set(faces.flatMap(surfOf))];
      const cooled = hs.cools.map((c) => ({ surfaces: of(c.faces), h: c.h, T: c.T }));
      if (hs.coolRest) {
        const named = new Set(of([...hs.temps, ...hs.heats, ...hs.cools].flatMap((x) => x.faces)));
        // Faces bonded to another part are inside the assembly: no air there.
        const bonded = new Set(ties.map((t) => t.node));
        const rest = new Set<number>();
        mesh.triSurface.forEach((s, t) => {
          if (named.has(s)) return;
          let inside = 0;
          for (let q = 0; q < 3; q++) if (bonded.has(mesh.tris[t * 6 + q])) inside++;
          if (inside < 3) rest.add(s);
        });
        if (rest.size) cooled.push({ surfaces: [...rest], h: hs.coolRest.h, T: hs.coolRest.T });
      }
      for (const i of solidAt) if (!(parts[P[i].part].conductivity! > 0)) throw new Error(`Enter the thermal conductivity of ${parts[P[i].part].name}`);
      heat = solveHeat(
        mesh,
        {
          conductivity: 1,
          parts: solidAt.map((i) => ({ conductivity: parts[P[i].part].conductivity! })),
          links: { ties },
          fixed: hs.temps.map((t) => ({ surfaces: of(t.faces), T: t.T })),
          heat: hs.heats.map((h) => ({ surfaces: of(h.faces), power: h.power })),
          cooled,
          probes: solidProbes,
          maxSteps: solver.maxSteps,
        },
        (what, k, rel) => onStep?.(what, k, rel),
      );
    }

    // The modes: the mass of the elastic parts and of the rigid bodies; loads and gravity play no part.
    let modesRes: ModesResult | null = null;
    if (study.modes) {
      if (!study.fixed.length && !springList.some((s) => s.b < 0)) throw new Error("Hold a face: the modes are those of the held assembly");
      for (const i of solidAt) {
        const p = parts[P[i].part];
        if (!(p.E! > 0)) throw new Error(`Enter Young's modulus of ${p.name}`);
        if (!(p.density! > 0)) throw new Error(`The modes need the density of ${p.name}`);
      }
      modesRes = solveModes(
        mesh,
        {
          E: 1,
          nu: 0.3,
          density: 0,
          parts: solidAt.map((i) => {
            const p = parts[P[i].part];
            return { E: p.E!, nu: p.nu ?? 0.3, density: p.density! };
          }),
          gravity: null,
          fixed,
          loads: [],
          probes: solidProbes,
          links: { ties, rigid, springs: springList },
          names,
          ...solver,
        },
        study.modes,
        (what, k, rel) => onStep?.(what, k, rel),
      );
    }

    // The displacement and the stress.
    let mech: FEResult | null = null;
    if (!study.modes && (study.fixed.length || springList.some((s) => s.b < 0))) {
      onStep?.("solve");
      for (const i of solidAt) {
        const p = parts[P[i].part];
        if (!(p.E! > 0)) throw new Error(`Enter Young's modulus of ${p.name}`);
        if (study.gravity && !(p.density! > 0)) throw new Error(`Gravity needs the density of ${p.name}`);
      }
      mech = solveFE(
        mesh,
        {
          E: 1,
          nu: 0.3,
          density: 0,
          parts: solidAt.map((i) => {
            const p = parts[P[i].part];
            return { E: p.E!, nu: p.nu ?? 0.3, density: p.density ?? 0, alpha: (p.expansion ?? 0) * 1e-6 };
          }),
          gravity: study.gravity,
          fixed,
          loads,
          probes: solidProbes,
          thermal: heat && hs ? { T: heat.T, alpha: 0, ref: hs.ref } : undefined,
          ...solver,
          links: { ties, rigid, springs: springList },
          rigidLoads,
          names,
        },
        (what, k, rel) => onStep?.(what, k, rel),
      );
    }
    if (!mech && !heat && !modesRes) throw new Error("Nothing to solve: hold a face, or give faces a temperature, heat or cooling");

    // The probes in the order of the study: on a rigid part, the motion of the body at the face.
    type Motion = { displacement: V3; rotation: V3; center: V3 };
    const inOrder = (own: ProbeResult[], bodies: Motion[]): ProbeResult[] => {
      let k = 0;
      return probeOn.map((r) => {
        if (!r) return own[k++];
        const m = bodies[r.body];
        const d = addV(m.displacement, crossV(m.rotation, subV(r.center, m.center)));
        return { displacement: d, rotation: m.rotation, normal: r.normal, center: r.center, residual: 0 };
      });
    };
    const probes: ProbeResult[] = mech ? inOrder(mech.probes, mech.rigid) : [];
    let kh = 0;
    const heatProbes = heat ? probeOn.map((r) => (r ? NaN : heat!.probes[kh++])) : [];

    // The boundary for display: the elastic parts, then the rigid parts and the springs as their facets, moved as
    // the bodies move (a spring from the motion of one side to the motion of the other).
    const base = mech ? mech.surface : modesRes ? modesRes.surface : boundaryForDisplay(mesh, null, null, heat!.T);
    const motionAt = (bodies: Motion[] | null, b: number, p: V3): V3 => {
      if (!bodies || b < 0) return [0, 0, 0];
      const m = bodies[b];
      return addV(m.displacement, crossV(m.rotation, subV(p, m.center)));
    };
    const bodySets: (Motion[] | null)[] = [mech ? mech.rigid : null, ...(modesRes ? modesRes.modes.map((m) => m.rigid) : [])];
    const extra: { i: number; motions: ((p: V3) => V3)[] }[] = [];
    for (let i = 0; i < P.length; i++) {
      if (role(i) === "rigid") {
        const b = bodyOf(memberOf[i]);
        extra.push({ i, motions: bodySets.map((set) => (p: V3) => motionAt(set, b, p)) });
      } else if (role(i) === "spring") {
        const sp = springSides.find((x) => x.at === i)!;
        const a = bodyOf(sp.a);
        const b = sp.b >= 0 ? bodyOf(sp.b) : -1;
        const line = subV(sp.cb, sp.ca);
        const l2 = dotV(line, line) || 1;
        extra.push({
          i,
          motions: bodySets.map((set) => (p: V3) => {
            const t = Math.min(1, Math.max(0, dotV(subV(p, sp.ca), line) / l2));
            const ua = motionAt(set, a, p);
            const ub = motionAt(set, b, p);
            return [0, 1, 2].map((c) => (1 - t) * ua[c] + t * ub[c]) as V3;
          }),
        });
      }
    }
    const surface = withRigidParts(base, extra.map(({ i, motions }) => ({ ...tess.get(i)!, motion: motions[0], modes: motions.slice(1) })), !!mech, !!heat);

    // The modes: the shapes scaled again so that the largest motion, the rigid parts and springs included, is MODE_SCALE.
    let modesOut: Omit<ModesResult, "surface"> | null = null;
    if (modesRes) {
      const { surface: _s, ...rest } = modesRes;
      const modes = rest.modes.map((m, k) => {
        const u = surface.modes![k];
        let top = 0;
        for (let v = 0; v < u.length; v += 3) top = Math.max(top, Math.hypot(u[v], u[v + 1], u[v + 2]));
        const f = top > MODE_SCALE ? MODE_SCALE / top : 1;
        if (f !== 1) for (let v = 0; v < u.length; v++) u[v] *= f;
        const sc = (x: V3): V3 => [x[0] * f, x[1] * f, x[2] * f];
        const bodies = m.rigid.map((b) => ({ ...b, displacement: sc(b.displacement), rotation: sc(b.rotation) }));
        const own = m.probes.map((p) => ({ ...p, displacement: sc(p.displacement), rotation: sc(p.rotation), residual: p.residual * f }));
        return { ...m, rigid: bodies, probes: inOrder(own, bodies) };
      });
      modesOut = { ...rest, modes };
    }

    let mechOut: Omit<FEResult, "surface"> | null = null;
    if (mech) {
      const { surface: _s, ...rest } = mech;
      // The rigid parts and the springs count for the largest displacement too.
      let maxDisplacement = rest.maxDisplacement;
      const u = surface.displacement!;
      for (let v = 0; v < surface.plain!.length; v++) {
        if (!surface.plain![v]) continue;
        const d = Math.hypot(u[v * 3], u[v * 3 + 1], u[v * 3 + 2]);
        if (d > maxDisplacement.value) maxDisplacement = { value: d, at: [surface.positions[v * 3], surface.positions[v * 3 + 1], surface.positions[v * 3 + 2]] };
      }
      mechOut = { ...rest, probes, maxDisplacement };
    }
    let heatOut: HeatResult | null = null;
    if (heat) {
      const { T: _T, ...rest } = heat;
      heatOut = { ...rest, probes: heatProbes };
    }
    // The rigid bodies as the user sees them: those with a rigid part (not only the joints at the sides of springs).
    const bodiesShown = groups.filter((g) => g.some((m) => !members[m].name.startsWith("the joint"))).length;
    return {
      size: Math.max(...solidParts.map((pi) => parts[pi].size ?? 10), 0),
      nodes: nn,
      elements: ne,
      mech: mechOut,
      heat: heatOut,
      modes: modesOut,
      surface,
      model: { solids: solidAt.length, bodies: bodiesShown, springs: springList.length, bonded: ties.length },
      springs: springInfo,
    };
  } finally {
    for (const s of shapes) s?.delete?.();
    for (const b of bodies) b.delete?.();
  }
}

/**
 * The display surface with the facets of the rigid parts and springs added, each facet group a surface of its own (so
 * the edges between faces stay sharp), with the motion given and no stress or temperature (`plain`).
 */
function withRigidParts(base: DisplaySurface, extra: { positions: Float32Array; indices: Uint32Array; groups: { start: number; count: number }[]; motion: (p: V3) => V3; modes: ((p: V3) => V3)[] }[], mech: boolean, heat: boolean): DisplaySurface {
  const nb = base.positions.length / 3;
  const nAdd = extra.reduce((x, e) => x + e.positions.length / 3, 0);
  const iAdd = extra.reduce((x, e) => x + e.indices.length, 0);
  const positions = new Float32Array((nb + nAdd) * 3);
  positions.set(base.positions);
  const indices = new Uint32Array(base.indices.length + iAdd);
  indices.set(base.indices);
  const triSurface = new Int32Array(indices.length / 3);
  triSurface.set(base.triSurface);
  const out: DisplaySurface = { positions, indices, triSurface, plain: new Uint8Array(nb + nAdd) };
  if (mech) {
    out.displacement = new Float32Array((nb + nAdd) * 3);
    out.displacement.set(base.displacement!);
    out.stress = new Float32Array(nb + nAdd);
    out.stress.set(base.stress!);
  }
  if (heat) {
    out.temperature = new Float32Array(nb + nAdd);
    out.temperature.set(base.temperature ?? new Float32Array(nb));
  }
  if (base.modes) {
    out.modes = base.modes.map((m) => {
      const a = new Float32Array((nb + nAdd) * 3);
      a.set(m);
      return a;
    });
    out.displacement = out.modes[0];
  }
  let v0 = nb;
  let i0 = base.indices.length;
  let s0 = 1;
  for (let t = 0; t < base.triSurface.length; t++) s0 = Math.max(s0, base.triSurface[t] + 1);
  for (const e of extra) {
    const nv = e.positions.length / 3;
    positions.set(e.positions, v0 * 3);
    out.plain!.fill(1, v0, v0 + nv);
    if (mech) {
      for (let v = 0; v < nv; v++) out.displacement!.set(e.motion([e.positions[v * 3], e.positions[v * 3 + 1], e.positions[v * 3 + 2]]), (v0 + v) * 3);
    }
    if (heat) out.temperature!.fill(NaN, v0, v0 + nv);
    out.modes?.forEach((a, k) => {
      for (let v = 0; v < nv; v++) a.set(e.modes[k]([e.positions[v * 3], e.positions[v * 3 + 1], e.positions[v * 3 + 2]]), (v0 + v) * 3);
    });
    for (let k = 0; k < e.indices.length; k++) indices[i0 + k] = e.indices[k] + v0;
    for (const g of e.groups) triSurface.fill(s0++, (i0 + g.start) / 3, (i0 + g.start + g.count) / 3);
    v0 += nv;
    i0 += e.indices.length;
  }
  return out;
}
