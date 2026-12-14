// STEP files in and out.
#include "common.h"
#include <BRepTools.hxx>
#include <BinTools.hxx>
#include <BRep_Builder.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <TopTools_FormatVersion.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <IGESControl_Reader.hxx>
#include <IGESControl_Writer.hxx>
#include <TDF_Label.hxx>
#include <TDF_LabelSequence.hxx>
#include <TDF_ChildIterator.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopExp.hxx>
#include <unordered_map>
#include <Quantity_Color.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepGProp.hxx>
#include <BRep_Tool.hxx>
#include <GProp_GProps.hxx>
#include <NCollection_DataMap.hxx>
#include <ShapeFix_Solid.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Iterator.hxx>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <thread>
#include <unordered_set>
#include <Standard_Version.hxx>
#include <Interface_InterfaceModel.hxx>
#include <Message_ProgressRange.hxx>
#include <STEPConstruct_UnitContext.hxx>
#include <StepGeom_GeomRepContextAndGlobUnitAssCtxAndGlobUncertaintyAssCtx.hxx>
#include <StepRepr_GlobalUnitAssignedContext.hxx>
#include <StepRepr_GlobalUncertaintyAssignedContext.hxx>
#if OCC_VERSION_HEX >= 0x070900
#include <DESTEP_Parameters.hxx>
#include <ShapeProcess.hxx>
#include <XSAlgo.hxx>
#include <XSAlgo_ShapeProcessor.hxx>
#define MILL_MEND_AFTER 1
#endif
#include <map>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <vector>

// ---------- surfaces into solids ----------
// A STEP file may hold a part as surfaces: closed skins that are not declared solid, or loose faces (a vendor model
// that did not come into the CAD program as a solid). The rest of the program works on solids, so after a file is
// read each closed skin becomes a solid, and loose faces that lie in one group are sewn together and then become
// solids where the sewn skin closes. Skins that stay open are kept as surfaces, for display, and counted.

struct Healed {
  int made = 0; // solids made from surfaces
  int open = 0; // faces kept as surfaces, in skins that do not close
};

static bool closedSkin(const TopoDS_Shape& shell) {
  // Closed: no edge of the skin belongs to one face only.
  return BRep_Tool::IsClosed(shell);
}

// The solid inside a closed skin, or a null shape if the skin encloses no volume.
static TopoDS_Shape solidFromSkin(const TopoDS_Shape& shell) {
  try {
    ShapeFix_Solid fix;
    TopoDS_Solid solid = fix.SolidFromShell(TopoDS::Shell(shell));
    if (solid.IsNull()) return TopoDS_Shape();
    GProp_GProps props;
    BRepGProp::VolumeProperties(solid, props);
    return props.Mass() > 1e-9 ? TopoDS_Shape(solid) : TopoDS_Shape();
  } catch (...) {
    return TopoDS_Shape();
  }
}

static int countFaces(const TopoDS_Shape& s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) n++;
  return n;
}

typedef NCollection_DataMap<TopoDS_Shape, TopoDS_Shape, TopTools_ShapeMapHasher> ShapeMemo;

