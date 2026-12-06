// Shared pieces of the native kernel: the JavaScript wrapper of a shape, and conversions between JavaScript
// values and OpenCASCADE values.
#pragma once
#include <napi.h>
#include <Standard_Failure.hxx>
#include <TopoDS_Shape.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <gp_Vec.hxx>
#include <functional>
#include <string>

/** A shape held by JavaScript. The shape is freed when the JavaScript object is collected. */
class ShapeObj : public Napi::ObjectWrap<ShapeObj> {
 public:
  static void Init(Napi::Env env);
  static Napi::Object Make(Napi::Env env, const TopoDS_Shape& shape);
  /** The shape inside a JavaScript value; throws a JavaScript error if the value is not a shape. */
  static const TopoDS_Shape& Of(const Napi::Value& v);
  static bool Is(const Napi::Value& v);
  explicit ShapeObj(const Napi::CallbackInfo& info);
  TopoDS_Shape shape;

 private:
  static Napi::FunctionReference ctor;
};

/** A number that stands for one shape (its geometry record and its placement), safe as a JavaScript integer. */
double shapeHash(const TopoDS_Shape& s);

gp_Pnt toPnt(const Napi::Value& v);
gp_Vec toVec(const Napi::Value& v);
gp_Dir toDir(const Napi::Value& v);
Napi::Array fromPnt(Napi::Env env, const gp_Pnt& p);
Napi::Array fromXYZ(Napi::Env env, double x, double y, double z);
double numberOr(const Napi::Value& v, double fallback);

/** Run kernel code and turn a kernel failure into a JavaScript error with the kernel's message. */
Napi::Value guarded(const Napi::CallbackInfo& info, const std::function<Napi::Value()>& body);

/** Register one function of the module. */
void addFn(Napi::Env env, Napi::Object exports, const char* name, Napi::Value (*fn)(const Napi::CallbackInfo&));

// Each source file adds its functions to the module.
void initShapes(Napi::Env env, Napi::Object exports);
void initMesh(Napi::Env env, Napi::Object exports);
void initExchange(Napi::Env env, Napi::Object exports);
void initOps(Napi::Env env, Napi::Object exports);
void initInfo(Napi::Env env, Napi::Object exports);
void initHlr(Napi::Env env, Napi::Object exports);
