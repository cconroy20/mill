// Flat views of a solid for drawings: the edges as seen along a direction, split into those in sight and
// those hidden behind the solid.
#include "common.h"
#include <BRepAdaptor_Curve.hxx>
#include <BRepLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <HLRBRep_PolyAlgo.hxx>
#include <HLRBRep_PolyHLRToShape.hxx>
#include <BRep_Builder.hxx>
#include <IMeshTools_Parameters.hxx>
#include <TopoDS_Compound.hxx>
#include <unordered_set>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Ax2.hxx>
#include <vector>

static const int SAMPLES = 33;

static void addEdges(Napi::Env env, Napi::Array out, const TopoDS_Shape& compound) {
  if (compound.IsNull()) return;
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(compound, TopAbs_EDGE, edges);
  for (int i = 1; i <= edges.Extent(); i++) {
    const TopoDS_Edge& e = TopoDS::Edge(edges(i));
    BRepLib::BuildCurves3d(e);
    try {
      BRepAdaptor_Curve c(e);
      const char* type = c.GetType() == GeomAbs_Line ? "LINE" : c.GetType() == GeomAbs_Circle ? "CIRCLE" : "OTHER";
      Napi::Float64Array pts = Napi::Float64Array::New(env, 2 * SAMPLES);
      const double u0 = c.FirstParameter(), u1 = c.LastParameter();
      for (int k = 0; k < SAMPLES; k++) {
        gp_Pnt p = c.Value(u0 + (u1 - u0) * k / (SAMPLES - 1));
        pts[2 * k] = p.X();
        pts[2 * k + 1] = p.Y();
      }
      Napi::Object o = Napi::Object::New(env);
      o.Set("type", type);
      o.Set("pts", pts);
      out.Set(out.Length(), o);
    } catch (const Standard_Failure&) {
      // an edge with no curve draws nothing
    }
  }
}

// project(shape, position, direction, xAxis): { visible, hidden }. Each entry is a curve in the plane of the
// view: its type ("LINE", "CIRCLE" or "OTHER") and 33 points (x, y) at even steps of its parameter.
static Napi::Value Project(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    Handle(HLRBRep_Algo) hlr = new HLRBRep_Algo();
    hlr->Add(ShapeObj::Of(info[0]), 0);
    HLRAlgo_Projector projector(gp_Ax2(toPnt(info[1]), toDir(info[2]), toDir(info[3])));
    hlr->Projector(projector);
    hlr->Update();
    hlr->Hide();
    HLRBRep_HLRToShape shapes(hlr);
    Napi::Array visible = Napi::Array::New(env);
    Napi::Array hidden = Napi::Array::New(env);
    addEdges(env, visible, shapes.VCompound());
    addEdges(env, visible, shapes.Rg1LineVCompound());
    addEdges(env, visible, shapes.OutLineVCompound());
    addEdges(env, hidden, shapes.HCompound());
    addEdges(env, hidden, shapes.Rg1LineHCompound());
    addEdges(env, hidden, shapes.OutLineHCompound());
    Napi::Object out = Napi::Object::New(env);
    out.Set("visible", visible);
    out.Set("hidden", hidden);
    return out;
  });
}

// A mesh of the shape for projectPoly. The default mesher runs out of memory on a face with thousands of holes (a
// breadboard), which Delabella meshes in a second or two. Delabella fails on some other faces. The faces with many
// holes are meshed first with Delabella, and the default mesher then meshes the rest, keeping the faces meshed already.
static const int MANY_HOLES = 200;
static void meshForProjection(const TopoDS_Shape& shape, double deflection) {
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  std::unordered_set<const void*> seen;
  TopoDS_Compound holed;
  BRep_Builder builder;
  builder.MakeCompound(holed);
  int count = 0;
  for (int i = 1; i <= faces.Extent(); i++) {
    const TopoDS_Shape& f = faces(i);
    if (!seen.insert(f.TShape().get()).second) continue;
    int wires = 0;
    for (TopExp_Explorer w(f, TopAbs_WIRE); w.More() && wires <= MANY_HOLES; w.Next()) wires++;
    if (wires > MANY_HOLES) {
      builder.Add(holed, f);
      count++;
    }
  }
  IMeshTools_Parameters params;
  params.Deflection = deflection;
  params.Angle = 0.25;
  params.InParallel = true;
  if (count) {
    IMeshTools_Parameters delabella = params;
    delabella.MeshAlgo = IMeshTools_MeshAlgoType_Delabella;
    BRepMesh_IncrementalMesh first(holed, delabella);
  }
  BRepMesh_IncrementalMesh rest(shape, params);
}

// The straight pieces of a projection from a mesh, as x1, y1, x2, y2 in the plane of the view.
static void addSegments(std::vector<double>& out, const TopoDS_Shape& compound) {
  if (compound.IsNull()) return;
  for (TopExp_Explorer ex(compound, TopAbs_EDGE); ex.More(); ex.Next()) {
    TopoDS_Vertex a, b;
    TopExp::Vertices(TopoDS::Edge(ex.Current()), a, b);
    if (a.IsNull() || b.IsNull()) continue;
    const gp_Pnt p = BRep_Tool::Pnt(a), q = BRep_Tool::Pnt(b);
    out.insert(out.end(), {p.X(), p.Y(), q.X(), q.Y()});
  }
}

static Napi::Float64Array toArray(Napi::Env env, const std::vector<double>& v) {
  Napi::Float64Array a = Napi::Float64Array::New(env, v.size());
  for (size_t i = 0; i < v.size(); i++) a[i] = v[i];
  return a;
}

// projectPoly(shape, position, direction, xAxis, deflection, hidden, smooth): { visible, hidden }, the edges as seen
// along a direction, found on a mesh of the shape with the given deflection (mm). Each list is one array of straight
// pieces, four numbers (x1, y1, x2, y2) to a piece; the hidden list is empty unless asked for. `smooth` adds the edges
// between faces that meet tangent. Far faster than project() on a
// large shape, at the price of polygons for curves. A mesh already on the shape is kept if it is fine enough, so that
// the projections of a whole and of its parts, made one after another, come from the same triangles.
static Napi::Value ProjectPoly(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    const TopoDS_Shape& shape = ShapeObj::Of(info[0]);
    const double deflection = info[4].As<Napi::Number>().DoubleValue();
    const bool withHidden = info.Length() > 5 && info[5].ToBoolean().Value();
    const bool smooth = !(info.Length() > 6 && info[6].IsBoolean() && !info[6].ToBoolean().Value());
    meshForProjection(shape, deflection);
    Handle(HLRBRep_PolyAlgo) algo = new HLRBRep_PolyAlgo();
    algo->Load(shape);
    algo->Projector(HLRAlgo_Projector(gp_Ax2(toPnt(info[1]), toDir(info[2]), toDir(info[3]))));
    algo->Update();
    HLRBRep_PolyHLRToShape shapes;
    shapes.Update(algo);
    std::vector<double> visible, hidden;
    addSegments(visible, shapes.VCompound());
    if (smooth) addSegments(visible, shapes.Rg1LineVCompound());
    addSegments(visible, shapes.OutLineVCompound());
    if (withHidden) {
      addSegments(hidden, shapes.HCompound());
      if (smooth) addSegments(hidden, shapes.Rg1LineHCompound());
      addSegments(hidden, shapes.OutLineHCompound());
    }
    Napi::Object out = Napi::Object::New(env);
    out.Set("visible", toArray(env, visible));
    out.Set("hidden", toArray(env, hidden));
    return out;
  });
}

void initHlr(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "project", Project);
  addFn(env, exports, "projectPoly", ProjectPoly);
}
