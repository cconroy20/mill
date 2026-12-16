// Parasolid topology written as an ISO 10303-21 file (AP214).
//
// Translated to TypeScript from sldprt2step (step/mapper.py), Copyright the sldprt2step authors, Apache License 2.0;
// see NOTICE and LICENSE-APACHE in this folder. Changes: TypeScript; numbers printed as the original prints them, so
// that the two give the same file.
//
// The writer walks BODY > REGION (solid) > SHELL > FACE > LOOP > FIN > EDGE > VERTEX as stored, and writes
// MANIFOLD_SOLID_BREP solids of ADVANCED_FACEs. Exact geometry is written exactly (plane, cylinder, cone, sphere,
// torus, B-surface, swept, spun, offset, line, circle, ellipse, B-curve). Geometry that STEP cannot hold exactly
// (intersection curves, curves in surface parameters, rolling-ball blends) becomes interpolating B-splines, and a
// warning says so; anything else fails with a code.
//
// Orientation (XT Format Reference 5.2.8, 5.3):
// * face normal along the natural normal of the surface <=> face.sense == surface.sense
// * edge direction along the curve direction <=> curve.sense == '+'
// * fin direction along the edge direction <=> fin.sense == '+'
// * edge start = edge.halfedge.other.vertex, edge end = edge.halfedge.vertex
// * the face chain of a shell holds the faces whose normals point out of the region
// The analytic surfaces share the ISO 10303-42 parameters (the cone as Parasolid writes it is CONICAL_SURFACE), so the
// same_sense of a face follows the XT rule directly.
import * as G from "./geom.ts";
import type { Vec, Surface, CurveFn } from "./geom.ts";
import { add, cross, dist, dot, mul, norm, sub, unit } from "./geom.ts";
import { GeomError } from "./geom.ts";
import type { XtFile, XtNode } from "./xt.ts";
import { nodeName } from "./xt.ts";

const SCALE = 1000; // XT meters to STEP millimeters

export class ConvertError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A real in Part 21 syntax: the shortest digits that read back to the same number, as Python's repr gives them. */
export function fmt(x: number): string {
  if (!Number.isFinite(x)) throw new ConvertError("convert_failed", "non-finite number in geometry");
  if (x === 0) return "0.";
  const e = x.toExponential();
  const at = e.indexOf("e");
  const exp = Number(e.slice(at + 1));
  if (exp < -4 || exp >= 16) {
    let mant = e.slice(0, at);
    if (!mant.includes(".")) mant += ".";
    return `${mant}E${exp}`;
  }
  let s = String(x);
  if (!s.includes(".")) s += ".";
  return s;
}
const fmm = (x: number) => fmt(x * SCALE);
const fpt = (p: number[]) => `(${fmm(p[0])},${fmm(p[1])},${fmm(p[2])})`;
const fdir = (p: number[]) => `(${fmt(p[0])},${fmt(p[1])},${fmt(p[2])})`;
const refs = (ids: number[]) => ids.map((i) => `#${i}`).join(",");

class StepWriter {
  lines: string[] = [];
  nextId = 1;
  add(text: string): number {
    const id = this.nextId++;
    this.lines.push(`#${id}=${text};`);
    return id;
  }
  point(p: number[], name = ""): number {
    return this.add(`CARTESIAN_POINT('${name}',${fpt(p)})`);
  }
  direction(d: Vec): number {
    return this.add(`DIRECTION('',${fdir(unit(d))})`);
  }
  axis2(origin: Vec, z: Vec, x: Vec): number {
    // STEP wants x exactly perpendicular to z.
    const zz = unit(z);
    let xx = sub(x, mul(zz, dot(x, zz)));
    if (norm(xx) < 1e-12) xx = G.perp(zz);
    xx = unit(xx);
    const o = this.point(origin);
    const dz = this.direction(zz);
    const dx = this.direction(xx);
    return this.add(`AXIS2_PLACEMENT_3D('',#${o},#${dz},#${dx})`);
  }
}

const isNull = (x: number | null | undefined) => x === null || x === undefined || Math.abs(x - -3.14158e13) < 1e6;

/** A curve evaluator over s in [0, 1]; `approx` marks an interpolated stand-in. */
type Ev = ((s: number) => Vec) & { approx?: boolean };

interface SurfaceInfo {
  stepId: number;
  /** The natural normal of the STEP surface is the natural normal of the XT surface. */
  match: boolean;
  /** An evaluator in the XT parameters, for projections. */
  ev: Surface | null;
  approx: boolean;
}

type Box = [number[], number[]];
type Evs = [Surface, boolean][];

class OffsetEval implements Surface {
  base: Surface;
  off: number;
  constructor(base: Surface, off: number) {
    this.base = base;
    this.off = off;
  }
  eval(u: number, v: number): Vec {
    return add(this.base.eval(u, v), mul(this.base.normal(u, v), this.off));
  }
  normal(u: number, v: number): Vec {
    return this.base.normal(u, v);
  }
  project(p: Vec): [number, number] {
    return this.base.project(p);
  }
}

/**
 * A curve that stands in for a blend support (cliff-edge blends): project(p) gives [t, 0] of the nearest point of the
 * curve, eval gives that point, and the normal points from the foot toward the last point projected, so that an
 * OffsetEval of radius r over this support is the tube of radius r around the curve.
 */
class CurveSupport implements Surface {
  private lastP: Vec | null = null;
  private samples: [number, number[]][] | null = null;
  nc: G.NurbsCurve;
  constructor(nc: G.NurbsCurve) {
    this.nc = nc;
  }
  private grid(): [number, number[]][] {
    if (!this.samples) {
      const n = 512;
      const { t0, t1 } = this.nc;
      this.samples = [];
      for (let i = 0; i <= n; i++) this.samples.push([t0 + ((t1 - t0) * i) / n, this.nc.eval(t0 + ((t1 - t0) * i) / n)]);
    }
    return this.samples;
  }
  eval(u: number): Vec {
    const q = this.nc.eval(Math.min(Math.max(u, this.nc.t0), this.nc.t1));
    return [q[0], q[1], q[2]];
  }
  normal(u: number): Vec {
    const foot = this.eval(u);
    if (!this.lastP) return G.perp(unit(this.nc.evalDeriv(u)[1]));
    const d = sub(this.lastP, foot);
    if (norm(d) < 1e-300) return G.perp(unit(this.nc.evalDeriv(u)[1]));
    return unit(d);
  }
  project(p: Vec): [number, number] {
    this.lastP = p;
    const grid = this.grid();
    let best = 0;
    let db = Infinity;
    for (let i = 0; i < grid.length; i++) {
      const d = dist(grid[i][1], p);
      if (d < db) {
        db = d;
        best = i;
      }
    }
    const t = grid[best][0];
    const h = (this.nc.t1 - this.nc.t0) / (grid.length - 1);
    const f = (tt: number) => {
      const q = this.nc.eval(tt);
      return dist([q[0], q[1], q[2]], p);
    };
    return [G.golden(f, Math.max(this.nc.t0, t - h), Math.min(this.nc.t1, t + h)), 0];
  }
}

function evNurbs(nc: G.NurbsCurve): Ev {
  return (s: number) => {
    const p = nc.eval(nc.t0 + (nc.t1 - nc.t0) * s);
    return p.length === 3 ? [p[0], p[1], p[2]] : [p[0], p[1], 0];
  };
}

class Mapper {
  w = new StepWriter();
  private surf = new Map<number, SurfaceInfo>();
  private vertexIds = new Map<number, number>();
  private edges = new Map<number, [number, number, number]>(); // edge index: [EDGE_CURVE id, start vertex key, end vertex key]
  private blends = new Map<number, G.NurbsSurface>();
  warned = new Map<string, number>();
  faceCount = 0;
  solidCount = 0;
  /** Sheet bodies written as surface models. */
  surfaceCount = 0;

  private xt: XtFile;
  private warnings: string[];
  /** Vertex positions by vertex key, shared by the mappers of one file. */
  private vertexPos: Map<number, Vec>;

  constructor(xt: XtFile, warnings: string[], vertexPos: Map<number, Vec>) {
    this.xt = xt;
    this.warnings = warnings;
    this.vertexPos = vertexPos;
  }

  warn(key: string, text: string): void {
    const n = this.warned.get(key) ?? 0;
    this.warned.set(key, n + 1);
    if (n === 0) this.warnings.push(text);
  }

  /** Counts appended to repeated warnings. */
  finishWarnings(): void {
    this.warnings.forEach((text, i) => {
      for (const [key, n] of this.warned) {
        if (text.startsWith(key + ":") && n > 1 && !text.endsWith("occurrences)")) this.warnings[i] = `${text} (${n} occurrences)`;
      }
    });
  }

  private get(idx: number): XtNode | null {
    return this.xt.get(idx);
  }
  private deref(n: XtNode | null, f: string): XtNode | null {
    return this.xt.deref(n, f);
  }
  private chain(head: XtNode | null, next: string): XtNode[] {
    return this.xt.chain(head, next);
  }

  // --- bodies --------------------------------------------------------------------------------------------------