// The same shape with its surfaces made into solids. A shape with nothing to mend is returned as it came, so that a
// part placed many times stays one part.
static TopoDS_Shape healSurfaces(const TopoDS_Shape& shape, ShapeMemo& memo, Healed& count) {
  if (shape.IsNull()) return shape;
  const TopAbs_ShapeEnum type = shape.ShapeType();
  if (type == TopAbs_SOLID || type == TopAbs_COMPSOLID) return shape;
  if (type != TopAbs_COMPOUND && type != TopAbs_SHELL && type != TopAbs_FACE) return shape;
  // Nothing loose below: unchanged.
  {
    TopExp_Explorer loose(shape, TopAbs_FACE, TopAbs_SOLID);
    if (!loose.More()) return shape;
  }
  // The work is done once for a shape that is placed several times, on the shape at its own origin.
  TopoDS_Shape base = shape.Located(TopLoc_Location());
  TopoDS_Shape done;
  if (memo.IsBound(base)) done = memo.Find(base);
  else {
    BRep_Builder b;
    TopoDS_Compound out;
    b.MakeCompound(out);
    std::vector<TopoDS_Shape> open; // skins and faces of this group that do not close by themselves
    auto take = [&](const TopoDS_Shape& piece) {
      if (piece.ShapeType() == TopAbs_SHELL && closedSkin(piece)) {
        TopoDS_Shape solid = solidFromSkin(piece);
        if (!solid.IsNull()) {
          b.Add(out, solid);
          count.made++;
          return;
        }
      }
      open.push_back(piece);
    };
    if (type == TopAbs_COMPOUND) {
      for (TopoDS_Iterator it(base); it.More(); it.Next()) {
        const TopoDS_Shape& child = it.Value();
        const TopAbs_ShapeEnum kind = child.ShapeType();
        if (kind == TopAbs_SHELL || kind == TopAbs_FACE) take(child);
        else b.Add(out, healSurfaces(child, memo, count));
      }
    } else take(base);
    if (!open.empty()) {
      // Loose pieces of one group are sewn together: faces that share an edge within the tolerance join.
      int left = 0;
      try {
        BRepBuilderAPI_Sewing sew(1e-3, true, true, true, false);
        for (const TopoDS_Shape& piece : open) sew.Add(piece);
        sew.Perform();
        TopoDS_Shape sewn = sew.SewedShape();
        if (!sewn.IsNull()) {
          bool any = false;
          for (TopExp_Explorer ex(sewn, TopAbs_SHELL); ex.More(); ex.Next()) {
            any = true;
            TopoDS_Shape solid = closedSkin(ex.Current()) ? solidFromSkin(ex.Current()) : TopoDS_Shape();
            if (!solid.IsNull()) {
              b.Add(out, solid);
              count.made++;
            } else {
              b.Add(out, ex.Current());
              left += countFaces(ex.Current());
            }
          }
          // Faces that joined nothing.
          for (TopExp_Explorer ex(sewn, TopAbs_FACE, TopAbs_SHELL); ex.More(); ex.Next()) {
            b.Add(out, ex.Current());
            left++;
          }
          (void)any;
        }
      } catch (...) {
        for (const TopoDS_Shape& piece : open) {
          b.Add(out, piece);
          left += countFaces(piece);
        }
      }
      count.open += left;
    }
    done = out;
    memo.Bind(base, done);
  }
  return done.Moved(shape.Location());
}

// The shape of a file that was read, with its surfaces made into solids, as an object for the program. The object
// says how many solids were made from surfaces and how many faces were left out.
static Napi::Value healedShape(Napi::Env env, const TopoDS_Shape& read) {
  ShapeMemo memo;
  Healed count;
  TopoDS_Shape shape = healSurfaces(read, memo, count);
  Napi::Value v = ShapeObj::Make(env, shape);
  Napi::Object o = v.As<Napi::Object>();
  o.Set("surfaceSolids", Napi::Number::New(env, count.made));
  o.Set("surfaceFaces", Napi::Number::New(env, count.open));
  return v;
}

// ---------- mending the parts after the read ----------
// The STEP reader can mend each shape as it makes the shape (shape healing: the curves of the edges on the faces,
// which a file from SolidWorks leaves out, the tolerances, the orientation of faces and skins). The reader mends on
// one thread. The mending takes most of the time of the read of a large file (VIA000061T: approximately 300 s of
// 430 s). The XCAF reader below reads the parts unmended. Each distinct part is then mended once, several parts at a
// time, and put back wherever the part is placed.

typedef std::unordered_map<const TopoDS_TShape*, TopoDS_Shape> ByTShape;

// A piece to mend: a shape that is not a compound, or a compound of surfaces only (a part of surfaces, mended whole).
static bool isPiece(const TopoDS_Shape& s) {
  if (s.ShapeType() != TopAbs_COMPOUND) return true;
  for (TopoDS_Iterator it(s); it.More(); it.Next()) {
    const TopAbs_ShapeEnum kind = it.Value().ShapeType();
    if (kind == TopAbs_COMPOUND || kind == TopAbs_COMPSOLID || kind == TopAbs_SOLID) return false;
  }
  return true;
}

