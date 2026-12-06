#include "common.h"
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Standard_ErrorHandler.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS_TShape.hxx>

Napi::FunctionReference ShapeObj::ctor;

void ShapeObj::Init(Napi::Env env) {
  Napi::Function f = DefineClass(env, "Shape", {});
  ctor = Napi::Persistent(f);
  ctor.SuppressDestruct();
}

ShapeObj::ShapeObj(const Napi::CallbackInfo& info) : Napi::ObjectWrap<ShapeObj>(info) {}

Napi::Object ShapeObj::Make(Napi::Env env, const TopoDS_Shape& shape) {
  Napi::Object o = ctor.New({});
  Unwrap(o)->shape = shape;
  // Tell the JavaScript engine roughly how much memory hangs on this object, so that collection keeps up.
  Napi::MemoryManagement::AdjustExternalMemory(env, 2048);
  return o;
}

bool ShapeObj::Is(const Napi::Value& v) {
  return v.IsObject() && v.As<Napi::Object>().InstanceOf(ctor.Value());
}

const TopoDS_Shape& ShapeObj::Of(const Napi::Value& v) {
  if (!Is(v)) throw Napi::TypeError::New(v.Env(), "A shape was expected");
  return Unwrap(v.As<Napi::Object>())->shape;
}

double shapeHash(const TopoDS_Shape& s) {
  // The record of the geometry and the placement together name one shape; orientation is left out, so the two
  // sides of a shared edge or face count as the same thing.
  size_t h = std::hash<const void*>()(s.TShape().get());
  size_t l = s.Location().HashCode();
  h ^= l + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
  return static_cast<double>(h & ((1ULL << 52) - 1));
}

static double at(const Napi::Value& v, uint32_t i) {
  return v.As<Napi::Array>().Get(i).As<Napi::Number>().DoubleValue();
}
gp_Pnt toPnt(const Napi::Value& v) {
  if (!v.IsArray()) throw Napi::TypeError::New(v.Env(), "A point [x, y, z] was expected");
  return gp_Pnt(at(v, 0), at(v, 1), at(v, 2));
}
gp_Vec toVec(const Napi::Value& v) {
  if (!v.IsArray()) throw Napi::TypeError::New(v.Env(), "A vector [x, y, z] was expected");
  return gp_Vec(at(v, 0), at(v, 1), at(v, 2));
}
gp_Dir toDir(const Napi::Value& v) {
  return gp_Dir(toVec(v));
}
Napi::Array fromXYZ(Napi::Env env, double x, double y, double z) {
  Napi::Array a = Napi::Array::New(env, 3);
  a.Set(0u, x);
  a.Set(1u, y);
  a.Set(2u, z);
  return a;
}
Napi::Array fromPnt(Napi::Env env, const gp_Pnt& p) {
  return fromXYZ(env, p.X(), p.Y(), p.Z());
}
double numberOr(const Napi::Value& v, double fallback) {
  return v.IsNumber() ? v.As<Napi::Number>().DoubleValue() : fallback;
}

Napi::Value guarded(const Napi::CallbackInfo& info, const std::function<Napi::Value()>& body) {
  try {
    OCC_CATCH_SIGNALS
    return body();
  } catch (const Napi::Error&) {
    throw;
  } catch (const Standard_Failure& f) {
    const char* msg = f.GetMessageString();
    throw Napi::Error::New(info.Env(), std::string("Geometry kernel error: ") + (msg && *msg ? msg : f.DynamicType()->Name()));
  } catch (const std::exception& e) {
    throw Napi::Error::New(info.Env(), std::string("Geometry kernel error: ") + e.what());
  }
}

void addFn(Napi::Env env, Napi::Object exports, const char* name, Napi::Value (*fn)(const Napi::CallbackInfo&)) {
  exports.Set(name, Napi::Function::New(env, fn, name));
}

static Napi::Object InitAll(Napi::Env env, Napi::Object exports) {
  // The kernel prints progress reports of its own to the terminal: not wanted.
  Message::DefaultMessenger()->ChangePrinters().Clear();
  ShapeObj::Init(env);
  initShapes(env, exports);
  initMesh(env, exports);
  initExchange(env, exports);
  initOps(env, exports);
  initInfo(env, exports);
  initHlr(env, exports);
  return exports;
}
NODE_API_MODULE(millkernel, InitAll)