  /** Every solid of a BODY; the STEP ids of the solids. A sheet body gives one surface model of open shells. */
  convertBody(body: XtNode, name: string): number[] {
    const btype = body.f.body_type;
    if (btype === 3) return [this.convertSheet(body, name)];
    if (btype !== 1) {
      const kind = ({ 2: "wire", 3: "sheet", 6: "general" } as Record<number, string>)[btype] ?? `type ${btype}`;
      throw new ConvertError("empty_step", `body '${name}' is a ${kind} body, not a solid (XT body_type=${btype})`);
    }
    const solids: number[] = [];
    for (const region of this.chain(this.deref(body, "region"), "next")) {
      if (region.f.type !== "S") continue;
      const shells = this.chain(this.deref(region, "shell"), "next");
      if (!shells.length) continue;
      const shellIds: [number, number][] = shells.map((sh) => this.convertShell(sh));
      shellIds.sort((a, b) => b[1] - a[1]);
      const outer = shellIds[0][0];
      const label = (solids.length === 0 ? name : `${name}_${solids.length + 1}`).replace(/'/g, "''");
      if (shellIds.length === 1) solids.push(this.w.add(`MANIFOLD_SOLID_BREP('${label}',#${outer})`));
      else {
        this.warn("void_shells", `void_shells: solid '${name}' has ${shellIds.length - 1} inner void shells (BREP_WITH_VOIDS)`);
        // The faces of an XT void shell already point into the cavity, away from the material, as ISO 10303-42 wants
        // of void shells: they are used as they are (orientation .T.).
        const voids = shellIds.slice(1).map(([sid]) => this.w.add(`ORIENTED_CLOSED_SHELL('',*,#${sid},.T.)`));
        solids.push(this.w.add(`BREP_WITH_VOIDS('${label}',#${outer},(${refs(voids)}))`));
      }
    }
    if (!solids.length) throw new ConvertError("empty_step", `body '${name}' has no solid region with shells`);
    this.solidCount += solids.length;
    return solids;
  }

  /**
   * A sheet body: every shell of every region, as open shells of one SHELL_BASED_SURFACE_MODEL. The faces of a sheet
   * have void on both sides, so the side a shell lists them from does not matter.
   */
  private convertSheet(body: XtNode, name: string): number {
    const shells: number[] = [];
    const seen = new Set<number>();
    for (const region of this.chain(this.deref(body, "region"), "next"))
      for (const sh of this.chain(this.deref(region, "shell"), "next")) {
        if (seen.has(sh.index)) continue;
        seen.add(sh.index);
        if (!this.chain(this.deref(sh, "face"), "next").length && !this.chain(this.deref(sh, "front_face"), "next_front").length) continue;
        shells.push(this.convertShell(sh, true)[0]);
      }
    if (!shells.length) throw new ConvertError("empty_step", `sheet body '${name}' has no faces`);
    this.surfaceCount++;
    return this.w.add(`SHELL_BASED_SURFACE_MODEL('${name.replace(/'/g, "''")}',(${refs(shells)}))`);
  }

  private convertShell(shell: XtNode, open = false): [number, number] {
    const faceIds: number[] = [];
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const box: Box = [lo, hi];
    const seen = new Set<number>();
    for (const face of this.chain(this.deref(shell, "face"), "next")) {
      if (seen.has(face.index)) continue;
      seen.add(face.index);
      faceIds.push(this.convertFace(face, false, box));
    }
    for (const face of this.chain(this.deref(shell, "front_face"), "next_front")) {
      if (seen.has(face.index)) continue;
      seen.add(face.index);
      if (!open) this.warn("front_face", "front_face: shell uses a face from its front side (flipped on output)");
      faceIds.push(this.convertFace(face, true, box));
    }
    if (!faceIds.length) throw new ConvertError("unsupported_topology", `shell #${shell.index} has no faces (acorn/wire shell)`);
    const extent = lo[0] < hi[0] ? dist(lo, hi) : 0;
    return [this.w.add(`${open ? "OPEN_SHELL" : "CLOSED_SHELL"}('',(${refs(faceIds)}))`), extent];
  }

  // --- faces ---------------------------------------------------------------------------------------------------

  private convertFace(face: XtNode, flip: boolean, box: Box): number {
    const surfNode = this.deref(face, "surface");
    if (!surfNode) throw new ConvertError("unsupported_topology", `face id ${face.f.node_id} has no surface (rubber face)`);
    const sinfo = this.surface(surfNode);
    const xtOut = face.f.sense === surfNode.f.sense;
    let sameSense = sinfo.match ? xtOut : !xtOut;
    if (flip) sameSense = !sameSense;
    const loops = this.chain(this.deref(face, "loop"), "next");
    if (!loops.length) throw new ConvertError("unsupported_topology", `face id ${face.f.node_id} (${nodeName(surfNode.type)}) has no loops (unbounded periodic face)`);
    const bounds: [number, number, boolean][] = [];
    for (const loop of loops) {
      const fins = this.finRing(loop);
      if (!fins.length) throw new ConvertError("unsupported_topology", `loop id ${loop.f.node_id} has no fins`);
      if (!this.deref(fins[0], "edge")) {
        // An isolated loop: one vertex.
        const vtx = this.deref(fins[0], "vertex");
        if (!vtx) throw new ConvertError("unsupported_topology", `isolated loop id ${loop.f.node_id} without vertex`);
        const vid = this.vertex(vtx, box);
        bounds.push([this.w.add(`VERTEX_LOOP('',#${vid})`), 0, true]);
        continue;
      }
      const oeIds: number[] = [];
      const elo = [Infinity, Infinity, Infinity];
      const ehi = [-Infinity, -Infinity, -Infinity];
      for (const fin of fins) {
        const edge = this.deref(fin, "edge");
        if (!edge) throw new ConvertError("unsupported_topology", `mixed isolated/ordinary fins in loop id ${loop.f.node_id}`);
        const [ec, sv, ev] = this.edgeCurve(edge, box);
        let orient = fin.f.sense === "+";
        if (flip) orient = !orient;
        oeIds.push(this.w.add(`ORIENTED_EDGE('',*,*,#${ec},${orient ? ".T." : ".F."})`));
        for (const key of [sv, ev]) {
          const p = this.vertexPos.get(key);
          if (!p) continue;
          for (let k = 0; k < 3; k++) {
            elo[k] = Math.min(elo[k], p[k]);
            ehi[k] = Math.max(ehi[k], p[k]);
          }
        }
      }
      if (flip) oeIds.reverse();
      const lid = this.w.add(`EDGE_LOOP('',(${refs(oeIds)}))`);
      bounds.push([lid, elo[0] < ehi[0] ? dist(elo, ehi) : 0, false]);
    }
    // The largest loop is the outer bound.
    let outer = 0;
    for (let i = 1; i < bounds.length; i++) if (bounds[i][1] > bounds[outer][1]) outer = i;
    const boundIds = bounds.map(([lid, , isVertexLoop], i) => {
      if (i === outer && ((!isVertexLoop && bounds.length > 1) || bounds.length === 1)) return this.w.add(`FACE_OUTER_BOUND('',#${lid},.T.)`);
      return this.w.add(`FACE_BOUND('',#${lid},.T.)`);
    });
    this.faceCount++;
    return this.w.add(`ADVANCED_FACE('',(${refs(boundIds)}),#${sinfo.stepId},${sameSense ? ".T." : ".F."})`);
  }

  private finRing(loop: XtNode): XtNode[] {
    const out: XtNode[] = [];
    const seen = new Set<number>();
    for (let cur = this.deref(loop, "halfedge"); cur && !seen.has(cur.index); cur = this.deref(cur, "forward")) {
      seen.add(cur.index);
      out.push(cur);
      if (out.length > 1_000_000) break;
    }
    return out;
  }

  // --- vertices ------------------------------------------------------------------------------------------------

  private vertex(vtx: XtNode, box: Box): number {
    const had = this.vertexIds.get(vtx.index);
    if (had !== undefined) return had;
    const pt = this.deref(vtx, "point");
    if (!pt) throw new ConvertError("unsupported_topology", `vertex id ${vtx.f.node_id} has no point`);
    const p: Vec = pt.f.pvec;
    this.vertexPos.set(vtx.index, p);
    const vid = this.w.add(`VERTEX_POINT('',#${this.w.point(p)})`);
    this.vertexIds.set(vtx.index, vid);
    boxAdd(box, p);
    return vid;
  }

  private syntheticVertex(key: number, p: Vec, box: Box): number {
    const k = -1_000_000 - key;
    const had = this.vertexIds.get(k);
    if (had !== undefined) return had;
    this.vertexPos.set(k, p);
    const vid = this.w.add(`VERTEX_POINT('',#${this.w.point(p)})`);
    this.vertexIds.set(k, vid);
    boxAdd(box, p);
    return vid;
  }

  // --- edges ---------------------------------------------------------------------------------------------------

  private edgeCurve(edge: XtNode, box: Box): [number, number, number] {
    const had = this.edges.get(edge.index);
    if (had) return had;
    const fin = this.deref(edge, "halfedge");
    const other = fin ? this.deref(fin, "other") : null;
    const vEnd = fin ? this.deref(fin, "vertex") : null;
    const vStart = other ? this.deref(other, "vertex") : null;
    let curveNode = this.deref(edge, "curve");
    let tolerant = false;
    if (!curveNode) {
      // A tolerant edge: the fins hold trimmed curves in surface parameters.
      tolerant = true;
      let finCurve = this.deref(fin, "curve");
      if (!finCurve && other) finCurve = this.deref(other, "curve");
      if (!finCurve) throw new ConvertError("unsupported_topology", `edge id ${edge.f.node_id} has neither a curve nor fin curves`);
      curveNode = finCurve;
      this.warn("tolerant_edge", "tolerant_edge: tolerant edges rebuilt from their fin SP-curves");
    }
    const pStart = this.vertexPoint(vStart);
    const pEnd = this.vertexPoint(vEnd);
    let [cid, sameSense, ev] = this.curve(curveNode, pStart, pEnd);
    let vs: number;
    let ve: number;
    let svKey: number;
    let evKey: number;
    if (!vStart || !vEnd) {
      // A ring edge: a closed curve, with one vertex made at the start of the curve.
      vs = ve = this.syntheticVertex(edge.index, ev(0), box);
      svKey = evKey = -1_000_000 - edge.index;
    } else {
      vs = this.vertex(vStart, box);
      ve = this.vertex(vEnd, box);
      svKey = vStart.index;
      evKey = vEnd.index;
      if (tolerant || ev.approx) {
        // An approximated curve takes its direction from the vertices, not from the sense flags.
        const ps = ev(0);
        const pe = ev(1);
        if (dist(ps, pStart!) + dist(pe, pEnd!) > dist(ps, pEnd!) + dist(pe, pStart!)) sameSense = !sameSense;
      }
    }
    const ec = this.w.add(`EDGE_CURVE('',#${vs},#${ve},#${cid},${sameSense ? ".T." : ".F."})`);
    const res: [number, number, number] = [ec, svKey, evKey];
    this.edges.set(edge.index, res);
    return res;
  }

  private vertexPoint(v: XtNode | null): Vec | null {
    if (!v) return null;
    const pt = this.deref(v, "point");
    return pt ? pt.f.pvec : null;
  }

  // --- curves --------------------------------------------------------------------------------------------------

  /** [STEP curve id, the edge runs along the curve, an evaluator over [0, 1]]. */
  private curve(c: XtNode, pStart: Vec | null, pEnd: Vec | null, prange: [number, number] | null = null): [number, boolean, Ev] {
    const t = c.type;
    const sensePos = (c.f.sense ?? "+") === "+";
    const w = this.w;
    if (t === 30) {
      // LINE
      const p: Vec = c.f.pvec;
      const d = unit(c.f.direction);
      const pid = w.point(p);
      const cid = w.add(`LINE('',#${pid},#${w.add(`VECTOR('',#${w.direction(d)},1.)`)})`);
      // The evaluator runs between the vertices when they are known.
      let a = pStart ?? p;
      let b = pEnd ?? add(p, d);
      if (!sensePos) [a, b] = [b, a];
      return [cid, sensePos, (s: number) => G.lerp(a, b, s)];
    }
    if (t === 31) {
      // CIRCLE
      const { center: c0, normal: n, x_axis: x, radius: r } = c.f;
      const cid = w.add(`CIRCLE('',#${w.axis2(c0, n, x)},${fmm(r)})`);
      const xx = unit(x);
      const yy = cross(unit(n), xx);
      return [cid, sensePos, (s: number) => {
        const a = 2 * Math.PI * s;
        return add(c0, add(mul(xx, r * Math.cos(a)), mul(yy, r * Math.sin(a))));
      }];
    }
    if (t === 32) {
      // ELLIPSE
      const { center: c0, normal: n, x_axis: x, major_radius: ar, minor_radius: br } = c.f;
      const cid = w.add(`ELLIPSE('',#${w.axis2(c0, n, x)},${fmm(ar)},${fmm(br)})`);
      const xx = unit(x);
      const yy = cross(unit(n), xx);
      return [cid, sensePos, (s: number) => {
        const a = 2 * Math.PI * s;
        return add(c0, add(mul(xx, ar * Math.cos(a)), mul(yy, br * Math.sin(a))));
      }];
    }
    if (t === 134) {
      // B_CURVE
      let nc = this.nurbsCurve(c);
      if (nc.dim !== 3) throw new ConvertError("unsupported_curve", `2D B-curve id ${c.f.node_id} used directly by an edge`);
      if (prange) nc = restrictCurve(nc, prange);
      return [this.emitBsplineCurve(nc), sensePos, evNurbs(nc)];
    }
    if (t === 133) {
      // TRIMMED_CURVE
      const basis = this.deref(c, "basis_curve");
      if (!basis) throw new ConvertError("unsupported_curve", `trimmed curve id ${c.f.node_id} without basis`);
      const p1: number = c.f.parm_1;
      const p2: number = c.f.parm_2;
      const increasing = p2 > p1;
      const [bsId, , ev] = this.curve(basis, increasing ? c.f.point_1 : c.f.point_2, increasing ? c.f.point_2 : c.f.point_1, [Math.min(p1, p2), Math.max(p1, p2)]);
      // The edge runs from point_1 to point_2 (a trimmed curve has sense '+'); the basis parameter grows from
      // point_1 to point_2 when p2 > p1.
      return [bsId, sensePos ? increasing : !increasing, ev];
    }
    if (t === 38) {
      // INTERSECTION
      let nc: G.NurbsCurve | null = null;
      for (const spIdx of c.f.surface as number[]) {
        const sn = this.get(spIdx);
        if (sn && sn.type === 59) {
          nc = this.blendBoundaryCurve(sn, this.intersectionPoints(c));
          if (nc) break;
        }
      }
      if (!nc) {
        const [pts, tangents] = this.intersectionCurve(c, pStart, pEnd, sensePos);
        nc = G.interpolateCubic(pts, tangents);
      }
      this.warn("intersection_curve", "intersection_curve: surface/surface intersection edges approximated by interpolating cubic splines through the XT chart points");
      const cid = this.emitBsplineCurve(nc);
      const ev = evNurbs(nc);
      ev.approx = true;
      return [cid, sensePos, ev];
    }
    if (t === 137) {
      // SP_CURVE
      const [nc3, exact] = this.spCurve3d(c, prange);
      if (!exact) this.warn("sp_curve", "sp_curve: curves defined in surface parameter space approximated by cubic splines through evaluated points");
      const cid = this.emitBsplineCurve(nc3);
      const ev = evNurbs(nc3);
      ev.approx = !exact;
      return [cid, sensePos, ev];
    }
    if (t === 200) {
      // POLYLINE
      const data = this.deref(c, "data");
      const pv = data ? this.deref(data, "pvec") : null;
      if (!pv) throw new ConvertError("unsupported_curve", `polyline id ${c.f.node_id} without points`);
      const pts: Vec[] = [...pv.f.values];
      const ids = pts.map((p) => w.point(p));
      const cid = w.add(`POLYLINE('',(${refs(ids)}))`);
      return [cid, sensePos, (s: number) => {
        const i = Math.min(Math.trunc(s * (pts.length - 1)), pts.length - 2);
        return G.lerp(pts[i], pts[i + 1], s * (pts.length - 1) - i);
      }];
    }
    if (t === 130) throw new ConvertError("unsupported_curve", `foreign (PE) curve id ${c.f.node_id} cannot be represented`);
    throw new ConvertError("unsupported_curve", `curve node type ${nodeName(t)} (id ${c.f.node_id}) is not supported`);
  }

  private nurbsCurve(c: XtNode): G.NurbsCurve {
    const nb = this.deref(c, "nurbs");
    if (!nb) throw new ConvertError("unsupported_curve", `B-curve id ${c.f.node_id} without NURBS data`);
    const deg: number = nb.f.degree;
    const nv: number = nb.f.n_vertices;
    const vdim: number = nb.f.vertex_dim;
    const rational = !!nb.f.rational;
    const verts: number[] = this.deref(nb, "bspline_vertices")!.f.vertices;
    const mult: number[] = this.deref(nb, "knot_mult")!.f.mult;
    const kn: number[] = this.deref(nb, "knots")!.f.knots;
    const knots = G.expandKnots(kn, mult);
    const ctrl: number[][] = [];
    const weights: number[] | null = rational ? [] : null;
    for (let i = 0; i < nv; i++) {
      const row = verts.slice(i * vdim, (i + 1) * vdim);
      if (rational) {
        const wt = row[row.length - 1];
        ctrl.push(row.slice(0, -1).map((x) => x / wt));
        weights!.push(wt);
      } else ctrl.push(row);
    }
    try {
      return new G.NurbsCurve(deg, ctrl, knots, weights);
    } catch (err) {
      if (err instanceof GeomError) throw new ConvertError("unsupported_curve", `B-curve id ${c.f.node_id}: ${err.message}`);
      throw err;
    }
  }

  private nurbsSurface(s: XtNode): G.NurbsSurface {
    const nb = this.deref(s, "nurbs");
    if (!nb) throw new ConvertError("unsupported_surface", `B-surface id ${s.f.node_id} without NURBS data`);
    const p: number = nb.f.u_degree;
    const q: number = nb.f.v_degree;
    const nu: number = nb.f.n_u_vertices;
    const nvv: number = nb.f.n_v_vertices;
    const vdim: number = nb.f.vertex_dim;
    const rational = !!nb.f.rational;
    const verts: number[] = this.deref(nb, "bspline_vertices")!.f.vertices;
    const uk = G.expandKnots(this.deref(nb, "u_knots")!.f.knots, this.deref(nb, "u_knot_mult")!.f.mult);
    const vk = G.expandKnots(this.deref(nb, "v_knots")!.f.knots, this.deref(nb, "v_knot_mult")!.f.mult);
    const ctrl: Vec[][] = [];
    const weights: number[][] | null = rational ? [] : null;
    for (let i = 0; i < nu; i++) {
      const row: Vec[] = [];
      const wrow: number[] = [];
      for (let j = 0; j < nvv; j++) {
        const k = (i * nvv + j) * vdim;
        const v = verts.slice(k, k + vdim);
        if (rational) {
          const wt = v[v.length - 1];
          row.push([v[0] / wt, v[1] / wt, v[2] / wt]);
          wrow.push(wt);
        } else row.push([v[0], v[1], v[2]]);
      }
      ctrl.push(row);
      if (rational) weights!.push(wrow);
    }
    try {
      return new G.NurbsSurface(p, q, ctrl, uk, vk, weights);
    } catch (err) {
      if (err instanceof GeomError) throw new ConvertError("unsupported_surface", `B-surface id ${s.f.node_id}: ${err.message}`);
      throw err;
    }
  }

  private emitBsplineCurve(nc: G.NurbsCurve): number {
    nc = normalizeCurveKnots(nc.clamped());
    const pts = refs(nc.ctrl.map((p) => this.w.point(p)));
    const distinct: number[] = [];
    const mults: number[] = [];
    for (const k of nc.knots) {
      if (distinct.length && Math.abs(k - distinct[distinct.length - 1]) <= 0) mults[mults.length - 1]++;
      else {
        distinct.push(k);
        mults.push(1);
      }
    }
    const closed = dist(nc.eval(nc.t0), nc.eval(nc.t1)) < 1e-9 ? ".T." : ".F.";
    const kstr = `(${mults.join(",")}),(${distinct.map(fmt).join(",")})`;
    if (nc.weights) {
      const wstr = nc.weights.map(fmt).join(",");
      return this.w.add(`(BOUNDED_CURVE()B_SPLINE_CURVE(${nc.degree},(${pts}),.UNSPECIFIED.,${closed},.F.)B_SPLINE_CURVE_WITH_KNOTS(${kstr},.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${wstr}))REPRESENTATION_ITEM(''))`);
    }
    return this.w.add(`B_SPLINE_CURVE_WITH_KNOTS('',${nc.degree},(${pts}),.UNSPECIFIED.,${closed},.F.,${kstr},.UNSPECIFIED.)`);
  }

  private emitBsplineSurface(ns: G.NurbsSurface): number {
    ns = normalizeSurfaceKnots(ns.clamped());
    const rows = ns.ctrl.map((row) => `(${refs(row.map((p) => this.w.point(p)))})`);
    const grid = `(${rows.join(",")})`;
    const km = (knots: number[]): [string, string] => {
      const d: number[] = [];
      const m: number[] = [];
      for (const k of knots) {
        if (d.length && k === d[d.length - 1]) m[m.length - 1]++;
        else {
          d.push(k);
          m.push(1);
        }
      }
      return [m.join(","), d.map(fmt).join(",")];
    };
    const [um, uk] = km(ns.uKnots);
    const [vm, vk] = km(ns.vKnots);
    let uc = true;
    for (let j = 0; j < ns.nV && uc; j++) uc = dist(ns.ctrl[0][j], ns.ctrl[ns.nU - 1][j]) < 1e-9;
    let vc = true;
    for (let i = 0; i < ns.nU && vc; i++) vc = dist(ns.ctrl[i][0], ns.ctrl[i][ns.nV - 1]) < 1e-9;
    const uclosed = uc ? ".T." : ".F.";
    const vclosed = vc ? ".T." : ".F.";
    if (ns.weights) {
      const wgrid = `(${ns.weights.map((row) => `(${row.map(fmt).join(",")})`).join(",")})`;
      return this.w.add(`(BOUNDED_SURFACE()B_SPLINE_SURFACE(${ns.p},${ns.q},${grid},.UNSPECIFIED.,${uclosed},${vclosed},.F.)B_SPLINE_SURFACE_WITH_KNOTS((${um}),(${vm}),(${uk}),(${vk}),.UNSPECIFIED.)GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE(${wgrid})REPRESENTATION_ITEM('')SURFACE())`);
    }
    return this.w.add(`B_SPLINE_SURFACE_WITH_KNOTS('',${ns.p},${ns.q},${grid},.UNSPECIFIED.,${uclosed},${vclosed},.F.,(${um}),(${vm}),(${uk}),(${vk}),.UNSPECIFIED.)`);
  }

  // --- intersection curves ---------------------------------------------------------------------------------------

  private intersectionPoints(c: XtNode): Vec[] {
    const chart = this.deref(c, "chart");
    if (!chart) throw new ConvertError("unsupported_curve", `intersection curve id ${c.f.node_id} without chart`);
    let pts: Vec[] = (chart.f.hvec as number[][]).map((h) => [...h]);
    const start = this.deref(c, "start");
    const end = this.deref(c, "end");
    // 'T' terminators hold the exact singular end point (just outside the chart); 'L' limits hold the artificial end
    // of the curve, which may also lie beyond the last chart point. 'H' help points belong to closed curves and are
    // passed over.
    if (start && (start.f.type === "T" || start.f.type === "L") && start.f.hvec.length) {
      const q = [...start.f.hvec[0]];
      if (!pts.length || dist(q, pts[0]) > 1e-9) pts = [q, ...pts];
    }
    if (end && (end.f.type === "T" || end.f.type === "L") && end.f.hvec.length) {
      const q = [...end.f.hvec[0]];
      if (!pts.length || dist(q, pts[pts.length - 1]) > 1e-9) pts = [...pts, q];
    }
    const clean: Vec[] = [];
    for (const p of pts) if (!clean.length || dist(clean[clean.length - 1], p) > 1e-10) clean.push(p);
    if (clean.length < 2) throw new ConvertError("unsupported_curve", `intersection curve id ${c.f.node_id} has fewer than two distinct chart points`);
    return clean;
  }

  private intersectionEvaluators(c: XtNode): Evs | null {
    const evs: Evs = [];
    for (const p of c.f.surface as number[]) {
      const sn = this.get(p);
      if (!sn) return null;
      let info: SurfaceInfo;
      try {
        info = this.surface(sn);
      } catch (err) {
        if (err instanceof ConvertError) return null;
        throw err;
      }
      if (!info.ev) return null;
      evs.push([info.ev, sn.f.sense === "+"]);
    }
    return evs;
  }

  /** The iso-curve of an approximated blend along the support that a BLEND_BOUND names. */
  private blendBoundaryCurve(bb: XtNode, refPts: Vec[]): G.NurbsCurve | null {
    const blend = this.deref(bb, "blend");
    if (!blend || blend.type !== 56) return null;
    let ns: G.NurbsSurface;
    try {
      ns = this.blendSurface(blend);
    } catch (err) {
      if (err instanceof ConvertError) return null;
      throw err;
    }
    const spine = this.deref(blend, "spine");
    const swap = !!spine && (spine.f.sense ?? "+") !== "+";
    const supportIndex = 1 - Math.trunc(bb.f.boundary ?? 0);
    const atV0 = (supportIndex === 0) !== swap;
    const col = atV0 ? 0 : ns.nV - 1;
    const ctrl = ns.ctrl.map((row) => [...row[col]]);
    const weights = ns.weights ? ns.weights.map((row) => row[col]) : null;
    let nc = new G.NurbsCurve(ns.p, ctrl, [...ns.uKnots], weights);
    if (refPts.length) {
      const a = nc.eval(nc.t0);
      const b = nc.eval(nc.t1);
      if (dist(a, refPts[0]) + dist(b, refPts[refPts.length - 1]) > dist(a, refPts[refPts.length - 1]) + dist(b, refPts[0])) nc = reverseCurve(nc);
      // The iso-curve must pass through the chart, else it is not this boundary.
      let worst = 0;
      for (const q of refPts) worst = Math.max(worst, curvePointDistance(nc, q));
      if (worst > 2e-6) return null;
    }
    return nc;
  }

  /**
   * Chart points (with terminators), refined on the two surfaces when possible. Of a closed curve, with the ends of the
   * edge given, only the run between them: two edges can share one closed curve, each along a part of the loop.
   */
  private intersectionCurve(c: XtNode, pStart: Vec | null = null, pEnd: Vec | null = null, along = true): [Vec[], Vec[] | null] {
    let pts = this.intersectionPoints(c);
    if (pStart && pEnd) pts = (along ? runOfLoop(pts, pStart, pEnd) : runOfLoop(pts, pEnd, pStart)) ?? pts;
    const evs = this.intersectionEvaluators(c);
    if (!evs) return [pts, null];
    const tans = tangentsFromSurfaces(pts, evs);
    if (!tans) return [pts, null];
    return refineOnSurfaces(pts, tans, evs);
  }

  // --- curves in surface parameters ----------------------------------------------------------------------------

  private spCurve3d(c: XtNode, prange: [number, number] | null): [G.NurbsCurve, boolean] {
    const host = this.deref(c, "surface");
    const bc = this.deref(c, "b_curve");
    if (!host || !bc) throw new ConvertError("unsupported_curve", `SP-curve id ${c.f.node_id} without surface or 2D curve`);
    const c2 = this.nurbsCurve(bc);
    if (c2.dim !== 2) throw new ConvertError("unsupported_curve", `SP-curve id ${c.f.node_id}: embedded curve is not 2D`);
    const ev = this.surface(host).ev;
    if (!ev) throw new ConvertError("unsupported_curve", `SP-curve id ${c.f.node_id} on a surface that cannot be evaluated (${nodeName(host.type)})`);
    let t0 = c2.t0;
    let t1 = c2.t1;
    if (prange) {
      t0 = Math.max(t0, prange[0]);
      t1 = Math.min(t1, prange[1]);
      if (t1 <= t0) {
        t0 = c2.t0;
        t1 = c2.t1;
      }
    }
    if (host.type === 50) {
      // The affine map (u, v) -> P + uX + vY is exact for B-splines.
      const ctrl3 = c2.ctrl.map((p) => ev.eval(p[0], p[1]));
      let nc = new G.NurbsCurve(c2.degree, ctrl3, [...c2.knots], c2.weights ? [...c2.weights] : null);
      if (prange) nc = restrictCurve(nc, [t0, t1]);
      return [nc, true];
    }
    const pointTangent = (t: number): [Vec, Vec] => {
      const [[u, v], [du, dv]] = c2.evalDeriv(t);
      if (ev instanceof G.NurbsSurfaceAdapter) {
        const [S, Su, Sv] = ev.s.evalDerivs(u, v);
        return [S, add(mul(Su, du), mul(Sv, dv))];
      }
      const S = ev.eval(u, v);
      const h = 1e-7;
      const S2 = ev.eval(u + du * h, v + dv * h);
      return [S, mul(sub(S2, S), 1 / h)];
    };
    // Adaptive sampling: the knots and a base grid, split until the midpoint of the cubic Hermite segment is within
    // 1e-7 m of the exact point.
    const n0 = Math.max(8, 4 * Math.max(1, c2.ctrl.length));
    const start = new Set<number>([t0, t1]);
    for (const k of c2.knots) if (t0 < k && k < t1) start.add(k);
    for (let i = 0; i <= n0; i++) start.add(t0 + ((t1 - t0) * i) / n0);
    let params = [...start].sort((a, b) => a - b);
    const data = new Map<number, [Vec, Vec]>();
    for (const t of params) data.set(t, pointTangent(t));
    const stack: [number, number][] = [];
    for (let i = 0; i < params.length - 1; i++) stack.push([params[i], params[i + 1]]);
    let budget = 0;
    while (stack.length && budget < 20000) {
      const [a, b] = stack.pop()!;
      budget++;
      const [pa, ta] = data.get(a)!;
      const [pb, tb] = data.get(b)!;
      const m = 0.5 * (a + b);
      const [pm, tm] = pointTangent(m);
      const hm = hermiteMid(pa, ta, pb, tb);
      if (dist(hm, pm) > 1e-7 && b - a > 1e-9 * (t1 - t0)) {
        data.set(m, [pm, tm]);
        stack.push([a, m]);
        stack.push([m, b]);
      }
    }
    params = [...data.keys()].sort((a, b) => a - b);
    const pts = params.map((t) => data.get(t)![0]);
    const tans = params.map((t, i) => {
      const tv = data.get(t)![1];
      if (norm(tv) < 1e-14) return unit(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
      return unit(tv);
    });
    return [G.interpolateCubic(pts, tans), false];
  }

  // --- surfaces ------------------------------------------------------------------------------------------------

  private surface(s: XtNode): SurfaceInfo {
    const had = this.surf.get(s.index);
    if (had) return had;
    const info = this.makeSurface(s);
    this.surf.set(s.index, info);
    return info;
  }

  private makeSurface(s: XtNode): SurfaceInfo {
    const t = s.type;
    const w = this.w;
    const f = s.f;
    const info = (stepId: number, match: boolean, ev: Surface | null, approx = false): SurfaceInfo => ({ stepId, match, ev, approx });
    if (t === 50) {
      const ev = new G.Plane(f.pvec, f.normal, f.x_axis);
      return info(w.add(`PLANE('',#${w.axis2(ev.p, ev.n, ev.x)})`), true, ev);
    }
    if (t === 51) {
      const ev = new G.Cylinder(f.pvec, f.axis, f.radius, f.x_axis);
      return info(w.add(`CYLINDRICAL_SURFACE('',#${w.axis2(ev.p, ev.a, ev.x)},${fmm(ev.r)})`), true, ev);
    }
    if (t === 52) {
      const ev = new G.Cone(f.pvec, f.axis, f.radius, f.sin_half_angle, f.cos_half_angle, f.x_axis);
      const half = Math.atan2(ev.sin, ev.cos);
      return info(w.add(`CONICAL_SURFACE('',#${w.axis2(ev.p, ev.a, ev.x)},${fmm(ev.r)},${fmt(half)})`), true, ev);
    }
    if (t === 53) {
      const ev = new G.Sphere(f.center, f.radius, f.axis, f.x_axis);
      return info(w.add(`SPHERICAL_SURFACE('',#${w.axis2(ev.c, ev.a, ev.x)},${fmm(ev.r)})`), true, ev);
    }
    if (t === 54) {
      const ev = new G.Torus(f.center, f.axis, f.major_radius, f.minor_radius, f.x_axis);
      if (ev.R > ev.rr) return info(w.add(`TOROIDAL_SURFACE('',#${w.axis2(ev.c, ev.a, ev.x)},${fmm(ev.R)},${fmm(ev.rr)})`), true, ev);
      // An apple: the outer part of a self-intersecting torus, with the same parameters.
      if (ev.R > 0) return info(w.add(`DEGENERATE_TOROIDAL_SURFACE('',#${w.axis2(ev.c, ev.a, ev.x)},${fmm(ev.R)},${fmm(ev.rr)},.T.)`), true, ev);
      // A lemon (R < 0): the surface of revolution of the arc of the generating circle from tip to tip, on the near side
      // of the axis. The circle point at angle v is the XT point (0, v). OpenCASCADE reads a lemon written as a
      // DEGENERATE_TOROIDAL_SURFACE as the whole self-intersecting torus and closes a dome (a face with a VERTEX_LOOP
      // at a tip) at one of the two tips only. A dome that ends at the other tip then covered most of the torus. The
      // stored solid of a lens barrel read with 9000 times the volume of the part. The tips of the arc are the ends of
      // the parameter range of the surface of revolution, where OpenCASCADE closes such a dome. The natural normal,
      // (rotation) x (arc), points away from the axis on the lemon, as the XT normal does.
      const tip = Math.acos(-ev.R / ev.rr);
      const circle = w.add(`CIRCLE('',#${w.axis2(add(ev.c, mul(ev.x, ev.R)), cross(ev.x, ev.a), ev.x)},${fmm(ev.rr)})`);
      const arc = w.add(`TRIMMED_CURVE('',#${circle},(PARAMETER_VALUE(${fmt(-tip)})),(PARAMETER_VALUE(${fmt(tip)})),.T.,.PARAMETER.)`);
      const sid = w.add(`SURFACE_OF_REVOLUTION('',#${arc},#${w.add(`AXIS1_PLACEMENT('',#${w.point(ev.c)},#${w.direction(ev.a)})`)})`);
      this.warn("lemon_torus", "lemon_torus: inner self-intersecting torus written as the surface turned by its arc");
      return info(sid, true, ev);
    }
    if (t === 124) {
      const ns = this.nurbsSurface(s);
      const sid = this.emitBsplineSurface(ns);
      let ext: [number, number, number, number] | null = null;
      const data = this.deref(s, "data");
      if (data) {
        const eu = data.f.extended_uint;
        const ev_ = data.f.extended_vint;
        if (eu && ev_ && !isNull(eu[0]) && !isNull(ev_[0])) {
          const du = ns.u1 - ns.u0;
          const dv = ns.v1 - ns.v0;
          ext = [Math.min(eu[0], ns.u0 - 0.25 * du), Math.max(eu[1], ns.u1 + 0.25 * du), Math.min(ev_[0], ns.v0 - 0.25 * dv), Math.max(ev_[1], ns.v1 + 0.25 * dv)];
        }
      }
      return info(sid, true, new G.NurbsSurfaceAdapter(ns, ext));
    }
    if (t === 67) {
      // SWEPT_SURF
      const section = this.deref(s, "section");
      if (!section) throw new ConvertError("unsupported_surface", `swept surface id ${f.node_id} without section curve`);
      const [secId] = this.curve(section, null, null);
      const cev = this.curveParamEvaluator(section);
      const sweep = unit(f.sweep);
      const sid = w.add(`SURFACE_OF_LINEAR_EXTRUSION('',#${secId},#${w.add(`VECTOR('',#${w.direction(sweep)},1.)`)})`);
      return info(sid, true, cev ? new G.SweptSurface(cev[0], cev[1], cev[2], sweep) : null);
    }
    if (t === 68) {
      // SPUN_SURF
      const profile = this.deref(s, "profile");
      if (!profile) throw new ConvertError("unsupported_surface", `spun surface id ${f.node_id} without profile curve`);
      const [profId] = this.curve(profile, null, null);
      const cev = this.curveParamEvaluator(profile);
      const base: Vec = f.base;
      const axis = unit(f.axis);
      const bp = w.point(base);
      const sid = w.add(`SURFACE_OF_REVOLUTION('',#${profId},#${w.add(`AXIS1_PLACEMENT('',#${bp},#${w.direction(axis)})`)})`);
      return info(sid, true, cev ? new G.SpunSurface(cev[0], cev[1], cev[2], base, axis) : null);
    }
    if (t === 60) {
      // OFFSET_SURF
      const under = this.deref(s, "surface");
      if (!under) throw new ConvertError("unsupported_surface", `offset surface id ${f.node_id} without underlying surface`);
      const uinfo = this.surface(under);
      let off: number = f.offset;
      if ((under.f.sense ?? "+") !== "+") off = -off;
      // STEP offsets along the natural normal of the basis; when the basis STEP surface has the opposite natural
      // normal, the offset changes sign.
      const stepOff = uinfo.match ? off : -off;
      const sid = w.add(`OFFSET_SURFACE('',#${uinfo.stepId},${fmm(stepOff)},.F.)`);
      return info(sid, uinfo.match, uinfo.ev ? new OffsetEval(uinfo.ev, off) : null);
    }
    if (t === 56) {
      // BLENDED_EDGE
      const ns = this.blendSurface(s);
      const sid = this.emitBsplineSurface(ns);
      this.warn("rolling_ball_blend", "rolling_ball_blend: exact rolling-ball blend surfaces approximated by interpolating rational B-spline surfaces (exact circular cross-sections)");
      const du = ns.u1 - ns.u0;
      const dv = ns.v1 - ns.v0;
      return info(sid, true, new G.NurbsSurfaceAdapter(ns, [ns.u0 - 0.5 * du, ns.u1 + 0.5 * du, ns.v0 - 0.75 * dv, ns.v1 + 0.75 * dv]), true);
    }
    if (t === 59) throw new ConvertError("unsupported_surface", `blend boundary surface id ${f.node_id} used as a face surface`);
    if (t === 120) throw new ConvertError("unsupported_surface", `foreign (PE) surface id ${f.node_id} cannot be represented`);
    if (t === 201) throw new ConvertError("unsupported_surface", `mesh (facet) surface id ${f.node_id} is not a B-rep surface`);
    throw new ConvertError("unsupported_surface", `surface node type ${nodeName(t)} (id ${f.node_id}) is not supported`);
  }

  /** [t -> [point, tangent], t0, t1] in the curve's own parameter, for analytic curves and B-curves. */
  private curveParamEvaluator(c: XtNode): [CurveFn, number, number] | null {
    const t = c.type;
    if (t === 30) {
      const p: Vec = c.f.pvec;
      const d = unit(c.f.direction);
      return [(tt) => [add(p, mul(d, tt)), d], -1e3, 1e3];
    }
    if (t === 31) {
      const c0: Vec = c.f.center;
      const n = unit(c.f.normal);
      const x = unit(c.f.x_axis);
      const r: number = c.f.radius;
      const y = cross(n, x);
      return [(tt) => [add(c0, add(mul(x, r * Math.cos(tt)), mul(y, r * Math.sin(tt)))), add(mul(x, -r * Math.sin(tt)), mul(y, r * Math.cos(tt)))], 0, 2 * Math.PI];
    }
    if (t === 32) {
      const c0: Vec = c.f.center;
      const n = unit(c.f.normal);
      const x = unit(c.f.x_axis);
      const a: number = c.f.major_radius;
      const b: number = c.f.minor_radius;
      const y = cross(n, x);
      return [(tt) => [add(c0, add(mul(x, a * Math.cos(tt)), mul(y, b * Math.sin(tt)))), add(mul(x, -a * Math.sin(tt)), mul(y, b * Math.cos(tt)))], 0, 2 * Math.PI];
    }
    if (t === 134) {
      const nc = this.nurbsCurve(c);
      if (nc.dim !== 3) return null;
      return [(tt) => nc.evalDeriv(tt), nc.t0, nc.t1];
    }
    return null;
  }

  // --- rolling-ball blends -------------------------------------------------------------------------------------

  private blendSurface(s: XtNode): G.NurbsSurface {
    const had = this.blends.get(s.index);
    if (had) return had;
    const nid = s.f.node_id;
    const spine = this.deref(s, "spine");
    if (!spine) throw new ConvertError("unsupported_surface", `blend surface id ${nid} without spine`);
    const supports = (s.f.surface as number[]).map((p) => this.get(p));
    if (supports.some((x) => !x)) throw new ConvertError("unsupported_surface", `blend surface id ${nid} with missing support surface`);
    const supEv: Surface[] = [];
    for (const sn of supports as XtNode[]) {
      if (sn.type === 56 && (sn.f.range as number[]).every((x) => Math.abs(x) < 1e-12)) {
        // A cliff edge: the spine of the degenerate blend is the sharp edge that the ball rolls on.
        supEv.push(this.curveSupport(sn));
        this.warn("cliff_edge_blend", "cliff_edge_blend: cliff-edge blends built as rolling-ball blends between a face and the cliff edge curve");
        continue;
      }
      const inf = this.surface(sn);
      if (!inf.ev) throw new ConvertError("unsupported_surface", `blend surface id ${nid}: support ${nodeName(sn.type)} cannot be evaluated`);
      supEv.push(inf.ev);
    }
    const rng: number[] = s.f.range;
    // The spine lies on the supports offset by range[k] along their normals, turned by their senses.
    const offsets: Evs = (supports as XtNode[]).map((sn, k) => [new OffsetEval(supEv[k], rng[k] * ((sn.f.sense ?? "+") === "+" ? 1 : -1)), true]);
    const [spinePts, spineFn] = this.spineSamples(spine, s, offsets);
    if (spinePts.length < 2) throw new ConvertError("unsupported_surface", `blend surface id ${nid}: spine too short`);
    const swap = (spine.f.sense ?? "+") !== "+";
    const expect = Math.max(Math.abs(rng[0]), Math.abs(rng[1]));
    const valid1 = (r0: number, r1: number) => Math.abs(r0 - r1) <= 0.02 * Math.max(r0, r1) + 1e-9 && (expect === 0 || (Math.abs(r0 - expect) <= 0.02 * expect && Math.abs(r1 - expect) <= 0.02 * expect));
    const feetOf = (cpt: Vec): [Vec, Vec] => {
      const feet = supEv.map((ev) => {
        const [u, v] = ev.project(cpt);
        return ev.eval(u, v);
      });
      return swap ? [feet[1], feet[0]] : [feet[0], feet[1]];
    };
    type Sample = [Vec, Vec, Vec, boolean, number, number];
    const samples: Sample[] = [];
    for (const cpt of spinePts) {
      let [f0, f1] = feetOf(cpt);
      let r0 = dist(f0, cpt);
      let r1 = dist(f1, cpt);
      let ok = valid1(r0, r1);
      if (!ok) {
        const feet = supEv.map((ev) => carefulProject(ev, cpt));
        [f0, f1] = swap ? [feet[1], feet[0]] : [feet[0], feet[1]];
        r0 = dist(f0, cpt);
        r1 = dist(f1, cpt);
        ok = valid1(r0, r1);
      }
      samples.push([cpt, f0, f1, ok, r0, r1]);
    }
    // The longest run of valid cross-sections.
    let run: [number, number] = [0, 0];
    for (let i = 0; i < samples.length; ) {
      if (samples[i][3]) {
        let j = i;
        while (j < samples.length && samples[j][3]) j++;
        if (j - i > run[1] - run[0]) run = [i, j];
        i = j;
      } else i++;
    }
    const nValid = run[1] - run[0];
    if (nValid < 2 || nValid < 0.5 * samples.length) {
      const bad = samples.find((x) => !x[3]) ?? samples[0];
      throw new ConvertError("unsupported_surface", `blend surface id ${nid}: support foot points are not at the blend radius along the spine (${bad?.[4]} vs ${bad?.[5]} m, expected ${expect}; ${nValid} of ${samples.length} cross-sections valid); blend type ${s.f.blend_type}`);
    }
    if (nValid < samples.length) this.warn("blend_trimmed", "blend_trimmed: rolling-ball blend spines trimmed where they overshoot a bounded support surface");
    const valid = samples.slice(run[0], run[1]);
    let maxAng = 0;
    for (const [cpt, f0, f1] of valid) maxAng = Math.max(maxAng, sectionAngle(cpt, f0, f1));
    if (maxAng <= 0) throw new ConvertError("unsupported_surface", `blend surface id ${nid}: every cross-section is degenerate`);
    const nseg = Math.max(1, Math.trunc(Math.ceil(maxAng / (Math.PI / 2) - 1e-9)));
    const rowOf = (cpt: Vec, f0: Vec, f1: Vec): G.NurbsCurve => {
      const r = 0.5 * (dist(f0, cpt) + dist(f1, cpt));
      const xv = unit(sub(f0, cpt));
      const d1 = sub(f1, cpt);
      let yv = sub(d1, mul(xv, dot(d1, xv)));
      if (norm(yv) < 1e-7 * r) return degenerateArc(add(cpt, mul(xv, r)), nseg);
      yv = unit(yv);
      const ang = Math.atan2(dot(d1, yv), dot(d1, xv));
      if (ang <= 1e-9) return degenerateArc(add(cpt, mul(xv, r)), nseg);
      return G.arcNurbs(cpt, xv, yv, r, 0, ang, nseg);
    };
    type Entry = [Vec, G.NurbsCurve, number];
    let entries: Entry[] = valid.map(([cpt, f0, f1], k) => [cpt, rowOf(cpt, f0, f1), (run[0] + k) / (samples.length - 1)]);
    // Drop coincident spine samples.
    const dedup: Entry[] = [entries[0]];
    for (const e of entries.slice(1)) if (dist(e[0], dedup[dedup.length - 1][0]) > 1e-12) dedup.push(e);
    entries = dedup;
    if (entries.length < 2) throw new ConvertError("unsupported_surface", `blend surface id ${nid}: spine too short`);
    const build = (ents: Entry[]): [G.NurbsSurface, number[]] => {
      // Coincident spine samples would give steps of zero length in the parameter.
      const kept: Entry[] = [ents[0]];
      for (const e of ents.slice(1)) if (dist(e[0], kept[kept.length - 1][0]) > 1e-10) kept.push(e);
      ents.splice(0, ents.length, ...kept);
      // A spine that closes on itself: the last cross-section is the first, exactly. Two cross-sections found apart can
      // differ by more than the kernel's tolerance for one point, and the kernel then takes the surface for an open
      // one, splits the face of the blend and cannot mesh either piece.
      const n = ents.length - 1;
      if (n > 1 && dist(ents[0][0], ents[n][0]) < 1e-9) ents[n] = [ents[0][0], ents[0][1], ents[n][2]];
      const params = [0];
      for (let i = 1; i < ents.length; i++) params.push(params[params.length - 1] + dist(ents[i - 1][0], ents[i][0]));
      try {
        return [G.interpolateCubicSurfaceRows(ents.map((e) => e[1]), params), params];
      } catch (err) {
        if (err instanceof GeomError) throw new ConvertError("unsupported_surface", `blend surface id ${nid}: ${err.message}`);
        throw err;
      }
    };
    let [ns, params] = build(entries);
    const spineIsInt = spine.type === 38;
    let prevWorst = Infinity;
    for (let round = 0; round < 4; round++) {
      if (entries.length >= 240) break;
      const inserts: [number, number, Entry][] = [];
      let roundWorst = 0;
      for (let i = 0; i < entries.length - 1; i++) {
        const ca = entries[i][0];
        const cb = entries[i + 1][0];
        if (dist(ca, cb) < 1e-7) continue;
        // The exact middle spine point: the chord midpoint projected onto the offset surfaces (intersection spines),
        // or the curve evaluated (analytic spines).
        const m = G.lerp(ca, cb, 0.5);
        const tm = 0.5 * (entries[i][2] + entries[i + 1][2]);
        const q = spineIsInt ? projectBoth(m, offsets) : spineFn!(tm);
        if (!q || dist(q, m) > 0.5 * dist(ca, cb)) continue;
        if (dist(q, ca) < 1e-9 || dist(q, cb) < 1e-9) continue;
        const [f0, f1] = feetOf(q);
        const r0 = dist(f0, q);
        const r1 = dist(f1, q);
        if (Math.abs(r0 - r1) > 0.02 * Math.max(r0, r1) + 1e-9) continue;
        const row = rowOf(q, f0, f1);
        const um = 0.5 * (params[i] + params[i + 1]);
        let worst = 0;
        for (let k = 0; k < 5; k++) {
          const vv = k / 4;
          worst = Math.max(worst, dist(row.eval(vv), ns.eval(um, vv)));
        }
        roundWorst = Math.max(roundWorst, worst);
        if (worst > 1e-6) inserts.push([i, worst, [q, row, tm]]);
      }
      if (!inserts.length || (roundWorst > 0.75 * prevWorst && round > 0)) break;
      prevWorst = roundWorst;
      inserts.sort((a, b) => b[1] - a[1]);
      const room = Math.max(0, 240 - entries.length);
      const chosen = inserts.slice(0, room).sort((a, b) => a[0] - b[0]);
      for (let k = chosen.length - 1; k >= 0; k--) entries.splice(chosen[k][0] + 1, 0, chosen[k][2]);
      [ns, params] = build(entries);
    }
    this.blends.set(s.index, ns);
    return ns;
  }

  private curveSupport(dblend: XtNode): CurveSupport {
    const spine = this.deref(dblend, "spine");
    if (!spine) throw new ConvertError("unsupported_surface", `degenerate blend id ${dblend.f.node_id} without spine`);
    let nc: G.NurbsCurve;
    if (spine.type === 38) {
      const [pts, tans] = this.intersectionCurve(spine);
      nc = G.interpolateCubic(pts, tans);
    } else {
      const cev = this.curveParamEvaluator(spine);
      if (!cev) throw new ConvertError("unsupported_surface", `cliff edge curve of type ${nodeName(spine.type)} cannot be evaluated`);
      let [fn, t0, t1] = cev;
      if (spine.type === 30) [t0, t1] = [-1, 1];
      const n = 256;
      const pts: Vec[] = [];
      const tans: Vec[] = [];
      for (let i = 0; i <= n; i++) pts.push(fn(t0 + ((t1 - t0) * i) / n)[0]);
      for (let i = 0; i <= n; i++) tans.push(unit(fn(t0 + ((t1 - t0) * i) / n)[1]));
      nc = G.interpolateCubic(pts, tans);
    }
    return new CurveSupport(nc);
  }

  private spineSamples(spine: XtNode, blend: XtNode, offsets: Evs): [Vec[], ((s: number) => Vec) | null] {
    const t = spine.type;
    if (t === 38) {
      let pts = this.intersectionPoints(spine);
      const tans = tangentsFromSurfaces(pts, offsets);
      if (tans) [pts] = refineOnSurfaces(pts, tans, offsets, 5e-8, 32);
      return [pts, null];
    }
    const cev = this.curveParamEvaluator(spine);
    if (!cev) throw new ConvertError("unsupported_surface", `blend spine of type ${nodeName(t)} cannot be sampled`);
    let [fn, t0, t1] = cev;
    const periodic = t === 31 || t === 32;
    // LIMIT nodes bound the spine when the blend does not use the whole curve.
    const lims: Vec[] = [];
    for (const key of ["start", "end"]) {
      const ln = this.deref(blend, key);
      if (ln && ln.f.hvec?.length) lims.push([...ln.f.hvec[0]]);
    }
    if (lims.length === 2) {
      const ta = curveParamOfPoint(fn, t0, t1, lims[0]);
      let tb = curveParamOfPoint(fn, t0, t1, lims[1]);
      if (periodic && tb <= ta) tb += 2 * Math.PI;
      [t0, t1] = [ta, tb];
    } else if (t === 30) [t0, t1] = [-1, 1];
    const n = 64;
    const pts: Vec[] = [];
    for (let i = 0; i <= n; i++) pts.push(fn(t0 + ((t1 - t0) * i) / n)[0]);
    const a = t0;
    const b = t1;
    return [pts, (s) => fn(a + (b - a) * s)[0]];
  }

  // --- the file ------------------------------------------------------------------------------------------------

  headerEntities(): { app: number; pc: number; pdc: number; geo: number } {
    const w = this.w;
    const app = w.add("APPLICATION_CONTEXT('automotive_design')");
    w.add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2003,#${app})`);
    const pc = w.add(`PRODUCT_CONTEXT('',#${app},'mechanical')`);
    const pdc = w.add(`PRODUCT_DEFINITION_CONTEXT('detailed design',#${app},'design')`);
    const mm = w.add("(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))");
    const rad = w.add("(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))");
    const sr = w.add("(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())");
    const unc = w.add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-05),#${mm},'distance_accuracy_value','Maximum model space distance between geometric entities at asserted connectivities')`);
    const geo = w.add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#${mm},#${rad},#${sr}))REPRESENTATION_CONTEXT('Context3D','3D'))`);
    return { app, pc, pdc, geo };
  }
}

/**
 * The run of a closed chain of points (first point = last) from `a` forward to `b`, each placed on the chain where it
 * lies nearest; null for an open chain, or for ends too close together to tell the run apart.
 */
function runOfLoop(pts: Vec[], a: Vec, b: Vec): Vec[] | null {
  const n = pts.length - 1;
  if (n < 3 || dist(pts[0], pts[n]) > 1e-9 || dist(a, b) < 1e-9) return null;
  // Where a point lies along the chain: the index of its segment plus the fraction of the way along it.
  const at = (p: Vec): number => {
    let best = Infinity;
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const q = pts[i];
      const d = sub(pts[i + 1], q);
      const len2 = dot(d, d);
      const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, q), d) / len2)) : 0;
      const e = dist(p, add(q, mul(d, t)));
      if (e < best) {
        best = e;
        pos = i + t;
      }
    }
    return pos;
  };
  const sa = at(a);
  let sb = at(b);
  if (sb <= sa) sb += n;
  const out: Vec[] = [a];
  for (let k = Math.floor(sa) + 1; k < sb; k++) {
    const q = pts[k % n];
    if (dist(q, a) > 1e-9 && dist(q, b) > 1e-9) out.push(q);
  }
  out.push(b);
  return out;
}

function boxAdd(box: Box, p: Vec): void {
  const [lo, hi] = box;
  for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], p[k]);
    hi[k] = Math.max(hi[k], p[k]);
  }
}

/** The middle of the cubic Hermite segment with unit tangents scaled by the chord length. */
function hermiteMid(pa: Vec, ta: Vec, pb: Vec, tb: Vec): Vec {
  const c = dist(pa, pb);
  const ua = norm(ta) > 1e-300 ? unit(ta) : ta;
  const ub = norm(tb) > 1e-300 ? unit(tb) : tb;
  return add(mul(add(pa, pb), 0.5), mul(sub(ua, ub), c / 8));
}

/** The unit tangents of the intersection of two surfaces at the given points. */
function tangentsFromSurfaces(pts: Vec[], evs: Evs): Vec[] | null {
  const out: Vec[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    let t: Vec;
    try {
      const ns = evs.map(([ev, pos]) => {
        const [u, v] = ev.project(pts[i]);
        const nn = ev.normal(u, v);
        return pos ? nn : mul(nn, -1);
      });
      t = cross(ns[0], ns[1]);
    } catch (err) {
      if (err instanceof GeomError) return null;
      throw err;
    }
    const ref = n > 1 ? sub(pts[Math.min(i + 1, n - 1)], pts[Math.max(i - 1, 0)]) : [0, 0, 0];
    if (norm(t) < 1e-6) {
      // Parallel normals (a terminator, or tangency): the direction of the chart.
      if (norm(ref) < 1e-300) return null;
      out.push(unit(ref));
      continue;
    }
    t = unit(t);
    if (norm(ref) > 1e-300 && dot(t, ref) < 0) t = mul(t, -1);
    out.push(t);
  }
  return out;
}

/** After a projection: the foot was inside the parameter domain of the surface. */
function insideDomain(ev: Surface): boolean {
  if (ev instanceof G.NurbsSurfaceAdapter && ev.last) {
    const s = ev.s;
    const [u, v] = ev.last;
    const du = (s.u1 - s.u0) * 0.01;
    const dv = (s.v1 - s.v0) * 0.01;
    return s.u0 - du <= u && u <= s.u1 + du && s.v0 - dv <= v && v <= s.v1 + dv;
  }
  if (ev instanceof OffsetEval) return insideDomain(ev.base);
  return true;
}

/** Alternating projection onto two surfaces; null when it does not converge, or the foot leaves the domain of a
 *  NURBS surface. */
function projectBoth(p: Vec, evs: Evs): Vec | null {
  let q = p;
  let moved = 1;
  for (let it = 0; it < 80; it++) {
    moved = 0;
    for (const [ev] of evs) {
      const [u, v] = ev.project(q);
      const r = ev.eval(u, v);
      moved = Math.max(moved, dist(q, r));
      q = r;
    }
    if (moved < 1e-12) break;
  }
  if (moved > 1e-10) return null;
  for (const [ev] of evs) if (!insideDomain(ev)) return null;
  return q;
}

/** Exact intersection points added until the Hermite spline is within tol. */
function refineOnSurfaces(pts: Vec[], tans: Vec[], evs: Evs, tol = 1e-7, minSegments = 0): [Vec[], Vec[]] {
  const segs: [Vec, Vec, Vec, Vec][] = [];
  for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], tans[i], pts[i + 1], tans[i + 1]]);
  const outPts: Vec[] = [pts[0]];
  const outTans: Vec[] = [tans[0]];
  const total = segs.reduce((s, [a, , b]) => s + dist(a, b), 0);
  const maxLen = minSegments > 0 && total > 0 ? total / minSegments : Infinity;
  const tangentAt = (q: Vec, ref: Vec): Vec | null => {
    const t = tangentsFromSurfaces([q], evs);
    if (!t) return null;
    return dot(t[0], ref) >= 0 ? t[0] : mul(t[0], -1);
  };
  let budget = 600;
  const rec = (pa: Vec, ta: Vec, pb: Vec, tb: Vec, depth: number): void => {
    const chord = dist(pa, pb);
    const need = chord > maxLen;
    if (depth < 8 && budget > 0 && chord > 1e-6) {
      const m = hermiteMid(pa, ta, pb, tb);
      const q = projectBoth(m, evs);
      // A true correction is small beside the chord; a large jump means the projection slid along a tangential or
      // extrapolated region.
      if (q && dist(q, m) < 0.05 * chord + 1e-9) {
        const dev = dist(q, m);
        if (dev > Math.max(tol, 1e-6 * chord) || need) {
          const tq = tangentAt(q, sub(pb, pa));
          if (tq) {
            budget--;
            rec(pa, ta, q, tq, depth + 1);
            rec(q, tq, pb, tb, depth + 1);
            return;
          }
        }
      }
    }
    outPts.push(pb);
    outTans.push(tb);
  };
  for (const [pa, ta, pb, tb] of segs) rec(pa, ta, pb, tb, 0);
  return [outPts, outTans];
}