// The distinct pieces of a shape, each once, at its own origin.
static void findPieces(const TopoDS_Shape& s, std::unordered_set<const TopoDS_TShape*>& seen, std::vector<TopoDS_Shape>& pieces) {
  if (s.IsNull() || !seen.insert(s.TShape().get()).second) return;
  if (isPiece(s)) {
    pieces.push_back(s.Located(TopLoc_Location()).Oriented(TopAbs_FORWARD));
    return;
  }
  for (TopoDS_Iterator it(s, false, false); it.More(); it.Next()) findPieces(it.Value(), seen, pieces);
}

// The precision of a STEP file in millimeters (its uncertainty of length), as the reader takes the precision; 0 if
// the file gives none.
static double precisionOf(STEPCAFControl_Reader& reader) {
  Handle(Interface_InterfaceModel) model = reader.ChangeReader().Model();
  if (model.IsNull()) return 0;
  for (Standard_Integer i = 1; i <= model->NbEntities(); i++) {
    Handle(StepGeom_GeomRepContextAndGlobUnitAssCtxAndGlobUncertaintyAssCtx) ctx =
      Handle(StepGeom_GeomRepContextAndGlobUnitAssCtxAndGlobUncertaintyAssCtx)::DownCast(model->Value(i));
    if (ctx.IsNull()) continue;
    STEPConstruct_UnitContext units;
    units.ComputeFactors(ctx->GlobalUnitAssignedContext());
    units.ComputeTolerance(ctx->GlobalUncertaintyAssignedContext());
    if (!units.HasUncertainty()) continue;
    const double p = units.Uncertainty() * units.LengthFactor();
    return p > 0 && p < 1 ? p : 0;
  }
  return 0;
}

#ifdef MILL_MEND_AFTER
// Mends each piece as the STEP reader would, on several threads, the largest pieces first (the parts of a large
// file differ in size by thousands of times; the largest set the time). A piece that cannot be mended stays as read.
static void mendPieces(const std::vector<TopoDS_Shape>& pieces, double precision, ByTShape& mended) {
  std::vector<std::pair<int, size_t>> order;
  order.reserve(pieces.size());
  for (size_t i = 0; i < pieces.size(); i++) order.emplace_back(countFaces(pieces[i]), i);
  std::sort(order.begin(), order.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
  DE_ShapeFixParameters params = DESTEP_Parameters::GetDefaultShapeFixParameters();
  if (precision > 0) params.Tolerance3d = precision;
  ShapeProcess::OperationsFlags ops;
  ops.set(ShapeProcess::Operation::FixShape);
  XSAlgo::Init();
  std::vector<TopoDS_Shape> out(pieces.size());
  std::atomic<size_t> next{0};
  auto work = [&]() {
    for (size_t k; (k = next++) < order.size();) {
      const size_t i = order[k].second;
      try {
        XSAlgo_ShapeProcessor fix(params);
        out[i] = fix.ProcessShape(pieces[i], ops, Message_ProgressRange());
      } catch (...) {
        out[i].Nullify();
      }
      if (out[i].IsNull()) out[i] = pieces[i];
    }
  };
  const size_t threads = std::min<size_t>(pieces.size(), std::max(1u, std::min(8u, std::thread::hardware_concurrency())));
  std::vector<std::thread> pool;
  for (size_t t = 1; t < threads; t++) pool.emplace_back(work);
  work();
  for (std::thread& t : pool) t.join();
  for (size_t i = 0; i < pieces.size(); i++) mended.emplace(pieces[i].TShape().get(), out[i]);
}
#endif

// The shape with each piece in `mended` replaced by its mended shape, in the same place. Each compound is made again
// once, so a sub-assembly placed several times stays one shape.
static TopoDS_Shape withMended(const TopoDS_Shape& s, const ByTShape& mended, ByTShape& made) {
  if (s.IsNull()) return s;
  const TopoDS_TShape* t = s.TShape().get();
  TopoDS_Shape base;
  auto m = mended.find(t);
  if (m != mended.end()) base = m->second;
  else if (s.ShapeType() != TopAbs_COMPOUND) return s;
  else {
    auto d = made.find(t);
    if (d != made.end()) base = d->second;
    else {
      BRep_Builder b;
      TopoDS_Compound c;
      b.MakeCompound(c);
      for (TopoDS_Iterator it(s, false, false); it.More(); it.Next()) b.Add(c, withMended(it.Value(), mended, made));
      made.emplace(t, c);
      base = c;
    }
  }
  base.Move(s.Location());
  base.Compose(s.Orientation());
  return base;
}

// readStep(text): the shape in a STEP file (a compound, if the file holds several roots).
static Napi::Value ReadStep(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    std::string text;
    if (info[0].IsBuffer()) {
      Napi::Buffer<char> b = info[0].As<Napi::Buffer<char>>();
      text.assign(b.Data(), b.Length());
    } else {
      text = info[0].As<Napi::String>().Utf8Value();
    }
    std::istringstream in(text);
    STEPControl_Reader reader;
    if (reader.ReadStream("mill.step", in) != IFSelect_RetDone) throw Napi::Error::New(env, "The STEP file could not be read");
    reader.TransferRoots();
    TopoDS_Shape shape = reader.OneShape();
    if (shape.IsNull()) throw Napi::Error::New(env, "The STEP file holds no solid");
    return healedShape(env, shape);
  });
}

