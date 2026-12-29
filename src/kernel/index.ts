// The geometry kernel behind the engine. Two kernels offer the same calls: OpenCASCADE compiled to WebAssembly
// (the replicad library), and the native add-on (native/src), which has no memory ceiling and is faster. `R` is
// the kernel in use, and `K` holds the operations that reach past replicad into the kernel itself, written once
// for each kernel.
import * as replicad from "replicad";
import { makeNative } from "./native.ts";
import type { Addon } from "./native.ts";
import type { BSpline } from "../spline.ts";
import type { V3 } from "../model.ts";
import type { FilletContour } from "../varfillet.ts";

/**
 * The measures of replicad, with the kernel objects that they make deleted at once. replicad leaves them to the garbage
 * collector, and the collector does not see the memory of the kernel behind them: over many rebuilds that memory grew.
 */
const wasmMeasures = {
  measureVolume(shape: any): number {
    const oc: any = replicad.getOC();
    const p = new oc.GProp_GProps();
    try {
      oc.BRepGProp.VolumeProperties(shape.wrapped, p, false, false, false);
      return p.Mass();
    } finally {
      p.delete();
    }
  },
  measureArea(shape: any): number {
    const oc: any = replicad.getOC();
    const p = new oc.GProp_GProps();
    try {
      oc.BRepGProp.SurfaceProperties(shape.wrapped, p, false, false);
      return p.Mass();
    } finally {
      p.delete();
    }
  },
  measureShapeVolumeProperties(shape: any): { volume: number; centerOfMass: V3; delete(): void } {
    const oc: any = replicad.getOC();
    const p = new oc.GProp_GProps();
    try {
      oc.BRepGProp.VolumeProperties(shape.wrapped, p, false, false, false);
      const c = p.CentreOfMass();
      const out = { volume: p.Mass(), centerOfMass: [c.X(), c.Y(), c.Z()] as V3, delete() {} };
      c.delete();
      return out;
    } finally {
      p.delete();
    }
  },
};

/**
 * A wrapper for a raw shape of the kernel, with the raw shape deleted. replicad.cast makes a handle of its own for the
 * wrapper, and the raw shape that was passed in stays behind and holds kernel memory that no wrapper frees.
 */
function castOwned(raw: any): any {
  const out = replicad.cast(raw);
  raw.delete?.();
  return out;
}

/** The replicad calls of the kernel in use. */
export let R: any = { ...replicad, ...wasmMeasures };

/** What became of the faces of the inputs of an operation. */
export interface History {
  isDeleted(shape: any): boolean;
  /** Hash codes of the faces a face turned into. */
  modified(shape: any): number[];
  /** Hash codes of the faces made from a face or an edge. */
  generated(shape: any): number[];
  dispose(): void;
}

export interface KernelOps {
  native: boolean;
  /**
   * The solid of a sketch on a plane (R.draw ... sketchOnPlane) swept `distance` along the normal of the plane, or along
   * `dir`, as a compound of one solid for each separate face.
   */
  extrude(sketch: any, distance: number, dir?: V3): any;
  /** Merges the faces of a solid that lie on one surface, and their edges. */
  simplify(shape: any): any;
  /** A wrapper for a raw shape such as R.iterTopo gives, with the raw shape deleted (it is not to be used again). */
  castOwned(raw: any): any;
  /** The normal of a face at the middle of its parameter range (not unit length for a degenerate face). Leaves nothing for the garbage collector on WebAssembly. */
  faceNormal(face: any): V3;
  /** The area of a face. Leaves nothing for the garbage collector on WebAssembly. */
  faceArea(face: any): number;
  /** Center line and radius of a cylindrical face, or null. */
  cylinderAxis(face: any): { p: V3; d: V3; r: number } | null;
  /** A drawing pen (R.draw) carried along an exact B-spline in the plane of the drawing, from where the pen stands to the last pole. */
  bsplineTo(pen: any, bs: BSpline): any;
  /** An exact B-spline as an edge in space; `poles` are the poles already placed in space. */
  bsplineEdge(bs: BSpline, poles: V3[]): any;
  /** Fuse or cut two solids, with faces on one surface merged. */
  /** `fuzzy` (mm, default 0) lets solids that touch tangentially or coincide to within it combine; both kernels take it. */
  boolean(a: any, b: any, op: "add" | "cut", fuzzy?: number): { shape: any; history: History };
  /** A shape pushed along a vector. */
  prism(shape: any, step: V3): any;
  /** A flat face carried along a wire. */
  pipe(wire: any, face: any): any;
  /**
   * A flat face carried along a wire with a fixed binormal, the axis (a direction): the face keeps its place relative to
   * the axis, as the section of a thread or a spring does along a helix. Holes of the face are cut from the solid.
   */
  pipeShell(wire: any, face: any, axis: V3, frenet?: boolean): any;
  /**
   * A flat face extruded along `step` (normal to the face) with its walls leaning by the angle (radians; positive narrows
   * the far end, negative widens it): ruled walls between the face and its offset in the plane. Throws when the taper is
   * too large for the profile.
   */
  taper(face: any, step: V3, angle: number): any;
  /**
   * Fillet or chamfer edges. A chamfer `along` faces (one for each edge) runs the distance along that face, at the
   * angle (radians) from that face.
   */
  edgeFeature(type: "fillet" | "chamfer", body: any, edges: any[], size: number, along?: { faces: any[]; angle: number }, laws?: (number[] | null)[]): { shape: any; history: History };
  /**
   * The contours that a fillet of these edges rounds, in the order that `laws` of edgeFeature follows: each a chain of
   * tangent edges with its vertices and their relative position along the chain.
   */
  filletPlan(body: any, edges: any[]): FilletContour[];
  /** The body hollowed to a wall thickness, the given faces left open. Throws if the kernel cannot. */
  thicken(body: any, open: any[], thickness: number, join: "arc" | "intersection"): { shape: any; history: History };
  /**
   * The faces tilted by the angle (radians) away from the pull direction, each about the line where the face meets
   * the neutral plane (a point and a normal). Throws, naming the face by its place in the list, when a face cannot.
   */
  draft(body: any, faces: any[], pull: V3, angle: number, plane: { o: V3; n: V3 }): { shape: any; history: History };
  isValid(shape: any): boolean;
  /** The message of a kernel failure that was thrown as a bare number (WebAssembly only). */
  failureMessage(err: unknown): string | null;
  /** The kind of surface of a face, with the numbers of a simple one: a point, an axis or normal, a radius. */
  surface(face: any): SurfaceData;
  /**
   * The face rebuilt on the surface of `onto` (the same surface, not a copy), its outer boundary unchanged; null if
   * the kernel cannot. The boundary must lie on that surface. Faces on one surface merge in a boolean.
   */
  faceOnSurface(face: any, onto: any): any | null;
  /** The parameter ranges [u0, u1, v0, v1] that a face covers on its surface. */
  faceBounds(face: any): [number, number, number, number];
  /** A face on the surface of `face` (the same surface) over the given parameter ranges, which may reach past its edges; null if the kernel cannot. */
  faceOnBounds(face: any, u0: number, u1: number, v0: number, v1: number): any | null;
  /** A face on the surface of `face` moved `d` mm along the normal that points out of the face (in for a negative `d`), over the same bounds; null if the kernel cannot. */
  offsetFace(face: any, d: number): any | null;
  /** A deep copy: it shares no face with the original (a clone may share the geometry and the faces). */
  copy(shape: any): any;
  /** `shape` cut into pieces (a compound of solids) along the faces of `tool`. */
  split(shape: any, tool: any): { shape: any; history: History };
  /** The kind of curve of an edge, with the center, axis and radius of a circle. */
  curve(edge: any): CurveData;
  /** The exact B-spline of an edge in space, trimmed to the edge and running the way the curve does; null for an edge of another kind. */
  edgeBSpline(edge: any): { degree: number; poles: V3[]; weights?: number[]; knots: number[]; mults: number[] } | null;
  /** The smallest distance between two shapes and the two points that are that close. */
  distance(a: any, b: any): { distance: number; a: V3; b: V3 } | null;
  /**
   * The volume of a solid by adaptive integration to the relative error `eps`. The plain measure integrates each face at
   * a fixed order, which can miss the volume under a B-spline face by a few parts in 100,000.
   */
  preciseVolume(solid: any, eps: number): number;
  vertex(p: V3): any;
  /** The stretch of its surface that a round face covers (hole recognition). `dispose` when done. */
  surfaceRange(face: any): { type: "cylinder" | "cone" | "other"; u0: number; u1: number; v0: number; v1: number; cylinder?: { p: V3; d: V3; r: number }; value(u: number, v: number): V3; dispose(): void };
  /** Raw solids from R.iterTopo: the same geometry, placed (perhaps) elsewhere. */
  partner(a: any, b: any): boolean;
  /** For raw solids, the number of the group of each: the solids of a group are partners, and the groups are numbered in the order of their first solids. */
  partnerGroups(raws: any[]): ArrayLike<number>;
  /** Where a raw solid is placed: the rotation (rows), the shift and the scale factor. */
  placement(raw: any): { m: number[][]; pos: V3; scale: number };
  /** A raw solid with its placement taken off. */
  unplaced(raw: any): any;
  /** How the compounds of a shape read from a file nest (stepnames.ts, Nesting), or null if the kernel cannot tell. */
  nesting(raw: any): { parents: number[]; members: number[][] } | null;
  /** The surfaces of a raw shape that belong to no solid: one raw compound for each surface part, in its place. */
  looseSurfaces(raw: any): any[];
}