function sectionAngle(cpt: Vec, f0: Vec, f1: Vec): number {
  const r = 0.5 * (dist(f0, cpt) + dist(f1, cpt));
  if (r < 1e-300 || dist(f0, cpt) < 1e-300 || dist(f1, cpt) < 1e-300) return 0;
  const xv = unit(sub(f0, cpt));
  const d1 = sub(f1, cpt);
  let yv = sub(d1, mul(xv, dot(d1, xv)));
  if (norm(yv) < 1e-7 * r) return 0;
  yv = unit(yv);
  return Math.atan2(dot(d1, yv), dot(d1, xv));
}

/** The distance from p to a NURBS curve (dense samples, then golden-section search). */
function curvePointDistance(nc: G.NurbsCurve, p: Vec): number {
  const n = 256;
  const { t0, t1 } = nc;
  const f = (t: number) => {
    const q = nc.eval(t);
    return dist([q[0], q[1], q[2]], p);
  };
  let best = 0;
  let fb = Infinity;
  for (let i = 0; i <= n; i++) {
    const fi = f(t0 + ((t1 - t0) * i) / n);
    if (fi < fb) {
      fb = fi;
      best = i;
    }
  }
  const t = t0 + ((t1 - t0) * best) / n;
  return f(G.golden(f, Math.max(t0, t - (t1 - t0) / n), Math.min(t1, t + (t1 - t0) / n)));
}