// readStepFile(path): as readStep, with the file read from disk by the kernel. A file of more than about 500 MB
// cannot be held as one text by the program around the kernel, so such a file is named here by its path.
static Napi::Value ReadStepFile(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    std::string path = info[0].As<Napi::String>().Utf8Value();
    STEPControl_Reader reader;
    if (reader.ReadFile(path.c_str()) != IFSelect_RetDone) throw Napi::Error::New(env, "The STEP file could not be read");
    reader.TransferRoots();
    TopoDS_Shape shape = reader.OneShape();
    if (shape.IsNull()) throw Napi::Error::New(env, "The STEP file holds no solid");
    return healedShape(env, shape);
  });
}

// writeStep(shape): the text of a STEP file.
static Napi::Value WriteStep(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    STEPControl_Writer writer;
    if (writer.Transfer(ShapeObj::Of(info[0]), STEPControl_AsIs) != IFSelect_RetDone) throw Napi::Error::New(env, "The shape could not be written as STEP");
    std::ostringstream out;
    if (writer.WriteStream(out) != IFSelect_RetDone) throw Napi::Error::New(env, "The STEP file could not be written");
    return Napi::String::New(env, out.str());
  });
}

// writeStepNamed(items): one STEP file of several shapes, each { shape, name, color?, faceColors? } with the color as "#rrggbb".
static Napi::Value WriteStepNamed(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    Napi::Array items = info[0].As<Napi::Array>();
    Handle(TDocStd_Document) doc = new TDocStd_Document("XmlXCAF");
    Handle(XCAFDoc_ShapeTool) shapes = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
    Handle(XCAFDoc_ColorTool) colors = XCAFDoc_DocumentTool::ColorTool(doc->Main());
    for (uint32_t i = 0; i < items.Length(); i++) {
      Napi::Object it = items.Get(i).As<Napi::Object>();
      TDF_Label label = shapes->AddShape(ShapeObj::Of(it.Get("shape")), false);
      if (it.Get("name").IsString()) {
        const std::string name = it.Get("name").As<Napi::String>().Utf8Value();
        TDataStd_Name::Set(label, TCollection_ExtendedString(name.c_str(), true));
      }
      const auto rgb = [](const std::string& hex, Quantity_Color& out) {
        if (hex.size() != 7 || hex[0] != '#') return false;
        const auto ch = [&](int k) { return std::stoi(hex.substr(1 + 2 * k, 2), nullptr, 16) / 255.0; };
        out = Quantity_Color(ch(0), ch(1), ch(2), Quantity_TOC_sRGB);
        return true;
      };
      Quantity_Color c;
      if (it.Get("color").IsString() && rgb(it.Get("color").As<Napi::String>().Utf8Value(), c)) colors->SetColor(label, c, XCAFDoc_ColorSurf);
      // faceColors: [{ face, color }], the face by its place (from 1) among the faces of the shape.
      if (it.Get("faceColors").IsArray()) {
        TopTools_IndexedMapOfShape faces;
        TopExp::MapShapes(ShapeObj::Of(it.Get("shape")), TopAbs_FACE, faces);
        Napi::Array fc = it.Get("faceColors").As<Napi::Array>();
        for (uint32_t k = 0; k < fc.Length(); k++) {
          Napi::Object f = fc.Get(k).As<Napi::Object>();
          const int n = f.Get("face").As<Napi::Number>().Int32Value();
          if (n < 1 || n > faces.Extent() || !f.Get("color").IsString() || !rgb(f.Get("color").As<Napi::String>().Utf8Value(), c)) continue;
          TDF_Label sub = shapes->AddSubShape(label, faces(n));
          if (!sub.IsNull()) colors->SetColor(sub, c, XCAFDoc_ColorSurf);
        }
      }
    }
    STEPCAFControl_Writer writer;
    writer.SetColorMode(true);
    writer.SetNameMode(true);
    if (!writer.Transfer(doc, STEPControl_AsIs)) throw Napi::Error::New(env, "The assembly could not be written as STEP");
    std::ostringstream out;
    if (writer.ChangeWriter().WriteStream(out) != IFSelect_RetDone) throw Napi::Error::New(env, "The STEP file could not be written");
    return Napi::String::New(env, out.str());
  });
}


