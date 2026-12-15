// Building and changing solids: wires and faces from points, prisms, revolutions, lofts, pipes, booleans,
// fillets, chamfers, shells, and the record of which face became which.
#include "common.h"
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <Precision.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeShape.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <BRepOffsetAPI_MakeOffset.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_MakePipe.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <gp_Dir.hxx>
#include <GeomAbs_JoinType.hxx>
#include <TopExp_Explorer.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <TopLoc_Location.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_Circle.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopExp.hxx>
#include <TopoDS_Vertex.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <gp_Pnt2d.hxx>
#include <BRep_Tool.hxx>
#include <TopoDS_Compound.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Circ.hxx>
#include <gp_Trsf.hxx>
#include <cmath>
#include <memory>

// ---------- the record of an operation ----------

/** Keeps the builder of an operation alive, so that JavaScript can ask what became of each input face. */
class HistoryObj : public Napi::ObjectWrap<HistoryObj> {
 public:
  static Napi::FunctionReference ctor;
  static void Init(Napi::Env env) {
    ctor = Napi::Persistent(DefineClass(env, "History", {}));
    ctor.SuppressDestruct();
  }
  static Napi::Object Make(Napi::Env, std::shared_ptr<BRepBuilderAPI_MakeShape> b) {
    Napi::Object o = ctor.New({});
    Unwrap(o)->builder = std::move(b);
    return o;
  }
  static BRepBuilderAPI_MakeShape& Of(const Napi::Value& v) {
    if (!v.IsObject() || !v.As<Napi::Object>().InstanceOf(ctor.Value())) throw Napi::TypeError::New(v.Env(), "The record of an operation was expected");
    return *Unwrap(v.As<Napi::Object>())->builder;
  }
  explicit HistoryObj(const Napi::CallbackInfo& info) : Napi::ObjectWrap<HistoryObj>(info) {}
  std::shared_ptr<BRepBuilderAPI_MakeShape> builder;
};
Napi::FunctionReference HistoryObj::ctor;

static Napi::Array hashesOf(Napi::Env env, const TopTools_ListOfShape& list) {
  Napi::Array out = Napi::Array::New(env);
  uint32_t n = 0;
  for (TopTools_ListOfShape::Iterator it(list); it.More(); it.Next()) out.Set(n++, shapeHash(it.Value()));
  return out;
}

static Napi::Object withHistory(Napi::Env env, std::shared_ptr<BRepBuilderAPI_MakeShape> b) {
  Napi::Object out = Napi::Object::New(env);
  out.Set("shape", ShapeObj::Make(env, b->Shape()));
  out.Set("history", HistoryObj::Make(env, b));
  return out;
}

// historyDeleted(history, shape), historyModified(history, shape), historyGenerated(history, shape)
static Napi::Value HistoryDeleted(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return Napi::Boolean::New(info.Env(), HistoryObj::Of(info[0]).IsDeleted(ShapeObj::Of(info[1]))); });
}
static Napi::Value HistoryModified(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return hashesOf(info.Env(), HistoryObj::Of(info[0]).Modified(ShapeObj::Of(info[1]))); });
}
static Napi::Value HistoryGenerated(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return hashesOf(info.Env(), HistoryObj::Of(info[0]).Generated(ShapeObj::Of(info[1]))); });
}

// ---------- wires and faces ----------

// A B-spline edge from ["b", degree, poles, weights or null, knots, multiplicities]: exact, rational with weights.
static TopoDS_Edge bsplineEdge(Napi::Array s) {
  const int degree = s.Get(1u).As<Napi::Number>().Int32Value();
  Napi::Array pl = s.Get(2u).As<Napi::Array>();
  Napi::Array kn = s.Get(4u).As<Napi::Array>();
  Napi::Array mu = s.Get(5u).As<Napi::Array>();
  const int np = static_cast<int>(pl.Length()), nk = static_cast<int>(kn.Length());
  TColgp_Array1OfPnt poles(1, np);
  for (int j = 0; j < np; j++) poles.SetValue(j + 1, toPnt(pl.Get(static_cast<uint32_t>(j))));
  TColStd_Array1OfReal knots(1, nk);
  TColStd_Array1OfInteger mults(1, nk);
  for (int j = 0; j < nk; j++) {
    knots.SetValue(j + 1, kn.Get(static_cast<uint32_t>(j)).As<Napi::Number>().DoubleValue());
    mults.SetValue(j + 1, mu.Get(static_cast<uint32_t>(j)).As<Napi::Number>().Int32Value());
  }
  Handle(Geom_BSplineCurve) curve;
  if (s.Get(3u).IsArray()) {
    Napi::Array wl = s.Get(3u).As<Napi::Array>();
    TColStd_Array1OfReal weights(1, np);
    for (int j = 0; j < np; j++) weights.SetValue(j + 1, wl.Get(static_cast<uint32_t>(j)).As<Napi::Number>().DoubleValue());
    curve = new Geom_BSplineCurve(poles, weights, knots, mults, degree);
  } else {
    curve = new Geom_BSplineCurve(poles, knots, mults, degree);
  }
  return BRepBuilderAPI_MakeEdge(curve).Edge();
}