/** A row collapsed to one point, with the knots and weights of arcNurbs(nseg). */
function degenerateArc(pt: Vec, nseg: number): G.NurbsCurve {
  const w = Math.cos(Math.PI / 4);
  const ctrl: Vec[] = [pt];
  const weights = [1];
  for (let i = 0; i < nseg; i++) {
    ctrl.push(pt, pt);
    weights.push(w, 1);
  }
  const knots = [0, 0, 0];
  for (let s = 1; s < nseg; s++) knots.push(s / nseg, s / nseg);
  knots.push(1, 1, 1);
  return new G.NurbsCurve(2, ctrl, knots, weights);
}

/** The parameter of the point of a curve closest to p (samples, then golden-section search). */
function curveParamOfPoint(fn: CurveFn, t0: number, t1: number, p: Vec): number {
  const n = 720;
  let best = 0;
  let db = Infinity;
  for (let i = 0; i <= n; i++) {
    const d = dist(fn(t0 + ((t1 - t0) * i) / n)[0], p);
    if (d < db) {
      db = d;
      best = i;
    }
  }
  const t = t0 + ((t1 - t0) * best) / n;
  return G.golden((tt) => dist(fn(tt)[0], p), t - (t1 - t0) / n, t + (t1 - t0) / n);
}

function polylineLen(pts: number[][]): number {
  const pad = (p: number[]): Vec => [p[0] ?? 0, p.length > 1 ? p[1] : 0, p.length > 2 ? p[2] : 0];
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) s += dist(pad(pts[i]), pad(pts[i + 1]));
  return s;
}

