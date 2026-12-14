// What a face or an edge is: its kind of surface or curve, where it lies, and its measures.
#include "common.h"
#include <BRepAdaptor_Curve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <GProp_GProps.hxx>
#include <ShapeAnalysis_Surface.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Iterator.hxx>
#include <unordered_map>
#include <vector>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

static const char* surfaceName(GeomAbs_SurfaceType t) {
  switch (t) {
    case GeomAbs_Plane: return "PLANE";
    case GeomAbs_Cylinder: return "CYLINDRE";
    case GeomAbs_Cone: return "CONE";
    case GeomAbs_Sphere: return "SPHERE";
    case GeomAbs_Torus: return "TORUS";
    case GeomAbs_BezierSurface: return "BEZIER_SURFACE";
    case GeomAbs_BSplineSurface: return "BSPLINE_SURFACE";
    case GeomAbs_SurfaceOfRevolution: return "REVOLUTION_SURFACE";
    case GeomAbs_SurfaceOfExtrusion: return "EXTRUSION_SURFACE";
    case GeomAbs_OffsetSurface: return "OFFSET_SURFACE";
    default: return "OTHER_SURFACE";
  }
}
static const char* curveName(GeomAbs_CurveType t) {
  switch (t) {
    case GeomAbs_Line: return "LINE";
    case GeomAbs_Circle: return "CIRCLE";
    case GeomAbs_Ellipse: return "ELLIPSE";
    case GeomAbs_Hyperbola: return "HYPERBOLA";
    case GeomAbs_Parabola: return "PARABOLA";
    case GeomAbs_BezierCurve: return "BEZIER_CURVE";
    case GeomAbs_BSplineCurve: return "BSPLINE_CURVE";
    case GeomAbs_OffsetCurve: return "OFFSET_CURVE";
    default: return "OTHER_CURVE";
  }
}

// surfaceType(face), curveType(edge)
static Napi::Value SurfaceType(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepAdaptor_Surface s(TopoDS::Face(ShapeObj::Of(info[0])), false);
    return Napi::String::New(info.Env(), surfaceName(s.GetType()));
  });
}
static Napi::Value CurveType(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepAdaptor_Curve c(TopoDS::Edge(ShapeObj::Of(info[0])));
    return Napi::String::New(info.Env(), curveName(c.GetType()));
  });
}

// faceCenter(face): the centroid of the face.
static Napi::Value FaceCenter(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(ShapeObj::Of(info[0]), props);
    return fromPnt(info.Env(), props.CentreOfMass());
  });
}

// faceProps(face): { area, center } in one pass over the face.
static Napi::Value FaceProps(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(ShapeObj::Of(info[0]), props);
    Napi::Object o = Napi::Object::New(info.Env());
    o.Set("area", props.Mass());
    o.Set("center", fromPnt(info.Env(), props.CentreOfMass()));
    return o;
  });
}

// faceNormal(face, point?): the outward normal at the point of the face nearest the given point (the centroid by default).
static Napi::Value FaceNormal(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const TopoDS_Face& face = TopoDS::Face(ShapeObj::Of(info[0]));
    {
      // A flat face has one normal: no need to look for the point of the face nearest the centroid.
      BRepAdaptor_Surface ad(face, false);
      if (ad.GetType() == GeomAbs_Plane) {
        const gp_Pln pln = ad.Plane();
        gp_Dir n = pln.Axis().Direction();
        if (!pln.Position().Direct()) n.Reverse();
        if (face.Orientation() == TopAbs_REVERSED) n.Reverse();
        return fromXYZ(info.Env(), n.X(), n.Y(), n.Z());
      }
    }
    gp_Pnt at;
    if (info.Length() > 1 && info[1].IsArray()) at = toPnt(info[1]);
    else {
      GProp_GProps props;
      BRepGProp::SurfaceProperties(face, props);
      at = props.CentreOfMass();
    }
    Handle(Geom_Surface) surf = BRep_Tool::Surface(face);
    ShapeAnalysis_Surface sas(surf);
    gp_Pnt2d uv = sas.ValueOfUV(at, 1e-6);
    BRepGProp_Face gf(face);
    gp_Pnt p;
    gp_Vec n;
    gf.Normal(uv.X(), uv.Y(), p, n);
    return fromXYZ(info.Env(), n.X(), n.Y(), n.Z());
  });
}