// bspline(["b", ...]): one B-spline edge.
static Napi::Value BSplineEdge(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return ShapeObj::Make(info.Env(), bsplineEdge(info[0].As<Napi::Array>())); });
}

// wire(segments): segments are ["l", a, b] (line), ["a", a, mid, b] (arc through three points) or
// ["c", center, normal, radius] (whole circle). The segments must join end to end.
static Napi::Value Wire(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    Napi::Array segs = info[0].As<Napi::Array>();
    BRepBuilderAPI_MakeWire mk;
    for (uint32_t i = 0; i < segs.Length(); i++) {
      Napi::Array s = segs.Get(i).As<Napi::Array>();
      const std::string t = s.Get(0u).As<Napi::String>().Utf8Value();
      TopoDS_Edge edge;
      if (t == "l") {
        edge = BRepBuilderAPI_MakeEdge(toPnt(s.Get(1u)), toPnt(s.Get(2u))).Edge();
      } else if (t == "a") {
        GC_MakeArcOfCircle arc(toPnt(s.Get(1u)), toPnt(s.Get(2u)), toPnt(s.Get(3u)));
        if (!arc.IsDone()) throw Napi::Error::New(env, "An arc could not be drawn through its three points");
        edge = BRepBuilderAPI_MakeEdge(arc.Value()).Edge();
      } else if (t == "b") {
        edge = bsplineEdge(s);
      } else if (t == "c") {
        gp_Circ circ(gp_Ax2(toPnt(s.Get(1u)), toDir(s.Get(2u))), s.Get(3u).As<Napi::Number>().DoubleValue());
        if (s.Length() > 4) circ = gp_Circ(gp_Ax2(toPnt(s.Get(1u)), toDir(s.Get(2u)), toDir(s.Get(4u))), s.Get(3u).As<Napi::Number>().DoubleValue());
        edge = BRepBuilderAPI_MakeEdge(circ).Edge();
      } else {
        throw Napi::TypeError::New(env, "Unknown segment: " + t);
      }
      mk.Add(edge);
      if (!mk.IsDone()) throw Napi::Error::New(env, "The outline does not join up into one line");
    }
    return ShapeObj::Make(env, mk.Wire());
  });
}

// wireOf(edges): edges (or wires) joined into one wire.
static Napi::Value WireOf(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array parts = info[0].As<Napi::Array>();
    BRepBuilderAPI_MakeWire mk;
    for (uint32_t i = 0; i < parts.Length(); i++) {
      const TopoDS_Shape& s = ShapeObj::Of(parts.Get(i));
      if (s.ShapeType() == TopAbs_EDGE) mk.Add(TopoDS::Edge(s));
      else mk.Add(TopoDS::Wire(s));
    }
    if (!mk.IsDone()) throw Napi::Error::New(info.Env(), "The edges do not join up into one line");
    return ShapeObj::Make(info.Env(), mk.Wire());
  });
}

// face(wire, holes?): the flat face inside a closed wire, less the holes.
static Napi::Value Face(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    BRepBuilderAPI_MakeFace mk(TopoDS::Wire(ShapeObj::Of(info[0])), true);
    if (!mk.IsDone()) throw Napi::Error::New(env, "The outline does not lie in one plane, or does not close");
    if (info.Length() > 1 && info[1].IsArray()) {
      Napi::Array holes = info[1].As<Napi::Array>();
      for (uint32_t i = 0; i < holes.Length(); i++) mk.Add(TopoDS::Wire(ShapeObj::Of(holes.Get(i)).Reversed()));
    }
    return ShapeObj::Make(env, mk.Face());
  });
}