function normalizeCurveKnots(nc: G.NurbsCurve): G.NurbsCurve {
  const span = nc.t1 - nc.t0;
  const lengthMm = polylineLen(nc.ctrl) * SCALE;
  if (span <= 0 || lengthMm <= 0) return nc;
  const f = lengthMm / span;
  if (0.5 <= f && f <= 2) return nc;
  return new G.NurbsCurve(nc.degree, nc.ctrl, nc.knots.map((k) => (k - nc.t0) * f), nc.weights);
}

function normalizeSurfaceKnots(ns: G.NurbsSurface): G.NurbsSurface {
  const du = ns.u1 - ns.u0;
  const dv = ns.v1 - ns.v0;
  let su = 0;
  for (let j = 0; j < ns.nV; j++) su += polylineLen(ns.ctrl.map((row) => row[j]));
  const lu = (su / Math.max(1, ns.nV)) * SCALE;
  let sv = 0;
  for (let i = 0; i < ns.nU; i++) sv += polylineLen(ns.ctrl[i]);
  const lv = (sv / Math.max(1, ns.nU)) * SCALE;
  let fu = du > 0 && lu > 0 ? lu / du : 1;
  let fv = dv > 0 && lv > 0 ? lv / dv : 1;
  if (0.5 <= fu && fu <= 2) fu = 1;
  if (0.5 <= fv && fv <= 2) fv = 1;
  if (fu === 1 && fv === 1) return ns;
  const uk = fu !== 1 ? ns.uKnots.map((k) => (k - ns.u0) * fu) : [...ns.uKnots];
  const vk = fv !== 1 ? ns.vKnots.map((k) => (k - ns.v0) * fv) : [...ns.vKnots];
  return new G.NurbsSurface(ns.p, ns.q, ns.ctrl, uk, vk, ns.weights);
}