export interface SurfaceData {
  type: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "other";
  p?: V3;
  d?: V3;
  r?: number;
  /** The direction in which a surface swept along a line (a surface of linear extrusion) runs. */
  extrusion?: V3;
}
export interface CurveData {
  type: "line" | "circle" | "other";
  p?: V3;
  d?: V3;
  r?: number;
}

const HASH_MAX = 2147483647;

/** Hash codes of the shapes in a kernel list (WebAssembly; a copy of the list is drained, the builder's own is untouched). */
function wasmListHashes(oc: any, list: any): number[] {
  const copy = new oc.NCollection_List_TopoDS_Shape(list);
  const out: number[] = [];
  while (copy.Size() > 0) {
    const s = copy.First();
    out.push(oc.ReplicadShapeHasher.HashCode(s, HASH_MAX));
    s.delete?.();
    copy.RemoveFirst();
  }
  copy.delete();
  return out;
}

/** Hash codes of the faces of a raw shape (WebAssembly). */
function wasmFaceHashes(oc: any, shape: any): number[] {
  const ex = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const out: number[] = [];
  try {
    for (; ex.More(); ex.Next()) {
      const f = ex.Current();
      out.push(oc.ReplicadShapeHasher.HashCode(f, HASH_MAX));
      f.delete?.();
    }
  } finally {
    ex.delete();
  }
  return out;
}

/** True if a face of a raw shape that is not among `plain` (hash codes) lies on a closed surface (WebAssembly). */
function wasmMergedOnClosed(oc: any, shape: any, plain: Set<number>): boolean {
  const ex = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {
    for (; ex.More(); ex.Next()) {
      const f = ex.Current();
      try {
        if (plain.has(oc.ReplicadShapeHasher.HashCode(f, HASH_MAX))) continue;
        const face = oc.TopoDS.Face(f);
        const s = new oc.BRepAdaptor_Surface(face, false);
        const closed = s.IsUPeriodic() || s.IsVPeriodic();
        s.delete();
        face.delete?.();
        if (closed) return true;
      } finally {
        f.delete?.();
      }
    }
    return false;
  } finally {
    ex.delete();
  }
}

/** True if a raw shape passes the check of its topology (a shell that closes, faces turned the right way). */
function wasmTopologyValid(oc: any, shape: any): boolean {
  const analyzer = new oc.BRepCheck_Analyzer(shape, false, false);
  try {
    return !!analyzer.IsValid();
  } finally {
    analyzer.delete();
  }
}

function wasmHistory(oc: any, builder: any, extra: { delete(): void }[] = []): History {
  return {
    isDeleted: (s) => builder.IsDeleted(s.wrapped),
    modified: (s) => wasmListHashes(oc, builder.Modified(s.wrapped)),
    generated: (s) => wasmListHashes(oc, builder.Generated(s.wrapped)),
    dispose: () => {
      builder.delete();
      for (const e of extra) e.delete();
    },
  };
}

