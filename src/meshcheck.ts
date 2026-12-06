// Checks on a display mesh: closed surface, outward winding, enclosed volume, sane normals.
import type { MeshData } from "./engine.ts";

export interface MeshReport {
  triangles: number;
  vertices: number;
  hasNaN: boolean;
  indexOutOfRange: boolean;
  degenerateTriangles: number;
  /** Edges (after welding coincident vertices) not shared by exactly two triangles. */
  openEdges: number;
  /** Edges traversed twice in the same direction, a sign of inconsistent winding. */
  inconsistentEdges: number;
  /** Volume enclosed by the triangles (divergence theorem); negative if wound inward. */
  volume: number;
  area: number;
  /** Worst misalignment between a vertex normal and the normal of its triangle (degrees). */
  maxNormalDeviationDeg: number;
  nonUnitNormals: number;
}

export function checkMesh(mesh: MeshData, weldTol = 1e-5): MeshReport {
  const { positions: p, normals: nrm, indices: idx } = mesh;
  const nv = p.length / 3;
  const report: MeshReport = {
    triangles: idx.length / 3,
    vertices: nv,
    hasNaN: false,
    indexOutOfRange: false,
    degenerateTriangles: 0,
    openEdges: 0,
    inconsistentEdges: 0,
    volume: 0,
    area: 0,
    maxNormalDeviationDeg: 0,
    nonUnitNormals: 0,
  };
  for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i])) report.hasNaN = true;
  for (let i = 0; i < nrm.length; i++) if (!Number.isFinite(nrm[i])) report.hasNaN = true;
  for (let i = 0; i < idx.length; i++) if (idx[i] >= nv) report.indexOutOfRange = true;
  if (report.hasNaN || report.indexOutOfRange) return report;

  for (let i = 0; i < nv; i++) {
    const l = Math.hypot(nrm[3 * i], nrm[3 * i + 1], nrm[3 * i + 2]);
    if (Math.abs(l - 1) > 1e-3) report.nonUnitNormals++;
  }

  // Weld vertices that coincide in position (faces are meshed separately).
  const weld = new Int32Array(nv);
  const map = new Map<string, number>();
  const q = 1 / weldTol;
  for (let i = 0; i < nv; i++) {
    const key = `${Math.round(p[3 * i] * q)},${Math.round(p[3 * i + 1] * q)},${Math.round(p[3 * i + 2] * q)}`;
    let w = map.get(key);
    if (w === undefined) {
      w = map.size;
      map.set(key, w);
    }
    weld[i] = w;
  }

  const edgeCount = new Map<string, number>();
  const directed = new Map<string, number>();
  let maxDev = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t];
    const b = idx[t + 1];
    const c = idx[t + 2];
    const ax = p[3 * a], ay = p[3 * a + 1], az = p[3 * a + 2];
    const bx = p[3 * b], by = p[3 * b + 1], bz = p[3 * b + 2];
    const cx = p[3 * c], cy = p[3 * c + 1], cz = p[3 * c + 2];
    // Signed volume of the tetrahedron formed with the origin.
    report.volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const twiceArea = Math.hypot(nx, ny, nz);
    report.area += twiceArea / 2;
    const wa = weld[a], wb = weld[b], wc = weld[c];
    // A triangle whose corners weld together has no edges to count. A sliver with three
    // distinct collinear corners still closes the surface, so its edges do count.
    const sliver = twiceArea < 1e-12;
    if (sliver || wa === wb || wb === wc || wa === wc) report.degenerateTriangles++;
    if (wa === wb || wb === wc || wa === wc) continue;
    for (const v of sliver ? [] : [a, b, c]) {
      const d = (nx * nrm[3 * v] + ny * nrm[3 * v + 1] + nz * nrm[3 * v + 2]) / twiceArea;
      const dev = (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
      if (dev > maxDev) maxDev = dev;
    }
    for (const [s, e] of [[wa, wb], [wb, wc], [wc, wa]]) {
      const und = s < e ? `${s}_${e}` : `${e}_${s}`;
      edgeCount.set(und, (edgeCount.get(und) ?? 0) + 1);
      const dir = `${s}_${e}`;
      directed.set(dir, (directed.get(dir) ?? 0) + 1);
    }
  }
  report.maxNormalDeviationDeg = maxDev;
  edgeCount.forEach((n) => {
    if (n !== 2) report.openEdges++;
  });
  directed.forEach((n) => {
    if (n > 1) report.inconsistentEdges++;
  });
  return report;
}