// vertex(point)
static Napi::Value Vertex(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return ShapeObj::Make(info.Env(), BRepBuilderAPI_MakeVertex(toPnt(info[0])).Vertex()); });
}

// outerWire(face): the outside boundary of a face.
static Napi::Value OuterWire(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return ShapeObj::Make(info.Env(), BRepTools::OuterWire(TopoDS::Face(ShapeObj::Of(info[0])))); });
}

// ---------- copies and motions ----------

// copy(shape): a copy with geometry of its own.
static Napi::Value Copy(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepBuilderAPI_Copy mk(ShapeObj::Of(info[0]), true, false);
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// transform(shape, m): m is the 3 x 4 matrix of a motion, mirror or even scaling, row by row. Always a copy.
static Napi::Value Transform(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array m = info[1].As<Napi::Array>();
    double v[12];
    for (uint32_t i = 0; i < 12; i++) v[i] = m.Get(i).As<Napi::Number>().DoubleValue();
    gp_Trsf t;
    t.SetValues(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9], v[10], v[11]);
    BRepBuilderAPI_Transform mk(ShapeObj::Of(info[0]), t, true);
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// located(shape, m): the same geometry at another place (no copy; the placement is multiplied on).
static Napi::Value Located(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array m = info[1].As<Napi::Array>();
    double v[12];
    for (uint32_t i = 0; i < 12; i++) v[i] = m.Get(i).As<Napi::Number>().DoubleValue();
    gp_Trsf t;
    t.SetValues(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], v[9], v[10], v[11]);
    return ShapeObj::Make(info.Env(), ShapeObj::Of(info[0]).Moved(TopLoc_Location(t)));
  });
}

// ---------- solids from profiles ----------

