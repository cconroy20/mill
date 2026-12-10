// The faces of the solid in a SolidWorks part, with the names SolidWorks gives them.
//
// Each face of the Parasolid solid carries a FACE_ID_2001 attribute: a list of integers (type, feature id, creation
// time of the feature, 0, values), repeated for each level of wrapping. The values record how the feature made the
// face: the sketch entity that swept a side face (type 74), 0 or 1 for the start or end cap of an extrude (type 40), the
// number of a fillet face (type 72), and so on. A shell, mirror or pattern face wraps the name of the face it copies:
// (65, Shell1, t, 0, 74, Boss-Extrude1, t, 0, 10) is the offset of side face 10 of Boss-Extrude1.
//
// Lengths are in millimeters, as in Mill (Parasolid stores meters).
import { extractTransmits } from "./container.ts";
import { readXt, nodeName } from "./xt.ts";
import type { XtFile, XtNode } from "./xt.ts";

type V3 = [number, number, number];

/** One level of a face name: the node id of the feature that made the face, and the values of the feature. */
export interface NamePart {
  feature: number;
  values: number[];
}

export interface SolidFace {
  /** Node id of the face in the Parasolid file. */
  id: number;
  /** The FACE_ID_2001 names of the face, each split into its levels, outermost first. */
  names: NamePart[][];
  /** The raw FACE_ID_2001 integer lists. */
  raw: number[][];
  /** Surface type in Parasolid terms: PLANE, CYLINDER, CONE, SPHERE, TORUS, B_SURFACE, ... */
  type: string;
  /** A point of the surface (plane, cylinder, cone) or its center (sphere, torus). */
  p?: V3;
  /** Plane normal: the normal of the surface, which may point into the solid or out of it. */
  n?: V3;
  /** Plane normal pointing out of the solid. */
  out?: V3;
  /** Axis of a cylinder, cone or torus. */
  a?: V3;
  /** Radius of a cylinder or sphere, minor radius of a torus. */
  r?: number;
  /** Half angle of a cone, radians: the radius grows by tan(half) along the axis. */
  half?: number;
  /** Major radius of a torus. */
  R?: number;
  /** Node ids of the faces across the edges of this face. */
  nb: number[];
}

export interface SolidFaces {
  faces: SolidFace[];
  /** Creation time of each feature that names a face, by node id. */
  times: Map<number, number>;
}

function intAttributes(xt: XtFile, node: XtNode, want: string): number[][] {
  const out: number[][] = [];
  const seen = new Set<number>();
  for (let a = xt.get(node.f.attributes_features); a && !seen.has(a.index); a = xt.get(a.f.next)) {
    seen.add(a.index);
    if (a.type !== 81) continue;
    const id = String(xt.get(xt.get(a.f.definition)?.f.identifier)?.f.string ?? "");
    if (id !== want) continue;
    const ints = (a.f.fields ?? []).map((p: number) => xt.get(p)).filter((v: XtNode | null) => v && v.type === 82);
    out.push(ints.length ? [...ints[0]!.f.values] : []);
  }
  return out;
}

const mm = (v: number[] | undefined): V3 | undefined => (v ? [v[0] * 1000, v[1] * 1000, v[2] * 1000] : undefined);
const dir = (v: number[] | undefined): V3 | undefined => (v ? [v[0], v[1], v[2]] : undefined);

/**
 * Split a FACE_ID_2001 list into its levels. A level starts with the type, then the feature id and its time, then 0;
 * the next level starts where a feature id is followed by its time and 0. `times` gives the times known so far.
 */
export function splitName(L: number[], times: Map<number, number>): NamePart[] {
  const starts = [0];
  for (let p = 4; p + 3 < L.length; p++) if (times.get(L[p + 1]) === L[p + 2] && L[p + 3] === 0) starts.push(p);
  return starts.map((s, k) => ({ feature: L[s + 1], values: L.slice(s + 4, k + 1 < starts.length ? starts[k + 1] : L.length) }));
}

/** The faces of the live solid of a part file (the largest partition), or null if the file holds none. */
export function solidFaces(bytes: Uint8Array): SolidFaces | null {
  const ext = extractTransmits(bytes);
  const part = ext?.transmits.filter((t) => t.kind === "partition").sort((a, b) => b.data.length - a.data.length)[0];
  if (!part) return null;
  const xt = readXt(part.data);
  const faces: SolidFace[] = [];
  for (const n of xt.nodes.values()) {
    if (n.type !== 14) continue;
    const nb = new Set<number>();
    for (const loop of xt.chain(xt.get(n.f.loop), "next")) {
      for (const he of xt.chain(xt.get(loop.f.halfedge), "forward")) {
        const of = xt.get(xt.get(xt.get(he.f.other)?.f.loop)?.f.face);
        if (of && of.index !== n.index) nb.add(of.f.node_id);
      }
    }
    const s = xt.get(n.f.surface);
    const f = s?.f ?? {};
    const face: SolidFace = { id: n.f.node_id, names: [], raw: intAttributes(xt, n, "FACE_ID_2001"), type: s ? nodeName(s.type) : "NONE", nb: [...nb] };
    face.p = mm(f.pvec ?? f.center);
    face.n = dir(f.normal);
    // The face can use its surface either way round: the normal turned by both senses points out of the solid.
    if (face.n) face.out = (n.f.sense === "-") !== (f.sense === "-") ? [-face.n[0], -face.n[1], -face.n[2]] : face.n;
    face.a = dir(f.axis);
    if (f.radius !== undefined) face.r = f.radius * 1000;
    if (f.sin_half_angle !== undefined) face.half = Math.atan2(f.sin_half_angle, f.cos_half_angle);
    if (f.major_radius !== undefined) {
      face.R = f.major_radius * 1000;
      face.r = f.minor_radius * 1000;
    }
    faces.push(face);
  }
  // The time of a feature: the integer after its id at the start of a name.
  const times = new Map<number, number>();
  for (const f of faces) for (const L of f.raw) if (L.length >= 4 && L[3] === 0) times.set(L[1], L[2]);
  // Inner levels may name features that start no name of their own.
  for (const f of faces)
    for (const L of f.raw)
      for (let p = 4; p + 3 < L.length; p++) if (L[p + 3] === 0 && L[p + 2] > 1.2e9 && L[p + 2] < 1.9e9 && !times.has(L[p + 1])) times.set(L[p + 1], L[p + 2]);
  for (const f of faces) f.names = f.raw.map((L) => splitName(L, times));
  return { faces, times };
}
