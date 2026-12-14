// A lighter mesh of a part for a scaled model: meshoptimizer's simplifier (Kapoulkine; edge collapses ranked by the
// quadric error of Garland and Heckbert, "Surface Simplification Using Quadric Error Metrics", SIGGRAPH 1997) merges
// triangles. The quadric bounds how far the corners move from the planes of the triangles they replace. The middle of a
// long new triangle remains free to cut a chord across a curved surface; near slivers, whose planes weigh little, the
// corners stray too. So points across each new triangle are measured against the first mesh (a three-mesh-bvh
// tree); where a new triangle strays further than the tolerance, the first mesh's vertices under the triangle are
// held in place and the simplifier runs again. A collapse across a thin wall can also leave an edge open, with more
// triangles along the edge one way than the other. The first mesh's vertices around such an edge are held the same
// way, so the lighter mesh stays as closed as the first.

import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { MeshoptSimplifier } from "meshoptimizer";
import type { Mesh } from "./printcheck.ts";

/** Settles once the simplifier has loaded. */
export const lightenReady: Promise<void> = MeshoptSimplifier.ready;

/** The points at which a new triangle is measured, as weights of its corners: the middles of its four quarters and of its edges. */
const SAMPLES: [number, number, number][] = [
  [1 / 3, 1 / 3, 1 / 3],
  [2 / 3, 1 / 6, 1 / 6],
  [1 / 6, 2 / 3, 1 / 6],
  [1 / 6, 1 / 6, 2 / 3],
  [1 / 2, 1 / 2, 0],
  [0, 1 / 2, 1 / 2],
  [1 / 2, 0, 1 / 2],
];

/**
 * How many times the simplifier may run again, with more vertices held each time, for triangles that stray and for edges
 * left open (each counted apart), before the first mesh is kept. The simplifier's own limit is half the tolerance: on a
 * sphere of radius 10 its chords then stray little past the tolerance, and at the full tolerance they stray 2.4 times as
 * far. Conventions of this program.
 */
const ROUNDS = 6;
const LIMIT = 0.5;

/**
 * The mesh with triangles merged while the surface stays within `tol` of the first mesh, with only the vertices still in
 * use. The same mesh comes back for a mesh of fewer than 64 triangles, where the merge would save less than a tenth of
 * the triangles, and where the lighter mesh would keep less than half the volume. The mesh must be welded (one vertex
 * at each corner), or the seams stay as they are.
 */
