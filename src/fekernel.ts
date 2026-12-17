// The finite-element analysis on the kernel side (kernelhost.ts): the solid as a BREP file for gmsh, the faces picked
// in the window found among the surfaces of gmsh's mesh, and the solution (fe.ts).
//
// The window knows a face by the id of the face in the solid it shows; the study runs on a kernel of its own, which
// reads the solid back from the BREP file. Writing and reading a BREP keeps the order of the faces, so a face travels
// as its place in the solid's list of faces. Gmsh numbers the faces in its own way: a surface of the mesh belongs to a
// face when points inside its triangles lie on the face.
import { K, R } from "./kernel/index.ts";
import { readMsh, solveFE } from "./fe.ts";
import type { FEMesh, FEResult } from "./fe.ts";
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
export async function feSolve(study: FEStudy, mesher: Mesher, onStep?: (what: string) => void): Promise<FEResult & { size: number }> {
  onStep?.("mesh");
  const body = R.deserializeShape(study.brep);
  try {
    const mesh = readMsh(await mesher(study.brep, study.size));
    const places = [...study.fixed, ...study.loads.flatMap((l) => l.faces), ...study.probes.flat()];
    const map = surfacesOfFaces(body, places, mesh, Math.max(1e-4, 0.02 * study.size));
    const of = (faces: number[]) => [...new Set(faces.flatMap((f) => map.get(f)!))];
    const result = solveFE(mesh, {
      E: study.E,
      nu: study.nu,
      density: study.density,
      gravity: study.gravity,
      fixed: of(study.fixed),
      loads: study.loads.map((l) => ({ surfaces: of(l.faces), force: l.force })),
      probes: study.probes.map(of),
    }, (what) => onStep?.(what));
    return { ...result, size: study.size };
  } finally {
    body.delete?.();
  }
}