// ---------- STEP through XCAF ----------
// The XCAF reader gives what the plain reader leaves out: the name of each product, the structure of the assemblies
// (which product is placed inside which) and the colors of solids and faces. readStepXcaf returns the same shape as
// readStep, with a table of the products of the file. The program matches the table to the solids it finds in the
// shape (stepnames.ts, fromXcaf).

struct Product {
  std::string name;
  std::vector<int> children; // the products placed inside this one, in the order of the file (a product placed twice is listed twice)
  struct Solid {
    int faces = 0;
    std::string color; // "#rrggbb", or empty
  };
  std::vector<Solid> solids;
  double uses = 0; // how many times the product is placed in the whole (1 for a product at the top)
};

static std::string hexOf(const Quantity_Color& c) {
  Standard_Real r, g, b;
  c.Values(r, g, b, Quantity_TOC_sRGB);
  char buf[8];
  const auto q = [](double v) { return (int)std::lround(std::min(1.0, std::max(0.0, v)) * 255); };
  snprintf(buf, sizeof buf, "#%02x%02x%02x", q(r), q(g), q(b));
  return buf;
}

static std::string nameOf(const TDF_Label& label) {
  Handle(TDataStd_Name) n;
  if (!label.FindAttribute(TDataStd_Name::GetID(), n)) return "";
  const TCollection_ExtendedString& ext = n->Get();
  const Standard_Integer len = ext.LengthOfCString();
  std::vector<char> buf(len + 1, 0);
  Standard_PCharacter p = buf.data();
  ext.ToUTF8CString(p);
  return std::string(buf.data(), len);
}

struct XcafTable {
  Handle(XCAFDoc_ShapeTool) shapes;
  Handle(XCAFDoc_ColorTool) colors;
  const ByTShape* mended = nullptr; // the parts mended after the read, whose faces are counted in place of the faces read
  std::vector<Product> products;
  std::unordered_map<TDF_Label, int> ids;
  std::vector<int> order; // each product after the products placed inside it

  bool colorOf(const TDF_Label& l, std::string& out) {
    Quantity_Color c;
    if (colors->GetColor(l, XCAFDoc_ColorSurf, c) || colors->GetColor(l, XCAFDoc_ColorGen, c) || colors->GetColor(l, XCAFDoc_ColorCurv, c)) {
      out = hexOf(c);
      return true;
    }
    return false;
  }

  int visit(const TDF_Label& l, int depth) {
    auto it = ids.find(l);
    if (it != ids.end()) return it->second;
    const int id = (int)products.size();
    ids[l] = id;
    products.emplace_back();
    products[id].name = nameOf(l);
    if (shapes->IsAssembly(l) && depth < 200) {
      TDF_LabelSequence comps;
      shapes->GetComponents(l, comps);
      std::vector<int> kids;
      for (Standard_Integer i = 1; i <= comps.Length(); i++) {
        TDF_Label ref;
        if (shapes->GetReferredShape(comps.Value(i), ref)) kids.push_back(visit(ref, depth + 1));
      }
      products[id].children = kids;
    } else {
      solidsOf(l, id);
    }
    order.push_back(id);
    return id;
  }