export function lighten(m: Mesh, tol: number): Mesh {
  if (!MeshoptSimplifier.supported || m.indices.length < 3 * 64 || !(tol > 0)) return m;
  const indices = m.indices instanceof Uint32Array ? m.indices : Uint32Array.from(m.indices);
  const positions = m.positions instanceof Float32Array ? m.positions : Float32Array.from(m.positions);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  // The tree sorts the triangles of its geometry: a copy keeps those of the mesh in their order.
  const sorted = indices.slice();
  g.setIndex(new THREE.BufferAttribute(sorted, 1));
  let tree: MeshBVH | null = null;
  // The triangles known to lie within the tolerance: those of the first mesh, and those measured in an earlier round.
  let known: Triangles | null = null;
  const q = new THREE.Vector3();
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
  const box = new THREE.Box3();
  const held = new Uint8Array(positions.length / 3);
  const none = new Float32Array(0);
  let open: number | null = null;
  // Hold the vertices of the first mesh within reach of a triangle of the lighter mesh (corners a, b, c at 3 times the
  // index of the vertex).
  const holdNear = (a: number, b: number, c: number) => {
    box.makeEmpty();
    for (const v of [a, b, c]) box.expandByPoint(q.set(positions[v], positions[v + 1], positions[v + 2]));
    box.expandByScalar(tol);
    tree!.shapecast({
      intersectsBounds: (bounds) => bounds.intersectsBox(box),
      intersectsTriangle: (tri, i) => {
        if (tri.intersectsBox(box)) for (let k = 0; k < 3; k++) held[sorted[3 * i + k]] = 1;
        return false;
      },
    });
  };
  let strayRounds = 0, openRounds = 0;
  for (;;) {
    const [fewer] = MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, none, 0, [], held, 0, LIMIT * tol, ["ErrorAbsolute"]);
    if (fewer.length > 0.9 * indices.length) return m;
    tree ??= new MeshBVH(g);
    if (!known) {
      known = new Triangles(positions.length / 3);
      for (let t = 0; t < indices.length; t += 3) known.add(indices[t], indices[t + 1], indices[t + 2]);
    }
    let strays = 0;
    for (let t = 0; t < fewer.length; t += 3) {
      const a = 3 * fewer[t], b = 3 * fewer[t + 1], c = 3 * fewer[t + 2];
      // The corners lie on the first mesh, so a triangle with no edge longer than sqrt(3) tol comes no further than
      // tol from the first mesh.
      const ab = (positions[a] - positions[b]) ** 2 + (positions[a + 1] - positions[b + 1]) ** 2 + (positions[a + 2] - positions[b + 2]) ** 2;
      const bc = (positions[b] - positions[c]) ** 2 + (positions[b + 1] - positions[c + 1]) ** 2 + (positions[b + 2] - positions[c + 2]) ** 2;
      const ca = (positions[c] - positions[a]) ** 2 + (positions[c + 1] - positions[a + 1]) ** 2 + (positions[c + 2] - positions[a + 2]) ** 2;
      if (Math.max(ab, bc, ca) <= 3 * tol * tol || known.has(fewer[t], fewer[t + 1], fewer[t + 2])) continue;
      let far = false;
      for (const [wa, wb, wc] of SAMPLES) {
        q.set(
          wa * positions[a] + wb * positions[b] + wc * positions[c],
          wa * positions[a + 1] + wb * positions[b + 1] + wc * positions[c + 1],
          wa * positions[a + 2] + wb * positions[b + 2] + wc * positions[c + 2],
        );
        // The search skips the parts of the tree further than `tol`, and may still answer with a farther point.
        const near = tree.closestPointToPoint(q, hit, 0, tol);
        if (!near || near.distance > tol) {
          far = true;
          break;
        }
      }
      if (!far) {
        known.add(fewer[t], fewer[t + 1], fewer[t + 2]);
        continue;
      }
      strays++;
      holdNear(a, b, c);
    }
    if (strays) {
      if (++strayRounds > ROUNDS) return m;
      continue;
    }
    const kept = finless(fewer);
    // The first mesh's own open edges are counted once, on the first round that needs the count.
    open ??= openEdges(indices, positions.length / 3).length;
    const loose = openEdges(kept, positions.length / 3);
    if (loose.length > open) {
      if (++openRounds > ROUNDS) return m;
      // The first mesh's vertices are held around each triangle at a corner of an open edge.
      const near = new Set(loose);
      for (let t = 0; t < kept.length; t += 3) if (near.has(kept[t]) || near.has(kept[t + 1]) || near.has(kept[t + 2])) holdNear(3 * kept[t], 3 * kept[t + 1], 3 * kept[t + 2]);
      continue;
    }
    // A wall thinner than twice the tolerance may fold flat; such a mesh keeps less than half the volume of the first.
    return Math.abs(volume(kept, positions)) < KEPT * Math.abs(volume(indices, positions)) ? m : compact(kept, positions);
  }
}

/** The share of the first mesh's volume below which a lighter mesh is set aside. A convention of this program. */
const KEPT = 0.5;

/** The volume a closed mesh encloses (the divergence theorem over the triangles). */
function volume(ix: Uint32Array, p: Float32Array): number {
  let v = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2];
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
      p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/**
 * The corners of the open edges: an edge that fewer triangles run along one way than the other, at a hole or between
 * triangles that face opposite ways. An edge of two triangles each way, where the simplifier pinches a thin part to
 * a line, leaves the mesh closed.
 */