/** Groups raw solids by comparing each with the first solid of each group so far (see KernelOps.partnerGroups). */
function groupPartners(raws: any[], partner: (a: any, b: any) => boolean): number[] {
  const firsts: any[] = [];
  return raws.map((s) => {
    const g = firsts.findIndex((f) => partner(f, s));
    return g >= 0 ? g : firsts.push(s) - 1;
  });
}

const wasmOps: KernelOps = {
  native: false,
  castOwned,
  // replicad leaves the raw shapes, the faces and the compound builder of its own extrusion and merge to the garbage
  // collector. These two leave nothing behind.
  extrude(sketch, distance, dir) {
    const oc: any = replicad.getOC();
    // A drawing of one outline with holes is a sketch of its own; a drawing of several is a list of them.
    const single = !sketch.sketches || !!sketch.outerSketch;
    const solids = (single ? [sketch] : sketch.sketches).map((part: any) => {
      const d =
        dir ??
        (() => {
          const v = (part.outerSketch ?? part).defaultDirection;
          return [v.x, v.y, v.z] as V3;
        })();
      const len = Math.hypot(d[0], d[1], d[2]) || 1;
      const face = part.face();
      try {
        return wasmOps.prism(face, [(d[0] / len) * distance, (d[1] / len) * distance, (d[2] / len) * distance]);
      } finally {
        face.delete();
      }
    });
    if (single) return solids[0];
    const builder = new oc.TopoDS_Builder();
    const compound = new oc.TopoDS_Compound();
    try {
      builder.MakeCompound(compound);
      for (const s of solids) {
        builder.Add(compound, s.wrapped);
        s.delete();
      }
      return castOwned(compound);
    } finally {
      builder.delete();
    }
  },
  simplify(shape) {
    const oc: any = replicad.getOC();
    const upgrader = new oc.ShapeUpgrade_UnifySameDomain(shape.wrapped, true, true, false);
    try {
      upgrader.Build();
      const out = castOwned(upgrader.Shape());
      if (out.constructor !== shape.constructor) throw new Error("unexpected types mismatch");
      return out;
    } finally {
      upgrader.delete();
    }
  },
  // replicad leaves the point, the vector and the properties of these two measures to the garbage collector, and the
  // collector does not see the kernel memory behind them.
  faceNormal(face) {
    const oc: any = replicad.getOC();
    const uv = oc.BRepTools.UVBounds(face.wrapped, 0, 0, 0, 0);
    const pnt = new oc.gp_Pnt();
    const vec = new oc.gp_Vec();
    const gf = new oc.BRepGProp_Face(face.wrapped, false);
    try {
      gf.Normal(0.5 * (uv.UMin + uv.UMax), 0.5 * (uv.VMin + uv.VMax), pnt, vec);
      return [vec.X(), vec.Y(), vec.Z()];
    } finally {
      gf.delete();
      vec.delete();
      pnt.delete();
    }
  },
  faceArea: (face) => wasmMeasures.measureArea(face),
  bsplineEdge(bs, poles) {
    const oc: any = replicad.getOC();
    const [r, gc] = replicad.localGC();
    try {
      const pl = r(new oc.NCollection_Array1_gp_Pnt(1, poles.length));
      poles.forEach((q, i) => pl.SetValue(i + 1, r(new oc.gp_Pnt(q[0], q[1], q[2]))));
      const knots = r(new oc.NCollection_Array1_double(1, bs.knots.length));
      const mults = r(new oc.NCollection_Array1_int(1, bs.knots.length));
      bs.knots.forEach((v, i) => {
        knots.SetValue(i + 1, v);
        mults.SetValue(i + 1, bs.mults[i]);
      });
      let curve: any;
      if (bs.weights) {
        const w = r(new oc.NCollection_Array1_double(1, bs.poles.length));
        bs.weights.forEach((v, i) => w.SetValue(i + 1, v));
        curve = r(new oc.Geom_BSplineCurve(pl, w, knots, mults, bs.degree, false));
      } else {
        curve = r(new oc.Geom_BSplineCurve(pl, knots, mults, bs.degree, false));
      }
      return new replicad.Edge(new oc.BRepBuilderAPI_MakeEdge(curve).Edge());
    } finally {
      gc();
    }
  },
  bsplineTo(pen, bs) {
    const oc: any = replicad.getOC();
    const [r, gc] = replicad.localGC();
    try {
      const poles = r(new oc.NCollection_Array1_gp_Pnt2d(1, bs.poles.length));
      bs.poles.forEach((q, i) => poles.SetValue(i + 1, r(new oc.gp_Pnt2d(q[0], q[1]))));
      const knots = r(new oc.NCollection_Array1_double(1, bs.knots.length));
      const mults = r(new oc.NCollection_Array1_int(1, bs.knots.length));
      bs.knots.forEach((v, i) => {
        knots.SetValue(i + 1, v);
        mults.SetValue(i + 1, bs.mults[i]);
      });
      let curve: any;
      if (bs.weights) {
        const w = r(new oc.NCollection_Array1_double(1, bs.poles.length));
        bs.weights.forEach((v, i) => w.SetValue(i + 1, v));
        curve = new oc.Geom2d_BSplineCurve(poles, w, knots, mults, bs.degree, false);
      } else {
        curve = new oc.Geom2d_BSplineCurve(poles, knots, mults, bs.degree, false);
      }
      pen.saveCurve(new replicad.Curve2D(curve));
      pen.pointer = [bs.poles[bs.poles.length - 1][0], bs.poles[bs.poles.length - 1][1]];
      return pen;
    } finally {
      gc();
    }
  },
  cylinderAxis(face) {
    const oc: any = replicad.getOC();
    const s = new oc.BRepAdaptor_Surface(face.wrapped, true);
    try {
      const cyl = s.Cylinder();
      const ax = cyl.Axis();
      const loc = cyl.Location();
      const dir = ax.Direction();
      const out = { p: [loc.X(), loc.Y(), loc.Z()] as V3, d: [dir.X(), dir.Y(), dir.Z()] as V3, r: cyl.Radius() as number };
      loc.delete?.();
      dir.delete?.();
      ax.delete?.();
      cyl.delete?.();
      return out;
    } catch {
      return null;
    } finally {
      s.delete();
    }
  },
  boolean(a, b, op, fuzzy) {
    const oc: any = replicad.getOC();
    // The constructor that takes the shapes builds the boolean at once; a call of Build after it builds the boolean a
    // second time. The empty constructor builds nothing.
    const build = (): any => {
      const builder = new (op === "add" ? oc.BRepAlgoAPI_Fuse : oc.BRepAlgoAPI_Cut)();
      const args = new oc.NCollection_List_TopoDS_Shape();
      const tools = new oc.NCollection_List_TopoDS_Shape();
      try {
        args.Append(a.wrapped).delete?.();
        tools.Append(b.wrapped).delete?.();
        builder.SetArguments(args);
        builder.SetTools(tools);
        // BRepAlgoAPI_Algo carries SetFuzzyValue in the WASM bindings (replicad_single.d.ts); a build without it ignores the argument.
        if (fuzzy && fuzzy > 0 && typeof builder.SetFuzzyValue === "function") builder.SetFuzzyValue(fuzzy);
        builder.Build();
        return builder;
      } catch (err) {
        builder.delete();
        throw err;
      } finally {
        args.delete();
        tools.delete();
      }
    };
    let builder = build();
    try {
      const raw = builder.Shape();
      const plain = new Set(wasmFaceHashes(oc, raw));
      raw.delete();
      builder.SimplifyResult(true, true, 0.001);
      // As in the native kernel (ops.cpp): a result with faces merged on a closed surface is checked, and built again
      // without the merge when the check fails.
      const merged = builder.Shape();
      const bad = wasmMergedOnClosed(oc, merged, plain) && !wasmTopologyValid(oc, merged);
      merged.delete();
      if (bad) {
        const again = build();
        const shape = again.Shape();
        const valid = again.IsDone() && !again.HasErrors() && wasmTopologyValid(oc, shape);
        shape.delete();
        if (valid) {
          builder.delete();
          builder = again;
        } else again.delete();
      }
      return { shape: castOwned(builder.Shape()), history: wasmHistory(oc, builder) };
    } catch (err) {
      builder.delete();
      throw err;
    }
  },
  prism(shape, step) {
    const oc: any = replicad.getOC();
    const dir = new replicad.Vector(step);
    const builder = new oc.BRepPrimAPI_MakePrism(shape.wrapped, dir.wrapped, false, true);
    try {
      return castOwned(builder.Shape());
    } finally {
      builder.delete();
      dir.delete();
    }
  },
  pipe(wire, face) {
    const oc: any = replicad.getOC();
    const builder = new oc.BRepOffsetAPI_MakePipe(wire.wrapped, face.wrapped);
    try {
      return castOwned(builder.Shape());
    } finally {
      builder.delete();
    }
  },
  pipeShell(wire, face, axis, frenet) {
    const oc: any = replicad.getOC();
    const keep: any[] = [];
    const bye = () => keep.forEach((x) => x.delete?.());
    const dir = new oc.gp_Dir(axis[0], axis[1], axis[2]);
    keep.push(dir);
    const piece = (section: any): any => {
      const mk = new oc.BRepOffsetAPI_MakePipeShell(wire.wrapped);
      keep.push(mk);
      if (frenet) mk.SetMode(true);
      else mk.SetMode(dir);
      mk.Add(section.wrapped, false, false);
      mk.Build();
      if (!mk.IsDone() || !mk.MakeSolid()) throw new Error("The sweep could not be built along the helix");
      return castOwned(mk.Shape());
    };
    try {
      let out: any = piece(face.clone().outerWire());
      for (const w of face.clone().innerWires()) out = out.cut(piece(w));
      return out;
    } finally {
      bye();
    }
  },
  taper(face, step, angle) {
    const oc: any = replicad.getOC();
    const d = -Math.hypot(...step) * Math.tan(angle);
    const vec = new oc.gp_Vec(step[0], step[1], step[2]);
    const trsf = new oc.gp_Trsf();
    trsf.SetTranslation(vec);
    const keep: any[] = [vec, trsf];
    const bye = () => keep.forEach((x) => x.delete?.());
    const area = (wire: any): number => {
      const mf = new oc.BRepBuilderAPI_MakeFace(wire, true);
      const props = new oc.GProp_GProps();
      keep.push(mf, props);
      if (!mf.IsDone()) throw new Error("The profile is not flat");
      oc.BRepGProp.SurfaceProperties(mf.Face(), props, false, false);
      return props.Mass();
    };
    // The side that a lone wire offsets to depends on its direction: the result with the wrong change of area is made again with the sign turned.
    const offset = (wire: any, off: number): any => {
      const a0 = area(wire);
      for (const sign of [1, -1]) {
        const mf = new oc.BRepBuilderAPI_MakeFace(wire, true);
        keep.push(mf);
        const mk = new oc.BRepOffsetAPI_MakeOffset(mf.Face(), oc.GeomAbs_JoinType.GeomAbs_Intersection, false);
        keep.push(mk);
        mk.Perform(sign * off);
        if (!mk.IsDone()) throw new Error("The taper is too large for the profile");
        const ex = new oc.TopExp_Explorer(mk.Shape(), oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
        keep.push(ex);
        if (!ex.More()) throw new Error("The taper is too large for the profile");
        const out = oc.TopoDS.Wire(ex.Current());
        if ((area(out) - a0) * off > 0) return out;
      }
      throw new Error("The taper is too large for the profile");
    };
    const piece = (wire: any, off: number): any => {
      const far = offset(wire, off);
      const shifted = new oc.BRepBuilderAPI_Transform(far, trsf, true);
      keep.push(shifted);
      const loft = new oc.BRepOffsetAPI_ThruSections(true, true, 1e-6);
      keep.push(loft);
      loft.AddWire(wire);
      loft.AddWire(oc.TopoDS.Wire(shifted.Shape()));
      loft.Build();
      if (!loft.IsDone()) throw new Error("The tapered extrusion could not be built");
      return castOwned(loft.Shape());
    };
    try {
      const outer = face.clone().outerWire();
      let out: any = piece(outer.wrapped, d);
      for (const w of face.clone().innerWires()) {
        out = out.cut(piece(w.wrapped, -d));
      }
      return out;
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error("The tapered extrusion could not be built");
    } finally {
      bye();
    }
  },
  filletPlan(body, edges) {
    const oc: any = replicad.getOC();
    const builder = new oc.BRepFilletAPI_MakeFillet(body.wrapped, oc.ChFi3d_FilletShape.ChFi3d_Rational);
    try {
      for (const t of edges) builder.Add(t.wrapped);
      const out: FilletContour[] = [];
      for (let ic = 1; ic <= builder.NbContours(); ic++) {
        const list: any[] = [];
        for (let j = 1; j <= builder.NbEdges(ic); j++) list.push(castOwned(builder.Edge(ic, j)));
        const nodes: FilletContour["nodes"] = [];
        const seen: any[] = [];
        for (const e of list)
          for (const v of replicad.iterTopo(e.wrapped, "vertex") as Iterable<any>) {
            if (seen.some((w) => w.IsSame(v))) continue;
            seen.push(v);
            const p = (replicad.cast(v) as any).asTuple() as V3;
            nodes.push({ at: [p[0], p[1], p[2]], u: builder.RelativeAbscissa(ic, v) });
          }
        out.push({ closed: builder.Closed(ic), edges: list, nodes });
      }
      return out;
    } finally {
      builder.delete();
    }
  },
  edgeFeature(type, body, edges, size, along, laws) {
    const oc: any = replicad.getOC();
    const builder = type === "fillet" ? new oc.BRepFilletAPI_MakeFillet(body.wrapped, oc.ChFi3d_FilletShape.ChFi3d_Rational) : new oc.BRepFilletAPI_MakeChamfer(body.wrapped);
    try {
      if (type === "chamfer" && along) edges.forEach((t, i) => builder.AddDA(size, along.angle, t.wrapped, along.faces[i].wrapped));
      else for (const t of edges) builder.Add(size, t.wrapped);
      laws?.forEach((flat, k) => {
        if (!flat || flat.length < 4) return;
        const pairs = new oc.NCollection_Array1_gp_Pnt2d(1, flat.length / 2);
        for (let m = 0; m < flat.length / 2; m++) {
          const q = new oc.gp_Pnt2d(flat[2 * m], flat[2 * m + 1]);
          pairs.SetValue(m + 1, q);
          q.delete();
        }
        builder.SetRadius(pairs, k + 1, 1);
        pairs.delete();
      });
      return { shape: castOwned(builder.Shape()), history: wasmHistory(oc, builder) };
    } catch (err) {
      builder.delete();
      throw err;
    }
  },
  thicken(body, open, thickness, join) {
    const oc: any = replicad.getOC();
    const list = new oc.NCollection_List_TopoDS_Shape();
    const builder = new oc.BRepOffsetAPI_MakeThickSolid();
    try {
      for (const o of open) list.Append(o.wrapped);
      builder.MakeThickSolidByJoin(body.wrapped, list, -thickness, 0.001, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, join === "arc" ? oc.GeomAbs_JoinType.GeomAbs_Arc : oc.GeomAbs_JoinType.GeomAbs_Intersection, false);
      return { shape: castOwned(builder.Shape()), history: wasmHistory(oc, builder, [list]) };
    } catch (err) {
      builder.delete();
      list.delete();
      throw err;
    }
  },
  draft(body, faces, pull, angle, plane) {
    const oc: any = replicad.getOC();
    const xyz = (v: V3) => new oc.gp_XYZ(v[0], v[1], v[2]);
    const [px, nx, dx] = [xyz(plane.o), xyz(plane.n), xyz(pull)];
    const [o, nv, dv] = [new oc.gp_Pnt(px), new oc.gp_Vec(nx), new oc.gp_Vec(dx)];
    const [n, d] = [new oc.gp_Dir(nv), new oc.gp_Dir(dv)];
    const pln = new oc.gp_Pln(o, n);
    const builder = new oc.BRepOffsetAPI_DraftAngle(body.wrapped);
    try {
      faces.forEach((f, i) => {
        builder.Add(f.wrapped, d, angle, pln, true);
        if (!builder.AddDone()) throw new Error(`Face ${i + 1} cannot be drafted`);
      });
      builder.Build();
      if (!builder.IsDone()) throw new Error("The draft could not be built");
      return { shape: castOwned(builder.Shape()), history: wasmHistory(oc, builder) };
    } catch (err) {
      builder.delete();
      throw err;
    } finally {
      for (const x of [px, nx, dx, o, nv, dv, n, d, pln]) x.delete();
    }
  },
  isValid(shape) {
    const oc: any = replicad.getOC();
    const analyzer = new oc.BRepCheck_Analyzer(shape.wrapped, true, false);
    try {
      // This build of OpenCASCADE picks an overload by its arguments: IsValid() with none checks the whole shape.
      return !!analyzer.IsValid();
    } finally {
      analyzer.delete();
    }
  },
  failureMessage(err) {
    if (typeof err !== "number") return null;
    try {
      const oc: any = replicad.getOC();
      return String(oc.OCJS.getStandard_FailureData(err).GetMessageString());
    } catch {
      return null;
    }
  },
  surface(face) {
    const oc: any = replicad.getOC();
    const s = new oc.BRepAdaptor_Surface(face.wrapped, true);
    const T = oc.GeomAbs_SurfaceType;
    try {
      const t = s.GetType();
      if (t === T.GeomAbs_Plane) return { type: "plane" };
      if (t === T.GeomAbs_Cylinder) {
        const c = s.Cylinder();
        const ax = c.Axis();
        const out: SurfaceData = { type: "cylinder", r: c.Radius(), p: wasmPnt(c.Location()), d: wasmDir(ax) };
        ax.delete?.();
        c.delete?.();
        return out;
      }
      if (t === T.GeomAbs_Sphere) {
        const c = s.Sphere();
        const out: SurfaceData = { type: "sphere", r: c.Radius(), p: wasmPnt(c.Location()) };
        c.delete?.();
        return out;
      }
      if (t === T.GeomAbs_Cone) return { type: "cone" };
      if (t === T.GeomAbs_Torus) return { type: "torus" };
      if (t === T.GeomAbs_SurfaceOfExtrusion) {
        const d = s.Direction();
        const out: SurfaceData = { type: "other", extrusion: [d.X(), d.Y(), d.Z()] };
        d.delete?.();
        return out;
      }
      return { type: "other" };
    } finally {
      s.delete?.();
    }
  },
  faceOnSurface(face, onto) {
    const oc: any = replicad.getOC();
    const loc = new oc.TopLoc_Location();
    const made: any[] = [loc];
    try {
      // The surface as stored, with the place of the face; the boundary is built on that surface where the face is.
      const surface = oc.BRep_Tool.Surface(onto.wrapped, loc);
      const back = loc.Inverted();
      made.push(back);
      const wire = oc.TopoDS.Wire(oc.BRepTools.OuterWire(face.wrapped).Moved(back, false));
      const mk = new oc.BRepBuilderAPI_MakeFace(surface, wire, true);
      made.push(mk);
      if (!mk.IsDone()) return null;
      const fix = new oc.ShapeFix_Face(mk.Face());
      made.push(fix);
      fix.Perform();
      return castOwned(fix.Face().Moved(loc, false));
    } catch {
      return null;
    } finally {
      for (const m of made) m.delete?.();
    }
  },
  edgeBSpline(edge) {
    const oc: any = replicad.getOC();
    const cv = new oc.BRepAdaptor_Curve(edge.wrapped);
    try {
      if (cv.GetType() !== oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) return null;
      const src = cv.BSpline();
      const bs = src.get ? src.get() : src;
      const periodic = bs.IsPeriodic();
      const np = bs.NbPoles();
      const nk = bs.NbKnots();
      const poles = bs.Poles();
      const knots = bs.Knots();
      const mults = bs.Multiplicities();
      const weights = bs.IsRational() ? bs.Weights() : null;
      let curve: any;
      const pt = new oc.NCollection_Array1_gp_Pnt(1, np);
      for (let i = 1; i <= np; i++) pt.SetValue(i, poles.Value(i));
      const kn = new oc.NCollection_Array1_double(1, nk);
      const mu = new oc.NCollection_Array1_int(1, nk);
      for (let i = 1; i <= nk; i++) {
        kn.SetValue(i, knots.Value(i));
        mu.SetValue(i, mults.Value(i));
      }
      if (weights) {
        const w = new oc.NCollection_Array1_double(1, np);
        for (let i = 1; i <= np; i++) w.SetValue(i, weights.Value(i));
        curve = new oc.Geom_BSplineCurve(pt, w, kn, mu, bs.Degree(), periodic);
        w.delete?.();
      } else curve = new oc.Geom_BSplineCurve(pt, kn, mu, bs.Degree(), periodic);
      pt.delete?.();
      kn.delete?.();
      mu.delete?.();
      if (periodic) curve.SetNotPeriodic();
      curve.Segment(cv.FirstParameter(), cv.LastParameter(), 1e-9);
      const out: { degree: number; poles: V3[]; weights?: number[]; knots: number[]; mults: number[] } = { degree: curve.Degree(), poles: [], knots: [], mults: [] };
      for (let i = 1; i <= curve.NbPoles(); i++) {
        const q = curve.Pole(i);
        out.poles.push([q.X(), q.Y(), q.Z()]);
        q.delete?.();
      }
      if (curve.IsRational()) {
        out.weights = [];
        for (let i = 1; i <= curve.NbPoles(); i++) out.weights.push(curve.Weight(i));
      }
      for (let i = 1; i <= curve.NbKnots(); i++) {
        out.knots.push(curve.Knot(i));
        out.mults.push(curve.Multiplicity(i));
      }
      curve.delete?.();
      return out;
    } catch {
      return null;
    } finally {
      cv.delete?.();
    }
  },
  faceBounds(face) {
    const oc: any = replicad.getOC();
    const s = new oc.BRepAdaptor_Surface(face.wrapped, true);
    try {
      return [s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()];
    } finally {
      s.delete?.();
    }
  },
  faceOnBounds(face, u0, u1, v0, v1) {
    const oc: any = replicad.getOC();
    const loc = new oc.TopLoc_Location();
    const made: any[] = [loc];
    try {
      const surface = oc.BRep_Tool.Surface(face.wrapped, loc);
      const mk = new oc.BRepBuilderAPI_MakeFace(surface, u0, u1, v0, v1, 1e-7);
      made.push(mk);
      if (!mk.IsDone()) return null;
      return castOwned(mk.Face().Moved(loc, false));
    } catch {
      return null;
    } finally {
      for (const m of made) m.delete?.();
    }
  },
  offsetFace(face, d) {
    const oc: any = replicad.getOC();
    const mk = new oc.BRepOffsetAPI_MakeOffsetShape();
    try {
      mk.PerformBySimple(face.wrapped, d);
      if (!mk.IsDone()) return null;
      const shell = castOwned(mk.Shape());
      const faces = shell.faces;
      shell.delete?.();
      for (const x of faces.slice(1)) x.delete?.();
      return faces.length ? faces[0] : null;
    } catch {
      return null;
    } finally {
      mk.delete?.();
    }
  },
  copy(shape) {
    // A transform with copying (replicad's) rebuilds the shape and its geometry; a shift of nothing leaves it in place.
    return shape.translate(0, 0, 0);
  },
  split(shape, tool) {
    const oc: any = replicad.getOC();
    const args = new oc.NCollection_List_TopoDS_Shape();
    const tools = new oc.NCollection_List_TopoDS_Shape();
    const builder = new oc.BRepAlgoAPI_Splitter();
    try {
      args.Append(shape.wrapped);
      tools.Append(tool.wrapped);
      builder.SetArguments(args);
      builder.SetTools(tools);
      builder.Build();
      return { shape: castOwned(builder.Shape()), history: wasmHistory(oc, builder, [args, tools]) };
    } catch (err) {
      builder.delete();
      args.delete();
      tools.delete();
      throw err;
    }
  },
  curve(edge) {
    const oc: any = replicad.getOC();
    const cv = new oc.BRepAdaptor_Curve(edge.wrapped);
    const T = oc.GeomAbs_CurveType;
    try {
      const t = cv.GetType();
      if (t === T.GeomAbs_Line) return { type: "line" };
      if (t === T.GeomAbs_Circle) {
        const c = cv.Circle();
        const ax = c.Axis();
        const out: CurveData = { type: "circle", r: c.Radius(), p: wasmPnt(c.Location()), d: wasmDir(ax) };
        ax.delete?.();
        c.delete?.();
        return out;
      }
      return { type: "other" };
    } finally {
      cv.delete?.();
    }
  },
  distance(a, b) {
    const oc: any = replicad.getOC();
    const d = new oc.BRepExtrema_DistShapeShape();
    try {
      d.LoadS1(a.wrapped);
      d.LoadS2(b.wrapped);
      if (!d.Perform() || !d.IsDone()) return null;
      return { distance: d.Value(), a: wasmPnt(d.PointOnShape1(1)), b: wasmPnt(d.PointOnShape2(1)) };
    } finally {
      d.delete?.();
    }
  },
  preciseVolume(solid, eps) {
    const oc: any = replicad.getOC();
    const p = new oc.GProp_GProps();
    try {
      oc.BRepGProp.VolumeProperties(solid.wrapped, p, eps, false, false);
      return p.Mass();
    } finally {
      p.delete?.();
    }
  },
  vertex: (p) => replicad.makeVertex(p),
  surfaceRange(face) {
    const oc: any = replicad.getOC();
    const T = oc.GeomAbs_SurfaceType;
    const s = new oc.BRepAdaptor_Surface(face.wrapped, true);
    const t = s.GetType();
    const out = {
      type: (t === T.GeomAbs_Cylinder ? "cylinder" : t === T.GeomAbs_Cone ? "cone" : "other") as "cylinder" | "cone" | "other",
      u0: 0,
      u1: 0,
      v0: 0,
      v1: 0,
      cylinder: undefined as { p: V3; d: V3; r: number } | undefined,
      value: (u: number, v: number): V3 => wasmPnt(s.Value(u, v)),
      dispose: () => s.delete?.(),
    };
    if (out.type === "other") return out;
    out.v0 = s.FirstVParameter();
    out.v1 = s.LastVParameter();
    out.u0 = s.FirstUParameter();
    out.u1 = s.LastUParameter();
    if (out.type === "cylinder") {
      const c = s.Cylinder();
      const ax = c.Axis();
      out.cylinder = { d: wasmPnt(ax.Direction()), p: wasmPnt(c.Location()), r: c.Radius() };
      ax.delete?.();
      c.delete?.();
    }
    return out;
  },
  partner: (a, b) => a.IsPartner(b),
  partnerGroups: (raws) => groupPartners(raws, (a, b) => a.IsPartner(b)),
  placement(raw) {
    const loc = raw.Location();
    const t = loc.Transformation();
    const m = [1, 2, 3].map((r) => [1, 2, 3].map((c) => t.Value(r, c) as number));
    const pos: V3 = [t.Value(1, 4), t.Value(2, 4), t.Value(3, 4)];
    const scale = t.ScaleFactor() as number;
    t.delete?.();
    loc.delete?.();
    return { m, pos, scale };
  },
  unplaced(raw) {
    const oc: any = replicad.getOC();
    const none = new oc.TopLoc_Location();
    const base = raw.Located(none, false);
    none.delete?.();
    return base;
  },
  // The WebAssembly build has no iterator over the members of a compound: the sub-assemblies of a file are not read.
  nesting: () => null,
  // For the same reason the surface parts inside an assembly file are not found (a file of surfaces only still opens).
  looseSurfaces: () => [],
};

const wasmPnt = (p: any): V3 => {
  const out: V3 = [p.X(), p.Y(), p.Z()];
  p.delete?.();
  return out;
};
const wasmDir = (a: any): V3 => {
  const d = a.Direction();
  const out: V3 = [d.X(), d.Y(), d.Z()];
  d.delete?.();
  return out;
};

function nativeOps(k: Addon): KernelOps {
  const history = (h: object): History => ({
    isDeleted: (s) => k.historyDeleted(h, s.wrapped),
    modified: (s) => k.historyModified(h, s.wrapped),
    generated: (s) => k.historyGenerated(h, s.wrapped),
    dispose: () => {},
  });
  const withHistory = (r: { shape: object; history: object }) => ({ shape: R.cast(r.shape), history: history(r.history) });
  return {
    native: true,
    castOwned: (raw) => R.cast(raw),
    extrude: (sketch, distance, dir) => (dir ? sketch.extrude(distance, { extrusionDirection: dir }) : sketch.extrude(distance)),
    simplify: (shape) => shape.simplify(),
    faceNormal: (face) => {
      const v = face.normalAt();
      const out: V3 = [v.x, v.y, v.z];
      v.delete?.();
      return out;
    },
    faceArea: (face) => R.measureArea(face),
    bsplineTo: (pen, bs) => pen.bsplineTo(bs),
    bsplineEdge: (bs, poles) => R.cast(k.bspline(["b", bs.degree, poles, bs.weights ?? null, bs.knots, bs.mults])),
    cylinderAxis(face) {
      if (k.surfaceType(face.wrapped) !== "CYLINDRE") return null;
      const d = k.surfaceData(face.wrapped);
      return d ? { p: d.p, d: d.d, r: d.r } : null;
    },
    boolean: (a, b, op, fuzzy) => withHistory(k.booleanWithHistory(a.wrapped, b.wrapped, op === "add" ? "fuse" : "cut", true, fuzzy ?? 0)),
    prism: (shape, step) => R.cast(k.prism(shape.wrapped, step)),
    pipe: (wire, face) => R.cast(k.pipe(wire.wrapped, face.wrapped)),
    pipeShell: (wire, face, axis, frenet) => R.cast(k.pipeShell(wire.wrapped, face.wrapped, axis, !!frenet)),
    taper(face, step, angle) {
      // OCCT 7.9 crashes in the offset of a lone circle of radius 1 mm or less (in the bisecting locus of
      // BRepFill_OffsetWire), or offsets it to nothing. A face with a circle that small is tapered at a larger size,
      // which keeps the angle, and scaled back.
      let r = Infinity;
      for (const e of face.edges as any[]) if (k.curveType(e.wrapped) === "CIRCLE") r = Math.min(r, k.curveData(e.wrapped).r);
      const s = r < 2 ? 2 / r : 1;
      if (s === 1) return R.cast(k.taper(face.wrapped, step, angle));
      const big = k.taper(face.scale(s).wrapped, step.map((v) => v * s), angle);
      return R.cast(k.transform(big, [1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, 1 / s, 0]));
    },
    edgeFeature: (type, body, edges, size, along, laws) =>
      withHistory(along && type === "chamfer" ? k.chamfer(body.wrapped, edges.map((e: any) => e.wrapped), size, along.faces.map((f: any) => f.wrapped), along.angle) : k[type](body.wrapped, edges.map((e: any) => e.wrapped), size, laws)),
    filletPlan: (body, edges) => k.filletPlan(body.wrapped, edges.map((e: any) => e.wrapped)).map((c: any) => ({ closed: c.closed, nodes: c.nodes, edges: c.edges.map((e: any) => R.cast(e)) })),
    thicken: (body, open, thickness, join) => withHistory(k.thicken(body.wrapped, open.map((o: any) => o.wrapped), -thickness, 0.001, join)),
    draft: (body, faces, pull, angle, plane) => withHistory(k.draft(body.wrapped, faces.map((f: any) => f.wrapped), pull, angle, plane.o, plane.n)),
    isValid: (shape) => k.isValid(shape.wrapped),
    failureMessage: () => null,
    surface(face) {
      const names: Record<string, SurfaceData["type"]> = { PLANE: "plane", CYLINDRE: "cylinder", CONE: "cone", SPHERE: "sphere", TORUS: "torus" };
      const kind = k.surfaceType(face.wrapped);
      if (kind === "EXTRUSION_SURFACE") return { type: "other", extrusion: k.surfaceData(face.wrapped).d };
      const type = names[kind] ?? "other";
      const d = type === "cylinder" || type === "sphere" ? k.surfaceData(face.wrapped) : null;
      return d ? { type, p: d.p, d: d.d, r: d.r } : { type };
    },
    faceOnSurface(face, onto) {
      const out = k.faceOnSurface(face.wrapped, onto.wrapped);
      return out ? R.cast(out) : null;
    },
    edgeBSpline: (edge) => k.bsplineData(edge.wrapped),
    faceBounds: (face) => k.surfaceBounds(face.wrapped),
    faceOnBounds(face, u0, u1, v0, v1) {
      const out = k.faceOnBounds(face.wrapped, u0, u1, v0, v1);
      return out ? R.cast(out) : null;
    },
    offsetFace(face, d) {
      const out = k.offsetFace(face.wrapped, d);
      return out ? R.cast(out) : null;
    },
    copy: (shape) => R.cast(k.copy(shape.wrapped)),
    split: (shape, tool) => withHistory(k.split(shape.wrapped, tool.wrapped)),
    curve(edge) {
      const t = k.curveType(edge.wrapped);
      if (t === "LINE") return { type: "line" };
      if (t !== "CIRCLE") return { type: "other" };
      const d = k.curveData(edge.wrapped);
      return { type: "circle", p: d.p, d: d.d, r: d.r };
    },
    distance: (a, b) => k.distance(a.wrapped, b.wrapped),
    preciseVolume: (solid, eps) => k.volume(solid.wrapped, eps),
    vertex: (p) => R.cast(k.vertex(p)),
    surfaceRange(face) {
      const t = k.surfaceType(face.wrapped);
      const type = t === "CYLINDRE" ? "cylinder" : t === "CONE" ? "cone" : "other";
      const none = { type: "other" as const, u0: 0, u1: 0, v0: 0, v1: 0, value: (): V3 => [0, 0, 0], dispose: () => {} };
      if (type === "other") return none;
      const [u0, u1, v0, v1] = k.surfaceBounds(face.wrapped);
      const d = type === "cylinder" ? k.surfaceData(face.wrapped) : null;
      return { type, u0, u1, v0, v1, cylinder: d ? { p: d.p, d: d.d, r: d.r } : undefined, value: (u, v) => k.surfaceValue(face.wrapped, u, v), dispose: () => {} };
    },
    partner: (a, b) => k.partner(a, b),
    // The add-on groups the solids in one pass (half a million solids in a large assembly); an older add-on compares pairs.
    partnerGroups: (raws) => (typeof k.partnerGroups === "function" ? (k.partnerGroups(raws) as Int32Array) : groupPartners(raws, (a, b) => k.partner(a, b))),
    placement(raw) {
      const t = k.placement(raw) as number[];
      const m = [0, 1, 2].map((r) => [t[4 * r], t[4 * r + 1], t[4 * r + 2]]);
      const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
      const scale = Math.sign(det) * Math.cbrt(Math.abs(det));
      return { m: scale === 1 ? m : m.map((row) => row.map((v) => v / (scale || 1))), pos: [t[3], t[7], t[11]], scale };
    },
    unplaced: (raw) => k.unplaced(raw),
    nesting: (raw) => k.nesting(raw),
    looseSurfaces: (raw) => k.looseSurfaces(raw),
  };
}

/** The operations of the kernel in use. */
export let K: KernelOps = wasmOps;

let collector: (() => void) | undefined;

/**
 * Free the shapes that nothing refers to any more. The native kernel keeps its shapes in memory outside the JavaScript
 * heap, which the collector does not see fill: a long rebuild (a threaded part, with a search of depths and many
 * booleans) can hold several gigabytes of dead shapes before the collector runs. A step that has just dropped many
 * shapes calls this. Nothing happens on WebAssembly, which frees shapes by delete().
 */
export function collectGarbage(): void {
  collector?.();
}

/** Switch the engine to the native kernel. `addon` is the loaded add-on (native/build/millkernel.node). */
export function useNativeKernel(addon: Addon): void {
  R = makeNative(addon);
  K = nativeOps(addon);
  try {
    // The collector is reached through the flag that exposes it (Node 20.16 and later, Electron 32 and later).
    const v8 = process.getBuiltinModule?.("node:v8");
    const vm = process.getBuiltinModule?.("node:vm");
    v8?.setFlagsFromString("--expose-gc");
    const gc = vm?.runInNewContext("gc");
    if (typeof gc === "function") collector = gc;
  } catch {
    collector = undefined;
  }
}