// surfaceData(face): the numbers of a simple surface. Cylinder: { p, d, r }. Cone: { p, d, r, angle }.
// Sphere: { p, r }. Torus: { p, d, r, r2 }. Plane: { p, d }. A surface of linear extrusion: { d }, the direction of
// the sweep. Null for any other surface.
static Napi::Value SurfaceData(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepAdaptor_Surface s(TopoDS::Face(ShapeObj::Of(info[0])), true);
    Napi::Object o = Napi::Object::New(env);
    switch (s.GetType()) {
      case GeomAbs_Plane: {
        gp_Pln pl = s.Plane();
        o.Set("p", fromPnt(env, pl.Location()));
        o.Set("d", fromXYZ(env, pl.Axis().Direction().X(), pl.Axis().Direction().Y(), pl.Axis().Direction().Z()));
        return o;
      }
      case GeomAbs_Cylinder: {
        gp_Cylinder c = s.Cylinder();
        o.Set("p", fromPnt(env, c.Location()));
        o.Set("d", fromXYZ(env, c.Axis().Direction().X(), c.Axis().Direction().Y(), c.Axis().Direction().Z()));
        o.Set("r", c.Radius());
        return o;
      }
      case GeomAbs_Cone: {
        gp_Cone c = s.Cone();
        o.Set("p", fromPnt(env, c.Location()));
        o.Set("d", fromXYZ(env, c.Axis().Direction().X(), c.Axis().Direction().Y(), c.Axis().Direction().Z()));
        o.Set("r", c.RefRadius());
        o.Set("angle", c.SemiAngle());
        return o;
      }
      case GeomAbs_Sphere: {
        gp_Sphere c = s.Sphere();
        o.Set("p", fromPnt(env, c.Location()));
        o.Set("r", c.Radius());
        return o;
      }
      case GeomAbs_SurfaceOfExtrusion: {
        gp_Dir d = s.Direction();
        o.Set("d", fromXYZ(env, d.X(), d.Y(), d.Z()));
        return o;
      }
      case GeomAbs_Torus: {
        gp_Torus c = s.Torus();
        o.Set("p", fromPnt(env, c.Location()));
        o.Set("d", fromXYZ(env, c.Axis().Direction().X(), c.Axis().Direction().Y(), c.Axis().Direction().Z()));
        o.Set("r", c.MajorRadius());
        o.Set("r2", c.MinorRadius());
        return o;
      }
      default:
        return env.Null();
    }
  });
}

// surfaceBounds(face): [u0, u1, v0, v1], the range of the surface that the face covers.
static Napi::Value SurfaceBounds(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepAdaptor_Surface s(TopoDS::Face(ShapeObj::Of(info[0])), true);
    Napi::Array out = Napi::Array::New(env, 4);
    out.Set(0u, s.FirstUParameter());
    out.Set(1u, s.LastUParameter());
    out.Set(2u, s.FirstVParameter());
    out.Set(3u, s.LastVParameter());
    return out;
  });
}

// surfaceValue(face, u, v): the point of the surface at (u, v).
static Napi::Value SurfaceValue(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepAdaptor_Surface s(TopoDS::Face(ShapeObj::Of(info[0])), true);
    return fromPnt(info.Env(), s.Value(info[1].As<Napi::Number>().DoubleValue(), info[2].As<Napi::Number>().DoubleValue()));
  });
}