function openEdges(ix: Uint32Array, nv: number): number[] {
  const count = new Map<number, number>();
  for (let t = 0; t < ix.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const key = ix[t + k] * nv + ix[t + ((k + 1) % 3)];
      count.set(key, (count.get(key) ?? 0) + 1);
    }
  const out: number[] = [];
  for (const [key, n] of count) {
    const a = Math.floor(key / nv), b = key % nv;
    if (n !== (count.get(b * nv + a) ?? 0)) out.push(a, b);
  }
  return out;
}

/** A set of triangles, each by its three vertices in any order. */
class Triangles {
  private thirds = new Map<number, number[]>();
  private nv: number;
  constructor(nv: number) {
    this.nv = nv;
  }
  private static sort(a: number, b: number, c: number): [number, number, number] {
    if (a > b) [a, b] = [b, a];
    if (b > c) [b, c] = [c, b];
    if (a > b) [a, b] = [b, a];
    return [a, b, c];
  }
  add(a: number, b: number, c: number): void {
    const [x, y, z] = Triangles.sort(a, b, c);
    const list = this.thirds.get(x * this.nv + y);
    if (!list) this.thirds.set(x * this.nv + y, [z]);
    else if (!list.includes(z)) list.push(z);
  }
  has(a: number, b: number, c: number): boolean {
    const [x, y, z] = Triangles.sort(a, b, c);
    return !!this.thirds.get(x * this.nv + y)?.includes(z);
  }
}

/**
 * The triangles less the fins: a pair of triangles on the same three corners, facing opposite ways, is a fin of no
 * volume that the simplifier leaves now and then, and both go.
 */
function finless(fewer: Uint32Array): Uint32Array {
  const seen = new Map<string, number[]>();
  for (let t = 0; t < fewer.length; t += 3) {
    const [a, b, c] = [fewer[t], fewer[t + 1], fewer[t + 2]];
    const lo = Math.min(a, b, c);
    // The corners from the smallest, in their order: one way round gives (lo, x, y), the other (lo, y, x).
    const [x, y] = lo === a ? [b, c] : lo === b ? [c, a] : [a, b];
    const key = `${lo},${Math.min(x, y)},${Math.max(x, y)}`;
    const list = seen.get(key);
    const way = x < y ? t + 1 : -(t + 1);
    if (!list) seen.set(key, [way]);
    else {
      const k = list.findIndex((w) => Math.sign(w) !== Math.sign(way));
      if (k >= 0) list.splice(k, 1);
      else list.push(way);
    }
  }
  let kept3 = 0;
  for (const list of seen.values()) kept3 += 3 * list.length;
  if (kept3 < fewer.length) {
    const keep = new Uint32Array(kept3);
    let k = 0;
    for (const list of [...seen.values()].flat().map(Math.abs).sort((p, q) => p - q)) {
      keep[k++] = fewer[list - 1];
      keep[k++] = fewer[list];
      keep[k++] = fewer[list + 1];
    }
    return keep;
  }
  return fewer;
}

/** The mesh of the triangles with only the vertices they use. */
function compact(fewer: Uint32Array, positions: Float32Array): Mesh {
  const nv = positions.length / 3;
  const remap = new Int32Array(nv).fill(-1);
  let n = 0;
  for (const i of fewer) if (remap[i] < 0) remap[i] = n++;
  const kept = new Float32Array(3 * n);
  for (let i = 0; i < remap.length; i++)
    if (remap[i] >= 0) {
      kept[3 * remap[i]] = positions[3 * i];
      kept[3 * remap[i] + 1] = positions[3 * i + 1];
      kept[3 * remap[i] + 2] = positions[3 * i + 2];
    }
  const out = new Uint32Array(fewer.length);
  for (let k = 0; k < fewer.length; k++) out[k] = remap[fewer[k]];
  return { positions: kept, indices: out };
}
