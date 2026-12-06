// STEP files in and out.
#include "common.h"
#include <BRepTools.hxx>
#include <BinTools.hxx>
#include <BRep_Builder.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <TopTools_FormatVersion.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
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

// writeStepNamed(items): one STEP file of several shapes, each { shape, name, color? } with the color as "#rrggbb".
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
      if (it.Get("color").IsString()) {
        const std::string hex = it.Get("color").As<Napi::String>().Utf8Value();
        if (hex.size() == 7 && hex[0] == '#') {
          const auto ch = [&](int k) { return std::stoi(hex.substr(1 + 2 * k, 2), nullptr, 16) / 255.0; };
          colors->SetColor(label, Quantity_Color(ch(0), ch(1), ch(2), Quantity_TOC_sRGB), XCAFDoc_ColorSurf);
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
}
