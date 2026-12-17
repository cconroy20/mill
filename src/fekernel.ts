// The finite-element analysis on the kernel side (kernelhost.ts): the solid as a BREP file for gmsh, the faces picked
// in the window found among the surfaces of gmsh's mesh, and the solution: the temperature (feheat.ts), then the
// displacement and the stress (fe.ts).
//
// The window knows a face by the id of the face in the solid it shows; the study runs on a kernel of its own, which
// reads the solid back from the BREP file. Writing and reading a BREP keeps the order of the faces, so a face travels
// as its place in the solid's list of faces. Gmsh numbers the faces in its own way: a surface of the mesh belongs to a
// face when points inside its triangles lie on the face.
import { K, R } from "./kernel/index.ts";
import { boundaryForDisplay, readMsh, solveFE } from "./fe.ts";
import type { DisplaySurface, FEMesh, FEResult } from "./fe.ts";
import { solveHeat } from "./feheat.ts";
import type { HeatResult } from "./feheat.ts";
import type { V3 } from "./model.ts";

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

/** The results of a study: the elastic part, the heat part (either can be absent) and the boundary for display. */
export interface StudyResult {
  /** The largest element, mm. */
  size: number;
  nodes: number;
  elements: number;
  mech: Omit<FEResult, "surface"> | null;
  heat: HeatResult | null;
  surface: DisplaySurface;
}

/** A program that meshes the solid of a BREP file: gmsh in the desktop app (gmsh.ts). */
export type Mesher = (brep: string, size: number) => Promise<string>;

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

/** Mesh the solid of the study and solve. */
export async function feSolve(study: FEStudy, mesher: Mesher, onStep?: (what: string) => void): Promise<StudyResult> {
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
        { conductivity: hs.conductivity, fixed: hs.temps.map((t) => ({ surfaces: of(t.faces), T: t.T })), heat: hs.heats.map((h) => ({ surfaces: of(h.faces), power: h.power })), cooled, probes },
        (what) => onStep?.(what),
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
        },
        (what) => onStep?.(what),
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
