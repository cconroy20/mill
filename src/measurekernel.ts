// Exact measurements from the geometry kernel (worker side). Reads surface and curve types
// with the OpenCASCADE adaptors and distances with BRepExtrema_DistShapeShape.
import { K, R } from "./kernel/index.ts";
import type { Geo, MeasureReply, Ref } from "./measure.ts";
import type { V3 } from "./model.ts";

const vec = (v: any): V3 => {
  const out: V3 = [v.x, v.y, v.z];
  v.delete?.();
  return out;
};
const unit = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

function findShape(body: any, ref: Ref): any {
  if (ref.kind === "vertex") return K.vertex(ref.p);
  const list = ref.kind === "face" ? body.faces : body.edges;
  for (const s of list) if (s.hashCode === ref.id) return s;
  throw new Error(`The ${ref.kind} is no longer part of the solid`);
}

function describe(_body: any, ref: Ref, shape: any): Geo {
  if (ref.kind === "vertex") return { kind: "vertex", type: "point", point: [...ref.p] as V3 };
  if (ref.kind === "face") {
    const geo: Geo = { kind: "face", type: "other", area: R.measureArea(shape) };
    const s = K.surface(shape);
    if (s.type === "plane") {
      geo.type = "plane";
      geo.normal = unit(vec(shape.normalAt()));
    } else if (s.type === "cylinder") {
      geo.type = "cylinder";
      geo.radius = s.r;
      geo.axis = { p: s.p!, d: s.d! };
    } else if (s.type === "sphere") {
      geo.type = "sphere";
      geo.radius = s.r;
      geo.center = s.p;
    } else if (s.type === "cone") geo.type = "cone";
    else if (s.type === "torus") geo.type = "torus";
    return geo;
  }
  const a = vec(shape.startPoint);
  const b = vec(shape.endPoint);
  const geo: Geo = { kind: "edge", type: "curve", length: shape.length, a, b };
  const c = K.curve(shape);
  if (c.type === "line") {
    geo.type = "line";
    geo.dir = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  } else if (c.type === "circle") {
    geo.type = "circle";
    geo.radius = c.r;
    geo.center = c.p;
    geo.axis = { p: c.p!, d: c.d! };
    geo.full = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-7;
  }
  return geo;
}

/** Describe one or two entities of the solid; for two, add the exact minimum distance and the closest points. */
export function measureRefs(body: any, refs: Ref[]): MeasureReply {
  const shapes = refs.map((r) => findShape(body, r));
  const geos = refs.map((r, i) => describe(body, r, shapes[i]));
  const reply: MeasureReply = { geos };
  if (shapes.length === 2) {
    const d = K.distance(shapes[0], shapes[1]);
    if (!d) throw new Error("The distance could not be computed");
    reply.distance = d.distance;
    reply.p1 = d.a;
    reply.p2 = d.b;
  }
  return reply;
}