// edgeAt(edge, t): the point and the tangent at a fraction t (0 to 1) of the way along the edge's curve.
static Napi::Value EdgeAt(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepAdaptor_Curve c(TopoDS::Edge(ShapeObj::Of(info[0])));
    const double t = info[1].As<Napi::Number>().DoubleValue();
    const double u = c.FirstParameter() + (c.LastParameter() - c.FirstParameter()) * t;
    gp_Pnt p;
    gp_Vec d;
    c.D1(u, p, d);
    Napi::Object o = Napi::Object::New(env);
    o.Set("p", fromPnt(env, p));
    o.Set("d", fromXYZ(env, d.X(), d.Y(), d.Z()));
    return o;
  });
}

// edgeLength(edge)
static Napi::Value EdgeLength(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepAdaptor_Curve c(TopoDS::Edge(ShapeObj::Of(info[0])));
    return Napi::Number::New(info.Env(), GCPnts_AbscissaPoint::Length(c));
  });
}

// curveData(edge): Circle: { p, d, r }. Line: { p, d }. Null otherwise.
static Napi::Value CurveData(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepAdaptor_Curve c(TopoDS::Edge(ShapeObj::Of(info[0])));
    Napi::Object o = Napi::Object::New(env);
    if (c.GetType() == GeomAbs_Circle) {
      gp_Circ k = c.Circle();
      o.Set("p", fromPnt(env, k.Location()));
      o.Set("d", fromXYZ(env, k.Axis().Direction().X(), k.Axis().Direction().Y(), k.Axis().Direction().Z()));
      o.Set("r", k.Radius());
      return o;
    }
    if (c.GetType() == GeomAbs_Line) {
      gp_Lin l = c.Line();
      o.Set("p", fromPnt(env, l.Location()));
      o.Set("d", fromXYZ(env, l.Direction().X(), l.Direction().Y(), l.Direction().Z()));
      return o;
    }
    return env.Null();
  });
}

// bsplineData(edge): the B-spline of an edge (in its place in space, trimmed to the edge): { degree, poles, weights?,
// knots, mults }, in the direction of the curve. Null for an edge that is not a B-spline.
static Napi::Value BSplineData(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepAdaptor_Curve c(TopoDS::Edge(ShapeObj::Of(info[0])));
    if (c.GetType() != GeomAbs_BSplineCurve) return env.Null();
    Handle(Geom_BSplineCurve) bs = Handle(Geom_BSplineCurve)::DownCast(c.BSpline()->Copy());
    if (bs.IsNull()) return env.Null();
    if (bs->IsPeriodic()) bs->SetNotPeriodic();
    bs->Segment(c.FirstParameter(), c.LastParameter(), 1e-9);
    Napi::Object o = Napi::Object::New(env);
    o.Set("degree", bs->Degree());
    Napi::Array poles = Napi::Array::New(env, bs->NbPoles());
    for (int i = 1; i <= bs->NbPoles(); i++) poles.Set(static_cast<uint32_t>(i - 1), fromPnt(env, bs->Pole(i)));
    o.Set("poles", poles);
    if (bs->IsRational()) {
      Napi::Array w = Napi::Array::New(env, bs->NbPoles());
      for (int i = 1; i <= bs->NbPoles(); i++) w.Set(static_cast<uint32_t>(i - 1), bs->Weight(i));
      o.Set("weights", w);
    }
    Napi::Array kn = Napi::Array::New(env, bs->NbKnots());
    Napi::Array mu = Napi::Array::New(env, bs->NbKnots());
    for (int i = 1; i <= bs->NbKnots(); i++) {
      kn.Set(static_cast<uint32_t>(i - 1), bs->Knot(i));
      mu.Set(static_cast<uint32_t>(i - 1), bs->Multiplicity(i));
    }
    o.Set("knots", kn);
    o.Set("mults", mu);
    return o;
  });
}