function reverseCurve(nc: G.NurbsCurve): G.NurbsCurve {
  const t0 = nc.knots[0];
  const t1 = nc.knots[nc.knots.length - 1];
  const knots = [...nc.knots].reverse().map((k) => t0 + t1 - k);
  return new G.NurbsCurve(nc.degree, [...nc.ctrl].reverse(), knots, nc.weights ? [...nc.weights].reverse() : null);
}

/** A projection with a denser search for NURBS surfaces (the feet of blend supports). */
function carefulProject(ev: Surface, p: Vec): Vec {
  if (ev instanceof G.NurbsSurfaceAdapter) {
    const s = ev.s;
    const [u0, u1, v0, v1] = ev.ext;
    const g = 40;
    let best: [number, number, number] | null = null;
    for (let i = 0; i <= g; i++) {
      const u = u0 + ((u1 - u0) * i) / g;
      for (let j = 0; j <= g; j++) {
        const v = v0 + ((v1 - v0) * j) / g;
        const d = dist(s.eval(u, v), p);
        if (best === null || d < best[0]) best = [d, u, v];
      }
    }
    const [u, v] = G.newtonProject(s, p, best![1], best![2], ev.ext);
    ev.last = [u, v];
    return s.eval(u, v);
  }
  const [u, v] = ev.project(p);
  return ev.eval(u, v);
}