  // The solids of a simple shape, each with its number of faces and its color: its own, or else the color most of its faces have.
  void solidsOf(const TDF_Label& l, int id) {
    TopoDS_Shape shape = shapes->GetShape(l);
    if (shape.IsNull()) return;
    // Colors on the parts of this shape: its solids and faces carry labels below it.
    NCollection_DataMap<TopoDS_Shape, std::string, TopTools_ShapeMapHasher> below;
    for (TDF_ChildIterator ch(l); ch.More(); ch.Next()) {
      TopoDS_Shape sub;
      if (!shapes->GetShape(ch.Value(), sub)) continue;
      std::string c;
      if (colorOf(ch.Value(), c)) below.Bind(sub, c);
    }
    std::string whole;
    const bool wholeColor = colorOf(l, whole);
    for (TopExp_Explorer ex(shape, TopAbs_SOLID); ex.More(); ex.Next()) {
      Product::Solid s;
      TopTools_IndexedMapOfShape faces;
      TopExp::MapShapes(ex.Current(), TopAbs_FACE, faces);
      s.faces = faces.Extent();
      if (below.IsBound(ex.Current())) s.color = below.Find(ex.Current());
      else {
        std::map<std::string, int> seen;
        for (int k = 1; k <= faces.Extent(); k++)
          if (below.IsBound(faces(k))) seen[below.Find(faces(k))]++;
        std::string best;
        int most = 0;
        for (auto& kv : seen)
          if (kv.second > most) most = kv.second, best = kv.first;
        // Faces of one color on a part of other faces: the part takes the color only if the color covers most of it.
        if (most * 2 > s.faces) s.color = best;
        else if (wholeColor) s.color = whole;
      }
      if (mended) {
        auto m = mended->find(ex.Current().TShape().get());
        if (m != mended->end()) s.faces = countFaces(m->second);
      }
      products[id].solids.push_back(s);
    }
  }
};

// The table of the products of a file read through XCAF, and in `all` the shape of the file. With `mend` at 0 or
// more, the parts were read unmended: each is mended here, with `mend` as the precision (0: the default).
static Napi::Value xcafTable(Napi::Env env, const Handle(TDocStd_Document)& doc, XcafTable& t, TopoDS_Shape& all, double mend) {
  t.shapes = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
  t.colors = XCAFDoc_DocumentTool::ColorTool(doc->Main());
  TDF_LabelSequence frees;
  t.shapes->GetFreeShapes(frees);
  if (frees.IsEmpty()) throw Napi::Error::New(env, "The STEP file holds no solid");
  if (frees.Length() == 1) all = t.shapes->GetShape(frees.Value(1));
  else {
    BRep_Builder b;
    TopoDS_Compound c;
    b.MakeCompound(c);
    for (Standard_Integer i = 1; i <= frees.Length(); i++) b.Add(c, t.shapes->GetShape(frees.Value(i)));
    all = c;
  }
  ByTShape mended;
#ifdef MILL_MEND_AFTER
  if (mend >= 0) {
    std::unordered_set<const TopoDS_TShape*> seen;
    std::vector<TopoDS_Shape> pieces;
    findPieces(all, seen, pieces);
    mendPieces(pieces, mend, mended);
    ByTShape made;
    all = withMended(all, mended, made);
    t.mended = &mended;
  }
#endif
  std::vector<int> tops;
  for (Standard_Integer i = 1; i <= frees.Length(); i++) tops.push_back(t.visit(frees.Value(i), 0));
  t.mended = nullptr;
  // Placements: a product at the top is placed once; each component adds the placements of the assembly that holds it.
  // `order` lists a product after everything it places, so the walk from the end meets an assembly before its parts.
  for (int id : tops) t.products[id].uses += 1;
  for (auto r = t.order.rbegin(); r != t.order.rend(); ++r)
    for (int c : t.products[*r].children) t.products[c].uses += t.products[*r].uses;
  // The top assembly: of the products at the top that place others, the one with most components.
  int top = -1;
  size_t most = 0;
  for (int id : tops)
    if (!t.products[id].children.empty() && t.products[id].children.size() > most) most = t.products[id].children.size(), top = id;
  Napi::Object out = Napi::Object::New(env);
  Napi::Array list = Napi::Array::New(env, t.products.size());
  for (size_t i = 0; i < t.products.size(); i++) {
    const Product& p = t.products[i];
    Napi::Object o = Napi::Object::New(env);
    o.Set("name", Napi::String::New(env, p.name));
    o.Set("uses", Napi::Number::New(env, p.uses));
    Napi::Array kids = Napi::Array::New(env, p.children.size());
    for (size_t k = 0; k < p.children.size(); k++) kids.Set((uint32_t)k, Napi::Number::New(env, p.children[k]));
    o.Set("children", kids);
    Napi::Array sol = Napi::Array::New(env, p.solids.size());
    for (size_t k = 0; k < p.solids.size(); k++) {
      Napi::Object so = Napi::Object::New(env);
      so.Set("faces", Napi::Number::New(env, p.solids[k].faces));
      if (!p.solids[k].color.empty()) so.Set("color", Napi::String::New(env, p.solids[k].color));
      sol.Set((uint32_t)k, so);
    }
    o.Set("solids", sol);
    list.Set((uint32_t)i, o);
  }
  out.Set("products", list);
  out.Set("top", Napi::Number::New(env, top));
  return out;
}