// prism(shape, vector)
static Napi::Value Prism(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepPrimAPI_MakePrism mk(ShapeObj::Of(info[0]), toVec(info[1]), false, true);
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// revolve(shape, origin, axis, degrees)
static Napi::Value Revolve(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const gp_Ax1 axis(toPnt(info[1]), toDir(info[2]));
    const double deg = info[3].As<Napi::Number>().DoubleValue();
    if (std::abs(std::abs(deg) - 360.0) < 1e-9) {
      BRepPrimAPI_MakeRevol mk(ShapeObj::Of(info[0]), axis, false);
      return ShapeObj::Make(info.Env(), mk.Shape());
    }
    BRepPrimAPI_MakeRevol mk(ShapeObj::Of(info[0]), axis, deg * M_PI / 180.0, false);
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// loft(wires, ruled): a solid through the wires, in order.
static Napi::Value Loft(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array wires = info[0].As<Napi::Array>();
    BRepOffsetAPI_ThruSections mk(true, info[1].ToBoolean().Value(), 1e-6);
    for (uint32_t i = 0; i < wires.Length(); i++) mk.AddWire(TopoDS::Wire(ShapeObj::Of(wires.Get(i))));
    mk.Build();
    if (!mk.IsDone()) throw Napi::Error::New(info.Env(), "The loft could not be built");
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// taper(face, step, angle): the prism of a flat face along `step` (normal to the face) whose walls lean by the angle
// (radians; positive narrows the far end). The far end is the face offset in its plane by |step| * tan(angle), with
// holes offset the other way; the walls are ruled surfaces between the two.
static double areaOf(const TopoDS_Shape& face) {
  GProp_GProps props;
  BRepGProp::SurfaceProperties(face, props);
  return props.Mass();
}

// The wire offset in its plane by d: outward (a larger area) for a positive d. The side that a lone wire offsets to
// depends on its direction, so the result that has the wrong change of area is made again with the sign turned.
static TopoDS_Wire offsetWire(Napi::Env env, const TopoDS_Wire& w, double d) {
  BRepBuilderAPI_MakeFace mf(w, true);
  if (!mf.IsDone()) throw Napi::Error::New(env, "The profile is not flat");
  const double a0 = areaOf(mf.Face());
  for (const double sign : {1.0, -1.0}) {
    BRepOffsetAPI_MakeOffset mk(mf.Face(), GeomAbs_Intersection, false);
    mk.Perform(sign * d);
    if (!mk.IsDone()) throw Napi::Error::New(env, "The taper is too large for the profile");
    TopExp_Explorer ex(mk.Shape(), TopAbs_WIRE);
    if (!ex.More()) throw Napi::Error::New(env, "The taper is too large for the profile");
    const TopoDS_Wire out = TopoDS::Wire(ex.Current());
    BRepBuilderAPI_MakeFace of(out, true);
    if (of.IsDone() && (areaOf(of.Face()) - a0) * d > 0) return out;
  }
  throw Napi::Error::New(env, "The taper is too large for the profile");
}

static TopoDS_Shape taperedPiece(Napi::Env env, const TopoDS_Wire& w, double d, const gp_Vec& step) {
  gp_Trsf mv;
  mv.SetTranslation(step);
  TopoDS_Wire top = TopoDS::Wire(BRepBuilderAPI_Transform(offsetWire(env, w, d), mv, true).Shape());
  BRepOffsetAPI_ThruSections mk(true, true, 1e-6);
  mk.AddWire(w);
  mk.AddWire(top);
  mk.Build();
  if (!mk.IsDone()) throw Napi::Error::New(env, "The tapered extrusion could not be built");
  return mk.Shape();
}

static Napi::Value Taper(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const TopoDS_Face face = TopoDS::Face(ShapeObj::Of(info[0]));
    const gp_Vec step = toVec(info[1]);
    const double d = -step.Magnitude() * std::tan(info[2].As<Napi::Number>().DoubleValue());
    const TopoDS_Wire outer = BRepTools::OuterWire(face);
    TopoDS_Shape out = taperedPiece(info.Env(), outer, d, step);
    for (TopExp_Explorer ex(face, TopAbs_WIRE); ex.More(); ex.Next()) {
      const TopoDS_Wire w = TopoDS::Wire(ex.Current());
      if (w.IsSame(outer)) continue;
      BRepAlgoAPI_Cut cut(out, taperedPiece(info.Env(), w, -d, step));
      if (!cut.IsDone()) throw Napi::Error::New(info.Env(), "The tapered extrusion could not be built");
      out = cut.Shape();
    }
    return ShapeObj::Make(info.Env(), out);
  });
}

// pipe(wire, profile): the profile carried along the wire.
static Napi::Value Pipe(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepOffsetAPI_MakePipe mk(TopoDS::Wire(ShapeObj::Of(info[0])), ShapeObj::Of(info[1]));
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// pipeShell(wire, face, axis, frenet): with `frenet` the face turns with the Frenet frame of the wire (a face square to the wire stays square to it). The face carried along the wire with a fixed binormal (the axis), so that the face keeps
// its place relative to the axis of a helix, as a thread or a spring does. Holes of the face are cut from the solid.
static TopoDS_Shape shellPiece(Napi::Env env, const TopoDS_Wire& spine, const TopoDS_Wire& section, const gp_Dir& axis, bool frenet) {
  BRepOffsetAPI_MakePipeShell mk(spine);
  if (frenet) mk.SetMode(Standard_True);
  else mk.SetMode(axis);
  mk.Add(section, false, false);
  mk.Build();
  if (!mk.IsDone() || !mk.MakeSolid()) throw Napi::Error::New(env, "The sweep could not be built along the helix");
  return mk.Shape();
}

static Napi::Value PipeShell(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const TopoDS_Wire spine = TopoDS::Wire(ShapeObj::Of(info[0]));
    const TopoDS_Face face = TopoDS::Face(ShapeObj::Of(info[1]));
    const gp_Dir axis(toVec(info[2]));
    const bool frenet = info.Length() > 3 && info[3].ToBoolean().Value();
    const TopoDS_Wire outer = BRepTools::OuterWire(face);
    TopoDS_Shape out = shellPiece(info.Env(), spine, outer, axis, frenet);
    for (TopExp_Explorer ex(face, TopAbs_WIRE); ex.More(); ex.Next()) {
      const TopoDS_Wire w = TopoDS::Wire(ex.Current());
      if (w.IsSame(outer)) continue;
      BRepAlgoAPI_Cut cut(out, shellPiece(info.Env(), spine, w, axis, frenet));
      if (!cut.IsDone()) throw Napi::Error::New(info.Env(), "The sweep could not be built along the helix");
      out = cut.Shape();
    }
    return ShapeObj::Make(info.Env(), out);
  });
}

// ---------- booleans ----------