/** A NURBS curve restricted to [a, b] by knot insertion (exact). */
function restrictCurve(nc: G.NurbsCurve, prange: [number, number]): G.NurbsCurve {
  const a = Math.max(prange[0], nc.t0);
  const b = Math.min(prange[1], nc.t1);
  if (b <= a || (Math.abs(a - nc.t0) < 1e-12 && Math.abs(b - nc.t1) < 1e-12)) return nc;
  const p = nc.degree;
  let h = G.homog(nc.ctrl, nc.weights);
  let knots = [...nc.knots];
  for (const t of [a, b]) {
    const m = knots.reduce((s, k) => s + (Math.abs(k - t) < 1e-14 ? 1 : 0), 0);
    if (m < p + 1) [h, knots] = G.insertKnot(p, h, knots, t, p + 1 - m);
  }
  const ia = knots.findIndex((k) => Math.abs(k - a) < 1e-14);
  let ib = -1;
  for (let i = knots.length - 1; i >= 0; i--) {
    if (Math.abs(knots[i] - b) < 1e-14) {
      ib = i;
      break;
    }
  }
  const [pts, ws] = G.dehomog(h.slice(ia, ib - p), !!nc.weights);
  return new G.NurbsCurve(p, pts, knots.slice(ia, ib + 1), ws);
}

