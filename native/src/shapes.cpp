// Shapes: making them, listing their parts, and measuring them.
#include "common.h"
#include <BRepBndLib.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>

static TopAbs_ShapeEnum kindOf(const Napi::Value& v) {
  const std::string k = v.As<Napi::String>().Utf8Value();
  if (k == "face") return TopAbs_FACE;
  if (k == "edge") return TopAbs_EDGE;
  if (k == "wire") return TopAbs_WIRE;
  if (k == "vertex") return TopAbs_VERTEX;
  if (k == "solid") return TopAbs_SOLID;
  if (k == "shell") return TopAbs_SHELL;
  if (k == "compound") return TopAbs_COMPOUND;
  throw Napi::TypeError::New(v.Env(), "Unknown kind of shape: " + k);
}

static const char* nameOf(TopAbs_ShapeEnum t) {
  switch (t) {
    case TopAbs_COMPOUND: return "compound";
    case TopAbs_COMPSOLID: return "compsolid";
    case TopAbs_SOLID: return "solid";
    case TopAbs_SHELL: return "shell";
    case TopAbs_FACE: return "face";
    case TopAbs_WIRE: return "wire";
    case TopAbs_EDGE: return "edge";
    case TopAbs_VERTEX: return "vertex";
    default: return "shape";
  }
}

// box(dx, dy, dz): a box with one corner at the origin.
static Napi::Value Box(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    BRepPrimAPI_MakeBox mk(info[0].As<Napi::Number>().DoubleValue(), info[1].As<Napi::Number>().DoubleValue(), info[2].As<Napi::Number>().DoubleValue());
    return ShapeObj::Make(info.Env(), mk.Shape());
  });
}

// kind(shape): "solid", "face", ...
static Napi::Value Kind(const Napi::CallbackInfo& info) {
  const TopoDS_Shape& s = ShapeObj::Of(info[0]);
  return Napi::String::New(info.Env(), s.IsNull() ? "null" : nameOf(s.ShapeType()));
}

// hash(shape): a number that is the same for the same face or edge reached by two routes.
static Napi::Value Hash(const Napi::CallbackInfo& info) {
  return Napi::Number::New(info.Env(), shapeHash(ShapeObj::Of(info[0])));
}

// sub(shape, kind): the distinct sub-shapes of a kind, in the order the kernel walks them.
static Napi::Value Sub(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    TopTools_IndexedMapOfShape map;
    TopExp::MapShapes(ShapeObj::Of(info[0]), kindOf(info[1]), map);
    Napi::Array out = Napi::Array::New(env, map.Extent());
    for (int i = 1; i <= map.Extent(); i++) out.Set(static_cast<uint32_t>(i - 1), ShapeObj::Make(env, map(i)));
    return out;
  });
}

// volume(shape, eps?), area(shape). With eps, the volume is integrated adaptively to that relative error.
static Napi::Value Volume(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    GProp_GProps props;
    if (info.Length() > 1 && info[1].IsNumber())
      BRepGProp::VolumeProperties(ShapeObj::Of(info[0]), props, info[1].As<Napi::Number>().DoubleValue(), Standard_False, Standard_False);
    else
      BRepGProp::VolumeProperties(ShapeObj::Of(info[0]), props);
    return Napi::Number::New(info.Env(), props.Mass());
  });
}
static Napi::Value Area(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(ShapeObj::Of(info[0]), props);
    return Napi::Number::New(info.Env(), props.Mass());
  });
}

// bbox(shape): [[xmin, ymin, zmin], [xmax, ymax, zmax]]
static Napi::Value BBox(const Napi::CallbackInfo& info) {
  return guarded(info, [&]() -> Napi::Value {
    Napi::Env env = info.Env();
    Bnd_Box box;
    // The box of the geometry itself: exact for curved faces (not the box of their control points), and with no
    // padding by the tolerance of the shape. With `quick` (second argument) the box may be a little too large
    // around free-form faces, and comes many times sooner: enough for an imported solid among many.
    if (info.Length() > 1 && info[1].ToBoolean().Value()) BRepBndLib::Add(ShapeObj::Of(info[0]), box, false);
    else BRepBndLib::AddOptimal(ShapeObj::Of(info[0]), box, false, false);
    if (!box.IsVoid()) box.SetGap(0.0);
    Napi::Array out = Napi::Array::New(env, 2);
    if (box.IsVoid()) {
      out.Set(0u, fromXYZ(env, 0, 0, 0));
      out.Set(1u, fromXYZ(env, 0, 0, 0));
      return out;
    }
    double x0, y0, z0, x1, y1, z1;
    box.Get(x0, y0, z0, x1, y1, z1);
    // Adding zero turns a negative zero into zero.
    out.Set(0u, fromXYZ(env, x0 + 0.0, y0 + 0.0, z0 + 0.0));
    out.Set(1u, fromXYZ(env, x1 + 0.0, y1 + 0.0, z1 + 0.0));
    return out;
  });
}

void initShapes(Napi::Env env, Napi::Object exports) {
  addFn(env, exports, "box", Box);
  addFn(env, exports, "kind", Kind);
  addFn(env, exports, "hash", Hash);
  addFn(env, exports, "sub", Sub);
  addFn(env, exports, "volume", Volume);
  addFn(env, exports, "area", Area);
  addFn(env, exports, "bbox", BBox);
}