static std::shared_ptr<BRepAlgoAPI_BooleanOperation> builtBoolean(const TopoDS_Shape& a, const TopoDS_Shape& b, const std::string& op, double fuzzy, Napi::Env env) {
  std::shared_ptr<BRepAlgoAPI_BooleanOperation> mk;
  // The constructors that take the shapes build the boolean at once; a call of Build after one of those builds the
  // boolean a second time. The empty constructors build nothing.
  if (op == "fuse") mk = std::make_shared<BRepAlgoAPI_Fuse>();
  else if (op == "cut") mk = std::make_shared<BRepAlgoAPI_Cut>();
  else if (op == "common") mk = std::make_shared<BRepAlgoAPI_Common>();
  else throw Napi::TypeError::New(env, "Unknown boolean: " + op);
  TopTools_ListOfShape args, tools;
  args.Append(a);
  tools.Append(b);
  mk->SetArguments(args);
  mk->SetTools(tools);
  if (fuzzy > 0) mk->SetFuzzyValue(fuzzy);
  mk->Build();
  return mk;
}

static std::shared_ptr<BRepAlgoAPI_BooleanOperation> booleanOf(const Napi::CallbackInfo& info) {
  const TopoDS_Shape& a = ShapeObj::Of(info[0]);
  const TopoDS_Shape& b = ShapeObj::Of(info[1]);
  const std::string op = info[2].As<Napi::String>().Utf8Value();
  // An optional fifth argument: the fuzzy value (mm), for solids that touch tangentially or coincide to within it.
  const double fuzzy = info.Length() > 4 && info[4].IsNumber() ? info[4].As<Napi::Number>().DoubleValue() : 0;
  std::shared_ptr<BRepAlgoAPI_BooleanOperation> mk = builtBoolean(a, b, op, fuzzy, info.Env());
  if (!mk->IsDone() || mk->HasErrors()) throw Napi::Error::New(info.Env(), "The solids could not be combined");
  if (info.Length() > 3 && info[3].ToBoolean().Value()) {
    TopTools_IndexedMapOfShape plain;
    TopExp::MapShapes(mk->Shape(), TopAbs_FACE, plain);
    mk->SimplifyResult(true, true, 0.001);
    // Faces merged on a closed surface (a cylinder, a cone, a sphere, a torus) can leave the solid open, as the crossing
    // grooves of a knurl do, whose floors lie on one cylinder. A result with such a merge is checked. When the check
    // fails, the boolean is built again without the merge.
    bool closed = false;
    for (TopExp_Explorer ex(mk->Shape(), TopAbs_FACE); ex.More() && !closed; ex.Next()) {
      if (plain.Contains(ex.Current())) continue;
      BRepAdaptor_Surface s(TopoDS::Face(ex.Current()), false);
      closed = s.IsUPeriodic() || s.IsVPeriodic();
    }
    // The check is of the topology only (a shell that closes, faces turned the right way), far quicker than the
    // geometric check and enough to find the fault.
    if (closed && !BRepCheck_Analyzer(mk->Shape(), false).IsValid()) {
      std::shared_ptr<BRepAlgoAPI_BooleanOperation> raw = builtBoolean(a, b, op, fuzzy, info.Env());
      if (raw->IsDone() && !raw->HasErrors() && BRepCheck_Analyzer(raw->Shape(), false).IsValid()) return raw;
    }
  }
  return mk;
}

// boolean(a, b, "fuse" | "cut" | "common", simplify, fuzzy?): the result alone.
static Napi::Value Boolean(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return ShapeObj::Make(info.Env(), booleanOf(info)->Shape()); });
}
// booleanWithHistory(a, b, op, simplify, fuzzy?): { shape, history }.
static Napi::Value BooleanWithHistory(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value { return withHistory(info.Env(), booleanOf(info)); });
}

// unify(shape): faces on one surface merged, and their edges.
static Napi::Value Unify(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    ShapeUpgrade_UnifySameDomain u(ShapeObj::Of(info[0]), true, true, false);
    u.Build();
    return ShapeObj::Make(info.Env(), u.Shape());
  });
}

// faceOnSurface(face, onto): the face rebuilt on the surface of `onto` (the same surface, not a copy), its outer
// boundary unchanged; null if that fails. Faces on one surface merge in a boolean.
static Napi::Value FaceOnSurface(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    TopoDS_Face face = TopoDS::Face(ShapeObj::Of(info[0]));
    TopoDS_Face onto = TopoDS::Face(ShapeObj::Of(info[1]));
    TopLoc_Location loc;
    Handle(Geom_Surface) surface = BRep_Tool::Surface(onto, loc);
    TopoDS_Wire wire = TopoDS::Wire(BRepTools::OuterWire(face).Moved(loc.Inverted()));
    BRepBuilderAPI_MakeFace mk(surface, wire, true);
    if (!mk.IsDone()) return info.Env().Null();
    ShapeFix_Face fix(mk.Face());
    fix.Perform();
    return ShapeObj::Make(info.Env(), fix.Face().Moved(loc));
  });
}