/** One STEP file of every solid of the given bodies: [text, solids, faces]. */
/** The STEP text, the number of solids, of faces and of surface models (sheet bodies; written only when no body is a solid). */
export function writeStep(bodies: [XtFile, XtNode, string][], fileName: string, warnings: string[]): [string, number, number, number] {
  if (!bodies.length) throw new ConvertError("empty_step", "no bodies to write");
  const w = new StepWriter();
  const vertexPos = new Map<number, Vec>();
  const first = new Mapper(bodies[0][0], warnings, vertexPos);
  first.w = w;
  const ctx = first.headerEntities();
  const dot = fileName.lastIndexOf(".");
  const productName = fileName ? (dot >= 0 ? fileName.slice(0, dot) : fileName).replace(/'/g, "''") : "part";
  const prod = w.add(`PRODUCT('${productName}','${productName}','',(#${ctx.pc}))`);
  const pdf = w.add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
  const pd = w.add(`PRODUCT_DEFINITION('design','',#${pdf},#${ctx.pdc})`);
  const pds = w.add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`);
  const solidIds: number[] = [];
  let faces = 0;
  let surfaces = 0;
  for (const [xt, body, name] of bodies) {
    const m = new Mapper(xt, warnings, vertexPos);
    m.w = w;
    m.warned = first.warned;
    solidIds.push(...m.convertBody(body, name));
    faces += m.faceCount;
    surfaces += m.surfaceCount;
  }
  first.finishWarnings();
  const o = w.point([0, 0, 0]);
  const z = w.direction([0, 0, 1]);
  const x = w.direction([1, 0, 0]);
  const origin = w.add(`AXIS2_PLACEMENT_3D('',#${o},#${z},#${x})`);
  // Surface models (sheet bodies) go in a surface representation; solids in a B-rep one. The two are not mixed.
  const kind = surfaces ? "MANIFOLD_SURFACE_SHAPE_REPRESENTATION" : "ADVANCED_BREP_SHAPE_REPRESENTATION";
  const rep = w.add(`${kind}('',(#${origin},${refs(solidIds)}),#${ctx.geo})`);
  w.add(`SHAPE_DEFINITION_REPRESENTATION(#${pds},#${rep})`);
  const head = [
    "ISO-10303-21;",
    "HEADER;",
    "FILE_DESCRIPTION(('sldprt2step conversion of Parasolid XT B-rep'),'2;1');",
    // No time stamp: the file is a pure function of the part.
    `FILE_NAME('${fileName.replace(/'/g, "''")}','',(''),(''),'sldprt2step','','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
  ];
  return [[...head, ...w.lines, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n"), solidIds.length - surfaces, faces, surfaces];
}