// volumeProps(shape): { volume, center }
static Napi::Value VolumeProps(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    GProp_GProps props;
    BRepGProp::VolumeProperties(ShapeObj::Of(info[0]), props);
    Napi::Object o = Napi::Object::New(info.Env());
    o.Set("volume", props.Mass());
    o.Set("center", fromPnt(info.Env(), props.CentreOfMass()));
    return o;
  });
}

// distance(a, b): { distance, a: point on a, b: point on b }, or null if the kernel cannot tell.
static Napi::Value Distance(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepExtrema_DistShapeShape d(ShapeObj::Of(info[0]), ShapeObj::Of(info[1]));
    if (!d.IsDone() || d.NbSolution() < 1) return env.Null();
    Napi::Object o = Napi::Object::New(env);
    o.Set("distance", d.Value());
    o.Set("a", fromPnt(env, d.PointOnShape1(1)));
    o.Set("b", fromPnt(env, d.PointOnShape2(1)));
    return o;
  });
}

// same(a, b): the same face or edge (whatever its orientation); partner(a, b): the same geometry, possibly placed elsewhere.
static Napi::Value Same(const Napi::CallbackInfo& info) {
  return Napi::Boolean::New(info.Env(), ShapeObj::Of(info[0]).IsSame(ShapeObj::Of(info[1])));
}
static Napi::Value Partner(const Napi::CallbackInfo& info) {
  return Napi::Boolean::New(info.Env(), ShapeObj::Of(info[0]).IsPartner(ShapeObj::Of(info[1])));
}

// partnerGroups(shapes): for each shape, the number of its group. The shapes of a group are the same geometry,
// placed (perhaps) in different places, as partner tells; the groups are numbered in the order of their first shapes.
static Napi::Value PartnerGroups(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array in = info[0].As<Napi::Array>();
    std::unordered_map<const TopoDS_TShape*, int32_t> groups;
    Napi::Int32Array out = Napi::Int32Array::New(info.Env(), in.Length());
    for (uint32_t i = 0; i < in.Length(); i++) {
      const int32_t next = (int32_t)groups.size();
      out[i] = groups.emplace(ShapeObj::Of(in.Get(i)).TShape().get(), next).first->second;
    }
    return out;
  });
}

// placement(shape): the 3 x 4 matrix of the placement of the shape, row by row.
static Napi::Value Placement(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  const gp_Trsf t = ShapeObj::Of(info[0]).Location().Transformation();
  Napi::Array m = Napi::Array::New(env, 12);
  for (int r = 1; r <= 3; r++)
    for (int c = 1; c <= 4; c++) m.Set(static_cast<uint32_t>((r - 1) * 4 + c - 1), t.Value(r, c));
  return m;
}

// unplaced(shape): the shape with no placement (its geometry where the geometry was defined).
static Napi::Value Unplaced(const Napi::CallbackInfo& info) {
  return ShapeObj::Make(info.Env(), ShapeObj::Of(info[0]).Located(TopLoc_Location()));
}