// faceOnBounds(face, u0, u1, v0, v1): a face on the surface of `face` (the same surface) over the given parameter
// ranges, which may reach past the edges of `face`; null if that fails.
static Napi::Value FaceOnBounds(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    TopoDS_Face face = TopoDS::Face(ShapeObj::Of(info[0]));
    TopLoc_Location loc;
    Handle(Geom_Surface) surface = BRep_Tool::Surface(face, loc);
    BRepBuilderAPI_MakeFace mk(surface, info[1].As<Napi::Number>().DoubleValue(), info[2].As<Napi::Number>().DoubleValue(),
                               info[3].As<Napi::Number>().DoubleValue(), info[4].As<Napi::Number>().DoubleValue(), Precision::Confusion());
    if (!mk.IsDone()) return info.Env().Null();
    return ShapeObj::Make(info.Env(), mk.Face().Moved(loc));
  });
}

// offsetFace(face, d): a face on the surface of `face` moved `d` along the normal that points out of the face (in for a
// negative d), over the same bounds; null if that fails.
static Napi::Value OffsetFace(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepOffsetAPI_MakeOffsetShape mk;
    mk.PerformBySimple(ShapeObj::Of(info[0]), info[1].As<Napi::Number>().DoubleValue());
    if (!mk.IsDone()) return info.Env().Null();
    TopExp_Explorer ex(mk.Shape(), TopAbs_FACE);
    if (!ex.More()) return info.Env().Null();
    return ShapeObj::Make(info.Env(), ex.Current());
  });
}

// split(shape, tool): `shape` cut into pieces along the faces of `tool`, { shape, history }.
static Napi::Value Split(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    auto mk = std::make_shared<BRepAlgoAPI_Splitter>();
    TopTools_ListOfShape args, tools;
    args.Append(ShapeObj::Of(info[0]));
    tools.Append(ShapeObj::Of(info[1]));
    mk->SetArguments(args);
    mk->SetTools(tools);
    mk->Build();
    if (!mk->IsDone() || mk->HasErrors()) throw Napi::Error::New(info.Env(), "The solid could not be split");
    return withHistory(info.Env(), mk);
  });
}

// ---------- edges and walls ----------

// filletPlan(shape, edges): the contours (chains of tangent edges) that a fillet of these edges rounds together, each as
// { closed, edges, nodes: [{ at, u }] }: its edges, and its vertices with their relative position 0..1 along the contour.
static Napi::Value FilletPlan(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepFilletAPI_MakeFillet mk(ShapeObj::Of(info[0]), ChFi3d_Rational);
    Napi::Array edges = info[1].As<Napi::Array>();
    for (uint32_t i = 0; i < edges.Length(); i++) mk.Add(TopoDS::Edge(ShapeObj::Of(edges.Get(i))));
    Napi::Env env = info.Env();
    Napi::Array out = Napi::Array::New(env);
    for (int ic = 1; ic <= mk.NbContours(); ic++) {
      Napi::Object c = Napi::Object::New(env);
      Napi::Array es = Napi::Array::New(env);
      Napi::Array ns = Napi::Array::New(env);
      std::vector<TopoDS_Vertex> seen;
      uint32_t nn = 0;
      for (int j = 1; j <= mk.NbEdges(ic); j++) {
        const TopoDS_Edge& e = mk.Edge(ic, j);
        es.Set(j - 1, ShapeObj::Make(env, e));
        TopoDS_Vertex v1, v2;
        TopExp::Vertices(e, v1, v2, false);
        for (const TopoDS_Vertex& v : {v1, v2}) {
          bool have = false;
          for (const auto& w : seen) have = have || w.IsSame(v);
          if (have) continue;
          seen.push_back(v);
          gp_Pnt p = BRep_Tool::Pnt(v);
          Napi::Object n = Napi::Object::New(env);
          Napi::Array at = Napi::Array::New(env, 3);
          at.Set(0u, p.X());
          at.Set(1u, p.Y());
          at.Set(2u, p.Z());
          n.Set("at", at);
          n.Set("u", mk.RelativeAbscissa(ic, v));
          ns.Set(nn++, n);
        }
      }
      c.Set("closed", Napi::Boolean::New(env, mk.Closed(ic)));
      c.Set("edges", es);
      c.Set("nodes", ns);
      out.Set(ic - 1, c);
    }
    return out;
  });
}

