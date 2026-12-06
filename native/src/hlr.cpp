// Flat views of a solid for drawings: the edges as seen along a direction, split into those in sight and
// those hidden behind the solid.
#include "common.h"
#include <BRepAdaptor_Curve.hxx>
#include <BRepLib.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Ax2.hxx>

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

void initHlr(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "project", Project);
}