// readStepXcaf(text or buffer, fromFile, mendAfter): as readStep (or readStepFile with `fromFile` true, the first
// argument then being the path), with the property `xcaf` on the shape: { products, top } as described above. With
// `mendAfter` true each distinct part is mended once after the read (see "mending the parts after the read");
// without, the reader mends the parts as it reads them, as files read before were.
static Napi::Value ReadStepXcaf(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    const bool fromFile = info.Length() > 1 && info[1].IsBoolean() && info[1].As<Napi::Boolean>().Value();
#ifdef MILL_MEND_AFTER
    const bool mendAfter = info.Length() > 2 && info[2].IsBoolean() && info[2].As<Napi::Boolean>().Value();
#else
    const bool mendAfter = false;
#endif
    Handle(TDocStd_Document) doc = new TDocStd_Document("XmlXCAF");
    STEPCAFControl_Reader reader;
    reader.SetColorMode(true);
    reader.SetNameMode(true);
    reader.SetLayerMode(false);
    reader.SetPropsMode(false);
    reader.SetMatMode(false);
    reader.SetGDTMode(false);
    reader.SetViewMode(false);
    reader.SetSHUOMode(false);
    IFSelect_ReturnStatus status;
    if (fromFile) status = reader.ReadFile(info[0].As<Napi::String>().Utf8Value().c_str());
    else {
      std::string text;
      if (info[0].IsBuffer()) {
        Napi::Buffer<char> b = info[0].As<Napi::Buffer<char>>();
        text.assign(b.Data(), b.Length());
      } else text = info[0].As<Napi::String>().Utf8Value();
      std::istringstream in(text);
      status = reader.ReadStream("mill.step", in);
    }
    if (status != IFSelect_RetDone) throw Napi::Error::New(env, "The STEP file could not be read");
#ifdef MILL_MEND_AFTER
    // No mending in the read: the flags are set once the file is read, as the read starts the session they belong to.
    if (mendAfter) reader.SetShapeProcessFlags(ShapeProcess::OperationsFlags());
#endif
    const double mend = mendAfter ? precisionOf(reader) : -1;
    if (!reader.Transfer(doc)) throw Napi::Error::New(env, "The STEP file holds no solid");
    XcafTable table;
    TopoDS_Shape all;
    Napi::Value xc = xcafTable(env, doc, table, all, mend);
    if (all.IsNull()) throw Napi::Error::New(env, "The STEP file holds no solid");
    Napi::Value v = healedShape(env, all);
    v.As<Napi::Object>().Set("xcaf", xc);
    return v;
  });
}

// ---------- IGES ----------