// fillet(shape, edges, radius, laws?): { shape, history }. `laws` has one entry for each contour of filletPlan: null for
// the constant radius, or a flat array [u0, r0, u1, r1, ...] of a radius that evolves through those pairs.
static Napi::Value Fillet(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    auto mk = std::make_shared<BRepFilletAPI_MakeFillet>(ShapeObj::Of(info[0]), ChFi3d_Rational);
    Napi::Array edges = info[1].As<Napi::Array>();
    const double r = info[2].As<Napi::Number>().DoubleValue();
    for (uint32_t i = 0; i < edges.Length(); i++) mk->Add(r, TopoDS::Edge(ShapeObj::Of(edges.Get(i))));
    if (info.Length() >= 4 && info[3].IsArray()) {
      Napi::Array laws = info[3].As<Napi::Array>();
      for (uint32_t k = 0; k < laws.Length() && (int)k < mk->NbContours(); k++) {
        if (!laws.Get(k).IsArray()) continue;
        Napi::Array flat = laws.Get(k).As<Napi::Array>();
        const int n = (int)flat.Length() / 2;
        if (n < 2) continue;
        TColgp_Array1OfPnt2d pairs(1, n);
        for (int m = 0; m < n; m++) pairs.SetValue(m + 1, gp_Pnt2d(flat.Get(2 * m).As<Napi::Number>().DoubleValue(), flat.Get(2 * m + 1).As<Napi::Number>().DoubleValue()));
        mk->SetRadius(pairs, (int)k + 1, 1);
      }
    }
    mk->Build();
    if (!mk->IsDone()) {
      std::string why = "The fillet could not be built";
      why += " (contours " + std::to_string(mk->NbContours()) + ", faulty " + std::to_string(mk->NbFaultyContours()) + ", faulty vertices " + std::to_string(mk->NbFaultyVertices()) + ")";
      throw Napi::Error::New(info.Env(), why);
    }
    return withHistory(info.Env(), mk);
  });
}
static Napi::Value Chamfer(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    auto mk = std::make_shared<BRepFilletAPI_MakeChamfer>(ShapeObj::Of(info[0]));
    Napi::Array edges = info[1].As<Napi::Array>();
    const double d = info[2].As<Napi::Number>().DoubleValue();
    // chamfer(shape, edges, distance, faces, angle): the distance along the face of each edge, at the angle (radians).
    if (info.Length() >= 5 && info[3].IsArray()) {
      Napi::Array faces = info[3].As<Napi::Array>();
      const double angle = info[4].As<Napi::Number>().DoubleValue();
      for (uint32_t i = 0; i < edges.Length(); i++) mk->AddDA(d, angle, TopoDS::Edge(ShapeObj::Of(edges.Get(i))), TopoDS::Face(ShapeObj::Of(faces.Get(i))));
    } else
      for (uint32_t i = 0; i < edges.Length(); i++) mk->Add(d, TopoDS::Edge(ShapeObj::Of(edges.Get(i))));
    mk->Build();
    if (!mk->IsDone()) throw Napi::Error::New(info.Env(), "The chamfer could not be built");
    return withHistory(info.Env(), mk);
  });
}

// thicken(shape, openFaces, offset, tolerance, "arc" | "intersection"): the hollowed solid, { shape, history }.
static Napi::Value Thicken(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    TopTools_ListOfShape open;
    Napi::Array faces = info[1].As<Napi::Array>();
    for (uint32_t i = 0; i < faces.Length(); i++) open.Append(ShapeObj::Of(faces.Get(i)));
    const bool arc = info[4].As<Napi::String>().Utf8Value() == "arc";
    auto mk = std::make_shared<BRepOffsetAPI_MakeThickSolid>();
    mk->MakeThickSolidByJoin(ShapeObj::Of(info[0]), open, info[2].As<Napi::Number>().DoubleValue(), info[3].As<Napi::Number>().DoubleValue(), BRepOffset_Skin, false, false, arc ? GeomAbs_Arc : GeomAbs_Intersection, false);
    if (!mk->IsDone()) throw Napi::Error::New(info.Env(), "The shell could not be built");
    return withHistory(info.Env(), mk);
  });
}