// nesting(shape): how the compounds of a shape nest (the sub-assemblies of a file read from another program).
// Returns { parents, members }: for each compound its parent compound (-1 for the shape itself) and its direct
// members in order. A member is the index of a compound (1 or more), minus one minus the index of a solid in the
// order of sub(shape, "solid"), or 0 for anything else (a loose face, a wire).
static void walkNesting(const TopoDS_Shape& s, int parent, const TopTools_IndexedMapOfShape& solids, std::vector<int>& parents,
                        std::vector<std::vector<int>>& members) {
  const int me = static_cast<int>(parents.size());
  parents.push_back(parent);
  members.emplace_back();
  for (TopoDS_Iterator it(s); it.More(); it.Next()) {
    const TopoDS_Shape& c = it.Value();
    if (c.ShapeType() == TopAbs_SOLID) {
      members[me].push_back(-solids.FindIndex(c)); // FindIndex counts from 1: solid k is the member -(k + 1)
    } else if (c.ShapeType() < TopAbs_SOLID) {
      members[me].push_back(static_cast<int>(parents.size()));
      walkNesting(c, me, solids, parents, members);
    } else {
      members[me].push_back(0);
    }
  }
}
static Napi::Value Nesting(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    const TopoDS_Shape shape = ShapeObj::Of(info[0]);
    TopTools_IndexedMapOfShape solids;
    TopExp::MapShapes(shape, TopAbs_SOLID, solids);
    std::vector<int> parents;
    std::vector<std::vector<int>> members;
    if (shape.ShapeType() < TopAbs_SOLID) walkNesting(shape, -1, solids, parents, members);
    auto list = [&](const std::vector<int>& v) {
      Napi::Array a = Napi::Array::New(env, v.size());
      for (size_t i = 0; i < v.size(); i++) a.Set(static_cast<uint32_t>(i), v[i]);
      return a;
    };
    Napi::Array all = Napi::Array::New(env, members.size());
    for (size_t i = 0; i < members.size(); i++) all.Set(static_cast<uint32_t>(i), list(members[i]));
    Napi::Object o = Napi::Object::New(env);
    o.Set("parents", list(parents));
    o.Set("members", all);
    return o;
  });
}

// looseSurfaces(shape): the surfaces of a shape that belong to no solid, as one compound for each group they sit
// in (the skins and faces of one surface part of a file), each in its place.
static void walkLoose(const TopoDS_Shape& s, std::vector<TopoDS_Shape>& out) {
  if (s.ShapeType() == TopAbs_SHELL || s.ShapeType() == TopAbs_FACE) {
    out.push_back(s);
    return;
  }
  if (s.ShapeType() >= TopAbs_SOLID) return;
  BRep_Builder b;
  TopoDS_Compound group;
  bool any = false;
  for (TopoDS_Iterator it(s); it.More(); it.Next()) {
    const TopoDS_Shape& c = it.Value();
    if (c.ShapeType() == TopAbs_SHELL || c.ShapeType() == TopAbs_FACE) {
      if (!any) b.MakeCompound(group);
      any = true;
      b.Add(group, c);
    } else if (c.ShapeType() < TopAbs_SOLID) walkLoose(c, out);
  }
  if (any) out.push_back(group);
}
static Napi::Value LooseSurfaces(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    std::vector<TopoDS_Shape> found;
    walkLoose(ShapeObj::Of(info[0]), found);
    Napi::Array a = Napi::Array::New(env, found.size());
    for (size_t i = 0; i < found.size(); i++) a.Set(static_cast<uint32_t>(i), ShapeObj::Make(env, found[i]));
    return a;
  });
}

void initInfo(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "surfaceType", SurfaceType);
  addFn(env, exports, "curveType", CurveType);
  addFn(env, exports, "faceCenter", FaceCenter);
  addFn(env, exports, "faceProps", FaceProps);
  addFn(env, exports, "faceNormal", FaceNormal);
  addFn(env, exports, "surfaceData", SurfaceData);
  addFn(env, exports, "surfaceBounds", SurfaceBounds);
  addFn(env, exports, "surfaceValue", SurfaceValue);
  addFn(env, exports, "edgeAt", EdgeAt);
  addFn(env, exports, "edgeLength", EdgeLength);
  addFn(env, exports, "curveData", CurveData);
  addFn(env, exports, "bsplineData", BSplineData);
  addFn(env, exports, "volumeProps", VolumeProps);
  addFn(env, exports, "distance", Distance);
  addFn(env, exports, "same", Same);
  addFn(env, exports, "partner", Partner);
  addFn(env, exports, "partnerGroups", PartnerGroups);
  addFn(env, exports, "placement", Placement);
  addFn(env, exports, "unplaced", Unplaced);
  addFn(env, exports, "nesting", Nesting);
  addFn(env, exports, "looseSurfaces", LooseSurfaces);
}
