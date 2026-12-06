// STEP files in and out.
#include "common.h"
#include <BRepTools.hxx>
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
#include <sstream>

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
    return ShapeObj::Make(env, shape);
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

void initExchange(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "writeBrep", WriteBrep);
  addFn(env, exports, "readBrep", ReadBrep);
  addFn(env, exports, "readStep", ReadStep);
  addFn(env, exports, "writeStep", WriteStep);
  addFn(env, exports, "writeStepNamed", WriteStepNamed);
}