// readIges(text or buffer): the shape in an IGES file, in millimeters, with surfaces made into solids where they close.
static Napi::Value ReadIges(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    std::string text;
    if (info[0].IsBuffer()) {
      Napi::Buffer<char> b = info[0].As<Napi::Buffer<char>>();
      text.assign(b.Data(), b.Length());
    } else text = info[0].As<Napi::String>().Utf8Value();
    // The IGES reader takes a file name: the text goes to a file of the temporary folder for the read.
    const std::filesystem::path file = std::filesystem::temp_directory_path() / ("mill-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + ".igs");
    {
      std::ofstream out(file, std::ios::binary);
      out.write(text.data(), (std::streamsize)text.size());
      if (!out) throw Napi::Error::New(env, "The IGES file could not be read: no room in the temporary folder");
    }
    IGESControl_Reader reader;
    IFSelect_ReturnStatus st;
    try {
      st = reader.ReadFile(file.string().c_str());
    } catch (...) {
      std::error_code ec;
      std::filesystem::remove(file, ec);
      throw;
    }
    std::error_code ec;
    std::filesystem::remove(file, ec);
    if (st != IFSelect_RetDone) throw Napi::Error::New(env, "The IGES file could not be read");
    reader.TransferRoots();
    TopoDS_Shape shape = reader.OneShape();
    if (shape.IsNull()) throw Napi::Error::New(env, "The IGES file holds no solid and no surface");
    return healedShape(env, shape);
  });
}

// writeIges(shapes): the text of an IGES file with the shapes as solids (BRep entities), in millimeters.
static Napi::Value WriteIges(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    IGESControl_Writer writer("MM", 1);
    Napi::Array items = info[0].As<Napi::Array>();
    for (uint32_t i = 0; i < items.Length(); i++)
      if (!writer.AddShape(ShapeObj::Of(items.Get(i)))) throw Napi::Error::New(env, "A shape could not be written as IGES");
    writer.ComputeModel();
    std::ostringstream out;
    if (!writer.Write(out)) throw Napi::Error::New(env, "The IGES file could not be written");
    return Napi::String::New(env, out.str());
  });
}

// writeBrep(shape): the shape in the kernel's own text form (BRep). Far quicker to write and to read back than
// STEP, and exact: nothing is converted. Written in the first version of the format and without triangles, so
// that older builds of the kernel (the WebAssembly one) read the text too.
static Napi::Value WriteBrep(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    std::ostringstream out;
    BRepTools::Write(ShapeObj::Of(info[0]), out, false, false, TopTools_FormatVersion_VERSION_1);
    return Napi::String::New(info.Env(), out.str());
  });
}

// readBrep(text): the shape in a BRep text.
static Napi::Value ReadBrep(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    std::istringstream in(info[0].As<Napi::String>().Utf8Value());
    TopoDS_Shape shape;
    BRep_Builder builder;
    BRepTools::Read(shape, in, builder);
    if (shape.IsNull()) throw Napi::Error::New(info.Env(), "The solid could not be read");
    return ShapeObj::Make(info.Env(), shape);
  });
}

// writeShapeFile(shape, path): the shape in the kernel's binary form, written to a file. Used for the geometry
// cache of the desktop app: no text passes through the program, so a part of any size can be stored.
static Napi::Value WriteShapeFile(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const std::string path = info[1].As<Napi::String>().Utf8Value();
    if (!BinTools::Write(ShapeObj::Of(info[0]), path.c_str(), Standard_False, Standard_False, BinTools_FormatVersion_CURRENT))
      throw Napi::Error::New(info.Env(), "The geometry could not be written to the cache");
    return info.Env().Undefined();
  });
}

// readShapeFile(path): the shape in a file written by writeShapeFile.
static Napi::Value ReadShapeFile(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    const std::string path = info[0].As<Napi::String>().Utf8Value();
    TopoDS_Shape shape;
    if (!BinTools::Read(shape, path.c_str()) || shape.IsNull()) throw Napi::Error::New(info.Env(), "The geometry could not be read from the cache");
    return ShapeObj::Make(info.Env(), shape);
  });
}

void initExchange(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "writeBrep", WriteBrep);
  addFn(env, exports, "readBrep", ReadBrep);
  addFn(env, exports, "writeShapeFile", WriteShapeFile);
  addFn(env, exports, "readShapeFile", ReadShapeFile);
  addFn(env, exports, "readStep", ReadStep);
  addFn(env, exports, "readStepFile", ReadStepFile);
  addFn(env, exports, "writeStep", WriteStep);
  addFn(env, exports, "writeStepNamed", WriteStepNamed);
  addFn(env, exports, "readStepXcaf", ReadStepXcaf);
  addFn(env, exports, "readIges", ReadIges);
  addFn(env, exports, "writeIges", WriteIges);
}
