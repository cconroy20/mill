// Triangles for the screen and for mesh files, and line strips for the edges.
#include "common.h"
#include <BRepAdaptor_Curve.hxx>
#include <BRepLib_ToolTriangulatedShape.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <Poly_Triangulation.hxx>
#include <TopExp.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <vector>

// mesh(shape, tolerance, angularTolerance): { vertices, normals, triangles, faceGroups }.
// Each face has its own vertices; faceGroups gives, for each face, where its triangle indices start, how many
// there are, and the hash of the face.
static Napi::Value Mesh(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    const TopoDS_Shape& shape = ShapeObj::Of(info[0]);
    const double tol = numberOr(info[1], 0.01);
    const double ang = numberOr(info[2], 0.1);
    // Triangles from an earlier, finer call would be handed back as they are: start clean, so that the
    // tolerance asked for is the tolerance of the result.
    BRepTools::Clean(shape);
    // In parallel over the faces, unless the caller says no (a helper kernel is one of several at work, and
    // several kernels each using every core get in each other's way).
    const bool parallel = !(info.Length() > 3 && info[3].IsBoolean() && !info[3].ToBoolean().Value());
    BRepMesh_IncrementalMesh mesher(shape, tol, false, ang, parallel);

    std::vector<float> vertices, normals;
    std::vector<uint32_t> triangles;
    Napi::Array groups = Napi::Array::New(env);
    uint32_t ng = 0;
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    for (int fi = 1; fi <= faces.Extent(); fi++) {
      const TopoDS_Face& face = TopoDS::Face(faces(fi));
      TopLoc_Location loc;
      Handle(Poly_Triangulation) tri = BRep_Tool::Triangulation(face, loc);
      if (tri.IsNull() || tri->NbTriangles() == 0) continue;
      if (!tri->HasNormals()) BRepLib_ToolTriangulatedShape::ComputeNormals(face, tri);
      const gp_Trsf trsf = loc.Transformation();
      const bool reversed = face.Orientation() == TopAbs_REVERSED;
      const uint32_t base = static_cast<uint32_t>(vertices.size() / 3);
      for (int i = 1; i <= tri->NbNodes(); i++) {
        gp_Pnt p = tri->Node(i).Transformed(trsf);
        vertices.push_back(static_cast<float>(p.X()));
        vertices.push_back(static_cast<float>(p.Y()));
        vertices.push_back(static_cast<float>(p.Z()));
        gp_Dir n = tri->HasNormals() ? gp_Dir(tri->Normal(i)) : gp_Dir(0, 0, 1);
        n.Transform(trsf);
        if (reversed) n.Reverse();
        normals.push_back(static_cast<float>(n.X()));
        normals.push_back(static_cast<float>(n.Y()));
        normals.push_back(static_cast<float>(n.Z()));
      }
      const uint32_t start = static_cast<uint32_t>(triangles.size());
      for (int i = 1; i <= tri->NbTriangles(); i++) {
        int a, b, c;
        tri->Triangle(i).Get(a, b, c);
        if (reversed) std::swap(b, c);
        triangles.push_back(base + a - 1);
        triangles.push_back(base + b - 1);
        triangles.push_back(base + c - 1);
      }
      Napi::Object g = Napi::Object::New(env);
      g.Set("start", start);
      g.Set("count", static_cast<uint32_t>(triangles.size()) - start);
      g.Set("faceId", shapeHash(face));
      groups.Set(ng++, g);
    }
    Napi::Object out = Napi::Object::New(env);
    Napi::Float32Array v = Napi::Float32Array::New(env, vertices.size());
    std::copy(vertices.begin(), vertices.end(), v.Data());
    Napi::Float32Array n = Napi::Float32Array::New(env, normals.size());
    std::copy(normals.begin(), normals.end(), n.Data());
    Napi::Uint32Array t = Napi::Uint32Array::New(env, triangles.size());
    std::copy(triangles.begin(), triangles.end(), t.Data());
    out.Set("vertices", v);
    out.Set("normals", n);
    out.Set("triangles", t);
    out.Set("faceGroups", groups);
    return out;
  });
}

// meshEdges(shape, tolerance, angularTolerance): { lines, edgeGroups }. `lines` holds segments as pairs of
// points (x, y, z, x, y, z); edgeGroups gives, for each edge, the first point, the number of points, and the hash.
static Napi::Value MeshEdges(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    const TopoDS_Shape& shape = ShapeObj::Of(info[0]);
    const double tol = numberOr(info[1], 0.01);
    const double ang = numberOr(info[2], 0.1);
    std::vector<float> lines;
    Napi::Array groups = Napi::Array::New(env);
    uint32_t ng = 0;
    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(shape, TopAbs_EDGE, edges);
    for (int ei = 1; ei <= edges.Extent(); ei++) {
      const TopoDS_Edge& edge = TopoDS::Edge(edges(ei));
      if (BRep_Tool::Degenerated(edge)) continue;
      const uint32_t start = static_cast<uint32_t>(lines.size() / 3);
      try {
        BRepAdaptor_Curve curve(edge);
        GCPnts_TangentialDeflection pts(curve, ang, tol);
        gp_Pnt prev;
        for (int i = 1; i <= pts.NbPoints(); i++) {
          gp_Pnt p = pts.Value(i);
          if (i > 1) {
            for (const gp_Pnt& q : {prev, p}) {
              lines.push_back(static_cast<float>(q.X()));
              lines.push_back(static_cast<float>(q.Y()));
              lines.push_back(static_cast<float>(q.Z()));
            }
          }
          prev = p;
        }
      } catch (const Standard_Failure&) {
        continue; // an edge with no usable curve draws nothing
      }
      Napi::Object g = Napi::Object::New(env);
      g.Set("start", start);
      g.Set("count", static_cast<uint32_t>(lines.size() / 3) - start);
      g.Set("edgeId", shapeHash(edge));
      groups.Set(ng++, g);
    }
    Napi::Object out = Napi::Object::New(env);
    Napi::Float32Array l = Napi::Float32Array::New(env, lines.size());
    std::copy(lines.begin(), lines.end(), l.Data());
    out.Set("lines", l);
    out.Set("edgeGroups", groups);
    return out;
  });
}

void initMesh(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "mesh", Mesh);
  addFn(env, exports, "meshEdges", MeshEdges);
}