// draft(shape, faces, pull, angle, planePoint, planeNormal): the faces tilted by the angle (radians) away from the
// pull direction, each about the line where the face meets the neutral plane; { shape, history }.
static Napi::Value Draft(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    auto mk = std::make_shared<BRepOffsetAPI_DraftAngle>(ShapeObj::Of(info[0]));
    Napi::Array faces = info[1].As<Napi::Array>();
    const gp_Dir pull = toDir(info[2]);
    const double angle = info[3].As<Napi::Number>().DoubleValue();
    const gp_Pln plane(toPnt(info[4]), toDir(info[5]));
    for (uint32_t i = 0; i < faces.Length(); i++) {
      mk->Add(TopoDS::Face(ShapeObj::Of(faces.Get(i))), pull, angle, plane, true);
      if (!mk->AddDone()) throw Napi::Error::New(info.Env(), "Face " + std::to_string(i + 1) + " cannot be drafted");
    }
    mk->Build();
    if (!mk->IsDone()) throw Napi::Error::New(info.Env(), "The draft could not be built");
    return withHistory(info.Env(), mk);
  });
}

// ---------- gathering ----------

// compound(shapes)
static Napi::Value Compound(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array parts = info[0].As<Napi::Array>();
    BRep_Builder b;
    TopoDS_Compound c;
    b.MakeCompound(c);
    for (uint32_t i = 0; i < parts.Length(); i++) b.Add(c, ShapeObj::Of(parts.Get(i)));
    return ShapeObj::Make(info.Env(), c);
  });
}

// solidOf(faces): the faces sewn into a closed skin, as a solid.
static Napi::Value SolidOf(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Array faces = info[0].As<Napi::Array>();
    BRepBuilderAPI_Sewing sew(1e-6, true, true, true, false);
    for (uint32_t i = 0; i < faces.Length(); i++) sew.Add(ShapeObj::Of(faces.Get(i)));
    sew.Perform();
    TopoDS_Shape sewn = sew.SewedShape();
    if (sewn.IsNull() || sewn.ShapeType() != TopAbs_SHELL) throw Napi::Error::New(info.Env(), "The faces do not close into one skin");
    ShapeFix_Solid fix;
    TopoDS_Solid solid = fix.SolidFromShell(TopoDS::Shell(sewn));
    return ShapeObj::Make(info.Env(), solid);
  });
}

// isValid(shape)
static Napi::Value IsValid(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepCheck_Analyzer a(ShapeObj::Of(info[0]), true, false);
    return Napi::Boolean::New(info.Env(), a.IsValid());
  });
}

void initOps(Napi::Env env, Napi::Object exports) {
  HistoryObj::Init(env);
  addFn(env, exports, "historyDeleted", HistoryDeleted);
  addFn(env, exports, "historyModified", HistoryModified);
  addFn(env, exports, "historyGenerated", HistoryGenerated);
  addFn(env, exports, "wire", Wire);
  addFn(env, exports, "bspline", BSplineEdge);
  addFn(env, exports, "wireOf", WireOf);
  addFn(env, exports, "face", Face);
  addFn(env, exports, "outerWire", OuterWire);
  addFn(env, exports, "vertex", Vertex);
  addFn(env, exports, "copy", Copy);
  addFn(env, exports, "transform", Transform);
  addFn(env, exports, "located", Located);
  addFn(env, exports, "prism", Prism);
  addFn(env, exports, "faceOnSurface", FaceOnSurface);
  addFn(env, exports, "faceOnBounds", FaceOnBounds);
  addFn(env, exports, "offsetFace", OffsetFace);
  addFn(env, exports, "split", Split);
  addFn(env, exports, "revolve", Revolve);
  addFn(env, exports, "loft", Loft);
  addFn(env, exports, "pipe", Pipe);
  addFn(env, exports, "pipeShell", PipeShell);
  addFn(env, exports, "taper", Taper);
  addFn(env, exports, "boolean", Boolean);
  addFn(env, exports, "booleanWithHistory", BooleanWithHistory);
  addFn(env, exports, "unify", Unify);
  addFn(env, exports, "fillet", Fillet);
  addFn(env, exports, "filletPlan", FilletPlan);
  addFn(env, exports, "chamfer", Chamfer);
  addFn(env, exports, "thicken", Thicken);
  addFn(env, exports, "draft", Draft);
  addFn(env, exports, "compound", Compound);
  addFn(env, exports, "solidOf", SolidOf);
  addFn(env, exports, "isValid", IsValid);
}
